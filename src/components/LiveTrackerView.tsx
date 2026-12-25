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
import { ChestMotionGuard, type ChestTelemetry } from '../lib/chestMotionGuard';
import {
  loadActiveProfileId,
  loadNamedProfiles,
  matchNamedPerson,
  saveActiveProfileId,
  saveNamedProfiles,
} from '../lib/coughFingerprint';
import { DualSyncCard } from './DualSyncCard';
import { OwnerGuardCard } from './OwnerGuardCard';
import type {
  AudioEngineStatus,
  CoughEvent,
  CoughSignature,
  LiveClassification,
  NamedCoughProfile,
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
  const chestGuardRef = useRef<ChestMotionGuard>(new ChestMotionGuard());
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dualCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const dualAudioTraceRef = useRef<number[]>(new Array<number>(140).fill(0));
  const dualMarkersRef = useRef<Array<{ idx: number; kind: 'verified' | 'blocked' }>>([]);
  const dualLoopRef = useRef<number | null>(null);
  const lastCoughTriggerRef = useRef<number>(0);
  const lastSecondaryLogRef = useRef<number>(0);
  const lastUiSyncRef = useRef<number>(0);
  const liveMicLevelRef = useRef<number>(0);
  const noSensorTimerRef = useRef<number | null>(null);

  const [isListening, setIsListening] = useState(false);
  const [engineStatus, setEngineStatus] = useState<AudioEngineStatus>('idle');
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Dual-Sync Acoustic + Chest-Vibration Attribution (#3 + #4)
  const [chestSyncEnabled, setChestSyncEnabled] = useState(false);
  const [chestThresholdG, setChestThresholdG] = useState(0.06);
  const [chestError, setChestError] = useState<string | null>(null);
  const [verifiedSyncCount, setVerifiedSyncCount] = useState(0);
  const [lastSyncStatus, setLastSyncStatus] = useState<{ kind: 'verified' | 'blocked'; text: string } | null>(null);
  const [chestTelemetry, setChestTelemetry] = useState<ChestTelemetry>(() =>
    chestGuardRef.current.getTelemetry()
  );
  // Saved Person Cough Profiles ("save a person's cough -> detect ONLY that person")
  const [namedProfiles, setNamedProfiles] = useState<NamedCoughProfile[]>(() => loadNamedProfiles());
  const [activeProfileId, setActiveProfileId] = useState<string | null>(() => loadActiveProfileId());
  const [strictnessPct, setStrictnessPct] = useState(64);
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
      engine: 'YAMNet' | 'Fallback';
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
  const profilesRef = useRef<NamedCoughProfile[]>(namedProfiles);
  const activeProfileIdRef = useRef<string | null>(activeProfileId);
  const strictnessRef = useRef(strictnessPct);
  const isListeningRef = useRef(isListening);
  thresholdRef.current = threshold;
  cooldownRef.current = cooldownMs;
  profilesRef.current = namedProfiles;
  activeProfileIdRef.current = activeProfileId;
  strictnessRef.current = strictnessPct;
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
    onListeningChange?.(isListening || chestSyncEnabled);
  }, [isListening, chestSyncEnabled, onListeningChange]);

  useEffect(() => {
    chestGuardRef.current.setThresholdG(chestThresholdG);
  }, [chestThresholdG]);

  // Smooth Dual-Signal Fusion Graph loop (Cyan = Mic, Amber = Chest Vibration, Vertical = Verified/Blocked)
  useEffect(() => {
    let lastTelUpdate = 0;
    const drawDual = () => {
      const now = performance.now();
      const canvas = dualCanvasRef.current;
      const tel = chestGuardRef.current.getTelemetry();

      // Advance audio trace in sync even when chest sensor is off
      dualAudioTraceRef.current.push(liveMicLevelRef.current);
      if (dualAudioTraceRef.current.length > 140) dualAudioTraceRef.current.shift();

      // Scroll event markers left with the waveform
      dualMarkersRef.current = dualMarkersRef.current
        .map((m) => ({ ...m, idx: m.idx - 1 }))
        .filter((m) => m.idx >= 0);

      if (canvas) {
        const ctx = canvas.getContext('2d');
        if (ctx) {
          const { width, height } = canvas;
          ctx.fillStyle = '#070d19';
          ctx.fillRect(0, 0, width, height);

          // Center divider separating Mic (top) & Chest Vibration (bottom)
          ctx.strokeStyle = 'rgba(148,163,184,0.16)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(0, height / 2);
          ctx.lineTo(width, height / 2);
          ctx.stroke();

          // Vertical markers for Verified (green) vs Blocked (amber) cough triggers
          for (const mk of dualMarkersRef.current) {
            const x = (mk.idx / 139) * width;
            ctx.strokeStyle =
              mk.kind === 'verified' ? 'rgba(52,211,153,0.75)' : 'rgba(251,191,36,0.7)';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(x, 0);
            ctx.lineTo(x, height);
            ctx.stroke();
          }

          // Top trace: Airborne Mic Audio Energy (cyan)
          const aTrace = dualAudioTraceRef.current;
          ctx.strokeStyle = '#22d3ee';
          ctx.lineWidth = 2;
          ctx.beginPath();
          for (let i = 0; i < aTrace.length; i++) {
            const x = (i / (aTrace.length - 1)) * width;
            const y = height / 2 - 4 - Math.min(1, aTrace[i]) * (height * 0.42);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.stroke();

          // Bottom trace: Chest Vibration g (amber / emerald flash)
          const cTrace = tel.trace;
          ctx.strokeStyle = tel.inImpulseFlash ? '#34d399' : '#fbbf24';
          ctx.lineWidth = 2;
          ctx.beginPath();
          for (let i = 0; i < cTrace.length; i++) {
            const x = (i / (cTrace.length - 1)) * width;
            const y = height - 4 - Math.min(1, cTrace[i]) * (height * 0.42);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.stroke();
        }
      }

      if (chestSyncEnabled && now - lastTelUpdate >= 140) {
        lastTelUpdate = now;
        setChestTelemetry(tel);
      }

      dualLoopRef.current = requestAnimationFrame(drawDual);
    };

    if (isListening || chestSyncEnabled) {
      dualLoopRef.current = requestAnimationFrame(drawDual);
    }
    return () => {
      if (dualLoopRef.current !== null) {
        cancelAnimationFrame(dualLoopRef.current);
        dualLoopRef.current = null;
      }
    };
  }, [isListening, chestSyncEnabled]);

  useEffect(() => {
    return () => {
      engineRef.current?.stop();
      chestGuardRef.current.stop();
      if (noSensorTimerRef.current !== null) {
        window.clearTimeout(noSensorTimerRef.current);
        noSensorTimerRef.current = null;
      }
      onListeningChange?.(false);
    };
  }, [onListeningChange]);

  const handleToggleChestSync = async () => {
    setChestError(null);
    setLastSyncStatus(null);
    if (chestSyncEnabled) {
      if (noSensorTimerRef.current !== null) {
        window.clearTimeout(noSensorTimerRef.current);
        noSensorTimerRef.current = null;
      }
      chestGuardRef.current.stop();
      setChestSyncEnabled(false);
      setChestTelemetry(chestGuardRef.current.getTelemetry());
      return;
    }

    chestGuardRef.current.setThresholdG(chestThresholdG);
    const res = await chestGuardRef.current.start();
    if (!res.ok) {
      setChestError(res.error ?? 'Could not enable chest motion sensor.');
      return;
    }
    setChestSyncEnabled(true);

    // Honest laptop check: warn clearly if no accelerometer samples arrive
    noSensorTimerRef.current = window.setTimeout(() => {
      if (!chestGuardRef.current.hasSensor) {
        setChestError(
          'No accelerometer detected on this device (common on laptops). Open your live Vercel HTTPS link on a smartphone for real Dual-Sync Chest Attribution — Mic + YAMNet still work normally here.'
        );
        chestGuardRef.current.stop();
        setChestSyncEnabled(false);
      }
    }, 1600);
  };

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
    engineMode: 'yamnet' | 'heuristic',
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
        engine: engineMode === 'yamnet' ? 'YAMNet' : 'Fallback',
        confirmed: undefined,
        blockedOther,
      },
      ...prev.slice(0, 14),
    ]);
  };

  const handleSelectActiveProfile = (id: string | null) => {
    setActiveProfileId(id);
    saveActiveProfileId(id);
  };

  const handleUpsertProfile = (profile: NamedCoughProfile) => {
    setNamedProfiles((prev) => {
      const idx = prev.findIndex((p) => p.id === profile.id);
      const next = idx >= 0 ? prev.map((p, i) => (i === idx ? profile : p)) : [...prev, profile];
      saveNamedProfiles(next);
      return next;
    });
  };

  const handleDeleteProfile = (id: string) => {
    setNamedProfiles((prev) => {
      const next = prev.filter((p) => p.id !== id);
      saveNamedProfiles(next);
      return next;
    });
    if (activeProfileId === id) {
      setActiveProfileId(null);
      saveActiveProfileId(null);
    }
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
    const now = Date.now();

    // LAYER 1 (Flagship #3 + #4): Dual-Sync Chest-Vibration Attribution!
    let syncBadge = '';
    if (chestGuardRef.current.running && chestGuardRef.current.hasSensor) {
      const sync = chestGuardRef.current.checkAudioSync(now, 1200, 200);
      if (!sync.synced) {
        setFilteredOthersCount((c) => c + 1);
        dualMarkersRef.current.push({ idx: 139, kind: 'blocked' });
        setLastSyncStatus({
          kind: 'blocked',
          text: `Blocked neighbor / room noise — ${sync.reason}`,
        });
        pushLog(`BLOCKED · ${sync.reason}`, confidence, engineMode, '', true);
        return;
      }
      setVerifiedSyncCount((c) => c + 1);
      dualMarkersRef.current.push({ idx: 139, kind: 'verified' });
      setLastSyncStatus({
        kind: 'verified',
        text: `VERIFIED YOUR COUGH — ${sync.reason}`,
      });
      syncBadge = `SYNC ✓ ${sync.peakJoltG.toFixed(2)}g`;
    }

    // LAYER 2 (Optional): Named Cough Profile Match
    const activeTarget =
      profilesRef.current.find((p) => p.id === activeProfileIdRef.current) ?? null;

    const match = matchNamedPerson(sig, activeTarget, profilesRef.current, strictnessRef.current);

    if (!match.matchedTarget) {
      setFilteredOthersCount((c) => c + 1);
      pushLog(`Blocked · ${match.reason}`, confidence, engineMode, '', true);
      return;
    }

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

    const ownerTag = syncBadge
      ? activeTarget
        ? `${syncBadge} · ${activeTarget.name}`
        : syncBadge
      : activeTarget
      ? `${activeTarget.name} ${match.targetScorePct}%`
      : viaBurst
      ? 'Cough (burst+ML)'
      : 'Cough logged';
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
          liveMicLevelRef.current = cls.inputLevel;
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
          <h2 className="text-2xl font-bold text-white tracking-tight">Live Cough &amp; Dual-Sync</h2>
          <p className="text-sm text-slate-400 mt-0.5">
            Acoustic <strong>YAMNet ML</strong> + synchronized <strong>Chest Vibration</strong> fusion to verify <em>your</em> cough &amp; block noise
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 self-start">
          {chestSyncEnabled && chestTelemetry.active && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-emerald-500/15 border border-emerald-400/40 text-emerald-200 text-xs font-semibold">
              <Activity className="h-3.5 w-3.5 animate-pulse" />
              Dual-Sync Active
            </span>
          )}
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

      <DualSyncCard
        enabled={chestSyncEnabled}
        telemetry={chestTelemetry}
        sensorError={chestError}
        thresholdG={chestThresholdG}
        verifiedCount={verifiedSyncCount}
        blockedCount={filteredOthersCount}
        lastEventStatus={lastSyncStatus}
        dualCanvasRef={dualCanvasRef}
        onToggleEnabled={() => void handleToggleChestSync()}
        onThresholdChange={setChestThresholdG}
        onCalibrate={() => chestGuardRef.current.calibrateBaseline()}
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

      <OwnerGuardCard
        profiles={namedProfiles}
        activeProfileId={activeProfileId}
        strictnessPct={strictnessPct}
        filteredCount={filteredOthersCount}
        onSelectActive={handleSelectActiveProfile}
        onUpsertProfile={handleUpsertProfile}
        onDeleteProfile={handleDeleteProfile}
        onStrictnessChange={setStrictnessPct}
      />

      <p className="text-[11px] text-slate-500 leading-relaxed">
        *Privacy &amp; prototype note:* Audio is captured with echo cancellation disabled, passed through fast anti-aliased 16 kHz resampling &amp; adaptive gain normalization, and classified locally in WebAssembly with Google’s lightweight <strong>YAMNet</strong> model (~4 MB) + burst confirmation. Zero raw audio leaves your device.
      </p>
    </div>
  );
}
