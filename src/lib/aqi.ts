import type { AirQualityForecast, DailyAirQuality } from '../types';
import { toLocalDateKey } from './analytics';

interface GeoResult {
  latitude: number;
  longitude: number;
  name: string;
  country?: string;
}

interface ReverseGeoResponse {
  city?: string;
  locality?: string;
  principalSubdivision?: string;
  countryName?: string;
}

export function getCurrentCoordinates(timeoutMs = 8000): Promise<{ lat: number; lon: number }> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error('Geolocation is not supported by this browser.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lon: pos.coords.longitude }),
      (err) => reject(err),
      { enableHighAccuracy: false, timeout: timeoutMs, maximumAge: 300_000 }
    );
  });
}

async function resolvePlaceName(lat: number, lon: number): Promise<string> {
  try {
    const res = await fetch(
      `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=en`
    );
    if (!res.ok) return `${lat.toFixed(2)}, ${lon.toFixed(2)}`;
    const data = (await res.json()) as ReverseGeoResponse;
    const primary = data.city || data.locality || data.principalSubdivision;
    if (primary && data.countryName) return `${primary}, ${data.countryName}`;
    if (primary) return primary;
    return `${lat.toFixed(2)}, ${lon.toFixed(2)}`;
  } catch {
    return `${lat.toFixed(2)}, ${lon.toFixed(2)}`;
  }
}

/**
 * Fetches live Air Quality + Weather from Open-Meteo for exact GPS coordinates (free, no API key).
 */
export async function fetchLiveAirQualityByCoords(
  lat: number,
  lon: number,
  knownCityLabel?: string
): Promise<DailyAirQuality | null> {
  try {
    const [aqiRes, weatherRes, cityLabel] = await Promise.all([
      fetch(
        `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lon}&current=pm10,pm2_5,us_aqi`
      ),
      fetch(
        `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,relative_humidity_2m`
      ),
      knownCityLabel ? Promise.resolve(knownCityLabel) : resolvePlaceName(lat, lon),
    ]);

    if (!aqiRes.ok || !weatherRes.ok) return null;

    const aqiJson = (await aqiRes.json()) as {
      current?: { pm2_5?: number; pm10?: number; us_aqi?: number };
    };
    const weatherJson = (await weatherRes.json()) as {
      current?: { temperature_2m?: number; relative_humidity_2m?: number };
    };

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

/**
 * Fetches live Air Quality + Weather by city name (used when user manually enters a city).
 */
export async function fetchLiveAirQuality(city: string): Promise<DailyAirQuality | null> {
  try {
    if (!city.trim()) return null;
    const geoRes = await fetch(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=en&format=json`
    );
    if (!geoRes.ok) return null;
    const geoData = (await geoRes.json()) as { results?: GeoResult[] };
    const hit = geoData.results?.[0];
    if (!hit) return null;

    const cityLabel = hit.country ? `${hit.name}, ${hit.country}` : hit.name;
    return await fetchLiveAirQualityByCoords(hit.latitude, hit.longitude, cityLabel);
  } catch {
    return null;
  }
}

/**
 * Fetches past N days of hourly PM2.5 + AQI history from Open-Meteo (free, no key).
 * Returns one DailyAirQuality per day (daily mean of hourly values).
 */
export async function fetchHistoricalAirQuality(
  lat: number,
  lon: number,
  days: number,
  cityLabel: string
): Promise<DailyAirQuality[]> {
  try {
    const endDate = toLocalDateKey(new Date());
    const startMs = Date.now() - (days - 1) * 86_400_000;
    const startDate = toLocalDateKey(new Date(startMs));

    const [aqRes, wxRes] = await Promise.all([
      fetch(
        `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lon}&hourly=pm2_5,us_aqi&start_date=${startDate}&end_date=${endDate}&timezone=auto`
      ),
      fetch(
        `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&hourly=temperature_2m,relative_humidity_2m&start_date=${startDate}&end_date=${endDate}&timezone=auto`
      ),
    ]);

    if (!aqRes.ok || !wxRes.ok) return [];

    const aqJson = (await aqRes.json()) as {
      hourly?: { time?: string[]; pm2_5?: (number | null)[]; us_aqi?: (number | null)[] };
    };
    const wxJson = (await wxRes.json()) as {
      hourly?: { time?: string[]; temperature_2m?: (number | null)[]; relative_humidity_2m?: (number | null)[] };
    };

    const times = aqJson.hourly?.time ?? [];
    const pm25s = aqJson.hourly?.pm2_5 ?? [];
    const aqis = aqJson.hourly?.us_aqi ?? [];
    const temps = wxJson.hourly?.temperature_2m ?? [];
    const humids = wxJson.hourly?.relative_humidity_2m ?? [];

    // Aggregate into daily means
    const dayBuckets = new Map<string, { pm25: number[]; aqi: number[]; temp: number[]; humid: number[] }>();
    for (let i = 0; i < times.length; i++) {
      const dateKey = times[i]?.slice(0, 10);
      if (!dateKey) continue;
      if (!dayBuckets.has(dateKey)) dayBuckets.set(dateKey, { pm25: [], aqi: [], temp: [], humid: [] });
      const b = dayBuckets.get(dateKey)!;
      if (pm25s[i] != null) b.pm25.push(pm25s[i] as number);
      if (aqis[i] != null) b.aqi.push(aqis[i] as number);
      if (temps[i] != null) b.temp.push(temps[i] as number);
      if (humids[i] != null) b.humid.push(humids[i] as number);
    }

    const mean = (arr: number[]) => arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;

    return [...dayBuckets.entries()].map(([dateKey, b]) => ({
      dateKey,
      pm25: Math.round(mean(b.pm25) * 10) / 10,
      pm10: 0,
      usAqi: Math.round(mean(b.aqi)),
      humidity: Math.round(mean(b.humid)),
      temperatureC: Math.round(mean(b.temp) * 10) / 10,
      source: 'live' as const,
      cityLabel,
    }));
  } catch {
    return [];
  }
}

/**
 * Fetches the next 48 hours of Open-Meteo PM2.5 / AQI / Humidity forecast
 * to deliver preventive flare-up warnings before pollution spikes hit.
 */
export async function fetchAirQualityForecast48h(
  lat: number,
  lon: number,
  cityLabel: string
): Promise<AirQualityForecast | null> {
  try {
    const [aqRes, wxRes] = await Promise.all([
      fetch(
        `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lon}&hourly=pm2_5,us_aqi&forecast_hours=48&timezone=auto`
      ),
      fetch(
        `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&hourly=relative_humidity_2m&forecast_hours=48&timezone=auto`
      ),
    ]);
    if (!aqRes.ok || !wxRes.ok) return null;

    const aqJson = (await aqRes.json()) as {
      hourly?: { time?: string[]; pm2_5?: (number | null)[]; us_aqi?: (number | null)[] };
    };
    const wxJson = (await wxRes.json()) as {
      hourly?: { relative_humidity_2m?: (number | null)[] };
    };

    const times = aqJson.hourly?.time ?? [];
    const pm25s = aqJson.hourly?.pm2_5 ?? [];
    const aqis = aqJson.hourly?.us_aqi ?? [];
    const humidsRaw = wxJson.hourly?.relative_humidity_2m ?? [];
    const humids = humidsRaw.filter((v): v is number => typeof v === 'number');

    if (times.length === 0) return null;

    let peakPm25 = -1;
    let peakAqi = 0;
    let peakTimeIso = times[0];
    for (let i = 0; i < times.length; i++) {
      const p = pm25s[i] ?? 0;
      const a = aqis[i] ?? 0;
      if (p > peakPm25) {
        peakPm25 = p;
        peakAqi = a;
        peakTimeIso = times[i];
      }
    }

    // Safe Outdoor Window Optimizer: scan 2-hour sliding windows across next 24h
    const scanLen = Math.min(24, times.length - 1);
    let bestScore = Infinity;
    let worstScore = -Infinity;
    let bestWindow: AirQualityForecast['bestWindow'];
    let worstWindow: AirQualityForecast['worstWindow'];

    for (let i = 0; i < scanLen - 1; i++) {
      const p0 = pm25s[i];
      const p1 = pm25s[i + 1];
      if (typeof p0 !== 'number' || typeof p1 !== 'number') continue;
      const avgPm = (p0 + p1) / 2;
      const avgAqiVal = ((aqis[i] ?? 0) + (aqis[i + 1] ?? 0)) / 2;
      const h0 = typeof humidsRaw[i] === 'number' ? (humidsRaw[i] as number) : 50;
      const h1 = typeof humidsRaw[i + 1] === 'number' ? (humidsRaw[i + 1] as number) : 50;
      const avgH = (h0 + h1) / 2;
      // Mild penalty for very dry (<25%) or very muggy (>85%) air that irritates airways
      const humPenalty = avgH < 25 ? (25 - avgH) * 0.25 : avgH > 85 ? (avgH - 85) * 0.3 : 0;
      const score = avgPm + humPenalty;

      const win = {
        startIso: times[i],
        endIso: times[i + 2] ?? times[i + 1],
        avgPm25: Math.round(avgPm * 10) / 10,
        avgAqi: Math.round(avgAqiVal),
        avgHumidity: Math.round(avgH),
      };
      if (score < bestScore) {
        bestScore = score;
        bestWindow = win;
      }
      if (score > worstScore) {
        worstScore = score;
        worstWindow = win;
      }
    }

    const avgHumidity =
      humids.length > 0 ? Math.round(humids.reduce((a, b) => a + b, 0) / humids.length) : 0;

    const riskLevel: AirQualityForecast['riskLevel'] =
      peakPm25 >= 55 || peakAqi >= 150
        ? 'High'
        : peakPm25 >= 35 || peakAqi >= 100
        ? 'Moderate'
        : 'Low';

    return {
      cityLabel,
      peakPm25: Math.round(Math.max(0, peakPm25) * 10) / 10,
      peakAqi: Math.round(peakAqi),
      peakTimeIso,
      avgHumidity,
      riskLevel,
      fetchedAt: Date.now(),
      bestWindow,
      worstWindow,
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
