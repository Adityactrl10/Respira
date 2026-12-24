/**
 * On-device contactless rPPG (remote photoplethysmography) engine.
 *
 * Implements the Plane-Orthogonal-to-Skin (POS) algorithm (Wang et al., IEEE TBME 2017)
 * directly on mean RGB values sampled from the forehead/upper-face ROI of a webcam stream.
 *
 * - Heart Rate (BPM): spectral peak in [0.8 Hz, 3.0 Hz] (48–180 BPM)
 * - Breathing Rate (RPM): low-frequency respiratory baseline/envelope peak in [0.13 Hz, 0.5 Hz] (8–30 BPM)
 * - Privacy: Only aggregate RGB averages are stored briefly in memory; 0 video bytes leave the device.
 */

export interface RppgSample {
  t: number; // seconds from scan start
  r: number;
  g: number;
  b: number;
}

export interface RppgEstimate {
  elapsedSec: number;
  fps: number;
  heartRateBpm: number | null;
  breathingRateRpm: number | null;
  signalQualityPct: number;
  pulseWave: number[];
  breathWave: number[];
  lightingHint: 'ok' | 'too_dark' | 'too_bright' | 'low_signal';
}

const MAX_WINDOW_SEC = 18;
const MIN_HR_WINDOW_SEC = 6;
const MIN_RR_WINDOW_SEC = 10;

function mean(arr: number[]): number {
  if (arr.length === 0) return 0;
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}

function std(arr: number[], avg = mean(arr)): number {
  if (arr.length < 2) return 0;
  let sum = 0;
  for (let i = 0; i < arr.length; i++) {
    const d = arr[i] - avg;
    sum += d * d;
  }
  return Math.sqrt(sum / arr.length);
}

/** Resamples unevenly-timed camera samples onto a uniform grid via linear interpolation. */
function resampleUniform(
  times: number[],
  values: number[],
  targetFs: number
): number[] {
  if (times.length < 4) return [];
  const t0 = times[0];
  const tEnd = times[times.length - 1];
  const duration = tEnd - t0;
  const n = Math.floor(duration * targetFs);
  if (n < 8) return [];

  const out: number[] = new Array(n);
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

/** Simple zero-mean moving-average high-pass / low-pass smoothing helper. */
function movingAverage(signal: number[], win: number): number[] {
  const half = Math.max(1, Math.floor(win / 2));
  const out: number[] = new Array(signal.length);
  for (let i = 0; i < signal.length; i++) {
    const lo = Math.max(0, i - half);
    const hi = Math.min(signal.length - 1, i + half);
    let s = 0;
    for (let k = lo; k <= hi; k++) s += signal[k];
    out[i] = s / (hi - lo + 1);
  }
  return out;
}

function detrend(signal: number[], fs: number, windowSec: number): number[] {
  const smooth = movingAverage(signal, Math.max(3, Math.round(fs * windowSec)));
  return signal.map((v, i) => v - smooth[i]);
}

function applyHamming(signal: number[]): number[] {
  const n = signal.length;
  if (n < 2) return signal;
  return signal.map((v, i) => v * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (n - 1))));
}

/** Computes spectral power peak and SNR within [minHz, maxHz] via exact DFT (tiny window, super fast). */
function findSpectralPeak(
  signal: number[],
  fs: number,
  minHz: number,
  maxHz: number,
  stepHz: number
): { peakHz: number; peakPower: number; snrRatio: number } {
  const windowed = applyHamming(signal);
  const n = windowed.length;
  let bestHz = minHz;
  let bestPower = -1;
  let sumPower = 0;
  let bins = 0;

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
    sumPower += power;
    bins += 1;
    if (power > bestPower) {
      bestPower = power;
      bestHz = hz;
    }
  }

  const avgPower = bins > 0 ? sumPower / bins : 1e-9;
  const snrRatio = avgPower > 0 ? bestPower / avgPower : 0;
  return { peakHz: bestHz, peakPower: bestPower, snrRatio };
}

/**
 * Plane-Orthogonal-to-Skin (POS) projection over sliding windows to isolate blood volume pulse.
 */
function computePosPulse(r: number[], g: number[], b: number[], fs: number): number[] {
  const n = r.length;
  const winLen = Math.max(16, Math.round(fs * 1.6));
  const out = new Array<number>(n).fill(0);
  if (n <= winLen) return out;

  for (let start = 0; start <= n - winLen; start++) {
    const end = start + winLen;
    const rs = r.slice(start, end);
    const gs = g.slice(start, end);
    const bs = b.slice(start, end);

    const mr = mean(rs) || 1;
    const mg = mean(gs) || 1;
    const mb = mean(bs) || 1;

    const s1 = new Array<number>(winLen);
    const s2 = new Array<number>(winLen);
    for (let k = 0; k < winLen; k++) {
      const rn = rs[k] / mr;
      const gn = gs[k] / mg;
      const bn = bs[k] / mb;
      s1[k] = gn - bn;
      s2[k] = -2 * rn + gn + bn;
    }

    const s1Std = std(s1);
    const s2Std = std(s2) || 1e-6;
    const alpha = s1Std / s2Std;

    const h = new Array<number>(winLen);
    for (let k = 0; k < winLen; k++) h[k] = s1[k] + alpha * s2[k];
    const hMean = mean(h);
    for (let k = 0; k < winLen; k++) out[start + k] += h[k] - hMean;
  }

  return out;
}

export class RespiraRppgEngine {
  private samples: RppgSample[] = [];
  private smoothedHr: number | null = null;
  private smoothedRr: number | null = null;

  reset(): void {
    this.samples = [];
    this.smoothedHr = null;
    this.smoothedRr = null;
  }

  pushSample(tSec: number, r: number, g: number, b: number): RppgEstimate {
    this.samples.push({ t: tSec, r, g, b });
    const cutoff = tSec - MAX_WINDOW_SEC;
    while (this.samples.length > 0 && this.samples[0].t < cutoff) {
      this.samples.shift();
    }

    const brightness = (r + g + b) / 3;
    const elapsedSec =
      this.samples.length > 1
        ? this.samples[this.samples.length - 1].t - this.samples[0].t
        : 0;
    const fps =
      elapsedSec > 0.5 ? Math.round((this.samples.length - 1) / elapsedSec) : 0;

    if (brightness < 45) {
      return {
        elapsedSec,
        fps,
        heartRateBpm: this.smoothedHr,
        breathingRateRpm: this.smoothedRr,
        signalQualityPct: 0,
        pulseWave: [],
        breathWave: [],
        lightingHint: 'too_dark',
      };
    }

    if (brightness > 240) {
      return {
        elapsedSec,
        fps,
        heartRateBpm: this.smoothedHr,
        breathingRateRpm: this.smoothedRr,
        signalQualityPct: 0,
        pulseWave: [],
        breathWave: [],
        lightingHint: 'too_bright',
      };
    }

    if (elapsedSec < MIN_HR_WINDOW_SEC || this.samples.length < 40) {
      return {
        elapsedSec,
        fps,
        heartRateBpm: null,
        breathingRateRpm: null,
        signalQualityPct: Math.min(25, Math.round((elapsedSec / MIN_HR_WINDOW_SEC) * 25)),
        pulseWave: [],
        breathWave: [],
        lightingHint: 'low_signal',
      };
    }

    const times = this.samples.map((s) => s.t);
    const fs = 20; // Uniform 20 Hz grid is plenty for 0.13–3.0 Hz vitals
    const ru = resampleUniform(times, this.samples.map((s) => s.r), fs);
    const gu = resampleUniform(times, this.samples.map((s) => s.g), fs);
    const bu = resampleUniform(times, this.samples.map((s) => s.b), fs);

    if (gu.length < fs * 4) {
      return {
        elapsedSec,
        fps,
        heartRateBpm: this.smoothedHr,
        breathingRateRpm: this.smoothedRr,
        signalQualityPct: 10,
        pulseWave: [],
        breathWave: [],
        lightingHint: 'low_signal',
      };
    }

    // 1. Heart rate via POS + detrend + slight smoothing (0.8–3.0 Hz => 48–180 BPM)
    const rawPulse = computePosPulse(ru, gu, bu, fs);
    const bpPulse = movingAverage(detrend(rawPulse, fs, 0.8), 3);
    const hrPeak = findSpectralPeak(bpPulse, fs, 0.8, 2.8, 0.025);
    const rawHr = Math.round(hrPeak.peakHz * 60);

    // Map spectral SNR (peak / average power) to an honest 0–100 Signal Quality Index
    const sqi = Math.max(0, Math.min(100, Math.round(((hrPeak.snrRatio - 1.6) / 6.5) * 100)));

    if (sqi >= 22) {
      this.smoothedHr =
        this.smoothedHr === null ? rawHr : Math.round(this.smoothedHr * 0.65 + rawHr * 0.35);
    }

    // 2. Breathing rate via slow green-channel baseline modulation (0.13–0.50 Hz => 8–30 breaths/min)
    let breathWave: number[] = [];
    if (elapsedSec >= MIN_RR_WINDOW_SEC) {
      const slowGreen = movingAverage(detrend(gu, fs, 7.0), Math.round(fs * 0.9));
      const rrPeak = findSpectralPeak(slowGreen, fs, 0.13, 0.48, 0.01);
      const rawRr = Math.round(rrPeak.peakHz * 60);
      if (sqi >= 18 || rrPeak.snrRatio >= 2.2) {
        this.smoothedRr =
          this.smoothedRr === null ? rawRr : Math.round(this.smoothedRr * 0.7 + rawRr * 0.3);
      }
      breathWave = normalizeForPlot(slowGreen.slice(-Math.min(slowGreen.length, fs * 10)));
    }

    const pulseWave = normalizeForPlot(bpPulse.slice(-Math.min(bpPulse.length, fs * 6)));

    return {
      elapsedSec,
      fps,
      heartRateBpm: this.smoothedHr,
      breathingRateRpm: this.smoothedRr,
      signalQualityPct: sqi,
      pulseWave,
      breathWave,
      lightingHint: sqi >= 22 ? 'ok' : 'low_signal',
    };
  }
}

function normalizeForPlot(arr: number[]): number[] {
  if (arr.length === 0) return [];
  const avg = mean(arr);
  const s = std(arr, avg) || 1;
  return arr.map((v) => Math.max(-2.5, Math.min(2.5, (v - avg) / s)));
}
