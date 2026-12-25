/**
 * Real-time Inertial Chest-Vibration Guard for Dual-Sync Cough Attribution (#3 + #4).
 *
 * Physics:
 * - Every genuine cough by the wearer produces a sharp, involuntary mechanical
 *   recoil on the sternum/chest wall (linear accel impulse + rotational jolt)
 *   typically 150–900 ms BEFORE delayed sliding-window audio ML (YAMNet) fires.
 * - Another person coughing beside you, TV audio, traffic, or crowd chatter
 *   hits the microphone with ZERO synchronized sternum recoil -> automatically blocked!
 *
 * Privacy: 100% in-memory on-device sensor math; zero raw bytes leave the phone.
 */

export interface ChestSyncCheck {
  synced: boolean;
  peakJoltG: number;
  peakGyroDps: number;
  thresholdG: number;
  lagMs: number | null;
  reason: string;
}

export interface ChestTelemetry {
  active: boolean;
  hasSensor: boolean;
  sampleRateHz: number;
  usedGyro: boolean;
  liveJoltG: number;
  liveGyroDps: number;
  noiseFloorG: number;
  peakRecentJoltG: number;
  /** True briefly right after a sharp chest cough jolt passes threshold */
  inImpulseFlash: boolean;
  /** Normalized recent motion trace (last ~3.5s) for the dual-sync canvas */
  trace: number[];
}

interface MotionImpulse {
  ts: number;
  joltG: number;
  gyroDps: number;
  exceeded: boolean;
}

interface DeviceMotionPermissionAPI {
  requestPermission?: () => Promise<'granted' | 'denied'>;
}

export class ChestMotionGuard {
  private listener: ((e: DeviceMotionEvent) => void) | null = null;
  private isRunning = false;
  private hasReceivedSample = false;
  private usedGyro = false;

  private lastAx = 0;
  private lastAy = 0;
  private lastAz = 0;
  private hasLast = false;

  private emaX = 0;
  private emaY = 0;
  private emaZ = 0;

  private motionFloorG = 0.015;
  private gyroFloorDps = 2.0;
  private thresholdG = 0.08;
  private thresholdGyroDps = 12;

  private liveJoltG = 0;
  private liveGyroDps = 0;
  private lastSampleTs = 0;
  private sampleTimestamps: number[] = [];
  private impulses: MotionImpulse[] = [];
  private trace: number[] = new Array<number>(140).fill(0);
  private lastImpulseFlashTs = 0;

  get running(): boolean {
    return this.isRunning;
  }

  get hasSensor(): boolean {
    return this.hasReceivedSample;
  }

  setThresholdG(val: number): void {
    this.thresholdG = Math.max(0.035, Math.min(0.3, val));
    // Scale gyro threshold proportionally with accel preset
    this.thresholdGyroDps = Math.round(this.thresholdG * 150);
  }

  calibrateBaseline(): void {
    // Re-center EMA floor cleanly from current resting posture
    this.motionFloorG = Math.max(0.01, Math.min(0.08, this.liveJoltG * 1.2 || 0.015));
    this.gyroFloorDps = Math.max(1.5, Math.min(12, this.liveGyroDps * 1.2 || 2.0));
  }

  async start(): Promise<{ ok: boolean; error?: string }> {
    if (this.isRunning) return { ok: true };
    if (typeof window === 'undefined' || !('DeviceMotionEvent' in window)) {
      return {
        ok: false,
        error:
          'DeviceMotion API is unavailable here. Open your live Vercel HTTPS link on a smartphone for real Dual-Sync Chest Attribution.',
      };
    }

    const dm = DeviceMotionEvent as unknown as DeviceMotionPermissionAPI;
    if (typeof dm.requestPermission === 'function') {
      try {
        const perm = await dm.requestPermission();
        if (perm !== 'granted') {
          return {
            ok: false,
            error: 'Motion & Orientation permission denied. Enable Motion access in Safari Settings.',
          };
        }
      } catch {
        return { ok: false, error: 'Could not request motion sensor permission on this device.' };
      }
    }

    this.resetBuffers();
    this.isRunning = true;

    const onMotion = (e: DeviceMotionEvent) => {
      const lin = e.acceleration;
      const g = e.accelerationIncludingGravity;
      const rot = e.rotationRate;
      const now = Date.now();

      let ax = 0;
      let ay = 0;
      let az = 0;
      let usedLinear = false;

      if (lin && typeof lin.x === 'number' && typeof lin.y === 'number' && typeof lin.z === 'number') {
        ax = lin.x;
        ay = lin.y;
        az = lin.z;
        usedLinear = true;
      } else if (g && (g.x !== null || g.y !== null || g.z !== null)) {
        ax = g.x ?? 0;
        ay = g.y ?? 0;
        az = g.z ?? 0;
      } else {
        return;
      }

      this.hasReceivedSample = true;
      this.lastSampleTs = now;
      this.sampleTimestamps.push(now);
      while (this.sampleTimestamps.length > 0 && this.sampleTimestamps[0] < now - 2000) {
        this.sampleTimestamps.shift();
      }

      // Compute high-pass mechanical chest jolt (in g = m/s^2 / 9.81)
      let joltG = 0;
      if (!this.hasLast) {
        this.hasLast = true;
        this.emaX = ax;
        this.emaY = ay;
        this.emaZ = az;
        this.lastAx = ax;
        this.lastAy = ay;
        this.lastAz = az;
      } else {
        if (usedLinear) {
          // Gravity-free acceleration magnitude + derivative for crisp impulse response
          const mag = Math.sqrt(ax * ax + ay * ay + az * az) / 9.81;
          const dMag =
            Math.sqrt((ax - this.lastAx) ** 2 + (ay - this.lastAy) ** 2 + (az - this.lastAz) ** 2) /
            9.81;
          joltG = Math.max(mag, dMag * 0.85);
        } else {
          // High-pass remove slow gravity/breathing tilt via EMA
          this.emaX = this.emaX * 0.9 + ax * 0.1;
          this.emaY = this.emaY * 0.9 + ay * 0.1;
          this.emaZ = this.emaZ * 0.9 + az * 0.1;
          const hpX = ax - this.emaX;
          const hpY = ay - this.emaY;
          const hpZ = az - this.emaZ;
          joltG = Math.sqrt(hpX * hpX + hpY * hpY + hpZ * hpZ) / 9.81;
        }
        this.lastAx = ax;
        this.lastAy = ay;
        this.lastAz = az;
      }

      // Optional gyroscope rotational recoil (helps even on angled chest placement!)
      let gyroDps = 0;
      if (
        rot &&
        typeof rot.alpha === 'number' &&
        typeof rot.beta === 'number' &&
        typeof rot.gamma === 'number'
      ) {
        this.usedGyro = true;
        gyroDps = Math.sqrt(rot.alpha * rot.alpha + rot.beta * rot.beta + rot.gamma * rot.gamma);
      }

      this.liveJoltG = joltG;
      this.liveGyroDps = gyroDps;

      // Adaptive noise floor (tracks gentle breathing & slight posture shifts smoothly)
      const effectiveThreshG = Math.max(this.thresholdG, this.motionFloorG * 2.7);
      const effectiveThreshGyro = Math.max(this.thresholdGyroDps, this.gyroFloorDps * 3.0);

      if (joltG < effectiveThreshG * 0.85) {
        this.motionFloorG = this.motionFloorG * 0.97 + joltG * 0.03;
      } else {
        this.motionFloorG = this.motionFloorG * 0.998 + joltG * 0.002;
      }
      if (this.usedGyro && gyroDps < effectiveThreshGyro * 0.85) {
        this.gyroFloorDps = this.gyroFloorDps * 0.97 + gyroDps * 0.03;
      }

      const exceeded = joltG >= effectiveThreshG || (this.usedGyro && gyroDps >= effectiveThreshGyro);
      if (exceeded) {
        this.lastImpulseFlashTs = now;
      }

      this.impulses.push({ ts: now, joltG, gyroDps, exceeded });
      while (this.impulses.length > 0 && this.impulses[0].ts < now - 4000) {
        this.impulses.shift();
      }

      // Push compact normalized trace sample (~40 points/sec) for live dual-sync canvas
      this.trace.push(Math.min(1, joltG / Math.max(0.12, effectiveThreshG * 1.8)));
      if (this.trace.length > 140) this.trace.shift();
    };

    this.listener = onMotion;
    window.addEventListener('devicemotion', onMotion, { passive: true });
    return { ok: true };
  }

  stop(): void {
    this.isRunning = false;
    if (this.listener) {
      window.removeEventListener('devicemotion', this.listener);
      this.listener = null;
    }
    this.resetBuffers();
  }

  private resetBuffers(): void {
    this.hasReceivedSample = false;
    this.hasLast = false;
    this.usedGyro = false;
    this.liveJoltG = 0;
    this.liveGyroDps = 0;
    this.lastSampleTs = 0;
    this.sampleTimestamps = [];
    this.impulses = [];
    this.trace = new Array<number>(140).fill(0);
    this.lastImpulseFlashTs = 0;
  }

  /**
   * Checks whether a real chest-wall vibration impulse occurred synchronized
   * with an audio cough detection timestamp (handles YAMNet buffer lag cleanly!).
   */
  checkAudioSync(audioTs = Date.now(), lookbackMs = 1200, lookaheadMs = 200): ChestSyncCheck {
    if (!this.isRunning || !this.hasReceivedSample) {
      return {
        synced: true,
        peakJoltG: 0,
        peakGyroDps: 0,
        thresholdG: this.thresholdG,
        lagMs: null,
        reason: 'Chest sensor inactive',
      };
    }

    const effectiveThreshG = Math.max(this.thresholdG, this.motionFloorG * 2.7);
    const start = audioTs - lookbackMs;
    const end = audioTs + lookaheadMs;

    let best: MotionImpulse | null = null;
    for (const imp of this.impulses) {
      if (imp.ts < start || imp.ts > end) continue;
      if (!best || imp.joltG > best.joltG) best = imp;
    }

    if (!best) {
      return {
        synced: false,
        peakJoltG: 0,
        peakGyroDps: 0,
        thresholdG: Math.round(effectiveThreshG * 1000) / 1000,
        lagMs: null,
        reason: 'No chest recoil recorded',
      };
    }

    const effectiveThreshGyro = Math.max(this.thresholdGyroDps, this.gyroFloorDps * 3.0);
    const synced =
      best.exceeded ||
      best.joltG >= effectiveThreshG ||
      (this.usedGyro && best.gyroDps >= effectiveThreshGyro);

    return {
      synced,
      peakJoltG: Math.round(best.joltG * 1000) / 1000,
      peakGyroDps: Math.round(best.gyroDps * 10) / 10,
      thresholdG: Math.round(effectiveThreshG * 1000) / 1000,
      lagMs: Math.round(audioTs - best.ts),
      reason: synced
        ? `Chest recoil ${best.joltG.toFixed(2)}g (${Math.round(audioTs - best.ts)}ms lag)`
        : `No chest recoil (${best.joltG.toFixed(2)}g < ${effectiveThreshG.toFixed(2)}g)`,
    };
  }

  getTelemetry(): ChestTelemetry {
    const now = Date.now();
    const spanSec =
      this.sampleTimestamps.length >= 2
        ? (this.sampleTimestamps[this.sampleTimestamps.length - 1] - this.sampleTimestamps[0]) / 1000
        : 0;
    const sampleRateHz = spanSec > 0.25 ? Math.round((this.sampleTimestamps.length - 1) / spanSec) : 0;

    let peakRecentJoltG = 0;
    for (const imp of this.impulses) {
      if (imp.ts >= now - 1200 && imp.joltG > peakRecentJoltG) {
        peakRecentJoltG = imp.joltG;
      }
    }

    return {
      active: this.isRunning && now - this.lastSampleTs < 1500,
      hasSensor: this.hasReceivedSample,
      sampleRateHz,
      usedGyro: this.usedGyro,
      liveJoltG: Math.round(this.liveJoltG * 1000) / 1000,
      liveGyroDps: Math.round(this.liveGyroDps * 10) / 10,
      noiseFloorG: Math.round(this.motionFloorG * 1000) / 1000,
      peakRecentJoltG: Math.round(peakRecentJoltG * 1000) / 1000,
      inImpulseFlash: now - this.lastImpulseFlashTs <= 450,
      trace: this.trace,
    };
  }
}
