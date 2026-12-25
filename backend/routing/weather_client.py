"""
Open-Meteo batched weather client for route checkpoints and 0-48h corridor heatmap.

All meteorological values are requested directly in US assessment units:
- wind_speed_10m -> mph
- rain -> in/hr (includes convective showers per Open-Meteo docs)
- snowfall -> in/hr (verified live: precipitation_unit=inch converts snowfall to inch)
"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import hashlib
import math
import httpx
from django.core.cache import cache

from routing.risk_engine import evaluate_checkpoint_weather

OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast"
USER_AGENT = "SpotterWeatherTruckRouting/1.0"
BATCH_SIZE = 70


class WeatherError(Exception):
    pass


def _parse_utc_hour(iso_str: str) -> datetime:
    dt = datetime.fromisoformat(iso_str)
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _coord_key(lat: float, lon: float) -> tuple[float, float]:
    # ~0.7 mile grid deduplication preserves accuracy while cutting API payload size
    return (round(float(lat), 2), round(float(lon), 2))


def _fetch_open_meteo_chunk(coords: list[tuple[float, float]], forecast_days: int = 6) -> list[dict]:
    lats = ",".join(f"{lat:.4f}" for lat, _ in coords)
    lons = ",".join(f"{lon:.4f}" for _, lon in coords)
    cache_key = "om:" + hashlib.sha256(f"{forecast_days}|{lats}|{lons}".encode()).hexdigest()[:24]
    cached = cache.get(cache_key)
    if cached is not None:
        return cached

    with httpx.Client(timeout=20.0, headers={"User-Agent": USER_AGENT}) as client:
        resp = client.get(
            OPEN_METEO_URL,
            params={
                "latitude": lats,
                "longitude": lons,
                "hourly": "wind_speed_10m,wind_gusts_10m,rain,snowfall,weather_code",
                "wind_speed_unit": "mph",
                "precipitation_unit": "inch",
                "timezone": "UTC",
                "forecast_days": forecast_days,
            },
        )
        if resp.status_code != 200:
            raise WeatherError(f"Open-Meteo returned HTTP {resp.status_code}")
        payload = resp.json()

    items = payload if isinstance(payload, list) else [payload]
    if len(items) != len(coords):
        raise WeatherError("Open-Meteo returned mismatched coordinate count.")

    normalized: list[dict] = []
    for item in items:
        hourly = item.get("hourly", {})
        units = item.get("hourly_units", {})
        times = [_parse_utc_hour(t) for t in hourly.get("time", [])]

        # Defensive unit check: convert once only if API did not return mph/inch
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
        rains = [
            round(float(v) * rain_factor, 3) if v is not None else None
            for v in hourly.get("rain", [])
        ]
        snows = [
            round(float(v) * snow_factor, 3) if v is not None else None
            for v in hourly.get("snowfall", [])
        ]
        normalized.append(
            {
                "times": times,
                "wind": winds,
                "gust": gusts,
                "rain": rains,
                "snow": snows,
            }
        )

    cache.set(cache_key, normalized, timeout=600)
    return normalized


def fetch_forecasts_for_points(
    points: list[tuple[float, float]], forecast_days: int = 6
) -> dict[tuple[float, float], dict]:
    """Fetch hourly forecasts for arbitrary coordinates using spatial dedup + batch chunks."""
    unique_keys: list[tuple[float, float]] = []
    seen: set[tuple[float, float]] = set()
    for lat, lon in points:
        k = _coord_key(lat, lon)
        if k not in seen:
            seen.add(k)
            unique_keys.append(k)

    if not unique_keys:
        return {}

    chunks = [unique_keys[i : i + BATCH_SIZE] for i in range(0, len(unique_keys), BATCH_SIZE)]
    results_map: dict[tuple[float, float], dict] = {}

    if len(chunks) == 1:
        chunk_data = _fetch_open_meteo_chunk(chunks[0], forecast_days=forecast_days)
        for k, val in zip(chunks[0], chunk_data):
            results_map[k] = val
        return results_map

    with ThreadPoolExecutor(max_workers=min(4, len(chunks))) as pool:
        futures = [(ch, pool.submit(_fetch_open_meteo_chunk, ch, forecast_days)) for ch in chunks]
        for ch, fut in futures:
            chunk_data = fut.result()
            for k, val in zip(ch, chunk_data):
                results_map[k] = val

    return results_map


def lookup_hour_weather(forecast: dict, target_utc: datetime) -> dict | None:
    """
    Match target_utc to the nearest Open-Meteo hourly timestamp within +/- 35 minutes.
    Returns None if outside forecast window or missing values (never fakes data).
    """
    times: list[datetime] = forecast.get("times", [])
    if not times:
        return None

    if target_utc.tzinfo is None:
        target_utc = target_utc.replace(tzinfo=timezone.utc)
    else:
        target_utc = target_utc.astimezone(timezone.utc)

    first, last = times[0], times[-1]
    if target_utc < first - timedelta(minutes=35) or target_utc > last + timedelta(minutes=35):
        return None

    hours_since_first = (target_utc - first).total_seconds() / 3600.0
    idx = int(round(hours_since_first))
    idx = max(0, min(len(times) - 1, idx))

    if abs((times[idx] - target_utc).total_seconds()) > 2100:
        return None

    w = forecast["wind"][idx]
    g = forecast["gust"][idx]
    r = forecast["rain"][idx]
    s = forecast["snow"][idx]
    if w is None or r is None or s is None:
        return None

    return {
        "forecast_time_utc": times[idx].isoformat().replace("+00:00", "Z"),
        "wind_mph": round(w, 1),
        "wind_gust_mph": round(g, 1) if g is not None else None,
        "rain_in_hr": round(r, 2),
        "snow_in_hr": round(s, 2),
    }


def build_corridor_heatmap(
    routes: list[dict],
    forecast_map: dict[tuple[float, float], dict],
    base_utc: datetime,
    load_weight_lb: float,
    max_points: int = 75,
) -> dict:
    """
    Build compact 0-48h corridor heatmap frames aligned to real forecast hours starting at base_utc.
    """
    if base_utc.tzinfo is None:
        base_utc = base_utc.replace(tzinfo=timezone.utc)
    else:
        base_utc = base_utc.astimezone(timezone.utc)

    anchor_hour = base_utc.replace(minute=0, second=0, microsecond=0)

    # Collect spatially distributed points across all routes + slight corridor flanks
    corridor_pts: list[tuple[float, float]] = []
    seen_grid: set[tuple[float, float]] = set()

    def add_pt(lat: float, lon: float) -> None:
        if len(corridor_pts) >= max_points:
            return
        k = _coord_key(lat, lon)
        if k not in seen_grid:
            seen_grid.add(k)
            corridor_pts.append(k)

    # Sample evenly along each route's checkpoints first (already in forecast_map!)
    for rt in routes:
        cps = rt.get("checkpoints", [])
        step = max(1, len(cps) // 22)
        for cp in cps[::step]:
            add_pt(cp["lat"], cp["lon"])
        if cps:
            add_pt(cps[-1]["lat"], cps[-1]["lon"])

    # If still under budget, fetch extra corridor points only if missing (usually already cached)
    missing = [pt for pt in corridor_pts if pt not in forecast_map]
    if missing:
        extra = fetch_forecasts_for_points(missing, forecast_days=6)
        forecast_map.update(extra)

    valid_pts = [pt for pt in corridor_pts if pt in forecast_map]

    # Map risk level -> smooth WebGL heatmap weight
    level_weights = {0: 0.08, 1: 0.35, 2: 0.62, 3: 0.85, 4: 1.0}

    hours: list[dict] = []
    for h in range(49):  # 0 to 48 inclusive
        target = anchor_hour + timedelta(hours=h)
        cells: list[list] = []
        for pt in valid_pts:
            wx = lookup_hour_weather(forecast_map[pt], target)
            if wx is None:
                continue
            eval_res = evaluate_checkpoint_weather(
                wx["wind_mph"], wx["rain_in_hr"], wx["snow_in_hr"], load_weight_lb
            )
            # Subtle boost within Low tier so calm corridors still show soft wind gradient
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
        "anchor_utc": anchor_hour.isoformat().replace("+00:00", "Z"),
        "point_count": len(valid_pts),
        "hours": hours,
    }
