from datetime import UTC, datetime, timedelta
from unittest.mock import patch

import pytest
from django.core.cache import cache

from routing.adapters.weather_adapter import (
    OPEN_METEO_COOLDOWN_KEY,
    WeatherError,
    _parse_nws_grid_properties,
    fetch_corridor_nws_alerts,
    fetch_forecasts_for_points,
    lookup_eta_weather,
)


def test_lookup_eta_weather_instant_wind_vs_preceding_hour_precip():
    # Forecast timestamps 12:00Z, 13:00Z, 14:00Z, 15:00Z
    # At 14:00Z: instant wind=14.0 mph; rain=0.14 in (fell 13:00->14:00)
    # At 15:00Z: instant wind=25.0 mph; rain=0.80 in (fell 14:00->15:00)
    base = datetime(2026, 12, 26, 12, 0, tzinfo=UTC)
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
    eta = datetime(2026, 12, 26, 14, 20, tzinfo=UTC)
    wx = lookup_eta_weather(fc, eta, is_destination=False)
    assert wx is not None
    assert wx["wind_mph"] == 14.0
    assert wx["rain_in_hr"] == 0.80
    assert wx["forecast_time_utc"] == "2026-12-26T14:00:00Z"
    assert wx["precip_hour_utc"] == "2026-12-26T15:00:00Z"


def test_lookup_eta_weather_returns_none_beyond_horizon():
    now_hr = datetime(2026, 12, 26, 12, 0, tzinfo=UTC)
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


def test_nws_grid_parser_units_rates_and_snow_separation():
    now_hr = datetime.now(UTC).replace(minute=0, second=0, microsecond=0)
    vt0 = now_hr.isoformat()

    # Wind 48.28 km/h = ~30.0 mph; QPF 12.7 mm over PT2H (~0.25 in/hr water);
    # Snowfall 127.0 mm over PT2H (~2.50 in/hr snow) at -2 C -> rain separated to 0.0
    props = {
        "windSpeed": {"uom": "wmoUnit:km_h-1", "values": [{"validTime": f"{vt0}/PT3H", "value": 48.28}]},
        "windGust": {"uom": "wmoUnit:km_h-1", "values": [{"validTime": f"{vt0}/PT3H", "value": 64.37}]},
        "quantitativePrecipitation": {"uom": "wmoUnit:mm", "values": [{"validTime": f"{vt0}/PT2H", "value": 12.7}]},
        "snowfallAmount": {"uom": "wmoUnit:mm", "values": [{"validTime": f"{vt0}/PT2H", "value": 127.0}]},
        "temperature": {"uom": "wmoUnit:degC", "values": [{"validTime": f"{vt0}/PT3H", "value": -2.0}]},
    }
    fc = _parse_nws_grid_properties(props, forecast_days=3)
    wx = lookup_eta_weather(fc, now_hr + timedelta(minutes=25), is_destination=False)
    assert wx is not None
    assert 29.8 <= wx["wind_mph"] <= 30.2
    assert 39.8 <= wx["wind_gust_mph"] <= 40.2
    assert wx["rain_in_hr"] == 0.0
    assert 2.45 <= wx["snow_in_hr"] <= 2.55
    assert 28.0 <= wx["temp_f"] <= 29.0

    # Hour outside snowfallAmount coverage remains Unknown (None), never faked as Low
    assert lookup_eta_weather(fc, now_hr + timedelta(hours=10)) is None


def test_open_meteo_429_falls_back_to_nws_and_double_outage_raises():
    cache.clear()
    now_hr = datetime.now(UTC).replace(minute=0, second=0, microsecond=0)
    fake_nws_fc = {
        "times": [now_hr + timedelta(hours=h) for h in range(72)],
        "wind": [18.0] * 72,
        "gust": [24.0] * 72,
        "rain": [0.0] * 72,
        "snow": [0.0] * 72,
    }
    with (
        patch("routing.adapters.weather_adapter._fetch_open_meteo_chunk", side_effect=WeatherError("Open-Meteo returned HTTP 429")),
        patch("routing.adapters.weather_adapter._fetch_nws_forecasts", return_value={(38.6, -121.5): fake_nws_fc}) as mock_nws,
    ):
        res = fetch_forecasts_for_points([(38.58, -121.49)], forecast_days=4, step_deg=0.1)
    assert (38.6, -121.5) in res
    assert res[(38.6, -121.5)]["wind"][0] == 18.0
    mock_nws.assert_called_once()

    cache.clear()
    cache.delete(OPEN_METEO_COOLDOWN_KEY)
    with (
        patch("routing.adapters.weather_adapter._fetch_open_meteo_chunk", side_effect=WeatherError("Open-Meteo returned HTTP 429")),
        patch("routing.adapters.weather_adapter._fetch_nws_forecasts", side_effect=WeatherError("NWS down")),
        pytest.raises(WeatherError),
    ):
        fetch_forecasts_for_points([(39.1, -120.2)], forecast_days=4, step_deg=0.1)


def test_corridor_nws_alerts_failsafe_returns_empty_on_outage():
    cache.clear()
    import httpx
    with patch("routing.adapters.weather_adapter.httpx.Client.get", side_effect=httpx.ConnectError("down")):
        alerts = fetch_corridor_nws_alerts([(41.5, -81.7), (42.9, -78.9)])
    assert alerts == []
