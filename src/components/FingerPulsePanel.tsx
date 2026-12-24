import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Fingerprint,
  Flashlight,
  HeartPulse,
  Play,
  Square,
  Wind,
} from 'lucide-react';
import { STRINGS, type Lang } from '../lib/i18n';
import { RespiraPpgEngine, type PpgEstimate } from '../lib/ppgEngine';
import { speakInstruction, stopSpeaking } from '../lib/voice';
import type { VitalsReading } from '../types';

interface FingerPulsePanelProps {
  lang: Lang;
  voiceEnabled: boolean;
  beatSoundOn: boolean;
  onUnlockAudio: () => void;
  onPlayBeatBeep: () => void;
  onPlayCueBeep: (freq?: number, durationSec?: number) => void;
  onSaveReading: (reading: VitalsReading) => void;
  onSavedBanner: (msg: string) => void;
}

interface WakeLockSentinelLike {
  release: () => Promise<void>;
}

interface ExtendedMediaTrackCapabilities extends MediaTrackCapabilities {
  torch?: boolean;
}

interface ExtendedMediaTrackConstraintSet extends MediaTrackConstraintSet {
  torch?: boolean;
}

export function FingerPulsePanel({
  lang,
  voiceEnabled,
  beatSoundOn,
  onUnlockAudio,
  onPlayBeatBeep,
  onPlayCueBeep,
  onSaveReading,
  onSavedBanner,
}: FingerPulsePanelProps) {
  const t = STRINGS[lang].scg;
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const sampleCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const waveCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const rafRef = useRef<number | null>(null);
  const computeTimerRef = useRef<number | null>(null);
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null);
  const engineRef = useRef<RespiraPpgEngine>(new RespiraPpgEngine());
  const startMsRef = useRef<number>(0);
  const lastSampleMsRef = useRef<number>(0);
  const lastBeepedBeatSecRef = useRef<number | null>(null);
  const beatSoundOnRef = useRef(beatSoundOn);
  const voiceEnabledRef = useRef(voiceEnabled);
  const langRef = useRef(lang);
  const tRef = useRef(t);
  const targetSecRef = useRef(15);

  const [targetSec, setTargetSec] = useState<15 | 30>(15);
  const [phase, setPhase] = useState<'idle' | 'scanning' | 'complete'>('idle');
  const [torchStatus, setTorchStatus] = useState<'off' | 'on' | 'unsupported'>('off');
  const [error, setError] = useState<string | null>(null);
  const [heartFlash, setHeartFlash] = useState(false);
  const [estimate, setEstimate] = useState<PpgEstimate>(() =>
    engineRef.current.emptyEstimate('calibrating')
  );

  beatSoundOnRef.current = beatSoundOn;
  voiceEnabledRef.current = voiceEnabled;
  langRef.current = lang;
  tRef.current = t;
  targetSecRef.current = targetSec;

  const drawWave = (est: PpgEstimate) => {
    const canvas = waveCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { width, height } = canvas;
    ctx.fillStyle = '#091120';
    ctx.fillRect(0, 0, width, height);

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.1)';
    ctx.lineWidth = 1;
    for (let x = 0; x < width; x += 48) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
    ctx.beginPath();
    ctx.moveTo(0, height / 2);
    ctx.lineTo(width, height / 2);
    ctx.stroke();

    const data = est.pulseWave;
    if (data.length < 2) return;

    ctx.strokeStyle = est.fingerOn ? '#fb7185' : '#64748b';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    for (let i = 0; i < data.length; i++) {
      const x = (i / (data.length - 1)) * width;
      const y = height / 2 - (data[i] / 2.6) * (height * 0.42);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    if (est.fingerOn && est.beatIndices.length > 0) {
      for (const idx of est.beatIndices) {
        if (idx < 0 || idx >= data.length) continue;
        const x = (idx / (data.length - 1)) * width;
        const y = height / 2 - (data[idx] / 2.6) * (height * 0.42);
        ctx.beginPath();
        ctx.arc(x, y, 4.2, 0, Math.PI * 2);
        ctx.fillStyle = '#fb7185';
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
      }
    }
  };

  const releaseWakeLock = () => {
    if (wakeLockRef.current) {
      void wakeLockRef.current.release().catch(() => {});
      wakeLockRef.current = null;
    }
  };

  const requestWakeLock = async () => {
    try {
      const nav = navigator as unknown as {
        wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> };
      };
      if (nav.wakeLock) {
        wakeLockRef.current = await nav.wakeLock.request('screen');
      }
    } catch {
      // Ignore if wake lock unavailable
    }
  };

  const stopCameraAndTimers = () => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (computeTimerRef.current !== null) {
      window.clearInterval(computeTimerRef.current);
      computeTimerRef.current = null;
    }
    const track = trackRef.current;
    if (track) {
      try {
        void track.applyConstraints({
          advanced: [{ torch: false } as ExtendedMediaTrackConstraintSet],
        }).catch(() => {});
      } catch {
        // Ignore if torch unsupported
      }
      trackRef.current = null;
    }
    if (streamRef.current) {
      for (const tr of streamRef.current.getTracks()) {
        tr.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    releaseWakeLock();
    setTorchStatus('off');
  };

  const stopScan = (markComplete = false) => {
    stopCameraAndTimers();
    if (!markComplete) {
      stopSpeaking();
    }
    setPhase(markComplete ? 'complete' : 'idle');
  };

  useEffect(() => {
    return () => {
      stopCameraAndTimers();
      stopSpeaking();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleStart = async () => {
    setError(null);
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      !navigator.mediaDevices.getUserMedia
    ) {
      setError(
        'Camera API is unavailable. Open your live Vercel HTTPS link on a smartphone to use Finger Pulse.'
      );
      return;
    }

    engineRef.current.reset();
    lastBeepedBeatSecRef.current = null;
    lastSampleMsRef.current = 0;
    setEstimate(engineRef.current.emptyEstimate('calibrating'));

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 320 },
          height: { ideal: 240 },
          frameRate: { ideal: 30 },
        },
        audio: false,
      });
      streamRef.current = stream;
      const track = stream.getVideoTracks()[0] ?? null;
      trackRef.current = track;

      // Attempt to turn on the smartphone flashlight (works on Android Chrome; often blocked on iOS Safari)
      let torchEnabled = false;
      if (track) {
        try {
          const caps = (track.getCapabilities?.() ?? {}) as ExtendedMediaTrackCapabilities;
          if (caps.torch === undefined || caps.torch === true) {
            await track.applyConstraints({
              advanced: [{ torch: true } as ExtendedMediaTrackConstraintSet],
            });
            torchEnabled = true;
          }
        } catch {
          torchEnabled = false;
        }
      }
      setTorchStatus(torchEnabled ? 'on' : 'unsupported');

      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        await video.play();
      }

      startMsRef.current = performance.now();
      setPhase('scanning');
      void requestWakeLock();
      onUnlockAudio();
      onPlayCueBeep(740, 0.12);
      speakInstruction(tRef.current.fingerVoiceStart, langRef.current, voiceEnabledRef.current);

      const sampleFrame = () => {
        const vid = videoRef.current;
        const canvas = sampleCanvasRef.current;
        const now = performance.now();
        if (vid && canvas && vid.readyState >= 2 && now - lastSampleMsRef.current >= 28) {
          lastSampleMsRef.current = now;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (ctx) {
            const w = canvas.width;
            const h = canvas.height;
            ctx.drawImage(vid, 0, 0, w, h);
            // Central 60% ROI avoids lens vignette/corners
            const x0 = Math.floor(w * 0.2);
            const y0 = Math.floor(h * 0.2);
            const rw = Math.floor(w * 0.6);
            const rh = Math.floor(h * 0.6);
            const pixels = ctx.getImageData(x0, y0, rw, rh).data;
            let rSum = 0;
            let gSum = 0;
            let bSum = 0;
            const count = pixels.length / 4;
            for (let i = 0; i < pixels.length; i += 4) {
              rSum += pixels[i];
              gSum += pixels[i + 1];
              bSum += pixels[i + 2];
            }
            engineRef.current.pushSample({
              t: (now - startMsRef.current) / 1000,
              r: rSum / count,
              g: gSum / count,
              b: bSum / count,
            });
          }
        }
        rafRef.current = requestAnimationFrame(sampleFrame);
      };
      rafRef.current = requestAnimationFrame(sampleFrame);

      computeTimerRef.current = window.setInterval(() => {
        const est = engineRef.current.compute();
        setEstimate(est);
        drawWave(est);

        if (
          beatSoundOnRef.current &&
          est.isReliableLock &&
          est.lastBeatTimeSec !== null &&
          (lastBeepedBeatSecRef.current === null ||
            est.lastBeatTimeSec > lastBeepedBeatSecRef.current + 0.25)
        ) {
          lastBeepedBeatSecRef.current = est.lastBeatTimeSec;
          onPlayBeatBeep();
          setHeartFlash(true);
          window.setTimeout(() => setHeartFlash(false), 180);
        }

        const elapsedWall = (performance.now() - startMsRef.current) / 1000;
        if (elapsedWall >= targetSecRef.current && est.elapsedSec >= targetSecRef.current - 1) {
          onPlayCueBeep(880, 0.18);
          speakInstruction(tRef.current.fingerVoiceComplete, langRef.current, voiceEnabledRef.current);
          try {
            navigator.vibrate?.([100, 70, 140]);
          } catch {
            // Ignore
          }
          stopScan(true);
        }
      }, 220);
    } catch {
      stopCameraAndTimers();
      setError(
        'Camera permission denied or rear camera unavailable. Allow Camera access in your browser settings and try again.'
      );
      setPhase('idle');
    }
  };

  const handleSave = () => {
    if (estimate.heartRateBpm === null) return;
    onSaveReading({
      id: `ppg-${Date.now()}`,
      timestamp: Date.now(),
      heartRateBpm: estimate.heartRateBpm,
      breathingRateRpm: estimate.breathingRateRpm ?? 0,
      hrvRmssdMs: estimate.hrvRmssdMs ?? 0,
      sdnnMs: estimate.sdnnMs ?? 0,
      avgIbiMs: estimate.avgIbiMs ?? 0,
      beatCount: estimate.beatCount,
      signalQualityPct: estimate.signalQualityPct,
      durationSec: Math.round(estimate.elapsedSec),
      sampleRateHz: estimate.sampleRateHz,
      usedGyroscope: false,
      method: 'finger-ppg',
    });
    onSavedBanner('Finger Pulse (PPG) reading saved — Flare Risk Score and Doctor Brief updated!');
    setPhase('idle');
  };

  const progressPct = Math.min(100, Math.round((estimate.elapsedSec / targetSec) * 100));
  const hintText =
    phase === 'complete'
      ? `Scan complete (${Math.round(estimate.elapsedSec)}s) — review pulse wave below & tap Save Reading`
      : phase === 'idle'
      ? 'Ready to measure fingertip pulse'
      : estimate.hint === 'too_dark'
      ? 'Too dark — make sure flashlight is on or hold near a bright light'
      : estimate.hint === 'saturated'
      ? 'Overexposed — press fingertip gently to cover the lens completely'
      : estimate.hint === 'no_finger'
      ? 'No fingertip detected — cover the rear camera & flash gently (not flat on a table)'
      : estimate.hint === 'calibrating'
      ? `Finger detected — stabilizing blood pulse (${estimate.sampleRateHz || '--'} Hz)…`
      : estimate.hint === 'ok'
      ? 'Fingertip pulse locked — keep still until scan finishes'
      : 'Searching for steady pulse wave — relax hand & press gently (not too hard)';

  const canSave =
    (phase === 'scanning' || phase === 'complete') &&
    estimate.heartRateBpm !== null &&
    estimate.signalQualityPct >= 48 &&
    estimate.beatCount >= 5;

  const maxIbi = Math.max(1000, ...(estimate.ibiSeriesMs.length ? estimate.ibiSeriesMs : [1000]));

  return (
    <div className="space-y-5">
      {error && (
        <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-sm">
          {error}
        </div>
      )}

      {/* Placement Guide + Duration Selector + Live Mini Camera Contact Glow */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 rounded-xl bg-slate-950/70 border border-slate-800">
        <div className="flex items-start gap-3">
          <div className="relative h-12 w-12 rounded-xl overflow-hidden bg-slate-900 border border-slate-700 flex items-center justify-center shrink-0">
            <video
              ref={videoRef}
              playsInline
              muted
              autoPlay
              className={`h-full w-full object-cover ${phase === 'scanning' ? 'opacity-100' : 'opacity-0'}`}
            />
            {phase !== 'scanning' && (
              <Fingerprint className="h-5 w-5 text-rose-300 absolute" />
            )}
            {phase === 'scanning' && (
              <span
                className={`absolute bottom-0.5 right-0.5 h-2.5 w-2.5 rounded-full border border-slate-950 ${
                  estimate.fingerOn ? 'bg-emerald-400' : 'bg-amber-400 animate-pulse'
                }`}
              />
            )}
          </div>
          <div className="text-xs leading-relaxed text-slate-400">
            <div className="flex flex-wrap items-center gap-2">
              <p className="font-semibold text-white text-sm">Fingertip + Flash Placement</p>
              {torchStatus === 'on' && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-[10px] font-semibold">
                  <Flashlight className="h-3 w-3" />
                  Flash On
                </span>
              )}
              {torchStatus === 'unsupported' && phase === 'scanning' && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-200 text-[10px] font-semibold">
                  <Flashlight className="h-3 w-3" />
                  No browser torch — use bright light
                </span>
              )}
            </div>
            <p className="mt-0.5">{t.fingerPlace}</p>
          </div>
        </div>

        {phase === 'idle' && (
          <div className="flex items-center gap-1 bg-slate-900 p-1 rounded-xl border border-slate-700 shrink-0 self-start">
            <button
              type="button"
              onClick={() => setTargetSec(15)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition ${
                targetSec === 15 ? 'bg-cyan-500/20 text-cyan-200' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              15s Quick
            </button>
            <button
              type="button"
              onClick={() => setTargetSec(30)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition ${
                targetSec === 30 ? 'bg-cyan-500/20 text-cyan-200' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              30s HRV
            </button>
          </div>
        )}
      </div>

      {/* Hidden frame-sampling canvas */}
      <canvas ref={sampleCanvasRef} width={64} height={48} className="hidden" />

      {torchStatus === 'unsupported' && phase === 'scanning' && (
        <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 text-[11px] text-amber-200 leading-relaxed">
          Your browser didn’t turn on the rear flashlight (common on iPhone Safari and desktop webcams). Hold your fingertip close to a bright lamp or window — or switch to <strong>Chest SCG</strong> mode, which works on all phones with zero camera.
        </div>
      )}

      {/* Progress & Telemetry */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between text-xs gap-2">
          <span
            className={
              phase === 'complete'
                ? 'text-emerald-300 font-semibold'
                : phase !== 'scanning' || estimate.hint === 'ok' || estimate.hint === 'calibrating'
                ? 'text-slate-300'
                : 'text-amber-300 font-medium'
            }
          >
            {hintText}
          </span>
          <span className="font-mono text-cyan-300 shrink-0">
            {Math.min(targetSec, Math.round(estimate.elapsedSec))}s / {targetSec}s
          </span>
        </div>
        <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
          <div
            className="h-full rounded-full bg-gradient-to-r from-rose-400 via-amber-300 to-emerald-400 transition-all duration-200"
            style={{ width: `${progressPct}%` }}
          />
        </div>
        {(phase === 'scanning' || phase === 'complete') && (
          <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] font-mono">
            <span className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-300">
              {estimate.sampleRateHz} FPS
            </span>
            <span className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-300">
              Red: <strong className={estimate.fingerOn ? 'text-emerald-300' : 'text-amber-300'}>{Math.round(estimate.redRatio * 100)}%</strong>
            </span>
            {estimate.fftHrBpm !== null && (
              <span className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-300">
                FFT: <strong className="text-rose-300">{estimate.fftHrBpm}</strong> · ACF:{' '}
                <strong className="text-indigo-300">{estimate.acfHrBpm ?? '--'}</strong>
              </span>
            )}
            {estimate.algorithmsAgree && (
              <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-emerald-300">
                Consensus ✓
              </span>
            )}
          </div>
        )}
      </div>

      {/* 4 Vital Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div
          className={`p-4 rounded-xl border transition-all duration-150 ${
            heartFlash
              ? 'bg-rose-500/20 border-rose-400 shadow-lg shadow-rose-500/20 scale-[1.02]'
              : 'bg-slate-950/70 border-slate-800'
          }`}
        >
          <span className="inline-flex items-center gap-1 text-[11px] uppercase tracking-wider text-slate-400">
            <HeartPulse
              className={`h-3.5 w-3.5 text-rose-400 transition-transform ${heartFlash ? 'scale-125' : ''}`}
            />{' '}
            Heart Rate
          </span>
          <div className="mt-1.5 flex items-baseline gap-1">
            <span className="text-3xl font-bold text-white tabular-nums">
              {estimate.heartRateBpm ?? '--'}
            </span>
            <span className="text-[11px] text-slate-400">BPM</span>
          </div>
          {estimate.minBpm !== null && estimate.maxBpm !== null && (
            <p className="text-[10px] text-slate-500 font-mono mt-0.5">
              {estimate.minBpm}–{estimate.maxBpm} range
            </p>
          )}
        </div>

        <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800">
          <span className="inline-flex items-center gap-1 text-[11px] uppercase tracking-wider text-slate-400">
            <Activity className="h-3.5 w-3.5 text-purple-400" /> HRV (RMSSD)
          </span>
          <div className="mt-1.5 flex items-baseline gap-1">
            <span className="text-3xl font-bold text-white tabular-nums">
              {estimate.hrvRmssdMs ?? '--'}
            </span>
            <span className="text-[11px] text-slate-400">ms</span>
          </div>
          <p className="text-[10px] text-slate-500 font-mono mt-0.5">
            SDNN: {estimate.sdnnMs ?? '--'} ms
          </p>
        </div>

        <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800">
          <span className="inline-flex items-center gap-1 text-[11px] uppercase tracking-wider text-slate-400">
            <Wind className="h-3.5 w-3.5 text-sky-400" /> Breathing
          </span>
          <div className="mt-1.5 flex items-baseline gap-1">
            <span className="text-3xl font-bold text-white tabular-nums">
              {estimate.breathingRateRpm ?? '--'}
            </span>
            <span className="text-[11px] text-slate-400">RPM</span>
          </div>
          <p className="text-[10px] text-slate-500 font-mono mt-0.5">
            {targetSec < 30 ? 'Use 30s mode' : 'PPG baseline wave'}
          </p>
        </div>

        <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800">
          <span className="text-[11px] uppercase tracking-wider text-slate-400">Quality (SQI)</span>
          <div className="mt-1.5 flex items-baseline gap-1">
            <span
              className={`text-3xl font-bold tabular-nums ${
                estimate.signalQualityPct >= 62
                  ? 'text-emerald-400'
                  : estimate.signalQualityPct >= 48
                  ? 'text-amber-300'
                  : 'text-slate-400'
              }`}
            >
              {estimate.signalQualityPct}
            </span>
            <span className="text-[11px] text-slate-400">%</span>
          </div>
          <p className="text-[10px] text-slate-500 font-mono mt-0.5">
            {estimate.regularityPct !== null ? `Reg: ${estimate.regularityPct}%` : `${estimate.beatCount} beats`}
          </p>
        </div>
      </div>

      {/* Live Fingertip PPG Waveform */}
      <div className="space-y-3">
        <div>
          <div className="flex items-center justify-between text-[11px] text-slate-400 mb-1">
            <span>Live Fingertip PPG Pulse Wave (pink dots = detected heartbeats)</span>
            <span className="font-mono text-cyan-300">
              Avg IBI: {estimate.avgIbiMs ? `${estimate.avgIbiMs} ms` : '--'}
            </span>
          </div>
          <canvas
            ref={waveCanvasRef}
            width={680}
            height={110}
            className="w-full h-28 rounded-lg border border-slate-800 bg-[#091120]"
          />
        </div>

        {estimate.ibiSeriesMs.length > 0 && (
          <div>
            <div className="flex items-center justify-between text-[11px] text-slate-400 mb-1.5">
              <span>Beat-to-Beat Cycle Lengths (IBI ms)</span>
              <span className="font-mono text-slate-500">{estimate.ibiSeriesMs.length} cycles</span>
            </div>
            <div className="h-12 flex items-end gap-1 px-2 py-1.5 rounded-lg bg-[#091120] border border-slate-800">
              {estimate.ibiSeriesMs.map((ibi, idx) => (
                <div
                  key={idx}
                  title={`${ibi} ms (${Math.round(60_000 / ibi)} BPM)`}
                  className="flex-1 rounded-t bg-gradient-to-t from-rose-500 to-amber-300 min-w-[4px]"
                  style={{ height: `${Math.max(18, Math.round((ibi / maxIbi) * 100))}%` }}
                />
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Action Buttons */}
      <div className="flex flex-wrap items-center gap-3 pt-1">
        <button
          onClick={phase === 'idle' || phase === 'complete' ? handleStart : () => stopScan(false)}
          className={`inline-flex items-center gap-2 px-5 py-3 rounded-xl font-semibold text-sm transition cursor-pointer shadow-lg ${
            phase === 'scanning'
              ? 'bg-rose-500 hover:bg-rose-600 text-white shadow-rose-500/25'
              : 'bg-gradient-to-r from-rose-500 to-orange-500 hover:brightness-110 text-white shadow-rose-500/25'
          }`}
        >
          {phase === 'scanning' ? <Square className="h-4 w-4" /> : <Play className="h-4 w-4" />}
          {phase === 'scanning'
            ? 'Stop Scan'
            : phase === 'complete'
            ? 'Scan Again'
            : `Start ${targetSec}s Finger Pulse`}
        </button>

        <button
          onClick={handleSave}
          disabled={!canSave}
          className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-emerald-500/20 border border-emerald-500/40 text-emerald-200 text-sm font-semibold hover:bg-emerald-500/30 transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <CheckCircle2 className="h-4 w-4" />
          Save Reading
        </button>
      </div>
    </div>
  );
}
