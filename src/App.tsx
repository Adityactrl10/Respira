import { useCallback, useEffect, useMemo, useState } from 'react';
import { BlowTestView } from './components/BlowTestView';
import { CheckInView } from './components/CheckInView';
import { InhalerLogView } from './components/InhalerLogView';
import { LiveTrackerView } from './components/LiveTrackerView';
import { ProfileSettingsView } from './components/ProfileSettingsView';
import { ReportView } from './components/ReportView';
import { Sidebar } from './components/Sidebar';
import { SummaryView } from './components/SummaryView';
import { TrendsView } from './components/TrendsView';
import { ScgScanView } from './components/ScgScanView';
import { detectRedFlags } from './lib/analytics';
import {
  fetchAirQualityForecast48h,
  fetchHistoricalAirQuality,
  fetchLiveAirQuality,
  fetchLiveAirQualityByCoords,
  getCurrentCoordinates,
} from './lib/aqi';
import { loadLang, saveLang, type Lang } from './lib/i18n';
import { clearAllLocalData, loadState, saveState, type RespiraState } from './lib/storage';
import { loadVoiceEnabled, saveVoiceEnabled } from './lib/voice';
import type {
  AirQualityForecast,
  BlowTestReading,
  CheckInEntry,
  CoughEvent,
  InhalerLog,
  NavTab,
  PatientProfile,
  PeakFlowReading,
  VitalsReading,
} from './types';

export default function App() {
  const [state, setState] = useState<RespiraState>(() => loadState());
  const [activeTab, setActiveTab] = useState<NavTab>('summary');
  const [careSubTab, setCareSubTab] = useState<'blow' | 'inhaler' | 'checkin'>('blow');
  const [isFetchingAqi, setIsFetchingAqi] = useState(false);
  const [aqiError, setAqiError] = useState<string | null>(null);
  const [forecast, setForecast] = useState<AirQualityForecast | null>(null);
  const [isTrackingLive, setIsTrackingLive] = useState(false);
  const [lang, setLang] = useState<Lang>(() => loadLang());
  const [voiceEnabled, setVoiceEnabled] = useState<boolean>(() => loadVoiceEnabled());

  useEffect(() => {
    saveState(state);
  }, [state]);

  useEffect(() => {
    saveLang(lang);
    if (typeof document !== 'undefined') {
      document.documentElement.lang = lang;
    }
  }, [lang]);

  useEffect(() => {
    saveVoiceEnabled(voiceEnabled);
  }, [voiceEnabled]);

  const handleToggleLang = useCallback(() => {
    setLang((prev) => (prev === 'en' ? 'hi' : 'en'));
  }, []);

  const handleToggleVoice = useCallback(() => {
    setVoiceEnabled((prev) => !prev);
  }, []);

  const alerts = useMemo(
    () =>
      detectRedFlags(
        state.events,
        state.airQuality,
        state.checkIns,
        state.profile,
        new Date(),
        state.vitals,
        state.inhalerLogs
      ),
    [state.events, state.airQuality, state.checkIns, state.profile, state.vitals, state.inhalerLogs]
  );

  const handleSaveVitals = useCallback((reading: VitalsReading) => {
    setState((prev) => ({ ...prev, vitals: [...prev.vitals, reading] }));
  }, []);

  const handleRecordEvent = useCallback((event: CoughEvent) => {
    setState((prev) => ({ ...prev, events: [...prev.events, event] }));
  }, []);

  const handleUpdateEvent = useCallback((id: string, patch: Partial<CoughEvent>) => {
    setState((prev) => ({
      ...prev,
      events: prev.events.map((e) => (e.id === id ? { ...e, ...patch } : e)),
    }));
  }, []);

  const handleAddCheckIn = useCallback((entry: CheckInEntry) => {
    setState((prev) => ({ ...prev, checkIns: [...prev.checkIns, entry] }));
  }, []);

  const handleAddInhalerLog = useCallback((log: InhalerLog) => {
    setState((prev) => ({ ...prev, inhalerLogs: [...prev.inhalerLogs, log] }));
  }, []);

  const handleRemoveInhalerLog = useCallback((id: string) => {
    setState((prev) => ({ ...prev, inhalerLogs: prev.inhalerLogs.filter((l) => l.id !== id) }));
  }, []);

  const handleAddPeakFlow = useCallback((reading: PeakFlowReading) => {
    setState((prev) => ({ ...prev, peakFlows: [...prev.peakFlows, reading] }));
  }, []);

  const handleRemovePeakFlow = useCallback((id: string) => {
    setState((prev) => ({ ...prev, peakFlows: prev.peakFlows.filter((p) => p.id !== id) }));
  }, []);

  const handleAddBlowTest = useCallback((reading: BlowTestReading) => {
    setState((prev) => ({ ...prev, blowTests: [...prev.blowTests, reading] }));
  }, []);

  const handleSetBlowBaseline = useCallback((id: string) => {
    setState((prev) => ({
      ...prev,
      blowTests: prev.blowTests.map((b) => ({ ...b, isBaseline: b.id === id })),
    }));
  }, []);

  const handleRemoveBlowTest = useCallback((id: string) => {
    setState((prev) => ({ ...prev, blowTests: prev.blowTests.filter((b) => b.id !== id) }));
  }, []);

  const handleSaveProfile = useCallback((profile: PatientProfile) => {
    setState((prev) => ({ ...prev, profile }));
  }, []);

  const handleCityChange = useCallback((city: string) => {
    setState((prev) => ({ ...prev, profile: { ...prev.profile, city } }));
  }, []);

  const upsertAqi = useCallback((live: NonNullable<Awaited<ReturnType<typeof fetchLiveAirQuality>>>) => {
    setState((prev) => {
      const existsIdx = prev.airQuality.findIndex((a) => a.dateKey === live.dateKey);
      const updated =
        existsIdx >= 0
          ? prev.airQuality.map((a, idx) => (idx === existsIdx ? live : a))
          : [...prev.airQuality, live];
      return {
        ...prev,
        profile: { ...prev.profile, city: live.cityLabel },
        airQuality: updated,
      };
    });
  }, []);

  const upsertAqiMany = useCallback(
    (entries: NonNullable<Awaited<ReturnType<typeof fetchHistoricalAirQuality>>>) => {
      if (entries.length === 0) return;
      setState((prev) => {
        const map = new Map(prev.airQuality.map((a) => [a.dateKey, a]));
        for (const entry of entries) {
          // Only backfill — don't overwrite a live reading with a historical one for today
          if (!map.has(entry.dateKey)) {
            map.set(entry.dateKey, entry);
          }
        }
        return { ...prev, airQuality: [...map.values()].sort((a, b) => a.dateKey.localeCompare(b.dateKey)) };
      });
    },
    []
  );

  const handleRefreshAqi = useCallback(
    async (city: string) => {
      if (!city.trim()) {
        setAqiError('Allow location access or enter a city name in Trends & AQI.');
        return;
      }
      setAqiError(null);
      setIsFetchingAqi(true);
      const live = await fetchLiveAirQuality(city);
      setIsFetchingAqi(false);
      if (!live) {
        setAqiError(`Could not find live air quality for "${city}".`);
        return;
      }
      upsertAqi(live);
    },
    [upsertAqi]
  );

  const handleUseLiveLocation = useCallback(async () => {
    setAqiError(null);
    setIsFetchingAqi(true);
    try {
      const coords = await getCurrentCoordinates();
      const [live, history, fc] = await Promise.all([
        fetchLiveAirQualityByCoords(coords.lat, coords.lon),
        fetchHistoricalAirQuality(coords.lat, coords.lon, 30, ''),
        fetchAirQualityForecast48h(coords.lat, coords.lon, ''),
      ]);
      if (!live) {
        setAqiError('Location found, but could not fetch live air quality right now.');
      } else {
        upsertAqi(live);
        upsertAqiMany(history.map((h) => ({ ...h, cityLabel: live.cityLabel })));
        if (fc) setForecast({ ...fc, cityLabel: live.cityLabel });
      }
    } catch {
      setAqiError('Location permission denied. Allow GPS in your browser or enter your city in Trends & AQI.');
    } finally {
      setIsFetchingAqi(false);
    }
  }, [upsertAqi, upsertAqiMany]);

  const handleClearData = useCallback(() => {
    setState((prev) => clearAllLocalData(prev.profile));
  }, []);

  // On startup: get GPS location, fetch live AQI, 30-day history backfill, and 48h forecast
  useEffect(() => {
    void (async () => {
      try {
        setIsFetchingAqi(true);
        const coords = await getCurrentCoordinates();
        const [live, history, fc] = await Promise.all([
          fetchLiveAirQualityByCoords(coords.lat, coords.lon),
          fetchHistoricalAirQuality(coords.lat, coords.lon, 30, ''),
          fetchAirQualityForecast48h(coords.lat, coords.lon, ''),
        ]);
        if (live) {
          upsertAqi(live);
          upsertAqiMany(history.map((h) => ({ ...h, cityLabel: live.cityLabel })));
          if (fc) setForecast({ ...fc, cityLabel: live.cityLabel });
        }
      } catch {
        setAqiError('Allow browser Location access or enter your city in Trends & AQI.');
        if (state.profile.city.trim()) {
          const fallback = await fetchLiveAirQuality(state.profile.city);
          if (fallback) upsertAqi(fallback);
        }
      } finally {
        setIsFetchingAqi(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <Sidebar
        activeTab={activeTab}
        onSelect={setActiveTab}
        alertCount={alerts.length}
        isTrackingLive={isTrackingLive}
        lang={lang}
        onToggleLang={handleToggleLang}
      />

      <main className="lg:pl-64 pb-24 lg:pb-10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
          {activeTab === 'summary' && (
            <div className="space-y-8">
              <SummaryView
                events={state.events}
                checkIns={state.checkIns}
                airQuality={state.airQuality}
                vitals={state.vitals}
                profile={state.profile}
                inhalerLogs={state.inhalerLogs}
                peakFlows={state.peakFlows}
                forecast={forecast}
                isFetchingAqi={isFetchingAqi}
                aqiError={aqiError}
                lang={lang}
                onRefreshAqi={handleRefreshAqi}
                onUseLiveLocation={handleUseLiveLocation}
                onNavigate={setActiveTab}
                onClearData={handleClearData}
              />
              <div id="trends-section" className="pt-4 border-t border-slate-800/80">
                <TrendsView
                  events={state.events}
                  airQuality={state.airQuality}
                  forecast={forecast}
                  profile={state.profile}
                  isFetchingAqi={isFetchingAqi}
                  aqiError={aqiError}
                  onRefreshAqi={handleRefreshAqi}
                  onUseLiveLocation={handleUseLiveLocation}
                  onCityChange={handleCityChange}
                />
              </div>
            </div>
          )}

          {activeTab === 'tracker' && (
            <LiveTrackerView
              onRecordEvent={handleRecordEvent}
              onUpdateEvent={handleUpdateEvent}
              onListeningChange={setIsTrackingLive}
            />
          )}

          {activeTab === 'vitals' && (
            <ScgScanView
              vitals={state.vitals}
              lang={lang}
              voiceEnabled={voiceEnabled}
              onToggleVoice={handleToggleVoice}
              onSaveReading={handleSaveVitals}
            />
          )}

          {activeTab === 'inhaler' && (
            <div className="space-y-6">
              <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-slate-900 border border-slate-800">
                <button
                  type="button"
                  onClick={() => setCareSubTab('blow')}
                  className={`px-4 py-2 rounded-lg text-xs font-semibold transition cursor-pointer ${
                    careSubTab === 'blow'
                      ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/30'
                      : 'text-slate-400 hover:text-slate-200 border border-transparent'
                  }`}
                >
                  Blow Test (Airflow)
                </button>
                <button
                  type="button"
                  onClick={() => setCareSubTab('inhaler')}
                  className={`px-4 py-2 rounded-lg text-xs font-semibold transition cursor-pointer ${
                    careSubTab === 'inhaler'
                      ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/30'
                      : 'text-slate-400 hover:text-slate-200 border border-transparent'
                  }`}
                >
                  Inhaler &amp; Proof
                </button>
                <button
                  type="button"
                  onClick={() => setCareSubTab('checkin')}
                  className={`px-4 py-2 rounded-lg text-xs font-semibold transition cursor-pointer ${
                    careSubTab === 'checkin'
                      ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/30'
                      : 'text-slate-400 hover:text-slate-200 border border-transparent'
                  }`}
                >
                  Weekly Check-In (ACT)
                </button>
              </div>
              {careSubTab === 'blow' ? (
                <BlowTestView
                  blowTests={state.blowTests}
                  onAddBlowTest={handleAddBlowTest}
                  onSetBaseline={handleSetBlowBaseline}
                  onRemoveBlowTest={handleRemoveBlowTest}
                />
              ) : careSubTab === 'inhaler' ? (
                <InhalerLogView
                  events={state.events}
                  profile={state.profile}
                  inhalerLogs={state.inhalerLogs}
                  peakFlows={state.peakFlows}
                  personalBestPefLpm={state.profile.personalBestPefLpm ?? 450}
                  lang={lang}
                  voiceEnabled={voiceEnabled}
                  onToggleVoice={handleToggleVoice}
                  onAddLog={handleAddInhalerLog}
                  onRemoveLog={handleRemoveInhalerLog}
                  onAddPeakFlow={handleAddPeakFlow}
                  onRemovePeakFlow={handleRemovePeakFlow}
                />
              ) : (
                <CheckInView
                  checkIns={state.checkIns}
                  onAddCheckIn={handleAddCheckIn}
                />
              )}
            </div>
          )}

          {activeTab === 'report' && (
            <ReportView
              events={state.events}
              checkIns={state.checkIns}
              airQuality={state.airQuality}
              vitals={state.vitals}
              profile={state.profile}
              inhalerLogs={state.inhalerLogs}
              peakFlows={state.peakFlows}
            />
          )}

          {activeTab === 'settings' && (
            <ProfileSettingsView
              profile={state.profile}
              onSave={handleSaveProfile}
            />
          )}
        </div>
      </main>
    </div>
  );
}
