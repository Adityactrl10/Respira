/**
 * Advanced on-device contactless rPPG (remote photoplethysmography) engine.
 *
 * Pipeline modeled after peer-reviewed open-source toolboxes (`phuselab/pyVHR` & `ubicomplab/rPPG-Toolbox`):
 * 1. Multi-ROI skin-pixel-weighted RGB trace (Forehead + Left Cheek + Right Cheek via MediaPipe FaceLandmarker).
 * 2. Dual chrominance demixing: POS (Wang et al., IEEE TBME 2017) + CHROM (de Haan & Jeanne, IEEE TBME 2013).
 * 3. Zero-phase forward-backward (`filtfilt`) biquad Butterworth bandpass filtering:
 *    - Cardiac band:     0.75 – 3.0 Hz (45 – 180 BPM)
 *    - Respiratory band: 0.13 – 0.48 Hz (8 – 29 breaths/min)
 * 4. Sub-bin parabolic DFT interpolation + POS/CHROM cross-agreement SNR scoring.
 * 5. Time-domain systolic peak detection -> Inter-Beat Intervals (IBIs) -> HRV (RMSSD in ms).
 *
 * Privacy: Zero video bytes ever leave the device.
 */

export interface RppgSample {
  t: number;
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
  posHrBpm: number | null;
  chromHrBpm: number | null;
  algorithmsAgree: boolean;
  breathingRateRpm: number | null;
  hrvRmssdMs: number | null;
  signalQualityPct: number;
  skinPct: number;
  pulseWave: number[];
  breathWave: number[];
  lightingHint: RppgHint;
}

const MAX_WINDOW_SEC = 20;
const MIN_HR_WINDOW_SEC = 7;
const MIN_RR_WINDOW_SEC = 10;
const MIN_SKIN_PCT = 35;
const MIN_LOCK_SQI = 35;

/** Standard YCbCr skin-tone chrominance bounds (inclusive across skin tones). */
export function isSkinPixelYCbCr(r: number, g: number, b: number): boolean {
  const y = 0.299 * r + 0.587 * g + 0.114 * b;
  if (y < 42 || y > 240) return false;
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  return cb >= 77 && cb <= 127 && cr >= 133 && cr <= 173;
}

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

function resampleUniform(times: number[], values: number[], targetFs: number): number[] {
  if (times.length < 4) return [];
  const t0 = times[0];
  const tEnd = times[times.length - 1];
  const n = Math.floor((tEnd - t0) * targetFs);
  if (n < 8) return [];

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

/** 2nd-order Butterworth biquad filter (forward) */
interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

function designLowPassBiquad(fs: number, fc: number): BiquadCoeffs {
  const k = Math.tan(Math.PI * Math.min(fc, fs * 0.45) / fs);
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
  const k = Math.tan(Math.PI * Math.min(fc, fs * 0.45) / fs);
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

/** Zero-phase forward-backward (`filtfilt`) Butterworth bandpass filter */
function butterworthBandpassZeroPhase(
  signal: number[],
  fs: number,
  lowHz: number,
  highHz: number
): number[] {
  if (signal.length < 12) return signal;
  const avg = mean(signal);
  const centered = signal.map((v) => v - avg);
  const hp = designHighPassBiquad(fs, lowHz);
  const lp = designLowPassBiquad(fs, highHz);

  // Forward pass
  const fwd = applyBiquad(applyBiquad(centered, hp), lp);
  // Reverse pass (cancels phase lag!)
  const rev = [...fwd].reverse();
  const back = applyBiquad(applyBiquad(rev, hp), lp);
  return back.reverse();
}

function applyHamming(signal: number[]): number[] {
  const n = signal.length;
  if (n < 2) return signal;
  return signal.map((v, i) => v * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (n - 1))));
}

/** Exact DFT power spectrum with sub-bin parabolic interpolation for crisp peak accuracy. */
function analyzeSpectrum(
  signal: number[],
  fs: number,
  minHz: number,
  maxHz: number,
  stepHz: number
): { peakHz: number; snrRatio: number; powers: number[]; freqs: number[] } {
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

  // Quadratic (parabolic) sub-bin interpolation around peak bin
  let peakHz = freqs[bestIdx] ?? minHz;
  if (bestIdx > 0 && bestIdx < powers.length - 1) {
    const alpha = powers[bestIdx - 1];
    const beta = powers[bestIdx];
    const gamma = powers[bestIdx + 1];
    const denom = alpha - 2 * beta + gamma;
    if (Math.abs(denom) > 1e-12) {
      const delta = Math.max(-0.5, Math.min(0.5, (0.5 * (alpha - gamma)) / denom));
      peakHz = freqs[bestIdx] + delta * stepHz;
    }
  }

  const avgPower = powers.length > 0 ? sumPower / powers.length : 1e-9;
  const snrRatio = avgPower > 0 ? bestPower / avgPower : 0;
  return { peakHz, snrRatio, powers, freqs };
}

/** POS algorithm (Wang et al., IEEE TBME 2017) */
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

    const alpha = std(s1) / (std(s2) || 1e-6);
    const h = new Array<number>(winLen);
    for (let k = 0; k < winLen; k++) h[k] = s1[k] + alpha * s2[k];
    const hMean = mean(h);
    for (let k = 0; k < winLen; k++) out[start + k] += h[k] - hMean;
  }

  return out;
}

/** CHROM algorithm (de Haan & Jeanne, IEEE TBME 2013) */
function computeChromPulse(r: number[], g: number[], b: number[], fs: number): number[] {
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

    const xs = new Array<number>(winLen);
    const ys = new Array<number>(winLen);
    for (let k = 0; k < winLen; k++) {
      const rn = rs[k] / mr;
      const gn = gs[k] / mg;
      const bn = bs[k] / mb;
      xs[k] = 3 * rn - 2 * gn;
      ys[k] = 1.5 * rn + gn - 1.5 * bn;
    }

    const alpha = std(xs) / (std(ys) || 1e-6);
    const h = new Array<number>(winLen);
    for (let k = 0; k < winLen; k++) h[k] = xs[k] - alpha * ys[k];
    const hMean = mean(h);
    for (let k = 0; k < winLen; k++) out[start + k] += h[k] - hMean;
  }

  return out;
}

/** Estimates time-domain HRV (RMSSD in ms) from clean filtered systolic BVP peaks. */
function computeRmssdMs(bvp: number[], fs: number, expectedBpm: number): number | null {
  if (bvp.length < fs * 6) return null;
  const s = std(bvp);
  if (s < 1e-6) return null;

  const minPeakGapSamples = Math.max(
    Math.floor(fs * 0.35),
    Math.floor((fs * 60) / Math.max(60, expectedBpm * 1.45))
  );
  const threshold = mean(bvp) + s * 0.4;

  const peakTimesMs: number[] = [];
  let lastPeakIdx = -minPeakGapSamples;
  for (let i = 1; i < bvp.length - 1; i++) {
    if (
      bvp[i] > threshold &&
      bvp[i] >= bvp[i - 1] &&
      bvp[i] > bvp[i + 1] &&
      i - lastPeakIdx >= minPeakGapSamples
    ) {
      peakTimesMs.push((i / fs) * 1000);
      lastPeakIdx = i;
    }
  }

  if (peakTimesMs.length < 5) return null;

  // Keep only physiologically valid IBIs (350–1300 ms)
  const ibis: number[] = [];
  for (let i = 1; i < peakTimesMs.length; i++) {
    const dt = peakTimesMs[i] - peakTimesMs[i - 1];
    if (dt >= 350 && dt <= 1300) ibis.push(dt);
  }
  if (ibis.length < 4) return null;

  // Filter successive differences > 220ms to suppress missed-beat spikes
  const sqDiffs: number[] = [];
  for (let i = 1; i < ibis.length; i++) {
    const diff = ibis[i] - ibis[i - 1];
    if (Math.abs(diff) <= 220) sqDiffs.push(diff * diff);
  }
  if (sqDiffs.length < 3) return null;

  const rmssd = Math.round(Math.sqrt(mean(sqDiffs)));
  return rmssd >= 10 && rmssd <= 180 ? rmssd : null;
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
  private smoothedHrv: number | null = null;
  private badSkinFrames = 0;

  reset(): void {
    this.samples = [];
    this.smoothedHr = null;
    this.smoothedRr = null;
    this.smoothedHrv = null;
    this.badSkinFrames = 0;
  }

  reportNoFace(): RppgEstimate {
    this.badSkinFrames += 1;
    if (this.badSkinFrames >= 5) {
      this.reset();
    }
    return {
      elapsedSec: 0,
      fps: 0,
      heartRateBpm: null,
      posHrBpm: null,
      chromHrBpm: null,
      algorithmsAgree: false,
      breathingRateRpm: null,
      hrvRmssdMs: null,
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
    if (brightness < 45) {
      this.reset();
      return {
        elapsedSec: 0,
        fps: 0,
        heartRateBpm: null,
        posHrBpm: null,
        chromHrBpm: null,
        algorithmsAgree: false,
        breathingRateRpm: null,
        hrvRmssdMs: null,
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
        posHrBpm: null,
        chromHrBpm: null,
        algorithmsAgree: false,
        breathingRateRpm: null,
        hrvRmssdMs: null,
        signalQualityPct: 0,
        skinPct,
        pulseWave: [],
        breathWave: [],
        lightingHint: 'too_bright',
      };
    }

    if (skinPct < MIN_SKIN_PCT) {
      this.badSkinFrames += 1;
      if (this.badSkinFrames >= 10) this.reset();
      return {
        elapsedSec: 0,
        fps: 0,
        heartRateBpm: null,
        posHrBpm: null,
        chromHrBpm: null,
        algorithmsAgree: false,
        breathingRateRpm: null,
        hrvRmssdMs: null,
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

    // Motion stability check
    const recentG = this.samples.slice(-20).map((s) => s.g);
    if (std(recentG) > 14) {
      return {
        elapsedSec,
        fps,
        heartRateBpm: null,
        posHrBpm: null,
        chromHrBpm: null,
        algorithmsAgree: false,
        breathingRateRpm: null,
        hrvRmssdMs: null,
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
        posHrBpm: null,
        chromHrBpm: null,
        algorithmsAgree: false,
        breathingRateRpm: null,
        hrvRmssdMs: null,
        signalQualityPct: 0,
        skinPct,
        pulseWave: [],
        breathWave: [],
        lightingHint: 'calibrating',
      };
    }

    const times = this.samples.map((s) => s.t);
    const fs = 25; // 25 Hz uniform grid gives clean 40ms peak resolution for HRV & Butterworth
    const ru = resampleUniform(times, this.samples.map((s) => s.r), fs);
    const gu = resampleUniform(times, this.samples.map((s) => s.g), fs);
    const bu = resampleUniform(times, this.samples.map((s) => s.b), fs);

    if (gu.length < fs * 5) {
      return {
        elapsedSec,
        fps,
        heartRateBpm: null,
        posHrBpm: null,
        chromHrBpm: null,
        algorithmsAgree: false,
        breathingRateRpm: null,
        hrvRmssdMs: null,
        signalQualityPct: 0,
        skinPct,
        pulseWave: [],
        breathWave: [],
        lightingHint: 'calibrating',
      };
    }

    // Reject dead-flat static surfaces
    if (std(butterworthBandpassZeroPhase(gu, fs, 0.75, 3.0)) < 0.05) {
      this.smoothedHr = null;
      this.smoothedRr = null;
      this.smoothedHrv = null;
      return {
        elapsedSec,
        fps,
        heartRateBpm: null,
        posHrBpm: null,
        chromHrBpm: null,
        algorithmsAgree: false,
        breathingRateRpm: null,
        hrvRmssdMs: null,
        signalQualityPct: 0,
        skinPct,
        pulseWave: [],
        breathWave: [],
        lightingHint: 'low_signal',
      };
    }

    // Dual algorithm extraction + zero-phase Butterworth bandpass (0.75 – 3.0 Hz => 45 – 180 BPM)
    const posBvp = butterworthBandpassZeroPhase(computePosPulse(ru, gu, bu, fs), fs, 0.75, 3.0);
    const chromBvp = butterworthBandpassZeroPhase(computeChromPulse(ru, gu, bu, fs), fs, 0.75, 3.0);

    const posSpec = analyzeSpectrum(posBvp, fs, 0.75, 3.0, 0.02);
    const chromSpec = analyzeSpectrum(chromBvp, fs, 0.75, 3.0, 0.02);

    const posHrBpm = Math.round(posSpec.peakHz * 60);
    const chromHrBpm = Math.round(chromSpec.peakHz * 60);
    const diffBpm = Math.abs(posHrBpm - chromHrBpm);
    const algorithmsAgree = diffBpm <= 10;

    // Cross-spectrum product fusion (suppresses non-common artifacts!)
    const fusedPower = posSpec.powers.map((p, i) => {
      const pNorm = p / Math.max(1e-12, Math.max(...posSpec.powers));
      const cNorm =
        chromSpec.powers[i] / Math.max(1e-12, Math.max(...chromSpec.powers));
      return pNorm * 0.55 + cNorm * 0.45 + Math.sqrt(pNorm * cNorm) * 0.6;
    });
    let bestIdx = 0;
    for (let i = 1; i < fusedPower.length; i++) {
      if (fusedPower[i] > fusedPower[bestIdx]) bestIdx = i;
    }
    const fusedHr = Math.round(posSpec.freqs[bestIdx] * 60);

    // Combine SNR from both POS & CHROM + reward cross-algorithm agreement
    const baseSnr = posSpec.snrRatio * 0.55 + chromSpec.snrRatio * 0.45;
    let sqi = Math.round(((baseSnr - 2.3) / 6.5) * 100);
    if (algorithmsAgree) sqi += 16;
    else if (diffBpm > 22) sqi -= 28;
    sqi = Math.max(0, Math.min(100, sqi));

    if (sqi >= MIN_LOCK_SQI) {
      this.smoothedHr =
        this.smoothedHr === null ? fusedHr : Math.round(this.smoothedHr * 0.68 + fusedHr * 0.32);
    } else if (sqi < 15) {
      this.smoothedHr = null;
    }

    // Choose whichever normalized BVP has higher SNR for display & HRV peak picking
    const bestBvp = posSpec.snrRatio >= chromSpec.snrRatio ? posBvp : chromBvp;

    // Time-domain HRV (RMSSD ms) once HR is reliably locked
    if (this.smoothedHr !== null && elapsedSec >= 9 && sqi >= 45) {
      const rmssd = computeRmssdMs(bestBvp, fs, this.smoothedHr);
      if (rmssd !== null) {
        this.smoothedHrv =
          this.smoothedHrv === null ? rmssd : Math.round(this.smoothedHrv * 0.72 + rmssd * 0.28);
      }
    } else if (this.smoothedHr === null) {
      this.smoothedHrv = null;
    }

    // Breathing rate via zero-phase Butterworth bandpass on green baseline (0.13 – 0.48 Hz => 8 – 29 RPM)
    let breathWave: number[] = [];
    if (elapsedSec >= MIN_RR_WINDOW_SEC && this.smoothedHr !== null) {
      const respSignal = butterworthBandpassZeroPhase(gu, fs, 0.13, 0.48);
      const rrSpec = analyzeSpectrum(respSignal, fs, 0.13, 0.48, 0.01);
      const rawRr = Math.round(rrSpec.peakHz * 60);
      if (rrSpec.snrRatio >= 2.5) {
        this.smoothedRr =
          this.smoothedRr === null ? rawRr : Math.round(this.smoothedRr * 0.72 + rawRr * 0.28);
      }
      breathWave = normalizeForPlot(respSignal.slice(-Math.min(respSignal.length, fs * 10)));
    } else if (this.smoothedHr === null) {
      this.smoothedRr = null;
    }

    const pulseWave = normalizeForPlot(bestBvp.slice(-Math.min(bestBvp.length, fs * 6)));

    return {
      elapsedSec,
      fps,
      heartRateBpm: this.smoothedHr,
      posHrBpm: elapsedSec >= MIN_HR_WINDOW_SEC ? posHrBpm : null,
      chromHrBpm: elapsedSec >= MIN_HR_WINDOW_SEC ? chromHrBpm : null,
      algorithmsAgree,
      breathingRateRpm: this.smoothedRr,
      hrvRmssdMs: this.smoothedHrv,
      signalQualityPct: sqi,
      skinPct,
      pulseWave,
      breathWave,
      lightingHint: sqi >= MIN_LOCK_SQI ? 'ok' : 'low_signal',
    };
  }
}
