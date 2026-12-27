export type RiskLevelNum = 0 | 1 | 2 | 3 | 4;

export type MapBaseStyle = 'street' | 'satellite';

export interface ReversePointInfo {
  in_us: boolean;
  lat: number;
  lon: number;
  label: string;
  timezone: string | null;
  non_us_message: string | null;
  current: {
    temp_f?: number | null;
    wind_mph?: number | null;
    wind_dir?: number | null;
    rain_in_hr?: number | null;
    snow_in_hr?: number | null;
  } | null;
}

export interface PlaceOption {
  label: string;
  lat: number;
  lon: number;
  country?: string;
  timezone?: string;
  provider?: string;
}

export interface Checkpoint {
  index: number;
  mile_marker: number;
  segment_miles: number;
  lat: number;
  lon: number;
  eta_utc: string;
  timezone?: string;
  hours_from_departure: number;
  is_origin: boolean;
  is_destination: boolean;
  weather_available: boolean;
  wind_mph: number | null;
  wind_gust_mph: number | null;
  wind_dir?: number | null;
  temp_f?: number | null;
  rain_in_hr: number | null;
  snow_in_hr: number | null;
  forecast_time_utc: string | null;
  precip_hour_utc?: string | null;
  risk_level: RiskLevelNum | null;
  risk_label: string;
  wind_base_label: string;
  wind_final_label: string;
  rain_label: string;
  snow_label: string;
  load_escalated: boolean;
  dominant_factor: string;
  reasons: string[];
}

export interface RiskSegmentFeature {
  type: 'Feature';
  properties: {
    risk_level: number;
    risk_label: string;
  };
  geometry: {
    type: 'LineString';
    coordinates: [number, number][];
  };
}

export interface RouteSummary {
  no_travel_miles: number;
  severe_miles: number;
  high_miles: number;
  moderate_miles: number;
  low_miles: number;
  unknown_miles: number;
  has_unknown?: boolean;
  avg_risk_score: number | null;
  max_risk_level: number;
  max_risk_label: string;
  total_miles: number;
  duration_minutes: number;
}

export interface RouteOption {
  id: string;
  name: string;
  via?: string;
  provider: string;
  rank: number;
  recommended: boolean;
  geometry: {
    type: 'LineString';
    coordinates: [number, number][];
  };
  risk_segments: RiskSegmentFeature[];
  checkpoints: Checkpoint[];
  summary: RouteSummary;
}

export interface DepartureWindowOption {
  offset_hours: number;
  departure_utc: string;
  complete_forecast: boolean;
  best_route_id: string;
  best_route_name: string;
  best_summary: RouteSummary;
}

export interface BestDepartureRecommendation {
  recommended_offset_hours: number;
  recommended_departure_utc: string | null;
  improves_safety: boolean;
  avoided_no_travel_miles?: number;
  avoided_severe_miles?: number;
  avoided_high_miles?: number;
  contrast_offset_hours?: number | null;
  contrast_departure_utc?: string | null;
  contrast_summary?: string | null;
  summary: string;
  windows: DepartureWindowOption[];
}

// Tuple: [lat, lon, weight, risk_level, wind_mph, rain_in_hr, snow_in_hr, wind_dir?]
export type HeatmapCell = [number, number, number, number, number, number, number, (number | null)?];

export interface HeatmapHourFrame {
  hour_offset: number;
  timestamp_utc: string;
  cells: HeatmapCell[];
}

export interface HeatmapPayload {
  anchor_utc: string;
  anchor_timezone?: string;
  point_count: number;
  hours: HeatmapHourFrame[];
}

export interface NwsAlert {
  event: string;
  severity: string;
  headline: string;
  area_desc: string;
  ends: string | null;
}

export interface AnalyzeResponse {
  origin: PlaceOption;
  destination: PlaceOption;
  departure_utc: string;
  load_weight_lb: number;
  spacing_miles: 10 | 25 | 50;
  recommended_route_id: string;
  all_routes_no_travel: boolean;
  any_route_unknown?: boolean;
  recommended_has_unknown?: boolean;
  deciding_rule: string;
  explanation: string;
  best_departure?: BestDepartureRecommendation;
  alerts?: NwsAlert[];
  warnings: string[];
  routes: RouteOption[];
  heatmap: HeatmapPayload;
}

export interface AnalyzeRequest {
  origin: string;
  destination: string;
  origin_lat?: number;
  origin_lon?: number;
  dest_lat?: number;
  dest_lon?: number;
  departure_time?: string;
  departure_local?: string;
  load_weight_lb: number;
  spacing_miles: 10 | 25 | 50;
}
