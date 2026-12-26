# Loom Walkthrough Script (Target: 6 Minutes)

> **Preparation 1 minute before recording:** Open `https://spotter-truck-routing-api-qlfj.onrender.com/api/health` so Render is warm, then open `https://spotter-weather-truck-routing-xi.vercel.app` in a clean browser window.

---

## 0:00 – 1:00 | Live Result First (First Minute!)
*(Start on the live Vercel URL already loaded with **Cleveland, OH -> Buffalo, NY**.)*

> "Hi, I'm Manesh, and this is my Spotter Full Stack Developer submission: **Weather-Aware Truck Routing** built with React, TypeScript, MapLibre GL, and Django REST Framework.
>
> Within seconds of opening the live site, the app evaluates 3 distinct truck routes from **Cleveland to Buffalo** at a **42,000 lb** load weight and puts the recommendation right above the fold without scrolling: **Route 3 wins** over the faster Route 1 because avoiding shoreline wind keeps its distance-weighted average risk at `0.27` vs `0.33`.
>
> Inspired by top mobile apps like *Drive Weather* and *Weather on the Way*, the dashboard pairs the clickable Risk Timeline and SVG Corridor Wind/Gust Profile chart with live NOAA NWS active alerts, optional US NEXRAD Doppler radar tiles, shareable deep links, and 1-click Google Maps handoff—while keeping every Spotter risk threshold strictly enforced. Clicking any segment or chart dot zooms straight into that milepost, and scrubbing the **0 to 48-hour forecast slider** updates all corridors live at 60 FPS with zero network calls."

*(Demo actions inside Minute 1: point to the top recommendation banner, click the Risk Timeline segment to zoom, click and drag the 0–48h slider across +24h.)*

---

## 1:00 – 2:30 | Risk Rules, Load Escalation & Timezones
*(Click **Use +18h Departure**, then switch to **Sacramento -> Reno (Mountain Snow)**, show the calm-contrast `+24h` preview button, and click **Show All Math**.)*

> "Correctness carries 40% of the rubric, so every rule from the spec is isolated inside `backend/routing/risk_engine.py`:
> - Wind (`<25`, `25-<35`, `35-<45`, `45-<55`, `>=55` mph), Rain (`<0.10` to `>1.00` in/hr), and Snowfall (`<0.5` to `>3.0` in/hr), plus load escalation (`>30,000 lb` on `45 to <55 mph` -> No Travel; `>40,000 lb` on `35 to <45 mph` -> Severe).
> - Ranking compares strictly by: **(1) Fewest No Travel miles**, **(2) Severe miles**, **(3) High miles**, **(4) forecast completeness**, **(5) distance-weighted average risk**, and **(6) travel time**.
> - Every checkpoint stores arrival time in UTC (`eta_utc`), renders local time with explicit timezone abbreviation alongside UTC, and handles DST transitions cleanly in UTC seconds.
> - If all routes hit `No Travel`, the verdict flips to **`Do not depart`** and picks the least bad option; missing data is always marked **`Unknown`**, never `Low`."

---

## 2:30 – 4:00 | Automated Tests, Boundary Audit & API Resilience
*(Show `backend/routing/risk_engine.py`, `backend/routing/adapters/weather_adapter.py`, and run `ruff check routing config` + `pytest -v` in terminal.)*

> "On the backend, routing, weather, and geocoding live behind separate adapters with optional commercial keys kept strictly server-side (`TOMTOM_API_KEY`, `GEOAPIFY_API_KEY`).
>
> Two real production bugs were caught and hardened during live deployment testing:
> 1. **Temporal alignment:** `wind_speed_10m` is instantaneous (nearest hour), while `rain` (incl. showers) and `snowfall` are preceding-hour totals (`[H, H+1)` bucket at `H+1`).
> 2. **Render shared-IP Open-Meteo `429` resilience:** Because Render free tier shares outbound IPs, Open-Meteo can return `HTTP 429`. My weather adapter tries Open-Meteo first, then falls back cleanly to official **NOAA NWS (`api.weather.gov`)** gridpoint forecasts—separating freezing snow from liquid precip—without ever faking weather. If both upstreams fail, the API returns HTTP `502`.
>
> Here is `ruff check` (`0` warnings) and `pytest -v` running all **31 unit and API tests**, covering exact boundaries (`24.9/25`, `30,000/30,001`, `40,000/40,001`), DST spring-forward/fall-back ETAs, mid-route `Unknown` failures, NWS alert fail-safe checks, and complete 5-checkpoint numerical verification."

---

## 4:00 – 5:15 | Map Performance Profiling (LA to NYC)
*(Test `Los Angeles, CA` -> `New York, NY` live in the browser and point at DevTools Network tab while scrubbing.)*

> "Since map and heatmap quality is the other 40%, I profiled the hardest coast-to-coast route (**LA to NYC**, 3,000+ miles) on the live site in Chrome DevTools:
> - Backend returns 3 truck-routed cross-country corridors + 49 hourly heatmap frames in a single **`391 KB`** JSON payload (`~19s` cold cross-country live fetch).
> - Initially, per-frame `setFilter` over `3,675` GeoJSON features plus CSS `backdrop-filter` over WebGL (`glReadPixels` stalls) dropped slider drag FPS in software rendering and 4x CPU mobile throttling.
> - Packing all 49 weights onto `<= 75` static GeoJSON points using `map.setPaintProperty`, removing `backdrop-filter` stalls, and memoizing React's sidebar (`React.memo`) locked `LA -> NYC` slider scrubbing at **`59.8 FPS`** on desktop GPU (Intel UHD 620) and **`17.1 FPS`** under Chrome's **4x CPU mobile slowdown**, with **`0` network requests** per scrub step."

---

## 5:15 – 6:00 | Tradeoffs & What I'd Build Next
*(Show `README.md` Assumptions section briefly.)*

> "To wrap up, four deliberate engineering tradeoffs to call out:
> 1. **ETAs assume nonstop driving**—no FMCSA 11-hour HOS rest breaks are inserted unless added next.
> 2. **Keyless Valhalla FOSSGIS** has a 1,500 km single-call cap, so LA->NYC stitches truck-routed hops along spherical waypoints and warns honestly that stitched corridors run ~5–15% longer than a direct Interstate pass (resolved with one `TOMTOM_API_KEY` env var).
> 3. **NWS long-route synoptic clustering (`<= 20` anchors)** keeps Render free-tier latency under ~22 seconds at the cost of smoothing ~60-mile micro-weather pockets on fallback.
> 4. **Next steps** for production fleet scale: move `LocMemCache` to managed Redis across horizontal workers, model mandatory HOS rest stops into checkpoint `eta_utc`, and plug in paid TomTom Truck + Open-Meteo commercial keys server-side.
>
> Thank you for reviewing my submission!"
