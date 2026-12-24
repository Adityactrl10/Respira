import { useState } from 'react';
import { CheckCircle2, Moon, Settings2, User } from 'lucide-react';
import type { PatientProfile } from '../types';

interface ProfileSettingsViewProps {
  profile: PatientProfile;
  onSave: (profile: PatientProfile) => void;
}

const CONDITIONS = [
  'Respiratory Monitoring',
  'Asthma',
  'COPD',
  'Chronic Cough',
  'Post-COVID Cough',
  'Bronchiectasis',
  'Other',
];

export function ProfileSettingsView({ profile, onSave }: ProfileSettingsViewProps) {
  const [name, setName] = useState(profile.name);
  const [age, setAge] = useState(String(profile.age));
  const [condition, setCondition] = useState(profile.condition);
  const [sleepStart, setSleepStart] = useState(String(profile.sleepStartHour));
  const [sleepEnd, setSleepEnd] = useState(String(profile.sleepEndHour));
  const [personalBestPef, setPersonalBestPef] = useState(String(profile.personalBestPefLpm ?? 450));
  const [emergencyContact, setEmergencyContact] = useState(profile.emergencyContact ?? '');
  const [saved, setSaved] = useState(false);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSave({
      ...profile,
      name: name.trim() || profile.name,
      age: Math.max(1, Math.min(120, Number(age) || profile.age)),
      condition,
      sleepStartHour: Math.max(0, Math.min(23, Number(sleepStart) || profile.sleepStartHour)),
      sleepEndHour: Math.max(0, Math.min(23, Number(sleepEnd) || profile.sleepEndHour)),
      personalBestPefLpm: Math.max(100, Math.min(900, Number(personalBestPef) || 450)),
      emergencyContact: emergencyContact.trim(),
    });
    setSaved(true);
    window.setTimeout(() => setSaved(false), 3000);
  };

  return (
    <div className="space-y-6 max-w-2xl">
      <div>
        <h2 className="text-2xl font-bold text-white tracking-tight">Profile & Settings</h2>
        <p className="text-sm text-slate-400 mt-0.5">
          Personalise your name, condition, and sleep window so the flare risk score and reports use accurate baselines.
        </p>
      </div>

      {saved && (
        <div className="flex items-center gap-2 p-3.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-200 text-sm">
          <CheckCircle2 className="h-4 w-4" />
          Profile saved — all analytics and reports updated.
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-5 p-6 rounded-2xl bg-slate-900/75 border border-slate-800">
        {/* Identity */}
        <div>
          <h3 className="flex items-center gap-2 text-sm font-semibold text-white mb-4">
            <User className="h-4 w-4 text-cyan-400" />
            Patient Identity
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">Full Name</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Bitwizards"
                className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">Age</label>
              <input
                type="number"
                min={1}
                max={120}
                value={age}
                onChange={(e) => setAge(e.target.value)}
                className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2.5 text-sm text-slate-100 focus:outline-none focus:border-cyan-400"
              />
            </div>
          </div>
        </div>

        {/* Condition */}
        <div>
          <h3 className="flex items-center gap-2 text-sm font-semibold text-white mb-3">
            <Settings2 className="h-4 w-4 text-cyan-400" />
            Primary Respiratory Condition
          </h3>
          <div className="flex flex-wrap gap-2">
            {CONDITIONS.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setCondition(c)}
                className={`px-3.5 py-2 rounded-xl text-xs font-medium border transition cursor-pointer ${
                  condition === c
                    ? 'bg-cyan-500/20 border-cyan-400/50 text-cyan-200'
                    : 'bg-slate-800/70 border-slate-700 text-slate-300 hover:bg-slate-800'
                }`}
              >
                {c}
              </button>
            ))}
          </div>
        </div>

        {/* Sleep Window */}
        <div>
          <h3 className="flex items-center gap-2 text-sm font-semibold text-white mb-1">
            <Moon className="h-4 w-4 text-indigo-400" />
            Sleep Window
          </h3>
          <p className="text-xs text-slate-400 mb-4">
            Used to split daytime vs. nighttime coughs and compute the nocturnal share metric.
          </p>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Sleep Start (24h, e.g. 22 = 10 PM)
              </label>
              <input
                type="number"
                min={0}
                max={23}
                value={sleepStart}
                onChange={(e) => setSleepStart(e.target.value)}
                className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2.5 text-sm text-slate-100 focus:outline-none focus:border-cyan-400"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Wake Hour (24h, e.g. 7 = 7 AM)
              </label>
              <input
                type="number"
                min={0}
                max={23}
                value={sleepEnd}
                onChange={(e) => setSleepEnd(e.target.value)}
                className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2.5 text-sm text-slate-100 focus:outline-none focus:border-cyan-400"
              />
            </div>
          </div>
        </div>

        {/* Action Plan Baselines */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-slate-800">
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Personal Best Peak Flow (L/min)
            </label>
            <input
              type="number"
              min={100}
              max={900}
              value={personalBestPef}
              onChange={(e) => setPersonalBestPef(e.target.value)}
              className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2.5 text-sm text-slate-100 focus:outline-none focus:border-cyan-400"
            />
            <p className="text-[10px] text-slate-500 mt-1">
              Sets Green (≥80%), Yellow (50–79%), and Red (&lt;50%) zones.
            </p>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Emergency Contact Phone (optional)
            </label>
            <input
              type="tel"
              value={emergencyContact}
              onChange={(e) => setEmergencyContact(e.target.value)}
              placeholder="e.g. +91 98765 43210"
              className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
            />
            <p className="text-[10px] text-slate-500 mt-1">
              Enables 1-tap call from your Action Plan in Yellow/Red zone.
            </p>
          </div>
        </div>

        <button
          type="submit"
          className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 text-white text-sm font-semibold shadow-lg shadow-cyan-500/20 hover:brightness-110 transition cursor-pointer"
        >
          <CheckCircle2 className="h-4 w-4" />
          Save Profile
        </button>
      </form>

      {/* Privacy note */}
      <div className="p-4 rounded-2xl bg-slate-900/50 border border-slate-800 text-xs text-slate-400 leading-relaxed">
        <strong className="text-slate-200">Privacy:</strong> All profile data is stored exclusively in your browser's
        localStorage. Nothing is sent to any server. Clearing your browser data or using the Clear Data button on the
        Summary screen will permanently erase it.
      </div>
    </div>
  );
}
