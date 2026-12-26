/**
 * Canonical Design Tokens (Single Source of Truth for CSS, MapLibre GL, and SVG charts).
 */
export const TOKENS = {
  color: {
    bg: '#F8FAFC',
    surface: '#FFFFFF',
    line: '#E2E8F0',
    lineStrong: '#CBD5E1',
    ink: '#0F172A',
    inkSecondary: '#334155',
    inkMeta: '#64748B',
    accent: '#1D4ED8',
    accentHover: '#1E40AF',
    low: '#3B9B6D',
    moderate: '#E0B22E',
    high: '#E67E22',
    severe: '#C8372D',
    noTravel: '#2B1B3D',
    noTravelStripe: '#4A3266',
    unknown: '#9AA0A6',
  },
  radius: '6px',
  font: {
    family: "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
    bodyMin: '12px',
    metaMin: '11px',
  },
} as const;

export const RISK_PALETTE: Record<number, string> = {
  [-1]: TOKENS.color.unknown,
  0: TOKENS.color.low,
  1: TOKENS.color.moderate,
  2: TOKENS.color.high,
  3: TOKENS.color.severe,
  4: TOKENS.color.noTravel,
};

export function applyDesignTokens(): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement.style;
  root.setProperty('--bg', TOKENS.color.bg);
  root.setProperty('--surface', TOKENS.color.surface);
  root.setProperty('--line', TOKENS.color.line);
  root.setProperty('--line-strong', TOKENS.color.lineStrong);
  root.setProperty('--ink', TOKENS.color.ink);
  root.setProperty('--ink-2', TOKENS.color.inkSecondary);
  root.setProperty('--muted', TOKENS.color.inkMeta);
  root.setProperty('--accent', TOKENS.color.accent);
  root.setProperty('--accent-hover', TOKENS.color.accentHover);
  root.setProperty('--risk-low', TOKENS.color.low);
  root.setProperty('--risk-moderate', TOKENS.color.moderate);
  root.setProperty('--risk-high', TOKENS.color.high);
  root.setProperty('--risk-severe', TOKENS.color.severe);
  root.setProperty('--risk-notravel', TOKENS.color.noTravel);
  root.setProperty('--risk-notravel-stripe', TOKENS.color.noTravelStripe);
  root.setProperty('--risk-unknown', TOKENS.color.unknown);
  root.setProperty('--radius', TOKENS.radius);
  root.setProperty('--font-sans', TOKENS.font.family);
}
