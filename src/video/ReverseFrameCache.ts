const MAX_CACHE_FRAMES = 96;
const MAX_CACHE_WIDTH = 960;

interface CachedFrame {
  time: number;
  bitmap: ImageBitmap;
}

/**
 * Caches forward-decoded video frames as GPU-backed ImageBitmaps so backward
 * boomerang playback draws smoothly onto a canvas/texture without triggering
 * Chromium's flickery backward hardware-decoder seeks.
 */
export class ReverseFrameCache {
  private readonly frames: CachedFrame[] = [];
  private readonly stagingCanvas: HTMLCanvasElement;
  private readonly stagingCtx: CanvasRenderingContext2D | null;

  private capturing = false;
  private generation = 0;
  private cachedStart = -1;
  private cachedEnd = -1;
  private lastDrawnIndex = -1;

  constructor() {
    this.stagingCanvas = document.createElement('canvas');
    this.stagingCtx = this.stagingCanvas.getContext('2d');
  }

  invalidateIfRangeChanged(start: number, end: number): void {
    if (
      this.cachedStart < 0 ||
      Math.abs(start - this.cachedStart) > 0.02 ||
      Math.abs(end - this.cachedEnd) > 0.02
    ) {
      this.clear();
      this.cachedStart = start;
      this.cachedEnd = end;
    }
  }

  captureIfNeeded(videoEl: HTMLVideoElement, start: number, end: number): void {
    if (
      this.capturing ||
      !this.stagingCtx ||
      videoEl.seeking ||
      videoEl.ended ||
      videoEl.readyState < videoEl.HAVE_CURRENT_DATA ||
      videoEl.videoWidth <= 0 ||
      videoEl.videoHeight <= 0 ||
      this.frames.length >= MAX_CACHE_FRAMES
    ) {
      return;
    }

    const span = Math.max(0.05, end - start);
    const minGap = Math.max(0.016, span / MAX_CACHE_FRAMES);
    const t = videoEl.currentTime;
    if (!Number.isFinite(t) || t < start - 0.002 || t > end + 0.002) {
      return;
    }

    const clampedT = Math.max(start, Math.min(end, t));
    if (this.hasFrameNear(clampedT, minGap * 0.85)) {
      return;
    }

    const scale = Math.min(1, MAX_CACHE_WIDTH / videoEl.videoWidth);
    const targetW = Math.max(2, Math.round(videoEl.videoWidth * scale));
    const targetH = Math.max(2, Math.round(videoEl.videoHeight * scale));
    if (this.stagingCanvas.width !== targetW || this.stagingCanvas.height !== targetH) {
      this.stagingCanvas.width = targetW;
      this.stagingCanvas.height = targetH;
    }

    // Stage through a 2D canvas to avoid Chromium InvalidStateError on raw <video> bitmaps.
    try {
      this.stagingCtx.drawImage(videoEl, 0, 0, targetW, targetH);
    } catch {
      return;
    }

    if (typeof createImageBitmap !== 'function') {
      return;
    }

    const gen = this.generation;
    this.capturing = true;
    void createImageBitmap(this.stagingCanvas)
      .then((bitmap) => {
        if (gen !== this.generation || this.frames.length >= MAX_CACHE_FRAMES) {
          bitmap.close();
          return;
        }
        this.insertSorted({ time: clampedT, bitmap });
      })
      .catch(() => {
        // Ignore transient decode/GPU snapshot failures
      })
      .finally(() => {
        this.capturing = false;
      });
  }

  private hasFrameNear(targetTime: number, tolerance: number): boolean {
    if (this.frames.length === 0) return false;
    const idx = this.findClosestIndex(targetTime);
    return Math.abs(this.frames[idx].time - targetTime) < tolerance;
  }

  private insertSorted(entry: CachedFrame): void {
    let lo = 0;
    let hi = this.frames.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.frames[mid].time < entry.time) lo = mid + 1;
      else hi = mid;
    }
    this.frames.splice(lo, 0, entry);
    if (this.lastDrawnIndex >= lo) {
      this.lastDrawnIndex += 1;
    }
  }

  private findClosestIndex(targetTime: number): number {
    const n = this.frames.length;
    if (n <= 1) return 0;
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.frames[mid].time < targetTime) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) {
      const prevDiff = Math.abs(this.frames[lo - 1].time - targetTime);
      const currDiff = Math.abs(this.frames[lo].time - targetTime);
      if (prevDiff <= currDiff) return lo - 1;
    }
    return lo;
  }

  hasFrames(): boolean {
    return this.frames.length >= 2;
  }

  hasAnyFrame(): boolean {
    return this.frames.length >= 1;
  }

  getFrameCount(): number {
    return this.frames.length;
  }

  snapshotVideoToCanvas(videoEl: HTMLVideoElement, destCanvas: HTMLCanvasElement): boolean {
    if (
      videoEl.seeking ||
      videoEl.readyState < videoEl.HAVE_CURRENT_DATA ||
      videoEl.videoWidth <= 0 ||
      videoEl.videoHeight <= 0
    ) {
      return false;
    }
    const scale = Math.min(1, MAX_CACHE_WIDTH / videoEl.videoWidth);
    const targetW = Math.max(2, Math.round(videoEl.videoWidth * scale));
    const targetH = Math.max(2, Math.round(videoEl.videoHeight * scale));
    if (destCanvas.width !== targetW || destCanvas.height !== targetH) {
      destCanvas.width = targetW;
      destCanvas.height = targetH;
    }
    const ctx = destCanvas.getContext('2d');
    if (!ctx) return false;
    try {
      ctx.drawImage(videoEl, 0, 0, targetW, targetH);
    } catch {
      return false;
    }
    this.lastDrawnIndex = -1;
    return true;
  }

  drawClosestFrame(
    targetTime: number,
    destCanvas: HTMLCanvasElement,
    force = false,
  ): boolean {
    if (this.frames.length === 0) return false;
    const idx = this.findClosestIndex(targetTime);
    const frame = this.frames[idx];
    const sizeChanged =
      destCanvas.width !== frame.bitmap.width || destCanvas.height !== frame.bitmap.height;

    if (!force && idx === this.lastDrawnIndex && !sizeChanged) {
      return false;
    }

    if (sizeChanged) {
      destCanvas.width = frame.bitmap.width;
      destCanvas.height = frame.bitmap.height;
    }
    const ctx = destCanvas.getContext('2d');
    if (!ctx) return false;
    ctx.drawImage(frame.bitmap, 0, 0);
    this.lastDrawnIndex = idx;
    return true;
  }

  resetDrawCursor(): void {
    this.lastDrawnIndex = -1;
  }

  clear(): void {
    this.generation += 1;
    for (const f of this.frames) {
      f.bitmap.close();
    }
    this.frames.length = 0;
    this.cachedStart = -1;
    this.cachedEnd = -1;
    this.lastDrawnIndex = -1;
  }

  dispose(): void {
    this.clear();
  }
}
