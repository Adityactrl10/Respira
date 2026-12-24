import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Camera,
  CameraOff,
  CheckCircle2,
  HeartPulse,
  Loader2,
  RefreshCw,
  ScanFace,
  ShieldCheck,
  Wind,
} from 'lucide-react';
import { ForeheadTracker, type Point2D, type RoiZoneResult } from '../lib/faceForehead';
import { RespiraRppgEngine, type RppgEstimate } from '../lib/rppgEngine';
import type { VitalsReading } from '../types';

interface VitalsScanViewProps {
  vitals: VitalsReading[];
  onSaveReading: (reading: VitalsReading) => void;
}

const SCAN_TARGET_SEC = 25;

function mapLandmarkToOverlay(
  pt: Point2D,
  videoW: number,
  videoH: number,
  overlayW: number,
  overlayH: number,
  mirrored: boolean
): { x: number; y: number } {
  const videoAspect = videoW / Math.max(1, videoH);
  const boxAspect = overlayW / Math.max(1, overlayH);

  let renderW: number;
  let renderH: number;
  let offsetX: number;
  let offsetY: number;

  if (videoAspect > boxAspect) {
    renderH = overlayH;
    renderW = overlayH * videoAspect;
    offsetX = (overlayW - renderW) / 2;
    offsetY = 0;
  } else {
    renderW = overlayW;
    renderH = overlayW / Math.max(0.01, videoAspect);
    offsetX = 0;
    offsetY = (overlayH - renderH) / 2;
  }

  const nx = mirrored ? 1 - pt.x : pt.x;
  return {
    x: offsetX + nx * renderW,
    y: offsetY + pt.y * renderH,
  };
}

const ZONE_LABEL: Record<RoiZoneResult['name'], string> = {
  forehead: 'FH',
  left_cheek: 'LC',
  right_cheek: 'RC',
};

export function VitalsScanView({ vitals, onSaveReading }: VitalsScanViewProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const sampleCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pulseCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const breathCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const engineRef = useRef<RespiraRppgEngine>(new RespiraRppgEngine());
  const trackerRef = useRef<ForeheadTracker>(new ForeheadTracker());
  const startMsRef = useRef<number>(0);

  const [isScanning, setIsScanning] = useState(false);
  const [isLoadingModel, setIsLoadingModel] = useState(false);
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [activeZones, setActiveZones] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [savedBanner, setSavedBanner] = useState(false);
  const [estimate, setEstimate] = useState<RppgEstimate>({
    elapsedSec: 0,
    fps: 0,
    heartRateBpm: null,
    posHrBpm: null,
    chromHrBpm: null,
    algorithmsAgree: false,
    breathingRateRpm: null,
    hrvRmssdMs: null,
    signalQualityPct: 0,
    skinPct: 0,
    pulseWave: [],
    breathWave: [],
    lightingHint: 'no_face',
  });

  const isMirrored = facingMode === 'user' && !selectedDeviceId;
  const faceLocked = activeZones > 0;

  const clearOverlay = () => {
    const oc = overlayCanvasRef.current;
    if (!oc) return;
    const ctx = oc.getContext('2d');
    if (ctx) ctx.clearRect(0, 0, oc.width, oc.height);
  };

  const drawMultiRoiOverlay = (
    zones: RoiZoneResult[] | null,
    video: HTMLVideoElement,
    mirrored: boolean
  ) => {
    const oc = overlayCanvasRef.current;
    if (!oc) return;
    const rect = oc.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    if (oc.width !== w || oc.height !== h) {
      oc.width = w;
      oc.height = h;
    }

    const ctx = oc.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);

    if (!zones || video.videoWidth === 0 || video.videoHeight === 0) return;

    for (const z of zones) {
      const mapped = z.polygon.map((p) =>
        mapLandmarkToOverlay(p, video.videoWidth, video.videoHeight, w, h, mirrored)
      );
      const ok = z.skinPct >= 35;

      ctx.beginPath();
      mapped.forEach((p, idx) => {
        if (idx === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.closePath();

      ctx.fillStyle = ok ? 'rgba(52, 211, 153, 0.2)' : 'rgba(251, 113, 133, 0.18)';
      ctx.fill();
      ctx.strokeStyle = ok ? '#34d399' : '#fb7185';
      ctx.lineWidth = 2;
      ctx.stroke();

      const cx = mapped.reduce((s, p) => s + p.x, 0) / mapped.length;
      const cy = mapped.reduce((s, p) => s + p.y, 0) / mapped.length;
      const tag = `${ZONE_LABEL[z.name]} ${z.skinPct}%`;
      ctx.font = '600 10px ui-monospace, monospace';
      const tw = ctx.measureText(tag).width;
      ctx.fillStyle = 'rgba(2, 6, 23, 0.78)';
      ctx.fillRect(cx - tw / 2 - 4, cy - 8, tw + 8, 15);
      ctx.fillStyle = ok ? '#6ee7b7' : '#fda4af';
      ctx.fillText(tag, cx - tw / 2, cy + 3);
    }
  };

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
    clearOverlay();
    setActiveZones(0);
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
    return () => {
      stopScan();
      trackerRef.current.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
    setIsLoadingModel(true);

    const modelReady = await trackerRef.current.ensureLoaded();
    setIsLoadingModel(false);
    if (!modelReady) {
      setError(
        'Could not load the MediaPipe Face Landmarker model (internet required on first load). Scan blocked to prevent false readings.'
      );
      return;
    }

    const activeFacing = overrideFacing ?? facingMode;
    const activeDeviceId = overrideDeviceId ?? selectedDeviceId;
    const mirrorFlag = activeFacing === 'user' && !activeDeviceId;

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
      let lastVideoTime = -1;

      const loop = () => {
        const v = videoRef.current;
        const c = sampleCanvasRef.current;
        if (!v || !c || !streamRef.current) return;

        if (v.readyState >= 2 && v.currentTime !== lastVideoTime) {
          lastVideoTime = v.currentTime;
          const nowMs = performance.now();
          const tSec = (nowMs - startMsRef.current) / 1000;

          const multi = trackerRef.current.detectAndSample(v, c, nowMs);
          let est: RppgEstimate;

          if (!multi) {
            drawMultiRoiOverlay(null, v, mirrorFlag);
            est = engineRef.current.reportNoFace();
            setActiveZones(0);
          } else {
            drawMultiRoiOverlay(multi.zones, v, mirrorFlag);
            setActiveZones(multi.validZoneCount);
            est = engineRef.current.pushRoiStats(
              tSec,
              multi.r,
              multi.g,
              multi.b,
              multi.skinPct,
              multi.brightness
            );
          }

          if (nowMs - lastUiUpdate >= 160) {
            lastUiUpdate = nowMs;
            setEstimate(est);
            drawWave(pulseCanvasRef.current, est.pulseWave, '#fb7185');
            drawWave(breathCanvasRef.current, est.breathWave, '#38bdf8');
          }
        }

        rafRef.current = requestAnimationFrame(loop);
      };

      rafRef.current = requestAnimationFrame(loop);
    } catch (err) {
      setError(
        err instanceof Error
          ? `Camera unavailable: ${err.message}`
          : 'Could not access camera.'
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
      hrvRmssdMs: estimate.hrvRmssdMs ?? 0,
      signalQualityPct: estimate.signalQualityPct,
      durationSec: Math.round(estimate.elapsedSec),
      method: 'pos-chrom-multi-roi',
    });
    setSavedBanner(true);
    stopScan();
    window.setTimeout(() => setSavedBanner(false), 3500);
  };

  const progressPct = Math.min(100, Math.round((estimate.elapsedSec / SCAN_TARGET_SEC) * 100));
  const hintText =
    estimate.lightingHint === 'no_face'
      ? 'No frontal face detected — look straight at camera (rejects blankets, ears, nose & lips)'
      : estimate.lightingHint === 'no_skin'
      ? `ROIs covered or shadowed (${estimate.skinPct}% skin) — improve lighting`
      : estimate.lightingHint === 'too_dark'
      ? 'Too dark — face a window or bright light'
      : estimate.lightingHint === 'too_bright'
      ? 'Too bright / glare — step slightly away from direct light'
      : estimate.lightingHint === 'too_much_motion'
      ? 'Too much movement — hold your head still'
      : estimate.lightingHint === 'ok'
      ? estimate.algorithmsAgree
        ? 'POS + CHROM agreed & locked — breathe normally'
        : 'Signal locked — refining POS + CHROM consensus'
      : estimate.lightingHint === 'calibrating'
      ? `${activeZones}/3 skin zones locked — calibrating Butterworth pulse (~7s)…`
      : 'Weak pulse signal — improve even lighting and hold still';

  const canSave =
    isScanning &&
    faceLocked &&
    estimate.heartRateBpm !== null &&
    estimate.signalQualityPct >= 35 &&
    estimate.skinPct >= 35;

  const sortedHistory = [...vitals].sort((a, b) => b.timestamp - a.timestamp);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-white tracking-tight">
            Contactless Vitals Scan
          </h2>
          <p className="text-sm text-slate-400 mt-0.5">
            <strong>3-Zone Multi-ROI</strong> (Forehead + Cheeks) · <strong>POS + CHROM</strong> Fusion · Zero-Phase Butterworth · <strong>HRV</strong>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 self-start">
          <span
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-xs font-semibold ${
              isScanning && faceLocked
                ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                : 'bg-slate-800 border-slate-700 text-slate-300'
            }`}
          >
            <ScanFace className="h-3.5 w-3.5" />
            {isScanning ? `${activeZones}/3 Zones` : '3-Zone Guard'}
          </span>
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-emerald-500/10 border border-emerald-500/25 text-emerald-300 text-xs font-medium">
            <ShieldCheck className="h-3.5 w-3.5" />
            0 video uploaded
          </span>
        </div>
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
        {/* Camera + Multi-ROI Overlay */}
        <div className="xl:col-span-2 p-6 rounded-2xl bg-slate-900/75 border border-slate-800 space-y-5">
          <div className="relative w-full aspect-video max-h-80 rounded-2xl overflow-hidden bg-slate-950 border border-slate-800 flex items-center justify-center">
            <video
              ref={videoRef}
              playsInline
              muted
              className={`w-full h-full object-cover ${isMirrored ? 'scale-x-[-1]' : ''} ${
                isScanning ? 'opacity-100' : 'opacity-20'
              }`}
            />
            <canvas
              ref={overlayCanvasRef}
              className="pointer-events-none absolute inset-0 w-full h-full"
            />
            {!isScanning && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-center px-4">
                {isLoadingModel ? (
                  <>
                    <Loader2 className="h-8 w-8 text-cyan-400 animate-spin" />
                    <p className="text-sm text-cyan-200 font-medium">
                      Loading 478-point Face Landmarker model…
                    </p>
                  </>
                ) : (
                  <>
                    <ScanFace className="h-9 w-9 text-cyan-400" />
                    <p className="text-sm text-slate-200 font-medium">
                      Tracks Forehead + Left Cheek + Right Cheek simultaneously
                    </p>
                    <p className="text-xs text-slate-500">
                      Dual POS + CHROM fusion · Zero-phase Butterworth bandpass · Rejects lips, nose, ears & blankets
                    </p>
                  </>
                )}
              </div>
            )}
            <canvas ref={sampleCanvasRef} width={160} height={120} className="hidden" />
          </div>

          {/* Scan Progress + Algorithm Telemetry */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between text-xs gap-2">
              <span className={faceLocked || !isScanning ? 'text-slate-300' : 'text-rose-300 font-medium'}>
                {isScanning ? hintText : 'Ready to scan'}
              </span>
              <span className="font-mono text-cyan-300 shrink-0">
                {Math.min(SCAN_TARGET_SEC, Math.round(estimate.elapsedSec))}s / {SCAN_TARGET_SEC}s
                {isScanning && estimate.fps > 0 ? ` · ${estimate.fps} FPS` : ''}
              </span>
            </div>
            <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-cyan-400 via-emerald-400 to-rose-400 transition-all duration-200"
                style={{ width: `${progressPct}%` }}
              />
            </div>

            {isScanning && (estimate.posHrBpm !== null || estimate.chromHrBpm !== null) && (
              <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] font-mono">
                <span className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-200">
                  POS: <strong className="text-cyan-300">{estimate.posHrBpm ?? '--'}</strong> BPM
                </span>
                <span className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-200">
                  CHROM: <strong className="text-indigo-300">{estimate.chromHrBpm ?? '--'}</strong> BPM
                </span>
                <span
                  className={`px-2 py-0.5 rounded border ${
                    estimate.algorithmsAgree
                      ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                      : 'bg-amber-500/15 border-amber-500/35 text-amber-300'
                  }`}
                >
                  {estimate.algorithmsAgree ? 'Agreement ✓' : 'Stabilizing…'}
                </span>
              </div>
            )}
          </div>

          {/* Live Numbers (4 cards: HR, Breathing, HRV, SQI) */}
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

          {/* Waveforms */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <p className="text-[11px] text-slate-400 mb-1">
                Fused Blood Volume Pulse (Butterworth 0.75–3.0 Hz)
              </p>
              <canvas
                ref={pulseCanvasRef}
                width={360}
                height={72}
                className="w-full h-18 rounded-lg border border-slate-800 bg-[#091120]"
              />
            </div>
            <div>
              <p className="text-[11px] text-slate-400 mb-1">
                Respiratory Wave (Butterworth 0.13–0.48 Hz)
              </p>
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
              disabled={isLoadingModel}
              className={`inline-flex items-center gap-2 px-5 py-3 rounded-xl font-semibold text-sm transition cursor-pointer shadow-lg disabled:opacity-60 ${
                isScanning
                  ? 'bg-rose-500 hover:bg-rose-600 text-white shadow-rose-500/25'
                  : 'bg-gradient-to-r from-cyan-500 to-blue-600 hover:brightness-110 text-white shadow-cyan-500/25'
              }`}
            >
              {isLoadingModel ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : isScanning ? (
                <CameraOff className="h-4 w-4" />
              ) : (
                <Camera className="h-4 w-4" />
              )}
              {isLoadingModel
                ? 'Loading Face AI…'
                : isScanning
                ? 'Stop Camera'
                : 'Start Vitals Scan'}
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
              No scans saved yet. Hold still until all 3 green zones (<code>FH</code>, <code>LC</code>, <code>RC</code>) lock and POS + CHROM agree, then save.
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
        *Research foundation:* Pipeline modeled on <code>phuselab/pyVHR</code> &amp; <code>ubicomplab/rPPG-Toolbox</code> — 3-zone MediaPipe Face Landmarker (Forehead + Left/Right Cheeks), dual <strong>POS</strong> (Wang et al., 2017) + <strong>CHROM</strong> (de Haan &amp; Jeanne, 2013) cross-spectrum fusion, zero-phase Butterworth bandpass filtering, parabolic sub-bin DFT, and RMSSD HRV. 0 video bytes leave your device. Not a certified medical device.
      </p>
    </div>
  );
}
