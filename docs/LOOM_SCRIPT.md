# Loom Walkthrough Script (Target: 6–7 Minutes)

**Goal:** Show the live working app and results in the **first 60 seconds**, then explain the risk logic, edge-case engineering, and automated tests.

---

## 0:00 – 1:00 | Result First: Live App Tour (First Minute!)
*(Start recording with the hosted Vercel URL already open and warm, showing the live **Sacramento -> Reno** corridor on screen.)*

> "Hi, I'm Manesh, and this is my Spotter Full Stack Developer submission: **Weather-Aware Truck Routing** built with React, TypeScript, MapLibre GL, and Django REST Framework.
>
> Look right here at the live app: on load, it immediately fetches **3 distinct US truck routes** from **Sacramento, CA to Reno, NV** over Donner Pass, samples weather at **each checkpoint's estimated arrival time**, and tells the dispatcher in one glance:
> 1. **Which route won and exactly why** — here Route 3 beats Route 1 because it avoids High/Severe storm miles under the 5-step safety ranking.
> 2. **Best Time to Leave** — right below, it compares departures from `+0h` through `+24h` and shows if delaying departure avoids Severe or No Travel miles, with a 1-click button to apply that window.
> 3. **Risk Timeline & Map** — each route has a color-coded timeline bar showing *where and when* danger hits; clicking any hazard segment zooms straight into that checkpoint on the GPU-accelerated **0–48 hour corridor heatmap**."

*(In that first minute: click one hazard segment on the Risk Timeline to zoom the map, click **Show Math** on that checkpoint, and drag the bottom 0–48h slider so the reviewer sees the live heatmap move smoothly.)*

---

## 1:00 – 2:30 | Show the Math, Load Rules & No Travel Warnings
*(Click `+24h` or switch to `Chicago -> Dallas` / change Load Weight from `18k lb` to `45k lb`, then click **Show All Math**.)*

> "Correctness matters most here, so every checkpoint shows the exact math: wind in mph, rain in in/hr, snow in in/hr, arrival time in local and UTC, load escalation (`>30,000 lb` on Severe wind -> No Travel; `>40,000 lb` on High wind -> Severe), and the exact rule that set the verdict.
>
> When any route hits `No Travel`, it stands out unmistakably in deep hatched crimson—both on the map and in the timeline—and if all 3 routes are unsafe, the app displays a **NO SAFE ROUTE — DO NOT DISPATCH** alert pointing straight to the safest delayed departure window."

---

## 2:30 – 4:00 | Handling Hard Edge Cases Without Faking Data
*(Click **Rules** button in the header and show **Denver -> Kansas City** preset.)*

> "Three real-world details that break basic implementations:
> 1. **Single-Interstate corridors (Denver -> Kansas City):** Routing engines often return only 1 route on I-70. My Django backend detects `<3` routes and computes perpendicular `through` highway detours so drivers always see 3 distinct corridors.
> 2. **Ambiguous thresholds:** Rain and snow specs repeat endpoints like `0.25` and `0.50`, and wind specs leave fractional gaps between `34` and `35 mph`. I chose the **safer higher-risk tier** for every unclear boundary and ranked **fewest `No Travel` miles first** before `Severe` miles.
> 3. **Honest data & fast loading:** All 49 hourly heatmap frames and `+0h..+24h` departure checks reuse **one single batched Open-Meteo call**. If a route goes past the live forecast horizon or an API drops, the app marks `Forecast Unavailable` or shows a clean error—never synthetic weather."

---

## 4:00 – 5:45 | Code Walkthrough & Automated Boundary Tests
*(Switch to editor showing `backend/routing/risk_engine.py`, then run `pytest -v` in terminal.)*

> "Under the hood, I kept the architecture clean and modular:
> - `risk_engine.py` contains pure functions for wind/rain/snow classification, load escalation, Voronoi midpoint segment miles (so short severe stretches are never diluted by averages), route ranking, and departure-window optimization.
> - `checkpoints.py` handles polyline decoding and UTC ETA math.
> - `MapView.tsx` uses MapLibre GL's GPU `setFilter` so scrubbing 48 hours runs at 60 FPS with zero network calls per tick, and splits `maplibre-gl` into its own bundle chunk with full mobile tab support.
>
> Running `pytest -v` runs **20 automated unit and API tests** covering every boundary (`24.9 vs 25.0`, `34.1`, `0.25`, `30,000 vs 30,001 lb`, `40,000 vs 40,001 lb`), departure window optimization, and API outage handling—passing in under 1 second.
>
> Thank you for watching!"
