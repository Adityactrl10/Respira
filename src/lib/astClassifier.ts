/**
 * Lazy-loaded MIT Audio Spectrogram Transformer (AST) running 100% locally in
 * the browser via `@huggingface/transformers` (ONNX Runtime WebAssembly).
 *
 * Model: `Xenova/ast-finetuned-audioset-10-10-0.4593` (quantized q8, ~90 MB,
 * cached permanently in browser Cache API after first load).
 * AudioSet mAP: ~0.459 (vs ~0.306 for YAMNet) — dramatically improves recall
 * on quiet, brief, or dry single coughs when run in 2-stage Ensemble mode!
 *
 * Zero audio bytes ever leave the device.
 */

export interface AstPrediction {
  label: string;
  score: number;
}

export interface AstVerifyResult {
  coughScore: number;
  throatClearScore: number;
  sneezeScore: number;
  wheezeScore: number;
  speechScore: number;
  topClasses: AstPrediction[];
}

type AudioPipelineFn = (
  input: Float32Array,
  options?: { top_k?: number }
) => Promise<AstPrediction[]>;

const AST_MODEL_ID = 'Xenova/ast-finetuned-audioset-10-10-0.4593';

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
  'talking',
];

let pipelinePromise: Promise<AudioPipelineFn | null> | null = null;
let loadedPipeline: AudioPipelineFn | null = null;

export function isAstLoaded(): boolean {
  return loadedPipeline !== null;
}

/**
 * Lazily downloads & initializes the quantized AST ONNX pipeline.
 * Reports download progress percentage `[0..100]` when available.
 */
export async function loadAstModel(
  onProgress?: (pct: number, statusText: string) => void
): Promise<boolean> {
  if (loadedPipeline) return true;
  if (!pipelinePromise) {
    pipelinePromise = (async () => {
      try {
        onProgress?.(5, 'Initializing ONNX Audio Transformer runtime…');
        const transformers = await import('@huggingface/transformers');
        // Keep browser cache enabled and avoid local filesystem probes
        if (transformers.env) {
          transformers.env.allowLocalModels = false;
          transformers.env.useBrowserCache = true;
        }

        const pipe = await transformers.pipeline('audio-classification', AST_MODEL_ID, {
          dtype: 'q8',
          progress_callback: (info: { status?: string; progress?: number; file?: string }) => {
            if (typeof info.progress === 'number') {
              const pct = Math.max(5, Math.min(99, Math.round(info.progress)));
              onProgress?.(
                pct,
                `Downloading AST Transformer (${pct}%) — cached after first load…`
              );
            } else if (info.status === 'ready') {
              onProgress?.(100, 'AST Transformer ready');
            }
          },
        });

        loadedPipeline = pipe as unknown as AudioPipelineFn;
        onProgress?.(100, 'AST Transformer ready');
        return loadedPipeline;
      } catch {
        pipelinePromise = null;
        return null;
      }
    })();
  }
  const result = await pipelinePromise;
  return result !== null;
}

/**
 * Classifies a 16 kHz mono Float32 PCM audio clip with MIT AST (527 AudioSet classes).
 * Returns structured respiratory class probabilities for 2-stage Ensemble fusion.
 */
export async function verifyWithAst(audio16k: Float32Array): Promise<AstVerifyResult | null> {
  if (!loadedPipeline || audio16k.length < 16_000 * 0.5) return null;
  try {
    const raw = await loadedPipeline(audio16k, { top_k: 25 });
    const preds = Array.isArray(raw) ? raw : [];

    let coughScore = 0;
    let throatClearScore = 0;
    let sneezeScore = 0;
    let wheezeScore = 0;
    let speechScore = 0;

    for (const p of preds) {
      const n = p.label.toLowerCase();
      if (n.includes('cough')) {
        coughScore = 1 - (1 - coughScore) * (1 - p.score);
      } else if (n.includes('throat clearing')) {
        throatClearScore = Math.max(throatClearScore, p.score);
      } else if (n.includes('sneeze') || n.includes('sniff') || n.includes('snort')) {
        sneezeScore = Math.max(sneezeScore, p.score);
      } else if (
        n.includes('wheeze') ||
        n.includes('stridor') ||
        n.includes('gasp') ||
        n.includes('breathing')
      ) {
        wheezeScore = Math.max(wheezeScore, p.score);
      } else if (SPEECH_KEYWORDS.some((kw) => n.includes(kw))) {
        speechScore = Math.max(speechScore, p.score);
      }
    }

    return {
      coughScore,
      throatClearScore,
      sneezeScore,
      wheezeScore,
      speechScore,
      topClasses: preds.slice(0, 6),
    };
  } catch {
    return null;
  }
}
