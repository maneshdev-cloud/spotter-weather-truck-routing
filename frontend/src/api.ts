import type { AnalyzeRequest, AnalyzeResponse, PlaceOption } from './types';

const API_BASE = (import.meta.env.VITE_API_BASE_URL || '')
  .replace(/^\uFEFF/, '')
  .trim()
  .replace(/\/$/, '');

function apiUrl(path: string): string {
  return `${API_BASE}${path}`;
}

export async function pingHealthOnce(): Promise<boolean> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(apiUrl('/api/health'), { signal: controller.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    window.clearTimeout(timer);
  }
}

/**
 * Wait gracefully for a sleeping Render free-tier server to wake up (up to ~60s),
 * notifying `onWaking()` so the UI shows a friendly waking banner instead of an error.
 */
export async function waitForBackendWakeup(onWaking: (waking: boolean) => void): Promise<boolean> {
  const fastTimer = window.setTimeout(() => onWaking(true), 1200);
  const firstOk = await pingHealthOnce();
  window.clearTimeout(fastTimer);
  if (firstOk) {
    onWaking(false);
    return true;
  }

  onWaking(true);
  for (let attempt = 0; attempt < 20; attempt++) {
    await new Promise((r) => window.setTimeout(r, 2500));
    if (await pingHealthOnce()) {
      onWaking(false);
      return true;
    }
  }
  onWaking(false);
  return false;
}

export async function geocodeSearch(query: string): Promise<PlaceOption[]> {
  if (query.trim().length < 2) return [];
  const res = await fetch(apiUrl(`/api/geocode?q=${encodeURIComponent(query)}`));
  if (!res.ok) return [];
  const data = await res.json();
  return data.results || [];
}

export async function analyzeRoutes(
  payload: AnalyzeRequest,
  onWaking?: (waking: boolean) => void
): Promise<AnalyzeResponse> {
  let lastNetworkErr: Error | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(apiUrl('/api/routes/analyze'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      // Render cold-start proxy can emit 502/503/504 briefly while Gunicorn boots
      if ([502, 503, 504].includes(res.status) && attempt < 2) {
        onWaking?.(true);
        await new Promise((r) => window.setTimeout(r, 3500));
        continue;
      }
      const data = await res.json().catch(() => ({}));
      if (res.status === 429) {
        throw new Error(
          'Rate limit reached due to concurrent traffic. Please wait a few seconds and retry.'
        );
      }
      if (!res.ok) {
        throw new Error(
          data.error || data.detail || `Request failed with status ${res.status}`
        );
      }
      onWaking?.(false);
      return data as AnalyzeResponse;
    } catch (err) {
      if (err instanceof TypeError && attempt < 2) {
        lastNetworkErr = err;
        onWaking?.(true);
        await new Promise((r) => window.setTimeout(r, 3500));
        continue;
      }
      onWaking?.(false);
      throw err;
    }
  }
  onWaking?.(false);
  throw lastNetworkErr || new Error('Backend server is still waking up. Please try again.');
}
