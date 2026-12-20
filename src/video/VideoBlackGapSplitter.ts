export interface DetectedVideoSegment {
  startTime: number;
  endTime: number;
}

export interface DetectClipsOptions {
  minGapSec?: number;
  minClipSec?: number;
  maxClips?: number;
  onProgress?: (percent: number) => void;
}

const SAMPLE_W = 48;
const SAMPLE_H = 27;

function seekVideo(video: HTMLVideoElement, targetTime: number): Promise<void> {
  return new Promise((resolve) => {
    const safeTime = Math.max(0, targetTime);
    if (Math.abs(video.currentTime - safeTime) <= 0.005 && video.readyState >= video.HAVE_CURRENT_DATA) {
      resolve();
      return;
    }
    let settled = false;
    const timer = window.setTimeout(finish, 900);
    function finish(): void {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.removeEventListener('seeked', finish);
      resolve();
    }
    video.addEventListener('seeked', finish, { once: true });
    try {
      video.currentTime = safeTime;
    } catch {
      finish();
    }
  });
}

function isFrameBlank(
  video: HTMLVideoElement,
  ctx: CanvasRenderingContext2D,
): boolean {
  try {
    ctx.drawImage(video, 0, 0, SAMPLE_W, SAMPLE_H);
  } catch {
    return false;
  }
  const data = ctx.getImageData(0, 0, SAMPLE_W, SAMPLE_H).data;
  const totalPixels = SAMPLE_W * SAMPLE_H;
  let lumaSum = 0;
  let brightCount = 0;

  for (let i = 0; i < data.length; i += 4) {
    // Rec. 601 approximate luma
    const luma = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
    lumaSum += luma;
    if (luma > 32) {
      brightCount += 1;
    }
  }

  const meanLuma = lumaSum / totalPixels;
  const brightRatio = brightCount / totalPixels;
  return meanLuma <= 18 && brightRatio < 0.015;
}

/**
 * Scans a local video blob URL for blank/black separator gaps and returns
 * trimmed Start/End clip ranges separated by those gaps.
 */
export async function detectClipsByBlackGaps(
  videoUrl: string,
  knownDuration: number,
  options: DetectClipsOptions = {},
): Promise<DetectedVideoSegment[]> {
  const minGapSec = options.minGapSec ?? 0.35;
  const minClipSec = options.minClipSec ?? 0.2;
  const maxClips = options.maxClips ?? 24;
  const onProgress = options.onProgress;

  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = videoUrl;

  const canvas = document.createElement('canvas');
  canvas.width = SAMPLE_W;
  canvas.height = SAMPLE_H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('Could not acquire 2D canvas context for video scanning');
  }

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('Timed out loading video metadata')), 8000);
      video.addEventListener(
        'loadedmetadata',
        () => {
          window.clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      video.addEventListener(
        'error',
        () => {
          window.clearTimeout(timer);
          reject(new Error('Could not decode video for auto-split'));
        },
        { once: true },
      );
    });

    if (video.duration === Number.POSITIVE_INFINITY) {
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, 4000);
        const done = (): void => {
          window.clearTimeout(timer);
          video.removeEventListener('timeupdate', done);
          resolve();
        };
        video.addEventListener('timeupdate', done, { once: true });
        try {
          video.currentTime = 1e10;
        } catch {
          done();
        }
      });
    }

    const duration =
      Number.isFinite(video.duration) && video.duration > 0 ? video.duration : knownDuration;
    if (!Number.isFinite(duration) || duration <= 0.1) {
      return [];
    }

    onProgress?.(2);

    // Warm seek so Chromium decodes a real frame before sampling.
    await seekVideo(video, Math.min(0.02, duration * 0.5));

    const step =
      duration <= 20
        ? 0.15
        : duration <= 90
          ? 0.25
          : Math.min(0.4, duration / 260);

    const maxSeek = Math.max(0, duration - 0.01);
    const samples: Array<{ t: number; blank: boolean }> = [];
    const totalSteps = Math.max(1, Math.ceil(duration / step));

    for (let i = 0; i <= totalSteps; i++) {
      const t = Math.min(maxSeek, i * step);
      await seekVideo(video, t);
      samples.push({ t, blank: isFrameBlank(video, ctx) });
      onProgress?.(Math.min(75, Math.round(2 + (i / totalSteps) * 73)));
      if (t >= maxSeek) break;
    }

    // Build initial non-blank intervals and bridge brief blank dips shorter than minGapSec.
    const rawRuns: Array<{ startIdx: number; endIdx: number }> = [];
    let runStart = -1;
    for (let i = 0; i < samples.length; i++) {
      if (!samples[i].blank) {
        if (runStart < 0) runStart = i;
      } else if (runStart >= 0) {
        rawRuns.push({ startIdx: runStart, endIdx: i - 1 });
        runStart = -1;
      }
    }
    if (runStart >= 0) {
      rawRuns.push({ startIdx: runStart, endIdx: samples.length - 1 });
    }

    if (rawRuns.length === 0) {
      onProgress?.(100);
      return [];
    }

    const merged: Array<{ startIdx: number; endIdx: number }> = [rawRuns[0]];
    for (let i = 1; i < rawRuns.length; i++) {
      const prev = merged[merged.length - 1];
      const curr = rawRuns[i];
      const gapSec = samples[curr.startIdx].t - samples[prev.endIdx].t;
      if (gapSec < minGapSec) {
        prev.endIdx = curr.endIdx;
      } else {
        merged.push(curr);
      }
    }

    // Pass 2: binary-search refine interior blank<->content transitions (4 seeks per edge).
    const segments: DetectedVideoSegment[] = [];
    for (let i = 0; i < merged.length && segments.length < maxClips; i++) {
      const run = merged[i];
      let segStart = samples[run.startIdx].t;
      let segEnd = run.endIdx === samples.length - 1 ? duration : samples[run.endIdx].t;

      const hasLeadingBlank = run.startIdx > 0;
      if (hasLeadingBlank) {
        let lo = samples[run.startIdx - 1].t;
        let hi = samples[run.startIdx].t;
        for (let iter = 0; iter < 4; iter++) {
          const mid = (lo + hi) * 0.5;
          await seekVideo(video, mid);
          if (isFrameBlank(video, ctx)) lo = mid;
          else hi = mid;
        }
        segStart = hi;
      }

      const hasTrailingBlank = run.endIdx < samples.length - 1;
      if (hasTrailingBlank) {
        let lo = samples[run.endIdx].t;
        let hi = samples[run.endIdx + 1].t;
        for (let iter = 0; iter < 4; iter++) {
          const mid = (lo + hi) * 0.5;
          await seekVideo(video, mid);
          if (isFrameBlank(video, ctx)) hi = mid;
          else lo = mid;
        }
        segEnd = lo;
      }

      // Small safety inset away from black edges so loops never show a trailing blank frame.
      if (segEnd - segStart > 0.35) {
        if (hasLeadingBlank) segStart += 0.03;
        if (hasTrailingBlank) segEnd -= 0.03;
      }

      if (segEnd - segStart >= minClipSec) {
        segments.push({
          startTime: Number(Math.max(0, segStart).toFixed(2)),
          endTime: Number(Math.min(duration, segEnd).toFixed(2)),
        });
      }

      onProgress?.(Math.min(100, Math.round(75 + ((i + 1) / merged.length) * 25)));
    }

    onProgress?.(100);
    return segments;
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
}
