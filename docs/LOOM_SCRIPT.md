# Loom Walkthrough Script (Target: 6–7 Minutes)

**Goal:** Show the live working app and result in the **first 60 seconds**, then explain the risk logic, weather/routing architecture, and automated tests.

---

## 0:00 – 1:00 | Result First: Live App Tour (First Minute!)
*(Open the hosted live URL already loaded with the **Sacramento -> Reno** corridor.)*

> "Hi, I'm Manesh, and this is my Spotter Full Stack Developer submission: **Weather-Aware Truck Routing** built with React, TypeScript, MapLibre GL, and Django REST Framework.
>
> Looking at the live app right now: on load, it generates **3 distinct truck routes** from **Sacramento, CA to Reno, NV** across Donner Pass, samples weather at **each checkpoint's estimated arrival time**, and shows:
> 1. **Which route won and why** — ranked strictly by No Travel miles, Severe miles, High miles, distance-weighted average risk, and travel time.
> 2. **Best Time to Leave** — reusing the already-fetched forecast to compare `+0h` through `+24h` departure offsets with a 1-click switch when delaying avoids Severe or No Travel miles.
> 3. **Clickable Risk Timeline & 0–48h Heatmap** — each route has a proportional bar showing where and when danger hits; clicking any hazard segment zooms right into that spot on the map, and scrubbing the 0–48h-from-departure slider runs on the GPU with zero network calls."

*(In the first minute: click one hazard segment on a Risk Timeline to zoom the map, click **Show Math**, and scrub the 0–48h slider.)*

---

## 1:00 – 2:30 | "Show the Math", Load Rules & Honest Safety Warnings
*(Switch departure `+24h` or toggle Load Weight across `35k lb` / `45k lb`, and click **Show All Math**.)*

> "Because correctness is 40% of the score, every checkpoint exposes the full math: instantaneous wind in `mph`, rain in `in/hr`, snowfall in `in/hr`, cargo load escalation (`>30,000 lb` on `45 to <55 mph` wind -> No Travel; `>40,000 lb` on `35 to <45 mph` wind -> Severe), and the exact rule that set the level.
>
> If every route hits `No Travel`, the banner switches to **`Do not depart`** and surfaces the least bad option; and if any checkpoint lacks forecast coverage, it is marked **`Unknown`** and never disguised as `Low` or `Safe`."

---

## 2:30 – 4:00 | Routing, Weather Semantics & Edge Cases
*(Open **Rules** in the header and test **Denver -> Kansas City**.)*

> "Three engineering details I verified directly against API docs and live calls:
> 1. **Truck-only routing adapter:** Uses Valhalla `costing="truck"` (or TomTom `travelMode=truck` via server-side `TOMTOM_API_KEY`) with perpendicular highway detours on single-Interstate corridors like I-70, and **never** passes off car routes as truck routes.
> 2. **Open-Meteo hour alignment:** Verified from Open-Meteo docs that `wind_speed_10m` is instantaneous at timestamp `T`, while `rain` (including showers) and `snowfall` are **preceding-hour sums**, so `eta_utc` matches wind to the nearest hour and precipitation to the `[H, H+1)` bucket.
> 3. **Edge cases:** Handles `<3` routes, same origin/destination, past departures, >forecast-horizon trips, and API failures cleanly."

---

## 4:00 – 5:45 | Code Architecture & Automated Boundary Tests
*(Show `backend/routing/risk_engine.py`, `backend/routing/adapters/`, and run `pytest -v` in terminal.)*

> "In code, routing, weather, and geocoding live behind separate adapters with keys server-side, while `risk_engine.py` holds pure, zero-IO logic: exact wind (`<25`, `25-<35`, `35-<45`, `45-<55`, `>=55`), rain, and snow inequalities, halfway-to-neighbor segment miles, and ranking.
>
> Running `pytest -v` executes **22 automated unit and integration tests** covering every threshold boundary, `Unknown` handling, `"Do not depart"`, instantaneous vs preceding-hour alignment, and API errors—all passing in under 1 second.
>
> Thanks for watching!"
