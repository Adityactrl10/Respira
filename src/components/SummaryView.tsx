import { useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CloudFog,
  LocateFixed,
  Mic,
  Moon,
  RefreshCw,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import {
  buildPeriodReports,
  clusterIntoBouts,
  computeFlareRisk,
  detectRedFlags,
  getCalendarAverages,
  latestAirQuality,
  startOfLocalDay,
  toLocalDateKey,
} from '../lib/analytics';
import { formatSleepWindow, hasProfile } from '../lib/seedData';
import { describeAqi } from '../lib/aqi';
import type {
  CheckInEntry,
  CoughEvent,
  DailyAirQuality,
  NavTab,
  PatientProfile,
  VitalsReading,
} from '../types';

interface SummaryViewProps {
  events: CoughEvent[];
  checkIns: CheckInEntry[];
  airQuality: DailyAirQuality[];
  vitals: VitalsReading[];
  profile: PatientProfile;
  isFetchingAqi: boolean;
  aqiError: string | null;
  onRefreshAqi: (city: string) => void;
  onUseLiveLocation: () => void;
  onNavigate: (tab: NavTab) => void;
  onClearData: () => void;
  onDeleteBout: (startTime: number, endTime: number) => void;
}

export function SummaryView({
  events,
  checkIns,
  airQuality,
  vitals,
  profile,
  isFetchingAqi,
  aqiError,
  onRefreshAqi,
  onUseLiveLocation,
  onNavigate,
  onClearData,
  onDeleteBout,
}: SummaryViewProps) {
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const { todayCount, weekAvgPerDay, monthAvgPerDay } = getCalendarAverages(events);
  const reports = buildPeriodReports(events, profile);
  const flareRisk = computeFlareRisk(events, airQuality, checkIns, profile, new Date(), vitals);
  const alerts = detectRedFlags(events, airQuality, checkIns, profile, new Date(), vitals);

  const todayStart = startOfLocalDay().getTime();
  const todayBouts = clusterIntoBouts(
    events.filter((e) => e.timestamp >= todayStart),
    profile.sleepStartHour,
    profile.sleepEndHour
  );

  const latestAqi = latestAirQuality(airQuality);
  const aqiIsLive = !!latestAqi && latestAqi.dateKey === toLocalDateKey(new Date());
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

  const exportBackup = () => {
    const backup = {
      exportedAt: new Date().toISOString(),
      profile,
      events,
      checkIns,
      airQuality,
      vitals,
    };
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'respira-backup.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
            {hasProfile(profile) ? `Good to see you, ${profile.name.split(' ')[0]}` : 'Welcome to Respira'}
          </h2>
          <p className="mt-1 text-sm text-slate-400">
            {hasProfile(profile) ? (
              <>{profile.condition || 'Respiratory monitoring'} · Sleep window {formatSleepWindow(profile)}</>
            ) : (
              <>Profile not set yet. <button onClick={() => onNavigate('profile')} className="text-cyan-300 underline cursor-pointer">Add your profile</button> so the Doctor Brief shows your name.</>
            )}
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            onClick={() => onNavigate('tracker')}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 text-white text-sm font-semibold shadow-lg shadow-cyan-500/25 hover:brightness-110 transition cursor-pointer"
          >
            <Mic className="h-4 w-4" />
            Start Live Tracking
          </button>
          <button
            onClick={() => setShowClearConfirm(true)}
            title="Clear all locally stored readings"
            className="px-3 py-2.5 rounded-xl bg-slate-800/80 border border-slate-700 text-slate-300 text-xs font-medium hover:bg-slate-700/80 transition cursor-pointer"
          >
            Clear Data
          </button>
        </div>
      </div>

      {showClearConfirm && (
        <div className="p-5 rounded-2xl bg-rose-500/10 border border-rose-500/40 space-y-3" role="alertdialog" aria-label="Confirm delete all data">
          <p className="text-sm font-semibold text-white">Delete all readings? This cannot be undone.</p>
          <p className="text-xs text-slate-300">
            All cough events, check-ins, air-quality history and vitals scans on this device will be deleted. Your profile is kept.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              onClick={exportBackup}
              className="px-4 py-2 rounded-xl bg-slate-800 border border-slate-600 text-slate-100 text-xs font-semibold hover:bg-slate-700 cursor-pointer"
            >
              Export backup first
            </button>
            <button
              onClick={() => setShowClearConfirm(false)}
              className="px-4 py-2 rounded-xl bg-slate-800 border border-slate-600 text-slate-100 text-xs font-semibold hover:bg-slate-700 cursor-pointer"
            >
              Cancel
            </button>
            <button
              onClick={() => { setShowClearConfirm(false); onClearData(); }}
              className="px-4 py-2 rounded-xl bg-rose-600 text-white text-xs font-semibold hover:bg-rose-500 cursor-pointer"
            >
              Yes, delete all
            </button>
          </div>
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
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        {/* Today Coughs */}
        <div className="p-5 rounded-2xl bg-slate-900/75 border border-slate-800 hover:border-slate-700 transition">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium uppercase tracking-wider text-slate-400">
              Today’s Coughs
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
            7-Day Avg / Day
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
              Nocturnal Share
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

        {/* Live AQI Card */}
        <div className="p-5 rounded-2xl bg-slate-900/75 border border-slate-800 hover:border-slate-700 transition">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium uppercase tracking-wider text-slate-400">
              {aqiIsLive ? 'Live Air Quality' : 'Air Quality'}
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
          {latestAqi && !aqiIsLive && (
            <p className="mt-1.5 text-[11px] text-amber-300">Last updated: {latestAqi.dateKey}. Tap Refresh or GPS for today.</p>
          )}
          {latestAqi && aqiIsLive && (
            <p className="mt-1.5 text-[11px] text-slate-500">Updated today ({latestAqi.dateKey})</p>
          )}
          <p className="mt-1.5 text-[11px] text-slate-500 leading-snug">
            GPS is used only when you tap it. Your location is sent to Open-Meteo and BigDataCloud to get air quality. Audio never leaves your phone.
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
              <h3 className="text-base font-semibold text-white">Flare-Up Early Warning Score</h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Blends 3-day bout acceleration, nocturnal ratio, PM2.5, and symptom burden
              </p>
            </div>
            <div className="text-right">
              {flareRisk.hasEnoughData ? (
                <>
                  <div className="text-3xl font-bold text-white tabular-nums">
                    {flareRisk.score}
                    <span className="text-base font-normal text-slate-500">/100</span>
                  </div>
                  <span className={`text-xs font-semibold ${riskColor.split(' ').pop()}`}>
                    {flareRisk.level} Risk
                  </span>
                </>
              ) : (
                <div className="text-base font-semibold text-slate-300">Not enough data yet</div>
              )}
            </div>
          </div>

          <div className="mt-4 h-3 w-full rounded-full bg-slate-800 overflow-hidden">
            <div
              className={`h-full rounded-full bg-gradient-to-r ${riskColor
                .split(' ')
                .slice(0, 2)
                .join(' ')} transition-all duration-700`}
              style={{ width: `${flareRisk.hasEnoughData ? flareRisk.score : 0}%` }}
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
              onClick={() => onNavigate('trends')}
              className="text-xs text-cyan-400 hover:text-cyan-300 cursor-pointer"
            >
              View trends →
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
                    <span className="flex items-center gap-2">
                      <span className="text-xs font-mono text-cyan-300">
                        {Math.round(bout.peakConfidence * 100)}% peak
                      </span>
                      <button
                        onClick={() => onDeleteBout(bout.startTime, bout.endTime)}
                        title="Delete this bout (wrong detection)"
                        className="text-[11px] px-2 py-1 rounded-lg bg-slate-900 border border-slate-600 text-slate-300 hover:text-rose-300 hover:border-rose-500/50 cursor-pointer"
                      >
                        Delete
                      </button>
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
