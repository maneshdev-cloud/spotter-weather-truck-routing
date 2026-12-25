from datetime import datetime, timedelta, timezone
from unittest.mock import patch
from rest_framework.test import APIClient

from routing.router_client import RoutingError
from routing.weather_client import WeatherError


def test_health_endpoint():
    client = APIClient()
    resp = client.get("/api/health")
    assert resp.status_code == 200
    assert resp.json()["status"] == "ok"


def test_validation_rejects_bad_inputs():
    client = APIClient()
    past = (datetime.now(timezone.utc) - timedelta(hours=3)).isoformat()
    r1 = client.post(
        "/api/routes/analyze",
        {"origin": "Chicago, IL", "destination": "Dallas, TX", "departure_time": past, "spacing_miles": 25},
        format="json",
    )
    assert r1.status_code == 400

    r2 = client.post(
        "/api/routes/analyze",
        {"origin": "Chicago, IL", "destination": "Dallas, TX", "spacing_miles": 15},
        format="json",
    )
    assert r2.status_code == 400


def test_analyze_routes_happy_path_mocked():
    client = APIClient()
    now_hour = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    times = [now_hour + timedelta(hours=h) for h in range(72)]

    fake_routes = [
        {
            "id": "route_1",
            "name": "Route 1",
            "coords": [(38.58, -121.49), (39.31, -120.33), (39.53, -119.81)],
            "midpoint": (39.31, -120.33),
            "distance_miles": 135.0,
            "duration_seconds": 7200.0,
            "provider": "valhalla_truck",
        },
        {
            "id": "route_2",
            "name": "Route 2",
            "coords": [(38.58, -121.49), (38.90, -120.00), (39.53, -119.81)],
            "midpoint": (38.90, -120.00),
            "distance_miles": 150.0,
            "duration_seconds": 9000.0,
            "provider": "valhalla_truck",
        },
        {
            "id": "route_3",
            "name": "Route 3",
            "coords": [(38.58, -121.49), (39.70, -120.90), (39.53, -119.81)],
            "midpoint": (39.70, -120.90),
            "distance_miles": 165.0,
            "duration_seconds": 9600.0,
            "provider": "valhalla_truck",
        },
    ]

    def fake_weather(points, forecast_days=6):
        out = {}
        for lat, lon in points:
            k = (round(lat, 2), round(lon, 2))
            # Make Route 1 midpoint severe snow (2.5 in/h) and Route 2/3 calm
            is_bad = abs(lat - 39.31) < 0.25
            out[k] = {
                "times": times,
                "wind": [10.0] * 72,
                "gust": [15.0] * 72,
                "rain": [0.0] * 72,
                "snow": [2.5 if is_bad else 0.0] * 72,
            }
        return out

    with (
        patch("routing.views.resolve_place", side_effect=[
            {"label": "Sacramento, CA", "lat": 38.58, "lon": -121.49, "provider": "photon"},
            {"label": "Reno, NV", "lat": 39.53, "lon": -119.81, "provider": "photon"},
        ]),
        patch("routing.views.fetch_three_routes", return_value=(fake_routes, [])),
        patch("routing.views.fetch_forecasts_for_points", side_effect=fake_weather),
    ):
        resp = client.post(
            "/api/routes/analyze",
            {
                "origin": "Sacramento, CA",
                "destination": "Reno, NV",
                "departure_time": now_hour.isoformat(),
                "load_weight_lb": 42000,
                "spacing_miles": 25,
            },
            format="json",
        )

    assert resp.status_code == 200
    body = resp.json()
    assert len(body["routes"]) == 3
    # Route 2 beats Route 1 (0 severe mi vs Route 1 severe mi) and beats Route 3 on travel time
    assert body["recommended_route_id"] == "route_2"
    assert len(body["heatmap"]["hours"]) == 49
    assert "best_departure" in body
    assert len(body["best_departure"]["windows"]) >= 1
    first_cp = body["routes"][0]["checkpoints"][0]
    assert "wind_base_label" in first_cp
    assert "rain_label" in first_cp
    assert "snow_label" in first_cp


def test_weather_failure_returns_502_never_fakes_data():
    client = APIClient()
    fake_routes = [
        {
            "id": "route_1",
            "name": "Route 1",
            "coords": [(38.58, -121.49), (39.53, -119.81)],
            "midpoint": (39.0, -120.5),
            "distance_miles": 135.0,
            "duration_seconds": 7200.0,
            "provider": "valhalla_truck",
        }
    ]
    with (
        patch("routing.views.resolve_place", side_effect=[
            {"label": "Sacramento, CA", "lat": 38.58, "lon": -121.49, "provider": "photon"},
            {"label": "Reno, NV", "lat": 39.53, "lon": -119.81, "provider": "photon"},
        ]),
        patch("routing.views.fetch_three_routes", return_value=(fake_routes, [])),
        patch("routing.views.fetch_forecasts_for_points", side_effect=WeatherError("Open-Meteo down")),
    ):
        resp = client.post(
            "/api/routes/analyze",
            {"origin": "Sacramento, CA", "destination": "Reno, NV", "spacing_miles": 25},
            format="json",
        )
    assert resp.status_code == 502
    assert "Weather forecast service failed" in resp.json()["error"]


def test_same_origin_dest_returns_422():
    client = APIClient()
    with (
        patch("routing.views.resolve_place", side_effect=[
            {"label": "Chicago, IL", "lat": 41.88, "lon": -87.63, "provider": "photon"},
            {"label": "Chicago, IL", "lat": 41.88, "lon": -87.63, "provider": "photon"},
        ]),
        patch("routing.views.fetch_three_routes", side_effect=RoutingError("Origin and destination refer to the same location.")),
    ):
        resp = client.post(
            "/api/routes/analyze",
            {"origin": "Chicago, IL", "destination": "Chicago, IL", "spacing_miles": 25},
            format="json",
        )
    assert resp.status_code == 422
