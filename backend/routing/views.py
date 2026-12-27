"""
REST API views for Spotter Weather-Aware Truck Routing.
"""

from __future__ import annotations

import math
from datetime import UTC, datetime, timedelta

from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from routing.adapters import (
    GeocodingError,
    RoutingError,
    WeatherError,
    build_corridor_heatmap,
    fetch_corridor_nws_alerts,
    fetch_forecasts_for_points,
    fetch_three_truck_routes,
    lookup_eta_weather,
    resolve_place,
    search_places,
)
from routing.adapters.geocoding_adapter import reverse_place_with_weather, search_places_with_meta
from routing.adapters.weather_adapter import choose_grid_step, weather_grid_key
from routing.checkpoints import build_checkpoints, build_colored_segments, simplify_geojson_line
from routing.risk_engine import (
    evaluate_checkpoint_weather,
    rank_and_explain_routes,
    route_sort_key,
    summarize_best_departure_windows,
    summarize_route_risk,
)
from routing.timezone_utils import get_iana_timezone, parse_departure_in_origin_tz


class HealthView(APIView):
    def get(self, request):
        return Response(
            {
                "status": "ok",
                "service": "spotter-weather-truck-routing",
                "timestamp_utc": datetime.now(UTC).isoformat().replace("+00:00", "Z"),
            }
        )


class GeocodeView(APIView):
    def get(self, request):
        query = request.query_params.get("q", "").strip()
        if len(query) < 2:
            return Response({"results": [], "non_us_message": None})
        results, non_us_msg = search_places_with_meta(query, limit=5)
        if not results and not non_us_msg:
            # Keep search_places reference reachable cleanly
            results = search_places(query, limit=5)
        return Response({"results": results, "non_us_message": non_us_msg})


class ReverseGeocodeView(APIView):
    def get(self, request):
        try:
            lat = float(request.query_params.get("lat", ""))
            lon = float(request.query_params.get("lon", ""))
        except (TypeError, ValueError):
            return Response(
                {"error": "Valid lat and lon query parameters are required."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if not (-90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0):
            return Response(
                {"error": "Coordinates out of geographic range."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        return Response(reverse_place_with_weather(lat, lon))


class AnalyzeRoutesView(APIView):
    def post(self, request):
        data = request.data or {}

        origin_raw = str(data.get("origin", "")).strip()
        dest_raw = str(data.get("destination", "")).strip()
        origin_lat = data.get("origin_lat")
        origin_lon = data.get("origin_lon")
        dest_lat = data.get("dest_lat")
        dest_lon = data.get("dest_lon")

        if (not origin_raw and (origin_lat is None or origin_lon is None)) or (
            not dest_raw and (dest_lat is None or dest_lon is None)
        ):
            return Response(
                {"error": "Both origin and destination are required."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if any(ch in origin_raw + dest_raw for ch in ("<", ">", "{", "}")):
            return Response(
                {"error": "Location contains invalid characters. Enter a valid US city, state, or street address."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            spacing = int(data.get("spacing_miles", 25))
        except (TypeError, ValueError):
            return Response(
                {"error": "spacing_miles must be 10, 25, or 50."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if spacing not in (10, 25, 50):
            return Response(
                {"error": "spacing_miles must be 10, 25, or 50."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            load_weight_lb = float(data.get("load_weight_lb", 35000))
        except (TypeError, ValueError):
            return Response(
                {"error": "load_weight_lb must be a valid number in pounds."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if load_weight_lb < 0 or load_weight_lb > 250000:
            return Response(
                {"error": "load_weight_lb must be between 0 and 250,000 lb."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        dep_str = data.get("departure_time")
        dep_local_str = data.get("departure_local")
        now_utc = datetime.now(UTC)

        def _validate_dep_range(candidate_utc: datetime) -> Response | None:
            if candidate_utc < now_utc - timedelta(hours=1):
                return Response(
                    {
                        "error": "Departure time is in the past. Pick current time or a future departure within 48 hours."
                    },
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if candidate_utc > now_utc + timedelta(hours=72):
                return Response(
                    {
                        "error": "Departure time is beyond the 48-72 hour short-range forecast window."
                    },
                    status=status.HTTP_400_BAD_REQUEST,
                )
            return None

        # Pre-validate ISO departure with offset upfront (before external geocoding calls)
        if dep_str and not dep_local_str:
            raw_iso = str(dep_str).strip()
            has_offset = raw_iso.endswith("Z") or ("+" in raw_iso[10:]) or ("-" in raw_iso[10:])
            if has_offset:
                try:
                    pre_dt = datetime.fromisoformat(raw_iso).astimezone(UTC)
                except ValueError:
                    return Response(
                        {"error": "Invalid departure_time format. Use ISO 8601."},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                err_resp = _validate_dep_range(pre_dt)
                if err_resp:
                    return err_resp

        # 1. Geocode origin & destination (must resolve US locations cleanly)
        try:
            origin = resolve_place(origin_raw, origin_lat, origin_lon)
            dest = resolve_place(dest_raw, dest_lat, dest_lon)
        except GeocodingError as exc:
            return Response({"error": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        origin["timezone"] = origin.get("timezone") or get_iana_timezone(origin["lat"], origin["lon"])
        dest["timezone"] = dest.get("timezone") or get_iana_timezone(dest["lat"], dest["lon"])

        try:
            dep_utc = parse_departure_in_origin_tz(dep_local_str, dep_str, origin["timezone"])
        except ValueError:
            return Response(
                {"error": "Invalid departure_time format. Use ISO 8601."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        err_resp = _validate_dep_range(dep_utc)
        if err_resp:
            return err_resp

        # 2. Fetch up to 3 distinct truck routes (never car routes)
        try:
            raw_routes, warnings = fetch_three_truck_routes(
                (origin["lat"], origin["lon"]),
                (dest["lat"], dest["lon"]),
                load_weight_lb,
            )
        except RoutingError as exc:
            return Response({"error": str(exc)}, status=status.HTTP_422_UNPROCESSABLE_ENTITY)

        if load_weight_lb > 80000:
            warnings.append(
                f"Entered load ({load_weight_lb:,.0f} lb) exceeds the 80,000 lb US federal bridge standard (oversize/permitted load assumed); continuing risk & wind-escalation checks."
            )

        # 3. Generate checkpoints along each route
        all_cp_coords: list[tuple[float, float]] = []
        max_eta_utc = dep_utc + timedelta(hours=49)
        for rt in raw_routes:
            cps = build_checkpoints(
                rt["coords"],
                rt["distance_miles"],
                rt["duration_seconds"],
                dep_utc,
                spacing_miles=float(spacing),
            )
            for cp in cps:
                cp["timezone"] = get_iana_timezone(cp["lat"], cp["lon"])
            rt["checkpoints"] = cps
            for cp in cps:
                all_cp_coords.append((cp["lat"], cp["lon"]))
                eta_dt = datetime.fromisoformat(cp["eta_utc"])
                max_eta_utc = max(max_eta_utc, eta_dt + timedelta(hours=25))

        # Request only as many forecast days as needed (3..7) to stay polite on Open-Meteo rate limits
        utc_midnight = now_utc.replace(hour=0, minute=0, second=0, microsecond=0)
        needed_days = math.ceil((max_eta_utc - utc_midnight).total_seconds() / 86400.0) + 1
        forecast_days = max(3, min(7, needed_days))
        grid_step = choose_grid_step(len(all_cp_coords))

        # 4. Fetch batched Open-Meteo forecasts (never faked)
        try:
            forecast_map = fetch_forecasts_for_points(
                all_cp_coords, forecast_days=forecast_days, step_deg=grid_step
            )
        except WeatherError as exc:
            return Response(
                {"error": f"Weather forecast service failed: {exc}"},
                status=status.HTTP_502_BAD_GATEWAY,
            )

        # 5. Evaluate checkpoint weather & risk rules (missing -> "Unknown")
        unknown_cp_count = 0
        evaluated_routes: list[dict] = []
        for rt in raw_routes:
            evaluated_cps: list[dict] = []
            for cp in rt["checkpoints"]:
                k = weather_grid_key(cp["lat"], cp["lon"], grid_step)
                fc = forecast_map.get(k)
                eta_dt = datetime.fromisoformat(cp["eta_utc"])
                wx = (
                    lookup_eta_weather(
                        fc, eta_dt, is_destination=bool(cp.get("is_destination"))
                    )
                    if fc
                    else None
                )

                if wx is None:
                    unknown_cp_count += 1
                    evaluated_cps.append(
                        {
                            **cp,
                            "weather_available": False,
                            "wind_mph": None,
                            "wind_gust_mph": None,
                            "wind_dir": None,
                            "temp_f": None,
                            "rain_in_hr": None,
                            "snow_in_hr": None,
                            "forecast_time_utc": None,
                            "precip_hour_utc": None,
                            "risk_level": None,
                            "risk_label": "Unknown",
                            "wind_base_label": "Unknown",
                            "wind_final_label": "Unknown",
                            "rain_label": "Unknown",
                            "snow_label": "Unknown",
                            "load_escalated": False,
                            "dominant_factor": "unknown",
                            "reasons": [
                                "Weather data missing or ETA exceeds live forecast range (marked Unknown, never treated as Low)."
                            ],
                        }
                    )
                else:
                    risk = evaluate_checkpoint_weather(
                        wx["wind_mph"],
                        wx["rain_in_hr"],
                        wx["snow_in_hr"],
                        load_weight_lb,
                    )
                    evaluated_cps.append(
                        {
                            **cp,
                            "weather_available": True,
                            "wind_mph": wx["wind_mph"],
                            "wind_gust_mph": wx["wind_gust_mph"],
                            "wind_dir": wx.get("wind_dir"),
                            "temp_f": wx.get("temp_f"),
                            "rain_in_hr": wx["rain_in_hr"],
                            "snow_in_hr": wx["snow_in_hr"],
                            "forecast_time_utc": wx["forecast_time_utc"],
                            "precip_hour_utc": wx["precip_hour_utc"],
                            "risk_level": int(risk.level),
                            "risk_label": risk.label,
                            "wind_base_label": risk.wind_base_level.label,
                            "wind_final_label": risk.wind_final_level.label,
                            "rain_label": risk.rain_level.label,
                            "snow_label": risk.snow_level.label,
                            "load_escalated": risk.load_escalated,
                            "dominant_factor": risk.dominant_factor,
                            "reasons": risk.reasons,
                        }
                    )

            rt["checkpoints"] = evaluated_cps
            summary = summarize_route_risk(
                evaluated_cps,
                total_miles=rt["distance_miles"],
                duration_minutes=rt["duration_seconds"] / 60.0,
            )
            evaluated_routes.append(
                {
                    "id": rt["id"],
                    "name": rt["name"],
                    "via": rt.get("via", ""),
                    "provider": rt["provider"],
                    "geometry": {
                        "type": "LineString",
                        "coordinates": simplify_geojson_line(rt["coords"]),
                    },
                    "risk_segments": build_colored_segments(
                        rt["coords"], rt["distance_miles"], evaluated_cps
                    ),
                    "checkpoints": evaluated_cps,
                    "summary": summary,
                }
            )

        if unknown_cp_count > 0:
            warnings.append(
                f"{unknown_cp_count} checkpoint(s) lack live forecast coverage and are marked 'Unknown' (never assumed Low/Safe)."
            )

        # 6. Rank routes strictly and build explanation
        ranking = rank_and_explain_routes(evaluated_routes)

        # 7. Evaluate "Best time to leave" across +0h..+48h reusing cached forecast_map
        window_results: list[dict] = []
        for offset_h in (0, 3, 6, 12, 18, 24, 36, 48):
            cand_dep = dep_utc + timedelta(hours=offset_h)
            if cand_dep > now_utc + timedelta(hours=72):
                continue
            cand_routes: list[dict] = []
            all_complete = True
            for rt in raw_routes:
                cand_cps: list[dict] = []
                for cp in rt["checkpoints"]:
                    k = weather_grid_key(cp["lat"], cp["lon"], grid_step)
                    fc = forecast_map.get(k)
                    base_eta = datetime.fromisoformat(cp["eta_utc"])
                    shifted_eta = base_eta + timedelta(hours=offset_h)
                    wx = (
                        lookup_eta_weather(
                            fc, shifted_eta, is_destination=bool(cp.get("is_destination"))
                        )
                        if fc
                        else None
                    )
                    if wx is None:
                        all_complete = False
                        cand_cps.append({"segment_miles": cp["segment_miles"], "risk_level": None})
                    else:
                        rk = evaluate_checkpoint_weather(
                            wx["wind_mph"], wx["rain_in_hr"], wx["snow_in_hr"], load_weight_lb
                        )
                        cand_cps.append(
                            {"segment_miles": cp["segment_miles"], "risk_level": int(rk.level)}
                        )
                cand_sum = summarize_route_risk(
                    cand_cps,
                    total_miles=rt["distance_miles"],
                    duration_minutes=rt["duration_seconds"] / 60.0,
                )
                cand_routes.append({"id": rt["id"], "name": rt["name"], "summary": cand_sum})

            best_cand = min(cand_routes, key=lambda r: route_sort_key(r["summary"]))
            window_results.append(
                {
                    "offset_hours": offset_h,
                    "departure_utc": cand_dep.isoformat().replace("+00:00", "Z"),
                    "complete_forecast": all_complete,
                    "best_route_id": best_cand["id"],
                    "best_route_name": best_cand["name"],
                    "best_summary": best_cand["summary"],
                }
            )

        best_departure = summarize_best_departure_windows(window_results)

        # 8. Build 0 to 48h corridor heatmap anchored strictly at departure_utc
        heatmap = build_corridor_heatmap(
            raw_routes,
            forecast_map,
            departure_utc=dep_utc,
            load_weight_lb=load_weight_lb,
            step_deg=grid_step,
            forecast_days=forecast_days,
        )
        heatmap["anchor_timezone"] = origin["timezone"]

        # 9. Fetch official active NOAA NWS alerts along sample corridor points (fail-safe)
        alert_pts = [(origin["lat"], origin["lon"]), (dest["lat"], dest["lon"])]
        for rt in raw_routes[:2]:
            if rt.get("midpoint"):
                alert_pts.append(rt["midpoint"])
        nws_alerts = fetch_corridor_nws_alerts(alert_pts)

        return Response(
            {
                "origin": origin,
                "destination": dest,
                "departure_utc": dep_utc.isoformat().replace("+00:00", "Z"),
                "load_weight_lb": load_weight_lb,
                "spacing_miles": spacing,
                "recommended_route_id": ranking["recommended_route_id"],
                "all_routes_no_travel": ranking["all_routes_no_travel"],
                "any_route_unknown": ranking["any_route_unknown"],
                "recommended_has_unknown": ranking["recommended_has_unknown"],
                "deciding_rule": ranking["deciding_rule"],
                "explanation": ranking["explanation"],
                "best_departure": best_departure,
                "alerts": nws_alerts,
                "warnings": warnings,
                "routes": ranking["ranked_routes"],
                "heatmap": heatmap,
            }
        )
