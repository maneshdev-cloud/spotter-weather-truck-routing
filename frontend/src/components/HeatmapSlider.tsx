import { Pause, Play } from 'lucide-react';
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

export function HeatmapSlider({
  analysis,
  sliderHour,
  onChangeHour,
  playing,
  onTogglePlay,
  showHeatmap,
  onToggleHeatmap,
  showRoutes,
  onToggleRoutes,
  showCheckpoints,
  onToggleCheckpoints,
  showRadar,
  onToggleRadar,
}: Props) {
  const frame = analysis?.heatmap.hours.find((h) => h.hour_offset === sliderHour);
  let maxWind = 0;
  let maxRain = 0;
  let maxSnow = 0;
  if (frame) {
    for (const c of frame.cells) {
      if (c[4] > maxWind) maxWind = c[4];
      if (c[5] > maxRain) maxRain = c[5];
      if (c[6] > maxSnow) maxSnow = c[6];
    }
  }

  return (
    <div className="floating-dock">
      <div className="dock-top">
        <div className="legend-row" aria-label="Risk legend with colors and text markers">
          <span className="legend-item"><i style={{ background: '#16a34a' }} /> Low</span>
          <span className="legend-item"><i style={{ background: '#eab308' }}>M</i> Moderate</span>
          <span className="legend-item"><i style={{ background: '#f97316' }}>H</i> High</span>
          <span className="legend-item"><i style={{ background: '#dc2626' }}>S</i> Severe</span>
          <span className="legend-item"><i style={{ background: '#7f1d1d', border: '1px dashed #fecaca' }}>!</i> No Travel</span>
          <span className="legend-item"><i style={{ background: '#94a3b8' }}>?</i> Unknown</span>
        </div>
        <div className="layer-toggles">
          <label><input type="checkbox" checked={showHeatmap} onChange={onToggleHeatmap} /> Heatmap</label>
          <label><input type="checkbox" checked={showRoutes} onChange={onToggleRoutes} /> Routes</label>
          <label><input type="checkbox" checked={showCheckpoints} onChange={onToggleCheckpoints} /> Checkpoints</label>
          <label title="Overlay live US NOAA NEXRAD precipitation radar"><input type="checkbox" checked={showRadar} onChange={onToggleRadar} /> Live Radar</label>
        </div>
      </div>

      {analysis && (
        <div className="slider-row">
          <button type="button" className="play-btn" onClick={onTogglePlay} title={playing ? 'Pause 48h forecast' : 'Play 48h forecast'}>
            {playing ? <Pause size={15} /> : <Play size={15} />}
          </button>
          <div className="slider-meta">
            <strong>+{sliderHour}h from departure</strong>
            {frame && (
              <span>
                {formatLocalTime(frame.timestamp_utc)} ({formatUtcTime(frame.timestamp_utc)})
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
          <div className="corridor-peak">
            Corridor peak: <b>{maxWind.toFixed(0)} mph</b> · <b>{maxRain.toFixed(2)} in/h</b> rain · <b>{maxSnow.toFixed(2)} in/h</b> snow
          </div>
        </div>
      )}

      <div className="dock-attribution">
        Map: <a href="https://openfreemap.org" target="_blank" rel="noreferrer">OpenFreeMap</a> &amp;{' '}
        <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap</a> ·
        Truck routes: Valhalla (FOSSGIS) ·
        Weather: <a href="https://open-meteo.com" target="_blank" rel="noreferrer">Open-Meteo</a>,{' '}
        <a href="https://www.weather.gov" target="_blank" rel="noreferrer">NOAA NWS</a> &amp;{' '}
        <a href="https://mesonet.agron.iastate.edu/ogc/" target="_blank" rel="noreferrer">IEM NEXRAD</a> ·
        Geocode: <a href="https://photon.komoot.io" target="_blank" rel="noreferrer">Photon</a>
      </div>
    </div>
  );
}
