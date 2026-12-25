"""
Truck Routing Adapter (Server-Side Keys, Strict Truck-Only Policy).

NEVER passes off car routes as truck routes:
- If `TOMTOM_API_KEY` env var is present: uses TomTom Commercial Truck Routing
  (`travelMode=truck`, `maxAlternatives=2`, gross weight in kg, unlimited US distance).
- Otherwise (default keyless): uses Valhalla FOSSGIS (`costing="truck"`, `alternates=2`,
  `X-Client-Id` header per FOSSGIS etiquette).
  - If `<3` alternatives are returned (e.g. I-70 Denver -> Kansas City), generates real
    truck highway detours using perpendicular `through` waypoints.
  - If straight-line distance exceeds Valhalla FOSSGIS's 1,500 km (~932 mi) single-request
    cap (e.g. LA -> NYC), chains `<650 mi` truck-routed hops per corridor so every mile
    remains 100% truck-routed.
- If truck routing fails or is unreachable, raises RoutingError honestly (never falls
  back to car-only OSRM).
"""

from __future__ import annotations

import hashlib
import math
import os
import time
import httpx
from django.core.cache import cache

from routing.checkpoints import decode_polyline, haversine_miles

VALHALLA_URL = "https://valhalla1.openstreetmap.de/route"
TOMTOM_ROUTE_URL = "https://api.tomtom.com/routing/1/calculateRoute"
VALHALLA_HEADERS = {
    "User-Agent": "SpotterWeatherTruckRouting/1.0",
    "X-Client-Id": "spotter-weather-truck-routing",
}


class RoutingError(Exception):
    pass


def _route_cache_key(
    origin: tuple[float, float], dest: tuple[float, float], load_weight_lb: float
) -> str:
    payload = f"{origin[0]:.4f},{origin[1]:.4f}->{dest[0]:.4f},{dest[1]:.4f}|w={int(round(load_weight_lb, -3))}"
    return "truck_routes:" + hashlib.sha256(payload.encode("utf-8")).hexdigest()[:24]


def _is_duplicate_route(candidate: dict, existing: list[dict]) -> bool:
    c_mid = candidate["midpoint"]
    c_dist = candidate["distance_miles"]
    for ex in existing:
        dist_diff = abs(c_dist - ex["distance_miles"])
        mid_diff = haversine_miles(c_mid, ex["midpoint"])
        if dist_diff < 2.0 and mid_diff < 3.0:
            return True
    return False


def _gross_weight_kg(load_weight_lb: float) -> tuple[int, float]:
    gross_lb = min(80000.0, 35000.0 + max(0.0, float(load_weight_lb)))
    gross_kg = int(round(gross_lb * 0.453592))
    gross_tons = round(gross_kg / 1000.0, 2)
    return gross_kg, gross_tons


# ---------------------------------------------------------------------------
# TomTom Truck Adapter (activated when TOMTOM_API_KEY is configured)
# ---------------------------------------------------------------------------
def _fetch_tomtom_truck_routes(
    origin: tuple[float, float],
    dest: tuple[float, float],
    load_weight_lb: float,
    api_key: str,
) -> list[dict]:
    gross_kg, _ = _gross_weight_kg(load_weight_lb)
    coords_path = f"{origin[0]:.5f},{origin[1]:.5f}:{dest[0]:.5f},{dest[1]:.5f}"
    url = f"{TOMTOM_ROUTE_URL}/{coords_path}/json"
    params = {
        "key": api_key,
        "travelMode": "truck",
        "maxAlternatives": 2,
        "vehicleWeight": gross_kg,
        "vehicleHeight": 4.11,
        "vehicleWidth": 2.59,
        "vehicleLength": 21.3,
        "vehicleCommercial": "true",
        "routeRepresentation": "polyline",
        "computeTravelTimeFor": "all",
    }
    with httpx.Client(timeout=25.0) as client:
        resp = client.get(url, params=params)
        if resp.status_code != 200:
            return []
        data = resp.json()

    routes: list[dict] = []
    for idx, rt in enumerate(data.get("routes", [])[:3], start=1):
        summary = rt.get("summary", {})
        legs = rt.get("legs", [])
        pts: list[tuple[float, float]] = []
        for leg in legs:
            for p in leg.get("points", []):
                pts.append((float(p["latitude"]), float(p["longitude"])))
        if len(pts) < 2:
            continue
        routes.append(
            {
                "name": f"Route {idx}",
                "coords": pts,
                "midpoint": pts[len(pts) // 2],
                "distance_miles": float(summary.get("lengthInMeters", 0.0)) / 1609.344,
                "duration_seconds": float(summary.get("travelTimeInSeconds", 0.0)),
                "provider": "tomtom_truck",
            }
        )
    return routes


# ---------------------------------------------------------------------------
# Valhalla Truck Adapter (keyless FOSSGIS default)
# ---------------------------------------------------------------------------
def _valhalla_post(client: httpx.Client, payload: dict) -> dict | None:
    for attempt in range(2):
        try:
            resp = client.post(VALHALLA_URL, json=payload)
            if resp.status_code == 200:
                return resp.json()
            if resp.status_code in (429, 502, 503, 504) and attempt == 0:
                time.sleep(0.8)
                continue
            return None
        except httpx.HTTPError:
            if attempt == 0:
                time.sleep(0.5)
                continue
            return None
    return None


def _extract_valhalla_trip(trip: dict, label: str) -> dict | None:
    legs = trip.get("legs") or []
    summary = trip.get("summary") or {}
    if not legs:
        return None
    coords: list[tuple[float, float]] = []
    for leg in legs:
        leg_pts = decode_polyline(leg.get("shape", ""), precision=6)
        if coords and leg_pts and coords[-1] == leg_pts[0]:
            coords.extend(leg_pts[1:])
        else:
            coords.extend(leg_pts)
    if len(coords) < 2:
        return None
    return {
        "name": label,
        "coords": coords,
        "midpoint": coords[len(coords) // 2],
        "distance_miles": float(summary.get("length", 0.0)),
        "duration_seconds": float(summary.get("time", 0.0)),
        "provider": "valhalla_truck",
    }


def _perpendicular_offset_points(
    origin: tuple[float, float], dest: tuple[float, float], midpoint: tuple[float, float]
) -> list[tuple[float, float]]:
    dlat = dest[0] - origin[0]
    dlon = dest[1] - origin[1]
    chord = math.hypot(dlat, dlon) or 1.0
    plat = -dlon / chord
    plon = dlat / chord
    offsets = [
        max(0.45, min(1.8, chord * 0.14)),
        -max(0.45, min(1.8, chord * 0.14)),
        max(0.90, min(2.8, chord * 0.24)),
        -max(0.90, min(2.8, chord * 0.24)),
    ]
    pts: list[tuple[float, float]] = []
    for scale in offsets:
        wlat = max(24.0, min(49.5, midpoint[0] + plat * scale))
        wlon = max(-125.0, min(-66.5, midpoint[1] + plon * scale))
        pts.append((round(wlat, 4), round(wlon, 4)))
    return pts


def _route_valhalla_hops(
    client: httpx.Client,
    waypoints: list[tuple[float, float]],
    costing_options: dict | None,
    label: str,
) -> dict | None:
    """Route consecutive <900 mi truck hops individually and stitch into one truck route."""
    all_coords: list[tuple[float, float]] = []
    total_mi = 0.0
    total_sec = 0.0

    for a, b in zip(waypoints[:-1], waypoints[1:]):
        payload: dict = {
            "locations": [
                {"lat": a[0], "lon": a[1], "radius": 35000},
                {"lat": b[0], "lon": b[1], "radius": 35000},
            ],
            "costing": "truck",
            "units": "miles",
        }
        if costing_options:
            payload["costing_options"] = costing_options
        data = _valhalla_post(client, payload)
        if not data or "trip" not in data:
            # Retry once without weight restrictions in case an interpolated hop hit a rural road
            payload.pop("costing_options", None)
            data = _valhalla_post(client, payload)
        if not data or "trip" not in data:
            return None
        leg = _extract_valhalla_trip(data["trip"], label)
        if not leg:
            return None
        if all_coords and leg["coords"][0] == all_coords[-1]:
            all_coords.extend(leg["coords"][1:])
        else:
            all_coords.extend(leg["coords"])
        total_mi += leg["distance_miles"]
        total_sec += leg["duration_seconds"]
        time.sleep(0.15)  # Respect FOSSGIS fair-use pacing

    if len(all_coords) < 2:
        return None
    return {
        "name": label,
        "coords": all_coords,
        "midpoint": all_coords[len(all_coords) // 2],
        "distance_miles": total_mi,
        "duration_seconds": total_sec,
        "provider": "valhalla_truck_multihop",
    }


def _fetch_valhalla_long_corridors(
    client: httpx.Client,
    origin: tuple[float, float],
    dest: tuple[float, float],
    chord_miles: float,
    costing_options: dict,
) -> list[dict]:
    """
    When chord > ~800 mi (exceeding Valhalla FOSSGIS's 1,500 km single-path limit),
    split into N truck-routed hops across central, northern, and southern corridor shifts.
    """
    num_hops = max(2, min(5, int(math.ceil(chord_miles / 620.0))))
    dlat = dest[0] - origin[0]
    dlon = dest[1] - origin[1]
    chord_deg = math.hypot(dlat, dlon) or 1.0
    plat = -dlon / chord_deg
    plon = dlat / chord_deg

    # Build 3 corridor shifts: 0 (central), +shift (north/east), -shift (south/west)
    shift_deg = max(1.2, min(3.2, chord_deg * 0.08))
    corridor_shifts = [0.0, shift_deg, -shift_deg]
    routes: list[dict] = []

    for idx, shift in enumerate(corridor_shifts, start=1):
        wps = [origin]
        for k in range(1, num_hops):
            frac = k / num_hops
            # Taper perpendicular bow toward endpoints
            bow = math.sin(math.pi * frac) * shift
            lat = max(24.5, min(49.0, origin[0] + dlat * frac + plat * bow))
            lon = max(-124.5, min(-67.0, origin[1] + dlon * frac + plon * bow))
            wps.append((round(lat, 4), round(lon, 4)))
        wps.append(dest)

        rt = _route_valhalla_hops(client, wps, costing_options, f"Route {idx}")
        if rt and not _is_duplicate_route(rt, routes):
            routes.append(rt)

    return routes


def _fetch_valhalla_truck_routes(
    origin: tuple[float, float], dest: tuple[float, float], load_weight_lb: float
) -> list[dict]:
    _, gross_tons = _gross_weight_kg(load_weight_lb)
    base_costing = {
        "truck": {
            "weight": gross_tons,
            "height": 4.11,
            "width": 2.59,
            "length": 21.3,
        }
    }
    chord_miles = haversine_miles(origin, dest)

    with httpx.Client(timeout=25.0, headers=VALHALLA_HEADERS) as client:
        # Handle ultra-long US cross-country routes (>780 mi chord) via multi-hop truck routing
        if chord_miles > 780.0:
            long_routes = _fetch_valhalla_long_corridors(
                client, origin, dest, chord_miles, base_costing
            )
            if long_routes:
                return long_routes

        data = _valhalla_post(
            client,
            {
                "locations": [
                    {"lat": origin[0], "lon": origin[1]},
                    {"lat": dest[0], "lon": dest[1]},
                ],
                "costing": "truck",
                "costing_options": base_costing,
                "alternates": 2,
                "units": "miles",
            },
        )
        # Retry without weight limit if heavy weight blocked local endpoint access
        if not data or "trip" not in data:
            data = _valhalla_post(
                client,
                {
                    "locations": [
                        {"lat": origin[0], "lon": origin[1]},
                        {"lat": dest[0], "lon": dest[1]},
                    ],
                    "costing": "truck",
                    "alternates": 2,
                    "units": "miles",
                },
            )

        if not data or "trip" not in data:
            # Final attempt: if road path >932 mi even though chord <=780 mi, split in 2 hops
            return _fetch_valhalla_long_corridors(
                client, origin, dest, max(800.0, chord_miles * 1.25), base_costing
            )

        routes: list[dict] = []
        primary = _extract_valhalla_trip(data["trip"], "Route 1")
        if primary:
            routes.append(primary)

        for alt in data.get("alternates", []):
            alt_trip = alt.get("trip") if isinstance(alt, dict) else None
            if not alt_trip:
                continue
            parsed = _extract_valhalla_trip(alt_trip, f"Route {len(routes) + 1}")
            if parsed and not _is_duplicate_route(parsed, routes):
                routes.append(parsed)

        if len(routes) < 3 and routes:
            mid = routes[0]["midpoint"]
            for wp in _perpendicular_offset_points(origin, dest, mid):
                if len(routes) >= 3:
                    break
                alt_data = _valhalla_post(
                    client,
                    {
                        "locations": [
                            {"lat": origin[0], "lon": origin[1]},
                            {"lat": wp[0], "lon": wp[1], "type": "through", "radius": 45000},
                            {"lat": dest[0], "lon": dest[1]},
                        ],
                        "costing": "truck",
                        "alternates": 0,
                        "units": "miles",
                    },
                )
                if alt_data and "trip" in alt_data:
                    parsed = _extract_valhalla_trip(
                        alt_data["trip"], f"Route {len(routes) + 1}"
                    )
                    if parsed and not _is_duplicate_route(parsed, routes):
                        routes.append(parsed)

    return routes[:3]


def fetch_three_truck_routes(
    origin: tuple[float, float], dest: tuple[float, float], load_weight_lb: float
) -> tuple[list[dict], list[str]]:
    """
    Fetch up to 3 genuinely distinct truck routes using server-configured truck adapters.
    Never falls back to car-only routing.
    """
    chord_miles = haversine_miles(origin, dest)
    if chord_miles < 0.25:
        raise RoutingError("Origin and destination refer to the same location.")

    key = _route_cache_key(origin, dest, load_weight_lb)
    cached = cache.get(key)
    if cached is not None:
        return cached

    warnings: list[str] = []
    routes: list[dict] = []

    tomtom_key = os.environ.get("TOMTOM_API_KEY", "").strip()
    if tomtom_key:
        routes = _fetch_tomtom_truck_routes(origin, dest, load_weight_lb, tomtom_key)
        if not routes:
            warnings.append(
                "TomTom truck routing returned no routes; switched to Valhalla truck routing."
            )

    if not routes:
        routes = _fetch_valhalla_truck_routes(origin, dest, load_weight_lb)

    if not routes:
        raise RoutingError(
            "No drivable commercial truck route could be found between these locations, or the truck routing service is temporarily unavailable."
        )

    if len(routes) < 3:
        warnings.append(
            f"Only {len(routes)} distinct truck corridor(s) could be generated for this origin/destination pair."
        )

    for idx, rt in enumerate(routes, start=1):
        rt["id"] = f"route_{idx}"
        rt["name"] = f"Route {idx}"

    result = (routes, warnings)
    cache.set(key, result, timeout=600)
    return result
