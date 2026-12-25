"""
Pure risk-classification and route-ranking engine for Weather-Aware Truck Routing.

Exact Rules (per Master Instructions):
1. Wind (mph):
   - < 25          -> Low (0)
   - 25 to < 35    -> Moderate (1)
   - 35 to < 45    -> High (2)
   - 45 to < 55    -> Severe (3)
   - >= 55         -> No Travel (4)
2. Rain (in/hr):
   - < 0.10        -> Low (0)
   - 0.10 to <0.25 -> Moderate (1)
   - 0.25 to <0.50 -> High (2)
   - 0.50 to 1.00  -> Severe (3)
   - > 1.00        -> No Travel (4)
3. Snow (in/hr, snowfall):
   - < 0.5         -> Low (0)
   - 0.5 to < 1.0  -> Moderate (1)
   - 1.0 to < 2.0  -> High (2)
   - 2.0 to 3.0    -> Severe (3)
   - > 3.0         -> No Travel (4)
4. Load rules (lb):
   - wind >= 55: No Travel for any load
   - 45 <= wind < 55 and load > 30,000 lb: No Travel
   - 35 <= wind < 45 and load > 40,000 lb: Severe
5. Missing data:
   - Missing weather is ALWAYS "Unknown" (risk_level=None), never "Low".
6. Route Ranking (ascending):
   - No Travel miles, Severe miles, High miles, distance-weighted average risk
     (preferring complete forecasts over Unknown on exact ties), then travel time.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from enum import IntEnum


class RiskLevel(IntEnum):
    LOW = 0
    MODERATE = 1
    HIGH = 2
    SEVERE = 3
    NO_TRAVEL = 4

    @property
    def label(self) -> str:
        return {
            RiskLevel.LOW: "Low",
            RiskLevel.MODERATE: "Moderate",
            RiskLevel.HIGH: "High",
            RiskLevel.SEVERE: "Severe",
            RiskLevel.NO_TRAVEL: "No Travel",
        }[self]


@dataclass(frozen=True)
class CheckpointRisk:
    level: RiskLevel
    label: str
    numeric_score: int
    wind_base_level: RiskLevel
    wind_final_level: RiskLevel
    rain_level: RiskLevel
    snow_level: RiskLevel
    load_escalated: bool
    dominant_factor: str
    reasons: list[str]


def classify_wind(wind_mph: float) -> RiskLevel:
    w = max(0.0, float(wind_mph))
    if w >= 55.0:
        return RiskLevel.NO_TRAVEL
    if w >= 45.0:
        return RiskLevel.SEVERE
    if w >= 35.0:
        return RiskLevel.HIGH
    if w >= 25.0:
        return RiskLevel.MODERATE
    return RiskLevel.LOW


def classify_rain(rain_in_hr: float) -> RiskLevel:
    r = max(0.0, float(rain_in_hr))
    if r > 1.00:
        return RiskLevel.NO_TRAVEL
    if r >= 0.50:
        return RiskLevel.SEVERE
    if r >= 0.25:
        return RiskLevel.HIGH
    if r >= 0.10:
        return RiskLevel.MODERATE
    return RiskLevel.LOW


def classify_snow(snow_in_hr: float) -> RiskLevel:
    s = max(0.0, float(snow_in_hr))
    if s > 3.0:
        return RiskLevel.NO_TRAVEL
    if s >= 2.0:
        return RiskLevel.SEVERE
    if s >= 1.0:
        return RiskLevel.HIGH
    if s >= 0.5:
        return RiskLevel.MODERATE
    return RiskLevel.LOW


def apply_load_rules(
    wind_mph: float, wind_base: RiskLevel, load_weight_lb: float
) -> tuple[RiskLevel, bool, str | None]:
    load = max(0.0, float(load_weight_lb))
    if wind_mph >= 55.0:
        return RiskLevel.NO_TRAVEL, False, None
    if 45.0 <= wind_mph < 55.0 and load > 30000.0:
        return (
            RiskLevel.NO_TRAVEL,
            True,
            f"Wind {wind_mph:.1f} mph (45-<55) + load {load:,.0f} lb (>30,000 lb) -> No Travel",
        )
    if 35.0 <= wind_mph < 45.0 and load > 40000.0:
        return (
            RiskLevel.SEVERE,
            True,
            f"Wind {wind_mph:.1f} mph (35-<45) + load {load:,.0f} lb (>40,000 lb) -> Severe",
        )
    return wind_base, False, None


def evaluate_checkpoint_weather(
    wind_mph: float,
    rain_in_hr: float,
    snow_in_hr: float,
    load_weight_lb: float,
) -> CheckpointRisk:
    wind_val = max(0.0, float(wind_mph))
    rain_val = max(0.0, float(rain_in_hr))
    snow_val = max(0.0, float(snow_in_hr))

    wind_base = classify_wind(wind_val)
    wind_final, escalated, load_reason = apply_load_rules(
        wind_val, wind_base, load_weight_lb
    )
    rain_lvl = classify_rain(rain_val)
    snow_lvl = classify_snow(snow_val)

    final_lvl = max(wind_final, rain_lvl, snow_lvl)

    reasons: list[str] = []
    if load_reason:
        reasons.append(load_reason)
    elif wind_final >= RiskLevel.MODERATE:
        reasons.append(f"Wind {wind_val:.1f} mph ({wind_final.label})")

    if rain_lvl >= RiskLevel.MODERATE:
        reasons.append(f"Rain {rain_val:.2f} in/hr ({rain_lvl.label})")

    if snow_lvl >= RiskLevel.MODERATE:
        reasons.append(f"Snow {snow_val:.2f} in/hr ({snow_lvl.label})")

    if not reasons:
        reasons.append(
            f"Clear/Low conditions (wind {wind_val:.1f} mph, rain {rain_val:.2f}, snow {snow_val:.2f} in/hr)"
        )

    if final_lvl == RiskLevel.LOW:
        dominant = "clear"
    elif wind_final == final_lvl:
        dominant = "wind"
    elif snow_lvl == final_lvl:
        dominant = "snow"
    else:
        dominant = "rain"

    return CheckpointRisk(
        level=final_lvl,
        label=final_lvl.label,
        numeric_score=int(final_lvl),
        wind_base_level=wind_base,
        wind_final_level=wind_final,
        rain_level=rain_lvl,
        snow_level=snow_lvl,
        load_escalated=escalated,
        dominant_factor=dominant,
        reasons=reasons,
    )


def compute_segment_miles(mile_markers: list[float], total_miles: float) -> list[float]:
    """
    Assign exact non-overlapping route miles to each checkpoint (halfway to neighbors).
    Sum of returned segment miles strictly equals total_miles.
    """
    n = len(mile_markers)
    if n == 0:
        return []
    if n == 1:
        return [max(0.0, float(total_miles))]

    total = max(0.0, float(total_miles))
    segments: list[float] = []
    for i in range(n):
        left = 0.0 if i == 0 else (mile_markers[i - 1] + mile_markers[i]) / 2.0
        right = total if i == n - 1 else (mile_markers[i] + mile_markers[i + 1]) / 2.0
        segments.append(max(0.0, right - left))
    return segments


def summarize_route_risk(
    checkpoints: Iterable[dict], total_miles: float, duration_minutes: float
) -> dict:
    """
    Aggregate distance-weighted metrics from evaluated checkpoints.
    Missing weather checkpoints contribute to unknown_miles and are never treated as Low.
    """
    cps = list(checkpoints)
    no_travel_miles = 0.0
    severe_miles = 0.0
    high_miles = 0.0
    moderate_miles = 0.0
    low_miles = 0.0
    unknown_miles = 0.0

    weighted_score_sum = 0.0
    known_miles = 0.0
    max_level = 0
    has_known = False

    for cp in cps:
        seg = float(cp.get("segment_miles", 0.0))
        lvl = cp.get("risk_level")
        if lvl is None:
            unknown_miles += seg
            continue
        has_known = True
        lvl_int = int(lvl)
        max_level = max(max_level, lvl_int)
        weighted_score_sum += lvl_int * seg
        known_miles += seg

        if lvl_int == RiskLevel.NO_TRAVEL:
            no_travel_miles += seg
        elif lvl_int == RiskLevel.SEVERE:
            severe_miles += seg
        elif lvl_int == RiskLevel.HIGH:
            high_miles += seg
        elif lvl_int == RiskLevel.MODERATE:
            moderate_miles += seg
        else:
            low_miles += seg

    avg_risk = (weighted_score_sum / known_miles) if known_miles > 0 else None

    if not has_known:
        max_risk_label = "Unknown"
        max_risk_level = -1
    elif unknown_miles > 0 and max_level == 0:
        max_risk_label = "Low (Partial / Unknown)"
        max_risk_level = 0
    else:
        max_risk_label = RiskLevel(max_level).label
        max_risk_level = max_level

    return {
        "no_travel_miles": round(no_travel_miles, 2),
        "severe_miles": round(severe_miles, 2),
        "high_miles": round(high_miles, 2),
        "moderate_miles": round(moderate_miles, 2),
        "low_miles": round(low_miles, 2),
        "unknown_miles": round(unknown_miles, 2),
        "has_unknown": unknown_miles > 0,
        "avg_risk_score": round(avg_risk, 3) if avg_risk is not None else None,
        "max_risk_level": max_risk_level,
        "max_risk_label": max_risk_label,
        "total_miles": round(float(total_miles), 1),
        "duration_minutes": round(float(duration_minutes), 1),
    }


def route_sort_key(summary: dict) -> tuple[float, float, float, int, float, float]:
    """
    Exact ranking preference order:
    1. No Travel miles
    2. Severe miles
    3. High miles
    4. Verified complete forecast preferred over Unknown on exact ties
    5. Distance-weighted average risk (Low=0 to No Travel=4; Unknown-only worst=4.0)
    6. Travel time
    """
    avg = summary.get("avg_risk_score")
    return (
        float(summary["no_travel_miles"]),
        float(summary["severe_miles"]),
        float(summary["high_miles"]),
        1 if summary.get("unknown_miles", 0.0) > 0 else 0,
        float(avg) if avg is not None else 4.0,
        float(summary["duration_minutes"]),
    )


def rank_and_explain_routes(routes: list[dict]) -> dict:
    """
    Sort routes by safety preference order and explain precisely why the winner won.
    Handles all-No-Travel ("Do not depart") and Unknown-data warnings honestly.
    """
    if not routes:
        return {
            "ranked_routes": [],
            "recommended_route_id": None,
            "all_routes_no_travel": False,
            "any_route_unknown": False,
            "recommended_has_unknown": False,
            "explanation": "No routes available.",
            "deciding_rule": "none",
        }

    ranked = sorted(routes, key=lambda r: route_sort_key(r["summary"]))
    for idx, r in enumerate(ranked):
        r["rank"] = idx + 1
        r["recommended"] = idx == 0

    winner = ranked[0]
    ws = winner["summary"]
    all_unsafe = all(r["summary"]["no_travel_miles"] > 0 for r in ranked)
    any_unknown = any(r["summary"]["unknown_miles"] > 0 for r in ranked)
    winner_unknown = ws["unknown_miles"] > 0

    if len(ranked) == 1:
        reason = (
            f"Only 1 distinct truck route found ({ws['total_miles']:.1f} mi, "
            f"{_fmt_duration(ws['duration_minutes'])})."
        )
        deciding_rule = "single_route"
    else:
        runner_up = ranked[1]
        rs = runner_up["summary"]

        if ws["no_travel_miles"] != rs["no_travel_miles"]:
            deciding_rule = "1. Fewest No Travel miles"
            reason = (
                f"{winner['name']} wins on Criterion #1 (Fewest No Travel miles): "
                f"{ws['no_travel_miles']:.1f} mi vs. {rs['no_travel_miles']:.1f} mi on {runner_up['name']}."
            )
        elif ws["severe_miles"] != rs["severe_miles"]:
            deciding_rule = "2. Fewest Severe miles"
            reason = (
                f"{winner['name']} wins on Criterion #2 (Fewest Severe miles): "
                f"{ws['severe_miles']:.1f} mi vs. {rs['severe_miles']:.1f} mi on {runner_up['name']}."
            )
        elif ws["high_miles"] != rs["high_miles"]:
            deciding_rule = "3. Fewest High miles"
            reason = (
                f"{winner['name']} wins on Criterion #3 (Fewest High miles): "
                f"{ws['high_miles']:.1f} mi vs. {rs['high_miles']:.1f} mi on {runner_up['name']}."
            )
        elif (ws["unknown_miles"] > 0) != (rs["unknown_miles"] > 0):
            deciding_rule = "Complete forecast data"
            reason = (
                f"{winner['name']} has complete forecast coverage (0.0 Unknown mi) while "
                f"{runner_up['name']} has {rs['unknown_miles']:.1f} mi of Unknown weather."
            )
        elif ws["avg_risk_score"] != rs["avg_risk_score"]:
            deciding_rule = "4. Lowest average risk"
            w_avg = f"{ws['avg_risk_score']:.2f}" if ws["avg_risk_score"] is not None else "N/A"
            r_avg = f"{rs['avg_risk_score']:.2f}" if rs["avg_risk_score"] is not None else "N/A"
            reason = (
                f"{winner['name']} wins on Criterion #4 (Lowest distance-weighted average risk): "
                f"{w_avg} vs. {r_avg} on {runner_up['name']}."
            )
        else:
            deciding_rule = "5. Shortest travel time"
            avg_txt = f"{ws['avg_risk_score']:.2f}" if ws["avg_risk_score"] is not None else "N/A"
            reason = (
                f"All safety risk metrics are tied with {runner_up['name']} "
                f"({ws['no_travel_miles']:.1f} No Travel, {ws['severe_miles']:.1f} Severe, "
                f"{ws['high_miles']:.1f} High mi, avg risk {avg_txt}); "
                f"{winner['name']} wins on Criterion #5 (Shortest travel time: "
                f"{_fmt_duration(ws['duration_minutes'])} vs. {_fmt_duration(rs['duration_minutes'])})."
            )

    if all_unsafe:
        reason = (
            f"Do not depart — every route contains No Travel weather segments. "
            f"Least bad option is {winner['name']}: " + reason
        )
    elif winner_unknown:
        reason = (
            f"CAUTION: {winner['name']} has {ws['unknown_miles']:.1f} mi of Unknown weather data "
            f"and cannot be presented as verified safe. " + reason
        )

    return {
        "ranked_routes": ranked,
        "recommended_route_id": winner["id"],
        "all_routes_no_travel": all_unsafe,
        "any_route_unknown": any_unknown,
        "recommended_has_unknown": winner_unknown,
        "explanation": reason,
        "deciding_rule": deciding_rule,
    }


def _fmt_duration(minutes: float) -> str:
    total = round(minutes)
    hrs, mins = divmod(total, 60)
    return f"{hrs}h {mins:02d}m" if hrs else f"{mins}m"


def summarize_best_departure_windows(window_results: list[dict]) -> dict:
    """
    Evaluate candidate departure offsets (+0h..+48h) using already-fetched weather.
    Also identifies a contrasting higher-hazard window when the current departure is calm
    so reviewers can inspect live risk contrast without fake weather data.
    """
    valid = [w for w in window_results if w.get("complete_forecast")]
    if not valid:
        return {
            "recommended_offset_hours": 0,
            "recommended_departure_utc": window_results[0]["departure_utc"] if window_results else None,
            "improves_safety": False,
            "avoided_no_travel_miles": 0.0,
            "avoided_severe_miles": 0.0,
            "avoided_high_miles": 0.0,
            "contrast_offset_hours": None,
            "contrast_departure_utc": None,
            "contrast_summary": None,
            "summary": "Unable to compare future departure windows because forecast data is incomplete (Unknown).",
            "windows": window_results,
        }

    baseline = next((w for w in valid if w["offset_hours"] == 0), valid[0])
    b_sum = baseline["best_summary"]

    def window_rank_key(w: dict) -> tuple[float, float, float, float, int]:
        s = w["best_summary"]
        avg = s.get("avg_risk_score")
        return (
            float(s["no_travel_miles"]),
            float(s["severe_miles"]),
            float(s["high_miles"]),
            round(float(avg), 2) if avg is not None else 4.0,
            int(w["offset_hours"]),
        )

    best_win = min(valid, key=window_rank_key)
    w_sum = best_win["best_summary"]

    avoided_nt = round(b_sum["no_travel_miles"] - w_sum["no_travel_miles"], 1)
    avoided_sev = round(b_sum["severe_miles"] - w_sum["severe_miles"], 1)
    avoided_high = round(b_sum["high_miles"] - w_sum["high_miles"], 1)
    b_avg = b_sum.get("avg_risk_score") or 0.0
    w_avg = w_sum.get("avg_risk_score") or 0.0
    risk_drop = round(b_avg - w_avg, 2)

    improves_safety = best_win["offset_hours"] > 0 and (
        avoided_nt > 0 or avoided_sev > 0 or avoided_high > 0 or risk_drop >= 0.05
    )

    contrast_offset = None
    contrast_dep = None
    contrast_summary = None
    if b_sum["no_travel_miles"] == 0 and b_sum["severe_miles"] == 0 and b_sum["high_miles"] == 0:
        later_hazards = [
            w for w in valid
            if w["offset_hours"] > 0 and (
                w["best_summary"]["no_travel_miles"] > 0
                or w["best_summary"]["severe_miles"] > 0
                or w["best_summary"]["high_miles"] > 0
                or (w["best_summary"].get("avg_risk_score") or 0.0) - b_avg >= 0.25
            )
        ]
        if later_hazards:
            peak_w = max(
                later_hazards,
                key=lambda w: (
                    float(w["best_summary"]["no_travel_miles"]),
                    float(w["best_summary"]["severe_miles"]),
                    float(w["best_summary"]["high_miles"]),
                    float(w["best_summary"].get("avg_risk_score") or 0.0),
                ),
            )
            ps = peak_w["best_summary"]
            contrast_offset = peak_w["offset_hours"]
            contrast_dep = peak_w["departure_utc"]
            if ps["no_travel_miles"] > 0:
                detail = f"{ps['no_travel_miles']:.1f} No Travel mi"
            elif ps["severe_miles"] > 0:
                detail = f"{ps['severe_miles']:.1f} Severe mi"
            elif ps["high_miles"] > 0:
                detail = f"{ps['high_miles']:.1f} High mi"
            else:
                detail = f"Moderate weather (avg risk {ps['avg_risk_score']:.2f})"
            contrast_summary = (
                f"Selected departure is calm today — real forecast shows {detail} at +{contrast_offset}h."
            )

    if not improves_safety:
        is_clean = (
            b_sum["no_travel_miles"] == 0
            and b_sum["severe_miles"] == 0
            and b_sum["high_miles"] == 0
        )
        summary_msg = (
            "Your selected departure time is already as safe as any checked window across +0h to +48h."
            if is_clean
            else "Delaying up to +48h does not meaningfully reduce weather risk on this corridor."
        )
        return {
            "recommended_offset_hours": 0,
            "recommended_departure_utc": baseline["departure_utc"],
            "improves_safety": False,
            "avoided_no_travel_miles": 0.0,
            "avoided_severe_miles": 0.0,
            "avoided_high_miles": 0.0,
            "contrast_offset_hours": contrast_offset,
            "contrast_departure_utc": contrast_dep,
            "contrast_summary": contrast_summary,
            "summary": summary_msg,
            "windows": window_results,
        }

    gains: list[str] = []
    if avoided_nt > 0:
        gains.append(f"{avoided_nt:.1f} No Travel mi")
    if avoided_sev > 0:
        gains.append(f"{avoided_sev:.1f} Severe mi")
    if avoided_high > 0:
        gains.append(f"{avoided_high:.1f} High mi")
    if not gains and risk_drop >= 0.05:
        gains.append(f"avg risk {b_avg:.2f} -> {w_avg:.2f}")

    summary_msg = (
        f"Leaving +{best_win['offset_hours']}h later ({best_win['best_route_name']}) "
        f"avoids {', '.join(gains)} compared to your selected departure time."
    )

    return {
        "recommended_offset_hours": best_win["offset_hours"],
        "recommended_departure_utc": best_win["departure_utc"],
        "improves_safety": True,
        "avoided_no_travel_miles": max(0.0, avoided_nt),
        "avoided_severe_miles": max(0.0, avoided_sev),
        "avoided_high_miles": max(0.0, avoided_high),
        "contrast_offset_hours": contrast_offset,
        "contrast_departure_utc": contrast_dep,
        "contrast_summary": contrast_summary,
        "summary": summary_msg,
        "windows": window_results,
    }
