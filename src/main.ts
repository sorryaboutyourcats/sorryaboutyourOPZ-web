import './style.css';
import * as THREE from 'three';
import { FxState } from './fx/FxState';
import { PostProcessPipeline } from './fx/PostProcessPipeline';
import { DemoSequencer } from './midi/DemoSequencer';
import { OpzMidiBus } from './midi/OpzMidiBus';
import {
  OPZ_PUNCH_IN_MAP,
  OPZ_TRACK_MAP,
  PUNCH_IN_CHANNEL,
} from './midi/opzMapping';
import { TapeState } from './midi/TapeState';
import { BardoCrossingScene } from './scenes/BardoCrossingScene';
import { CatnipBrigadeScene } from './scenes/CatnipBrigadeScene';
import { KiraPolygraphScene } from './scenes/KiraPolygraphScene';
import { MarioScene } from './scenes/MarioScene';
import { Stage3DScene } from './scenes/Stage3DScene';
import { TombolaVaultScene } from './scenes/TombolaVaultScene';
import type { VisualizerModeId, VisualizerScene, XrSessionMode } from './scenes/VisualizerScene';
import { WebcamScene } from './scenes/WebcamScene';
import { HudController, type ModeMeta } from './ui/HudController';
import { XrStageRig } from './xr/XrStageRig';

const TRACK_KEY_MAP = new Map<string, number>(
  OPZ_TRACK_MAP.map((t) => [t.keyHint.toLowerCase(), t.channel]),
);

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
  const canvas = document.getElementById('stage-canvas') as HTMLCanvasElement;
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

  const scenes: Record<VisualizerModeId, VisualizerScene> = {
    mario: marioScene,
    webcam: webcamScene,
    stage3d: stage3DScene,
    kirapolygraph: kiraPolygraphScene,
    catnipbrigade: catnipBrigadeScene,
    tombolavault: tombolaVaultScene,
    bardocrossing: bardoCrossingScene,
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
  ];
  const modeByKey = new Map<string, VisualizerModeId>(modes.map((m) => [m.key, m.id]));

  let activeScene: VisualizerScene = marioScene;
  let renderWidth = 1280;
  let renderHeight = 720;

  const pipeline = new PostProcessPipeline(renderer, renderWidth, renderHeight);
  const xrRig = new XrStageRig(renderer);
  const xrFallbackCamera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 50);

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
      onBpmChange: (bpm) => {
        kiraPolygraphScene.setFallbackBpm(bpm);
        catnipBrigadeScene.setFallbackBpm(bpm);
      },
    },
  );
  kiraPolygraphScene.setFallbackBpm(demoSequencer.getBpm());
  catnipBrigadeScene.setFallbackBpm(demoSequencer.getBpm());

  function syncSceneXrMode(): void {
    const status = xrRig.getStatus();
    const useNative =
      status.activeMode !== 'none' &&
      Boolean(activeScene.supportsNativeXr) &&
      !status.preferCinemaScreen;
    const effectiveMode: XrSessionMode = useNative ? status.activeMode : 'none';
    activeScene.setXrMode?.(effectiveMode);
  }

  function switchMode(modeId: VisualizerModeId): void {
    if (activeScene.id === modeId) return;
    activeScene.setXrMode?.('none');
    activeScene.onExit?.();
    activeScene = scenes[modeId];
    activeScene.onResize(window.innerWidth, window.innerHeight);
    activeScene.onEnter?.();
    activeScene.onMuteChange?.(fxState.getMuteSnapshot());
    syncSceneXrMode();
    hud.setActiveMode(modeId, true);
  }

  function stepMode(delta: number): void {
    const idx = modes.findIndex((m) => m.id === activeScene.id);
    const nextIdx = (idx + delta + modes.length) % modes.length;
    switchMode(modes[nextIdx].id);
  }

  function toggleFullscreen(): void {
    if (!document.fullscreenElement) {
      void document.documentElement.requestFullscreen().catch(() => {});
    } else {
      void document.exitFullscreen().catch(() => {});
    }
  }

  function handleResize(): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = window.innerWidth;
    const h = window.innerHeight;
    renderer.setPixelRatio(dpr);
    renderer.setSize(w, h, false);
    renderWidth = Math.max(1, Math.floor(w * dpr));
    renderHeight = Math.max(1, Math.floor(h * dpr));
    if (!renderer.xr.isPresenting) {
      pipeline.resize(renderWidth, renderHeight);
    }
    activeScene.onResize(w, h);
  }

  window.addEventListener('resize', handleResize);
  handleResize();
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

  // Forward OP-Z MIDI notes, CCs, mutes & clock transport to scenes and XR stage
  midiBus.onNote((ev) => {
    if (ev.type === 'noteon' && fxState.isChannelMuted(ev.channel)) return;
    activeScene.onNote(ev);
    xrRig.onNote(ev);
  });
  fxState.onChange(() => {
    const mutes = fxState.getMuteSnapshot();
    for (const scene of Object.values(scenes)) {
      scene.onMuteChange?.(mutes);
    }
    xrRig.onMuteChange(mutes);
  });
  midiBus.onCC((ev) => {
    activeScene.onCC?.(ev);
  });
  midiBus.onClock((ev) => {
    for (const scene of Object.values(scenes)) {
      scene.onClock?.(ev);
    }
  });

  // Keyboard shortcuts
  const heldKeyNotes = new Map<string, { channel: number; note: number }>();

  window.addEventListener('keydown', (e) => {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

    const key = e.key.toLowerCase();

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
      midiBus.releaseAllVirtualNotes();
      heldKeyNotes.clear();
      return;
    }

    if (e.repeat) return;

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
    const rawDt = Math.min(0.1, (now - lastTime) / 1000);
    lastTime = now;

    demoSequencer.update(rawDt);
    fxState.update(rawDt);
    const { sceneDt, tapeElapsed, snapshot } = tapeState.update(rawDt);

    activeScene.onTape?.(snapshot);
    activeScene.update(sceneDt, tapeElapsed);

    if (renderer.xr.isPresenting) {
      xrRig.update(rawDt);
      const status = xrRig.getStatus();
      const useNativeXr =
        status.activeMode !== 'none' &&
        Boolean(activeScene.supportsNativeXr) &&
        !status.preferCinemaScreen;

      if (useNativeXr) {
        renderer.setRenderTarget(null);
        renderer.setClearColor(0x000000, status.activeMode === 'ar' ? 0 : 1);
        renderer.render(activeScene.scene, activeScene.camera);
      } else {
        const prevXr = renderer.xr.enabled;
        renderer.xr.enabled = false;
        renderer.setClearColor(0x000000, 1);
        pipeline.resize(xrRig.screenTarget.width, xrRig.screenTarget.height);
        pipeline.render(
          activeScene.scene,
          activeScene.camera,
          fxState,
          sceneDt,
          tapeElapsed,
          xrRig.screenTarget,
          snapshot,
        );
        renderer.xr.enabled = prevXr;
        renderer.setRenderTarget(null);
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
      );
    }
  });
}

bootstrap();
