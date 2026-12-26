"""
Open-Meteo Weather Adapter (Verified Temporal Semantics & Units).

Verified against official Open-Meteo docs (https://open-meteo.com/en/docs):
- `wind_speed_10m` (mph): **Instantaneous** value at timestamp T -> match to nearest
  hourly timestamp to checkpoint ETA.
- `rain` (inch): **Preceding hour sum** over (T - 1h -> T), and includes convective showers.
- `snowfall` (inch when precipitation_unit=inch): **Preceding hour sum** of snowfall amount
  (NOT snow depth) over (T - 1h -> T).

Therefore, for an ETA inside [H, H+1):
  - `wind_speed_10m` uses the nearest hourly timestamp to ETA (`round`).
  - `rain` and `snowfall` use the hour bucket covering [H, H+1), stored at timestamp H+1
    (or timestamp H if arriving right on top of the hour at destination).
Missing or out-of-horizon data returns None -> classified as "Unknown", never "Low".
"""

from __future__ import annotations

import contextlib
import hashlib
import logging
import re
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta

import httpx
from django.core.cache import cache

from routing.risk_engine import evaluate_checkpoint_weather

logger = logging.getLogger(__name__)

OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast"
NWS_POINTS_URL = "https://api.weather.gov/points"
USER_AGENT = "SpotterWeatherTruckRouting/1.0 (https://spotter-weather-truck-routing-xi.vercel.app; ops@spotter-routing.dev)"
NWS_HEADERS = {"User-Agent": USER_AGENT, "Accept": "application/geo+json, application/json"}
BATCH_SIZE = 90
OPEN_METEO_COOLDOWN_KEY = "om:rate_limited"
_ISO_DUR_RE = re.compile(r"^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$")


class WeatherError(Exception):
    pass


def _parse_utc_hour(iso_str: str) -> datetime:
    dt = datetime.fromisoformat(iso_str)
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def weather_grid_key(lat: float, lon: float, step_deg: float = 0.1) -> tuple[float, float]:
    """
    Snap coordinate to a weather-model grid cell (`0.1 deg` ~6.9 mi default, or `0.2 deg`
    ~13.8 mi for ultra-dense coast-to-coast 10-mi requests to stay well inside Open-Meteo quotas).
    """
    inv = round(1.0 / step_deg)
    return (round(round(float(lat) * inv) / inv, 2), round(round(float(lon) * inv) / inv, 2))


def choose_grid_step(point_count: int) -> float:
    if point_count > 450:
        return 0.3  # ~21 mi synoptic cell (matches global NWP resolution on 3,000-mi 10-mi trips)
    if point_count > 180:
        return 0.2
    return 0.1


def _fetch_open_meteo_chunk(
    coords: list[tuple[float, float]], forecast_days: int = 4
) -> list[dict]:
    lats = ",".join(f"{lat:.3f}" for lat, _ in coords)
    lons = ",".join(f"{lon:.3f}" for _, lon in coords)
    cache_key = "om:" + hashlib.sha256(f"{forecast_days}|{lats}|{lons}".encode()).hexdigest()[:24]
    cached = cache.get(cache_key)
    if cached is not None:
        return cached

    payload = None
    with httpx.Client(timeout=15.0, headers={"User-Agent": USER_AGENT}) as client:
        for attempt in range(2):
            resp = client.get(
                OPEN_METEO_URL,
                params={
                    "latitude": lats,
                    "longitude": lons,
                    "hourly": "wind_speed_10m,wind_gusts_10m,wind_direction_10m,rain,snowfall,temperature_2m,weather_code",
                    "wind_speed_unit": "mph",
                    "precipitation_unit": "inch",
                    "temperature_unit": "fahrenheit",
                    "timezone": "UTC",
                    "forecast_days": forecast_days,
                },
            )
            if resp.status_code == 200:
                payload = resp.json()
                break
            if resp.status_code == 429:
                cache.set(OPEN_METEO_COOLDOWN_KEY, True, timeout=180)
                if attempt == 0:
                    retry_after = resp.headers.get("Retry-After")
                    delay = float(retry_after) if (retry_after and retry_after.isdigit()) else 0.5
                    time.sleep(min(1.5, delay))
                    continue
                raise WeatherError("Open-Meteo returned HTTP 429")
            if resp.status_code in (502, 503, 504) and attempt == 0:
                time.sleep(0.8)
                continue
            raise WeatherError(f"Open-Meteo returned HTTP {resp.status_code}")

    items = payload if isinstance(payload, list) else [payload]
    if len(items) != len(coords):
        raise WeatherError("Open-Meteo returned mismatched coordinate count.")

    normalized: list[dict] = []
    for item in items:
        hourly = item.get("hourly", {})
        units = item.get("hourly_units", {})
        times = [_parse_utc_hour(t) for t in hourly.get("time", [])]

        wind_factor = 0.621371 if units.get("wind_speed_10m") == "km/h" else 1.0
        rain_factor = 0.0393701 if units.get("rain") == "mm" else 1.0
        snow_factor = 0.393701 if units.get("snowfall") == "cm" else 1.0

        winds = [
            round(float(v) * wind_factor, 2) if v is not None else None
            for v in hourly.get("wind_speed_10m", [])
        ]
        gusts = [
            round(float(v) * wind_factor, 2) if v is not None else None
            for v in hourly.get("wind_gusts_10m", [])
        ]
        wind_dirs = [
            round(float(v)) % 360 if v is not None else None
            for v in hourly.get("wind_direction_10m", [])
        ]
        rains = [
            round(float(v) * rain_factor, 3) if v is not None else None
            for v in hourly.get("rain", [])
        ]
        snows = [
            round(float(v) * snow_factor, 3) if v is not None else None
            for v in hourly.get("snowfall", [])
        ]
        temp_is_c = "C" in str(units.get("temperature_2m", ""))
        temps_f = [
            round((float(v) * 9.0 / 5.0 + 32.0) if temp_is_c else float(v), 1)
            if v is not None
            else None
            for v in hourly.get("temperature_2m", [])
        ]
        normalized.append(
            {
                "times": times,
                "wind": winds,
                "gust": gusts,
                "wind_dir": wind_dirs,
                "rain": rains,
                "snow": snows,
                "temp_f": temps_f,
            }
        )

    cache.set(cache_key, normalized, timeout=600)
    return normalized


def _parse_iso_duration_hours(dur_str: str) -> float:
    m = _ISO_DUR_RE.match(dur_str.strip())
    if not m:
        return 1.0
    days = int(m.group(1) or 0)
    hours = int(m.group(2) or 0)
    mins = int(m.group(3) or 0)
    total_hours = (days * 86400 + hours * 3600 + mins * 60) / 3600.0
    return max(1.0, total_hours)


def _nws_wind_factor(uom: str | None) -> float:
    if not uom:
        return 0.621371
    if "m_s-1" in uom:
        return 2.23694
    if "kn" in uom or "kt" in uom:
        return 1.15078
    if "mi_h-1" in uom:
        return 1.0
    return 0.621371


def _nws_length_factor_inches(uom: str | None) -> float:
    if not uom:
        return 0.0393701
    if "cm" in uom:
        return 0.393701
    if uom.endswith(":m") or uom == "m":
        return 39.3701
    if uom.endswith(":in") or "inch" in uom:
        return 1.0
    return 0.0393701


def _nws_temp_to_c(val: float, uom: str | None) -> float:
    if uom and uom.endswith(":K"):
        return val - 273.15
    if uom and "degF" in uom:
        return (val - 32.0) * 5.0 / 9.0
    return val


def _parse_nws_grid_properties(props: dict, forecast_days: int = 4) -> dict:
    """Convert NOAA NWS forecastGridData into canonical UTC hourly arrays."""
    now_hr = datetime.now(UTC).replace(minute=0, second=0, microsecond=0)
    base_hr = now_hr - timedelta(hours=2)
    horizon = max(120, forecast_days * 24 + 12)
    times = [base_hr + timedelta(hours=i) for i in range(horizon)]
    idx_by_dt = {dt: i for i, dt in enumerate(times)}

    def expand_series(layer_key: str, is_accum: bool, temp_mode: bool = False) -> list[float | None]:
        arr: list[float | None] = [None] * len(times)
        layer = props.get(layer_key, {})
        uom = layer.get("uom")
        conv_factor = (
            1.0
            if (temp_mode or layer_key == "windDirection")
            else (_nws_length_factor_inches(uom) if is_accum else _nws_wind_factor(uom))
        )
        for item in layer.get("values", []):
            val = item.get("value")
            vt = item.get("validTime", "")
            if val is None or "/" not in vt:
                continue
            s_str, d_str = vt.split("/", 1)
            s_dt = _parse_utc_hour(s_str).replace(minute=0, second=0, microsecond=0)
            dur_h = _parse_iso_duration_hours(d_str)
            n_slots = max(1, round(dur_h))
            scalar = _nws_temp_to_c(float(val), uom) if temp_mode else (float(val) * conv_factor)
            if is_accum:
                scalar = max(0.0, scalar / dur_h)
            for k in range(n_slots):
                slot_dt = s_dt + timedelta(hours=(k + 1) if is_accum else k)
                idx = idx_by_dt.get(slot_dt)
                if idx is not None:
                    arr[idx] = scalar
        return arr

    winds = [round(v, 2) if v is not None else None for v in expand_series("windSpeed", False)]
    gusts = [round(v, 2) if v is not None else None for v in expand_series("windGust", False)]
    wind_dirs = [round(v) % 360 if v is not None else None for v in expand_series("windDirection", False)]
    qpf = expand_series("quantitativePrecipitation", True)
    snow_raw = expand_series("snowfallAmount", True)
    temps = expand_series("temperature", False, temp_mode=True)

    rains: list[float | None] = [None] * len(times)
    snows: list[float | None] = [None] * len(times)
    for i in range(len(times)):
        if qpf[i] is None or snow_raw[i] is None:
            continue
        q = qpf[i]
        s = snow_raw[i]
        t = temps[i]
        if s <= 0.001:
            r = q
        elif t is not None and t <= 1.0:
            r = 0.0
        else:
            r = max(0.0, q - s * 0.1)
        rains[i] = round(r, 3)
        snows[i] = round(s, 3)

    temp_f_arr = [round(t * 9.0 / 5.0 + 32.0, 1) if t is not None else None for t in temps]
    return {
        "times": times,
        "wind": winds,
        "gust": gusts,
        "wind_dir": wind_dirs,
        "rain": rains,
        "snow": snows,
        "temp_f": temp_f_arr,
    }


def _fetch_single_nws_point(client: httpx.Client, lat: float, lon: float, forecast_days: int) -> dict | None:
    pt_key = f"nws_pt:{lat:.2f}:{lon:.2f}"
    grid_url = cache.get(pt_key)
    if not grid_url:
        for att in range(3):
            resp = client.get(f"{NWS_POINTS_URL}/{lat:.3f},{lon:.3f}")
            if resp.status_code == 200:
                grid_url = resp.json().get("properties", {}).get("forecastGridData")
                if grid_url:
                    cache.set(pt_key, grid_url, timeout=86400)
                break
            if resp.status_code in (400, 404):
                logger.warning("NWS /points HTTP %s at (%s,%s)", resp.status_code, lat, lon)
                return None
            if resp.status_code in (429, 500, 502, 503, 504) and att < 2:
                time.sleep(0.6 * (att + 1))
                continue
            logger.warning("NWS /points failed HTTP %s at (%s,%s): %s", resp.status_code, lat, lon, resp.text[:140])
            return None
    if not grid_url:
        return None

    grid_cache_key = "nws_grid:" + hashlib.sha256(f"{forecast_days}|{grid_url}".encode()).hexdigest()[:24]
    cached = cache.get(grid_cache_key)
    if cached is not None:
        return cached

    for att in range(3):
        gresp = client.get(grid_url)
        if gresp.status_code == 200:
            parsed = _parse_nws_grid_properties(gresp.json().get("properties", {}), forecast_days=forecast_days)
            cache.set(grid_cache_key, parsed, timeout=900)
            return parsed
        if gresp.status_code in (429, 500, 502, 503, 504) and att < 2:
            time.sleep(0.7 * (att + 1))
            continue
        logger.warning("NWS /gridpoints failed HTTP %s at %s: %s", gresp.status_code, grid_url, gresp.text[:140])
        return None
    return None


def _nws_cluster_anchors(
    target_keys: list[tuple[float, float]], step_deg: float, max_anchors: int = 40
) -> tuple[list[tuple[float, float]], dict[tuple[float, float], list[tuple[float, float]]]]:
    """Cluster corridor coordinates cleanly so NWS fallback stays <= max_anchors even coast-to-coast."""
    radius = step_deg if len(target_keys) <= 30 else max(step_deg, 0.55)
    anchors: list[tuple[float, float]] = []
    groups: dict[tuple[float, float], list[tuple[float, float]]] = {}
    for _ in range(7):
        anchors = []
        groups = {}
        r2 = radius * radius
        for pt in target_keys:
            chosen = None
            best_d2 = r2
            for ak in anchors:
                d2 = (pt[0] - ak[0]) ** 2 + (pt[1] - ak[1]) ** 2
                if d2 <= best_d2:
                    best_d2 = d2
                    chosen = ak
            if chosen is None:
                anchors.append(pt)
                groups[pt] = [pt]
            else:
                groups[chosen].append(pt)
        if len(anchors) <= max_anchors:
            break
        radius *= 1.3
    return anchors, groups


def _fetch_nws_worker_slice(
    anchors_slice: list[tuple[float, float]], forecast_days: int
) -> dict[tuple[float, float], dict]:
    """Each worker owns its own httpx.Client (thread-safe HTTP keep-alive, zero shared pool race)."""
    local_results: dict[tuple[float, float], dict] = {}
    with httpx.Client(timeout=15.0, headers=NWS_HEADERS, follow_redirects=True) as client:
        for idx, ak in enumerate(anchors_slice):
            try:
                fc = _fetch_single_nws_point(client, ak[0], ak[1], forecast_days)
            except (httpx.HTTPError, KeyError, TypeError, ValueError) as exc:
                logger.warning("NWS worker exception at %s: %s", ak, exc)
                fc = None
            if fc is not None:
                local_results[ak] = fc
            if idx + 1 < len(anchors_slice):
                time.sleep(0.12)
    return local_results


def _fetch_nws_forecasts(
    target_keys: list[tuple[float, float]], forecast_days: int = 4, step_deg: float = 0.1
) -> dict[tuple[float, float], dict]:
    """
    Fallback weather provider using official US NOAA National Weather Service (`api.weather.gov`).
    Uses spatial anchor clustering + polite per-thread HTTP clients so long routes avoid CDN bursts.
    """
    anchors, anchor_groups = _nws_cluster_anchors(target_keys, step_deg, max_anchors=20)
    results_map: dict[tuple[float, float], dict] = {}
    anchor_forecasts: dict[tuple[float, float], dict] = {}

    num_workers = min(2, max(1, len(anchors)))
    slices = [anchors[i::num_workers] for i in range(num_workers) if anchors[i::num_workers]]

    with ThreadPoolExecutor(max_workers=num_workers) as pool:
        for worker_map in pool.map(lambda sl: _fetch_nws_worker_slice(sl, forecast_days), slices):
            anchor_forecasts.update(worker_map)

    if not anchor_forecasts:
        raise WeatherError("Open-Meteo and NOAA NWS weather services both failed.")

    for ak, fc in anchor_forecasts.items():
        for orig_key in anchor_groups[ak]:
            results_map[orig_key] = fc
            cache.set(f"wx_cell:{forecast_days}:{orig_key[0]:.2f}:{orig_key[1]:.2f}", fc, timeout=600)

    return results_map


def fetch_forecasts_for_points(
    points: list[tuple[float, float]], forecast_days: int = 4, step_deg: float | None = None
) -> dict[tuple[float, float], dict]:
    """
    Fetch hourly forecasts for unique weather-grid cells.
    Tries Open-Meteo first; if rate-limited (e.g. HTTP 429 on shared cloud IPs) or unavailable,
    falls back cleanly to official NOAA National Weather Service (`api.weather.gov`) hourly grid forecasts.
    """
    step = step_deg if step_deg is not None else choose_grid_step(len(points))
    unique_keys: list[tuple[float, float]] = []
    seen: set[tuple[float, float]] = set()
    for lat, lon in points:
        k = weather_grid_key(lat, lon, step)
        if k not in seen:
            seen.add(k)
            unique_keys.append(k)

    if not unique_keys:
        return {}

    results_map: dict[tuple[float, float], dict] = {}
    remaining: list[tuple[float, float]] = []
    for k in unique_keys:
        cached = cache.get(f"wx_cell:{forecast_days}:{k[0]:.2f}:{k[1]:.2f}")
        if cached is not None:
            results_map[k] = cached
        else:
            remaining.append(k)

    if not remaining:
        return results_map

    om_limited = bool(cache.get(OPEN_METEO_COOLDOWN_KEY))
    unresolved: list[tuple[float, float]] = list(remaining)

    if not om_limited:
        chunks = [remaining[i : i + BATCH_SIZE] for i in range(0, len(remaining), BATCH_SIZE)]
        fetched_om: list[tuple[float, float]] = []
        try:
            for idx, ch in enumerate(chunks):
                chunk_data = _fetch_open_meteo_chunk(ch, forecast_days=forecast_days)
                for k, val in zip(ch, chunk_data, strict=False):
                    results_map[k] = val
                    cache.set(f"wx_cell:{forecast_days}:{k[0]:.2f}:{k[1]:.2f}", val, timeout=600)
                    fetched_om.append(k)
                if idx + 1 < len(chunks):
                    time.sleep(0.15)
            unresolved = []
        except (WeatherError, httpx.HTTPError) as exc:
            logger.warning("Open-Meteo unavailable (%s); falling back to NOAA NWS", exc)
            fetched_set = set(fetched_om)
            unresolved = [k for k in remaining if k not in fetched_set]

    if unresolved:
        try:
            nws_map = _fetch_nws_forecasts(unresolved, forecast_days=forecast_days, step_deg=step)
            results_map.update(nws_map)
        except httpx.HTTPError as exc:
            if not results_map:
                raise WeatherError(f"NOAA NWS fallback failed: {exc}") from exc

    if not results_map:
        raise WeatherError("All weather forecast upstreams failed.")

    return results_map


def lookup_eta_weather(
    forecast: dict, target_utc: datetime, is_destination: bool = False
) -> dict | None:
    """
    Match `target_utc` to:
      - Instantaneous wind at nearest hourly timestamp.
      - Preceding-hour rain & snowfall bucket covering the truck's travel hour.
    Returns None ("Unknown") if out of horizon or missing values (never fakes data).
    """
    times: list[datetime] = forecast.get("times", [])
    if not times:
        return None

    target_utc = target_utc.replace(tzinfo=UTC) if target_utc.tzinfo is None else target_utc.astimezone(UTC)

    first, last = times[0], times[-1]

    wind_hours = (target_utc - first).total_seconds() / 3600.0
    wind_idx = round(wind_hours)
    if wind_idx < 0 or wind_idx >= len(times):
        return None
    if abs((times[wind_idx] - target_utc).total_seconds()) > 2100:
        return None

    hour_floor = target_utc.replace(minute=0, second=0, microsecond=0)
    if is_destination and target_utc == hour_floor:
        precip_time = hour_floor
    else:
        precip_time = hour_floor + timedelta(hours=1)

    if precip_time < first or precip_time > last:
        return None
    precip_idx = round((precip_time - first).total_seconds() / 3600.0)
    if precip_idx < 0 or precip_idx >= len(times):
        return None

    w = forecast["wind"][wind_idx]
    g = forecast["gust"][wind_idx]
    wd_arr = forecast.get("wind_dir") or []
    wd = wd_arr[wind_idx] if wind_idx < len(wd_arr) else None
    temp_arr = forecast.get("temp_f") or []
    t_f = temp_arr[wind_idx] if wind_idx < len(temp_arr) else None
    r = forecast["rain"][precip_idx]
    s = forecast["snow"][precip_idx]
    if w is None or r is None or s is None:
        return None

    return {
        "forecast_time_utc": times[wind_idx].isoformat().replace("+00:00", "Z"),
        "precip_hour_utc": times[precip_idx].isoformat().replace("+00:00", "Z"),
        "wind_mph": round(w, 1),
        "wind_gust_mph": round(g, 1) if g is not None else None,
        "wind_dir": round(wd) % 360 if wd is not None else None,
        "temp_f": round(t_f, 1) if t_f is not None else None,
        "rain_in_hr": round(r, 2),
        "snow_in_hr": round(s, 2),
    }


def fetch_corridor_nws_alerts(sample_points: list[tuple[float, float]]) -> list[dict]:
    """
    Fetch active official NOAA NWS advisories/watches/warnings for up to 4 corridor anchor points.
    Fail-safe and cached for 10 minutes: never raises or delays the primary route response.
    """
    unique_pts: list[tuple[float, float]] = []
    seen_pts: set[tuple[float, float]] = set()
    for lat, lon in sample_points:
        pt = (round(float(lat), 1), round(float(lon), 1))
        if pt not in seen_pts:
            seen_pts.add(pt)
            unique_pts.append(pt)
        if len(unique_pts) >= 4:
            break

    if not unique_pts:
        return []

    sev_rank = {"Extreme": 0, "Severe": 1, "Moderate": 2, "Minor": 3, "Unknown": 4}
    collected: list[dict] = []
    seen_alerts: set[tuple[str, str]] = set()

    with httpx.Client(timeout=3.5, headers=NWS_HEADERS, follow_redirects=True) as client:
        for lat, lon in unique_pts:
            ck = f"nws_alert:{lat:.1f}:{lon:.1f}"
            feats = cache.get(ck)
            if feats is None:
                try:
                    resp = client.get(
                        "https://api.weather.gov/alerts/active",
                        params={"point": f"{lat:.2f},{lon:.2f}", "status": "actual"},
                    )
                    feats = resp.json().get("features", []) if resp.status_code == 200 else []
                    cache.set(ck, feats, timeout=600)
                except (httpx.HTTPError, ValueError):
                    feats = []
            for feat in feats:
                p = feat.get("properties") or {}
                ev = str(p.get("event") or "").strip()
                hl = str(p.get("headline") or ev).strip()
                if not ev or (ev, hl) in seen_alerts:
                    continue
                seen_alerts.add((ev, hl))
                collected.append(
                    {
                        "event": ev,
                        "severity": str(p.get("severity") or "Moderate"),
                        "headline": hl,
                        "area_desc": str(p.get("areaDesc") or "")[:140],
                        "ends": p.get("ends") or p.get("expires"),
                    }
                )

    collected.sort(key=lambda a: sev_rank.get(a["severity"], 4))
    return collected[:6]


def build_corridor_heatmap(
    routes: list[dict],
    forecast_map: dict[tuple[float, float], dict],
    departure_utc: datetime,
    load_weight_lb: float,
    step_deg: float = 0.1,
    forecast_days: int = 4,
    max_points: int = 75,
) -> dict:
    """
    Build 0 to 48-hour corridor heatmap frames anchored strictly at `departure_utc`
    (hours +0h through +48h from departure), reusing already-fetched forecasts.
    """
    if departure_utc.tzinfo is None:
        departure_utc = departure_utc.replace(tzinfo=UTC)
    else:
        departure_utc = departure_utc.astimezone(UTC)

    anchor_dt = departure_utc

    corridor_pts: list[tuple[float, float]] = []
    seen_grid: set[tuple[float, float]] = set()

    def add_pt(lat: float, lon: float) -> None:
        if len(corridor_pts) >= max_points:
            return
        k = weather_grid_key(lat, lon, step_deg)
        if k not in seen_grid:
            seen_grid.add(k)
            corridor_pts.append(k)

    for rt in routes:
        cps = rt.get("checkpoints", [])
        step = max(1, len(cps) // 22)
        for cp in cps[::step]:
            add_pt(cp["lat"], cp["lon"])
        if cps:
            add_pt(cps[-1]["lat"], cps[-1]["lon"])

    missing = [pt for pt in corridor_pts if pt not in forecast_map]
    if missing:
        with contextlib.suppress(WeatherError):
            forecast_map.update(
                fetch_forecasts_for_points(missing, forecast_days=forecast_days, step_deg=step_deg)
            )

    valid_pts = [pt for pt in corridor_pts if pt in forecast_map]
    level_weights = {0: 0.08, 1: 0.35, 2: 0.62, 3: 0.85, 4: 1.0}

    hours: list[dict] = []
    for h in range(49):
        target = anchor_dt + timedelta(hours=h)
        cells: list[list] = []
        for pt in valid_pts:
            wx = lookup_eta_weather(forecast_map[pt], target, is_destination=False)
            if wx is None:
                continue
            eval_res = evaluate_checkpoint_weather(
                wx["wind_mph"], wx["rain_in_hr"], wx["snow_in_hr"], load_weight_lb
            )
            base_w = level_weights[int(eval_res.level)]
            if int(eval_res.level) == 0:
                base_w = round(0.05 + min(0.18, (wx["wind_mph"] / 25.0) * 0.16), 2)
            cells.append(
                [
                    pt[0],
                    pt[1],
                    base_w,
                    int(eval_res.level),
                    wx["wind_mph"],
                    wx["rain_in_hr"],
                    wx["snow_in_hr"],
                    wx.get("wind_dir"),
                ]
            )
        hours.append(
            {
                "hour_offset": h,
                "timestamp_utc": target.isoformat().replace("+00:00", "Z"),
                "cells": cells,
            }
        )

    return {
        "anchor_utc": anchor_dt.isoformat().replace("+00:00", "Z"),
        "anchor_kind": "departure",
        "point_count": len(valid_pts),
        "hours": hours,
    }
