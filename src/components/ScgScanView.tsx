import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  HeartPulse,
  Play,
  ShieldCheck,
  Smartphone,
  Square,
  Wind,
} from 'lucide-react';
import { RespiraScgEngine, type ScgEstimate } from '../lib/scgEngine';
import type { VitalsReading } from '../types';

interface ScgScanViewProps {
  vitals: VitalsReading[];
  onSaveReading: (reading: VitalsReading) => void;
}

const SCAN_TARGET_SEC = 25;

interface DeviceMotionPermissionAPI {
  requestPermission?: () => Promise<'granted' | 'denied'>;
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

export function ScgScanView({ vitals, onSaveReading }: ScgScanViewProps) {
  const cardiacCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const envelopeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const breathCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<RespiraScgEngine>(new RespiraScgEngine());
  const startMsRef = useRef<number>(0);
  const receivedSampleRef = useRef<boolean>(false);
  const noSensorTimerRef = useRef<number | null>(null);
  const computeTimerRef = useRef<number | null>(null);
  const countdownTimerRef = useRef<number | null>(null);
  const listenerRef = useRef<((e: DeviceMotionEvent) => void) | null>(null);

  const [phase, setPhase] = useState<'idle' | 'countdown' | 'scanning'>('idle');
  const [countdown, setCountdown] = useState(3);
  const [error, setError] = useState<string | null>(null);
  const [savedBanner, setSavedBanner] = useState(false);
  const [estimate, setEstimate] = useState<ScgEstimate>(() =>
    engineRef.current.emptyEstimate('calibrating')
  );

  const drawWave = (canvas: HTMLCanvasElement | null, data: number[], color: string) => {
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

    if (data.length < 2) return;
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.1;
    ctx.beginPath();
    for (let i = 0; i < data.length; i++) {
      const x = (i / (data.length - 1)) * width;
      const y = height / 2 - (data[i] / 2.6) * (height * 0.42);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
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
  };

  const stopScan = () => {
    cleanupTimersAndListener();
    setPhase('idle');
  };

  useEffect(() => {
    return () => cleanupTimersAndListener();
  }, []);

  const beginMotionCapture = () => {
    engineRef.current.reset();
    receivedSampleRef.current = false;
    startMsRef.current = performance.now();
    setEstimate(engineRef.current.emptyEstimate('calibrating'));
    setPhase('scanning');
    playCueBeep(740, 0.12);
    try {
      navigator.vibrate?.(80);
    } catch {
      // Ignore if unsupported
    }

    const onMotion = (e: DeviceMotionEvent) => {
      const g = e.accelerationIncludingGravity;
      const lin = e.acceleration;
      if (!g || (g.x === null && g.y === null && g.z === null)) return;

      receivedSampleRef.current = true;
      const tSec = (performance.now() - startMsRef.current) / 1000;
      engineRef.current.pushSample({
        t: tSec,
        ax: g.x ?? 0,
        ay: g.y ?? 0,
        az: g.z ?? 0,
        lz: typeof lin?.z === 'number' ? lin.z : undefined,
      });
    };

    listenerRef.current = onMotion;
    window.addEventListener('devicemotion', onMotion, { passive: true });

    // Honest hardware check: if no accelerometer fires within 1.8s, alert user cleanly
    noSensorTimerRef.current = window.setTimeout(() => {
      if (!receivedSampleRef.current) {
        setEstimate(engineRef.current.emptyEstimate('no_sensor'));
        setError(
          'No accelerometer detected on this device. Open your live Vercel HTTPS link on a smartphone and rest it flat on your chest (sternum).'
        );
        stopScan();
      }
    }, 1800);

    // Update DSP metrics & waveforms every 240ms
    computeTimerRef.current = window.setInterval(() => {
      const est = engineRef.current.compute();
      setEstimate(est);
      drawWave(cardiacCanvasRef.current, est.cardiacWave, '#fb7185');
      drawWave(envelopeCanvasRef.current, est.envelopeWave, '#22d3ee');
      drawWave(breathCanvasRef.current, est.breathWave, '#38bdf8');
    }, 240);
  };

  const handleStart = async () => {
    setError(null);
    setSavedBanner(false);

    if (typeof window === 'undefined' || !('DeviceMotionEvent' in window)) {
      setError(
        'DeviceMotion API is not supported on this browser. Open Respira on your phone (Android Chrome or iPhone Safari over HTTPS).'
      );
      return;
    }

    // iOS 13+ requires requesting motion permission synchronously from a user tap
    const dm = DeviceMotionEvent as unknown as DeviceMotionPermissionAPI;
    if (typeof dm.requestPermission === 'function') {
      try {
        const perm = await dm.requestPermission();
        if (perm !== 'granted') {
          setError(
            'Motion & Orientation permission denied. Enable Motion access in Safari Settings to use SCG.'
          );
          return;
        }
      } catch {
        setError('Could not request motion sensor permission on this device.');
        return;
      }
    }

    // 3-second countdown so user can place the phone gently on their sternum
    setCountdown(3);
    setPhase('countdown');
    playCueBeep(520, 0.09);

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

  const handleSave = () => {
    if (estimate.heartRateBpm === null) return;
    onSaveReading({
      id: `scg-${Date.now()}`,
      timestamp: Date.now(),
      heartRateBpm: estimate.heartRateBpm,
      breathingRateRpm: estimate.breathingRateRpm ?? 0,
      hrvRmssdMs: estimate.hrvRmssdMs ?? 0,
      signalQualityPct: estimate.signalQualityPct,
      durationSec: Math.round(estimate.elapsedSec),
      sampleRateHz: estimate.sampleRateHz,
      method: 'scg',
    });
    playCueBeep(880, 0.16);
    try {
      navigator.vibrate?.([80, 60, 120]);
    } catch {
      // Ignore
    }
    setSavedBanner(true);
    stopScan();
    window.setTimeout(() => setSavedBanner(false), 3500);
  };

  const progressPct = Math.min(100, Math.round((estimate.elapsedSec / SCAN_TARGET_SEC) * 100));
  const hintText =
    estimate.hint === 'no_sensor'
      ? 'No accelerometer detected — open on a smartphone over HTTPS'
      : estimate.hint === 'dead_sensor'
      ? 'Sensor values are flat (0 variance) — try a real phone'
      : estimate.hint === 'not_flat'
      ? `Phone tilted too steeply (${estimate.tiltDeg}°) — rest it flat on your sternum`
      : estimate.hint === 'too_much_motion'
      ? `Too much movement (${estimate.motionG} g) — stay still & breathe gently`
      : estimate.hint === 'ok'
      ? estimate.algorithmsAgree
        ? 'SCG heartbeat locked (FFT + ACF agreed) — breathe normally'
        : 'SCG signal locked — stabilizing FFT + ACF consensus'
      : estimate.hint === 'calibrating'
      ? `Reading chest vibrations (${estimate.sampleRateHz || '--'} Hz) — calibrating (~7s)…`
      : 'Low cardiac vibration — press phone gently flat against center of chest';

  const canSave =
    phase === 'scanning' &&
    estimate.heartRateBpm !== null &&
    estimate.signalQualityPct >= 35;

  const sortedHistory = [...vitals].sort((a, b) => b.timestamp - a.timestamp);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-white tracking-tight">
            Seismocardiography (SCG)
          </h2>
          <p className="text-sm text-slate-400 mt-0.5">
            Phone accelerometer measures chest-wall heartbeat vibrations (<strong>AO peaks</strong>) & breathing tilt — no camera or lighting needed
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-emerald-500/10 border border-emerald-500/25 text-emerald-300 text-xs font-medium self-start">
          <ShieldCheck className="h-3.5 w-3.5" />
          100% On-Device Sensor
        </span>
      </div>

      {savedBanner && (
        <div className="flex items-center gap-2 p-3.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-200 text-sm">
          <CheckCircle2 className="h-4 w-4" />
          SCG reading saved — Flare Risk Score and Doctor Brief updated!
        </div>
      )}

      {error && (
        <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-sm">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
        {/* Main SCG Panel */}
        <div className="xl:col-span-2 p-6 rounded-2xl bg-slate-900/75 border border-slate-800 space-y-5">
          {/* Placement Instruction Banner */}
          <div className="flex items-start gap-3.5 p-4 rounded-xl bg-slate-950/70 border border-slate-800">
            <div className="h-10 w-10 rounded-xl bg-cyan-500/15 border border-cyan-500/30 flex items-center justify-center shrink-0">
              <Smartphone className="h-5 w-5 text-cyan-300" />
            </div>
            <div className="text-xs leading-relaxed text-slate-300">
              <p className="font-semibold text-white text-sm">How to get a clean SCG reading</p>
              <ol className="list-decimal pl-4 mt-1 space-y-0.5 text-slate-400">
                <li>Lie flat or recline comfortably on a bed/sofa (works in complete darkness!).</li>
                <li>Tap <strong className="text-slate-200">Start SCG Scan</strong> — you’ll get a <strong className="text-slate-200">3-second countdown</strong> beep.</li>
                <li>Rest your phone <strong className="text-slate-200">flat, screen-up on the center of your chest (sternum)</strong> and stay still for 20–25s.</li>
              </ol>
            </div>
          </div>

          {/* Countdown overlay or live status */}
          {phase === 'countdown' && (
            <div className="py-6 rounded-2xl bg-cyan-500/10 border border-cyan-500/30 text-center">
              <p className="text-xs uppercase tracking-widest text-cyan-300 font-semibold">
                Place phone flat on your sternum
              </p>
              <p className="text-6xl font-bold text-white tabular-nums mt-1">{countdown}</p>
            </div>
          )}

          {/* Progress & Sensor Telemetry */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between text-xs gap-2">
              <span
                className={
                  phase !== 'scanning' || estimate.hint === 'ok' || estimate.hint === 'calibrating'
                    ? 'text-slate-300'
                    : 'text-amber-300 font-medium'
                }
              >
                {phase === 'scanning'
                  ? hintText
                  : phase === 'countdown'
                  ? 'Starting in a moment…'
                  : 'Ready — place phone on chest after tapping Start'}
              </span>
              <span className="font-mono text-cyan-300 shrink-0">
                {Math.min(SCAN_TARGET_SEC, Math.round(estimate.elapsedSec))}s / {SCAN_TARGET_SEC}s
              </span>
            </div>
            <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-cyan-400 via-emerald-400 to-rose-400 transition-all duration-200"
                style={{ width: `${progressPct}%` }}
              />
            </div>

            {phase === 'scanning' && (
              <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] font-mono">
                <span className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-300">
                  Rate: <strong className="text-cyan-300">{estimate.sampleRateHz} Hz</strong>
                </span>
                <span className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-300">
                  Tilt: <strong className={estimate.tiltDeg <= 50 ? 'text-emerald-300' : 'text-amber-300'}>{estimate.tiltDeg}°</strong>
                </span>
                <span className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-300">
                  Motion: <strong className={estimate.motionG <= 0.08 ? 'text-emerald-300' : 'text-amber-300'}>{estimate.motionG} g</strong>
                </span>
                {estimate.fftHrBpm !== null && (
                  <span className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-300">
                    FFT: <strong className="text-rose-300">{estimate.fftHrBpm}</strong> · ACF:{' '}
                    <strong className="text-indigo-300">{estimate.acfHrBpm ?? '--'}</strong>
                  </span>
                )}
                {estimate.algorithmsAgree && (
                  <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-emerald-300">
                    Agreement ✓
                  </span>
                )}
              </div>
            )}
          </div>

          {/* 4 Live Vital Cards */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800">
              <span className="inline-flex items-center gap-1 text-[11px] uppercase tracking-wider text-slate-400">
                <HeartPulse className="h-3.5 w-3.5 text-rose-400" /> Heart Rate
              </span>
              <div className="mt-1.5 flex items-baseline gap-1">
                <span className="text-3xl font-bold text-white tabular-nums">
                  {estimate.heartRateBpm ?? '--'}
                </span>
                <span className="text-[11px] text-slate-400">BPM</span>
              </div>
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
            </div>

            <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800">
              <span className="inline-flex items-center gap-1 text-[11px] uppercase tracking-wider text-slate-400">
                <Activity className="h-3.5 w-3.5 text-purple-400" /> HRV
              </span>
              <div className="mt-1.5 flex items-baseline gap-1">
                <span className="text-3xl font-bold text-white tabular-nums">
                  {estimate.hrvRmssdMs ?? '--'}
                </span>
                <span className="text-[11px] text-slate-400">ms</span>
              </div>
            </div>

            <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800">
              <span className="text-[11px] uppercase tracking-wider text-slate-400">
                Quality (SQI)
              </span>
              <div className="mt-1.5 flex items-baseline gap-1">
                <span
                  className={`text-3xl font-bold tabular-nums ${
                    estimate.signalQualityPct >= 55
                      ? 'text-emerald-400'
                      : estimate.signalQualityPct >= 35
                      ? 'text-amber-300'
                      : 'text-slate-400'
                  }`}
                >
                  {estimate.signalQualityPct}
                </span>
                <span className="text-[11px] text-slate-400">%</span>
              </div>
            </div>
          </div>

          {/* 3 Real SCG Waveforms */}
          <div className="space-y-3">
            <div>
              <p className="text-[11px] text-slate-400 mb-1">
                SCG Z-Axis Cardiac Vibration (Zero-Phase Butterworth · AO Valve Peaks)
              </p>
              <canvas
                ref={cardiacCanvasRef}
                width={680}
                height={78}
                className="w-full h-20 rounded-lg border border-slate-800 bg-[#091120]"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <p className="text-[11px] text-slate-400 mb-1">
                  Cardiac Energy Envelope (0.75–2.9 Hz)
                </p>
                <canvas
                  ref={envelopeCanvasRef}
                  width={340}
                  height={72}
                  className="w-full h-18 rounded-lg border border-slate-800 bg-[#091120]"
                />
              </div>
              <div>
                <p className="text-[11px] text-slate-400 mb-1">
                  Chest-Wall Respiratory Wave (0.13–0.48 Hz)
                </p>
                <canvas
                  ref={breathCanvasRef}
                  width={340}
                  height={72}
                  className="w-full h-18 rounded-lg border border-slate-800 bg-[#091120]"
                />
              </div>
            </div>
          </div>

          {/* Action Buttons */}
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              onClick={phase === 'idle' ? handleStart : stopScan}
              className={`inline-flex items-center gap-2 px-5 py-3 rounded-xl font-semibold text-sm transition cursor-pointer shadow-lg ${
                phase !== 'idle'
                  ? 'bg-rose-500 hover:bg-rose-600 text-white shadow-rose-500/25'
                  : 'bg-gradient-to-r from-cyan-500 to-blue-600 hover:brightness-110 text-white shadow-cyan-500/25'
              }`}
            >
              {phase !== 'idle' ? <Square className="h-4 w-4" /> : <Play className="h-4 w-4" />}
              {phase === 'idle' ? 'Start SCG Scan' : 'Stop Scan'}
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

        {/* Saved SCG History */}
        <div className="p-5 rounded-2xl bg-slate-900/75 border border-slate-800 space-y-3 h-fit">
          <h3 className="text-sm font-semibold text-white">Saved SCG Readings</h3>
          {sortedHistory.length === 0 ? (
            <p className="text-xs text-slate-500 py-8 text-center leading-relaxed">
              No SCG scans saved yet. Open on your phone, rest it flat on your sternum, and run a 25-second scan.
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
              </div>
            ))
          )}
        </div>
      </div>

      <p className="text-[11px] text-slate-500 leading-relaxed">
        *Clinical & privacy note:* Seismocardiography (SCG) uses your phone’s built-in 3-axis accelerometer (<code>DeviceMotionEvent</code>) strictly on-device with zero camera, zero microphone, and zero cloud upload. Works in complete darkness and automatically rejects motion/non-flat placement. Not a certified medical device.
      </p>
    </div>
  );
}
