import { useEffect, useRef, useState } from 'react';
import { Layers, Pause, Play } from 'lucide-react';
import type { AnalyzeResponse } from '../types';
import { formatLocalTime, formatUtcTime } from '../utils';

interface Props {
  analysis: AnalyzeResponse | null;
  sliderHour: number;
  onChangeHour: (h: number) => void;
  playing: boolean;
  onTogglePlay: () => void;
  showHeatmap: boolean;
  onToggleHeatmap: () => void;
  showRoutes: boolean;
  onToggleRoutes: () => void;
  showCheckpoints: boolean;
  onToggleCheckpoints: () => void;
  showRadar: boolean;
  onToggleRadar: () => void;
}

const LEGEND = [
  ['#16a34a', 'Low', ''],
  ['#eab308', 'Moderate', 'M'],
  ['#f97316', 'High', 'H'],
  ['#dc2626', 'Severe', 'S'],
  ['#7f1d1d', 'No Travel', '!'],
  ['#94a3b8', 'Unknown', '?'],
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
  let maxWind = 0;
  let maxPrecip = 0;
  if (frame) {
    for (const c of frame.cells) {
      if (c[4] > maxWind) maxWind = c[4];
      const p = c[5] + c[6];
      if (p > maxPrecip) maxPrecip = p;
    }
  }

  return (
    <div className="forecast-dock" ref={dockRef}>
      <button
        type="button"
        className="dock-play"
        onClick={onTogglePlay}
        aria-label={playing ? 'Pause forecast playback' : 'Play 48h forecast'}
      >
        {playing ? <Pause size={14} /> : <Play size={14} />}
      </button>

      <div className="dock-time">
        <strong>+{sliderHour}h</strong>
        {frame && (
          <span title={formatUtcTime(frame.timestamp_utc)}>
            {formatLocalTime(frame.timestamp_utc)}
          </span>
        )}
      </div>

      <input
        type="range"
        min={0}
        max={48}
        step={1}
        value={sliderHour}
        onChange={(e) => onChangeHour(Number(e.target.value))}
        aria-label="0 to 48 hour forecast slider"
      />

      {analysis && (
        <div className="dock-peak">
          Peak <b>{maxWind.toFixed(0)} mph</b>
          {maxPrecip > 0.01 ? ` · ${maxPrecip.toFixed(2)}″/hr` : ''}
        </div>
      )}

      <div className="dock-dots" aria-hidden="true" title="Risk scale: Low to No Travel">
        {LEGEND.map(([color, label]) => (
          <i key={label} title={label} style={{ background: color }} />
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
          <p className="dock-menu-title">Map Layers</p>
          <label>
            <input type="checkbox" checked={props.showHeatmap} onChange={props.onToggleHeatmap} />
            Weather Heatmap
          </label>
          <label title="Overlay live US NOAA NEXRAD precipitation radar">
            <input type="checkbox" checked={props.showRadar} onChange={props.onToggleRadar} />
            Live US Radar
          </label>
          <label>
            <input type="checkbox" checked={props.showRoutes} onChange={props.onToggleRoutes} />
            Route Paths
          </label>
          <label>
            <input type="checkbox" checked={props.showCheckpoints} onChange={props.onToggleCheckpoints} />
            Checkpoints
          </label>

          <p className="dock-menu-title">Risk Legend</p>
          <div className="dock-legend-grid">
            {LEGEND.map(([color, label, code]) => (
              <span key={label} className="dock-legend-row">
                <i style={{ background: color }}>{code}</i> {label}
              </span>
            ))}
          </div>

          <p className="dock-attribution">
            Map: <a href="https://openfreemap.org" target="_blank" rel="noreferrer">OpenFreeMap</a> &amp;{' '}
            <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OSM</a> ·{' '}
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
