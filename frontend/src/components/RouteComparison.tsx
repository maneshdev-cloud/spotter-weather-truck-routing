import { memo, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Clock,
  ExternalLink,
  Info,
  Radio,
} from 'lucide-react';
import { TOKENS } from '../tokens';
import type { AnalyzeResponse, Checkpoint, RouteOption } from '../types';
import {
  RISK_COLORS,
  formatDuration,
  formatUtcTime,
  formatZoneTime,
  isRoutingAdvisoryNote,
} from '../utils';

interface Props {
  analysis: AnalyzeResponse;
  selectedRouteId: string;
  onSelectRoute: (id: string) => void;
  onFocusCheckpoint: (cp: Checkpoint, routeId?: string) => void;
  onApplyDeparture: (isoUtc: string) => void;
}

type ResultTab = 'overview' | 'checkpoints' | 'timing';

function RiskDisplay({
  level,
  label,
  prefix,
  suffix,
}: {
  level: number | null;
  label: string;
  prefix?: string;
  suffix?: string;
}) {
  if (level === 4) {
    return (
      <span className="risk-badge risk-notravel">
        {prefix ? `${prefix}: ` : ''}{label}{suffix || ''}
      </span>
    );
  }
  if (level === 3) {
    return (
      <span className="risk-badge risk-severe">
        {prefix ? `${prefix}: ` : ''}{label}{suffix || ''}
      </span>
    );
  }
  const color = RISK_COLORS[level ?? -1] || TOKENS.color.unknown;
  return (
    <span className="risk-inline">
      <i className="risk-dot" style={{ backgroundColor: color }} />
      <span>
        {prefix ? `${prefix}: ` : ''}{label}{suffix || ''}
      </span>
    </span>
  );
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
  const H = 110;
  const padL = 26;
  const padR = 8;
  const padT = 8;
  const padB = 20;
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
            thr >= 55
              ? TOKENS.color.noTravel
              : thr >= 45
              ? TOKENS.color.severe
              : thr >= 35
              ? TOKENS.color.high
              : TOKENS.color.line;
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
              <text x={2} y={y + 3.5} fontSize="11" fill={TOKENS.color.inkMeta}>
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
              fill={TOKENS.color.accent}
              opacity="0.28"
              rx="1"
            />
          );
        })}
        {gustPts && (
          <polyline
            fill="none"
            stroke={TOKENS.color.unknown}
            strokeWidth="1.2"
            strokeDasharray="2.5 2.5"
            points={gustPts}
          />
        )}
        {windPts && (
          <polyline fill="none" stroke={TOKENS.color.accent} strokeWidth="1.8" points={windPts} />
        )}
        {cps.map((cp) => {
          if (cp.wind_mph === null) return null;
          const cx = xOf(cp.mile_marker);
          const cy = yOf(cp.wind_mph);
          const fill = RISK_COLORS[cp.risk_level ?? -1] || TOKENS.color.unknown;
          return (
            <circle
              key={`d-${cp.index}`}
              cx={cx}
              cy={cy}
              r={(cp.risk_level ?? 0) >= 2 ? 4.4 : 3.4}
              fill={fill}
              stroke="#FFFFFF"
              strokeWidth="1.2"
              className="chart-dot"
              onClick={() => onFocusCheckpoint(cp, route.id)}
            >
              <title>{`Mi ${cp.mile_marker}: ${cp.wind_mph} mph (gust ${cp.wind_gust_mph ?? 'N/A'}), ${cp.risk_label}`}</title>
            </circle>
          );
        })}
        <text x={padL} y={H - 3} fontSize="11" fill={TOKENS.color.inkMeta}>
          Mi 0
        </text>
        <text x={W - 48} y={H - 3} fontSize="11" fill={TOKENS.color.inkMeta}>
          Mi {maxMiles.toFixed(0)}
        </text>
      </svg>
      <div className="chart-legend-mini">
        <span><i style={{ backgroundColor: TOKENS.color.accent }} /> Sustained (mph)</span>
        <span><i className="dashed" /> Gusts</span>
        <span><i style={{ backgroundColor: TOKENS.color.accent, opacity: 0.35 }} /> Precip</span>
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
  const [routingInfoOpen, setRoutingInfoOpen] = useState(false);

  useEffect(() => {
    setExpandedStopId(null);
  }, [selectedRouteId, analysis]);

  const activeRoute: RouteOption =
    analysis.routes.find((r) => r.id === selectedRouteId) || analysis.routes[0];
  const bestDep = analysis.best_departure;
  const alerts = analysis.alerts || [];
  const originTz = analysis.origin.timezone;

  const routingNotes = analysis.warnings.filter(isRoutingAdvisoryNote);
  const safetyWarnings = analysis.warnings.filter((w) => !isRoutingAdvisoryNote(w));

  function handleStopClick(cp: Checkpoint) {
    setExpandedStopId((prev) => (prev === cp.index ? null : cp.index));
    onFocusCheckpoint(cp, activeRoute.id);
  }

  return (
    <div className="results-shell">
      <div className="results-tabs" role="tablist" aria-label="Route analysis views">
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

      {safetyWarnings.map((w, idx) => (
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
              <Radio size={14} />
              Official NWS alerts ({alerts.length}) — not part of risk score
            </span>
            <ChevronDown size={14} className={alertsOpen ? 'rot-180' : ''} />
          </div>
          {alertsOpen && (
            <div className="alerts-list">
              {alerts.map((al, i) => (
                <div key={i} className="alert-row">
                  <strong>{al.event} ({al.severity})</strong>
                  <div className="muted">{al.headline}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {activeTab === 'overview' && (
        <div className="tab-panel">
          <section className="section-block">
            <div className="section-head">
              <span className="section-head-with-info">
                <span>Corridor Options</span>
                {routingNotes.length > 0 && (
                  <button
                    type="button"
                    className="info-icon-btn"
                    aria-label="Route generation note"
                    aria-expanded={routingInfoOpen}
                    title={routingNotes.join(' ')}
                    onClick={() => setRoutingInfoOpen((v) => !v)}
                  >
                    <Info size={14} />
                  </button>
                )}
              </span>
              <span className="section-sub">{analysis.routes.length} truck corridors</span>
            </div>

            {routingInfoOpen && routingNotes.length > 0 && (
              <div className="routing-info-note">
                {routingNotes.map((note, idx) => (
                  <div key={idx}>{note}</div>
                ))}
              </div>
            )}

            <div className="route-list">
              {analysis.routes.map((rt) => {
                const s = rt.summary;
                const total = Math.max(0.1, s.total_miles);
                const isSelected = rt.id === activeRoute.id;
                const firstCp = rt.checkpoints[0];
                const lastCp = rt.checkpoints[rt.checkpoints.length - 1];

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
                          <span className="rec-label">Recommended</span>
                        )}
                      </div>
                      <RiskDisplay
                        level={s.max_risk_level}
                        label={s.max_risk_label}
                        prefix="Peak"
                      />
                    </div>

                    <div className="route-meta-row tabular">
                      <span>
                        {s.total_miles.toFixed(1)} mi · {formatDuration(s.duration_minutes)} · {rt.checkpoints.length} stops
                      </span>
                      {isSelected && (
                        <a
                          href={googleMapsRouteUrl(analysis, rt)}
                          target="_blank"
                          rel="noreferrer"
                          className="maps-handoff"
                          onClick={(e) => e.stopPropagation()}
                          title="Open route in Google Maps navigation"
                        >
                          Maps <ExternalLink size={12} />
                        </a>
                      )}
                    </div>

                    <div className="route-level-miles tabular">
                      Low {s.low_miles.toFixed(1)} · Mod {s.moderate_miles.toFixed(1)} · High {s.high_miles.toFixed(1)} · Sev {s.severe_miles.toFixed(1)} · NT {s.no_travel_miles.toFixed(1)} mi
                      {s.unknown_miles > 0 ? ` · Unk ${s.unknown_miles.toFixed(1)}` : ''}
                    </div>

                    <div
                      className="risk-timeline"
                      role="group"
                      aria-label={`${rt.name} risk timeline`}
                      onClick={(e) => e.stopPropagation()}
                    >
                      {rt.checkpoints.map((cp) => {
                        const widthPct = Math.max(2, (cp.segment_miles / total) * 100);
                        const color = RISK_COLORS[cp.risk_level ?? -1] || TOKENS.color.unknown;
                        return (
                          <button
                            key={cp.index}
                            type="button"
                            className={`timeline-seg ${cp.risk_level === 4 ? 'timeline-nt' : ''}`}
                            style={{ width: `${widthPct}%`, backgroundColor: color }}
                            onClick={() => onFocusCheckpoint(cp, rt.id)}
                            title={`Mi ${cp.mile_marker.toFixed(0)} · ${formatZoneTime(cp.eta_utc, cp.timezone || originTz)} · ${cp.risk_label}`}
                          />
                        );
                      })}
                    </div>

                    <div className="timeline-axis tabular">
                      <span>
                        Mi 0 · {firstCp ? formatZoneTime(firstCp.eta_utc, firstCp.timezone || originTz, false) : 'Start'}
                      </span>
                      <span>
                        Mi {s.total_miles.toFixed(0)} · {lastCp ? formatZoneTime(lastCp.eta_utc, lastCp.timezone || originTz, false) : 'End'}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <CorridorProfileChart route={activeRoute} onFocusCheckpoint={onFocusCheckpoint} />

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

          {bestDep && bestDep.windows.length > 0 && (
            <section className="section-block">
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
            <span>{activeRoute.name}</span>
            <span className="section-sub">Tap row to focus map &amp; inspect math</span>
          </div>
          <div className="itinerary-list">
            {activeRoute.checkpoints.map((cp) => {
              const expanded = expandedStopId === cp.index;
              const dotColor = RISK_COLORS[cp.risk_level ?? -1] || TOKENS.color.unknown;
              const cpTz = cp.timezone || originTz;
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
                      <span className="itinerary-dot" style={{ backgroundColor: dotColor }} />
                    </div>
                    <div className="itinerary-main">
                      <div className="itinerary-top">
                        <span className="itinerary-mile tabular">
                          Mile {cp.mile_marker.toFixed(0)}
                          <small> · {cp.segment_miles.toFixed(1)} mi seg</small>
                        </span>
                        <div className="itinerary-right">
                          <RiskDisplay
                            level={cp.risk_level}
                            label={cp.risk_label}
                            suffix={cp.load_escalated ? ' +Load' : undefined}
                          />
                          <ChevronDown size={14} className={`chev-icon ${expanded ? 'rot-180' : ''}`} />
                        </div>
                      </div>

                      <div className="itinerary-sub tabular">
                        {formatZoneTime(cp.eta_utc, cpTz)} (+{cp.hours_from_departure.toFixed(1)}h)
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
                            <span className="advisory-tag">Freezing precip ({cp.temp_f?.toFixed(0)}°F)</span>
                          )}
                          {hasHighGust && (
                            <span className="advisory-tag">Gusts {cp.wind_gust_mph?.toFixed(0)} mph</span>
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
                          <div className="math-verdict tabular">
                            max({cp.wind_final_label}, {cp.rain_label}, {cp.snow_label}) ={' '}
                            <b>{cp.risk_label}</b> · {cp.reasons.join('; ')}
                            <br />
                            <span className="muted">
                              ETA {formatUtcTime(cp.eta_utc)}
                              {cp.precip_hour_utc &&
                                ` · Wind bucket ${formatUtcTime(cp.forecast_time_utc || cp.eta_utc)} · Precip bucket ${formatUtcTime(cp.precip_hour_utc)}`}
                            </span>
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
                  <span>Departure Optimizer (+0h to +48h)</span>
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
                  const riskColor = RISK_COLORS[s.max_risk_level] || TOKENS.color.unknown;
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
                        <span className="wc-dot" style={{ backgroundColor: riskColor }} />
                        <strong className="tabular">{w.offset_hours === 0 ? 'Selected' : `+${w.offset_hours}h`}</strong>
                        <span className="muted tabular">{formatZoneTime(w.departure_utc, originTz)}</span>
                      </div>
                      <div className="window-right tabular">
                        <span>{hazardNote}</span>
                        {isRec && <span className="rec-label">Best</span>}
                      </div>
                    </button>
                  );
                })}
              </div>
            </>
          ) : (
            <div className="section-block">
              <p className="muted">No alternate departure windows computed for this trip.</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
});
