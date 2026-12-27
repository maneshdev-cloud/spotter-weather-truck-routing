import type { AnalyzeRequest, AnalyzeResponse, PlaceOption, ReversePointInfo } from './types';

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

export interface GeocodeSearchResult {
  results: PlaceOption[];
  non_us_message: string | null;
}

function isConusOrUsBounds(lat: number, lon: number): boolean {
  if (lat >= 24.3 && lat <= 49.5 && lon >= -125.0 && lon <= -66.5) return true;
  if (lat >= 51.0 && lat <= 71.5 && lon >= -179.9 && lon <= -129.0) return true;
  if (lat >= 18.5 && lat <= 22.5 && lon >= -161.0 && lon <= -154.5) return true;
  return lat >= 17.5 && lat <= 18.6 && lon >= -67.5 && lon <= -64.5;
}

export async function geocodeSearch(
  query: string,
  signal?: AbortSignal
): Promise<GeocodeSearchResult> {
  const q = query.trim();
  if (q.length < 2) return { results: [], non_us_message: null };
  try {
    const res = await fetch(apiUrl(`/api/geocode?q=${encodeURIComponent(q)}`), { signal });
    if (res.ok) {
      const data = await res.json();
      const results: PlaceOption[] = data.results || [];
      if (results.length > 0 || data.non_us_message) {
        return {
          results,
          non_us_message: data.non_us_message || null,
        };
      }
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
  }

  // Fast fallback via Open-Meteo Geocoding when backend is waking or rate-limited
  const cityQuery = q.split(',')[0].trim();
  if (cityQuery.length < 2) return { results: [], non_us_message: null };
  const omRes = await fetch(
    `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(cityQuery)}&count=8&language=en&format=json`,
    { signal }
  );
  if (!omRes.ok) return { results: [], non_us_message: null };
  const omData = await omRes.json();
  const raw = (omData.results || []) as Array<{
    name?: string;
    admin1?: string;
    country_code?: string;
    latitude?: number;
    longitude?: number;
    timezone?: string;
  }>;
  const us = raw
    .filter((r) => r.country_code === 'US' && r.latitude != null && r.longitude != null && isConusOrUsBounds(r.latitude, r.longitude))
    .slice(0, 5)
    .map((r) => ({
      label: [r.name, r.admin1, 'US'].filter(Boolean).join(', '),
      lat: Number(r.latitude!.toFixed(5)),
      lon: Number(r.longitude!.toFixed(5)),
      country: 'US',
      timezone: r.timezone,
      provider: 'open_meteo_geo',
    }));
  const nonUs = raw.filter((r) => r.country_code && r.country_code !== 'US');
  const nonUsMsg =
    us.length === 0 && nonUs.length > 0
      ? `US routes only: '${[nonUs[0].name, nonUs[0].country_code].filter(Boolean).join(', ')}' is outside the United States.`
      : null;
  return { results: us, non_us_message: nonUsMsg };
}

export async function reverseGeocodePoint(
  lat: number,
  lon: number,
  signal?: AbortSignal
): Promise<ReversePointInfo> {
  try {
    const res = await fetch(
      apiUrl(`/api/reverse-geocode?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}`),
      { signal }
    );
    if (res.ok) {
      return (await res.json()) as ReversePointInfo;
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
  }

  const inUs = isConusOrUsBounds(lat, lon);
  if (!inUs) {
    return {
      in_us: false,
      lat,
      lon,
      label: `${lat.toFixed(2)}, ${lon.toFixed(2)}`,
      timezone: null,
      non_us_message: 'US routes only: selected map point is outside the United States.',
      current: null,
    };
  }
  return {
    in_us: true,
    lat: Number(lat.toFixed(5)),
    lon: Number(lon.toFixed(5)),
    label: `US Point (${lat.toFixed(2)}, ${lon.toFixed(2)})`,
    timezone: 'America/Chicago',
    non_us_message: null,
    current: null,
  };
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
