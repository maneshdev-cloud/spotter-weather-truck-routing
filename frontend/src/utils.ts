export const RISK_COLORS: Record<number, string> = {
  0: '#16a34a', // Low - green
  1: '#eab308', // Moderate - amber
  2: '#f97316', // High - orange
  3: '#dc2626', // Severe - red
  4: '#7f1d1d', // No Travel - deep crimson
};

export const RISK_BG_CLASS: Record<number, string> = {
  0: 'risk-low',
  1: 'risk-moderate',
  2: 'risk-high',
  3: 'risk-severe',
  4: 'risk-notravel',
};

export const RISK_LABELS: Record<number, string> = {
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

export function formatLocalTime(isoUtc: string): string {
  const d = new Date(isoUtc);
  if (Number.isNaN(d.getTime())) return isoUtc;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
  });
}

export function formatUtcTime(isoUtc: string): string {
  const d = new Date(isoUtc);
  if (Number.isNaN(d.getTime())) return isoUtc;
  return d.toISOString().slice(11, 16) + ' UTC';
}

export function toLocalDateTimeInputValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
