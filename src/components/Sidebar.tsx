import {
  Activity,
  FileText,
  HeartPulse,
  Languages,
  Mic,
  Pill,
  Settings,
  ShieldCheck,
  Wind,
} from 'lucide-react';
import { STRINGS, type Lang } from '../lib/i18n';
import type { NavTab } from '../types';

interface SidebarProps {
  activeTab: NavTab;
  onSelect: (tab: NavTab) => void;
  alertCount: number;
  isTrackingLive: boolean;
  lang: Lang;
  onToggleLang: () => void;
}

const PRIMARY_TABS: Array<{ id: NavTab; icon: typeof Activity }> = [
  { id: 'summary', icon: Activity },
  { id: 'tracker', icon: Mic },
  { id: 'vitals', icon: HeartPulse },
  { id: 'inhaler', icon: Pill },
  { id: 'report', icon: FileText },
];

export function Sidebar({
  activeTab,
  onSelect,
  alertCount,
  isTrackingLive,
  lang,
  onToggleLang,
}: SidebarProps) {
  const t = STRINGS[lang];

  return (
    <>
      {/* Desktop Sidebar */}
      <aside className="no-print hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 border-r border-slate-800/80 bg-slate-900/70 backdrop-blur-xl">
        <div className="px-5 py-5 border-b border-slate-800/80 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-3 min-w-0">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-cyan-400 to-blue-600 text-slate-950 shadow-lg shadow-cyan-500/20">
                <Wind className="h-5 w-5 stroke-[2.4]" />
              </div>
              <div className="min-w-0">
                <h1 className="text-lg font-bold tracking-tight text-white">Respira</h1>
                <p className="text-xs text-slate-400 truncate">{t.appTagline}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onSelect('settings')}
              aria-label="Profile settings"
              title="Profile & Baselines"
              className={`p-2 shrink-0 rounded-lg border transition cursor-pointer ${
                activeTab === 'settings'
                  ? 'bg-cyan-500/20 border-cyan-500/40 text-cyan-300'
                  : 'bg-slate-800/70 border-slate-700 text-slate-400 hover:text-white'
              }`}
            >
              <Settings className="h-4 w-4" />
            </button>
          </div>
          <button
            type="button"
            onClick={onToggleLang}
            aria-label="Toggle language"
            title="Switch English / Hindi"
            className="w-full flex items-center justify-between px-3 py-1.5 rounded-lg border border-slate-700/80 bg-slate-800/60 text-xs font-semibold text-slate-200 hover:border-cyan-500/40 transition cursor-pointer"
          >
            <span className="inline-flex items-center gap-1.5 text-slate-400">
              <Languages className="h-3.5 w-3.5 text-cyan-400" />
              Language
            </span>
            <span className="inline-flex items-center gap-1">
              <span className={lang === 'en' ? 'text-cyan-300' : 'text-slate-500'}>EN</span>
              <span className="text-slate-600">|</span>
              <span className={lang === 'hi' ? 'text-cyan-300' : 'text-slate-500'}>हिं</span>
            </span>
          </button>
        </div>

        <nav className="flex-1 px-3 py-5 space-y-1.5">
          {PRIMARY_TABS.map(({ id, icon: Icon }) => {
            const active = activeTab === id;
            const label = t.nav[id as keyof typeof t.nav];
            return (
              <button
                key={id}
                onClick={() => onSelect(id)}
                className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all cursor-pointer ${
                  active
                    ? 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 shadow-sm'
                    : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/60 border border-transparent'
                }`}
              >
                <span className="flex items-center gap-3">
                  <Icon className="h-4 w-4" />
                  {label}
                </span>
                {id === 'summary' && alertCount > 0 && (
                  <span className="px-2 py-0.5 text-[11px] font-semibold rounded-full bg-rose-500/20 text-rose-300 border border-rose-500/30">
                    {alertCount}
                  </span>
                )}
                {id === 'tracker' && isTrackingLive && (
                  <span className="h-2.5 w-2.5 rounded-full bg-emerald-400 animate-pulse shadow-sm shadow-emerald-400" />
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-4 m-3 rounded-xl bg-slate-800/50 border border-slate-700/60">
          <div className="flex items-center gap-2 text-emerald-400 text-xs font-semibold">
            <ShieldCheck className="h-4 w-4" />
            {t.privacyTitle}
          </div>
          <p className="mt-1.5 text-[11px] leading-relaxed text-slate-400">
            {t.privacyNote}
          </p>
        </div>
      </aside>

      {/* Mobile Top Bar */}
      <header className="no-print lg:hidden sticky top-0 z-30 flex items-center justify-between px-4 py-3 bg-slate-900/90 backdrop-blur-lg border-b border-slate-800">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-cyan-400 to-blue-600 text-slate-950">
            <Wind className="h-4 w-4 stroke-[2.4]" />
          </div>
          <span className="font-bold text-white tracking-tight">Respira</span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onToggleLang}
            aria-label="Toggle language"
            className="inline-flex items-center gap-1 text-[11px] font-semibold bg-slate-800/80 border border-slate-700 text-slate-200 rounded-full px-2.5 py-1 hover:border-cyan-500/40 cursor-pointer"
          >
            <Languages className="h-3 w-3 text-cyan-400" />
            <span className={lang === 'en' ? 'text-cyan-300' : 'text-slate-500'}>EN</span>
            <span className="text-slate-600">|</span>
            <span className={lang === 'hi' ? 'text-cyan-300' : 'text-slate-500'}>हिं</span>
          </button>
          <div className="flex items-center gap-1.5 text-[11px] text-emerald-400 bg-emerald-500/10 border border-emerald-500/25 rounded-full px-2.5 py-1">
            <ShieldCheck className="h-3.5 w-3.5" />
            Local ML
          </div>
          <button
            type="button"
            onClick={() => onSelect('settings')}
            aria-label="Profile settings"
            className={`p-2 rounded-lg border transition cursor-pointer ${
              activeTab === 'settings'
                ? 'bg-cyan-500/20 border-cyan-500/40 text-cyan-300'
                : 'bg-slate-800/80 border-slate-700 text-slate-300 hover:text-white'
            }`}
          >
            <Settings className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Mobile Bottom Nav — clean, roomy 5-tab layout */}
      <nav className="no-print lg:hidden fixed bottom-0 inset-x-0 z-30 grid grid-cols-5 bg-slate-900/95 backdrop-blur-xl border-t border-slate-800 px-1 py-1.5">
        {PRIMARY_TABS.map(({ id, icon: Icon }) => {
          const active = activeTab === id;
          const shortLabel = t.navShort[id as keyof typeof t.navShort];
          return (
            <button
              key={id}
              onClick={() => onSelect(id)}
              className={`relative flex flex-col items-center justify-center gap-1 py-1.5 rounded-lg text-[10px] font-medium transition-colors cursor-pointer ${
                active ? 'text-cyan-300 bg-cyan-500/10' : 'text-slate-400'
              }`}
            >
              <Icon className="h-4 w-4" />
              <span>{shortLabel}</span>
              {id === 'tracker' && isTrackingLive && (
                <span className="absolute top-1 right-4 h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
              )}
              {id === 'summary' && alertCount > 0 && (
                <span className="absolute top-0.5 right-4 h-2 w-2 rounded-full bg-rose-400" />
              )}
            </button>
          );
        })}
      </nav>
    </>
  );
}
