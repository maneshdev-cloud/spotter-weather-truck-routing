import { memo, useCallback, useEffect, useMemo, useRef } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { TOKENS } from '../tokens';
import type { AnalyzeResponse, Checkpoint } from '../types';
import { RISK_BADGES, RISK_COLORS, formatZoneTime } from '../utils';

interface Props {
  analysis: AnalyzeResponse | null;
  selectedRouteId: string | null;
  onSelectRoute: (routeId: string) => void;
  sliderHour: number;
  showHeatmap: boolean;
  showWindArrows: boolean;
  showRoutes: boolean;
  showCheckpoints: boolean;
  showRadar: boolean;
  focusedCheckpoint: Checkpoint | null;
}

const OPENFREEMAP_STYLE = 'https://tiles.openfreemap.org/styles/positron';
const IEM_NEXRAD_TILES =
  'https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/nexrad-n0q-900913/{z}/{x}/{y}.png';

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function isPresent(v: unknown): boolean {
  return v !== null && v !== undefined && v !== '' && v !== 'null' && v !== 'undefined';
}

function createWindArrowCanvas(): HTMLCanvasElement {
  const size = 28;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) return c;
  // Crisp downward/upward arrow pointing North (0 deg) so rotating by (wind_dir + 180) % 360 points downwind
  ctx.clearRect(0, 0, size, size);
  ctx.strokeStyle = '#FFFFFF';
  ctx.lineWidth = 4;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(14, 23);
  ctx.lineTo(14, 6);
  ctx.moveTo(8, 12);
  ctx.lineTo(14, 5);
  ctx.lineTo(20, 12);
  ctx.stroke();

  ctx.strokeStyle = '#0F172A';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(14, 23);
  ctx.lineTo(14, 6);
  ctx.moveTo(8, 12);
  ctx.lineTo(14, 5);
  ctx.lineTo(20, 12);
  ctx.stroke();
  return c;
}

function buildCheckpointPopupHtml(params: {
  mile_marker: unknown;
  segment_miles: unknown;
  risk_level: unknown;
  risk_label: unknown;
  wind_mph: unknown;
  wind_gust_mph: unknown;
  temp_f: unknown;
  rain_in_hr: unknown;
  snow_in_hr: unknown;
  eta_local: string;
  reasons: string[];
}): string {
  const lvl = Number(params.risk_level);
  const color = RISK_COLORS[lvl] || TOKENS.color.unknown;
  const label = escapeHtml(params.risk_label);
  const statusEl =
    lvl === 4
      ? `<span class="popup-badge-filled popup-notravel">${label}</span>`
      : lvl === 3
      ? `<span class="popup-badge-filled" style="background:${TOKENS.color.severe}">${label}</span>`
      : `<span class="popup-risk-dot"><i style="background:${color}"></i>${label}</span>`;

  const fmt = (v: unknown, unit: string) => (isPresent(v) ? `${escapeHtml(v)} ${unit}` : 'Unknown');
  const gustPart = isPresent(params.wind_gust_mph)
    ? ` <span class="muted">(g${escapeHtml(params.wind_gust_mph)})</span>`
    : '';
  const fourthCell = isPresent(params.temp_f)
    ? `<span>Temp: <b>${escapeHtml(params.temp_f)}°F</b></span>`
    : `<span>Segment: <b>${escapeHtml(params.segment_miles)} mi</b></span>`;

  return `
    <div class="map-popup">
      <div class="popup-head">
        <strong>Mile ${escapeHtml(params.mile_marker)}</strong>
        ${statusEl}
      </div>
      <div class="popup-eta tabular">${escapeHtml(params.eta_local)}</div>
      <div class="popup-grid tabular">
        <span>Wind: <b>${fmt(params.wind_mph, 'mph')}</b>${gustPart}</span>
        <span>Rain: <b>${fmt(params.rain_in_hr, 'in/hr')}</b></span>
        <span>Snow: <b>${fmt(params.snow_in_hr, 'in/hr')}</b></span>
        ${fourthCell}
      </div>
      <div class="popup-reasons">${params.reasons.map((r) => `<div>• ${escapeHtml(r)}</div>`).join('')}</div>
    </div>
  `;
}

export const MapView = memo(function MapView({
  analysis,
  selectedRouteId,
  onSelectRoute,
  sliderHour,
  showHeatmap,
  showWindArrows,
  showRoutes,
  showCheckpoints,
  showRadar,
  focusedCheckpoint,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const readyRef = useRef(false);
  const popupRef = useRef<maplibregl.Popup | null>(null);
  const fittedAnalysisRef = useRef<AnalyzeResponse | null>(null);
  const pendingBoundsFitRef = useRef(false);
  const latestGeoRef = useRef<{
    band: GeoJSON.FeatureCollection<GeoJSON.LineString>;
    arrows: GeoJSON.FeatureCollection<GeoJSON.Point>;
  }>({
    band: { type: 'FeatureCollection', features: [] },
    arrows: { type: 'FeatureCollection', features: [] },
  });

  const latestStateRef = useRef({
    analysis,
    selectedRouteId,
    sliderHour,
    showHeatmap,
    showWindArrows,
    showRoutes,
    showCheckpoints,
    showRadar,
  });
  latestStateRef.current = {
    analysis,
    selectedRouteId,
    sliderHour,
    showHeatmap,
    showWindArrows,
    showRoutes,
    showCheckpoints,
    showRadar,
  };

  const onSelectRouteRef = useRef(onSelectRoute);
  onSelectRouteRef.current = onSelectRoute;

  // Precompute continuous corridor band GeoJSON + downwind arrow GeoJSON once per analysis
  const { bandGeoJson, windArrowGeoJson } = useMemo(() => {
    if (!analysis || analysis.heatmap.hours.length === 0) {
      return {
        bandGeoJson: { type: 'FeatureCollection' as const, features: [] },
        windArrowGeoJson: { type: 'FeatureCollection' as const, features: [] },
      };
    }

    const ptIndexMap = new Map<string, number>();
    const points: { lat: number; lon: number; riskProps: Record<string, number>; arrowProps: Record<string, number> }[] = [];

    for (const frame of analysis.heatmap.hours) {
      const rKey = `r${frame.hour_offset}`;
      const dKey = `d${frame.hour_offset}`;
      const wKey = `w${frame.hour_offset}`;
      for (const cell of frame.cells) {
        const [lat, lon, , rLvl, wMph, , , wDir] = cell;
        const key = `${lat},${lon}`;
        let pIdx = ptIndexMap.get(key);
        if (pIdx === undefined) {
          pIdx = points.length;
          ptIndexMap.set(key, pIdx);
          points.push({ lat, lon, riskProps: {}, arrowProps: {} });
        }
        points[pIdx].riskProps[rKey] = rLvl;
        points[pIdx].arrowProps[wKey] = wMph;
        if (wDir !== null && wDir !== undefined && Number.isFinite(wDir)) {
          points[pIdx].arrowProps[dKey] = (Math.round(wDir) + 180) % 360;
        }
      }
    }

    const bandFeatures: GeoJSON.Feature<GeoJSON.LineString>[] = [];
    if (points.length > 0) {
      const nearestIdx = (lon: number, lat: number): number => {
        let best = 0;
        let bestD2 = Infinity;
        for (let i = 0; i < points.length; i++) {
          const dLat = lat - points[i].lat;
          const dLon = lon - points[i].lon;
          const d2 = dLat * dLat + dLon * dLon;
          if (d2 < bestD2) {
            bestD2 = d2;
            best = i;
          }
        }
        return best;
      };

      for (const rt of analysis.routes) {
        const coords = rt.geometry.coordinates;
        if (coords.length < 2) continue;
        let curCell = nearestIdx(coords[0][0], coords[0][1]);
        let segCoords: [number, number][] = [coords[0]];
        for (let i = 1; i < coords.length; i++) {
          const cIdx = nearestIdx(coords[i][0], coords[i][1]);
          segCoords.push(coords[i]);
          if (cIdx !== curCell) {
            bandFeatures.push({
              type: 'Feature',
              properties: points[curCell].riskProps,
              geometry: { type: 'LineString', coordinates: segCoords },
            });
            curCell = cIdx;
            segCoords = [coords[i]];
          }
        }
        if (segCoords.length >= 2) {
          bandFeatures.push({
            type: 'Feature',
            properties: points[curCell].riskProps,
            geometry: { type: 'LineString', coordinates: segCoords },
          });
        }
      }
    }

    // Thin points spatially so wind direction arrows stay readable (~28-35 km minimum spacing)
    const arrowFeatures: GeoJSON.Feature<GeoJSON.Point>[] = [];
    const placed: { lat: number; lon: number }[] = [];
    for (const pt of points) {
      const tooClose = placed.some(
        (q) => (pt.lat - q.lat) ** 2 + (pt.lon - q.lon) ** 2 < 0.14
      );
      if (tooClose) continue;
      placed.push({ lat: pt.lat, lon: pt.lon });
      arrowFeatures.push({
        type: 'Feature',
        properties: pt.arrowProps,
        geometry: { type: 'Point', coordinates: [pt.lon, pt.lat] },
      });
    }

    return {
      bandGeoJson: { type: 'FeatureCollection' as const, features: bandFeatures },
      windArrowGeoJson: { type: 'FeatureCollection' as const, features: arrowFeatures },
    };
  }, [analysis]);
  latestGeoRef.current = { band: bandGeoJson, arrows: windArrowGeoJson };

  const fitBoundsToAnalysis = useCallback((map: maplibregl.Map, data: AnalyzeResponse, duration: number) => {
    const bounds = new maplibregl.LngLatBounds();
    for (const r of data.routes) {
      for (const coord of r.geometry.coordinates) {
        bounds.extend(coord);
      }
    }
    if (!bounds.isEmpty()) {
      const mobile = (containerRef.current?.clientWidth ?? 900) < 500;
      map.fitBounds(bounds, {
        padding: mobile
          ? { top: 108, bottom: 90, left: 32, right: 32 }
          : { top: 108, bottom: 108, left: 56, right: 60 },
        duration,
      });
    }
  }, []);

  const syncRouteSources = useCallback(
    (map: maplibregl.Map, data: AnalyzeResponse | null, routeId: string | null) => {
      if (!readyRef.current) return;
      popupRef.current?.remove();

      const altSrc = map.getSource('alt-routes-src') as maplibregl.GeoJSONSource | undefined;
      const actSrc = map.getSource('active-route-src') as maplibregl.GeoJSONSource | undefined;
      const segSrc = map.getSource('active-segments-src') as maplibregl.GeoJSONSource | undefined;
      const cpSrc = map.getSource('checkpoints-src') as maplibregl.GeoJSONSource | undefined;
      const epSrc = map.getSource('endpoints-src') as maplibregl.GeoJSONSource | undefined;

      if (!data || data.routes.length === 0) {
        const empty = { type: 'FeatureCollection' as const, features: [] };
        altSrc?.setData(empty);
        actSrc?.setData(empty);
        segSrc?.setData(empty);
        cpSrc?.setData(empty);
        epSrc?.setData(empty);
        fittedAnalysisRef.current = null;
        return;
      }

      const active = data.routes.find((r) => r.id === routeId) || data.routes[0];
      const others = data.routes.filter((r) => r.id !== active.id);

      altSrc?.setData({
        type: 'FeatureCollection',
        features: others.map((r) => ({
          type: 'Feature',
          properties: { route_id: r.id, name: r.name },
          geometry: r.geometry,
        })),
      });

      actSrc?.setData({
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: { route_id: active.id },
            geometry: active.geometry,
          },
        ],
      });

      segSrc?.setData({
        type: 'FeatureCollection',
        features: active.risk_segments,
      });

      const originTz = data.origin.timezone;
      cpSrc?.setData({
        type: 'FeatureCollection',
        features: active.checkpoints.map((cp) => ({
          type: 'Feature',
          properties: {
            index: cp.index,
            mile_marker: cp.mile_marker,
            segment_miles: cp.segment_miles,
            risk_level: cp.risk_level ?? -1,
            risk_badge: RISK_BADGES[cp.risk_level ?? -1] || '',
            risk_label: cp.risk_label,
            wind_mph: cp.wind_mph,
            wind_gust_mph: cp.wind_gust_mph,
            temp_f: cp.temp_f,
            rain_in_hr: cp.rain_in_hr,
            snow_in_hr: cp.snow_in_hr,
            eta_local: formatZoneTime(cp.eta_utc, cp.timezone || originTz),
            reasons: cp.reasons.join(' || '),
          },
          geometry: {
            type: 'Point',
            coordinates: [cp.lon, cp.lat],
          },
        })),
      });

      epSrc?.setData({
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: { kind: 'origin', tag: 'A' },
            geometry: { type: 'Point', coordinates: [data.origin.lon, data.origin.lat] },
          },
          {
            type: 'Feature',
            properties: { kind: 'destination', tag: 'B' },
            geometry: { type: 'Point', coordinates: [data.destination.lon, data.destination.lat] },
          },
        ],
      });

      if (fittedAnalysisRef.current !== data) {
        fittedAnalysisRef.current = data;
        const el = containerRef.current;
        if (!el || el.clientWidth === 0 || el.clientHeight === 0) {
          pendingBoundsFitRef.current = true;
        } else {
          pendingBoundsFitRef.current = false;
          fitBoundsToAnalysis(map, data, 550);
        }
      }
    },
    [fitBoundsToAnalysis]
  );

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: OPENFREEMAP_STYLE,
      center: [-98.5, 39.5],
      zoom: 3.7,
      attributionControl: false,
    });

    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');

    const popup = new maplibregl.Popup({
      closeButton: true,
      closeOnClick: false,
      maxWidth: '320px',
      offset: 20,
    });
    popupRef.current = popup;

    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect || rect.width === 0 || rect.height === 0) return;
      map.resize();
      if (readyRef.current && latestStateRef.current.analysis) {
        if (pendingBoundsFitRef.current || fittedAnalysisRef.current !== latestStateRef.current.analysis) {
          syncRouteSources(map, latestStateRef.current.analysis, latestStateRef.current.selectedRouteId);
          pendingBoundsFitRef.current = false;
          fitBoundsToAnalysis(map, latestStateRef.current.analysis, 0);
        }
      }
    });
    ro.observe(containerRef.current);

    map.on('load', () => {
      readyRef.current = true;

      if (!map.hasImage('wind-arrow')) {
        const canvas = createWindArrowCanvas();
        const imgCtx = canvas.getContext('2d');
        if (imgCtx) {
          map.addImage('wind-arrow', imgCtx.getImageData(0, 0, canvas.width, canvas.height));
        }
      }

      map.addSource('corridor-band-src', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
      map.addSource('iem-nexrad-src', {
        type: 'raster',
        tiles: [IEM_NEXRAD_TILES],
        tileSize: 256,
        maxzoom: 12,
      });
      map.addSource('alt-routes-src', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
      map.addSource('active-route-src', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
      map.addSource('active-segments-src', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
      map.addSource('wind-arrows-src', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
      map.addSource('checkpoints-src', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
      map.addSource('endpoints-src', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });

      // 1. Wide soft corridor heatmap band colored by discrete risk palette at slider hour
      map.addLayer({
        id: 'corridor-band-layer',
        type: 'line',
        source: 'corridor-band-src',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': [
            'match',
            ['get', 'r0'],
            0, TOKENS.color.low,
            1, TOKENS.color.moderate,
            2, TOKENS.color.high,
            3, TOKENS.color.severe,
            4, TOKENS.color.noTravel,
            TOKENS.color.unknown,
          ],
          'line-width': ['interpolate', ['linear'], ['zoom'], 3, 22, 6, 30, 10, 42],
          'line-blur': 12,
          'line-opacity': 0.34,
        },
      });

      // 2. Live US Radar (+0h only)
      map.addLayer({
        id: 'iem-nexrad-layer',
        type: 'raster',
        source: 'iem-nexrad-src',
        layout: { visibility: 'none' },
        paint: { 'raster-opacity': 0.55 },
      });

      // 3. Alternative routes: invisible 14px click hit area + visible 3.2px slate line
      map.addLayer({
        id: 'alt-routes-hit-layer',
        type: 'line',
        source: 'alt-routes-src',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#000000', 'line-width': 14, 'line-opacity': 0 },
      });
      map.addLayer({
        id: 'alt-routes-layer',
        type: 'line',
        source: 'alt-routes-src',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#475569',
          'line-width': 3.2,
          'line-opacity': 0.78,
        },
      });

      // 4. Selected route: thin outer slate hairline + thick pure WHITE casing + colored segments
      map.addLayer({
        id: 'active-route-outer',
        type: 'line',
        source: 'active-route-src',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#CBD5E1', 'line-width': 11.5 },
      });
      map.addLayer({
        id: 'active-route-casing',
        type: 'line',
        source: 'active-route-src',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#FFFFFF', 'line-width': 9.5 },
      });
      map.addLayer({
        id: 'active-segments-layer',
        type: 'line',
        source: 'active-segments-src',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': [
            'match',
            ['get', 'risk_level'],
            0, TOKENS.color.low,
            1, TOKENS.color.moderate,
            2, TOKENS.color.high,
            3, TOKENS.color.severe,
            4, TOKENS.color.noTravel,
            TOKENS.color.unknown,
          ],
          'line-width': 5.2,
          'line-opacity': 1,
        },
      });

      // Hatched white dash stripe on No Travel segments
      map.addLayer({
        id: 'no-travel-dash-layer',
        type: 'line',
        source: 'active-segments-src',
        filter: ['==', ['get', 'risk_level'], 4],
        paint: {
          'line-color': '#FFFFFF',
          'line-width': 2.2,
          'line-dasharray': [1.5, 1.5],
        },
      });

      // 5. Data-driven downwind arrows (rotated direction + 180)
      map.addLayer({
        id: 'wind-arrows-layer',
        type: 'symbol',
        source: 'wind-arrows-src',
        filter: ['has', 'd0'],
        layout: {
          'icon-image': 'wind-arrow',
          'icon-rotate': ['coalesce', ['get', 'd0'], 0],
          'icon-rotation-alignment': 'map',
          'icon-allow-overlap': true,
          'icon-size': [
            'interpolate',
            ['linear'],
            ['coalesce', ['get', 'w0'], 0],
            0, 0.52,
            25, 0.72,
            45, 0.92,
          ],
        },
      });

      // 6. Checkpoints + badges
      map.addLayer({
        id: 'checkpoints-layer',
        type: 'circle',
        source: 'checkpoints-src',
        paint: {
          'circle-radius': [
            'match',
            ['get', 'risk_level'],
            4, 9,
            3, 7.5,
            2, 7,
            1, 6.5,
            -1, 7,
            5,
          ],
          'circle-color': [
            'match',
            ['get', 'risk_level'],
            0, TOKENS.color.low,
            1, TOKENS.color.moderate,
            2, TOKENS.color.high,
            3, TOKENS.color.severe,
            4, TOKENS.color.noTravel,
            TOKENS.color.unknown,
          ],
          'circle-stroke-width': 2,
          'circle-stroke-color': '#FFFFFF',
        },
      });
      map.addLayer({
        id: 'checkpoints-badge-layer',
        type: 'symbol',
        source: 'checkpoints-src',
        filter: ['!=', ['get', 'risk_badge'], ''],
        layout: {
          'text-field': ['get', 'risk_badge'],
          'text-size': 10,
          'text-font': ['Noto Sans Bold'],
          'text-allow-overlap': true,
        },
        paint: { 'text-color': '#FFFFFF' },
      });

      // 7. Origin / Destination pins
      map.addLayer({
        id: 'endpoints-layer',
        type: 'circle',
        source: 'endpoints-src',
        paint: {
          'circle-radius': 10,
          'circle-color': ['match', ['get', 'kind'], 'origin', TOKENS.color.accent, TOKENS.color.ink],
          'circle-stroke-width': 2.5,
          'circle-stroke-color': '#FFFFFF',
        },
      });
      map.addLayer({
        id: 'endpoints-label-layer',
        type: 'symbol',
        source: 'endpoints-src',
        layout: {
          'text-field': ['get', 'tag'],
          'text-size': 11,
          'text-font': ['Noto Sans Bold'],
          'text-allow-overlap': true,
        },
        paint: { 'text-color': '#FFFFFF' },
      });

      // Click either visible alt route or wide transparent hit layer
      for (const layerId of ['alt-routes-layer', 'alt-routes-hit-layer']) {
        map.on('click', layerId, (e) => {
          const rid = e.features?.[0]?.properties?.route_id;
          if (rid) onSelectRouteRef.current(String(rid));
        });
        map.on('mouseenter', layerId, () => {
          map.getCanvas().style.cursor = 'pointer';
        });
        map.on('mouseleave', layerId, () => {
          map.getCanvas().style.cursor = '';
        });
      }

      map.on('click', 'checkpoints-layer', (e) => {
        const feat = e.features?.[0];
        if (!feat || feat.geometry.type !== 'Point') return;
        const p = feat.properties || {};
        const coords = feat.geometry.coordinates as [number, number];
        const html = buildCheckpointPopupHtml({
          mile_marker: p.mile_marker,
          segment_miles: p.segment_miles,
          risk_level: p.risk_level,
          risk_label: p.risk_label,
          wind_mph: p.wind_mph,
          wind_gust_mph: p.wind_gust_mph,
          temp_f: p.temp_f,
          rain_in_hr: p.rain_in_hr,
          snow_in_hr: p.snow_in_hr,
          eta_local: String(p.eta_local || ''),
          reasons: String(p.reasons || '').split(' || ').filter(Boolean),
        });
        popup.setLngLat(coords).setHTML(html).addTo(map);
      });
      map.on('mouseenter', 'checkpoints-layer', () => {
        map.getCanvas().style.cursor = 'pointer';
      });
      map.on('mouseleave', 'checkpoints-layer', () => {
        map.getCanvas().style.cursor = '';
      });

      // Apply initial state when MapLibre finishes mounting late (e.g. mobile hidden tab)
      const cur = latestStateRef.current;
      syncRouteSources(map, cur.analysis, cur.selectedRouteId);
      const bandSrc = map.getSource('corridor-band-src') as maplibregl.GeoJSONSource | undefined;
      bandSrc?.setData(latestGeoRef.current.band);
      const arrSrc = map.getSource('wind-arrows-src') as maplibregl.GeoJSONSource | undefined;
      arrSrc?.setData(latestGeoRef.current.arrows);
    });

    mapRef.current = map;
    return () => {
      readyRef.current = false;
      ro.disconnect();
      map.remove();
      mapRef.current = null;
    };
  }, [fitBoundsToAnalysis, syncRouteSources]); // bandGeoJson/windArrowGeoJson pushed via dedicated effect below

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const pushBandAndArrows = () => {
      const bandSrc = map.getSource('corridor-band-src') as maplibregl.GeoJSONSource | undefined;
      bandSrc?.setData(bandGeoJson);
      const arrSrc = map.getSource('wind-arrows-src') as maplibregl.GeoJSONSource | undefined;
      arrSrc?.setData(windArrowGeoJson);
    };
    if (readyRef.current) {
      pushBandAndArrows();
    } else {
      map.once('load', pushBandAndArrows);
    }
  }, [bandGeoJson, windArrowGeoJson]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (readyRef.current) {
      syncRouteSources(map, analysis, selectedRouteId);
    }
  }, [analysis, selectedRouteId, syncRouteSources]);

  // GPU-only paint/layout update on 0-48h slider scrub (zero GeoJSON re-parse, zero network calls)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !readyRef.current) return;
    if (map.getLayer('corridor-band-layer')) {
      map.setPaintProperty('corridor-band-layer', 'line-color', [
        'match',
        ['get', `r${sliderHour}`],
        0, TOKENS.color.low,
        1, TOKENS.color.moderate,
        2, TOKENS.color.high,
        3, TOKENS.color.severe,
        4, TOKENS.color.noTravel,
        TOKENS.color.unknown,
      ]);
    }
    if (map.getLayer('wind-arrows-layer')) {
      map.setFilter('wind-arrows-layer', ['has', `d${sliderHour}`]);
      map.setLayoutProperty('wind-arrows-layer', 'icon-rotate', [
        'coalesce',
        ['get', `d${sliderHour}`],
        0,
      ]);
      map.setLayoutProperty('wind-arrows-layer', 'icon-size', [
        'interpolate',
        ['linear'],
        ['coalesce', ['get', `w${sliderHour}`], 0],
        0, 0.52,
        25, 0.72,
        45, 0.92,
      ]);
    }
  }, [sliderHour]);

  // Layer visibility toggles (Radar strictly at +0h only)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !readyRef.current) return;
    const setVis = (id: string, visible: boolean) => {
      if (map.getLayer(id)) {
        map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none');
      }
    };
    setVis('iem-nexrad-layer', showRadar && sliderHour === 0);
    setVis('corridor-band-layer', showHeatmap);
    setVis('wind-arrows-layer', showWindArrows);
    setVis('alt-routes-hit-layer', showRoutes);
    setVis('alt-routes-layer', showRoutes);
    setVis('active-route-outer', showRoutes);
    setVis('active-route-casing', showRoutes);
    setVis('active-segments-layer', showRoutes);
    setVis('no-travel-dash-layer', showRoutes);
    setVis('checkpoints-layer', showCheckpoints);
    setVis('checkpoints-badge-layer', showCheckpoints);
  }, [showHeatmap, showWindArrows, showRoutes, showCheckpoints, showRadar, sliderHour]);

  useEffect(() => {
    const map = mapRef.current;
    const popup = popupRef.current;
    if (!map || !popup || !focusedCheckpoint || !readyRef.current) return;
    map.flyTo({
      center: [focusedCheckpoint.lon, focusedCheckpoint.lat],
      zoom: Math.max(map.getZoom(), 7.5),
      duration: 450,
    });
    const html = buildCheckpointPopupHtml({
      mile_marker: focusedCheckpoint.mile_marker,
      segment_miles: focusedCheckpoint.segment_miles,
      risk_level: focusedCheckpoint.risk_level,
      risk_label: focusedCheckpoint.risk_label,
      wind_mph: focusedCheckpoint.wind_mph,
      wind_gust_mph: focusedCheckpoint.wind_gust_mph,
      temp_f: focusedCheckpoint.temp_f,
      rain_in_hr: focusedCheckpoint.rain_in_hr,
      snow_in_hr: focusedCheckpoint.snow_in_hr,
      eta_local: formatZoneTime(
        focusedCheckpoint.eta_utc,
        focusedCheckpoint.timezone || analysis?.origin.timezone
      ),
      reasons: focusedCheckpoint.reasons,
    });
    popup.setLngLat([focusedCheckpoint.lon, focusedCheckpoint.lat]).setHTML(html).addTo(map);
  }, [focusedCheckpoint, analysis]);

  return <div ref={containerRef} className="map-canvas" />;
});
