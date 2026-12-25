/**
 * Saved Person Cough Profile engine ("Save a person's cough -> detect ONLY that person").
 *
 * Uses energy-weighted multi-frame spectral averaging across each recorded cough burst
 * (16 log-spaced frequency bands 150–6600 Hz + centroid, spread, ZCR & RMS proximity)
 * so timbre matching is dramatically more reliable than single-frame snapshots.
 *
 * When multiple people are saved, Respira automatically compares the live cough
 * against the selected target AND all other saved people (contrastive margin!).
 *
 * Privacy: 100% local in `localStorage` — zero raw audio ever saved or uploaded.
 */

import type { CoughSignature, CoughVoiceprint, NamedCoughProfile } from '../types';

const PROFILES_KEY = 'respira.v3.namedCoughs';
const ACTIVE_ID_KEY = 'respira.v3.activeCoughId';

const BAND_EDGES_HZ = [
  150, 210, 280, 360, 460, 580, 730, 910, 1140, 1420, 1780, 2220, 2780, 3480, 4350, 5400, 6600,
];

function l2Normalize(vec: number[]): number[] {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) sumSq += vec[i] * vec[i];
  const norm = Math.sqrt(sumSq);
  if (norm < 1e-8) return vec.map(() => 0);
  return vec.map((v) => v / norm);
}

function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 1e-8 ? Math.max(0, Math.min(1, dot / denom)) : 0;
}

/** Extracts a compact 20-number acoustic timbre signature from one FFT frame. */
export function extractCoughSignature(
  time: Float32Array,
  freq: Uint8Array,
  sampleRate: number,
  rms: number
): CoughSignature {
  const bands = new Array<number>(16).fill(0);
  const counts = new Array<number>(16).fill(0);
  const binHz = freq.length > 0 ? sampleRate / 2 / freq.length : 0;

  let weightedHz = 0;
  let totalMag = 0;
  for (let i = 0; i < freq.length; i++) {
    const hz = i * binHz;
    const mag = freq[i] / 255;
    if (hz >= 150 && hz < 6600) {
      totalMag += mag;
      weightedHz += hz * mag;
      for (let b = 0; b < 16; b++) {
        if (hz >= BAND_EDGES_HZ[b] && hz < BAND_EDGES_HZ[b + 1]) {
          bands[b] += Math.log1p(mag * 8);
          counts[b] += 1;
          break;
        }
      }
    }
  }

  for (let b = 0; b < 16; b++) {
    if (counts[b] > 0) bands[b] /= counts[b];
  }

  const centroidHz = totalMag > 1e-6 ? weightedHz / totalMag : 0;

  let varSum = 0;
  for (let i = 0; i < freq.length; i++) {
    const hz = i * binHz;
    if (hz >= 150 && hz < 6600) {
      const mag = freq[i] / 255;
      const d = hz - centroidHz;
      varSum += mag * d * d;
    }
  }
  const spreadHz = totalMag > 1e-6 ? Math.sqrt(varSum / totalMag) : 0;

  let zc = 0;
  for (let i = 1; i < time.length; i++) {
    if ((time[i] >= 0) !== (time[i - 1] >= 0)) zc += 1;
  }
  const zcr = time.length > 1 ? zc / (time.length - 1) : 0;

  return {
    bands16: l2Normalize(bands),
    centroidHz: Math.round(centroidHz),
    spreadHz: Math.round(spreadHz),
    zcr: Math.round(zcr * 1000) / 1000,
    peakRms: Math.round(rms * 10000) / 10000,
  };
}

/** Merges multiple frame/sample signatures into one energy-weighted voiceprint. */
export function buildCoughProfile(signatures: CoughSignature[], sampleCountOverride?: number): CoughVoiceprint | null {
  if (signatures.length === 0) return null;
  let weightSum = 0;
  const avgBands = new Array<number>(16).fill(0);
  let sumC = 0;
  let sumS = 0;
  let sumZ = 0;
  let sumR = 0;

  for (const s of signatures) {
    const w = Math.max(0.01, s.peakRms);
    weightSum += w;
    for (let b = 0; b < 16; b++) avgBands[b] += (s.bands16[b] ?? 0) * w;
    sumC += s.centroidHz * w;
    sumS += s.spreadHz * w;
    sumZ += s.zcr * w;
    sumR += s.peakRms * w;
  }

  return {
    bands16: l2Normalize(avgBands.map((v) => v / weightSum)),
    meanCentroidHz: Math.round(sumC / weightSum),
    meanSpreadHz: Math.round(sumS / weightSum),
    meanZcr: Math.round((sumZ / weightSum) * 1000) / 1000,
    meanPeakRms: Math.round((sumR / weightSum) * 10000) / 10000,
    samples: sampleCountOverride ?? signatures.length,
    updatedAt: Date.now(),
  };
}

/** Merges a newly recorded cough sample into an existing person's voiceprint. */
export function mergeVoiceprints(existing: CoughVoiceprint, nextSig: CoughSignature): CoughVoiceprint {
  const n = existing.samples;
  const newN = n + 1;
  const bands16 = l2Normalize(
    existing.bands16.map((v, i) => (v * n + (nextSig.bands16[i] ?? 0)) / newN)
  );
  return {
    bands16,
    meanCentroidHz: Math.round((existing.meanCentroidHz * n + nextSig.centroidHz) / newN),
    meanSpreadHz: Math.round((existing.meanSpreadHz * n + nextSig.spreadHz) / newN),
    meanZcr: Math.round(((existing.meanZcr * n + nextSig.zcr) / newN) * 1000) / 1000,
    meanPeakRms: Math.round(((existing.meanPeakRms * n + nextSig.peakRms) / newN) * 10000) / 10000,
    samples: newN,
    updatedAt: Date.now(),
  };
}

/**
 * Dedicated one-tap 2.5-second cough sample recorder.
 * Picks the **top 8 loudest frames** from the cough burst (ignoring silence!)
 * and averages them into a clean acoustic signature — zero raw audio stored!
 */
export async function recordCoughSampleSignature(
  durationMs = 2500,
  onLevel?: (pct: number) => void
): Promise<CoughSignature | null> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: 1,
    },
  });

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();
  if (ctx.state === 'suspended') await ctx.resume();

  const source = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  analyser.smoothingTimeConstant = 0.2;
  source.connect(analyser);

  const timeData = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
  const freqData = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
  const frames: Array<{ rms: number; sig: CoughSignature }> = [];

  try {
    const start = performance.now();
    await new Promise<void>((resolve) => {
      const step = () => {
        if (performance.now() - start >= durationMs) {
          resolve();
          return;
        }
        analyser.getFloatTimeDomainData(timeData);
        analyser.getByteFrequencyData(freqData);
        let sumSq = 0;
        for (let i = 0; i < timeData.length; i++) sumSq += timeData[i] * timeData[i];
        const rms = Math.sqrt(sumSq / timeData.length);
        onLevel?.(Math.min(100, Math.round(rms * 420)));

        if (rms >= 0.015) {
          frames.push({
            rms,
            sig: extractCoughSignature(timeData, freqData, ctx.sampleRate, rms),
          });
        }
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  } finally {
    for (const t of stream.getTracks()) t.stop();
    void ctx.close().catch(() => {});
  }

  if (frames.length < 3) return null;

  // Keep only the top 8 loudest burst frames (captures the true cough body!)
  frames.sort((a, b) => b.rms - a.rms);
  const top = frames.slice(0, Math.min(8, frames.length)).map((f) => f.sig);
  const merged = buildCoughProfile(top, 1);
  if (!merged) return null;

  return {
    bands16: merged.bands16,
    centroidHz: merged.meanCentroidHz,
    spreadHz: merged.meanSpreadHz,
    zcr: merged.meanZcr,
    peakRms: merged.meanPeakRms,
  };
}

function scoreSignatureAgainst(sig: CoughSignature, vp: CoughVoiceprint): number {
  const cos = cosineSimilarity(sig.bands16, vp.bands16);
  const cErr = Math.abs(sig.centroidHz - vp.meanCentroidHz) / Math.max(400, vp.meanCentroidHz);
  const sErr = Math.abs(sig.spreadHz - vp.meanSpreadHz) / Math.max(400, vp.meanSpreadHz);
  const zErr = Math.abs(sig.zcr - vp.meanZcr) / Math.max(0.05, vp.meanZcr);
  const scalarSim = Math.max(0, 1 - (cErr * 0.45 + sErr * 0.3 + zErr * 0.25) * 0.65);
  // Weighted timbre similarity (72% spectral shape + 28% centroid/spread/ZCR)
  const timbre = cos * 0.72 + scalarSim * 0.28;

  // Mild proximity weighting so softer neighbor coughs lose points without breaking slight movement
  const dbDiff =
    vp.meanPeakRms > 0.002 && sig.peakRms > 0.001
      ? 20 * Math.log10(sig.peakRms / vp.meanPeakRms)
      : 0;
  const prox = dbDiff >= -3 ? 1 : Math.max(0.15, Math.min(1, 1 + (dbDiff + 3) / 14));

  return Math.max(0, Math.min(1, timbre * 0.78 + prox * 0.22));
}

export interface NamedMatchResult {
  matchedTarget: boolean;
  targetScorePct: number;
  bestOtherName: string | null;
  bestOtherScorePct: number | null;
  reason: string;
}

/**
 * Matches a live cough signature strictly against the selected saved person
 * (and automatically compares against any other saved people when present!).
 */
export function matchNamedPerson(
  sig: CoughSignature | undefined,
  activeProfile: NamedCoughProfile | null,
  allProfiles: NamedCoughProfile[],
  strictnessPct: number
): NamedMatchResult {
  if (!activeProfile || !sig) {
    return {
      matchedTarget: true,
      targetScorePct: 100,
      bestOtherName: null,
      bestOtherScorePct: null,
      reason: 'All coughs allowed',
    };
  }

  const targetScore = scoreSignatureAgainst(sig, activeProfile.voiceprint);
  const targetScorePct = Math.round(targetScore * 100);

  let bestOther: NamedCoughProfile | null = null;
  let bestOtherScore = -1;
  for (const p of allProfiles) {
    if (p.id === activeProfile.id) continue;
    const s = scoreSignatureAgainst(sig, p.voiceprint);
    if (s > bestOtherScore) {
      bestOtherScore = s;
      bestOther = p;
    }
  }

  if (bestOther) {
    const otherPct = Math.round(bestOtherScore * 100);
    // Contrastive: must beat closest other saved person AND meet a minimum floor
    const matched = targetScorePct >= Math.max(48, strictnessPct - 10) && targetScore >= bestOtherScore + 0.03;
    return {
      matchedTarget: matched,
      targetScorePct,
      bestOtherName: bestOther.name,
      bestOtherScorePct: otherPct,
      reason: matched
        ? `${activeProfile.name} (${targetScorePct}% vs ${bestOther.name} ${otherPct}%)`
        : `${bestOther.name} (${otherPct}% vs ${activeProfile.name} ${targetScorePct}%)`,
    };
  }

  const matched = targetScorePct >= strictnessPct;
  return {
    matchedTarget: matched,
    targetScorePct,
    bestOtherName: null,
    bestOtherScorePct: null,
    reason: matched
      ? `${activeProfile.name} (${targetScorePct}%)`
      : `Not ${activeProfile.name} (${targetScorePct}% < ${strictnessPct}%)`,
  };
}

export function loadNamedProfiles(): NamedCoughProfile[] {
  try {
    const raw = localStorage.getItem(PROFILES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as NamedCoughProfile[]) : [];
  } catch {
    return [];
  }
}

export function saveNamedProfiles(profiles: NamedCoughProfile[]): void {
  try {
    localStorage.setItem(PROFILES_KEY, JSON.stringify(profiles));
  } catch {
    // Ignore storage errors
  }
}

export function loadActiveProfileId(): string | null {
  try {
    return localStorage.getItem(ACTIVE_ID_KEY) || null;
  } catch {
    return null;
  }
}

export function saveActiveProfileId(id: string | null): void {
  try {
    if (id) localStorage.setItem(ACTIVE_ID_KEY, id);
    else localStorage.removeItem(ACTIVE_ID_KEY);
  } catch {
    // Ignore storage errors
  }
}
