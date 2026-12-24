import { Download, FileJson, Printer, Wind } from 'lucide-react';
import {
  buildPeriodReports,
  computeActionPlanStatus,
  computeFlareRisk,
  computePearsonCorrelation,
  detectRedFlags,
  detectRescueOveruse,
  getDailySeries,
  getWeeklyDoseCounts,
} from '../lib/analytics';
import { buildFhirR4Bundle } from '../lib/fhir';
import type {
  CheckInEntry,
  CoughEvent,
  DailyAirQuality,
  InhalerLog,
  PatientProfile,
  PeakFlowReading,
  VitalsReading,
} from '../types';

interface ReportViewProps {
  events: CoughEvent[];
  checkIns: CheckInEntry[];
  airQuality: DailyAirQuality[];
  vitals: VitalsReading[];
  profile: PatientProfile;
  inhalerLogs: InhalerLog[];
  peakFlows: PeakFlowReading[];
}

export function ReportView({ events, checkIns, airQuality, vitals, profile, inhalerLogs, peakFlows }: ReportViewProps) {
  const reports = buildPeriodReports(events, profile);
  const flareRisk = computeFlareRisk(events, airQuality, checkIns, profile, new Date(), vitals, inhalerLogs);
  const alerts = detectRedFlags(events, airQuality, checkIns, profile, new Date(), vitals, inhalerLogs);
  const actionPlan = computeActionPlanStatus(flareRisk, checkIns, inhalerLogs, peakFlows, profile);
  const latestCheckIn = [...checkIns].sort((a, b) => b.timestamp - a.timestamp)[0];
  const latestVitals = [...vitals].sort((a, b) => b.timestamp - a.timestamp)[0];
  const latestPef = [...peakFlows].sort((a, b) => b.timestamp - a.timestamp)[0];
  const { overused, rescueCount } = detectRescueOveruse(inhalerLogs);
  const { controllerCount } = getWeeklyDoseCounts(inhalerLogs);

  const aqiMap = new Map(airQuality.map((a) => [a.dateKey, a]));
  const monthly = getDailySeries(events, aqiMap, 30, profile);
  const paired = monthly.filter((d) => d.pm25 !== null);
  const corr = computePearsonCorrelation(
    paired.map((d) => d.pm25 as number),
    paired.map((d) => d.bouts)
  );

  // Tally triggers across check-ins
  const triggerCounts = new Map<string, number>();
  for (const ci of checkIns) {
    for (const tr of ci.triggers) {
      triggerCounts.set(tr, (triggerCounts.get(tr) ?? 0) + 1);
    }
  }
  const topTriggers = [...triggerCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4);

  const exportCsv = () => {
    const header = 'date,coughs,bouts,nighttime_coughs,pm25,us_aqi\n';
    const rows = monthly
      .map(
        (d) =>
          `${d.dateKey},${d.coughs},${d.bouts},${d.nighttimeCoughs},${d.pm25 ?? ''},${d.usAqi ?? ''}`
      )
      .join('\n');
    const blob = new Blob([header + rows], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `respira-30day-summary.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportFhir = () => {
    const bundle = buildFhirR4Bundle({
      profile,
      events,
      vitals,
      checkIns,
      inhalerLogs,
      peakFlows,
      airQuality,
    });
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/fhir+json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'respira-fhir-r4-bundle.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const generatedDate = new Date().toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });

  return (
    <div className="space-y-6">
      {/* Action Bar */}
      <div className="no-print flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-white tracking-tight">
            1-Page Clinician Visit Brief
          </h2>
          <p className="text-sm text-slate-400 mt-0.5">
            Print-optimized SOAP-style summary built for a 30-second doctor review
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            onClick={exportFhir}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-500/20 border border-indigo-400/40 text-indigo-200 text-sm font-medium hover:bg-indigo-500/30 transition cursor-pointer"
          >
            <FileJson className="h-4 w-4" />
            Export FHIR R4
          </button>
          <button
            onClick={exportCsv}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-800 border border-slate-700 text-slate-200 text-sm font-medium hover:bg-slate-700 transition cursor-pointer"
          >
            <Download className="h-4 w-4" />
            Export CSV
          </button>
          <button
            onClick={() => window.print()}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 text-white text-sm font-semibold shadow-lg shadow-cyan-500/20 hover:brightness-110 transition cursor-pointer"
          >
            <Printer className="h-4 w-4" />
            Print / Save PDF
          </button>
        </div>
      </div>

      {/* Printable Clinical Sheet */}
      <article className="print-sheet bg-white text-slate-900 rounded-2xl p-6 sm:p-8 shadow-xl border border-slate-200 space-y-6 max-w-4xl">
        {/* Letterhead */}
        <header className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4 pb-5 border-b-2 border-slate-900">
          <div>
            <div className="flex items-center gap-2 text-cyan-700">
              <Wind className="h-5 w-5 stroke-[2.5]" />
              <span className="text-sm font-bold tracking-wider uppercase">Respira Clinical Brief</span>
            </div>
            <h1 className="text-2xl font-bold mt-1 text-slate-900">{profile.name}</h1>
            <p className="text-xs text-slate-600 mt-0.5">
              Age {profile.age} · Primary Focus: {profile.condition} · Location: {profile.city || 'Not set'}
            </p>
          </div>
          <div className="sm:text-right text-xs text-slate-600 space-y-0.5">
            <p className="font-semibold text-slate-900">Generated {generatedDate}</p>
            <p>Sleep window: {profile.sleepStartHour}:00 – 0{profile.sleepEndHour}:00</p>
            <p>Source: On-device audio screening (local only)</p>
          </div>
        </header>

        {/* Period Comparison Cards */}
        <section>
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-3">
            O — Objective Cough Metrics
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {[reports.daily, reports.weekly, reports.monthly].map((r) => (
              <div
                key={r.title}
                className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-1"
              >
                <p className="text-[11px] font-semibold text-slate-500 uppercase">{r.title}</p>
                <p className="text-2xl font-bold text-slate-900">
                  {r.currentCount}{' '}
                  <span className="text-xs font-normal text-slate-500">
                    coughs ({r.currentBouts} bouts)
                  </span>
                </p>
                <p
                  className={`text-xs font-semibold ${
                    r.percentageChange > 0 ? 'text-orange-600' : 'text-emerald-700'
                  }`}
                >
                  {r.percentageChange > 0 ? `↑ +${r.percentageChange}%` : `↓ ${r.percentageChange}%`}{' '}
                  vs prior period ({r.previousCount})
                </p>
                <p className="text-[11px] text-slate-600">
                  Peak: <strong>{r.peakWindow}</strong>
                </p>
                <p className="text-[11px] text-slate-600">
                  Nocturnal share: <strong>{r.nighttimeSharePct}%</strong>
                </p>
              </div>
            ))}
          </div>
        </section>

        {/* Subjective + Assessment */}
        <section className="grid grid-cols-1 sm:grid-cols-2 gap-5">
          <div className="space-y-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
              S — Subjective Check-In Summary
            </h3>
            {latestCheckIn ? (
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700 space-y-1.5">
                <p>
                  <strong>Latest check-in:</strong>{' '}
                  {new Date(latestCheckIn.timestamp).toLocaleDateString()}
                </p>
                <p>
                  Bouts: <strong>{latestCheckIn.frequencyScore}/5</strong> · Sleep impact:{' '}
                  <strong>{latestCheckIn.sleepDisruptionScore}/5</strong> · Daily tasks:{' '}
                  <strong>{latestCheckIn.dailyTaskImpactScore}/5</strong>
                </p>
                <p>
                  Medication logged:{' '}
                  <strong>{latestCheckIn.tookMedication ? 'Yes' : 'No'}</strong>
                </p>
                {topTriggers.length > 0 && (
                  <p>
                    <strong>Frequent triggers:</strong>{' '}
                    {topTriggers.map(([t, count]) => `${t} (${count}×)`).join(', ')}
                  </p>
                )}
                {latestCheckIn.notes && (
                  <p className="italic text-slate-600 pt-1">“{latestCheckIn.notes}”</p>
                )}
              </div>
            ) : (
              <p className="text-xs text-slate-500">No subjective check-ins recorded yet.</p>
            )}
          </div>

          <div className="space-y-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
              A — Automated Risk & Environmental Context
            </h3>
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700 space-y-1.5">
              <p>
                <strong>Flare-Up Risk Score:</strong> {flareRisk.score}/100 ({flareRisk.level})
              </p>
              <p>
                <strong>Action Plan Zone:</strong> {actionPlan.label}
                {actionPlan.actScore !== null ? ` · ACT: ${actionPlan.actScore}/25 (${actionPlan.actLabel})` : ''}
              </p>
              {latestPef && (
                <p>
                  <strong>Latest Peak Flow:</strong> {latestPef.valueLpm} L/min
                  {actionPlan.latestPefPct !== null ? ` (${actionPlan.latestPefPct}% of personal best)` : ''}
                </p>
              )}
              <p>
                <strong>PM2.5 ↔ Cough Bout Correlation:</strong>{' '}
                {corr !== null ? `r = ${corr}` : 'Insufficient paired data'}
              </p>
              <p>
                <strong>Latest Cardio Vitals:</strong>{' '}
                {latestVitals
                  ? `${latestVitals.heartRateBpm} BPM · ${
                      latestVitals.breathingRateRpm > 0
                        ? `${latestVitals.breathingRateRpm} breaths/min`
                        : 'RR n/a'
                    }${
                      latestVitals.hrvRmssdMs && latestVitals.hrvRmssdMs > 0
                        ? ` · HRV ${latestVitals.hrvRmssdMs} ms`
                        : ''
                    } (${
                      latestVitals.method === 'finger-ppg'
                        ? 'Finger PPG'
                        : latestVitals.method === 'scg-gcg'
                        ? 'SCG+GCG'
                        : 'SCG'
                    } · SQI ${latestVitals.signalQualityPct}%)`
                  : 'No vitals scan recorded'}
              </p>
              <ul className="list-disc pl-4 space-y-0.5 pt-1 text-slate-600">
                {flareRisk.reasons.map((reason, i) => (
                  <li key={i}>{reason}</li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        {/* Plan / Flags */}
        <section>
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">
            P — Active Red Flags & Discussion Points
          </h3>
          {alerts.length === 0 ? (
            <p className="text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-xl p-3">
              No acute red-flag spikes detected over the past 14 days.
            </p>
          ) : (
            <div className="space-y-2">
              {alerts.map((a) => (
                <div
                  key={a.id}
                  className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-slate-800"
                >
                  <strong>{a.title}:</strong> {a.detail} <em>({a.recommendation})</em>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Inhaler Adherence */}
        <section>
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">
            Rx — Inhaler Use (Last 7 Days)
          </h3>
          {inhalerLogs.length === 0 ? (
            <p className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-xl p-3">
              No inhaler doses logged. Use the Inhaler Log tab to track rescue and controller use.
            </p>
          ) : (
            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700 space-y-1">
              <p>
                <strong>Rescue (SABA) this week:</strong> {rescueCount} dose{rescueCount !== 1 ? 's' : ''}
                {overused && (
                  <span className="ml-2 font-semibold text-orange-600">⚠ Overuse threshold exceeded (&gt;2/week)</span>
                )}
              </p>
              <p>
                <strong>Controller (ICS/LABA) this week:</strong>{' '}
                {controllerCount} dose{controllerCount !== 1 ? 's' : ''}
              </p>
            </div>
          )}
        </section>

        <footer className="pt-4 border-t border-slate-200 text-[10px] text-slate-500 leading-relaxed">
          <strong>Disclaimer:</strong> Respira is an educational/hackathon digital health prototype and does not provide a medical diagnosis. Acoustic screening is performed strictly on-device; raw audio is never recorded or transmitted.
        </footer>
      </article>
    </div>
  );
}
