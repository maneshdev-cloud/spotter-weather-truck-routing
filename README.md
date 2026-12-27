# Spotter Weather-Aware Truck Routing

[![CI](https://github.com/maneshdev-cloud/spotter-weather-truck-routing/actions/workflows/ci.yml/badge.svg)](https://github.com/maneshdev-cloud/spotter-weather-truck-routing/actions/workflows/ci.yml)

**A React + Django truck safety router that ranks 3 commercial truck corridors using checkpoint-level ETA weather, cargo load escalation rules, active NOAA NWS alerts, an interactive corridor wind/gust chart, a live US NEXRAD radar toggle, and a GPU-driven 0–48 hour corridor heatmap.**

- **Live Hosted App (Vercel):** https://spotter-weather-truck-routing-xi.vercel.app
- **Backend API Health (Render Free Tier):** https://spotter-truck-routing-api-qlfj.onrender.com/api/health

![Spotter Weather Router Desktop Live Screenshot](./docs/screenshot-desktop.png)

---

## 3-Step Local Run Guide

1. **Clone & configure environment templates** (no API keys required to start):
   ```bash
   git clone https://github.com/maneshdev-cloud/spotter-weather-truck-routing.git
   cd spotter-weather-truck-routing
   ```
2. **Start the Django REST backend** (port `8000`):
   ```bash
   cd backend
   python -m venv .venv
   .\.venv\Scripts\Activate.ps1   # macOS/Linux: source .venv/bin/activate
   pip install -r requirements.txt
   python manage.py runserver 8000
   ```
3. **Start the React + Vite frontend** (port `5173`, proxies `/api/*` to `:8000`):
   ```bash
   cd frontend
   npm install
   npm run dev
   ```
   Open `http://localhost:5173`.

---

## Architecture Diagram

```mermaid
flowchart LR
  UI["React 19 + TypeScript UI<br/>(App / RouteComparison / HeatmapSlider)"] -->|POST /api/routes/analyze| API["Django REST API<br/>(views.py, stateless + LocMemCache)"]
  API --> GEO["Geocoding Adapter<br/>(Photon / TomTom / Nominatim submit)"]
  API --> RT["Truck Routing Adapter<br/>(Valhalla truck / TomTom truck)"]
  RT --> CP["Checkpoint & ETA Engine<br/>(10/25/50 mi, UTC ISO-8601)"]
  CP --> WX["Weather Adapter<br/>(Open-Meteo primary -> NOAA NWS fallback)"]
  WX --> RE["Pure Risk & Ranking Engine<br/>(risk_engine.py, zero I/O)"]
  RE -->|JSON + 49-hour static heatmap| MAP["MapLibre GL + OpenFreeMap<br/>(setPaintProperty 60 FPS scrub)"]
```

- **`backend/routing/risk_engine.py`**: Zero-I/O pure functions (`classify_wind`, `classify_rain`, `classify_snow`, `apply_load_rules`, `compute_segment_miles`, `summarize_route_risk`, `rank_and_explain_routes`, `summarize_best_departure_windows`).
- **`backend/routing/checkpoints.py`**: Polyline6 decoding, Haversine distance, 10/25/50 mi sampling (including both endpoints), UTC ETAs, GeoJSON risk-colored segment splitting.
- **`backend/routing/adapters/`**: Isolated adapters for routing, geocoding, and weather with server-side optional keys (`TOMTOM_API_KEY`, `GEOAPIFY_API_KEY`).

---

## Risk Thresholds & Ranking Rules

| Risk Level (Score) | Wind (`mph`) | Rain (`in/hr`) | Snowfall (`in/hr`) | Color & Marker |
| :--- | :--- | :--- | :--- | :--- |
| **Low (`0`)** | `< 25` | `< 0.10` | `< 0.5` | Green |
| **Moderate (`1`)** | `25 to < 35` | `0.10 to < 0.25` | `0.5 to < 1.0` | Amber `[M]` |
| **High (`2`)** | `35 to < 45` | `0.25 to < 0.50` | `1.0 to < 2.0` | Orange `[H]` |
| **Severe (`3`)** | `45 to < 55` | `0.50 to 1.00` | `2.0 to 3.0` | Red `[S]` |
| **No Travel (`4`)** | `>= 55` | `> 1.00` | `> 3.0` | Crimson Dashed `[!]` |
| **Unknown (`None`)** | Missing / out of range | Missing / out of range | Missing / out of range | Slate `[?]` |

- **Load Escalation Rules (`load_weight_lb`):**
  - `wind >= 55 mph` -> **No Travel** for any load.
  - `45 <= wind < 55 mph` and `load > 30,000 lb` -> **No Travel**.
  - `35 <= wind < 45 mph` and `load > 40,000 lb` -> **Severe**.
- **Worst-Condition Rule:** Each checkpoint level = `max(wind_with_load, rain, snow)`.
- **Strict Lexicographic Ranking Order (Fewer / Lower Wins):**
  1. Fewer **No Travel** miles
  2. Fewer **Severe** miles
  3. Fewer **High** miles
  4. Verified complete weather (`unknown_miles == 0`) over partial/unknown data on exact ties
  5. Lower distance-weighted **average risk score** (`0.00` to `4.00`)
  6. Shorter **travel time** (`duration_minutes`)
- **All-Unsafe & Unknown Policy:** If every route has `No Travel` miles, the app warns **`"Do not depart"`** and labels the top option `"Least Bad"`. Missing/out-of-horizon weather stays **`Unknown`** (never `Low`), triggers a warning banner, and prevents a `"SAFEST PICK"` safe badge.

---

## Assumptions and Ambiguities

1. **Threshold Boundary Overlaps in Raw Prompt:**
   - Wind gaps (`25-34`, `35-44`, `45-54` in the original PDF) omit values like `34.5 mph`; implemented strictly as half-open intervals `[25, 35)`, `[35, 45)`, `[45, 55)`.
   - Rain (`0.10-0.25`, `0.25-0.50`, `0.50-1.00`) and Snow (`0.5-1.0`, `1.0-2.0`, `2.0-3.0`) share upper/lower endpoints in the prompt table; implemented safely so lower severe thresholds take priority (`0.25 -> High`, `0.50 -> Severe`, `1.00 -> Severe`, `>1.00 -> No Travel`; `1.0 -> High`, `2.0 -> Severe`, `3.0 -> Severe`, `>3.0 -> No Travel`). Exact load edges `30,000 lb` and `40,000 lb` do **not** trigger escalation because the rules require strictly `> 30,000` and `> 40,000`.
2. **`No Travel` vs `Severe` Ranking Precedence:**
   - The PDF listed Severe miles first without explicitly naming `No Travel` miles in the tie-break order. Following fleet safety logic and Master instructions, **fewest `No Travel` miles** is enforced as Criterion #1 before `Severe` miles, `High` miles, `Unknown` completeness, average risk, and travel time.
3. **Distance-Weighted Segment Miles & Average Risk:**
   - Each checkpoint covers half the distance to its preceding and following checkpoints (`[0, (m_i + m_{i+1})/2]`, etc.), so `sum(segment_miles) == total_miles` strictly. `avg_risk_score = sum(level_i * segment_miles_i) / known_miles`, avoiding bias from uneven trailing segments at destinations.
4. **Nonstop Driving ETA Assumption (No FMCSA HOS Breaks):**
   - Checkpoint ETAs linearly interpolate total truck route duration across accumulated polyline distance from `departure_utc`. Rest breaks (e.g., 11-hour driving limits / 30-min HOS breaks) are **not modeled**, and both the UI and README state this assumption explicitly.
5. **Truck-Only Routing, Alternatives & Long-Route Stitching:**
   - Uses Valhalla `costing="truck"` (or TomTom `travelMode=truck` when `TOMTOM_API_KEY` is set) and **never falls back to car routes**.
   - Single-Interstate corridors returning `<3` native alternatives generate distinct lateral highway detours screened by `_has_absurd_backtrack`.
   - Routes exceeding Valhalla FOSSGIS's 1,500 km (~932 mi) single-request limit (`LA -> NYC`) stitch `<750 mi` truck-routed hops along spherical great-circle waypoints and two mild lateral arcs (~5-15% longer than a single-pass Interstate route), disclosed transparently in a UI warning banner.
6. **Time Zones & Daylight Saving Transitions:**
   - Backend stores and computes everything in UTC ISO-8601 (`eta_utc`, `forecast_time_utc`, `precip_hour_utc`), avoiding skipped/duplicate DST hours. Frontend formats local display with explicit zone abbreviation (`timeZoneName: 'short'`) alongside UTC.
7. **Weather Temporal Alignment & Cloud Fallback:**
   - Open-Meteo `wind_speed_10m` (instantaneous) aligns to `round(eta_utc)`, whereas `rain` (including convective showers) and `snowfall` (snowfall amount, not snow depth) align to the preceding-hour sum bucket `[H, H+1)` stored at `H+1`.
   - When Open-Meteo rate-limits shared PaaS IPs (`HTTP 429` on Render), `weather_adapter.py` falls back to official **NOAA NWS (`api.weather.gov`)** `forecastGridData` (`max_anchors=20` synoptic clusters with sub-freezing QPF/snowfall separation). If both upstream providers fail, the backend returns HTTP `502` and never fabricates data.

### Hand-Verified 5-Checkpoint Live Trip Audit (`Cleveland, OH -> Buffalo, NY`, `load=42,000 lb`, `spacing=50 mi`)

Route 1 (`191.0 mi`, `185.1 min`, departed `2026-12-25T20:55:48Z`):

| CP | Mile | Seg (mi) | ETA (UTC) | Wind (`mph` @ Hour) | Rain / Snow (`in/hr` @ Bucket) | Wind / Rain / Snow -> Final |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 0 | `0.0` | `25.00` | `20:55:48Z` | `19.6` @ `21:00Z` | `0.00 / 0.00` @ `21:00Z` | Low / Low / Low -> **Low (0)** |
| 1 | `50.0` | `50.00` | `21:44:15Z` | `17.3` @ `22:00Z` | `0.00 / 0.02` @ `22:00Z` | Low / Low / Low -> **Low (0)** |
| 2 | `100.0` | `50.00` | `22:32:43Z` | `18.4` @ `23:00Z` | `0.00 / 0.05` @ `23:00Z` | Low / Low / Low -> **Low (0)** |
| 3 | `150.0` | `45.48` | `23:21:10Z` | `25.3` @ `23:00Z` | `0.00 / 0.12` @ `00:00Z` | Mod / Low / Low -> **Moderate (1)** |
| 4 | `191.0` | `20.48` | `00:00:52Z` | `34.5` @ `00:00Z` | `0.00 / 0.13` @ `01:00Z` | Mod / Low / Low -> **Moderate (1)** |

- **Hand Totals (Route 1):** `Low = 25 + 50 + 50 = 125.00 mi`, `Moderate = 45.48 + 20.48 = 65.96 mi`, `High/Severe/No Travel = 0.0 mi`, weighted `avg_risk_score = 65.96 / 190.96 = 0.345` (**matches server `0.345` exactly**).
- **Live Ranking Agreement:** Route 3 (`avg 0.234`) > Route 2 (`avg 0.289`) > Route 1 (`avg 0.345`), recommending Route 3 on Criterion #4.

---

## Test Instructions

```bash
# Backend lint + 31 unit & API tests (boundaries, DST/UTC, NWS parser/alerts, failure paths)
cd backend
ruff check routing config
pytest -v

# Frontend strict TypeScript check (noUnusedLocals/Parameters) + production bundle
cd frontend
npx tsc --noEmit
npm run build
```

Automated CI runs all of the above on every push/PR in [`.github/workflows/ci.yml`](./.github/workflows/ci.yml).

---

## Limitations & Data Attribution

- **Free-Tier Cold Starts:** Render Free Web Services sleep after 15 minutes idle (~20–45s boot); the UI polls `/api/health` and shows `"Waking up free Render backend server..."` automatically.
- **Public Upstream Rate Limits & No Commercial SLAs:** Open-Meteo enforces shared cloud IP limits (`429` falls back to NOAA NWS for US routes, using up to 20 synoptic clusters on coast-to-coast corridors). Valhalla FOSSGIS and Photon carry fair-use rate limits.
- **Ephemeral In-Memory Cache:** Django `LocMemCache` clears on container sleep/restart.
- **Attribution:** Map tiles by [OpenFreeMap](https://openfreemap.org) & [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright); Truck routing by Valhalla (FOSSGIS) / TomTom; Weather by [Open-Meteo](https://open-meteo.com), [NOAA NWS](https://www.weather.gov), & [IEM NEXRAD](https://mesonet.agron.iastate.edu/ogc/); Geocoding by [Photon](https://photon.komoot.io).

---

## Repository Structure

```text
├── .github/workflows/ci.yml   # Automated backend lint/pytest + frontend tsc/build
├── backend/                   # Django REST API (config/, routing/adapters/, routing/tests/)
├── docs/                      # Deployment guide & live UI screenshot
├── frontend/                  # React + Vite + TypeScript + MapLibre GL client
├── render.yaml                # Render Blueprint specification
└── README.md
```

---

## Project Docs

- [Zero-Card Deployment Guide](./docs/DEPLOYMENT_GUIDE.md)
