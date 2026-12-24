import { useState } from 'react';
import { CheckCircle2, ClipboardCheck, Pill } from 'lucide-react';
import type { CheckInEntry, TriggerTag } from '../types';

interface CheckInViewProps {
  checkIns: CheckInEntry[];
  onAddCheckIn: (entry: CheckInEntry) => void;
  onDeleteCheckIn: (checkInId: string) => void;
}

const TRIGGERS: TriggerTag[] = [
  'Air pollution',
  'Cold weather',
  'Dust or allergens',
  'Exercise',
  'Pollen',
  'Smoke',
];

const SCORE_LABELS = [
  { value: 1, label: 'All the time' },
  { value: 2, label: 'Often' },
  { value: 3, label: 'Sometimes' },
  { value: 4, label: 'Rarely' },
  { value: 5, label: 'None' },
];

export function CheckInView({ checkIns, onAddCheckIn, onDeleteCheckIn }: CheckInViewProps) {
  // Start empty: pre-filled answers would create fake medical data on an accidental save.
  const [frequencyScore, setFrequencyScore] = useState<number | null>(null);
  const [sleepDisruptionScore, setSleepDisruptionScore] = useState<number | null>(null);
  const [dailyTaskImpactScore, setDailyTaskImpactScore] = useState<number | null>(null);
  const [energyScore, setEnergyScore] = useState<number | null>(null);
  const [triggers, setTriggers] = useState<TriggerTag[]>([]);
  const [tookMedication, setTookMedication] = useState(false);
  const [notes, setNotes] = useState('');
  const [savedBanner, setSavedBanner] = useState(false);

  const toggleTrigger = (t: TriggerTag) => {
    setTriggers((prev) =>
      prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]
    );
  };

  const allAnswered =
    frequencyScore !== null &&
    sleepDisruptionScore !== null &&
    dailyTaskImpactScore !== null &&
    energyScore !== null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!allAnswered) return;
    onAddCheckIn({
      id: `ci-${Date.now()}`,
      timestamp: Date.now(),
      frequencyScore,
      sleepDisruptionScore,
      dailyTaskImpactScore,
      energyScore,
      triggers,
      tookMedication,
      notes: notes.trim(),
    });
    setNotes('');
    setFrequencyScore(null);
    setSleepDisruptionScore(null);
    setDailyTaskImpactScore(null);
    setEnergyScore(null);
    setTriggers([]);
    setTookMedication(false);
    setSavedBanner(true);
    window.setTimeout(() => setSavedBanner(false), 3000);
  };

  const sortedHistory = [...checkIns].sort((a, b) => b.timestamp - a.timestamp);

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-white tracking-tight">Weekly Cough Check-In</h2>
        <p className="text-sm text-slate-400 mt-0.5">
          Pair objective audio counts with patient-reported quality-of-life burden & triggers
        </p>
      </div>

      {savedBanner && (
        <div className="flex items-center gap-2 p-3.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-200 text-sm">
          <CheckCircle2 className="h-4 w-4" />
          Check-in saved locally — Flare Risk Score and Doctor Brief updated!
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <form
          onSubmit={handleSubmit}
          className="xl:col-span-2 p-6 rounded-2xl bg-slate-900/75 border border-slate-800 space-y-6"
        >
          <ScoreSelector
            title="1. In the past week, how often did you experience coughing bouts?"
            value={frequencyScore}
            onChange={setFrequencyScore}
          />
          <ScoreSelector
            title="2. Has your cough disturbed your sleep?"
            value={sleepDisruptionScore}
            onChange={setSleepDisruptionScore}
          />
          <ScoreSelector
            title="3. Has coughing interfered with work, study, or daily tasks?"
            value={dailyTaskImpactScore}
            onChange={setDailyTaskImpactScore}
          />
          <ScoreSelector
            title="4. How often did you feel energized? (5 = all the time)"
            value={energyScore}
            onChange={setEnergyScore}
            reverseLabels
          />

          {/* Triggers */}
          <div>
            <p className="text-sm font-medium text-white mb-2.5">
              5. Suspected triggers this week
            </p>
            <div className="flex flex-wrap gap-2">
              {TRIGGERS.map((t) => {
                const selected = triggers.includes(t);
                return (
                  <button
                    key={t}
                    type="button"
                    onClick={() => toggleTrigger(t)}
                    className={`px-3.5 py-2 rounded-xl text-xs font-medium border transition cursor-pointer ${
                      selected
                        ? 'bg-cyan-500/20 border-cyan-400/50 text-cyan-200'
                        : 'bg-slate-800/70 border-slate-700 text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    {t}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Medication */}
          <label className="flex items-center justify-between p-4 rounded-xl bg-slate-800/50 border border-slate-700/60 cursor-pointer">
            <span className="flex items-center gap-2.5 text-sm text-slate-200">
              <Pill className="h-4 w-4 text-cyan-400" />
              Took prescribed cough / inhaler medication this week
            </span>
            <input
              type="checkbox"
              checked={tookMedication}
              onChange={(e) => setTookMedication(e.target.checked)}
              className="h-4 w-4 accent-cyan-400 rounded"
            />
          </label>

          {/* Notes */}
          <div>
            <label className="block text-sm font-medium text-white mb-2">
              Notes for your doctor (optional)
            </label>
            <textarea
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g., Woke up twice after evening walk in heavy traffic..."
              className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
            />
          </div>

          <button
            type="submit"
            disabled={!allAnswered}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-6 py-3 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 text-white text-sm font-semibold shadow-lg shadow-cyan-500/20 hover:brightness-110 transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <ClipboardCheck className="h-4 w-4" />
            {allAnswered ? 'Save Check-In' : 'Answer all 4 questions to save'}
          </button>
        </form>

        {/* History */}
        <div className="p-5 rounded-2xl bg-slate-900/75 border border-slate-800 space-y-3 h-fit">
          <h3 className="text-sm font-semibold text-white">Recent Check-In History</h3>
          {sortedHistory.length === 0 ? (
            <p className="text-xs text-slate-500 py-4 text-center">No check-ins yet.</p>
          ) : (
            sortedHistory.map((ci) => (
              <div
                key={ci.id}
                className="p-3.5 rounded-xl bg-slate-800/50 border border-slate-700/60 space-y-2"
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-white">
                    {new Date(ci.timestamp).toLocaleDateString('en-US', {
                      month: 'short',
                      day: 'numeric',
                      year: 'numeric',
                    })}
                  </span>
                  <span className="flex items-center gap-2">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                        ci.tookMedication
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-slate-700/70 text-slate-400'
                      }`}
                    >
                      {ci.tookMedication ? 'Meds Logged' : 'No Meds'}
                    </span>
                    <button
                      type="button"
                      onClick={() => onDeleteCheckIn(ci.id)}
                      title="Delete this check-in"
                      className="text-[11px] px-2 py-1 rounded-lg bg-slate-900 border border-slate-600 text-slate-300 hover:text-rose-300 hover:border-rose-500/50 cursor-pointer"
                    >
                      Delete
                    </button>
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-1.5 text-[11px] text-slate-300">
                  <span>Bouts: {ci.frequencyScore}/5</span>
                  <span>Sleep: {ci.sleepDisruptionScore}/5</span>
                  <span>Tasks: {ci.dailyTaskImpactScore}/5</span>
                  <span>Energy: {ci.energyScore}/5</span>
                </div>
                {ci.triggers.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {ci.triggers.map((tr) => (
                      <span
                        key={tr}
                        className="text-[10px] px-2 py-0.5 rounded bg-cyan-500/10 text-cyan-300 border border-cyan-500/20"
                      >
                        {tr}
                      </span>
                    ))}
                  </div>
                )}
                {ci.notes && <p className="text-[11px] text-slate-400 italic">“{ci.notes}”</p>}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

function ScoreSelector({
  title,
  value,
  onChange,
  reverseLabels = false,
}: {
  title: string;
  value: number | null;
  onChange: (n: number) => void;
  reverseLabels?: boolean;
}) {
  return (
    <div>
      <p className="text-sm font-medium text-white mb-2.5">{title}</p>
      <div className="grid grid-cols-5 gap-2">
        {SCORE_LABELS.map((item) => {
          const active = value === item.value;
          const label = reverseLabels
            ? SCORE_LABELS[5 - item.value].label
            : item.label;
          return (
            <button
              key={item.value}
              type="button"
              onClick={() => onChange(item.value)}
              className={`py-2.5 px-1.5 rounded-xl border text-center transition cursor-pointer ${
                active
                  ? 'bg-cyan-500/20 border-cyan-400/60 text-cyan-200'
                  : 'bg-slate-800/60 border-slate-700 text-slate-400 hover:bg-slate-800 hover:text-slate-200'
              }`}
            >
              <span className="block text-sm font-bold">{item.value}</span>
              <span className="hidden sm:block text-[10px] mt-0.5 leading-tight">{label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
