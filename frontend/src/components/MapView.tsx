import { memo, useEffect, useMemo, useRef } from 'react';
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
  const onSelectRouteRef = useRef(onSelectRoute);
  onSelectRouteRef.current = onSelectRoute;

  const heatmapGeoJson = useMemo(() => {
    if (!analysis) {
      return { type: 'FeatureCollection' as const, features: [] };
    }
    // Pack all 49 hourly weights per static corridor point (<=75 points instead of 3,675 features)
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
      maxWidth: '300px',
    });
    popupRef.current = popup;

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

      // 0. Optional live US NEXRAD Doppler precipitation radar overlay (off by default)
      map.addLayer({
        id: 'iem-nexrad-layer',
        type: 'raster',
        source: 'iem-nexrad-src',
        layout: { visibility: 'none' },
        paint: { 'raster-opacity': 0.58 },
      });

      // 1. WebGL Heatmap layer (zero-worker-roundtrip paint property per hour across <=75 static points)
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

      // 2. Non-selected alternative routes
      map.addLayer({
        id: 'alt-routes-layer',
        type: 'line',
        source: 'alt-routes-src',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#475569',
          'line-width': 3.2,
          'line-opacity': 0.55,
          'line-dasharray': [2, 1.5],
        },
      });

      // 3. Active route crisp casing + colored segments
      map.addLayer({
        id: 'active-route-casing',
        type: 'line',
        source: 'active-route-src',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#0f172a',
          'line-width': 8,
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
          'line-width': 5,
          'line-opacity': 0.96,
        },
      });

      // Distinct hazard hatch stripe on No Travel segments so they never blend with Severe
      map.addLayer({
        id: 'no-travel-dash-layer',
        type: 'line',
        source: 'active-segments-src',
        filter: ['==', ['get', 'risk_level'], 4],
        paint: {
          'line-color': '#fecaca',
          'line-width': 2.5,
          'line-dasharray': [1.5, 1.5],
        },
      });

      // 4. Checkpoint markers + colorblind-safe symbol badges (M, H, S, !, ?)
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

      // 5. Origin & Destination pins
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

      // Click alternative route to select it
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

      // Checkpoint interactive popup
      map.on('click', 'checkpoints-layer', (e) => {
        const feat = e.features?.[0];
        if (!feat || feat.geometry.type !== 'Point') return;
        const p = feat.properties || {};
        const coords = feat.geometry.coordinates as [number, number];
        const reasons = String(p.reasons || '').split(' || ').filter(Boolean);
        const color = RISK_COLORS[Number(p.risk_level)] || '#475569';
        const fmt = (v: unknown, unit: string) =>
          v === null || v === undefined || v === '' || v === 'null' ? 'Unknown' : `${v} ${unit}`;
        const tempPart =
          p.temp_f !== null && p.temp_f !== undefined && p.temp_f !== '' && p.temp_f !== 'null'
            ? `<span>Temp: <b>${p.temp_f}°F</b></span>`
            : `<span>Segment: <b>${p.segment_miles} mi</b></span>`;
        const gustPart =
          p.wind_gust_mph !== null && p.wind_gust_mph !== undefined && p.wind_gust_mph !== '' && p.wind_gust_mph !== 'null'
            ? ` (gust ${p.wind_gust_mph})`
            : '';
        const html = `
          <div class="map-popup">
            <div class="popup-head">
              <strong>Mile ${p.mile_marker}</strong>
              <span class="popup-badge" style="background:${color}">${p.risk_label}</span>
            </div>
            <div class="popup-eta">ETA: ${p.eta_local}<br/><span class="muted">(${p.eta_utc})</span></div>
            <div class="popup-grid">
              <span>Wind: <b>${fmt(p.wind_mph, 'mph')}</b>${gustPart}</span>
              <span>Rain: <b>${fmt(p.rain_in_hr, 'in/hr')}</b></span>
              <span>Snow: <b>${fmt(p.snow_in_hr, 'in/hr')}</b></span>
              ${tempPart}
            </div>
            <div class="popup-reasons">${reasons.map((r) => `<div>• ${r}</div>`).join('')}</div>
          </div>
        `;
        popup.setLngLat(coords).setHTML(html).addTo(map);
      });
      map.on('mouseenter', 'checkpoints-layer', () => {
        map.getCanvas().style.cursor = 'pointer';
      });
      map.on('mouseleave', 'checkpoints-layer', () => {
        map.getCanvas().style.cursor = '';
      });
    });

    mapRef.current = map;

    // Ensure MapLibre resizes cleanly when switching mobile tabs
    const ro = new ResizeObserver(() => {
      if (containerRef.current && containerRef.current.clientWidth > 0) {
        map.resize();
      }
    });
    ro.observe(containerRef.current);

    return () => {
      ro.disconnect();
      readyRef.current = false;
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Sync heatmap data when analysis updates
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !readyRef.current) return;
    const hmSrc = map.getSource('corridor-heatmap-src') as maplibregl.GeoJSONSource | undefined;
    hmSrc?.setData(heatmapGeoJson);
  }, [heatmapGeoJson]);

  // Sync routes, segments, checkpoints, endpoints, and fit map bounds
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !readyRef.current) return;

    const altSrc = map.getSource('alt-routes-src') as maplibregl.GeoJSONSource | undefined;
    const actSrc = map.getSource('active-route-src') as maplibregl.GeoJSONSource | undefined;
    const segSrc = map.getSource('active-segments-src') as maplibregl.GeoJSONSource | undefined;
    const cpSrc = map.getSource('checkpoints-src') as maplibregl.GeoJSONSource | undefined;
    const epSrc = map.getSource('endpoints-src') as maplibregl.GeoJSONSource | undefined;

    if (!analysis || analysis.routes.length === 0) {
      const empty = { type: 'FeatureCollection' as const, features: [] };
      altSrc?.setData(empty);
      actSrc?.setData(empty);
      segSrc?.setData(empty);
      cpSrc?.setData(empty);
      epSrc?.setData(empty);
      return;
    }

    const active =
      analysis.routes.find((r) => r.id === selectedRouteId) || analysis.routes[0];
    const others = analysis.routes.filter((r) => r.id !== active.id);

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
            coordinates: [analysis.origin.lon, analysis.origin.lat],
          },
        },
        {
          type: 'Feature',
          properties: { kind: 'destination', tag: 'B' },
          geometry: {
            type: 'Point',
            coordinates: [analysis.destination.lon, analysis.destination.lat],
          },
        },
      ],
    });

    // Fit map bounds once across all 3 routes
    const bounds = new maplibregl.LngLatBounds();
    for (const r of analysis.routes) {
      for (const coord of r.geometry.coordinates) {
        bounds.extend(coord);
      }
    }
    if (!bounds.isEmpty()) {
      map.fitBounds(bounds, { padding: { top: 110, bottom: 165, left: 65, right: 75 }, duration: 700 });
    }
  }, [analysis, selectedRouteId]);

  // GPU paint-property update for 0-48h slider (zero GeoJSON re-tiling, zero network calls)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !readyRef.current || !map.getLayer('corridor-heatmap-layer')) return;
    map.setPaintProperty('corridor-heatmap-layer', 'heatmap-weight', [
      'coalesce',
      ['get', `h${sliderHour}`],
      0,
    ]);
  }, [sliderHour]);

  // Toggle visibility layers cleanly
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

  // Center on checkpoint clicked from sidebar table
  useEffect(() => {
    const map = mapRef.current;
    const popup = popupRef.current;
    if (!map || !popup || !focusedCheckpoint || !readyRef.current) return;
    map.flyTo({ center: [focusedCheckpoint.lon, focusedCheckpoint.lat], zoom: Math.max(map.getZoom(), 7.5), duration: 500 });
    const color = RISK_COLORS[focusedCheckpoint.risk_level ?? -1] || '#475569';
    const fmtFocused = (v: number | null, unit: string) =>
      v === null || v === undefined ? 'Unknown' : `${v} ${unit}`;
    popup
      .setLngLat([focusedCheckpoint.lon, focusedCheckpoint.lat])
      .setHTML(`
        <div class="map-popup">
          <div class="popup-head">
            <strong>Mile ${focusedCheckpoint.mile_marker}</strong>
            <span class="popup-badge" style="background:${color}">${focusedCheckpoint.risk_label}</span>
          </div>
          <div class="popup-eta">ETA: ${formatLocalTime(focusedCheckpoint.eta_utc)}<br/><span class="muted">(${formatUtcTime(focusedCheckpoint.eta_utc)})</span></div>
          <div class="popup-grid">
            <span>Wind: <b>${fmtFocused(focusedCheckpoint.wind_mph, 'mph')}</b></span>
            <span>Rain: <b>${fmtFocused(focusedCheckpoint.rain_in_hr, 'in/hr')}</b></span>
            <span>Snow: <b>${fmtFocused(focusedCheckpoint.snow_in_hr, 'in/hr')}</b></span>
            <span>Segment: <b>${focusedCheckpoint.segment_miles} mi</b></span>
          </div>
          <div class="popup-reasons">${focusedCheckpoint.reasons.map((r) => `<div>• ${r}</div>`).join('')}</div>
        </div>
      `)
      .addTo(map);
  }, [focusedCheckpoint]);

  return <div ref={containerRef} className="map-canvas" />;
});
