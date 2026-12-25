"""
Route geometry decoding, distance calculation, checkpoint sampling, and ETA estimation.
"""

from __future__ import annotations

import math
from datetime import datetime, timedelta, timezone

from routing.risk_engine import compute_segment_miles

EARTH_RADIUS_MILES = 3958.7613


def decode_polyline(encoded: str, precision: int = 6) -> list[tuple[float, float]]:
    """
    Decode an encoded polyline into a list of (lat, lon) tuples.
    Valhalla uses precision=6; OSRM/Google use precision=5.
    """
    if not encoded:
        return []
    inv = 1.0 / (10**precision)
    decoded: list[tuple[float, float]] = []
    previous = [0, 0]
    i = 0
    length = len(encoded)
    while i < length:
        ll = [0, 0]
        for j in range(2):
            shift = 0
            byte = 0x20
            while byte >= 0x20 and i < length:
                byte = ord(encoded[i]) - 63
                i += 1
                ll[j] |= (byte & 0x1F) << shift
                shift += 5
            res = ~(ll[j] >> 1) if (ll[j] & 1) else (ll[j] >> 1)
            previous[j] += res
        decoded.append((previous[0] * inv, previous[1] * inv))
    return decoded


def haversine_miles(a: tuple[float, float], b: tuple[float, float]) -> float:
    lat1, lon1 = math.radians(a[0]), math.radians(a[1])
    lat2, lon2 = math.radians(b[0]), math.radians(b[1])
    dlat = lat2 - lat1
    dlon = lon2 - lon1
    h = (
        math.sin(dlat / 2.0) ** 2
        + math.cos(lat1) * math.cos(lat2) * math.sin(dlon / 2.0) ** 2
    )
    return 2.0 * EARTH_RADIUS_MILES * math.asin(min(1.0, math.sqrt(h)))


def build_checkpoints(
    coords_lat_lon: list[tuple[float, float]],
    total_miles: float,
    total_seconds: float,
    departure_utc: datetime,
    spacing_miles: float = 25.0,
) -> list[dict]:
    """
    Sample checkpoints along the route polyline every `spacing_miles` (10, 25, or 50),
    always including mile 0 (Origin) and mile `total_miles` (Destination).
    """
    if not coords_lat_lon:
        return []

    if departure_utc.tzinfo is None:
        departure_utc = departure_utc.replace(tzinfo=timezone.utc)
    else:
        departure_utc = departure_utc.astimezone(timezone.utc)

    cum_raw = [0.0]
    for i in range(1, len(coords_lat_lon)):
        cum_raw.append(
            cum_raw[-1] + haversine_miles(coords_lat_lon[i - 1], coords_lat_lon[i])
        )

    raw_total = cum_raw[-1]
    effective_total = max(0.0, float(total_miles))

    if len(coords_lat_lon) == 1 or raw_total <= 1e-6 or effective_total <= 0.05:
        eta = departure_utc + timedelta(seconds=max(0.0, total_seconds))
        return [
            {
                "index": 0,
                "mile_marker": 0.0,
                "segment_miles": round(effective_total, 2),
                "lat": round(coords_lat_lon[0][0], 5),
                "lon": round(coords_lat_lon[0][1], 5),
                "eta_utc": eta.isoformat().replace("+00:00", "Z"),
                "hours_from_departure": round(max(0.0, total_seconds) / 3600.0, 2),
                "is_origin": True,
                "is_destination": True,
            }
        ]

    scale = effective_total / raw_total
    targets = [0.0]
    cursor = float(spacing_miles)
    while cursor < effective_total:
        targets.append(cursor)
        cursor += float(spacing_miles)
    # Include destination if not already essentially at the last checkpoint
    if effective_total - targets[-1] > 0.25:
        targets.append(effective_total)
    else:
        targets[-1] = effective_total

    seg_miles = compute_segment_miles(targets, effective_total)

    checkpoints: list[dict] = []
    poly_idx = 0
    for idx, mile in enumerate(targets):
        raw_target = mile / scale
        while poly_idx < len(cum_raw) - 2 and cum_raw[poly_idx + 1] < raw_target:
            poly_idx += 1
        seg_len = cum_raw[poly_idx + 1] - cum_raw[poly_idx]
        frac = (
            max(0.0, min(1.0, (raw_target - cum_raw[poly_idx]) / seg_len))
            if seg_len > 1e-9
            else 0.0
        )
        lat = coords_lat_lon[poly_idx][0] + frac * (
            coords_lat_lon[poly_idx + 1][0] - coords_lat_lon[poly_idx][0]
        )
        lon = coords_lat_lon[poly_idx][1] + frac * (
            coords_lat_lon[poly_idx + 1][1] - coords_lat_lon[poly_idx][1]
        )
        progress = mile / effective_total if effective_total > 0 else 0.0
        eta_sec = progress * max(0.0, float(total_seconds))
        eta_dt = departure_utc + timedelta(seconds=eta_sec)
        checkpoints.append(
            {
                "index": idx,
                "mile_marker": round(mile, 1),
                "segment_miles": round(seg_miles[idx], 2),
                "lat": round(lat, 5),
                "lon": round(lon, 5),
                "eta_utc": eta_dt.isoformat().replace("+00:00", "Z"),
                "hours_from_departure": round(eta_sec / 3600.0, 2),
                "is_origin": idx == 0,
                "is_destination": idx == len(targets) - 1,
            }
        )
    return checkpoints


def simplify_geojson_line(
    coords_lat_lon: list[tuple[float, float]], max_points: int = 500
) -> list[list[float]]:
    """
    Downsample polyline to <= max_points [lon, lat] pairs for smooth WebGL rendering
    while always preserving exact start and end coordinates.
    """
    n = len(coords_lat_lon)
    if n == 0:
        return []
    if n <= max_points:
        return [[round(lon, 5), round(lat, 5)] for lat, lon in coords_lat_lon]

    step = (n - 1) / (max_points - 1)
    indices = [int(round(i * step)) for i in range(max_points - 1)] + [n - 1]
    return [[round(coords_lat_lon[i][1], 5), round(coords_lat_lon[i][0], 5)] for i in indices]


def build_colored_segments(
    coords_lat_lon: list[tuple[float, float]],
    total_miles: float,
    checkpoints: list[dict],
) -> list[dict]:
    """
    Split the route polyline into GeoJSON-ready line segments colored by the nearest
    checkpoint's risk level so even a short Severe/No Travel stretch stands out on the map.
    """
    if len(coords_lat_lon) < 2 or not checkpoints:
        return []

    # First downsample geometry moderately (~350 pts) for snappy map segments
    step = max(1, len(coords_lat_lon) // 350)
    sampled = coords_lat_lon[::step]
    if sampled[-1] != coords_lat_lon[-1]:
        sampled.append(coords_lat_lon[-1])

    cum = [0.0]
    for i in range(1, len(sampled)):
        cum.append(cum[-1] + haversine_miles(sampled[i - 1], sampled[i]))
    raw_total = cum[-1] or 1.0
    scale = (total_miles / raw_total) if total_miles > 0 else 1.0

    def nearest_cp_risk(mile_pos: float) -> tuple[int, str]:
        best_cp = min(checkpoints, key=lambda c: abs(c["mile_marker"] - mile_pos))
        lvl = best_cp.get("risk_level")
        if lvl is None:
            return -1, "Unknown"
        return int(lvl), str(best_cp.get("risk_label", "Low"))

    features: list[dict] = []
    cur_coords: list[list[float]] = [[round(sampled[0][1], 5), round(sampled[0][0], 5)]]
    mid_mile_0 = (cum[1] * scale) * 0.5
    cur_lvl, cur_lbl = nearest_cp_risk(mid_mile_0)

    for i in range(1, len(sampled)):
        mid_mile = ((cum[i - 1] + cum[i]) * 0.5) * scale
        lvl, lbl = nearest_cp_risk(mid_mile)
        pt = [round(sampled[i][1], 5), round(sampled[i][0], 5)]
        if lvl == cur_lvl:
            cur_coords.append(pt)
        else:
            cur_coords.append(pt)
            features.append(
                {
                    "type": "Feature",
                    "properties": {"risk_level": cur_lvl, "risk_label": cur_lbl},
                    "geometry": {"type": "LineString", "coordinates": cur_coords},
                }
            )
            cur_coords = [pt]
            cur_lvl, cur_lbl = lvl, lbl

    if len(cur_coords) >= 2:
        features.append(
            {
                "type": "Feature",
                "properties": {"risk_level": cur_lvl, "risk_label": cur_lbl},
                "geometry": {"type": "LineString", "coordinates": cur_coords},
            }
        )
    return features
