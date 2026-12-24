import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import { isSkinPixelYCbCr } from './rppgEngine';

const VISION_WASM_URL =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0/wasm';
const FACE_LANDMARKER_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

/**
 * Exact MediaPipe 478-point Face Mesh central forehead polygon indices.
 * Strictly above the eyebrows, below the hairline, and inside the temples:
 * ZERO lips, ZERO nose, ZERO eyes, ZERO eyebrows, ZERO ears.
 */
const FOREHEAD_POLYGON_INDICES = [109, 10, 338, 297, 299, 337, 151, 108, 69, 67];

export interface Point2D {
  x: number; // normalized [0, 1] in video frame coordinates
  y: number;
}

export interface ForeheadSample {
  /** Normalized forehead polygon vertices in original (unmirrored) video coordinates */
  polygon: Point2D[];
  r: number;
  g: number;
  b: number;
  skinPct: number;
  brightness: number;
}

/** Ray-casting point-in-polygon check */
function pointInPolygon(px: number, py: number, poly: Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export class ForeheadTracker {
  private landmarker: FaceLandmarker | null = null;
  private loadingPromise: Promise<boolean> | null = null;

  async ensureLoaded(): Promise<boolean> {
    if (this.landmarker) return true;
    if (this.loadingPromise) return this.loadingPromise;

    this.loadingPromise = (async () => {
      try {
        const vision = await FilesetResolver.forVisionTasks(VISION_WASM_URL);
        this.landmarker = await FaceLandmarker.createFromOptions(vision, {
          baseOptions: { modelAssetPath: FACE_LANDMARKER_MODEL_URL },
          runningMode: 'VIDEO',
          numFaces: 1,
          minFaceDetectionConfidence: 0.65,
          minFacePresenceConfidence: 0.65,
          minTrackingConfidence: 0.6,
        });
        return true;
      } catch {
        this.landmarker = null;
        return false;
      } finally {
        this.loadingPromise = null;
      }
    })();

    return this.loadingPromise;
  }

  /**
   * Detects a frontal face in `video`, verifies the forehead patch is visible
   * (rejecting side profiles/ears, lips-only, nose-only, hands, blankets, walls),
   * and samples mean RGB strictly from skin pixels inside the forehead polygon.
   */
  detectAndSample(
    video: HTMLVideoElement,
    sampleCanvas: HTMLCanvasElement,
    timestampMs: number
  ): ForeheadSample | null {
    if (!this.landmarker || video.readyState < 2) return null;

    let result;
    try {
      result = this.landmarker.detectForVideo(video, timestampMs);
    } catch {
      return null;
    }

    const landmarks = result.faceLandmarks?.[0];
    if (!landmarks || landmarks.length < 340) return null;

    // Require a reasonably frontal face so ears/cheek-only/extreme yaw are rejected
    const nose = landmarks[1];
    const leftCheek = landmarks[234];
    const rightCheek = landmarks[454];
    if (nose && leftCheek && rightCheek) {
      const distL = Math.abs(nose.x - leftCheek.x);
      const distR = Math.abs(rightCheek.x - nose.x);
      const ratio = Math.min(distL, distR) / Math.max(distL, distR, 1e-6);
      if (ratio < 0.35) return null;
    }

    const polygon: Point2D[] = FOREHEAD_POLYGON_INDICES.map((idx) => ({
      x: landmarks[idx].x,
      y: landmarks[idx].y,
    }));

    // Compute normalized bounding box and reject tiny/off-screen forehead patches
    let minX = 1;
    let maxX = 0;
    let minY = 1;
    let maxY = 0;
    for (const p of polygon) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    if (
      maxX - minX < 0.08 ||
      maxY - minY < 0.04 ||
      minX < 0.02 ||
      maxX > 0.98 ||
      minY < 0.01 ||
      maxY > 0.95
    ) {
      return null;
    }

    const ctx = sampleCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;

    const w = sampleCanvas.width;
    const h = sampleCanvas.height;
    ctx.drawImage(video, 0, 0, w, h);

    const x0 = Math.max(0, Math.floor(minX * w));
    const y0 = Math.max(0, Math.floor(minY * h));
    const x1 = Math.min(w - 1, Math.ceil(maxX * w));
    const y1 = Math.min(h - 1, Math.ceil(maxY * h));
    const rw = Math.max(1, x1 - x0);
    const rh = Math.max(1, y1 - y0);

    const data = ctx.getImageData(x0, y0, rw, rh).data;
    const pxPoly = polygon.map((p) => ({ x: p.x * w - x0, y: p.y * h - y0 }));

    let rSkin = 0;
    let gSkin = 0;
    let bSkin = 0;
    let skinCount = 0;
    let polyCount = 0;
    let brightnessSum = 0;

    for (let py = 0; py < rh; py++) {
      for (let px = 0; px < rw; px++) {
        if (!pointInPolygon(px + 0.5, py + 0.5, pxPoly)) continue;
        polyCount += 1;
        const idx = (py * rw + px) * 4;
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];
        brightnessSum += (r + g + b) / 3;
        if (isSkinPixelYCbCr(r, g, b)) {
          rSkin += r;
          gSkin += g;
          bSkin += b;
          skinCount += 1;
        }
      }
    }

    if (polyCount === 0) return null;
    const brightness = brightnessSum / polyCount;
    const skinPct = Math.round((skinCount / polyCount) * 100);

    if (skinCount === 0) {
      return { polygon, r: 0, g: 0, b: 0, skinPct: 0, brightness };
    }

    return {
      polygon,
      r: rSkin / skinCount,
      g: gSkin / skinCount,
      b: bSkin / skinCount,
      skinPct,
      brightness,
    };
  }

  close(): void {
    this.landmarker?.close();
    this.landmarker = null;
  }
}
