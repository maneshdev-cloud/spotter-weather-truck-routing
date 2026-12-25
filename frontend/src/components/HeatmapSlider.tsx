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
        <div className="legend-row">
          <span className="legend-item"><i style={{ background: '#16a34a' }} /> Low</span>
          <span className="legend-item"><i style={{ background: '#eab308' }} /> Moderate</span>
          <span className="legend-item"><i style={{ background: '#f97316' }} /> High</span>
          <span className="legend-item"><i style={{ background: '#dc2626' }} /> Severe</span>
          <span className="legend-item"><i style={{ background: '#7f1d1d', border: '1px dashed #fecaca' }} /> No Travel</span>
          <span className="legend-item"><i style={{ background: '#94a3b8' }} /> Unknown</span>
        </div>
        <div className="layer-toggles">
          <label><input type="checkbox" checked={showHeatmap} onChange={onToggleHeatmap} /> Heatmap</label>
          <label><input type="checkbox" checked={showRoutes} onChange={onToggleRoutes} /> Routes</label>
          <label><input type="checkbox" checked={showCheckpoints} onChange={onToggleCheckpoints} /> Checkpoints</label>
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
    </div>
  );
}
