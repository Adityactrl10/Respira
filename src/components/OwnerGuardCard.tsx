import { useState } from 'react';
import { Mic, Plus, ShieldCheck, SlidersHorizontal, Trash2, UserCheck, Users } from 'lucide-react';
import { mergeVoiceprints, recordCoughSampleSignature } from '../lib/coughFingerprint';
import type { NamedCoughProfile } from '../types';

interface OwnerGuardCardProps {
  profiles: NamedCoughProfile[];
  activeProfileId: string | null;
  strictnessPct: number;
  filteredCount: number;
  onSelectActive: (id: string | null) => void;
  onUpsertProfile: (profile: NamedCoughProfile) => void;
  onDeleteProfile: (id: string) => void;
  onStrictnessChange: (val: number) => void;
}

export function OwnerGuardCard({
  profiles,
  activeProfileId,
  strictnessPct,
  filteredCount,
  onSelectActive,
  onUpsertProfile,
  onDeleteProfile,
  onStrictnessChange,
}: OwnerGuardCardProps) {
  const [nameInput, setNameInput] = useState('');
  const [isRecording, setIsRecording] = useState(false);
  const [recLevel, setRecLevel] = useState(0);
  const [recMessage, setRecMessage] = useState<string | null>(null);
  const [showTune, setShowTune] = useState(false);

  const activeProfile = profiles.find((p) => p.id === activeProfileId) ?? null;

  const handleRecordNew = async () => {
    const cleanName = nameInput.trim();
    if (!cleanName) {
      setRecMessage('Type a person’s name first (e.g. Aditya).');
      return;
    }
    setRecMessage('Cough once or twice clearly (~25 cm from mic)…');
    setIsRecording(true);
    setRecLevel(0);

    try {
      const sig = await recordCoughSampleSignature(2500, (pct) => setRecLevel(pct));
      if (!sig) {
        setRecMessage('No clear cough heard — click Record and cough a little closer.');
        return;
      }

      const existing = profiles.find(
        (p) => p.name.toLowerCase() === cleanName.toLowerCase()
      );
      if (existing) {
        const updated: NamedCoughProfile = {
          ...existing,
          voiceprint: mergeVoiceprints(existing.voiceprint, sig),
        };
        onUpsertProfile(updated);
        onSelectActive(updated.id);
        setRecMessage(`Saved sample #${updated.voiceprint.samples} for ${updated.name}!`);
      } else {
        const created: NamedCoughProfile = {
          id: `person-${Date.now()}`,
          name: cleanName,
          voiceprint: {
            bands16: sig.bands16,
            meanCentroidHz: sig.centroidHz,
            meanSpreadHz: sig.spreadHz,
            meanZcr: sig.zcr,
            meanPeakRms: sig.peakRms,
            samples: 1,
            updatedAt: Date.now(),
          },
        };
        onUpsertProfile(created);
        onSelectActive(created.id);
        setNameInput('');
        setRecMessage(`Saved "${created.name}"! Tip: click "+ sample" on their chip to make it even more accurate.`);
      }
    } catch {
      setRecMessage('Microphone permission denied. Allow mic access and try again.');
    } finally {
      setIsRecording(false);
      setRecLevel(0);
    }
  };

  const handleAddSample = async (profile: NamedCoughProfile) => {
    setRecMessage(`Adding another sample for ${profile.name} — cough now…`);
    setIsRecording(true);
    setRecLevel(0);
    try {
      const sig = await recordCoughSampleSignature(2500, (pct) => setRecLevel(pct));
      if (!sig) {
        setRecMessage('No clear cough heard — try again slightly closer.');
        return;
      }
      const updated: NamedCoughProfile = {
        ...profile,
        voiceprint: mergeVoiceprints(profile.voiceprint, sig),
      };
      onUpsertProfile(updated);
      setRecMessage(`Updated ${updated.name} (${updated.voiceprint.samples} saved cough samples)!`);
    } catch {
      setRecMessage('Microphone permission denied.');
    } finally {
      setIsRecording(false);
      setRecLevel(0);
    }
  };

  return (
    <div
      className={`p-5 rounded-2xl border space-y-4 transition-colors ${
        activeProfile
          ? 'bg-emerald-500/5 border-emerald-500/35'
          : 'bg-slate-900/75 border-slate-800'
      }`}
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <div
            className={`h-10 w-10 rounded-xl border flex items-center justify-center shrink-0 ${
              activeProfile
                ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                : 'bg-slate-800 border-slate-700 text-slate-300'
            }`}
          >
            {activeProfile ? <UserCheck className="h-5 w-5" /> : <Users className="h-5 w-5" />}
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-bold text-white">
                Save a Person’s Cough &amp; Detect Only That
              </h3>
              {activeProfile && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[10px] font-semibold">
                  <ShieldCheck className="h-3 w-3" />
                  Only: {activeProfile.name}
                </span>
              )}
              {filteredCount > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-200 text-[10px] font-mono">
                  {filteredCount} other blocked
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              Record a 2.5s cough sample under a name — then pick that person to count <strong className="text-slate-200">only their coughs</strong> (0 raw audio stored).
            </p>
          </div>
        </div>

        {activeProfile && (
          <button
            type="button"
            onClick={() => setShowTune((v) => !v)}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-slate-800 border border-slate-700 text-slate-300 text-xs font-medium hover:text-white cursor-pointer self-start shrink-0"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            Tune ({strictnessPct}%)
          </button>
        )}
      </div>

      {/* Add / Save New Person Row */}
      <div className="flex flex-col sm:flex-row gap-2.5">
        <input
          type="text"
          value={nameInput}
          onChange={(e) => setNameInput(e.target.value)}
          disabled={isRecording}
          placeholder="Person's name (e.g. Aditya, Mom, Friend)"
          className="flex-1 rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400 disabled:opacity-60"
        />
        <button
          type="button"
          onClick={handleRecordNew}
          disabled={isRecording}
          className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 text-white text-xs font-semibold hover:brightness-110 transition cursor-pointer disabled:opacity-60 shrink-0"
        >
          <Mic className={`h-3.5 w-3.5 ${isRecording ? 'animate-pulse' : ''}`} />
          {isRecording ? 'Listening (2.5s)…' : 'Record & Save Cough'}
        </button>
      </div>

      {isRecording && (
        <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
          <div
            className="h-full rounded-full bg-gradient-to-r from-cyan-400 to-rose-400 transition-all duration-75"
            style={{ width: `${recLevel}%` }}
          />
        </div>
      )}

      {recMessage && (
        <p className="text-[11px] text-cyan-200 bg-cyan-500/10 border border-cyan-500/25 rounded-lg px-3 py-1.5">
          {recMessage}
        </p>
      )}

      {/* Saved People Selector Pills */}
      {profiles.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <span className="text-[11px] text-slate-400 mr-1">Detect:</span>
          <button
            type="button"
            onClick={() => onSelectActive(null)}
            className={`px-3 py-1.5 rounded-full border text-xs font-semibold cursor-pointer transition ${
              activeProfileId === null
                ? 'bg-slate-200 text-slate-950 border-white'
                : 'bg-slate-800/80 border-slate-700 text-slate-300 hover:bg-slate-700'
            }`}
          >
            Anyone
          </button>

          {profiles.map((p) => {
            const active = p.id === activeProfileId;
            return (
              <div
                key={p.id}
                className={`inline-flex items-center gap-1 rounded-full border pl-3 pr-1.5 py-1 text-xs font-semibold transition ${
                  active
                    ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200'
                    : 'bg-slate-800/80 border-slate-700 text-slate-200'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectActive(p.id)}
                  className="cursor-pointer hover:opacity-90"
                  title={`Detect ONLY ${p.name}'s coughs`}
                >
                  {p.name}
                  <span className="ml-1 text-[10px] font-mono opacity-75">
                    ({p.voiceprint.samples}×)
                  </span>
                </button>
                <button
                  type="button"
                  disabled={isRecording}
                  onClick={() => void handleAddSample(p)}
                  title={`Record another cough sample for ${p.name}`}
                  className="p-1 rounded-full hover:bg-cyan-500/25 text-cyan-300 cursor-pointer disabled:opacity-40"
                >
                  <Plus className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  disabled={isRecording}
                  onClick={() => onDeleteProfile(p.id)}
                  title={`Delete ${p.name}`}
                  className="p-1 rounded-full hover:bg-rose-500/25 text-slate-400 hover:text-rose-300 cursor-pointer disabled:opacity-40"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {showTune && activeProfile && (
        <div className="pt-2 border-t border-slate-800/80">
          <label className="block text-[11px] text-slate-400 max-w-xs">
            <span className="flex items-center justify-between mb-1">
              <span>Match Strictness</span>
              <span className="text-emerald-300 font-mono">{strictnessPct}%</span>
            </span>
            <input
              type="range"
              min={48}
              max={86}
              step={2}
              value={strictnessPct}
              onChange={(e) => onStrictnessChange(Number(e.target.value))}
              className="w-full accent-emerald-400"
            />
          </label>
        </div>
      )}
    </div>
  );
}
