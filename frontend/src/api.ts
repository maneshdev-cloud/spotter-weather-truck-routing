import type { AnalyzeRequest, AnalyzeResponse, PlaceOption } from './types';

const API_BASE = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');

function apiUrl(path: string): string {
  return `${API_BASE}${path}`;
}

export async function pingHealth(): Promise<boolean> {
  try {
    const res = await fetch(apiUrl('/api/health'));
    return res.ok;
  } catch {
    return false;
  }
}

export async function geocodeSearch(query: string): Promise<PlaceOption[]> {
  if (query.trim().length < 2) return [];
  const res = await fetch(apiUrl(`/api/geocode?q=${encodeURIComponent(query)}`));
  if (!res.ok) return [];
  const data = await res.json();
  return data.results || [];
}

export async function analyzeRoutes(payload: AnalyzeRequest): Promise<AnalyzeResponse> {
  const res = await fetch(apiUrl('/api/routes/analyze'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed with status ${res.status}`);
  }
  return data as AnalyzeResponse;
}
