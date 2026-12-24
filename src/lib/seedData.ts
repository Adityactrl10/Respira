import type { PatientProfile } from '../types';

/** Empty on purpose: the user fills this in on the Profile tab. Never ship a fake patient. */
export const DEFAULT_PROFILE: PatientProfile = {
  name: '',
  age: 0,
  condition: '',
  sleepStartHour: 22,
  sleepEndHour: 7,
  city: '',
};

/** Exact hardcoded profile shipped in earlier builds; reset it on load so it is never printed as a real patient. */
export function isLegacyFakeProfile(p: PatientProfile | null | undefined): boolean {
  return !!p && p.name === 'Bitwizards' && p.age === 28 && p.condition === 'Respiratory Monitoring';
}

export function formatSleepWindow(profile: PatientProfile): string {
  const pad = (h: number) => String(((h % 24) + 24) % 24).padStart(2, '0');
  return `${pad(profile.sleepStartHour)}:00\u2013${pad(profile.sleepEndHour)}:00`;
}

export function hasProfile(profile: PatientProfile): boolean {
  return profile.name.trim().length > 0;
}
