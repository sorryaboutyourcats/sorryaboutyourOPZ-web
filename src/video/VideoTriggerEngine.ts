import * as THREE from 'three';
import type { VideoOverlayLayer } from '../fx/PostProcessPipeline';
import {
  LIGHTS_CHANNEL,
  MODULE_CHANNEL,
  MOTION_CHANNEL,
} from '../midi/opzMapping';
import type {
  MidiClockEvent,
  MidiNoteEvent,
  MuteSnapshot,
  TapeSnapshot,
} from '../midi/types';
import { ReverseFrameCache } from './ReverseFrameCache';
import { videoMonoAudio } from './VideoMonoAudio';

export type VideoPlayMode =
  | 'oneshot'
  | 'loop'
  | 'gate'
  | 'boomerang-oneshot'
  | 'boomerang'
  | 'boomerang-gate';

export type VideoBlendMode =
  | 'normal'
  | 'screen'
  | 'lighten'
  | 'overlay'
  | 'difference'
  | 'multiply';

export type VideoFitMode = 'cover' | 'contain' | 'fill';

export type VideoCubeSide = 'all' | 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom';

export function normalizeCubeSide(v: unknown): VideoCubeSide {
  return v === 'front' || v === 'back' || v === 'left' || v === 'right' || v === 'top' || v === 'bottom'
    ? v
    : 'all';
}

export interface VideoSource {
  id: string;
  name: string;
  url: string;
  mimeType: string;
  duration: number;
  width: number;
  height: number;
  metadataLoaded: boolean;
}

export interface VideoSourcePersistenceMeta {
  id: string;
  name: string;
  mimeType: string;
  duration: number;
  width: number;
  height: number;
  blobKey: string;
}

export interface VideoSliceConfig {
  id: string;
  sourceId: string;
  label: string;
  /** 0 = Any triggerable channel (Ch 1–8 or 14–16), otherwise specific channel */
  channel: number;
  /** null = Any note on the channel, otherwise specific MIDI note 0..127 */
  note: number | null;
  startTime: number;
  endTime: number;
  playMode: VideoPlayMode;
  speed: number;
  /** 0 = manual speed, >0 = fit slice length across this many musical beats */
  syncBeats: number;
  muted: boolean;
  forceMono: boolean;
  volume: number;
  opacity: number;
  blendMode: VideoBlendMode;
  fitMode: VideoFitMode;
  cubeSide: VideoCubeSide;
}

export interface VideoAutoSplitSegment {
  startTime: number;
  endTime: number;
  label?: string;
  playMode?: VideoPlayMode;
  syncBeats?: number;
  speed?: number;
}

export interface PersistedVideoState {
  enabled: boolean;
  sources: Array<{
    meta: VideoSourcePersistenceMeta;
    blob: Blob;
  }>;
  slices: VideoSliceConfig[];
}

export interface VideoUndoSnapshot {
  enabled: boolean;
  sources: VideoSourcePersistenceMeta[];
  slices: VideoSliceConfig[];
}

export interface VideoEngineSnapshot {
  sources: VideoSource[];
  slices: VideoSliceConfig[];
  activeSliceIds: string[];
  enabled: boolean;
  midiLearnSliceId: string | null;
  currentBpm: number;
}

interface SliceRuntime {
  config: VideoSliceConfig;
  videoEl: HTMLVideoElement;
  reverseCanvas: HTMLCanvasElement;
  reverseCache: ReverseFrameCache;
  showingReverseCanvas: boolean;
  reverseVirtualTime: number;
  pendingForwardReveal: boolean;
  forwardRevealReady: boolean;
  forwardRevealStartedMs: number;
  forwardCanvasTime: number;
  revealToken: number;
  active: boolean;
  direction: 1 | -1;
  lastEffectiveDir: 1 | -1;
  heldKeys: Set<string>;
  reverseCarry: number;
  lastReverseSeekMs: number;
  autoEndPending: boolean;
  probing: boolean;
  zOrder: number;
  videoTexture: THREE.VideoTexture | null;
  reverseTexture: THREE.CanvasTexture | null;
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;
const VIDEO_EXT_REGEX = /\.(mp4|webm|mov|m4v|ogv|mkv)$/i;

export const DEFAULT_SLICE_NOTES = [
  60, 62, 64, 65, 67, 69, 71, 72, 74, 76, 53, 55,
  57, 59, 61, 63, 66, 68, 70, 73, 75, 54, 56, 58,
] as const;

function isBoomerangMode(mode: VideoPlayMode): boolean {
  return mode === 'boomerang' || mode === 'boomerang-oneshot' || mode === 'boomerang-gate';
}

export function formatMidiNote(note: number): string {
  const clamped = Math.max(0, Math.min(127, Math.round(note)));
  const name = NOTE_NAMES[clamped % 12];
  const octave = Math.floor(clamped / 12) - 1;
  return `${name}${octave} (${clamped})`;
}

export function isVideoFile(file: File): boolean {
  return file.type.startsWith('video/') || VIDEO_EXT_REGEX.test(file.name);
}

export function nextCopyLabel(label: string): string {
  const m = /\(Copy(?:\s+(\d+))?\)$/.exec(label.trim());
  if (!m) return `${label.trim()} (Copy)`;
  const nextNum = m[1] ? Number(m[1]) + 1 : 2;
  return label.trim().replace(/\(Copy(?:\s+\d+)?\)$/, `(Copy ${nextNum})`);
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function isTriggerableChannel(channel: number): boolean {
  return (
    (channel >= 1 && channel <= 8) ||
    channel === MODULE_CHANNEL ||
    channel === LIGHTS_CHANNEL ||
    channel === MOTION_CHANNEL
  );
}

export class VideoTriggerEngine {
  private readonly overlayRoot: HTMLElement;
  private readonly sources = new Map<string, VideoSource>();
  private readonly sourceBlobs = new Map<string, { blob: Blob; blobKey: string }>();
  private readonly runtimes = new Map<string, SliceRuntime>();
  private readonly listeners = new Set<(snap: VideoEngineSnapshot) => void>();

  private enabled = true;
  private midiLearnSliceId: string | null = null;
  private nextSourceSeq = 1;
  private nextSliceSeq = 1;
  private zCounter = 10;
  private webGlCompositeMode = false;

  private drumsMuted = false;
  private synthsMuted = false;
  private tapeSpeed = 1.0;

  private fallbackBpm = 124;
  private clockBpm = 124;
  private lastClockMs = 0;
  private lastTickMs = 0;
  private clockTicks = 0;
  private currentBpm = 124;

  constructor(overlayRoot: HTMLElement) {
    this.overlayRoot = overlayRoot;
  }

  addFiles(files: FileList | File[]): VideoSource[] {
    const arr = Array.from(files).filter(isVideoFile);
    if (arr.length === 0) return [];

    const firstDropSingle = this.runtimes.size === 0 && arr.length === 1;
    const added: VideoSource[] = [];

    for (const file of arr) {
      const id = `vid-src-${this.nextSourceSeq++}`;
      const url = URL.createObjectURL(file);
      const blobKey =
        file.size > 0
          ? `f:${file.name}:${file.size}:${file.lastModified}`
          : `u:${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const source: VideoSource = {
        id,
        name: file.name,
        url,
        mimeType: file.type || 'video/mp4',
        duration: 0,
        width: 0,
        height: 0,
        metadataLoaded: false,
      };
      this.sources.set(id, source);
      this.sourceBlobs.set(id, { blob: file, blobKey });
      added.push(source);

      this.addSliceInternal(
        source,
        firstDropSingle ? { channel: MOTION_CHANNEL, note: null } : undefined,
        true,
      );
    }

    this.notify();
    return added;
  }

  addSlice(
    sourceId: string,
    overrides?: Partial<Omit<VideoSliceConfig, 'id' | 'sourceId'>>,
  ): VideoSliceConfig | null {
    const source = this.sources.get(sourceId);
    if (!source) return null;
    const created = this.addSliceInternal(source, overrides, false);
    this.notify();
    return { ...created };
  }

  duplicateSlice(sliceId: string): VideoSliceConfig | null {
    const orig = this.runtimes.get(sliceId);
    if (!orig) return null;
    const source = this.sources.get(orig.config.sourceId);
    if (!source) return null;

    const created = this.addSliceInternal(
      source,
      {
        label: nextCopyLabel(orig.config.label),
        channel: orig.config.channel,
        note: this.pickNextFreeNote(orig.config.channel),
        startTime: orig.config.startTime,
        endTime: orig.config.endTime,
        playMode: orig.config.playMode,
        speed: orig.config.speed,
        syncBeats: orig.config.syncBeats,
        muted: orig.config.muted,
        forceMono: orig.config.forceMono,
        volume: orig.config.volume,
        opacity: orig.config.opacity,
        blendMode: orig.config.blendMode,
        fitMode: orig.config.fitMode,
        cubeSide: orig.config.cubeSide,
      },
      false,
    );

    // Reorder Map insertion order so the copy appears directly after the original slice.
    const createdRt = this.runtimes.get(created.id);
    if (createdRt) {
      const entries = Array.from(this.runtimes.entries()).filter(([id]) => id !== created.id);
      const origIdx = entries.findIndex(([id]) => id === sliceId);
      if (origIdx >= 0) {
        entries.splice(origIdx + 1, 0, [created.id, createdRt]);
      } else {
        entries.push([created.id, createdRt]);
      }
      this.runtimes.clear();
      for (const [id, rt] of entries) {
        this.runtimes.set(id, rt);
      }
    }

    this.notify();
    return { ...created };
  }

  private pickNextFreeNote(channel: number): number {
    const used = new Set<number>();
    for (const rt of this.runtimes.values()) {
      if (rt.config.channel === channel && rt.config.note !== null) {
        used.add(rt.config.note);
      }
    }
    for (const n of DEFAULT_SLICE_NOTES) {
      if (!used.has(n)) return n;
    }
    return DEFAULT_SLICE_NOTES[this.runtimes.size % DEFAULT_SLICE_NOTES.length];
  }

  private addSliceInternal(
    source: VideoSource,
    overrides: Partial<Omit<VideoSliceConfig, 'id' | 'sourceId'>> | undefined,
    isInitialForSource: boolean,
  ): VideoSliceConfig {
    const id = `vid-slice-${this.nextSliceSeq++}`;
    const existingForSource = Array.from(this.runtimes.values()).filter(
      (rt) => rt.config.sourceId === source.id,
    ).length;

    const channel = overrides?.channel ?? MOTION_CHANNEL;
    const note =
      overrides && 'note' in overrides
        ? (overrides.note ?? null)
        : this.pickNextFreeNote(channel);

    const baseName = source.name.replace(/\.[^.]+$/, '');
    const label =
      overrides?.label ??
      (existingForSource === 0 ? baseName : `${baseName} · Cue ${existingForSource + 1}`);

    const startTime = Math.max(0, overrides?.startTime ?? 0);
    const hasExplicitEnd =
      overrides !== undefined && overrides.endTime !== undefined && overrides.endTime > 0;
    const endTime = hasExplicitEnd
      ? Math.max(startTime + 0.05, overrides.endTime ?? 0)
      : source.metadataLoaded && source.duration > 0
        ? source.duration
        : 0;

    const config: VideoSliceConfig = {
      id,
      sourceId: source.id,
      label,
      channel,
      note,
      startTime,
      endTime,
      playMode: overrides?.playMode ?? 'oneshot',
      speed: clamp(overrides?.speed ?? 1.0, 0.25, 4.0),
      syncBeats: overrides?.syncBeats ?? 0,
      muted: overrides?.muted ?? false,
      forceMono: Boolean(overrides?.forceMono),
      volume: clamp(overrides?.volume ?? 1.0, 0, 1),
      opacity: clamp(overrides?.opacity ?? 0.95, 0.05, 1),
      blendMode: overrides?.blendMode ?? 'normal',
      fitMode: overrides?.fitMode ?? 'cover',
      cubeSide: normalizeCubeSide(overrides?.cubeSide),
    };

    const autoEndPending = isInitialForSource && !hasExplicitEnd && !source.metadataLoaded;
    this.createSliceRuntime(source, config, autoEndPending);
    return config;
  }

  private createSliceRuntime(
    source: VideoSource,
    config: VideoSliceConfig,
    autoEndPending: boolean,
  ): SliceRuntime {
    const videoEl = document.createElement('video');
    videoEl.className = 'video-trigger-layer';
    videoEl.src = source.url;
    videoEl.playsInline = true;
    videoEl.preload = 'auto';
    videoEl.muted = config.muted;
    videoEl.volume = config.volume;
    videoEl.disableRemotePlayback = true;
    if (config.forceMono) {
      videoMonoAudio.setForceMono(videoEl, true);
    }

    const reverseCanvas = document.createElement('canvas');
    reverseCanvas.className = 'video-trigger-layer';
    reverseCanvas.width = 2;
    reverseCanvas.height = 2;

    const rt: SliceRuntime = {
      config,
      videoEl,
      reverseCanvas,
      reverseCache: new ReverseFrameCache(),
      showingReverseCanvas: false,
      reverseVirtualTime: config.startTime,
      pendingForwardReveal: false,
      forwardRevealReady: false,
      forwardRevealStartedMs: 0,
      forwardCanvasTime: config.startTime,
      revealToken: 0,
      active: false,
      direction: 1,
      lastEffectiveDir: 1,
      heldKeys: new Set(),
      reverseCarry: 0,
      lastReverseSeekMs: 0,
      autoEndPending,
      probing: false,
      zOrder: 0,
      videoTexture: null,
      reverseTexture: null,
    };

    const finalizeMetadata = (): void => {
      let changed = false;
      if (!source.metadataLoaded) {
        const dur = Number.isFinite(videoEl.duration) ? videoEl.duration : 0;
        source.duration = Math.max(0, dur);
        source.width = videoEl.videoWidth || 0;
        source.height = videoEl.videoHeight || 0;
        source.metadataLoaded = true;
        changed = true;

        for (const other of this.runtimes.values()) {
          if (other.config.sourceId === source.id && other.autoEndPending) {
            other.autoEndPending = false;
            if (other.config.endTime <= 0 && source.duration > 0) {
              other.config.endTime = Number(source.duration.toFixed(2));
            }
          }
        }
      } else if (rt.autoEndPending && source.duration > 0) {
        rt.autoEndPending = false;
        if (rt.config.endTime <= 0) {
          rt.config.endTime = Number(source.duration.toFixed(2));
          changed = true;
        }
      }
      if (!rt.active && !rt.probing) {
        this.safeSeek(videoEl, rt.config.startTime);
      }
      if (changed) {
        this.notify();
      }
    };

    videoEl.addEventListener('loadedmetadata', () => {
      if (videoEl.duration === Number.POSITIVE_INFINITY) {
        rt.probing = true;
        const onProbeDone = (): void => {
          videoEl.removeEventListener('timeupdate', onProbeDone);
          rt.probing = false;
          finalizeMetadata();
          if (rt.active) {
            const { start, end, span } = this.getEffectiveRange(rt);
            const effectiveDir: 1 | -1 = (this.tapeSpeed < 0 ? -rt.direction : rt.direction) as 1 | -1;
            this.safeSeek(videoEl, effectiveDir === 1 ? start : end);
            if (effectiveDir === 1 && Math.abs(this.tapeSpeed) >= 0.03) {
              videoEl.muted = rt.config.muted;
              videoEl.volume = rt.config.volume;
              videoEl.playbackRate = this.computeEffectiveRate(rt.config, span);
              void videoEl.play().catch(() => {});
            }
          } else {
            this.safeSeek(videoEl, rt.config.startTime);
          }
        };
        videoEl.addEventListener('timeupdate', onProbeDone);
        try {
          videoEl.currentTime = 1e10;
        } catch {
          videoEl.removeEventListener('timeupdate', onProbeDone);
          rt.probing = false;
          finalizeMetadata();
        }
        return;
      }
      finalizeMetadata();
    });

    this.applyLayerStyles(rt);
    this.overlayRoot.appendChild(videoEl);
    this.overlayRoot.appendChild(reverseCanvas);
    this.runtimes.set(config.id, rt);
    return rt;
  }

  updateSlice(
    sliceId: string,
    patch: Partial<Omit<VideoSliceConfig, 'id' | 'sourceId'>>,
  ): void {
    const rt = this.runtimes.get(sliceId);
    if (!rt) return;

    const source = this.sources.get(rt.config.sourceId);
    const maxDur = source && source.duration > 0 ? source.duration : Number.POSITIVE_INFINITY;
    const prevStart = rt.config.startTime;

    if (patch.label !== undefined) rt.config.label = patch.label;
    if (patch.channel !== undefined) rt.config.channel = clamp(Math.round(patch.channel), 0, 16);
    if ('note' in patch) {
      rt.config.note =
        patch.note === null || patch.note === undefined
          ? null
          : clamp(Math.round(patch.note), 0, 127);
    }
    if (patch.startTime !== undefined) {
      const nextStart = Number.isFinite(patch.startTime) ? patch.startTime : 0;
      rt.config.startTime = clamp(nextStart, 0, Math.max(0, maxDur - 0.05));
    }
    if (patch.endTime !== undefined) {
      const nextEnd = Number.isFinite(patch.endTime) ? patch.endTime : rt.config.endTime;
      rt.config.endTime =
        nextEnd <= 0 && Number.isFinite(maxDur)
          ? maxDur
          : clamp(nextEnd, rt.config.startTime + 0.05, maxDur);
      rt.autoEndPending = false;
    } else if (
      Number.isFinite(maxDur) &&
      rt.config.endTime > 0 &&
      rt.config.endTime <= rt.config.startTime
    ) {
      rt.config.endTime = clamp(rt.config.startTime + 0.25, 0.05, maxDur);
    }

    if (patch.playMode !== undefined) rt.config.playMode = patch.playMode;
    if (patch.speed !== undefined) rt.config.speed = clamp(patch.speed, 0.25, 4.0);
    if (patch.syncBeats !== undefined) rt.config.syncBeats = Math.max(0, patch.syncBeats);
    if (patch.muted !== undefined) rt.config.muted = patch.muted;
    if (patch.forceMono !== undefined) {
      rt.config.forceMono = Boolean(patch.forceMono);
      videoMonoAudio.setForceMono(rt.videoEl, rt.config.forceMono);
    }
    if (patch.volume !== undefined) rt.config.volume = clamp(patch.volume, 0, 1);
    if (patch.opacity !== undefined) rt.config.opacity = clamp(patch.opacity, 0.05, 1);
    if (patch.blendMode !== undefined) rt.config.blendMode = patch.blendMode;
    if (patch.fitMode !== undefined) rt.config.fitMode = patch.fitMode;
    if (patch.cubeSide !== undefined) rt.config.cubeSide = normalizeCubeSide(patch.cubeSide);

    this.applyLayerStyles(rt);
    if (!rt.active && !rt.probing && rt.config.startTime !== prevStart) {
      this.safeSeek(rt.videoEl, rt.config.startTime);
    }
    if (patch.startTime !== undefined || patch.endTime !== undefined) {
      rt.reverseCache.clear();
      rt.showingReverseCanvas = false;
      rt.pendingForwardReveal = false;
      rt.forwardRevealReady = false;
      rt.revealToken += 1;
    }
    if (rt.active && rt.lastEffectiveDir === 1) {
      rt.videoEl.muted = rt.config.muted;
      rt.videoEl.volume = rt.config.volume;
    }

    this.notify();
  }

  updateAllSlices(
    patch: Partial<
      Omit<VideoSliceConfig, 'id' | 'sourceId' | 'label' | 'note' | 'startTime' | 'endTime'>
    >,
  ): void {
    if (this.runtimes.size === 0) return;
    for (const rt of this.runtimes.values()) {
      if (patch.channel !== undefined) rt.config.channel = clamp(Math.round(patch.channel), 0, 16);
      if (patch.playMode !== undefined) rt.config.playMode = patch.playMode;
      if (patch.speed !== undefined) rt.config.speed = clamp(patch.speed, 0.25, 4.0);
      if (patch.syncBeats !== undefined) rt.config.syncBeats = Math.max(0, patch.syncBeats);
      if (patch.muted !== undefined) rt.config.muted = patch.muted;
      if (patch.forceMono !== undefined) {
        rt.config.forceMono = Boolean(patch.forceMono);
        videoMonoAudio.setForceMono(rt.videoEl, rt.config.forceMono);
      }
      if (patch.volume !== undefined) rt.config.volume = clamp(patch.volume, 0, 1);
      if (patch.opacity !== undefined) rt.config.opacity = clamp(patch.opacity, 0.05, 1);
      if (patch.blendMode !== undefined) rt.config.blendMode = patch.blendMode;
      if (patch.fitMode !== undefined) rt.config.fitMode = patch.fitMode;
      if (patch.cubeSide !== undefined) rt.config.cubeSide = normalizeCubeSide(patch.cubeSide);

      this.applyLayerStyles(rt);
      if (rt.active && rt.lastEffectiveDir === 1) {
        rt.videoEl.muted = rt.config.muted;
        rt.videoEl.volume = rt.config.volume;
      }
    }
    this.notify();
  }

  replaceSourceSlices(
    sourceId: string,
    segments: VideoAutoSplitSegment[],
  ): VideoSliceConfig[] {
    const source = this.sources.get(sourceId);
    if (!source || segments.length === 0) return [];

    for (const [id, rt] of Array.from(this.runtimes.entries())) {
      if (rt.config.sourceId === sourceId) {
        if (this.midiLearnSliceId === id) {
          this.midiLearnSliceId = null;
        }
        this.destroyRuntime(rt);
        this.runtimes.delete(id);
      }
    }

    const baseName = source.name.replace(/\.[^.]+$/, '');
    const created: VideoSliceConfig[] = [];
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      const cfg = this.addSliceInternal(
        source,
        {
          label: seg.label ?? `${baseName} · Clip ${i + 1}`,
          channel: MOTION_CHANNEL,
          startTime: seg.startTime,
          endTime: seg.endTime,
          ...(seg.playMode !== undefined ? { playMode: seg.playMode } : {}),
          ...(seg.syncBeats !== undefined ? { syncBeats: seg.syncBeats } : {}),
          ...(seg.speed !== undefined ? { speed: seg.speed } : {}),
        },
        false,
      );
      created.push({ ...cfg });
    }

    this.notify();
    return created;
  }

  removeSlice(sliceId: string): void {
    const rt = this.runtimes.get(sliceId);
    if (!rt) return;
    if (this.midiLearnSliceId === sliceId) {
      this.midiLearnSliceId = null;
    }
    this.destroyRuntime(rt);
    this.runtimes.delete(sliceId);
    this.notify();
  }

  removeSource(sourceId: string): void {
    const source = this.sources.get(sourceId);
    if (!source) return;

    for (const [id, rt] of Array.from(this.runtimes.entries())) {
      if (rt.config.sourceId === sourceId) {
        if (this.midiLearnSliceId === id) {
          this.midiLearnSliceId = null;
        }
        this.destroyRuntime(rt);
        this.runtimes.delete(id);
      }
    }

    URL.revokeObjectURL(source.url);
    this.sources.delete(sourceId);
    this.sourceBlobs.delete(sourceId);
    this.notify();
  }

  exportState(): PersistedVideoState {
    const sources: PersistedVideoState['sources'] = [];
    for (const source of this.sources.values()) {
      const blobInfo = this.sourceBlobs.get(source.id);
      if (!blobInfo) continue;
      sources.push({
        meta: {
          id: source.id,
          name: source.name,
          mimeType: source.mimeType,
          duration: source.duration,
          width: source.width,
          height: source.height,
          blobKey: blobInfo.blobKey,
        },
        blob: blobInfo.blob,
      });
    }
    const slices = Array.from(this.runtimes.values()).map((rt) => ({ ...rt.config }));
    return {
      enabled: this.enabled,
      sources,
      slices,
    };
  }

  private clearInternal(): void {
    this.midiLearnSliceId = null;
    for (const rt of this.runtimes.values()) {
      this.destroyRuntime(rt);
    }
    this.runtimes.clear();
    for (const source of this.sources.values()) {
      URL.revokeObjectURL(source.url);
    }
    this.sources.clear();
    this.sourceBlobs.clear();
  }

  clearAll(): void {
    if (this.sources.size === 0 && this.runtimes.size === 0) return;
    this.clearInternal();
    this.notify();
  }

  restoreState(state: PersistedVideoState): void {
    this.clearInternal();
    this.enabled = state.enabled;

    let maxSrcSeq = this.nextSourceSeq - 1;
    let maxSliceSeq = this.nextSliceSeq - 1;

    for (const item of state.sources) {
      const { meta, blob } = item;
      const url = URL.createObjectURL(blob);
      const source: VideoSource = {
        id: meta.id,
        name: meta.name,
        url,
        mimeType: meta.mimeType || blob.type || 'video/mp4',
        duration: Math.max(0, Number.isFinite(meta.duration) ? meta.duration : 0),
        width: Math.max(0, meta.width || 0),
        height: Math.max(0, meta.height || 0),
        metadataLoaded: meta.duration > 0,
      };
      this.sources.set(meta.id, source);
      this.sourceBlobs.set(meta.id, { blob, blobKey: meta.blobKey });
      const m = /(\d+)$/.exec(meta.id);
      if (m) {
        maxSrcSeq = Math.max(maxSrcSeq, Number(m[1]));
      }
    }

    for (const sl of state.slices) {
      const source = this.sources.get(sl.sourceId);
      if (!source) continue;
      const config: VideoSliceConfig = {
        ...sl,
        startTime: Math.max(0, Number.isFinite(sl.startTime) ? sl.startTime : 0),
        endTime: Math.max(0, Number.isFinite(sl.endTime) ? sl.endTime : 0),
        speed: clamp(sl.speed ?? 1.0, 0.25, 4.0),
        syncBeats: Math.max(0, sl.syncBeats ?? 0),
        forceMono: Boolean(sl.forceMono),
        volume: clamp(sl.volume ?? 1.0, 0, 1),
        opacity: clamp(sl.opacity ?? 0.95, 0.05, 1),
        cubeSide: normalizeCubeSide(sl.cubeSide),
      };
      this.createSliceRuntime(source, config, config.endTime <= 0);
      const m = /(\d+)$/.exec(config.id);
      if (m) {
        maxSliceSeq = Math.max(maxSliceSeq, Number(m[1]));
      }
    }

    this.nextSourceSeq = maxSrcSeq + 1;
    this.nextSliceSeq = maxSliceSeq + 1;
    this.notify();
  }

  exportUndoState(): {
    snapshot: VideoUndoSnapshot;
    blobs: Map<string, Blob>;
  } {
    const sources: VideoSourcePersistenceMeta[] = [];
    const blobs = new Map<string, Blob>();
    for (const source of this.sources.values()) {
      const blobInfo = this.sourceBlobs.get(source.id);
      if (!blobInfo) continue;
      sources.push({
        id: source.id,
        name: source.name,
        mimeType: source.mimeType,
        duration: source.duration,
        width: source.width,
        height: source.height,
        blobKey: blobInfo.blobKey,
      });
      blobs.set(blobInfo.blobKey, blobInfo.blob);
    }
    const slices = Array.from(this.runtimes.values()).map((rt) => ({ ...rt.config }));
    return {
      snapshot: {
        enabled: this.enabled,
        sources,
        slices,
      },
      blobs,
    };
  }

  applyUndoState(snapshot: VideoUndoSnapshot, blobArchive: Map<string, Blob>): void {
    this.enabled = snapshot.enabled;

    let maxSrcSeq = this.nextSourceSeq - 1;
    let maxSliceSeq = this.nextSliceSeq - 1;
    const keepSourceIds = new Set(snapshot.sources.map((s) => s.id));
    const keepSliceIds = new Set(snapshot.slices.map((sl) => sl.id));

    // Remove runtimes that no longer exist or switched sourceId
    const sliceSourceById = new Map(snapshot.slices.map((sl) => [sl.id, sl.sourceId]));
    for (const [id, rt] of Array.from(this.runtimes.entries())) {
      if (!keepSliceIds.has(id) || sliceSourceById.get(id) !== rt.config.sourceId) {
        this.destroyRuntime(rt);
        this.runtimes.delete(id);
      }
    }

    // Revoke and remove sources no longer in snapshot
    for (const [id, source] of Array.from(this.sources.entries())) {
      if (!keepSourceIds.has(id)) {
        URL.revokeObjectURL(source.url);
        this.sources.delete(id);
        this.sourceBlobs.delete(id);
      }
    }

    // Keep existing sources intact; recreate any missing source from blobArchive
    for (const meta of snapshot.sources) {
      let existing = this.sources.get(meta.id);
      if (!existing) {
        const blob = blobArchive.get(meta.blobKey);
        if (!blob) continue;
        const url = URL.createObjectURL(blob);
        existing = {
          id: meta.id,
          name: meta.name,
          url,
          mimeType: meta.mimeType || blob.type || 'video/mp4',
          duration: Math.max(0, Number.isFinite(meta.duration) ? meta.duration : 0),
          width: Math.max(0, meta.width || 0),
          height: Math.max(0, meta.height || 0),
          metadataLoaded: meta.duration > 0,
        };
        this.sources.set(meta.id, existing);
        this.sourceBlobs.set(meta.id, { blob, blobKey: meta.blobKey });
      }
      const m = /(\d+)$/.exec(meta.id);
      if (m) maxSrcSeq = Math.max(maxSrcSeq, Number(m[1]));
    }

    // Reconcile runtimes in exact snapshot order
    const orderedRuntimes: Array<[string, SliceRuntime]> = [];
    for (const sl of snapshot.slices) {
      const source = this.sources.get(sl.sourceId);
      if (!source) continue;
      const existingRt = this.runtimes.get(sl.id);
      if (existingRt) {
        const prevStart = existingRt.config.startTime;
        const prevEnd = existingRt.config.endTime;
        const prevForceMono = existingRt.config.forceMono;
        existingRt.config = {
          ...sl,
          startTime: Math.max(0, Number.isFinite(sl.startTime) ? sl.startTime : 0),
          endTime: Math.max(0, Number.isFinite(sl.endTime) ? sl.endTime : 0),
          speed: clamp(sl.speed ?? 1.0, 0.25, 4.0),
          syncBeats: Math.max(0, sl.syncBeats ?? 0),
          forceMono: Boolean(sl.forceMono),
          volume: clamp(sl.volume ?? 1.0, 0, 1),
          opacity: clamp(sl.opacity ?? 0.95, 0.05, 1),
          cubeSide: normalizeCubeSide(sl.cubeSide),
        };
        this.applyLayerStyles(existingRt);
        if (existingRt.config.forceMono !== prevForceMono) {
          videoMonoAudio.setForceMono(existingRt.videoEl, existingRt.config.forceMono);
        }
        if (existingRt.active && existingRt.lastEffectiveDir === 1) {
          existingRt.videoEl.muted = existingRt.config.muted;
          existingRt.videoEl.volume = existingRt.config.volume;
        }
        if (existingRt.config.startTime !== prevStart || existingRt.config.endTime !== prevEnd) {
          existingRt.reverseCache.clear();
          existingRt.showingReverseCanvas = false;
          existingRt.pendingForwardReveal = false;
          existingRt.forwardRevealReady = false;
          existingRt.revealToken += 1;
          if (!existingRt.active && !existingRt.probing) {
            this.safeSeek(existingRt.videoEl, existingRt.config.startTime);
          }
        }
        orderedRuntimes.push([sl.id, existingRt]);
      } else {
        const config: VideoSliceConfig = {
          ...sl,
          startTime: Math.max(0, Number.isFinite(sl.startTime) ? sl.startTime : 0),
          endTime: Math.max(0, Number.isFinite(sl.endTime) ? sl.endTime : 0),
          speed: clamp(sl.speed ?? 1.0, 0.25, 4.0),
          syncBeats: Math.max(0, sl.syncBeats ?? 0),
          forceMono: Boolean(sl.forceMono),
          volume: clamp(sl.volume ?? 1.0, 0, 1),
          opacity: clamp(sl.opacity ?? 0.95, 0.05, 1),
          cubeSide: normalizeCubeSide(sl.cubeSide),
        };
        const createdRt = this.createSliceRuntime(source, config, config.endTime <= 0);
        orderedRuntimes.push([config.id, createdRt]);
      }
      const m = /(\d+)$/.exec(sl.id);
      if (m) maxSliceSeq = Math.max(maxSliceSeq, Number(m[1]));
    }

    this.runtimes.clear();
    for (const [id, rt] of orderedRuntimes) {
      this.runtimes.set(id, rt);
    }

    if (this.midiLearnSliceId !== null && !this.runtimes.has(this.midiLearnSliceId)) {
      this.midiLearnSliceId = null;
    }

    this.nextSourceSeq = maxSrcSeq + 1;
    this.nextSliceSeq = maxSliceSeq + 1;
    this.notify();
  }

  hasActiveLayers(): boolean {
    for (const rt of this.runtimes.values()) {
      if (rt.active) return true;
    }
    return false;
  }

  setWebGlCompositeMode(enabled: boolean): void {
    if (
      this.webGlCompositeMode === enabled &&
      this.overlayRoot.dataset.webglComposite === (enabled ? '1' : '0')
    ) {
      return;
    }
    this.webGlCompositeMode = enabled;
    // Use opacity (not visibility: hidden, which child visibility: visible overrides) and leave empty in DOM mode so mix-blend-mode isn't isolated.
    this.overlayRoot.style.opacity = enabled ? '0' : '';
    this.overlayRoot.dataset.webglComposite = enabled ? '1' : '0';
  }

  getWebGlOverlayLayers(): VideoOverlayLayer[] {
    const active: SliceRuntime[] = [];
    for (const rt of this.runtimes.values()) {
      if (rt.active) active.push(rt);
    }
    if (active.length === 0) return [];
    active.sort((a, b) => a.zOrder - b.zOrder);

    const blendIndex = (mode: VideoBlendMode): number => {
      switch (mode) {
        case 'screen': return 1;
        case 'lighten': return 2;
        case 'overlay': return 3;
        case 'difference': return 4;
        case 'multiply': return 5;
        default: return 0;
      }
    };
    const fitIndex = (mode: VideoFitMode): number => {
      switch (mode) {
        case 'contain': return 1;
        case 'fill': return 2;
        default: return 0;
      }
    };

    const layers: VideoOverlayLayer[] = [];
    for (const rt of active) {
      if (rt.showingReverseCanvas && rt.reverseCanvas.width > 2 && rt.reverseCanvas.height > 2) {
        if (!rt.reverseTexture) {
          rt.reverseTexture = new THREE.CanvasTexture(rt.reverseCanvas);
          rt.reverseTexture.colorSpace = THREE.NoColorSpace;
          rt.reverseTexture.minFilter = THREE.LinearFilter;
          rt.reverseTexture.magFilter = THREE.LinearFilter;
          rt.reverseTexture.generateMipmaps = false;
        }
        rt.reverseTexture.needsUpdate = true;
        layers.push({
          texture: rt.reverseTexture,
          mediaWidth: rt.reverseCanvas.width,
          mediaHeight: rt.reverseCanvas.height,
          opacity: rt.config.opacity,
          blendMode: blendIndex(rt.config.blendMode),
          fitMode: fitIndex(rt.config.fitMode),
          cubeSide: rt.config.cubeSide,
        });
      } else if (
        rt.videoEl.readyState >= rt.videoEl.HAVE_CURRENT_DATA &&
        rt.videoEl.videoWidth > 0 &&
        rt.videoEl.videoHeight > 0
      ) {
        if (!rt.videoTexture) {
          rt.videoTexture = new THREE.VideoTexture(rt.videoEl);
          rt.videoTexture.colorSpace = THREE.NoColorSpace;
          rt.videoTexture.minFilter = THREE.LinearFilter;
          rt.videoTexture.magFilter = THREE.LinearFilter;
          rt.videoTexture.generateMipmaps = false;
        }
        rt.videoTexture.needsUpdate = true;
        layers.push({
          texture: rt.videoTexture,
          mediaWidth: rt.videoEl.videoWidth,
          mediaHeight: rt.videoEl.videoHeight,
          opacity: rt.config.opacity,
          blendMode: blendIndex(rt.config.blendMode),
          fitMode: fitIndex(rt.config.fitMode),
          cubeSide: rt.config.cubeSide,
        });
      } else if (rt.videoTexture && rt.videoEl.videoWidth > 0 && rt.videoEl.videoHeight > 0) {
        // Hold last decoded frame during brief seek/loop-wrap readyState dips so the underlying scene doesn't flash.
        layers.push({
          texture: rt.videoTexture,
          mediaWidth: rt.videoEl.videoWidth,
          mediaHeight: rt.videoEl.videoHeight,
          opacity: rt.config.opacity,
          blendMode: blendIndex(rt.config.blendMode),
          fitMode: fitIndex(rt.config.fitMode),
          cubeSide: rt.config.cubeSide,
        });
      }
    }
    return layers;
  }

  private destroyRuntime(rt: SliceRuntime): void {
    rt.active = false;
    rt.showingReverseCanvas = false;
    rt.pendingForwardReveal = false;
    rt.forwardRevealReady = false;
    rt.revealToken += 1;
    rt.heldKeys.clear();
    rt.reverseCache.dispose();
    rt.videoTexture?.dispose();
    rt.videoTexture = null;
    rt.reverseTexture?.dispose();
    rt.reverseTexture = null;
    rt.reverseCanvas.remove();
    videoMonoAudio.detach(rt.videoEl);
    rt.videoEl.pause();
    rt.videoEl.removeAttribute('src');
    rt.videoEl.load();
    rt.videoEl.remove();
  }

  setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    if (!enabled) {
      this.stopAllInternal();
    }
    this.notify();
  }

  startMidiLearn(sliceId: string): void {
    if (!this.runtimes.has(sliceId)) return;
    this.midiLearnSliceId = this.midiLearnSliceId === sliceId ? null : sliceId;
    this.notify();
  }

  cancelMidiLearn(): void {
    if (this.midiLearnSliceId === null) return;
    this.midiLearnSliceId = null;
    this.notify();
  }

  isMidiLearning(): boolean {
    return this.midiLearnSliceId !== null;
  }

  setFallbackBpm(bpm: number): void {
    const clamped = clamp(bpm, 40, 220);
    this.fallbackBpm = clamped;
    if (performance.now() - this.lastClockMs > 1500) {
      this.currentBpm = clamped;
    }
  }

  onClock(event: MidiClockEvent): void {
    const now = performance.now();
    if (event.type === 'start' || event.type === 'continue') {
      this.lastClockMs = now;
      if (typeof event.bpm === 'number' && Number.isFinite(event.bpm) && event.bpm >= 40) {
        this.clockBpm = clamp(event.bpm, 40, 220);
        this.currentBpm = this.clockBpm;
      }
    } else if (event.type === 'stop') {
      this.clockTicks = 0;
      this.lastTickMs = 0;
    } else if (event.type === 'clock') {
      this.clockTicks += 1;
      if (typeof event.bpm === 'number' && Number.isFinite(event.bpm) && event.bpm >= 40) {
        this.clockBpm = clamp(event.bpm, 40, 220);
      } else if (this.lastTickMs > 0) {
        const dt = now - this.lastTickMs;
        if (dt >= 8 && dt <= 64) {
          const inst = clamp(60_000 / (dt * 24), 40, 220);
          this.clockBpm = this.clockTicks < 4 ? inst : this.clockBpm * 0.8 + inst * 0.2;
        }
      }
      this.lastTickMs = now;
      this.lastClockMs = now;
      this.currentBpm = this.clockBpm;
    }
  }

  onTape(tape: TapeSnapshot): void {
    this.tapeSpeed = tape.speed;
  }

  onMuteChange(mutes: MuteSnapshot): void {
    this.drumsMuted = mutes.drumsMuted;
    this.synthsMuted = mutes.synthsMuted;
    let changed = false;
    for (const rt of this.runtimes.values()) {
      if (!rt.active) continue;
      if (this.isChannelMuted(rt.config.channel)) {
        this.deactivateSlice(rt);
        changed = true;
      }
    }
    if (changed) this.notify();
  }

  private isChannelMuted(channel: number): boolean {
    if (channel >= 1 && channel <= 4) return this.drumsMuted;
    if (channel >= 5 && channel <= 8) return this.synthsMuted;
    return false;
  }

  /**
   * Processes incoming MIDI note events. Returns true when consumed by MIDI Learn.
   */
  onNote(ev: MidiNoteEvent): boolean {
    if (
      this.midiLearnSliceId !== null &&
      ev.type === 'noteon' &&
      (ev.source === 'hardware' || ev.source === 'virtual') &&
      isTriggerableChannel(ev.channel)
    ) {
      const targetId = this.midiLearnSliceId;
      this.midiLearnSliceId = null;
      const rt = this.runtimes.get(targetId);
      if (rt) {
        rt.config.channel = ev.channel;
        rt.config.note = ev.note;
        if (this.enabled) {
          this.activateSlice(rt, `${ev.channel}:${ev.note}`);
        }
      }
      this.notify();
      return true;
    }

    if (!this.enabled) return false;
    if (!isTriggerableChannel(ev.channel)) return false;

    let changed = false;
    const key = `${ev.channel}:${ev.note}`;

    if (ev.type === 'noteon') {
      if (this.isChannelMuted(ev.channel)) return false;
      for (const rt of this.runtimes.values()) {
        const chMatch = rt.config.channel === 0 || rt.config.channel === ev.channel;
        const noteMatch = rt.config.note === null || rt.config.note === ev.note;
        if (chMatch && noteMatch) {
          const wasActive = rt.active;
          this.activateSlice(rt, key);
          if (!wasActive) changed = true;
        }
      }
    } else if (ev.type === 'noteoff') {
      for (const rt of this.runtimes.values()) {
        if (!rt.heldKeys.delete(key)) continue;
        if (
          rt.active &&
          (rt.config.playMode === 'gate' || rt.config.playMode === 'boomerang-gate') &&
          rt.heldKeys.size === 0
        ) {
          this.deactivateSlice(rt);
          changed = true;
        }
      }
    }

    if (changed) this.notify();
    return false;
  }

  triggerSliceManual(sliceId: string): void {
    const rt = this.runtimes.get(sliceId);
    if (!rt) return;
    if (!this.enabled) {
      this.enabled = true;
    }
    this.activateSlice(rt, '__manual__');
    this.notify();
  }

  releaseSliceManual(sliceId: string): void {
    const rt = this.runtimes.get(sliceId);
    if (!rt) return;
    if (!rt.heldKeys.delete('__manual__')) return;
    if (
      rt.active &&
      (rt.config.playMode === 'gate' || rt.config.playMode === 'boomerang-gate') &&
      rt.heldKeys.size === 0
    ) {
      this.deactivateSlice(rt);
      this.notify();
    }
  }

  stopAll(): void {
    if (this.stopAllInternal()) {
      this.notify();
    }
  }

  private stopAllInternal(): boolean {
    let changed = false;
    for (const rt of this.runtimes.values()) {
      if (rt.active || rt.heldKeys.size > 0) {
        this.deactivateSlice(rt);
        changed = true;
      }
    }
    return changed;
  }

  private getEffectiveRange(rt: SliceRuntime): { start: number; end: number; span: number } {
    const source = this.sources.get(rt.config.sourceId);
    const dur =
      source && source.duration > 0
        ? source.duration
        : Number.isFinite(rt.videoEl.duration) && rt.videoEl.duration > 0
          ? rt.videoEl.duration
          : 0;
    const start = Math.max(0, rt.config.startTime);
    const rawEnd = rt.config.endTime > start + 0.05 ? rt.config.endTime : dur;
    const end = dur > 0 ? Math.min(dur, Math.max(start + 0.05, rawEnd)) : Math.max(start + 0.5, rawEnd);
    return { start, end, span: Math.max(0.05, end - start) };
  }

  private activateSlice(rt: SliceRuntime, key: string): void {
    rt.heldKeys.add(key);
    rt.active = true;
    rt.direction = 1;
    rt.reverseCarry = 0;
    rt.lastReverseSeekMs = 0;
    rt.showingReverseCanvas = false;
    rt.pendingForwardReveal = false;
    rt.forwardRevealReady = false;
    rt.revealToken += 1;
    delete rt.reverseCanvas.dataset.reverseTime;

    const { start, end, span } = this.getEffectiveRange(rt);
    const effectiveDir: 1 | -1 = this.tapeSpeed < 0 ? -1 : 1;
    rt.lastEffectiveDir = effectiveDir;
    rt.reverseVirtualTime = effectiveDir === 1 ? start : end;
    rt.forwardCanvasTime = start;

    this.zCounter += 2;
    rt.zOrder = this.zCounter;
    rt.videoEl.style.zIndex = String(rt.zOrder);
    rt.reverseCanvas.style.zIndex = String(rt.zOrder + 1);
    this.applyLayerStyles(rt);

    const rate = this.computeEffectiveRate(rt.config, span);
    if (rt.probing) return;
    this.safeSeek(rt.videoEl, effectiveDir === 1 ? start : end);

    if (effectiveDir === 1 && Math.abs(this.tapeSpeed) >= 0.03) {
      rt.videoEl.muted = rt.config.muted;
      rt.videoEl.volume = rt.config.volume;
      rt.videoEl.playbackRate = rate;
      if (!rt.config.muted && rt.config.forceMono) {
        videoMonoAudio.resume();
      }
      void rt.videoEl.play().catch(() => {});
    } else {
      rt.videoEl.pause();
    }
  }

  private deactivateSlice(rt: SliceRuntime): void {
    rt.active = false;
    rt.heldKeys.clear();
    rt.direction = 1;
    rt.lastEffectiveDir = 1;
    rt.reverseCarry = 0;
    rt.showingReverseCanvas = false;
    rt.pendingForwardReveal = false;
    rt.forwardRevealReady = false;
    rt.revealToken += 1;
    delete rt.reverseCanvas.dataset.reverseTime;
    rt.videoEl.pause();
    this.applyLayerStyles(rt);
    const { start } = this.getEffectiveRange(rt);
    if (!rt.probing) {
      this.safeSeek(rt.videoEl, start);
    }
  }

  private armForwardReveal(rt: SliceRuntime, start: number, end: number): void {
    rt.pendingForwardReveal = true;
    rt.forwardRevealReady = false;
    rt.forwardRevealStartedMs = performance.now();
    rt.forwardCanvasTime = start;
    const token = ++rt.revealToken;

    type VideoWithRvfc = HTMLVideoElement & {
      requestVideoFrameCallback?: (
        cb: (now: number, meta: { mediaTime: number }) => void,
      ) => number;
    };
    const rvfc = (rt.videoEl as VideoWithRvfc).requestVideoFrameCallback;
    if (typeof rvfc !== 'function') return;

    const checkFrame = (_now: number, meta: { mediaTime: number }): void => {
      if (token !== rt.revealToken || !rt.active || !rt.pendingForwardReveal) return;
      if (!rt.videoEl.seeking && meta.mediaTime >= start - 0.04 && meta.mediaTime <= end + 0.04) {
        rt.forwardRevealReady = true;
      } else if (performance.now() - rt.forwardRevealStartedMs < 220) {
        rvfc.call(rt.videoEl, checkFrame);
      }
    };
    rvfc.call(rt.videoEl, checkFrame);
  }

  private applyLayerStyles(rt: SliceRuntime): void {
    const el = rt.videoEl;
    const cv = rt.reverseCanvas;
    el.style.objectFit = rt.config.fitMode;
    el.style.mixBlendMode = rt.config.blendMode;
    cv.style.objectFit = rt.config.fitMode;
    cv.style.mixBlendMode = rt.config.blendMode;

    if (rt.active) {
      const opacity = String(rt.config.opacity);
      if (rt.showingReverseCanvas) {
        cv.style.visibility = 'visible';
        cv.style.opacity = opacity;
        // Keep videoEl visibility: visible with opacity 0 so Chromium keeps its decoder warm during pre-cue seek.
        el.style.visibility = 'visible';
        el.style.opacity = '0';
      } else {
        el.style.visibility = 'visible';
        el.style.opacity = opacity;
        cv.style.opacity = '0';
        cv.style.visibility = 'hidden';
      }
    } else {
      el.style.opacity = '0';
      el.style.visibility = 'hidden';
      cv.style.opacity = '0';
      cv.style.visibility = 'hidden';
    }
  }

  private computeEffectiveRate(config: VideoSliceConfig, span: number): number {
    const baseRate =
      config.syncBeats > 0
        ? span / ((60 / Math.max(40, this.currentBpm)) * config.syncBeats)
        : config.speed;
    return clamp(baseRate * Math.abs(this.tapeSpeed), 0.12, 6.0);
  }

  private safeSeek(el: HTMLVideoElement, targetTime: number): void {
    const dur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : null;
    const clamped = dur !== null ? clamp(targetTime, 0, Math.max(0, dur - 0.005)) : Math.max(0, targetTime);
    try {
      if (Math.abs(el.currentTime - clamped) > 0.004) {
        el.currentTime = clamped;
      }
    } catch {
      // Ignore seek errors before metadata is ready
    }
  }

  update(dt: number): void {
    const now = performance.now();
    if (this.lastClockMs === 0 || now - this.lastClockMs > 1500) {
      this.currentBpm = this.fallbackBpm;
    }

    const tapeStopped = Math.abs(this.tapeSpeed) < 0.03;
    let changed = false;

    for (const rt of this.runtimes.values()) {
      if (!rt.active || rt.probing) continue;
      const el = rt.videoEl;
      const { start, end, span } = this.getEffectiveRange(rt);

      if (tapeStopped) {
        if (!el.paused) el.pause();
        continue;
      }

      const effectiveRate = this.computeEffectiveRate(rt.config, span);
      const effectiveDir: 1 | -1 = (this.tapeSpeed < 0 ? -rt.direction : rt.direction) as 1 | -1;

      if (effectiveDir !== rt.lastEffectiveDir) {
        rt.lastEffectiveDir = effectiveDir;
        if (effectiveDir === 1) {
          if (rt.showingReverseCanvas && rt.reverseCache.hasAnyFrame()) {
            this.armForwardReveal(rt, start, end);
          } else {
            rt.showingReverseCanvas = false;
            delete rt.reverseCanvas.dataset.reverseTime;
            this.applyLayerStyles(rt);
          }
          el.muted = rt.config.muted;
          el.volume = rt.config.volume;
          el.playbackRate = effectiveRate;
          if (!rt.config.muted && rt.config.forceMono) {
            videoMonoAudio.resume();
          }
          void el.play().catch(() => {});
        } else {
          el.pause();
          el.muted = true;
          rt.pendingForwardReveal = false;
          rt.forwardRevealReady = false;
          rt.revealToken += 1;
          rt.reverseCarry = 0;
        }
      }

      if (effectiveDir === 1) {
        if (rt.pendingForwardReveal) {
          rt.forwardCanvasTime = Math.min(end, rt.forwardCanvasTime + dt * effectiveRate);
          rt.reverseCache.drawClosestFrame(rt.forwardCanvasTime, rt.reverseCanvas);
          rt.reverseCanvas.dataset.reverseTime = rt.forwardCanvasTime.toFixed(2);
          const waitedMs = now - rt.forwardRevealStartedMs;
          const readyFallback =
            waitedMs >= 45 &&
            !el.seeking &&
            el.readyState >= el.HAVE_FUTURE_DATA &&
            el.currentTime >= start - 0.02 &&
            el.currentTime <= end;
          const safetyTimeout =
            waitedMs >= 220 && !el.seeking && el.readyState >= el.HAVE_CURRENT_DATA;
          if (rt.forwardRevealReady || readyFallback || safetyTimeout) {
            rt.pendingForwardReveal = false;
            rt.forwardRevealReady = false;
            rt.showingReverseCanvas = false;
            delete rt.reverseCanvas.dataset.reverseTime;
            this.applyLayerStyles(rt);
          }
        } else if (rt.showingReverseCanvas) {
          rt.showingReverseCanvas = false;
          delete rt.reverseCanvas.dataset.reverseTime;
          this.applyLayerStyles(rt);
        }

        el.muted = rt.config.muted;
        el.volume = rt.config.volume;
        if (Math.abs(el.playbackRate - effectiveRate) > 0.02) {
          el.playbackRate = effectiveRate;
        }
        if (el.paused && !el.ended && !el.seeking) {
          if (!rt.config.muted && rt.config.forceMono) {
            videoMonoAudio.resume();
          }
          void el.play().catch(() => {});
        }
        if (!rt.pendingForwardReveal && isBoomerangMode(rt.config.playMode)) {
          rt.reverseCache.invalidateIfRangeChanged(start, end);
          rt.reverseCache.captureIfNeeded(el, start, end);
        }

        const leadMargin = isBoomerangMode(rt.config.playMode)
          ? Math.min(span * 0.14, Math.max(0.032, effectiveRate * 0.034))
          : 0.02;
        if (!rt.pendingForwardReveal && !el.seeking && (el.currentTime >= end - leadMargin || el.ended)) {
          const mode = rt.config.playMode;
          if (mode === 'oneshot') {
            this.deactivateSlice(rt);
            changed = true;
          } else if (mode === 'loop' || mode === 'gate') {
            this.safeSeek(el, start);
            void el.play().catch(() => {});
          } else {
            // boomerang, boomerang-oneshot, or boomerang-gate
            if (!el.ended && el.currentTime <= end + 0.005) {
              rt.reverseCache.captureIfNeeded(el, start, end);
            }
            const turnTime = Math.min(end, Math.max(start, el.currentTime));
            let drewCanvas = false;
            if (rt.reverseCache.hasAnyFrame()) {
              drewCanvas = rt.reverseCache.drawClosestFrame(turnTime, rt.reverseCanvas, true);
              if (!drewCanvas) drewCanvas = true; // reverseCanvas already holds a valid cached frame
            } else {
              drewCanvas = rt.reverseCache.snapshotVideoToCanvas(el, rt.reverseCanvas);
            }

            rt.direction = -1;
            rt.lastEffectiveDir = -1;
            rt.pendingForwardReveal = false;
            rt.forwardRevealReady = false;
            rt.revealToken += 1;
            rt.reverseVirtualTime = turnTime;
            rt.reverseCarry = 0;
            rt.lastReverseSeekMs = now;

            if (drewCanvas) {
              rt.reverseCanvas.dataset.reverseTime = turnTime.toFixed(2);
              rt.showingReverseCanvas = true;
              this.applyLayerStyles(rt);
            }

            el.pause();
            el.muted = true;

            if (rt.showingReverseCanvas) {
              // Pre-cue <video> once to startTime so loop-back forward playback starts cleanly.
              this.safeSeek(el, start);
            } else {
              this.safeSeek(el, end);
            }
          }
        }
      } else {
        if (!el.paused) el.pause();

        if (rt.showingReverseCanvas && rt.reverseCache.hasAnyFrame()) {
          rt.reverseVirtualTime -= dt * effectiveRate;
          if (rt.reverseVirtualTime <= start + 0.015) {
            const isLoopingBoomerang =
              rt.config.playMode === 'boomerang' || rt.config.playMode === 'boomerang-gate';
            if (isLoopingBoomerang && this.tapeSpeed > 0) {
              rt.direction = 1;
              rt.lastEffectiveDir = 1;
              rt.reverseCache.drawClosestFrame(start, rt.reverseCanvas);
              rt.reverseCanvas.dataset.reverseTime = start.toFixed(2);
              rt.showingReverseCanvas = true;
              this.applyLayerStyles(rt);
              if (!el.seeking && Math.abs(el.currentTime - start) > 0.08) {
                this.safeSeek(el, start);
              }
              el.muted = rt.config.muted;
              el.volume = rt.config.volume;
              el.playbackRate = effectiveRate;
              if (!rt.config.muted && rt.config.forceMono) {
                videoMonoAudio.resume();
              }
              void el.play().catch(() => {});
              this.armForwardReveal(rt, start, end);
            } else if (rt.config.playMode === 'boomerang-oneshot' && this.tapeSpeed > 0) {
              this.deactivateSlice(rt);
              changed = true;
            } else if (this.tapeSpeed < 0) {
              rt.reverseVirtualTime = end;
              rt.reverseCache.drawClosestFrame(end, rt.reverseCanvas, true);
              rt.reverseCanvas.dataset.reverseTime = end.toFixed(2);
            } else {
              this.deactivateSlice(rt);
              changed = true;
            }
          } else {
            rt.reverseCache.drawClosestFrame(rt.reverseVirtualTime, rt.reverseCanvas);
            rt.reverseCanvas.dataset.reverseTime = rt.reverseVirtualTime.toFixed(2);
          }
        } else {
          rt.reverseCarry += dt * effectiveRate;
          if (!el.seeking && now - rt.lastReverseSeekMs >= 45 && rt.reverseCarry > 0) {
            const nextTime = el.currentTime - rt.reverseCarry;
            rt.reverseCarry = 0;
            rt.lastReverseSeekMs = now;
            if (nextTime <= start + 0.015) {
              const isLoopingBoomerang =
                rt.config.playMode === 'boomerang' || rt.config.playMode === 'boomerang-gate';
              if (isLoopingBoomerang && this.tapeSpeed > 0) {
                rt.direction = 1;
                rt.lastEffectiveDir = 1;
                this.safeSeek(el, start);
                el.muted = rt.config.muted;
                el.volume = rt.config.volume;
                el.playbackRate = effectiveRate;
                void el.play().catch(() => {});
              } else if (rt.config.playMode === 'boomerang-oneshot' && this.tapeSpeed > 0) {
                this.deactivateSlice(rt);
                changed = true;
              } else if (this.tapeSpeed < 0) {
                // Tape Reverse loops backwards cleanly
                this.safeSeek(el, end);
              } else {
                this.deactivateSlice(rt);
                changed = true;
              }
            } else {
              this.safeSeek(el, nextTime);
            }
          }
        }
      }
    }

    if (changed) {
      this.notify();
    }
  }

  getSnapshot(): VideoEngineSnapshot {
    const sources = Array.from(this.sources.values()).map((s) => ({ ...s }));
    const slices: VideoSliceConfig[] = [];
    const activeSliceIds: string[] = [];
    for (const rt of this.runtimes.values()) {
      slices.push({ ...rt.config });
      if (rt.active) {
        activeSliceIds.push(rt.config.id);
      }
    }
    return {
      sources,
      slices,
      activeSliceIds,
      enabled: this.enabled,
      midiLearnSliceId: this.midiLearnSliceId,
      currentBpm: Math.round(this.currentBpm),
    };
  }

  onChange(listener: (snap: VideoEngineSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }

  dispose(): void {
    this.clearInternal();
    this.listeners.clear();
  }
}
