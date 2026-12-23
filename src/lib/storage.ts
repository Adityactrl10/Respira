import type { CheckInEntry, CoughEvent, DailyAirQuality, PatientProfile } from '../types';
import { DEFAULT_PROFILE, generateSeedDataset } from './seedData';

const STORAGE_KEYS = {
  events: 'respira.v1.events',
  checkIns: 'respira.v1.checkIns',
  airQuality: 'respira.v1.airQuality',
  profile: 'respira.v1.profile',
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
  const savedEvents = safeParse<CoughEvent[]>(localStorage.getItem(STORAGE_KEYS.events));
  const savedCheckIns = safeParse<CheckInEntry[]>(localStorage.getItem(STORAGE_KEYS.checkIns));
  const savedAqi = safeParse<DailyAirQuality[]>(localStorage.getItem(STORAGE_KEYS.airQuality));
  const savedProfile = safeParse<PatientProfile>(localStorage.getItem(STORAGE_KEYS.profile));

  if (savedEvents && savedCheckIns && savedAqi && savedProfile) {
    return {
      events: savedEvents,
      checkIns: savedCheckIns,
      airQuality: savedAqi,
      profile: savedProfile,
    };
  }

  const seed = generateSeedDataset();
  const initial: RespiraState = {
    events: seed.events,
    checkIns: seed.checkIns,
    airQuality: seed.airQuality,
    profile: DEFAULT_PROFILE,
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

export function resetToSeedData(): RespiraState {
  const seed = generateSeedDataset();
  const next: RespiraState = {
    events: seed.events,
    checkIns: seed.checkIns,
    airQuality: seed.airQuality,
    profile: DEFAULT_PROFILE,
  };
  saveState(next);
  return next;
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
