import type { VideoLoopStyle } from '../scenes/VideoLoopScene';
import type { VideoPlayMode } from './VideoTriggerEngine';

export type AutoSplitMode = 'smart' | 'gaps';
export type SmartClipKind = 'hit' | 'loop' | 'motion' | 'shot';

export interface SmartVjClip {
  startTime: number;
  endTime: number;
  kind: SmartClipKind;
  tag: string;
  motionEnergy: number;
  visualRichness: number;
  playMode: VideoPlayMode;
  syncBeats: number;
  loopStyle: VideoLoopStyle;
  loopSweepBeats: number;
  loopHoldBeats: number;
}

export interface SmartVjAnalysisStats {
  duration: number;
  shotsDetected: number;
  blankRunsSkipped: number;
  longShotsSubdivided: number;
  duplicatesRemoved: number;
}

export interface SmartVjAnalysisResult {
  clips: SmartVjClip[];
  summary: string;
  stats: SmartVjAnalysisStats;
}

export interface SmartVjAnalyzeOptions {
  target: 'triggers' | 'loops';
  bpm: number;
  maxClips?: number;
  onProgress?: (percent: number, stage?: string) => void;
}

interface FrameFeatures {
  t: number;
  isBlank: boolean;
  meanLuma: number;
  richness: number;
  hist: Float32Array;
  grid: Float32Array;
  luma: Float32Array;
}

interface ShotRange {
  shotIndex: number;
  start: number;
  end: number;
  startSampleIdx: number;
  endSampleIdx: number;
}

interface CandidateSegment {
  shotIndex: number;
  startTime: number;
  endTime: number;
  meanHist: Float32Array;
  meanGrid: Float32Array;
  motionEnergy: number;
  peakMotion: number;
  visualRichness: number;
  quality: number;
  fromSubdivision: boolean;
}

const SAMPLE_W = 64;
const SAMPLE_H = 36;
const GRID_X = 8;
const GRID_Y = 6;
const GRID_CELLS = GRID_X * GRID_Y;
const HIST_BINS = 64; // 4 x 4 x 4 RGB
const PIXEL_COUNT = SAMPLE_W * SAMPLE_H;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
}

function seekVideo(video: HTMLVideoElement, targetTime: number): Promise<void> {
  return new Promise((resolve) => {
    const safeTime = Math.max(0, targetTime);
    if (
      Math.abs(video.currentTime - safeTime) <= 0.001 &&
      video.readyState >= video.HAVE_CURRENT_DATA
    ) {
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

function extractFrameFeatures(
  video: HTMLVideoElement,
  ctx: CanvasRenderingContext2D,
  t: number,
): FrameFeatures | null {
  try {
    ctx.drawImage(video, 0, 0, SAMPLE_W, SAMPLE_H);
  } catch {
    return null;
  }

  const data = ctx.getImageData(0, 0, SAMPLE_W, SAMPLE_H).data;
  const hist = new Float32Array(HIST_BINS);
  const grid = new Float32Array(GRID_CELLS * 3);
  const gridCounts = new Float32Array(GRID_CELLS);
  const luma = new Float32Array(PIXEL_COUNT);

  let lumaSum = 0;
  let lumaSqSum = 0;
  let satSum = 0;
  let brightCount = 0;
  let darkCount = 0;

  for (let y = 0; y < SAMPLE_H; y++) {
    const gy = Math.min(GRID_Y - 1, Math.floor((y * GRID_Y) / SAMPLE_H));
    for (let x = 0; x < SAMPLE_W; x++) {
      const pIdx = y * SAMPLE_W + x;
      const o = pIdx * 4;
      const r = data[o];
      const g = data[o + 1];
      const b = data[o + 2];

      const luma255 = r * 0.299 + g * 0.587 + b * 0.114;
      const lumaNorm = luma255 / 255;
      luma[pIdx] = lumaNorm;
      lumaSum += luma255;
      lumaSqSum += lumaNorm * lumaNorm;
      if (luma255 > 36) brightCount += 1;
      if (luma255 < 220) darkCount += 1;

      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      satSum += maxC > 0 ? (maxC - minC) / maxC : 0;

      const rBin = Math.min(3, r >> 6);
      const gBin = Math.min(3, g >> 6);
      const bBin = Math.min(3, b >> 6);
      hist[rBin * 16 + gBin * 4 + bBin] += 1;

      const gx = Math.min(GRID_X - 1, Math.floor((x * GRID_X) / SAMPLE_W));
      const cell = gy * GRID_X + gx;
      const cOff = cell * 3;
      grid[cOff] += r / 255;
      grid[cOff + 1] += g / 255;
      grid[cOff + 2] += b / 255;
      gridCounts[cell] += 1;
    }
  }

  for (let i = 0; i < HIST_BINS; i++) {
    hist[i] /= PIXEL_COUNT;
  }
  for (let c = 0; c < GRID_CELLS; c++) {
    const cnt = Math.max(1, gridCounts[c]);
    const cOff = c * 3;
    grid[cOff] /= cnt;
    grid[cOff + 1] /= cnt;
    grid[cOff + 2] /= cnt;
  }

  let edgeSum = 0;
  let edgePairs = 0;
  for (let y = 0; y < SAMPLE_H - 1; y++) {
    const row = y * SAMPLE_W;
    for (let x = 0; x < SAMPLE_W - 1; x++) {
      const idx = row + x;
      const cur = luma[idx];
      edgeSum += Math.abs(luma[idx + 1] - cur) + Math.abs(luma[idx + SAMPLE_W] - cur);
      edgePairs += 2;
    }
  }

  const meanLuma = lumaSum / PIXEL_COUNT;
  const meanLumaNorm = meanLuma / 255;
  const lumaVar = Math.max(0, lumaSqSum / PIXEL_COUNT - meanLumaNorm * meanLumaNorm);
  const stdLuma = Math.sqrt(lumaVar);
  const meanSat = satSum / PIXEL_COUNT;
  const edgeNorm = edgePairs > 0 ? edgeSum / edgePairs : 0;

  const isBlack = meanLuma <= 22 && brightCount / PIXEL_COUNT < 0.02;
  const isWhite = meanLuma >= 246 && darkCount / PIXEL_COUNT < 0.02;
  const richness = clamp(edgeNorm * 2.5 * 0.45 + meanSat * 0.35 + stdLuma * 2.0 * 0.2, 0, 1);

  return {
    t,
    isBlank: isBlack || isWhite,
    meanLuma,
    richness,
    hist,
    grid,
    luma,
  };
}

function histDist(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < HIST_BINS; i++) {
    sum += Math.abs(a[i] - b[i]);
  }
  return sum * 0.5;
}

function gridDist(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  const n = GRID_CELLS * 3;
  for (let i = 0; i < n; i++) {
    sum += Math.abs(a[i] - b[i]);
  }
  return sum / n;
}

function pixelDiff(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < PIXEL_COUNT; i++) {
    sum += Math.abs(a[i] - b[i]);
  }
  return sum / PIXEL_COUNT;
}

function frameDiff(a: FrameFeatures, b: FrameFeatures): number {
  return 0.5 * histDist(a.hist, b.hist) + 0.35 * gridDist(a.grid, b.grid) + 0.15 * pixelDiff(a.luma, b.luma);
}

function clipDist(a: CandidateSegment, b: CandidateSegment): number {
  return 0.6 * histDist(a.meanHist, b.meanHist) + 0.4 * gridDist(a.meanGrid, b.meanGrid);
}

function snapToMusicalBeats(dur: number, bpm: number): number {
  const safeBpm = clamp(bpm || 124, 40, 220);
  const rawBeats = (dur * safeBpm) / 60;
  const options = [0.5, 1, 2, 4];
  let best = options[0];
  let bestDiff = Math.abs(rawBeats - best);
  for (let i = 1; i < options.length; i++) {
    const diff = Math.abs(rawBeats - options[i]);
    if (diff < bestDiff) {
      best = options[i];
      bestDiff = diff;
    }
  }
  return best;
}

function computeCandidateStats(
  samples: FrameFeatures[],
  motions: number[],
  shotIndex: number,
  startTime: number,
  endTime: number,
  fromSubdivision: boolean,
): CandidateSegment {
  const meanHist = new Float32Array(HIST_BINS);
  const meanGrid = new Float32Array(GRID_CELLS * 3);
  let frameCount = 0;
  let richnessSum = 0;
  let motionSum = 0;
  let motionCount = 0;
  let peakMotion = 0;

  let prevInIdx = -1;
  for (let i = 0; i < samples.length; i++) {
    const f = samples[i];
    if (f.t < startTime - 0.015) continue;
    if (f.t > endTime + 0.015) break;
    if (f.isBlank) continue;

    for (let h = 0; h < HIST_BINS; h++) meanHist[h] += f.hist[h];
    for (let g = 0; g < GRID_CELLS * 3; g++) meanGrid[g] += f.grid[g];
    richnessSum += f.richness;
    frameCount += 1;

    if (prevInIdx === i - 1 && i > 0) {
      const m = motions[i];
      motionSum += m;
      motionCount += 1;
      if (m > peakMotion) peakMotion = m;
    }
    prevInIdx = i;
  }

  if (frameCount > 0) {
    for (let h = 0; h < HIST_BINS; h++) meanHist[h] /= frameCount;
    for (let g = 0; g < GRID_CELLS * 3; g++) meanGrid[g] /= frameCount;
  }

  const motionEnergy = motionCount > 0 ? motionSum / motionCount : 0;
  const visualRichness = frameCount > 0 ? richnessSum / frameCount : 0;
  const dur = Math.max(0.05, endTime - startTime);
  const idealDurScore = 1 - clamp(Math.abs(dur - 1.65) / 3.0, 0, 1);
  const normMotion = clamp(motionEnergy / 0.12, 0, 1);
  const quality = clamp(0.45 * normMotion + 0.35 * visualRichness + 0.2 * idealDurScore, 0, 1);

  return {
    shotIndex,
    startTime,
    endTime,
    meanHist,
    meanGrid,
    motionEnergy,
    peakMotion,
    visualRichness,
    quality,
    fromSubdivision,
  };
}

function classifyAndConfigure(seg: CandidateSegment, bpm: number): SmartVjClip {
  const dur = Math.max(0.05, seg.endTime - seg.startTime);
  const peakRatio = seg.peakMotion / Math.max(0.005, seg.motionEnergy);

  let kind: SmartClipKind;
  let tag: string;
  let playMode: VideoPlayMode;
  let syncBeats: number;
  let loopStyle: VideoLoopStyle;
  let loopSweepBeats: number;
  let loopHoldBeats: number;

  if (dur < 0.95 || (peakRatio > 2.1 && dur < 1.65)) {
    kind = 'hit';
    tag = 'Hit';
    playMode = 'oneshot';
    syncBeats = 0;
    loopStyle = 'boomerang';
    loopSweepBeats = 0.5;
    loopHoldBeats = 4;
  } else if (seg.motionEnergy >= 0.085) {
    kind = 'motion';
    tag = 'Fast';
    playMode = 'boomerang-oneshot';
    syncBeats = snapToMusicalBeats(dur, bpm);
    loopStyle = 'boomerang';
    loopSweepBeats = 1;
    loopHoldBeats = 8;
  } else if (seg.motionEnergy >= 0.022) {
    kind = 'loop';
    tag = 'Loop';
    playMode = 'boomerang';
    syncBeats = snapToMusicalBeats(dur, bpm);
    loopStyle = 'boomerang';
    loopSweepBeats = dur < 1.4 ? 1 : 2;
    loopHoldBeats = 8;
  } else {
    kind = 'shot';
    tag = 'Shot';
    playMode = 'gate';
    syncBeats = 0;
    loopStyle = 'forward';
    loopSweepBeats = 2;
    loopHoldBeats = 8;
  }

  return {
    startTime: Number(Math.max(0, seg.startTime).toFixed(2)),
    endTime: Number(Math.max(seg.startTime + 0.05, seg.endTime).toFixed(2)),
    kind,
    tag,
    motionEnergy: Number(seg.motionEnergy.toFixed(4)),
    visualRichness: Number(seg.visualRichness.toFixed(3)),
    playMode,
    syncBeats,
    loopStyle,
    loopSweepBeats,
    loopHoldBeats,
  };
}

/**
 * Client-side visual analyzer that breaks ordinary videos (no black gaps needed)
 * into VJ-ready cuts, punchy high-motion loops, and diverse camera angles.
 */
export async function analyzeVideoForSmartVj(
  videoUrl: string,
  knownDuration: number,
  options: SmartVjAnalyzeOptions,
): Promise<SmartVjAnalysisResult> {
  const maxClips = clamp(Math.round(options.maxClips ?? 8), 2, 24);
  const bpm = clamp(options.bpm || 124, 60, 180);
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
    throw new Error('Could not acquire 2D canvas context for Smart VJ analysis');
  }

  const refineBlankEdge = async (
    loT: number,
    hiT: number,
    loIsBlank: boolean,
  ): Promise<number> => {
    let lo = loT;
    let hi = hiT;
    for (let iter = 0; iter < 4; iter++) {
      const mid = (lo + hi) * 0.5;
      await seekVideo(video, mid);
      const feat = extractFrameFeatures(video, ctx, mid);
      const blank = feat ? feat.isBlank : false;
      if (loIsBlank) {
        if (blank) lo = mid;
        else hi = mid;
      } else {
        if (blank) hi = mid;
        else lo = mid;
      }
    }
    return loIsBlank ? hi : lo;
  };

  const refineCutTime = async (
    tLo: number,
    tHi: number,
    featA: FrameFeatures,
    featB: FrameFeatures,
  ): Promise<number> => {
    let lo = tLo;
    let hi = tHi;
    for (let iter = 0; iter < 4; iter++) {
      const mid = (lo + hi) * 0.5;
      await seekVideo(video, mid);
      const midFeat = extractFrameFeatures(video, ctx, mid);
      if (!midFeat) break;
      const dA = frameDiff(midFeat, featA);
      const dB = frameDiff(midFeat, featB);
      if (dA <= dB) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    return (lo + hi) * 0.5;
  };

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(
        () => reject(new Error('Timed out loading video metadata')),
        8000,
      );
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
          reject(new Error('Could not decode video for Smart VJ analysis'));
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
    if (!Number.isFinite(duration) || duration <= 0.15) {
      return {
        clips: [],
        summary: 'Video is too short to analyze',
        stats: {
          duration: Math.max(0, duration || 0),
          shotsDetected: 0,
          blankRunsSkipped: 0,
          longShotsSubdivided: 0,
          duplicatesRemoved: 0,
        },
      };
    }

    onProgress?.(2, 'sampling');

    // Warm seek so Chromium decodes a real frame before sampling.
    await seekVideo(video, Math.min(0.02, duration * 0.5));

    const step =
      duration <= 20
        ? 0.08
        : duration <= 90
          ? clamp(duration / 280, 0.08, 0.3)
          : clamp(duration / 360, 0.25, 0.65);

    const maxSeek = Math.max(0, duration - 0.015);
    const totalSteps = Math.max(1, Math.ceil(duration / step));
    const samples: FrameFeatures[] = [];

    for (let i = 0; i <= totalSteps; i++) {
      const t = Math.min(maxSeek, i * step);
      await seekVideo(video, t);
      const feat = extractFrameFeatures(video, ctx, t);
      if (feat) samples.push(feat);
      onProgress?.(Math.min(62, Math.round(2 + (i / totalSteps) * 60)), 'sampling');
      if (t >= maxSeek) break;
    }

    if (samples.length === 0) {
      return {
        clips: [],
        summary: 'No decodable frames found',
        stats: {
          duration,
          shotsDetected: 0,
          blankRunsSkipped: 0,
          longShotsSubdivided: 0,
          duplicatesRemoved: 0,
        },
      };
    }

    // ---- Stage 1: Non-blank runs & Scene-cut detection ----
    onProgress?.(64, 'cuts');
    const runs: Array<{ startIdx: number; endIdx: number }> = [];
    let blankRunsSkipped = 0;
    let runStart = -1;
    let inBlankRun = false;

    for (let i = 0; i < samples.length; i++) {
      if (!samples[i].isBlank) {
        if (runStart < 0) runStart = i;
        inBlankRun = false;
      } else {
        if (!inBlankRun) {
          blankRunsSkipped += 1;
          inBlankRun = true;
        }
        if (runStart >= 0) {
          runs.push({ startIdx: runStart, endIdx: i - 1 });
          runStart = -1;
        }
      }
    }
    if (runStart >= 0) {
      runs.push({ startIdx: runStart, endIdx: samples.length - 1 });
    }

    if (runs.length === 0) {
      onProgress?.(100, 'done');
      return {
        clips: [],
        summary: 'No visible clips found (video looked blank)',
        stats: {
          duration,
          shotsDetected: 0,
          blankRunsSkipped,
          longShotsSubdivided: 0,
          duplicatesRemoved: 0,
        },
      };
    }

    const cutScore = new Array<number>(samples.length).fill(0);
    const hDiff = new Array<number>(samples.length).fill(0);
    const gDiff = new Array<number>(samples.length).fill(0);
    const motions = new Array<number>(samples.length).fill(0);

    for (let i = 1; i < samples.length; i++) {
      const a = samples[i - 1];
      const b = samples[i];
      hDiff[i] = histDist(a.hist, b.hist);
      gDiff[i] = gridDist(a.grid, b.grid);
      motions[i] = pixelDiff(a.luma, b.luma);
      cutScore[i] = 0.5 * hDiff[i] + 0.35 * gDiff[i] + 0.15 * motions[i];
    }

    const rawShots: ShotRange[] = [];
    let shotSeq = 0;

    for (let r = 0; r < runs.length; r++) {
      const run = runs[r];
      const runStartT =
        run.startIdx > 0
          ? await refineBlankEdge(samples[run.startIdx - 1].t, samples[run.startIdx].t, true)
          : 0;
      const runEndT =
        run.endIdx < samples.length - 1
          ? await refineBlankEdge(samples[run.endIdx].t, samples[run.endIdx + 1].t, false)
          : duration;

      const cutIndices: number[] = [];
      let lastCutT = runStartT;

      for (let i = run.startIdx + 1; i <= run.endIdx; i++) {
        const prevScore = i - 1 > run.startIdx ? cutScore[i - 1] : 0;
        const nextScore = i + 1 <= run.endIdx ? cutScore[i + 1] : 0;
        const isLocalMax = cutScore[i] >= prevScore && cutScore[i] >= nextScore;
        if (!isLocalMax) continue;

        const extremeHardCut = (hDiff[i] >= 0.48 && gDiff[i] >= 0.28) || gDiff[i] >= 0.35;
        const neighbors: number[] = [];
        for (let k = Math.max(run.startIdx + 1, i - 4); k <= Math.min(run.endIdx, i + 4); k++) {
          if (k === i) continue;
          neighbors.push(cutScore[k]);
        }
        const localMed = median(neighbors);
        const localMad = median(neighbors.map((v) => Math.abs(v - localMed)));
        const adaptiveCut =
          cutScore[i] >= 0.26 && cutScore[i] >= localMed + Math.max(0.14, 2.6 * localMad);

        if ((extremeHardCut || adaptiveCut) && samples[i].t - lastCutT >= 0.25) {
          cutIndices.push(i);
          lastCutT = samples[i].t;
        }
      }

      const boundaries: Array<{ t: number; sampleIdx: number }> = [
        { t: runStartT, sampleIdx: run.startIdx },
      ];
      for (const ci of cutIndices) {
        const refinedT = await refineCutTime(
          samples[ci - 1].t,
          samples[ci].t,
          samples[ci - 1],
          samples[ci],
        );
        boundaries.push({ t: refinedT, sampleIdx: ci });
      }
      boundaries.push({ t: runEndT, sampleIdx: run.endIdx + 1 });

      for (let b = 0; b < boundaries.length - 1; b++) {
        const rawA = boundaries[b].t;
        const rawB = boundaries[b + 1].t;
        const rawSpan = rawB - rawA;
        if (rawSpan < 0.12) continue;

        const inset = rawSpan > 0.25 ? Math.min(0.04, rawSpan * 0.08) : 0;
        const hasLeftCut = b > 0 || run.startIdx > 0;
        const hasRightCut = b < boundaries.length - 2 || run.endIdx < samples.length - 1;
        const sT = hasLeftCut ? rawA + inset : rawA;
        const eT = hasRightCut ? rawB - inset : rawB;

        if (eT > sT + 0.08) {
          rawShots.push({
            shotIndex: shotSeq++,
            start: sT,
            end: eT,
            startSampleIdx: boundaries[b].sampleIdx,
            endSampleIdx: Math.max(boundaries[b].sampleIdx, boundaries[b + 1].sampleIdx - 1),
          });
        }
      }

      onProgress?.(Math.min(88, Math.round(64 + ((r + 1) / runs.length) * 24)), 'cuts');
    }

    // ---- Stage 2: Subdivide long unbroken shots into punchy high-motion VJ loops ----
    onProgress?.(89, 'motion');
    const beatSec = 60 / bpm;
    const maxShotLen = options.target === 'loops' ? clamp(beatSec * 6, 2.4, 3.4) : clamp(beatSec * 8, 3.0, 4.4);
    const idealWinLen = options.target === 'loops' ? clamp(beatSec * 3, 1.1, 2.1) : clamp(beatSec * 4, 1.3, 2.4);

    let longShotsSubdivided = 0;
    let allCandidates: CandidateSegment[] = [];

    for (const shot of rawShots) {
      const shotDur = shot.end - shot.start;
      if (shotDur <= maxShotLen) {
        allCandidates.push(
          computeCandidateStats(samples, motions, shot.shotIndex, shot.start, shot.end, false),
        );
        continue;
      }

      longShotsSubdivided += 1;
      const winLen = Math.min(idealWinLen, shotDur * 0.45);
      const winStep = Math.max(0.18, Math.min(0.25, winLen * 0.2));
      const maxWindows = Math.max(2, Math.min(6, Math.round(shotDur / (winLen * 1.15))));

      interface ScoredWindow {
        start: number;
        end: number;
        meanMotion: number;
        motionConsistency: number;
        meanRichness: number;
        score: number;
      }
      const windows: ScoredWindow[] = [];
      let maxMotion = 0;

      for (let ws = shot.start; ws + winLen <= shot.end + 0.02; ws += winStep) {
        const we = Math.min(shot.end, ws + winLen);
        if (we - ws < 0.6) continue;

        const winMotions: number[] = [];
        let richSum = 0;
        let richCount = 0;
        let prevIdx = -1;
        for (let i = shot.startSampleIdx; i <= Math.min(samples.length - 1, shot.endSampleIdx); i++) {
          const f = samples[i];
          if (f.t < ws - 0.01) continue;
          if (f.t > we + 0.01) break;
          richSum += f.richness;
          richCount += 1;
          if (prevIdx === i - 1 && i > 0) {
            winMotions.push(motions[i]);
          }
          prevIdx = i;
        }
        const mCount = winMotions.length;
        const mMean = mCount > 0 ? winMotions.reduce((a, v) => a + v, 0) / mCount : 0;
        const mVar =
          mCount > 0
            ? winMotions.reduce((a, v) => a + (v - mMean) * (v - mMean), 0) / mCount
            : 0;
        const mStd = Math.sqrt(mVar);
        const consistency = 1 / (1 + mStd / (mMean + 0.01));
        const rMean = richCount > 0 ? richSum / richCount : 0;
        if (mMean > maxMotion) maxMotion = mMean;

        windows.push({
          start: ws,
          end: we,
          meanMotion: mMean,
          motionConsistency: consistency,
          meanRichness: rMean,
          score: 0,
        });
      }

      const picked: Array<{ start: number; end: number }> = [];
      if (windows.length === 0 || maxMotion < 0.008) {
        const stride = shotDur / maxWindows;
        for (let w = 0; w < maxWindows; w++) {
          const s = shot.start + w * stride;
          const e = Math.min(shot.end, s + Math.min(winLen, stride - 0.05));
          if (e - s >= 0.4) picked.push({ start: s, end: e });
        }
      } else {
        for (const w of windows) {
          const normM = w.meanMotion / Math.max(0.008, maxMotion);
          w.score = 0.6 * normM + 0.2 * w.motionConsistency + 0.2 * w.meanRichness;
        }
        windows.sort((a, b) => b.score - a.score);
        for (const w of windows) {
          if (picked.length >= maxWindows) break;
          const overlaps = picked.some(
            (p) => !(w.end + 0.15 <= p.start || w.start >= p.end + 0.15),
          );
          if (!overlaps) {
            picked.push({ start: w.start, end: w.end });
          }
        }
        picked.sort((a, b) => a.start - b.start);
      }

      if (picked.length === 0) {
        allCandidates.push(
          computeCandidateStats(samples, motions, shot.shotIndex, shot.start, shot.end, false),
        );
      } else {
        for (const p of picked) {
          allCandidates.push(
            computeCandidateStats(samples, motions, shot.shotIndex, p.start, p.end, true),
          );
        }
      }
    }

    const filteredTiny = allCandidates.filter((c) => c.endTime - c.startTime >= 0.25);
    if (filteredTiny.length > 0) {
      allCandidates = filteredTiny;
    }

    onProgress?.(94, 'diversity');

    // ---- Stage 3: Duplicate-angle removal & MMR diversity selection ----
    const uniqueShotCount = new Set(allCandidates.map((c) => c.shotIndex)).size;
    let duplicatesRemoved = 0;

    const sortedByQuality = allCandidates
      .slice()
      .sort((a, b) => b.quality - a.quality || a.startTime - b.startTime);

    const kept: CandidateSegment[] = [];
    const skippedDupes: CandidateSegment[] = [];

    for (const cand of sortedByQuality) {
      const isDupe = kept.some(
        (existing) => existing.shotIndex !== cand.shotIndex && clipDist(existing, cand) < 0.13,
      );
      if (isDupe) {
        skippedDupes.push(cand);
      } else {
        kept.push(cand);
      }
    }
    duplicatesRemoved = skippedDupes.length;

    // Safeguard: never collapse a multi-shot video below 2 clips.
    if (kept.length < 2 && uniqueShotCount >= 2 && skippedDupes.length > 0) {
      kept.push(skippedDupes.shift()!);
      duplicatesRemoved = Math.max(0, duplicatesRemoved - 1);
    }

    let selected: CandidateSegment[];
    if (kept.length <= maxClips) {
      selected = kept;
    } else {
      selected = [];
      const remaining = kept.slice();
      // Start with highest-quality clip.
      selected.push(remaining.shift()!);
      while (selected.length < maxClips && remaining.length > 0) {
        let bestIdx = 0;
        let bestMmr = -1;
        for (let i = 0; i < remaining.length; i++) {
          const cand = remaining[i];
          let minVisDist = 1;
          let minTimeGap = duration;
          for (const sel of selected) {
            const vd = clipDist(cand, sel);
            if (vd < minVisDist) minVisDist = vd;
            const td = Math.abs((cand.startTime + cand.endTime) * 0.5 - (sel.startTime + sel.endTime) * 0.5);
            if (td < minTimeGap) minTimeGap = td;
          }
          const timeSpread = clamp(minTimeGap / Math.max(1, duration / maxClips), 0, 1);
          const mmr = 0.55 * cand.quality + 0.3 * minVisDist + 0.15 * timeSpread;
          if (mmr > bestMmr) {
            bestMmr = mmr;
            bestIdx = i;
          }
        }
        selected.push(remaining.splice(bestIdx, 1)[0]);
      }
    }

    selected.sort((a, b) => a.startTime - b.startTime);

    onProgress?.(98, 'config');

    // ---- Stage 4: Smart VJ Auto-Configuration & Labeling ----
    const clips = selected.map((seg) => classifyAndConfigure(seg, bpm));
    const parts: string[] = [];
    if (rawShots.length > 1) {
      parts.push(`${rawShots.length} cuts`);
    }
    if (longShotsSubdivided > 0) {
      parts.push(
        `${longShotsSubdivided} long shot${longShotsSubdivided > 1 ? 's' : ''} split into loops`,
      );
    }
    if (duplicatesRemoved > 0) {
      parts.push(`${duplicatesRemoved} dupe${duplicatesRemoved > 1 ? 's' : ''} skipped`);
    }
    const detailText = parts.length > 0 ? ` (${parts.join(', ')})` : '';
    const summary = `Smart VJ: ${clips.length} clip${clips.length === 1 ? '' : 's'}${detailText}`;

    onProgress?.(100, 'done');

    return {
      clips,
      summary,
      stats: {
        duration,
        shotsDetected: rawShots.length,
        blankRunsSkipped,
        longShotsSubdivided,
        duplicatesRemoved,
      },
    };
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
}
