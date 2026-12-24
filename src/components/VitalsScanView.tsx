import { useEffect, useRef, useState } from 'react';
import {
  Camera,
  CameraOff,
  CheckCircle2,
  HeartPulse,
  RefreshCw,
  ShieldCheck,
  Wind,
} from 'lucide-react';
import {
  extractSkinRoiStats,
  RespiraRppgEngine,
  type RppgEstimate,
} from '../lib/rppgEngine';
import type { VitalsReading } from '../types';

interface VitalsScanViewProps {
  vitals: VitalsReading[];
  onSaveReading: (reading: VitalsReading) => void;
}

const SCAN_TARGET_SEC = 25;

export function VitalsScanView({ vitals, onSaveReading }: VitalsScanViewProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const sampleCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pulseCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const breathCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const engineRef = useRef<RespiraRppgEngine>(new RespiraRppgEngine());
  const startMsRef = useRef<number>(0);

  const [isScanning, setIsScanning] = useState(false);
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [savedBanner, setSavedBanner] = useState(false);
  const [estimate, setEstimate] = useState<RppgEstimate>({
    elapsedSec: 0,
    fps: 0,
    heartRateBpm: null,
    breathingRateRpm: null,
    signalQualityPct: 0,
    skinPct: 0,
    pulseWave: [],
    breathWave: [],
    lightingHint: 'no_skin',
  });

  const stopScan = () => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setIsScanning(false);
  };

  const refreshCameraList = async () => {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      setCameras(devices.filter((d) => d.kind === 'videoinput'));
    } catch {
      // Ignore if enumerateDevices is restricted before permission
    }
  };

  useEffect(() => {
    void refreshCameraList();
    return () => stopScan();
  }, []);

  const drawWave = (
    canvas: HTMLCanvasElement | null,
    data: number[],
    color: string
  ) => {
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
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    for (let i = 0; i < data.length; i++) {
      const x = (i / (data.length - 1)) * width;
      const y = height / 2 - (data[i] / 2.6) * (height * 0.42);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  };

  const startScan = async (overrideFacing?: 'user' | 'environment', overrideDeviceId?: string) => {
    setError(null);
    setSavedBanner(false);
    const activeFacing = overrideFacing ?? facingMode;
    const activeDeviceId = overrideDeviceId ?? selectedDeviceId;

    try {
      const videoConstraints: MediaTrackConstraints = activeDeviceId
        ? {
            deviceId: { exact: activeDeviceId },
            width: { ideal: 640 },
            height: { ideal: 480 },
          }
        : {
            facingMode: { ideal: activeFacing },
            width: { ideal: 640 },
            height: { ideal: 480 },
          };

      const stream = await navigator.mediaDevices.getUserMedia({
        video: videoConstraints,
        audio: false,
      });
      streamRef.current = stream;
      void refreshCameraList();

      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        await video.play();
      }

      engineRef.current.reset();
      startMsRef.current = performance.now();
      setIsScanning(true);

      let lastUiUpdate = 0;

      const loop = () => {
        const v = videoRef.current;
        const c = sampleCanvasRef.current;
        if (!v || !c || !streamRef.current) return;

        if (v.readyState >= 2) {
          const ctx = c.getContext('2d', { willReadFrequently: true });
          if (ctx) {
            // Draw video and extract centered forehead/upper-face ROI (30%–70% X, 18%–45% Y)
            ctx.drawImage(v, 0, 0, c.width, c.height);
            const rx = Math.floor(c.width * 0.32);
            const ry = Math.floor(c.height * 0.2);
            const rw = Math.floor(c.width * 0.36);
            const rh = Math.floor(c.height * 0.24);
            const img = ctx.getImageData(rx, ry, rw, rh).data;
            const roi = extractSkinRoiStats(img);
            const tSec = (performance.now() - startMsRef.current) / 1000;
            const est = engineRef.current.pushRoiStats(
              tSec,
              roi.r,
              roi.g,
              roi.b,
              roi.skinPct,
              roi.brightness
            );

            const now = performance.now();
            if (now - lastUiUpdate >= 180) {
              lastUiUpdate = now;
              setEstimate(est);
              drawWave(pulseCanvasRef.current, est.pulseWave, '#fb7185');
              drawWave(breathCanvasRef.current, est.breathWave, '#38bdf8');
            }
          }
        }

        rafRef.current = requestAnimationFrame(loop);
      };

      rafRef.current = requestAnimationFrame(loop);
    } catch (err) {
      setError(
        err instanceof Error
          ? `Camera unavailable: ${err.message}`
          : 'Could not access front camera.'
      );
      stopScan();
    }
  };

  const handleSave = () => {
    if (estimate.heartRateBpm === null) return;
    onSaveReading({
      id: `vitals-${Date.now()}`,
      timestamp: Date.now(),
      heartRateBpm: estimate.heartRateBpm,
      breathingRateRpm: estimate.breathingRateRpm ?? 0,
      signalQualityPct: estimate.signalQualityPct,
      durationSec: Math.round(estimate.elapsedSec),
      method: 'pos-rppg',
    });
    setSavedBanner(true);
    stopScan();
    window.setTimeout(() => setSavedBanner(false), 3500);
  };

  const progressPct = Math.min(100, Math.round((estimate.elapsedSec / SCAN_TARGET_SEC) * 100));
  const hintText =
    estimate.lightingHint === 'no_skin'
      ? `No face/skin detected in box (${estimate.skinPct}% skin match) — align your forehead`
      : estimate.lightingHint === 'too_dark'
      ? 'Too dark — face a window or bright light'
      : estimate.lightingHint === 'too_bright'
      ? 'Too bright / glare — step slightly away from direct light'
      : estimate.lightingHint === 'too_much_motion'
      ? 'Too much movement — hold your head still'
      : estimate.lightingHint === 'ok'
      ? 'Signal locked — hold still & breathe normally'
      : estimate.lightingHint === 'calibrating'
      ? `Skin detected (${estimate.skinPct}%) — calibrating pulse (~7 seconds)…`
      : 'Weak pulse signal — improve lighting and hold still';

  const canSave =
    isScanning &&
    estimate.heartRateBpm !== null &&
    estimate.signalQualityPct >= 35 &&
    estimate.skinPct >= 40;

  const sortedHistory = [...vitals].sort((a, b) => b.timestamp - a.timestamp);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-white tracking-tight">
            Contactless Vitals Scan
          </h2>
          <p className="text-sm text-slate-400 mt-0.5">
            On-device camera <strong>POS rPPG</strong> estimates resting Heart Rate & Breathing Rate — no wearable or API key
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-emerald-500/10 border border-emerald-500/25 text-emerald-300 text-xs font-medium self-start">
          <ShieldCheck className="h-3.5 w-3.5" />
          0 video bytes uploaded
        </span>
      </div>

      {savedBanner && (
        <div className="flex items-center gap-2 p-3.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-200 text-sm">
          <CheckCircle2 className="h-4 w-4" />
          Vitals saved — Flare Risk Score and Doctor Brief updated!
        </div>
      )}

      {error && (
        <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-sm">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
        {/* Camera + ROI Guide */}
        <div className="xl:col-span-2 p-6 rounded-2xl bg-slate-900/75 border border-slate-800 space-y-5">
          <div className="relative w-full aspect-video max-h-80 rounded-2xl overflow-hidden bg-slate-950 border border-slate-800 flex items-center justify-center">
            <video
              ref={videoRef}
              playsInline
              muted
              className={`w-full h-full object-cover ${
                facingMode === 'user' && !selectedDeviceId ? 'scale-x-[-1]' : ''
              } ${isScanning ? 'opacity-100' : 'opacity-20'}`}
            />
            {/* Forehead ROI Guide Box (matches exact 32%/20%/36%/24% sampling region) */}
            <div className="pointer-events-none absolute inset-0">
              <div
                style={{ left: '32%', top: '20%', width: '36%', height: '24%' }}
                className={`absolute rounded-xl border-2 border-dashed flex items-end justify-center pb-1 transition-colors ${
                  !isScanning
                    ? 'border-cyan-400/80 shadow-[0_0_20px_rgba(34,211,238,0.2)]'
                    : estimate.skinPct >= 40
                    ? 'border-emerald-400 shadow-[0_0_20px_rgba(52,211,153,0.3)]'
                    : 'border-rose-400 shadow-[0_0_20px_rgba(251,113,133,0.3)]'
                }`}
              >
                <span
                  className={`text-[10px] font-semibold px-2 py-0.5 rounded ${
                    !isScanning
                      ? 'text-cyan-200 bg-slate-950/75'
                      : estimate.skinPct >= 40
                      ? 'text-emerald-200 bg-emerald-950/80'
                      : 'text-rose-200 bg-rose-950/80'
                  }`}
                >
                  {isScanning
                    ? estimate.skinPct >= 40
                      ? `Skin OK · ${estimate.skinPct}%`
                      : `No Skin · ${estimate.skinPct}%`
                    : 'Forehead ROI'}
                </span>
              </div>
            </div>
            {!isScanning && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-center px-4">
                <Camera className="h-8 w-8 text-slate-400" />
                <p className="text-sm text-slate-300 font-medium">
                  Sit facing good light, keep still for ~20–25 seconds
                </p>
                <p className="text-xs text-slate-500">
                  Camera reads subtle skin-color pulse changes only (POS algorithm)
                </p>
              </div>
            )}
            <canvas ref={sampleCanvasRef} width={160} height={120} className="hidden" />
          </div>

          {/* Scan Progress + Status */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-300">{isScanning ? hintText : 'Ready to scan'}</span>
              <span className="font-mono text-cyan-300">
                {Math.min(SCAN_TARGET_SEC, Math.round(estimate.elapsedSec))}s / {SCAN_TARGET_SEC}s
                {isScanning && estimate.fps > 0 ? ` · ${estimate.fps} FPS` : ''}
              </span>
            </div>
            <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-cyan-400 to-rose-400 transition-all duration-200"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>

          {/* Live Numbers */}
          <div className="grid grid-cols-3 gap-3">
            <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800">
              <span className="inline-flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-slate-400">
                <HeartPulse className="h-3.5 w-3.5 text-rose-400" /> Heart Rate
              </span>
              <div className="mt-1.5 flex items-baseline gap-1.5">
                <span className="text-3xl font-bold text-white tabular-nums">
                  {estimate.heartRateBpm ?? '--'}
                </span>
                <span className="text-xs text-slate-400">BPM</span>
              </div>
            </div>

            <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800">
              <span className="inline-flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-slate-400">
                <Wind className="h-3.5 w-3.5 text-sky-400" /> Breathing
              </span>
              <div className="mt-1.5 flex items-baseline gap-1.5">
                <span className="text-3xl font-bold text-white tabular-nums">
                  {estimate.breathingRateRpm ?? '--'}
                </span>
                <span className="text-xs text-slate-400">RPM</span>
              </div>
            </div>

            <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800">
              <span className="text-[11px] uppercase tracking-wider text-slate-400">
                Signal Quality
              </span>
              <div className="mt-1.5 flex items-baseline gap-1.5">
                <span
                  className={`text-3xl font-bold tabular-nums ${
                    estimate.signalQualityPct >= 50
                      ? 'text-emerald-400'
                      : estimate.signalQualityPct >= 22
                      ? 'text-amber-300'
                      : 'text-slate-400'
                  }`}
                >
                  {estimate.signalQualityPct}
                </span>
                <span className="text-xs text-slate-400">%</span>
              </div>
            </div>
          </div>

          {/* Waveforms */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <p className="text-[11px] text-slate-400 mb-1">Blood Volume Pulse Wave (rPPG)</p>
              <canvas
                ref={pulseCanvasRef}
                width={360}
                height={72}
                className="w-full h-18 rounded-lg border border-slate-800 bg-[#091120]"
              />
            </div>
            <div>
              <p className="text-[11px] text-slate-400 mb-1">Respiratory Baseline Wave (~10s+)</p>
              <canvas
                ref={breathCanvasRef}
                width={360}
                height={72}
                className="w-full h-18 rounded-lg border border-slate-800 bg-[#091120]"
              />
            </div>
          </div>

          {/* Buttons & Camera Controls */}
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              onClick={() => (isScanning ? stopScan() : void startScan())}
              className={`inline-flex items-center gap-2 px-5 py-3 rounded-xl font-semibold text-sm transition cursor-pointer shadow-lg ${
                isScanning
                  ? 'bg-rose-500 hover:bg-rose-600 text-white shadow-rose-500/25'
                  : 'bg-gradient-to-r from-cyan-500 to-blue-600 hover:brightness-110 text-white shadow-cyan-500/25'
              }`}
            >
              {isScanning ? <CameraOff className="h-4 w-4" /> : <Camera className="h-4 w-4" />}
              {isScanning ? 'Stop Camera' : 'Start Vitals Scan'}
            </button>

            <button
              type="button"
              onClick={() => {
                const next = facingMode === 'user' ? 'environment' : 'user';
                setFacingMode(next);
                setSelectedDeviceId('');
                if (isScanning) {
                  stopScan();
                  void startScan(next, '');
                }
              }}
              className="inline-flex items-center gap-1.5 px-4 py-3 rounded-xl bg-slate-800 border border-slate-700 text-slate-200 text-xs font-semibold hover:bg-slate-700 transition cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {facingMode === 'user' ? 'Front Camera' : 'Rear Camera'}
            </button>

            {cameras.length > 1 && (
              <select
                value={selectedDeviceId}
                onChange={(e) => {
                  const id = e.target.value;
                  setSelectedDeviceId(id);
                  if (isScanning) {
                    stopScan();
                    void startScan(facingMode, id);
                  }
                }}
                aria-label="Select camera"
                className="px-3 py-3 rounded-xl bg-slate-950 border border-slate-700 text-slate-200 text-xs focus:outline-none focus:border-cyan-400"
              >
                <option value="">Auto ({facingMode === 'user' ? 'Front' : 'Rear'})</option>
                {cameras.map((cam, idx) => (
                  <option key={cam.deviceId} value={cam.deviceId}>
                    {cam.label || `Camera ${idx + 1}`}
                  </option>
                ))}
              </select>
            )}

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

        {/* Saved Vitals History */}
        <div className="p-5 rounded-2xl bg-slate-900/75 border border-slate-800 space-y-3 h-fit">
          <h3 className="text-sm font-semibold text-white">Saved Vitals History</h3>
          {sortedHistory.length === 0 ? (
            <p className="text-xs text-slate-500 py-8 text-center leading-relaxed">
              No camera scans saved yet. Run a 20-second scan to log your real resting Heart Rate and Breathing Rate.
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
                <div className="flex items-center gap-4 text-xs text-slate-300">
                  <span>
                    <strong className="text-rose-300">{v.heartRateBpm}</strong> BPM
                  </span>
                  <span>
                    <strong className="text-sky-300">
                      {v.breathingRateRpm > 0 ? v.breathingRateRpm : '--'}
                    </strong>{' '}
                    RPM
                  </span>
                  <span className="text-[10px] text-slate-500">{v.durationSec}s scan</span>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      <p className="text-[11px] text-slate-500 leading-relaxed">
        *Prototype note:* Inspired by open rPPG research (Plane-Orthogonal-to-Skin algorithm, Wang et al. 2017; <code>ubicomplab/rPPG-Toolbox</code>). Estimates depend on lighting and stillness and are for educational/hackathon wellness tracking only — not a medical device.
      </p>
    </div>
  );
}
