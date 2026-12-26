"""
Geocoding Adapter (Usage-Policy Compliant, Strict US Coverage, Server-Side Keys).

Policy rules enforced:
- Autocomplete (`search_places`): uses TomTom Search (if TOMTOM_API_KEY env var is set),
  Geoapify (if GEOAPIFY_API_KEY is set), or Komoot Photon (`photon.komoot.io`).
  NEVER sends typeahead/autocomplete requests to Nominatim (banned by OSMF policy).
- Explicit submit (`resolve_place`): validates US-only bounds and country codes, refusing
  non-US locations with a clear US-only message, and uses Nominatim (strictly cached,
  >=1s rate-safe, custom User-Agent) only as final explicit-submit fallback.
"""

from __future__ import annotations

import hashlib
import os
import re
import time

import httpx
from django.core.cache import cache

from routing.timezone_utils import get_iana_timezone

USER_AGENT = "SpotterWeatherTruckRouting/1.0 (https://github.com/maneshdev-cloud)"
US_BBOX = "-171.8,18.9,-66.9,71.4"
_US_STATE_END_RE = re.compile(
    r"(?:,\s*(?:us|usa|united states|[A-Z]{2})|\s+(?:AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC))\s*$",
    re.IGNORECASE,
)
_CA_PROVINCE_RE = re.compile(r",\s*(?:ON|QC|BC|AB|MB|SK|NS|NB|NL|PE|NT|YT|NU|Canada|UK|England|France|Germany|Mexico|India|Australia)\b", re.IGNORECASE)


class GeocodingError(Exception):
    pass


def is_us_coords(lat: float, lon: float) -> bool:
    """Verify coordinate lies within US geographic coverage (CONUS, AK, HI, PR/VI)."""
    la, lo = float(lat), float(lon)
    # Contiguous US (southern border ~24.3, northern ~49.5, west -125.0, east -66.5)
    if 24.3 <= la <= 49.5 and -125.0 <= lo <= -66.5:
        return True
    # Alaska
    if 51.0 <= la <= 71.5 and -179.9 <= lo <= -129.0:
        return True
    # Hawaii
    if 18.5 <= la <= 22.5 and -161.0 <= lo <= -154.5:
        return True
    # Puerto Rico & USVI
    return bool(17.5 <= la <= 18.6 and -67.5 <= lo <= -64.5)


def _with_tz(item: dict) -> dict:
    return {
        **item,
        "timezone": item.get("timezone") or get_iana_timezone(item["lat"], item["lon"]),
    }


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
            _with_tz(
                {
                    "label": addr.get("freeformAddress") or q,
                    "lat": round(float(pos["lat"]), 5),
                    "lon": round(float(pos["lon"]), 5),
                    "country": addr.get("countryCode", "US"),
                    "provider": "tomtom",
                }
            )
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
            _with_tz(
                {
                    "label": props.get("formatted") or q,
                    "lat": round(float(props["lat"]), 5),
                    "lon": round(float(props["lon"]), 5),
                    "country": (props.get("country_code") or "us").upper(),
                    "provider": "geoapify",
                }
            )
        )
    return out


def _search_photon_raw(client: httpx.Client, q: str, limit: int, bbox: str | None) -> list[dict]:
    params: dict[str, str | int] = {"q": q, "limit": limit, "lang": "en"}
    if bbox:
        params["bbox"] = bbox
    resp = client.get("https://photon.komoot.io/api/", params=params)
    if resp.status_code != 200:
        return []
    out: list[dict] = []
    for feat in resp.json().get("features", []):
        coords = feat.get("geometry", {}).get("coordinates", [])
        props = feat.get("properties", {})
        if len(coords) < 2:
            continue
        lat, lon = round(float(coords[1]), 5), round(float(coords[0]), 5)
        country = str(props.get("countrycode") or "").upper()
        out.append(
            _with_tz(
                {
                    "label": _format_photon_label(props),
                    "lat": lat,
                    "lon": lon,
                    "country": country,
                    "provider": "photon",
                }
            )
        )
    return out


def search_places_with_meta(query: str, limit: int = 5) -> tuple[list[dict], str | None]:
    """
    US-strict location search safe for interactive autocomplete.
    Returns `(us_results, non_us_message)` without ever sending keystrokes to Nominatim.
    """
    q = (query or "").strip()
    if len(q) < 2:
        return [], None

    key = _cache_key(f"ac_us:{limit}", q)
    cached = cache.get(key)
    if cached is not None:
        return cached

    tomtom_key = os.environ.get("TOMTOM_API_KEY", "").strip()
    geoapify_key = os.environ.get("GEOAPIFY_API_KEY", "").strip()

    us_results: list[dict] = []
    non_us_hits: list[dict] = []
    explicit_foreign = bool(_CA_PROVINCE_RE.search(q)) and not (
        re.search(r",\s*CA\b", q) and "canada" not in q.lower()
    )

    with httpx.Client(timeout=10.0, headers={"User-Agent": USER_AGENT}) as client:
        try:
            if tomtom_key and not explicit_foreign:
                us_results = _search_tomtom(client, q, limit, tomtom_key)
            if not us_results and geoapify_key and not explicit_foreign:
                us_results = _search_geoapify(client, q, limit, geoapify_key)
            if not us_results:
                raw_hits = _search_photon_raw(client, q, max(limit, 7), None if explicit_foreign else US_BBOX)
                us_results = [
                    r
                    for r in raw_hits
                    if not explicit_foreign and r.get("country") == "US" and is_us_coords(r["lat"], r["lon"])
                ]
                non_us_hits = [r for r in raw_hits if r.get("country") and r.get("country") != "US"]
                if not us_results and not non_us_hits:
                    global_hits = _search_photon_raw(client, q, 3, None)
                    non_us_hits = [r for r in global_hits if r.get("country") != "US"]
        except httpx.HTTPError:
            return [], None

    trimmed = us_results[:limit]
    non_us_msg: str | None = None
    if (not trimmed or explicit_foreign) and non_us_hits:
        non_us_msg = f"US routes only: '{non_us_hits[0]['label']}' is outside the United States."

    payload = (trimmed, non_us_msg)
    if trimmed or non_us_msg:
        cache.set(key, payload, timeout=1800)
    return payload


def search_places(query: str, limit: int = 5) -> list[dict]:
    results, _ = search_places_with_meta(query, limit=limit)
    return results


def resolve_place(query: str, lat: float | None = None, lon: float | None = None) -> dict:
    """Resolve an explicit form submit into a validated US point."""
    if lat is not None and lon is not None:
        if not is_us_coords(lat, lon):
            raise GeocodingError(
                f"US routes only: '{query or f'{lat:.3f}, {lon:.3f}'}' is outside the United States."
            )
        return _with_tz(
            {
                "label": (query or f"{lat:.4f}, {lon:.4f}").strip(),
                "lat": float(lat),
                "lon": float(lon),
                "country": "US",
                "provider": "selected",
            }
        )

    q = (query or "").strip()
    if not q:
        raise GeocodingError("Location cannot be empty.")

    matches, non_us_msg = search_places_with_meta(q, limit=3)
    if non_us_msg and not matches:
        raise GeocodingError(non_us_msg)
    if non_us_msg and _CA_PROVINCE_RE.search(q):
        raise GeocodingError(non_us_msg)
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
                la, lo = round(float(item["lat"]), 5), round(float(item["lon"]), 5)
                if not is_us_coords(la, lo):
                    raise GeocodingError(
                        f"US routes only: '{item.get('display_name', q)}' is outside the United States."
                    )
                resolved = _with_tz(
                    {
                        "label": item.get("display_name", q),
                        "lat": la,
                        "lon": lo,
                        "country": "US",
                        "provider": "nominatim_submit",
                    }
                )
                cache.set(nom_key, resolved, timeout=3600)
                return resolved
            # Check global Photon once if US search had zero results to emit crisp US-only error
            g_hits = _search_photon_raw(client, q, 1, None)
            if g_hits and g_hits[0].get("country") != "US":
                raise GeocodingError(
                    f"US routes only: '{g_hits[0]['label']}' is outside the United States. Please enter a US city, state, or address."
                )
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
