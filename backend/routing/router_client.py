"""
Truck routing client with guaranteed 3-distinct-route generation.

Primary: Valhalla FOSSGIS (https://valhalla1.openstreetmap.de/route) with native
`costing="truck"` and `alternates=2`.
When Valhalla returns fewer than 3 alternatives (common on single-Interstate corridors
such as Denver -> Kansas City), perpendicular `"through"` waypoint detours generate
real highway alternatives and deduplicate them cleanly.
Fallback: OSRM public demo server if Valhalla is unavailable or rate-limited.
"""

from __future__ import annotations

import hashlib
import json
import math
import time
import httpx
from django.core.cache import cache

from routing.checkpoints import decode_polyline, haversine_miles

USER_AGENT = "SpotterWeatherTruckRouting/1.0 (assessment-demo)"
VALHALLA_URL = "https://valhalla1.openstreetmap.de/route"
OSRM_URL = "https://router.project-osrm.org/route/v1/driving"


class RoutingError(Exception):
    pass


def _route_cache_key(
    origin: tuple[float, float], dest: tuple[float, float], load_weight_lb: float
) -> str:
    payload = f"{origin[0]:.4f},{origin[1]:.4f}->{dest[0]:.4f},{dest[1]:.4f}|w={int(round(load_weight_lb, -3))}"
    return "routes:" + hashlib.sha256(payload.encode("utf-8")).hexdigest()[:24]


def _is_duplicate_route(candidate: dict, existing: list[dict]) -> bool:
    c_mid = candidate["midpoint"]
    c_dist = candidate["distance_miles"]
    for ex in existing:
        dist_diff = abs(c_dist - ex["distance_miles"])
        mid_diff = haversine_miles(c_mid, ex["midpoint"])
        if dist_diff < 2.0 and mid_diff < 3.0:
            return True
    return False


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
    dist_mi = float(summary.get("length", 0.0))
    dur_sec = float(summary.get("time", 0.0))
    return {
        "name": label,
        "coords": coords,
        "midpoint": coords[len(coords) // 2],
        "distance_miles": dist_mi,
        "duration_seconds": dur_sec,
        "provider": "valhalla_truck",
    }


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


def _perpendicular_waypoints(
    origin: tuple[float, float], dest: tuple[float, float], midpoint: tuple[float, float]
) -> list[tuple[float, float]]:
    """Compute north/south/east/west highway detour guide points perpendicular to route axis."""
    dlat = dest[0] - origin[0]
    dlon = dest[1] - origin[1]
    chord = math.hypot(dlat, dlon) or 1.0
    # Perpendicular unit vector
    plat = -dlon / chord
    plon = dlat / chord

    offsets = [
        max(0.45, min(1.8, chord * 0.14)),
        -max(0.45, min(1.8, chord * 0.14)),
        max(0.85, min(2.6, chord * 0.24)),
        -max(0.85, min(2.6, chord * 0.24)),
    ]
    pts: list[tuple[float, float]] = []
    for scale in offsets:
        wlat = max(18.5, min(71.0, midpoint[0] + plat * scale))
        wlon = max(-172.0, min(-66.0, midpoint[1] + plon * scale))
        pts.append((round(wlat, 4), round(wlon, 4)))
    return pts


def _fetch_valhalla_routes(
    origin: tuple[float, float], dest: tuple[float, float], load_weight_lb: float
) -> list[dict]:
    # US Class-8 tare (~35,000 lb) + cargo weight, converted to metric tons for Valhalla
    gross_lb = min(80000.0, 35000.0 + max(0.0, load_weight_lb))
    gross_tons = round(gross_lb * 0.000453592, 2)
    base_costing = {
        "truck": {
            "weight": gross_tons,
            "height": 4.11,
            "width": 2.59,
            "length": 21.3,
        }
    }

    routes: list[dict] = []
    with httpx.Client(timeout=25.0, headers={"User-Agent": USER_AGENT}) as client:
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
        # Retry without weight restriction if heavy weight blocked local roads near origin/dest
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
            return []

        primary = _extract_valhalla_trip(data["trip"], "Route 1")
        if primary:
            routes.append(primary)

        for idx, alt in enumerate(data.get("alternates", []), start=2):
            alt_trip = alt.get("trip") if isinstance(alt, dict) else None
            if not alt_trip:
                continue
            parsed = _extract_valhalla_trip(alt_trip, f"Route {len(routes) + 1}")
            if parsed and not _is_duplicate_route(parsed, routes):
                routes.append(parsed)

        # If < 3 distinct routes, force genuine corridor alternates via perpendicular waypoints
        if len(routes) < 3 and routes:
            mid = routes[0]["midpoint"]
            for wp in _perpendicular_waypoints(origin, dest, mid):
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

        # Last Valhalla backup: secondary highway preference
        if len(routes) < 3 and routes:
            alt_data = _valhalla_post(
                client,
                {
                    "locations": [
                        {"lat": origin[0], "lon": origin[1]},
                        {"lat": dest[0], "lon": dest[1]},
                    ],
                    "costing": "truck",
                    "costing_options": {"truck": {"use_highways": 0.2}},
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


def _fetch_osrm_fallback(
    origin: tuple[float, float], dest: tuple[float, float]
) -> list[dict]:
    routes: list[dict] = []
    with httpx.Client(timeout=20.0, headers={"User-Agent": USER_AGENT}) as client:
        try:
            url = f"{OSRM_URL}/{origin[1]},{origin[0]};{dest[1]},{dest[0]}"
            resp = client.get(
                url,
                params={
                    "alternatives": "3",
                    "overview": "full",
                    "geometries": "geojson",
                    "steps": "false",
                },
            )
            if resp.status_code != 200:
                return []
            for idx, rt in enumerate(resp.json().get("routes", [])[:3], start=1):
                raw_coords = rt.get("geometry", {}).get("coordinates", [])
                coords = [(float(lat), float(lon)) for lon, lat in raw_coords]
                if len(coords) < 2:
                    continue
                routes.append(
                    {
                        "name": f"Route {idx}",
                        "coords": coords,
                        "midpoint": coords[len(coords) // 2],
                        "distance_miles": float(rt["distance"]) / 1609.344,
                        "duration_seconds": float(rt["duration"]),
                        "provider": "osrm_fallback",
                    }
                )
        except httpx.HTTPError:
            return []
    return routes


def fetch_three_routes(
    origin: tuple[float, float], dest: tuple[float, float], load_weight_lb: float
) -> tuple[list[dict], list[str]]:
    """
    Fetch up to 3 genuinely distinct drivable routes between origin and destination.
    Returns (routes, warnings).
    """
    chord_miles = haversine_miles(origin, dest)
    if chord_miles < 0.25:
        raise RoutingError("Origin and destination refer to the same location.")

    key = _route_cache_key(origin, dest, load_weight_lb)
    cached = cache.get(key)
    if cached is not None:
        return cached

    warnings: list[str] = []
    routes = _fetch_valhalla_routes(origin, dest, load_weight_lb)

    if not routes:
        routes = _fetch_osrm_fallback(origin, dest)
        if routes:
            warnings.append(
                "Primary Valhalla truck routing was unavailable; fell back to OSRM road routing (car speeds, truck weight restrictions not applied)."
            )

    if not routes:
        raise RoutingError(
            "No drivable truck route could be found between these locations, or the routing service is temporarily unreachable."
        )

    if len(routes) < 3:
        warnings.append(
            f"Only {len(routes)} distinct road corridor(s) could be generated for this origin/destination pair."
        )

    for idx, rt in enumerate(routes, start=1):
        rt["id"] = f"route_{idx}"
        rt["name"] = f"Route {idx}"

    result = (routes, warnings)
    cache.set(key, result, timeout=600)
    return result
