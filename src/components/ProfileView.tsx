import { useState } from 'react';
import { CheckCircle2, UserRound } from 'lucide-react';
import type { PatientProfile } from '../types';

interface ProfileViewProps {
  profile: PatientProfile;
  onSaveProfile: (profile: PatientProfile) => void;
}

export function ProfileView({ profile, onSaveProfile }: ProfileViewProps) {
  const [name, setName] = useState(profile.name);
  const [age, setAge] = useState(profile.age > 0 ? String(profile.age) : '');
  const [condition, setCondition] = useState(profile.condition);
  const [sleepStartHour, setSleepStartHour] = useState(profile.sleepStartHour);
  const [sleepEndHour, setSleepEndHour] = useState(profile.sleepEndHour);
  const [city, setCity] = useState(profile.city);
  const [saved, setSaved] = useState(false);

  const hourOptions = Array.from({ length: 24 }, (_, h) => h);
  const pad = (h: number) => String(h).padStart(2, '0');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const parsedAge = Number.parseInt(age, 10);
    onSaveProfile({
      name: name.trim(),
      age: Number.isFinite(parsedAge) && parsedAge > 0 ? parsedAge : 0,
      condition: condition.trim(),
      sleepStartHour,
      sleepEndHour,
      city: city.trim(),
    });
    setSaved(true);
    window.setTimeout(() => setSaved(false), 3000);
  };

  const inputClass =
    'w-full rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400';
  const labelClass = 'block text-sm font-medium text-white mb-2';

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-white tracking-tight">Your Profile</h2>
        <p className="text-sm text-slate-400 mt-0.5">
          Used in the greeting and the Doctor Brief. Saved only on this device.
        </p>
      </div>

      {saved && (
        <div className="flex items-center gap-2 p-3.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-200 text-sm">
          <CheckCircle2 className="h-4 w-4" />
          Profile saved on this device.
        </div>
      )}

      <form
        onSubmit={handleSubmit}
        className="max-w-2xl p-6 rounded-2xl bg-slate-900/75 border border-slate-800 space-y-5"
      >
        <div>
          <label htmlFor="profile-name" className={labelClass}>Name</label>
          <input
            id="profile-name"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Your name"
            autoComplete="name"
            className={inputClass}
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="profile-age" className={labelClass}>Age</label>
            <input
              id="profile-age"
              type="number"
              min={1}
              max={120}
              value={age}
              onChange={(e) => setAge(e.target.value)}
              placeholder="e.g. 28"
              className={inputClass}
            />
          </div>
          <div>
            <label htmlFor="profile-city" className={labelClass}>City (for air quality)</label>
            <input
              id="profile-city"
              type="text"
              value={city}
              onChange={(e) => setCity(e.target.value)}
              placeholder="e.g. Bhopal"
              autoComplete="address-level2"
              className={inputClass}
            />
          </div>
        </div>

        <div>
          <label htmlFor="profile-condition" className={labelClass}>Condition / focus</label>
          <input
            id="profile-condition"
            type="text"
            value={condition}
            onChange={(e) => setCondition(e.target.value)}
            placeholder="e.g. Asthma, chronic cough"
            className={inputClass}
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="profile-sleep-start" className={labelClass}>Sleep starts at</label>
            <select
              id="profile-sleep-start"
              value={sleepStartHour}
              onChange={(e) => setSleepStartHour(Number(e.target.value))}
              className={inputClass}
            >
              {hourOptions.map((h) => (
                <option key={h} value={h}>{pad(h)}:00</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="profile-sleep-end" className={labelClass}>Sleep ends at</label>
            <select
              id="profile-sleep-end"
              value={sleepEndHour}
              onChange={(e) => setSleepEndHour(Number(e.target.value))}
              className={inputClass}
            >
              {hourOptions.map((h) => (
                <option key={h} value={h}>{pad(h)}:00</option>
              ))}
            </select>
          </div>
        </div>

        <button
          type="submit"
          className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-6 py-3 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 text-white text-sm font-semibold shadow-lg shadow-cyan-500/20 hover:brightness-110 transition cursor-pointer"
        >
          <UserRound className="h-4 w-4" />
          Save Profile
        </button>
      </form>
    </div>
  );
}
