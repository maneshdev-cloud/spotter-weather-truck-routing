# Beginner Interview Guide: How This App Works

If a Spotter interviewer asks how any part of your project works, use this plain-English cheat sheet.

---

## 1. The Big Picture (How Data Flows)

When a user clicks **"Analyze Safest Route"**:
1. **React (`frontend/src/App.tsx`)** sends `POST /api/routes/analyze` with Origin, Destination, Departure Time (converted to UTC), Load Weight (`lb`), and Checkpoint Spacing (`10`, `25`, or `50` miles).
2. **Geocoder (`backend/routing/geocoder.py`)** converts city/address strings into `(lat, lon)` coordinates using **Photon** (free, keyless) and falls back to **Nominatim** if needed.
3. **Router (`backend/routing/router_client.py`)** asks **Valhalla** (`costing="truck"`) for 3 truck routes. If a highway like I-70 only gives 1 route, it asks Valhalla for north/south detour routes using perpendicular `"through"` waypoints. If Valhalla fails, it falls back to **OSRM**.
4. **Checkpoints (`backend/routing/checkpoints.py`)** walks along each route's polyline every `10`, `25`, or `50` miles and calculates **when the truck arrives (`eta_utc`)** at each point based on route speed.
5. **Weather (`backend/routing/weather_client.py`)** groups all unique checkpoint coordinates and fetches 6 days of hourly wind, rain, and snow in **one batched Open-Meteo call**.
6. **Risk Engine (`backend/routing/risk_engine.py`)** grades each checkpoint, sums miles by risk level, ranks the 3 routes, and generates the **"Why This Route Won"** sentence.
7. **Map (`frontend/src/components/MapView.tsx`)** draws the 3 routes, risk-colored segments, checkpoints, and the **0–48h WebGL heatmap**.

---

## 2. File-by-File Map (Where Everything Lives)

### Backend (`backend/routing/`)
- **`risk_engine.py`**: Pure Python math with zero network calls. Easy to test!
  - `classify_wind`, `classify_rain`, `classify_snow`: Turn numbers into `0..4` (`LOW` to `NO_TRAVEL`).
  - `apply_load_rules`: Checks if load `> 30,000 lb` or `> 40,000 lb` makes wind more dangerous.
  - `compute_segment_miles`: Splits route miles between checkpoints using half-way boundaries so the segments add up to **100% of route miles** and short storms never vanish in averages.
  - `rank_and_explain_routes`: Sorts routes by `(no_travel_miles, severe_miles, high_miles, avg_risk_score, duration_minutes)` and builds the human explanation.
  - `summarize_best_departure_windows`: Evaluates `+0h` to `+24h` departure offsets using the already-fetched Open-Meteo batch (zero extra network calls) to see if waiting avoids danger.
- **`checkpoints.py`**:
  - `decode_polyline`: Unpacks Valhalla's compressed `polyline6` string into `(lat, lon)` points.
  - `build_checkpoints`: Places checkpoints every 10/25/50 miles + calculates each checkpoint's ETA.
  - `build_colored_segments`: Splits the route line into colored GeoJSON pieces (`Green -> Yellow -> Orange -> Red -> Crimson`).
- **`weather_client.py`**:
  - Rounds coordinates to 2 decimal places (~0.7 mi) so nearby points share one Open-Meteo lookup.
  - Checks `hourly_units` defensively so units are always `mph` and `in/hr`.
  - Returns `None` (`Forecast Unavailable`) if an ETA is outside Open-Meteo's real forecast range—**never guesses data**.
- **`views.py`**: Validates inputs (`spacing` must be 10/25/50, `departure_time` cannot be in the past or >72h away), runs steps 2–6, and returns clean JSON or proper `400`/`422`/`502` HTTP errors.

### Frontend (`frontend/src/`)
- **`App.tsx`**: Holds form inputs, preset buttons, loading/error states, and triggers a silent `/api/health` ping on load so Render's free server wakes up early.
- **`MapView.tsx`**: Wraps **MapLibre GL JS** using OpenFreeMap tiles. Preloads all 49 heatmap hours once, then moves the slider using `map.setFilter(...)` on the GPU—making animation buttery smooth.
- **`RouteComparison.tsx`**: Shows the "Why This Route Won" box, the **Best Time to Leave** window comparison (`+0h..+24h`), the audit table, clickable **Risk Timeline** bars, and **"Show the Math"** checkpoint cards.
- **`HeatmapSlider.tsx`**: Play/pause and 0–48h slider bar.

---

## 3. Common Spotter Interview Questions & Short Answers

- **Q: Why did you choose Valhalla + Open-Meteo + MapLibre instead of Google Maps or Leaflet?**
  - *A:* Valhalla has a native `truck` profile with zero API key friction; Open-Meteo lets us batch 70 coordinates in a single 0.4s HTTP request with `mph` and `inch` units; and MapLibre renders heatmaps on the GPU (`setFilter`) at 60 FPS, whereas CPU canvas plugins like `leaflet.heat` stutter when dragging a 48-hour slider.

- **Q: How did you handle ambiguous rules in the prompt?**
  - *A:* For overlapping rain/snow bounds (like `0.25 in/hr`) and fractional wind gaps (like `34.5 mph`), safety comes first in trucking—so I chose the **safer higher-risk tier**, ranked **fewest `No Travel` miles first**, and documented every rule with matching unit tests in `test_risk_engine.py`.

- **Q: Why didn't you just average checkpoint scores?**
  - *A:* If a 500-mile route has 19 safe checkpoints and 1 blizzard checkpoint, a simple average looks calm. By weighting each checkpoint by its exact **segment miles** and tracking `no_travel_miles`, `severe_miles`, and `high_miles` separately before average risk, a 25-mile danger zone always stays visible and drives the ranking.

- **Q: How does your app avoid slow Render cold starts?**
  - *A:* Render's free tier sleeps after 15 minutes of inactivity. Our frontend fires a lightweight `/api/health` request as soon as the page mounts, waking the backend in the background while the user fills in their route. Also, keeping the Django API stateless means we don't risk Render's 30-day free Postgres database expiring.
