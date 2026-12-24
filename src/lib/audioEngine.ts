import { AudioClassifier, FilesetResolver, type Category } from '@mediapipe/tasks-audio';
import type {
  AudioEngineStatus,
  LiveClassification,
  RawAudioPrediction,
  SoundLabel,
} from '../types';

const MEDIAPIPE_WASM_URL =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-audio@1.5.0/wasm';
const YAMNET_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/audio_classifier/yamnet/float32/1/yamnet.tflite';

const TARGET_SAMPLE_RATE = 16_000;
/** YAMNet expects 0.975s (15,600 samples) at 16 kHz. Keeping ~1.25s lets MediaPipe emit overlapping hops. */
const RING_SECONDS = 1.25;
const INFERENCE_INTERVAL_MS = 220;

const SPEECH_KEYWORDS = [
  'speech',
  'conversation',
  'narration',
  'monologue',
  'laughter',
  'chatter',
  'singing',
  'whispering',
  'babbling',
  'yell',
  'shout',
  'hubbub',
  'talking',
];

const SILENCE_KEYWORDS = ['silence', 'white noise', 'pink noise', 'static', 'inside, small room', 'room'];

function mapCategoryToLabel(categoryName: string): SoundLabel | null {
  const n = categoryName.toLowerCase();
  if (n.includes('cough')) return 'cough';
  if (n.includes('throat clearing')) return 'throat_clear';
  if (n.includes('sneeze') || n.includes('sniff')) return 'sneeze';
  if (n.includes('wheeze') || n.includes('stridor') || n.includes('gasp')) return 'wheeze';
  if (SPEECH_KEYWORDS.some((kw) => n.includes(kw))) return 'speech';
  if (SILENCE_KEYWORDS.some((kw) => n.includes(kw))) return 'silence';
  return null;
}

/** Downsamples mono Float32 PCM from native browser rate (e.g. 48 kHz) to 16 kHz for YAMNet. */
function downsampleTo16k(input: Float32Array, fromRate: number): Float32Array {
  if (fromRate === TARGET_SAMPLE_RATE) return input;
  const ratio = fromRate / TARGET_SAMPLE_RATE;
  const outLength = Math.floor(input.length / ratio);
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const srcPos = i * ratio;
    const idx = Math.floor(srcPos);
    const frac = srcPos - idx;
    const a = input[idx] ?? 0;
    const b = input[Math.min(idx + 1, input.length - 1)] ?? a;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

/**
 * Applies user mic boost + gentle adaptive normalization so quiet laptop mics
 * give YAMNet clean full-range cough transients without exploding silence.
 */
function prepareForYamnet(samples: Float32Array, micGain: number): Float32Array {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const abs = Math.abs(samples[i]);
    if (abs > peak) peak = abs;
  }
  // Only apply auto-leveling when there is meaningful sound above hiss
  const autoBoost = peak > 0.018 && peak < 0.45 ? Math.min(3.5, 0.55 / peak) : 1.0;
  const totalGain = Math.min(6.0, micGain * autoBoost);
  if (totalGain === 1.0) return samples;

  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    out[i] = Math.max(-1, Math.min(1, samples[i] * totalGain));
  }
  return out;
}

function summarizeYamnetCategories(
  categories: Category[],
  rms: number,
  centroidHz: number,
  snr: number,
  coughBandBurst: boolean
): LiveClassification {
  const probs: Record<SoundLabel, number> = {
    cough: 0,
    throat_clear: 0,
    sneeze: 0,
    wheeze: 0,
    speech: 0,
    silence: 0,
  };

  // Combine scores across ALL categories returned (using noisy-OR for cough sub-classes)
  for (const cat of categories) {
    const mapped = mapCategoryToLabel(cat.categoryName);
    if (!mapped) continue;
    if (mapped === 'cough') {
      probs.cough = 1 - (1 - probs.cough) * (1 - cat.score);
    } else {
      probs[mapped] = Math.min(1, Math.max(probs[mapped], cat.score));
    }
  }

  // Note when acoustic transient + moderate YAMNet cough score align (helps short crisp coughs)
  const burstConfirmed =
    coughBandBurst && probs.cough >= 0.14 && probs.speech < 0.55;

  const highestNonSilence = Math.max(
    probs.cough,
    probs.throat_clear,
    probs.sneeze,
    probs.wheeze,
    probs.speech
  );
  if (highestNonSilence < 0.12 && probs.silence < 0.25) {
    probs.silence = Math.max(probs.silence, snr < 1.8 ? 0.85 : 0.35);
  }

  let label: SoundLabel = 'silence';
  let confidence = probs.silence;
  for (const k of Object.keys(probs) as SoundLabel[]) {
    if (probs[k] > confidence) {
      label = k;
      confidence = probs[k];
    }
  }

  // Prioritize displaying Cough when burst-confirmed even if room noise is slightly higher
  if (burstConfirmed && label !== 'cough') {
    label = 'cough';
    confidence = Math.max(probs.cough, 0.28);
  }

  const topRawClasses: RawAudioPrediction[] = [...categories]
    .sort((a, b) => b.score - a.score)
    .slice(0, 6)
    .map((c) => ({ categoryName: c.categoryName, score: c.score }));

  return {
    label,
    confidence,
    probabilities: probs,
    rmsEnergy: rms,
    inputLevel: Math.min(1, rms * 6.5),
    snr: Math.round(snr * 10) / 10,
    centroidHz: Math.round(centroidHz),
    engineMode: 'yamnet',
    burstConfirmed,
    topRawClasses,
    timestamp: Date.now(),
  };
}

/**
 * Privacy-first on-device respiratory audio classifier.
 *
 * Primary engine: Google MediaPipe AudioClassifier running YAMNet (521 AudioSet classes)
 * locally in WebAssembly on 16 kHz resampled, gain-normalized audio windows.
 * Includes overlapping-hop peak pooling so brief single coughs aren't averaged away.
 *
 * Safe fallback: Automatically drops back to an on-device FFT spectral/impulse heuristic
 * if offline or WASM/model loading fails.
 */
export class RespiraAudioEngine {
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private silentGain: GainNode | null = null;
  private stream: MediaStream | null = null;
  private rafId: number | null = null;
  private classifyTimer: number | null = null;

  private classifier: AudioClassifier | null = null;
  private engineMode: 'yamnet' | 'heuristic' = 'heuristic';
  private micGain = 2.0;

  private timeData: Float32Array<ArrayBuffer> = new Float32Array(new ArrayBuffer(0));
  private freqData: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(0));
  private ringBuffer: Float32Array = new Float32Array(0);
  private writeIndex = 0;
  private samplesCollected = 0;

  private noiseFloor = 0.01;
  private lastEnergy = 0;
  private peakBurstExpiry = 0;
  private recentCoughPeak = 0;
  private recentCoughExpiry = 0;

  private latestClassification: LiveClassification = {
    label: 'silence',
    confidence: 0,
    probabilities: { cough: 0, throat_clear: 0, sneeze: 0, wheeze: 0, speech: 0, silence: 0 },
    rmsEnergy: 0,
    inputLevel: 0,
    snr: 1,
    centroidHz: 0,
    engineMode: 'heuristic',
    burstConfirmed: false,
    topRawClasses: [],
    timestamp: Date.now(),
  };

  isRunning = false;
  private starting = false;
  private startToken = 0;

  setMicGain(gain: number): void {
    this.micGain = Math.max(1, Math.min(4, gain));
  }

  private async ensureYamnetLoaded(): Promise<boolean> {
    if (this.classifier) {
      this.engineMode = 'yamnet';
      return true;
    }
    try {
      const wasmFileset = await FilesetResolver.forAudioTasks(MEDIAPIPE_WASM_URL);
      this.classifier = await AudioClassifier.createFromOptions(wasmFileset, {
        baseOptions: { modelAssetPath: YAMNET_MODEL_URL },
        // Read up to 40 classes so Cough never gets truncated behind ambient labels
        maxResults: 40,
        scoreThreshold: 0.01,
      });
      this.engineMode = 'yamnet';
      return true;
    } catch {
      this.engineMode = 'heuristic';
      return false;
    }
  }

  /**
   * Returns true if listening actually started, false if the user cancelled
   * during loading. Cancelling must never turn the microphone on afterwards.
   */
  async start(
    onFrame: (waveform: Float32Array, classification: LiveClassification) => void,
    onStatus?: (status: AudioEngineStatus, note?: string) => void
  ): Promise<boolean> {
    if (this.isRunning || this.starting) return this.isRunning;
    this.starting = true;
    const token = ++this.startToken;
    const cancelled = () => token !== this.startToken;

    onStatus?.('loading', 'Loading on-device YAMNet ML model (first load ~4 MB)…');
    const yamnetReady = await this.ensureYamnetLoaded();
    if (cancelled()) return false;

    // Disable echoCancellation & noiseSuppression so sharp cough bursts are NOT filtered out by Windows/Chrome
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: true,
          channelCount: 1,
        },
      });
    } catch (err) {
      if (!cancelled()) this.starting = false;
      throw err;
    }
    if (cancelled()) {
      // User cancelled while the mic prompt was open: kill the stream at once.
      for (const track of stream.getTracks()) track.stop();
      return false;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.35;
    source.connect(analyser);

    const ringSize = Math.floor(ctx.sampleRate * RING_SECONDS);
    this.ringBuffer = new Float32Array(ringSize);
    this.writeIndex = 0;
    this.samplesCollected = 0;

    // Silent sink keeps ScriptProcessor active without feedback
    const processor = ctx.createScriptProcessor(2048, 1, 1);
    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;
    processor.onaudioprocess = (ev) => {
      const input = ev.inputBuffer.getChannelData(0);
      const len = this.ringBuffer.length;
      if (len === 0) return;
      for (let i = 0; i < input.length; i++) {
        this.ringBuffer[this.writeIndex] = input[i];
        this.writeIndex = (this.writeIndex + 1) % len;
      }
      this.samplesCollected = Math.min(len, this.samplesCollected + input.length);
    };
    source.connect(processor);
    processor.connect(silentGain);
    silentGain.connect(ctx.destination);

    this.stream = stream;
    this.audioCtx = ctx;
    this.analyser = analyser;
    this.processor = processor;
    this.silentGain = silentGain;
    this.timeData = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
    this.freqData = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
    this.noiseFloor = 0.01;
    this.lastEnergy = 0;
    this.peakBurstExpiry = 0;
    this.recentCoughPeak = 0;
    this.recentCoughExpiry = 0;
    this.isRunning = true;

    if (yamnetReady) {
      onStatus?.('yamnet');
    } else {
      onStatus?.(
        'heuristic',
        'YAMNet could not load (offline or blocked CDN). Using on-device spectral fallback.'
      );
    }

    // Run YAMNet inference every 220ms on a 16 kHz resampled, normalized rolling window
    if (yamnetReady && this.classifier) {
      this.classifyTimer = window.setInterval(() => {
        if (!this.isRunning || !this.classifier || !this.audioCtx) return;
        if (this.samplesCollected < Math.floor(this.audioCtx.sampleRate * 0.45)) return;

        // Unwrap circular buffer into chronological order
        const len = this.ringBuffer.length;
        const ordered = new Float32Array(len);
        const tailLen = len - this.writeIndex;
        ordered.set(this.ringBuffer.subarray(this.writeIndex), 0);
        ordered.set(this.ringBuffer.subarray(0, this.writeIndex), tailLen);

        const resampled = downsampleTo16k(ordered, this.audioCtx.sampleRate);
        const normalized = prepareForYamnet(resampled, this.micGain);

        try {
          const results = this.classifier.classify(normalized, TARGET_SAMPLE_RATE);
          // Pool PEAK score per category across ALL returned overlapping sub-windows!
          const bestByCategory = new Map<string, Category>();
          for (const res of results) {
            const cats = res.classifications?.[0]?.categories ?? [];
            for (const cat of cats) {
              const prev = bestByCategory.get(cat.categoryName);
              if (!prev || cat.score > prev.score) {
                bestByCategory.set(cat.categoryName, cat);
              }
            }
          }
          const pooled = Array.from(bestByCategory.values());
          const stats = this.computeSignalStats(
            this.timeData,
            this.freqData,
            this.audioCtx.sampleRate
          );
          const now = Date.now();
          const coughBandBurst = now < this.peakBurstExpiry;

          const cls = summarizeYamnetCategories(
            pooled,
            stats.rms,
            stats.centroidHz,
            stats.snr,
            coughBandBurst
          );

          // Hold brief cough peaks for 550ms so the UI meters don't blink away immediately
          if (cls.probabilities.cough >= 0.14) {
            this.recentCoughPeak = cls.probabilities.cough;
            this.recentCoughExpiry = now + 550;
          } else if (now < this.recentCoughExpiry) {
            cls.probabilities.cough = Math.max(cls.probabilities.cough, this.recentCoughPeak * 0.9);
          }

          this.latestClassification = cls;
        } catch {
          // Ignore single-frame inference errors
        }
      }, INFERENCE_INTERVAL_MS);
    }

    // 60fps waveform animation + live transient burst tracker
    const tick = () => {
      if (!this.isRunning || !this.analyser || !this.audioCtx) return;

      this.analyser.getFloatTimeDomainData(this.timeData);
      this.analyser.getByteFrequencyData(this.freqData);

      const stats = this.computeSignalStats(
        this.timeData,
        this.freqData,
        this.audioCtx.sampleRate
      );

      // Flag sharp cough-band impulse bursts for 650ms to reinforce short coughs
      const totalBand = Math.max(0.001, stats.lowBand + stats.coughBand + stats.highBand);
      const coughRatio = stats.coughBand / totalBand;
      if (
        stats.snr >= 2.8 &&
        stats.attack >= Math.max(0.015, stats.floor * 2.5) &&
        coughRatio >= 0.35 &&
        stats.centroidHz >= 380 &&
        stats.centroidHz <= 3500
      ) {
        this.peakBurstExpiry = Date.now() + 650;
      }

      if (this.engineMode === 'heuristic') {
        this.latestClassification = this.classifyHeuristic(stats);
      } else {
        // Keep inputLevel, rms, snr, and centroid buttery-smooth at 60fps
        this.latestClassification = {
          ...this.latestClassification,
          rmsEnergy: stats.rms,
          inputLevel: Math.min(1, stats.rms * 6.5 * Math.min(2, this.micGain * 0.6)),
          snr: Math.round(stats.snr * 10) / 10,
          centroidHz: Math.round(stats.centroidHz),
          timestamp: Date.now(),
        };
      }

      onFrame(this.timeData, this.latestClassification);
      this.rafId = requestAnimationFrame(tick);
    };

    this.rafId = requestAnimationFrame(tick);
    this.starting = false;
    return true;
  }

  stop(): void {
    // Invalidate any in-flight start() so a late model/mic resolution cannot turn the mic on.
    this.startToken += 1;
    this.starting = false;
    this.isRunning = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.classifyTimer !== null) {
      window.clearInterval(this.classifyTimer);
      this.classifyTimer = null;
    }
    if (this.processor) {
      this.processor.disconnect();
      this.processor.onaudioprocess = null;
      this.processor = null;
    }
    if (this.silentGain) {
      this.silentGain.disconnect();
      this.silentGain = null;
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

  private computeSignalStats(
    time: Float32Array,
    freq: Uint8Array,
    sampleRate: number
  ): {
    rms: number;
    zcr: number;
    floor: number;
    snr: number;
    attack: number;
    centroidHz: number;
    lowBand: number;
    coughBand: number;
    highBand: number;
  } {
    let sumSq = 0;
    let zeroCrossings = 0;
    for (let i = 0; i < time.length; i++) {
      const sample = time[i] * Math.min(2.5, this.micGain * 0.7);
      sumSq += sample * sample;
      if (i > 0 && (time[i] >= 0) !== (time[i - 1] >= 0)) {
        zeroCrossings++;
      }
    }
    const rms = time.length > 0 ? Math.sqrt(sumSq / time.length) : 0;
    const zcr = time.length > 0 ? zeroCrossings / time.length : 0;

    if (rms < this.noiseFloor * 1.4) {
      this.noiseFloor = this.noiseFloor * 0.96 + rms * 0.04;
    } else {
      this.noiseFloor = this.noiseFloor * 0.997 + rms * 0.003;
    }
    const floor = Math.max(0.005, this.noiseFloor);
    const snr = rms / floor;
    const attack = Math.max(0, rms - this.lastEnergy);
    this.lastEnergy = rms * 0.6 + this.lastEnergy * 0.4;

    const binHz = freq.length > 0 ? sampleRate / 2 / freq.length : 0;
    let weightedSum = 0;
    let totalMag = 0;
    let lowBand = 0;
    let coughBand = 0;
    let highBand = 0;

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
    return { rms, zcr, floor, snr, attack, centroidHz, lowBand, coughBand, highBand };
  }

  private classifyHeuristic(stats: {
    rms: number;
    zcr: number;
    floor: number;
    snr: number;
    attack: number;
    centroidHz: number;
    lowBand: number;
    coughBand: number;
    highBand: number;
  }): LiveClassification {
    const totalSafe = Math.max(0.001, stats.lowBand + stats.coughBand + stats.highBand);
    const coughBandRatio = stats.coughBand / totalSafe;
    const highBandRatio = stats.highBand / totalSafe;

    const silenceRaw = stats.snr < 1.8 ? 0.9 : Math.max(0.04, 1.7 / stats.snr);
    const burstScore = Math.min(1, stats.attack / (stats.floor * 3.8 + 0.01));
    const energyScore = Math.min(1, Math.max(0, (stats.snr - 1.8) / 6.5));

    const coughRaw =
      stats.snr > 2.4
        ? energyScore *
          (0.4 + 0.6 * burstScore) *
          (0.5 + coughBandRatio * 0.85 + highBandRatio * 0.4) *
          (stats.centroidHz >= 400 && stats.centroidHz <= 3400 ? 1.2 : 0.7) *
          (stats.zcr >= 0.035 ? 1.08 : 0.8)
        : 0.02;

    const throatRaw =
      stats.snr > 2.0
        ? energyScore *
          (stats.centroidHz >= 220 && stats.centroidHz <= 1400 ? 0.95 : 0.45) *
          (1 - burstScore * 0.45) *
          (0.6 + stats.lowBand / totalSafe)
        : 0.02;

    const speechRaw =
      stats.snr > 1.9
        ? energyScore *
          (1 - burstScore * 0.65) *
          (stats.centroidHz >= 280 && stats.centroidHz <= 2000 ? 0.85 : 0.4)
        : 0.03;

    const sum = silenceRaw + coughRaw + throatRaw + speechRaw;
    const probabilities: Record<SoundLabel, number> = {
      cough: coughRaw / sum,
      throat_clear: throatRaw / sum,
      sneeze: 0,
      wheeze: 0,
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
      rmsEnergy: stats.rms,
      inputLevel: Math.min(1, stats.rms * 6.5),
      snr: Math.round(stats.snr * 10) / 10,
      centroidHz: Math.round(stats.centroidHz),
      engineMode: 'heuristic',
      burstConfirmed: false,
      topRawClasses: [],
      timestamp: Date.now(),
    };
  }
}
