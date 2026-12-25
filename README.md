# Spotter Weather-Aware Truck Routing

A full-stack **React + TypeScript + MapLibre GL** and **Django REST Framework** web application that helps commercial truck drivers and dispatchers choose the safest US route based on **time-dependent weather forecasts**, **cargo load weight**, and **travel time**.

---

## Core Capabilities

- **3 Distinct Truck Route Alternatives**: Uses **Valhalla** (`costing="truck"`, `alternates=2`) with a perpendicular highway detour fallback so even single-Interstate corridors (e.g., Denver -> Kansas City) return 3 genuinely distinct routes, plus an **OSRM** road-routing fallback if Valhalla is unreachable.
- **Best Time to Leave Optimizer**: Reuses the cached Open-Meteo forecast (0 extra API calls) to compare `+0h`, `+3h`, `+6h`, `+12h`, `+18h`, and `+24h` departures and highlights whether leaving later avoids `No Travel`, `Severe`, or `High` miles—with 1-click departure switching.
- **Clickable Risk Timeline & "Show the Math"**: Each route displays a proportional, time-ordered risk bar showing *where and when* danger occurs (click any segment to zoom the map directly there), and every checkpoint expands to show exact wind, rain, snow, load escalation, arrival time, and the exact triggering rule.
- **ETA-Aligned Weather Sampling**: Samples checkpoints every **10, 25, or 50 miles** (including origin and destination), computes each checkpoint's exact arrival timestamp in UTC from departure time and route speed, and batches coordinates to **Open-Meteo** (`mph`, `in/hr`) in 1-2 requests.
- **Transparent Risk & Load Engine**: Evaluates wind, rain, snow, and load-weight escalation per checkpoint, tracks exact mile shares via Voronoi midpoint segments so short dangerous stretches remain visible, and ranks routes strictly with a plain-language **"Why This Route Won"** explanation.
- **GPU-Accelerated 0-48 Hour Corridor Heatmap**: Preloads 49 hourly weather slices (hours `+0` to `+48`) into browser memory and filters them on the GPU with **MapLibre GL JS** + **OpenFreeMap** at 60 FPS without network calls per slider move.
- **Honest Error & Forecast Handling**: Never fabricates weather data. Past departures, out-of-window ETAs, geocoding misses, same origin/destination, and upstream outages surface explicit, non-breaking error banners or `Forecast Unavailable` labels.

---

## Risk Thresholds & Unclear-Boundary Resolutions

Per the assessment specification and our **Safer Level** policy for ambiguous thresholds:

| Condition | Low | Moderate | High | Severe | No Travel |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Wind (mph)** | `< 25.0` | `25.0` to `34.0` | `> 34.0` to `44.0` | `> 44.0` to `54.0` | `> 54.0` (incl. `>= 55`) |
| **Rain (in/hr)** | `< 0.10` | `0.10` to `< 0.25` | `0.25` to `< 0.50` | `0.50` to `1.00` | `> 1.00` |
| **Snow (in/hr)** | `< 0.50` | `0.50` to `< 1.00` | `1.00` to `< 2.00` | `2.00` to `3.00` | `> 3.00` |

### Why these exact boundary inequalities were chosen (Safer-Level Notes)
1. **Overlapping Rain & Snow Endpoints**: The original prompt lists `0.10-0.25` and `0.25-0.50` for rain, and `0.5-1.0` / `1.0-2.0` / `2.0-3.0` for snow. At shared boundaries (`0.25`, `0.50` rain; `1.0`, `2.0` snow), the code picks the **safer (higher risk) tier**.
2. **Continuous Wind Gaps**: The original prompt lists integer bands `25-34`, `35-44`, `45-54`, and `>= 55`. API wind forecasts return floating-point values (e.g., `34.4 mph` or `54.6 mph`). Anything strictly above `34.0` steps up to **High**, strictly above `44.0` steps up to **Severe**, and strictly above `54.0` steps up to **No Travel**.
3. **Load Escalation Rules**:
   - Wind `> 54.0 mph` (incl. `>= 55 mph`) -> **No Travel** for any load.
   - Wind in Severe band (`> 44.0` to `54.0 mph`) + Load **`> 30,000 lb`** -> **No Travel** (`30,000 lb` exactly stays Severe).
   - Wind in High band (`> 34.0` to `44.0 mph`) + Load **`> 40,000 lb`** -> **Severe** (`40,000 lb` exactly stays High).
4. **Worst-Condition-Wins & Mile-Weighted Ranking**: Each checkpoint takes `max(wind_after_load, rain, snow)`. Routes are ranked ascending by:
   1. **Fewest No Travel miles** (placed first before Severe miles so unsafe routes never outrank safer ones)
   2. **Fewest Severe miles**
   3. **Fewest High miles**
   4. **Lowest mile-weighted average risk** (`Low=0, Moderate=1, High=2, Severe=3, No Travel=4`)
   5. **Shortest travel time**

---

## Tech Stack (100% Free, Zero Credit Card)

- **Backend**: Python 3.12, Django 5, Django REST Framework, `httpx`, `gunicorn`, `pytest`
- **Frontend**: React 19, TypeScript, Vite, `maplibre-gl`, `lucide-react`
- **External APIs (Keyless)**:
  - Routing: Valhalla FOSSGIS (`valhalla1.openstreetmap.de/route`) + OSRM fallback (`router.project-osrm.org`)
  - Geocoding: Photon (`photon.komoot.io/api/`) + Nominatim fallback (`nominatim.openstreetmap.org`)
  - Weather: Open-Meteo Forecast API (`api.open-meteo.com/v1/forecast`)
  - Map Tiles: OpenFreeMap Positron (`tiles.openfreemap.org/styles/positron`)

---

## Local Setup & Running Tests

### 1. Backend
```bash
cd backend
python -m venv .venv
# Windows PowerShell:
.\.venv\Scripts\Activate.ps1
# macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
pytest -v
python manage.py runserver 8000
```

### 2. Frontend
```bash
cd frontend
npm install
npm run dev
```
Open `http://localhost:5173`. Vite automatically proxies `/api/*` requests to `http://127.0.0.1:8000`.

---

## Project Docs

- [Phase 1 Research Summary PDF](./Spotter_Phase1_Research_Summary.pdf)
- [Zero-Card Deployment Steps (Render + Vercel)](./docs/DEPLOYMENT_GUIDE.md)
- [5-10 Minute Loom Walkthrough Script](./docs/LOOM_SCRIPT.md)
- [Beginner Interview Code Guide](./docs/INTERVIEW_CODE_GUIDE.md)
