import type { LiveClassification, SoundLabel } from '../types';

/**
 * Privacy-first on-device Web Audio acoustic screener.
 *
 * Raw microphone audio is analyzed strictly in browser memory (FFT + RMS impulse envelope)
 * and immediately discarded. Zero audio bytes leave the device.
 *
 * Architecture note: The `classifyFrame` method can be swapped with a MediaPipe YAMNet
 * or TensorFlow.js AudioClassifier model for production clinical validation.
 */
export class RespiraAudioEngine {
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private stream: MediaStream | null = null;
  private rafId: number | null = null;
  private timeData: Float32Array<ArrayBuffer> = new Float32Array(new ArrayBuffer(0));
  private freqData: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(0));
  private noiseFloor = 0.012;
  private lastEnergy = 0;

  isRunning = false;

  async start(
    onFrame: (waveform: Float32Array, classification: LiveClassification) => void
  ): Promise<void> {
    if (this.isRunning) return;

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });

    const ctx = new AudioContext();
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.45;
    source.connect(analyser);

    this.stream = stream;
    this.audioCtx = ctx;
    this.analyser = analyser;
    this.timeData = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
    this.freqData = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
    this.noiseFloor = 0.012;
    this.lastEnergy = 0;
    this.isRunning = true;

    const tick = () => {
      if (!this.isRunning || !this.analyser || !this.audioCtx) return;

      this.analyser.getFloatTimeDomainData(this.timeData);
      this.analyser.getByteFrequencyData(this.freqData);

      const classification = this.classifyFrame(
        this.timeData,
        this.freqData,
        this.audioCtx.sampleRate
      );
      onFrame(this.timeData, classification);
      this.rafId = requestAnimationFrame(tick);
    };

    this.rafId = requestAnimationFrame(tick);
  }

  stop(): void {
    this.isRunning = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    if (this.audioCtx) {
      void this.audioCtx.close();
      this.audioCtx = null;
    }
    this.analyser = null;
  }

  private classifyFrame(
    time: Float32Array,
    freq: Uint8Array,
    sampleRate: number
  ): LiveClassification {
    // RMS energy
    let sumSq = 0;
    let zeroCrossings = 0;
    for (let i = 0; i < time.length; i++) {
      sumSq += time[i] * time[i];
      if (i > 0 && (time[i] >= 0) !== (time[i - 1] >= 0)) {
        zeroCrossings++;
      }
    }
    const rms = Math.sqrt(sumSq / time.length);
    const zcr = zeroCrossings / time.length;

    // Adaptive ambient noise floor
    if (rms < this.noiseFloor * 1.4) {
      this.noiseFloor = this.noiseFloor * 0.96 + rms * 0.04;
    } else {
      this.noiseFloor = this.noiseFloor * 0.996 + rms * 0.004;
    }
    const floor = Math.max(0.006, this.noiseFloor);
    const snr = rms / floor;
    const attack = Math.max(0, rms - this.lastEnergy);
    this.lastEnergy = rms * 0.65 + this.lastEnergy * 0.35;

    // Spectral centroid & band energies
    const binHz = sampleRate / 2 / freq.length;
    let weightedSum = 0;
    let totalMag = 0;
    let lowBand = 0;
    let coughBand = 0; // ~350–2600 Hz
    let highBand = 0; // ~2600–5500 Hz

    for (let i = 0; i < freq.length; i++) {
      const hz = i * binHz;
      const mag = freq[i] / 255;
      totalMag += mag;
      weightedSum += hz * mag;
      if (hz < 350) lowBand += mag;
      else if (hz <= 2600) coughBand += mag;
      else if (hz <= 5500) highBand += mag;
    }

    const centroidHz = totalMag > 0 ? weightedSum / totalMag : 0;
    const totalSafe = Math.max(0.001, lowBand + coughBand + highBand);
    const coughBandRatio = coughBand / totalSafe;
    const highBandRatio = highBand / totalSafe;

    // Score each sound class smoothly so the UI confidence meter feels responsive & interpretable
    const silenceRaw = snr < 1.9 ? 0.92 : Math.max(0.04, 1.8 / snr);
    const burstScore = Math.min(1, attack / (floor * 5.2 + 0.01));
    const energyScore = Math.min(1, Math.max(0, (snr - 2.0) / 8.0));

    const coughRaw =
      snr > 2.8
        ? energyScore *
          (0.45 + 0.55 * burstScore) *
          (0.5 + coughBandRatio * 0.8 + highBandRatio * 0.4) *
          (centroidHz >= 450 && centroidHz <= 3200 ? 1.15 : 0.7) *
          (zcr >= 0.04 ? 1.05 : 0.8)
        : 0.02;

    const throatRaw =
      snr > 2.2
        ? energyScore *
          (centroidHz >= 250 && centroidHz <= 1450 ? 0.95 : 0.45) *
          (1 - burstScore * 0.45) *
          (0.6 + lowBand / totalSafe)
        : 0.02;

    const speechRaw =
      snr > 2.0
        ? energyScore * (1 - burstScore * 0.65) * (centroidHz >= 280 && centroidHz <= 2000 ? 0.85 : 0.4)
        : 0.03;

    const sum = silenceRaw + coughRaw + throatRaw + speechRaw;
    const probabilities: Record<SoundLabel, number> = {
      cough: coughRaw / sum,
      throat_clear: throatRaw / sum,
      speech: speechRaw / sum,
      silence: silenceRaw / sum,
    };

    let label: SoundLabel = 'silence';
    let confidence = probabilities.silence;
    (Object.keys(probabilities) as SoundLabel[]).forEach((k) => {
      if (probabilities[k] > confidence) {
        label = k;
        confidence = probabilities[k];
      }
    });

    return {
      label,
      confidence,
      probabilities,
      rmsEnergy: rms,
      centroidHz: Math.round(centroidHz),
      timestamp: Date.now(),
    };
  }
}

/** Plays a subtle synthetic cough-like impulse burst for reliable noisy-venue demos. */
export function playSyntheticTestTone(kind: 'cough' | 'throat_clear' | 'speech'): void {
  try {
    const ctx = new AudioContext();
    const duration = kind === 'cough' ? 0.24 : kind === 'throat_clear' ? 0.32 : 0.45;
    const sampleCount = Math.floor(ctx.sampleRate * duration);
    const buffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
    const data = buffer.getChannelData(0);

    for (let i = 0; i < sampleCount; i++) {
      const t = i / sampleCount;
      if (kind === 'cough') {
        const env = Math.exp(-t * 14) * Math.sin(Math.min(1, t * 25) * Math.PI * 0.5);
        data[i] = (Math.random() * 2 - 1) * env * 0.55;
      } else if (kind === 'throat_clear') {
        const env = Math.sin(t * Math.PI) * 0.45;
        data[i] = (Math.sin(i * 0.09) * 0.4 + (Math.random() * 2 - 1) * 0.3) * env;
      } else {
        const env = Math.sin(t * Math.PI) * 0.35;
        data[i] = Math.sin(i * 0.045 + Math.sin(i * 0.008) * 1.5) * env;
      }
    }

    const src = ctx.createBufferSource();
    src.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = kind === 'cough' ? 1150 : kind === 'throat_clear' ? 520 : 680;
    filter.Q.value = kind === 'cough' ? 1.1 : 2.2;

    src.connect(filter);
    filter.connect(ctx.destination);
    src.start();
    src.onended = () => void ctx.close();
  } catch {
    // Ignore audio context autoplay errors
  }
}
