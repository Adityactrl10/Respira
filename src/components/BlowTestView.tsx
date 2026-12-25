import { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Mic,
  Square,
  Star,
  Trash2,
  Wind,
} from 'lucide-react';
import { computeBlowBaselineScore } from '../lib/analytics';
import type { BlowTestReading } from '../types';

interface BlowTestViewProps {
  blowTests: BlowTestReading[];
  onAddBlowTest: (reading: BlowTestReading) => void;
  onSetBaseline: (id: string) => void;
  onRemoveBlowTest: (id: string) => void;
}

/**
 * Smartphone Blow-Test ("Acoustic Airflow Trend"):
 * Zero external ML download, zero lag — uses Web Audio API FFT with raw mic gain
 * (`echoCancellation: false`, `autoGainControl: false`) to characterize a forced
 * 2–5 second exhalation against the user's OWN healthy baseline:
 *
 * - Duration (s): how long continuous forced airflow stayed above ambient floor
 * - Peak Force (0–100 relative): peak broadband airflow RMS energy
 * - Decay Index (0–100): smooth tapering after peak effort vs. abrupt cut-off
 * - Smoothness / Anti-Wheeze Ratio (%): broadband hiss (1.2–4.5 kHz) vs narrow
 *   tonal wheeze energy (250–1000 Hz)
 *
 * Honestly labeled as a RELATIVE trend tool — NOT a calibrated medical spirometer (L/min).
 */
export function BlowTestView({
  blowTests,
  onAddBlowTest,
  onSetBaseline,
  onRemoveBlowTest,
}: BlowTestViewProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);

  const [phase, setPhase] = useState<'idle' | 'ready' | 'blowing' | 'done'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [liveLevel, setLiveLevel] = useState(0);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [latestResult, setLatestResult] = useState<BlowTestReading | null>(null);

  const baselineScore = computeBlowBaselineScore(blowTests);

  const stopMic = () => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      for (const tr of streamRef.current.getTracks()) tr.stop();
      streamRef.current = null;
    }
    if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
  };

  useEffect(() => {
    return () => stopMic();
  }, []);

  const drawEnvelope = (curve: number[], peakVal: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { width, height } = canvas;
    ctx.fillStyle = '#091120';
    ctx.fillRect(0, 0, width, height);

    ctx.strokeStyle = 'rgba(148,163,184,0.12)';
    ctx.lineWidth = 1;
    for (let y = height / 4; y < height; y += height / 4) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    if (curve.length < 2) return;
    const denom = Math.max(0.08, peakVal * 1.15);

    ctx.beginPath();
    ctx.moveTo(0, height);
    for (let i = 0; i < curve.length; i++) {
      const x = (i / Math.max(1, curve.length - 1)) * width;
      const y = height - Math.min(1, curve[i] / denom) * (height * 0.85);
      ctx.lineTo(x, y);
    }
    ctx.lineTo(width, height);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, 0, 0, height);
    grad.addColorStop(0, 'rgba(34,211,238,0.45)');
    grad.addColorStop(1, 'rgba(34,211,238,0.02)');
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.beginPath();
    for (let i = 0; i < curve.length; i++) {
      const x = (i / Math.max(1, curve.length - 1)) * width;
      const y = height - Math.min(1, curve[i] / denom) * (height * 0.85);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = '#22d3ee';
    ctx.lineWidth = 2.5;
    ctx.stroke();
  };

  const handleStart = async () => {
    setError(null);
    setLatestResult(null);
    setElapsedSec(0);
    setLiveLevel(0);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 1,
        },
      });
      streamRef.current = stream;

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      if (ctx.state === 'suspended') await ctx.resume();
      audioCtxRef.current = ctx;

      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.25;
      source.connect(analyser);

      const timeData = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
      const freqData = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
      const binHz = ctx.sampleRate / 2 / freqData.length;

      setPhase('ready');
      const startTime = performance.now();
      let floorSamples: number[] = [];
      let noiseFloor = 0.015;
      let blowingStartedMs: number | null = null;
      let lastAboveMs = 0;
      let lastUiMs = 0;
      let curve: number[] = [];
      let peakRms = 0;
      let wheezeBandSum = 0;
      let broadbandSum = 0;
      let activeFrames = 0;

      const finishAttempt = (durationSec: number) => {
        stopMic();
        if (durationSec < 0.65 || peakRms < noiseFloor * 2.5 || activeFrames < 10) {
          setError('Blow was too soft or too short. Hold phone ~15 cm from your mouth and blow hard for 2–4 seconds.');
          setPhase('idle');
          return;
        }

        const clampedDur = Math.min(8, Math.round(durationSec * 100) / 100);
        const peakEnergy = Math.min(100, Math.round((peakRms / 0.28) * 100));
        // Decay smoothness: compare average tail energy (last 40% of blow) to peak
        const tailStart = Math.floor(curve.length * 0.6);
        const tailArr = curve.slice(tailStart);
        const tailAvg = tailArr.length > 0 ? tailArr.reduce((a, b) => a + b, 0) / tailArr.length : 0;
        const decayIndex = Math.max(
          10,
          Math.min(100, Math.round((1 - Math.abs(tailAvg / Math.max(0.01, peakRms) - 0.35)) * 100))
        );
        const airflowScore = Math.round(peakEnergy * Math.sqrt(Math.max(0.5, clampedDur)) * 10) / 10;

        // Higher ratio = clean broadband airflow; lower = prominent tonal narrow-band wheeze
        const totalSpec = Math.max(0.001, wheezeBandSum + broadbandSum);
        const wheezeRatioPct = Math.round((broadbandSum / totalSpec) * 100);

        const refScore = baselineScore ?? airflowScore;
        const relativePct = refScore > 0 ? Math.round((airflowScore / refScore) * 100) : 100;

        const reading: BlowTestReading = {
          id: `blow-${Date.now()}`,
          timestamp: Date.now(),
          durationSec: clampedDur,
          peakEnergy,
          airflowScore,
          wheezeRatioPct,
          decayIndex,
          relativePct,
          isBaseline: blowTests.length === 0,
          notes: '',
        };
        setLatestResult(reading);
        onAddBlowTest(reading);
        setPhase('done');
      };

      const tick = () => {
        if (!streamRef.current || !audioCtxRef.current) return;
        const now = performance.now();
        analyser.getFloatTimeDomainData(timeData);
        analyser.getByteFrequencyData(freqData);

        let sumSq = 0;
        for (let i = 0; i < timeData.length; i++) sumSq += timeData[i] * timeData[i];
        const rms = Math.sqrt(sumSq / timeData.length);

        let wheezeBand = 0;
        let broadband = 0;
        for (let i = 0; i < freqData.length; i++) {
          const hz = i * binHz;
          const mag = freqData[i] / 255;
          if (hz >= 250 && hz <= 950) wheezeBand += mag;
          else if (hz > 1200 && hz <= 4800) broadband += mag;
        }

        // First 0.45s calibrates ambient room noise floor
        if (now - startTime < 450) {
          floorSamples.push(rms);
          noiseFloor = Math.max(
            0.008,
            floorSamples.reduce((a, b) => a + b, 0) / floorSamples.length
          );
        } else {
          const threshold = Math.max(0.032, noiseFloor * 3.1);
          if (rms >= threshold) {
            if (blowingStartedMs === null) {
              blowingStartedMs = now;
              setPhase('blowing');
            }
            lastAboveMs = now;
            curve.push(rms);
            if (rms > peakRms) peakRms = rms;
            wheezeBandSum += wheezeBand;
            broadbandSum += broadband;
            activeFrames += 1;
          } else if (blowingStartedMs !== null) {
            curve.push(rms);
            if (now - lastAboveMs >= 550) {
              finishAttempt((lastAboveMs - blowingStartedMs) / 1000);
              return;
            }
          } else if (now - startTime > 9000) {
            stopMic();
            setError('No blow detected within 9 seconds. Tap Start and blow steadily toward the mic.');
            setPhase('idle');
            return;
          }
        }

        if (curve.length > 0) drawEnvelope(curve, peakRms);

        if (now - lastUiMs >= 90) {
          lastUiMs = now;
          setLiveLevel(Math.min(100, Math.round((rms / 0.25) * 100)));
          if (blowingStartedMs !== null) {
            setElapsedSec(Math.round(((now - blowingStartedMs) / 1000) * 10) / 10);
          }
        }

        if (blowingStartedMs !== null && now - blowingStartedMs >= 8000) {
          finishAttempt(8);
          return;
        }

        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    } catch {
      stopMic();
      setError('Microphone permission denied. Allow mic access and try again.');
      setPhase('idle');
    }
  };

  const zoneMeta = (pct: number | null) => {
    if (pct === null) return { label: 'Baseline', cls: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30' };
    if (pct >= 80) return { label: 'Green', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' };
    if (pct >= 50) return { label: 'Yellow', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30' };
    return { label: 'Red', cls: 'bg-rose-500/15 text-rose-300 border-rose-500/30' };
  };

  const sorted = [...blowTests].sort((a, b) => b.timestamp - a.timestamp);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-white tracking-tight">
            Smartphone Blow-Test (Acoustic Airflow Trend)
          </h2>
          <p className="text-sm text-slate-400 mt-0.5">
            Track relative lung-effort trend with zero peak-flow hardware — hold phone ~15 cm away and blow steadily for 2–4s.
          </p>
        </div>
        {baselineScore !== null && (
          <span className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-cyan-500/15 border border-cyan-500/35 text-cyan-200 text-xs font-semibold self-start">
            <Star className="h-3.5 w-3.5" />
            Baseline Index: {Math.round(baselineScore)}
          </span>
        )}
      </div>

      {error && (
        <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-sm">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
        <div className="xl:col-span-2 p-6 rounded-2xl bg-slate-900/75 border border-slate-800 space-y-5">
          <div className="flex items-center justify-between flex-wrap gap-2 text-xs">
            <span
              className={`font-semibold ${
                phase === 'blowing'
                  ? 'text-cyan-300'
                  : phase === 'ready'
                  ? 'text-amber-300'
                  : phase === 'done'
                  ? 'text-emerald-300'
                  : 'text-slate-400'
              }`}
            >
              {phase === 'idle' && 'Take a deep breath, tap Start, then blow hard toward the microphone.'}
              {phase === 'ready' && 'Listening… blow hard and steadily now!'}
              {phase === 'blowing' && `Capturing airflow… ${elapsedSec.toFixed(1)}s`}
              {phase === 'done' && 'Effort captured! Compare below against your healthy baseline.'}
            </span>
            <span className="font-mono text-slate-400">Mic Force: {liveLevel}%</span>
          </div>

          <canvas
            ref={canvasRef}
            width={720}
            height={148}
            className="w-full h-36 rounded-xl border border-slate-800 bg-[#091120]"
          />

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={phase === 'ready' || phase === 'blowing' ? () => { stopMic(); setPhase('idle'); } : handleStart}
              className={`inline-flex items-center gap-2 px-6 py-3 rounded-xl text-sm font-semibold text-white transition cursor-pointer shadow-lg ${
                phase === 'ready' || phase === 'blowing'
                  ? 'bg-rose-500 hover:bg-rose-600 shadow-rose-500/25'
                  : 'bg-gradient-to-r from-cyan-500 to-blue-600 hover:brightness-110 shadow-cyan-500/25'
              }`}
            >
              {phase === 'ready' || phase === 'blowing' ? (
                <Square className="h-4 w-4" />
              ) : (
                <Mic className="h-4 w-4" />
              )}
              {phase === 'ready' || phase === 'blowing' ? 'Cancel Test' : 'Start Blow Test'}
            </button>
            <span className="text-[11px] text-slate-500">
              First blow auto-sets your baseline. Star any healthy blow in History to update it.
            </span>
          </div>

          {latestResult && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-800">
              <div className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800">
                <span className="text-[10px] uppercase tracking-wider text-slate-400">vs. Baseline</span>
                <p className="text-2xl font-bold text-white mt-1 tabular-nums">
                  {latestResult.relativePct ?? 100}%
                </p>
                <span className={`inline-block mt-1 px-2 py-0.5 rounded-full border text-[10px] font-semibold ${zoneMeta(latestResult.relativePct).cls}`}>
                  {zoneMeta(latestResult.relativePct).label} Zone
                </span>
              </div>
              <div className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800">
                <span className="text-[10px] uppercase tracking-wider text-slate-400">Airflow Dur</span>
                <p className="text-2xl font-bold text-cyan-300 mt-1 tabular-nums">
                  {latestResult.durationSec}s
                </p>
                <p className="text-[10px] text-slate-500 mt-1">Sustained force</p>
              </div>
              <div className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800">
                <span className="text-[10px] uppercase tracking-wider text-slate-400">Peak Force</span>
                <p className="text-2xl font-bold text-emerald-300 mt-1 tabular-nums">
                  {latestResult.peakEnergy}
                </p>
                <p className="text-[10px] text-slate-500 mt-1">Relative (0–100)</p>
              </div>
              <div className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800">
                <span className="text-[10px] uppercase tracking-wider text-slate-400">Airflow Smooth</span>
                <p className="text-2xl font-bold text-purple-300 mt-1 tabular-nums">
                  {latestResult.wheezeRatioPct}%
                </p>
                <p className="text-[10px] text-slate-500 mt-1">Low tonal wheeze</p>
              </div>
            </div>
          )}
        </div>

        {/* History */}
        <div className="p-5 rounded-2xl bg-slate-900/75 border border-slate-800 space-y-3 h-fit">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white flex items-center gap-1.5">
              <Wind className="h-4 w-4 text-cyan-400" />
              Blow Test History
            </h3>
            <span className="text-[11px] font-mono text-slate-500">{sorted.length} saved</span>
          </div>
          {sorted.length === 0 ? (
            <p className="text-xs text-slate-500 py-8 text-center leading-relaxed">
              No blow tests yet. Complete one healthy 2–4s blow to establish your personal baseline — then compare anytime symptoms flare.
            </p>
          ) : (
            sorted.slice(0, 8).map((b) => {
              const pct = baselineScore ? Math.round((b.airflowScore / baselineScore) * 100) : 100;
              const z = zoneMeta(pct);
              return (
                <div
                  key={b.id}
                  className="p-3 rounded-xl bg-slate-800/50 border border-slate-700/60 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2">
                      <span className={`px-2 py-0.5 rounded-full border text-[10px] font-semibold ${z.cls}`}>
                        {pct}% · {z.label}
                      </span>
                      {b.isBaseline && (
                        <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-amber-300">
                          <CheckCircle2 className="h-3 w-3" /> Baseline
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onSetBaseline(b.id)}
                        title="Set as healthy personal baseline"
                        className={`cursor-pointer transition ${
                          b.isBaseline ? 'text-amber-300' : 'text-slate-600 hover:text-amber-300'
                        }`}
                      >
                        <Star className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onRemoveBlowTest(b.id)}
                        title="Delete entry"
                        className="text-slate-600 hover:text-rose-400 cursor-pointer transition"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  <p className="text-[11px] text-slate-300 font-mono">
                    {b.durationSec}s · Force {b.peakEnergy} · Smooth {b.wheezeRatioPct}%
                  </p>
                  <p className="text-[10px] text-slate-500">
                    {new Date(b.timestamp).toLocaleString([], {
                      month: 'short',
                      day: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </p>
                </div>
              );
            })
          )}
        </div>
      </div>

      <p className="text-[11px] text-slate-500 leading-relaxed">
        *Clinical honesty note:* This acoustic blow test measures <strong>relative changes against your own healthy baseline</strong> strictly on-device (0 bytes uploaded). Because phone mics vary by model and distance, it is <strong>not a calibrated spirometer</strong> and does not output clinical FEV₁ / L·min⁻¹ values.
      </p>
    </div>
  );
}
