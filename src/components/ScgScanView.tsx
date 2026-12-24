import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  AudioLines,
  CheckCircle2,
  Download,
  Fingerprint,
  HeartPulse,
  Play,
  ShieldCheck,
  Smartphone,
  Square,
  Volume2,
  VolumeX,
  Wind,
} from 'lucide-react';
import { FingerPulsePanel } from './FingerPulsePanel';
import { STRINGS, type Lang } from '../lib/i18n';
import { RespiraScgEngine, type ScgEstimate } from '../lib/scgEngine';
import { speakInstruction, stopSpeaking } from '../lib/voice';
import type { VitalsReading } from '../types';

interface ScgScanViewProps {
  vitals: VitalsReading[];
  lang: Lang;
  voiceEnabled: boolean;
  onToggleVoice: () => void;
  onSaveReading: (reading: VitalsReading) => void;
}

interface DeviceMotionPermissionAPI {
  requestPermission?: () => Promise<'granted' | 'denied'>;
}

interface WakeLockSentinelLike {
  release: () => Promise<void>;
}

function playCueBeep(freq = 660, durationSec = 0.14): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = freq;
    gain.gain.value = 0.12;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + durationSec);
    osc.onended = () => void ctx.close();
  } catch {
    // Ignore autoplay errors
  }
}

export function ScgScanView({
  vitals,
  lang,
  voiceEnabled,
  onToggleVoice,
  onSaveReading,
}: ScgScanViewProps) {
  const t = STRINGS[lang].scg;
  const cardiacCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const envelopeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const ensembleCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const breathCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<RespiraScgEngine>(new RespiraScgEngine());
  const startMsRef = useRef<number>(0);
  const receivedSampleRef = useRef<boolean>(false);
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const lastBeepedBeatSecRef = useRef<number | null>(null);
  const beatSoundEnabledRef = useRef<boolean>(true);
  const voiceEnabledRef = useRef<boolean>(voiceEnabled);
  const langRef = useRef<Lang>(lang);
  const tRef = useRef(t);
  const noSensorTimerRef = useRef<number | null>(null);
  const computeTimerRef = useRef<number | null>(null);
  const countdownTimerRef = useRef<number | null>(null);
  const listenerRef = useRef<((e: DeviceMotionEvent) => void) | null>(null);

  const [scanMode, setScanMode] = useState<'scg' | 'finger'>('scg');
  const [waveTab, setWaveTab] = useState<'pulse' | 'cycle' | 'breath' | 'ibi'>('pulse');
  const [targetSec, setTargetSec] = useState<30 | 60>(60);
  const [beatSoundOn, setBeatSoundOn] = useState(true);
  const [heartFlash, setHeartFlash] = useState(false);
  const [phase, setPhase] = useState<'idle' | 'countdown' | 'scanning' | 'complete'>('idle');
  const [countdown, setCountdown] = useState(3);
  const [error, setError] = useState<string | null>(null);
  const [savedBannerMsg, setSavedBannerMsg] = useState<string | null>(null);
  const [estimate, setEstimate] = useState<ScgEstimate>(() =>
    engineRef.current.emptyEstimate('calibrating')
  );

  const targetSecRef = useRef<number>(targetSec);
  targetSecRef.current = targetSec;
  beatSoundEnabledRef.current = beatSoundOn;
  voiceEnabledRef.current = voiceEnabled;
  langRef.current = lang;
  tRef.current = t;

  const ensureAudioContext = (): AudioContext | null => {
    try {
      if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        audioCtxRef.current = new AudioCtx();
      }
      if (audioCtxRef.current.state === 'suspended') {
        void audioCtxRef.current.resume();
      }
      return audioCtxRef.current;
    } catch {
      return null;
    }
  };

  /** Soft medical-monitor beep on each real detected systolic heartbeat (zero click/pop). */
  const playHeartbeatBeep = () => {
    if (!beatSoundEnabledRef.current) return;
    const ctx = ensureAudioContext();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(920, now);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.16, now + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.068);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.075);
    } catch {
      // Ignore audio errors
    }
  };

  const drawWave = (
    canvas: HTMLCanvasElement | null,
    data: number[],
    color: string,
    beatIndices: number[] = []
  ) => {
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { width, height } = canvas;
    ctx.fillStyle = '#091120';
    ctx.fillRect(0, 0, width, height);

    // Subtle clinical grid lines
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

    if (data.length < 2) return;
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    for (let i = 0; i < data.length; i++) {
      const x = (i / (data.length - 1)) * width;
      const y = height / 2 - (data[i] / 2.6) * (height * 0.42);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Draw glowing dots on detected systolic AO beats
    if (beatIndices.length > 0) {
      for (const idx of beatIndices) {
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

  const renderAllWaves = (est: ScgEstimate) => {
    drawWave(cardiacCanvasRef.current, est.cardiacWave, '#fb7185');
    drawWave(envelopeCanvasRef.current, est.envelopeWave, '#22d3ee', est.envelopeBeatIndices);
    drawWave(ensembleCanvasRef.current, est.ensembleCycle, '#a78bfa');
    drawWave(breathCanvasRef.current, est.breathWave, '#38bdf8');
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

  const cleanupTimersAndListener = () => {
    if (countdownTimerRef.current !== null) {
      window.clearInterval(countdownTimerRef.current);
      countdownTimerRef.current = null;
    }
    if (noSensorTimerRef.current !== null) {
      window.clearTimeout(noSensorTimerRef.current);
      noSensorTimerRef.current = null;
    }
    if (computeTimerRef.current !== null) {
      window.clearInterval(computeTimerRef.current);
      computeTimerRef.current = null;
    }
    if (listenerRef.current) {
      window.removeEventListener('devicemotion', listenerRef.current);
      listenerRef.current = null;
    }
    releaseWakeLock();
  };

  const stopScan = (markComplete = false) => {
    cleanupTimersAndListener();
    if (!markComplete) {
      stopSpeaking();
    }
    setPhase(markComplete ? 'complete' : 'idle');
  };

  useEffect(() => {
    if (!voiceEnabled) {
      stopSpeaking();
    }
  }, [voiceEnabled]);

  // Re-draw active waveform canvas whenever the user switches Wave Inspector tabs
  useEffect(() => {
    if (scanMode === 'scg') {
      renderAllWaves(estimate);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waveTab, scanMode, estimate]);

  useEffect(() => {
    return () => {
      stopSpeaking();
      cleanupTimersAndListener();
      if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
        void audioCtxRef.current.close().catch(() => {});
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const beginMotionCapture = () => {
    engineRef.current.reset();
    receivedSampleRef.current = false;
    startMsRef.current = performance.now();
    setEstimate(engineRef.current.emptyEstimate('calibrating'));
    setPhase('scanning');
    void requestWakeLock();
    playCueBeep(740, 0.12);
    speakInstruction(tRef.current.voiceStarted, langRef.current, voiceEnabledRef.current);
    try {
      navigator.vibrate?.(80);
    } catch {
      // Ignore
    }

    const onMotion = (e: DeviceMotionEvent) => {
      const g = e.accelerationIncludingGravity;
      const lin = e.acceleration;
      const rot = e.rotationRate;
      if (!g || (g.x === null && g.y === null && g.z === null)) return;

      receivedSampleRef.current = true;
      const tSec = (performance.now() - startMsRef.current) / 1000;
      engineRef.current.pushSample({
        t: tSec,
        ax: g.x ?? 0,
        ay: g.y ?? 0,
        az: g.z ?? 0,
        lx: typeof lin?.x === 'number' ? lin.x : undefined,
        ly: typeof lin?.y === 'number' ? lin.y : undefined,
        lz: typeof lin?.z === 'number' ? lin.z : undefined,
        gx: typeof rot?.alpha === 'number' ? rot.alpha : undefined,
        gy: typeof rot?.beta === 'number' ? rot.beta : undefined,
        gz: typeof rot?.gamma === 'number' ? rot.gamma : undefined,
      });
    };

    listenerRef.current = onMotion;
    window.addEventListener('devicemotion', onMotion, { passive: true });

    noSensorTimerRef.current = window.setTimeout(() => {
      if (!receivedSampleRef.current) {
        setEstimate(engineRef.current.emptyEstimate('no_sensor'));
        setError(
          'No accelerometer/gyroscope detected on this device. Open your live Vercel HTTPS link on a smartphone and rest it flat on your sternum.'
        );
        stopScan(false);
      }
    }, 1800);

    computeTimerRef.current = window.setInterval(() => {
      const est = engineRef.current.compute();
      setEstimate(est);
      renderAllWaves(est);

      // Fire soft heartbeat beep + visual pulse ONLY when a real new AO beat passes strict gates
      if (
        est.isReliableLock &&
        est.lastBeatTimeSec !== null &&
        (lastBeepedBeatSecRef.current === null ||
          est.lastBeatTimeSec > lastBeepedBeatSecRef.current + 0.25)
      ) {
        lastBeepedBeatSecRef.current = est.lastBeatTimeSec;
        playHeartbeatBeep();
        setHeartFlash(true);
        window.setTimeout(() => setHeartFlash(false), 180);
      }

      const elapsedWall = (performance.now() - startMsRef.current) / 1000;
      if (elapsedWall >= targetSecRef.current) {
        playCueBeep(880, 0.18);
        speakInstruction(tRef.current.voiceComplete, langRef.current, voiceEnabledRef.current);
        try {
          navigator.vibrate?.([100, 70, 140]);
        } catch {
          // Ignore
        }
        stopScan(true);
      }
    }, 240);
  };

  const handleStart = async () => {
    setError(null);
    setSavedBannerMsg(null);

    if (typeof window === 'undefined' || !('DeviceMotionEvent' in window)) {
      setError(
        'DeviceMotion API is not supported on this browser. Open Respira on your phone (Android Chrome or iPhone Safari over HTTPS).'
      );
      return;
    }

    const dm = DeviceMotionEvent as unknown as DeviceMotionPermissionAPI;
    if (typeof dm.requestPermission === 'function') {
      try {
        const perm = await dm.requestPermission();
        if (perm !== 'granted') {
          setError('Motion & Orientation permission denied. Enable Motion access in Safari Settings.');
          return;
        }
      } catch {
        setError('Could not request motion sensor permission on this device.');
        return;
      }
    }

    // Unlock Web Audio inside the user tap so heartbeat beeps work on iPhone Safari & Android Chrome
    ensureAudioContext();
    lastBeepedBeatSecRef.current = null;

    setCountdown(3);
    setPhase('countdown');
    playCueBeep(520, 0.09);
    speakInstruction(tRef.current.voiceCountdown, langRef.current, voiceEnabledRef.current);

    let left = 3;
    countdownTimerRef.current = window.setInterval(() => {
      left -= 1;
      if (left <= 0) {
        if (countdownTimerRef.current !== null) {
          window.clearInterval(countdownTimerRef.current);
          countdownTimerRef.current = null;
        }
        beginMotionCapture();
      } else {
        setCountdown(left);
        playCueBeep(520, 0.08);
      }
    }, 1000);
  };

  const showSavedBanner = (msg: string) => {
    setSavedBannerMsg(msg);
    window.setTimeout(() => setSavedBannerMsg(null), 3500);
  };

  const handleSwitchMode = (mode: 'scg' | 'finger') => {
    if (mode === scanMode) return;
    stopScan(false);
    setError(null);
    setScanMode(mode);
  };

  const handleSave = () => {
    if (estimate.heartRateBpm === null) return;
    onSaveReading({
      id: `scg-${Date.now()}`,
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
      usedGyroscope: estimate.usedGyroscope,
      method: estimate.usedGyroscope ? 'scg-gcg' : 'scg',
    });
    showSavedBanner('SCG + GCG reading saved — Flare Risk Score and Doctor Brief updated!');
    setPhase('idle');
  };

  const exportCsv = () => {
    if (vitals.length === 0) return;
    const header = 'timestamp,heart_rate_bpm,breathing_rate_rpm,hrv_rmssd_ms,sdnn_ms,avg_ibi_ms,beats,sqi_pct,duration_sec,sample_rate_hz,method\n';
    const rows = vitals
      .map(
        (v) =>
          `${new Date(v.timestamp).toISOString()},${v.heartRateBpm},${v.breathingRateRpm},${v.hrvRmssdMs ?? ''},${v.sdnnMs ?? ''},${v.avgIbiMs ?? ''},${v.beatCount ?? ''},${v.signalQualityPct},${v.durationSec},${v.sampleRateHz ?? ''},${v.method}`
      )
      .join('\n');
    const blob = new Blob([header + rows], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'respira-scg-readings.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const progressPct = Math.min(100, Math.round((estimate.elapsedSec / targetSec) * 100));
  const hintText =
    phase === 'complete'
      ? `Scan complete (${Math.round(estimate.elapsedSec)}s) — review Cardio-Wave below & tap Save Reading`
      : estimate.hint === 'no_sensor'
      ? 'No accelerometer detected — open on a smartphone over HTTPS'
      : estimate.hint === 'dead_sensor'
      ? 'Sensor values are flat (0 variance) — try a real phone'
      : estimate.hint === 'not_flat'
      ? `Phone tilted too steeply (${estimate.tiltDeg}°) — rest it flat on your sternum`
      : estimate.hint === 'too_much_motion'
      ? `Too much movement (${estimate.motionG} g) — stay still & breathe gently`
      : estimate.hint === 'ok'
      ? estimate.usedGyroscope
        ? 'SCG + GCG locked — capturing cardiac cycles…'
        : 'SCG heartbeat locked — capturing cardiac cycles…'
      : estimate.hint === 'calibrating'
      ? `Reading chest vibrations (${estimate.sampleRateHz || '--'} Hz) — calibrating (~7s)…`
      : 'Low cardiac vibration — press phone gently flat against center of chest';

  const canSave =
    (phase === 'scanning' || phase === 'complete') &&
    estimate.heartRateBpm !== null &&
    estimate.signalQualityPct >= 48 &&
    estimate.beatCount >= 6;

  const sortedHistory = [...vitals].sort((a, b) => b.timestamp - a.timestamp);
  const maxIbi = Math.max(1000, ...(estimate.ibiSeriesMs.length ? estimate.ibiSeriesMs : [1000]));

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-white tracking-tight">
            {t.title}
          </h2>
          <p className="text-sm text-slate-400 mt-0.5">
            {scanMode === 'scg' ? t.subtitle : t.fingerSubtitle}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 self-start">
          <button
            type="button"
            onClick={onToggleVoice}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-xs font-semibold cursor-pointer transition ${
              voiceEnabled
                ? 'bg-indigo-500/15 border-indigo-500/35 text-indigo-200 hover:bg-indigo-500/25'
                : 'bg-slate-800 border-slate-700 text-slate-400 hover:text-slate-200'
            }`}
          >
            <AudioLines className="h-3.5 w-3.5" />
            {voiceEnabled ? t.voiceOn : t.voiceOff}
          </button>
          <button
            type="button"
            onClick={() => setBeatSoundOn((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-xs font-semibold cursor-pointer transition ${
              beatSoundOn
                ? 'bg-rose-500/15 border-rose-500/35 text-rose-200 hover:bg-rose-500/25'
                : 'bg-slate-800 border-slate-700 text-slate-400 hover:text-slate-200'
            }`}
          >
            {beatSoundOn ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
            {beatSoundOn ? 'Beat Beep On' : 'Beat Beep Off'}
          </button>
          {scanMode === 'scg' && estimate.usedGyroscope && (phase === 'scanning' || phase === 'complete') && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-cyan-500/15 border border-cyan-500/35 text-cyan-200 text-xs font-semibold">
              SCG + GCG Fusion
            </span>
          )}
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-emerald-500/10 border border-emerald-500/25 text-emerald-300 text-xs font-medium">
            <ShieldCheck className="h-3.5 w-3.5" />
            100% On-Device
          </span>
        </div>
      </div>

      {/* Mode Switcher: Chest SCG vs Quick Finger Pulse (Flash) */}
      <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-slate-900 border border-slate-800">
        <button
          type="button"
          onClick={() => handleSwitchMode('scg')}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold transition cursor-pointer ${
            scanMode === 'scg'
              ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/35'
              : 'text-slate-400 hover:text-slate-200 border border-transparent'
          }`}
        >
          <Smartphone className="h-3.5 w-3.5" />
          {t.modeScg}
        </button>
        <button
          type="button"
          onClick={() => handleSwitchMode('finger')}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold transition cursor-pointer ${
            scanMode === 'finger'
              ? 'bg-rose-500/20 text-rose-200 border border-rose-500/35'
              : 'text-slate-400 hover:text-slate-200 border border-transparent'
          }`}
        >
          <Fingerprint className="h-3.5 w-3.5" />
          {t.modeFinger}
        </button>
      </div>

      {savedBannerMsg && (
        <div className="flex items-center gap-2 p-3.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-200 text-sm">
          <CheckCircle2 className="h-4 w-4" />
          {savedBannerMsg}
        </div>
      )}

      {scanMode === 'scg' && error && (
        <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-sm">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
        {/* Main Panel */}
        <div className="xl:col-span-2 p-6 rounded-2xl bg-slate-900/75 border border-slate-800 space-y-5">
          {scanMode === 'finger' ? (
            <FingerPulsePanel
              lang={lang}
              voiceEnabled={voiceEnabled}
              beatSoundOn={beatSoundOn}
              onUnlockAudio={() => {
                ensureAudioContext();
              }}
              onPlayBeatBeep={playHeartbeatBeep}
              onPlayCueBeep={playCueBeep}
              onSaveReading={onSaveReading}
              onSavedBanner={showSavedBanner}
            />
          ) : (
            <>
          {/* STEP 1 — Setup & Sternum Placement Guide */}
          <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="h-12 w-12 rounded-xl bg-cyan-500/10 border border-cyan-500/30 flex items-center justify-center shrink-0">
                  <svg viewBox="0 0 40 40" className="h-8 w-8 text-cyan-300" fill="none" stroke="currentColor" strokeWidth="1.6">
                    <path d="M10 10c4 0 7 2 10 2s6-2 10-2c3 0 5 5 5 11v9H5v-9c0-6 2-11 5-11z" className="opacity-35" />
                    <line x1="20" y1="12" x2="20" y2="30" className="opacity-45" strokeDasharray="2 2" />
                    <rect x="16" y="17" width="8" height="12" rx="1.6" className="fill-cyan-400/30 stroke-cyan-300" />
                    <circle cx="20" cy="23" r="1.4" className="fill-rose-400 stroke-none" />
                  </svg>
                </div>
                <div className="text-xs leading-relaxed text-slate-400">
                  <p className="font-semibold text-white text-sm">Step 1 · Lower-to-Mid Sternum Placement</p>
                  <p className="mt-0.5">
                    Lie flat on your back, rest your phone <strong className="text-slate-200">screen-up flat on your chest bone</strong> (avoid thick hoodies). Breathe gently &amp; stay still.
                  </p>
                </div>
              </div>
              {phase === 'idle' && (
                <div className="flex items-center gap-1 bg-slate-900 p-1 rounded-xl border border-slate-700 shrink-0 self-start">
                  <button
                    type="button"
                    onClick={() => setTargetSec(30)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition ${
                      targetSec === 30 ? 'bg-cyan-500/20 text-cyan-200' : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    30s Quick
                  </button>
                  <button
                    type="button"
                    onClick={() => setTargetSec(60)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition ${
                      targetSec === 60 ? 'bg-cyan-500/20 text-cyan-200' : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    60s Clinical
                  </button>
                </div>
              )}
            </div>

            {/* Live 3-Point Readiness Checklist */}
            <div className="grid grid-cols-3 gap-2 pt-1">
              {[
                {
                  label: 'Flat on Chest',
                  ok: phase === 'idle' ? false : estimate.isFlat,
                  sub: phase === 'idle' ? 'Waiting' : `${estimate.tiltDeg}° tilt`,
                },
                {
                  label: 'Body Still',
                  ok: phase === 'idle' ? false : estimate.isStill,
                  sub: phase === 'idle' ? 'Waiting' : `${estimate.motionG} g`,
                },
                {
                  label: 'Signal Lock',
                  ok: estimate.isReliableLock,
                  sub: phase === 'idle' ? 'Ready' : `SQI ${estimate.signalQualityPct}%`,
                },
              ].map((item) => (
                <div
                  key={item.label}
                  className={`flex items-center gap-2 px-2.5 py-2 rounded-lg border text-[11px] ${
                    item.ok
                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                      : 'bg-slate-900/80 border-slate-800 text-slate-400'
                  }`}
                >
                  <span
                    className={`h-2 w-2 rounded-full shrink-0 ${
                      item.ok
                        ? 'bg-emerald-400'
                        : phase === 'scanning'
                        ? 'bg-amber-400 animate-pulse'
                        : 'bg-slate-600'
                    }`}
                  />
                  <div className="min-w-0 leading-tight">
                    <p className="font-semibold truncate">{item.label}</p>
                    <p className="text-[10px] opacity-75 font-mono truncate">{item.sub}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {phase === 'countdown' && (
            <div className="py-7 rounded-2xl bg-cyan-500/10 border border-cyan-500/30 text-center">
              <p className="text-xs uppercase tracking-widest text-cyan-300 font-semibold">
                {t.placePrompt}
              </p>
              <p className="text-6xl font-bold text-white tabular-nums mt-1">{countdown}</p>
            </div>
          )}

          {/* STEP 2 — Progress & Active DSP Telemetry */}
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
                {phase === 'idle' ? 'Step 2 · Tap Start Scan when lying flat' : phase === 'countdown' ? 'Starting…' : hintText}
              </span>
              <span className="font-mono text-cyan-300 shrink-0">
                {Math.min(targetSec, Math.round(estimate.elapsedSec))}s / {targetSec}s
              </span>
            </div>
            <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-cyan-400 via-emerald-400 to-rose-400 transition-all duration-200"
                style={{ width: `${progressPct}%` }}
              />
            </div>

            {(phase === 'scanning' || phase === 'complete') && (
              <div className="flex flex-wrap items-center gap-1.5 pt-1 text-[11px] font-mono">
                <span className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-300">
                  {estimate.sampleRateHz} Hz
                </span>
                {estimate.fusedChannels.length > 0 && (
                  <span className="px-2 py-0.5 rounded bg-cyan-500/10 border border-cyan-500/30 text-cyan-200">
                    {estimate.fusedChannels.join(' + ')}
                  </span>
                )}
                <span className="px-2 py-0.5 rounded bg-indigo-500/10 border border-indigo-500/30 text-indigo-200">
                  {estimate.envelopeMethod}
                </span>
                {estimate.fftHrBpm !== null && (
                  <span className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-300">
                    FFT: <strong className="text-rose-300">{estimate.fftHrBpm}</strong> · ACF:{' '}
                    <strong className="text-indigo-300">{estimate.acfHrBpm ?? '--'}</strong>
                  </span>
                )}
                {estimate.spikesRemoved > 0 && (
                  <span className="px-2 py-0.5 rounded bg-amber-500/10 border border-amber-500/30 text-amber-200">
                    Despiked {estimate.spikesRemoved}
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

          {/* 4 Primary Vital Cards */}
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
                  className={`h-3.5 w-3.5 text-rose-400 transition-transform ${
                    heartFlash ? 'scale-125' : ''
                  }`}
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
                <Wind className="h-3.5 w-3.5 text-sky-400" /> Breathing
              </span>
              <div className="mt-1.5 flex items-baseline gap-1">
                <span className="text-3xl font-bold text-white tabular-nums">
                  {estimate.breathingRateRpm ?? '--'}
                </span>
                <span className="text-[11px] text-slate-400">RPM</span>
              </div>
              <p className="text-[10px] text-slate-500 font-mono mt-0.5">Chest tilt wave</p>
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
              <span className="text-[11px] uppercase tracking-wider text-slate-400">
                Quality (SQI)
              </span>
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

          {/* STEP 3 — Organized Wave Inspector */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-900 border border-slate-800">
                {(
                  [
                    { id: 'pulse', label: 'Pulse Envelope' },
                    { id: 'cycle', label: 'Cardiac Cycle' },
                    { id: 'breath', label: 'Breathing' },
                    { id: 'ibi', label: 'IBI Rhythm' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setWaveTab(tab.id)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer transition ${
                      waveTab === tab.id
                        ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/35'
                        : 'text-slate-400 hover:text-slate-200 border border-transparent'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
              <span className="text-[11px] font-mono text-cyan-300">
                Avg IBI: {estimate.avgIbiMs ? `${estimate.avgIbiMs} ms` : '--'}
              </span>
            </div>

            {waveTab === 'pulse' && (
              <div>
                <p className="text-[11px] text-slate-400 mb-1.5">
                  {estimate.envelopeMethod} envelope ({estimate.fusedChannels.length ? estimate.fusedChannels.join(' + ') : 'SCG'}) — pink dots mark systolic AO beats
                </p>
                <canvas
                  ref={envelopeCanvasRef}
                  width={680}
                  height={116}
                  className="w-full h-28 rounded-lg border border-slate-800 bg-[#091120]"
                />
              </div>
            )}

            {waveTab === 'cycle' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <p className="text-[11px] text-slate-400 mb-1.5">
                    Ensemble Cardiac Cycle (Avg Systole → Diastole)
                  </p>
                  <canvas
                    ref={ensembleCanvasRef}
                    width={340}
                    height={108}
                    className="w-full h-26 rounded-lg border border-slate-800 bg-[#091120]"
                  />
                </div>
                <div>
                  <p className="text-[11px] text-slate-400 mb-1.5">
                    Best Axis Filtered Vibration ({estimate.fusedChannels[0] ?? 'SCG-Z'})
                  </p>
                  <canvas
                    ref={cardiacCanvasRef}
                    width={340}
                    height={108}
                    className="w-full h-26 rounded-lg border border-slate-800 bg-[#091120]"
                  />
                </div>
              </div>
            )}

            {waveTab === 'breath' && (
              <div>
                <p className="text-[11px] text-slate-400 mb-1.5">
                  Chest-Wall Respiratory Tilt Wave (0.13–0.48 Hz · best axis auto-selected)
                </p>
                <canvas
                  ref={breathCanvasRef}
                  width={680}
                  height={116}
                  className="w-full h-28 rounded-lg border border-slate-800 bg-[#091120]"
                />
              </div>
            )}

            {waveTab === 'ibi' && (
              <div>
                <div className="flex items-center justify-between text-[11px] text-slate-400 mb-1.5">
                  <span>Outlier-Filtered Beat-to-Beat Intervals (IBI ms)</span>
                  <span className="font-mono text-slate-500">
                    {estimate.ibiSeriesMs.length} cycles
                  </span>
                </div>
                {estimate.ibiSeriesMs.length > 0 ? (
                  <div className="h-28 flex items-end gap-1 px-2.5 py-2 rounded-lg bg-[#091120] border border-slate-800">
                    {estimate.ibiSeriesMs.map((ibi, idx) => (
                      <div
                        key={idx}
                        title={`${ibi} ms (${Math.round(60_000 / ibi)} BPM)`}
                        className="flex-1 rounded-t bg-gradient-to-t from-cyan-500 to-purple-400 min-w-[5px]"
                        style={{ height: `${Math.max(18, Math.round((ibi / maxIbi) * 100))}%` }}
                      />
                    ))}
                  </div>
                ) : (
                  <p className="h-28 flex items-center justify-center rounded-lg bg-[#091120] border border-slate-800 text-xs text-slate-500">
                    Start a scan and stay still to capture beat-to-beat cycle intervals.
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Action Buttons */}
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              onClick={phase === 'idle' || phase === 'complete' ? handleStart : () => stopScan(false)}
              className={`inline-flex items-center gap-2 px-5 py-3 rounded-xl font-semibold text-sm transition cursor-pointer shadow-lg ${
                phase === 'scanning' || phase === 'countdown'
                  ? 'bg-rose-500 hover:bg-rose-600 text-white shadow-rose-500/25'
                  : 'bg-gradient-to-r from-cyan-500 to-blue-600 hover:brightness-110 text-white shadow-cyan-500/25'
              }`}
            >
              {phase === 'scanning' || phase === 'countdown' ? (
                <Square className="h-4 w-4" />
              ) : (
                <Play className="h-4 w-4" />
              )}
              {phase === 'scanning' || phase === 'countdown'
                ? 'Stop Scan'
                : phase === 'complete'
                ? 'Scan Again'
                : `Start ${targetSec}s Scan`}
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
          </>
          )}
        </div>

        {/* Saved Vitals History + CSV Export */}
        <div className="p-5 rounded-2xl bg-slate-900/75 border border-slate-800 space-y-3 h-fit">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-white">Saved Vitals History</h3>
            {vitals.length > 0 && (
              <button
                onClick={exportCsv}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-cyan-400 hover:text-cyan-300 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" />
                CSV
              </button>
            )}
          </div>
          {sortedHistory.length === 0 ? (
            <p className="text-xs text-slate-500 py-8 text-center leading-relaxed">
              No SCG scans saved yet. Open on your phone, lie flat, rest it on your mid-sternum, and complete a 30s or 60s scan.
            </p>
          ) : (
            sortedHistory.slice(0, 8).map((v) => (
              <div
                key={v.id}
                className="p-3.5 rounded-xl bg-slate-800/50 border border-slate-700/60 space-y-1.5"
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-white">
                    {new Date(v.timestamp).toLocaleDateString('en-US', {
                      month: 'short',
                      day: 'numeric',
                    })}{' '}
                    ·{' '}
                    {new Date(v.timestamp).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                  <span className="text-[10px] font-mono text-emerald-300">
                    SQI {v.signalQualityPct}%
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-xs text-slate-300">
                  <span>
                    <strong className="text-rose-300">{v.heartRateBpm}</strong> BPM
                  </span>
                  <span>
                    <strong className="text-sky-300">
                      {v.breathingRateRpm > 0 ? v.breathingRateRpm : '--'}
                    </strong>{' '}
                    RPM
                  </span>
                  <span>
                    <strong className="text-purple-300">
                      {v.hrvRmssdMs && v.hrvRmssdMs > 0 ? `${v.hrvRmssdMs} ms` : '--'}
                    </strong>{' '}
                    HRV
                  </span>
                </div>
                <p className="text-[10px] text-slate-500 font-mono">
                  {v.method === 'finger-ppg'
                    ? 'Finger PPG'
                    : v.method === 'scg-gcg'
                    ? 'SCG+GCG'
                    : 'SCG'}{' '}
                  · {v.durationSec}s
                  {v.avgIbiMs ? ` · IBI ${v.avgIbiMs}ms` : ''}
                  {v.sdnnMs ? ` · SDNN ${v.sdnnMs}ms` : ''}
                </p>
              </div>
            ))
          )}
        </div>
      </div>

      <p className="text-[11px] text-slate-500 leading-relaxed">
        *Wellness disclaimer:* Both Chest SCG + GCG (accelerometer + gyroscope) and Finger Pulse PPG (rear camera + flash) run 100% on-device with zero video or sensor upload. Intended for general wellness journaling only — <strong>not a medical device</strong> and does not diagnose arrhythmias such as AFib.
      </p>
    </div>
  );
}
