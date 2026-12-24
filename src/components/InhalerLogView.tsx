import { useState } from 'react';
import { AlertTriangle, CheckCircle2, Pill, Trash2, Wind } from 'lucide-react';
import { detectRescueOveruse } from '../lib/analytics';
import type { InhalerLog, MedicationDoseType } from '../types';

interface InhalerLogViewProps {
  inhalerLogs: InhalerLog[];
  onAddLog: (log: InhalerLog) => void;
  onRemoveLog: (id: string) => void;
}

const DOSE_TYPE_META: Record<MedicationDoseType, { label: string; color: string; badge: string }> = {
  rescue: {
    label: 'Rescue (SABA)',
    color: 'bg-rose-500/20 border-rose-400/50 text-rose-200',
    badge: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  },
  controller: {
    label: 'Controller (ICS/LABA)',
    color: 'bg-cyan-500/20 border-cyan-400/50 text-cyan-200',
    badge: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
  },
};

export function InhalerLogView({ inhalerLogs, onAddLog, onRemoveLog }: InhalerLogViewProps) {
  const [doseType, setDoseType] = useState<MedicationDoseType>('rescue');
  const [puffs, setPuffs] = useState(2);
  const [notes, setNotes] = useState('');
  const [saved, setSaved] = useState(false);

  const { overused, rescueCount } = detectRescueOveruse(inhalerLogs);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onAddLog({
      id: `inh-${Date.now()}`,
      timestamp: Date.now(),
      doseType,
      puffs,
      notes: notes.trim(),
    });
    setNotes('');
    setSaved(true);
    window.setTimeout(() => setSaved(false), 2500);
  };

  const sorted = [...inhalerLogs].sort((a, b) => b.timestamp - a.timestamp);

  const formatRelative = (ts: number) => {
    const diffMin = Math.round((Date.now() - ts) / 60_000);
    if (diffMin < 1) return 'Just now';
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffH = Math.round(diffMin / 60);
    if (diffH < 24) return `${diffH}h ago`;
    return new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-white tracking-tight">Inhaler & Medication Log</h2>
        <p className="text-sm text-slate-400 mt-0.5">
          Track rescue and controller doses. Using rescue more than twice a week is a clinical overuse signal.
        </p>
      </div>

      {/* Rescue overuse alert */}
      {overused && (
        <div className="flex items-start gap-3 p-4 rounded-2xl bg-rose-500/10 border border-rose-500/30">
          <AlertTriangle className="h-5 w-5 text-rose-400 mt-0.5 shrink-0" />
          <div>
            <p className="text-sm font-semibold text-white">
              Rescue inhaler used {rescueCount}× this week
            </p>
            <p className="text-xs text-slate-300 mt-0.5">
              More than 2 rescue doses per week suggests uncontrolled symptoms. This has been added to your Flare Risk Score and Doctor Brief.
            </p>
            <p className="text-xs text-slate-400 mt-1 italic">
              Discuss stepping up your controller medication with your clinician.
            </p>
          </div>
        </div>
      )}

      {saved && (
        <div className="flex items-center gap-2 p-3.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-200 text-sm">
          <CheckCircle2 className="h-4 w-4" />
          Dose logged — Flare Risk Score updated.
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        {/* Log Form */}
        <form
          onSubmit={handleSubmit}
          className="xl:col-span-2 p-6 rounded-2xl bg-slate-900/75 border border-slate-800 space-y-5"
        >
          {/* Dose Type */}
          <div>
            <p className="text-sm font-medium text-white mb-3">Medication Type</p>
            <div className="grid grid-cols-2 gap-3">
              {(Object.entries(DOSE_TYPE_META) as [MedicationDoseType, typeof DOSE_TYPE_META[MedicationDoseType]][]).map(
                ([type, meta]) => (
                  <button
                    key={type}
                    type="button"
                    onClick={() => setDoseType(type)}
                    className={`flex items-center gap-2.5 px-4 py-3 rounded-xl border text-sm font-medium transition cursor-pointer ${
                      doseType === type ? meta.color : 'bg-slate-800/60 border-slate-700 text-slate-400 hover:bg-slate-800'
                    }`}
                  >
                    {type === 'rescue' ? (
                      <Wind className="h-4 w-4 shrink-0" />
                    ) : (
                      <Pill className="h-4 w-4 shrink-0" />
                    )}
                    {meta.label}
                  </button>
                )
              )}
            </div>
          </div>

          {/* Puffs */}
          <div>
            <p className="text-sm font-medium text-white mb-3">
              Number of Puffs: <span className="text-cyan-300 font-bold">{puffs}</span>
            </p>
            <input
              type="range"
              min={1}
              max={8}
              step={1}
              value={puffs}
              onChange={(e) => setPuffs(Number(e.target.value))}
              className="w-full accent-cyan-400"
            />
            <div className="flex justify-between text-[11px] text-slate-500 mt-1">
              {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                <span key={n}>{n}</span>
              ))}
            </div>
          </div>

          {/* Notes */}
          <div>
            <label className="block text-sm font-medium text-white mb-2">Notes (optional)</label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Used after exercise-induced coughing bout..."
              className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
            />
          </div>

          <button
            type="submit"
            className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 text-white text-sm font-semibold shadow-lg shadow-cyan-500/20 hover:brightness-110 transition cursor-pointer"
          >
            <Pill className="h-4 w-4" />
            Log Dose
          </button>
        </form>

        {/* Summary + History */}
        <div className="space-y-4">
          {/* This-week summary */}
          <div className="p-5 rounded-2xl bg-slate-900/75 border border-slate-800 space-y-3">
            <h3 className="text-sm font-semibold text-white">This Week</h3>
            <div className="grid grid-cols-2 gap-3">
              <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-center">
                <p className="text-2xl font-bold text-rose-300 tabular-nums">{rescueCount}</p>
                <p className="text-[11px] text-slate-400 mt-0.5">rescue doses</p>
                {overused && (
                  <span className="inline-block mt-1 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300">
                    Overuse
                  </span>
                )}
              </div>
              <div className="p-3 rounded-xl bg-cyan-500/10 border border-cyan-500/20 text-center">
                <p className="text-2xl font-bold text-cyan-300 tabular-nums">
                  {inhalerLogs.filter((l) => {
                    const weekStart = Date.now() - 7 * 86_400_000;
                    return l.timestamp >= weekStart && l.doseType === 'controller';
                  }).length}
                </p>
                <p className="text-[11px] text-slate-400 mt-0.5">controller doses</p>
              </div>
            </div>
          </div>

          {/* Log history */}
          <div className="p-5 rounded-2xl bg-slate-900/75 border border-slate-800 space-y-2 max-h-96 overflow-y-auto">
            <h3 className="text-sm font-semibold text-white">Dose History</h3>
            {sorted.length === 0 ? (
              <p className="text-xs text-slate-500 py-4 text-center">No doses logged yet.</p>
            ) : (
              sorted.map((log) => (
                <div
                  key={log.id}
                  className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl bg-slate-800/50 border border-slate-700/60"
                >
                  <div className="flex items-center gap-2.5">
                    <span
                      className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${DOSE_TYPE_META[log.doseType].badge}`}
                    >
                      {log.doseType === 'rescue' ? 'Rescue' : 'Controller'}
                    </span>
                    <div>
                      <p className="text-xs font-medium text-slate-200">
                        {log.puffs} puff{log.puffs !== 1 ? 's' : ''}
                      </p>
                      <p className="text-[10px] text-slate-500">{formatRelative(log.timestamp)}</p>
                      {log.notes && (
                        <p className="text-[10px] text-slate-400 italic mt-0.5">"{log.notes}"</p>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onRemoveLog(log.id)}
                    className="text-slate-600 hover:text-rose-400 cursor-pointer transition shrink-0"
                    title="Delete this entry"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
