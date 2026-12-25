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

from datetime import datetime, timedelta, timezone
import hashlib
import time
import httpx
from django.core.cache import cache

from routing.risk_engine import evaluate_checkpoint_weather

OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast"
USER_AGENT = "SpotterWeatherTruckRouting/1.0"
BATCH_SIZE = 90


class WeatherError(Exception):
    pass


def _parse_utc_hour(iso_str: str) -> datetime:
    dt = datetime.fromisoformat(iso_str)
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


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
    with httpx.Client(timeout=25.0, headers={"User-Agent": USER_AGENT}) as client:
        for attempt in range(4):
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
            if resp.status_code == 200:
                payload = resp.json()
                break
            if resp.status_code in (429, 502, 503, 504) and attempt < 3:
                retry_after = resp.headers.get("Retry-After")
                delay = float(retry_after) if (retry_after and retry_after.isdigit()) else (2.5 * (attempt + 1))
                time.sleep(min(10.0, delay))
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
    points: list[tuple[float, float]], forecast_days: int = 4, step_deg: float | None = None
) -> dict[tuple[float, float], dict]:
    """Fetch hourly forecasts for unique weather-grid cells sequentially with polite pacing."""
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

    chunks = [unique_keys[i : i + BATCH_SIZE] for i in range(0, len(unique_keys), BATCH_SIZE)]
    results_map: dict[tuple[float, float], dict] = {}

    for idx, ch in enumerate(chunks):
        chunk_data = _fetch_open_meteo_chunk(ch, forecast_days=forecast_days)
        for k, val in zip(ch, chunk_data):
            results_map[k] = val
        if idx + 1 < len(chunks):
            time.sleep(0.2)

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

    if target_utc.tzinfo is None:
        target_utc = target_utc.replace(tzinfo=timezone.utc)
    else:
        target_utc = target_utc.astimezone(timezone.utc)

    first, last = times[0], times[-1]

    wind_hours = (target_utc - first).total_seconds() / 3600.0
    wind_idx = int(round(wind_hours))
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
    precip_idx = int(round((precip_time - first).total_seconds() / 3600.0))
    if precip_idx < 0 or precip_idx >= len(times):
        return None

    w = forecast["wind"][wind_idx]
    g = forecast["gust"][wind_idx]
    r = forecast["rain"][precip_idx]
    s = forecast["snow"][precip_idx]
    if w is None or r is None or s is None:
        return None

    return {
        "forecast_time_utc": times[wind_idx].isoformat().replace("+00:00", "Z"),
        "precip_hour_utc": times[precip_idx].isoformat().replace("+00:00", "Z"),
        "wind_mph": round(w, 1),
        "wind_gust_mph": round(g, 1) if g is not None else None,
        "rain_in_hr": round(r, 2),
        "snow_in_hr": round(s, 2),
    }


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
        departure_utc = departure_utc.replace(tzinfo=timezone.utc)
    else:
        departure_utc = departure_utc.astimezone(timezone.utc)

    anchor_hour = departure_utc.replace(minute=0, second=0, microsecond=0)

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
        forecast_map.update(
            fetch_forecasts_for_points(missing, forecast_days=forecast_days, step_deg=step_deg)
        )

    valid_pts = [pt for pt in corridor_pts if pt in forecast_map]
    level_weights = {0: 0.08, 1: 0.35, 2: 0.62, 3: 0.85, 4: 1.0}

    hours: list[dict] = []
    for h in range(49):
        target = anchor_hour + timedelta(hours=h)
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
        "anchor_kind": "departure",
        "point_count": len(valid_pts),
        "hours": hours,
    }
