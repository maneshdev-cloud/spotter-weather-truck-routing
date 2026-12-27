import { useEffect, useRef, useState } from 'react';
import { Layers, Pause, Play } from 'lucide-react';
import { TOKENS } from '../tokens';
import type { AnalyzeResponse, MapBaseStyle } from '../types';
import { formatZoneTime } from '../utils';

interface Props {
  analysis: AnalyzeResponse | null;
  sliderHour: number;
  onChangeHour: (h: number) => void;
  playing: boolean;
  onTogglePlay: () => void;
  mapStyle: MapBaseStyle;
  onChangeMapStyle: (style: MapBaseStyle) => void;
  showHeatmap: boolean;
  onToggleHeatmap: () => void;
  showWindArrows: boolean;
  onToggleWindArrows: () => void;
  showRoutes: boolean;
  onToggleRoutes: () => void;
  showCheckpoints: boolean;
  onToggleCheckpoints: () => void;
  showRadar: boolean;
  onToggleRadar: () => void;
}

const LEGEND_ITEMS = [
  { color: TOKENS.color.low, label: 'Low', badge: false, hatched: false },
  { color: TOKENS.color.moderate, label: 'Moderate', badge: false, hatched: false },
  { color: TOKENS.color.high, label: 'High', badge: false, hatched: false },
  { color: TOKENS.color.severe, label: 'Severe', badge: true, hatched: false },
  { color: TOKENS.color.noTravel, label: 'No Travel', badge: true, hatched: true },
  { color: TOKENS.color.unknown, label: 'Unknown', badge: false, hatched: false },
] as const;

export function HeatmapSlider(props: Props) {
  const { analysis, sliderHour, onChangeHour, playing, onTogglePlay } = props;
  const [menuOpen, setMenuOpen] = useState(false);
  const dockRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setMenuOpen(false);
    }
    function onOutside(e: MouseEvent) {
      if (dockRef.current && !dockRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    }
    window.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onOutside);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onOutside);
    };
  }, [menuOpen]);

  const frame = analysis?.heatmap.hours.find((h) => h.hour_offset === sliderHour);
  const anchorTz = analysis?.heatmap.anchor_timezone || analysis?.origin.timezone;
  let maxWind = 0;
  let maxPrecip = 0;
  if (frame) {
    for (const c of frame.cells) {
      if (c[4] > maxWind) maxWind = c[4];
      const p = c[5] + c[6];
      if (p > maxPrecip) maxPrecip = p;
    }
  }

  const atDepartureHour = sliderHour === 0;

  return (
    <div className="forecast-dock" ref={dockRef}>
      <button
        type="button"
        className="dock-play"
        onClick={onTogglePlay}
        aria-label={playing ? 'Pause forecast playback' : 'Play 48h forecast'}
        disabled={!analysis}
      >
        {playing ? <Pause size={14} /> : <Play size={14} />}
      </button>

      <div className="dock-time tabular">
        <strong>+{sliderHour}h</strong>
        <span>
          {frame ? formatZoneTime(frame.timestamp_utc, anchorTz) : 'No trip loaded'}
        </span>
      </div>

      <input
        type="range"
        min={0}
        max={48}
        step={1}
        value={sliderHour}
        onChange={(e) => onChangeHour(Number(e.target.value))}
        aria-label="0 to 48 hour forecast slider"
        disabled={!analysis}
      />

      {analysis && (
        <div className="dock-peak tabular">
          Peak <b>{maxWind.toFixed(0)} mph</b>
          {maxPrecip > 0.01 ? ` · ${maxPrecip.toFixed(2)}″/hr` : ''}
        </div>
      )}

      <div className="dock-dots" aria-hidden="true" title="Low to No Travel">
        {LEGEND_ITEMS.map((item) => (
          <i
            key={item.label}
            title={item.label}
            className={item.hatched ? 'dot-hatched' : ''}
            style={{ backgroundColor: item.color }}
          />
        ))}
      </div>

      <button
        type="button"
        className={`dock-menu-btn ${menuOpen ? 'active' : ''}`}
        aria-label="Map layers and legend"
        aria-expanded={menuOpen}
        onClick={() => setMenuOpen((v) => !v)}
        title="Map layers & legend"
      >
        <Layers size={15} />
      </button>

      {menuOpen && (
        <div className="dock-menu">
          <p className="dock-menu-title">Base Map</p>
          <div className="map-style-switch" role="group" aria-label="Base map style">
            <button
              type="button"
              className={props.mapStyle === 'street' ? 'active' : ''}
              onClick={() => props.onChangeMapStyle('street')}
            >
              Street map
            </button>
            <button
              type="button"
              className={props.mapStyle === 'satellite' ? 'active' : ''}
              onClick={() => props.onChangeMapStyle('satellite')}
            >
              Satellite
            </button>
          </div>

          <p className="dock-menu-title">Map Layers</p>
          <label>
            <input type="checkbox" checked={props.showHeatmap} onChange={props.onToggleHeatmap} />
            Corridor Risk Band
          </label>
          <label>
            <input type="checkbox" checked={props.showWindArrows} onChange={props.onToggleWindArrows} />
            Wind Direction Arrows
          </label>
          <label
            className={!atDepartureHour ? 'control-disabled' : ''}
            title={
              atDepartureHour
                ? 'Live US NEXRAD Doppler radar (departure time only)'
                : 'Live radar is available only at +0h'
            }
          >
            <input
              type="checkbox"
              checked={props.showRadar && atDepartureHour}
              disabled={!atDepartureHour}
              onChange={props.onToggleRadar}
            />
            Live radar (now)
            {!atDepartureHour && <span className="muted-inline"> · +0h only</span>}
          </label>
          <label>
            <input type="checkbox" checked={props.showRoutes} onChange={props.onToggleRoutes} />
            Route Paths
          </label>
          <label>
            <input type="checkbox" checked={props.showCheckpoints} onChange={props.onToggleCheckpoints} />
            Checkpoints
          </label>

          <p className="dock-menu-title">Risk Palette</p>
          <div className="dock-legend-grid">
            {LEGEND_ITEMS.map((item) => (
              <span key={item.label} className="dock-legend-row">
                {item.badge ? (
                  <span
                    className={`risk-badge-sm ${item.hatched ? 'risk-notravel' : 'risk-severe'}`}
                  >
                    {item.label}
                  </span>
                ) : (
                  <span className="risk-inline">
                    <i className="risk-dot" style={{ backgroundColor: item.color }} />
                    {item.label}
                  </span>
                )}
              </span>
            ))}
          </div>

          <p className="dock-attribution">
            Map: <a href="https://openfreemap.org" target="_blank" rel="noreferrer">OpenFreeMap</a> ·{' '}
            <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OSM</a> ·{' '}
            <a href="https://usgs.gov" target="_blank" rel="noreferrer">USGS Imagery</a> ·{' '}
            Valhalla · <a href="https://open-meteo.com" target="_blank" rel="noreferrer">Open-Meteo</a> ·{' '}
            <a href="https://www.weather.gov" target="_blank" rel="noreferrer">NOAA NWS</a> ·{' '}
            <a href="https://mesonet.agron.iastate.edu/ogc/" target="_blank" rel="noreferrer">IEM NEXRAD</a> ·{' '}
            <a href="https://photon.komoot.io" target="_blank" rel="noreferrer">Photon</a>
          </p>
        </div>
      )}
    </div>
  );
}
