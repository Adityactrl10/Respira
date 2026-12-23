import { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckInView } from './components/CheckInView';
import { LiveTrackerView } from './components/LiveTrackerView';
import { ReportView } from './components/ReportView';
import { Sidebar } from './components/Sidebar';
import { SummaryView } from './components/SummaryView';
import { TrendsView } from './components/TrendsView';
import { detectRedFlags } from './lib/analytics';
import { fetchLiveAirQuality } from './lib/aqi';
import { clearAllLocalData, loadState, saveState, type RespiraState } from './lib/storage';
import type { CheckInEntry, CoughEvent, NavTab } from './types';

export default function App() {
  const [state, setState] = useState<RespiraState>(() => loadState());
  const [activeTab, setActiveTab] = useState<NavTab>('summary');
  const [isFetchingAqi, setIsFetchingAqi] = useState(false);
  const [isTrackingLive, setIsTrackingLive] = useState(false);

  useEffect(() => {
    saveState(state);
  }, [state]);

  const alerts = useMemo(
    () => detectRedFlags(state.events, state.airQuality, state.checkIns, state.profile),
    [state.events, state.airQuality, state.checkIns, state.profile]
  );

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

  const handleRefreshAqi = useCallback(async (city: string) => {
    setIsFetchingAqi(true);
    const live = await fetchLiveAirQuality(city);
    setIsFetchingAqi(false);
    if (!live) return;

    setState((prev) => {
      const existsIdx = prev.airQuality.findIndex((a) => a.dateKey === live.dateKey);
      const updated =
        existsIdx >= 0
          ? prev.airQuality.map((a, idx) => (idx === existsIdx ? live : a))
          : [...prev.airQuality, live];
      return {
        ...prev,
        airQuality: updated,
      };
    });
  }, []);

  const handleClearData = useCallback(() => {
    setState((prev) => clearAllLocalData(prev.profile));
  }, []);

  // Fetch real live air quality on initial load
  useEffect(() => {
    void handleRefreshAqi(state.profile.city);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
              profile={state.profile}
              isFetchingAqi={isFetchingAqi}
              onRefreshAqi={handleRefreshAqi}
              onNavigate={setActiveTab}
              onClearData={handleClearData}
            />
          )}

          {activeTab === 'tracker' && (
            <LiveTrackerView
              onRecordEvent={handleRecordEvent}
              onListeningChange={setIsTrackingLive}
            />
          )}

          {activeTab === 'checkin' && (
            <CheckInView
              checkIns={state.checkIns}
              onAddCheckIn={handleAddCheckIn}
            />
          )}

          {activeTab === 'trends' && (
            <TrendsView
              events={state.events}
              airQuality={state.airQuality}
              profile={state.profile}
              isFetchingAqi={isFetchingAqi}
              onRefreshAqi={handleRefreshAqi}
              onCityChange={handleCityChange}
            />
          )}

          {activeTab === 'report' && (
            <ReportView
              events={state.events}
              checkIns={state.checkIns}
              airQuality={state.airQuality}
              profile={state.profile}
            />
          )}
        </div>
      </main>
    </div>
  );
}
