import itertools
from datetime import UTC, datetime
from zoneinfo import ZoneInfo

from routing.adapters.routing_adapter import _has_absurd_backtrack, _is_duplicate_route, _slerp_waypoints
from routing.checkpoints import build_checkpoints, build_colored_segments, decode_polyline


def test_decode_polyline_precision_6():
    # Encode/verify two points manually known to decode cleanly
    pts = decode_polyline("}_seK~_~yU??", precision=6)
    assert len(pts) == 2


def test_build_checkpoints_spacing_and_eta():
    # Straight line ~69 miles along longitude ~0 -> 1 deg lat
    coords = [(39.0, -100.0), (40.0, -100.0)]
    dep = datetime(2026, 12, 26, 12, 0, tzinfo=UTC)
    cps = build_checkpoints(coords, total_miles=69.0, total_seconds=3600.0, departure_utc=dep, spacing_miles=25.0)
    markers = [c["mile_marker"] for c in cps]
    assert markers == [0.0, 25.0, 50.0, 69.0]
    assert cps[0]["eta_utc"] == "2026-12-26T12:00:00Z"
    assert cps[-1]["eta_utc"] == "2026-12-26T13:00:00Z"
    assert abs(sum(c["segment_miles"] for c in cps) - 69.0) < 0.05


def test_build_checkpoints_very_short_trip():
    coords = [(39.0, -100.0), (39.03, -100.0)]
    dep = datetime(2026, 12, 26, 12, 0, tzinfo=UTC)
    cps = build_checkpoints(coords, total_miles=2.1, total_seconds=180.0, departure_utc=dep, spacing_miles=25.0)
    assert [c["mile_marker"] for c in cps] == [0.0, 2.1]
    assert cps[0]["is_origin"] is True
    assert cps[-1]["is_destination"] is True


def test_colored_segments_split_by_checkpoint_risk():
    coords = [(39.0 + i * 0.1, -100.0) for i in range(11)]
    cps = [
        {"mile_marker": 0.0, "risk_level": 0, "risk_label": "Low"},
        {"mile_marker": 35.0, "risk_level": 3, "risk_label": "Severe"},
        {"mile_marker": 69.0, "risk_level": 0, "risk_label": "Low"},
    ]
    segs = build_colored_segments(coords, total_miles=69.0, checkpoints=cps)
    levels = [s["properties"]["risk_level"] for s in segs]
    assert 3 in levels
    assert 0 in levels


def test_slerp_waypoints_and_backtrack_guard():
    wps = _slerp_waypoints((34.0522, -118.2437), (40.7128, -74.0060), num_hops=4, bow_deg=0.0)
    assert len(wps) == 5
    # Should move monotonically east from LA (-118.24) to NYC (-74.00)
    lons = [p[1] for p in wps]
    assert lons == sorted(lons)

    # Normal forward coordinates pass
    assert _has_absurd_backtrack(wps, wps[0], wps[-1]) is False
    # Sharp reverse loop is caught as absurd backtrack
    looped = [(34.0, -118.0), (36.0, -100.0), (35.0, -112.0), (40.7, -74.0)]
    assert _has_absurd_backtrack(looped, looped[0], looped[-1]) is True


def test_cross_timezone_and_dst_transition_etas_stay_monotonic_utc():
    # US Spring-Forward DST (2026-03-08 02:00 EST -> 03:00 EDT = 07:00 UTC)
    # Depart 2026-03-08 01:30 EST (06:30 UTC), 2h drive across US East/Central
    coords = [(40.71, -74.00), (40.44, -80.00)]
    dep_spring = datetime(2026, 3, 8, 6, 30, tzinfo=UTC)
    cps_spring = build_checkpoints(coords, total_miles=100.0, total_seconds=7200.0, departure_utc=dep_spring, spacing_miles=50.0)
    etas_spring = [datetime.fromisoformat(c["eta_utc"]) for c in cps_spring]
    assert etas_spring[0].isoformat().replace("+00:00", "Z") == "2026-03-08T06:30:00Z"
    assert etas_spring[1].isoformat().replace("+00:00", "Z") == "2026-03-08T07:30:00Z"
    assert etas_spring[2].isoformat().replace("+00:00", "Z") == "2026-03-08T08:30:00Z"
    assert etas_spring[0].astimezone(ZoneInfo("America/New_York")).strftime("%H:%M %Z") == "01:30 EST"
    assert etas_spring[2].astimezone(ZoneInfo("America/New_York")).strftime("%H:%M %Z") == "04:30 EDT"

    # US Fall-Back DST (2026-11-01 02:00 EDT -> 01:00 EST = 06:00 UTC)
    dep_fall = datetime(2026, 11, 1, 5, 30, tzinfo=UTC)
    cps_fall = build_checkpoints(coords, total_miles=100.0, total_seconds=7200.0, departure_utc=dep_fall, spacing_miles=50.0)
    etas_fall = [datetime.fromisoformat(c["eta_utc"]) for c in cps_fall]
    assert [int((b - a).total_seconds()) for a, b in itertools.pairwise(etas_fall)] == [3600, 3600]
    assert etas_fall[0].astimezone(ZoneInfo("America/New_York")).strftime("%Z") == "EDT"
    assert etas_fall[2].astimezone(ZoneInfo("America/New_York")).strftime("%Z") == "EST"


def test_long_corridor_duplicate_detection():
    base = {"midpoint": (39.0, -95.0), "distance_miles": 1000.0}
    near_dup = {"midpoint": (39.05, -94.95), "distance_miles": 1005.0}
    distinct = {"midpoint": (41.2, -96.0), "distance_miles": 1045.0}
    assert _is_duplicate_route(near_dup, [base]) is True
    assert _is_duplicate_route(distinct, [base]) is False
