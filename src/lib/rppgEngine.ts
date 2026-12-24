/**
 * On-device contactless rPPG (remote photoplethysmography) engine.
 *
 * Implements the Plane-Orthogonal-to-Skin (POS) algorithm (Wang et al., IEEE TBME 2017)
 * with mandatory safety gates so inanimate objects (walls, blankets, ceilings) do NOT
 * produce fake heart rate readings:
 *
 * 1. YCbCr Skin-Pixel Gate: requires >= 40% genuine skin-tone pixels inside the ROI
 *    and averages RGB *only* across those skin pixels (ignoring hair/background).
 * 2. Brightness & Stability Gate: rejects too dark, blown-out glare, or extreme motion.
 * 3. Spectral SNR & Peak-Prominence Gate: rejects flat sensor noise and weak flicker peaks.
 *
 * Privacy: Only aggregate RGB averages are stored briefly in memory; 0 video bytes leave the device.
 */

export interface RppgSample {
  t: number; // seconds from scan start
  r: number;
  g: number;
  b: number;
  skinPct: number;
}

export type RppgHint =
  | 'ok'
  | 'no_face'
  | 'no_skin'
  | 'too_dark'
  | 'too_bright'
  | 'too_much_motion'
  | 'calibrating'
  | 'low_signal';

export interface RppgEstimate {
  elapsedSec: number;
  fps: number;
  heartRateBpm: number | null;
  breathingRateRpm: number | null;
  signalQualityPct: number;
  skinPct: number;
  pulseWave: number[];
  breathWave: number[];
  lightingHint: RppgHint;
}

const MAX_WINDOW_SEC = 18;
const MIN_HR_WINDOW_SEC = 7;
const MIN_RR_WINDOW_SEC = 10;
const MIN_SKIN_PCT = 40;
const MIN_LOCK_SQI = 35;

/**
 * Classifies a pixel as human skin using standard YCbCr chrominance bounds
 * (works across diverse skin tones while rejecting white/gray/blue blankets, walls, etc.).
 */
export function isSkinPixelYCbCr(r: number, g: number, b: number): boolean {
  const y = 0.299 * r + 0.587 * g + 0.114 * b;
  if (y < 42 || y > 240) return false;
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  return cb >= 77 && cb <= 127 && cr >= 133 && cr <= 173;
}

/**
 * Extracts mean RGB strictly from skin pixels inside an RGBA ImageData ROI.
 */
export function extractSkinRoiStats(rgba: Uint8ClampedArray): {
  r: number;
  g: number;
  b: number;
  skinPct: number;
  brightness: number;
} {
  let rSkin = 0;
  let gSkin = 0;
  let bSkin = 0;
  let skinCount = 0;
  let brightnessSum = 0;
  const totalPx = rgba.length / 4;

  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    brightnessSum += (r + g + b) / 3;
    if (isSkinPixelYCbCr(r, g, b)) {
      rSkin += r;
      gSkin += g;
      bSkin += b;
      skinCount += 1;
    }
  }

  const brightness = totalPx > 0 ? brightnessSum / totalPx : 0;
  const skinPct = totalPx > 0 ? Math.round((skinCount / totalPx) * 100) : 0;
  if (skinCount === 0) {
    return { r: 0, g: 0, b: 0, skinPct: 0, brightness };
  }
  return {
    r: rSkin / skinCount,
    g: gSkin / skinCount,
    b: bSkin / skinCount,
    skinPct,
    brightness,
  };
}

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

function resampleUniform(times: number[], values: number[], targetFs: number): number[] {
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

function findSpectralPeak(
  signal: number[],
  fs: number,
  minHz: number,
  maxHz: number,
  stepHz: number
): { peakHz: number; snrRatio: number } {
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
  return { peakHz: bestHz, snrRatio };
}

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

function normalizeForPlot(arr: number[]): number[] {
  if (arr.length === 0) return [];
  const avg = mean(arr);
  const s = std(arr, avg) || 1;
  return arr.map((v) => Math.max(-2.5, Math.min(2.5, (v - avg) / s)));
}

export class RespiraRppgEngine {
  private samples: RppgSample[] = [];
  private smoothedHr: number | null = null;
  private smoothedRr: number | null = null;
  private badSkinFrames = 0;

  reset(): void {
    this.samples = [];
    this.smoothedHr = null;
    this.smoothedRr = null;
    this.badSkinFrames = 0;
  }

  reportNoFace(): RppgEstimate {
    this.badSkinFrames += 1;
    // Immediately wipe stale readings when the face leaves view (lips/nose/ears/blanket!)
    if (this.badSkinFrames >= 5) {
      this.samples = [];
      this.smoothedHr = null;
      this.smoothedRr = null;
    }
    return {
      elapsedSec: 0,
      fps: 0,
      heartRateBpm: null,
      breathingRateRpm: null,
      signalQualityPct: 0,
      skinPct: 0,
      pulseWave: [],
      breathWave: [],
      lightingHint: 'no_face',
    };
  }

  pushRoiStats(
    tSec: number,
    r: number,
    g: number,
    b: number,
    skinPct: number,
    brightness: number
  ): RppgEstimate {
    // 1. Lighting gates
    if (brightness < 45) {
      this.reset();
      return {
        elapsedSec: 0,
        fps: 0,
        heartRateBpm: null,
        breathingRateRpm: null,
        signalQualityPct: 0,
        skinPct,
        pulseWave: [],
        breathWave: [],
        lightingHint: 'too_dark',
      };
    }

    if (brightness > 238) {
      this.reset();
      return {
        elapsedSec: 0,
        fps: 0,
        heartRateBpm: null,
        breathingRateRpm: null,
        signalQualityPct: 0,
        skinPct,
        pulseWave: [],
        breathWave: [],
        lightingHint: 'too_bright',
      };
    }

    // 2. Mandatory skin-presence gate (blocks blankets, walls, pillows, ceilings!)
    if (skinPct < MIN_SKIN_PCT) {
      this.badSkinFrames += 1;
      // Clear readings immediately after ~0.4s with no skin in the box
      if (this.badSkinFrames >= 10) {
        this.samples = [];
        this.smoothedHr = null;
        this.smoothedRr = null;
      }
      return {
        elapsedSec: 0,
        fps: 0,
        heartRateBpm: null,
        breathingRateRpm: null,
        signalQualityPct: 0,
        skinPct,
        pulseWave: [],
        breathWave: [],
        lightingHint: 'no_skin',
      };
    }

    this.badSkinFrames = 0;
    this.samples.push({ t: tSec, r, g, b, skinPct });
    const cutoff = tSec - MAX_WINDOW_SEC;
    while (this.samples.length > 0 && this.samples[0].t < cutoff) {
      this.samples.shift();
    }

    const elapsedSec =
      this.samples.length > 1
        ? this.samples[this.samples.length - 1].t - this.samples[0].t
        : 0;
    const fps =
      elapsedSec > 0.5 ? Math.round((this.samples.length - 1) / elapsedSec) : 0;

    // 3. Check for extreme motion (large sudden jumps in skin brightness)
    const recentG = this.samples.slice(-20).map((s) => s.g);
    const motionStd = std(recentG);
    if (motionStd > 14) {
      return {
        elapsedSec,
        fps,
        heartRateBpm: null,
        breathingRateRpm: null,
        signalQualityPct: 0,
        skinPct,
        pulseWave: [],
        breathWave: [],
        lightingHint: 'too_much_motion',
      };
    }

    if (elapsedSec < MIN_HR_WINDOW_SEC || this.samples.length < 45) {
      return {
        elapsedSec,
        fps,
        heartRateBpm: null,
        breathingRateRpm: null,
        signalQualityPct: 0,
        skinPct,
        pulseWave: [],
        breathWave: [],
        lightingHint: 'calibrating',
      };
    }

    const times = this.samples.map((s) => s.t);
    const fs = 20;
    const ru = resampleUniform(times, this.samples.map((s) => s.r), fs);
    const gu = resampleUniform(times, this.samples.map((s) => s.g), fs);
    const bu = resampleUniform(times, this.samples.map((s) => s.b), fs);

    if (gu.length < fs * 5) {
      return {
        elapsedSec,
        fps,
        heartRateBpm: null,
        breathingRateRpm: null,
        signalQualityPct: 0,
        skinPct,
        pulseWave: [],
        breathWave: [],
        lightingHint: 'calibrating',
      };
    }

    // 4. Reject dead-flat static surfaces (zero real modulation)
    const rawGreenAcStd = std(detrend(gu, fs, 1.0));
    if (rawGreenAcStd < 0.08) {
      this.smoothedHr = null;
      this.smoothedRr = null;
      return {
        elapsedSec,
        fps,
        heartRateBpm: null,
        breathingRateRpm: null,
        signalQualityPct: 0,
        skinPct,
        pulseWave: [],
        breathWave: [],
        lightingHint: 'low_signal',
      };
    }

    // 5. Heart rate via POS + detrend + spectral SNR gate
    const rawPulse = computePosPulse(ru, gu, bu, fs);
    const bpPulse = movingAverage(detrend(rawPulse, fs, 0.8), 3);
    const hrPeak = findSpectralPeak(bpPulse, fs, 0.8, 2.8, 0.025);
    const rawHr = Math.round(hrPeak.peakHz * 60);

    // Stricter SNR scaling so random flicker/noise stays below lock threshold
    const sqi = Math.max(0, Math.min(100, Math.round(((hrPeak.snrRatio - 2.6) / 6.5) * 100)));

    if (sqi >= MIN_LOCK_SQI) {
      this.smoothedHr =
        this.smoothedHr === null ? rawHr : Math.round(this.smoothedHr * 0.68 + rawHr * 0.32);
    } else if (sqi < 15) {
      this.smoothedHr = null;
    }

    // 6. Breathing rate via slow green-channel baseline modulation (only when face locked)
    let breathWave: number[] = [];
    if (elapsedSec >= MIN_RR_WINDOW_SEC && this.smoothedHr !== null) {
      const slowGreen = movingAverage(detrend(gu, fs, 7.0), Math.round(fs * 0.9));
      const rrPeak = findSpectralPeak(slowGreen, fs, 0.13, 0.48, 0.01);
      const rawRr = Math.round(rrPeak.peakHz * 60);
      if (rrPeak.snrRatio >= 2.8) {
        this.smoothedRr =
          this.smoothedRr === null ? rawRr : Math.round(this.smoothedRr * 0.72 + rawRr * 0.28);
      }
      breathWave = normalizeForPlot(slowGreen.slice(-Math.min(slowGreen.length, fs * 10)));
    } else if (this.smoothedHr === null) {
      this.smoothedRr = null;
    }

    const pulseWave = normalizeForPlot(bpPulse.slice(-Math.min(bpPulse.length, fs * 6)));

    return {
      elapsedSec,
      fps,
      heartRateBpm: this.smoothedHr,
      breathingRateRpm: this.smoothedRr,
      signalQualityPct: sqi,
      skinPct,
      pulseWave,
      breathWave,
      lightingHint: sqi >= MIN_LOCK_SQI ? 'ok' : 'low_signal',
    };
  }
}
