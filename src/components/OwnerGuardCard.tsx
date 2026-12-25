import { ShieldCheck, Trash2, UserCheck, Users, X } from 'lucide-react';
import type { CoughVoiceprint } from '../types';

interface OwnerGuardCardProps {
  myProfile: CoughVoiceprint | null;
  otherProfile: CoughVoiceprint | null;
  enrollTarget: 'mine' | 'other' | null;
  enrollProgress: number;
  enrollNeeded: number;
  strictnessPct: number;
  proximityCutoffDb: number;
  filteredCount: number;
  espDualMicActive: boolean;
  onStartEnroll: (target: 'mine' | 'other') => void;
  onCancelEnroll: () => void;
  onClearProfiles: () => void;
  onStrictnessChange: (val: number) => void;
  onProximityChange: (val: number) => void;
}

export function OwnerGuardCard({
  myProfile,
  otherProfile,
  enrollTarget,
  enrollProgress,
  enrollNeeded,
  strictnessPct,
  proximityCutoffDb,
  filteredCount,
  espDualMicActive,
  onStartEnroll,
  onCancelEnroll,
  onClearProfiles,
  onStrictnessChange,
  onProximityChange,
}: OwnerGuardCardProps) {
  return (
    <div
      className={`p-5 rounded-2xl border space-y-4 transition-colors ${
        enrollTarget
          ? 'bg-cyan-500/10 border-cyan-400/50'
          : myProfile
          ? 'bg-emerald-500/5 border-emerald-500/30'
          : 'bg-slate-900/75 border-slate-800'
      }`}
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <div
            className={`h-10 w-10 rounded-xl border flex items-center justify-center shrink-0 ${
              myProfile
                ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                : 'bg-slate-800 border-slate-700 text-slate-300'
            }`}
          >
            <Users className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-bold text-white">
                Owner-Only Cough Filter (2-Person Guard)
              </h3>
              {myProfile && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[10px] font-semibold">
                  <ShieldCheck className="h-3 w-3" />
                  Enrolled ({myProfile.samples}×){otherProfile ? ` vs Other (${otherProfile.samples}×)` : ''}
                </span>
              )}
              {espDualMicActive && (
                <span className="px-2 py-0.5 rounded-full bg-indigo-500/15 border border-indigo-400/35 text-indigo-200 text-[10px] font-semibold">
                  Dual-Mic Active
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              Blocks another person coughing beside you using a tiny 16-band{' '}
              <strong className="text-slate-200">cough voiceprint</strong> +{' '}
              <strong className="text-slate-200">distance energy gate</strong>
              {espDualMicActive ? ' + live ESP32 collar vs. room-mic check' : ''}. Zero audio stored.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {filteredCount > 0 && (
            <span className="px-2.5 py-1 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-200 text-[11px] font-mono">
              {filteredCount} blocked
            </span>
          )}
          {enrollTarget ? (
            <button
              type="button"
              onClick={onCancelEnroll}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-slate-800 border border-slate-700 text-slate-200 text-xs font-semibold hover:bg-slate-700 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
              Cancel ({enrollProgress}/{enrollNeeded})
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => onStartEnroll('mine')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-cyan-500/20 border border-cyan-500/35 text-cyan-200 text-xs font-semibold hover:bg-cyan-500/30 cursor-pointer transition"
              >
                <UserCheck className="h-3.5 w-3.5" />
                {myProfile ? 'Re-enroll Me' : 'Enroll My Cough (3×)'}
              </button>
              <button
                type="button"
                onClick={() => onStartEnroll('other')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 border border-slate-700 text-slate-200 text-xs font-semibold hover:bg-slate-700 cursor-pointer transition"
              >
                <Users className="h-3.5 w-3.5" />
                {otherProfile ? 'Re-enroll Other' : 'Reject Partner (2×)'}
              </button>
              {(myProfile || otherProfile) && (
                <button
                  type="button"
                  onClick={onClearProfiles}
                  title="Clear enrolled cough voiceprints"
                  className="p-1.5 rounded-xl bg-slate-800 border border-slate-700 text-slate-400 hover:text-rose-400 cursor-pointer transition"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {enrollTarget && (
        <div className="p-3 rounded-xl bg-slate-950/70 border border-cyan-500/30 text-xs text-cyan-100 flex items-center justify-between gap-3">
          <span>
            {enrollTarget === 'mine'
              ? `Start the microphone & cough naturally ${enrollNeeded} times (~25 cm away) to build YOUR voiceprint.`
              : `Have the person sitting beside you cough ${enrollNeeded} times from their seat to activate contrastive rejection!`}
          </span>
          <span className="font-mono text-cyan-300 font-bold shrink-0">
            {enrollProgress} / {enrollNeeded}
          </span>
        </div>
      )}

      {myProfile && !enrollTarget && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
          <label className="text-[11px] text-slate-400">
            <span className="flex items-center justify-between mb-1">
              <span>Voiceprint Match Strictness</span>
              <span className="text-emerald-300 font-mono">{strictnessPct}%</span>
            </span>
            <input
              type="range"
              min={50}
              max={85}
              step={2}
              value={strictnessPct}
              onChange={(e) => onStrictnessChange(Number(e.target.value))}
              className="w-full accent-emerald-400"
            />
          </label>
          <label className="text-[11px] text-slate-400">
            <span className="flex items-center justify-between mb-1">
              <span>Distance Cutoff (reject softer coughs)</span>
              <span className="text-emerald-300 font-mono">{proximityCutoffDb} dB</span>
            </span>
            <input
              type="range"
              min={-14}
              max={-2}
              step={1}
              value={proximityCutoffDb}
              onChange={(e) => onProximityChange(Number(e.target.value))}
              className="w-full accent-emerald-400"
            />
          </label>
        </div>
      )}
    </div>
  );
}
