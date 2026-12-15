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
import { KiraPolygraphScene } from './scenes/KiraPolygraphScene';
import { MarioScene } from './scenes/MarioScene';
import { MyceliumLoomScene } from './scenes/MyceliumLoomScene';
import { PebblePilgrimsScene } from './scenes/PebblePilgrimsScene';
import { Stage3DScene } from './scenes/Stage3DScene';
import { TombolaVaultScene } from './scenes/TombolaVaultScene';
import type { VisualizerModeId, VisualizerScene } from './scenes/VisualizerScene';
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
    powerPreference: 'high-performance',
  });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.xr.enabled = true;

  const midiBus = new OpzMidiBus();
  const fxState = new FxState(midiBus);
  const demoSequencer = new DemoSequencer(midiBus);

  const marioScene = new MarioScene();
  const webcamScene = new WebcamScene();
  const stage3DScene = new Stage3DScene();
  const kiraPolygraphScene = new KiraPolygraphScene();
  const pebblePilgrimsScene = new PebblePilgrimsScene();
  const tombolaVaultScene = new TombolaVaultScene();
  const myceliumLoomScene = new MyceliumLoomScene();

  const scenes: Record<VisualizerModeId, VisualizerScene> = {
    mario: marioScene,
    webcam: webcamScene,
    stage3d: stage3DScene,
    kirapolygraph: kiraPolygraphScene,
    pebblepilgrims: pebblePilgrimsScene,
    tombolavault: tombolaVaultScene,
    myceliumloom: myceliumLoomScene,
  };

  const modes: ModeMeta[] = [
    {
      id: 'mario',
      key: '1',
      label: 'Mario',
      title: marioScene.name,
      description: marioScene.description,
    },
    {
      id: 'webcam',
      key: '2',
      label: 'Webcam',
      title: webcamScene.name,
      description: webcamScene.description,
    },
    {
      id: 'stage3d',
      key: '3',
      label: '3D Stage',
      title: stage3DScene.name,
      description: stage3DScene.description,
    },
    {
      id: 'kirapolygraph',
      key: '4',
      label: 'Kira Polygraph',
      title: kiraPolygraphScene.name,
      description: kiraPolygraphScene.description,
    },
    {
      id: 'pebblepilgrims',
      key: '5',
      label: 'Pebble Pilgrims',
      title: pebblePilgrimsScene.name,
      description: pebblePilgrimsScene.description,
    },
    {
      id: 'tombolavault',
      key: '6',
      label: 'Tombola Vault',
      title: tombolaVaultScene.name,
      description: tombolaVaultScene.description,
    },
    {
      id: 'myceliumloom',
      key: '7',
      label: 'Mycelium Loom',
      title: myceliumLoomScene.name,
      description: myceliumLoomScene.description,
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
    demoSequencer,
    webcamScene,
    xrRig,
    modes,
    {
      onSelectMode: (modeId) => switchMode(modeId),
      onToggleFullscreen: () => toggleFullscreen(),
    },
  );

  function switchMode(modeId: VisualizerModeId): void {
    if (activeScene.id === modeId) return;
    activeScene.onExit?.();
    activeScene = scenes[modeId];
    activeScene.onResize(window.innerWidth, window.innerHeight);
    activeScene.onEnter?.();
    hud.setActiveMode(modeId, true);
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

  // Forward OP-Z MIDI notes & CCs to active scene and XR stage
  midiBus.onNote((ev) => {
    activeScene.onNote(ev);
    xrRig.onNote(ev);
  });
  midiBus.onCC((ev) => {
    activeScene.onCC?.(ev);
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

  // Render loop (compatible with WebXR)
  let lastTime = performance.now();
  const startTime = lastTime;

  renderer.setAnimationLoop(() => {
    const now = performance.now();
    const dt = Math.min(0.1, (now - lastTime) / 1000);
    const elapsed = (now - startTime) / 1000;
    lastTime = now;

    demoSequencer.update(dt);
    fxState.update(dt);
    activeScene.update(dt, elapsed);

    if (renderer.xr.isPresenting) {
      xrRig.update(dt);
      const prevXr = renderer.xr.enabled;
      renderer.xr.enabled = false;
      pipeline.resize(xrRig.screenTarget.width, xrRig.screenTarget.height);
      pipeline.render(
        activeScene.scene,
        activeScene.camera,
        fxState,
        dt,
        elapsed,
        xrRig.screenTarget,
      );
      renderer.xr.enabled = prevXr;
      renderer.setRenderTarget(null);
      renderer.render(xrRig.scene, xrFallbackCamera);
    } else {
      pipeline.resize(renderWidth, renderHeight);
      pipeline.render(activeScene.scene, activeScene.camera, fxState, dt, elapsed, null);
    }
  });
}

bootstrap();
