import { memo, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Clock,
  ExternalLink,
  Radio,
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

type ResultTab = 'overview' | 'checkpoints' | 'timing';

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

function shortClock(isoUtc: string): string {
  const d = new Date(isoUtc);
  if (Number.isNaN(d.getTime())) return isoUtc;
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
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
  const H = 102;
  const padL = 24;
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
    <section className="section-block">
      <div className="section-head">
        <span>Wind &amp; Precip Profile · {route.name}</span>
        <span className="section-sub">Click dot to inspect</span>
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="corridor-svg"
        role="img"
        aria-label="Corridor wind and precipitation profile"
      >
        {[25, 35, 45, 55].map((thr) => {
          const y = yOf(thr);
          const stroke =
            thr >= 55 ? '#991b1b' : thr >= 45 ? '#dc2626' : thr >= 35 ? '#ea580c' : '#e2e8f0';
          return (
            <g key={thr}>
              <line
                x1={padL}
                y1={y}
                x2={W - padR}
                y2={y}
                stroke={stroke}
                strokeDasharray="3 3"
                strokeWidth="0.9"
                opacity="0.75"
              />
              <text x={2} y={y + 3} fontSize="8" fill="#94a3b8">
                {thr}
              </text>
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
              opacity="0.32"
              rx="1"
            />
          );
        })}
        {gustPts && (
          <polyline
            fill="none"
            stroke="#94a3b8"
            strokeWidth="1.2"
            strokeDasharray="2.5 2.5"
            points={gustPts}
          />
        )}
        {windPts && (
          <polyline fill="none" stroke="#0284c7" strokeWidth="1.8" points={windPts} />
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
        <text x={padL} y={H - 4} fontSize="8" fill="#94a3b8">
          Mi 0
        </text>
        <text x={W - 44} y={H - 4} fontSize="8" fill="#94a3b8">
          Mi {maxMiles.toFixed(0)}
        </text>
      </svg>
      <div className="chart-legend-mini">
        <span><i style={{ background: '#0284c7' }} /> Sustained (mph)</span>
        <span><i className="dashed" /> Gusts</span>
        <span><i style={{ background: '#38bdf8' }} /> Precip</span>
      </div>
    </section>
  );
}

export const RouteComparison = memo(function RouteComparison({
  analysis,
  selectedRouteId,
  onSelectRoute,
  onFocusCheckpoint,
  onApplyDeparture,
}: Props) {
  const [activeTab, setActiveTab] = useState<ResultTab>('overview');
  const [expandedStopId, setExpandedStopId] = useState<number | null>(null);
  const [alertsOpen, setAlertsOpen] = useState(false);

  useEffect(() => {
    setExpandedStopId(null);
  }, [selectedRouteId, analysis]);

  const activeRoute: RouteOption =
    analysis.routes.find((r) => r.id === selectedRouteId) || analysis.routes[0];
  const bestDep = analysis.best_departure;
  const alerts = analysis.alerts || [];

  function handleStopClick(cp: Checkpoint) {
    setExpandedStopId((prev) => (prev === cp.index ? null : cp.index));
    onFocusCheckpoint(cp, activeRoute.id);
  }

  return (
    <div className="results-shell">
      {/* Segmented Workspace Tabs */}
      <div className="results-tabs" role="tablist" aria-label="Route analysis sections">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'overview'}
          className={activeTab === 'overview' ? 'active' : ''}
          onClick={() => setActiveTab('overview')}
        >
          Overview
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'checkpoints'}
          className={activeTab === 'checkpoints' ? 'active' : ''}
          onClick={() => setActiveTab('checkpoints')}
        >
          Stops ({activeRoute.checkpoints.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'timing'}
          className={activeTab === 'timing' ? 'active' : ''}
          onClick={() => setActiveTab('timing')}
        >
          Timing
          {bestDep?.improves_safety && <span className="tab-dot" title="Safer departure window available" />}
        </button>
      </div>

      {/* Warnings & Active NWS Alerts */}
      {analysis.warnings.map((w, idx) => (
        <div key={idx} className="notice-strip notice-warn">
          <AlertTriangle size={14} />
          <span>{w}</span>
        </div>
      ))}

      {alerts.length > 0 && (
        <div className="notice-strip notice-alert">
          <div
            className="notice-alert-row"
            onClick={() => setAlertsOpen((v) => !v)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setAlertsOpen((v) => !v);
              }
            }}
            role="button"
            tabIndex={0}
          >
            <span className="notice-alert-title">
              <Radio size={13} />
              NOAA NWS Advisories along corridor ({alerts.length})
            </span>
            <ChevronDown size={14} className={alertsOpen ? 'rot-180' : ''} />
          </div>
          {alertsOpen && (
            <div className="alerts-list">
              {alerts.map((al, i) => (
                <div key={i} className="alert-row">
                  <strong>{al.event} · {al.severity}</strong>
                  <div className="muted">{al.headline}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {activeTab === 'overview' && (
        <div className="tab-panel">
          {/* 3 Clean Route Options with Timeline Bars */}
          <section className="section-block">
            <div className="section-head">
              <span>Corridor Options</span>
              <span className="section-sub">{analysis.routes.length} truck routes</span>
            </div>
            <div className="route-list">
              {analysis.routes.map((rt) => {
                const s = rt.summary;
                const total = Math.max(0.1, s.total_miles);
                const isSelected = rt.id === activeRoute.id;
                const startEta = rt.checkpoints[0]?.eta_utc;
                const endEta = rt.checkpoints[rt.checkpoints.length - 1]?.eta_utc;
                return (
                  <div
                    key={rt.id}
                    className={`route-item ${isSelected ? 'active' : ''}`}
                    onClick={() => onSelectRoute(rt.id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onSelectRoute(rt.id);
                      }
                    }}
                  >
                    <div className="route-top">
                      <div className="route-name-wrap">
                        <strong>{rt.name}</strong>
                        {rt.recommended && !analysis.all_routes_no_travel && !s.unknown_miles && (
                          <span className="tag-safest">Safest</span>
                        )}
                        {rt.recommended && !analysis.all_routes_no_travel && s.unknown_miles > 0 && (
                          <span className="tag-unknown">Partial</span>
                        )}
                        {s.no_travel_miles > 0 && <span className="tag-nt">No Travel</span>}
                      </div>
                      <span className={`risk-pill ${RISK_BG_CLASS[s.max_risk_level] || ''}`}>
                        {s.max_risk_label}
                      </span>
                    </div>

                    <div className="route-meta-row">
                      <span className="tabular">
                        {s.total_miles.toFixed(1)} mi · {formatDuration(s.duration_minutes)} · {rt.checkpoints.length} stops
                      </span>
                      {isSelected && (
                        <a
                          href={googleMapsRouteUrl(analysis, rt)}
                          target="_blank"
                          rel="noreferrer"
                          className="maps-handoff"
                          onClick={(e) => e.stopPropagation()}
                          title="Open route in Google Maps turn-by-turn navigation"
                        >
                          Maps <ExternalLink size={11} />
                        </a>
                      )}
                    </div>

                    <div
                      className="risk-timeline"
                      role="group"
                      aria-label={`${rt.name} risk timeline`}
                      onClick={(e) => e.stopPropagation()}
                    >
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
                            title={`Mi ${cp.mile_marker.toFixed(0)} · ${formatLocalTime(cp.eta_utc)} · ${cp.risk_label}`}
                          />
                        );
                      })}
                    </div>

                    <div className="timeline-axis tabular">
                      <span>Mi 0 · {startEta ? shortClock(startEta) : 'Start'}</span>
                      <span>Mi {s.total_miles.toFixed(0)} · {endEta ? shortClock(endEta) : 'End'}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Corridor Wind & Precip SVG Curve */}
          <CorridorProfileChart route={activeRoute} onFocusCheckpoint={onFocusCheckpoint} />

          {/* Clean Hairline Ranking Comparison Matrix */}
          <section className="section-block">
            <div className="section-head">
              <span>Why This Route Won</span>
              <span className="section-sub">Order: NT → Sev → High → Avg → Time</span>
            </div>
            <div className="table-scroll">
              <table className="audit-table tabular">
                <thead>
                  <tr>
                    <th>Route</th>
                    <th>NT</th>
                    <th>Sev</th>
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
                        className={isSelected ? 'row-selected' : ''}
                        onClick={() => onSelectRoute(rt.id)}
                      >
                        <td>
                          <span className="rank-num">#{rt.rank}</span> {rt.name}
                        </td>
                        <td className={s.no_travel_miles > 0 ? 'num-danger' : ''}>{s.no_travel_miles.toFixed(1)}</td>
                        <td className={s.severe_miles > 0 ? 'num-severe' : ''}>{s.severe_miles.toFixed(1)}</td>
                        <td className={s.high_miles > 0 ? 'num-high' : ''}>{s.high_miles.toFixed(1)}</td>
                        <td>{s.avg_risk_score === null ? '—' : s.avg_risk_score.toFixed(2)}</td>
                        <td>{formatDuration(s.duration_minutes)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {/* Subtle 1-Line Best Departure Summary Link */}
          {bestDep && bestDep.windows.length > 0 && (
            <section className="section-block timing-callout">
              <div
                className="timing-link-row"
                role="button"
                tabIndex={0}
                onClick={() => setActiveTab('timing')}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setActiveTab('timing');
                  }
                }}
              >
                <Clock size={14} className="muted-icon" />
                <div className="timing-callout-text">
                  <strong>Departure Timing</strong>
                  <span>{bestDep.summary}</span>
                </div>
                <ChevronRight size={15} className="muted-icon" />
              </div>
            </section>
          )}
        </div>
      )}

      {activeTab === 'checkpoints' && (
        <div className="tab-panel">
          <div className="section-head">
            <span>{activeRoute.name} Itinerary</span>
            <span className="section-sub">Click stop to zoom &amp; view rule math</span>
          </div>
          <div className="itinerary-list">
            {activeRoute.checkpoints.map((cp) => {
              const expanded = expandedStopId === cp.index;
              const dotColor = cp.risk_level !== null ? RISK_COLORS[cp.risk_level] : '#94a3b8';
              const hasFreezingPrecip =
                cp.weather_available &&
                cp.temp_f !== null &&
                cp.temp_f !== undefined &&
                cp.temp_f <= 32 &&
                ((cp.rain_in_hr ?? 0) > 0 || (cp.snow_in_hr ?? 0) > 0);
              const hasHighGust =
                cp.weather_available &&
                (cp.wind_gust_mph ?? 0) >= 45 &&
                (cp.wind_mph ?? 0) < 45;

              return (
                <div
                  key={cp.index}
                  className={`itinerary-item ${expanded ? 'expanded' : ''}`}
                >
                  <div
                    className="itinerary-row"
                    role="button"
                    tabIndex={0}
                    onClick={() => handleStopClick(cp)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleStopClick(cp);
                      }
                    }}
                  >
                    <div className="itinerary-spine" aria-hidden="true">
                      <span className="itinerary-dot" style={{ background: dotColor }} />
                    </div>
                    <div className="itinerary-main">
                      <div className="itinerary-top">
                        <span className="itinerary-mile tabular">
                          Mile {cp.mile_marker.toFixed(0)}
                          <small> · {cp.segment_miles.toFixed(1)} mi seg</small>
                        </span>
                        <div className="itinerary-right">
                          <span className={`risk-pill ${cp.risk_level !== null ? RISK_BG_CLASS[cp.risk_level] : ''}`}>
                            {cp.risk_label}
                            {cp.load_escalated ? ' +Load' : ''}
                          </span>
                          <ChevronDown size={14} className={`chev-icon ${expanded ? 'rot-180' : ''}`} />
                        </div>
                      </div>

                      <div className="itinerary-sub tabular">
                        {formatLocalTime(cp.eta_utc)} · {formatUtcTime(cp.eta_utc)} (+{cp.hours_from_departure.toFixed(1)}h)
                      </div>

                      {cp.weather_available && (
                        <div className="itinerary-metrics tabular">
                          Wind {cp.wind_mph?.toFixed(0)} mph
                          {cp.wind_gust_mph !== null && ` (g${cp.wind_gust_mph.toFixed(0)})`}
                          {' · '}
                          Rain {cp.rain_in_hr?.toFixed(2)}″ · Snow {cp.snow_in_hr?.toFixed(2)}″
                          {cp.temp_f !== null && cp.temp_f !== undefined ? ` · ${cp.temp_f.toFixed(0)}°F` : ''}
                        </div>
                      )}

                      {(hasFreezingPrecip || hasHighGust) && (
                        <div className="cp-advisories">
                          {hasFreezingPrecip && (
                            <span className="advisory-tag advisory-ice">Freezing Precip ({cp.temp_f?.toFixed(0)}°F)</span>
                          )}
                          {hasHighGust && (
                            <span className="advisory-tag advisory-gust">High-Profile Gust {cp.wind_gust_mph?.toFixed(0)} mph</span>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  {expanded && (
                    <div className="math-inline">
                      {cp.weather_available ? (
                        <>
                          <div className="math-grid tabular">
                            <div>
                              <span className="math-k">Wind:</span>{' '}
                              <b>{cp.wind_mph?.toFixed(1)} mph</b> → {cp.wind_base_label}
                              {cp.load_escalated && (
                                <span className="math-load-tag">
                                  {' '}(+{analysis.load_weight_lb.toLocaleString()} lb → {cp.wind_final_label})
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
                              <b>{analysis.load_weight_lb.toLocaleString()} lb</b>
                            </div>
                          </div>
                          <div className="math-verdict">
                            max({cp.wind_final_label}, {cp.rain_label}, {cp.snow_label}) ={' '}
                            <b>{cp.risk_label}</b> · {cp.reasons.join('; ')}
                            {cp.precip_hour_utc && (
                              <span className="muted">
                                {' '}· Wind {formatUtcTime(cp.forecast_time_utc || cp.eta_utc)}, Precip bucket {formatUtcTime(cp.precip_hour_utc)}
                              </span>
                            )}
                          </div>
                        </>
                      ) : (
                        <div className="math-verdict muted">{cp.reasons.join('; ')}</div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {activeTab === 'timing' && (
        <div className="tab-panel">
          {bestDep && bestDep.windows.length > 0 ? (
            <>
              <div className="timing-hero">
                <div className="section-head">
                  <span>Best Departure Window (+0h to +48h)</span>
                </div>
                <p className="timing-hero-summary">{bestDep.summary}</p>
                {bestDep.improves_safety && bestDep.recommended_departure_utc && (
                  <button
                    type="button"
                    className="apply-window-btn"
                    onClick={() => {
                      onApplyDeparture(bestDep.recommended_departure_utc!);
                      setActiveTab('overview');
                    }}
                  >
                    Switch to +{bestDep.recommended_offset_hours}h Departure
                  </button>
                )}
              </div>

              {bestDep.contrast_summary && bestDep.contrast_departure_utc && (
                <div className="contrast-strip">
                  <span>{bestDep.contrast_summary}</span>
                  <button
                    type="button"
                    className="contrast-link"
                    onClick={() => {
                      onApplyDeparture(bestDep.contrast_departure_utc!);
                      setActiveTab('overview');
                    }}
                  >
                    Preview +{bestDep.contrast_offset_hours}h
                  </button>
                </div>
              )}

              <div className="window-rows">
                {bestDep.windows.map((w) => {
                  const s = w.best_summary;
                  const isRec = w.offset_hours === bestDep.recommended_offset_hours;
                  const riskColor = RISK_COLORS[s.max_risk_level] || '#64748b';
                  const hazardNote = !w.complete_forecast
                    ? 'Beyond 48h forecast'
                    : s.no_travel_miles > 0
                    ? `${s.no_travel_miles.toFixed(0)} mi No Travel`
                    : s.severe_miles > 0
                    ? `${s.severe_miles.toFixed(0)} mi Severe`
                    : s.high_miles > 0
                    ? `${s.high_miles.toFixed(0)} mi High`
                    : `Avg ${s.avg_risk_score?.toFixed(2) ?? '0.00'}`;

                  return (
                    <button
                      key={w.offset_hours}
                      type="button"
                      className={`window-row ${isRec ? 'window-best' : ''}`}
                      onClick={() => {
                        onApplyDeparture(w.departure_utc);
                        setActiveTab('overview');
                      }}
                    >
                      <div className="window-left">
                        <span className="wc-dot" style={{ background: riskColor }} />
                        <strong className="tabular">{w.offset_hours === 0 ? 'Selected' : `+${w.offset_hours}h`}</strong>
                        <span className="muted tabular">{formatLocalTime(w.departure_utc)}</span>
                      </div>
                      <div className="window-right tabular">
                        <span>{hazardNote}</span>
                        {isRec && <span className="tag-safest">Best</span>}
                      </div>
                    </button>
                  );
                })}
              </div>
            </>
          ) : (
            <p className="muted">No alternate departure windows computed for this trip.</p>
          )}
        </div>
      )}
    </div>
  );
});
