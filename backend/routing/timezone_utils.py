"""
US IANA Timezone utilities using polygon boundary lookup (`tzfpy`) and stdlib `zoneinfo`.
"""

from __future__ import annotations

from datetime import UTC, datetime
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from tzfpy import get_tz


def get_iana_timezone(lat: float, lon: float) -> str:
    """Resolve an accurate IANA time zone (e.g. America/Chicago) from (lat, lon)."""
    try:
        tz = get_tz(float(lon), float(lat))
        if tz:
            ZoneInfo(tz)
            return str(tz)
    except (ValueError, TypeError, KeyError, ZoneInfoNotFoundError):
        pass
    if lon <= -115.0:
        return "America/Los_Angeles"
    if lon <= -102.0:
        return "America/Denver"
    if lon <= -86.0:
        return "America/Chicago"
    return "America/New_York"


def parse_departure_in_origin_tz(
    dep_local: str | None,
    dep_iso: str | None,
    origin_tz: str,
) -> datetime:
    """
    Interpret departure strictly in Origin's IANA time zone when given as a local
    wall-clock string (no offset), or convert an explicit offset ISO string to UTC.
    """
    tz = ZoneInfo(origin_tz)

    if dep_local and str(dep_local).strip():
        raw = str(dep_local).strip()
        if raw.endswith("Z") or ("+" in raw[10:]) or ("-" in raw[10:]):
            dt = datetime.fromisoformat(raw)
            return dt.astimezone(UTC)
        naive = datetime.fromisoformat(raw)
        if naive.tzinfo is not None:
            return naive.astimezone(UTC)
        local_dt = naive.replace(tzinfo=tz)
        utc_dt = local_dt.astimezone(UTC)
        back = utc_dt.astimezone(tz)
        if back.replace(tzinfo=None) != naive:
            local_dt = naive.replace(tzinfo=tz, fold=1)
            utc_dt = local_dt.astimezone(UTC)
        return utc_dt

    if dep_iso and str(dep_iso).strip():
        raw = str(dep_iso).strip()
        dt = datetime.fromisoformat(raw)
        if dt.tzinfo is None:
            return dt.replace(tzinfo=tz).astimezone(UTC)
        return dt.astimezone(UTC)

    return datetime.now(UTC)
