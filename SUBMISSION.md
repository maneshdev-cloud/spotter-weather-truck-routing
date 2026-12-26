# Spotter Submission Pack

## Links to Submit
- **GitHub Repository URL:** https://github.com/maneshdev-cloud/spotter-weather-truck-routing
- **Hosted Live Application URL:** https://spotter-weather-truck-routing-xi.vercel.app
- **Backend API URL (Render):** https://spotter-truck-routing-api-qlfj.onrender.com
- **Loom Video URL:** `[INSERT YOUR 5-7 MIN LOOM LINK HERE]`

---

## Quick Server Wake-Up Command (Run ~1 Min Before Review / Recording)

Render Free Web Services sleep after 15 minutes idle. Wake the backend immediately before submitting or recording your Loom:

```bash
curl https://spotter-truck-routing-api-qlfj.onrender.com/api/health
```
Or simply open https://spotter-weather-truck-routing-xi.vercel.app in your browser and wait ~25 seconds for `"Waking up free Render backend server..."` to complete and load routes.

---

## Pre-Submit Verification Checklist
- [x] **Public GitHub repo** pushed cleanly with zero `.env` files or secrets in files or git history (`backend/.env.example` & `frontend/.env.example` templates only).
- [x] **GitHub Actions CI** configured (`.github/workflows/ci.yml`) running `ruff check`, `pytest -v`, `npx tsc --noEmit`, and `npm run build` on `main`.
- [x] **Vercel production frontend** live without login wall (`https://spotter-weather-truck-routing-xi.vercel.app`), `VITE_API_BASE_URL` cleanly configured.
- [x] **Render production backend** live (`https://spotter-truck-routing-api-qlfj.onrender.com/api/health` returning `200 {"status":"ok"}`), `DEBUG=False`, CORS locked to Vercel origin.
- [x] **End-to-end live verification passed:** short trip (`Cleveland -> Buffalo`), mountain trip (`Sacramento -> Reno` + `+24h` calm-contrast notice), long freight (`Chicago -> Dallas`), coast-to-coast (`Los Angeles -> New York` in `19s`), 0–48h slider scrub (`59.8 FPS` desktop / `17.1 FPS` 4x CPU mobile, `0` network calls), bad inputs (`400`/`422`), zero mobile horizontal scroll, attribution visible.
- [ ] **Record 5–7 min Loom video** following [`docs/LOOM_SCRIPT.md`](./docs/LOOM_SCRIPT.md) (`0:00–1:00` result first!).
- [ ] **Wake Render** via `/api/health` right before submitting the Teamtailor form.

---

## Paste-Ready Teamtailor Submission Message

> Hi Ena & Spotter Engineering Team,
>
> Here are my completed deliverables for the **Full Stack Developer — Weather-Aware Truck Routing** assessment:
>
> - **Hosted Application:** https://spotter-weather-truck-routing-xi.vercel.app
> - **GitHub Repository:** https://github.com/maneshdev-cloud/spotter-weather-truck-routing
> - **Loom Walkthrough:** [INSERT LOOM LINK HERE]
>
> **Quick highlights:**
> - **Routing & Weather Accuracy:** Pure, unit-tested Python risk engine (`risk_engine.py`, 31 automated backend tests + CI) enforcing exact wind/rain/snow boundaries, `>30,000 lb` / `>40,000 lb` load escalations, `No Travel` first ranking, `"Do not depart"` / `"Unknown"` honesty guards, UTC ETA alignment (`wind_speed_10m` instantaneous vs. preceding-hour rain/snow buckets), strict truck-only routing (`costing="truck"`, no silent car fallback), and automatic NOAA NWS US fallback + live NWS corridor alerts.
> - **Driver & Map UX (60 FPS):** Built with React 19 + TypeScript + MapLibre GL + OpenFreeMap tiles + optional US NEXRAD live radar overlay. Features an interactive SVG Wind/Gust/Precip profile chart, freezing-precip/gust advisories, shareable deep links, Google Maps corridor handoff, and zero-network 0–48h GPU heatmap scrubbing (`59.8 FPS` tested across LA -> NYC in Chrome DevTools).
> - *(Note: The Django API runs on Render's free tier and sleeps when idle—the frontend wakes it automatically with an inline status notice, usually ~20–40s on first cold hit.)*
>
> Looking forward to discussing it!
> Best regards,  
> Manesh
