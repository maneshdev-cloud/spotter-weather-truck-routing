import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUpDown,
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  ListChecks,
  Loader2,
  Map as MapIcon,
  Share2,
  Truck,
  X,
} from 'lucide-react';
import { analyzeRoutes, waitForBackendWakeup } from './api';
import { HeatmapSlider } from './components/HeatmapSlider';
import { LocationInput } from './components/LocationInput';
import { MapView } from './components/MapView';
import { RouteComparison } from './components/RouteComparison';
import type { AnalyzeResponse, Checkpoint } from './types';
import { toLocalDateTimeInputValue } from './utils';

const PRESETS = [
  {
    short: 'Cleveland–Buffalo',
    origin: 'Cleveland, OH',
    originLat: 41.4993,
    originLon: -81.6944,
    destination: 'Buffalo, NY',
    destLat: 42.8864,
    destLon: -78.8784,
    load: 42000,
  },
  {
    short: 'Sac–Reno',
    origin: 'Sacramento, CA',
    originLat: 38.5816,
    originLon: -121.4944,
    destination: 'Reno, NV',
    destLat: 39.5296,
    destLon: -119.8138,
    load: 36000,
  },
  {
    short: 'Chicago–Dallas',
    origin: 'Chicago, IL',
    originLat: 41.8781,
    originLon: -87.6298,
    destination: 'Dallas, TX',
    destLat: 32.7767,
    destLon: -96.797,
    load: 42000,
  },
];

function readInitialUrlParams() {
  if (typeof window === 'undefined') return null;
  const sp = new URLSearchParams(window.location.search);
  const o = sp.get('origin')?.trim();
  const d = sp.get('dest')?.trim();
  if (!o || !d) return null;
  const load = Number(sp.get('load'));
  const rawSp = Number(sp.get('spacing'));
  const validSp: 10 | 25 | 50 = rawSp === 10 || rawSp === 50 ? rawSp : 25;
  return {
    origin: o,
    dest: d,
    load: Number.isFinite(load) && load >= 0 && load <= 120000 ? String(load) : '42000',
    spacing: validSp,
  };
}

export function App() {
  const urlInit = useRef(readInitialUrlParams());
  const [originText, setOriginText] = useState(
    () => urlInit.current?.origin || 'Cleveland, OH'
  );
  const [originCoords, setOriginCoords] = useState<{ lat: number; lon: number } | null>(() =>
    urlInit.current ? null : { lat: 41.4993, lon: -81.6944 }
  );
  const [destText, setDestText] = useState(
    () => urlInit.current?.dest || 'Buffalo, NY'
  );
  const [destCoords, setDestCoords] = useState<{ lat: number; lon: number } | null>(() =>
    urlInit.current ? null : { lat: 42.8864, lon: -78.8784 }
  );

  const [departureLocal, setDepartureLocal] = useState(() =>
    toLocalDateTimeInputValue(new Date())
  );
  const [loadWeight, setLoadWeight] = useState<string>(
    () => urlInit.current?.load || '42000'
  );
  const [spacing, setSpacing] = useState<10 | 25 | 50>(
    () => urlInit.current?.spacing || 25
  );

  const [backendWaking, setBackendWaking] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<AnalyzeResponse | null>(null);
  const [selectedRouteId, setSelectedRouteId] = useState<string>('');
  const [focusedCheckpoint, setFocusedCheckpoint] = useState<Checkpoint | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [mobileTab, setMobileTab] = useState<'routes' | 'map'>('routes');
  const [verdictCollapsed, setVerdictCollapsed] = useState(false);

  const [sliderHour, setSliderHour] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [showHeatmap, setShowHeatmap] = useState(true);
  const [showRoutes, setShowRoutes] = useState(true);
  const [showCheckpoints, setShowCheckpoints] = useState(true);
  const [showRadar, setShowRadar] = useState(false);

  const requestIdRef = useRef(0);
  const runAnalysisRef = useRef<(overrides?: {
    origin?: string;
    originCoords?: { lat: number; lon: number } | null;
    destination?: string;
    destCoords?: { lat: number; lon: number } | null;
    load?: number;
    depIso?: string;
  }) => Promise<void>>(async () => {});
  runAnalysisRef.current = runAnalysis;

  useEffect(() => {
    let active = true;
    (async () => {
      const awake = await waitForBackendWakeup((w) => {
        if (active) setBackendWaking(w);
      });
      if (!active) return;
      if (!awake) {
        setError('Backend server took too long to wake up. Click "Analyze Routes" to retry.');
        return;
      }
      if (requestIdRef.current === 0) {
        runAnalysis();
      }
    })();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!playing || !analysis) return;
    const id = window.setInterval(() => {
      setSliderHour((prev) => (prev >= 48 ? 0 : prev + 1));
    }, 320);
    return () => window.clearInterval(id);
  }, [playing, analysis]);

  useEffect(() => {
    if (!rulesOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setRulesOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [rulesOpen]);

  async function runAnalysis(overrides?: {
    origin?: string;
    originCoords?: { lat: number; lon: number } | null;
    destination?: string;
    destCoords?: { lat: number; lon: number } | null;
    load?: number;
    depIso?: string;
  }) {
    const reqId = ++requestIdRef.current;
    setError(null);
    setPlaying(false);
    setLoading(true);
    try {
      const oText = overrides?.origin ?? originText;
      const dText = overrides?.destination ?? destText;
      const oCoords = overrides?.originCoords !== undefined ? overrides.originCoords : originCoords;
      const dCoords = overrides?.destCoords !== undefined ? overrides.destCoords : destCoords;
      const wVal = overrides?.load ?? Number(loadWeight || 0);
      const depDate = overrides?.depIso
        ? new Date(overrides.depIso)
        : new Date(departureLocal);

      if (Number.isNaN(depDate.getTime())) {
        throw new Error('Please choose a valid departure date and time.');
      }

      const data = await analyzeRoutes(
        {
          origin: oText,
          destination: dText,
          origin_lat: oCoords?.lat,
          origin_lon: oCoords?.lon,
          dest_lat: dCoords?.lat,
          dest_lon: dCoords?.lon,
          departure_time: depDate.toISOString(),
          load_weight_lb: wVal,
          spacing_miles: spacing,
        },
        (w) => setBackendWaking(w)
      );

      if (reqId !== requestIdRef.current) return;
      setAnalysis(data);
      setSelectedRouteId(data.recommended_route_id || data.routes[0]?.id || '');
      setFocusedCheckpoint(null);
      setSliderHour(0);
    } catch (err) {
      if (reqId !== requestIdRef.current) return;
      setError(err instanceof Error ? err.message : 'Unable to analyze routes.');
    } finally {
      if (reqId === requestIdRef.current) {
        setLoading(false);
      }
    }
  }

  const handleApplySuggestedDeparture = useCallback((isoUtc: string) => {
    const dt = new Date(isoUtc);
    if (Number.isNaN(dt.getTime())) return;
    setDepartureLocal(toLocalDateTimeInputValue(dt));
    runAnalysisRef.current({ depIso: isoUtc });
  }, []);

  const handleFocusCheckpoint = useCallback((cp: Checkpoint, routeId?: string) => {
    if (routeId) setSelectedRouteId(routeId);
    setFocusedCheckpoint({ ...cp });
    setMobileTab('map');
  }, []);

  const handleToggleHeatmap = useCallback(() => setShowHeatmap((v) => !v), []);
  const handleToggleRoutes = useCallback(() => setShowRoutes((v) => !v), []);
  const handleToggleCheckpoints = useCallback(() => setShowCheckpoints((v) => !v), []);
  const handleToggleRadar = useCallback(() => setShowRadar((v) => !v), []);
  const handleTogglePlay = useCallback(() => setPlaying((p) => !p), []);
  const handleChangeHour = useCallback((h: number) => {
    setPlaying(false);
    setSliderHour(h);
  }, []);

  function handleShareTrip() {
    const sp = new URLSearchParams({
      origin: originText.trim(),
      dest: destText.trim(),
      load: String(loadWeight || '42000'),
      spacing: String(spacing),
    });
    const url = `${window.location.origin}${window.location.pathname}?${sp.toString()}`;
    window.history.replaceState(null, '', `?${sp.toString()}`);
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(url).catch(() => {});
    }
    setCopiedLink(true);
    window.setTimeout(() => setCopiedLink(false), 1800);
  }

  function handleSwap() {
    setOriginText(destText);
    setDestText(originText);
    setOriginCoords(destCoords);
    setDestCoords(originCoords);
  }

  return (
    <div className="app-shell">
      {loading && <div className="top-progress" aria-hidden="true" />}

      <div className="mobile-tabs">
        <button
          type="button"
          className={mobileTab === 'routes' ? 'active' : ''}
          onClick={() => setMobileTab('routes')}
        >
          <ListChecks size={15} /> Plan &amp; Routes
        </button>
        <button
          type="button"
          className={mobileTab === 'map' ? 'active' : ''}
          onClick={() => setMobileTab('map')}
        >
          <MapIcon size={15} /> Map &amp; Forecast
        </button>
      </div>

      <aside className={`sidebar ${mobileTab === 'map' ? 'mobile-hidden' : ''}`}>
        <header className="brand-header">
          <div className="brand-title">
            <div className="brand-mark">
              <Truck size={16} />
            </div>
            <div>
              <h1>Spotter Route Weather</h1>
              <p>US commercial truck dispatch planner</p>
            </div>
          </div>
          <div className="header-actions">
            {backendWaking && <span className="waking-dot" title="Waking backend server" />}
            <button
              type="button"
              className="icon-ghost-btn"
              onClick={handleShareTrip}
              aria-label="Copy shareable route link"
              title="Copy shareable link"
            >
              {copiedLink ? <Check size={16} /> : <Share2 size={16} />}
            </button>
            <button
              type="button"
              className="icon-ghost-btn"
              onClick={() => setRulesOpen(true)}
              aria-label="Risk and ranking rules"
              title="View exact risk & ranking thresholds"
            >
              <BookOpen size={16} />
            </button>
          </div>
        </header>

        <form
          className="composer"
          onSubmit={(e) => {
            e.preventDefault();
            runAnalysis();
          }}
        >
          <div className="route-inputs-card">
            <LocationInput
              label="Origin"
              placeholder="Origin city, state"
              value={originText}
              onChangeText={(txt) => {
                setOriginText(txt);
                setOriginCoords(null);
              }}
              onSelectPlace={(pl) => {
                setOriginText(pl.label);
                setOriginCoords({ lat: pl.lat, lon: pl.lon });
              }}
            />
            <div className="route-inputs-divider">
              <button
                type="button"
                className="swap-inline-btn"
                onClick={handleSwap}
                aria-label="Swap origin and destination"
                title="Swap origin and destination"
              >
                <ArrowUpDown size={13} />
              </button>
            </div>
            <LocationInput
              label="Destination"
              placeholder="Destination city, state"
              value={destText}
              onChangeText={(txt) => {
                setDestText(txt);
                setDestCoords(null);
              }}
              onSelectPlace={(pl) => {
                setDestText(pl.label);
                setDestCoords({ lat: pl.lat, lon: pl.lon });
              }}
            />
          </div>

          <div className="composer-params">
            <label className="param-field">
              <span>Depart (Local)</span>
              <input
                type="datetime-local"
                value={departureLocal}
                onChange={(e) => setDepartureLocal(e.target.value)}
              />
            </label>
            <label className="param-field">
              <span>Load (lb)</span>
              <input
                type="number"
                min={0}
                max={120000}
                step={500}
                value={loadWeight}
                onChange={(e) => setLoadWeight(e.target.value)}
              />
            </label>
            <label className="param-field">
              <span>Interval</span>
              <select
                value={spacing}
                onChange={(e) => setSpacing(Number(e.target.value) as 10 | 25 | 50)}
              >
                <option value={10}>10 mi</option>
                <option value={25}>25 mi</option>
                <option value={50}>50 mi</option>
              </select>
            </label>
          </div>

          <button type="submit" className="submit-btn" disabled={loading}>
            {loading ? (
              <>
                <Loader2 size={15} className="spin" /> Analyzing Corridor…
              </>
            ) : (
              'Analyze Routes'
            )}
          </button>

          <div className="examples-strip">
            <span className="muted">Examples:</span>
            {PRESETS.map((p, idx) => (
              <span key={p.short} className="example-entry">
                {idx > 0 && <span className="sep">·</span>}
                <button
                  type="button"
                  className="example-link"
                  onClick={() => {
                    setOriginText(p.origin);
                    setOriginCoords({ lat: p.originLat, lon: p.originLon });
                    setDestText(p.destination);
                    setDestCoords({ lat: p.destLat, lon: p.destLon });
                    setLoadWeight(String(p.load));
                    runAnalysis({
                      origin: p.origin,
                      originCoords: { lat: p.originLat, lon: p.originLon },
                      destination: p.destination,
                      destCoords: { lat: p.destLat, lon: p.destLon },
                      load: p.load,
                    });
                  }}
                >
                  {p.short}
                </button>
              </span>
            ))}
          </div>

          <p className="hos-note">ETAs assume nonstop truck driving; HOS breaks are not modeled.</p>
        </form>

        {backendWaking && (
          <div className="waking-banner">
            <Loader2 size={14} className="spin" />
            <span>Waking free Render backend (20–45s on cold start)…</span>
          </div>
        )}

        {error && <div className="error-banner">{error}</div>}

        {analysis && (
          <RouteComparison
            analysis={analysis}
            selectedRouteId={selectedRouteId}
            onSelectRoute={setSelectedRouteId}
            onFocusCheckpoint={handleFocusCheckpoint}
            onApplyDeparture={handleApplySuggestedDeparture}
          />
        )}

        <footer className="sidebar-footer-attr">
          <a href="https://openfreemap.org" target="_blank" rel="noreferrer">OpenFreeMap</a> ·{' '}
          <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap</a> ·{' '}
          Valhalla · <a href="https://open-meteo.com" target="_blank" rel="noreferrer">Open-Meteo</a> ·{' '}
          <a href="https://www.weather.gov" target="_blank" rel="noreferrer">NOAA NWS</a> ·{' '}
          <a href="https://mesonet.agron.iastate.edu/ogc/" target="_blank" rel="noreferrer">IEM NEXRAD</a> ·{' '}
          <a href="https://photon.komoot.io" target="_blank" rel="noreferrer">Photon</a>
        </footer>
      </aside>

      <main className={`map-pane ${mobileTab === 'routes' ? 'mobile-hidden' : ''}`}>
        {analysis && analysis.routes.length > 0 && (
          <div className={`verdict-pill ${analysis.all_routes_no_travel ? 'verdict-danger' : ''}`}>
            <div className="verdict-pill-head">
              <span
                className="verdict-dot"
                style={{
                  background: analysis.all_routes_no_travel
                    ? '#dc2626'
                    : analysis.recommended_has_unknown
                    ? '#f59e0b'
                    : '#16a34a',
                }}
              />
              <strong>
                {analysis.all_routes_no_travel
                  ? `Do Not Depart — Least Bad: ${analysis.routes[0]?.name}`
                  : analysis.recommended_has_unknown
                  ? `Incomplete Forecast: ${analysis.routes[0]?.name}`
                  : `Recommended: ${analysis.routes[0]?.name}`}
              </strong>
              {!analysis.all_routes_no_travel && (
                <button
                  type="button"
                  aria-label={verdictCollapsed ? 'Show winning rationale' : 'Hide winning rationale'}
                  onClick={() => setVerdictCollapsed((v) => !v)}
                >
                  {verdictCollapsed ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
                </button>
              )}
            </div>
            {(!verdictCollapsed || analysis.all_routes_no_travel) && (
              <div className="verdict-body">
                <p>{analysis.explanation}</p>
                <span className="verdict-rule">{analysis.deciding_rule}</span>
              </div>
            )}
          </div>
        )}

        <MapView
          analysis={analysis}
          selectedRouteId={selectedRouteId}
          onSelectRoute={setSelectedRouteId}
          sliderHour={sliderHour}
          showHeatmap={showHeatmap}
          showRoutes={showRoutes}
          showCheckpoints={showCheckpoints}
          showRadar={showRadar}
          focusedCheckpoint={focusedCheckpoint}
        />

        <HeatmapSlider
          analysis={analysis}
          sliderHour={sliderHour}
          onChangeHour={handleChangeHour}
          playing={playing}
          onTogglePlay={handleTogglePlay}
          showHeatmap={showHeatmap}
          onToggleHeatmap={handleToggleHeatmap}
          showRoutes={showRoutes}
          onToggleRoutes={handleToggleRoutes}
          showCheckpoints={showCheckpoints}
          onToggleCheckpoints={handleToggleCheckpoints}
          showRadar={showRadar}
          onToggleRadar={handleToggleRadar}
        />
      </main>

      {rulesOpen && (
        <div className="modal-backdrop" onClick={() => setRulesOpen(false)} role="dialog" aria-modal="true" aria-label="Risk and ranking rules">
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <strong>Truck Weather Risk &amp; Ranking Rules</strong>
              <button type="button" className="icon-ghost-btn" onClick={() => setRulesOpen(false)} aria-label="Close rules">
                <X size={16} />
              </button>
            </div>
            <table className="rules-table">
              <thead>
                <tr>
                  <th>Level</th>
                  <th>Wind (mph)</th>
                  <th>Rain (in/hr)</th>
                  <th>Snow (in/hr)</th>
                </tr>
              </thead>
              <tbody>
                <tr><td>Low</td><td>&lt; 25</td><td>&lt; 0.10</td><td>&lt; 0.5</td></tr>
                <tr><td>Moderate</td><td>25 – &lt;35</td><td>0.10 – &lt;0.25</td><td>0.5 – &lt;1.0</td></tr>
                <tr><td>High</td><td>35 – &lt;45</td><td>0.25 – &lt;0.50</td><td>1.0 – &lt;2.0</td></tr>
                <tr><td>Severe</td><td>45 – &lt;55</td><td>0.50 – 1.00</td><td>2.0 – 3.0</td></tr>
                <tr><td>No Travel</td><td>&ge; 55</td><td>&gt; 1.00</td><td>&gt; 3.0</td></tr>
              </tbody>
            </table>
            <ul className="rules-notes">
              <li><b>Load escalation:</b> Wind 35–&lt;45 mph with load &gt;40,000 lb → <b>Severe</b>. Wind 45–&lt;55 mph with load &gt;30,000 lb → <b>No Travel</b>.</li>
              <li><b>Missing forecasts:</b> Reported strictly as <b>Unknown</b>, never assumed safe.</li>
              <li><b>Ranking order:</b> Fewest No Travel mi → Severe mi → High mi → Lowest distance-weighted avg risk → Shortest drive time.</li>
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
