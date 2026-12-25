from datetime import datetime, timedelta, timezone

from routing.adapters.weather_adapter import lookup_eta_weather


def test_lookup_eta_weather_instant_wind_vs_preceding_hour_precip():
    # Forecast timestamps 12:00Z, 13:00Z, 14:00Z, 15:00Z
    # At 14:00Z: instant wind=14.0 mph; rain=0.14 in (fell 13:00->14:00)
    # At 15:00Z: instant wind=25.0 mph; rain=0.80 in (fell 14:00->15:00)
    base = datetime(2026, 12, 26, 12, 0, tzinfo=timezone.utc)
    fc = {
        "times": [base + timedelta(hours=h) for h in range(4)],
        "wind": [10.0, 12.0, 14.0, 25.0],
        "gust": [15.0, 18.0, 20.0, 35.0],
        "rain": [0.0, 0.0, 0.14, 0.80],
        "snow": [0.0, 0.0, 0.0, 0.0],
    }

    # Checkpoint ETA at 14:20 UTC:
    # - nearest instant wind is 14:00Z (14.0 mph)
    # - rain during [14:00, 15:00) is Open-Meteo's preceding-hour sum at 15:00Z (0.80 in/hr)
    eta = datetime(2026, 12, 26, 14, 20, tzinfo=timezone.utc)
    wx = lookup_eta_weather(fc, eta, is_destination=False)
    assert wx is not None
    assert wx["wind_mph"] == 14.0
    assert wx["rain_in_hr"] == 0.80
    assert wx["forecast_time_utc"] == "2026-12-26T14:00:00Z"
    assert wx["precip_hour_utc"] == "2026-12-26T15:00:00Z"


def test_lookup_eta_weather_returns_none_beyond_horizon():
    now_hr = datetime(2026, 12, 26, 12, 0, tzinfo=timezone.utc)
    fc = {
        "times": [now_hr + timedelta(hours=h) for h in range(49)],
        "wind": [12.0] * 49,
        "gust": [18.0] * 49,
        "rain": [0.0] * 49,
        "snow": [0.0] * 49,
    }
    assert lookup_eta_weather(fc, now_hr + timedelta(hours=10)) is not None
    assert lookup_eta_weather(fc, now_hr + timedelta(hours=52)) is None
    assert lookup_eta_weather(fc, now_hr - timedelta(hours=2)) is None
