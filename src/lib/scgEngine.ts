/**
 * On-device SCG + GCG (Seismocardiography + Gyrocardiography) DSP engine.
 *
 * Measures mechanical cardiac recoil and chest-wall breathing motion using the
 * smartphone's built-in 3-axis accelerometer AND gyroscope (`DeviceMotionEvent`):
 *
 * 1. SCG (Linear Z-axis micro-vibrations): AO (Aortic Valve Opening) systolic impulses.
 * 2. GCG (Gyroscope rotationRate X/Y/Z): Rotational cardiac recoil — fused with SCG
 *    for dramatically cleaner beat-peak SNR (zero camera, works in complete darkness).
 * 3. Respiratory Tilt (0.13–0.48 Hz gravity projection): Smooth inhale/exhale wave.
 * 4. Cardiac Metrics:
 *    - Dual HR estimator fusion (Zero-phase Butterworth DFT + Autocorrelation)
 *    - Individual systolic beat markers + Inter-Beat Intervals (IBIs in ms)
 *    - Ensemble-averaged single cardiac cycle template (Systole -> Diastole)
 *    - HRV metrics: RMSSD (ms), SDNN (ms), Avg IBI (ms), Rhythm Consistency (%)
 *
 * Privacy: 100% local in-memory processing; zero sensor bytes leave the device.
 */

export interface ScgSample {
  t: number; // seconds from scan start
  ax: number; // m/s^2 including gravity
  ay: number;
  az: number;
  /** Linear acceleration Z without gravity (optional) */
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
  /** Beat regularity consistency in [0, 100] (derived from IBI CV) */
  regularityPct: number | null;
  signalQualityPct: number;
  tiltDeg: number;
  motionG: number;
  /** Normalized raw cardiac waveform (last ~4.5s) */
  cardiacWave: number[];
  /** Normalized fused SCG+GCG envelope (last ~8s) */
  envelopeWave: number[];
  /** Indices into `envelopeWave` corresponding to detected systolic AO beats */
  envelopeBeatIndices: number[];
  /** Ensemble-averaged single heartbeat cycle (Systole -> Diastole, ~0.85s) */
  ensembleCycle: number[];
  /** Individual valid IBIs (ms) for cycle-distribution chart */
  ibiSeriesMs: number[];
  /** Normalized chest-wall respiratory wave (last ~12s) */
  breathWave: number[];
  /** Timestamp (seconds from scan start) of the most recent valid detected AO beat */
  lastBeatTimeSec: number | null;
  /** True only when strict anti-false-reading gates pass */
  isReliableLock: boolean;
  hint: ScgHint;
}

const MAX_WINDOW_SEC = 65; // Holds a full 60s clinical recording for post-scan Cardio-Wave review
const MIN_HR_WINDOW_SEC = 7;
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

function analyzeSpectrum(
  signal: number[],
  fs: number,
  minHz: number,
  maxHz: number,
  stepHz: number
): { peakHz: number; snrRatio: number } {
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
  return { peakHz, snrRatio };
}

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
    for (let i = 0; i < limit; i++) sum += centered[i] * centered[i + lag];
    const normCorr = sum / r0;
    if (normCorr > bestCorr) {
      bestCorr = normCorr;
      bestLag = lag;
    }
  }

  if (bestCorr < 0.16) return { bpm: null, strength: Math.max(0, bestCorr) };
  return { bpm: Math.round((fs * 60) / bestLag), strength: bestCorr };
}

function detectSystolicBeats(envelope: number[], fs: number, expectedBpm: number): number[] {
  const avg = mean(envelope);
  const s = std(envelope, avg);
  if (s < 1e-8) return [];

  const minGap = Math.max(
    Math.floor(fs * 0.34),
    Math.floor((fs * 60) / Math.max(60, expectedBpm * 1.45))
  );
  const threshold = avg + s * 0.38;

  const peaks: number[] = [];
  let lastIdx = -minGap;
  for (let i = 1; i < envelope.length - 1; i++) {
    if (
      envelope[i] > threshold &&
      envelope[i] >= envelope[i - 1] &&
      envelope[i] > envelope[i + 1] &&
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

  const ibis: number[] = [];
  for (let i = 1; i < peaks.length; i++) {
    const dtMs = ((peaks[i] - peaks[i - 1]) / fs) * 1000;
    if (dtMs >= 350 && dtMs <= 1350) ibis.push(Math.round(dtMs));
  }

  if (ibis.length < 3) {
    return {
      ibis,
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
  const regularityPct = Math.max(0, Math.min(100, Math.round((1 - cv * 2.2) * 100)));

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

    const recentX = this.samples.slice(-30).map((s) => s.ax);
    const recentY = this.samples.slice(-30).map((s) => s.ay);
    const recentZ = this.samples.slice(-30).map((s) => s.az);
    const totalRecentStd = std(recentX) + std(recentY) + std(recentZ);

    if (elapsedSec > 1.5 && totalRecentStd < 0.0005) {
      return { ...this.emptyEstimate('dead_sensor'), elapsedSec, sampleRateHz, tiltDeg };
    }

    const motionG =
      Math.round(
        (Math.sqrt(std(recentX) ** 2 + std(recentY) ** 2 + std(recentZ) ** 2) / 9.81) * 1000
      ) / 1000;

    if (tiltDeg > 72 && elapsedSec > 2) {
      this.smoothedHr = null;
      this.smoothedRr = null;
      this.smoothedHrv = null;
      return { ...this.emptyEstimate('not_flat'), elapsedSec, sampleRateHz, tiltDeg, motionG };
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
      };
    }

    if (elapsedSec < MIN_HR_WINDOW_SEC || rawFs < 15) {
      return { ...this.emptyEstimate('calibrating'), elapsedSec, sampleRateHz, tiltDeg, motionG };
    }

    // Use last 22s for responsive live tracking, keeping full 60s for final Cardio-Wave/IBI stats
    const fs = Math.max(20, Math.min(60, Math.round(rawFs)));
    const analysisSamples =
      elapsedSec > 24 ? this.samples.filter((s) => s.t >= latest.t - 24) : this.samples;
    const times = analysisSamples.map((s) => s.t);
    const axU = resampleUniform(times, analysisSamples.map((s) => s.ax), fs);
    const ayU = resampleUniform(times, analysisSamples.map((s) => s.ay), fs);
    const azU = resampleUniform(times, analysisSamples.map((s) => s.az), fs);
    const hasLinearZ = analysisSamples.every((s) => typeof s.lz === 'number');
    const lzU = hasLinearZ
      ? resampleUniform(times, analysisSamples.map((s) => s.lz ?? 0), fs)
      : null;

    // Gyrocardiography (GCG) check
    const hasGyro = analysisSamples.filter(
      (s) => typeof s.gx === 'number' && typeof s.gy === 'number' && typeof s.gz === 'number'
    ).length > analysisSamples.length * 0.85;

    if (azU.length < fs * 5) {
      return { ...this.emptyEstimate('calibrating'), elapsedSec, sampleRateHz, tiltDeg, motionG };
    }

    // 1. SCG linear Z-axis cardiac vibrations (5–24 Hz AO peaks on >=42 Hz sensors)
    const scgLow = fs >= 42 ? 5.0 : 0.9;
    const scgHigh = fs >= 42 ? Math.min(24.0, fs * 0.42) : Math.min(10.0, fs * 0.4);
    const primaryZ = lzU ?? azU;
    const cardiacScg = butterworthBandpassZeroPhase(primaryZ, fs, scgLow, scgHigh);
    const envScg = normalizeForPlot(
      butterworthBandpassZeroPhase(cardiacScg.map((v) => Math.abs(v)), fs, 0.75, 2.9)
    );

    // 2. GCG gyroscope fusion (rotational cardiac micro-recoil)
    let usedGyroscope = false;
    let fusedEnvelope = envScg;
    if (hasGyro) {
      const gyroMag = analysisSamples.map((s) =>
        Math.sqrt((s.gx ?? 0) ** 2 + (s.gy ?? 0) ** 2 + (s.gz ?? 0) ** 2)
      );
      if (std(gyroMag) > 0.005) {
        const gU = resampleUniform(times, gyroMag, fs);
        const cardiacGcg = butterworthBandpassZeroPhase(gU, fs, scgLow, scgHigh);
        const envGcg = normalizeForPlot(
          butterworthBandpassZeroPhase(cardiacGcg.map((v) => Math.abs(v)), fs, 0.75, 2.9)
        );
        usedGyroscope = true;
        // Blend SCG (60%) + GCG (40%) envelopes
        fusedEnvelope = envScg.map((v, i) => v * 0.6 + (envGcg[i] ?? 0) * 0.4);
      }
    }

    const directLow = butterworthBandpassZeroPhase(primaryZ, fs, 0.75, 2.9);
    const envSpec = analyzeSpectrum(fusedEnvelope, fs, 0.75, 2.9, 0.02);
    const directSpec = analyzeSpectrum(directLow, fs, 0.75, 2.9, 0.02);
    const useEnvelope = envSpec.snrRatio >= directSpec.snrRatio * 0.9;
    const chosenBvp = useEnvelope ? fusedEnvelope : normalizeForPlot(directLow);
    const fftSpec = useEnvelope ? envSpec : directSpec;

    const fftHrBpm = Math.round(fftSpec.peakHz * 60);
    const acf = estimateHrByAutocorrelation(chosenBvp, fs, 45, 175);
    const acfHrBpm = acf.bpm;

    const diffBpm = acfHrBpm !== null ? Math.abs(fftHrBpm - acfHrBpm) : 99;
    const algorithmsAgree = acfHrBpm !== null && diffBpm <= 10;
    const fusedHr = algorithmsAgree
      ? Math.round(fftHrBpm * 0.6 + (acfHrBpm as number) * 0.4)
      : fftHrBpm;

    // Anti-false-reading gate 1: check physical vibration floor (rejects motionless desk/table noise)
    const rawCardiacStd = std(cardiacScg);
    const hasRealMicroVibration = rawCardiacStd >= 0.0022 || usedGyroscope;

    let sqi = Math.round(((fftSpec.snrRatio - 2.4) / 6.2) * 74 + acf.strength * 38);
    if (usedGyroscope) sqi += 5;
    if (algorithmsAgree) sqi += 16;
    else if (acfHrBpm !== null && diffBpm > 18) sqi -= 28;
    else if (acfHrBpm === null) sqi -= 18;
    if (!hasRealMicroVibration) sqi = Math.min(sqi, 20);
    sqi = Math.max(0, Math.min(100, sqi));

    // Anti-false-reading gate 2: require FFT+ACF agreement OR very strong SNR + ACF periodicity
    const strongConsensus =
      hasRealMicroVibration &&
      sqi >= MIN_LOCK_SQI &&
      (algorithmsAgree || (fftSpec.snrRatio >= 5.2 && acf.strength >= 0.3));

    // Anti-false-reading gate 3: reject sudden impossible BPM jumps (>24 BPM) unless confirmed twice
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
        // Large jump requires 3 consecutive consistent detections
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

    // 3. Systolic beat markers, IBI distribution, HRV (RMSSD & SDNN), and ensemble cycle
    const allPeaks =
      this.smoothedHr !== null ? detectSystolicBeats(chosenBvp, fs, this.smoothedHr) : [];
    const cycleStats = computeCycleStats(allPeaks, fs);
    // Reject wildly erratic beat patterns as likely motion/table artifacts
    const regularityOk =
      cycleStats.regularityPct === null || cycleStats.regularityPct >= 38;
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

    const ensembleCycle = buildEnsembleCycle(
      normalizeForPlot(cardiacScg),
      allPeaks,
      fs
    );

    // Slice last 8s of envelope + map beat marker indices onto downsampled plot array
    const envTailLen = Math.min(chosenBvp.length, fs * 8);
    const envStartIdx = chosenBvp.length - envTailLen;
    const envTail = chosenBvp.slice(envStartIdx);
    const envPlot = downsampleForPlot(envTail, 200);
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
      normalizeForPlot(cardiacScg.slice(-Math.min(cardiacScg.length, fs * 4.5))),
      200
    ).values;

    const estimate: ScgEstimate = {
      elapsedSec,
      sampleRateHz,
      usedGyroscope,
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
