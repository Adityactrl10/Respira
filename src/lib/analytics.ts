import type {
  ActionPlanStatus,
  ActionZone,
  BlowTestReading,
  CheckInEntry,
  CoughBout,
  CoughEvent,
  CoughFreeGap,
  DailyAirQuality,
  FlareRiskSummary,
  InhalerLog,
  InhalerReliefStats,
  PatientProfile,
  PeakFlowReading,
  PeriodReport,
  RedFlagAlert,
  VitalsReading,
} from '../types';

export const BOUT_GAP_MS = 8_000;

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
  // Exclude events the user has explicitly marked as false positives
  return events.filter((e) => e.label === 'cough' && e.isConfirmed !== false);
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

/**
 * Computes Pearson correlation between PM2.5 and cough bouts with an optional day lag.
 * lagDays = 1 means: does yesterday's PM2.5 predict today's bouts?
 */
export function computeLaggedCorrelation(
  series: ReturnType<typeof getDailySeries>,
  lagDays: number
): { correlation: number | null; pairedCount: number } {
  if (lagDays === 0) {
    const paired = series.filter((d) => d.pm25 !== null);
    return {
      correlation: computePearsonCorrelation(
        paired.map((d) => d.pm25 as number),
        paired.map((d) => d.bouts)
      ),
      pairedCount: paired.length,
    };
  }

  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = lagDays; i < series.length; i++) {
    const exposure = series[i - lagDays];
    const outcome = series[i];
    if (exposure.pm25 !== null) {
      xs.push(exposure.pm25);
      ys.push(outcome.bouts);
    }
  }
  return { correlation: computePearsonCorrelation(xs, ys), pairedCount: xs.length };
}

/**
 * Finds the best lag (0–3 days) that maximises absolute Pearson r.
 */
export function findBestLag(
  series: ReturnType<typeof getDailySeries>
): { lagDays: number; correlation: number | null; pairedCount: number } {
  let best: { lagDays: number; correlation: number | null; pairedCount: number } = {
    lagDays: 0,
    correlation: null,
    pairedCount: 0,
  };
  for (let lag = 0; lag <= 3; lag++) {
    const result = computeLaggedCorrelation(series, lag);
    if (
      result.correlation !== null &&
      (best.correlation === null || Math.abs(result.correlation) > Math.abs(best.correlation))
    ) {
      best = { lagDays: lag, ...result };
    }
  }
  return best;
}

/**
 * Computes the longest cough-free gap (lull) within a set of events for a given day.
 */
export function computeCoughFreeGaps(
  events: CoughEvent[],
  windowStartMs: number,
  windowEndMs: number
): { longestGapMin: number; gaps: CoughFreeGap[] } {
  const sorted = onlyCoughs(events)
    .filter((e) => e.timestamp >= windowStartMs && e.timestamp < windowEndMs)
    .sort((a, b) => a.timestamp - b.timestamp);

  if (sorted.length === 0) {
    return {
      longestGapMin: Math.round((windowEndMs - windowStartMs) / 60_000),
      gaps: [{ startTime: windowStartMs, endTime: windowEndMs, durationMs: windowEndMs - windowStartMs }],
    };
  }

  const gaps: CoughFreeGap[] = [];
  if (sorted[0].timestamp - windowStartMs > 60_000) {
    gaps.push({ startTime: windowStartMs, endTime: sorted[0].timestamp, durationMs: sorted[0].timestamp - windowStartMs });
  }
  for (let i = 1; i < sorted.length; i++) {
    const gapMs = sorted[i].timestamp - sorted[i - 1].timestamp;
    if (gapMs > 60_000) {
      gaps.push({ startTime: sorted[i - 1].timestamp, endTime: sorted[i].timestamp, durationMs: gapMs });
    }
  }
  if (windowEndMs - sorted[sorted.length - 1].timestamp > 60_000) {
    gaps.push({ startTime: sorted[sorted.length - 1].timestamp, endTime: windowEndMs, durationMs: windowEndMs - sorted[sorted.length - 1].timestamp });
  }

  const longestGapMin = gaps.length > 0
    ? Math.round(Math.max(...gaps.map((g) => g.durationMs)) / 60_000)
    : 0;

  return { longestGapMin, gaps };
}

/**
 * Counts rescue and controller inhaler doses across the same 7-calendar-day window.
 */
export function getWeeklyDoseCounts(
  inhalerLogs: InhalerLog[],
  now = new Date()
): { rescueCount: number; controllerCount: number; rescueDoses: InhalerLog[]; controllerDoses: InhalerLog[] } {
  const weekStart = startOfLocalDay(now).getTime() - 6 * 86_400_000;
  const weekLogs = inhalerLogs.filter((l) => l.timestamp >= weekStart);
  const rescueDoses = weekLogs.filter((l) => l.doseType === 'rescue');
  const controllerDoses = weekLogs.filter((l) => l.doseType === 'controller');
  return {
    rescueCount: rescueDoses.length,
    controllerCount: controllerDoses.length,
    rescueDoses,
    controllerDoses,
  };
}

/**
 * Checks if rescue inhaler use in the past 7 days exceeds the overuse threshold (>2 rescue doses/week).
 */
export function detectRescueOveruse(
  inhalerLogs: InhalerLog[],
  now = new Date()
): { overused: boolean; rescueCount: number; weekDoses: InhalerLog[] } {
  const { rescueCount, rescueDoses } = getWeeklyDoseCounts(inhalerLogs, now);
  return {
    overused: rescueCount > 2,
    rescueCount,
    weekDoses: rescueDoses,
  };
}

/**
 * Counts consecutive calendar days ending today (or yesterday) with a controller dose logged.
 */
export function getControllerStreakDays(inhalerLogs: InhalerLog[], now = new Date()): number {
  const controllerDays = new Set(
    inhalerLogs
      .filter((l) => l.doseType === 'controller')
      .map((l) => toLocalDateKey(l.timestamp))
  );
  if (controllerDays.size === 0) return 0;

  let streak = 0;
  const cursor = startOfLocalDay(now);
  // Allow streak to continue if user hasn't taken today's dose yet but took yesterday's
  if (!controllerDays.has(toLocalDateKey(cursor))) {
    cursor.setDate(cursor.getDate() - 1);
  }
  while (controllerDays.has(toLocalDateKey(cursor))) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

/**
 * Computes an Asthma Control Test (ACT)-inspired 5–25 control score from the latest check-in
 * and 7-day rescue inhaler usage (20–25 Well Controlled, 16–19 Not Well Controlled, <=15 Poor).
 */
export function computeActScore(
  checkIns: CheckInEntry[],
  inhalerLogs: InhalerLog[],
  now = new Date()
): { score: number | null; label: string } {
  const latest = [...checkIns].sort((a, b) => b.timestamp - a.timestamp)[0];
  if (!latest) return { score: null, label: 'Complete a Check-In' };

  const { rescueCount } = getWeeklyDoseCounts(inhalerLogs, now);
  const rescueScore =
    rescueCount === 0 ? 5 : rescueCount <= 2 ? 4 : rescueCount <= 4 ? 3 : rescueCount <= 7 ? 2 : 1;

  const score = Math.max(
    5,
    Math.min(
      25,
      latest.frequencyScore +
        latest.sleepDisruptionScore +
        latest.dailyTaskImpactScore +
        latest.energyScore +
        rescueScore
    )
  );

  const label =
    score >= 20 ? 'Well Controlled' : score >= 16 ? 'Needs Attention' : 'Poorly Controlled';
  return { score, label };
}

/**
 * Maps patient metrics onto the standardized NIH/GINA Green / Yellow / Red Asthma Action Plan.
 */
export function computeActionPlanStatus(
  flareRisk: FlareRiskSummary,
  checkIns: CheckInEntry[],
  inhalerLogs: InhalerLog[],
  peakFlows: PeakFlowReading[],
  profile: PatientProfile,
  now = new Date()
): ActionPlanStatus {
  const act = computeActScore(checkIns, inhalerLogs, now);
  const { overused, rescueCount } = detectRescueOveruse(inhalerLogs, now);
  const latestPef = [...peakFlows].sort((a, b) => b.timestamp - a.timestamp)[0];
  const personalBest = profile.personalBestPefLpm ?? 0;
  const latestPefPct =
    latestPef && personalBest > 0 ? Math.round((latestPef.valueLpm / personalBest) * 100) : null;

  let zone: ActionZone = 'green';
  if (
    flareRisk.score >= 75 ||
    (act.score !== null && act.score <= 15) ||
    (latestPefPct !== null && latestPefPct < 50) ||
    rescueCount >= 5
  ) {
    zone = 'red';
  } else if (
    flareRisk.score >= 45 ||
    (act.score !== null && act.score <= 19) ||
    (latestPefPct !== null && latestPefPct < 80) ||
    overused
  ) {
    zone = 'yellow';
  }

  if (zone === 'red') {
    return {
      zone,
      label: 'Red Zone · Medical Alert',
      headline: 'Symptoms or readings show significant flare risk — act promptly.',
      steps: [
        'Use your prescribed quick-relief (rescue) medication as directed on your action plan.',
        'Sit upright, use slow pursed-lip breathing, and move away from smoke/dust.',
        'Contact your doctor or seek urgent medical care if breathing does not improve quickly.',
        'Share your Doctor Brief / FHIR report with your clinician immediately.',
      ],
      actScore: act.score,
      actLabel: act.label,
      latestPefPct,
    };
  }

  if (zone === 'yellow') {
    return {
      zone,
      label: 'Yellow Zone · Caution',
      headline: 'Early flare warning — step up monitoring and avoid known triggers.',
      steps: [
        'Keep your rescue inhaler within reach at all times today.',
        'Stay indoors when PM2.5 is elevated; keep windows closed during peak haze.',
        'Re-check your peak flow, cough count, and nighttime awakening tonight.',
        'Message your clinician if rescue use continues exceeding 2× per week.',
      ],
      actScore: act.score,
      actLabel: act.label,
      latestPefPct,
    };
  }

  return {
    zone,
    label: 'Green Zone · Doing Well',
    headline: 'Breathing and symptom control are currently within your target zone.',
    steps: [
      'Continue your regular controller medication routine as prescribed.',
      'Check the 48-hour air quality forecast before outdoor exercise.',
      'Log weekly check-ins and occasional SCG / Peak Flow baselines to stay ahead of changes.',
    ],
    actScore: act.score,
    actLabel: act.label,
    latestPefPct,
  };
}

export function computeFlareRisk(
  events: CoughEvent[],
  airQualityHistory: DailyAirQuality[],
  checkIns: CheckInEntry[],
  profile: PatientProfile,
  now = new Date(),
  vitals: VitalsReading[] = [],
  inhalerLogs: InhalerLog[] = []
): FlareRiskSummary {
  if (
    onlyCoughs(events).length === 0 &&
    checkIns.length === 0 &&
    vitals.length === 0 &&
    inhalerLogs.length === 0
  ) {
    return {
      score: 0,
      level: 'Low',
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

  const latestAqi = airQualityHistory[airQualityHistory.length - 1];
  const latestCheckIn = [...checkIns].sort((a, b) => b.timestamp - a.timestamp)[0];
  const rescueOveruse = detectRescueOveruse(inhalerLogs, now);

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

  const latestVitals = [...vitals].sort((a, b) => b.timestamp - a.timestamp)[0];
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

  if (rescueOveruse.overused) {
    score += 18;
    reasons.push(`Rescue inhaler used ${rescueOveruse.rescueCount}× this week — above the 2-dose threshold.`);
  }

  score = Math.min(100, Math.max(0, Math.round(score)));
  const level: FlareRiskSummary['level'] =
    score >= 75 ? 'High' : score >= 50 ? 'Elevated' : score >= 30 ? 'Moderate' : 'Low';

  return { score, level, reasons };
}

export function detectRedFlags(
  events: CoughEvent[],
  airQualityHistory: DailyAirQuality[],
  checkIns: CheckInEntry[],
  profile: PatientProfile,
  now = new Date(),
  vitals: VitalsReading[] = [],
  inhalerLogs: InhalerLog[] = []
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

  const latestAqi = airQualityHistory[airQualityHistory.length - 1];
  if (latestAqi && latestAqi.usAqi >= 100) {
    alerts.push({
      id: 'aqi-trigger',
      severity: latestAqi.usAqi >= 150 ? 'critical' : 'warning',
      title: `Poor air quality alert (AQI ${Math.round(latestAqi.usAqi)})`,
      detail: `PM2.5 is currently ${Math.round(latestAqi.pm25)} µg/m³ in ${latestAqi.cityLabel}.`,
      recommendation: 'Keep windows closed, consider indoor air filtration, and limit strenuous outdoor activity.',
    });
  }

  const latestCheckIn = [...checkIns].sort((a, b) => b.timestamp - a.timestamp)[0];
  if (latestCheckIn && latestCheckIn.sleepDisruptionScore <= 2 && !latestCheckIn.tookMedication) {
    alerts.push({
      id: 'med-adherence',
      severity: 'warning',
      title: 'Sleep disrupted with no prescribed medication logged',
      detail: 'Your most recent check-in noted severe sleep disruption without logging cough medication.',
      recommendation: 'Confirm with your doctor whether rescue or controller medication should be adjusted.',
    });
  }

  const latestVitals = [...vitals].sort((a, b) => b.timestamp - a.timestamp)[0];
  if (latestVitals && latestVitals.signalQualityPct >= 25 && latestVitals.breathingRateRpm >= 22) {
    alerts.push({
      id: 'elevated-rr',
      severity: latestVitals.breathingRateRpm >= 26 ? 'critical' : 'warning',
      title: `Elevated breathing rate (${latestVitals.breathingRateRpm} breaths/min)`,
      detail: `Latest SCG chest scan measured ${latestVitals.breathingRateRpm} RPM and ${latestVitals.heartRateBpm} BPM (SQI ${latestVitals.signalQualityPct}%).`,
      recommendation: 'Re-check while resting quietly; seek prompt clinical review if you feel short of breath.',
    });
  }

  const rescueOveruse = detectRescueOveruse(inhalerLogs, now);
  if (rescueOveruse.overused) {
    alerts.push({
      id: 'rescue-overuse',
      severity: rescueOveruse.rescueCount >= 5 ? 'critical' : 'warning',
      title: `Rescue inhaler overuse (${rescueOveruse.rescueCount}× this week)`,
      detail: 'Using a rescue inhaler more than twice per week is a clinical sign of uncontrolled asthma.',
      recommendation: 'Discuss stepping up your controller medication with your clinician.',
    });
  }

  return alerts;
}

/**
 * Pre vs. Post-Inhaler Relief Proof Engine:
 * Measures real cough-bout rate change in the 30 minutes BEFORE vs. 30 minutes AFTER
 * each logged rescue (`SABA`) dose. Never fabricates data when no nearby coughs exist.
 */
export function computeInhalerReliefStats(
  events: CoughEvent[],
  inhalerLogs: InhalerLog[],
  profile: PatientProfile,
  nowMs = Date.now()
): InhalerReliefStats {
  const rescueLogs = inhalerLogs.filter((l) => l.doseType === 'rescue');
  const coughs = onlyCoughs(events);
  const WINDOW_MS = 30 * 60_000;

  let pairedDoses = 0;
  let preRateSum = 0;
  let postRateSum = 0;
  const quietMins: number[] = [];

  for (const dose of rescueLogs) {
    const postElapsed = Math.min(WINDOW_MS, nowMs - dose.timestamp);
    // Require at least 10 minutes after the rescue dose before evaluating relief
    if (postElapsed < 10 * 60_000) continue;

    const preEvents = coughs.filter(
      (e) => e.timestamp >= dose.timestamp - WINDOW_MS && e.timestamp < dose.timestamp
    );
    const postEvents = coughs.filter(
      (e) => e.timestamp >= dose.timestamp && e.timestamp <= dose.timestamp + postElapsed
    );
    if (preEvents.length === 0 && postEvents.length === 0) continue;

    const preBouts = clusterIntoBouts(preEvents, profile.sleepStartHour, profile.sleepEndHour).length;
    const postBouts = clusterIntoBouts(postEvents, profile.sleepStartHour, profile.sleepEndHour).length;

    const preRateHr = preBouts / 0.5;
    const postRateHr = postBouts / (postElapsed / 3_600_000);
    pairedDoses += 1;
    preRateSum += preRateHr;
    postRateSum += postRateHr;

    // Estimate minutes until the last post-dose cough settled
    if (postEvents.length > 0) {
      const lastTs = Math.max(...postEvents.map((e) => e.timestamp));
      quietMins.push(Math.max(1, Math.round((lastTs - dose.timestamp) / 60_000)));
    } else if (preEvents.length > 0) {
      quietMins.push(0);
    }
  }

  if (pairedDoses === 0) {
    return {
      pairedDoses: 0,
      totalRescueDoses: rescueLogs.length,
      avgPreBoutsPerHr: null,
      avgPostBoutsPerHr: null,
      reductionPct: null,
      avgQuietMin: null,
    };
  }

  const avgPre = preRateSum / pairedDoses;
  const avgPost = postRateSum / pairedDoses;
  const reductionPct = avgPre > 0 ? Math.round(((avgPre - avgPost) / avgPre) * 100) : null;
  const avgQuietMin =
    quietMins.length > 0 ? Math.round(quietMins.reduce((a, b) => a + b, 0) / quietMins.length) : null;

  return {
    pairedDoses,
    totalRescueDoses: rescueLogs.length,
    avgPreBoutsPerHr: Math.round(avgPre * 10) / 10,
    avgPostBoutsPerHr: Math.round(avgPost * 10) / 10,
    reductionPct,
    avgQuietMin,
  };
}

/**
 * Computes the user's personal acoustic airflow baseline from starred baseline blow tests
 * (or the strongest clean effort if none are explicitly starred yet).
 */
export function computeBlowBaselineScore(blowTests: BlowTestReading[]): number | null {
  if (blowTests.length === 0) return null;
  const starred = blowTests.filter((b) => b.isBaseline);
  if (starred.length > 0) {
    return starred.reduce((s, b) => s + b.airflowScore, 0) / starred.length;
  }
  return Math.max(...blowTests.map((b) => b.airflowScore));
}
