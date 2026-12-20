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
    if (Math.abs(video.currentTime - safeTime) <= 0.001 && video.readyState >= video.HAVE_CURRENT_DATA) {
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
    if (luma > 36) {
      brightCount += 1;
    }
  }

  const meanLuma = lumaSum / totalPixels;
  const brightRatio = brightCount / totalPixels;
  return meanLuma <= 22 && brightRatio < 0.02;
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
  const minGapSec = options.minGapSec ?? 0.06;
  const minClipSec = options.minClipSec ?? 0.15;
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

  const refineEdge = async (
    loT: number,
    hiT: number,
    loIsBlank: boolean,
  ): Promise<{ blankEdge: number; contentEdge: number; mid: number }> => {
    let lo = loT;
    let hi = hiT;
    for (let iter = 0; iter < 4; iter++) {
      const mid = (lo + hi) * 0.5;
      await seekVideo(video, mid);
      const blank = isFrameBlank(video, ctx);
      if (loIsBlank) {
        if (blank) lo = mid;
        else hi = mid;
      } else {
        if (blank) hi = mid;
        else lo = mid;
      }
    }
    return loIsBlank
      ? { blankEdge: lo, contentEdge: hi, mid: (lo + hi) * 0.5 }
      : { blankEdge: hi, contentEdge: lo, mid: (lo + hi) * 0.5 };
  };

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

    const idealStep = Math.max(0.03, Math.min(0.25, minGapSec * 0.5));
    const maxCoarseSamples = 650;
    const step = Math.max(idealStep, duration / maxCoarseSamples);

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

    // Build maximal contiguous non-blank sample runs.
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

    // Pass 2: refine candidate blank gaps BEFORE merging so short 2-5 frame gaps are measured accurately.
    const hasLeadingBlankFirst = rawRuns[0].startIdx > 0;
    let openStart = 0;
    if (hasLeadingBlankFirst) {
      const edge = await refineEdge(samples[rawRuns[0].startIdx - 1].t, samples[rawRuns[0].startIdx].t, true);
      openStart = edge.contentEdge;
    }

    const finalized: Array<{
      start: number;
      end: number;
      hasLeadingBlank: boolean;
      hasTrailingBlank: boolean;
    }> = [];
    let openHasLeadingBlank = hasLeadingBlankFirst;

    const interiorCount = Math.max(1, rawRuns.length - 1);
    for (let i = 1; i < rawRuns.length; i++) {
      const prev = rawRuns[i - 1];
      const curr = rawRuns[i];
      const maxPossibleGap = samples[curr.startIdx].t - samples[prev.endIdx].t;

      if (maxPossibleGap >= minGapSec) {
        const leftEdge = await refineEdge(samples[prev.endIdx].t, samples[prev.endIdx + 1].t, false);
        const rightEdge = await refineEdge(samples[curr.startIdx - 1].t, samples[curr.startIdx].t, true);
        const trueGapSec = rightEdge.mid - leftEdge.mid;
        if (trueGapSec >= minGapSec) {
          finalized.push({
            start: openStart,
            end: leftEdge.contentEdge,
            hasLeadingBlank: openHasLeadingBlank,
            hasTrailingBlank: true,
          });
          openStart = rightEdge.contentEdge;
          openHasLeadingBlank = true;
        }
      }

      onProgress?.(Math.min(98, Math.round(75 + (i / interiorCount) * 23)));
    }

    const lastRun = rawRuns[rawRuns.length - 1];
    const hasTrailingBlankLast = lastRun.endIdx < samples.length - 1;
    let finalEnd = duration;
    if (hasTrailingBlankLast) {
      const edge = await refineEdge(samples[lastRun.endIdx].t, samples[lastRun.endIdx + 1].t, false);
      finalEnd = edge.contentEdge;
    }
    finalized.push({
      start: openStart,
      end: finalEnd,
      hasLeadingBlank: openHasLeadingBlank,
      hasTrailingBlank: hasTrailingBlankLast,
    });

    const segments: DetectedVideoSegment[] = [];
    for (let i = 0; i < finalized.length && segments.length < maxClips; i++) {
      const seg = finalized[i];
      const rawSpan = seg.end - seg.start;
      const inset = rawSpan > 0.16 ? Math.min(0.02, rawSpan * 0.05) : 0;
      const segStart = seg.hasLeadingBlank ? seg.start + inset : seg.start;
      const segEnd = seg.hasTrailingBlank ? seg.end - inset : seg.end;

      if (segEnd - segStart >= minClipSec) {
        segments.push({
          startTime: Number(Math.max(0, segStart).toFixed(2)),
          endTime: Number(Math.min(duration, segEnd).toFixed(2)),
        });
      }
    }

    onProgress?.(100);
    return segments;
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
}
