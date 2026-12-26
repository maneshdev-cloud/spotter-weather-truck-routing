import { memo, useCallback, useEffect, useMemo, useRef } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { AnalyzeResponse, Checkpoint } from '../types';
import { RISK_BADGES, RISK_COLORS, formatLocalTime, formatUtcTime } from '../utils';

interface Props {
  analysis: AnalyzeResponse | null;
  selectedRouteId: string | null;
  onSelectRoute: (routeId: string) => void;
  sliderHour: number;
  showHeatmap: boolean;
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
  eta_utc: string;
  reasons: string[];
}): string {
  const color = RISK_COLORS[Number(params.risk_level)] || '#475569';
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
        <span class="popup-badge" style="background:${color}">${escapeHtml(params.risk_label)}</span>
      </div>
      <div class="popup-eta">${escapeHtml(params.eta_local)}<br/><span class="muted">${escapeHtml(params.eta_utc)}</span></div>
      <div class="popup-grid">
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
  const latestStateRef = useRef({
    analysis,
    selectedRouteId,
    sliderHour,
    showHeatmap,
    showRoutes,
    showCheckpoints,
    showRadar,
  });
  latestStateRef.current = {
    analysis,
    selectedRouteId,
    sliderHour,
    showHeatmap,
    showRoutes,
    showCheckpoints,
    showRadar,
  };
  const pendingBoundsFitRef = useRef(false);
  const onSelectRouteRef = useRef(onSelectRoute);
  onSelectRouteRef.current = onSelectRoute;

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
          ? { top: 105, bottom: 90, left: 32, right: 32 }
          : { top: 110, bottom: 115, left: 60, right: 65 },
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
            eta_local: formatLocalTime(cp.eta_utc),
            eta_utc: formatUtcTime(cp.eta_utc),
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
            geometry: {
              type: 'Point',
              coordinates: [data.origin.lon, data.origin.lat],
            },
          },
          {
            type: 'Feature',
            properties: { kind: 'destination', tag: 'B' },
            geometry: {
              type: 'Point',
              coordinates: [data.destination.lon, data.destination.lat],
            },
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
          fitBoundsToAnalysis(map, data, 650);
        }
      }
    },
    [fitBoundsToAnalysis]
  );

  const heatmapGeoJson = useMemo(() => {
    if (!analysis) {
      return { type: 'FeatureCollection' as const, features: [] };
    }
    const byPoint = new Map<
      string,
      { lon: number; lat: number; props: Record<string, number> }
    >();
    for (const frame of analysis.heatmap.hours) {
      const hKey = `h${frame.hour_offset}`;
      for (const cell of frame.cells) {
        const [lat, lon, weight] = cell;
        const key = `${lat},${lon}`;
        let entry = byPoint.get(key);
        if (!entry) {
          entry = { lon, lat, props: {} };
          byPoint.set(key, entry);
        }
        entry.props[hKey] = weight;
      }
    }
    const features: GeoJSON.Feature<GeoJSON.Point>[] = [];
    for (const entry of byPoint.values()) {
      features.push({
        type: 'Feature',
        properties: entry.props,
        geometry: {
          type: 'Point',
          coordinates: [entry.lon, entry.lat],
        },
      });
    }
    return { type: 'FeatureCollection' as const, features };
  }, [analysis]);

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
      maxWidth: '330px',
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

      map.addSource('iem-nexrad-src', {
        type: 'raster',
        tiles: [IEM_NEXRAD_TILES],
        tileSize: 256,
        maxzoom: 12,
      });
      map.addSource('corridor-heatmap-src', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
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
      map.addSource('checkpoints-src', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
      map.addSource('endpoints-src', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });

      map.addLayer({
        id: 'iem-nexrad-layer',
        type: 'raster',
        source: 'iem-nexrad-src',
        layout: { visibility: 'none' },
        paint: { 'raster-opacity': 0.56 },
      });

      map.addLayer({
        id: 'corridor-heatmap-layer',
        type: 'heatmap',
        source: 'corridor-heatmap-src',
        paint: {
          'heatmap-weight': ['coalesce', ['get', 'h0'], 0],
          'heatmap-intensity': ['interpolate', ['linear'], ['zoom'], 3, 1.35, 9, 2.2],
          'heatmap-radius': ['interpolate', ['linear'], ['zoom'], 3, 24, 6, 36, 10, 52],
          'heatmap-opacity': 0.78,
          'heatmap-color': [
            'interpolate',
            ['linear'],
            ['heatmap-density'],
            0, 'rgba(0,0,0,0)',
            0.15, 'rgba(34, 197, 94, 0.45)',
            0.4, 'rgba(234, 179, 8, 0.65)',
            0.65, 'rgba(249, 115, 22, 0.80)',
            0.85, 'rgba(220, 38, 38, 0.90)',
            1.0, 'rgba(127, 29, 29, 0.95)',
          ],
        },
      });

      map.addLayer({
        id: 'alt-routes-layer',
        type: 'line',
        source: 'alt-routes-src',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#64748b',
          'line-width': 3,
          'line-opacity': 0.45,
          'line-dasharray': [2, 1.5],
        },
      });

      map.addLayer({
        id: 'active-route-casing',
        type: 'line',
        source: 'active-route-src',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#0f172a',
          'line-width': 7.5,
          'line-opacity': 0.85,
        },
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
            0, RISK_COLORS[0],
            1, RISK_COLORS[1],
            2, RISK_COLORS[2],
            3, RISK_COLORS[3],
            4, RISK_COLORS[4],
            '#64748b',
          ],
          'line-width': 4.8,
          'line-opacity': 0.96,
        },
      });

      map.addLayer({
        id: 'no-travel-dash-layer',
        type: 'line',
        source: 'active-segments-src',
        filter: ['==', ['get', 'risk_level'], 4],
        paint: {
          'line-color': '#fecaca',
          'line-width': 2.4,
          'line-dasharray': [1.5, 1.5],
        },
      });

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
            0, RISK_COLORS[0],
            1, RISK_COLORS[1],
            2, RISK_COLORS[2],
            3, RISK_COLORS[3],
            4, RISK_COLORS[4],
            '#64748b',
          ],
          'circle-stroke-width': [
            'match',
            ['get', 'risk_level'],
            4, 2.5,
            1.8,
          ],
          'circle-stroke-color': [
            'match',
            ['get', 'risk_level'],
            4, '#fef2f2',
            '#ffffff',
          ],
        },
      });

      map.addLayer({
        id: 'checkpoints-badge-layer',
        type: 'symbol',
        source: 'checkpoints-src',
        filter: ['!=', ['get', 'risk_badge'], ''],
        layout: {
          'text-field': ['get', 'risk_badge'],
          'text-size': 9.5,
          'text-font': ['Noto Sans Bold'],
          'text-allow-overlap': true,
        },
        paint: { 'text-color': '#ffffff' },
      });

      map.addLayer({
        id: 'endpoints-layer',
        type: 'circle',
        source: 'endpoints-src',
        paint: {
          'circle-radius': 10,
          'circle-color': ['match', ['get', 'kind'], 'origin', '#0284c7', '#0f172a'],
          'circle-stroke-width': 2.5,
          'circle-stroke-color': '#ffffff',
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
        paint: { 'text-color': '#ffffff' },
      });

      map.on('click', 'alt-routes-layer', (e) => {
        const rid = e.features?.[0]?.properties?.route_id;
        if (rid) onSelectRouteRef.current(String(rid));
      });
      map.on('mouseenter', 'alt-routes-layer', () => {
        map.getCanvas().style.cursor = 'pointer';
      });
      map.on('mouseleave', 'alt-routes-layer', () => {
        map.getCanvas().style.cursor = '';
      });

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
          eta_utc: String(p.eta_utc || ''),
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

      const cur = latestStateRef.current;
      syncRouteSources(map, cur.analysis, cur.selectedRouteId);
      if (map.getLayer('corridor-heatmap-layer')) {
        map.setPaintProperty('corridor-heatmap-layer', 'heatmap-weight', [
          'coalesce',
          ['get', `h${cur.sliderHour}`],
          0,
        ]);
      }
      const visMap: [string, boolean][] = [
        ['iem-nexrad-layer', cur.showRadar],
        ['corridor-heatmap-layer', cur.showHeatmap],
        ['alt-routes-layer', cur.showRoutes],
        ['active-route-casing', cur.showRoutes],
        ['active-segments-layer', cur.showRoutes],
        ['no-travel-dash-layer', cur.showRoutes],
        ['checkpoints-layer', cur.showCheckpoints],
        ['checkpoints-badge-layer', cur.showCheckpoints],
      ];
      for (const [id, v] of visMap) {
        if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', v ? 'visible' : 'none');
      }
    });

    mapRef.current = map;
    return () => {
      readyRef.current = false;
      ro.disconnect();
      map.remove();
      mapRef.current = null;
    };
  }, [fitBoundsToAnalysis, syncRouteSources]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const pushHeatmap = () => {
      const hmSrc = map.getSource('corridor-heatmap-src') as maplibregl.GeoJSONSource | undefined;
      if (hmSrc) {
        hmSrc.setData(heatmapGeoJson);
      }
    };

    if (readyRef.current) {
      pushHeatmap();
    } else {
      map.once('load', pushHeatmap);
    }
  }, [heatmapGeoJson]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (readyRef.current) {
      syncRouteSources(map, analysis, selectedRouteId);
    }
  }, [analysis, selectedRouteId, syncRouteSources]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !readyRef.current || !map.getLayer('corridor-heatmap-layer')) return;
    map.setPaintProperty('corridor-heatmap-layer', 'heatmap-weight', [
      'coalesce',
      ['get', `h${sliderHour}`],
      0,
    ]);
  }, [sliderHour]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !readyRef.current) return;
    const setVis = (id: string, visible: boolean) => {
      if (map.getLayer(id)) {
        map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none');
      }
    };
    setVis('iem-nexrad-layer', showRadar);
    setVis('corridor-heatmap-layer', showHeatmap);
    setVis('alt-routes-layer', showRoutes);
    setVis('active-route-casing', showRoutes);
    setVis('active-segments-layer', showRoutes);
    setVis('no-travel-dash-layer', showRoutes);
    setVis('checkpoints-layer', showCheckpoints);
    setVis('checkpoints-badge-layer', showCheckpoints);
  }, [showHeatmap, showRoutes, showCheckpoints, showRadar]);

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
      eta_local: formatLocalTime(focusedCheckpoint.eta_utc),
      eta_utc: formatUtcTime(focusedCheckpoint.eta_utc),
      reasons: focusedCheckpoint.reasons,
    });
    popup.setLngLat([focusedCheckpoint.lon, focusedCheckpoint.lat]).setHTML(html).addTo(map);
  }, [focusedCheckpoint]);

  return <div ref={containerRef} className="map-canvas" />;
});
