import { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckInView } from './components/CheckInView';
import { LiveTrackerView } from './components/LiveTrackerView';
import { ReportView } from './components/ReportView';
import { Sidebar } from './components/Sidebar';
import { SummaryView } from './components/SummaryView';
import { TrendsView } from './components/TrendsView';
import { ScgScanView } from './components/ScgScanView';
import { ProfileView } from './components/ProfileView';
import { detectRedFlags } from './lib/analytics';
import {
  fetchLiveAirQuality,
  fetchLiveAirQualityByCoords,
  getCurrentCoordinates,
} from './lib/aqi';
import { clearAllLocalData, loadState, saveState, type RespiraState } from './lib/storage';
import type { CheckInEntry, CoughEvent, NavTab, PatientProfile, VitalsReading } from './types';

export default function App() {
  const [state, setState] = useState<RespiraState>(() => loadState());
  const [activeTab, setActiveTab] = useState<NavTab>('summary');
  const [isFetchingAqi, setIsFetchingAqi] = useState(false);
  const [aqiError, setAqiError] = useState<string | null>(null);
  const [isTrackingLive, setIsTrackingLive] = useState(false);

  useEffect(() => {
    saveState(state);
  }, [state]);

  const alerts = useMemo(
    () =>
      detectRedFlags(
        state.events,
        state.airQuality,
        state.checkIns,
        state.profile,
        new Date(),
        state.vitals
      ),
    [state.events, state.airQuality, state.checkIns, state.profile, state.vitals]
  );

  const handleSaveVitals = useCallback((reading: VitalsReading) => {
    setState((prev) => ({
      ...prev,
      vitals: [...prev.vitals, reading],
    }));
  }, []);

  const handleRecordEvent = useCallback((event: CoughEvent) => {
    setState((prev) => ({
      ...prev,
      events: [...prev.events, event],
    }));
  }, []);

  const handleAddCheckIn = useCallback((entry: CheckInEntry) => {
    setState((prev) => ({
      ...prev,
      checkIns: [...prev.checkIns, entry],
    }));
  }, []);

  const handleCityChange = useCallback((city: string) => {
    setState((prev) => ({
      ...prev,
      profile: { ...prev.profile, city },
    }));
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
      const live = await fetchLiveAirQualityByCoords(coords.lat, coords.lon);
      if (!live) {
        setAqiError('Location found, but could not fetch live air quality right now.');
      } else {
        upsertAqi(live);
      }
    } catch {
      setAqiError('Location permission denied. Allow GPS in your browser or enter your city in Trends & AQI.');
    } finally {
      setIsFetchingAqi(false);
    }
  }, [upsertAqi]);

  const handleClearData = useCallback(() => {
    setState((prev) => clearAllLocalData(prev.profile));
  }, []);

  const handleSaveProfile = useCallback((profile: PatientProfile) => {
    setState((prev) => ({ ...prev, profile }));
  }, []);

  const handleDeleteEvent = useCallback((eventId: string) => {
    setState((prev) => ({ ...prev, events: prev.events.filter((e) => e.id !== eventId) }));
  }, []);

  const handleDeleteBout = useCallback((startTime: number, endTime: number) => {
    setState((prev) => ({
      ...prev,
      events: prev.events.filter((e) => e.timestamp < startTime || e.timestamp > endTime),
    }));
  }, []);

  const handleDeleteCheckIn = useCallback((checkInId: string) => {
    setState((prev) => ({ ...prev, checkIns: prev.checkIns.filter((c) => c.id !== checkInId) }));
  }, []);

  const handleDeleteVitals = useCallback((vitalsId: string) => {
    setState((prev) => ({ ...prev, vitals: prev.vitals.filter((v) => v.id !== vitalsId) }));
  }, []);

  // Location is requested only when the user taps GPS or Refresh. No automatic GPS on startup.

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <Sidebar
        activeTab={activeTab}
        onSelect={setActiveTab}
        alertCount={alerts.length}
        isTrackingLive={isTrackingLive}
      />

      <main className="lg:pl-64 pb-24 lg:pb-10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
          {activeTab === 'summary' && (
            <SummaryView
              events={state.events}
              checkIns={state.checkIns}
              airQuality={state.airQuality}
              vitals={state.vitals}
              profile={state.profile}
              isFetchingAqi={isFetchingAqi}
              aqiError={aqiError}
              onRefreshAqi={handleRefreshAqi}
              onUseLiveLocation={handleUseLiveLocation}
              onNavigate={setActiveTab}
              onClearData={handleClearData}
              onDeleteBout={handleDeleteBout}
            />
          )}

          {activeTab === 'tracker' && (
            <LiveTrackerView
              onRecordEvent={handleRecordEvent}
              onDeleteEvent={handleDeleteEvent}
              onListeningChange={setIsTrackingLive}
            />
          )}

          {activeTab === 'vitals' && (
            <ScgScanView
              vitals={state.vitals}
              onSaveReading={handleSaveVitals}
              onDeleteReading={handleDeleteVitals}
            />
          )}

          {activeTab === 'checkin' && (
            <CheckInView
              checkIns={state.checkIns}
              onAddCheckIn={handleAddCheckIn}
              onDeleteCheckIn={handleDeleteCheckIn}
            />
          )}

          {activeTab === 'trends' && (
            <TrendsView
              events={state.events}
              airQuality={state.airQuality}
              profile={state.profile}
              isFetchingAqi={isFetchingAqi}
              aqiError={aqiError}
              onRefreshAqi={handleRefreshAqi}
              onUseLiveLocation={handleUseLiveLocation}
              onCityChange={handleCityChange}
            />
          )}

          {activeTab === 'profile' && (
            <ProfileView profile={state.profile} onSaveProfile={handleSaveProfile} />
          )}

          {activeTab === 'report' && (
            <ReportView
              events={state.events}
              checkIns={state.checkIns}
              airQuality={state.airQuality}
              vitals={state.vitals}
              profile={state.profile}
            />
          )}
        </div>
      </main>
    </div>
  );
}
