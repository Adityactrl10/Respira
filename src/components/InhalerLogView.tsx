import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Flame,
  Gauge,
  Pill,
  Play,
  Square,
  Trash2,
  Wind,
} from 'lucide-react';
import {
  detectRescueOveruse,
  getControllerStreakDays,
  getWeeklyDoseCounts,
} from '../lib/analytics';
import type { InhalerLog, MedicationDoseType, PeakFlowReading } from '../types';

interface InhalerLogViewProps {
  inhalerLogs: InhalerLog[];
  peakFlows: PeakFlowReading[];
  personalBestPefLpm: number;
  onAddLog: (log: InhalerLog) => void;
  onRemoveLog: (id: string) => void;
  onAddPeakFlow: (reading: PeakFlowReading) => void;
  onRemovePeakFlow: (id: string) => void;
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

const TECHNIQUE_STEPS = [
  { label: 'Shake inhaler firmly', seconds: 5, detail: 'Hold upright and shake 4–5 times.' },
  { label: 'Exhale gently & fully', seconds: 4, detail: 'Breathe out away from the mouthpiece.' },
  { label: 'Press & inhale slowly', seconds: 4, detail: 'Seal lips and take one slow, deep breath.' },
  { label: 'Hold your breath', seconds: 10, detail: 'Keep medicine deep in your airways.' },
  { label: 'Rest before puff #2', seconds: 60, detail: 'Wait 1 minute if a second puff is prescribed.' },
];

export function InhalerLogView({
  inhalerLogs,
  peakFlows,
  personalBestPefLpm,
  onAddLog,
  onRemoveLog,
  onAddPeakFlow,
  onRemovePeakFlow,
}: InhalerLogViewProps) {
  const [doseType, setDoseType] = useState<MedicationDoseType>('rescue');
  const [puffs, setPuffs] = useState(2);
  const [notes, setNotes] = useState('');
  const [saved, setSaved] = useState(false);

  // Peak flow logger
  const [pefValue, setPefValue] = useState('');
  const [pefNote, setPefNote] = useState('');

  // Guided inhaler technique coach
  const [coachActive, setCoachActive] = useState(false);
  const [coachStepIdx, setCoachStepIdx] = useState(0);
  const [coachRemaining, setCoachRemaining] = useState(TECHNIQUE_STEPS[0].seconds);
  const coachTimerRef = useRef<number | null>(null);

  const { overused, rescueCount } = detectRescueOveruse(inhalerLogs);
  const { controllerCount } = getWeeklyDoseCounts(inhalerLogs);
  const streakDays = getControllerStreakDays(inhalerLogs);

  useEffect(() => {
    if (!coachActive) {
      if (coachTimerRef.current !== null) {
        window.clearInterval(coachTimerRef.current);
        coachTimerRef.current = null;
      }
      return;
    }

    coachTimerRef.current = window.setInterval(() => {
      setCoachRemaining((prev) => {
        if (prev > 1) return prev - 1;
        setCoachStepIdx((idx) => {
          const nextIdx = idx + 1;
          if (nextIdx >= TECHNIQUE_STEPS.length) {
            setCoachActive(false);
            return 0;
          }
          setCoachRemaining(TECHNIQUE_STEPS[nextIdx].seconds);
          return nextIdx;
        });
        return 0;
      });
    }, 1000);

    return () => {
      if (coachTimerRef.current !== null) {
        window.clearInterval(coachTimerRef.current);
        coachTimerRef.current = null;
      }
    };
  }, [coachActive]);

  const toggleCoach = () => {
    if (coachActive) {
      setCoachActive(false);
      setCoachStepIdx(0);
      setCoachRemaining(TECHNIQUE_STEPS[0].seconds);
    } else {
      setCoachStepIdx(0);
      setCoachRemaining(TECHNIQUE_STEPS[0].seconds);
      setCoachActive(true);
    }
  };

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

  const handleAddPef = (e: React.FormEvent) => {
    e.preventDefault();
    const num = Math.round(Number(pefValue));
    if (!num || num < 60 || num > 900) return;
    onAddPeakFlow({
      id: `pef-${Date.now()}`,
      timestamp: Date.now(),
      valueLpm: num,
      notes: pefNote.trim(),
    });
    setPefValue('');
    setPefNote('');
  };

  const sorted = [...inhalerLogs].sort((a, b) => b.timestamp - a.timestamp);
  const sortedPef = [...peakFlows].sort((a, b) => b.timestamp - a.timestamp);

  const formatRelative = (ts: number) => {
    const diffMin = Math.round((Date.now() - ts) / 60_000);
    if (diffMin < 1) return 'Just now';
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffH = Math.round(diffMin / 60);
    if (diffH < 24) return `${diffH}h ago`;
    return new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  };

  const currentStep = TECHNIQUE_STEPS[coachStepIdx];
  const pefZone = (value: number) => {
    const pct = Math.round((value / Math.max(1, personalBestPefLpm)) * 100);
    if (pct >= 80) return { pct, label: 'Green', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' };
    if (pct >= 50) return { pct, label: 'Yellow', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30' };
    return { pct, label: 'Red', cls: 'bg-rose-500/15 text-rose-300 border-rose-500/30' };
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-white tracking-tight">
            Inhaler, Technique &amp; Peak Flow
          </h2>
          <p className="text-sm text-slate-400 mt-0.5">
            Track rescue/controller doses, follow guided spacer timing, and log Peak Flow (PEF) zones.
          </p>
        </div>
        {streakDays > 0 && (
          <span className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-amber-500/15 border border-amber-400/35 text-amber-200 text-xs font-semibold self-start">
            <Flame className="h-3.5 w-3.5" />
            {streakDays}-day controller streak
          </span>
        )}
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
              More than 2 rescue doses per week suggests uncontrolled symptoms. Added to your Action Plan, Flare Risk Score, and Doctor Brief.
            </p>
          </div>
        </div>
      )}

      {saved && (
        <div className="flex items-center gap-2 p-3.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-200 text-sm">
          <CheckCircle2 className="h-4 w-4" />
          Dose logged — Action Plan &amp; Flare Risk Score updated.
        </div>
      )}

      {/* Guided Inhaler Technique Coach */}
      <div className="p-5 rounded-2xl bg-gradient-to-r from-cyan-500/10 to-indigo-500/10 border border-cyan-500/25 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-white">Guided Inhaler Technique Coach</h3>
            <p className="text-xs text-slate-300 mt-0.5">
              {coachActive
                ? `Step ${coachStepIdx + 1}/${TECHNIQUE_STEPS.length}: ${currentStep.label} — ${currentStep.detail}`
                : 'Most patients miss up to 50% of medication due to rushing puffs. Follow the timed 5-step guide.'}
            </p>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            {coachActive && (
              <span className="text-2xl font-bold font-mono text-cyan-300 tabular-nums">
                {coachRemaining}s
              </span>
            )}
            <button
              type="button"
              onClick={toggleCoach}
              className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer transition ${
                coachActive
                  ? 'bg-rose-500/20 border border-rose-400/40 text-rose-200 hover:bg-rose-500/30'
                  : 'bg-cyan-500/20 border border-cyan-400/40 text-cyan-200 hover:bg-cyan-500/30'
              }`}
            >
              {coachActive ? <Square className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              {coachActive ? 'Stop Coach' : 'Start Guide'}
            </button>
          </div>
        </div>
        <div className="grid grid-cols-5 gap-1.5">
          {TECHNIQUE_STEPS.map((st, idx) => (
            <div
              key={st.label}
              className={`h-1.5 rounded-full transition-colors ${
                coachActive && idx < coachStepIdx
                  ? 'bg-emerald-400'
                  : coachActive && idx === coachStepIdx
                  ? 'bg-cyan-400 animate-pulse'
                  : 'bg-slate-800'
              }`}
              title={`${st.label} (${st.seconds}s)`}
            />
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        {/* Dose Form + Peak Flow Form */}
        <div className="xl:col-span-2 space-y-6">
          <form
            onSubmit={handleSubmit}
            className="p-6 rounded-2xl bg-slate-900/75 border border-slate-800 space-y-5"
          >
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

          {/* Peak Expiratory Flow (PEF) Logger */}
          <form
            onSubmit={handleAddPef}
            className="p-6 rounded-2xl bg-slate-900/75 border border-slate-800 space-y-4"
          >
            <div className="flex items-center justify-between flex-wrap gap-2">
              <h3 className="flex items-center gap-2 text-sm font-semibold text-white">
                <Gauge className="h-4 w-4 text-cyan-400" />
                Peak Flow (PEF) Reading
              </h3>
              <span className="text-[11px] text-slate-400 font-mono">
                Personal Best: {personalBestPefLpm} L/min (editable in Profile)
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <input
                type="number"
                min={60}
                max={900}
                value={pefValue}
                onChange={(e) => setPefValue(e.target.value)}
                placeholder="e.g. 420 L/min"
                className="rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
              />
              <input
                type="text"
                value={pefNote}
                onChange={(e) => setPefNote(e.target.value)}
                placeholder="Optional note (e.g. morning)"
                className="rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
              />
              <button
                type="submit"
                className="px-4 py-2.5 rounded-xl bg-slate-800 border border-slate-700 text-cyan-300 text-sm font-semibold hover:bg-slate-700 transition cursor-pointer"
              >
                Save Peak Flow
              </button>
            </div>
            {sortedPef.length > 0 && (
              <div className="space-y-1.5 pt-2">
                {sortedPef.slice(0, 4).map((p) => {
                  const z = pefZone(p.valueLpm);
                  return (
                    <div
                      key={p.id}
                      className="flex items-center justify-between text-xs px-3 py-2 rounded-lg bg-slate-800/50 border border-slate-800"
                    >
                      <div className="flex items-center gap-2.5">
                        <span className={`px-2 py-0.5 rounded-full border text-[10px] font-semibold ${z.cls}`}>
                          {z.label} · {z.pct}%
                        </span>
                        <span className="font-semibold text-white">{p.valueLpm} L/min</span>
                        <span className="text-slate-500">{formatRelative(p.timestamp)}</span>
                        {p.notes && <span className="text-slate-400 italic">“{p.notes}”</span>}
                      </div>
                      <button
                        type="button"
                        onClick={() => onRemovePeakFlow(p.id)}
                        className="text-slate-600 hover:text-rose-400 cursor-pointer"
                        title="Delete peak flow entry"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </form>
        </div>

        {/* Summary + History */}
        <div className="space-y-4">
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
                <p className="text-2xl font-bold text-cyan-300 tabular-nums">{controllerCount}</p>
                <p className="text-[11px] text-slate-400 mt-0.5">controller doses</p>
              </div>
            </div>
          </div>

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
                        <p className="text-[10px] text-slate-400 italic mt-0.5">“{log.notes}”</p>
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
