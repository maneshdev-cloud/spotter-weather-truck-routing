# Beginner Interview Guide: How This App Works

If a Spotter interviewer asks how any part of your project works, use this plain-English cheat sheet.

---

## 1. The Big Picture (How Data Flows)

When a user clicks **"Analyze Safest Route"**:
1. **React (`frontend/src/App.tsx`)** sends `POST /api/routes/analyze` with Origin, Destination, Departure Time (converted to UTC), Load Weight (`lb`), and Checkpoint Spacing (`10`, `25`, or `50` miles).
2. **Geocoding Adapter (`backend/routing/adapters/geocoding_adapter.py`)** resolves locations using **Photon** (autocomplete-safe) or optional server-side TomTom/Geoapify keys—never breaking Nominatim's autocomplete ban.
3. **Truck Routing Adapter (`backend/routing/adapters/routing_adapter.py`)** calls **TomTom Truck** (if `TOMTOM_API_KEY` is configured) or **Valhalla** (`costing="truck"`). If a highway like I-70 returns `<3` routes, it computes perpendicular highway detours; if a coast-to-coast trip exceeds Valhalla's 1,500 km cap, it stitches `<650 mi` truck-routed hops. **It never passes off car routes as truck routes.**
4. **Checkpoints (`backend/routing/checkpoints.py`)** walks along each route every `10`, `25`, or `50` miles (always including both ends) and computes each checkpoint's exact UTC arrival time (`eta_utc`).
5. **Weather Adapter (`backend/routing/adapters/weather_adapter.py`)** batches all unique coordinates into **Open-Meteo** in `mph` and `inch` units and aligns:
   - **`wind_speed_10m`** (instantaneous value) to the nearest hour.
   - **`rain` (incl. showers) and `snowfall`** (preceding-hour total, not snow depth) to the `[H, H+1)` hour bucket stored at `H+1`.
   - Missing or out-of-range forecasts stay **`Unknown`**, never `Low`.
6. **Risk Engine (`backend/routing/risk_engine.py`)** evaluates wind, rain, snow, and load rules, assigns halfway-to-neighbor miles to each checkpoint, ranks routes in strict safety order, checks `+0h..+24h` departure windows, and explains **"Why This Route Won"**.
7. **Map (`frontend/src/components/MapView.tsx`)** renders all 3 routes, colored risk segments, clickable checkpoints, and the **0–48h-from-departure WebGL heatmap**.

---

## 2. File-by-File Map (Where Everything Lives)

- **`backend/routing/risk_engine.py`**: Pure Python math with zero network calls (`classify_wind`, `classify_rain`, `classify_snow`, `apply_load_rules`, `compute_segment_miles`, `rank_and_explain_routes`, `summarize_best_departure_windows`).
- **`backend/routing/adapters/`**: Clean separation of Routing, Weather, and Geocoding providers with server-side API keys (`.env.example`).
- **`backend/routing/checkpoints.py`**: Polyline decoding, Haversine spacing, UTC ETA interpolation, and risk-colored GeoJSON segment splitting.
- **`frontend/src/components/MapView.tsx`**: MapLibre GL JS + OpenFreeMap Positron tiles; preloads all 49 hours once and scrubs the heatmap on the GPU via `map.setFilter(...)`.
- **`frontend/src/components/RouteComparison.tsx`**: "Why This Route Won" banner (`Do not depart` / `Unknown Data` / `Recommended`), Best Time to Leave chips, audit table, clickable Risk Timeline bars, and "Show the Math" checkpoints.

---

## 3. Common Spotter Interview Questions & Short Answers

- **Q: Why did you separate routing and weather into adapters?**
  - *A:* So we can switch between keyless Valhalla (`costing="truck"`) and commercial TomTom (`TOMTOM_API_KEY` kept safely on the Django server) without touching the risk engine or React UI—and guarantee we never fall back to car routing.

- **Q: Why does rain/snow alignment differ from wind alignment in Open-Meteo?**
  - *A:* Open-Meteo's docs define `wind_speed_10m` as an **instantaneous** reading at timestamp `T`, whereas `rain` (including showers) and `snowfall` are **preceding-hour totals** covering `(T-1h) -> T`. So if a truck arrives at `14:20 UTC`, instantaneous wind comes from `14:00`, while precipitation falling during `[14:00, 15:00)` comes from the `15:00` bucket.

- **Q: How do you handle missing weather data?**
  - *A:* Missing or out-of-horizon data is marked **`Unknown`**, never **`Low`**. Any route with Unknown miles is clearly flagged in the UI and cannot be presented as verified safe.

- **Q: Why use MapLibre GL instead of `leaflet.heat`?**
  - *A:* MapLibre filters all 49 preloaded hourly heatmap frames directly on the GPU (`setFilter`) at 60 FPS with zero network calls per slider move, whereas CPU canvas plugins stutter during rapid scrubbing.
