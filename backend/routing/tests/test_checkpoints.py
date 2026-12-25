from datetime import datetime, timezone

from routing.checkpoints import build_checkpoints, build_colored_segments, decode_polyline


def test_decode_polyline_precision_6():
    # Encode/verify two points manually known to decode cleanly
    pts = decode_polyline("}_seK~_~yU??", precision=6)
    assert len(pts) == 2


def test_build_checkpoints_spacing_and_eta():
    # Straight line ~69 miles along longitude ~0 -> 1 deg lat
    coords = [(39.0, -100.0), (40.0, -100.0)]
    dep = datetime(2026, 12, 26, 12, 0, tzinfo=timezone.utc)
    cps = build_checkpoints(coords, total_miles=69.0, total_seconds=3600.0, departure_utc=dep, spacing_miles=25.0)
    markers = [c["mile_marker"] for c in cps]
    assert markers == [0.0, 25.0, 50.0, 69.0]
    assert cps[0]["eta_utc"] == "2026-12-26T12:00:00Z"
    assert cps[-1]["eta_utc"] == "2026-12-26T13:00:00Z"
    assert abs(sum(c["segment_miles"] for c in cps) - 69.0) < 0.05


def test_build_checkpoints_very_short_trip():
    coords = [(39.0, -100.0), (39.03, -100.0)]
    dep = datetime(2026, 12, 26, 12, 0, tzinfo=timezone.utc)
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
