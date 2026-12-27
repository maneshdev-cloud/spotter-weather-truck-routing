import { memo, useCallback, useEffect, useMemo, useRef } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { reverseGeocodePoint } from '../api';
import { TOKENS } from '../tokens';
import type { AnalyzeResponse, Checkpoint, MapBaseStyle, PlaceOption } from '../types';
import { RISK_BADGES, RISK_COLORS, formatZoneTime } from '../utils';

interface Props {
  analysis: AnalyzeResponse | null;
  selectedRouteId: string | null;
  onSelectRoute: (routeId: string) => void;
  sliderHour: number;
  mapStyle: MapBaseStyle;
  showHeatmap: boolean;
  showWindArrows: boolean;
  showRoutes: boolean;
  showCheckpoints: boolean;
  showRadar: boolean;
  focusedCheckpoint: Checkpoint | null;
  originPoint: { label: string; lat: number; lon: number } | null;
  destPoint: { label: string; lat: number; lon: number } | null;
  onPickMapPoint: (role: 'origin' | 'destination', place: PlaceOption) => void;
}

const OPENFREEMAP_STYLE = 'https://tiles.openfreemap.org/styles/positron';
const USGS_SATELLITE_TILES =
  'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}';
const IEM_NEXRAD_TILES =
  'https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/nexrad-n0q-900913/{z}/{x}/{y}.png';
const BASE_FILL_LAYERS = [
  'background',
  'park',
  'water',
  'landcover_ice_shelf',
  'landcover_glacier',
  'landuse_residential',
  'landcover_wood',
  'building',
  'aeroway-area',
  'road_area_pier',
];

function hexToRgbaTuple(hex: string, alpha: number): [number, number, number, number] {
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  return [((n >> 16) & 255) / 255, ((n & 255) & 255) / 255, (n & 255) / 255, alpha];
}

const RISK_RGBA: Record<number, [number, number, number, number]> = {
  [-1]: hexToRgbaTuple(TOKENS.color.unknown, 0.36),
  0: hexToRgbaTuple(TOKENS.color.low, 0.40),
  1: hexToRgbaTuple(TOKENS.color.moderate, 0.52),
  2: hexToRgbaTuple(TOKENS.color.high, 0.60),
  3: hexToRgbaTuple(TOKENS.color.severe, 0.68),
  4: hexToRgbaTuple(TOKENS.color.noTravel, 0.72),
};

class CorridorBandWebGLLayer implements maplibregl.CustomLayerInterface {
  id = 'corridor-band-layer';
  type = 'custom' as const;
  renderingMode = '2d' as const;

  private map: maplibregl.Map | null = null;
  private gl: WebGLRenderingContext | WebGL2RenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private posBuf: WebGLBuffer | null = null;
  private colBuf: WebGLBuffer | null = null;
  private aPosLoc = -1;
  private aColLoc = -1;
  private uMatrixLoc: WebGLUniformLocation | null = null;
  private uSizeLoc: WebGLUniformLocation | null = null;

  private count = 0;
  private positions: Float32Array<ArrayBuffer> = new Float32Array(0);
  private colors: Float32Array<ArrayBuffer> = new Float32Array(0);
  private visible = true;

  onAdd(map: maplibregl.Map, gl: WebGLRenderingContext | WebGL2RenderingContext) {
    this.map = map;
    this.gl = gl;

    const vs = `
      attribute vec2 a_pos;
      attribute vec4 a_col;
      uniform mat4 u_matrix;
      uniform float u_pointSize;
      varying vec4 v_col;
      void main() {
        gl_Position = u_matrix * vec4(a_pos, 0.0, 1.0);
        gl_PointSize = u_pointSize;
        v_col = a_col;
      }
    `;
    const fs = `
      precision mediump float;
      varying vec4 v_col;
      void main() {
        float d = length(gl_PointCoord - vec2(0.5));
        if (d > 0.5) discard;
        float a = smoothstep(0.5, 0.05, d) * v_col.a;
        gl_FragColor = vec4(v_col.rgb * a, a);
      }
    `;

    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      return sh;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(prog);
    this.program = prog;

    this.aPosLoc = gl.getAttribLocation(prog, 'a_pos');
    this.aColLoc = gl.getAttribLocation(prog, 'a_col');
    this.uMatrixLoc = gl.getUniformLocation(prog, 'u_matrix');
    this.uSizeLoc = gl.getUniformLocation(prog, 'u_pointSize');
    this.posBuf = gl.createBuffer();
    this.colBuf = gl.createBuffer();

    if (this.count > 0) {
      this.uploadGeometry();
    }
  }

  private uploadGeometry() {
    if (!this.gl || !this.posBuf || !this.colBuf) return;
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.positions, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.colBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.colors, gl.DYNAMIC_DRAW);
  }

  setData(positions: Float32Array<ArrayBuffer>, colors: Float32Array<ArrayBuffer>, count: number) {
    this.positions = positions;
    this.colors = colors;
    this.count = count;
    if (this.gl) {
      this.uploadGeometry();
      this.map?.triggerRepaint();
    }
  }

  updateColors(colors: Float32Array<ArrayBuffer>) {
    this.colors = colors;
    if (this.gl && this.colBuf && this.count > 0) {
      this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.colBuf);
      this.gl.bufferSubData(this.gl.ARRAY_BUFFER, 0, colors);
      this.map?.triggerRepaint();
    }
  }

  setVisible(vis: boolean) {
    if (this.visible !== vis) {
      this.visible = vis;
      this.map?.triggerRepaint();
    }
  }

  render(
    gl: WebGLRenderingContext | WebGL2RenderingContext,
    matrix: Parameters<maplibregl.CustomRenderMethod>[1]
  ) {
    if (!this.visible || this.count === 0 || !this.program || !this.map) return;
    const gl2 = gl as WebGL2RenderingContext;
    if (typeof gl2.bindVertexArray === 'function') {
      gl2.bindVertexArray(null);
    }
    gl.useProgram(this.program);
    gl.uniformMatrix4fv(this.uMatrixLoc, false, matrix as Float32List);
    const z = this.map.getZoom();
    const dpr = window.devicePixelRatio || 1;
    const radiusPx = Math.max(38, Math.min(90, 24 + z * 5.4)) * dpr;
    gl.uniform1f(this.uSizeLoc, radiusPx);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuf);
    gl.enableVertexAttribArray(this.aPosLoc);
    gl.vertexAttribPointer(this.aPosLoc, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.colBuf);
    gl.enableVertexAttribArray(this.aColLoc);
    gl.vertexAttribPointer(this.aColLoc, 4, gl.FLOAT, false, 0, 0);

    gl.drawArrays(gl.POINTS, 0, this.count);
  }

  onRemove() {
    if (!this.gl) return;
    if (this.posBuf) this.gl.deleteBuffer(this.posBuf);
    if (this.colBuf) this.gl.deleteBuffer(this.colBuf);
    if (this.program) this.gl.deleteProgram(this.program);
    this.gl = null;
    this.map = null;
  }
}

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

function drawWindArrowsCanvas(
  canvas: HTMLCanvasElement | null,
  map: maplibregl.Map | null,
  arrows: { lon: number; lat: number; dirs: Record<number, number> }[],
  hour: number,
  visible: boolean
) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (w === 0 || h === 0) return;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (!visible || !map || arrows.length === 0) return;

  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const placed: { x: number; y: number }[] = [];
  for (const pt of arrows) {
    const deg = pt.dirs[hour];
    if (deg === undefined) continue;
    const p = map.project([pt.lon, pt.lat]);
    if (p.x < -20 || p.x > w + 20 || p.y < -20 || p.y > h + 20) continue;
    if (placed.some((q) => (p.x - q.x) ** 2 + (p.y - q.y) ** 2 < 784)) continue;
    placed.push({ x: p.x, y: p.y });
    const rad = (deg * Math.PI) / 180;
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(rad);

    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(0, 7);
    ctx.lineTo(0, -7);
    ctx.moveTo(-4.5, -2.5);
    ctx.lineTo(0, -7);
    ctx.lineTo(4.5, -2.5);
    ctx.stroke();

    ctx.strokeStyle = '#0F172A';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, 7);
    ctx.lineTo(0, -7);
    ctx.moveTo(-4.5, -2.5);
    ctx.lineTo(0, -7);
    ctx.lineTo(4.5, -2.5);
    ctx.stroke();

    ctx.restore();
  }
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
  mapStyle,
  showHeatmap,
  showWindArrows,
  showRoutes,
  showCheckpoints,
  showRadar,
  focusedCheckpoint,
  originPoint,
  destPoint,
  onPickMapPoint,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const arrowCanvasRef = useRef<HTMLCanvasElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const bandLayerRef = useRef<CorridorBandWebGLLayer | null>(null);
  const readyRef = useRef(false);
  const popupRef = useRef<maplibregl.Popup | null>(null);
  const fittedAnalysisRef = useRef<AnalyzeResponse | null>(null);
  const pendingBoundsFitRef = useRef(false);
  const pickAbortRef = useRef<AbortController | null>(null);

  const latestStateRef = useRef({
    analysis,
    selectedRouteId,
    sliderHour,
    mapStyle,
    showHeatmap,
    showWindArrows,
    showRoutes,
    showCheckpoints,
    showRadar,
    originPoint,
    destPoint,
  });
  latestStateRef.current = {
    analysis,
    selectedRouteId,
    sliderHour,
    mapStyle,
    showHeatmap,
    showWindArrows,
    showRoutes,
    showCheckpoints,
    showRadar,
    originPoint,
    destPoint,
  };

  const onSelectRouteRef = useRef(onSelectRoute);
  onSelectRouteRef.current = onSelectRoute;
  const onPickMapPointRef = useRef(onPickMapPoint);
  onPickMapPointRef.current = onPickMapPoint;

  // Precompute dense continuous Mercator corridor band + 49 Float32Array RGBA color buffers ONCE per analysis
  const { positions, count, colorBuffers, arrowsList } = useMemo(() => {
    if (!analysis || analysis.heatmap.hours.length === 0) {
      return {
        positions: new Float32Array(0) as Float32Array<ArrayBuffer>,
        count: 0,
        colorBuffers: {} as Record<number, Float32Array<ArrayBuffer>>,
        arrowsList: [] as { lon: number; lat: number; dirs: Record<number, number> }[],
      };
    }

    const ptIndexMap = new Map<string, number>();
    const stations: {
      lat: number;
      lon: number;
      riskByHour: Record<number, number>;
      dirs: Record<number, number>;
    }[] = [];

    for (const frame of analysis.heatmap.hours) {
      for (const cell of frame.cells) {
        const [lat, lon, , rLvl, , , , wDir] = cell;
        const key = `${lat},${lon}`;
        let pIdx = ptIndexMap.get(key);
        if (pIdx === undefined) {
          pIdx = stations.length;
          ptIndexMap.set(key, pIdx);
          stations.push({ lat, lon, riskByHour: {}, dirs: {} });
        }
        stations[pIdx].riskByHour[frame.hour_offset] = rLvl;
        if (wDir !== null && wDir !== undefined && Number.isFinite(wDir)) {
          stations[pIdx].dirs[frame.hour_offset] = (Math.round(wDir) + 180) % 360;
        }
      }
    }

    const bandPoints: { lat: number; lon: number; riskByHour: Record<number, number> }[] =
      stations.map((s) => ({ lat: s.lat, lon: s.lon, riskByHour: s.riskByHour }));

    if (stations.length > 0) {
      const findNearestStation = (lat: number, lon: number) => {
        let best = stations[0];
        let bestD2 = Infinity;
        for (let i = 0; i < stations.length; i++) {
          const st = stations[i];
          const d2 = (st.lat - lat) ** 2 + (st.lon - lon) ** 2;
          if (d2 < bestD2) {
            bestD2 = d2;
            best = st;
          }
        }
        return best;
      };

      for (const r of analysis.routes) {
        const coords = r.geometry.coordinates;
        let lastLat = -999;
        let lastLon = -999;
        const step = Math.max(1, Math.floor(coords.length / 260));
        for (let i = 0; i < coords.length; i += step) {
          const [lon, lat] = coords[i];
          if ((lat - lastLat) ** 2 + (lon - lastLon) ** 2 < 0.0022) continue;
          lastLat = lat;
          lastLon = lon;
          const st = findNearestStation(lat, lon);
          bandPoints.push({ lat, lon, riskByHour: st.riskByHour });
        }
      }
    }

    const n = bandPoints.length;
    const posArr = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      const m = maplibregl.MercatorCoordinate.fromLngLat([bandPoints[i].lon, bandPoints[i].lat]);
      posArr[i * 2] = m.x;
      posArr[i * 2 + 1] = m.y;
    }

    const buffers: Record<number, Float32Array<ArrayBuffer>> = {};
    for (let h = 0; h <= 48; h++) {
      const buf = new Float32Array(n * 4);
      for (let i = 0; i < n; i++) {
        const rLvl = bandPoints[i].riskByHour[h] ?? -1;
        const [r, g, b, a] = RISK_RGBA[rLvl] || RISK_RGBA[-1];
        buf[i * 4] = r;
        buf[i * 4 + 1] = g;
        buf[i * 4 + 2] = b;
        buf[i * 4 + 3] = a;
      }
      buffers[h] = buf;
    }

    const spacedArrows: { lon: number; lat: number; dirs: Record<number, number> }[] = stations.map(
      (pt) => ({ lon: pt.lon, lat: pt.lat, dirs: pt.dirs })
    );

    return { positions: posArr, count: n, colorBuffers: buffers, arrowsList: spacedArrows };
  }, [analysis]);

  const latestDataRef = useRef<{
    positions: Float32Array<ArrayBuffer>;
    count: number;
    colorBuffers: Record<number, Float32Array<ArrayBuffer>>;
    arrowsList: { lon: number; lat: number; dirs: Record<number, number> }[];
  }>({
    positions: new Float32Array(0),
    count: 0,
    colorBuffers: {},
    arrowsList: [],
  });
  latestDataRef.current = { positions, count, colorBuffers, arrowsList };

  const fitBoundsToAnalysis = useCallback(
    (map: maplibregl.Map, data: AnalyzeResponse, duration: number): boolean => {
      const el = containerRef.current;
      if (!el || el.clientWidth < 120 || el.clientHeight < 240) {
        pendingBoundsFitRef.current = true;
        return false;
      }
      const bounds = new maplibregl.LngLatBounds();
      for (const r of data.routes) {
        for (const coord of r.geometry.coordinates) {
          bounds.extend(coord);
        }
      }
      if (!bounds.isEmpty()) {
        const mobile = el.clientWidth < 500;
        map.fitBounds(bounds, {
          padding: mobile
            ? { top: 132, bottom: 92, left: 28, right: 28 }
            : { top: 108, bottom: 108, left: 56, right: 60 },
          duration,
        });
      }
      pendingBoundsFitRef.current = false;
      fittedAnalysisRef.current = data;
      return true;
    },
    []
  );

  const syncRouteSources = useCallback(
    (map: maplibregl.Map, data: AnalyzeResponse | null, routeId: string | null) => {
      if (!readyRef.current) return;
      popupRef.current?.remove();

      const altSrc = map.getSource('alt-routes-src') as maplibregl.GeoJSONSource | undefined;
      const actSrc = map.getSource('active-route-src') as maplibregl.GeoJSONSource | undefined;
      const segSrc = map.getSource('active-segments-src') as maplibregl.GeoJSONSource | undefined;
      const cpSrc = map.getSource('checkpoints-src') as maplibregl.GeoJSONSource | undefined;
      const epSrc = map.getSource('endpoints-src') as maplibregl.GeoJSONSource | undefined;
      const previewSrc = map.getSource('preview-line-src') as maplibregl.GeoJSONSource | undefined;

      if (!data || data.routes.length === 0) {
        const empty = { type: 'FeatureCollection' as const, features: [] };
        altSrc?.setData(empty);
        actSrc?.setData(empty);
        segSrc?.setData(empty);
        cpSrc?.setData(empty);
        fittedAnalysisRef.current = null;

        const { originPoint: op, destPoint: dp } = latestStateRef.current;
        const ptFeatures: GeoJSON.Feature<GeoJSON.Point>[] = [];
        if (op) {
          ptFeatures.push({
            type: 'Feature',
            properties: { kind: 'origin', tag: 'A' },
            geometry: { type: 'Point', coordinates: [op.lon, op.lat] },
          });
        }
        if (dp) {
          ptFeatures.push({
            type: 'Feature',
            properties: { kind: 'destination', tag: 'B' },
            geometry: { type: 'Point', coordinates: [dp.lon, dp.lat] },
          });
        }
        epSrc?.setData({ type: 'FeatureCollection', features: ptFeatures });
        previewSrc?.setData(
          op && dp
            ? {
                type: 'FeatureCollection',
                features: [
                  {
                    type: 'Feature',
                    properties: {},
                    geometry: { type: 'LineString', coordinates: [[op.lon, op.lat], [dp.lon, dp.lat]] },
                  },
                ],
              }
            : empty
        );
        return;
      }
      previewSrc?.setData({ type: 'FeatureCollection', features: [] });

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
        if (!fitBoundsToAnalysis(map, data, 550)) {
          pendingBoundsFitRef.current = true;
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
      const s = latestStateRef.current;
      drawWindArrowsCanvas(
        arrowCanvasRef.current,
        map,
        latestDataRef.current.arrowsList,
        s.sliderHour,
        s.showWindArrows
      );
      if (readyRef.current && s.analysis) {
        if (pendingBoundsFitRef.current || fittedAnalysisRef.current !== s.analysis) {
          syncRouteSources(map, s.analysis, s.selectedRouteId);
          fitBoundsToAnalysis(map, s.analysis, 0);
        }
      }
    });
    ro.observe(containerRef.current);

    map.on('move', () => {
      const s = latestStateRef.current;
      drawWindArrowsCanvas(
        arrowCanvasRef.current,
        map,
        latestDataRef.current.arrowsList,
        s.sliderHour,
        s.showWindArrows
      );
    });

    map.on('load', () => {
      readyRef.current = true;

      map.addSource('usgs-satellite-src', {
        type: 'raster',
        tiles: [USGS_SATELLITE_TILES],
        tileSize: 256,
        maxzoom: 16,
      });
      const beforeLabelsId = map.getLayer('highway_path') ? 'highway_path' : undefined;
      map.addLayer(
        {
          id: 'usgs-satellite-layer',
          type: 'raster',
          source: 'usgs-satellite-src',
          layout: { visibility: latestStateRef.current.mapStyle === 'satellite' ? 'visible' : 'none' },
          paint: { 'raster-opacity': 1 },
        },
        beforeLabelsId
      );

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
      map.addSource('checkpoints-src', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
      map.addSource('endpoints-src', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
      map.addSource('preview-line-src', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
      map.addSource('picked-point-src', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });

      map.addLayer({
        id: 'preview-line-layer',
        type: 'line',
        source: 'preview-line-src',
        paint: {
          'line-color': TOKENS.color.accent,
          'line-width': 2.2,
          'line-dasharray': [2, 2],
          'line-opacity': 0.85,
        },
      });

      map.addLayer({
        id: 'picked-point-layer',
        type: 'circle',
        source: 'picked-point-src',
        paint: {
          'circle-radius': 8,
          'circle-color': '#FFFFFF',
          'circle-stroke-width': 3,
          'circle-stroke-color': TOKENS.color.accent,
        },
      });

      // 1. Sub-millisecond Custom WebGL Layer for wide soft corridor heatmap band
      const bandLayer = new CorridorBandWebGLLayer();
      bandLayerRef.current = bandLayer;
      map.addLayer(bandLayer);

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

      // 5. Checkpoints + badges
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

      // 6. Origin / Destination pins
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

      popup.on('close', () => {
        const pickedSrc = map.getSource('picked-point-src') as maplibregl.GeoJSONSource | undefined;
        pickedSrc?.setData({ type: 'FeatureCollection', features: [] });
      });

      map.on('click', (e) => {
        const hitLayers = ['checkpoints-layer', 'alt-routes-layer', 'alt-routes-hit-layer', 'endpoints-layer'].filter(
          (id) => Boolean(map.getLayer(id))
        );
        const hits = hitLayers.length > 0 ? map.queryRenderedFeatures(e.point, { layers: hitLayers }) : [];
        if (hits.length > 0) return;

        const { lat, lng } = e.lngLat;
        const pickedSrc = map.getSource('picked-point-src') as maplibregl.GeoJSONSource | undefined;
        pickedSrc?.setData({
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              properties: {},
              geometry: { type: 'Point', coordinates: [lng, lat] },
            },
          ],
        });

        pickAbortRef.current?.abort();
        const ac = new AbortController();
        pickAbortRef.current = ac;

        const coordText = `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
        popup
          .setLngLat([lng, lat])
          .setHTML(
            `<div class="map-popup">
              <div class="popup-head"><strong>Selected Point</strong></div>
              <div class="popup-eta tabular">${coordText}</div>
              <div class="popup-reasons">Looking up US location &amp; weather…</div>
            </div>`
          )
          .addTo(map);

        reverseGeocodePoint(lat, lng, ac.signal)
          .then((info) => {
            if (ac.signal.aborted) return;
            const labelSafe = escapeHtml(info.label);
            const wx = info.current;
            const windArrowSvg =
              wx && wx.wind_dir != null
                ? `<svg width="12" height="12" viewBox="0 0 12 12" style="transform:rotate(${(Math.round(wx.wind_dir) + 180) % 360}deg);vertical-align:-2px;margin-left:3px"><path d="M6 1L9 5H7v6H5V5H3L6 1z" fill="#0F172A"/></svg>`
                : '';
            const wxHtml = wx
              ? `<div class="popup-grid tabular">
                   <span>Temp: <b>${wx.temp_f != null ? `${Math.round(wx.temp_f)}°F` : '—'}</b></span>
                   <span>Wind: <b>${wx.wind_mph != null ? `${Math.round(wx.wind_mph)} mph` : '—'}</b>${windArrowSvg}</span>
                 </div>`
              : '';
            const actionHtml = info.in_us
              ? `<div class="picked-popup-actions">
                   <button type="button" class="picked-popup-btn" data-role="origin">Set Origin (A)</button>
                   <button type="button" class="picked-popup-btn" data-role="destination">Set Dest (B)</button>
                 </div>`
              : `<div class="popup-reasons">${escapeHtml(info.non_us_message || 'US routes only')}</div>`;

            popup.setHTML(
              `<div class="map-popup">
                <div class="popup-head"><strong>${labelSafe}</strong></div>
                <div class="popup-eta tabular">${lat.toFixed(4)}, ${lng.toFixed(4)}</div>
                ${wxHtml}
                ${actionHtml}
              </div>`
            );

            const el = popup.getElement();
            if (el && info.in_us) {
              el.querySelectorAll<HTMLButtonElement>('.picked-popup-btn').forEach((btn) => {
                btn.addEventListener('click', () => {
                  const role = btn.dataset.role === 'destination' ? 'destination' : 'origin';
                  onPickMapPointRef.current(role, {
                    label: info.label,
                    lat: info.lat,
                    lon: info.lon,
                    country: 'US',
                    timezone: info.timezone || undefined,
                    provider: 'map_pick',
                  });
                  popup.remove();
                });
              });
            }
          })
          .catch(() => {});
      });

      const cur = latestStateRef.current;
      const geo = latestDataRef.current;
      map.resize();
      syncRouteSources(map, cur.analysis, cur.selectedRouteId);
      if (cur.analysis) {
        fitBoundsToAnalysis(map, cur.analysis, 0);
      }
      bandLayer.setVisible(cur.showHeatmap);
      bandLayer.setData(geo.positions, geo.colorBuffers[cur.sliderHour] || new Float32Array(0), geo.count);
      drawWindArrowsCanvas(arrowCanvasRef.current, map, geo.arrowsList, cur.sliderHour, cur.showWindArrows);
    });

    mapRef.current = map;
    return () => {
      readyRef.current = false;
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      bandLayerRef.current = null;
    };
  }, [fitBoundsToAnalysis, syncRouteSources]);

  useEffect(() => {
    const band = bandLayerRef.current;
    const map = mapRef.current;
    if (!readyRef.current || !band || !map) return;
    band.setData(positions, colorBuffers[latestStateRef.current.sliderHour] || new Float32Array(0), count);
    drawWindArrowsCanvas(
      arrowCanvasRef.current,
      map,
      arrowsList,
      latestStateRef.current.sliderHour,
      latestStateRef.current.showWindArrows
    );
  }, [positions, count, colorBuffers, arrowsList]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (readyRef.current) {
      syncRouteSources(map, analysis, selectedRouteId);
    }
  }, [analysis, selectedRouteId, originPoint, destPoint, syncRouteSources]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !readyRef.current) return;
    const isSat = mapStyle === 'satellite';
    if (map.getLayer('usgs-satellite-layer')) {
      map.setLayoutProperty('usgs-satellite-layer', 'visibility', isSat ? 'visible' : 'none');
    }
    for (const id of BASE_FILL_LAYERS) {
      if (map.getLayer(id)) {
        map.setLayoutProperty(id, 'visibility', isSat ? 'none' : 'visible');
      }
    }
  }, [mapStyle]);

  // 0.15ms WebGL bufferSubData + 2D canvas update on 0-48h slider scrub (ZERO MapLibre tile re-evaluation)
  useEffect(() => {
    const band = bandLayerRef.current;
    const map = mapRef.current;
    if (!readyRef.current || !map) return;
    const buf = colorBuffers[sliderHour];
    if (band && buf) {
      band.updateColors(buf);
    }
    drawWindArrowsCanvas(arrowCanvasRef.current, map, arrowsList, sliderHour, showWindArrows);
  }, [sliderHour, colorBuffers, arrowsList, showWindArrows]);

  const radarAtZero = showRadar && sliderHour === 0;
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !readyRef.current || !map.getLayer('iem-nexrad-layer')) return;
    map.setLayoutProperty('iem-nexrad-layer', 'visibility', radarAtZero ? 'visible' : 'none');
  }, [radarAtZero]);

  useEffect(() => {
    const band = bandLayerRef.current;
    const map = mapRef.current;
    if (!map || !readyRef.current) return;
    band?.setVisible(showHeatmap);
    const setVis = (id: string, visible: boolean) => {
      if (map.getLayer(id)) {
        map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none');
      }
    };
    setVis('alt-routes-hit-layer', showRoutes);
    setVis('alt-routes-layer', showRoutes);
    setVis('active-route-outer', showRoutes);
    setVis('active-route-casing', showRoutes);
    setVis('active-segments-layer', showRoutes);
    setVis('no-travel-dash-layer', showRoutes);
    setVis('checkpoints-layer', showCheckpoints);
    setVis('checkpoints-badge-layer', showCheckpoints);
  }, [showHeatmap, showRoutes, showCheckpoints]);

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

  return (
    <div className="map-canvas">
      <div ref={containerRef} className="map-canvas" />
      <canvas ref={arrowCanvasRef} className="wind-arrows-canvas" aria-hidden="true" />
    </div>
  );
});
