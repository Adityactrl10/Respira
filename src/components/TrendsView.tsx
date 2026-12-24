import { useEffect, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { CloudFog, Droplets, LocateFixed, RefreshCw, Sparkles, Timer } from 'lucide-react';
import {
  computeLaggedCorrelation,
  findBestLag,
  getDailySeries,
  getHourlySeriesToday,
} from '../lib/analytics';
import type { AirQualityForecast, CoughEvent, DailyAirQuality, PatientProfile } from '../types';

interface TrendsViewProps {
  events: CoughEvent[];
  airQuality: DailyAirQuality[];
  forecast: AirQualityForecast | null;
  profile: PatientProfile;
  isFetchingAqi: boolean;
  aqiError: string | null;
  onRefreshAqi: (city: string) => void;
  onUseLiveLocation: () => void;
  onCityChange: (city: string) => void;
}

export function TrendsView({
  events,
  airQuality,
  forecast,
  profile,
  isFetchingAqi,
  aqiError,
  onRefreshAqi,
  onUseLiveLocation,
  onCityChange,
}: TrendsViewProps) {
  const [cityInput, setCityInput] = useState(profile.city);
  const [lagDays, setLagDays] = useState(0);

  useEffect(() => {
    if (profile.city) setCityInput(profile.city);
  }, [profile.city]);

  const aqiMap = new Map(airQuality.map((a) => [a.dateKey, a]));
  const hourly = getHourlySeriesToday(events);
  const weekly = getDailySeries(events, aqiMap, 7, profile);
  const monthly = getDailySeries(events, aqiMap, 30, profile);

  // Lagged correlation
  const lagResult = computeLaggedCorrelation(monthly, lagDays);
  const bestLag = findBestLag(monthly);

  const corrLabel =
    lagResult.correlation === null
      ? 'Insufficient paired data'
      : lagResult.correlation >= 0.6
      ? `Strong positive (r = ${lagResult.correlation})`
      : lagResult.correlation >= 0.3
      ? `Moderate positive (r = ${lagResult.correlation})`
      : lagResult.correlation <= -0.3
      ? `Inverse trend (r = ${lagResult.correlation})`
      : `Weak correlation (r = ${lagResult.correlation})`;

  const bestLagLabel =
    bestLag.correlation !== null && bestLag.correlation !== lagResult.correlation
      ? `Best lag: ${bestLag.lagDays}d (r = ${bestLag.correlation})`
      : null;

  const applyCity = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = cityInput.trim();
    if (!cleaned) return;
    onCityChange(cleaned);
    onRefreshAqi(cleaned);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-white tracking-tight">
            Trends & Environmental Correlation
          </h2>
          <p className="text-sm text-slate-400 mt-0.5">
            Hourly bucketing, bout clustering, PM2.5 & humidity overlay, lagged exposure analysis
          </p>
        </div>

        <form onSubmit={applyCity} className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onUseLiveLocation}
            disabled={isFetchingAqi}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-semibold hover:bg-emerald-500/25 cursor-pointer disabled:opacity-50"
          >
            <LocateFixed className="h-3.5 w-3.5" />
            Use Live Location
          </button>
          <input
            type="text"
            value={cityInput}
            onChange={(e) => setCityInput(e.target.value)}
            placeholder="Or enter city name..."
            className="w-44 sm:w-52 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-cyan-400"
          />
          <button
            type="submit"
            disabled={isFetchingAqi}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 border border-slate-700 text-cyan-300 text-xs font-semibold hover:bg-slate-700 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isFetchingAqi ? 'animate-spin' : ''}`} />
            Update AQI
          </button>
        </form>
      </div>

      {aqiError && (
        <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs">
          {aqiError}
        </div>
      )}

      {/* 48-Hour Predictive Air Quality Forecast */}
      {forecast && (
        <div
          className={`p-4 rounded-2xl border flex flex-wrap items-center justify-between gap-3 ${
            forecast.riskLevel === 'High'
              ? 'bg-rose-500/10 border-rose-500/35'
              : forecast.riskLevel === 'Moderate'
              ? 'bg-amber-500/10 border-amber-500/30'
              : 'bg-emerald-500/10 border-emerald-500/25'
          }`}
        >
          <div>
            <p className="text-sm font-semibold text-white">
              Next 48 Hours Forecast ({forecast.cityLabel}): {forecast.riskLevel} Trigger Risk
            </p>
            <p className="text-xs text-slate-300 mt-0.5">
              Expected peak: <strong>PM2.5 {forecast.peakPm25} µg/m³</strong> (AQI {forecast.peakAqi}) around{' '}
              <strong>
                {new Date(forecast.peakTimeIso).toLocaleString([], {
                  weekday: 'short',
                  hour: 'numeric',
                  minute: '2-digit',
                })}
              </strong>{' '}
              · Avg humidity {forecast.avgHumidity}%
            </p>
          </div>
          <span className="text-[11px] font-mono px-2.5 py-1 rounded-full bg-slate-900/70 border border-slate-700 text-slate-200">
            Open-Meteo 48h
          </span>
        </div>
      )}

      {/* Lag selector + Insight Banner */}
      <div className="p-4 rounded-2xl bg-gradient-to-r from-cyan-500/10 to-indigo-500/10 border border-cyan-500/25 space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <Sparkles className="h-5 w-5 text-cyan-300 shrink-0" />
          <div className="flex-1">
            <p className="text-sm font-semibold text-white">
              PM2.5 → Cough Bouts Correlation:{' '}
              <span className="text-cyan-300">{corrLabel}</span>
              {bestLagLabel && (
                <span className="ml-2 text-xs text-indigo-300 font-normal">· {bestLagLabel}</span>
              )}
            </p>
            <p className="text-xs text-slate-300 mt-0.5">
              {lagDays === 0
                ? `Same-day correlation across ${lagResult.pairedCount} paired days.`
                : `${lagDays}-day lag: today's coughs vs. PM2.5 from ${lagDays} day${lagDays > 1 ? 's' : ''} ago — ${lagResult.pairedCount} pairs.`}
              {' '}Symptoms often follow exposure by 1–3 days.
            </p>
          </div>
        </div>
        {/* Lag selector */}
        <div className="flex items-center gap-3 pt-1">
          <Timer className="h-4 w-4 text-indigo-400 shrink-0" />
          <span className="text-xs text-slate-300 font-medium">Exposure Lag:</span>
          <div className="flex items-center gap-1.5">
            {[0, 1, 2, 3].map((lag) => (
              <button
                key={lag}
                type="button"
                onClick={() => setLagDays(lag)}
                className={`px-2.5 py-1 rounded-lg text-xs font-semibold cursor-pointer transition border ${
                  lagDays === lag
                    ? 'bg-indigo-500/25 border-indigo-400/50 text-indigo-200'
                    : 'bg-slate-800/70 border-slate-700 text-slate-400 hover:text-slate-200'
                }`}
              >
                {lag === 0 ? 'Same day' : `${lag}d lag`}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 30-Day Bouts + PM2.5 + Humidity Overlay */}
      <div className="p-6 rounded-2xl bg-slate-900/75 border border-slate-800">
        <div className="flex items-center justify-between flex-wrap gap-2 mb-4">
          <div className="flex items-center gap-2">
            <CloudFog className="h-4 w-4 text-cyan-400" />
            <h3 className="text-base font-semibold text-white">
              30-Day Cough Bouts vs. PM2.5 & Humidity
            </h3>
          </div>
          <div className="flex items-center gap-4 text-[11px] text-slate-400">
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-sm bg-cyan-400" /> Bouts
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-0.5 w-4 bg-amber-400" /> PM2.5
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-0.5 w-4 bg-sky-400 opacity-70" style={{ borderTop: '2px dashed' }} /> Humidity %
            </span>
          </div>
        </div>
        <div className="h-72 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={monthly} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
              <XAxis dataKey="label" tick={{ fill: '#94a3b8', fontSize: 11 }} interval={3} />
              <YAxis yAxisId="left" tick={{ fill: '#94a3b8', fontSize: 11 }} />
              <YAxis yAxisId="right" orientation="right" tick={{ fill: '#f59e0b', fontSize: 11 }} />
              <YAxis yAxisId="humidity" orientation="right" domain={[0, 100]} hide />
              <Tooltip
                contentStyle={{
                  backgroundColor: '#0f172a',
                  borderColor: '#334155',
                  borderRadius: '12px',
                  fontSize: '12px',
                }}
              />
              <Bar yAxisId="left" dataKey="bouts" name="Cough Bouts" fill="#22d3ee" radius={[4, 4, 0, 0]} />
              <Line
                yAxisId="right"
                type="monotone"
                dataKey="pm25"
                name="PM2.5 (µg/m³)"
                stroke="#f59e0b"
                strokeWidth={2.5}
                dot={false}
              />
              <Line
                yAxisId="humidity"
                type="monotone"
                dataKey={(d: { dateKey: string }) => {
                  const aq = aqiMap.get(d.dateKey);
                  return aq?.humidity ?? null;
                }}
                name="Humidity (%)"
                stroke="#38bdf8"
                strokeWidth={1.8}
                strokeDasharray="4 2"
                dot={false}
              />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Hourly + Weekly Split */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="p-6 rounded-2xl bg-slate-900/75 border border-slate-800">
          <h3 className="text-base font-semibold text-white mb-1">Hourly Coughs (Today)</h3>
          <p className="text-xs text-slate-400 mb-4">Exact hour-aligned buckets (00:00–23:59)</p>
          <div className="h-60 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={hourly} margin={{ top: 5, right: 5, left: -18, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                <XAxis dataKey="label" tick={{ fill: '#94a3b8', fontSize: 10 }} interval={2} />
                <YAxis tick={{ fill: '#94a3b8', fontSize: 11 }} allowDecimals={false} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#0f172a',
                    borderColor: '#334155',
                    borderRadius: '12px',
                    fontSize: '12px',
                  }}
                />
                <Bar dataKey="coughs" name="Coughs" fill="#818cf8" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="p-6 rounded-2xl bg-slate-900/75 border border-slate-800">
          <h3 className="text-base font-semibold text-white mb-1">
            Past 7 Days (Daytime vs. Nighttime)
          </h3>
          <p className="text-xs text-slate-400 mb-4">
            Night window: {profile.sleepStartHour}:00–0{profile.sleepEndHour}:00
          </p>
          <div className="h-60 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={weekly.map((d) => ({
                  ...d,
                  daytimeCoughs: Math.max(0, d.coughs - d.nighttimeCoughs),
                }))}
                margin={{ top: 5, right: 5, left: -18, bottom: 0 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                <XAxis dataKey="label" tick={{ fill: '#94a3b8', fontSize: 11 }} />
                <YAxis tick={{ fill: '#94a3b8', fontSize: 11 }} allowDecimals={false} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#0f172a',
                    borderColor: '#334155',
                    borderRadius: '12px',
                    fontSize: '12px',
                  }}
                />
                <Bar dataKey="daytimeCoughs" stackId="a" name="Daytime Coughs" fill="#38bdf8" radius={[0, 0, 0, 0]} />
                <Bar dataKey="nighttimeCoughs" stackId="a" name="Nighttime Coughs" fill="#a78bfa" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Humidity note */}
      <div className="flex items-center gap-2 text-xs text-slate-500">
        <Droplets className="h-3.5 w-3.5" />
        Humidity data sourced from Open-Meteo (free, no key). High humidity can increase mucus viscosity and trigger cough in some patients.
      </div>
    </div>
  );
}
