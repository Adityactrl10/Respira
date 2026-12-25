import {
  AlertTriangle,
  ArrowRight,
  CloudFog,
  Clock,
  LocateFixed,
  Mic,
  Moon,
  Phone,
  RefreshCw,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import {
  buildPeriodReports,
  clusterIntoBouts,
  computeActionPlanStatus,
  computeCoughFreeGaps,
  computeFlareRisk,
  detectRedFlags,
  getCalendarAverages,
  startOfLocalDay,
} from '../lib/analytics';
import { describeAqi } from '../lib/aqi';
import { STRINGS, type Lang } from '../lib/i18n';
import type {
  AirQualityForecast,
  CheckInEntry,
  CoughEvent,
  DailyAirQuality,
  InhalerLog,
  NavTab,
  PatientProfile,
  PeakFlowReading,
  VitalsReading,
} from '../types';

interface SummaryViewProps {
  events: CoughEvent[];
  checkIns: CheckInEntry[];
  airQuality: DailyAirQuality[];
  vitals: VitalsReading[];
  profile: PatientProfile;
  inhalerLogs: InhalerLog[];
  peakFlows: PeakFlowReading[];
  forecast: AirQualityForecast | null;
  isFetchingAqi: boolean;
  aqiError: string | null;
  lang: Lang;
  onRefreshAqi: (city: string) => void;
  onUseLiveLocation: () => void;
  onNavigate: (tab: NavTab) => void;
  onClearData: () => void;
}

export function SummaryView({
  events,
  checkIns,
  airQuality,
  vitals,
  profile,
  inhalerLogs,
  peakFlows,
  forecast,
  isFetchingAqi,
  aqiError,
  lang,
  onRefreshAqi,
  onUseLiveLocation,
  onNavigate,
  onClearData,
}: SummaryViewProps) {
  const t = STRINGS[lang];
  const { todayCount, weekAvgPerDay, monthAvgPerDay } = getCalendarAverages(events);
  const reports = buildPeriodReports(events, profile);
  const flareRisk = computeFlareRisk(events, airQuality, checkIns, profile, new Date(), vitals, inhalerLogs);
  const alerts = detectRedFlags(events, airQuality, checkIns, profile, new Date(), vitals, inhalerLogs);
  const actionPlan = computeActionPlanStatus(flareRisk, checkIns, inhalerLogs, peakFlows, profile);
  const zoneText = t.zones[actionPlan.zone];

  const todayStart = startOfLocalDay().getTime();
  const todayBouts = clusterIntoBouts(
    events.filter((e) => e.timestamp >= todayStart),
    profile.sleepStartHour,
    profile.sleepEndHour
  );

  // Clamp window end to `now` so future hours of today aren't counted as a fake cough-free lull
  const { longestGapMin } = computeCoughFreeGaps(
    events,
    todayStart,
    Math.min(Date.now(), todayStart + 86_400_000)
  );

  const latestAqi = airQuality[airQuality.length - 1];
  const aqiMeta = latestAqi ? describeAqi(latestAqi.usAqi) : null;

  const riskColor =
    flareRisk.level === 'High'
      ? 'from-rose-500 to-orange-500 text-rose-300'
      : flareRisk.level === 'Elevated'
      ? 'from-amber-400 to-orange-500 text-amber-300'
      : flareRisk.level === 'Moderate'
      ? 'from-cyan-400 to-blue-500 text-cyan-300'
      : 'from-emerald-400 to-teal-500 text-emerald-300';

  const dailyDelta = reports.daily.percentageChange;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
            {t.greeting}, {profile.name.split(' ')[0]}
          </h2>
          <p className="mt-1 text-sm text-slate-400">
            {profile.condition} · Sleep window {profile.sleepStartHour}:00–0{profile.sleepEndHour}:00
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            onClick={() => onNavigate('tracker')}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 text-white text-sm font-semibold shadow-lg shadow-cyan-500/25 hover:brightness-110 transition cursor-pointer"
          >
            <Mic className="h-4 w-4" />
            {t.startLiveTracking}
          </button>
          <button
            onClick={onClearData}
            title="Clear all locally stored readings"
            className="px-3 py-2.5 rounded-xl bg-slate-800/80 border border-slate-700 text-slate-300 text-xs font-medium hover:bg-slate-700/80 transition cursor-pointer"
          >
            {t.clearData}
          </button>
        </div>
      </div>

      {/* Green / Yellow / Red Clinical Asthma Action Plan + ACT Score */}
      <div
        className={`p-5 rounded-2xl border space-y-3 ${
          actionPlan.zone === 'red'
            ? 'bg-rose-500/10 border-rose-500/40'
            : actionPlan.zone === 'yellow'
            ? 'bg-amber-500/10 border-amber-500/35'
            : 'bg-emerald-500/10 border-emerald-500/30'
        }`}
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <ShieldCheck
              className={`h-5 w-5 mt-0.5 shrink-0 ${
                actionPlan.zone === 'red'
                  ? 'text-rose-400'
                  : actionPlan.zone === 'yellow'
                  ? 'text-amber-300'
                  : 'text-emerald-400'
              }`}
            />
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-bold text-white">{zoneText.label}</span>
                {actionPlan.actScore !== null && (
                  <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-slate-900/70 border border-slate-700 text-slate-200">
                    ACT: {actionPlan.actScore}/25 · {actionPlan.actLabel}
                  </span>
                )}
                {actionPlan.latestPefPct !== null && (
                  <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-slate-900/70 border border-slate-700 text-slate-200">
                    PEF: {actionPlan.latestPefPct}% best
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-300 mt-0.5">{zoneText.headline}</p>
            </div>
          </div>

          {profile.emergencyContact && actionPlan.zone !== 'green' && (
            <a
              href={`tel:${profile.emergencyContact.replace(/\s+/g, '')}`}
              className="shrink-0 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-rose-500 hover:bg-rose-600 text-white text-xs font-semibold transition"
            >
              <Phone className="h-3.5 w-3.5" />
              {t.callEmergency}
            </a>
          )}
        </div>
        <ul className="grid sm:grid-cols-2 gap-1.5 pt-1 text-xs text-slate-300">
          {zoneText.steps.map((step, i) => (
            <li key={i} className="flex items-start gap-2">
              <span className="mt-1.5 h-1.5 w-1.5 rounded-full bg-current opacity-60 shrink-0" />
              {step}
            </li>
          ))}
        </ul>
      </div>

      {/* Safe Outdoor Window Optimizer + 48-Hour Predictive Pollution Warning */}
      {forecast && (forecast.bestWindow || forecast.riskLevel !== 'Low') && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          {forecast.bestWindow && (
            <div className="p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-emerald-300">
                  Best Outdoor Window (Next 24h)
                </p>
                <p className="text-sm font-semibold text-white mt-0.5">
                  {new Date(forecast.bestWindow.startIso).toLocaleTimeString([], {
                    hour: 'numeric',
                    minute: '2-digit',
                  })}{' '}
                  –{' '}
                  {new Date(forecast.bestWindow.endIso).toLocaleTimeString([], {
                    hour: 'numeric',
                    minute: '2-digit',
                  })}
                </p>
                <p className="text-xs text-slate-300 mt-0.5">
                  Avg PM2.5 <strong>{forecast.bestWindow.avgPm25} µg/m³</strong> · AQI{' '}
                  {forecast.bestWindow.avgAqi} · Humidity {forecast.bestWindow.avgHumidity}% in{' '}
                  {forecast.cityLabel}
                </p>
              </div>
              <button
                onClick={() => {
                  document.getElementById('trends-section')?.scrollIntoView({ behavior: 'smooth' });
                }}
                className="shrink-0 inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1.5 rounded-lg bg-slate-900/70 border border-slate-700 text-slate-100 hover:bg-slate-800 cursor-pointer"
              >
                Trends
                <ArrowRight className="h-3 w-3" />
              </button>
            </div>
          )}

          {forecast.worstWindow && (
            <div className="p-4 rounded-2xl bg-indigo-500/10 border border-indigo-400/30 flex items-start gap-3">
              <CloudFog className="h-5 w-5 text-indigo-300 mt-0.5 shrink-0" />
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-indigo-300">
                  {forecast.riskLevel !== 'Low'
                    ? `Avoid Outdoor Exposure · ${forecast.riskLevel} Risk`
                    : 'Highest PM2.5 Window (Next 24h)'}
                </p>
                <p className="text-sm font-semibold text-white mt-0.5">
                  {new Date(forecast.worstWindow.startIso).toLocaleTimeString([], {
                    hour: 'numeric',
                    minute: '2-digit',
                  })}{' '}
                  –{' '}
                  {new Date(forecast.worstWindow.endIso).toLocaleTimeString([], {
                    hour: 'numeric',
                    minute: '2-digit',
                  })}{' '}
                  (PM2.5 {forecast.worstWindow.avgPm25} µg/m³)
                </p>
                <p className="text-xs text-slate-300 mt-0.5">
                  AQI {forecast.worstWindow.avgAqi} · Humidity {forecast.worstWindow.avgHumidity}% — keep windows shut &amp; carry rescue inhaler.
                </p>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Red-Flag Alerts */}
      {alerts.length > 0 && (
        <div className="grid gap-3">
          {alerts.slice(0, 2).map((alert) => (
            <div
              key={alert.id}
              className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-2xl border ${
                alert.severity === 'critical'
                  ? 'bg-rose-500/10 border-rose-500/35'
                  : 'bg-amber-500/10 border-amber-500/30'
              }`}
            >
              <div className="flex items-start gap-3">
                <AlertTriangle
                  className={`h-5 w-5 mt-0.5 shrink-0 ${
                    alert.severity === 'critical' ? 'text-rose-400' : 'text-amber-400'
                  }`}
                />
                <div>
                  <p className="text-sm font-semibold text-white">{alert.title}</p>
                  <p className="text-xs text-slate-300 mt-0.5">{alert.detail}</p>
                  <p className="text-xs text-slate-400 mt-1">{alert.recommendation}</p>
                </div>
              </div>
              <button
                onClick={() => onNavigate('report')}
                className="shrink-0 inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-2 rounded-lg bg-slate-900/70 border border-slate-700 text-slate-100 hover:bg-slate-800 cursor-pointer"
              >
                Doctor Brief
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Top Metrics Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-4">
        {/* Today Coughs */}
        <div className="p-5 rounded-2xl bg-slate-900/75 border border-slate-800 hover:border-slate-700 transition">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium uppercase tracking-wider text-slate-400">
              {t.cards.todayCoughs}
            </span>
            <span
              className={`inline-flex items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded-full ${
                dailyDelta > 0
                  ? 'bg-orange-500/15 text-orange-300'
                  : 'bg-emerald-500/15 text-emerald-300'
              }`}
            >
              {dailyDelta > 0 ? (
                <TrendingUp className="h-3 w-3" />
              ) : (
                <TrendingDown className="h-3 w-3" />
              )}
              {dailyDelta > 0 ? `+${dailyDelta}%` : `${dailyDelta}%`}
            </span>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-4xl font-bold text-white tabular-nums">{todayCount}</span>
            <span className="text-sm text-slate-400">coughs</span>
          </div>
          <p className="mt-2 text-xs text-slate-400">
            Clustered into <span className="text-cyan-300 font-semibold">{todayBouts.length}</span>{' '}
            distinct bouts today (8s gap rule)
          </p>
        </div>

        {/* 7-Day & 30-Day Averages */}
        <div className="p-5 rounded-2xl bg-slate-900/75 border border-slate-800 hover:border-slate-700 transition">
          <span className="text-xs font-medium uppercase tracking-wider text-slate-400">
            {t.cards.weekAvg}
          </span>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-4xl font-bold text-white tabular-nums">{weekAvgPerDay}</span>
            <span className="text-sm text-slate-400">coughs/day</span>
          </div>
          <p className="mt-2 text-xs text-slate-400">
            30-day avg: <span className="text-slate-200 font-medium">{monthAvgPerDay}/day</span>{' '}
            (full calendar days)
          </p>
        </div>

        {/* Nighttime Ratio */}
        <div className="p-5 rounded-2xl bg-slate-900/75 border border-slate-800 hover:border-slate-700 transition">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium uppercase tracking-wider text-slate-400">
              {t.cards.nocturnalShare}
            </span>
            <Moon className="h-4 w-4 text-indigo-400" />
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-4xl font-bold text-white tabular-nums">
              {reports.weekly.nighttimeSharePct}%
            </span>
            <span className="text-sm text-slate-400">overnight</span>
          </div>
          <p className="mt-2 text-xs text-slate-400 truncate">
            Peak: <span className="text-indigo-300 font-medium">{reports.daily.peakWindow}</span>
          </p>
        </div>

        {/* Cough-Free Lull */}
        <div className="p-5 rounded-2xl bg-slate-900/75 border border-slate-800 hover:border-slate-700 transition">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium uppercase tracking-wider text-slate-400">
              {t.cards.longestLull}
            </span>
            <Clock className="h-4 w-4 text-emerald-400" />
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-4xl font-bold text-white tabular-nums">
              {longestGapMin >= 60
                ? `${Math.floor(longestGapMin / 60)}h ${longestGapMin % 60}m`
                : `${longestGapMin}m`}
            </span>
          </div>
          <p className="mt-2 text-xs text-slate-400">
            Cough-free gap · longer = better treatment response
          </p>
        </div>

        {/* Live AQI Card */}
        <div className="p-5 rounded-2xl bg-slate-900/75 border border-slate-800 hover:border-slate-700 transition">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium uppercase tracking-wider text-slate-400">
              {t.cards.liveAqi}
            </span>
            <div className="flex items-center gap-2">
              <button
                onClick={onUseLiveLocation}
                disabled={isFetchingAqi}
                title="Detect my current GPS location"
                className="inline-flex items-center gap-1 text-[11px] text-emerald-400 hover:text-emerald-300 cursor-pointer disabled:opacity-50"
              >
                <LocateFixed className="h-3 w-3" />
                GPS
              </button>
              <button
                onClick={() => (profile.city ? onRefreshAqi(profile.city) : onUseLiveLocation())}
                disabled={isFetchingAqi}
                className="inline-flex items-center gap-1 text-[11px] text-cyan-400 hover:text-cyan-300 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${isFetchingAqi ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            </div>
          </div>
          <div className="mt-3 flex items-baseline gap-2.5">
            <span className={`text-4xl font-bold tabular-nums ${aqiMeta?.colorClass ?? 'text-white'}`}>
              {latestAqi ? Math.round(latestAqi.usAqi) : '--'}
            </span>
            <span className="text-xs text-slate-400" title="Standard 0–500 EPA Air Quality Index scale">
              AQI
            </span>
            {aqiMeta && (
              <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${aqiMeta.badgeClass}`}>
                {aqiMeta.label}
              </span>
            )}
          </div>
          <p className="mt-2 text-xs text-slate-400 flex items-center gap-1.5">
            <CloudFog className="h-3.5 w-3.5 text-slate-500 shrink-0" />
            <span className="truncate">
              PM2.5: {latestAqi ? `${Math.round(latestAqi.pm25)} µg/m³` : '--'} ·{' '}
              {latestAqi?.cityLabel || profile.city || 'Tap GPS for live location'}
            </span>
          </p>
          {aqiError && (
            <p className="mt-1.5 text-[10px] text-amber-300 leading-snug">{aqiError}</p>
          )}
        </div>
      </div>

      {/* Flare Risk Score + Recent Bouts */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-4">
        {/* Flare Risk */}
        <div className="lg:col-span-3 p-6 rounded-2xl bg-slate-900/75 border border-slate-800">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h3 className="text-base font-semibold text-white">{t.cards.flareRisk}</h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Blends 3-day bout acceleration, nocturnal ratio, PM2.5, and symptom burden
              </p>
            </div>
            <div className="text-right">
              <div className="text-3xl font-bold text-white tabular-nums">
                {flareRisk.score}
                <span className="text-base font-normal text-slate-500">/100</span>
              </div>
              <span className={`text-xs font-semibold ${riskColor.split(' ').pop()}`}>
                {flareRisk.level} Risk
              </span>
            </div>
          </div>

          <div className="mt-4 h-3 w-full rounded-full bg-slate-800 overflow-hidden">
            <div
              className={`h-full rounded-full bg-gradient-to-r ${riskColor
                .split(' ')
                .slice(0, 2)
                .join(' ')} transition-all duration-700`}
              style={{ width: `${flareRisk.score}%` }}
            />
          </div>

          <ul className="mt-5 space-y-2">
            {flareRisk.reasons.map((r, idx) => (
              <li key={idx} className="flex items-start gap-2.5 text-sm text-slate-300">
                <span className="mt-1.5 h-1.5 w-1.5 rounded-full bg-cyan-400 shrink-0" />
                {r}
              </li>
            ))}
          </ul>
        </div>

        {/* Today's Bouts Timeline */}
        <div className="lg:col-span-2 p-6 rounded-2xl bg-slate-900/75 border border-slate-800 flex flex-col">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-semibold text-white">Recent Cough Bouts</h3>
            <button
              onClick={() => {
                document.getElementById('trends-section')?.scrollIntoView({ behavior: 'smooth' });
              }}
              className="text-xs text-cyan-400 hover:text-cyan-300 cursor-pointer"
            >
              View trends ↓
            </button>
          </div>
          <div className="mt-4 space-y-2.5 flex-1">
            {todayBouts.length === 0 ? (
              <p className="text-sm text-slate-400 py-8 text-center">
                No cough bouts recorded today yet.
              </p>
            ) : (
              todayBouts
                .slice(-5)
                .reverse()
                .map((bout) => (
                  <div
                    key={bout.id}
                    className="flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-slate-800/60 border border-slate-700/50"
                  >
                    <div>
                      <p className="text-sm font-medium text-white">
                        {bout.eventCount} {bout.eventCount === 1 ? 'cough' : 'coughs'}
                        {bout.isNighttime && (
                          <span className="ml-2 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300">
                            Night
                          </span>
                        )}
                      </p>
                      <p className="text-xs text-slate-400">
                        {new Date(bout.startTime).toLocaleTimeString([], {
                          hour: 'numeric',
                          minute: '2-digit',
                          second: '2-digit',
                        })}
                      </p>
                    </div>
                    <span className="text-xs font-mono text-cyan-300">
                      {Math.round(bout.peakConfidence * 100)}% peak
                    </span>
                  </div>
                ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
