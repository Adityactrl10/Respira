import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import { isSkinPixelYCbCr } from './rppgEngine';

const VISION_WASM_URL =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0/wasm';
const FACE_LANDMARKER_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

/**
 * Exact MediaPipe 478-point Face Mesh Multi-ROI polygons (research-standard rPPG zones):
 * - Forehead: strictly above eyebrows, below hairline, between temples
 * - Left & Right Cheeks: high-capillary malar regions below eyes, strictly clear of nose, lips & ears
 */
const FOREHEAD_INDICES = [109, 10, 338, 297, 299, 337, 151, 108, 69, 67];
const LEFT_CHEEK_INDICES = [117, 118, 101, 205, 187, 123, 147, 213, 192, 50];
const RIGHT_CHEEK_INDICES = [346, 347, 330, 425, 411, 352, 376, 433, 416, 280];

export interface Point2D {
  x: number; // normalized [0, 1] in video frame coordinates
  y: number;
}

export interface RoiZoneResult {
  name: 'forehead' | 'left_cheek' | 'right_cheek';
  polygon: Point2D[];
  r: number;
  g: number;
  b: number;
  skinPct: number;
  skinPixels: number;
  brightness: number;
}

export interface MultiRoiSample {
  zones: RoiZoneResult[];
  /** Skin-pixel-weighted fused mean RGB across all valid zones */
  r: number;
  g: number;
  b: number;
  skinPct: number;
  brightness: number;
  validZoneCount: number;
}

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

function samplePolygon(
  name: RoiZoneResult['name'],
  indices: number[],
  landmarks: Array<{ x: number; y: number }>,
  data: Uint8ClampedArray,
  w: number,
  h: number
): RoiZoneResult | null {
  const polygon: Point2D[] = indices.map((idx) => ({
    x: landmarks[idx].x,
    y: landmarks[idx].y,
  }));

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
    maxX - minX < 0.045 ||
    maxY - minY < 0.03 ||
    minX < 0.01 ||
    maxX > 0.99 ||
    minY < 0.01 ||
    maxY > 0.98
  ) {
    return null;
  }

  const x0 = Math.max(0, Math.floor(minX * w));
  const y0 = Math.max(0, Math.floor(minY * h));
  const x1 = Math.min(w - 1, Math.ceil(maxX * w));
  const y1 = Math.min(h - 1, Math.ceil(maxY * h));

  const pxPoly = polygon.map((p) => ({ x: p.x * w, y: p.y * h }));

  let rSkin = 0;
  let gSkin = 0;
  let bSkin = 0;
  let skinCount = 0;
  let polyCount = 0;
  let brightnessSum = 0;

  for (let py = y0; py <= y1; py++) {
    for (let px = x0; px <= x1; px++) {
      if (!pointInPolygon(px + 0.5, py + 0.5, pxPoly)) continue;
      polyCount += 1;
      const idx = (py * w + px) * 4;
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
    return { name, polygon, r: 0, g: 0, b: 0, skinPct: 0, skinPixels: 0, brightness };
  }

  return {
    name,
    polygon,
    r: rSkin / skinCount,
    g: gSkin / skinCount,
    b: bSkin / skinCount,
    skinPct,
    skinPixels: skinCount,
    brightness,
  };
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
   * Detects a frontal face in `video`, isolates Forehead + Left Cheek + Right Cheek polygons
   * (zero lips, zero nose, zero ears, zero eyes, zero blankets), and returns skin-pixel-weighted RGB.
   */
  detectAndSample(
    video: HTMLVideoElement,
    sampleCanvas: HTMLCanvasElement,
    timestampMs: number
  ): MultiRoiSample | null {
    if (!this.landmarker || video.readyState < 2) return null;

    let result;
    try {
      result = this.landmarker.detectForVideo(video, timestampMs);
    } catch {
      return null;
    }

    const landmarks = result.faceLandmarks?.[0];
    if (!landmarks || landmarks.length < 455) return null;

    // Strict frontal symmetry check (rejects side profiles / ears-only)
    const nose = landmarks[1];
    const leftEdge = landmarks[234];
    const rightEdge = landmarks[454];
    if (nose && leftEdge && rightEdge) {
      const distL = Math.abs(nose.x - leftEdge.x);
      const distR = Math.abs(rightEdge.x - nose.x);
      const ratio = Math.min(distL, distR) / Math.max(distL, distR, 1e-6);
      if (ratio < 0.35) return null;
    }

    const ctx = sampleCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;

    const w = sampleCanvas.width;
    const h = sampleCanvas.height;
    ctx.drawImage(video, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;

    const zones: RoiZoneResult[] = [];
    const fh = samplePolygon('forehead', FOREHEAD_INDICES, landmarks, data, w, h);
    const lc = samplePolygon('left_cheek', LEFT_CHEEK_INDICES, landmarks, data, w, h);
    const rc = samplePolygon('right_cheek', RIGHT_CHEEK_INDICES, landmarks, data, w, h);

    if (fh) zones.push(fh);
    if (lc) zones.push(lc);
    if (rc) zones.push(rc);
    if (zones.length === 0) return null;

    // Skin-pixel-weighted fusion (forehead given slight 1.2× priority as top rPPG bed)
    let wSum = 0;
    let rAcc = 0;
    let gAcc = 0;
    let bAcc = 0;
    let brightAcc = 0;
    let brightN = 0;
    let validZoneCount = 0;
    let skinPctAcc = 0;

    for (const z of zones) {
      brightAcc += z.brightness;
      brightN += 1;
      skinPctAcc += z.skinPct;
      if (z.skinPct >= 35 && z.skinPixels > 0) {
        validZoneCount += 1;
        const zoneWeight = z.skinPixels * (z.name === 'forehead' ? 1.25 : 1.0);
        wSum += zoneWeight;
        rAcc += z.r * zoneWeight;
        gAcc += z.g * zoneWeight;
        bAcc += z.b * zoneWeight;
      }
    }

    const avgBrightness = brightN > 0 ? brightAcc / brightN : 0;
    const avgSkinPct = Math.round(skinPctAcc / zones.length);

    if (wSum === 0 || validZoneCount === 0) {
      return {
        zones,
        r: 0,
        g: 0,
        b: 0,
        skinPct: avgSkinPct,
        brightness: avgBrightness,
        validZoneCount: 0,
      };
    }

    return {
      zones,
      r: rAcc / wSum,
      g: gAcc / wSum,
      b: bAcc / wSum,
      skinPct: avgSkinPct,
      brightness: avgBrightness,
      validZoneCount,
    };
  }

  close(): void {
    this.landmarker?.close();
    this.landmarker = null;
  }
}
