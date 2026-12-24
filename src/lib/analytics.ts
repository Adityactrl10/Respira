import type {
  CheckInEntry,
  CoughBout,
  CoughEvent,
  DailyAirQuality,
  FlareRiskSummary,
  PatientProfile,
  PeriodReport,
  RedFlagAlert,
  VitalsReading,
} from '../types';

export const BOUT_GAP_MS = 8_000;

/** Stale-data limits (P0): old readings must not drive today's score or alerts. */
export const VITALS_MAX_AGE_MS = 3 * 86_400_000;
export const CHECKIN_MAX_AGE_MS = 14 * 86_400_000;

export function latestAirQuality(airQualityHistory: DailyAirQuality[]): DailyAirQuality | undefined {
  return [...airQualityHistory].sort((a, b) => a.dateKey.localeCompare(b.dateKey)).at(-1);
}

/** AQI is only "live" when it is dated today (local date). */
export function freshAirQuality(
  airQualityHistory: DailyAirQuality[],
  now = new Date()
): DailyAirQuality | undefined {
  const latest = latestAirQuality(airQualityHistory);
  return latest && latest.dateKey === toLocalDateKey(now) ? latest : undefined;
}

export function freshCheckIn(checkIns: CheckInEntry[], now = new Date()): CheckInEntry | undefined {
  const latest = [...checkIns].sort((a, b) => b.timestamp - a.timestamp)[0];
  return latest && now.getTime() - latest.timestamp <= CHECKIN_MAX_AGE_MS && latest.timestamp <= now.getTime()
    ? latest
    : undefined;
}

export function freshVitals(vitals: VitalsReading[], now = new Date()): VitalsReading | undefined {
  const latest = [...vitals].sort((a, b) => b.timestamp - a.timestamp)[0];
  return latest && now.getTime() - latest.timestamp <= VITALS_MAX_AGE_MS && latest.timestamp <= now.getTime()
    ? latest
    : undefined;
}

export function toLocalDateKey(date: Date | number): string {
  const d = typeof date === 'number' ? new Date(date) : date;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function startOfLocalDay(date: Date | number = new Date()): Date {
  const d = typeof date === 'number' ? new Date(date) : new Date(date.getTime());
  d.setHours(0, 0, 0, 0);
  return d;
}

export function isNighttimeTimestamp(
  timestamp: number,
  sleepStartHour = 22,
  sleepEndHour = 7
): boolean {
  const hour = new Date(timestamp).getHours();
  if (sleepStartHour > sleepEndHour) {
    return hour >= sleepStartHour || hour < sleepEndHour;
  }
  return hour >= sleepStartHour && hour < sleepEndHour;
}

export function onlyCoughs(events: CoughEvent[]): CoughEvent[] {
  return events.filter((e) => e.label === 'cough');
}

/**
 * Clusters individual cough events separated by <= gapMs into clinical cough bouts.
 */
export function clusterIntoBouts(
  events: CoughEvent[],
  sleepStartHour = 22,
  sleepEndHour = 7,
  gapMs = BOUT_GAP_MS
): CoughBout[] {
  const sorted = onlyCoughs(events).sort((a, b) => a.timestamp - b.timestamp);
  if (sorted.length === 0) return [];

  const bouts: CoughBout[] = [];
  let current: CoughEvent[] = [sorted[0]];

  for (let i = 1; i < sorted.length; i++) {
    const prev = current[current.length - 1];
    if (sorted[i].timestamp - prev.timestamp <= gapMs) {
      current.push(sorted[i]);
    } else {
      bouts.push(buildBout(current, sleepStartHour, sleepEndHour));
      current = [sorted[i]];
    }
  }
  bouts.push(buildBout(current, sleepStartHour, sleepEndHour));
  return bouts;
}

function buildBout(
  group: CoughEvent[],
  sleepStartHour: number,
  sleepEndHour: number
): CoughBout {
  const startTime = group[0].timestamp;
  const endTime = group[group.length - 1].timestamp;
  return {
    id: `bout-${startTime}`,
    startTime,
    endTime,
    eventCount: group.length,
    peakConfidence: Math.max(...group.map((e) => e.confidence)),
    isNighttime: isNighttimeTimestamp(startTime, sleepStartHour, sleepEndHour),
  };
}

/** Midnight-safe 2-hour block formatting (fixes the 24:00 overflow bug). */
export function formatHour12(hour: number): string {
  const normalized = ((hour % 24) + 24) % 24;
  const suffix = normalized >= 12 ? 'PM' : 'AM';
  const h12 = normalized % 12 === 0 ? 12 : normalized % 12;
  return `${h12}:00 ${suffix}`;
}

export function formatTwoHourBlock(hour: number): string {
  const startHour = Math.floor((((hour % 24) + 24) % 24) / 2) * 2;
  const endHour = (startHour + 2) % 24;
  return `${formatHour12(startHour)} – ${formatHour12(endHour)}`;
}

export function findPeakWindow(
  events: CoughEvent[],
  mode: 'daily' | 'weekly' | 'monthly'
): string {
  const coughs = onlyCoughs(events);
  if (coughs.length === 0) return 'No data yet';

  const buckets = new Map<string, number>();
  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  for (const ev of coughs) {
    const d = new Date(ev.timestamp);
    const block = formatTwoHourBlock(d.getHours());
    let key = block;
    if (mode === 'weekly') {
      key = `${dayNames[d.getDay()]} ${block}`;
    } else if (mode === 'monthly') {
      key = `${monthNames[d.getMonth()]} ${d.getDate()} · ${block}`;
    }
    buckets.set(key, (buckets.get(key) ?? 0) + 1);
  }

  let bestKey = 'No data yet';
  let bestVal = -1;
  for (const [k, v] of buckets.entries()) {
    if (v > bestVal) {
      bestVal = v;
      bestKey = k;
    }
  }
  return bestKey;
}

export function pctChange(current: number, previous: number): number {
  if (previous <= 0) return current > 0 ? 100 : 0;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

/** Exact hourly bucketing for today with zeroed minutes/seconds/milliseconds. */
export function getHourlySeriesToday(
  events: CoughEvent[],
  now = new Date()
): Array<{ hour: number; label: string; coughs: number; bouts: number }> {
  const todayStart = startOfLocalDay(now).getTime();
  const tomorrowStart = todayStart + 86_400_000;
  const buckets = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    label: formatHour12(hour).replace(':00 ', ''),
    coughs: 0,
    bouts: 0,
  }));

  const todaysEvents = onlyCoughs(events).filter(
    (e) => e.timestamp >= todayStart && e.timestamp < tomorrowStart
  );
  for (const ev of todaysEvents) {
    const h = new Date(ev.timestamp).getHours();
    buckets[h].coughs += 1;
  }

  const todaysBouts = clusterIntoBouts(todaysEvents);
  for (const b of todaysBouts) {
    const h = new Date(b.startTime).getHours();
    buckets[h].bouts += 1;
  }

  return buckets;
}

/** Exact rolling N-day series using fixed calendar-day buckets. */
export function getDailySeries(
  events: CoughEvent[],
  aqiByDate: Map<string, DailyAirQuality>,
  days: number,
  profile: PatientProfile,
  now = new Date()
): Array<{
  dateKey: string;
  label: string;
  coughs: number;
  bouts: number;
  nighttimeCoughs: number;
  pm25: number | null;
  usAqi: number | null;
}> {
  const todayStart = startOfLocalDay(now);
  const coughs = onlyCoughs(events);
  const bouts = clusterIntoBouts(coughs, profile.sleepStartHour, profile.sleepEndHour);

  const dayMap = new Map<
    string,
    { coughs: number; bouts: number; nighttimeCoughs: number }
  >();
  const result: Array<{
    dateKey: string;
    label: string;
    coughs: number;
    bouts: number;
    nighttimeCoughs: number;
    pm25: number | null;
    usAqi: number | null;
  }> = [];

  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(todayStart);
    d.setDate(d.getDate() - i);
    const key = toLocalDateKey(d);
    dayMap.set(key, { coughs: 0, bouts: 0, nighttimeCoughs: 0 });
    const label =
      days <= 7
        ? d.toLocaleDateString('en-US', { weekday: 'short' })
        : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    const aqi = aqiByDate.get(key);
    result.push({
      dateKey: key,
      label,
      coughs: 0,
      bouts: 0,
      nighttimeCoughs: 0,
      pm25: aqi?.pm25 ?? null,
      usAqi: aqi?.usAqi ?? null,
    });
  }

  for (const ev of coughs) {
    const key = toLocalDateKey(ev.timestamp);
    const entry = dayMap.get(key);
    if (entry) {
      entry.coughs += 1;
      if (isNighttimeTimestamp(ev.timestamp, profile.sleepStartHour, profile.sleepEndHour)) {
        entry.nighttimeCoughs += 1;
      }
    }
  }

  for (const b of bouts) {
    const key = toLocalDateKey(b.startTime);
    const entry = dayMap.get(key);
    if (entry) entry.bouts += 1;
  }

  for (const row of result) {
    const entry = dayMap.get(row.dateKey);
    if (entry) {
      row.coughs = entry.coughs;
      row.bouts = entry.bouts;
      row.nighttimeCoughs = entry.nighttimeCoughs;
    }
  }

  return result;
}

export function buildPeriodReports(
  events: CoughEvent[],
  profile: PatientProfile,
  now = new Date()
): { daily: PeriodReport; weekly: PeriodReport; monthly: PeriodReport } {
  const coughs = onlyCoughs(events);
  const todayStart = startOfLocalDay(now).getTime();
  const dayMs = 86_400_000;

  const makeReport = (
    title: string,
    currStart: number,
    currEnd: number,
    prevStart: number,
    prevEnd: number,
    mode: 'daily' | 'weekly' | 'monthly'
  ): PeriodReport => {
    const curr = coughs.filter((e) => e.timestamp >= currStart && e.timestamp < currEnd);
    const prev = coughs.filter((e) => e.timestamp >= prevStart && e.timestamp < prevEnd);
    const bouts = clusterIntoBouts(curr, profile.sleepStartHour, profile.sleepEndHour);
    const nightCount = curr.filter((e) =>
      isNighttimeTimestamp(e.timestamp, profile.sleepStartHour, profile.sleepEndHour)
    ).length;

    return {
      title,
      currentCount: curr.length,
      previousCount: prev.length,
      currentBouts: bouts.length,
      percentageChange: pctChange(curr.length, prev.length),
      peakWindow: findPeakWindow(curr, mode),
      nighttimeSharePct: curr.length > 0 ? Math.round((nightCount / curr.length) * 100) : 0,
    };
  };

  return {
    daily: makeReport(
      'Today vs. Yesterday',
      todayStart,
      todayStart + dayMs,
      todayStart - dayMs,
      todayStart,
      'daily'
    ),
    weekly: makeReport(
      'Last 7 Days vs. Prior 7',
      todayStart - 6 * dayMs,
      todayStart + dayMs,
      todayStart - 13 * dayMs,
      todayStart - 6 * dayMs,
      'weekly'
    ),
    monthly: makeReport(
      'Last 30 Days vs. Prior 30',
      todayStart - 29 * dayMs,
      todayStart + dayMs,
      todayStart - 59 * dayMs,
      todayStart - 29 * dayMs,
      'monthly'
    ),
  };
}

/** True fixed-denominator daily averages (fixes CoughSync's active-days-only inflation). */
export function getCalendarAverages(
  events: CoughEvent[],
  now = new Date()
): { todayCount: number; weekAvgPerDay: number; monthAvgPerDay: number } {
  const coughs = onlyCoughs(events);
  const todayStart = startOfLocalDay(now).getTime();
  const dayMs = 86_400_000;

  const todayCount = coughs.filter(
    (e) => e.timestamp >= todayStart && e.timestamp < todayStart + dayMs
  ).length;
  const weekCount = coughs.filter(
    (e) => e.timestamp >= todayStart - 6 * dayMs && e.timestamp < todayStart + dayMs
  ).length;
  const monthCount = coughs.filter(
    (e) => e.timestamp >= todayStart - 29 * dayMs && e.timestamp < todayStart + dayMs
  ).length;

  return {
    todayCount,
    weekAvgPerDay: Math.round((weekCount / 7) * 10) / 10,
    monthAvgPerDay: Math.round((monthCount / 30) * 10) / 10,
  };
}

export function computePearsonCorrelation(xs: number[], ys: number[]): number | null {
  if (xs.length < 3 || xs.length !== ys.length) return null;
  const n = xs.length;
  const meanX = xs.reduce((a, b) => a + b, 0) / n;
  const meanY = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let denX = 0;
  let denY = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    num += dx * dy;
    denX += dx * dx;
    denY += dy * dy;
  }
  const denom = Math.sqrt(denX * denY);
  if (denom === 0) return null;
  return Math.round((num / denom) * 100) / 100;
}

export function computeFlareRisk(
  events: CoughEvent[],
  airQualityHistory: DailyAirQuality[],
  checkIns: CheckInEntry[],
  profile: PatientProfile,
  now = new Date(),
  vitals: VitalsReading[] = []
): FlareRiskSummary {
  if (onlyCoughs(events).length === 0 && checkIns.length === 0 && vitals.length === 0) {
    return {
      score: 0,
      level: 'Low',
      hasEnoughData: false,
      reasons: ['No real cough readings, vitals scans, or check-ins recorded yet. Start tracking to build your baseline.'],
    };
  }

  const aqiMap = new Map(airQualityHistory.map((a) => [a.dateKey, a]));
  const series = getDailySeries(events, aqiMap, 14, profile, now);
  const recent3 = series.slice(-3);
  const baseline = series.slice(0, 11);

  const recentAvgBouts = recent3.reduce((s, d) => s + d.bouts, 0) / Math.max(1, recent3.length);
  const baselineAvgBouts = baseline.reduce((s, d) => s + d.bouts, 0) / Math.max(1, baseline.length);
  const ratio = baselineAvgBouts > 0 ? recentAvgBouts / baselineAvgBouts : recentAvgBouts > 0 ? 1.5 : 1;

  const recentCoughs = recent3.reduce((s, d) => s + d.coughs, 0);
  const recentNight = recent3.reduce((s, d) => s + d.nighttimeCoughs, 0);
  const nightShare = recentCoughs > 0 ? recentNight / recentCoughs : 0;

  const latestAqi = freshAirQuality(airQualityHistory, now);
  const latestCheckIn = freshCheckIn(checkIns, now);

  let score = 15;
  const reasons: string[] = [];

  if (ratio >= 1.5) {
    score += 34;
    reasons.push(`3-day cough bouts are up ${Math.round((ratio - 1) * 100)}% vs baseline.`);
  } else if (ratio >= 1.2) {
    score += 20;
    reasons.push(`3-day cough bouts are trending up ${Math.round((ratio - 1) * 100)}%.`);
  } else {
    reasons.push('Cough bout frequency is near or below your 2-week baseline.');
  }

  if (nightShare >= 0.45) {
    score += 20;
    reasons.push(`${Math.round(nightShare * 100)}% of recent coughs occurred during sleep hours.`);
  } else if (nightShare >= 0.25) {
    score += 10;
    reasons.push(`${Math.round(nightShare * 100)}% of recent coughs occurred overnight.`);
  }

  if (latestAqi && latestAqi.pm25 >= 55) {
    score += 20;
    reasons.push(`Elevated PM2.5 (${Math.round(latestAqi.pm25)} µg/m³) increases airway irritation risk.`);
  } else if (latestAqi && latestAqi.pm25 >= 35) {
    score += 12;
    reasons.push(`Moderate-high PM2.5 (${Math.round(latestAqi.pm25)} µg/m³) detected today.`);
  }

  if (latestCheckIn && latestCheckIn.sleepDisruptionScore <= 2) {
    score += 14;
    reasons.push('Latest check-in reports frequent sleep disruption from coughing.');
  } else if (latestCheckIn && latestCheckIn.dailyTaskImpactScore <= 2) {
    score += 8;
    reasons.push('Latest check-in notes daily task interference.');
  }

  const latestVitals = freshVitals(vitals, now);
  if (latestVitals && latestVitals.signalQualityPct >= 25) {
    if (latestVitals.breathingRateRpm >= 22) {
      score += 16;
      reasons.push(`Latest SCG scan shows elevated breathing rate (${latestVitals.breathingRateRpm} breaths/min).`);
    }
    if (latestVitals.heartRateBpm >= 100) {
      score += 10;
      reasons.push(`Latest SCG scan shows elevated resting heart rate (${latestVitals.heartRateBpm} BPM).`);
    }
  }

  score = Math.min(100, Math.max(0, Math.round(score)));
  const level: FlareRiskSummary['level'] =
    score >= 75 ? 'High' : score >= 50 ? 'Elevated' : score >= 30 ? 'Moderate' : 'Low';

  return { score, level, reasons, hasEnoughData: true };
}

export function detectRedFlags(
  events: CoughEvent[],
  airQualityHistory: DailyAirQuality[],
  checkIns: CheckInEntry[],
  profile: PatientProfile,
  now = new Date(),
  vitals: VitalsReading[] = []
): RedFlagAlert[] {
  const alerts: RedFlagAlert[] = [];
  const aqiMap = new Map(airQualityHistory.map((a) => [a.dateKey, a]));
  const series = getDailySeries(events, aqiMap, 14, profile, now);
  const recent3 = series.slice(-3);
  const prior = series.slice(0, 11);

  const recentAvg = recent3.reduce((s, d) => s + d.coughs, 0) / Math.max(1, recent3.length);
  const priorAvg = prior.reduce((s, d) => s + d.coughs, 0) / Math.max(1, prior.length);

  if (priorAvg > 0 && recentAvg >= priorAvg * 1.4) {
    const pct = Math.round(((recentAvg - priorAvg) / priorAvg) * 100);
    alerts.push({
      id: 'spike-3day',
      severity: pct >= 70 ? 'critical' : 'warning',
      title: `Sustained 3-day cough spike (+${pct}%)`,
      detail: `Average rose from ${Math.round(priorAvg)} to ${Math.round(recentAvg)} coughs/day compared to your prior 11-day baseline.`,
      recommendation: 'Share your Doctor Brief PDF with your clinician and review your action plan.',
    });
  }

  const latestDay = series[series.length - 1];
  if (latestDay && latestDay.coughs >= 8) {
    const nightPct = Math.round((latestDay.nighttimeCoughs / latestDay.coughs) * 100);
    if (nightPct >= 45) {
      alerts.push({
        id: 'night-burden',
        severity: 'warning',
        title: `High nocturnal cough burden (${nightPct}%)`,
        detail: `${latestDay.nighttimeCoughs} of ${latestDay.coughs} coughs today occurred between ${formatHour12(profile.sleepStartHour)} and ${formatHour12(profile.sleepEndHour)}.`,
        recommendation: 'Monitor nighttime awakenings and avoid late-evening smoke or cold air exposure.',
      });
    }
  }

  const latestAqi = freshAirQuality(airQualityHistory, now);
  if (latestAqi && latestAqi.usAqi >= 100) {
    alerts.push({
      id: 'aqi-trigger',
      severity: latestAqi.usAqi >= 150 ? 'critical' : 'warning',
      title: `Poor air quality alert (AQI ${Math.round(latestAqi.usAqi)})`,
      detail: `PM2.5 is currently ${Math.round(latestAqi.pm25)} µg/m³ in ${latestAqi.cityLabel}.`,
      recommendation: 'Keep windows closed, consider indoor air filtration, and limit strenuous outdoor activity.',
    });
  }

  const latestCheckIn = freshCheckIn(checkIns, now);
  if (latestCheckIn && latestCheckIn.sleepDisruptionScore <= 2 && !latestCheckIn.tookMedication) {
    alerts.push({
      id: 'med-adherence',
      severity: 'warning',
      title: 'Sleep disrupted with no prescribed medication logged',
      detail: 'Your most recent check-in noted severe sleep disruption without logging cough medication.',
      recommendation: 'Confirm with your doctor whether rescue or controller medication should be adjusted.',
    });
  }

  const latestVitals = freshVitals(vitals, now);
  if (latestVitals && latestVitals.signalQualityPct >= 25 && latestVitals.breathingRateRpm >= 22) {
    alerts.push({
      id: 'elevated-rr',
      severity: latestVitals.breathingRateRpm >= 26 ? 'critical' : 'warning',
      title: `Elevated breathing rate (${latestVitals.breathingRateRpm} breaths/min)`,
      detail: `Latest SCG chest scan measured ${latestVitals.breathingRateRpm} RPM and ${latestVitals.heartRateBpm} BPM (SQI ${latestVitals.signalQualityPct}%).`,
      recommendation: 'Re-check while resting quietly; seek prompt clinical review if you feel short of breath.',
    });
  }

  return alerts;
}
