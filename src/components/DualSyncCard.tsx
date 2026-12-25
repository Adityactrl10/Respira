import { useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Crosshair,
  ShieldCheck,
  Smartphone,
  VolumeX,
  Zap,
} from 'lucide-react';
import type { ChestTelemetry } from '../lib/chestMotionGuard';

interface DualSyncCardProps {
  enabled: boolean;
  telemetry: ChestTelemetry;
  sensorError: string | null;
  thresholdG: number;
  verifiedCount: number;
  blockedCount: number;
  lastEventStatus: { kind: 'verified' | 'blocked'; text: string } | null;
  dualCanvasRef: React.RefObject<HTMLCanvasElement | null>;
  onToggleEnabled: () => void;
  onThresholdChange: (g: number) => void;
  onCalibrate: () => void;
}

export function DualSyncCard({
  enabled,
  telemetry,
  sensorError,
  thresholdG,
  verifiedCount,
  blockedCount,
  lastEventStatus,
  dualCanvasRef,
  onToggleEnabled,
  onThresholdChange,
  onCalibrate,
}: DualSyncCardProps) {
  const [preset, setPreset] = useState<'pocket' | 'sternum' | 'held'>('sternum');

  const applyPreset = (p: 'pocket' | 'sternum' | 'held') => {
    setPreset(p);
    if (p === 'sternum') onThresholdChange(0.06);
    else if (p === 'pocket') onThresholdChange(0.09);
    else onThresholdChange(0.13);
  };

  return (
    <div
      className={`p-5 sm:p-6 rounded-2xl border space-y-4 transition-all duration-200 ${
        lastEventStatus?.kind === 'verified'
          ? 'bg-emerald-500/10 border-emerald-400/60 shadow-lg shadow-emerald-500/10'
          : lastEventStatus?.kind === 'blocked'
          ? 'bg-amber-500/10 border-amber-400/50'
          : enabled && telemetry.active
          ? 'bg-gradient-to-br from-slate-900/90 to-cyan-950/30 border-cyan-500/35'
          : 'bg-slate-900/75 border-slate-800'
      }`}
    >
      {/* Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <div
            className={`h-11 w-11 rounded-xl border flex items-center justify-center shrink-0 ${
              enabled && telemetry.active
                ? 'bg-cyan-500/20 border-cyan-400/40 text-cyan-200'
                : 'bg-slate-800 border-slate-700 text-slate-300'
            }`}
          >
            <Zap className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-bold text-white tracking-tight">
                Dual-Sync Cough Attribution
              </h3>
              <span className="px-2 py-0.5 rounded-full bg-indigo-500/15 border border-indigo-400/35 text-indigo-200 text-[10px] font-semibold">
                Audio + Chest Fusion
              </span>
              {enabled && telemetry.active && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[10px] font-semibold">
                  <Activity className="h-3 w-3 animate-pulse" />
                  {telemetry.sampleRateHz} Hz{telemetry.usedGyro ? ' · SCG+GCG' : ''}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
              Proves a cough came from <strong className="text-slate-200">you</strong> (not someone beside you, TV, or crowd noise) by requiring a <strong className="text-cyan-300">synchronized sternum vibration</strong> within ~1.2s of the audio cough trigger.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onToggleEnabled}
          className={`inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold transition cursor-pointer shrink-0 ${
            enabled
              ? 'bg-rose-500/20 border border-rose-400/40 text-rose-200 hover:bg-rose-500/30'
              : 'bg-gradient-to-r from-cyan-500 to-blue-600 text-white hover:brightness-110 shadow-md shadow-cyan-500/20'
          }`}
        >
          <Smartphone className="h-3.5 w-3.5" />
          {enabled ? 'Turn Off Chest Sync' : 'Enable Chest Sync'}
        </button>
      </div>

      {sensorError && (
        <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs leading-relaxed">
          {sensorError}
        </div>
      )}

      {/* Live Dual-Signal Fusion Graph (Cyan = Mic, Amber/Emerald = Chest Vibration) */}
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-between text-[11px] gap-2">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1.5 text-cyan-300 font-medium">
              <span className="h-2 w-2 rounded-full bg-cyan-400" />
              Mic Audio Energy
            </span>
            <span className="inline-flex items-center gap-1.5 text-amber-300 font-medium">
              <span className="h-2 w-2 rounded-full bg-amber-400" />
              Chest Vibration (g)
            </span>
          </div>
          {enabled && telemetry.active && (
            <span className="font-mono text-slate-400">
              Live: <strong className={telemetry.inImpulseFlash ? 'text-emerald-300' : 'text-slate-200'}>{telemetry.liveJoltG.toFixed(2)}g</strong> · Gate: {thresholdG.toFixed(2)}g
            </span>
          )}
        </div>
        <canvas
          ref={dualCanvasRef}
          width={760}
          height={110}
          className="w-full h-28 rounded-xl border border-slate-800 bg-[#070d19]"
        />
      </div>

      {/* Live Proof Verdict Banner */}
      {lastEventStatus && (
        <div
          className={`flex items-center gap-2 px-3.5 py-2 rounded-xl border text-xs font-semibold ${
            lastEventStatus.kind === 'verified'
              ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-200'
              : 'bg-amber-500/15 border-amber-500/35 text-amber-200'
          }`}
        >
          {lastEventStatus.kind === 'verified' ? (
            <CheckCircle2 className="h-4 w-4 shrink-0" />
          ) : (
            <VolumeX className="h-4 w-4 shrink-0" />
          )}
          <span>{lastEventStatus.text}</span>
        </div>
      )}

      {/* 3 Clean Counters */}
      <div className="grid grid-cols-3 gap-3">
        <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25">
          <p className="text-[10px] uppercase tracking-wider text-emerald-300/80 font-semibold">
            Verified Yours
          </p>
          <p className="text-2xl font-bold text-emerald-300 tabular-nums mt-0.5">
            {verifiedCount}
          </p>
          <p className="text-[10px] text-slate-400">Audio + Chest Sync</p>
        </div>
        <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/25">
          <p className="text-[10px] uppercase tracking-wider text-amber-300/80 font-semibold">
            Blocked Noise
          </p>
          <p className="text-2xl font-bold text-amber-300 tabular-nums mt-0.5">
            {blockedCount}
          </p>
          <p className="text-[10px] text-slate-400">No chest recoil</p>
        </div>
        <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800">
          <p className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
            Peak Jolt (1s)
          </p>
          <p className="text-2xl font-bold text-cyan-300 tabular-nums mt-0.5">
            {enabled ? telemetry.peakRecentJoltG.toFixed(2) : '--'}
            <span className="text-xs font-normal text-slate-500 ml-0.5">g</span>
          </p>
          <p className="text-[10px] text-slate-500">
            Floor {enabled ? telemetry.noiseFloorG.toFixed(2) : '--'}g
          </p>
        </div>
      </div>

      {/* Placement Presets & Calibration */}
      {enabled && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-slate-800/80">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-slate-400 mr-1">Placement:</span>
            {(
              [
                { id: 'sternum', label: 'Flat on Chest' },
                { id: 'pocket', label: 'Shirt Pocket' },
                { id: 'held', label: 'Hand-Held' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => applyPreset(opt.id)}
                className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold cursor-pointer transition ${
                  preset === opt.id
                    ? 'bg-cyan-500/20 border-cyan-500/40 text-cyan-200'
                    : 'bg-slate-800/70 border-slate-700 text-slate-400 hover:text-slate-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
            <button
              type="button"
              onClick={onCalibrate}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 border border-slate-700 text-emerald-300 text-[11px] font-semibold hover:bg-slate-700 cursor-pointer ml-1"
            >
              <Crosshair className="h-3 w-3" />
              Calibrate
            </button>
          </div>

          <label className="text-[11px] text-slate-400 sm:w-48">
            <span className="flex items-center justify-between mb-0.5">
              <span>Jolt Sensitivity</span>
              <span className="text-cyan-300 font-mono">{thresholdG.toFixed(2)}g</span>
            </span>
            <input
              type="range"
              min={0.04}
              max={0.22}
              step={0.01}
              value={thresholdG}
              onChange={(e) => onThresholdChange(Number(e.target.value))}
              className="w-full accent-cyan-400"
            />
          </label>
        </div>
      )}

      <div className="flex items-start gap-2 text-[11px] text-slate-500 leading-relaxed">
        <ShieldCheck className="h-3.5 w-3.5 text-emerald-400 shrink-0 mt-0.5" />
        <span>
          <strong>Noise-immune &amp; private (#4):</strong> TV, talking, traffic, and neighbor coughs never move your sternum — blocked locally on-device with zero audio recorded or uploaded.
        </span>
      </div>
    </div>
  );
}
