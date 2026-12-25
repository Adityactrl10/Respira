export type SoundLabel =
  | 'cough'
  | 'throat_clear'
  | 'sneeze'
  | 'wheeze'
  | 'speech'
  | 'silence';

export type AudioEngineStatus = 'idle' | 'loading' | 'yamnet' | 'heuristic';

export interface CoughEvent {
  id: string;
  /** Epoch milliseconds */
  timestamp: number;
  /** Classifier confidence in [0, 1] */
  confidence: number;
  /** Source of the event */
  source: 'live' | 'esp32';
  /** Acoustic label */
  label: 'cough' | 'throat_clear';
  /** User correction: true = confirmed real cough, false = marked false positive, undefined = unreviewed */
  isConfirmed?: boolean;
}

export interface CoughBout {
  id: string;
  startTime: number;
  endTime: number;
  eventCount: number;
  peakConfidence: number;
  isNighttime: boolean;
}

export type TriggerTag =
  | 'Air pollution'
  | 'Cold weather'
  | 'Dust or allergens'
  | 'Exercise'
  | 'Pollen'
  | 'Smoke';

export interface CheckInEntry {
  id: string;
  timestamp: number;
  /** 1 = all of the time (worst), 5 = none (best) */
  frequencyScore: number;
  /** 1 = all of the time (worst), 5 = none (best) */
  sleepDisruptionScore: number;
  /** 1 = all of the time (worst), 5 = none (best) */
  dailyTaskImpactScore: number;
  /** 1 = none of the time (worst), 5 = all of the time (best) */
  energyScore: number;
  triggers: TriggerTag[];
  tookMedication: boolean;
  notes: string;
}

export interface DailyAirQuality {
  /** Local YYYY-MM-DD key */
  dateKey: string;
  pm25: number;
  pm10: number;
  humidity: number;
  temperatureC: number;
  usAqi: number;
  source: 'live';
  cityLabel: string;
}

export interface OutdoorWindow {
  startIso: string;
  endIso: string;
  avgPm25: number;
  avgAqi: number;
  avgHumidity: number;
}

export interface AirQualityForecast {
  cityLabel: string;
  peakPm25: number;
  peakAqi: number;
  peakTimeIso: string;
  avgHumidity: number;
  riskLevel: 'Low' | 'Moderate' | 'High';
  fetchedAt: number;
  bestWindow?: OutdoorWindow;
  worstWindow?: OutdoorWindow;
}

export interface BlowTestReading {
  id: string;
  timestamp: number;
  /** Forced exhalation duration in seconds */
  durationSec: number;
  /** Normalized peak broadband airflow energy score (0–100 relative) */
  peakEnergy: number;
  /** Airflow composite force index (duration × peak energy, arbitrary relative units) */
  airflowScore: number;
  /** High-band vs wheeze-band ratio (0–100%; higher = smoother broadband blow) */
  wheezeRatioPct: number;
  /** Decay smoothness index (0–100) */
  decayIndex: number;
  /** Relative % compared to user's personal baseline (100 = matches baseline) */
  relativePct: number | null;
  /** User marked this as their healthy personal baseline blow */
  isBaseline: boolean;
  notes: string;
}

export interface InhalerReliefStats {
  pairedDoses: number;
  totalRescueDoses: number;
  avgPreBoutsPerHr: number | null;
  avgPostBoutsPerHr: number | null;
  reductionPct: number | null;
  avgQuietMin: number | null;
}

export interface PeakFlowReading {
  id: string;
  timestamp: number;
  /** Peak Expiratory Flow in L/min */
  valueLpm: number;
  notes: string;
}

export type ActionZone = 'green' | 'yellow' | 'red';

export interface ActionPlanStatus {
  zone: ActionZone;
  label: string;
  headline: string;
  steps: string[];
  actScore: number | null; // 5-25 ACT-inspired control score
  actLabel: string;
  latestPefPct: number | null;
}

export interface RawAudioPrediction {
  categoryName: string;
  score: number;
}

export interface LiveClassification {
  label: SoundLabel;
  confidence: number;
  probabilities: Record<SoundLabel, number>;
  rmsEnergy: number;
  /** Normalized mic volume meter in [0, 1] */
  inputLevel: number;
  /** Ratio of current RMS vs ambient noise floor */
  snr: number;
  centroidHz: number;
  engineMode: 'yamnet' | 'heuristic';
  /** True when short cough impulse + ML probability combined to confirm detection */
  burstConfirmed: boolean;
  topRawClasses: RawAudioPrediction[];
  timestamp: number;
}

export interface PatientProfile {
  name: string;
  age: number;
  condition: string;
  sleepStartHour: number;
  sleepEndHour: number;
  city: string;
  /** Personal best Peak Expiratory Flow in L/min (for Green/Yellow/Red zone thresholds) */
  personalBestPefLpm?: number;
  /** Emergency contact phone number (for quick call in Yellow/Red zone) */
  emergencyContact?: string;
}

export interface RedFlagAlert {
  id: string;
  severity: 'warning' | 'critical';
  title: string;
  detail: string;
  recommendation: string;
}

export interface FlareRiskSummary {
  score: number; // 0-100
  level: 'Low' | 'Moderate' | 'Elevated' | 'High';
  reasons: string[];
}

export interface PeriodReport {
  title: string;
  currentCount: number;
  previousCount: number;
  currentBouts: number;
  percentageChange: number;
  peakWindow: string;
  nighttimeSharePct: number;
}

export interface VitalsReading {
  id: string;
  timestamp: number;
  /** Resting heart rate in beats per minute */
  heartRateBpm: number;
  /** Breathing / respiratory rate in breaths per minute */
  breathingRateRpm: number;
  /** Heart rate variability (RMSSD in milliseconds, 0 if unavailable) */
  hrvRmssdMs?: number;
  /** Standard deviation of NN intervals (SDNN in ms) */
  sdnnMs?: number;
  /** Average cardiac cycle length (IBI in ms) */
  avgIbiMs?: number;
  /** Total detected beats in the scan */
  beatCount?: number;
  /** Signal Quality Index in [0, 100] */
  signalQualityPct: number;
  /** Scan duration in seconds */
  durationSec: number;
  /** Actual measured accelerometer sampling rate (Hz) */
  sampleRateHz?: number;
  /** True when gyroscope (GCG) fused with accelerometer (SCG) */
  usedGyroscope?: boolean;
  /** Method identifier */
  method: 'scg' | 'scg-gcg' | 'finger-ppg';
}

export type MedicationDoseType = 'rescue' | 'controller';

export interface InhalerLog {
  id: string;
  timestamp: number;
  doseType: MedicationDoseType;
  puffs: number;
  notes: string;
}

export interface CoughFreeGap {
  startTime: number;
  endTime: number;
  durationMs: number;
}

export type NavTab =
  | 'summary'
  | 'tracker'
  | 'vitals'
  | 'inhaler'
  | 'report'
  | 'settings';
