from routing.risk_engine import (
    RiskLevel,
    classify_rain,
    classify_snow,
    classify_wind,
    compute_segment_miles,
    evaluate_checkpoint_weather,
    rank_and_explain_routes,
    summarize_best_departure_windows,
    summarize_route_risk,
)


def test_wind_exact_master_boundaries():
    assert classify_wind(0.0) == RiskLevel.LOW
    assert classify_wind(24.9) == RiskLevel.LOW
    assert classify_wind(24.99) == RiskLevel.LOW
    assert classify_wind(25.0) == RiskLevel.MODERATE
    assert classify_wind(34.9) == RiskLevel.MODERATE
    assert classify_wind(34.99) == RiskLevel.MODERATE
    assert classify_wind(35.0) == RiskLevel.HIGH
    assert classify_wind(44.9) == RiskLevel.HIGH
    assert classify_wind(44.99) == RiskLevel.HIGH
    assert classify_wind(45.0) == RiskLevel.SEVERE
    assert classify_wind(54.9) == RiskLevel.SEVERE
    assert classify_wind(54.99) == RiskLevel.SEVERE
    assert classify_wind(55.0) == RiskLevel.NO_TRAVEL


def test_rain_exact_master_boundaries():
    assert classify_rain(0.09) == RiskLevel.LOW
    assert classify_rain(0.10) == RiskLevel.MODERATE
    assert classify_rain(0.249) == RiskLevel.MODERATE
    assert classify_rain(0.25) == RiskLevel.HIGH
    assert classify_rain(0.499) == RiskLevel.HIGH
    assert classify_rain(0.50) == RiskLevel.SEVERE
    assert classify_rain(1.00) == RiskLevel.SEVERE
    assert classify_rain(1.01) == RiskLevel.NO_TRAVEL


def test_snow_exact_master_boundaries():
    assert classify_snow(0.49) == RiskLevel.LOW
    assert classify_snow(0.50) == RiskLevel.MODERATE
    assert classify_snow(0.99) == RiskLevel.MODERATE
    assert classify_snow(1.00) == RiskLevel.HIGH
    assert classify_snow(1.99) == RiskLevel.HIGH
    assert classify_snow(2.00) == RiskLevel.SEVERE
    assert classify_snow(3.00) == RiskLevel.SEVERE
    assert classify_snow(3.01) == RiskLevel.NO_TRAVEL


def test_load_weight_escalation_exact_boundaries():
    # High wind (35 to <45): >40,000 lb -> Severe; 40,000 lb exact -> High
    at_40k = evaluate_checkpoint_weather(44.5, 0.0, 0.0, 40000)
    assert at_40k.level == RiskLevel.HIGH
    assert at_40k.load_escalated is False

    over_40k = evaluate_checkpoint_weather(35.0, 0.0, 0.0, 40001)
    assert over_40k.level == RiskLevel.SEVERE
    assert over_40k.load_escalated is True

    # Severe wind (45 to <55): >30,000 lb -> No Travel; 30,000 lb exact -> Severe
    at_30k = evaluate_checkpoint_weather(54.5, 0.0, 0.0, 30000)
    assert at_30k.level == RiskLevel.SEVERE
    assert at_30k.load_escalated is False

    over_30k = evaluate_checkpoint_weather(45.0, 0.0, 0.0, 30001)
    assert over_30k.level == RiskLevel.NO_TRAVEL
    assert over_30k.load_escalated is True

    # >=55 mph -> No Travel for ANY load (even 0 lb)
    empty_55 = evaluate_checkpoint_weather(55.0, 0.0, 0.0, 0)
    assert empty_55.level == RiskLevel.NO_TRAVEL


def test_worst_condition_wins():
    res = evaluate_checkpoint_weather(10.0, 0.60, 0.2, 20000)
    assert res.level == RiskLevel.SEVERE
    assert res.dominant_factor == "rain"

    res_snow = evaluate_checkpoint_weather(30.0, 0.15, 3.2, 20000)
    assert res_snow.level == RiskLevel.NO_TRAVEL
    assert res_snow.dominant_factor == "snow"


def test_segment_miles_preserve_total_distance():
    segs = compute_segment_miles([0.0, 25.0, 50.0, 62.0], 62.0)
    assert abs(sum(segs) - 62.0) < 1e-6
    assert segs == [12.5, 25.0, 18.5, 6.0]

    single = compute_segment_miles([0.0], 4.2)
    assert single == [4.2]


def test_ranking_strict_lexicographic_order():
    r_notravel = {
        "id": "r1",
        "name": "Route 1",
        "summary": summarize_route_risk(
            [
                {"segment_miles": 90.0, "risk_level": RiskLevel.LOW},
                {"segment_miles": 10.0, "risk_level": RiskLevel.NO_TRAVEL},
            ],
            total_miles=100.0,
            duration_minutes=90.0,
        ),
    }
    r_severe = {
        "id": "r2",
        "name": "Route 2",
        "summary": summarize_route_risk(
            [
                {"segment_miles": 50.0, "risk_level": RiskLevel.LOW},
                {"segment_miles": 50.0, "risk_level": RiskLevel.SEVERE},
            ],
            total_miles=100.0,
            duration_minutes=120.0,
        ),
    }
    r_high = {
        "id": "r3",
        "name": "Route 3",
        "summary": summarize_route_risk(
            [
                {"segment_miles": 70.0, "risk_level": RiskLevel.LOW},
                {"segment_miles": 30.0, "risk_level": RiskLevel.HIGH},
            ],
            total_miles=100.0,
            duration_minutes=150.0,
        ),
    }

    res = rank_and_explain_routes([r_notravel, r_severe, r_high])
    assert [r["id"] for r in res["ranked_routes"]] == ["r3", "r2", "r1"]
    assert res["recommended_route_id"] == "r3"
    assert res["all_routes_no_travel"] is False
    assert "Fewest Severe miles" in res["deciding_rule"]


def test_unknown_weather_never_treated_as_low_or_safe():
    r_unknown = {
        "id": "r_unk",
        "name": "Route Unknown",
        "summary": summarize_route_risk(
            [{"segment_miles": 100.0, "risk_level": None}],
            total_miles=100.0,
            duration_minutes=80.0,
        ),
    }
    r_clear = {
        "id": "r_clr",
        "name": "Route Clear",
        "summary": summarize_route_risk(
            [{"segment_miles": 100.0, "risk_level": RiskLevel.LOW}],
            total_miles=100.0,
            duration_minutes=95.0,
        ),
    }
    assert r_unknown["summary"]["unknown_miles"] == 100.0
    assert r_unknown["summary"]["low_miles"] == 0.0
    assert r_unknown["summary"]["max_risk_label"] == "Unknown"

    res = rank_and_explain_routes([r_unknown, r_clear])
    assert res["recommended_route_id"] == "r_clr"
    assert res["any_route_unknown"] is True

    # If the only route has Unknown weather, flag it as NOT verified safe
    only_unk = rank_and_explain_routes([r_unknown])
    assert only_unk["recommended_has_unknown"] is True
    assert "cannot be presented as verified safe" in only_unk["explanation"]


def test_all_routes_no_travel_says_do_not_depart():
    r_a = {
        "id": "ra",
        "name": "Route A",
        "summary": summarize_route_risk(
            [{"segment_miles": 100.0, "risk_level": RiskLevel.NO_TRAVEL}],
            total_miles=100.0,
            duration_minutes=140.0,
        ),
    }
    r_b = {
        "id": "rb",
        "name": "Route B",
        "summary": summarize_route_risk(
            [
                {"segment_miles": 40.0, "risk_level": RiskLevel.LOW},
                {"segment_miles": 60.0, "risk_level": RiskLevel.NO_TRAVEL},
            ],
            total_miles=100.0,
            duration_minutes=180.0,
        ),
    }
    res = rank_and_explain_routes([r_a, r_b])
    assert res["recommended_route_id"] == "rb"
    assert res["all_routes_no_travel"] is True
    assert "Do not depart" in res["explanation"]


def test_best_departure_window_recommends_safer_delay():
    windows = [
        {
            "offset_hours": 0,
            "departure_utc": "2026-12-26T12:00:00Z",
            "complete_forecast": True,
            "best_route_id": "route_1",
            "best_route_name": "Route 1",
            "best_summary": {
                "no_travel_miles": 0.0,
                "severe_miles": 50.0,
                "high_miles": 25.0,
                "avg_risk_score": 1.6,
                "duration_minutes": 150.0,
            },
        },
        {
            "offset_hours": 3,
            "departure_utc": "2026-12-26T15:00:00Z",
            "complete_forecast": True,
            "best_route_id": "route_1",
            "best_route_name": "Route 1",
            "best_summary": {
                "no_travel_miles": 0.0,
                "severe_miles": 0.0,
                "high_miles": 0.0,
                "avg_risk_score": 0.0,
                "duration_minutes": 150.0,
            },
        },
    ]
    res = summarize_best_departure_windows(windows)
    assert res["improves_safety"] is True
    assert res["recommended_offset_hours"] == 3
    assert res["avoided_severe_miles"] == 50.0
    assert res["avoided_high_miles"] == 25.0
    assert "+3h later" in res["summary"]


def test_best_departure_window_keeps_now_when_already_optimal():
    calm = {
        "no_travel_miles": 0.0,
        "severe_miles": 0.0,
        "high_miles": 0.0,
        "avg_risk_score": 0.0,
        "duration_minutes": 150.0,
    }
    windows = [
        {
            "offset_hours": 0,
            "departure_utc": "2026-12-26T12:00:00Z",
            "complete_forecast": True,
            "best_route_id": "route_1",
            "best_route_name": "Route 1",
            "best_summary": calm,
        },
        {
            "offset_hours": 3,
            "departure_utc": "2026-12-26T15:00:00Z",
            "complete_forecast": True,
            "best_route_id": "route_1",
            "best_route_name": "Route 1",
            "best_summary": calm,
        },
    ]
    res = summarize_best_departure_windows(windows)
    assert res["improves_safety"] is False
    assert res["recommended_offset_hours"] == 0
    assert res["contrast_offset_hours"] is None


def test_five_checkpoint_hand_checked_trip_and_contrast_window():
    # Hand-checked 100.0 mi route, spacing 25 mi -> mile markers [0, 25, 50, 75, 100]
    # Segment miles halfway-to-neighbors: [12.5, 25.0, 25.0, 25.0, 12.5] (sum = 100.0)
    # Load = 40,001 lb:
    #   cp0 (0 mi):  wind=24.9, rain=0.09, snow=0.49 -> Low (0)        * 12.5 = 0.0
    #   cp1 (25 mi): wind=25.0, rain=0.00, snow=0.00 -> Moderate (1)   * 25.0 = 25.0
    #   cp2 (50 mi): wind=35.0, rain=0.00, snow=0.00 + >40k -> Severe (3) * 25.0 = 75.0
    #   cp3 (75 mi): wind=10.0, rain=0.25, snow=1.00 -> High (2)       * 25.0 = 50.0
    #   cp4 (100mi): wind=44.9, rain=0.50, snow=2.00 -> Severe (3)     * 12.5 = 37.5
    # Totals: Severe=37.5 mi, High=25.0 mi, Mod=25.0 mi, Low=12.5 mi, NT=0.0 mi
    # Weighted avg risk = (0 + 25 + 75 + 50 + 37.5) / 100.0 = 1.875
    seg_miles = compute_segment_miles([0.0, 25.0, 50.0, 75.0, 100.0], 100.0)
    assert seg_miles == [12.5, 25.0, 25.0, 25.0, 12.5]

    inputs = [
        (24.9, 0.09, 0.49),
        (25.0, 0.00, 0.00),
        (35.0, 0.00, 0.00),
        (10.0, 0.25, 1.00),
        (44.9, 0.50, 2.00),
    ]
    eval_cps = []
    for seg, (w, r, s) in zip(seg_miles, inputs, strict=False):
        res = evaluate_checkpoint_weather(w, r, s, 40001)
        eval_cps.append({"segment_miles": seg, "risk_level": int(res.level), "res": res})

    assert [c["res"].label for c in eval_cps] == ["Low", "Moderate", "Severe", "High", "Severe"]
    summary = summarize_route_risk(eval_cps, total_miles=100.0, duration_minutes=120.0)
    assert summary["no_travel_miles"] == 0.0
    assert summary["severe_miles"] == 37.5
    assert summary["high_miles"] == 25.0
    assert summary["moderate_miles"] == 25.0
    assert summary["low_miles"] == 12.5
    assert summary["avg_risk_score"] == 1.875

    # Calm-today contrast detection when +24h enters High risk
    contrast_windows = [
        {
            "offset_hours": 0,
            "departure_utc": "2026-12-26T12:00:00Z",
            "complete_forecast": True,
            "best_route_id": "route_1",
            "best_route_name": "Route 1",
            "best_summary": {"no_travel_miles": 0.0, "severe_miles": 0.0, "high_miles": 0.0, "avg_risk_score": 0.0, "duration_minutes": 140.0},
        },
        {
            "offset_hours": 24,
            "departure_utc": "2026-12-27T12:00:00Z",
            "complete_forecast": True,
            "best_route_id": "route_1",
            "best_route_name": "Route 1",
            "best_summary": {"no_travel_miles": 0.0, "severe_miles": 0.0, "high_miles": 50.0, "avg_risk_score": 1.24, "duration_minutes": 140.0},
        },
    ]
    c_res = summarize_best_departure_windows(contrast_windows)
    assert c_res["improves_safety"] is False
    assert c_res["contrast_offset_hours"] == 24
    assert "50.0 High mi at +24h" in c_res["contrast_summary"]
