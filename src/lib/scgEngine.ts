/**
 * On-device SCG + GCG (Seismocardiography + Gyrocardiography) DSP engine v2.
 *
 * Research-backed upgrades from peer-reviewed smartphone MCG literature
 * (CardioSignal / Tadi et al. GCG fusion, Shannon Energy AO enveloping,
 * unbiased ACF, and MAD artifact despiking):
 *
 * 1. MAD Artifact Despiking:
 *    - Robustly clamps transient spikes (swallows, micro-twitches, taps)
 *      before filtering so one bump never corrupts the 24s cardiac window.
 * 2. True Multi-Axis SCG + GCG Channel Fusion (not naive magnitude):
 *    - Evaluates accelerometer Z/Y/X (preferring gravity-free linear accel)
 *      and gyroscope X/Y/Z (rotational cardiac recoil — often 2× cleaner
 *      against minor sliding artifacts) separately, weighting only clean
 *      channels by their cardiac spectral SNR.
 * 3. High-Rate Adaptive Bandpass (up to 100 Hz):
 *    - Preserves crisp AO (Aortic Valve Opening) systolic valve harmonics:
 *      2–36 Hz on ≥75 Hz sensors, 5–24 Hz on ≥45 Hz, 0.9–12 Hz on slower devices.
 * 4. Shannon Energy Envelope (SE = -x² · log(x²)):
 *    - Non-linearly amplifies crisp systolic AO impulses while suppressing
 *      low-level chest noise and secondary valve ringing.
 * 5. Unbiased Autocorrelation + Harmonic/Sub-Harmonic Guard:
 *    - Fixes high-BPM lag bias by normalizing by `(n - lag)` and resolves
 *      2× double-counting (e.g. AO + AC peaks per heartbeat).
 * 6. Median-IBI Outlier Filtering + Ensemble Systole→Diastole Template:
 *    - Produces clean Avg IBI, RMSSD, SDNN, Rhythm Regularity (%), and
 *      real-time Respiratory Tilt Rate (0.13–0.48 Hz).
 *
 * Privacy: 100% local in-memory processing; zero sensor bytes leave the device.
 */

export interface ScgSample {
  t: number; // seconds from scan start
  ax: number; // m/s^2 including gravity
  ay: number;
  az: number;
  /** Linear acceleration without gravity (optional — preferred when available) */
  lx?: number;
  ly?: number;
  lz?: number;
  /** Gyroscope rotation rates in deg/s (optional — enables GCG fusion!) */
  gx?: number;
  gy?: number;
  gz?: number;
}

export type ScgHint =
  | 'ok'
  | 'no_sensor'
  | 'dead_sensor'
  | 'too_much_motion'
  | 'not_flat'
  | 'calibrating'
  | 'low_signal';

export interface ScgEstimate {
  elapsedSec: number;
  sampleRateHz: number;
  usedGyroscope: boolean;
  /** Clean sensor channels actually contributing to the fused cardiac envelope */
  fusedChannels: string[];
  /** Human-readable envelope method ('Shannon Energy' | 'Abs Envelope' | 'Low-Band') */
  envelopeMethod: 'Shannon Energy' | 'Abs Envelope' | 'Low-Band';
  /** Number of transient spikes suppressed by MAD despiking in the current window */
  spikesRemoved: number;
  /** True when the phone is physically flat on the sternum (tilt <= 45°) */
  isFlat: boolean;
  /** True when motion energy is below artifact threshold */
  isStill: boolean;
  heartRateBpm: number | null;
  fftHrBpm: number | null;
  acfHrBpm: number | null;
  algorithmsAgree: boolean;
  breathingRateRpm: number | null;
  hrvRmssdMs: number | null;
  sdnnMs: number | null;
  avgIbiMs: number | null;
  minBpm: number | null;
  maxBpm: number | null;
  beatCount: number;
  /** Beat regularity consistency in [0, 100] (derived from outlier-filtered IBI CV) */
  regularityPct: number | null;
  signalQualityPct: number;
  tiltDeg: number;
  motionG: number;
  /** Normalized raw cardiac waveform from best SCG/GCG axis (last ~4.5s) */
  cardiacWave: number[];
  /** Normalized fused Shannon/GCG cardiac envelope (last ~8s) */
  envelopeWave: number[];
  /** Indices into `envelopeWave` corresponding to detected systolic AO beats */
  envelopeBeatIndices: number[];
  /** Ensemble-averaged single heartbeat cycle (Systole -> Diastole, ~0.80s) */
  ensembleCycle: number[];
  /** Individual outlier-filtered IBIs (ms) for cycle-distribution chart */
  ibiSeriesMs: number[];
  /** Normalized chest-wall respiratory wave (last ~12s) */
  breathWave: number[];
  /** Timestamp (seconds from scan start) of the most recent valid detected AO beat */
  lastBeatTimeSec: number | null;
  /** True only when strict anti-false-reading gates pass */
  isReliableLock: boolean;
  hint: ScgHint;
}

const MAX_WINDOW_SEC = 65;
const MIN_HR_WINDOW_SEC = 6.5;
const MIN_RR_WINDOW_SEC = 10;
const MIN_LOCK_SQI = 48;

function mean(arr: number[]): number {
  if (arr.length === 0) return 0;
  let s = 0;
  for (let i = 0; i < arr.length; i++) s += arr[i];
  return s / arr.length;
}

function std(arr: number[], avg = mean(arr)): number {
  if (arr.length < 2) return 0;
  let s = 0;
  for (let i = 0; i < arr.length; i++) {
    const d = arr[i] - avg;
    s += d * d;
  }
  return Math.sqrt(s / arr.length);
}

function median(arr: number[]): number {
  if (arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/** Robust Median Absolute Deviation (MAD) despiker — clamps sudden bumps/swallows. */
function despikeMad(signal: number[], sigmaThreshold = 4.5): { cleaned: number[]; removed: number } {
  if (signal.length < 16) return { cleaned: signal.slice(), removed: 0 };
  const med = median(signal);
  const absDevs = signal.map((v) => Math.abs(v - med));
  const mad = median(absDevs) * 1.4826;
  if (mad < 1e-7) return { cleaned: signal.slice(), removed: 0 };
  const lo = med - sigmaThreshold * mad;
  const hi = med + sigmaThreshold * mad;
  let removed = 0;
  const cleaned = signal.map((v) => {
    if (v < lo) {
      removed += 1;
      return lo;
    }
    if (v > hi) {
      removed += 1;
      return hi;
    }
    return v;
  });
  return { cleaned, removed };
}

function resampleUniform(times: number[], values: number[], targetFs: number): number[] {
  if (times.length < 4) return [];
  const t0 = times[0];
  const tEnd = times[times.length - 1];
  const n = Math.floor((tEnd - t0) * targetFs);
  if (n < 16) return [];

  const out = new Array<number>(n);
  let j = 0;
  for (let i = 0; i < n; i++) {
    const t = t0 + i / targetFs;
    while (j < times.length - 2 && times[j + 1] < t) j++;
    const dt = times[j + 1] - times[j];
    const alpha = dt > 0 ? (t - times[j]) / dt : 0;
    out[i] = values[j] + (values[j + 1] - values[j]) * Math.max(0, Math.min(1, alpha));
  }
  return out;
}

interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

function designLowPassBiquad(fs: number, fc: number): BiquadCoeffs {
  const safeFc = Math.max(0.02, Math.min(fc, fs * 0.44));
  const k = Math.tan((Math.PI * safeFc) / fs);
  const norm = 1 / (1 + Math.SQRT2 * k + k * k);
  const b0 = k * k * norm;
  return {
    b0,
    b1: 2 * b0,
    b2: b0,
    a1: 2 * (k * k - 1) * norm,
    a2: (1 - Math.SQRT2 * k + k * k) * norm,
  };
}

function designHighPassBiquad(fs: number, fc: number): BiquadCoeffs {
  const safeFc = Math.max(0.02, Math.min(fc, fs * 0.44));
  const k = Math.tan((Math.PI * safeFc) / fs);
  const norm = 1 / (1 + Math.SQRT2 * k + k * k);
  return {
    b0: norm,
    b1: -2 * norm,
    b2: norm,
    a1: 2 * (k * k - 1) * norm,
    a2: (1 - Math.SQRT2 * k + k * k) * norm,
  };
}

function applyBiquad(signal: number[], c: BiquadCoeffs): number[] {
  const out = new Array<number>(signal.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < signal.length; i++) {
    const x0 = signal[i];
    const y0 = c.b0 * x0 + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
    out[i] = y0;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
  }
  return out;
}

function butterworthBandpassZeroPhase(
  signal: number[],
  fs: number,
  lowHz: number,
  highHz: number
): number[] {
  if (signal.length < 16) return signal.slice();
  const avg = mean(signal);
  const centered = signal.map((v) => v - avg);
  const hp = designHighPassBiquad(fs, lowHz);
  const lp = designLowPassBiquad(fs, Math.min(highHz, fs * 0.43));
  const fwd = applyBiquad(applyBiquad(centered, hp), lp);
  const rev = [...fwd].reverse();
  const back = applyBiquad(applyBiquad(rev, hp), lp);
  return back.reverse();
}

/**
 * Normalized Shannon Energy operator: SE(x) = -x² · ln(x²).
 * Amplifies high-energy systolic AO complexes while suppressing baseline murmur/noise.
 * Mapped through a short smoothing low-pass + cardiac bandpass for clean beat detection.
 */
function shannonEnergyEnvelope(cardiac: number[], fs: number): number[] {
  const n = cardiac.length;
  if (n < 16) return cardiac.slice();
  let maxAbs = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.abs(cardiac[i]);
    if (a > maxAbs) maxAbs = a;
  }
  if (maxAbs < 1e-8) return new Array<number>(n).fill(0);

  // Soft scale into (0, ~0.62] so -x^2 * ln(x^2) stays strictly positive and monotonic up to peak
  const scale = maxAbs * 1.45;
  const se = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const xNorm = Math.min(0.606, Math.abs(cardiac[i]) / scale);
    const x2 = xNorm * xNorm;
    se[i] = x2 > 1e-9 ? -x2 * Math.log(x2) : 0;
  }

  return normalizeForPlot(butterworthBandpassZeroPhase(se, fs, 0.72, 2.85));
}

function applyHamming(signal: number[]): number[] {
  const n = signal.length;
  if (n < 2) return signal;
  return signal.map((v, i) => v * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (n - 1))));
}

function analyzeSpectrum(
  signal: number[],
  fs: number,
  minHz: number,
  maxHz: number,
  stepHz: number
): { peakHz: number; snrRatio: number; powerAt: (hz: number) => number } {
  const windowed = applyHamming(signal);
  const n = windowed.length;
  const powers: number[] = [];
  const freqs: number[] = [];
  let bestIdx = 0;
  let bestPower = -1;
  let sumPower = 0;

  for (let hz = minHz; hz <= maxHz + 1e-6; hz += stepHz) {
    let re = 0;
    let im = 0;
    const w = (2 * Math.PI * hz) / fs;
    for (let k = 0; k < n; k++) {
      const ang = w * k;
      re += windowed[k] * Math.cos(ang);
      im -= windowed[k] * Math.sin(ang);
    }
    const power = (re * re + im * im) / (n * n);
    powers.push(power);
    freqs.push(hz);
    sumPower += power;
    if (power > bestPower) {
      bestPower = power;
      bestIdx = powers.length - 1;
    }
  }

  let peakHz = freqs[bestIdx] ?? minHz;
  if (bestIdx > 0 && bestIdx < powers.length - 1) {
    const a = powers[bestIdx - 1];
    const b = powers[bestIdx];
    const c = powers[bestIdx + 1];
    const denom = a - 2 * b + c;
    if (Math.abs(denom) > 1e-12) {
      const delta = Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / denom));
      peakHz = freqs[bestIdx] + delta * stepHz;
    }
  }

  // Exclude main peak lobe (+/- 0.14 Hz) when estimating background noise floor
  let noiseSum = 0;
  let noiseCnt = 0;
  for (let i = 0; i < powers.length; i++) {
    if (Math.abs(freqs[i] - peakHz) > 0.14) {
      noiseSum += powers[i];
      noiseCnt += 1;
    }
  }
  const avgNoise = noiseCnt > 0 ? noiseSum / noiseCnt : sumPower / Math.max(1, powers.length);
  const snrRatio = avgNoise > 1e-12 ? bestPower / avgNoise : 0;

  const powerAt = (hz: number) => {
    if (hz < minHz || hz > maxHz || freqs.length === 0) return 0;
    const idx = Math.max(0, Math.min(powers.length - 1, Math.round((hz - minHz) / stepHz)));
    return powers[idx] ?? 0;
  };

  return { peakHz, snrRatio, powerAt };
}

/**
 * Unbiased normalized autocorrelation (divides by overlap length `n - lag`)
 * so higher BPMs don't get artificially favored over lower BPMs.
 */
function estimateHrByAutocorrelation(
  signal: number[],
  fs: number,
  minBpm = 44,
  maxBpm = 175
): { bpm: number | null; strength: number } {
  const n = signal.length;
  const minLag = Math.max(2, Math.floor((fs * 60) / maxBpm));
  const maxLag = Math.min(Math.floor(n * 0.58), Math.ceil((fs * 60) / minBpm));
  if (maxLag <= minLag + 2) return { bpm: null, strength: 0 };

  const avg = mean(signal);
  const centered = signal.map((v) => v - avg);
  let r0 = 0;
  for (let i = 0; i < n; i++) r0 += centered[i] * centered[i];
  if (r0 < 1e-10) return { bpm: null, strength: 0 };
  const var0 = r0 / n;

  let bestLag = minLag;
  let bestCorr = -1;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let sum = 0;
    const limit = n - lag;
    for (let i = 0; i < limit; i++) sum += centered[i] * centered[i + lag];
    const normCorr = (sum / limit) / var0;
    if (normCorr > bestCorr) {
      bestCorr = normCorr;
      bestLag = lag;
    }
  }

  if (bestCorr < 0.16) return { bpm: null, strength: Math.max(0, bestCorr) };
  return { bpm: Math.round((fs * 60) / bestLag), strength: Math.min(1, bestCorr) };
}

function detectSystolicBeats(envelope: number[], fs: number, expectedBpm: number): number[] {
  const avg = mean(envelope);
  const s = std(envelope, avg);
  if (s < 1e-8) return [];

  const minGap = Math.max(
    Math.floor(fs * 0.34),
    Math.floor((fs * 60) / Math.max(55, expectedBpm * 1.4))
  );
  const threshold = avg + s * 0.42;

  const peaks: number[] = [];
  let lastIdx = -minGap;
  for (let i = 2; i < envelope.length - 2; i++) {
    if (
      envelope[i] > threshold &&
      envelope[i] >= envelope[i - 1] &&
      envelope[i] > envelope[i + 1] &&
      envelope[i] > envelope[i - 2] &&
      envelope[i] > envelope[i + 2] &&
      i - lastIdx >= minGap
    ) {
      peaks.push(i);
      lastIdx = i;
    }
  }
  return peaks;
}

function computeCycleStats(peaks: number[], fs: number): {
  ibis: number[];
  avgIbiMs: number | null;
  rmssdMs: number | null;
  sdnnMs: number | null;
  minBpm: number | null;
  maxBpm: number | null;
  regularityPct: number | null;
} {
  if (peaks.length < 4) {
    return {
      ibis: [],
      avgIbiMs: null,
      rmssdMs: null,
      sdnnMs: null,
      minBpm: null,
      maxBpm: null,
      regularityPct: null,
    };
  }

  const rawIbis: number[] = [];
  for (let i = 1; i < peaks.length; i++) {
    const dtMs = ((peaks[i] - peaks[i - 1]) / fs) * 1000;
    if (dtMs >= 350 && dtMs <= 1380) rawIbis.push(Math.round(dtMs));
  }
  if (rawIbis.length < 3) {
    return {
      ibis: rawIbis,
      avgIbiMs: null,
      rmssdMs: null,
      sdnnMs: null,
      minBpm: null,
      maxBpm: null,
      regularityPct: null,
    };
  }

  // Median-IBI outlier rejection so one missed beat doesn't corrupt HRV/regularity
  const medIbi = median(rawIbis);
  const ibis = rawIbis.filter((d) => d >= medIbi * 0.68 && d <= medIbi * 1.42);
  if (ibis.length < 3) {
    return {
      ibis: rawIbis,
      avgIbiMs: null,
      rmssdMs: null,
      sdnnMs: null,
      minBpm: null,
      maxBpm: null,
      regularityPct: null,
    };
  }

  const avgIbi = mean(ibis);
  const sdnn = std(ibis, avgIbi);
  const cv = avgIbi > 0 ? sdnn / avgIbi : 1;
  const regularityPct = Math.max(0, Math.min(100, Math.round((1 - cv * 2.15) * 100)));

  const sqDiffs: number[] = [];
  for (let i = 1; i < ibis.length; i++) {
    const diff = ibis[i] - ibis[i - 1];
    if (Math.abs(diff) <= 240) sqDiffs.push(diff * diff);
  }

  const rmssd = sqDiffs.length >= 3 ? Math.round(Math.sqrt(mean(sqDiffs))) : null;
  const instBpms = ibis.map((d) => Math.round(60_000 / d));

  return {
    ibis,
    avgIbiMs: Math.round(avgIbi),
    rmssdMs: rmssd !== null && rmssd >= 10 && rmssd <= 180 ? rmssd : null,
    sdnnMs: sdnn >= 5 && sdnn <= 250 ? Math.round(sdnn) : null,
    minBpm: Math.min(...instBpms),
    maxBpm: Math.max(...instBpms),
    regularityPct,
  };
}

/** Ensemble-averages individual cardiac cycles (Systole -> Diastole) around detected AO beats. */
function buildEnsembleCycle(cardiac: number[], peaks: number[], fs: number): number[] {
  const pre = Math.round(fs * 0.16);
  const post = Math.round(fs * 0.64);
  const len = pre + post;
  if (peaks.length < 3 || cardiac.length < len) return [];

  const acc = new Array<number>(len).fill(0);
  let count = 0;
  for (const p of peaks) {
    if (p - pre < 0 || p + post >= cardiac.length) continue;
    for (let k = 0; k < len; k++) {
      acc[k] += cardiac[p - pre + k];
    }
    count += 1;
  }
  if (count < 3) return [];
  return normalizeForPlot(acc.map((v) => v / count));
}

function normalizeForPlot(arr: number[]): number[] {
  if (arr.length === 0) return [];
  const avg = mean(arr);
  const s = std(arr, avg) || 1;
  return arr.map((v) => Math.max(-2.5, Math.min(2.5, (v - avg) / s)));
}

function downsampleForPlot(arr: number[], maxPoints = 200): { values: number[]; ratio: number } {
  if (arr.length <= maxPoints) return { values: arr, ratio: 1 };
  const ratio = arr.length / maxPoints;
  const out: number[] = [];
  for (let i = 0; i < maxPoints; i++) {
    out.push(arr[Math.floor(i * ratio)]);
  }
  return { values: out, ratio };
}

interface ChannelCandidate {
  name: string;
  isGyro: boolean;
  cardiac: number[];
  envShannon: number[];
  envAbs: number[];
  snr: number;
  bestEnv: number[];
  usedShannon: boolean;
}

export class RespiraScgEngine {
  private samples: ScgSample[] = [];
  private smoothedHr: number | null = null;
  private smoothedRr: number | null = null;
  private smoothedHrv: number | null = null;
  private candidateHr: number | null = null;
  private candidateStreak = 0;
  private badQualityFrames = 0;
  private lastEstimate: ScgEstimate = this.emptyEstimate('calibrating');

  reset(): void {
    this.samples = [];
    this.smoothedHr = null;
    this.smoothedRr = null;
    this.smoothedHrv = null;
    this.candidateHr = null;
    this.candidateStreak = 0;
    this.badQualityFrames = 0;
    this.lastEstimate = this.emptyEstimate('calibrating');
  }

  emptyEstimate(hint: ScgHint): ScgEstimate {
    return {
      elapsedSec: 0,
      sampleRateHz: 0,
      usedGyroscope: false,
      fusedChannels: [],
      envelopeMethod: 'Shannon Energy',
      spikesRemoved: 0,
      isFlat: false,
      isStill: true,
      heartRateBpm: null,
      fftHrBpm: null,
      acfHrBpm: null,
      algorithmsAgree: false,
      breathingRateRpm: null,
      hrvRmssdMs: null,
      sdnnMs: null,
      avgIbiMs: null,
      minBpm: null,
      maxBpm: null,
      beatCount: 0,
      regularityPct: null,
      signalQualityPct: 0,
      tiltDeg: 0,
      motionG: 0,
      cardiacWave: [],
      envelopeWave: [],
      envelopeBeatIndices: [],
      ensembleCycle: [],
      ibiSeriesMs: [],
      breathWave: [],
      lastBeatTimeSec: null,
      isReliableLock: false,
      hint,
    };
  }

  pushSample(sample: ScgSample): void {
    this.samples.push(sample);
    const cutoff = sample.t - MAX_WINDOW_SEC;
    while (this.samples.length > 0 && this.samples[0].t < cutoff) {
      this.samples.shift();
    }
  }

  compute(): ScgEstimate {
    if (this.samples.length < 15) return this.emptyEstimate('calibrating');

    const latest = this.samples[this.samples.length - 1];
    const elapsedSec = latest.t - this.samples[0].t;
    const rawFs = elapsedSec > 0.4 ? (this.samples.length - 1) / elapsedSec : 0;
    const sampleRateHz = Math.round(rawFs);

    const gMag = Math.sqrt(latest.ax * latest.ax + latest.ay * latest.ay + latest.az * latest.az);
    const tiltDeg =
      gMag > 2 ? Math.round((Math.acos(Math.min(1, Math.abs(latest.az) / gMag)) * 180) / Math.PI) : 0;
    const isFlat = tiltDeg <= 50;

    const recentSlice = this.samples.slice(-30);
    const recentX = recentSlice.map((s) => s.ax);
    const recentY = recentSlice.map((s) => s.ay);
    const recentZ = recentSlice.map((s) => s.az);
    const totalRecentStd = std(recentX) + std(recentY) + std(recentZ);

    if (elapsedSec > 1.5 && totalRecentStd < 0.0005) {
      return { ...this.emptyEstimate('dead_sensor'), elapsedSec, sampleRateHz, tiltDeg, isFlat };
    }

    const motionG =
      Math.round(
        (Math.sqrt(std(recentX) ** 2 + std(recentY) ** 2 + std(recentZ) ** 2) / 9.81) * 1000
      ) / 1000;
    const isStill = motionG <= 0.08;

    if (tiltDeg > 68 && elapsedSec > 1.5) {
      this.smoothedHr = null;
      this.smoothedRr = null;
      this.smoothedHrv = null;
      return {
        ...this.emptyEstimate('not_flat'),
        elapsedSec,
        sampleRateHz,
        tiltDeg,
        motionG,
        isFlat: false,
        isStill,
      };
    }

    if (motionG > 0.14) {
      this.smoothedHr = null;
      this.smoothedRr = null;
      this.smoothedHrv = null;
      return {
        ...this.emptyEstimate('too_much_motion'),
        elapsedSec,
        sampleRateHz,
        tiltDeg,
        motionG,
        isFlat,
        isStill: false,
      };
    }

    if (elapsedSec < MIN_HR_WINDOW_SEC || rawFs < 15) {
      return {
        ...this.emptyEstimate('calibrating'),
        elapsedSec,
        sampleRateHz,
        tiltDeg,
        motionG,
        isFlat,
        isStill,
      };
    }

    // Preserve full native sampling rate up to 100 Hz for sharp AO valve harmonics
    const fs = Math.max(20, Math.min(100, Math.round(rawFs)));
    const analysisSamples =
      elapsedSec > 24 ? this.samples.filter((s) => s.t >= latest.t - 24) : this.samples;
    const times = analysisSamples.map((s) => s.t);

    const axU = resampleUniform(times, analysisSamples.map((s) => s.ax), fs);
    const ayU = resampleUniform(times, analysisSamples.map((s) => s.ay), fs);
    const azU = resampleUniform(times, analysisSamples.map((s) => s.az), fs);
    if (azU.length < fs * 5) {
      return {
        ...this.emptyEstimate('calibrating'),
        elapsedSec,
        sampleRateHz,
        tiltDeg,
        motionG,
        isFlat,
        isStill,
      };
    }

    // Adaptive bandpass based on real hardware sampling rate
    const scgLow = fs >= 70 ? 2.5 : fs >= 42 ? 4.5 : 0.9;
    const scgHigh = fs >= 70 ? Math.min(36.0, fs * 0.41) : fs >= 42 ? Math.min(24.0, fs * 0.42) : Math.min(12.0, fs * 0.4);

    // Prefer gravity-free linear acceleration when browser reports non-null x/y/z
    const hasLinear = analysisSamples.filter(
      (s) => typeof s.lx === 'number' && typeof s.ly === 'number' && typeof s.lz === 'number'
    ).length > analysisSamples.length * 0.85;

    const linZ = hasLinear ? resampleUniform(times, analysisSamples.map((s) => s.lz ?? 0), fs) : azU;
    const linY = hasLinear ? resampleUniform(times, analysisSamples.map((s) => s.ly ?? 0), fs) : ayU;
    const linX = hasLinear ? resampleUniform(times, analysisSamples.map((s) => s.lx ?? 0), fs) : axU;

    const rawChannels: Array<{ name: string; isGyro: boolean; sig: number[] }> = [
      { name: 'SCG-Z', isGyro: false, sig: linZ },
      { name: 'SCG-Y', isGyro: false, sig: linY },
      { name: 'SCG-X', isGyro: false, sig: linX },
    ];

    // Individual GCG gyroscope axes (ω_x & ω_y capture strongest rotational cardiac recoil!)
    const hasGyro =
      analysisSamples.filter(
        (s) => typeof s.gx === 'number' && typeof s.gy === 'number' && typeof s.gz === 'number'
      ).length >
      analysisSamples.length * 0.85;

    if (hasGyro) {
      const gxU = resampleUniform(times, analysisSamples.map((s) => s.gx ?? 0), fs);
      const gyU = resampleUniform(times, analysisSamples.map((s) => s.gy ?? 0), fs);
      const gzU = resampleUniform(times, analysisSamples.map((s) => s.gz ?? 0), fs);
      if (std(gyU) > 0.004) rawChannels.push({ name: 'GCG-Y', isGyro: true, sig: gyU });
      if (std(gxU) > 0.004) rawChannels.push({ name: 'GCG-X', isGyro: true, sig: gxU });
      if (std(gzU) > 0.004) rawChannels.push({ name: 'GCG-Z', isGyro: true, sig: gzU });
    }

    // Filter, despike, Shannon-envelope, and score each axis independently
    let spikesRemoved = 0;
    const evaluated: ChannelCandidate[] = [];
    for (const ch of rawChannels) {
      const { cleaned, removed } = despikeMad(ch.sig, 4.5);
      if (ch.name === 'SCG-Z' || ch.name === 'GCG-Y') spikesRemoved += removed;

      const cardiac = butterworthBandpassZeroPhase(cleaned, fs, scgLow, scgHigh);
      const envShannon = shannonEnergyEnvelope(cardiac, fs);
      const envAbs = normalizeForPlot(
        butterworthBandpassZeroPhase(cardiac.map((v) => Math.abs(v)), fs, 0.72, 2.85)
      );

      const sSpec = analyzeSpectrum(envShannon, fs, 0.72, 2.9, 0.02);
      const aSpec = analyzeSpectrum(envAbs, fs, 0.72, 2.9, 0.02);
      const usedShannon = sSpec.snrRatio >= aSpec.snrRatio * 0.92;
      evaluated.push({
        name: ch.name,
        isGyro: ch.isGyro,
        cardiac,
        envShannon,
        envAbs,
        snr: usedShannon ? sSpec.snrRatio : aSpec.snrRatio,
        bestEnv: usedShannon ? envShannon : envAbs,
        usedShannon,
      });
    }

    // Sort by spectral cardiac SNR and fuse top clean channels (up to 3)
    evaluated.sort((a, b) => b.snr - a.snr);
    const bestCh = evaluated[0];
    const cleanChs = evaluated.filter((c, i) => i === 0 || (i < 3 && c.snr >= Math.max(2.6, bestCh.snr * 0.55)));
    const usedGyroscope = cleanChs.some((c) => c.isGyro);
    const fusedChannels = cleanChs.map((c) => c.name);

    const weightSum = cleanChs.reduce((acc, c) => acc + Math.max(0.5, c.snr), 0);
    const envLen = bestCh.bestEnv.length;
    const fusedEnvelope = new Array<number>(envLen).fill(0);
    for (const c of cleanChs) {
      const w = Math.max(0.5, c.snr) / weightSum;
      for (let i = 0; i < envLen; i++) {
        fusedEnvelope[i] += (c.bestEnv[i] ?? 0) * w;
      }
    }
    const normFusedEnv = normalizeForPlot(fusedEnvelope);

    // Compare fused multi-axis envelope against low-band direct SCG-Z (fallback for gentle sensors)
    const directLow = butterworthBandpassZeroPhase(despikeMad(linZ, 4.5).cleaned, fs, 0.72, 2.85);
    const envSpec = analyzeSpectrum(normFusedEnv, fs, 0.72, 2.9, 0.02);
    const directSpec = analyzeSpectrum(directLow, fs, 0.72, 2.9, 0.02);

    const useEnvelope = envSpec.snrRatio >= directSpec.snrRatio * 0.88;
    const chosenBvp = useEnvelope ? normFusedEnv : normalizeForPlot(directLow);
    const fftSpec = useEnvelope ? envSpec : directSpec;
    const envelopeMethod: ScgEstimate['envelopeMethod'] = !useEnvelope
      ? 'Low-Band'
      : bestCh.usedShannon
      ? 'Shannon Energy'
      : 'Abs Envelope';

    let fftHrBpm = Math.round(fftSpec.peakHz * 60);
    const acf = estimateHrByAutocorrelation(chosenBvp, fs, 44, 175);
    const acfHrBpm = acf.bpm;

    // Harmonic / sub-harmonic protection: if FFT picks ~2× ACF (e.g. AO + AC peaks per beat),
    // verify whether fundamental 0.5× frequency has meaningful energy and prefer it.
    if (acfHrBpm !== null && fftHrBpm > 108 && Math.abs(fftHrBpm / 2 - acfHrBpm) <= 10) {
      const halfPower = fftSpec.powerAt(fftSpec.peakHz / 2);
      const peakPower = fftSpec.powerAt(fftSpec.peakHz);
      if (peakPower > 0 && halfPower >= peakPower * 0.28) {
        fftHrBpm = Math.round(fftHrBpm / 2);
      }
    }

    const diffBpm = acfHrBpm !== null ? Math.abs(fftHrBpm - acfHrBpm) : 99;
    const algorithmsAgree = acfHrBpm !== null && diffBpm <= 9;
    const fusedHr = algorithmsAgree
      ? Math.round(fftHrBpm * 0.58 + (acfHrBpm as number) * 0.42)
      : fftHrBpm;

    // Anti-false-reading gate 1: physical micro-vibration floor
    const rawCardiacStd = std(bestCh.cardiac);
    const hasRealMicroVibration = rawCardiacStd >= 0.0022 || usedGyroscope;

    let sqi = Math.round(((fftSpec.snrRatio - 2.3) / 6.0) * 70 + acf.strength * 38);
    if (usedGyroscope) sqi += 6;
    if (cleanChs.length >= 2) sqi += 4;
    if (algorithmsAgree) sqi += 16;
    else if (acfHrBpm !== null && diffBpm > 18) sqi -= 28;
    else if (acfHrBpm === null) sqi -= 18;
    if (!hasRealMicroVibration) sqi = Math.min(sqi, 20);
    sqi = Math.max(0, Math.min(100, sqi));

    // Anti-false-reading gate 2: consensus OR strong SNR + ACF periodicity
    const strongConsensus =
      hasRealMicroVibration &&
      sqi >= MIN_LOCK_SQI &&
      (algorithmsAgree || (fftSpec.snrRatio >= 5.0 && acf.strength >= 0.3));

    // Anti-false-reading gate 3: jump guard & streak confirmation
    if (strongConsensus) {
      this.badQualityFrames = 0;
      if (this.smoothedHr === null) {
        if (this.candidateHr !== null && Math.abs(this.candidateHr - fusedHr) <= 10) {
          this.candidateStreak += 1;
          if (this.candidateStreak >= 2) {
            this.smoothedHr = Math.round((this.candidateHr + fusedHr) / 2);
            this.candidateHr = null;
            this.candidateStreak = 0;
          }
        } else {
          this.candidateHr = fusedHr;
          this.candidateStreak = 1;
        }
      } else if (Math.abs(fusedHr - this.smoothedHr) <= 22) {
        this.smoothedHr = Math.round(this.smoothedHr * 0.72 + fusedHr * 0.28);
        this.candidateHr = null;
        this.candidateStreak = 0;
      } else {
        if (this.candidateHr !== null && Math.abs(this.candidateHr - fusedHr) <= 8) {
          this.candidateStreak += 1;
          if (this.candidateStreak >= 3) {
            this.smoothedHr = fusedHr;
            this.candidateHr = null;
            this.candidateStreak = 0;
          }
        } else {
          this.candidateHr = fusedHr;
          this.candidateStreak = 1;
        }
      }
    } else {
      this.badQualityFrames += 1;
      if (this.badQualityFrames >= 6 || sqi < 22) {
        this.smoothedHr = null;
        this.smoothedHrv = null;
        this.candidateHr = null;
        this.candidateStreak = 0;
      }
    }

    // 3. Systolic beat markers, outlier-filtered IBIs, HRV & Ensemble Cycle
    const allPeaks =
      this.smoothedHr !== null ? detectSystolicBeats(chosenBvp, fs, this.smoothedHr) : [];
    const cycleStats = computeCycleStats(allPeaks, fs);
    const regularityOk = cycleStats.regularityPct === null || cycleStats.regularityPct >= 38;
    const isReliableLock =
      this.smoothedHr !== null && strongConsensus && regularityOk && allPeaks.length >= 4;

    if (cycleStats.rmssdMs !== null && isReliableLock) {
      this.smoothedHrv =
        this.smoothedHrv === null
          ? cycleStats.rmssdMs
          : Math.round(this.smoothedHrv * 0.7 + cycleStats.rmssdMs * 0.3);
    } else if (!this.smoothedHr) {
      this.smoothedHrv = null;
    }

    const lastBeatTimeSec =
      allPeaks.length > 0 && times.length > 0
        ? times[0] + allPeaks[allPeaks.length - 1] / fs
        : null;

    const ensembleCycle = buildEnsembleCycle(normalizeForPlot(bestCh.cardiac), allPeaks, fs);

    const envTailLen = Math.min(chosenBvp.length, fs * 8);
    const envStartIdx = chosenBvp.length - envTailLen;
    const envPlot = downsampleForPlot(chosenBvp.slice(envStartIdx), 200);
    const envelopeBeatIndices = allPeaks
      .filter((p) => p >= envStartIdx)
      .map((p) => Math.min(envPlot.values.length - 1, Math.round((p - envStartIdx) / envPlot.ratio)));

    // 4. Respiratory rate from highest-SNR gravity-tilt axis (0.13–0.48 Hz)
    let breathWave: number[] = [];
    if (elapsedSec >= MIN_RR_WINDOW_SEC) {
      const rx = butterworthBandpassZeroPhase(axU, fs, 0.13, 0.48);
      const ry = butterworthBandpassZeroPhase(ayU, fs, 0.13, 0.48);
      const rz = butterworthBandpassZeroPhase(azU, fs, 0.13, 0.48);
      const sx = analyzeSpectrum(rx, fs, 0.13, 0.48, 0.01);
      const sy = analyzeSpectrum(ry, fs, 0.13, 0.48, 0.01);
      const sz = analyzeSpectrum(rz, fs, 0.13, 0.48, 0.01);

      let bestResp = sz;
      let bestWave = rz;
      if (sy.snrRatio > bestResp.snrRatio) {
        bestResp = sy;
        bestWave = ry;
      }
      if (sx.snrRatio > bestResp.snrRatio) {
        bestResp = sx;
        bestWave = rx;
      }
      const rawRr = Math.round(bestResp.peakHz * 60);
      if (bestResp.snrRatio >= 2.2) {
        this.smoothedRr =
          this.smoothedRr === null ? rawRr : Math.round(this.smoothedRr * 0.72 + rawRr * 0.28);
      }
      breathWave = downsampleForPlot(
        normalizeForPlot(bestWave.slice(-Math.min(bestWave.length, fs * 12))),
        200
      ).values;
    }

    const cardiacPlot = downsampleForPlot(
      normalizeForPlot(bestCh.cardiac.slice(-Math.min(bestCh.cardiac.length, fs * 4.5))),
      200
    ).values;

    const estimate: ScgEstimate = {
      elapsedSec,
      sampleRateHz,
      usedGyroscope,
      fusedChannels,
      envelopeMethod,
      spikesRemoved,
      isFlat,
      isStill,
      heartRateBpm: this.smoothedHr,
      fftHrBpm,
      acfHrBpm,
      algorithmsAgree,
      breathingRateRpm: this.smoothedRr,
      hrvRmssdMs: this.smoothedHrv,
      sdnnMs: cycleStats.sdnnMs,
      avgIbiMs: cycleStats.avgIbiMs,
      minBpm: cycleStats.minBpm,
      maxBpm: cycleStats.maxBpm,
      beatCount: allPeaks.length,
      regularityPct: cycleStats.regularityPct,
      signalQualityPct: sqi,
      tiltDeg,
      motionG,
      cardiacWave: cardiacPlot,
      envelopeWave: envPlot.values,
      envelopeBeatIndices,
      ensembleCycle,
      ibiSeriesMs: cycleStats.ibis.slice(-24),
      breathWave,
      lastBeatTimeSec,
      isReliableLock,
      hint: isReliableLock ? 'ok' : 'low_signal',
    };

    this.lastEstimate = estimate;
    return estimate;
  }

  getLastEstimate(): ScgEstimate {
    return this.lastEstimate;
  }
}
