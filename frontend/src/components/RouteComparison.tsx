import { memo, useState } from 'react';
import {
  AlertTriangle,
  Calculator,
  CheckCircle2,
  Clock,
  ExternalLink,
  Radio,
  ShieldAlert,
  TrendingUp,
} from 'lucide-react';
import type { AnalyzeResponse, Checkpoint, RouteOption } from '../types';
import {
  RISK_BG_CLASS,
  RISK_COLORS,
  formatDuration,
  formatLocalTime,
  formatUtcTime,
} from '../utils';

interface Props {
  analysis: AnalyzeResponse;
  selectedRouteId: string;
  onSelectRoute: (id: string) => void;
  onFocusCheckpoint: (cp: Checkpoint, routeId?: string) => void;
  onApplyDeparture: (isoUtc: string) => void;
}

function googleMapsRouteUrl(analysis: AnalyzeResponse, rt: RouteOption): string {
  const coords = rt.geometry.coordinates;
  const o = `${analysis.origin.lat.toFixed(5)},${analysis.origin.lon.toFixed(5)}`;
  const d = `${analysis.destination.lat.toFixed(5)},${analysis.destination.lon.toFixed(5)}`;
  const base = `https://www.google.com/maps/dir/?api=1&origin=${o}&destination=${d}&travelmode=driving`;
  if (coords.length >= 6) {
    const mid = coords[Math.floor(coords.length / 2)];
    return `${base}&waypoints=${mid[1].toFixed(4)},${mid[0].toFixed(4)}`;
  }
  return base;
}

function CorridorProfileChart({
  route,
  onFocusCheckpoint,
}: {
  route: RouteOption;
  onFocusCheckpoint: (cp: Checkpoint, routeId?: string) => void;
}) {
  const cps = route.checkpoints;
  if (cps.length < 2) return null;

  const W = 360;
  const H = 104;
  const padL = 26;
  const padR = 8;
  const padT = 8;
  const padB = 18;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const maxMiles = Math.max(1, route.summary.total_miles);

  let peakWind = 55;
  for (const cp of cps) {
    if ((cp.wind_mph ?? 0) > peakWind) peakWind = cp.wind_mph ?? 55;
    if ((cp.wind_gust_mph ?? 0) > peakWind) peakWind = cp.wind_gust_mph ?? 55;
  }
  const yMax = Math.ceil(Math.max(60, peakWind) / 10) * 10;

  const xOf = (mi: number) => padL + (mi / maxMiles) * plotW;
  const yOf = (mph: number) => padT + plotH - (Math.max(0, Math.min(yMax, mph)) / yMax) * plotH;

  const windPts = cps
    .filter((c) => c.wind_mph !== null)
    .map((c) => `${xOf(c.mile_marker).toFixed(1)},${yOf(c.wind_mph!).toFixed(1)}`)
    .join(' ');
  const gustPts = cps
    .filter((c) => c.wind_gust_mph !== null)
    .map((c) => `${xOf(c.mile_marker).toFixed(1)},${yOf(c.wind_gust_mph!).toFixed(1)}`)
    .join(' ');

  return (
    <div className="panel-card">
      <div className="cp-header-row">
        <div className="panel-title-inline">
          <TrendingUp size={13} />
          <span>{route.name} Wind, Gust &amp; Precip Profile</span>
        </div>
        <span className="chart-sub">Click dot to zoom</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="corridor-svg" role="img" aria-label="Corridor wind and precipitation profile">
        {[25, 35, 45, 55].map((thr) => {
          const y = yOf(thr);
          const stroke = thr >= 55 ? '#7f1d1d' : thr >= 45 ? '#dc2626' : thr >= 35 ? '#f97316' : '#cbd5e1';
          return (
            <g key={thr}>
              <line x1={padL} y1={y} x2={W - padR} y2={y} stroke={stroke} strokeDasharray="3 3" strokeWidth="0.9" opacity="0.7" />
              <text x={2} y={y + 3} fontSize="8" fill="#64748b">{thr}</text>
            </g>
          );
        })}
        {cps.map((cp) => {
          const precip = (cp.rain_in_hr ?? 0) + (cp.snow_in_hr ?? 0);
          if (precip <= 0) return null;
          const barH = Math.min(plotH * 0.75, Math.max(3, (precip / 1.5) * plotH * 0.6));
          return (
            <rect
              key={`p-${cp.index}`}
              x={xOf(cp.mile_marker) - 3}
              y={padT + plotH - barH}
              width="6"
              height={barH}
              fill={(cp.snow_in_hr ?? 0) > 0 ? '#38bdf8' : '#0284c7'}
              opacity="0.35"
              rx="1"
            />
          );
        })}
        {gustPts && (
          <polyline fill="none" stroke="#94a3b8" strokeWidth="1.3" strokeDasharray="2.5 2.5" points={gustPts} />
        )}
        {windPts && (
          <polyline fill="none" stroke="#0284c7" strokeWidth="1.9" points={windPts} />
        )}
        {cps.map((cp) => {
          if (cp.wind_mph === null) return null;
          const cx = xOf(cp.mile_marker);
          const cy = yOf(cp.wind_mph);
          const fill = cp.risk_level !== null ? RISK_COLORS[cp.risk_level] : '#94a3b8';
          return (
            <circle
              key={`d-${cp.index}`}
              cx={cx}
              cy={cy}
              r={(cp.risk_level ?? 0) >= 2 ? 4.2 : 3.2}
              fill={fill}
              stroke="#fff"
              strokeWidth="1.1"
              className="chart-dot"
              onClick={() => onFocusCheckpoint(cp, route.id)}
            >
              <title>{`Mi ${cp.mile_marker}: ${cp.wind_mph} mph (gust ${cp.wind_gust_mph ?? 'N/A'}), ${cp.risk_label}`}</title>
            </circle>
          );
        })}
        <text x={padL} y={H - 4} fontSize="8" fill="#64748b">Mi 0</text>
        <text x={W - 44} y={H - 4} fontSize="8" fill="#64748b">Mi {maxMiles.toFixed(0)}</text>
      </svg>
      <div className="chart-legend-mini">
        <span><b style={{ color: '#0284c7' }}>—</b> Sustained wind (mph)</span>
        <span><b style={{ color: '#64748b' }}>---</b> Gust (mph)</span>
        <span><b style={{ color: '#38bdf8' }}>■</b> Rain/Snow</span>
      </div>
    </div>
  );
}

export const RouteComparison = memo(function RouteComparison({
  analysis,
  selectedRouteId,
  onSelectRoute,
  onFocusCheckpoint,
  onApplyDeparture,
}: Props) {
  const [showAllMath, setShowAllMath] = useState(false);
  const [openMathIds, setOpenMathIds] = useState<Record<number, boolean>>({});
  const [showAlerts, setShowAlerts] = useState(false);

  const activeRoute: RouteOption =
    analysis.routes.find((r) => r.id === selectedRouteId) || analysis.routes[0];

  const bestDep = analysis.best_departure;

  function toggleMath(idx: number) {
    setOpenMathIds((prev) => ({ ...prev, [idx]: !prev[idx] }));
  }

  return (
    <div className="results-stack">
      {/* Why this route won banner */}
      <div
        className={`verdict-card ${
          analysis.all_routes_no_travel
            ? 'verdict-danger'
            : analysis.recommended_has_unknown
            ? 'verdict-warn'
            : 'verdict-safe'
        }`}
      >
        <div className="verdict-head">
          {analysis.all_routes_no_travel ? (
            <ShieldAlert size={18} />
          ) : analysis.recommended_has_unknown ? (
            <AlertTriangle size={18} />
          ) : (
            <CheckCircle2 size={18} />
          )}
          <span>
            {analysis.all_routes_no_travel
              ? `Do not depart — Least Bad: ${analysis.routes[0]?.name}`
              : analysis.recommended_has_unknown
              ? `Incomplete Forecast (Unknown Data): ${analysis.routes[0]?.name}`
              : `Recommended: ${analysis.routes[0]?.name}`}
          </span>
        </div>
        <p className="verdict-text">{analysis.explanation}</p>
        <div className="verdict-rule">Deciding factor: {analysis.deciding_rule}</div>
      </div>

      {/* 1. Best Time to Leave Optimizer */}
      {bestDep && bestDep.windows.length > 0 && (
        <div className={`panel-card best-time-card ${bestDep.improves_safety ? 'best-time-highlight' : ''}`}>
          <div className="best-time-head">
            <div className="panel-title-inline">
              <Clock size={14} />
              <span>Best Time to Leave (+0h to +48h check)</span>
            </div>
            {bestDep.improves_safety && bestDep.recommended_departure_utc && (
              <button
                type="button"
                className="apply-window-btn"
                onClick={() => onApplyDeparture(bestDep.recommended_departure_utc!)}
              >
                Use +{bestDep.recommended_offset_hours}h Departure
              </button>
            )}
          </div>
          <p className="best-time-summary">{bestDep.summary}</p>
          {bestDep.contrast_summary && bestDep.contrast_departure_utc && (
            <div className="contrast-bar">
              <span>{bestDep.contrast_summary}</span>
              <button
                type="button"
                className="contrast-btn"
                onClick={() => onApplyDeparture(bestDep.contrast_departure_utc!)}
              >
                Preview +{bestDep.contrast_offset_hours}h
              </button>
            </div>
          )}
          <div className="window-chips">
            {bestDep.windows.map((w) => {
              const s = w.best_summary;
              const isRec = w.offset_hours === bestDep.recommended_offset_hours;
              const riskColor = RISK_COLORS[s.max_risk_level] || '#64748b';
              return (
                <button
                  key={w.offset_hours}
                  type="button"
                  className={`window-chip ${isRec ? 'window-best' : ''}`}
                  onClick={() => onApplyDeparture(w.departure_utc)}
                  title={`Click to analyze departure at ${formatLocalTime(w.departure_utc)}`}
                >
                  <div className="wc-top">
                    <strong>{w.offset_hours === 0 ? 'Selected' : `+${w.offset_hours}h`}</strong>
                    <span className="wc-dot" style={{ background: riskColor }} />
                  </div>
                  <div className="wc-sub">
                    {!w.complete_forecast
                      ? 'Partial'
                      : s.no_travel_miles > 0
                      ? `${s.no_travel_miles.toFixed(0)}mi NT`
                      : s.severe_miles > 0
                      ? `${s.severe_miles.toFixed(0)}mi Sev`
                      : s.high_miles > 0
                      ? `${s.high_miles.toFixed(0)}mi High`
                      : 'Safe'}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Warnings */}
      {analysis.warnings.map((w, idx) => (
        <div key={idx} className="warning-banner">
          <AlertTriangle size={14} />
          <span>{w}</span>
        </div>
      ))}

      {/* Official NOAA NWS Active Advisories along route */}
      {analysis.alerts && analysis.alerts.length > 0 && (
        <div className="panel-card alerts-card">
          <button
            type="button"
            className="alerts-toggle"
            onClick={() => setShowAlerts((v) => !v)}
          >
            <span className="panel-title-inline">
              <Radio size={13} className="alert-pulse" />
              Official NOAA NWS Alerts Along Route ({analysis.alerts.length})
            </span>
            <span className="math-toggle-btn">{showAlerts ? 'Hide' : 'View'}</span>
          </button>
          {showAlerts && (
            <div className="alerts-list">
              {analysis.alerts.map((al, i) => (
                <div key={i} className="alert-row">
                  <strong>{al.event} ({al.severity})</strong>
                  <div className="muted">{al.headline}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 3-route preference audit matrix */}
      <div className="panel-card">
        <div className="panel-title">Preference Order Audit (1 → 5)</div>
        <div className="table-scroll">
          <table className="audit-table">
            <thead>
              <tr>
                <th>Route</th>
                <th>No Trv</th>
                <th>Severe</th>
                <th>High</th>
                <th>Avg</th>
                <th>Time</th>
              </tr>
            </thead>
            <tbody>
              {analysis.routes.map((rt) => {
                const s = rt.summary;
                const isSelected = rt.id === activeRoute.id;
                return (
                  <tr
                    key={rt.id}
                    className={`${isSelected ? 'row-selected' : ''} ${rt.recommended ? 'row-winner' : ''}`}
                    onClick={() => onSelectRoute(rt.id)}
                  >
                    <td>
                      <span className="rank-pill">#{rt.rank}</span> {rt.name}
                    </td>
                    <td className={s.no_travel_miles > 0 ? 'num-danger' : ''}>{s.no_travel_miles.toFixed(1)}</td>
                    <td className={s.severe_miles > 0 ? 'num-severe' : ''}>{s.severe_miles.toFixed(1)}</td>
                    <td className={s.high_miles > 0 ? 'num-high' : ''}>{s.high_miles.toFixed(1)}</td>
                    <td>{s.avg_risk_score === null ? 'Unknown' : s.avg_risk_score.toFixed(2)}</td>
                    <td>{formatDuration(s.duration_minutes)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* 2. Route Cards with Clickable Positional Risk Timeline */}
      <div className="route-cards">
        {analysis.routes.map((rt) => {
          const s = rt.summary;
          const total = Math.max(0.1, s.total_miles);
          const isSelected = rt.id === activeRoute.id;
          const startEta = rt.checkpoints[0]?.eta_utc;
          const endEta = rt.checkpoints[rt.checkpoints.length - 1]?.eta_utc;
          return (
            <div
              key={rt.id}
              className={`route-card ${isSelected ? 'active' : ''}`}
            >
              <button
                type="button"
                className="route-card-header"
                onClick={() => onSelectRoute(rt.id)}
              >
                <div className="route-card-top">
                  <div>
                    <strong>{rt.name}</strong>
                    {rt.recommended && !analysis.all_routes_no_travel && !s.unknown_miles && (
                      <span className="badge-rec">SAFEST PICK</span>
                    )}
                    {rt.recommended && !analysis.all_routes_no_travel && s.unknown_miles > 0 && (
                      <span className="badge-unknown">UNKNOWN DATA</span>
                    )}
                    {s.no_travel_miles > 0 && (
                      <span className="badge-notravel">NO TRAVEL</span>
                    )}
                  </div>
                  <span className={`risk-pill ${RISK_BG_CLASS[s.max_risk_level] || ''}`}>
                    Peak: {s.max_risk_label}
                  </span>
                </div>
                <div className="route-card-meta">
                  <span>{s.total_miles.toFixed(1)} mi</span>
                  <span>•</span>
                  <span>{formatDuration(s.duration_minutes)}</span>
                  <span>•</span>
                  <span>{rt.checkpoints.length} checkpoints</span>
                </div>
              </button>

              {/* Positional & Temporal Risk Timeline — click any segment to zoom map! */}
              <div className="timeline-wrap">
                <div className="risk-timeline" role="group" aria-label={`${rt.name} risk timeline`}>
                  {rt.checkpoints.map((cp) => {
                    const widthPct = Math.max(2, (cp.segment_miles / total) * 100);
                    const color =
                      cp.risk_level !== null ? RISK_COLORS[cp.risk_level] : '#94a3b8';
                    return (
                      <button
                        key={cp.index}
                        type="button"
                        className={`timeline-seg ${cp.risk_level === 4 ? 'timeline-nt' : ''}`}
                        style={{ width: `${widthPct}%`, backgroundColor: color }}
                        onClick={() => onFocusCheckpoint(cp, rt.id)}
                        title={`Mi ${cp.mile_marker.toFixed(0)} · ETA ${formatLocalTime(cp.eta_utc)} · ${cp.risk_label} — click to zoom`}
                      />
                    );
                  })}
                </div>
                <div className="timeline-axis">
                  <span>Mi 0 ({startEta ? formatLocalTime(startEta) : 'Start'})</span>
                  {isSelected ? (
                    <a
                      href={googleMapsRouteUrl(analysis, rt)}
                      target="_blank"
                      rel="noreferrer"
                      className="gmaps-link"
                      title="Open this corridor in Google Maps turn-by-turn navigation"
                    >
                      Open in Maps <ExternalLink size={10} />
                    </a>
                  ) : (
                    <span>Click bar to zoom</span>
                  )}
                  <span>Mi {s.total_miles.toFixed(0)} ({endEta ? formatLocalTime(endEta) : 'End'})</span>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Corridor Wind, Gust & Precip Profile Chart (inspired by top route weather apps) */}
      <CorridorProfileChart route={activeRoute} onFocusCheckpoint={onFocusCheckpoint} />

      {/* 3. Checkpoints with "Show the Math" Breakdown */}
      <div className="panel-card">
        <div className="cp-header-row">
          <div className="panel-title" style={{ marginBottom: 0 }}>
            {activeRoute.name} Checkpoints ({activeRoute.checkpoints.length})
          </div>
          <button
            type="button"
            className="math-all-btn"
            onClick={() => setShowAllMath((v) => !v)}
          >
            <Calculator size={12} />
            {showAllMath ? 'Hide All Math' : 'Show All Math'}
          </button>
        </div>

        <div className="cp-list">
          {activeRoute.checkpoints.map((cp) => {
            const isHazard = (cp.risk_level ?? 0) >= 2;
            const mathOpen = showAllMath || openMathIds[cp.index] || isHazard;
            return (
              <div key={cp.index} className="cp-card">
                <div className="cp-row-main">
                  <button
                    type="button"
                    className="cp-focus-btn"
                    onClick={() => onFocusCheckpoint(cp, activeRoute.id)}
                    title="Zoom map to this checkpoint"
                  >
                    <div className="cp-row-top">
                      <span className="cp-mile">
                        Mi {cp.mile_marker.toFixed(0)} <small>({cp.segment_miles.toFixed(1)} mi seg)</small>
                      </span>
                      <span className={`risk-pill ${cp.risk_level !== null ? RISK_BG_CLASS[cp.risk_level] : ''}`}>
                        {cp.risk_label}
                        {cp.load_escalated ? ' (+Load)' : ''}
                      </span>
                    </div>
                    <div className="cp-eta">
                      Arrival: {formatLocalTime(cp.eta_utc)} · {formatUtcTime(cp.eta_utc)} (+{cp.hours_from_departure.toFixed(1)}h)
                    </div>
                    {cp.weather_available && (
                      ((cp.temp_f !== null && cp.temp_f !== undefined && cp.temp_f <= 32 && ((cp.rain_in_hr ?? 0) > 0 || (cp.snow_in_hr ?? 0) > 0)) ||
                        ((cp.wind_gust_mph ?? 0) >= 45 && (cp.wind_mph ?? 0) < 45)) && (
                        <div className="cp-advisories">
                          {cp.temp_f !== null && cp.temp_f !== undefined && cp.temp_f <= 32 && ((cp.rain_in_hr ?? 0) > 0 || (cp.snow_in_hr ?? 0) > 0) && (
                            <span className="advisory-tag advisory-ice">Freezing Precip ({cp.temp_f.toFixed(0)}°F)</span>
                          )}
                          {(cp.wind_gust_mph ?? 0) >= 45 && (cp.wind_mph ?? 0) < 45 && (
                            <span className="advisory-tag advisory-gust">High-Profile Gust {cp.wind_gust_mph?.toFixed(0)} mph</span>
                          )}
                        </div>
                      )
                    )}
                  </button>
                  <button
                    type="button"
                    className="math-toggle-btn"
                    onClick={() => toggleMath(cp.index)}
                  >
                    {mathOpen ? 'Hide Math' : 'Show Math'}
                  </button>
                </div>

                {mathOpen && (
                  <div className="math-box">
                    {cp.weather_available ? (
                      <>
                        <div className="math-grid">
                          <div>
                            <span className="math-k">Wind:</span>{' '}
                            <b>{cp.wind_mph?.toFixed(1)} mph</b> → {cp.wind_base_label}
                            {cp.load_escalated && (
                              <span className="math-load-tag">
                                {' '}+ Load {analysis.load_weight_lb.toLocaleString()} lb → <b>{cp.wind_final_label}</b>
                              </span>
                            )}
                          </div>
                          <div>
                            <span className="math-k">Rain:</span>{' '}
                            <b>{cp.rain_in_hr?.toFixed(2)} in/hr</b> → {cp.rain_label}
                          </div>
                          <div>
                            <span className="math-k">Snow:</span>{' '}
                            <b>{cp.snow_in_hr?.toFixed(2)} in/hr</b> → {cp.snow_label}
                          </div>
                          <div>
                            <span className="math-k">Load:</span>{' '}
                            <b>{analysis.load_weight_lb.toLocaleString()} lb</b>{' '}
                            {!cp.load_escalated && '(no wind escalation)'}
                            {cp.temp_f !== null && cp.temp_f !== undefined && (
                              <span> · <b>{cp.temp_f.toFixed(0)}°F</b></span>
                            )}
                          </div>
                        </div>
                        <div className="math-rule">
                          <b>Rule verdict:</b> max({cp.wind_final_label}, {cp.rain_label}, {cp.snow_label}) ={' '}
                          <b>{cp.risk_label}</b> · {cp.reasons.join('; ')}
                          {cp.precip_hour_utc && (
                            <span className="muted"> (Wind @ {formatUtcTime(cp.forecast_time_utc || cp.eta_utc)}, Precip bucket → {formatUtcTime(cp.precip_hour_utc)})</span>
                          )}
                        </div>
                      </>
                    ) : (
                      <div className="math-rule muted">{cp.reasons.join('; ')}</div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
});
