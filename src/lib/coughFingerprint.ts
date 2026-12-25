/**
 * Zero-lag, 100% local Personal Cough Attribution engine (2-Person Guard).
 *
 * Solves the multi-person cough problem using 3 complementary layers:
 * 1. Timbre Voiceprint Matching (16-band log-spaced spectral envelope +
 *    spectral centroid, spread & ZCR — captures vocal-tract resonance & chest timbre).
 * 2. Proximity / Distance Energy Gate (inverse-square law: ~6 dB drop per 2× distance).
 * 3. Optional Contrastive Reject Profile ("Other Person" enrollment):
 *    Scores `similarity(You) - similarity(Other)` so two people sitting right beside
 *    each other can be separated reliably — zero raw audio stored or uploaded!
 *
 * Stored vector per profile: only 20 floats (~250 bytes in localStorage).
 */

import type { CoughSignature, CoughVoiceprint } from '../types';

const STORAGE_KEY = 'respira.v3.coughVoiceprints';

/** 16 log-spaced frequency band edges (Hz) covering chest thump through crisp upper cough hiss */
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

/** Extracts a compact, speaker-discriminative 20-value signature from a cough burst frame. */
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
          // Log compression matches human auditory / vocal-tract timbre perception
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

  // Spectral spread (bandwidth around centroid)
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

/** Builds a normalized personal cough voiceprint from 2–5 enrolled cough signatures. */
export function buildCoughProfile(signatures: CoughSignature[]): CoughVoiceprint | null {
  if (signatures.length === 0) return null;
  const n = signatures.length;
  const avgBands = new Array<number>(16).fill(0);
  let sumC = 0;
  let sumS = 0;
  let sumZ = 0;
  let sumR = 0;

  for (const s of signatures) {
    for (let b = 0; b < 16; b++) avgBands[b] += s.bands16[b] ?? 0;
    sumC += s.centroidHz;
    sumS += s.spreadHz;
    sumZ += s.zcr;
    sumR += s.peakRms;
  }

  return {
    bands16: l2Normalize(avgBands.map((v) => v / n)),
    meanCentroidHz: Math.round(sumC / n),
    meanSpreadHz: Math.round(sumS / n),
    meanZcr: Math.round((sumZ / n) * 1000) / 1000,
    meanPeakRms: Math.round((sumR / n) * 10000) / 10000,
    samples: n,
    updatedAt: Date.now(),
  };
}

function rawMatchScore(sig: CoughSignature, profile: CoughVoiceprint): {
  timbre: number;
  proximity: number;
  dbDiff: number;
  combined: number;
} {
  const cos = cosineSimilarity(sig.bands16, profile.bands16);
  const cErr = Math.abs(sig.centroidHz - profile.meanCentroidHz) / Math.max(400, profile.meanCentroidHz);
  const sErr = Math.abs(sig.spreadHz - profile.meanSpreadHz) / Math.max(400, profile.meanSpreadHz);
  const zErr = Math.abs(sig.zcr - profile.meanZcr) / Math.max(0.05, profile.meanZcr);
  const scalarSim = Math.max(0, 1 - (cErr * 0.45 + sErr * 0.3 + zErr * 0.25) * 0.7);
  // 70% spectral-shape cosine + 30% centroid/spread/ZCR similarity
  const timbre = Math.max(0, Math.min(1, cos * 0.7 + scalarSim * 0.3));

  // Proximity energy gate (negative dB = softer/farther than enrolled cough)
  const dbDiff =
    profile.meanPeakRms > 0.002 && sig.peakRms > 0.001
      ? 20 * Math.log10(sig.peakRms / profile.meanPeakRms)
      : 0;
  // Equal or louder than enrolled gets 1.0; -6 dB (2× farther) ~ 0.62; -12 dB (4× farther) ~ 0.25
  const proximity = dbDiff >= -2 ? 1 : Math.max(0.05, Math.min(1, 1 + (dbDiff + 2) / 13));

  const combined = timbre * 0.68 + proximity * 0.32;
  return { timbre, proximity, dbDiff, combined };
}

export interface CoughAttributionResult {
  isOwner: boolean;
  ownerScorePct: number;
  timbreSimPct: number;
  proximityDb: number;
  otherScorePct: number | null;
  reason: string;
}

/**
 * Decides whether a detected cough belongs to the enrolled owner or someone else nearby.
 * If an optional `otherProfile` is enrolled, applies contrastive margin comparison!
 */
export function evaluateCoughOwner(
  sig: CoughSignature | undefined,
  myProfile: CoughVoiceprint | null,
  otherProfile: CoughVoiceprint | null,
  strictnessPct: number,
  proximityCutoffDb: number
): CoughAttributionResult {
  if (!myProfile || !sig) {
    return {
      isOwner: true,
      ownerScorePct: 100,
      timbreSimPct: 100,
      proximityDb: 0,
      otherScorePct: null,
      reason: 'No profile enrolled',
    };
  }

  const mine = rawMatchScore(sig, myProfile);
  const ownerScorePct = Math.round(mine.combined * 100);
  const timbreSimPct = Math.round(mine.timbre * 100);
  const proximityDb = Math.round(mine.dbDiff * 10) / 10;

  // Hard proximity drop gate: much quieter than enrolled near-field cough -> reject immediately
  if (mine.dbDiff < proximityCutoffDb) {
    return {
      isOwner: false,
      ownerScorePct,
      timbreSimPct,
      proximityDb,
      otherScorePct: otherProfile ? Math.round(rawMatchScore(sig, otherProfile).combined * 100) : null,
      reason: `Too far (${proximityDb} dB)`,
    };
  }

  if (otherProfile) {
    const other = rawMatchScore(sig, otherProfile);
    const otherScorePct = Math.round(other.combined * 100);
    // Contrastive decision: must beat neighbor profile AND meet minimum floor
    const isOwner = ownerScorePct >= Math.max(50, strictnessPct - 8) && mine.combined >= other.combined + 0.04;
    return {
      isOwner,
      ownerScorePct,
      timbreSimPct,
      proximityDb,
      otherScorePct,
      reason: isOwner
        ? `Matched You (${ownerScorePct}% vs Other ${otherScorePct}%)`
        : `Matched Other (${otherScorePct}% vs You ${ownerScorePct}%)`,
    };
  }

  const isOwner = ownerScorePct >= strictnessPct;
  return {
    isOwner,
    ownerScorePct,
    timbreSimPct,
    proximityDb,
    otherScorePct: null,
    reason: isOwner
      ? `Voiceprint match (${ownerScorePct}%)`
      : `Low match (${ownerScorePct}% < ${strictnessPct}%)`,
  };
}

export interface SavedVoiceprintPair {
  mine: CoughVoiceprint | null;
  other: CoughVoiceprint | null;
}

export function loadCoughVoiceprints(): SavedVoiceprintPair {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { mine: null, other: null };
    const parsed = JSON.parse(raw) as Partial<SavedVoiceprintPair>;
    return {
      mine: parsed.mine ?? null,
      other: parsed.other ?? null,
    };
  } catch {
    return { mine: null, other: null };
  }
}

export function saveCoughVoiceprints(pair: SavedVoiceprintPair): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(pair));
  } catch {
    // Ignore storage errors
  }
}
