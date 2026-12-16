import * as THREE from 'three';
import { OPZ_TRACK_MAP } from '../midi/opzMapping';
import type { MidiNoteEvent, MuteSnapshot } from '../midi/types';
import type { XrSessionMode } from '../scenes/VisualizerScene';

export type XrAction =
  | 'next-mode'
  | 'prev-mode'
  | 'toggle-screen'
  | 'reset-tape'
  | 'toggle-demo';

export interface XrStatus {
  vrSupported: boolean;
  arSupported: boolean;
  activeMode: XrSessionMode;
  preferCinemaScreen: boolean;
}

export class XrStageRig {
  readonly scene = new THREE.Scene();
  readonly screenTarget: THREE.WebGLRenderTarget;

  private readonly renderer: THREE.WebGLRenderer;
  private readonly screenMesh: THREE.Mesh;
  private readonly vrBackdropGroup = new THREE.Group();
  private readonly floorRingMat: THREE.MeshBasicMaterial;
  private readonly pillars: THREE.Mesh[] = [];
  private readonly pillarEnergy = new Float32Array(8);
  private readonly controllerHandedness = new Map<number, XRHandedness>();
  private readonly prevButtonPressed = new Map<number, boolean[]>();
  private readonly stickCooldown = new Map<number, number>();

  private vrSupported = false;
  private arSupported = false;
  private activeMode: XrSessionMode = 'none';
  private preferCinemaScreen = false;
  private activeSession: XRSession | null = null;
  private sessionStarting = false;

  private readonly statusListeners = new Set<(status: XrStatus) => void>();
  private readonly actionListeners = new Set<(action: XrAction) => void>();

  constructor(renderer: THREE.WebGLRenderer) {
    this.renderer = renderer;
    this.renderer.xr.enabled = true;
    this.renderer.xr.setReferenceSpaceType('local-floor');
    this.renderer.xr.setFramebufferScaleFactor(0.7);
    this.renderer.xr.setFoveation(1);

    this.screenTarget = new THREE.WebGLRenderTarget(1024, 576, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      depthBuffer: true,
      stencilBuffer: false,
    });
    this.screenTarget.texture.colorSpace = THREE.SRGBColorSpace;

    // VR backdrop dome & opaque floor (hidden automatically in AR passthrough)
    this.scene.background = new THREE.Color(0x05060c);

    const floorGeo = new THREE.CircleGeometry(9, 64);
    floorGeo.rotateX(-Math.PI / 2);
    const floorMat = new THREE.MeshBasicMaterial({
      color: 0x090b15,
      transparent: true,
      opacity: 0.96,
    });
    const floorMesh = new THREE.Mesh(floorGeo, floorMat);
    floorMesh.position.y = 0;
    this.vrBackdropGroup.add(floorMesh);

    const grid = new THREE.GridHelper(16, 32, 0x2a3358, 0x15192d);
    grid.position.y = 0.005;
    this.vrBackdropGroup.add(grid);
    this.scene.add(this.vrBackdropGroup);

    // Subtle spatial horizon ring stays visible in both VR and AR passthrough
    const ringGeo = new THREE.RingGeometry(1.9, 1.96, 64);
    ringGeo.rotateX(-Math.PI / 2);
    this.floorRingMat = new THREE.MeshBasicMaterial({
      color: 0x5eead4,
      transparent: true,
      opacity: 0.35,
      side: THREE.DoubleSide,
    });
    const floorRing = new THREE.Mesh(ringGeo, this.floorRingMat);
    floorRing.position.y = 0.01;
    this.scene.add(floorRing);

    // Curved cinema screen (flip X so u=0 is left -X and u=1 is right +X from origin)
    const screenGeo = new THREE.CylinderGeometry(3.8, 3.8, 2.35, 64, 1, true, Math.PI - 0.72, 1.44);
    screenGeo.scale(-1, 1, 1);
    const screenMat = new THREE.MeshBasicMaterial({
      map: this.screenTarget.texture,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    this.screenMesh = new THREE.Mesh(screenGeo, screenMat);
    this.screenMesh.position.set(0, 1.65, 0);
    this.scene.add(this.screenMesh);

    // 8 OP-Z track pillars flanking the screen in an arc
    const pillarGeo = new THREE.BoxGeometry(0.14, 2.4, 0.14);
    for (let i = 0; i < 8; i++) {
      const track = OPZ_TRACK_MAP[i];
      const mat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(track.accentHex),
        transparent: true,
        opacity: 0.48,
      });
      const pillar = new THREE.Mesh(pillarGeo, mat);
      const angle = Math.PI + (i - 3.5) * 0.25;
      const radius = 4.35;
      pillar.position.set(-Math.sin(angle) * radius, 1.2, Math.cos(angle) * radius);
      pillar.lookAt(0, 1.2, 0);
      this.scene.add(pillar);
      this.pillars.push(pillar);
    }

    this.setupControllers();
  }

  private setupControllers(): void {
    const rayGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 0, -2.5),
    ]);

    for (const index of [0, 1]) {
      const controller = this.renderer.xr.getController(index);
      const rayMat = new THREE.LineBasicMaterial({
        color: index === 0 ? 0x5eead4 : 0xf472b6,
        transparent: true,
        opacity: 0.45,
      });
      controller.add(new THREE.Line(rayGeo, rayMat));
      this.scene.add(controller);

      controller.addEventListener('connected', (event) => {
        const xrSource = (event as { data?: XRInputSource }).data;
        if (xrSource) {
          this.controllerHandedness.set(index, xrSource.handedness);
        }
      });

      controller.addEventListener('disconnected', () => {
        this.controllerHandedness.delete(index);
        this.prevButtonPressed.delete(index);
        this.stickCooldown.delete(index);
      });

      controller.addEventListener('selectstart', () => {
        const handedness = this.controllerHandedness.get(index);
        this.emitAction(handedness === 'left' ? 'prev-mode' : 'next-mode');
      });

      controller.addEventListener('squeezestart', () => {
        this.emitAction('toggle-screen');
      });
    }
  }

  async checkSupport(): Promise<void> {
    if (!('xr' in navigator) || !navigator.xr) {
      this.vrSupported = false;
      this.arSupported = false;
      this.notify();
      return;
    }

    const vrOk = await navigator.xr.isSessionSupported('immersive-vr').catch(() => false);
    this.vrSupported = vrOk;
    this.arSupported = false;
    this.notify();
  }

  isSupported(): boolean {
    return this.vrSupported;
  }

  isPresenting(): boolean {
    return this.activeMode !== 'none';
  }

  getActiveMode(): XrSessionMode {
    return this.activeMode;
  }

  isPreferCinemaScreen(): boolean {
    return this.preferCinemaScreen;
  }

  togglePreferCinemaScreen(): boolean {
    this.preferCinemaScreen = !this.preferCinemaScreen;
    this.notify();
    return this.preferCinemaScreen;
  }

  getStatus(): XrStatus {
    return {
      vrSupported: this.vrSupported,
      arSupported: this.arSupported,
      activeMode: this.activeMode,
      preferCinemaScreen: this.preferCinemaScreen,
    };
  }

  async toggleVR(): Promise<void> {
    if (this.activeMode === 'vr') {
      await this.endSession();
      return;
    }
    await this.startSession('vr');
  }

  async toggleAR(): Promise<void> {
    if (this.activeMode === 'ar') {
      await this.endSession();
    }
  }

  async toggleXR(): Promise<void> {
    if (this.activeMode !== 'none') {
      await this.endSession();
      return;
    }
    if (this.vrSupported) {
      await this.startSession('vr');
    }
  }

  async endSession(): Promise<void> {
    if (this.activeSession) {
      await this.activeSession.end().catch(() => {});
    }
  }

  private async startSession(mode: 'vr' | 'ar'): Promise<void> {
    if (this.sessionStarting || !navigator.xr) return;
    if (mode === 'vr' && !this.vrSupported) return;
    if (mode === 'ar') return;

    this.sessionStarting = true;
    try {
      if (this.activeSession) {
        await this.activeSession.end().catch(() => {});
      }

      const session = await navigator.xr.requestSession('immersive-vr', {
        optionalFeatures: ['local-floor', 'bounded-floor'],
      });

      this.activeSession = session;
      this.activeMode = mode;
      this.applyVisualMode(mode);

      session.addEventListener('end', () => {
        if (this.activeSession === session) {
          this.activeSession = null;
          this.activeMode = 'none';
          this.applyVisualMode('none');
          this.prevButtonPressed.clear();
          this.stickCooldown.clear();
          this.notify();
        }
      });

      // Probe local-floor before calling Three.js setSession so setSession is only invoked once
      try {
        await session.requestReferenceSpace('local-floor');
        this.renderer.xr.setReferenceSpaceType('local-floor');
      } catch {
        this.renderer.xr.setReferenceSpaceType('local');
      }

      // Work around Chromium 156+ / SteamVR XRProjectionLayer issues by letting Three.js use XRWebGLLayer
      const bindingProto =
        typeof XRWebGLBinding !== 'undefined'
          ? (XRWebGLBinding.prototype as unknown as Record<string, unknown>)
          : null;
      const savedDesc = bindingProto
        ? Object.getOwnPropertyDescriptor(bindingProto, 'createProjectionLayer')
        : undefined;
      if (bindingProto && savedDesc?.configurable) {
        delete bindingProto.createProjectionLayer;
      }
      try {
        await this.renderer.xr.setSession(session);
      } finally {
        if (bindingProto && savedDesc) {
          Object.defineProperty(bindingProto, 'createProjectionLayer', savedDesc);
        }
      }
      this.notify();
    } catch (err) {
      console.warn('WebXR VR session failed to start:', err);
      if (this.activeSession) {
        await this.activeSession.end().catch(() => {});
      }
      this.activeSession = null;
      this.activeMode = 'none';
      this.applyVisualMode('none');
      this.notify();
    } finally {
      this.sessionStarting = false;
    }
  }

  private applyVisualMode(mode: XrSessionMode): void {
    const isAr = mode === 'ar';
    document.documentElement.classList.toggle('xr-ar-active', isAr);
    this.renderer.setClearColor(0x000000, isAr ? 0 : 1);
    this.scene.background = isAr ? null : new THREE.Color(0x05060c);
    this.vrBackdropGroup.visible = !isAr;
    this.floorRingMat.opacity = isAr ? 0.24 : 0.38;
  }

  onNote(event: MidiNoteEvent): void {
    if (event.type !== 'noteon') return;
    if (event.channel >= 1 && event.channel <= 8) {
      const idx = event.channel - 1;
      this.pillarEnergy[idx] = Math.max(
        this.pillarEnergy[idx],
        0.35 + event.velocity * 0.65,
      );
    }
  }

  onMuteChange(mutes: MuteSnapshot): void {
    for (let i = 0; i < this.pillars.length; i++) {
      const muted = i < 4 ? mutes.drumsMuted : mutes.synthsMuted;
      this.pillars[i].visible = !muted;
      if (muted) {
        this.pillarEnergy[i] = 0;
      }
    }
  }

  update(dt: number): void {
    for (let i = 0; i < this.pillars.length; i++) {
      this.pillarEnergy[i] = Math.max(0, this.pillarEnergy[i] - dt * 2.4);
      const scaleY = 0.55 + this.pillarEnergy[i] * 1.15;
      this.pillars[i].scale.y = scaleY;
      this.pillars[i].position.y = scaleY * 1.2;
      const mat = this.pillars[i].material as THREE.MeshBasicMaterial;
      mat.opacity = 0.28 + this.pillarEnergy[i] * 0.68;
    }

    this.pollGamepads(dt);
  }

  private pollGamepads(dt: number): void {
    const session = this.activeSession;
    if (!session) return;

    const sources = session.inputSources;
    for (let i = 0; i < sources.length; i++) {
      const source = sources[i];
      const gp = source.gamepad;
      if (!gp) continue;

      const prev = this.prevButtonPressed.get(i) ?? [];
      const next: boolean[] = [];

      for (let b = 0; b < gp.buttons.length; b++) {
        const pressed = Boolean(gp.buttons[b]?.pressed);
        next[b] = pressed;
        if (pressed && !prev[b]) {
          // Standard xr-standard gamepad mapping on Quest 3 & Steam Frame:
          // 3 = thumbstick click, 4 = A/X, 5 = B/Y
          if (b === 4) {
            this.emitAction(source.handedness === 'left' ? 'prev-mode' : 'next-mode');
          } else if (b === 5) {
            this.emitAction(source.handedness === 'left' ? 'reset-tape' : 'toggle-screen');
          } else if (b === 3) {
            this.emitAction('toggle-demo');
          }
        }
      }
      this.prevButtonPressed.set(i, next);

      let cooldown = Math.max(0, (this.stickCooldown.get(i) ?? 0) - dt);
      const axisX = gp.axes.length >= 3 ? gp.axes[2] : 0;
      if (cooldown <= 0 && Math.abs(axisX) > 0.78) {
        this.emitAction(axisX > 0 ? 'next-mode' : 'prev-mode');
        cooldown = 0.42;
      }
      this.stickCooldown.set(i, cooldown);
    }
  }

  onChange(listener: (status: XrStatus) => void): () => void {
    this.statusListeners.add(listener);
    listener(this.getStatus());
    return () => this.statusListeners.delete(listener);
  }

  onAction(listener: (action: XrAction) => void): () => void {
    this.actionListeners.add(listener);
    return () => this.actionListeners.delete(listener);
  }

  private emitAction(action: XrAction): void {
    this.actionListeners.forEach((listener) => listener(action));
  }

  private notify(): void {
    const status = this.getStatus();
    this.statusListeners.forEach((listener) => listener(status));
  }

  dispose(): void {
    document.documentElement.classList.remove('xr-ar-active');
    this.renderer.setClearColor(0x000000, 1);
    this.screenTarget.dispose();
    this.screenMesh.geometry.dispose();
    (this.screenMesh.material as THREE.Material).dispose();
    this.floorRingMat.dispose();
    this.pillars.forEach((p) => {
      p.geometry.dispose();
      (p.material as THREE.Material).dispose();
    });
    this.statusListeners.clear();
    this.actionListeners.clear();
  }
}
