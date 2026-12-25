# Code Walkthrough & Likely Spotter Interview Questions

Use this cheat sheet if an interviewer asks how any piece of this codebase works or why specific engineering tradeoffs were made.

---

## 1. End-to-End Pipeline

1. **Frontend ([App.tsx](../frontend/src/App.tsx)):** Sends `POST /api/routes/analyze` with Origin, Destination, UTC `departure_time`, `load_weight_lb`, and `spacing_miles` (`10`/`25`/`50`). On mount, `waitForBackendWakeup` polls `/api/health` so Render free-tier cold starts show a calm notice instead of failing.
2. **Geocoding ([geocoding_adapter.py](../backend/routing/adapters/geocoding_adapter.py)):** Autocomplete queries Photon (or server-side TomTom/Geoapify keys) and never touches Nominatim during typing. Explicit form submit falls back to cached, 1 req/s rate-limited Nominatim for US addresses.
3. **Truck Routing ([routing_adapter.py](../backend/routing/adapters/routing_adapter.py)):** Queries TomTom Truck (if `TOMTOM_API_KEY` exists) or Valhalla (`costing="truck"`). Generates lateral highway alternatives (`_perpendicular_offset_points`) when `<3` alternates exist, stitches `<750 mi` truck hops above Valhalla's 1,500 km cap, and screens out backtracking (`_has_absurd_backtrack`) and near-duplicates (`_is_duplicate_route`). **Never falls back to car routing.**
4. **Checkpoints & ETAs ([checkpoints.py](../backend/routing/checkpoints.py)):** Samples polyline points every `10`, `25`, or `50` miles (always including Mile `0` and Destination), assigns `eta_utc` proportionally from route duration in UTC, and splits route geometry into risk-colored GeoJSON segments.
5. **Weather ([weather_adapter.py](../backend/routing/adapters/weather_adapter.py)):** Calls Open-Meteo first (`wind_speed_10m`, `rain`, `snowfall`, `mph`, `inch`, `UTC`). On shared-IP `HTTP 429` or outage, falls back to official US NOAA NWS (`api.weather.gov`) `forecastGridData` (`max_anchors=20` synoptic clustering, `2` polite worker threads, sub-freezing QPF/snowfall separation). Missing/beyond-horizon timestamps stay `None` -> `"Unknown"`.
6. **Pure Risk Engine ([risk_engine.py](../backend/routing/risk_engine.py)):** Classifies each factor, applies cargo load escalation, computes halfway-to-neighbor `segment_miles`, ranks routes strictly, checks `+0h..+48h` departure windows reusing already-fetched forecasts, and detects calm-today contrast windows.
7. **Map & GPU Heatmap ([MapView.tsx](../frontend/src/components/MapView.tsx)):** Packs 49 hourly weights onto `<= 75` static GeoJSON points (`h0..h48`) and updates `'heatmap-weight'` via `map.setPaintProperty` so slider scrubbing runs smoothly on the GPU with zero network calls and zero sidebar re-renders.

---

## 2. Likely Interview Questions & Concise Answers

1. **Q: Why does rain/snow alignment differ from wind alignment in Open-Meteo?**
   - **A:** Open-Meteo docs specify `wind_speed_10m` as an **instantaneous** snapshot at timestamp `T`, whereas `rain` (incl. showers) and `snowfall` are **preceding-hour sums** covering `(T - 1h) -> T`. So for an ETA at `14:20 UTC`, sustained wind uses nearest hour `14:00Z`, while precip falling during `[14:00, 15:00)` comes from the `15:00Z` bucket (destination right at `14:00Z` uses `14:00Z`).
2. **Q: Why add NOAA NWS fallback instead of relying solely on Open-Meteo?**
   - **A:** Testing our live Render deployment exposed Open-Meteo's shared PaaS NAT IP `HTTP 429` rate limit. Because Open-Meteo limits per outbound IP across all Render free-tier tenants on that host, keeping Open-Meteo primary (batched 90 coords/call) and adding official NOAA NWS (`api.weather.gov`) fallback guarantees reliable live US routing while never faking weather (`502` if both fail).
3. **Q: How did you resolve ambiguous bounds in the spec's risk table?**
   - **A:** The spec left gaps between wind bands (e.g. `34.5 mph`) and overlapping endpoints in rain/snow (e.g. `0.25`, `0.50`, `1.00`). We implemented continuous non-overlapping half-open lower intervals `[25, 35)`, `[35, 45)`, `[45, 55)` for wind, prioritized stricter classifications on overlapping rain/snow boundaries (`0.25 -> High`, `0.50 -> Severe`, `1.00 -> Severe`, `>1.00 -> No Travel`), ranked `No Travel` miles strictly ahead of `Severe` miles, and documented every ambiguity in `README.md`.
4. **Q: Why use halfway-to-neighbor `segment_miles` instead of counting checkpoints?**
   - **A:** On a `191 mi` route at `50 mi` spacing, the final leg `150 -> 191` only covers `41 mi` (split `[170.5, 191] = 20.48 mi` for Destination vs `45.48 mi` at Mile 150). Counting checkpoints equally would overweight short end-caps by 2.4x. Halfway boundaries guarantee `sum(segment_miles) == total_miles` strictly.
5. **Q: How do you guarantee `"Unknown"` weather isn't gamed as safe?**
   - **A:** Any missing/beyond-horizon checkpoint gets `risk_level=None` and `risk_label="Unknown"`. `route_sort_key` breaks ties in favor of verified complete forecasts (`0` before `1`), defaults completely unverified routes to worst average score `4.0`, triggers UI warnings, and suppresses `"SAFEST PICK"`.
6. **Q: How did you fix LA -> NYC slider frame drops in Chrome DevTools?**
   - **A:** Profiling showed three bottlenecks: (1) filtering `3,675` GeoJSON features via `setFilter` per drag event, (2) CSS `backdrop-filter: blur(8px)` over a WebGL `<canvas>` forcing GPU `glReadPixels` stalls, and (3) React re-rendering 369 sidebar checkpoints on every `sliderHour` update. Packing 49 hours onto `<= 75` static points updated with `setPaintProperty`, removing `backdrop-filter`, and memoizing `<RouteComparison>` / `<MapView>` lifted `LA -> NYC` drag performance to `59.8 FPS` desktop (`17.1 FPS` under 4x CPU mobile slowdown).
7. **Q: How do time zones and Daylight Saving transitions affect checkpoint ETAs?**
   - **A:** All route durations add elapsed seconds cleanly in timezone-aware UTC (`eta_utc`). Moving across EST/CST/MST/PST or crossing DST transitions (`March 8` spring-forward / `November 1` fall-back) never skips or duplicates forecast hours. The browser displays local time with explicit zone name (`timeZoneName: 'short'`) alongside UTC.
8. **Q: Why is `LocMemCache` risky in multi-worker production, and how would you scale it?**
   - **A:** Separate Gunicorn worker processes don't share `LocMemCache` RAM and lose state on Render container sleep. Putting `--workers 1 --threads 4` in `render.yaml` shares cache across threads for this single-container assessment; for real production traffic, swap `CACHES` in `settings.py` to managed Redis (`django-redis`) so rate-limit state, NWS `/points` lookups, and Open-Meteo tiles share globally across workers.
