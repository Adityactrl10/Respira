/**
 * On-device Contact Fingertip PPG (Photoplethysmography) DSP engine.
 *
 * Reads subtle arterial blood-volume color changes through the fingertip pressed
 * gently over the smartphone's rear camera + flashlight (torch):
 *
 * 1. Strict Finger-Contact Gate:
 *    - Rejects blank tables, dark frames, white blown-out frames, and non-red
 *      surfaces so non-finger objects never trigger a fake BPM.
 *    - Requires sustained red-channel dominance (hemoglobin absorption/scatter)
 *      over the recent window before reporting a lock.
 * 2. Signal Processing:
 *    - Uniform 30 Hz linear resampling of inverted red intensity (-R)
 *      so systolic blood-volume expansion maps to upward peaks.
 *    - Zero-phase forward-backward 2nd-order Butterworth bandpass (0.7–3.2 Hz,
 *      i.e., 42–192 BPM) to remove DC drift & high-frequency camera noise.
 * 3. Dual HR Consensus & Anti-False-Reading Gate:
 *    - Hann-windowed DFT peak with parabolic sub-bin interpolation +
 *      Normalized Autocorrelation (ACF) lag peak.
 *    - Static red paper/blanket has zero periodic pulse wave and is rejected by
 *      the AC/DC pulsatility floor, SNR, and FFT/ACF consensus check.
 * 4. Beat-to-Beat HRV:
 *    - Adaptive systolic peak detection with outlier rejection.
 *    - Computes Avg IBI (ms), RMSSD (ms), SDNN (ms), and Rhythm Regularity (%).
 *
 * Privacy: 100% local in-memory canvas processing; zero video frames saved or uploaded.
 */

export interface PpgSample {
  t: number; // seconds from scan start
  r: number; // mean red [0..255]
  g: number; // mean green [0..255]
  b: number; // mean blue [0..255]
}

export type PpgHint =
  | 'calibrating'
  | 'no_finger'
  | 'too_dark'
  | 'saturated'
  | 'low_pulse'
  | 'ok';

export interface PpgEstimate {
  heartRateBpm: number | null;
  fftHrBpm: number | null;
  acfHrBpm: number | null;
  algorithmsAgree: boolean;
  hrvRmssdMs: number | null;
  sdnnMs: number | null;
  avgIbiMs: number | null;
  beatCount: number;
  regularityPct: number | null;
  minBpm: number | null;
  maxBpm: number | null;
  breathingRateRpm: number | null;
  signalQualityPct: number;
  elapsedSec: number;
  sampleRateHz: number;
  fingerOn: boolean;
  redRatio: number;
  pulseWave: number[];
  beatIndices: number[];
  ibiSeriesMs: number[];
  lastBeatTimeSec: number | null;
  isReliableLock: boolean;
  hint: PpgHint;
}

const TARGET_FS = 30;
const WINDOW_SEC = 14;
const MIN_ELAPSED_SEC = 4.0;
const MIN_HR_BPM = 42;
const MAX_HR_BPM = 190;
const MIN_MEAN_RED = 72;
const MIN_RED_RATIO = 0.48;
const MAX_JUMP_BPM = 22;

function mean(arr: number[]): number {
  if (arr.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < arr.length; i++) sum += arr[i];
  return sum / arr.length;
}

function stdDev(arr: number[], avg?: number): number {
  if (arr.length < 2) return 0;
  const m = avg ?? mean(arr);
  let sumSq = 0;
  for (let i = 0; i < arr.length; i++) {
    const d = arr[i] - m;
    sumSq += d * d;
  }
  return Math.sqrt(sumSq / arr.length);
}

function median(arr: number[]): number {
  if (arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function resampleLinear(ts: number[], ys: number[], tStart: number, tEnd: number, fs: number): number[] {
  const n = Math.floor((tEnd - tStart) * fs);
  if (n < 8 || ts.length < 4) return [];
  const out = new Array<number>(n);
  let j = 0;
  for (let i = 0; i < n; i++) {
    const t = tStart + i / fs;
    while (j < ts.length - 2 && ts[j + 1] < t) j++;
    const t0 = ts[j];
    const t1 = ts[j + 1];
    const dt = t1 - t0;
    const alpha = dt > 1e-6 ? Math.min(1, Math.max(0, (t - t0) / dt)) : 0;
    out[i] = ys[j] + alpha * (ys[j + 1] - ys[j]);
  }
  return out;
}

/** 2nd-order Butterworth bandpass via cascaded biquad high-pass + low-pass, forward-backward (zero phase). */
function biquadFilter(data: number[], b0: number, b1: number, b2: number, a1: number, a2: number): number[] {
  const out = new Array<number>(data.length).fill(0);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < data.length; i++) {
    const x0 = data[i];
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    out[i] = y0;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
  }
  return out;
}

function zeroPhaseBandpass(raw: number[], fs: number, lowHz: number, highHz: number): number[] {
  if (raw.length < 16) return raw.slice();
  const avg = mean(raw);
  const x = raw.map((v) => v - avg);

  // RBJ Cookbook HPF (Q = 0.7071)
  const w0H = (2 * Math.PI * lowHz) / fs;
  const cH = Math.cos(w0H);
  const aH = Math.sin(w0H) / Math.SQRT2;
  const normH = 1 + aH;
  const hpB0 = (1 + cH) / 2 / normH;
  const hpB1 = -(1 + cH) / normH;
  const hpB2 = (1 + cH) / 2 / normH;
  const hpA1 = (-2 * cH) / normH;
  const hpA2 = (1 - aH) / normH;

  // RBJ Cookbook LPF (Q = 0.7071)
  const w0L = (2 * Math.PI * highHz) / fs;
  const cL = Math.cos(w0L);
  const aL = Math.sin(w0L) / Math.SQRT2;
  const normL = 1 + aL;
  const lpB0 = (1 - cL) / 2 / normL;
  const lpB1 = (1 - cL) / normL;
  const lpB2 = (1 - cL) / 2 / normL;
  const lpA1 = (-2 * cL) / normL;
  const lpA2 = (1 - aL) / normL;

  const fwd1 = biquadFilter(x, hpB0, hpB1, hpB2, hpA1, hpA2);
  const fwd2 = biquadFilter(fwd1, lpB0, lpB1, lpB2, lpA1, lpA2);
  const rev = fwd2.slice().reverse();
  const bwd1 = biquadFilter(rev, hpB0, hpB1, hpB2, hpA1, hpA2);
  const bwd2 = biquadFilter(bwd1, lpB0, lpB1, lpB2, lpA1, lpA2);
  return bwd2.reverse();
}

function estimateDft(sig: number[], fs: number, minBpm: number, maxBpm: number): { bpm: number | null; snr: number } {
  const n = sig.length;
  if (n < fs * 3.5) return { bpm: null, snr: 0 };
  const windowed = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1)));
    windowed[i] = sig[i] * w;
  }

  const bpmList: number[] = [];
  const powerList: number[] = [];
  for (let bpm = minBpm; bpm <= maxBpm; bpm += 1) {
    const freq = bpm / 60;
    const omega = (2 * Math.PI * freq) / fs;
    let re = 0;
    let im = 0;
    for (let i = 0; i < n; i++) {
      const ang = omega * i;
      re += windowed[i] * Math.cos(ang);
      im -= windowed[i] * Math.sin(ang);
    }
    bpmList.push(bpm);
    powerList.push(re * re + im * im);
  }

  let peakIdx = 0;
  let peakPow = -1;
  for (let i = 0; i < powerList.length; i++) {
    if (powerList[i] > peakPow) {
      peakPow = powerList[i];
      peakIdx = i;
    }
  }
  if (peakPow <= 1e-12) return { bpm: null, snr: 0 };

  // Noise power outside +/- 8 BPM of the peak
  let noiseSum = 0;
  let noiseCnt = 0;
  for (let i = 0; i < powerList.length; i++) {
    if (Math.abs(bpmList[i] - bpmList[peakIdx]) > 8) {
      noiseSum += powerList[i];
      noiseCnt++;
    }
  }
  const noiseMean = noiseCnt > 0 ? noiseSum / noiseCnt : peakPow;
  const snr = noiseMean > 1e-12 ? peakPow / noiseMean : 0;

  // Parabolic interpolation for sub-BPM precision
  let bestBpm = bpmList[peakIdx];
  if (peakIdx > 0 && peakIdx < powerList.length - 1) {
    const pL = Math.sqrt(powerList[peakIdx - 1]);
    const pC = Math.sqrt(powerList[peakIdx]);
    const pR = Math.sqrt(powerList[peakIdx + 1]);
    const denom = pL - 2 * pC + pR;
    if (Math.abs(denom) > 1e-9) {
      const delta = (0.5 * (pL - pR)) / denom;
      bestBpm += Math.max(-0.5, Math.min(0.5, delta));
    }
  }

  return { bpm: bestBpm, snr };
}

function estimateAcf(sig: number[], fs: number, minBpm: number, maxBpm: number): { bpm: number | null; strength: number } {
  const n = sig.length;
  const minLag = Math.floor((60 / maxBpm) * fs);
  const maxLag = Math.min(Math.floor((60 / minBpm) * fs), Math.floor(n * 0.6));
  if (maxLag <= minLag + 2 || n < fs * 3.5) return { bpm: null, strength: 0 };

  let zeroEnergy = 0;
  for (let i = 0; i < n; i++) zeroEnergy += sig[i] * sig[i];
  if (zeroEnergy <= 1e-12) return { bpm: null, strength: 0 };

  let bestLag = -1;
  let bestCorr = -1;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let sum = 0;
    const len = n - lag;
    for (let i = 0; i < len; i++) {
      sum += sig[i] * sig[i + lag];
    }
    const corr = (sum / len) / (zeroEnergy / n);
    if (corr > bestCorr) {
      bestCorr = corr;
      bestLag = lag;
    }
  }

  if (bestLag <= 0 || bestCorr < 0.15) return { bpm: null, strength: Math.max(0, bestCorr) };
  return { bpm: (60 * fs) / bestLag, strength: bestCorr };
}

export function checkFingerContact(r: number, g: number, b: number): { ok: boolean; status: 'ok' | 'no_finger' | 'too_dark' | 'saturated'; redRatio: number } {
  const sum = r + g + b;
  const redRatio = sum > 1 ? r / sum : 0;
  if (r > 250 && g > 235 && b > 235) {
    return { ok: false, status: 'saturated', redRatio };
  }
  if (r < MIN_MEAN_RED) {
    return { ok: false, status: 'too_dark', redRatio };
  }
  if (redRatio < MIN_RED_RATIO || r < g * 1.35) {
    return { ok: false, status: 'no_finger', redRatio };
  }
  return { ok: true, status: 'ok', redRatio };
}

export class RespiraPpgEngine {
  private samples: PpgSample[] = [];
  private smoothedHrBpm: number | null = null;
  private bpmHistory: number[] = [];
  private confirmStreak = 0;
  private lastPendingHr: number | null = null;
  private lastBeatTimeSec: number | null = null;

  reset(): void {
    this.samples = [];
    this.smoothedHrBpm = null;
    this.bpmHistory = [];
    this.confirmStreak = 0;
    this.lastPendingHr = null;
    this.lastBeatTimeSec = null;
  }

  emptyEstimate(hint: PpgHint = 'calibrating'): PpgEstimate {
    return {
      heartRateBpm: null,
      fftHrBpm: null,
      acfHrBpm: null,
      algorithmsAgree: false,
      hrvRmssdMs: null,
      sdnnMs: null,
      avgIbiMs: null,
      beatCount: 0,
      regularityPct: null,
      minBpm: null,
      maxBpm: null,
      breathingRateRpm: null,
      signalQualityPct: 0,
      elapsedSec: 0,
      sampleRateHz: 0,
      fingerOn: false,
      redRatio: 0,
      pulseWave: [],
      beatIndices: [],
      ibiSeriesMs: [],
      lastBeatTimeSec: null,
      isReliableLock: false,
      hint,
    };
  }

  pushSample(sample: PpgSample): void {
    this.samples.push(sample);
    // Keep up to 35 seconds for HRV + respiratory baseline estimation
    const cutoff = sample.t - 35;
    while (this.samples.length > 0 && this.samples[0].t < cutoff) {
      this.samples.shift();
    }
  }

  compute(): PpgEstimate {
    const nRaw = this.samples.length;
    if (nRaw === 0) return this.emptyEstimate('calibrating');

    const latest = this.samples[nRaw - 1];
    const elapsedSec = latest.t - this.samples[0].t;
    const sampleRateHz = elapsedSec > 0.4 ? Math.round(nRaw / elapsedSec) : 0;

    // Immediate finger contact check on the last 0.4s
    const recentSlice = this.samples.slice(-Math.min(12, nRaw));
    const avgR = mean(recentSlice.map((s) => s.r));
    const avgG = mean(recentSlice.map((s) => s.g));
    const avgB = mean(recentSlice.map((s) => s.b));
    const contact = checkFingerContact(avgR, avgG, avgB);

    if (!contact.ok) {
      // Drop lock smoothly when finger lifts so no stale BPM lingers
      this.confirmStreak = 0;
      this.lastPendingHr = null;
      return {
        ...this.emptyEstimate(contact.status),
        elapsedSec,
        sampleRateHz,
        fingerOn: false,
        redRatio: Math.round(contact.redRatio * 100) / 100,
      };
    }

    if (elapsedSec < MIN_ELAPSED_SEC || nRaw < 60) {
      return {
        ...this.emptyEstimate('calibrating'),
        elapsedSec,
        sampleRateHz,
        fingerOn: true,
        redRatio: Math.round(contact.redRatio * 100) / 100,
      };
    }

    // Use the most recent WINDOW_SEC window where the finger was mostly on
    const winStart = Math.max(this.samples[0].t, latest.t - WINDOW_SEC);
    const win = this.samples.filter((s) => s.t >= winStart);
    const onCount = win.filter((s) => checkFingerContact(s.r, s.g, s.b).ok).length;
    const onRatio = win.length > 0 ? onCount / win.length : 0;
    if (onRatio < 0.72) {
      return {
        ...this.emptyEstimate('no_finger'),
        elapsedSec,
        sampleRateHz,
        fingerOn: false,
        redRatio: Math.round(contact.redRatio * 100) / 100,
      };
    }

    const ts = win.map((s) => s.t);
    // Invert red channel so arterial blood expansion (more hemoglobin absorption) peaks UPWARD
    const ys = win.map((s) => -s.r);
    const uniform = resampleLinear(ts, ys, ts[0], ts[ts.length - 1], TARGET_FS);
    if (uniform.length < TARGET_FS * 3.5) {
      return {
        ...this.emptyEstimate('calibrating'),
        elapsedSec,
        sampleRateHz,
        fingerOn: true,
        redRatio: Math.round(contact.redRatio * 100) / 100,
      };
    }

    // AC/DC pulsatility check — rejects static red paper / blankets
    const dcMean = Math.abs(mean(win.map((s) => s.r)));
    const filtered = zeroPhaseBandpass(uniform, TARGET_FS, 0.7, 3.2);
    const trim = Math.min(Math.floor(TARGET_FS * 0.4), Math.floor(filtered.length * 0.1));
    const core = filtered.slice(trim, filtered.length - trim);
    const acStd = stdDev(core);
    const pulsatility = dcMean > 1 ? acStd / dcMean : 0;

    if (acStd < 0.04 || pulsatility < 0.00035) {
      return {
        ...this.emptyEstimate('low_pulse'),
        elapsedSec,
        sampleRateHz,
        fingerOn: true,
        redRatio: Math.round(contact.redRatio * 100) / 100,
      };
    }

    // Normalized display waveform (last 8s, zero-mean unit-ish amplitude)
    const displayLen = Math.min(core.length, TARGET_FS * 8);
    const dispRaw = core.slice(-displayLen);
    const dispStd = Math.max(1e-6, stdDev(dispRaw));
    const pulseWave = dispRaw.map((v) => Math.max(-2.5, Math.min(2.5, v / dispStd)));

    const dft = estimateDft(core, TARGET_FS, MIN_HR_BPM, MAX_HR_BPM);
    const acf = estimateAcf(core, TARGET_FS, MIN_HR_BPM, MAX_HR_BPM);

    const agree =
      dft.bpm !== null && acf.bpm !== null && Math.abs(dft.bpm - acf.bpm) <= 10;

    // Candidate HR from consensus or high-confidence single estimator
    let candidateHr: number | null = null;
    if (agree && dft.bpm !== null && acf.bpm !== null) {
      candidateHr = dft.bpm * 0.6 + acf.bpm * 0.4;
    } else if (dft.bpm !== null && dft.snr >= 3.4 && acf.strength >= 0.36) {
      candidateHr = dft.bpm;
    } else if (acf.bpm !== null && acf.strength >= 0.52) {
      candidateHr = acf.bpm;
    }

    // Compute SQI [0..100] from SNR + ACF periodicity + contact ratio + consensus
    const snrScore = Math.min(35, Math.max(0, (dft.snr - 1.2) * 8));
    const acfScore = Math.min(35, Math.max(0, acf.strength * 48));
    const agreeScore = agree ? 20 : candidateHr !== null ? 8 : 0;
    const contactScore = Math.min(10, Math.round(onRatio * 10));
    const sqi = Math.min(100, Math.round(snrScore + acfScore + agreeScore + contactScore));

    // Peak detection on the full normalized core waveform for beats & HRV
    const coreStd = Math.max(1e-6, stdDev(core));
    const normCore = core.map((v) => v / coreStd);
    const expectedBpm = candidateHr ?? this.smoothedHrBpm ?? 75;
    const expectedIbiSec = 60 / Math.max(MIN_HR_BPM, Math.min(MAX_HR_BPM, expectedBpm));
    const minRefractorySamples = Math.max(
      Math.floor(0.32 * TARGET_FS),
      Math.floor(expectedIbiSec * 0.58 * TARGET_FS)
    );

    const peakIndicesCore: number[] = [];
    let lastPeak = -minRefractorySamples;
    for (let i = 2; i < normCore.length - 2; i++) {
      const v = normCore[i];
      if (
        v > 0.52 &&
        v >= normCore[i - 1] &&
        v >= normCore[i + 1] &&
        v > normCore[i - 2] &&
        v > normCore[i + 2] &&
        i - lastPeak >= minRefractorySamples
      ) {
        peakIndicesCore.push(i);
        lastPeak = i;
      }
    }

    // Map peak indices that fall in the last 8s display slice
    const dispOffset = core.length - displayLen;
    const beatIndices = peakIndicesCore
      .filter((idx) => idx >= dispOffset)
      .map((idx) => idx - dispOffset);

    // Compute clean IBIs + HRV (RMSSD & SDNN)
    const rawIbisMs: number[] = [];
    for (let i = 1; i < peakIndicesCore.length; i++) {
      const ibiMs = ((peakIndicesCore[i] - peakIndicesCore[i - 1]) / TARGET_FS) * 1000;
      if (ibiMs >= 320 && ibiMs <= 1450) {
        rawIbisMs.push(ibiMs);
      }
    }
    const medIbi = median(rawIbisMs);
    const cleanIbisMs =
      medIbi > 0
        ? rawIbisMs.filter((x) => x >= medIbi * 0.68 && x <= medIbi * 1.4)
        : [];

    let avgIbiMs: number | null = null;
    let hrvRmssdMs: number | null = null;
    let sdnnMs: number | null = null;
    let regularityPct: number | null = null;

    if (cleanIbisMs.length >= 3) {
      avgIbiMs = Math.round(mean(cleanIbisMs));
      const sd = stdDev(cleanIbisMs, avgIbiMs);
      sdnnMs = Math.round(sd);
      let diffSqSum = 0;
      for (let i = 1; i < cleanIbisMs.length; i++) {
        const d = cleanIbisMs[i] - cleanIbisMs[i - 1];
        diffSqSum += d * d;
      }
      hrvRmssdMs = Math.round(Math.sqrt(diffSqSum / (cleanIbisMs.length - 1)));
      const cv = avgIbiMs > 0 ? sd / avgIbiMs : 1;
      regularityPct = Math.max(0, Math.min(100, Math.round((1 - cv * 2.2) * 100)));
    }

    // Check breathing rate from low-frequency PPG baseline wander only when >= 18s clean data
    let breathingRateRpm: number | null = null;
    if (elapsedSec >= 18 && sqi >= 54) {
      const fullTs = this.samples.map((s) => s.t);
      const fullYs = this.samples.map((s) => -s.r);
      const fullRes = resampleLinear(fullTs, fullYs, fullTs[0], fullTs[fullTs.length - 1], 10);
      if (fullRes.length >= 160) {
        const respWave = zeroPhaseBandpass(fullRes, 10, 0.14, 0.44);
        const respDft = estimateDft(respWave, 10, 8, 26);
        if (respDft.bpm !== null && respDft.snr >= 2.6) {
          breathingRateRpm = Math.round(respDft.bpm);
        }
      }
    }

    // Multi-frame lock confirmation & jump guard
    const passesLock =
      candidateHr !== null &&
      sqi >= 46 &&
      (regularityPct === null || regularityPct >= 38);

    if (passesLock && candidateHr !== null) {
      if (this.smoothedHrBpm !== null && Math.abs(candidateHr - this.smoothedHrBpm) > MAX_JUMP_BPM) {
        // Require 3 consistent updates before accepting a big HR jump
        if (this.lastPendingHr !== null && Math.abs(candidateHr - this.lastPendingHr) <= 8) {
          this.confirmStreak++;
        } else {
          this.confirmStreak = 1;
          this.lastPendingHr = candidateHr;
        }
        if (this.confirmStreak >= 3) {
          this.smoothedHrBpm = candidateHr;
          this.confirmStreak = 0;
        }
      } else {
        this.smoothedHrBpm =
          this.smoothedHrBpm === null
            ? candidateHr
            : this.smoothedHrBpm * 0.65 + candidateHr * 0.35;
        this.confirmStreak = 0;
      }
      if (this.smoothedHrBpm !== null) {
        this.bpmHistory.push(Math.round(this.smoothedHrBpm));
        if (this.bpmHistory.length > 60) this.bpmHistory.shift();
      }
    }

    // Track last real systolic beat timestamp for soft heartbeat audio beep
    if (peakIndicesCore.length > 0 && passesLock) {
      const lastCoreIdx = peakIndicesCore[peakIndicesCore.length - 1];
      const beatSecFromWinStart = (lastCoreIdx + trim) / TARGET_FS;
      const beatSecAbsolute = ts[0] + beatSecFromWinStart;
      if (this.lastBeatTimeSec === null || beatSecAbsolute > this.lastBeatTimeSec + 0.25) {
        this.lastBeatTimeSec = beatSecAbsolute;
      }
    }

    const displayHr = this.smoothedHrBpm !== null ? Math.round(this.smoothedHrBpm) : null;
    const minBpm = this.bpmHistory.length >= 2 ? Math.min(...this.bpmHistory) : displayHr;
    const maxBpm = this.bpmHistory.length >= 2 ? Math.max(...this.bpmHistory) : displayHr;

    return {
      heartRateBpm: displayHr,
      fftHrBpm: dft.bpm !== null ? Math.round(dft.bpm) : null,
      acfHrBpm: acf.bpm !== null ? Math.round(acf.bpm) : null,
      algorithmsAgree: agree,
      hrvRmssdMs,
      sdnnMs,
      avgIbiMs,
      beatCount: peakIndicesCore.length,
      regularityPct,
      minBpm,
      maxBpm,
      breathingRateRpm,
      signalQualityPct: sqi,
      elapsedSec,
      sampleRateHz,
      fingerOn: true,
      redRatio: Math.round(contact.redRatio * 100) / 100,
      pulseWave,
      beatIndices,
      ibiSeriesMs: cleanIbisMs.slice(-18).map((x) => Math.round(x)),
      lastBeatTimeSec: this.lastBeatTimeSec,
      isReliableLock: passesLock && displayHr !== null,
      hint: passesLock ? 'ok' : 'low_pulse',
    };
  }
}
