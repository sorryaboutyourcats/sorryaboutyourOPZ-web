import * as THREE from 'three';
import type {
  MidiClockEvent,
  MidiNoteEvent,
  TapeSnapshot,
} from '../midi/types';
import type { VideoOverlayLayer } from '../fx/PostProcessPipeline';
import { ReverseFrameCache } from '../video/ReverseFrameCache';
import { videoMonoAudio } from '../video/VideoMonoAudio';
import {
  isVideoFile,
  nextCopyLabel,
  normalizeCubeSide,
  type VideoCubeSide,
  type VideoSourcePersistenceMeta,
} from '../video/VideoTriggerEngine';
import type { VisualizerScene } from './VisualizerScene';

export type VideoLoopStyle = 'boomerang' | 'forward';
export type VideoLoopFitMode = 'cover' | 'contain' | 'fill';
export type VideoLoopTransportState = 'preview' | 'paused' | 'midi-playing' | 'midi-stopped';

export interface VideoLoopSource {
  id: string;
  name: string;
  url: string;
  mimeType: string;
  duration: number;
  width: number;
  height: number;
  metadataLoaded: boolean;
}

export interface VideoLoopItemConfig {
  id: string;
  sourceId: string;
  label: string;
  startTime: number;
  endTime: number;
  /** Beats for one pass (forward or reverse half-cycle in boomerang mode) */
  sweepBeats: number;
  /** Total beats to remain on this loop before advancing to the next loop */
  holdBeats: number;
  playStyle: VideoLoopStyle;
  fitMode: VideoLoopFitMode;
  muted: boolean;
  forceMono: boolean;
  cubeSide: VideoCubeSide;
}

export interface LoopAutoSplitSegment {
  startTime: number;
  endTime: number;
  label?: string;
  playStyle?: VideoLoopStyle;
  sweepBeats?: number;
  holdBeats?: number;
}

export interface PersistedLoopState {
  sources: Array<{
    meta: VideoSourcePersistenceMeta;
    blob: Blob;
  }>;
  items: VideoLoopItemConfig[];
}

export interface LoopUndoSnapshot {
  sources: VideoSourcePersistenceMeta[];
  items: VideoLoopItemConfig[];
}

export interface VideoLoopSnapshot {
  sources: VideoLoopSource[];
  items: VideoLoopItemConfig[];
  activeItemId: string | null;
  activeIndex: number;
  transportState: VideoLoopTransportState;
  currentBpm: number;
}

export interface VideoLoopTransportInfo {
  activeIndex: number;
  totalItems: number;
  localBeat: number;
  holdBeats: number;
  direction: 1 | -1;
  transportState: VideoLoopTransportState;
  currentBpm: number;
}

interface LoopRuntime {
  config: VideoLoopItemConfig;
  videoEl: HTMLVideoElement;
  texture: THREE.VideoTexture;
  reverseCanvas: HTMLCanvasElement;
  reverseTexture: THREE.CanvasTexture;
  reverseCache: ReverseFrameCache;
  usingReverseTex: boolean;
  precuedStart: boolean;
  holdingEndTurnaround: boolean;
  pendingForwardReveal: boolean;
  forwardRevealReady: boolean;
  forwardRevealStartedMs: number;
  revealToken: number;
  cubeVideoTexture: THREE.VideoTexture | null;
  cubeReverseTexture: THREE.CanvasTexture | null;
  autoEndPending: boolean;
  probing: boolean;
  lastDir: 1 | -1;
  lastSeekMs: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export class VideoLoopScene implements VisualizerScene {
  readonly id = 'videoloops' as const;
  readonly keyBinding = '8';
  readonly name = 'Video Loops';
  readonly description = 'Beat-synced boomerang background video loops with OP-Z clock lock and punch-in shaders';

  readonly scene = new THREE.Scene();
  readonly camera: THREE.OrthographicCamera;

  private readonly quadMesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial | THREE.MeshBasicMaterial>;
  private readonly standbyMaterial: THREE.ShaderMaterial;
  private readonly videoMaterial: THREE.MeshBasicMaterial;

  private readonly sources = new Map<string, VideoLoopSource>();
  private readonly sourceBlobs = new Map<string, { blob: Blob; blobKey: string }>();
  private readonly runtimes = new Map<string, LoopRuntime>();
  private readonly orderedIds: string[] = [];
  private readonly listeners = new Set<(snap: VideoLoopSnapshot) => void>();

  private viewWidth = 1280;
  private viewHeight = 720;
  private sceneActive = false;
  private beatPulse = 0;

  private nextSourceSeq = 1;
  private nextLoopSeq = 1;

  private activeItemId: string | null = null;
  private activeIndex = -1;
  private lastLocalBeat = 0;
  private lastHoldBeats = 8;
  private lastEffectiveDir: 1 | -1 = 1;

  private transportState: VideoLoopTransportState = 'preview';
  private fallbackBpm = 124;
  private clockBpm = 124;
  private msPerTick = 60_000 / (124 * 24);
  private clockTicks = -1;
  private lastClockPulseMs = 0;
  private lastTickMs = 0;
  private totalBeats = 0;
  private tapeSpeed = 1.0;

  constructor() {
    this.scene.background = new THREE.Color(0x050507);
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
    this.camera.position.set(0, 0, 5);

    this.standbyMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uPulse: { value: 0 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform float uTime;
        uniform float uPulse;
        varying vec2 vUv;

        void main() {
          vec2 p = vUv - 0.5;
          float d = length(p);
          float rings = 0.5 + 0.5 * sin(d * 26.0 - uTime * 2.2);
          float gridX = smoothstep(0.015, 0.0, abs(fract(vUv.x * 16.0) - 0.5));
          float gridY = smoothstep(0.015, 0.0, abs(fract(vUv.y * 9.0) - 0.5));
          float grid = max(gridX, gridY) * 0.08;
          vec3 base = vec3(0.035, 0.038, 0.052);
          vec3 glow = mix(vec3(0.10, 0.34, 0.32), vec3(0.45, 0.16, 0.12), 0.5 + 0.5 * sin(uTime * 0.5));
          vec3 col = base + glow * (0.09 + 0.14 * uPulse) * smoothstep(0.85, 0.05, d);
          col += vec3(0.18, 0.83, 0.75) * (rings * 0.035 + grid * (0.4 + uPulse));
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });

    this.videoMaterial = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      toneMapped: false,
    });

    this.quadMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.standbyMaterial);
    this.scene.add(this.quadMesh);
  }

  // ---- Public Source & Loop Management ----

  addFiles(files: FileList | File[]): VideoLoopSource[] {
    const arr = Array.from(files).filter(isVideoFile);
    if (arr.length === 0) return [];

    const added: VideoLoopSource[] = [];
    for (const file of arr) {
      const id = `loop-src-${this.nextSourceSeq++}`;
      const url = URL.createObjectURL(file);
      const blobKey =
        file.size > 0
          ? `f:${file.name}:${file.size}:${file.lastModified}`
          : `u:${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const source: VideoLoopSource = {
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
      this.addLoopInternal(source, undefined, true);
    }

    this.syncActiveSelection(false);
    this.notify();
    return added;
  }

  addLoop(
    sourceId: string,
    overrides?: Partial<Omit<VideoLoopItemConfig, 'id' | 'sourceId'>>,
  ): VideoLoopItemConfig | null {
    const source = this.sources.get(sourceId);
    if (!source) return null;
    const created = this.addLoopInternal(source, overrides, false);
    this.syncActiveSelection(false);
    this.notify();
    return { ...created };
  }

  private addLoopInternal(
    source: VideoLoopSource,
    overrides: Partial<Omit<VideoLoopItemConfig, 'id' | 'sourceId'>> | undefined,
    isInitialForSource: boolean,
  ): VideoLoopItemConfig {
    const id = `loop-item-${this.nextLoopSeq++}`;
    const existingForSource = this.orderedIds.filter(
      (lid) => this.runtimes.get(lid)?.config.sourceId === source.id,
    ).length;

    const baseName = source.name.replace(/\.[^.]+$/, '');
    const label =
      overrides?.label ??
      (existingForSource === 0 ? baseName : `${baseName} · Loop ${existingForSource + 1}`);

    const startTime = Math.max(0, overrides?.startTime ?? 0);
    const hasExplicitEnd =
      overrides !== undefined && overrides.endTime !== undefined && overrides.endTime > 0;
    const endTime = hasExplicitEnd
      ? Math.max(startTime + 0.05, overrides.endTime ?? 0)
      : source.metadataLoaded && source.duration > 0
        ? source.duration
        : 0;

    const config: VideoLoopItemConfig = {
      id,
      sourceId: source.id,
      label,
      startTime,
      endTime,
      sweepBeats: Math.max(0.25, overrides?.sweepBeats ?? 1),
      holdBeats: Math.max(0.5, overrides?.holdBeats ?? 8),
      playStyle: overrides?.playStyle ?? 'boomerang',
      fitMode: overrides?.fitMode ?? 'cover',
      muted: overrides?.muted ?? true,
      forceMono: Boolean(overrides?.forceMono),
      cubeSide: normalizeCubeSide(overrides?.cubeSide),
    };

    const autoEndPending = isInitialForSource && !hasExplicitEnd && !source.metadataLoaded;
    this.createLoopRuntime(source, config, autoEndPending);
    return config;
  }

  private createLoopRuntime(
    source: VideoLoopSource,
    config: VideoLoopItemConfig,
    autoEndPending: boolean,
  ): LoopRuntime {
    const videoEl = document.createElement('video');
    videoEl.src = source.url;
    videoEl.playsInline = true;
    videoEl.preload = 'auto';
    videoEl.muted = config.muted;
    videoEl.disableRemotePlayback = true;
    if (config.forceMono) {
      videoMonoAudio.setForceMono(videoEl, true);
    }

    const texture = new THREE.VideoTexture(videoEl);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;

    const reverseCanvas = document.createElement('canvas');
    reverseCanvas.width = 2;
    reverseCanvas.height = 2;
    const reverseTexture = new THREE.CanvasTexture(reverseCanvas);
    reverseTexture.colorSpace = THREE.SRGBColorSpace;
    reverseTexture.minFilter = THREE.LinearFilter;
    reverseTexture.magFilter = THREE.LinearFilter;
    reverseTexture.generateMipmaps = false;

    const rt: LoopRuntime = {
      config,
      videoEl,
      texture,
      reverseCanvas,
      reverseTexture,
      reverseCache: new ReverseFrameCache(),
      usingReverseTex: false,
      precuedStart: false,
      holdingEndTurnaround: false,
      pendingForwardReveal: false,
      forwardRevealReady: false,
      forwardRevealStartedMs: 0,
      revealToken: 0,
      cubeVideoTexture: null,
      cubeReverseTexture: null,
      autoEndPending,
      probing: false,
      lastDir: 1,
      lastSeekMs: 0,
    };

    // Critical: upload paused/reverse-seeked frames to WebGL even when requestVideoFrameCallback doesn't fire.
    const markTexDirty = (): void => {
      if (videoEl.readyState >= videoEl.HAVE_CURRENT_DATA) {
        texture.needsUpdate = true;
      }
    };
    videoEl.addEventListener('seeked', markTexDirty);
    videoEl.addEventListener('loadeddata', () => {
      markTexDirty();
      if (this.activeItemId === config.id && this.sceneActive && !rt.usingReverseTex) {
        this.bindActiveMaterial(rt);
      }
    });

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
      if (!rt.probing && this.activeItemId !== config.id) {
        this.safeSeek(videoEl, rt.config.startTime);
      }
      if (this.activeItemId === config.id) {
        this.updateQuadFit();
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
          if (this.activeItemId !== config.id) {
            this.safeSeek(videoEl, rt.config.startTime);
          } else {
            this.safeSeek(videoEl, this.getEffectiveRange(rt).start);
            markTexDirty();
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

    this.runtimes.set(config.id, rt);
    this.orderedIds.push(config.id);
    return rt;
  }

  updateLoop(
    loopId: string,
    patch: Partial<Omit<VideoLoopItemConfig, 'id' | 'sourceId'>>,
  ): void {
    const rt = this.runtimes.get(loopId);
    if (!rt) return;
    const source = this.sources.get(rt.config.sourceId);
    const maxDur = source && source.duration > 0 ? source.duration : Number.POSITIVE_INFINITY;
    const prevStart = rt.config.startTime;

    if (patch.label !== undefined) rt.config.label = patch.label;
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

    if (patch.sweepBeats !== undefined) {
      rt.config.sweepBeats = Math.max(0.25, patch.sweepBeats);
    }
    if (patch.holdBeats !== undefined) {
      rt.config.holdBeats = Math.max(0.5, patch.holdBeats);
    }
    if (patch.playStyle !== undefined) {
      rt.config.playStyle = patch.playStyle;
    }
    if (patch.fitMode !== undefined) {
      rt.config.fitMode = patch.fitMode;
      if (this.activeItemId === loopId) {
        this.updateQuadFit();
      }
    }
    if (patch.muted !== undefined) {
      rt.config.muted = patch.muted;
      if (rt.lastDir === 1) {
        rt.videoEl.muted = rt.config.muted;
      }
    }
    if (patch.forceMono !== undefined) {
      rt.config.forceMono = Boolean(patch.forceMono);
      videoMonoAudio.setForceMono(rt.videoEl, rt.config.forceMono);
    }
    if (patch.cubeSide !== undefined) {
      rt.config.cubeSide = normalizeCubeSide(patch.cubeSide);
    }

    if (
      !rt.probing &&
      this.activeItemId !== loopId &&
      rt.config.startTime !== prevStart
    ) {
      this.safeSeek(rt.videoEl, rt.config.startTime);
    }

    if (patch.startTime !== undefined || patch.endTime !== undefined) {
      rt.reverseCache.clear();
      rt.usingReverseTex = false;
      rt.precuedStart = false;
      rt.holdingEndTurnaround = false;
      rt.pendingForwardReveal = false;
      rt.forwardRevealReady = false;
      rt.revealToken += 1;
    }

    this.notify();
  }

  updateAllLoops(
    patch: Partial<
      Omit<VideoLoopItemConfig, 'id' | 'sourceId' | 'label' | 'startTime' | 'endTime'>
    >,
  ): void {
    if (this.runtimes.size === 0) return;
    let fitChanged = false;
    for (const rt of this.runtimes.values()) {
      if (patch.sweepBeats !== undefined) {
        rt.config.sweepBeats = Math.max(0.25, patch.sweepBeats);
      }
      if (patch.holdBeats !== undefined) {
        rt.config.holdBeats = Math.max(0.5, patch.holdBeats);
      }
      if (patch.playStyle !== undefined) {
        rt.config.playStyle = patch.playStyle;
      }
      if (patch.fitMode !== undefined) {
        rt.config.fitMode = patch.fitMode;
        if (this.activeItemId === rt.config.id) {
          fitChanged = true;
        }
      }
      if (patch.muted !== undefined) {
        rt.config.muted = patch.muted;
        if (rt.lastDir === 1) {
          rt.videoEl.muted = rt.config.muted;
        }
      }
      if (patch.forceMono !== undefined) {
        rt.config.forceMono = Boolean(patch.forceMono);
        videoMonoAudio.setForceMono(rt.videoEl, rt.config.forceMono);
      }
      if (patch.cubeSide !== undefined) {
        rt.config.cubeSide = normalizeCubeSide(patch.cubeSide);
      }
    }
    if (fitChanged) {
      this.updateQuadFit();
    }
    this.notify();
  }

  replaceSourceLoops(
    sourceId: string,
    segments: LoopAutoSplitSegment[],
  ): VideoLoopItemConfig[] {
    const source = this.sources.get(sourceId);
    if (!source || segments.length === 0) return [];

    // Remember the position of the first loop belonging to this source so sequence order is preserved.
    let insertAt = this.orderedIds.findIndex(
      (lid) => this.runtimes.get(lid)?.config.sourceId === sourceId,
    );
    if (insertAt < 0) insertAt = this.orderedIds.length;

    for (let i = this.orderedIds.length - 1; i >= 0; i--) {
      const lid = this.orderedIds[i];
      const rt = this.runtimes.get(lid);
      if (rt && rt.config.sourceId === sourceId) {
        this.destroyRuntime(rt);
        this.runtimes.delete(lid);
        this.orderedIds.splice(i, 1);
        if (this.activeItemId === lid) {
          this.activeItemId = null;
          this.activeIndex = -1;
          this.quadMesh.material = this.standbyMaterial;
        }
      }
    }

    const baseName = source.name.replace(/\.[^.]+$/, '');
    const created: VideoLoopItemConfig[] = [];
    const createdIds: string[] = [];
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      const cfg = this.addLoopInternal(
        source,
        {
          label: seg.label ?? `${baseName} · Loop ${i + 1}`,
          startTime: seg.startTime,
          endTime: seg.endTime,
          sweepBeats: seg.sweepBeats ?? 1,
          holdBeats: seg.holdBeats ?? 8,
          playStyle: seg.playStyle ?? 'boomerang',
          fitMode: 'cover',
          muted: true,
          cubeSide: 'all',
        },
        false,
      );
      created.push({ ...cfg });
      createdIds.push(cfg.id);
    }

    // Move newly appended IDs to the original insertion slot.
    if (insertAt < this.orderedIds.length - createdIds.length) {
      const tailStart = this.orderedIds.length - createdIds.length;
      const tail = this.orderedIds.splice(tailStart, createdIds.length);
      this.orderedIds.splice(Math.min(insertAt, this.orderedIds.length), 0, ...tail);
    }

    this.totalBeats = 0;
    this.syncActiveSelection(true);
    this.notify();
    return created;
  }

  duplicateLoop(loopId: string): VideoLoopItemConfig | null {
    const orig = this.runtimes.get(loopId);
    if (!orig) return null;
    const source = this.sources.get(orig.config.sourceId);
    if (!source) return null;
    const origIdx = this.orderedIds.indexOf(loopId);

    const created = this.addLoopInternal(
      source,
      {
        label: nextCopyLabel(orig.config.label),
        startTime: orig.config.startTime,
        endTime: orig.config.endTime,
        sweepBeats: orig.config.sweepBeats,
        holdBeats: orig.config.holdBeats,
        playStyle: orig.config.playStyle,
        fitMode: orig.config.fitMode,
        muted: orig.config.muted,
        forceMono: orig.config.forceMono,
        cubeSide: orig.config.cubeSide,
      },
      false,
    );

    const addedIdx = this.orderedIds.indexOf(created.id);
    if (addedIdx >= 0 && origIdx >= 0 && addedIdx !== origIdx + 1) {
      this.orderedIds.splice(addedIdx, 1);
      this.orderedIds.splice(origIdx + 1, 0, created.id);
    }

    this.syncActiveSelection(false);
    this.notify();
    return { ...created };
  }

  moveLoop(loopId: string, delta: -1 | 1): void {
    const idx = this.orderedIds.indexOf(loopId);
    if (idx === -1) return;
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= this.orderedIds.length) return;
    const tmp = this.orderedIds[idx];
    this.orderedIds[idx] = this.orderedIds[nextIdx];
    this.orderedIds[nextIdx] = tmp;
    this.syncActiveSelection(false);
    this.notify();
  }

  jumpToLoop(loopId: string): void {
    const idx = this.orderedIds.indexOf(loopId);
    if (idx === -1) return;
    let beatStart = 0;
    for (let i = 0; i < idx; i++) {
      const rt = this.runtimes.get(this.orderedIds[i]);
      if (rt) beatStart += rt.config.holdBeats;
    }
    this.totalBeats = beatStart;
    if (this.transportState === 'midi-playing') {
      this.clockTicks = Math.round(beatStart * 24);
      this.lastClockPulseMs = performance.now();
    }
    this.syncActiveSelection(true);
    this.notify();
  }

  removeLoop(loopId: string): void {
    const rt = this.runtimes.get(loopId);
    if (!rt) return;
    this.destroyRuntime(rt);
    this.runtimes.delete(loopId);
    const idx = this.orderedIds.indexOf(loopId);
    if (idx !== -1) this.orderedIds.splice(idx, 1);
    if (this.activeItemId === loopId) {
      this.activeItemId = null;
      this.activeIndex = -1;
      this.quadMesh.material = this.standbyMaterial;
    }
    this.syncActiveSelection(false);
    this.notify();
  }

  removeSource(sourceId: string): void {
    const source = this.sources.get(sourceId);
    if (!source) return;
    for (let i = this.orderedIds.length - 1; i >= 0; i--) {
      const lid = this.orderedIds[i];
      const rt = this.runtimes.get(lid);
      if (rt && rt.config.sourceId === sourceId) {
        this.destroyRuntime(rt);
        this.runtimes.delete(lid);
        this.orderedIds.splice(i, 1);
        if (this.activeItemId === lid) {
          this.activeItemId = null;
          this.activeIndex = -1;
          this.quadMesh.material = this.standbyMaterial;
        }
      }
    }
    URL.revokeObjectURL(source.url);
    this.sources.delete(sourceId);
    this.sourceBlobs.delete(sourceId);
    this.syncActiveSelection(false);
    this.notify();
  }

  private destroyRuntime(rt: LoopRuntime): void {
    rt.revealToken += 1;
    rt.pendingForwardReveal = false;
    rt.forwardRevealReady = false;
    if (this.videoMaterial.map === rt.texture || this.videoMaterial.map === rt.reverseTexture) {
      this.videoMaterial.map = null;
      this.videoMaterial.needsUpdate = true;
    }
    rt.reverseCache.dispose();
    rt.reverseTexture.dispose();
    rt.cubeVideoTexture?.dispose();
    rt.cubeVideoTexture = null;
    rt.cubeReverseTexture?.dispose();
    rt.cubeReverseTexture = null;
    videoMonoAudio.detach(rt.videoEl);
    rt.videoEl.pause();
    rt.videoEl.removeAttribute('src');
    rt.videoEl.load();
    rt.texture.dispose();
  }

  private clearInternal(): void {
    for (const rt of this.runtimes.values()) {
      this.destroyRuntime(rt);
    }
    this.runtimes.clear();
    this.orderedIds.length = 0;
    for (const source of this.sources.values()) {
      URL.revokeObjectURL(source.url);
    }
    this.sources.clear();
    this.sourceBlobs.clear();
    this.activeItemId = null;
    this.activeIndex = -1;
    this.lastLocalBeat = 0;
    this.quadMesh.material = this.standbyMaterial;
    this.updateQuadFit();
  }

  clearAll(): void {
    if (this.sources.size === 0 && this.runtimes.size === 0) return;
    this.clearInternal();
    this.notify();
  }

  exportState(): PersistedLoopState {
    const sources: PersistedLoopState['sources'] = [];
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
    const items: VideoLoopItemConfig[] = [];
    for (const lid of this.orderedIds) {
      const rt = this.runtimes.get(lid);
      if (rt) items.push({ ...rt.config });
    }
    return { sources, items };
  }

  restoreState(state: PersistedLoopState): void {
    this.clearInternal();

    let maxSrcSeq = this.nextSourceSeq - 1;
    let maxLoopSeq = this.nextLoopSeq - 1;

    for (const entry of state.sources) {
      const { meta, blob } = entry;
      const url = URL.createObjectURL(blob);
      const source: VideoLoopSource = {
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
      if (m) maxSrcSeq = Math.max(maxSrcSeq, Number(m[1]));
    }

    for (const item of state.items) {
      const source = this.sources.get(item.sourceId);
      if (!source) continue;
      const config: VideoLoopItemConfig = {
        ...item,
        startTime: Math.max(0, Number.isFinite(item.startTime) ? item.startTime : 0),
        endTime: Math.max(0, Number.isFinite(item.endTime) ? item.endTime : 0),
        sweepBeats: Math.max(0.25, item.sweepBeats ?? 1),
        holdBeats: Math.max(0.5, item.holdBeats ?? 8),
        playStyle: item.playStyle === 'forward' ? 'forward' : 'boomerang',
        fitMode: item.fitMode === 'contain' || item.fitMode === 'fill' ? item.fitMode : 'cover',
        muted: item.muted !== false,
        forceMono: Boolean(item.forceMono),
        cubeSide: normalizeCubeSide(item.cubeSide),
      };
      this.createLoopRuntime(source, config, config.endTime <= 0);
      const m = /(\d+)$/.exec(config.id);
      if (m) maxLoopSeq = Math.max(maxLoopSeq, Number(m[1]));
    }

    this.nextSourceSeq = maxSrcSeq + 1;
    this.nextLoopSeq = maxLoopSeq + 1;
    this.totalBeats = 0;
    this.syncActiveSelection(true);
    this.notify();
  }

  exportUndoState(): {
    snapshot: LoopUndoSnapshot;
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
    const items: VideoLoopItemConfig[] = [];
    for (const lid of this.orderedIds) {
      const rt = this.runtimes.get(lid);
      if (rt) items.push({ ...rt.config });
    }
    return {
      snapshot: { sources, items },
      blobs,
    };
  }

  applyUndoState(snapshot: LoopUndoSnapshot, blobArchive: Map<string, Blob>): void {
    let maxSrcSeq = this.nextSourceSeq - 1;
    let maxLoopSeq = this.nextLoopSeq - 1;
    const keepSourceIds = new Set(snapshot.sources.map((s) => s.id));
    const keepItemIds = new Set(snapshot.items.map((it) => it.id));
    const itemSourceById = new Map(snapshot.items.map((it) => [it.id, it.sourceId]));

    // Remove runtimes that no longer exist or changed sourceId
    for (const [id, rt] of Array.from(this.runtimes.entries())) {
      if (!keepItemIds.has(id) || itemSourceById.get(id) !== rt.config.sourceId) {
        this.destroyRuntime(rt);
        this.runtimes.delete(id);
        if (this.activeItemId === id) {
          this.activeItemId = null;
          this.activeIndex = -1;
          this.quadMesh.material = this.standbyMaterial;
        }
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

    // Reuse existing sources; recreate any missing source from blobArchive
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

    // Reconcile loop runtimes in exact snapshot order
    const nextOrder: string[] = [];
    for (const item of snapshot.items) {
      const source = this.sources.get(item.sourceId);
      if (!source) continue;
      const existingRt = this.runtimes.get(item.id);
      if (existingRt) {
        const prevStart = existingRt.config.startTime;
        const prevEnd = existingRt.config.endTime;
        const prevFit = existingRt.config.fitMode;
        const prevForceMono = existingRt.config.forceMono;
        existingRt.config = {
          ...item,
          startTime: Math.max(0, Number.isFinite(item.startTime) ? item.startTime : 0),
          endTime: Math.max(0, Number.isFinite(item.endTime) ? item.endTime : 0),
          sweepBeats: Math.max(0.25, item.sweepBeats ?? 1),
          holdBeats: Math.max(0.5, item.holdBeats ?? 8),
          playStyle: item.playStyle === 'forward' ? 'forward' : 'boomerang',
          fitMode: item.fitMode === 'contain' || item.fitMode === 'fill' ? item.fitMode : 'cover',
          muted: item.muted !== false,
          forceMono: Boolean(item.forceMono),
          cubeSide: normalizeCubeSide(item.cubeSide),
        };
        if (existingRt.config.forceMono !== prevForceMono) {
          videoMonoAudio.setForceMono(existingRt.videoEl, existingRt.config.forceMono);
        }
        if (existingRt.lastDir === 1) {
          existingRt.videoEl.muted = existingRt.config.muted;
        }
        if (this.activeItemId === item.id && existingRt.config.fitMode !== prevFit) {
          this.updateQuadFit();
        }
        if (existingRt.config.startTime !== prevStart || existingRt.config.endTime !== prevEnd) {
          existingRt.reverseCache.clear();
          existingRt.usingReverseTex = false;
          existingRt.precuedStart = false;
          existingRt.holdingEndTurnaround = false;
          existingRt.pendingForwardReveal = false;
          existingRt.forwardRevealReady = false;
          existingRt.revealToken += 1;
          if (this.activeItemId !== item.id && !existingRt.probing) {
            this.safeSeek(existingRt.videoEl, existingRt.config.startTime);
          }
        }
      } else {
        const config: VideoLoopItemConfig = {
          ...item,
          startTime: Math.max(0, Number.isFinite(item.startTime) ? item.startTime : 0),
          endTime: Math.max(0, Number.isFinite(item.endTime) ? item.endTime : 0),
          sweepBeats: Math.max(0.25, item.sweepBeats ?? 1),
          holdBeats: Math.max(0.5, item.holdBeats ?? 8),
          playStyle: item.playStyle === 'forward' ? 'forward' : 'boomerang',
          fitMode: item.fitMode === 'contain' || item.fitMode === 'fill' ? item.fitMode : 'cover',
          muted: item.muted !== false,
          forceMono: Boolean(item.forceMono),
          cubeSide: normalizeCubeSide(item.cubeSide),
        };
        this.createLoopRuntime(source, config, config.endTime <= 0);
      }
      nextOrder.push(item.id);
      const m = /(\d+)$/.exec(item.id);
      if (m) maxLoopSeq = Math.max(maxLoopSeq, Number(m[1]));
    }

    this.orderedIds.length = 0;
    this.orderedIds.push(...nextOrder);

    this.nextSourceSeq = maxSrcSeq + 1;
    this.nextLoopSeq = maxLoopSeq + 1;
    this.syncActiveSelection(false);
    this.notify();
  }

  // ---- Transport & Clock Sync ----

  setFallbackBpm(bpm: number): void {
    this.fallbackBpm = clamp(bpm, 40, 220);
  }

  restartFromStart(): void {
    this.totalBeats = 0;
    const now = performance.now();
    if (this.transportState === 'midi-playing') {
      this.clockTicks = 0;
      this.lastClockPulseMs = now;
    } else if (now - this.lastClockPulseMs > 1500) {
      this.transportState = 'preview';
    }
    this.syncActiveSelection(true);
    this.notify();
  }

  togglePreviewPlay(): void {
    if (this.transportState === 'midi-playing') {
      this.transportState = 'paused';
      this.pauseAllVideos();
    } else if (this.transportState === 'preview') {
      this.transportState = 'paused';
      this.pauseAllVideos();
    } else {
      this.transportState = 'preview';
    }
    this.notify();
  }

  private pauseAllVideos(): void {
    for (const rt of this.runtimes.values()) {
      if (!rt.videoEl.paused) {
        rt.videoEl.pause();
      }
    }
  }

  private getActiveBpm(now: number): number {
    if (this.transportState === 'midi-playing' && now - this.lastClockPulseMs < 1500) {
      return this.clockBpm;
    }
    return this.fallbackBpm;
  }

  private resolveSequencePosition(beats: number): {
    index: number;
    id: string;
    localBeat: number;
    holdBeats: number;
  } | null {
    if (this.orderedIds.length === 0) return null;
    let total = 0;
    for (const lid of this.orderedIds) {
      const rt = this.runtimes.get(lid);
      if (rt) total += Math.max(0.5, rt.config.holdBeats);
    }
    if (total <= 0) return null;
    const wrapped = ((beats % total) + total) % total;
    let acc = 0;
    for (let i = 0; i < this.orderedIds.length; i++) {
      const lid = this.orderedIds[i];
      const rt = this.runtimes.get(lid);
      if (!rt) continue;
      const hold = Math.max(0.5, rt.config.holdBeats);
      if (wrapped < acc + hold || i === this.orderedIds.length - 1) {
        return { index: i, id: lid, localBeat: Math.max(0, wrapped - acc), holdBeats: hold };
      }
      acc += hold;
    }
    return null;
  }

  private getEffectiveRange(rt: LoopRuntime): { start: number; end: number; span: number } {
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

  private armForwardReveal(rt: LoopRuntime, start: number, end: number): void {
    rt.pendingForwardReveal = true;
    rt.forwardRevealReady = false;
    rt.forwardRevealStartedMs = performance.now();
    const token = ++rt.revealToken;

    type VideoWithRvfc = HTMLVideoElement & {
      requestVideoFrameCallback?: (
        cb: (now: number, meta: { mediaTime: number }) => void,
      ) => number;
    };
    const rvfc = (rt.videoEl as VideoWithRvfc).requestVideoFrameCallback;
    if (typeof rvfc !== 'function') return;

    const checkFrame = (_now: number, meta: { mediaTime: number }): void => {
      if (token !== rt.revealToken || !rt.pendingForwardReveal || this.activeItemId !== rt.config.id) {
        return;
      }
      if (!rt.videoEl.seeking && meta.mediaTime >= start - 0.04 && meta.mediaTime <= end + 0.04) {
        rt.forwardRevealReady = true;
      } else if (performance.now() - rt.forwardRevealStartedMs < 240) {
        rvfc.call(rt.videoEl, checkFrame);
      }
    };
    rvfc.call(rt.videoEl, checkFrame);
  }

  private bindActiveMaterial(rt: LoopRuntime): void {
    const { start, end } = this.getEffectiveRange(rt);
    if (rt.videoEl.readyState >= rt.videoEl.HAVE_CURRENT_DATA && !rt.videoEl.seeking) {
      rt.usingReverseTex = false;
      rt.pendingForwardReveal = false;
      rt.forwardRevealReady = false;
      this.videoMaterial.map = rt.texture;
      this.videoMaterial.needsUpdate = true;
      rt.texture.needsUpdate = true;
      this.quadMesh.material = this.videoMaterial;
      this.updateQuadFit();
    } else if (rt.reverseCache.hasAnyFrame()) {
      rt.reverseCache.drawClosestFrame(start, rt.reverseCanvas, true);
      rt.reverseTexture.needsUpdate = true;
      rt.usingReverseTex = true;
      this.videoMaterial.map = rt.reverseTexture;
      this.videoMaterial.needsUpdate = true;
      this.quadMesh.material = this.videoMaterial;
      this.updateQuadFit();
      this.armForwardReveal(rt, start, end);
    } else if (this.quadMesh.material === this.videoMaterial && this.videoMaterial.map !== null) {
      // Keep the last valid video frame visible while incoming finishes seeking to avoid standby flash.
      this.updateQuadFit();
    } else {
      this.quadMesh.material = this.standbyMaterial;
    }
  }

  private syncActiveSelection(forceSeekStart: boolean): boolean {
    const pos = this.resolveSequencePosition(this.totalBeats);
    if (!pos) {
      const had = this.activeItemId !== null;
      this.activeItemId = null;
      this.activeIndex = -1;
      this.lastLocalBeat = 0;
      this.quadMesh.material = this.standbyMaterial;
      return had;
    }

    const prevId = this.activeItemId;
    const changed = prevId !== pos.id || this.activeIndex !== pos.index;

    if (prevId && prevId !== pos.id) {
      const outgoing = this.runtimes.get(prevId);
      if (outgoing) {
        outgoing.videoEl.pause();
        outgoing.usingReverseTex = false;
        outgoing.precuedStart = false;
        outgoing.holdingEndTurnaround = false;
        outgoing.pendingForwardReveal = false;
        outgoing.forwardRevealReady = false;
        outgoing.revealToken += 1;
        if (!outgoing.probing) {
          this.safeSeek(outgoing.videoEl, this.getEffectiveRange(outgoing).start);
        }
      }
    }

    this.activeItemId = pos.id;
    this.activeIndex = pos.index;
    this.lastLocalBeat = pos.localBeat;
    this.lastHoldBeats = pos.holdBeats;

    const incoming = this.runtimes.get(pos.id);
    if (incoming) {
      if (changed || forceSeekStart) {
        incoming.lastDir = 1;
        incoming.lastSeekMs = 0;
        incoming.usingReverseTex = false;
        incoming.precuedStart = false;
        incoming.holdingEndTurnaround = false;
        incoming.pendingForwardReveal = false;
        incoming.forwardRevealReady = false;
        incoming.revealToken += 1;
        if (!incoming.probing) {
          this.safeSeek(incoming.videoEl, this.getEffectiveRange(incoming).start);
        }
      }
      if (this.sceneActive) {
        this.bindActiveMaterial(incoming);
      }
    }
    return changed;
  }

  // ---- VisualizerScene Lifecycle ----

  onEnter(): void {
    this.sceneActive = true;
    this.syncActiveSelection(false);
    const activeRt = this.activeItemId ? this.runtimes.get(this.activeItemId) : undefined;
    if (activeRt) {
      this.bindActiveMaterial(activeRt);
    }
  }

  onExit(): void {
    this.sceneActive = false;
    this.pauseAllVideos();
  }

  onResize(width: number, height: number): void {
    this.viewWidth = Math.max(1, width);
    this.viewHeight = Math.max(1, height);
    this.updateQuadFit();
  }

  private updateQuadFit(): void {
    const viewAspect = this.viewWidth / this.viewHeight;
    this.camera.left = -viewAspect;
    this.camera.right = viewAspect;
    this.camera.top = 1;
    this.camera.bottom = -1;
    this.camera.updateProjectionMatrix();

    if (this.quadMesh.material === this.standbyMaterial || !this.activeItemId) {
      this.quadMesh.scale.set(viewAspect, 1, 1);
      return;
    }

    const rt = this.runtimes.get(this.activeItemId);
    if (!rt) {
      this.quadMesh.scale.set(viewAspect, 1, 1);
      return;
    }

    const source = this.sources.get(rt.config.sourceId);
    const vw = rt.videoEl.videoWidth || source?.width || 16;
    const vh = rt.videoEl.videoHeight || source?.height || 9;
    const videoAspect = vw / Math.max(1, vh);
    const fit = rt.config.fitMode;

    if (fit === 'fill') {
      this.quadMesh.scale.set(viewAspect, 1, 1);
    } else if (fit === 'contain') {
      if (viewAspect > videoAspect) {
        this.quadMesh.scale.set(videoAspect, 1, 1);
      } else {
        this.quadMesh.scale.set(viewAspect, viewAspect / videoAspect, 1);
      }
    } else {
      // cover
      if (viewAspect > videoAspect) {
        this.quadMesh.scale.set(viewAspect, viewAspect / videoAspect, 1);
      } else {
        this.quadMesh.scale.set(videoAspect, 1, 1);
      }
    }
  }

  onNote(event: MidiNoteEvent): void {
    if (event.type === 'noteon' && event.channel >= 1 && event.channel <= 8) {
      this.beatPulse = Math.max(this.beatPulse, 0.5 + event.velocity * 0.5);
    }
  }

  onClock(event: MidiClockEvent): void {
    const now = performance.now();
    if (event.type === 'start') {
      this.transportState = 'midi-playing';
      this.clockTicks = -1;
      this.lastTickMs = 0;
      this.lastClockPulseMs = now;
      this.totalBeats = 0;
      if (typeof event.bpm === 'number' && Number.isFinite(event.bpm) && event.bpm >= 40) {
        this.clockBpm = clamp(event.bpm, 40, 220);
        this.msPerTick = 60_000 / (this.clockBpm * 24);
      }
      this.syncActiveSelection(true);
      this.notify();
    } else if (event.type === 'continue') {
      this.transportState = 'midi-playing';
      this.lastClockPulseMs = now;
      this.notify();
    } else if (event.type === 'stop') {
      this.transportState = 'midi-stopped';
      this.clockTicks = -1;
      this.lastTickMs = 0;
      this.totalBeats = 0;
      this.pauseAllVideos();
      this.syncActiveSelection(true);
      this.notify();
    } else if (event.type === 'clock') {
      const wasPlaying = this.transportState === 'midi-playing';
      if (!wasPlaying) {
        this.transportState = 'midi-playing';
        this.clockTicks = -1;
        this.totalBeats = 0;
      }
      this.clockTicks += 1;
      if (typeof event.bpm === 'number' && Number.isFinite(event.bpm) && event.bpm >= 40) {
        this.clockBpm = clamp(event.bpm, 40, 220);
        this.msPerTick = 60_000 / (this.clockBpm * 24);
      } else if (this.lastTickMs > 0) {
        const dtMs = now - this.lastTickMs;
        if (dtMs >= 8 && dtMs <= 64) {
          const instBpm = clamp(60_000 / (dtMs * 24), 40, 220);
          this.clockBpm = this.clockTicks < 4 ? instBpm : this.clockBpm * 0.8 + instBpm * 0.2;
          this.msPerTick = 60_000 / (this.clockBpm * 24);
        }
      }
      this.lastTickMs = now;
      this.lastClockPulseMs = now;
      this.totalBeats = Math.max(0, this.clockTicks) / 24;
      if (!wasPlaying) {
        this.syncActiveSelection(true);
        this.notify();
      }
    }
  }

  onTape(tape: TapeSnapshot): void {
    this.tapeSpeed = tape.speed;
  }

  hasExplicitCubeSideItems(): boolean {
    for (const rt of this.runtimes.values()) {
      if (rt.config.cubeSide !== 'all') return true;
    }
    return false;
  }

  getActiveCubeSide(): VideoCubeSide | null {
    if (!this.activeItemId) return null;
    const rt = this.runtimes.get(this.activeItemId);
    return rt ? rt.config.cubeSide : null;
  }

  updateForCube(dt: number, elapsed: number): void {
    this.stepUpdate(dt, elapsed, true);
  }

  getCubeFaceLayers(includeAllSides: boolean): VideoOverlayLayer[] {
    if (!this.activeItemId) return [];
    const rt = this.runtimes.get(this.activeItemId);
    if (!rt) return [];
    if (!includeAllSides && rt.config.cubeSide === 'all') return [];

    const fitIndex = (mode: VideoLoopFitMode): number => {
      switch (mode) {
        case 'contain': return 1;
        case 'fill': return 2;
        default: return 0;
      }
    };

    if (rt.usingReverseTex && rt.reverseCanvas.width > 2 && rt.reverseCanvas.height > 2) {
      if (!rt.cubeReverseTexture) {
        rt.cubeReverseTexture = new THREE.CanvasTexture(rt.reverseCanvas);
        rt.cubeReverseTexture.colorSpace = THREE.NoColorSpace;
        rt.cubeReverseTexture.minFilter = THREE.LinearFilter;
        rt.cubeReverseTexture.magFilter = THREE.LinearFilter;
        rt.cubeReverseTexture.generateMipmaps = false;
      }
      rt.cubeReverseTexture.needsUpdate = true;
      return [
        {
          texture: rt.cubeReverseTexture,
          mediaWidth: rt.reverseCanvas.width,
          mediaHeight: rt.reverseCanvas.height,
          opacity: 1,
          blendMode: 0,
          fitMode: fitIndex(rt.config.fitMode),
          cubeSide: rt.config.cubeSide,
        },
      ];
    }

    if (
      rt.videoEl.readyState >= rt.videoEl.HAVE_CURRENT_DATA &&
      rt.videoEl.videoWidth > 0 &&
      rt.videoEl.videoHeight > 0
    ) {
      if (!rt.cubeVideoTexture) {
        rt.cubeVideoTexture = new THREE.VideoTexture(rt.videoEl);
        rt.cubeVideoTexture.colorSpace = THREE.NoColorSpace;
        rt.cubeVideoTexture.minFilter = THREE.LinearFilter;
        rt.cubeVideoTexture.magFilter = THREE.LinearFilter;
        rt.cubeVideoTexture.generateMipmaps = false;
      }
      rt.cubeVideoTexture.needsUpdate = true;
      return [
        {
          texture: rt.cubeVideoTexture,
          mediaWidth: rt.videoEl.videoWidth,
          mediaHeight: rt.videoEl.videoHeight,
          opacity: 1,
          blendMode: 0,
          fitMode: fitIndex(rt.config.fitMode),
          cubeSide: rt.config.cubeSide,
        },
      ];
    }

    if (rt.cubeVideoTexture && rt.videoEl.videoWidth > 0 && rt.videoEl.videoHeight > 0) {
      return [
        {
          texture: rt.cubeVideoTexture,
          mediaWidth: rt.videoEl.videoWidth,
          mediaHeight: rt.videoEl.videoHeight,
          opacity: 1,
          blendMode: 0,
          fitMode: fitIndex(rt.config.fitMode),
          cubeSide: rt.config.cubeSide,
        },
      ];
    }

    return [];
  }

  update(dt: number, elapsed: number): void {
    this.stepUpdate(dt, elapsed, false);
  }

  private stepUpdate(dt: number, elapsed: number, allowWhenInactive: boolean): void {
    this.beatPulse = Math.max(0, this.beatPulse - dt * 3.5);
    this.standbyMaterial.uniforms.uTime.value = elapsed;
    this.standbyMaterial.uniforms.uPulse.value = this.beatPulse;

    const now = performance.now();
    const bpm = this.getActiveBpm(now);
    const tapeStopped = Math.abs(this.tapeSpeed) < 0.03;
    const tapeAltered = Math.abs(this.tapeSpeed - 1.0) > 0.03;

    let clockDrivenBeats = this.totalBeats;
    if (this.transportState === 'midi-playing') {
      if (!tapeAltered && now - this.lastClockPulseMs < 1500) {
        const fracTick = clamp((now - this.lastClockPulseMs) / Math.max(4, this.msPerTick), 0, 1.0);
        clockDrivenBeats = (Math.max(0, this.clockTicks) + fracTick) / 24;
        this.totalBeats = clockDrivenBeats;
      } else if (!tapeStopped) {
        this.totalBeats += dt * (bpm / 60) * this.tapeSpeed;
      }
    } else if (this.transportState === 'preview' && !tapeStopped) {
      this.totalBeats += dt * (this.fallbackBpm / 60) * this.tapeSpeed;
    }

    const pos = this.resolveSequencePosition(this.totalBeats);
    if (!pos) {
      if (this.quadMesh.material !== this.standbyMaterial) {
        this.quadMesh.material = this.standbyMaterial;
        this.updateQuadFit();
      }
      return;
    }

    const selectionChanged = this.syncActiveSelection(false);
    if (selectionChanged) {
      this.notify();
    }

    if (!this.sceneActive && !allowWhenInactive) return;

    const rt = this.runtimes.get(pos.id);
    if (!rt) return;

    this.lastLocalBeat = pos.localBeat;
    this.lastHoldBeats = pos.holdBeats;

    const el = rt.videoEl;
    if (rt.probing) return;

    if (
      this.sceneActive &&
      this.quadMesh.material !== this.videoMaterial &&
      el.readyState >= el.HAVE_CURRENT_DATA
    ) {
      this.bindActiveMaterial(rt);
    }

    if (this.transportState === 'paused' || this.transportState === 'midi-stopped' || tapeStopped) {
      if (!el.paused) el.pause();
      return;
    }

    const { start, end, span } = this.getEffectiveRange(rt);
    const sweepBeats = Math.max(0.25, rt.config.sweepBeats);
    const phase = pos.localBeat / sweepBeats;
    const halfIdx = Math.floor(phase);
    const frac = phase - halfIdx;

    const isBoomerang = rt.config.playStyle === 'boomerang';
    const baseDir: 1 | -1 = isBoomerang && halfIdx % 2 === 1 ? -1 : 1;
    const effectiveDir: 1 | -1 = (this.tapeSpeed < 0 ? -baseDir : baseDir) as 1 | -1;
    const targetNorm = isBoomerang ? (halfIdx % 2 === 0 ? frac : 1 - frac) : frac;
    const targetTime = start + targetNorm * span;
    this.lastEffectiveDir = effectiveDir;

    const dirFlipped = effectiveDir !== rt.lastDir;
    rt.lastDir = effectiveDir;

    const beatSec = 60 / Math.max(40, bpm);
    const effectiveRate = clamp((span / (sweepBeats * beatSec)) * Math.abs(this.tapeSpeed), 0.12, 6.0);

    const bindTex = (tex: THREE.Texture, isReverse: boolean): void => {
      rt.usingReverseTex = isReverse;
      if (this.sceneActive) {
        if (this.videoMaterial.map !== tex) {
          this.videoMaterial.map = tex;
          this.videoMaterial.needsUpdate = true;
        }
        if (this.quadMesh.material !== this.videoMaterial) {
          this.quadMesh.material = this.videoMaterial;
          this.updateQuadFit();
        }
      }
    };

    if (effectiveDir === 1) {
      if (!dirFlipped && rt.holdingEndTurnaround) {
        bindTex(rt.reverseTexture, true);
        return;
      }
      if (dirFlipped) {
        rt.holdingEndTurnaround = false;
      }
      const wasPrecued = rt.precuedStart;
      rt.precuedStart = false;

      if (dirFlipped && rt.usingReverseTex && rt.reverseCache.hasAnyFrame()) {
        this.armForwardReveal(rt, start, end);
      }

      if (rt.pendingForwardReveal) {
        const redrew = rt.reverseCache.drawClosestFrame(targetTime, rt.reverseCanvas);
        if (redrew) rt.reverseTexture.needsUpdate = true;
        bindTex(rt.reverseTexture, true);

        const waitedMs = now - rt.forwardRevealStartedMs;
        const readyFallback =
          waitedMs >= 45 &&
          !el.seeking &&
          el.readyState >= el.HAVE_FUTURE_DATA &&
          Math.abs(el.currentTime - targetTime) < 0.25;
        const safetyTimeout =
          waitedMs >= 240 && !el.seeking && el.readyState >= el.HAVE_CURRENT_DATA;
        if (rt.forwardRevealReady || readyFallback || safetyTimeout) {
          rt.pendingForwardReveal = false;
          rt.forwardRevealReady = false;
          rt.texture.needsUpdate = true;
          bindTex(rt.texture, false);
        }
      } else if (rt.usingReverseTex || (this.sceneActive && this.videoMaterial.map !== rt.texture)) {
        rt.texture.needsUpdate = true;
        bindTex(rt.texture, false);
      }

      el.muted = rt.config.muted;
      if (rt.pendingForwardReveal) {
        if (Math.abs(el.playbackRate - effectiveRate) > 0.025) {
          el.playbackRate = effectiveRate;
        }
        if (!el.seeking && (!wasPrecued || Math.abs(el.currentTime - start) > 0.18)) {
          this.safeSeek(el, start);
          rt.lastSeekMs = now;
        }
      } else {
        const drift = targetTime - el.currentTime;
        if (Math.abs(drift) < 0.35) {
          const nudgedRate = clamp(
            effectiveRate * (1 + clamp(drift * 1.25, -0.35, 0.35)),
            0.12,
            6.0,
          );
          if (Math.abs(el.playbackRate - nudgedRate) > 0.02) {
            el.playbackRate = nudgedRate;
          }
        } else if (!el.seeking && now - rt.lastSeekMs > 250) {
          this.safeSeek(el, targetTime);
          rt.lastSeekMs = now;
          if (Math.abs(el.playbackRate - effectiveRate) > 0.025) {
            el.playbackRate = effectiveRate;
          }
        }
      }

      if (el.paused && !el.seeking) {
        if (!rt.config.muted && rt.config.forceMono) {
          videoMonoAudio.resume();
        }
        void el.play().catch(() => {});
      }

      if (!rt.pendingForwardReveal && isBoomerang) {
        rt.reverseCache.invalidateIfRangeChanged(start, end);
        rt.reverseCache.captureIfNeeded(el, start, end);

        // Guard against end overshoot into black separator gaps by handing off to reverse canvas slightly early.
        const leadMargin = Math.min(span * 0.12, Math.max(0.03, effectiveRate * 0.03));
        if (!el.seeking && (el.currentTime >= end - leadMargin || el.ended)) {
          const turnTime = Math.min(end, Math.max(start, el.currentTime));
          if (!el.ended && el.currentTime <= end + 0.005) {
            rt.reverseCache.captureIfNeeded(el, start, end);
          }
          const drew = rt.reverseCache.hasAnyFrame()
            ? rt.reverseCache.drawClosestFrame(turnTime, rt.reverseCanvas, true)
            : rt.reverseCache.snapshotVideoToCanvas(el, rt.reverseCanvas);
          if (drew) {
            rt.reverseTexture.needsUpdate = true;
            bindTex(rt.reverseTexture, true);
            rt.holdingEndTurnaround = true;
            el.pause();
            el.muted = true;
            this.safeSeek(el, start);
            rt.precuedStart = true;
          }
        }
      }
    } else {
      if (!el.paused) el.pause();
      el.muted = true;
      rt.holdingEndTurnaround = false;
      rt.pendingForwardReveal = false;
      rt.forwardRevealReady = false;
      rt.revealToken += 1;

      if (rt.reverseCache.hasAnyFrame()) {
        if (dirFlipped && !el.ended && el.currentTime <= end + 0.005) {
          rt.reverseCache.captureIfNeeded(el, start, end);
        }
        const redrew = rt.reverseCache.drawClosestFrame(
          targetTime,
          rt.reverseCanvas,
          !rt.usingReverseTex,
        );
        if (redrew || !rt.usingReverseTex) {
          rt.reverseTexture.needsUpdate = true;
        }
        bindTex(rt.reverseTexture, true);
        if (!rt.precuedStart) {
          this.safeSeek(el, start);
          rt.precuedStart = true;
        }
      } else {
        const snapOk = dirFlipped
          ? rt.reverseCache.snapshotVideoToCanvas(el, rt.reverseCanvas)
          : false;
        if (snapOk) {
          rt.reverseTexture.needsUpdate = true;
          bindTex(rt.reverseTexture, true);
        } else {
          bindTex(rt.texture, false);
        }
        if (!el.seeking && (dirFlipped || now - rt.lastSeekMs >= 45)) {
          this.safeSeek(el, targetTime);
          rt.lastSeekMs = now;
        }
      }
    }
  }

  getSnapshot(): VideoLoopSnapshot {
    const sources = Array.from(this.sources.values()).map((s) => ({ ...s }));
    const items: VideoLoopItemConfig[] = [];
    for (const lid of this.orderedIds) {
      const rt = this.runtimes.get(lid);
      if (rt) items.push({ ...rt.config });
    }
    return {
      sources,
      items,
      activeItemId: this.activeItemId,
      activeIndex: this.activeIndex,
      transportState: this.transportState,
      currentBpm: Math.round(this.getActiveBpm(performance.now())),
    };
  }

  getTransportInfo(): VideoLoopTransportInfo {
    return {
      activeIndex: this.activeIndex,
      totalItems: this.orderedIds.length,
      localBeat: this.lastLocalBeat,
      holdBeats: this.lastHoldBeats,
      direction: this.lastEffectiveDir,
      transportState: this.transportState,
      currentBpm: Math.round(this.getActiveBpm(performance.now())),
    };
  }

  onChange(listener: (snap: VideoLoopSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    const snap = this.getSnapshot();
    for (const l of this.listeners) l(snap);
  }

  dispose(): void {
    this.clearInternal();
    this.quadMesh.geometry.dispose();
    this.standbyMaterial.dispose();
    this.videoMaterial.dispose();
    this.listeners.clear();
  }
}
