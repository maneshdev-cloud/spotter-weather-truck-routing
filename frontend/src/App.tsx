import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  ListChecks,
  Loader2,
  Map as MapIcon,
  MoreHorizontal,
  Navigation,
  Share2,
  Truck,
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
    label: 'Cleveland → Buffalo (Lake Erie Wind)',
    origin: 'Cleveland, OH',
    originLat: 41.4993,
    originLon: -81.6944,
    destination: 'Buffalo, NY',
    destLat: 42.8864,
    destLon: -78.8784,
    load: 42000,
  },
  {
    label: 'Sacramento → Reno (Mountain Snow)',
    origin: 'Sacramento, CA',
    originLat: 38.5816,
    originLon: -121.4944,
    destination: 'Reno, NV',
    destLat: 39.5296,
    destLon: -119.8138,
    load: 36000,
  },
  {
    label: 'Chicago → Dallas (Long Freight)',
    origin: 'Chicago, IL',
    originLat: 41.8781,
    originLon: -87.6298,
    destination: 'Dallas, TX',
    destLat: 32.7767,
    destLon: -96.797,
    load: 42000,
  },
  {
    label: 'Denver → Kansas City (Plains)',
    origin: 'Denver, CO',
    originLat: 39.7392,
    originLon: -104.9903,
    destination: 'Kansas City, MO',
    destLat: 39.0997,
    destLon: -94.5786,
    load: 35000,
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
  const [showRulesModal, setShowRulesModal] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [mobileTab, setMobileTab] = useState<'routes' | 'map'>('routes');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [verdictOpen, setVerdictOpen] = useState(false);

  // Map & 0-48h forecast slider controls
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

  // Silent wakeup + instant initial live demo load once backend is awake
  useEffect(() => {
    let active = true;
    (async () => {
      const awake = await waitForBackendWakeup((w) => {
        if (active) setBackendWaking(w);
      });
      if (!active) return;
      if (!awake) {
        setError('Backend server took too long to wake up. Click "Analyze Safest Route" to retry.');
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

  // Playback timer for 0-48h slider
  useEffect(() => {
    if (!playing || !analysis) return;
    const id = window.setInterval(() => {
      setSliderHour((prev) => (prev >= 48 ? 0 : prev + 1));
    }, 350);
    return () => window.clearInterval(id);
  }, [playing, analysis]);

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

  function applyQuickOffset(hoursAhead: number) {
    const target = new Date(Date.now() + hoursAhead * 3600 * 1000);
    setDepartureLocal(toLocalDateTimeInputValue(target));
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
      {/* Mobile sticky switcher */}
      <div className="mobile-tabs">
        <button
          type="button"
          className={mobileTab === 'routes' ? 'active' : ''}
          onClick={() => setMobileTab('routes')}
        >
          <ListChecks size={15} /> Plan &amp; Math
        </button>
        <button
          type="button"
          className={mobileTab === 'map' ? 'active' : ''}
          onClick={() => setMobileTab('map')}
        >
          <MapIcon size={15} /> Map &amp; 48h Heatmap
        </button>
      </div>

      <aside className={`sidebar ${advancedOpen ? 'advanced-open' : ''} ${mobileTab === 'map' ? 'mobile-hidden' : ''}`}>
        <header className="brand-header">
          <div className="brand-title">
            <Truck size={20} />
            <div>
              <h1>Spotter Weather Router</h1>
              <p>US truck safety &amp; ETA forecast engine</p>
            </div>
          </div>
          <div className="header-actions">
            {backendWaking && (
              <div className="waking-pill">Waking backend…</div>
            )}
            <button
              type="button"
              className="advanced-toggle"
              onClick={handleShareTrip}
              aria-label="Copy shareable route link"
              title="Copy shareable route URL"
            >
              {copiedLink ? <Check size={16} /> : <Share2 size={16} />}
            </button>
            <button
              type="button"
              className="advanced-toggle"
              onClick={() => setAdvancedOpen((v) => !v)}
              aria-label="More options"
              aria-expanded={advancedOpen}
              title="More options"
            >
              <MoreHorizontal size={18} />
            </button>
          </div>
        </header>

        {advancedOpen && (
          <button type="button" className="rules-pill-btn" onClick={() => setShowRulesModal((v) => !v)}>
            <BookOpen size={13} /> Risk &amp; ranking rules
          </button>
        )}
        {advancedOpen && showRulesModal && (
          <div className="rules-drawer">
            <strong>Exact Risk &amp; Ranking Rules</strong>
            <ul>
              <li><b>Wind (mph):</b> &lt;25 Low · 25–&lt;35 Mod · 35–&lt;45 High · 45–&lt;55 Severe · &ge;55 No Travel</li>
              <li><b>Rain (in/hr):</b> &lt;0.10 Low · 0.10–&lt;0.25 Mod · 0.25–&lt;0.50 High · 0.50–1.00 Severe · &gt;1.00 No Travel</li>
              <li><b>Snow (in/hr):</b> &lt;0.5 Low · 0.5–&lt;1.0 Mod · 1.0–&lt;2.0 High · 2.0–3.0 Severe · &gt;3.0 No Travel</li>
              <li><b>Load:</b> 35–&lt;45 mph + &gt;40,000 lb → Severe · 45–&lt;55 mph + &gt;30,000 lb → No Travel</li>
              <li><b>Missing data:</b> Marked <i>Unknown</i> (never assumed Low/Safe)</li>
              <li><b>Rank order:</b> No Travel mi → Severe mi → High mi → Avg risk → Travel time</li>
            </ul>
          </div>
        )}

        {/* Quick demo corridors */}
        <div className="preset-bar">
          <span className="preset-label">One-Click Live US Corridors:</span>
          <div className="preset-chips">
            {PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                className="preset-chip"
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
                {p.label}
              </button>
            ))}
          </div>
        </div>

        {/* Route form */}
        <form
          className="route-form"
          onSubmit={(e) => {
            e.preventDefault();
            runAnalysis();
          }}
        >
          <div className="locations-block">
            <LocationInput
              label="Origin (US)"
              placeholder="e.g. Sacramento, CA"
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
            <button
              type="button"
              className="swap-btn"
              onClick={handleSwap}
              title="Swap origin and destination"
            >
              <ArrowLeftRight size={14} />
            </button>
            <LocationInput
              label="Destination (US)"
              placeholder="e.g. Reno, NV"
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

          <div className="field">
            <label className="field-label">Departure Date &amp; Time (Local)</label>
            <input
              type="datetime-local"
              value={departureLocal}
              onChange={(e) => setDepartureLocal(e.target.value)}
            />
            <div className="quick-row">
              {[0, 6, 12, 18, 24].map((h) => (
                <button key={h} type="button" onClick={() => applyQuickOffset(h)}>
                  {h === 0 ? 'Now' : `+${h}h`}
                </button>
              ))}
            </div>
            <div className="assumption-note">
              ETAs assume nonstop driving at truck route speed (no HOS rest breaks modeled).
            </div>
          </div>

          <div className="two-col">
            <div className="field">
              <label className="field-label">Load Weight (lb)</label>
              <input
                type="number"
                min={0}
                max={120000}
                step={500}
                value={loadWeight}
                onChange={(e) => setLoadWeight(e.target.value)}
              />
              <div className="quick-row">
                {[18000, 35000, 45000].map((w) => (
                  <button key={w} type="button" onClick={() => setLoadWeight(String(w))}>
                    {(w / 1000).toFixed(0)}k lb
                  </button>
                ))}
              </div>
            </div>

            <div className="field spacing-field">
              <label className="field-label">Checkpoint Spacing</label>
              <div className="spacing-group">
                {([10, 25, 50] as const).map((sp) => (
                  <button
                    key={sp}
                    type="button"
                    className={spacing === sp ? 'active' : ''}
                    onClick={() => setSpacing(sp)}
                  >
                    {sp} mi
                  </button>
                ))}
              </div>
            </div>
          </div>

          <button type="submit" className="submit-btn" disabled={loading}>
            {loading ? (
              <>
                <Loader2 size={16} className="spin" /> Analyzing 3 Routes &amp; Weather…
              </>
            ) : (
              <>
                <Navigation size={16} /> Analyze Safest Route
              </>
            )}
          </button>
        </form>

        {backendWaking && (
          <div className="waking-banner">
            <Loader2 size={15} className="spin" />
            <span>
              Waking up free Render backend server (usually 20–45s after sleep). Routes will load automatically…
            </span>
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
          Map: <a href="https://openfreemap.org" target="_blank" rel="noreferrer">OpenFreeMap</a> &amp;{' '}
          <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap</a> ·
          Routes: Valhalla · Weather:{' '}
          <a href="https://open-meteo.com" target="_blank" rel="noreferrer">Open-Meteo</a>,{' '}
          <a href="https://www.weather.gov" target="_blank" rel="noreferrer">NOAA NWS</a> &amp;{' '}
          <a href="https://mesonet.agron.iastate.edu/ogc/" target="_blank" rel="noreferrer">IEM</a> ·
          Geocode: <a href="https://photon.komoot.io" target="_blank" rel="noreferrer">Photon</a>
        </footer>
      </aside>

      <main className={`map-pane ${mobileTab === 'routes' ? 'mobile-hidden' : ''}`}>
        {analysis && analysis.routes.length > 0 && (
          <div className="verdict-pill">
            <div className="verdict-pill-head">
              <span className="verdict-dot" style={{ background: analysis.all_routes_no_travel ? '#dc2626' : analysis.recommended_has_unknown ? '#f59e0b' : '#16a34a' }} />
              <span>
                {analysis.all_routes_no_travel
                  ? `Do not depart — Least Bad: ${analysis.routes[0]?.name}`
                  : analysis.recommended_has_unknown
                  ? `Incomplete forecast: ${analysis.routes[0]?.name}`
                  : `Recommended: ${analysis.routes[0]?.name}`}
              </span>
              <button type="button" aria-label="Why this route" aria-expanded={verdictOpen || analysis.all_routes_no_travel} onClick={() => setVerdictOpen((v) => !v)}>
                {verdictOpen || analysis.all_routes_no_travel ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
              </button>
            </div>
            {(verdictOpen || analysis.all_routes_no_travel) && (
              <>
                <p>{analysis.explanation}</p>
                <p className="verdict-decider">{analysis.deciding_rule}</p>
              </>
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
    </div>
  );
}

export default App;
