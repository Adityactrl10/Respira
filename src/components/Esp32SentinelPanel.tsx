import { useEffect, useRef, useState } from 'react';
import {
  Cable,
  ChevronDown,
  ChevronUp,
  Cpu,
  Radio,
  Unplug,
} from 'lucide-react';
import {
  Esp32SerialClient,
  isWebSerialSupported,
  type Esp32CoughEvent,
  type Esp32Telemetry,
} from '../lib/esp32Serial';

interface Esp32SentinelPanelProps {
  onCoughDetected: (ev: Esp32CoughEvent) => void;
  onConnectionChange?: (connected: boolean) => void;
}

export function Esp32SentinelPanel({
  onCoughDetected,
  onConnectionChange,
}: Esp32SentinelPanelProps) {
  const clientRef = useRef<Esp32SerialClient>(new Esp32SerialClient());
  const lastMeterUiRef = useRef<number>(0);

  const [connected, setConnected] = useState(false);
  const [boardMode, setBoardMode] = useState<string>('esp32');
  const [showWiring, setShowWiring] = useState(false);
  const [wiringTab, setWiringTab] = useState<'analog' | 'i2s'>('analog');
  const [error, setError] = useState<string | null>(null);
  const [coughCount, setCoughCount] = useState(0);
  const [flash, setFlash] = useState(false);
  const [telemetry, setTelemetry] = useState<Esp32Telemetry>({
    rms: 0,
    floor: 1,
    snr: 1,
  });
  const [lastRaw, setLastRaw] = useState<string>('');

  const supported = isWebSerialSupported();

  useEffect(() => {
    onConnectionChange?.(connected);
  }, [connected, onConnectionChange]);

  useEffect(() => {
    return () => {
      void clientRef.current.disconnect();
    };
  }, []);

  const handleToggleConnect = async () => {
    setError(null);
    if (connected) {
      await clientRef.current.disconnect();
      setConnected(false);
      return;
    }
    try {
      await clientRef.current.connect({
        onReady: (mode) => setBoardMode(mode),
        onTelemetry: (t) => {
          const now = Date.now();
          if (now - lastMeterUiRef.current >= 100) {
            lastMeterUiRef.current = now;
            setTelemetry(t);
            if (t.mode) setBoardMode(t.mode);
          }
        },
        onCough: (ev) => {
          setCoughCount((c) => c + 1);
          setFlash(true);
          window.setTimeout(() => setFlash(false), 550);
          onCoughDetected(ev);
        },
        onRawLine: (line) => {
          if (line.length <= 120) setLastRaw(line);
        },
        onDisconnect: () => {
          setConnected(false);
        },
      });
      setConnected(true);
    } catch (err) {
      if (err instanceof Error && err.name !== 'NotFoundError') {
        setError(err.message);
      }
      setConnected(false);
    }
  };

  const levelPct = Math.min(100, Math.round((telemetry.snr / 5) * 100));

  return (
    <div
      className={`p-5 rounded-2xl border transition-colors space-y-4 ${
        flash
          ? 'bg-rose-500/15 border-rose-400/60 shadow-lg shadow-rose-500/15'
          : connected
          ? 'bg-emerald-500/5 border-emerald-500/35'
          : 'bg-slate-900/75 border-slate-800'
      }`}
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <div
            className={`h-10 w-10 rounded-xl border flex items-center justify-center shrink-0 ${
              connected
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                : 'bg-indigo-500/15 border-indigo-500/35 text-indigo-300'
            }`}
          >
            <Cpu className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-bold text-white">
                ESP32 Bedside Sentinel (Hardware Edge AI)
              </h3>
              {connected && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[10px] font-semibold">
                  <Radio className="h-3 w-3 animate-pulse" />
                  Live · {boardMode}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              Connect your ESP32 + mic breadboard via USB (Web Serial). Cough impulse detection runs{' '}
              <strong className="text-slate-200">on-chip</strong> — sends only lightweight event timestamps (0 audio bytes).
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setShowWiring((v) => !v)}
            className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-slate-200 text-xs font-semibold hover:bg-slate-700 transition cursor-pointer"
          >
            Wiring Guide
            {showWiring ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            onClick={handleToggleConnect}
            disabled={!supported}
            className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold transition cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
              connected
                ? 'bg-rose-500/20 border border-rose-400/40 text-rose-200 hover:bg-rose-500/30'
                : 'bg-gradient-to-r from-indigo-500 to-cyan-500 text-white hover:brightness-110 shadow-md shadow-indigo-500/20'
            }`}
          >
            {connected ? <Unplug className="h-3.5 w-3.5" /> : <Cable className="h-3.5 w-3.5" />}
            {connected ? 'Disconnect USB' : 'Connect ESP32 (USB)'}
          </button>
        </div>
      </div>

      {!supported && (
        <p className="text-[11px] text-amber-200 bg-amber-500/10 border border-amber-500/25 rounded-lg px-3 py-2">
          USB Web Serial works on desktop <strong>Google Chrome</strong> or <strong>Microsoft Edge</strong> (not Safari/mobile).
        </p>
      )}

      {error && (
        <p className="text-xs text-rose-200 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">
          {error}
        </p>
      )}

      {connected && (
        <div className="space-y-2 pt-1">
          <div className="flex flex-wrap items-center justify-between text-xs gap-2">
            <span className="text-slate-300">
              On-Chip Signal: <strong className="font-mono text-cyan-300">SNR {telemetry.snr.toFixed(1)}×</strong>{' '}
              <span className="text-slate-500 font-mono">(RMS {Math.round(telemetry.rms)} / Floor {Math.round(telemetry.floor)})</span>
            </span>
            <span className="font-mono text-emerald-300">
              Hardware coughs: <strong>{coughCount}</strong>
            </span>
          </div>
          <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
            <div
              className={`h-full rounded-full transition-all duration-100 ${
                telemetry.snr >= 3.2 ? 'bg-rose-400' : telemetry.snr >= 2.0 ? 'bg-amber-300' : 'bg-emerald-400'
              }`}
              style={{ width: `${levelPct}%` }}
            />
          </div>
          {lastRaw && (
            <p className="text-[10px] font-mono text-slate-500 truncate">
              Last packet: {lastRaw}
            </p>
          )}
        </div>
      )}

      {showWiring && (
        <div className="p-4 rounded-xl bg-slate-950/80 border border-slate-800 space-y-3 text-xs">
          <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-900 border border-slate-800">
            <button
              type="button"
              onClick={() => setWiringTab('analog')}
              className={`px-3 py-1 rounded-md text-[11px] font-semibold cursor-pointer transition ${
                wiringTab === 'analog'
                  ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/35'
                  : 'text-slate-400 hover:text-slate-200 border border-transparent'
              }`}
            >
              Analog Mic (MAX9814 / KY-037 / KY-038)
            </button>
            <button
              type="button"
              onClick={() => setWiringTab('i2s')}
              className={`px-3 py-1 rounded-md text-[11px] font-semibold cursor-pointer transition ${
                wiringTab === 'i2s'
                  ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/35'
                  : 'text-slate-400 hover:text-slate-200 border border-transparent'
              }`}
            >
              Digital I2S Mic (INMP441)
            </button>
          </div>

          {wiringTab === 'analog' ? (
            <div className="grid sm:grid-cols-2 gap-3">
              <table className="w-full text-left border-collapse font-mono text-[11px]">
                <thead>
                  <tr className="text-slate-400 border-b border-slate-800">
                    <th className="py-1">Mic Pin</th>
                    <th className="py-1">ESP32 Pin</th>
                  </tr>
                </thead>
                <tbody className="text-slate-200">
                  <tr className="border-b border-slate-800/60"><td className="py-1">VCC / VDD</td><td className="py-1 text-emerald-300">3V3</td></tr>
                  <tr className="border-b border-slate-800/60"><td className="py-1">GND</td><td className="py-1 text-slate-400">GND</td></tr>
                  <tr><td className="py-1">OUT / AO</td><td className="py-1 text-cyan-300">GPIO 34 (ADC1)</td></tr>
                </tbody>
              </table>
              <p className="text-[11px] text-slate-400 leading-relaxed">
                Flash <code className="text-cyan-300">firmware/esp32_sentinel/esp32_sentinel_analog.ino</code> in Arduino IDE (115200 baud). Close the Serial Monitor before clicking <strong>Connect ESP32 (USB)</strong>!
                <br />
                <span className="text-slate-500">Tip: On KY-037/KY-038, use the <strong>AO</strong> (analog) pin — not DO.</span>
              </p>
            </div>
          ) : (
            <div className="grid sm:grid-cols-2 gap-3">
              <table className="w-full text-left border-collapse font-mono text-[11px]">
                <thead>
                  <tr className="text-slate-400 border-b border-slate-800">
                    <th className="py-1">INMP441 Pin</th>
                    <th className="py-1">ESP32 Pin</th>
                  </tr>
                </thead>
                <tbody className="text-slate-200">
                  <tr className="border-b border-slate-800/60"><td className="py-1">VDD</td><td className="py-1 text-emerald-300">3V3</td></tr>
                  <tr className="border-b border-slate-800/60"><td className="py-1">GND &amp; L/R</td><td className="py-1 text-slate-400">GND</td></tr>
                  <tr className="border-b border-slate-800/60"><td className="py-1">WS</td><td className="py-1 text-cyan-300">GPIO 25</td></tr>
                  <tr className="border-b border-slate-800/60"><td className="py-1">SCK</td><td className="py-1 text-cyan-300">GPIO 33</td></tr>
                  <tr><td className="py-1">SD</td><td className="py-1 text-cyan-300">GPIO 32</td></tr>
                </tbody>
              </table>
              <p className="text-[11px] text-slate-400 leading-relaxed">
                Flash <code className="text-cyan-300">firmware/esp32_sentinel/esp32_sentinel_inmp441.ino</code> in Arduino IDE (115200 baud). Connect <code className="text-slate-200">L/R</code> to <code className="text-slate-200">GND</code> for Left channel mono.
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
