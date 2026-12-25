from datetime import datetime, timedelta, timezone

from routing.weather_client import lookup_hour_weather


def test_lookup_hour_weather_returns_none_beyond_horizon():
    now_hr = datetime(2026, 12, 26, 12, 0, tzinfo=timezone.utc)
    fc = {
        "times": [now_hr + timedelta(hours=h) for h in range(49)],
        "wind": [12.0] * 49,
        "gust": [18.0] * 49,
        "rain": [0.0] * 49,
        "snow": [0.0] * 49,
    }
    assert lookup_hour_weather(fc, now_hr + timedelta(hours=10)) is not None
    # +52h is beyond 48h window -> must return None rather than faking
    assert lookup_hour_weather(fc, now_hr + timedelta(hours=52)) is None
    # Past before horizon -> None
    assert lookup_hour_weather(fc, now_hr - timedelta(hours=2)) is None
