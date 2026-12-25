# Step-by-Step Deployment Guide (100% Free, No Credit Card)

This project uses a **stateless Django backend** on **Render (Free Tier)** and a **React + Vite static frontend** on **Vercel (Hobby Free Tier)**. Neither requires a credit card or a paid database.

---

## Step 1: Push Your Code to GitHub

From the root folder (`COMPANY ASSSIGNMENT`):

```bash
git init
git add .
git commit -m "Initial Spotter Weather-Aware Truck Routing app"
gh repo create spotter-weather-truck-routing --public --source=. --remote=origin --push
```
*(Or create a new public repository on github.com and run `git remote add origin <URL>` followed by `git push -u origin main`.)*

---

## Step 2: Deploy the Django Backend on Render

1. Go to [https://render.com](https://render.com) and sign in with **GitHub** (no credit card required).
2. Click **New +** -> **Web Service** (or **Blueprint** to auto-read `render.yaml`).
3. Connect your `spotter-weather-truck-routing` GitHub repository.
4. Configure these exact settings (if creating manually instead of Blueprint):
   - **Name**: `spotter-truck-routing-api`
   - **Root Directory**: `backend`
   - **Runtime**: `Python 3`
   - **Build Command**: `pip install -r requirements.txt`
   - **Start Command**: `gunicorn config.wsgi:application --bind 0.0.0.0:$PORT --workers 2 --timeout 60`
   - **Instance Type**: `Free`
5. Under **Environment Variables**, add:
   - `DJANGO_SECRET_KEY` = any long random string
   - `DEBUG` = `False`
   - `ALLOWED_HOSTS` = `.onrender.com,localhost,127.0.0.1`
   - `CORS_ALLOW_ALL_ORIGINS` = `True`
6. Click **Create Web Service**.
7. Wait ~2 minutes for the build. Once live, open `https://<your-render-name>.onrender.com/api/health` in your browser and confirm you see `{"status": "ok", ...}`.
8. Copy your Render URL (without a trailing slash).

> **Why Render sleeps & how our app handles it:** Render Free Web Services sleep after 15 minutes of idle time (~20-45s wakeup). Our React app automatically pings `/api/health` the moment the page opens, waking the server silently while the reviewer looks at the UI.

---

## Step 3: Deploy the React Frontend on Vercel

1. Go to [https://vercel.com](https://vercel.com) and sign in with **GitHub** (Hobby plan, no credit card).
2. Click **Add New...** -> **Project** and import `spotter-weather-truck-routing`.
3. Configure:
   - **Framework Preset**: `Vite`
   - **Root Directory**: `frontend`
   - **Build Command**: `npm run build`
   - **Output Directory**: `dist`
4. Under **Environment Variables**, add:
   - **Key**: `VITE_API_BASE_URL`
   - **Value**: `https://<your-render-name>.onrender.com` (the URL from Step 2, no trailing slash)
5. Click **Deploy**.
6. Wait ~1 minute. Open your Vercel URL (`https://<your-app>.vercel.app`) and click the **"Sacramento -> Reno (Mountain Snow)"** demo preset to verify everything works end-to-end!

---

## Step 4: Before Submitting to Spotter

1. Visit your live Vercel URL 5 minutes before recording your Loom or submitting so Render is warm.
2. Verify all 3 links to paste into the Teamtailor message:
   - Public **GitHub repository URL**
   - Live **Vercel hosted URL**
   - **Loom walkthrough video URL** (5-10 minutes)
