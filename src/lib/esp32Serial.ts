/**
 * Zero-dependency Web Serial API bridge for the Respira ESP32 Nocturnal Sentinel.
 *
 * Works out-of-the-box in desktop Chrome & Edge over HTTPS (including Vercel) or
 * `http://localhost` — zero Wi-Fi hotspot flakiness, zero backend, zero raw audio sent.
 *
 * Expected newline-delimited JSON messages from the ESP32 (`115200 baud`):
 * - Telemetry: `{"type":"level","rms":180,"floor":65,"snr":2.8}`
 * - Cough hit: `{"type":"cough","conf":0.82,"snr":4.6,"peak":1920,"durMs":210}`
 * - Status:    `{"type":"ready","mode":"analog","pin":34}`
 */

export interface Esp32Telemetry {
  rms: number;
  floor: number;
  snr: number;
  mode?: string;
}

export interface Esp32CoughEvent {
  confidence: number;
  snr: number;
  peak: number;
  durMs: number;
}

interface SerialPortLike {
  open: (options: { baudRate: number }) => Promise<void>;
  close: () => Promise<void>;
  readable: ReadableStream<Uint8Array> | null;
}

interface NavigatorWithSerial {
  serial?: {
    requestPort: () => Promise<SerialPortLike>;
  };
}

export function isWebSerialSupported(): boolean {
  return typeof navigator !== 'undefined' && 'serial' in navigator;
}

export class Esp32SerialClient {
  private port: SerialPortLike | null = null;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private reading = false;
  private lineBuffer = '';

  get isConnected(): boolean {
    return this.port !== null && this.reading;
  }

  async connect(callbacks: {
    onTelemetry?: (t: Esp32Telemetry) => void;
    onCough?: (ev: Esp32CoughEvent) => void;
    onReady?: (mode: string) => void;
    onDisconnect?: () => void;
    onRawLine?: (line: string) => void;
  }): Promise<void> {
    const nav = navigator as unknown as NavigatorWithSerial;
    if (!nav.serial) {
      throw new Error('Web Serial API is not supported in this browser. Use Chrome or Edge on desktop.');
    }

    const port = await nav.serial.requestPort();
    await port.open({ baudRate: 115200 });
    this.port = port;
    this.reading = true;
    this.lineBuffer = '';

    const decoder = new TextDecoder();
    const readable = port.readable;
    if (!readable) {
      await this.disconnect();
      throw new Error('ESP32 serial stream is unavailable.');
    }

    const reader = readable.getReader();
    this.reader = reader;

    // Background async read loop (never blocks the UI thread!)
    void (async () => {
      try {
        while (this.reading) {
          const { value, done } = await reader.read();
          if (done) break;
          if (!value) continue;

          this.lineBuffer += decoder.decode(value, { stream: true });
          const lines = this.lineBuffer.split(/\r?\n/);
          this.lineBuffer = lines.pop() ?? '';

          for (const raw of lines) {
            const line = raw.trim();
            if (!line) continue;
            callbacks.onRawLine?.(line);

            if (!line.startsWith('{')) continue;
            try {
              const msg = JSON.parse(line) as Record<string, unknown>;
              if (msg.type === 'ready') {
                callbacks.onReady?.(typeof msg.mode === 'string' ? msg.mode : 'esp32');
              } else if (msg.type === 'level') {
                callbacks.onTelemetry?.({
                  rms: Number(msg.rms) || 0,
                  floor: Number(msg.floor) || 1,
                  snr: Number(msg.snr) || 1,
                  mode: typeof msg.mode === 'string' ? msg.mode : undefined,
                });
              } else if (msg.type === 'cough') {
                callbacks.onCough?.({
                  confidence: Math.max(0.1, Math.min(1, Number(msg.conf) || 0.72)),
                  snr: Number(msg.snr) || 3,
                  peak: Number(msg.peak) || 0,
                  durMs: Number(msg.durMs) || 180,
                });
              }
            } catch {
              // Ignore malformed boot/log lines from ESP32 ROM
            }
          }
        }
      } catch {
        // Port unplugged or closed
      } finally {
        await this.disconnect();
        callbacks.onDisconnect?.();
      }
    })();
  }

  async disconnect(): Promise<void> {
    this.reading = false;
    if (this.reader) {
      try {
        await this.reader.cancel();
      } catch {
        // Ignore
      }
      try {
        this.reader.releaseLock();
      } catch {
        // Ignore
      }
      this.reader = null;
    }
    if (this.port) {
      try {
        await this.port.close();
      } catch {
        // Ignore
      }
      this.port = null;
    }
  }
}
