import type { CheckInEntry, CoughEvent, DailyAirQuality, PatientProfile } from '../types';
import { startOfLocalDay, toLocalDateKey } from './analytics';

export const DEFAULT_PROFILE: PatientProfile = {
  name: 'Alex Rivera',
  age: 28,
  condition: 'Persistent Nocturnal Cough / Mild Asthma',
  sleepStartHour: 22,
  sleepEndHour: 7,
  city: 'New Delhi',
};

/** Deterministic pseudo-random helper so seeded demos look realistic and stable. */
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function generateSeedDataset(now = new Date()): {
  events: CoughEvent[];
  airQuality: DailyAirQuality[];
  checkIns: CheckInEntry[];
} {
  const rng = mulberry32(20250420);
  const today = startOfLocalDay(now);
  const events: CoughEvent[] = [];
  const airQuality: DailyAirQuality[] = [];

  for (let daysAgo = 29; daysAgo >= 0; daysAgo--) {
    const dayDate = new Date(today);
    dayDate.setDate(dayDate.getDate() - daysAgo);
    const dateKey = toLocalDateKey(dayDate);

    // Simulate a realistic mild pollution wave in the last 4 days to showcase Red-Flag Alerts + AQI correlation
    const wave = daysAgo <= 4 ? 32 + (4 - daysAgo) * 9 : Math.sin(daysAgo * 0.45) * 14;
    const pm25 = Math.max(12, Math.round(24 + wave + (rng() - 0.5) * 12));
    const pm10 = Math.round(pm25 * (1.55 + rng() * 0.25));
    const usAqi = Math.min(280, Math.round(pm25 * 2.15 + 18));
    const humidity = Math.round(42 + rng() * 30);
    const temperatureC = Math.round((19 + Math.sin(daysAgo * 0.3) * 4) * 10) / 10;

    airQuality.push({
      dateKey,
      pm25,
      pm10,
      humidity,
      temperatureC,
      usAqi,
      source: 'fallback',
      cityLabel: DEFAULT_PROFILE.city,
    });

    // Number of cough bouts correlates visibly with PM2.5 + late-week flare-up
    const baseBouts = Math.max(2, Math.round(pm25 / 11 + (daysAgo <= 3 ? 2.5 : 0) + (rng() - 0.3) * 2.5));
    const maxHour = daysAgo === 0 ? Math.max(8, now.getHours()) : 23;

    for (let b = 0; b < baseBouts; b++) {
      // ~55% weighted toward late evening / early morning sleep window
      const isNight = rng() < 0.56;
      let hour: number;
      if (isNight) {
        const nightHours = [0, 1, 2, 3, 5, 6, 22, 23].filter((h) => h <= maxHour);
        hour = nightHours[Math.floor(rng() * nightHours.length)] ?? 1;
      } else {
        const dayHours = [8, 9, 10, 11, 13, 14, 16, 17, 19, 20].filter((h) => h <= maxHour);
        hour = dayHours[Math.floor(rng() * dayHours.length)] ?? 9;
      }

      const minute = Math.floor(rng() * 58);
      const second = Math.floor(rng() * 50);
      const boutStart = new Date(dayDate);
      boutStart.setHours(hour, minute, second, 0);

      // 1 to 4 coughs clustered tightly inside each bout (2–5s apart)
      const clusterSize = 1 + Math.floor(rng() * (daysAgo <= 3 ? 4 : 3));
      let cursor = boutStart.getTime();
      for (let c = 0; c < clusterSize; c++) {
        events.push({
          id: `seed-${dateKey}-${b}-${c}`,
          timestamp: cursor,
          confidence: Math.round((0.68 + rng() * 0.29) * 100) / 100,
          source: 'seed',
          label: 'cough',
        });
        cursor += 1800 + Math.floor(rng() * 3200);
      }
    }
  }

  const checkIns: CheckInEntry[] = [
    {
      id: 'ci-seed-1',
      timestamp: today.getTime() - 21 * 86_400_000,
      frequencyScore: 4,
      sleepDisruptionScore: 4,
      dailyTaskImpactScore: 4,
      energyScore: 4,
      triggers: ['Cold weather'],
      tookMedication: false,
      notes: 'Mild morning cough, slept mostly through the night.',
    },
    {
      id: 'ci-seed-2',
      timestamp: today.getTime() - 14 * 86_400_000,
      frequencyScore: 3,
      sleepDisruptionScore: 3,
      dailyTaskImpactScore: 4,
      energyScore: 3,
      triggers: ['Dust or allergens', 'Air pollution'],
      tookMedication: true,
      notes: 'Slightly worse on hazy evenings; inhaler helped before bed.',
    },
    {
      id: 'ci-seed-3',
      timestamp: today.getTime() - 7 * 86_400_000,
      frequencyScore: 3,
      sleepDisruptionScore: 3,
      dailyTaskImpactScore: 3,
      energyScore: 3,
      triggers: ['Air pollution', 'Cold weather'],
      tookMedication: true,
      notes: 'Noticeable uptick around 11 PM and 2 AM.',
    },
    {
      id: 'ci-seed-4',
      timestamp: today.getTime() - 1 * 86_400_000,
      frequencyScore: 2,
      sleepDisruptionScore: 2,
      dailyTaskImpactScore: 2,
      energyScore: 2,
      triggers: ['Air pollution', 'Smoke'],
      tookMedication: false,
      notes: 'Woke up twice coughing during high haze night.',
    },
  ];

  return { events, airQuality, checkIns };
}
