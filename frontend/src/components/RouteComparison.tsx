import { memo, useState } from 'react';
import {
  AlertTriangle,
  Calculator,
  CheckCircle2,
  Clock,
  ShieldAlert,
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

export const RouteComparison = memo(function RouteComparison({
  analysis,
  selectedRouteId,
  onSelectRoute,
  onFocusCheckpoint,
  onApplyDeparture,
}: Props) {
  const [showAllMath, setShowAllMath] = useState(false);
  const [openMathIds, setOpenMathIds] = useState<Record<number, boolean>>({});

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
                  <span>Click bar to zoom</span>
                  <span>Mi {s.total_miles.toFixed(0)} ({endEta ? formatLocalTime(endEta) : 'End'})</span>
                </div>
              </div>
            </div>
          );
        })}
      </div>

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
