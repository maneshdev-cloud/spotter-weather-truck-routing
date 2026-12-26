import { useState } from 'react';
import { MoreHorizontal, Pause, Play } from 'lucide-react';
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
  const frame = analysis?.heatmap.hours.find((h) => h.hour_offset === sliderHour);
  let maxWind = 0;
  if (frame) for (const c of frame.cells) if (c[4] > maxWind) maxWind = c[4];

  return (
    <div className="forecast-dock">
      <button
        type="button"
        className="dock-play"
        onClick={onTogglePlay}
        aria-label={playing ? 'Pause forecast' : 'Play forecast'}
      >
        {playing ? <Pause size={15} /> : <Play size={15} />}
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
          Peak wind <b>{maxWind.toFixed(0)} mph</b>
        </div>
      )}
      <div className="dock-dots" aria-hidden="true">
        {LEGEND.map(([color, label]) => (
          <i key={label} title={label} style={{ background: color }} />
        ))}
      </div>
      <button
        type="button"
        className="dock-more"
        aria-label="Map options"
        aria-expanded={menuOpen}
        onClick={() => setMenuOpen((v) => !v)}
      >
        <MoreHorizontal size={18} />
      </button>
      {menuOpen && (
        <div className="dock-menu">
          <p className="dock-menu-title">Layers</p>
          <label><input type="checkbox" checked={props.showHeatmap} onChange={props.onToggleHeatmap} /> Heatmap</label>
          <label><input type="checkbox" checked={props.showRoutes} onChange={props.onToggleRoutes} /> Routes</label>
          <label><input type="checkbox" checked={props.showCheckpoints} onChange={props.onToggleCheckpoints} /> Checkpoints</label>
          <label title="Overlay live US NOAA NEXRAD precipitation radar">
            <input type="checkbox" checked={props.showRadar} onChange={props.onToggleRadar} /> Live US Radar
          </label>
          <p className="dock-menu-title">Risk legend</p>
          {LEGEND.map(([color, label, code]) => (
            <span key={label} className="dock-legend-row">
              <i style={{ background: color }}>{code}</i> {label}
            </span>
          ))}
          <p className="dock-attribution">
            <a href="https://openfreemap.org" target="_blank" rel="noreferrer">OpenFreeMap</a> &amp;{' '}
            <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a>.
            Routes: Valhalla. Weather:{' '}
            <a href="https://open-meteo.com" target="_blank" rel="noreferrer">Open-Meteo</a>,{' '}
            <a href="https://www.weather.gov" target="_blank" rel="noreferrer">NOAA NWS</a> &amp;{' '}
            <a href="https://mesonet.agron.iastate.edu/ogc/" target="_blank" rel="noreferrer">IEM NEXRAD</a>.
            Geocode: <a href="https://photon.komoot.io" target="_blank" rel="noreferrer">Photon</a>.
          </p>
        </div>
      )}
    </div>
  );
}
