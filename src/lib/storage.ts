import type { CheckInEntry, CoughEvent, DailyAirQuality, PatientProfile, VitalsReading } from '../types';
import { DEFAULT_PROFILE, isLegacyFakeProfile } from './seedData';

const STORAGE_KEYS = {
  events: 'respira.v3.events',
  checkIns: 'respira.v3.checkIns',
  airQuality: 'respira.v3.airQuality',
  vitals: 'respira.v3.vitals',
  profile: 'respira.v3.profile',
} as const;

export interface RespiraState {
  events: CoughEvent[];
  checkIns: CheckInEntry[];
  airQuality: DailyAirQuality[];
  vitals: VitalsReading[];
  profile: PatientProfile;
}

function safeParse<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function loadState(): RespiraState {
  try {
    for (const v of ['v1', 'v2']) {
      localStorage.removeItem(`respira.${v}.events`);
      localStorage.removeItem(`respira.${v}.checkIns`);
      localStorage.removeItem(`respira.${v}.airQuality`);
      localStorage.removeItem(`respira.${v}.profile`);
    }
  } catch {
    // Ignore storage access errors
  }

  const savedEvents = safeParse<CoughEvent[]>(localStorage.getItem(STORAGE_KEYS.events));
  const savedCheckIns = safeParse<CheckInEntry[]>(localStorage.getItem(STORAGE_KEYS.checkIns));
  const savedAqi = safeParse<DailyAirQuality[]>(localStorage.getItem(STORAGE_KEYS.airQuality));
  const savedVitals = safeParse<VitalsReading[]>(localStorage.getItem(STORAGE_KEYS.vitals));
  const savedProfile = safeParse<PatientProfile>(localStorage.getItem(STORAGE_KEYS.profile));

  const initial: RespiraState = {
    events: savedEvents ?? [],
    checkIns: savedCheckIns ?? [],
    airQuality: savedAqi ?? [],
    vitals: savedVitals ?? [],
    profile:
      !savedProfile || isLegacyFakeProfile(savedProfile)
        ? { ...DEFAULT_PROFILE, city: savedProfile?.city ?? '' }
        : savedProfile,
  };
  saveState(initial);
  return initial;
}

export function saveState(state: RespiraState): void {
  try {
    localStorage.setItem(STORAGE_KEYS.events, JSON.stringify(state.events));
    localStorage.setItem(STORAGE_KEYS.checkIns, JSON.stringify(state.checkIns));
    localStorage.setItem(STORAGE_KEYS.airQuality, JSON.stringify(state.airQuality));
    localStorage.setItem(STORAGE_KEYS.vitals, JSON.stringify(state.vitals));
    localStorage.setItem(STORAGE_KEYS.profile, JSON.stringify(state.profile));
  } catch {
    // Ignore storage quota errors in private browsing
  }
}

export function clearAllLocalData(profile: PatientProfile): RespiraState {
  const next: RespiraState = {
    events: [],
    checkIns: [],
    airQuality: [],
    vitals: [],
    profile,
  };
  saveState(next);
  return next;
}
