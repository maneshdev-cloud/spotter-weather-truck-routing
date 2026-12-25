# Spotter Weather-Aware Truck Routing

A full-stack **React + TypeScript + MapLibre GL** and **Django REST Framework** web application that helps commercial truck drivers choose the safest US route based on **time-dependent weather forecasts**, **cargo load weight**, and **travel time**.

---

## Core Capabilities

- **Strict Truck-Only Routing Adapter**: Uses **Valhalla** (`costing="truck"`, `alternates=2`) out of the box—or **TomTom Commercial Truck Routing** (`travelMode=truck`, `maxAlternatives=2`) if `TOMTOM_API_KEY` is configured server-side.
  - When Valhalla returns `<3` native alternates (such as single-Interstate I-70), it generates highway alternatives using lateral guide waypoints and runs an anti-backtrack monotonicity check.
  - When a cross-country route exceeds Valhalla FOSSGIS's 1,500 km (~932 mi) single-request distance limit (e.g., LA -> NYC), it stitches truck-routed hops along spherical great-circle waypoints (and two mild lateral corridors) and warns explicitly in the UI that multi-hop stitching can add ~5-15% distance vs. a single-pass Interstate route. **Never passes off car routes as truck routes.**
- **Nonstop ETA & Render Cold-Start Behavior**:
  - **Nonstop driving assumption:** Checkpoint ETAs are derived from route distance/duration and **assume continuous nonstop driving at route speeds with no FMCSA Hours-of-Service rest breaks modeled** (stated in both the UI and this README).
  - **Sleeping backend UX:** Render's free tier sleeps after 15 minutes of inactivity (~20-45s wakeup). The React frontend automatically polls `/api/health` on load and retries `502`/`503`/`504` responses while showing a calm **"Waking up free Render backend server..."** notice instead of a red error or blank screen.
- **Policy-Compliant Geocoding Adapter**: Uses **Photon** (or optional server-side TomTom / Geoapify keys) for autocomplete, strictly avoiding Nominatim during typeahead to comply with OSMF usage policies.
- **ETA-Aligned Weather Adapter (`Open-Meteo`)**: Samples checkpoints every **10, 25, or 50 miles** (including both ends), computes exact UTC arrival times from route duration, and matches:
  - `wind_speed_10m` (`mph`) as an **instantaneous** reading at the nearest hourly timestamp.
  - `rain` (includes convective showers) & `snowfall` (snowfall amount, not snow depth, in `in/hr`) as **preceding-hour totals** aligned to the travel hour bucket `[H, H+1)` stored at `H+1`.
  - Missing or out-of-range forecasts return **`Unknown`**—never assumed `Low` or `Safe`.
- **"Why This Route Won", Risk Timeline & "Show the Math"**: Compares all 3 routes in strict safety order, renders clickable mile-by-mile Risk Timelines that zoom the map directly to danger zones, and expands every checkpoint to show exact wind, rain, snow, load escalation, arrival time, and the triggering rule.
- **GPU-Accelerated 0–48 Hour Corridor Heatmap (from Departure)**: Fetches all 49 hours (`+0h` to `+48h` from `departure_utc`) in one batched backend request so scrubbing the slider makes **zero network calls**.
- **Best Time to Leave Optimizer**: Reuses already-fetched Open-Meteo data (0 extra network calls) to test `+0h`, `+3h`, `+6h`, `+12h`, `+18h`, and `+24h` departure offsets and highlight safer departure windows.

---

## Risk Thresholds & Ranking Rules

| Level | Wind (mph) | Rain (in/hr) | Snowfall (in/hr) |
| :--- | :--- | :--- | :--- |
| **Low** | `< 25` | `< 0.10` | `< 0.5` |
| **Moderate** | `25 to < 35` | `0.10 to < 0.25` | `0.5 to < 1.0` |
| **High** | `35 to < 45` | `0.25 to < 0.50` | `1.0 to < 2.0` |
| **Severe** | `45 to < 55` | `0.50 to 1.00` | `2.0 to 3.0` |
| **No Travel** | `>= 55` | `> 1.00` | `> 3.0` |

- **Load Rules:**
  - Wind `45 to < 55 mph` and load `> 30,000 lb` -> **No Travel**
  - Wind `35 to < 45 mph` and load `> 40,000 lb` -> **Severe**
- **Missing Data:** Marked **`Unknown`** (`risk_level = None`), never `Low`. If any route has Unknown data, the UI warns explicitly and refuses to present it as verified safe.
- **Ranking Order (Fewer / Lower Wins):** Each checkpoint covers half the distance to its neighbors. Routes compare strictly by:
  1. `No Travel` miles
  2. `Severe` miles
  3. `High` miles
  4. Distance-weighted average risk (`Low=0` to `No Travel=4`; verified complete forecasts preferred over `Unknown` on exact ties)
  5. Travel time
- **All-Unsafe Warning:** If every route has `No Travel` miles, the app warns **`"Do not depart"`** and presents the least bad option.

---

## Architecture & Adapters

```text
backend/routing/
├── adapters/
│   ├── routing_adapter.py    # TomTom Truck (if TOMTOM_API_KEY set) + Valhalla Truck
│   ├── weather_adapter.py    # Open-Meteo batcher + instant wind vs preceding-hour precip
│   └── geocoding_adapter.py  # Photon / TomTom / Geoapify (autocomplete-safe)
├── checkpoints.py            # Polyline6 decode, Haversine, 10/25/50 mi ETAs, colored segments
├── risk_engine.py            # Pure threshold, load, segment-mile, ranking, and window logic
└── views.py                  # Stateless DRF endpoints (/api/health, /api/geocode, /api/routes/analyze)
```

---

## Local Setup & Running Tests

### 1. Backend
```bash
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1   # macOS/Linux: source .venv/bin/activate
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
Open `http://localhost:5173`. Vite proxies `/api/*` to `http://127.0.0.1:8000`.

---

## Project Docs

- [Phase 1 Research Summary PDF](./Spotter_Phase1_Research_Summary.pdf)
- [Zero-Card Deployment Steps (Render + Vercel)](./docs/DEPLOYMENT_GUIDE.md)
- [Loom Walkthrough Script](./docs/LOOM_SCRIPT.md)
- [Beginner Interview Code Guide](./docs/INTERVIEW_CODE_GUIDE.md)
