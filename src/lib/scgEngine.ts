/**
 * On-device 3-axis Seismocardiography (SCG) signal-processing engine.
 *
 * When a smartphone rests flat on the sternum (chest), its MEMS accelerometer captures:
 * 1. Cardiac SCG micro-vibrations (sharp AO — Aortic Valve Opening — systolic complexes),
 *    predominantly along the dorso-ventral Z-axis (typically 5–25 Hz on 50–100 Hz sensors).
 * 2. Respiratory chest-wall inclination (low-frequency gravity projection 0.13–0.48 Hz,
 *    i.e., 8–29 breaths/min), which oscillates cleanly with every inhale and exhale.
 *
 * Pipeline:
 * - Uniform resampling to auto-detected sensor rate (clamped 20–100 Hz)
 * - Stillness & flat-placement gates (rejects walking, shaking, picking up phone, dead sensors)
 * - Zero-phase forward-backward (`filtfilt`) 2nd-order Butterworth bandpass filtering
 * - Cardiac energy envelope (rectified + smoothed + bandpassed 0.75–3.0 Hz)
 * - Dual HR estimator fusion: DFT parabolic spectrum + normalized autocorrelation (ACF)
 * - Time-domain systolic AO-peak detection -> Inter-Beat Intervals (IBIs) -> HRV (RMSSD ms)
 * - Respiratory rate via zero-phase Butterworth bandpass on dominant gravity-tilt axis
 *
 * Privacy: Zero sensor data leaves the device.
 */

export interface ScgSample {
  t: number; // seconds from scan start
  ax: number; // m/s^2 (including gravity when available)
  ay: number;
  az: number;
  /** Linear acceleration without gravity (if provided by device) */
  lz?: number;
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
  heartRateBpm: number | null;
  fftHrBpm: number | null;
  acfHrBpm: number | null;
  algorithmsAgree: boolean;
  breathingRateRpm: number | null;
  hrvRmssdMs: number | null;
  signalQualityPct: number;
  /** Current tilt angle from horizontal in degrees (0° = flat on chest) */
  tiltDeg: number;
  /** Live instantaneous motion RMS (g) */
  motionG: number;
  cardiacWave: number[];
  envelopeWave: number[];
  breathWave: number[];
  hint: ScgHint;
}

const MAX_WINDOW_SEC = 22;
const MIN_HR_WINDOW_SEC = 7;
const MIN_RR_WINDOW_SEC = 10;
const MIN_LOCK_SQI = 35;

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

/** Zero-phase forward-backward (`filtfilt`) 2nd-order Butterworth bandpass filter. */
function butterworthBandpassZeroPhase(
  signal: number[],
  fs: number,
  lowHz: number,
  highHz: number
): number[] {
  if (signal.length < 16) return signal;
  const avg = mean(signal);
  const centered = signal.map((v) => v - avg);
  const hp = designHighPassBiquad(fs, lowHz);
  const lp = designLowPassBiquad(fs, Math.min(highHz, fs * 0.43));
  const fwd = applyBiquad(applyBiquad(centered, hp), lp);
  const rev = [...fwd].reverse();
  const back = applyBiquad(applyBiquad(rev, hp), lp);
  return back.reverse();
}

function applyHamming(signal: number[]): number[] {
  const n = signal.length;
  if (n < 2) return signal;
  return signal.map((v, i) => v * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (n - 1))));
}

/** Exact DFT power spectrum with sub-bin parabolic interpolation. */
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

  const avgPower = powers.length > 0 ? sumPower / powers.length : 1e-9;
  const snrRatio = avgPower > 0 ? bestPower / avgPower : 0;
  return { peakHz, snrRatio, powers, freqs };
}

/** Normalized autocorrelation HR estimator (robust for sharp periodic AO complexes). */
function estimateHrByAutocorrelation(
  signal: number[],
  fs: number,
  minBpm = 45,
  maxBpm = 175
): { bpm: number | null; strength: number } {
  const n = signal.length;
  const minLag = Math.max(2, Math.floor((fs * 60) / maxBpm));
  const maxLag = Math.min(Math.floor(n * 0.55), Math.ceil((fs * 60) / minBpm));
  if (maxLag <= minLag + 2) return { bpm: null, strength: 0 };

  const avg = mean(signal);
  const centered = signal.map((v) => v - avg);
  let r0 = 0;
  for (let i = 0; i < n; i++) r0 += centered[i] * centered[i];
  if (r0 < 1e-10) return { bpm: null, strength: 0 };

  let bestLag = minLag;
  let bestCorr = -1;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let sum = 0;
    const limit = n - lag;
    for (let i = 0; i < limit; i++) {
      sum += centered[i] * centered[i + lag];
    }
    const normCorr = sum / r0;
    if (normCorr > bestCorr) {
      bestCorr = normCorr;
      bestLag = lag;
    }
  }

  if (bestCorr < 0.16) return { bpm: null, strength: Math.max(0, bestCorr) };
  return { bpm: Math.round((fs * 60) / bestLag), strength: bestCorr };
}

/** Time-domain AO-peak detection for HRV (RMSSD ms). */
function computeRmssdMs(envelope: number[], fs: number, expectedBpm: number): number | null {
  if (envelope.length < fs * 6) return null;
  const avg = mean(envelope);
  const s = std(envelope, avg);
  if (s < 1e-8) return null;

  const minGap = Math.max(
    Math.floor(fs * 0.34),
    Math.floor((fs * 60) / Math.max(60, expectedBpm * 1.45))
  );
  const threshold = avg + s * 0.42;

  const peakTimesMs: number[] = [];
  let lastIdx = -minGap;
  for (let i = 1; i < envelope.length - 1; i++) {
    if (
      envelope[i] > threshold &&
      envelope[i] >= envelope[i - 1] &&
      envelope[i] > envelope[i + 1] &&
      i - lastIdx >= minGap
    ) {
      peakTimesMs.push((i / fs) * 1000);
      lastIdx = i;
    }
  }

  if (peakTimesMs.length < 5) return null;

  const ibis: number[] = [];
  for (let i = 1; i < peakTimesMs.length; i++) {
    const dt = peakTimesMs[i] - peakTimesMs[i - 1];
    if (dt >= 350 && dt <= 1300) ibis.push(dt);
  }
  if (ibis.length < 4) return null;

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

function downsampleForPlot(arr: number[], maxPoints = 180): number[] {
  if (arr.length <= maxPoints) return arr;
  const step = arr.length / maxPoints;
  const out: number[] = [];
  for (let i = 0; i < maxPoints; i++) {
    out.push(arr[Math.floor(i * step)]);
  }
  return out;
}

export class RespiraScgEngine {
  private samples: ScgSample[] = [];
  private smoothedHr: number | null = null;
  private smoothedRr: number | null = null;
  private smoothedHrv: number | null = null;
  private lastEstimate: ScgEstimate = this.emptyEstimate('calibrating');

  reset(): void {
    this.samples = [];
    this.smoothedHr = null;
    this.smoothedRr = null;
    this.smoothedHrv = null;
    this.lastEstimate = this.emptyEstimate('calibrating');
  }

  emptyEstimate(hint: ScgHint): ScgEstimate {
    return {
      elapsedSec: 0,
      sampleRateHz: 0,
      heartRateBpm: null,
      fftHrBpm: null,
      acfHrBpm: null,
      algorithmsAgree: false,
      breathingRateRpm: null,
      hrvRmssdMs: null,
      signalQualityPct: 0,
      tiltDeg: 0,
      motionG: 0,
      cardiacWave: [],
      envelopeWave: [],
      breathWave: [],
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
    if (this.samples.length < 15) {
      return this.emptyEstimate('calibrating');
    }

    const latest = this.samples[this.samples.length - 1];
    const elapsedSec = latest.t - this.samples[0].t;
    const rawFs = elapsedSec > 0.4 ? (this.samples.length - 1) / elapsedSec : 0;
    const sampleRateHz = Math.round(rawFs);

    // Check tilt relative to flat (supports both lying flat 0° and slight reclined chest angle up to ~65°)
    const gMag = Math.sqrt(latest.ax * latest.ax + latest.ay * latest.ay + latest.az * latest.az);
    const tiltDeg =
      gMag > 2 ? Math.round((Math.acos(Math.min(1, Math.abs(latest.az) / gMag)) * 180) / Math.PI) : 0;

    // Dead / zeroed desktop accelerometer check
    const recentZ = this.samples.slice(-30).map((s) => s.az);
    const recentX = this.samples.slice(-30).map((s) => s.ax);
    const recentY = this.samples.slice(-30).map((s) => s.ay);
    const totalRecentStd = std(recentX) + std(recentY) + std(recentZ);

    if (elapsedSec > 1.5 && totalRecentStd < 0.0005) {
      return {
        ...this.emptyEstimate('dead_sensor'),
        elapsedSec,
        sampleRateHz,
        tiltDeg,
      };
    }

    // Current motion RMS (in g)
    const motionG = Math.round((Math.sqrt(std(recentX) ** 2 + std(recentY) ** 2 + std(recentZ) ** 2) / 9.81) * 1000) / 1000;

    // Reject upright handheld vertical scrolling (> 72° off chest plane)
    if (tiltDeg > 72 && elapsedSec > 2) {
      this.smoothedHr = null;
      this.smoothedRr = null;
      this.smoothedHrv = null;
      return {
        ...this.emptyEstimate('not_flat'),
        elapsedSec,
        sampleRateHz,
        tiltDeg,
        motionG,
      };
    }

    // Reject gross body motion / walking / picking up the phone (> 0.14 g RMS)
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
      };
    }

    if (elapsedSec < MIN_HR_WINDOW_SEC || rawFs < 15) {
      return {
        ...this.emptyEstimate('calibrating'),
        elapsedSec,
        sampleRateHz,
        tiltDeg,
        motionG,
      };
    }

    // Uniform resample target (up to 60 Hz for clean 5–25 Hz SCG complexes)
    const fs = Math.max(20, Math.min(60, Math.round(rawFs)));
    const times = this.samples.map((s) => s.t);
    const axU = resampleUniform(times, this.samples.map((s) => s.ax), fs);
    const ayU = resampleUniform(times, this.samples.map((s) => s.ay), fs);
    const azU = resampleUniform(times, this.samples.map((s) => s.az), fs);
    const hasLinearZ = this.samples.every((s) => typeof s.lz === 'number');
    const lzU = hasLinearZ
      ? resampleUniform(times, this.samples.map((s) => s.lz ?? 0), fs)
      : null;

    if (azU.length < fs * 5) {
      return {
        ...this.emptyEstimate('calibrating'),
        elapsedSec,
        sampleRateHz,
        tiltDeg,
        motionG,
      };
    }

    // Dorso-ventral Z-axis carries primary AO heartbeat vibration (add subtle residual from linear Z if present)
    const primaryZ = lzU ?? azU;

    // 1. High-frequency SCG cardiac band (adapts cleanly to phone's real accelerometer rate!)
    const scgLow = fs >= 42 ? 5.0 : 0.9;
    const scgHigh = fs >= 42 ? Math.min(24.0, fs * 0.42) : Math.min(10.0, fs * 0.4);
    const cardiacZ = butterworthBandpassZeroPhase(primaryZ, fs, scgLow, scgHigh);

    // 2. Smooth cardiac energy envelope (full-wave rectify -> cardiac rhythm bandpass 0.75–2.9 Hz)
    const rectified = cardiacZ.map((v) => Math.abs(v));
    const envelope = butterworthBandpassZeroPhase(rectified, fs, 0.75, 2.9);

    // Also compute a low-band ballistocardiogram fallback (0.75–2.9 Hz direct acceleration)
    const directLow = butterworthBandpassZeroPhase(primaryZ, fs, 0.75, 2.9);

    // Pick whichever signal (AO envelope vs direct low-band BCG) has stronger cardiac periodicity!
    const envSpec = analyzeSpectrum(envelope, fs, 0.75, 2.9, 0.02);
    const directSpec = analyzeSpectrum(directLow, fs, 0.75, 2.9, 0.02);
    const useEnvelope = envSpec.snrRatio >= directSpec.snrRatio * 0.92;
    const chosenBvp = useEnvelope ? envelope : directLow;
    const fftSpec = useEnvelope ? envSpec : directSpec;

    const fftHrBpm = Math.round(fftSpec.peakHz * 60);
    const acf = estimateHrByAutocorrelation(chosenBvp, fs, 45, 175);
    const acfHrBpm = acf.bpm;

    const diffBpm = acfHrBpm !== null ? Math.abs(fftHrBpm - acfHrBpm) : 99;
    const algorithmsAgree = acfHrBpm !== null && diffBpm <= 8;

    // Fused HR estimate
    const fusedHr = algorithmsAgree
      ? Math.round(fftHrBpm * 0.6 + (acfHrBpm as number) * 0.4)
      : fftHrBpm;

    // Honest Signal Quality Index (combines spectral SNR + autocorrelation periodicity + agreement)
    let sqi = Math.round(((fftSpec.snrRatio - 2.2) / 6.0) * 80 + acf.strength * 35);
    if (algorithmsAgree) sqi += 14;
    else if (acfHrBpm !== null && diffBpm > 20) sqi -= 22;
    sqi = Math.max(0, Math.min(100, sqi));

    if (sqi >= MIN_LOCK_SQI) {
      this.smoothedHr =
        this.smoothedHr === null ? fusedHr : Math.round(this.smoothedHr * 0.65 + fusedHr * 0.35);
    } else if (sqi < 15) {
      this.smoothedHr = null;
    }

    // 3. HRV (RMSSD ms) from clean cardiac envelope AO peaks
    if (this.smoothedHr !== null && elapsedSec >= 9 && sqi >= 42) {
      const rmssd = computeRmssdMs(chosenBvp, fs, this.smoothedHr);
      if (rmssd !== null) {
        this.smoothedHrv =
          this.smoothedHrv === null ? rmssd : Math.round(this.smoothedHrv * 0.7 + rmssd * 0.3);
      }
    } else if (this.smoothedHr === null) {
      this.smoothedHrv = null;
    }

    // 4. Respiratory rate from chest-wall tilt (pick whichever axis swings most in 0.13–0.48 Hz!)
    let breathWave: number[] = [];
    if (elapsedSec >= MIN_RR_WINDOW_SEC) {
      const rx = butterworthBandpassZeroPhase(axU, fs, 0.13, 0.48);
      const ry = butterworthBandpassZeroPhase(ayU, fs, 0.13, 0.48);
      const rz = butterworthBandpassZeroPhase(azU, fs, 0.13, 0.48);

      const sx = analyzeSpectrum(rx, fs, 0.13, 0.48, 0.01);
      const sy = analyzeSpectrum(ry, fs, 0.13, 0.48, 0.01);
      const sz = analyzeSpectrum(rz, fs, 0.13, 0.48, 0.01);

      // Select highest-SNR axis for chest-wall breathing motion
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
      breathWave = downsampleForPlot(normalizeForPlot(bestWave.slice(-Math.min(bestWave.length, fs * 12))));
    }

    const estimate: ScgEstimate = {
      elapsedSec,
      sampleRateHz,
      heartRateBpm: this.smoothedHr,
      fftHrBpm,
      acfHrBpm,
      algorithmsAgree,
      breathingRateRpm: this.smoothedRr,
      hrvRmssdMs: this.smoothedHrv,
      signalQualityPct: sqi,
      tiltDeg,
      motionG,
      cardiacWave: downsampleForPlot(normalizeForPlot(cardiacZ.slice(-Math.min(cardiacZ.length, fs * 4)))),
      envelopeWave: downsampleForPlot(normalizeForPlot(chosenBvp.slice(-Math.min(chosenBvp.length, fs * 6)))),
      breathWave,
      hint: sqi >= MIN_LOCK_SQI ? 'ok' : 'low_signal',
    };

    this.lastEstimate = estimate;
    return estimate;
  }

  getLastEstimate(): ScgEstimate {
    return this.lastEstimate;
  }
}
