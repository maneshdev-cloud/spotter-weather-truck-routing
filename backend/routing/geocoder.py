"""
Geocoding helper using Photon (primary, keyless) and Nominatim (fallback, keyless).
Biased toward US locations as required for US truck corridor analysis.
"""

from __future__ import annotations

import hashlib
import httpx
from django.core.cache import cache

USER_AGENT = "SpotterWeatherTruckRouting/1.0 (assessment-demo)"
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
    # Deduplicate adjacent equal tokens
    out: list[str] = []
    for item in cleaned:
        if not out or out[-1] != item:
            out.append(item)
    return ", ".join(out) or "Unknown location"


def search_places(query: str, limit: int = 5) -> list[dict]:
    """Return US-biased candidate locations for autocomplete or address resolution."""
    q = (query or "").strip()
    if len(q) < 2:
        return []

    key = _cache_key(f"search:{limit}", q)
    cached = cache.get(key)
    if cached is not None:
        return cached

    results: list[dict] = []
    with httpx.Client(timeout=10.0, headers={"User-Agent": USER_AGENT}) as client:
        # 1. Photon primary (keyless, fast, US bounding box)
        try:
            resp = client.get(
                "https://photon.komoot.io/api/",
                params={"q": q, "limit": max(limit, 6), "lang": "en", "bbox": US_BBOX},
            )
            if resp.status_code == 200:
                features = resp.json().get("features", [])
                for feat in features:
                    coords = feat.get("geometry", {}).get("coordinates", [])
                    props = feat.get("properties", {})
                    if len(coords) < 2:
                        continue
                    results.append(
                        {
                            "label": _format_photon_label(props),
                            "lat": round(float(coords[1]), 5),
                            "lon": round(float(coords[0]), 5),
                            "country": props.get("countrycode", ""),
                            "provider": "photon",
                        }
                    )
        except httpx.HTTPError:
            pass

        # 2. Nominatim fallback (US country filter) if Photon returned nothing
        if not results:
            try:
                resp = client.get(
                    "https://nominatim.openstreetmap.org/search",
                    params={
                        "q": q,
                        "format": "jsonv2",
                        "limit": limit,
                        "countrycodes": "us",
                    },
                )
                if resp.status_code == 200:
                    for item in resp.json():
                        results.append(
                            {
                                "label": item.get("display_name", q),
                                "lat": round(float(item["lat"]), 5),
                                "lon": round(float(item["lon"]), 5),
                                "country": "US",
                                "provider": "nominatim",
                            }
                        )
            except httpx.HTTPError:
                pass

    # Prefer US matches first
    results.sort(key=lambda r: 0 if str(r.get("country", "")).upper() == "US" else 1)
    trimmed = results[:limit]
    if trimmed:
        cache.set(key, trimmed, timeout=900)
    return trimmed


def resolve_place(query: str, lat: float | None = None, lon: float | None = None) -> dict:
    """Resolve a user string (or preselected lat/lon) into a single validated point."""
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
    if not matches:
        raise GeocodingError(
            f"Could not find a matching US location for '{q}'. Try 'City, ST' or a full address."
        )
    return matches[0]
