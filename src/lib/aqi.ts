import type { DailyAirQuality } from '../types';
import { toLocalDateKey } from './analytics';

interface GeoResult {
  latitude: number;
  longitude: number;
  name: string;
  country?: string;
}

/**
 * Fetches live Air Quality + Weather from Open-Meteo (free, no API key required).
 * Returns null gracefully if offline or the city cannot be geocoded.
 */
export async function fetchLiveAirQuality(city: string): Promise<DailyAirQuality | null> {
  try {
    const geoRes = await fetch(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=en&format=json`
    );
    if (!geoRes.ok) return null;
    const geoData = (await geoRes.json()) as { results?: GeoResult[] };
    const hit = geoData.results?.[0];
    if (!hit) return null;

    const [aqiRes, weatherRes] = await Promise.all([
      fetch(
        `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${hit.latitude}&longitude=${hit.longitude}&current=pm10,pm2_5,us_aqi`
      ),
      fetch(
        `https://api.open-meteo.com/v1/forecast?latitude=${hit.latitude}&longitude=${hit.longitude}&current=temperature_2m,relative_humidity_2m`
      ),
    ]);

    if (!aqiRes.ok || !weatherRes.ok) return null;

    const aqiJson = (await aqiRes.json()) as {
      current?: { pm2_5?: number; pm10?: number; us_aqi?: number };
    };
    const weatherJson = (await weatherRes.json()) as {
      current?: { temperature_2m?: number; relative_humidity_2m?: number };
    };

    const cityLabel = hit.country ? `${hit.name}, ${hit.country}` : hit.name;

    return {
      dateKey: toLocalDateKey(new Date()),
      pm25: Math.round((aqiJson.current?.pm2_5 ?? 0) * 10) / 10,
      pm10: Math.round((aqiJson.current?.pm10 ?? 0) * 10) / 10,
      usAqi: Math.round(aqiJson.current?.us_aqi ?? 0),
      humidity: Math.round(weatherJson.current?.relative_humidity_2m ?? 0),
      temperatureC: Math.round((weatherJson.current?.temperature_2m ?? 0) * 10) / 10,
      source: 'live',
      cityLabel,
    };
  } catch {
    return null;
  }
}

export function describeAqi(aqi: number): { label: string; colorClass: string; badgeClass: string } {
  if (aqi <= 50) {
    return { label: 'Good', colorClass: 'text-emerald-400', badgeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' };
  }
  if (aqi <= 100) {
    return { label: 'Moderate', colorClass: 'text-amber-300', badgeClass: 'bg-amber-500/15 text-amber-300 border-amber-500/30' };
  }
  if (aqi <= 150) {
    return { label: 'Sensitive Groups', colorClass: 'text-orange-400', badgeClass: 'bg-orange-500/15 text-orange-300 border-orange-500/30' };
  }
  return { label: 'Unhealthy', colorClass: 'text-rose-400', badgeClass: 'bg-rose-500/15 text-rose-300 border-rose-500/30' };
}
