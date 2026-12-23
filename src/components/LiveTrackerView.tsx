import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Mic,
  MicOff,
  ShieldCheck,
  Sliders,
} from 'lucide-react';
import { RespiraAudioEngine } from '../lib/audioEngine';
import { BOUT_GAP_MS } from '../lib/analytics';
import type { CoughEvent, LiveClassification, SoundLabel } from '../types';

interface LiveTrackerViewProps {
  onRecordEvent: (event: CoughEvent) => void;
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

export function LiveTrackerView({ onRecordEvent, onListeningChange }: LiveTrackerViewProps) {
  const engineRef = useRef<RespiraAudioEngine | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastTriggerRef = useRef<number>(0);

  const [isListening, setIsListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [threshold, setThreshold] = useState(0.5);
  const [cooldownMs, setCooldownMs] = useState(1500);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [sessionCoughs, setSessionCoughs] = useState(0);
  const [sessionBouts, setSessionBouts] = useState(0);
  const lastCoughTimeRef = useRef<number>(0);
  const [liveLog, setLiveLog] = useState<
    Array<{ id: string; time: string; label: string; confidence: number }>
  >([]);
  const [classification, setClassification] = useState<LiveClassification>({
    label: 'silence',
    confidence: 0,
    probabilities: { cough: 0, throat_clear: 0, speech: 0, silence: 0 },
    rmsEnergy: 0,
    centroidHz: 0,
    timestamp: Date.now(),
  });

  const thresholdRef = useRef(threshold);
  const cooldownRef = useRef(cooldownMs);
  thresholdRef.current = threshold;
  cooldownRef.current = cooldownMs;

  useEffect(() => {
    if (!isListening) return;
    const timer = window.setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => window.clearInterval(timer);
  }, [isListening]);

  useEffect(() => {
    onListeningChange?.(isListening);
  }, [isListening, onListeningChange]);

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
    ctx.fillStyle = '#091120';
    ctx.fillRect(0, 0, width, height);

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, height / 2);
    ctx.lineTo(width, height / 2);
    ctx.stroke();

    ctx.strokeStyle = isCough ? '#fb7185' : '#22d3ee';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    const slice = width / samples.length;
    for (let i = 0; i < samples.length; i++) {
      const x = i * slice;
      const y = height / 2 + samples[i] * height * 1.9;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  };

  const registerDetection = (confidence: number) => {
    const now = Date.now();
    const isNewBout = now - lastCoughTimeRef.current > BOUT_GAP_MS;
    lastCoughTimeRef.current = now;
    setSessionCoughs((c) => c + 1);
    if (isNewBout) setSessionBouts((b) => b + 1);

    onRecordEvent({
      id: `live-${now}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: now,
      confidence,
      source: 'live',
      label: 'cough',
    });

    setLiveLog((prev) => [
      {
        id: `${now}-${Math.random().toString(36).slice(2, 5)}`,
        time: new Date(now).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }),
        label: 'Cough logged',
        confidence: Math.round(confidence * 100),
      },
      ...prev.slice(0, 14),
    ]);
  };

  const toggleMic = async () => {
    setError(null);
    if (isListening) {
      engineRef.current?.stop();
      setIsListening(false);
      return;
    }

    try {
      const engine = engineRef.current ?? new RespiraAudioEngine();
      engineRef.current = engine;
      setElapsedSec(0);
      await engine.start((waveform, cls) => {
        setClassification(cls);
        drawWaveform(waveform, cls.label === 'cough' && cls.confidence >= thresholdRef.current);

        const now = Date.now();
        if (
          cls.label === 'cough' &&
          cls.confidence >= thresholdRef.current &&
          now - lastTriggerRef.current >= cooldownRef.current
        ) {
          lastTriggerRef.current = now;
          registerDetection(cls.confidence);
        }
      });
      setIsListening(true);
    } catch (err) {
      setError(
        err instanceof Error
          ? `Microphone unavailable: ${err.message}`
          : 'Could not access microphone.'
      );
      setIsListening(false);
    }
  };

  const formatTimer = (sec: number) => {
    const h = String(Math.floor(sec / 3600)).padStart(2, '0');
    const m = String(Math.floor((sec % 3600) / 60)).padStart(2, '0');
    const s = String(sec % 60).padStart(2, '0');
    return `${h}:${m}:${s}`;
  };

  const activeMeta = LABEL_META[classification.label];

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-white tracking-tight">Live Acoustic Monitor</h2>
          <p className="text-sm text-slate-400 mt-0.5">
            Real microphone readings only — with debounce cooldown & bout clustering
          </p>
        </div>
        <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-emerald-500/10 border border-emerald-500/25 text-emerald-300 text-xs font-medium self-start">
          <ShieldCheck className="h-3.5 w-3.5" />
          0 bytes uploaded · FFT processed in RAM
        </div>
      </div>

      {error && (
        <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-sm">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
        {/* Main Waveform & Mic Control */}
        <div className="xl:col-span-2 p-6 rounded-2xl bg-slate-900/75 border border-slate-800 space-y-5">
          <div className="flex items-center justify-between flex-wrap gap-3">
            <div className="flex items-center gap-3">
              <span className={`px-3 py-1 rounded-full text-xs font-semibold border ${activeMeta.badge}`}>
                {isListening
                  ? `${activeMeta.text} · ${Math.round(classification.confidence * 100)}%`
                  : 'Microphone Off'}
              </span>
              <span className="text-xs font-mono text-slate-400">
                Centroid: {classification.centroidHz} Hz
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

          {/* Controls */}
          <div className="flex flex-col sm:flex-row items-center justify-between gap-4 pt-1">
            <button
              onClick={toggleMic}
              className={`w-full sm:w-auto inline-flex items-center justify-center gap-2.5 px-6 py-3 rounded-xl font-semibold text-sm transition cursor-pointer shadow-lg ${
                isListening
                  ? 'bg-rose-500 hover:bg-rose-600 text-white shadow-rose-500/25'
                  : 'bg-gradient-to-r from-cyan-500 to-blue-600 hover:brightness-110 text-white shadow-cyan-500/25'
              }`}
            >
              {isListening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
              {isListening ? 'Stop Listening' : 'Start Microphone'}
            </button>

            <div className="flex items-center gap-5 w-full sm:w-auto">
              <label className="flex-1 sm:w-36 text-[11px] text-slate-400">
                <span className="flex items-center justify-between mb-1">
                  <span className="inline-flex items-center gap-1">
                    <Sliders className="h-3 w-3" /> Threshold
                  </span>
                  <span className="text-cyan-300 font-mono">{Math.round(threshold * 100)}%</span>
                </span>
                <input
                  type="range"
                  min={0.35}
                  max={0.85}
                  step={0.05}
                  value={threshold}
                  onChange={(e) => setThreshold(Number(e.target.value))}
                  className="w-full accent-cyan-400"
                />
              </label>

              <label className="flex-1 sm:w-36 text-[11px] text-slate-400">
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

          {/* Probability Bars */}
          <div className="pt-3 border-t border-slate-800 space-y-2.5">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
              <Activity className="h-3.5 w-3.5" /> Multi-Class Acoustic Confidence
            </h4>
            {(Object.keys(LABEL_META) as SoundLabel[]).map((key) => {
              const pct = Math.round(classification.probabilities[key] * 100);
              return (
                <div key={key} className="grid grid-cols-12 items-center gap-3 text-xs">
                  <span className="col-span-4 sm:col-span-3 text-slate-300">{LABEL_META[key].text}</span>
                  <div className="col-span-6 sm:col-span-7 h-2.5 rounded-full bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-150 ${LABEL_META[key].bar}`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <span className="col-span-2 text-right font-mono text-slate-400">{pct}%</span>
                </div>
              );
            })}
          </div>
        </div>

        {/* Live Detection Feed */}
        <div className="p-5 rounded-2xl bg-slate-900/75 border border-slate-800 flex flex-col">
          <h3 className="text-sm font-semibold text-white mb-3">Live Detection Log</h3>
          <div className="space-y-2 max-h-96 overflow-y-auto pr-1 flex-1">
            {liveLog.length === 0 ? (
              <p className="text-xs text-slate-500 py-8 text-center">
                No cough events detected yet. Click <strong>Start Microphone</strong> to begin real-time monitoring.
              </p>
            ) : (
              liveLog.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between text-xs px-3 py-2 rounded-lg bg-slate-800/50 border border-slate-800"
                >
                  <div>
                    <span className="text-slate-200 font-medium">{item.label}</span>
                    <span className="block text-[10px] text-slate-500 font-mono">
                      {item.time} · Mic
                    </span>
                  </div>
                  <span className="font-mono text-cyan-300">{item.confidence}%</span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      <p className="text-[11px] text-slate-500 leading-relaxed">
        *Prototype note:* Every logged cough comes exclusively from your live microphone via an on-device Web Audio spectral/impulse heuristic (not a certified medical device). Zero synthetic or pre-seeded readings are recorded.
      </p>
    </div>
  );
}
