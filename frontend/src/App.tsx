import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpDown,
  BookOpen,
  Calendar,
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
import { RouteComparison } from './components/RouteComparison';

const LazyMapView = lazy(() =>
  import('./components/MapView').then((m) => ({ default: m.MapView }))
);

function formatCompactDepartDisplay(depLocal: string): string {
  if (!depLocal) return 'Select date';
  const m = depLocal.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return depLocal;
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  if (Number.isNaN(dt.getTime())) return depLocal;
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(dt);
}

function ForecastMapStage({
  analysis,
  selectedRouteId,
  onSelectRoute,
  focusedCheckpoint,
  originPoint,
  destPoint,
  onPickMapPoint,
  mobileVisible,
  resetToken,
}: {
  analysis: AnalyzeResponse | null;
  selectedRouteId: string;
  onSelectRoute: (id: string) => void;
  focusedCheckpoint: Checkpoint | null;
  originPoint: { label: string; lat: number; lon: number } | null;
  destPoint: { label: string; lat: number; lon: number } | null;
  onPickMapPoint: (role: 'origin' | 'destination', place: PlaceOption) => void;
  mobileVisible: boolean;
  resetToken: number;
}) {
  const [sliderHour, setSliderHour] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [mapStyle, setMapStyle] = useState<MapBaseStyle>('street');
  const [showHeatmap, setShowHeatmap] = useState(true);
  const [showWindArrows, setShowWindArrows] = useState(true);
  const [showRoutes, setShowRoutes] = useState(true);
  const [showCheckpoints, setShowCheckpoints] = useState(true);
  const [showRadar, setShowRadar] = useState(false);

  useEffect(() => {
    setSliderHour(0);
    setPlaying(false);
  }, [resetToken]);

  useEffect(() => {
    if (!playing || !analysis) return;
    const id = window.setInterval(() => {
      setSliderHour((prev) => (prev >= 48 ? 0 : prev + 1));
    }, 320);
    return () => window.clearInterval(id);
  }, [playing, analysis]);

  const handleToggleHeatmap = useCallback(() => setShowHeatmap((v) => !v), []);
  const handleToggleWindArrows = useCallback(() => setShowWindArrows((v) => !v), []);
  const handleToggleRoutes = useCallback(() => setShowRoutes((v) => !v), []);
  const handleToggleCheckpoints = useCallback(() => setShowCheckpoints((v) => !v), []);
  const handleToggleRadar = useCallback(() => setShowRadar((v) => !v), []);
  const handleTogglePlay = useCallback(() => setPlaying((p) => !p), []);
  const handleChangeHour = useCallback((h: number) => {
    setPlaying(false);
    setSliderHour(h);
  }, []);

  return (
    <>
      <Suspense fallback={<div className="map-canvas" />}>
        {(mobileVisible ||
          analysis !== null ||
          (typeof window !== 'undefined' && window.innerWidth > 900)) && (
          <LazyMapView
            analysis={analysis}
            selectedRouteId={selectedRouteId}
            onSelectRoute={onSelectRoute}
            sliderHour={sliderHour}
            mapStyle={mapStyle}
            showHeatmap={showHeatmap}
            showWindArrows={showWindArrows}
            showRoutes={showRoutes}
            showCheckpoints={showCheckpoints}
            showRadar={showRadar}
            focusedCheckpoint={focusedCheckpoint}
            originPoint={originPoint}
            destPoint={destPoint}
            onPickMapPoint={onPickMapPoint}
          />
        )}
      </Suspense>

      <HeatmapSlider
        analysis={analysis}
        sliderHour={sliderHour}
        onChangeHour={handleChangeHour}
        playing={playing}
        onTogglePlay={handleTogglePlay}
        mapStyle={mapStyle}
        onChangeMapStyle={setMapStyle}
        showHeatmap={showHeatmap}
        onToggleHeatmap={handleToggleHeatmap}
        showWindArrows={showWindArrows}
        onToggleWindArrows={handleToggleWindArrows}
        showRoutes={showRoutes}
        onToggleRoutes={handleToggleRoutes}
        showCheckpoints={showCheckpoints}
        onToggleCheckpoints={handleToggleCheckpoints}
        showRadar={showRadar}
        onToggleRadar={handleToggleRadar}
      />
    </>
  );
}
import { TOKENS } from './tokens';
import type { AnalyzeResponse, Checkpoint, MapBaseStyle, PlaceOption } from './types';
import {
  formatDateTimeInputInZone,
  formatPlainRecommendation,
  getZoneAbbr,
} from './utils';

const PRESETS = [
  {
    short: 'Example: Cleveland → Buffalo',
    origin: 'Cleveland, OH',
    originLat: 41.4993,
    originLon: -81.6944,
    originTz: 'America/New_York',
    destination: 'Buffalo, NY',
    destLat: 42.8864,
    destLon: -78.8784,
    load: 42000,
  },
  {
    short: 'Example: Sacramento → Reno',
    origin: 'Sacramento, CA',
    originLat: 38.5816,
    originLon: -121.4944,
    originTz: 'America/Los_Angeles',
    destination: 'Reno, NV',
    destLat: 39.5296,
    destLon: -119.8138,
    load: 36000,
  },
  {
    short: 'Example: Chicago → Dallas',
    origin: 'Chicago, IL',
    originLat: 41.8781,
    originLon: -87.6298,
    originTz: 'America/Chicago',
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
  const rawLoad = sp.get('load')?.trim();
  const load = rawLoad && Number.isFinite(Number(rawLoad)) ? rawLoad : '';
  const rawSp = Number(sp.get('spacing'));
  const validSp: 10 | 25 | 50 = rawSp === 10 || rawSp === 50 ? rawSp : 25;
  const dep = sp.get('dep')?.trim() || '';
  const route = sp.get('route')?.trim() || '';
  return { origin: o, dest: d, load, spacing: validSp, dep, route };
}

export function App() {
  const urlInit = useRef(readInitialUrlParams());

  const [originText, setOriginText] = useState(() => urlInit.current?.origin || '');
  const [originCoords, setOriginCoords] = useState<{ lat: number; lon: number } | null>(null);
  const [originTz, setOriginTz] = useState<string>('');

  const [destText, setDestText] = useState(() => urlInit.current?.dest || '');
  const [destCoords, setDestCoords] = useState<{ lat: number; lon: number } | null>(null);

  const [departureLocal, setDepartureLocal] = useState(() => {
    const dep = urlInit.current?.dep;
    if (dep && !dep.endsWith('Z') && !dep.includes('+')) return dep.slice(0, 16);
    if (dep) return formatDateTimeInputInZone(new Date(dep), 'America/New_York');
    return '';
  });
  const [nowRequested, setNowRequested] = useState(false);

  const [loadWeight, setLoadWeight] = useState<string>(() => urlInit.current?.load || '');
  const [spacing, setSpacing] = useState<10 | 25 | 50>(() => urlInit.current?.spacing || 25);

  const [submittedAttempt, setSubmittedAttempt] = useState(false);
  const [backendWaking, setBackendWaking] = useState(false);
  const [backendReadyToast, setBackendReadyToast] = useState(false);
  const [backendWakeFailed, setBackendWakeFailed] = useState(false);
  const [wakeSeconds, setWakeSeconds] = useState(0);
  const wasWakingRef = useRef(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<AnalyzeResponse | null>(null);
  const [selectedRouteId, setSelectedRouteId] = useState<string>('');
  const [focusedCheckpoint, setFocusedCheckpoint] = useState<Checkpoint | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [mobileTab, setMobileTab] = useState<'routes' | 'map'>('routes');
  const [verdictCollapsed, setVerdictCollapsed] = useState(false);
  const [analysisSeq, setAnalysisSeq] = useState(0);
  const [warmMap, setWarmMap] = useState(false);

  const requestIdRef = useRef(0);
  const departPickerRef = useRef<HTMLInputElement>(null);
  const handlePickMapPoint = useCallback(
    (role: 'origin' | 'destination', place: PlaceOption) => {
      if (role === 'origin') {
        setOriginText(place.label);
        setOriginCoords({ lat: place.lat, lon: place.lon });
        const tz = place.timezone || '';
        setOriginTz(tz);
        if (nowRequested && tz) {
          setDepartureLocal(formatDateTimeInputInZone(new Date(), tz));
        }
      } else {
        setDestText(place.label);
        setDestCoords({ lat: place.lat, lon: place.lon });
      }
    },
    [nowRequested]
  );
  const runAnalysisRef = useRef<
    (overrides?: {
      origin?: string;
      originCoords?: { lat: number; lon: number } | null;
      originTz?: string;
      destination?: string;
      destCoords?: { lat: number; lon: number } | null;
      load?: number;
      depIso?: string;
      depLocal?: string;
      spacingOverride?: 10 | 25 | 50;
      preferredRouteId?: string;
    }) => Promise<void>
  >(async () => {});
  runAnalysisRef.current = runAnalysis;

  const syncUrlParams = useCallback(
    (params: {
      origin: string;
      dest: string;
      depUtc: string;
      load: string;
      sp: 10 | 25 | 50;
      routeId?: string;
    }) => {
      if (typeof window === 'undefined' || !params.origin || !params.dest) return;
      const sp = new URLSearchParams({
        origin: params.origin,
        dest: params.dest,
        dep: params.depUtc,
        load: params.load,
        spacing: String(params.sp),
      });
      if (params.routeId) sp.set('route', params.routeId);
      window.history.replaceState(null, '', `?${sp.toString()}`);
    },
    []
  );

  const handleWakeChange = useCallback((waking: boolean) => {
    setBackendWaking(waking);
    if (waking) {
      wasWakingRef.current = true;
      setBackendWakeFailed(false);
      setBackendReadyToast(false);
    } else if (wasWakingRef.current) {
      wasWakingRef.current = false;
      setBackendReadyToast(true);
    }
  }, []);

  useEffect(() => {
    if (!backendWaking) {
      setWakeSeconds(0);
      return;
    }
    const id = window.setInterval(() => {
      setWakeSeconds((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [backendWaking]);

  useEffect(() => {
    if (!backendReadyToast) return;
    const id = window.setTimeout(() => setBackendReadyToast(false), 4000);
    return () => window.clearTimeout(id);
  }, [backendReadyToast]);

  const retryBackendWake = useCallback(() => {
    setBackendWakeFailed(false);
    waitForBackendWakeup(handleWakeChange)
      .then((ok) => {
        if (!ok) setBackendWakeFailed(true);
      })
      .catch(() => setBackendWakeFailed(true));
  }, [handleWakeChange]);

  // Only auto-run on load if a shared trip already lives in the URL query string
  useEffect(() => {
    let active = true;
    const init = urlInit.current;
    if (!init) {
      // Quietly pre-warm backend health check without blocking user input
      waitForBackendWakeup((w) => {
        if (active) handleWakeChange(w);
      })
        .then((ok) => {
          if (active && !ok) setBackendWakeFailed(true);
        })
        .catch(() => {
          if (active) setBackendWakeFailed(true);
        });
      return () => {
        active = false;
      };
    }

    (async () => {
      const awake = await waitForBackendWakeup((w) => {
        if (active) handleWakeChange(w);
      });
      if (!active) return;
      if (!awake) {
        setBackendWakeFailed(true);
        setError('Backend server took too long to wake up. Click "Retry" or "Analyze Routes".');
        return;
      }
      if (requestIdRef.current === 0) {
        const initLoad = init.load ? Number(init.load) : 35000;
        if (!init.load) setLoadWeight(String(initLoad));
        if (!init.dep) {
          const nowLocal = formatDateTimeInputInZone(new Date());
          setDepartureLocal(nowLocal);
          setNowRequested(true);
        }
        runAnalysisRef.current({
          origin: init.origin,
          destination: init.dest,
          load: initLoad,
          depIso: init.dep || new Date().toISOString(),
          spacingOverride: init.spacing,
          preferredRouteId: init.route || undefined,
        });
      }
    })();

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const id = window.setTimeout(() => setWarmMap(true), 2500);
    return () => window.clearTimeout(id);
  }, []);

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
    originTz?: string;
    destination?: string;
    destCoords?: { lat: number; lon: number } | null;
    load?: number;
    depIso?: string;
    depLocal?: string;
    spacingOverride?: 10 | 25 | 50;
    preferredRouteId?: string;
  }) {
    setSubmittedAttempt(true);
    const oText = (overrides?.origin ?? originText).trim();
    const dText = (overrides?.destination ?? destText).trim();
    const wStr = overrides?.load !== undefined ? String(overrides.load) : loadWeight.trim();
    const dLocal = overrides?.depLocal ?? departureLocal.trim();
    const spVal = overrides?.spacingOverride ?? spacing;

    if (!oText || !dText || !wStr || (!overrides?.depIso && !dLocal)) {
      setError('Enter origin, destination, departure time, and load weight to run analysis.');
      return;
    }

    const wVal = Number(wStr);
    if (!Number.isFinite(wVal) || wVal < 0) {
      setError('Enter a valid non-negative load weight in pounds.');
      return;
    }
    if (wVal > 250000) {
      setError('Maximum supported permitted load weight is 250,000 lb.');
      return;
    }

    const reqId = ++requestIdRef.current;
    setError(null);
    setLoading(true);
    try {
      const oCoords =
        overrides?.originCoords !== undefined ? overrides.originCoords : originCoords;
      const dCoords = overrides?.destCoords !== undefined ? overrides.destCoords : destCoords;

      const payload: Parameters<typeof analyzeRoutes>[0] = {
        origin: oText,
        destination: dText,
        origin_lat: oCoords?.lat,
        origin_lon: oCoords?.lon,
        dest_lat: dCoords?.lat,
        dest_lon: dCoords?.lon,
        load_weight_lb: wVal,
        spacing_miles: spVal,
      };

      if (overrides?.depIso) {
        payload.departure_time = overrides.depIso;
      } else if (nowRequested && !overrides?.depLocal) {
        payload.departure_time = new Date().toISOString();
      } else {
        payload.departure_local = dLocal;
      }

      const data = await analyzeRoutes(payload, handleWakeChange);
      if (reqId !== requestIdRef.current) return;

      const resolvedOriginTz = data.origin.timezone || overrides?.originTz || 'America/New_York';
      setOriginTz(resolvedOriginTz);
      setDepartureLocal(formatDateTimeInputInZone(new Date(data.departure_utc), resolvedOriginTz));
      setNowRequested(false);
      setAnalysis(data);

      const chosenId =
        overrides?.preferredRouteId &&
        data.routes.some((r) => r.id === overrides.preferredRouteId)
          ? overrides.preferredRouteId
          : data.recommended_route_id || data.routes[0]?.id || '';
      setSelectedRouteId(chosenId);
      setFocusedCheckpoint(null);
      setAnalysisSeq((s) => s + 1);

      syncUrlParams({
        origin: oText,
        dest: dText,
        depUtc: data.departure_utc,
        load: String(wVal),
        sp: spVal,
        routeId: chosenId,
      });

      if (typeof window !== 'undefined' && window.innerWidth <= 900) {
        setMobileTab('map');
      }
    } catch (err) {
      if (reqId !== requestIdRef.current) return;
      setError(err instanceof Error ? err.message : 'Unable to analyze routes.');
    } finally {
      if (reqId === requestIdRef.current) {
        setLoading(false);
      }
    }
  }

  function handleNowClick() {
    setNowRequested(true);
    setDepartureLocal(formatDateTimeInputInZone(new Date(), originTz || undefined));
    setError(null);
  }

  const handleSelectRoute = useCallback(
    (routeId: string) => {
      setSelectedRouteId(routeId);
      if (analysis) {
        syncUrlParams({
          origin: originText.trim() || analysis.origin.label,
          dest: destText.trim() || analysis.destination.label,
          depUtc: analysis.departure_utc,
          load: String(analysis.load_weight_lb),
          sp: analysis.spacing_miles,
          routeId,
        });
      }
    },
    [analysis, originText, destText, syncUrlParams]
  );

  const handleApplySuggestedDeparture = useCallback(
    (isoUtc: string) => {
      const dt = new Date(isoUtc);
      if (Number.isNaN(dt.getTime())) return;
      const tz = originTz || analysis?.origin.timezone || 'America/New_York';
      setNowRequested(false);
      setDepartureLocal(formatDateTimeInputInZone(dt, tz));
      runAnalysisRef.current({ depIso: isoUtc, preferredRouteId: selectedRouteId });
    },
    [originTz, analysis, selectedRouteId]
  );

  const handleFocusCheckpoint = useCallback(
    (cp: Checkpoint, routeId?: string) => {
      if (routeId) handleSelectRoute(routeId);
      setFocusedCheckpoint({ ...cp });
      setMobileTab('map');
    },
    [handleSelectRoute]
  );

  function handleShareTrip() {
    const depToShare = analysis?.departure_utc || departureLocal.trim();
    const sp = new URLSearchParams();
    if (originText.trim()) sp.set('origin', originText.trim());
    if (destText.trim()) sp.set('dest', destText.trim());
    if (depToShare) sp.set('dep', depToShare);
    if (loadWeight.trim()) sp.set('load', loadWeight.trim());
    sp.set('spacing', String(spacing));
    if (selectedRouteId) sp.set('route', selectedRouteId);

    const qs = sp.toString();
    const url = `${window.location.origin}${window.location.pathname}${qs ? `?${qs}` : ''}`;
    window.history.replaceState(null, '', `${window.location.pathname}${qs ? `?${qs}` : ''}`);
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
    setOriginTz('');
  }

  const parsedLoadNum = Number(loadWeight);
  const overweightWarning =
    loadWeight.trim() !== '' && Number.isFinite(parsedLoadNum) && parsedLoadNum > 80000;
  const originTzAbbr = originTz ? getZoneAbbr(new Date(), originTz) : '';
  const plainVerdict = analysis ? formatPlainRecommendation(analysis) : null;
  const verdictBorderColor = analysis
    ? analysis.all_routes_no_travel
      ? TOKENS.color.noTravel
      : analysis.recommended_has_unknown
      ? TOKENS.color.high
      : TOKENS.color.low
    : TOKENS.color.accent;

  return (
    <main className="app-shell">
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

      <aside className={`sidebar ${mobileTab === 'map' ? 'mobile-hidden' : ''}`} onFocusCapture={() => setWarmMap(true)}>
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
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            runAnalysis();
          }}
        >
          <div className="route-inputs-card">
            <LocationInput
              label="Origin (US)"
              placeholder="City, ST or US address"
              value={originText}
              invalid={submittedAttempt && !originText.trim()}
              onChangeText={(txt) => {
                setOriginText(txt);
                setOriginCoords(null);
                setOriginTz('');
              }}
              onSelectPlace={(pl) => {
                setOriginText(pl.label);
                setOriginCoords({ lat: pl.lat, lon: pl.lon });
                const tz = pl.timezone || '';
                setOriginTz(tz);
                if (nowRequested && tz) {
                  setDepartureLocal(formatDateTimeInputInZone(new Date(), tz));
                }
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
              label="Destination (US)"
              placeholder="City, ST or US address"
              value={destText}
              invalid={submittedAttempt && !destText.trim()}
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
            <div className={`param-field ${submittedAttempt && !departureLocal.trim() ? 'field-invalid' : ''}`}>
              <div className="param-label-row">
                <label htmlFor="depart-input">Depart {originTzAbbr ? `(${originTzAbbr})` : '(Origin TZ)'}</label>
                <button type="button" className="now-chip" onClick={handleNowClick}>
                  Now
                </button>
              </div>
              <div
                className={`depart-compact-wrap ${!departureLocal ? 'is-empty' : ''}`}
                onClick={() => {
                  const el = departPickerRef.current;
                  if (!el) return;
                  if (typeof el.showPicker === 'function') {
                    try {
                      el.showPicker();
                    } catch {
                      el.focus();
                    }
                  } else {
                    el.focus();
                    el.click();
                  }
                }}
              >
                <span className="depart-display-text tabular">
                  {formatCompactDepartDisplay(departureLocal)}
                </span>
                <Calendar size={13} className="depart-cal-icon" aria-hidden="true" />
                <input
                  ref={departPickerRef}
                  id="depart-input"
                  type="datetime-local"
                  value={departureLocal}
                  aria-label="Departure date and time"
                  onChange={(e) => {
                    setNowRequested(false);
                    setDepartureLocal(e.target.value);
                  }}
                />
              </div>
            </div>

            <div className={`param-field ${submittedAttempt && !loadWeight.trim() ? 'field-invalid' : ''}`}>
              <label htmlFor="load-input">Load (lb)</label>
              <input
                id="load-input"
                type="number"
                min={0}
                max={250000}
                step={500}
                placeholder="e.g. 35000"
                value={loadWeight}
                onChange={(e) => setLoadWeight(e.target.value)}
              />
            </div>

            <div className="param-field">
              <label htmlFor="spacing-select">Spacing</label>
              <select
                id="spacing-select"
                value={spacing}
                onChange={(e) => setSpacing(Number(e.target.value) as 10 | 25 | 50)}
              >
                <option value={10}>10 mi</option>
                <option value={25}>25 mi</option>
                <option value={50}>50 mi</option>
              </select>
            </div>
          </div>

          {overweightWarning && (
            <div className="inline-warn-note">
              <AlertTriangle size={14} />
              <span>
                Over 80,000 lb US gross weight threshold (permitted load) — still computing weather &amp; wind rules.
              </span>
            </div>
          )}

          <button type="submit" className="submit-btn" disabled={loading}>
            {loading ? (
              <>
                <Loader2 size={15} className="spin" />{' '}
                {backendWaking ? `Waking Server (${wakeSeconds}s) & Analyzing…` : 'Analyzing Corridor…'}
              </>
            ) : (
              'Analyze Routes'
            )}
          </button>

          <div className="examples-block">
            <div className="examples-chips">
              {PRESETS.map((p) => (
                <button
                  key={p.short}
                  type="button"
                  className="example-chip"
                  onClick={() => {
                    const depStr = formatDateTimeInputInZone(new Date(), p.originTz);
                    setSubmittedAttempt(false);
                    setOriginText(p.origin);
                    setOriginCoords({ lat: p.originLat, lon: p.originLon });
                    setOriginTz(p.originTz);
                    setDestText(p.destination);
                    setDestCoords({ lat: p.destLat, lon: p.destLon });
                    setDepartureLocal(depStr);
                    setNowRequested(true);
                    setLoadWeight(String(p.load));
                    runAnalysis({
                      origin: p.origin,
                      originCoords: { lat: p.originLat, lon: p.originLon },
                      originTz: p.originTz,
                      destination: p.destination,
                      destCoords: { lat: p.destLat, lon: p.destLon },
                      load: p.load,
                      depLocal: depStr,
                    });
                  }}
                >
                  {p.short}
                </button>
              ))}
            </div>
          </div>

          <p className="hos-note">
            ETAs assume nonstop truck driving; HOS breaks are not modeled.
          </p>
        </form>

        {backendWaking && (
          <div className="waking-banner" role="status" aria-live="polite">
            <div className="waking-bar-track" aria-hidden="true">
              <div className="waking-bar-fill" />
            </div>
            <div className="waking-row">
              <Loader2 size={14} className="spin" />
              <div className="waking-copy">
                <strong>
                  Waking routing server ({wakeSeconds}s)…
                </strong>
                <span>Free Render cold start takes ~20–45s. Fill in your trip details now.</span>
              </div>
            </div>
          </div>
        )}

        {!backendWaking && backendReadyToast && (
          <div className="ready-banner" role="status" aria-live="polite">
            <span className="ready-dot" />
            <span>Routing server is awake and ready.</span>
          </div>
        )}

        {!backendWaking && backendWakeFailed && (
          <div className="waking-banner waking-banner-warn" role="status">
            <div className="waking-row">
              <AlertTriangle size={14} />
              <div className="waking-copy">
                <strong>Server still starting up</strong>
                <span>Wait a moment or retry waking the backend.</span>
              </div>
              <button type="button" className="retry-wake-btn" onClick={retryBackendWake}>
                Retry
              </button>
            </div>
          </div>
        )}

        {error && <div className="error-banner">{error}</div>}

        {analysis && (
          <RouteComparison
            analysis={analysis}
            selectedRouteId={selectedRouteId}
            onSelectRoute={handleSelectRoute}
            onFocusCheckpoint={handleFocusCheckpoint}
            onApplyDeparture={handleApplySuggestedDeparture}
          />
        )}

        <footer className="sidebar-footer-attr">
          <a href="https://openfreemap.org" target="_blank" rel="noreferrer">OpenFreeMap</a> ·{' '}
          <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap</a> ·{' '}
          <a href="https://usgs.gov" target="_blank" rel="noreferrer">USGS Imagery</a> ·{' '}
          Valhalla · <a href="https://open-meteo.com" target="_blank" rel="noreferrer">Open-Meteo</a> ·{' '}
          <a href="https://www.weather.gov" target="_blank" rel="noreferrer">NOAA NWS</a> ·{' '}
          <a href="https://mesonet.agron.iastate.edu/ogc/" target="_blank" rel="noreferrer">IEM NEXRAD</a> ·{' '}
          <a href="https://photon.komoot.io" target="_blank" rel="noreferrer">Photon</a>
        </footer>
      </aside>

      <div className={`map-pane ${mobileTab === 'routes' ? 'mobile-hidden' : ''}`}>
        {!analysis && !loading && !error && (
          <div className="empty-map-prompt">
            <strong>Ready to analyze a US truck trip</strong>
            <p>
              Enter or click any point on the US map to pick your origin &amp; destination, or tap any <b>Example</b> trip to compare 3 routes and 48h heat &amp; wind.
            </p>
            {backendWaking && (
              <div className="prompt-server-status waking">
                <Loader2 size={13} className="spin" />
                <span>Warming up server ({wakeSeconds}s) while you fill your trip…</span>
              </div>
            )}
            {!backendWaking && backendReadyToast && (
              <div className="prompt-server-status ready">
                <span className="ready-dot" />
                <span>Server awake &amp; ready</span>
              </div>
            )}
          </div>
        )}

        {analysis && plainVerdict && (
          <div
            className="verdict-card"
            style={{ borderLeftColor: verdictBorderColor }}
          >
            <div className="verdict-head">
              <span className="verdict-dot" style={{ backgroundColor: verdictBorderColor }} />
              <strong>{plainVerdict.headline}</strong>
              {!analysis.all_routes_no_travel && (
                <button
                  type="button"
                  aria-label={verdictCollapsed ? 'Show winning summary' : 'Hide winning summary'}
                  onClick={() => setVerdictCollapsed((v) => !v)}
                >
                  {verdictCollapsed ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
                </button>
              )}
            </div>
            {(!verdictCollapsed || analysis.all_routes_no_travel) && (
              <p className="verdict-detail">{plainVerdict.detail}</p>
            )}
          </div>
        )}

        <ForecastMapStage
          analysis={analysis}
          selectedRouteId={selectedRouteId}
          onSelectRoute={handleSelectRoute}
          focusedCheckpoint={focusedCheckpoint}
          originPoint={originCoords ? { label: originText || 'Origin', ...originCoords } : null}
          destPoint={destCoords ? { label: destText || 'Destination', ...destCoords } : null}
          onPickMapPoint={handlePickMapPoint}
          mobileVisible={mobileTab === 'map' || warmMap}
          resetToken={analysisSeq}
        />
      </div>

      {rulesOpen && (
        <div
          className="modal-backdrop"
          onClick={() => setRulesOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label="Risk and ranking rules"
        >
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <strong>Truck Weather Risk &amp; Ranking Rules</strong>
              <button
                type="button"
                className="icon-ghost-btn"
                onClick={() => setRulesOpen(false)}
                aria-label="Close rules"
              >
                <X size={16} />
              </button>
            </div>
            <table className="rules-table tabular">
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
              <li><b>Missing forecasts:</b> Marked <b>Unknown</b>, never treated as safe.</li>
              <li><b>Ranking order:</b> Fewest No Travel miles → Severe miles → High miles → Lowest distance-weighted average risk → Shortest drive time.</li>
            </ul>
          </div>
        </div>
      )}
    </main>
  );
}

export default App;
