import './style.css';
import * as THREE from 'three';
import { FxState } from './fx/FxState';
import { PostProcessPipeline } from './fx/PostProcessPipeline';
import { DemoSequencer } from './midi/DemoSequencer';
import { OpzMidiBus } from './midi/OpzMidiBus';
import {
  MOTION_CHANNEL,
  OPZ_PUNCH_IN_MAP,
  OPZ_TRACK_MAP,
  PUNCH_IN_CHANNEL,
} from './midi/opzMapping';
import { TapeState } from './midi/TapeState';
import { BardoCrossingScene } from './scenes/BardoCrossingScene';
import { CatnipBrigadeScene } from './scenes/CatnipBrigadeScene';
import { CubeScene } from './scenes/CubeScene';
import { KiraPolygraphScene } from './scenes/KiraPolygraphScene';
import { MarioScene } from './scenes/MarioScene';
import { Stage3DScene } from './scenes/Stage3DScene';
import { TombolaVaultScene } from './scenes/TombolaVaultScene';
import { VideoLoopScene } from './scenes/VideoLoopScene';
import type { VisualizerModeId, VisualizerScene, XrSessionMode } from './scenes/VisualizerScene';
import { WebcamScene } from './scenes/WebcamScene';
import { HudController, type ModeMeta } from './ui/HudController';
import { VideoTriggersPanel } from './ui/VideoTriggersPanel';
import { VideoTriggerEngine } from './video/VideoTriggerEngine';
import { XrStageRig } from './xr/XrStageRig';
import type { VideoOverlayLayer } from './fx/PostProcessPipeline';

const TRACK_KEY_MAP = new Map<string, number>([
  ...OPZ_TRACK_MAP.map((t): [string, number] => [t.keyHint.toLowerCase(), t.channel]),
  ['o', MOTION_CHANNEL],
]);

const PUNCH_IN_KEY_TO_INDEX = new Map<string, number>([
  ['a', 0],
  ['s', 1],
  ['d', 2],
  ['f', 3],
  ['g', 4],
  ['h', 5],
  ['j', 6],
  ['k', 7],
  ['l', 8],
  [';', 9],
  ["'", 10],
  ['enter', 11],
]);

function bootstrap(): void {
  const stageFrame = document.getElementById('stage-frame') as HTMLElement;
  const canvas = document.getElementById('stage-canvas') as HTMLCanvasElement;
  const videoOverlayRoot = document.getElementById('video-overlay-root') as HTMLElement;
  const hudRoot = document.getElementById('hud-root') as HTMLElement;

  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: false,
    alpha: true,
    powerPreference: 'high-performance',
  });
  renderer.setClearColor(0x000000, 1);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.xr.enabled = true;

  const midiBus = new OpzMidiBus();
  const fxState = new FxState(midiBus);
  const tapeState = new TapeState(midiBus);
  const demoSequencer = new DemoSequencer(midiBus);

  const marioScene = new MarioScene();
  const webcamScene = new WebcamScene();
  const stage3DScene = new Stage3DScene();
  const kiraPolygraphScene = new KiraPolygraphScene();
  const catnipBrigadeScene = new CatnipBrigadeScene();
  const tombolaVaultScene = new TombolaVaultScene();
  const bardoCrossingScene = new BardoCrossingScene();
  const videoLoopScene = new VideoLoopScene();
  const cubeScene = new CubeScene();
  cubeScene.attachCanvas(canvas);

  const scenes: Record<VisualizerModeId, VisualizerScene> = {
    mario: marioScene,
    webcam: webcamScene,
    stage3d: stage3DScene,
    kirapolygraph: kiraPolygraphScene,
    catnipbrigade: catnipBrigadeScene,
    tombolavault: tombolaVaultScene,
    bardocrossing: bardoCrossingScene,
    videoloops: videoLoopScene,
    cube: cubeScene,
  };

  const modes: ModeMeta[] = [
    {
      id: 'mario',
      key: '1',
      label: 'Mario & Friends',
      title: marioScene.name,
      description: marioScene.description,
    },
    {
      id: 'catnipbrigade',
      key: '2',
      label: 'Mow Meow',
      title: catnipBrigadeScene.name,
      description: catnipBrigadeScene.description,
    },
    {
      id: 'bardocrossing',
      key: '3',
      label: 'Tunnel',
      title: bardoCrossingScene.name,
      description: bardoCrossingScene.description,
    },
    {
      id: 'kirapolygraph',
      key: '4',
      label: 'Kirapoly',
      title: kiraPolygraphScene.name,
      description: kiraPolygraphScene.description,
    },
    {
      id: 'tombolavault',
      key: '5',
      label: 'Tombola',
      title: tombolaVaultScene.name,
      description: tombolaVaultScene.description,
    },
    {
      id: 'stage3d',
      key: '6',
      label: 'Lines',
      title: stage3DScene.name,
      description: stage3DScene.description,
    },
    {
      id: 'webcam',
      key: '7',
      label: 'Webcam',
      title: webcamScene.name,
      description: webcamScene.description,
    },
    {
      id: 'videoloops',
      key: '8',
      label: 'Video Loops',
      title: videoLoopScene.name,
      description: videoLoopScene.description,
    },
    {
      id: 'cube',
      key: '9',
      label: 'Cube',
      title: cubeScene.name,
      description: cubeScene.description,
    },
  ];
  const modeByKey = new Map<string, VisualizerModeId>(modes.map((m) => [m.key, m.id]));

  let activeScene: VisualizerScene = marioScene;
  let cubeBaseModeId: VisualizerModeId = 'mario';
  let lastNonLoopBaseModeId: VisualizerModeId = 'mario';
  let renderWidth = 1280;
  let renderHeight = 720;

  const pipeline = new PostProcessPipeline(renderer, renderWidth, renderHeight);
  const xrRig = new XrStageRig(renderer);
  const xrFallbackCamera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 50);
  const videoEngine = new VideoTriggerEngine(videoOverlayRoot);

  const hud = new HudController(
    hudRoot,
    midiBus,
    fxState,
    tapeState,
    demoSequencer,
    webcamScene,
    xrRig,
    modes,
    {
      onSelectMode: (modeId) => switchMode(modeId),
      onToggleFullscreen: () => toggleFullscreen(),
      onToggleFullscreen169: () => toggleFullscreen169(),
      onToggleVideoPanel: () => videoPanel.toggle(),
      onStopVideos: () => videoEngine.stopAll(),
      onOpenLoopsPanel: () => videoPanel.openTab('loops'),
      onRestartLoops: () => videoLoopScene.restartFromStart(),
      onCubeBaseChange: (baseId) => setCubeBaseMode(baseId),
      onCubeStopSpin: () => cubeScene.stopSpin(),
      onCubeResetSpin: () => cubeScene.resetSpin(),
      onBpmChange: (bpm) => {
        kiraPolygraphScene.setFallbackBpm(bpm);
        catnipBrigadeScene.setFallbackBpm(bpm);
        videoEngine.setFallbackBpm(bpm);
        videoLoopScene.setFallbackBpm(bpm);
      },
    },
  );
  const videoPanel = new VideoTriggersPanel(
    hudRoot,
    videoEngine,
    videoLoopScene,
    () => activeScene.id,
  );
  const syncVideoHud = (): void => {
    const snap = videoEngine.getSnapshot();
    hud.setVideoPanelState(videoPanel.isOpen(), snap.slices.length, snap.activeSliceIds.length);
  };
  videoEngine.onChange(() => syncVideoHud());
  videoPanel.onOpenChange(() => syncVideoHud());
  void videoPanel.initPersistence();

  kiraPolygraphScene.setFallbackBpm(demoSequencer.getBpm());
  catnipBrigadeScene.setFallbackBpm(demoSequencer.getBpm());
  videoEngine.setFallbackBpm(demoSequencer.getBpm());
  videoLoopScene.setFallbackBpm(demoSequencer.getBpm());

  function syncSceneXrMode(): void {
    const status = xrRig.getStatus();
    const useNative =
      status.activeMode !== 'none' &&
      Boolean(activeScene.supportsNativeXr) &&
      !status.preferCinemaScreen;
    const effectiveMode: XrSessionMode = useNative ? status.activeMode : 'none';
    activeScene.setXrMode?.(effectiveMode);
  }

  const QUALITY_SCALES = [1.0, 0.82, 0.68, 0.56, 0.45, 0.35] as const;
  let qualityIndex = 0;
  let minAllowedQualityIndex = 0;
  let fullscreen169Mode = false;
  let perfFrames = 0;
  let perfAccumMs = 0;
  let perfCooldownUntil = performance.now() + 900;
  let upStreak = 0;

  function getStageCssSize(): { w: number; h: number } {
    const winW = window.innerWidth;
    const winH = window.innerHeight;
    if (fullscreen169Mode && document.fullscreenElement) {
      const targetAspect = 16 / 9;
      if (winW / Math.max(1, winH) > targetAspect) {
        return { w: Math.round(winH * targetAspect), h: winH };
      }
      return { w: winW, h: Math.round(winW / targetAspect) };
    }
    return { w: winW, h: winH };
  }

  function applyRenderScale(): void {
    if (renderer.xr.isPresenting) return;
    const { w, h } = getStageCssSize();
    if (fullscreen169Mode && document.fullscreenElement) {
      stageFrame.style.width = `${w}px`;
      stageFrame.style.height = `${h}px`;
    } else {
      stageFrame.style.width = '100vw';
      stageFrame.style.height = '100vh';
    }
    const baseDpr = Math.min(2, window.devicePixelRatio || 1);
    const scale = QUALITY_SCALES[qualityIndex];
    const effectiveDpr = baseDpr * scale;
    renderer.setPixelRatio(effectiveDpr);
    renderer.setSize(w, h, false);
    renderWidth = Math.max(320, Math.floor(w * effectiveDpr));
    renderHeight = Math.max(180, Math.floor(h * effectiveDpr));
    canvas.dataset.qualityScale = scale.toFixed(2);
    pipeline.resize(renderWidth, renderHeight);
    activeScene.setQualityScale?.(scale);
    activeScene.onResize(w, h);
    if (activeScene.id === 'cube') {
      scenes[cubeBaseModeId].onResize(cubeScene.baseTarget.width, cubeScene.baseTarget.height);
      if (cubeBaseModeId === 'videoloops' && lastNonLoopBaseModeId !== 'videoloops') {
        scenes[lastNonLoopBaseModeId].onResize(
          cubeScene.baseTarget.width,
          cubeScene.baseTarget.height,
        );
      }
    }
  }

  function setCubeBaseMode(nextBase: VisualizerModeId): void {
    if (nextBase === 'cube') return;
    if (nextBase !== 'videoloops') {
      lastNonLoopBaseModeId = nextBase;
    }
    if (activeScene.id === 'cube' && cubeBaseModeId !== nextBase) {
      scenes[cubeBaseModeId].onExit?.();
      cubeBaseModeId = nextBase;
      const bgScene = scenes[cubeBaseModeId];
      bgScene.setQualityScale?.(QUALITY_SCALES[qualityIndex]);
      bgScene.onResize(cubeScene.baseTarget.width, cubeScene.baseTarget.height);
      bgScene.onEnter?.();
      bgScene.onMuteChange?.(fxState.getMuteSnapshot());
    } else {
      cubeBaseModeId = nextBase;
    }
    hud.setCubeBaseMode(cubeBaseModeId);
  }

  function switchMode(modeId: VisualizerModeId): void {
    if (activeScene.id === modeId) return;
    const prevId = activeScene.id;
    const { w, h } = getStageCssSize();

    if (modeId === 'cube') {
      if (prevId !== 'cube') {
        cubeBaseModeId = prevId;
        if (prevId !== 'videoloops') {
          lastNonLoopBaseModeId = prevId;
        }
      }
      activeScene = cubeScene;
      activeScene.setQualityScale?.(QUALITY_SCALES[qualityIndex]);
      cubeScene.onResize(w, h);
      scenes[cubeBaseModeId].onResize(cubeScene.baseTarget.width, cubeScene.baseTarget.height);
      if (cubeBaseModeId === 'videoloops' && lastNonLoopBaseModeId !== 'videoloops') {
        scenes[lastNonLoopBaseModeId].onResize(
          cubeScene.baseTarget.width,
          cubeScene.baseTarget.height,
        );
      }
      cubeScene.onEnter?.();
      activeScene.onMuteChange?.(fxState.getMuteSnapshot());
      hud.setCubeBaseMode(cubeBaseModeId);
      syncSceneXrMode();
    } else if (prevId === 'cube') {
      cubeScene.setXrMode?.('none');
      cubeScene.onExit?.();
      if (modeId !== cubeBaseModeId) {
        scenes[cubeBaseModeId].onExit?.();
      }
      activeScene = scenes[modeId];
      activeScene.setQualityScale?.(QUALITY_SCALES[qualityIndex]);
      activeScene.onResize(w, h);
      activeScene.onEnter?.();
      activeScene.onMuteChange?.(fxState.getMuteSnapshot());
      syncSceneXrMode();
    } else {
      activeScene.setXrMode?.('none');
      activeScene.onExit?.();
      activeScene = scenes[modeId];
      activeScene.setQualityScale?.(QUALITY_SCALES[qualityIndex]);
      activeScene.onResize(w, h);
      activeScene.onEnter?.();
      activeScene.onMuteChange?.(fxState.getMuteSnapshot());
      syncSceneXrMode();
    }

    canvas.dataset.cubeMode = modeId === 'cube' ? '1' : '0';
    hud.setActiveMode(modeId, true);
    perfFrames = 0;
    perfAccumMs = 0;
    perfCooldownUntil = performance.now() + 900;
  }

  function stepMode(delta: number): void {
    const idx = modes.findIndex((m) => m.id === activeScene.id);
    const nextIdx = (idx + delta + modes.length) % modes.length;
    switchMode(modes[nextIdx].id);
  }

  function toggleFullscreen(): void {
    if (!document.fullscreenElement) {
      fullscreen169Mode = false;
      void document.documentElement.requestFullscreen().catch(() => {});
    } else if (fullscreen169Mode) {
      fullscreen169Mode = false;
      handleResize();
    } else {
      void document.exitFullscreen().catch(() => {});
    }
  }

  function toggleFullscreen169(): void {
    if (!document.fullscreenElement) {
      fullscreen169Mode = true;
      void document.documentElement.requestFullscreen().catch(() => {});
    } else if (!fullscreen169Mode) {
      fullscreen169Mode = true;
      handleResize();
    } else {
      fullscreen169Mode = false;
      void document.exitFullscreen().catch(() => {});
    }
  }

  function handleResize(): void {
    minAllowedQualityIndex = 0;
    qualityIndex = 0;
    upStreak = 0;
    applyRenderScale();
    perfFrames = 0;
    perfAccumMs = 0;
    perfCooldownUntil = performance.now() + 800;
  }

  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement) {
      fullscreen169Mode = false;
    }
    handleResize();
  });

  window.addEventListener('resize', handleResize);
  document.addEventListener('visibilitychange', () => {
    perfFrames = 0;
    perfAccumMs = 0;
    perfCooldownUntil = performance.now() + 1000;
  });
  handleResize();
  canvas.dataset.cubeMode = '0';
  activeScene.onEnter?.();
  hud.setActiveMode('mario', false);

  xrRig.onChange(() => syncSceneXrMode());
  xrRig.onAction((action) => {
    if (action === 'next-mode') stepMode(1);
    else if (action === 'prev-mode') stepMode(-1);
    else if (action === 'toggle-screen') xrRig.togglePreferCinemaScreen();
    else if (action === 'reset-tape') tapeState.reset();
    else if (action === 'toggle-demo') demoSequencer.toggle();
  });
  void xrRig.checkSupport();

  // Forward OP-Z MIDI notes, CCs, mutes & clock transport to scenes, XR stage, and Video Triggers
  midiBus.onNote((ev) => {
    if (
      videoEngine.isMidiLearning() &&
      ev.type === 'noteon' &&
      (ev.source === 'hardware' || ev.source === 'virtual')
    ) {
      videoEngine.onNote(ev);
      return;
    }
    if (ev.type === 'noteon' && fxState.isChannelMuted(ev.channel)) return;
    activeScene.onNote(ev);
    if (activeScene.id === 'cube') {
      scenes[cubeBaseModeId].onNote(ev);
      if (cubeBaseModeId === 'videoloops' && lastNonLoopBaseModeId !== 'videoloops') {
        scenes[lastNonLoopBaseModeId].onNote(ev);
      }
    }
    xrRig.onNote(ev);
    videoEngine.onNote(ev);
  });
  fxState.onChange(() => {
    const mutes = fxState.getMuteSnapshot();
    for (const scene of Object.values(scenes)) {
      scene.onMuteChange?.(mutes);
    }
    xrRig.onMuteChange(mutes);
    videoEngine.onMuteChange(mutes);
  });
  midiBus.onCC((ev) => {
    activeScene.onCC?.(ev);
    if (activeScene.id === 'cube') {
      scenes[cubeBaseModeId].onCC?.(ev);
      if (cubeBaseModeId === 'videoloops' && lastNonLoopBaseModeId !== 'videoloops') {
        scenes[lastNonLoopBaseModeId].onCC?.(ev);
      }
    }
  });
  midiBus.onClock((ev) => {
    for (const scene of Object.values(scenes)) {
      scene.onClock?.(ev);
    }
    videoEngine.onClock(ev);
  });

  // Keyboard shortcuts
  const heldKeyNotes = new Map<string, { channel: number; note: number }>();

  window.addEventListener('keydown', (e) => {
    const targetEl = e.target as HTMLElement | null;
    const tag = targetEl?.tagName;
    const isTextEntry =
      tag === 'TEXTAREA' || (tag === 'INPUT' && (targetEl as HTMLInputElement).type !== 'range');
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();

    if (!isTextEntry) {
      if (mod && key === 'z' && !e.shiftKey) {
        e.preventDefault();
        videoPanel.undo();
        return;
      }
      if ((mod && key === 'y') || (mod && key === 'z' && e.shiftKey)) {
        e.preventDefault();
        videoPanel.redo();
        return;
      }
      if (!mod && !e.altKey && videoPanel.isOpen()) {
        if (key === 'z') {
          e.preventDefault();
          videoPanel.undo();
          return;
        }
        if (key === 'y') {
          e.preventDefault();
          videoPanel.redo();
          return;
        }
      }
    }

    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if (mod || e.altKey) return;

    if (e.key === 'Tab') {
      e.preventDefault();
      hud.toggleCollapsed();
      return;
    }

    if (e.code === 'Space') {
      e.preventDefault();
      demoSequencer.toggle();
      return;
    }

    if (e.key === 'Escape') {
      fxState.resetAll();
      tapeState.reset();
      videoEngine.stopAll();
      midiBus.releaseAllVirtualNotes();
      heldKeyNotes.clear();
      return;
    }

    if (e.repeat) return;

    if (key === 'v') {
      videoPanel.toggle();
      return;
    }

    const modeId = modeByKey.get(key);
    if (modeId) {
      switchMode(modeId);
      return;
    }
    if (key === 'b') {
      hud.toggleBank();
      return;
    }

    const trackCh = TRACK_KEY_MAP.get(key);
    if (trackCh !== undefined) {
      heldKeyNotes.set(key, { channel: trackCh, note: 60 });
      midiBus.triggerNoteOn(trackCh, 60, 1, 'virtual');
      return;
    }

    const fxIdx = PUNCH_IN_KEY_TO_INDEX.get(key);
    if (fxIdx !== undefined) {
      e.preventDefault();
      const bank = hud.getActiveBank();
      const note = (bank === 'drum' ? 101 : 113) + fxIdx;
      if (OPZ_PUNCH_IN_MAP.some((m) => m.note === note)) {
        heldKeyNotes.set(key, { channel: PUNCH_IN_CHANNEL, note });
        midiBus.triggerNoteOn(PUNCH_IN_CHANNEL, note, 1, 'virtual');
      }
    }
  });

  window.addEventListener('keyup', (e) => {
    const key = e.key.toLowerCase();
    const active = heldKeyNotes.get(key);
    if (active) {
      heldKeyNotes.delete(key);
      midiBus.triggerNoteOff(active.channel, active.note, 'virtual');
    }
  });

  window.addEventListener('blur', () => {
    heldKeyNotes.clear();
    midiBus.releaseAllVirtualNotes('virtual');
  });

  // Initialize Web MIDI API
  void midiBus.init();

  // Render loop (compatible with WebXR VR + AR passthrough)
  let lastTime = performance.now();

  renderer.setAnimationLoop(() => {
    const now = performance.now();
    const frameMs = Math.max(0, now - lastTime);
    const rawDt = Math.min(0.1, frameMs / 1000);
    lastTime = now;

    if (!renderer.xr.isPresenting && !document.hidden && now >= perfCooldownUntil && frameMs < 2500) {
      perfFrames += 1;
      perfAccumMs += frameMs;
      if (perfAccumMs >= 750 && perfFrames >= 2) {
        const fps = (perfFrames * 1000) / perfAccumMs;
        canvas.dataset.fps = String(Math.round(fps));
        perfFrames = 0;
        perfAccumMs = 0;

        if (fps < 42 && qualityIndex < QUALITY_SCALES.length - 1) {
          const prevIndex = qualityIndex;
          if (fps < 15) {
            qualityIndex = QUALITY_SCALES.length - 1;
            minAllowedQualityIndex = qualityIndex;
          } else {
            const drop = fps < 28 ? 2 : 1;
            qualityIndex = Math.min(QUALITY_SCALES.length - 1, qualityIndex + drop);
            minAllowedQualityIndex = Math.max(minAllowedQualityIndex, prevIndex + 1);
          }
          upStreak = 0;
          perfCooldownUntil = now + 1200;
          applyRenderScale();
        } else if (fps >= 58 && qualityIndex > minAllowedQualityIndex) {
          upStreak += 1;
          if (upStreak >= 8) {
            qualityIndex -= 1;
            upStreak = 0;
            perfCooldownUntil = now + 1500;
            applyRenderScale();
          }
        } else {
          upStreak = 0;
        }
      }
    }

    demoSequencer.update(rawDt);
    fxState.update(rawDt);
    const { sceneDt, tapeElapsed, snapshot } = tapeState.update(rawDt);

    videoEngine.onTape(snapshot);
    videoEngine.update(rawDt);

    const isCubeMode = activeScene.id === 'cube';
    if (isCubeMode) {
      let bgScene: VisualizerScene = scenes[cubeBaseModeId];
      let loopFaceLayers: VideoOverlayLayer[] = [];

      if (cubeBaseModeId === 'videoloops') {
        videoLoopScene.onTape(snapshot);
        videoLoopScene.updateForCube(rawDt, tapeElapsed);
        const activeLoopSide = videoLoopScene.getActiveCubeSide();
        if (activeLoopSide && activeLoopSide !== 'all' && lastNonLoopBaseModeId !== 'videoloops') {
          bgScene = scenes[lastNonLoopBaseModeId];
          bgScene.onTape?.(snapshot);
          bgScene.update(sceneDt, tapeElapsed);
          loopFaceLayers = videoLoopScene.getCubeFaceLayers(false);
        } else {
          bgScene = videoLoopScene;
        }
      } else {
        bgScene.onTape?.(snapshot);
        bgScene.update(sceneDt, tapeElapsed);
        if (videoLoopScene.hasExplicitCubeSideItems()) {
          videoLoopScene.onTape(snapshot);
          videoLoopScene.updateForCube(rawDt, tapeElapsed);
          loopFaceLayers = videoLoopScene.getCubeFaceLayers(false);
        }
      }

      const prevTarget = renderer.getRenderTarget();
      const prevXr = renderer.xr.enabled;
      renderer.xr.enabled = false;
      renderer.setRenderTarget(cubeScene.baseTarget);
      renderer.setClearColor(0x000000, 1);
      renderer.clear();
      renderer.render(bgScene.scene, bgScene.camera);
      renderer.setRenderTarget(prevTarget);
      renderer.xr.enabled = prevXr;

      cubeScene.setBaseTexture(
        cubeScene.baseTarget.texture,
        cubeScene.baseTarget.width / Math.max(1, cubeScene.baseTarget.height),
      );
      videoEngine.setWebGlCompositeMode(true);
      const cubeLayers = [...loopFaceLayers, ...videoEngine.getWebGlOverlayLayers()];
      cubeScene.setFaceLayers(cubeLayers);
      cubeScene.onTape(snapshot);
      cubeScene.update(rawDt, tapeElapsed);
    } else {
      activeScene.onTape?.(snapshot);
      activeScene.update(sceneDt, tapeElapsed);
    }

    const fxOrTapeActive = fxState.hasAnyEnabled() || snapshot.alteration > 0.015;
    const useWebGlVideoComposite =
      isCubeMode || renderer.xr.isPresenting || (fxOrTapeActive && videoEngine.hasActiveLayers());
    videoEngine.setWebGlCompositeMode(useWebGlVideoComposite);
    const overlayLayers =
      !isCubeMode && useWebGlVideoComposite ? videoEngine.getWebGlOverlayLayers() : undefined;

    if (renderer.xr.isPresenting) {
      const xrRenderTarget = renderer.getRenderTarget();
      xrRig.update(rawDt);
      const status = xrRig.getStatus();
      const useNativeXr =
        status.activeMode !== 'none' &&
        Boolean(activeScene.supportsNativeXr) &&
        !status.preferCinemaScreen;

      if (useNativeXr) {
        renderer.setRenderTarget(xrRenderTarget);
        renderer.setClearColor(0x000000, status.activeMode === 'ar' ? 0 : 1);
        renderer.render(activeScene.scene, activeScene.camera);
      } else {
        const prevXr = renderer.xr.enabled;
        renderer.xr.enabled = false;
        renderer.setClearColor(0x000000, 1);
        if (fxOrTapeActive || (overlayLayers && overlayLayers.length > 0)) {
          pipeline.resize(xrRig.screenTarget.width, xrRig.screenTarget.height);
        }
        pipeline.render(
          activeScene.scene,
          activeScene.camera,
          fxState,
          sceneDt,
          tapeElapsed,
          xrRig.screenTarget,
          snapshot,
          overlayLayers,
        );
        renderer.xr.enabled = prevXr;
        renderer.setRenderTarget(xrRenderTarget);
        renderer.setClearColor(0x000000, status.activeMode === 'ar' ? 0 : 1);
        renderer.render(xrRig.scene, xrFallbackCamera);
      }
    } else {
      renderer.setClearColor(0x000000, 1);
      pipeline.resize(renderWidth, renderHeight);
      pipeline.render(
        activeScene.scene,
        activeScene.camera,
        fxState,
        sceneDt,
        tapeElapsed,
        null,
        snapshot,
        overlayLayers,
      );
    }
  });
}

bootstrap();
