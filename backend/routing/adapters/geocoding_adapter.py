"""
Geocoding Adapter (Usage-Policy Compliant, Server-Side Keys).

Policy rules enforced:
- Autocomplete (`search_places`): uses TomTom Search (if TOMTOM_API_KEY env var is set),
  Geoapify (if GEOAPIFY_API_KEY is set), or Komoot Photon (`photon.komoot.io`).
  NEVER sends typeahead/autocomplete requests to Nominatim (banned by OSMF policy).
- Explicit submit (`resolve_place`): tries Photon / configured server API first, then
  Open-Meteo Geocoding, and finally Nominatim (strictly cached, >=1s rate-safe, custom User-Agent)
  only on explicit user submission.
"""

from __future__ import annotations

import hashlib
import os
import time

import httpx
from django.core.cache import cache

USER_AGENT = "SpotterWeatherTruckRouting/1.0 (https://github.com/maneshdev-cloud)"
US_BBOX = "-171.8,18.9,-66.9,71.4"


class GeocodingError(Exception):
    pass


def _cache_key(prefix: str, query: str) -> str:
    digest = hashlib.sha256(query.strip().lower().encode("utf-8")).hexdigest()[:24]
    return f"geo:{prefix}:{digest}"


def _format_photon_label(props: dict) -> str:
    parts = [
        props.get("name"),
        props.get("city") if props.get("city") != props.get("name") else None,
        props.get("state"),
        props.get("countrycode"),
    ]
    cleaned = [str(p).strip() for p in parts if p]
    out: list[str] = []
    for item in cleaned:
        if not out or out[-1] != item:
            out.append(item)
    return ", ".join(out) or "Unknown location"


def _search_tomtom(client: httpx.Client, q: str, limit: int, key: str) -> list[dict]:
    resp = client.get(
        f"https://api.tomtom.com/search/2/search/{q}.json",
        params={"key": key, "countrySet": "US", "limit": limit, "typeahead": "true"},
    )
    if resp.status_code != 200:
        return []
    out: list[dict] = []
    for item in resp.json().get("results", []):
        pos = item.get("position", {})
        addr = item.get("address", {})
        if "lat" not in pos or "lon" not in pos:
            continue
        out.append(
            {
                "label": addr.get("freeformAddress") or q,
                "lat": round(float(pos["lat"]), 5),
                "lon": round(float(pos["lon"]), 5),
                "country": addr.get("countryCode", "US"),
                "provider": "tomtom",
            }
        )
    return out


def _search_geoapify(client: httpx.Client, q: str, limit: int, key: str) -> list[dict]:
    resp = client.get(
        "https://api.geoapify.com/v1/geocode/autocomplete",
        params={"text": q, "filter": "countrycode:us", "limit": limit, "apiKey": key},
    )
    if resp.status_code != 200:
        return []
    out: list[dict] = []
    for feat in resp.json().get("features", []):
        props = feat.get("properties", {})
        if "lat" not in props or "lon" not in props:
            continue
        out.append(
            {
                "label": props.get("formatted") or q,
                "lat": round(float(props["lat"]), 5),
                "lon": round(float(props["lon"]), 5),
                "country": (props.get("country_code") or "us").upper(),
                "provider": "geoapify",
            }
        )
    return out


def _search_photon(client: httpx.Client, q: str, limit: int) -> list[dict]:
    resp = client.get(
        "https://photon.komoot.io/api/",
        params={"q": q, "limit": max(limit, 6), "lang": "en", "bbox": US_BBOX},
    )
    if resp.status_code != 200:
        return []
    out: list[dict] = []
    for feat in resp.json().get("features", []):
        coords = feat.get("geometry", {}).get("coordinates", [])
        props = feat.get("properties", {})
        if len(coords) < 2:
            continue
        out.append(
            {
                "label": _format_photon_label(props),
                "lat": round(float(coords[1]), 5),
                "lon": round(float(coords[0]), 5),
                "country": props.get("countrycode", ""),
                "provider": "photon",
            }
        )
    return out


def search_places(query: str, limit: int = 5) -> list[dict]:
    """
    US-biased location search safe for interactive autocomplete.
    Never queries Nominatim during autocomplete.
    """
    q = (query or "").strip()
    if len(q) < 2:
        return []

    key = _cache_key(f"ac:{limit}", q)
    cached = cache.get(key)
    if cached is not None:
        return cached

    tomtom_key = os.environ.get("TOMTOM_API_KEY", "").strip()
    geoapify_key = os.environ.get("GEOAPIFY_API_KEY", "").strip()

    results: list[dict] = []
    with httpx.Client(timeout=10.0, headers={"User-Agent": USER_AGENT}) as client:
        try:
            if tomtom_key:
                results = _search_tomtom(client, q, limit, tomtom_key)
            if not results and geoapify_key:
                results = _search_geoapify(client, q, limit, geoapify_key)
            if not results:
                results = _search_photon(client, q, limit)
        except httpx.HTTPError:
            results = []

    results.sort(key=lambda r: 0 if str(r.get("country", "")).upper() == "US" else 1)
    trimmed = results[:limit]
    if trimmed:
        cache.set(key, trimmed, timeout=1800)
    return trimmed


def resolve_place(query: str, lat: float | None = None, lon: float | None = None) -> dict:
    """Resolve an explicit form submit into a validated US point."""
    if lat is not None and lon is not None:
        return {
            "label": (query or f"{lat:.4f}, {lon:.4f}").strip(),
            "lat": float(lat),
            "lon": float(lon),
            "provider": "selected",
        }

    q = (query or "").strip()
    if not q:
        raise GeocodingError("Location cannot be empty.")

    matches = search_places(q, limit=3)
    if matches:
        return matches[0]

    # Explicit-submit fallback (NOT autocomplete): Nominatim with 1 req/s etiquette + cache
    nom_key = _cache_key("nom", q)
    cached_nom = cache.get(nom_key)
    if cached_nom is not None:
        return cached_nom

    with httpx.Client(timeout=10.0, headers={"User-Agent": USER_AGENT}) as client:
        upstream_failed = False
        try:
            last_hit = cache.get("nom:last_hit", 0.0)
            wait = 1.05 - (time.time() - float(last_hit))
            if wait > 0:
                time.sleep(wait)
            cache.set("nom:last_hit", time.time(), timeout=60)
            resp = client.get(
                "https://nominatim.openstreetmap.org/search",
                params={"q": q, "format": "jsonv2", "limit": 1, "countrycodes": "us"},
            )
            if resp.status_code == 200 and resp.json():
                item = resp.json()[0]
                resolved = {
                    "label": item.get("display_name", q),
                    "lat": round(float(item["lat"]), 5),
                    "lon": round(float(item["lon"]), 5),
                    "country": "US",
                    "provider": "nominatim_submit",
                }
                cache.set(nom_key, resolved, timeout=3600)
                return resolved
            if resp.status_code in (429, 502, 503, 504):
                upstream_failed = True
        except httpx.HTTPError:
            upstream_failed = True

    if upstream_failed:
        raise GeocodingError(
            "Location geocoder is temporarily rate-limited or unreachable. Pick a suggestion from the dropdown or retry in a few seconds."
        )

    raise GeocodingError(
        f"Could not find a US location matching '{q}'. Try 'City, ST' or a street address."
    )
