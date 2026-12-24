import { useEffect, useRef, useState } from 'react';
import {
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
import { ForeheadTracker, type Point2D } from '../lib/faceForehead';
import { RespiraRppgEngine, type RppgEstimate } from '../lib/rppgEngine';
import type { VitalsReading } from '../types';

interface VitalsScanViewProps {
  vitals: VitalsReading[];
  onSaveReading: (reading: VitalsReading) => void;
}

const SCAN_TARGET_SEC = 25;

/**
 * Maps a normalized [0,1] video landmark coordinate into the visible container
 * pixels taking CSS `object-cover` cropping and optional horizontal mirroring into account.
 */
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
  const [faceLocked, setFaceLocked] = useState(false);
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
    lightingHint: 'no_face',
  });

  const isMirrored = facingMode === 'user' && !selectedDeviceId;

  const clearOverlay = () => {
    const oc = overlayCanvasRef.current;
    if (!oc) return;
    const ctx = oc.getContext('2d');
    if (ctx) ctx.clearRect(0, 0, oc.width, oc.height);
  };

  const drawForeheadOverlay = (
    polygon: Point2D[] | null,
    skinPct: number,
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

    if (!polygon || video.videoWidth === 0 || video.videoHeight === 0) return;

    const mapped = polygon.map((p) =>
      mapLandmarkToOverlay(p, video.videoWidth, video.videoHeight, w, h, mirrored)
    );

    const ok = skinPct >= 40;
    ctx.beginPath();
    mapped.forEach((p, idx) => {
      if (idx === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    });
    ctx.closePath();

    ctx.fillStyle = ok ? 'rgba(52, 211, 153, 0.22)' : 'rgba(251, 113, 133, 0.22)';
    ctx.fill();
    ctx.strokeStyle = ok ? '#34d399' : '#fb7185';
    ctx.lineWidth = 2.2;
    ctx.stroke();

    // Small label above polygon
    const topPt = mapped.reduce((best, cur) => (cur.y < best.y ? cur : best), mapped[0]);
    const label = ok ? `Forehead Locked · ${skinPct}%` : `Forehead Obscured · ${skinPct}%`;
    ctx.font = '600 11px ui-sans-serif, system-ui, sans-serif';
    const textW = ctx.measureText(label).width;
    const lx = Math.max(8, Math.min(w - textW - 18, topPt.x - textW / 2 - 5));
    const ly = Math.max(8, topPt.y - 26);

    ctx.fillStyle = 'rgba(2, 6, 23, 0.8)';
    ctx.fillRect(lx, ly, textW + 10, 19);
    ctx.fillStyle = ok ? '#6ee7b7' : '#fda4af';
    ctx.fillText(label, lx + 5, ly + 13);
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
    setFaceLocked(false);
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

    // Fail closed: require real neural face landmarks before sampling any pixel!
    const modelReady = await trackerRef.current.ensureLoaded();
    setIsLoadingModel(false);
    if (!modelReady) {
      setError(
        'Could not load the MediaPipe Face Landmarker model (internet connection required on first load). Scan blocked to prevent false readings.'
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

          const fh = trackerRef.current.detectAndSample(v, c, nowMs);
          let est: RppgEstimate;

          if (!fh) {
            drawForeheadOverlay(null, 0, v, mirrorFlag);
            est = engineRef.current.reportNoFace();
            setFaceLocked(false);
          } else {
            drawForeheadOverlay(fh.polygon, fh.skinPct, v, mirrorFlag);
            setFaceLocked(fh.skinPct >= 40);
            est = engineRef.current.pushRoiStats(
              tSec,
              fh.r,
              fh.g,
              fh.b,
              fh.skinPct,
              fh.brightness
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
    estimate.lightingHint === 'no_face'
      ? 'No frontal face detected — look straight at the camera (ignores lips, nose, ears, blankets)'
      : estimate.lightingHint === 'no_skin'
      ? `Forehead covered or shadowed (${estimate.skinPct}% skin) — move hair aside`
      : estimate.lightingHint === 'too_dark'
      ? 'Too dark — face a window or bright light'
      : estimate.lightingHint === 'too_bright'
      ? 'Too bright / glare — step slightly away from direct light'
      : estimate.lightingHint === 'too_much_motion'
      ? 'Too much movement — hold your head still'
      : estimate.lightingHint === 'ok'
      ? 'Forehead pulse locked — stay still & breathe normally'
      : estimate.lightingHint === 'calibrating'
      ? 'Forehead locked — calibrating pulse signal (~7 seconds)…'
      : 'Weak pulse signal — improve lighting and hold still';

  const canSave =
    isScanning &&
    faceLocked &&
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
            <strong>MediaPipe Face Landmarker</strong> (478 points) locks strictly onto your forehead for <strong>POS rPPG</strong>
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
            {isScanning ? (faceLocked ? 'Forehead Locked' : 'No Face') : 'Face Guard On'}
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
        {/* Camera + Live Forehead Polygon Overlay */}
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
                      Tracks your exact forehead polygon only
                    </p>
                    <p className="text-xs text-slate-500">
                      Automatically rejects blankets, walls, hands, ears, nose & lips
                    </p>
                  </>
                )}
              </div>
            )}
            <canvas ref={sampleCanvasRef} width={160} height={120} className="hidden" />
          </div>

          {/* Scan Progress + Status */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs gap-2">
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
                      : estimate.signalQualityPct >= 35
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
              <p className="text-[11px] text-slate-400 mb-1">Forehead Blood Volume Pulse (POS rPPG)</p>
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
              No camera scans saved yet. Look straight at the camera until the green forehead polygon locks on, stay still for ~15–25s, and save.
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
        *Privacy & prototype note:* Uses Google’s <strong>MediaPipe Face Landmarker</strong> (478 points) in WebAssembly strictly on-device to isolate the forehead polygon, plus <strong>POS rPPG</strong> (Wang et al. 2017). Zero video bytes leave your device. Not a certified medical device.
      </p>
    </div>
  );
}
