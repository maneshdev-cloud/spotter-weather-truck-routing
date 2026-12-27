import { RISK_PALETTE } from './tokens';
import type { AnalyzeResponse } from './types';

export const RISK_COLORS: Record<number, string> = RISK_PALETTE;

export const RISK_LABELS: Record<number, string> = {
  [-1]: 'Unknown',
  0: 'Low',
  1: 'Moderate',
  2: 'High',
  3: 'Severe',
  4: 'No Travel',
};

export const RISK_BADGES: Record<number, string> = {
  [-1]: '?',
  0: '',
  1: 'M',
  2: 'H',
  3: 'S',
  4: '!',
};

export function formatDuration(minutes: number): string {
  const total = Math.round(minutes);
  const hrs = Math.floor(total / 60);
  const mins = total % 60;
  return hrs > 0 ? `${hrs}h ${String(mins).padStart(2, '0')}m` : `${mins}m`;
}

const _FMT_CACHE = new Map<string, Intl.DateTimeFormat>();

function getCachedZoneFmt(tz: string, includeDate: boolean): Intl.DateTimeFormat {
  const key = `${tz}|${includeDate ? 1 : 0}`;
  let fmt = _FMT_CACHE.get(key);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      ...(includeDate ? { month: 'short', day: 'numeric' } : {}),
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
    });
    _FMT_CACHE.set(key, fmt);
  }
  return fmt;
}

export function formatZoneTime(
  isoUtc: string,
  ianaTz?: string,
  includeDate = true
): string {
  const d = new Date(isoUtc);
  if (Number.isNaN(d.getTime())) return isoUtc;
  const tz = ianaTz || 'America/New_York';
  try {
    return getCachedZoneFmt(tz, includeDate).format(d);
  } catch {
    return getCachedZoneFmt('America/New_York', includeDate).format(d);
  }
}

export function getZoneAbbr(date: Date, ianaTz?: string): string {
  const tz = ianaTz || 'America/New_York';
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      timeZoneName: 'short',
    }).formatToParts(date);
    return parts.find((p) => p.type === 'timeZoneName')?.value || '';
  } catch {
    return '';
  }
}

export function formatDateTimeInputInZone(date: Date, ianaTz?: string): string {
  const tz = ianaTz || undefined;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      ...(tz ? { timeZone: tz } : {}),
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
    const get = (t: string) => parts.find((p) => p.type === t)?.value || '00';
    return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`;
  } catch {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }
}

export function formatUtcTime(isoUtc: string): string {
  const d = new Date(isoUtc);
  if (Number.isNaN(d.getTime())) return isoUtc;
  return d.toISOString().slice(11, 16) + ' UTC';
}

export function isRoutingAdvisoryNote(msg: string): boolean {
  return (
    msg.includes('fewer than 3 native alternates') ||
    msg.includes('single-call limit') ||
    msg.includes('distinct truck corridor')
  );
}

export function formatPlainRecommendation(analysis: AnalyzeResponse): {
  headline: string;
  detail: string;
} {
  const routes = analysis.routes || [];
  if (routes.length === 0) {
    return { headline: 'No routes found', detail: 'Try another origin or destination.' };
  }
  const winner = routes[0];
  const ws = winner.summary;

  if (analysis.all_routes_no_travel) {
    return {
      headline: `Do not depart — Least bad: ${winner.name}`,
      detail: `Every route contains No Travel weather. ${winner.name} has the fewest No Travel miles (${ws.no_travel_miles.toFixed(1)} mi).`,
    };
  }
  if (analysis.recommended_has_unknown) {
    return {
      headline: `Incomplete forecast: ${winner.name}`,
      detail: `${ws.unknown_miles.toFixed(1)} mi lack live forecast coverage and cannot be presented as safe.`,
    };
  }
  if (routes.length === 1) {
    return {
      headline: `Recommended: ${winner.name}`,
      detail: `Only truck corridor found (${ws.total_miles.toFixed(1)} mi, ${formatDuration(ws.duration_minutes)}).`,
    };
  }

  const runnerUp = routes[1];
  const rs = runnerUp.summary;
  let detail: string;
  if (ws.no_travel_miles !== rs.no_travel_miles) {
    detail = `Recommended: fewest No Travel miles (${ws.no_travel_miles.toFixed(1)} mi vs ${rs.no_travel_miles.toFixed(1)} mi on ${runnerUp.name}).`;
  } else if (ws.severe_miles !== rs.severe_miles) {
    detail = `Recommended: no No Travel miles, fewest Severe miles (${ws.severe_miles.toFixed(1)} mi vs ${rs.severe_miles.toFixed(1)} mi).`;
  } else if (ws.high_miles !== rs.high_miles) {
    detail = `Recommended: fewest High-risk miles (${ws.high_miles.toFixed(1)} mi vs ${rs.high_miles.toFixed(1)} mi).`;
  } else if ((ws.unknown_miles > 0) !== (rs.unknown_miles > 0)) {
    detail = `Recommended: complete forecast coverage (${rs.unknown_miles.toFixed(1)} mi Unknown on ${runnerUp.name}).`;
  } else if (ws.avg_risk_score !== rs.avg_risk_score) {
    const wAvg = ws.avg_risk_score !== null ? ws.avg_risk_score.toFixed(2) : 'N/A';
    const rAvg = rs.avg_risk_score !== null ? rs.avg_risk_score.toFixed(2) : 'N/A';
    detail = `Recommended: same Severe/High miles as the others, lowest average risk (${wAvg} vs ${rAvg}).`;
  } else {
    detail = `Recommended: same weather risk across corridors, shortest drive time (${formatDuration(ws.duration_minutes)} vs ${formatDuration(rs.duration_minutes)}).`;
  }

  return {
    headline: `Recommended: ${winner.name}`,
    detail,
  };
}
