import type { CheckInEntry, CoughEvent, DailyAirQuality, PatientProfile } from '../types';
import { DEFAULT_PROFILE } from './seedData';

const STORAGE_KEYS = {
  events: 'respira.v2.events',
  checkIns: 'respira.v2.checkIns',
  airQuality: 'respira.v2.airQuality',
  profile: 'respira.v2.profile',
} as const;

export interface RespiraState {
  events: CoughEvent[];
  checkIns: CheckInEntry[];
  airQuality: DailyAirQuality[];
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
  // Remove legacy v1 seeded storage keys if present
  try {
    localStorage.removeItem('respira.v1.events');
    localStorage.removeItem('respira.v1.checkIns');
    localStorage.removeItem('respira.v1.airQuality');
    localStorage.removeItem('respira.v1.profile');
  } catch {
    // Ignore storage access errors
  }

  const savedEvents = safeParse<CoughEvent[]>(localStorage.getItem(STORAGE_KEYS.events));
  const savedCheckIns = safeParse<CheckInEntry[]>(localStorage.getItem(STORAGE_KEYS.checkIns));
  const savedAqi = safeParse<DailyAirQuality[]>(localStorage.getItem(STORAGE_KEYS.airQuality));
  const savedProfile = safeParse<PatientProfile>(localStorage.getItem(STORAGE_KEYS.profile));

  const initial: RespiraState = {
    events: savedEvents ?? [],
    checkIns: savedCheckIns ?? [],
    airQuality: savedAqi ?? [],
    profile: savedProfile ?? DEFAULT_PROFILE,
  };
  saveState(initial);
  return initial;
}

export function saveState(state: RespiraState): void {
  try {
    localStorage.setItem(STORAGE_KEYS.events, JSON.stringify(state.events));
    localStorage.setItem(STORAGE_KEYS.checkIns, JSON.stringify(state.checkIns));
    localStorage.setItem(STORAGE_KEYS.airQuality, JSON.stringify(state.airQuality));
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
    profile,
  };
  saveState(next);
  return next;
}
