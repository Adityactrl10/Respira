import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Cpu,
  Loader2,
  Mic,
  MicOff,
  ShieldCheck,
  Sliders,
  ThumbsDown,
  ThumbsUp,
  Volume2,
} from 'lucide-react';
import { RespiraAudioEngine } from '../lib/audioEngine';
import { BOUT_GAP_MS } from '../lib/analytics';
import {
  buildCoughProfile,
  evaluateCoughOwner,
  loadCoughVoiceprints,
  saveCoughVoiceprints,
} from '../lib/coughFingerprint';
import { Esp32SentinelPanel } from './Esp32SentinelPanel';
import { OwnerGuardCard } from './OwnerGuardCard';
import type { Esp32CoughEvent } from '../lib/esp32Serial';
import type {
  AudioEngineStatus,
  CoughEvent,
  CoughSignature,
  CoughVoiceprint,
  LiveClassification,
  SoundLabel,
} from '../types';

interface LiveTrackerViewProps {
  onRecordEvent: (event: CoughEvent) => void;
  onUpdateEvent: (id: string, patch: Partial<CoughEvent>) => void;
  onListeningChange?: (listening: boolean) => void;
}

const LABEL_META: Record<SoundLabel, { text: string; bar: string; badge: string }> = {
  cough: {
    text: 'Cough',
    bar: 'bg-rose-500',
    badge: 'bg-rose-500/15 text-rose-300 border-rose-500/35',
  },
  throat_clear: {
    text: 'Throat Clear',
    bar: 'bg-amber-400',
    badge: 'bg-amber-500/15 text-amber-300 border-amber-500/35',
  },
  sneeze: {
    text: 'Sneeze / Sniff',
    bar: 'bg-orange-400',
    badge: 'bg-orange-500/15 text-orange-300 border-orange-500/35',
  },
  wheeze: {
    text: 'Wheeze / Gasp',
    bar: 'bg-purple-400',
    badge: 'bg-purple-500/15 text-purple-300 border-purple-500/35',
  },
  speech: {
    text: 'Speech / Ambient',
    bar: 'bg-sky-400',
    badge: 'bg-sky-500/15 text-sky-300 border-sky-500/35',
  },
  silence: {
    text: 'Idle / Quiet',
    bar: 'bg-slate-600',
    badge: 'bg-slate-700/40 text-slate-300 border-slate-600/40',
  },
};

export function LiveTrackerView({ onRecordEvent, onUpdateEvent, onListeningChange }: LiveTrackerViewProps) {
  const engineRef = useRef<RespiraAudioEngine | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastCoughTriggerRef = useRef<number>(0);
  const lastSecondaryLogRef = useRef<number>(0);
  const lastUiSyncRef = useRef<number>(0);
  const recentRoomSnrRef = useRef<{ snr: number; ts: number }>({ snr: 1, ts: 0 });
  const enrollBufferRef = useRef<CoughSignature[]>([]);

  const [isListening, setIsListening] = useState(false);
  const [espConnected, setEspConnected] = useState(false);
  const [engineStatus, setEngineStatus] = useState<AudioEngineStatus>('idle');
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 2-person Owner-Only Cough Filter state
  const [savedPrints, setSavedPrints] = useState(() => loadCoughVoiceprints());
  const [enrollTarget, setEnrollTarget] = useState<'mine' | 'other' | null>(null);
  const [enrollProgress, setEnrollProgress] = useState(0);
  const [strictnessPct, setStrictnessPct] = useState(68);
  const [proximityCutoffDb, setProximityCutoffDb] = useState(-7);
  const [filteredOthersCount, setFilteredOthersCount] = useState(0);
  // Lower default (22%) matches real laptop/phone room-mic scores & catches softer single coughs
  const [threshold, setThreshold] = useState(0.22);
  const [micGain, setMicGain] = useState(2.2);
  const [cooldownMs, setCooldownMs] = useState(1400);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [sessionCoughs, setSessionCoughs] = useState(0);
  const [sessionBouts, setSessionBouts] = useState(0);
  const [flashHit, setFlashHit] = useState(false);
  const lastCoughTimeRef = useRef<number>(0);
  const [liveLog, setLiveLog] = useState<
    Array<{
      id: string;
      eventId: string;
      time: string;
      label: string;
      confidence: number;
      engine: 'YAMNet' | 'ESP32' | 'Fallback';
      confirmed: boolean | undefined;
      blockedOther?: boolean;
    }>
  >([]);
  const [classification, setClassification] = useState<LiveClassification>({
    label: 'silence',
    confidence: 0,
    probabilities: { cough: 0, throat_clear: 0, sneeze: 0, wheeze: 0, speech: 0, silence: 0 },
    rmsEnergy: 0,
    inputLevel: 0,
    snr: 1,
    centroidHz: 0,
    engineMode: 'yamnet',
    burstConfirmed: false,
    topRawClasses: [],
    timestamp: Date.now(),
  });

  const thresholdRef = useRef(threshold);
  const cooldownRef = useRef(cooldownMs);
  const myProfileRef = useRef<CoughVoiceprint | null>(savedPrints.mine);
  const otherProfileRef = useRef<CoughVoiceprint | null>(savedPrints.other);
  const enrollTargetRef = useRef<'mine' | 'other' | null>(enrollTarget);
  const strictnessRef = useRef(strictnessPct);
  const proximityRef = useRef(proximityCutoffDb);
  const isListeningRef = useRef(isListening);
  thresholdRef.current = threshold;
  cooldownRef.current = cooldownMs;
  myProfileRef.current = savedPrints.mine;
  otherProfileRef.current = savedPrints.other;
  enrollTargetRef.current = enrollTarget;
  strictnessRef.current = strictnessPct;
  proximityRef.current = proximityCutoffDb;
  isListeningRef.current = isListening;

  useEffect(() => {
    engineRef.current?.setMicGain(micGain);
  }, [micGain]);

  useEffect(() => {
    if (!isListening) return;
    const timer = window.setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => window.clearInterval(timer);
  }, [isListening]);

  useEffect(() => {
    onListeningChange?.(isListening || espConnected);
  }, [isListening, espConnected, onListeningChange]);

  useEffect(() => {
    return () => {
      engineRef.current?.stop();
      onListeningChange?.(false);
    };
  }, [onListeningChange]);

  const drawWaveform = (samples: Float32Array, isCough: boolean) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const { width, height } = canvas;
    ctx.fillStyle = isCough ? '#1f0d16' : '#091120';
    ctx.fillRect(0, 0, width, height);

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, height / 2);
    ctx.lineTo(width, height / 2);
    ctx.stroke();

    ctx.strokeStyle = isCough ? '#fb7185' : '#22d3ee';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    const slice = width / samples.length;
    for (let i = 0; i < samples.length; i++) {
      const x = i * slice;
      const y = height / 2 + samples[i] * height * 2.3;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  };

  const pushLog = (
    label: string,
    confidence: number,
    engineMode: 'yamnet' | 'esp32' | 'heuristic',
    eventId = '',
    blockedOther = false
  ) => {
    const now = Date.now();
    setLiveLog((prev) => [
      {
        id: `${now}-${Math.random().toString(36).slice(2, 5)}`,
        eventId,
        time: new Date(now).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }),
        label,
        confidence: Math.round(confidence * 100),
        engine:
          engineMode === 'esp32'
            ? 'ESP32'
            : engineMode === 'yamnet'
            ? 'YAMNet'
            : 'Fallback',
        confirmed: undefined,
        blockedOther,
      },
      ...prev.slice(0, 14),
    ]);
  };

  const handleEsp32Cough = (ev: Esp32CoughEvent) => {
    const now = Date.now();

    // Dual-Mic Cross-Check: if laptop/room mic AND ESP32 collar mic are both live,
    // reject when the room mic spiked significantly louder than the worn ESP32 mic!
    if (
      isListeningRef.current &&
      now - recentRoomSnrRef.current.ts <= 1200 &&
      recentRoomSnrRef.current.snr > ev.snr * 1.35
    ) {
      setFilteredOthersCount((c) => c + 1);
      pushLog(
        `Other person blocked (Room ${recentRoomSnrRef.current.snr.toFixed(1)}× > Collar ${ev.snr.toFixed(1)}×)`,
        ev.confidence,
        'esp32',
        '',
        true
      );
      return;
    }

    const isNewBout = now - lastCoughTimeRef.current > BOUT_GAP_MS;
    lastCoughTimeRef.current = now;
    setSessionCoughs((c) => c + 1);
    if (isNewBout) setSessionBouts((b) => b + 1);

    setFlashHit(true);
    window.setTimeout(() => setFlashHit(false), 500);

    const eventId = `esp-${now}-${Math.random().toString(36).slice(2, 6)}`;
    onRecordEvent({
      id: eventId,
      timestamp: now,
      confidence: ev.confidence,
      source: 'esp32',
      label: 'cough',
    });

    pushLog(
      isNewBout
        ? `Cough (SNR ${ev.snr.toFixed(1)}× · ${ev.durMs}ms) · new bout`
        : `Cough (SNR ${ev.snr.toFixed(1)}× · ${ev.durMs}ms) · same bout`,
      ev.confidence,
      'esp32',
      eventId
    );
  };

  const handleStartEnroll = (target: 'mine' | 'other') => {
    enrollBufferRef.current = [];
    setEnrollProgress(0);
    setEnrollTarget(target);
    if (!isListening && engineStatus === 'idle') {
      void toggleMic();
    }
  };

  const handleCancelEnroll = () => {
    enrollBufferRef.current = [];
    setEnrollProgress(0);
    setEnrollTarget(null);
  };

  const handleClearProfiles = () => {
    const empty = { mine: null, other: null };
    setSavedPrints(empty);
    saveCoughVoiceprints(empty);
    setFilteredOthersCount(0);
  };

  const handleOverrideMine = (logId: string, confidencePct: number) => {
    const now = Date.now();
    const eventId = `override-${now}-${Math.random().toString(36).slice(2, 6)}`;
    onRecordEvent({
      id: eventId,
      timestamp: now,
      confidence: Math.max(0.25, confidencePct / 100),
      source: 'live',
      label: 'cough',
    });
    setSessionCoughs((c) => c + 1);
    setFilteredOthersCount((f) => Math.max(0, f - 1));
    setLiveLog((prev) =>
      prev.map((item) =>
        item.id === logId
          ? { ...item, eventId, blockedOther: false, confirmed: true, label: 'Cough (marked Mine)' }
          : item
      )
    );
  };

  const registerCough = (
    confidence: number,
    engineMode: 'yamnet' | 'heuristic',
    viaBurst: boolean,
    sig?: CoughSignature
  ) => {
    // Handle voiceprint enrollment capture first
    if (enrollTargetRef.current && sig) {
      const target = enrollTargetRef.current;
      const needed = target === 'mine' ? 3 : 2;
      enrollBufferRef.current = [...enrollBufferRef.current, sig];
      const count = enrollBufferRef.current.length;
      setEnrollProgress(count);
      pushLog(
        target === 'mine' ? `Enrolled YOUR cough (${count}/${needed})` : `Enrolled OTHER cough (${count}/${needed})`,
        confidence,
        engineMode
      );
      if (count >= needed) {
        const built = buildCoughProfile(enrollBufferRef.current);
        if (built) {
          const nextPair =
            target === 'mine'
              ? { ...savedPrints, mine: built }
              : { ...savedPrints, other: built };
          setSavedPrints(nextPair);
          saveCoughVoiceprints(nextPair);
        }
        enrollBufferRef.current = [];
        setEnrollProgress(0);
        setEnrollTarget(null);
      }
      return;
    }

    // Apply 2-Person Owner Attribution (voiceprint + proximity + optional partner reject!)
    const match = evaluateCoughOwner(
      sig,
      myProfileRef.current,
      otherProfileRef.current,
      strictnessRef.current,
      proximityRef.current
    );

    if (!match.isOwner) {
      setFilteredOthersCount((c) => c + 1);
      pushLog(`OTHER blocked · ${match.reason}`, confidence, engineMode, '', true);
      return;
    }

    const now = Date.now();
    const isNewBout = now - lastCoughTimeRef.current > BOUT_GAP_MS;
    lastCoughTimeRef.current = now;
    setSessionCoughs((c) => c + 1);
    if (isNewBout) setSessionBouts((b) => b + 1);

    setFlashHit(true);
    window.setTimeout(() => setFlashHit(false), 500);

    const eventId = `live-${now}-${Math.random().toString(36).slice(2, 6)}`;
    onRecordEvent({
      id: eventId,
      timestamp: now,
      confidence,
      source: 'live',
      label: 'cough',
    });

    const ownerTag = myProfileRef.current ? `YOU ${match.ownerScorePct}%` : viaBurst ? 'Cough (burst+ML)' : 'Cough logged';
    pushLog(isNewBout ? `${ownerTag} · new bout` : `${ownerTag} · same bout`, confidence, engineMode, eventId);
  };

  const toggleMic = async () => {
    setError(null);
    setStatusNote(null);

    if (isListening || engineStatus === 'loading') {
      engineRef.current?.stop();
      setIsListening(false);
      setEngineStatus('idle');
      return;
    }

    try {
      const engine = engineRef.current ?? new RespiraAudioEngine();
      engine.setMicGain(micGain);
      engineRef.current = engine;
      setElapsedSec(0);
      lastUiSyncRef.current = 0;
      await engine.start(
        (waveform, cls) => {
          const coughScore = cls.probabilities.cough;
          const isCoughHit = coughScore >= thresholdRef.current || cls.burstConfirmed;
          // Keep waveform canvas silky-smooth at 60fps with ZERO React re-renders
          drawWaveform(waveform, isCoughHit);

          // Throttle React state updates to ~8 fps (120ms) so UI never lags!
          const now = Date.now();
          if (cls.snr > recentRoomSnrRef.current.snr || now - recentRoomSnrRef.current.ts > 1200) {
            recentRoomSnrRef.current = { snr: cls.snr, ts: now };
          }
          if (now - lastUiSyncRef.current >= 120) {
            lastUiSyncRef.current = now;
            setClassification(cls);
          }

          if (isCoughHit && now - lastCoughTriggerRef.current >= cooldownRef.current) {
            lastCoughTriggerRef.current = now;
            setClassification(cls);
            registerCough(
              coughScore,
              cls.engineMode,
              cls.burstConfirmed && coughScore < thresholdRef.current,
              cls.peakSignature
            );
          } else if (
            now - lastSecondaryLogRef.current >= 2200 &&
            (cls.probabilities.wheeze >= 0.35 ||
              cls.probabilities.sneeze >= 0.35 ||
              cls.probabilities.throat_clear >= 0.35)
          ) {
            lastSecondaryLogRef.current = now;
            if (cls.probabilities.wheeze >= 0.35) {
              pushLog('Wheeze / gasp noted', cls.probabilities.wheeze, cls.engineMode);
            } else if (cls.probabilities.sneeze >= 0.35) {
              pushLog('Sneeze / sniff noted', cls.probabilities.sneeze, cls.engineMode);
            } else {
              pushLog('Throat clear (ignored)', cls.probabilities.throat_clear, cls.engineMode);
            }
          }
        },
        (status, note) => {
          setEngineStatus(status);
          setStatusNote(note ?? null);
        }
      );
      setIsListening(true);
    } catch (err) {
      setError(
        err instanceof Error
          ? `Microphone unavailable: ${err.message}`
          : 'Could not access microphone.'
      );
      setIsListening(false);
      setEngineStatus('idle');
    }
  };

  const handleConfirmEvent = (logId: string, eventId: string, nextValue: boolean | undefined) => {
    const existing = liveLog.find((item) => item.id === logId);
    const prevValue = existing?.confirmed;

    if (eventId) {
      onUpdateEvent(eventId, { isConfirmed: nextValue });
    }

    // Keep live session cough count accurate when toggling False Positive (FP) on/off
    if (prevValue !== false && nextValue === false) {
      setSessionCoughs((c) => Math.max(0, c - 1));
    } else if (prevValue === false && nextValue !== false) {
      setSessionCoughs((c) => c + 1);
    }

    setLiveLog((prev) =>
      prev.map((item) => (item.id === logId ? { ...item, confirmed: nextValue } : item))
    );
  };

  const formatTimer = (sec: number) => {
    const h = String(Math.floor(sec / 3600)).padStart(2, '0');
    const m = String(Math.floor((sec % 3600) / 60)).padStart(2, '0');
    const s = String(sec % 60).padStart(2, '0');
    return `${h}:${m}:${s}`;
  };

  const activeMeta = LABEL_META[classification.label];
  const levelPct = Math.round(classification.inputLevel * 100);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-white tracking-tight">Live Acoustic Monitor</h2>
          <p className="text-sm text-slate-400 mt-0.5">
            Lightweight <strong>MediaPipe YAMNet</strong> ML (~4 MB) + fast burst confirmation · zero lag
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 self-start">
          {engineStatus === 'yamnet' && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-cyan-500/15 border border-cyan-500/35 text-cyan-200 text-xs font-semibold">
              <Cpu className="h-3.5 w-3.5" />
              YAMNet ML Active
            </span>
          )}
          {engineStatus === 'loading' && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-indigo-500/15 border border-indigo-500/35 text-indigo-200 text-xs font-semibold">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Loading YAMNet…
            </span>
          )}
          {engineStatus === 'heuristic' && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-200 text-xs font-semibold">
              <Cpu className="h-3.5 w-3.5" />
              Offline Fallback
            </span>
          )}
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-emerald-500/10 border border-emerald-500/25 text-emerald-300 text-xs font-medium">
            <ShieldCheck className="h-3.5 w-3.5" />
            0 bytes uploaded
          </span>
        </div>
      </div>

      {statusNote && (
        <div className="p-3 rounded-xl bg-slate-800/70 border border-slate-700 text-slate-300 text-xs">
          {statusNote}
        </div>
      )}

      <Esp32SentinelPanel
        onCoughDetected={handleEsp32Cough}
        onConnectionChange={setEspConnected}
      />

      <OwnerGuardCard
        myProfile={savedPrints.mine}
        otherProfile={savedPrints.other}
        enrollTarget={enrollTarget}
        enrollProgress={enrollProgress}
        enrollNeeded={enrollTarget === 'other' ? 2 : 3}
        strictnessPct={strictnessPct}
        proximityCutoffDb={proximityCutoffDb}
        filteredCount={filteredOthersCount}
        espDualMicActive={espConnected && isListening}
        onStartEnroll={handleStartEnroll}
        onCancelEnroll={handleCancelEnroll}
        onClearProfiles={handleClearProfiles}
        onStrictnessChange={setStrictnessPct}
        onProximityChange={setProximityCutoffDb}
      />

      {error && (
        <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-sm">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
        {/* Main Waveform & ML Panel */}
        <div
          className={`xl:col-span-2 p-6 rounded-2xl bg-slate-900/75 border transition-colors duration-200 space-y-5 ${
            flashHit ? 'border-rose-500 shadow-lg shadow-rose-500/20' : 'border-slate-800'
          }`}
        >
          <div className="flex items-center justify-between flex-wrap gap-3">
            <div className="flex items-center gap-3">
              <span className={`px-3 py-1 rounded-full text-xs font-semibold border ${activeMeta.badge}`}>
                {isListening
                  ? `${activeMeta.text} · ${Math.round(classification.confidence * 100)}%`
                  : engineStatus === 'loading'
                  ? 'Initializing ML model…'
                  : 'Microphone Off'}
              </span>
              <span className="text-xs font-mono text-slate-400">
                SNR: {classification.snr}× · {classification.centroidHz} Hz
              </span>
            </div>
            <div className="flex items-center gap-4 text-xs text-slate-400 font-mono">
              <span>{formatTimer(elapsedSec)}</span>
              <span>
                Session: <strong className="text-white">{sessionCoughs}</strong> coughs /{' '}
                <strong className="text-cyan-300">{sessionBouts}</strong> bouts
              </span>
            </div>
          </div>

          <canvas
            ref={canvasRef}
            width={760}
            height={170}
            className="w-full h-44 rounded-xl border border-slate-800 bg-[#091120]"
          />

          {/* Live Mic Volume Meter */}
          <div className="flex items-center gap-3 text-xs">
            <Volume2 className="h-4 w-4 text-cyan-400 shrink-0" />
            <span className="text-slate-400 w-16 shrink-0">Mic Level</span>
            <div className="flex-1 h-2 rounded-full bg-slate-800 overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-75 ${
                  levelPct > 75 ? 'bg-rose-400' : levelPct > 35 ? 'bg-emerald-400' : 'bg-cyan-400'
                }`}
                style={{ width: `${levelPct}%` }}
              />
            </div>
            <span className="font-mono text-slate-400 w-10 text-right">{levelPct}%</span>
          </div>

          {/* Controls */}
          <div className="flex flex-col gap-4 pt-1">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <button
                onClick={toggleMic}
                className={`w-full sm:w-auto inline-flex items-center justify-center gap-2.5 px-6 py-3 rounded-xl font-semibold text-sm transition cursor-pointer shadow-lg ${
                  isListening
                    ? 'bg-rose-500 hover:bg-rose-600 text-white shadow-rose-500/25'
                    : 'bg-gradient-to-r from-cyan-500 to-blue-600 hover:brightness-110 text-white shadow-cyan-500/25'
                }`}
              >
                {engineStatus === 'loading' ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : isListening ? (
                  <MicOff className="h-4 w-4" />
                ) : (
                  <Mic className="h-4 w-4" />
                )}
                {engineStatus === 'loading'
                  ? 'Loading Model…'
                  : isListening
                  ? 'Stop Listening'
                  : 'Start Microphone'}
              </button>
              <span className="text-[11px] text-slate-500">
                Tip: If coughing barely moves the meter above, raise <strong>Mic Boost</strong>.
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <label className="text-[11px] text-slate-400">
                <span className="flex items-center justify-between mb-1">
                  <span className="inline-flex items-center gap-1">
                    <Sliders className="h-3 w-3" /> Sensitivity (Threshold)
                  </span>
                  <span className="text-cyan-300 font-mono">{Math.round(threshold * 100)}%</span>
                </span>
                <input
                  type="range"
                  min={0.1}
                  max={0.8}
                  step={0.05}
                  value={threshold}
                  onChange={(e) => setThreshold(Number(e.target.value))}
                  className="w-full accent-cyan-400"
                />
              </label>

              <label className="text-[11px] text-slate-400">
                <span className="flex items-center justify-between mb-1">
                  <span>Mic Boost</span>
                  <span className="text-cyan-300 font-mono">{micGain.toFixed(1)}×</span>
                </span>
                <input
                  type="range"
                  min={1}
                  max={4}
                  step={0.5}
                  value={micGain}
                  onChange={(e) => setMicGain(Number(e.target.value))}
                  className="w-full accent-cyan-400"
                />
              </label>

              <label className="text-[11px] text-slate-400">
                <span className="flex items-center justify-between mb-1">
                  <span>Cooldown</span>
                  <span className="text-cyan-300 font-mono">{(cooldownMs / 1000).toFixed(1)}s</span>
                </span>
                <input
                  type="range"
                  min={500}
                  max={3000}
                  step={250}
                  value={cooldownMs}
                  onChange={(e) => setCooldownMs(Number(e.target.value))}
                  className="w-full accent-cyan-400"
                />
              </label>
            </div>
          </div>

          {/* Respiratory Group Probability Bars */}
          <div className="pt-3 border-t border-slate-800 space-y-2.5">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
              <Activity className="h-3.5 w-3.5" /> Respiratory Sound Confidence
            </h4>
            {(Object.keys(LABEL_META) as SoundLabel[]).map((key) => {
              const pct = Math.round(classification.probabilities[key] * 100);
              return (
                <div key={key} className="grid grid-cols-12 items-center gap-3 text-xs">
                  <span className="col-span-4 sm:col-span-3 text-slate-300">{LABEL_META[key].text}</span>
                  <div className="col-span-6 sm:col-span-7 h-2.5 rounded-full bg-slate-800 overflow-hidden relative">
                    <div
                      className={`h-full rounded-full transition-all duration-150 ${LABEL_META[key].bar}`}
                      style={{ width: `${pct}%` }}
                    />
                    {key === 'cough' && (
                      <div
                        className="absolute top-0 bottom-0 w-0.5 bg-white/80"
                        style={{ left: `${Math.round(threshold * 100)}%` }}
                        title={`Trigger threshold: ${Math.round(threshold * 100)}%`}
                      />
                    )}
                  </div>
                  <span className="col-span-2 text-right font-mono text-slate-400">{pct}%</span>
                </div>
              );
            })}
          </div>

          {/* Raw YAMNet Top Predictions */}
          {classification.engineMode === 'yamnet' && classification.topRawClasses.length > 0 && (
            <div className="pt-3 border-t border-slate-800">
              <h4 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-2">
                Live Raw YAMNet AudioSet Output
              </h4>
              <div className="flex flex-wrap gap-2">
                {classification.topRawClasses.map((pred, idx) => (
                  <span
                    key={`${pred.categoryName}-${idx}`}
                    className={`px-2.5 py-1 rounded-lg border text-[11px] font-mono ${
                      pred.categoryName.toLowerCase().includes('cough')
                        ? 'bg-rose-500/20 border-rose-500/40 text-rose-200'
                        : 'bg-slate-800/80 border-slate-700 text-slate-200'
                    }`}
                  >
                    {pred.categoryName}:{' '}
                    <span className="text-cyan-300">{Math.round(pred.score * 100)}%</span>
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Live Detection Feed */}
        <div className="p-5 rounded-2xl bg-slate-900/75 border border-slate-800 flex flex-col">
          <h3 className="text-sm font-semibold text-white mb-3">Live Detection Log</h3>
          <div className="space-y-2 max-h-[30rem] overflow-y-auto pr-1 flex-1">
            {liveLog.length === 0 ? (
              <p className="text-xs text-slate-500 py-8 text-center leading-relaxed">
                Click <strong>Start Microphone</strong> and cough 20–40 cm from the mic. Watch the white marker line on the <strong>Cough</strong> bar and the raw AudioSet tags update live!
              </p>
            ) : (
              liveLog.map((item) => (
                <div
                  key={item.id}
                  className={`flex items-center justify-between gap-2 text-xs px-3 py-2 rounded-lg border ${
                    item.blockedOther
                      ? 'bg-amber-500/10 border-amber-500/30 opacity-80'
                      : item.confirmed === false
                      ? 'bg-slate-800/30 border-slate-700/50 opacity-50'
                      : item.confirmed === true
                      ? 'bg-emerald-500/10 border-emerald-500/25'
                      : 'bg-slate-800/50 border-slate-800'
                  }`}
                >
                  <div className="min-w-0">
                    <span className={`font-medium block truncate ${item.blockedOther ? 'text-amber-200' : 'text-slate-200'}`}>
                      {item.label}
                    </span>
                    <span className="block text-[10px] text-slate-500 font-mono">
                      {item.time} · {item.engine}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="font-mono text-cyan-300">{item.confidence}%</span>
                    {item.blockedOther && (
                      <button
                        type="button"
                        onClick={() => handleOverrideMine(item.id, item.confidence)}
                        title="Override — count this cough as mine"
                        className="text-[10px] text-emerald-300 font-semibold px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 cursor-pointer hover:bg-emerald-500/25 transition"
                      >
                        Mine?
                      </button>
                    )}
                    {item.eventId && item.confirmed === undefined && (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleConfirmEvent(item.id, item.eventId, true)}
                          title="Confirm real cough"
                          className="text-emerald-400 hover:text-emerald-300 cursor-pointer transition"
                        >
                          <ThumbsUp className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleConfirmEvent(item.id, item.eventId, false)}
                          title="Mark as false positive"
                          className="text-rose-400 hover:text-rose-300 cursor-pointer transition"
                        >
                          <ThumbsDown className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                    {item.confirmed === true && (
                      <button
                        type="button"
                        onClick={() => handleConfirmEvent(item.id, item.eventId, undefined)}
                        title="Confirmed cough — click to undo"
                        className="cursor-pointer hover:opacity-75 transition"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                      </button>
                    )}
                    {item.confirmed === false && (
                      <button
                        type="button"
                        onClick={() => handleConfirmEvent(item.id, item.eventId, undefined)}
                        title="Marked false positive — click to undo"
                        className="text-[10px] text-rose-400 font-semibold px-1.5 py-0.5 rounded bg-rose-500/15 border border-rose-500/30 cursor-pointer hover:bg-rose-500/25 transition"
                      >
                        FP ↺
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      <p className="text-[11px] text-slate-500 leading-relaxed">
        *Privacy &amp; prototype note:* Audio is captured with echo cancellation disabled, passed through fast anti-aliased 16 kHz resampling &amp; adaptive gain normalization, and classified locally in WebAssembly with Google’s lightweight <strong>YAMNet</strong> model (~4 MB) + burst confirmation. Zero raw audio leaves your device.
      </p>
    </div>
  );
}
