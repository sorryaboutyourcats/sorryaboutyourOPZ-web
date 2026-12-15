import * as THREE from 'three';
import { OPZ_TRACK_MAP } from '../midi/opzMapping';
import type { MidiNoteEvent } from '../midi/types';

export class XrStageRig {
  readonly scene = new THREE.Scene();
  readonly screenTarget: THREE.WebGLRenderTarget;

  private screenMesh: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial>;
  private pillars: THREE.Mesh<THREE.BoxGeometry, THREE.MeshStandardMaterial>[] = [];
  private pillarEnergy = new Float32Array(8);
  private supported = false;
  private listeners = new Set<(supported: boolean, presenting: boolean) => void>();

  private renderer: THREE.WebGLRenderer;

  constructor(renderer: THREE.WebGLRenderer) {
    this.renderer = renderer;
    this.scene.background = new THREE.Color(0x050608);

    this.screenTarget = new THREE.WebGLRenderTarget(1920, 1080, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
    });

    // Wide curved cinema screen in front of the user
    const radius = 3.6;
    const arc = Math.PI * 0.52;
    const height = 2.65;
    const geom = new THREE.CylinderGeometry(
      radius,
      radius,
      height,
      48,
      1,
      true,
      Math.PI - arc / 2,
      arc,
    );
    // Flip normals inward toward viewer at origin
    geom.scale(-1, 1, 1);
    const mat = new THREE.MeshBasicMaterial({
      map: this.screenTarget.texture,
    });
    this.screenMesh = new THREE.Mesh(geom, mat);
    this.screenMesh.position.set(0, 1.65, 0);
    this.scene.add(this.screenMesh);

    // Subtle 3D OP-Z track pillars flanking the cinema stage
    const ambient = new THREE.AmbientLight(0xffffff, 0.5);
    this.scene.add(ambient);
    const light = new THREE.DirectionalLight(0xffffff, 1.4);
    light.position.set(2, 5, 3);
    this.scene.add(light);

    const floorRing = new THREE.Mesh(
      new THREE.RingGeometry(2.2, 4.2, 64),
      new THREE.MeshBasicMaterial({
        color: 0x161922,
        side: THREE.DoubleSide,
      }),
    );
    floorRing.rotation.x = -Math.PI / 2;
    floorRing.position.y = 0.01;
    this.scene.add(floorRing);

    const boxGeom = new THREE.BoxGeometry(0.18, 1, 0.18);
    for (let i = 0; i < 8; i++) {
      const track = OPZ_TRACK_MAP[i];
      const pMat = new THREE.MeshStandardMaterial({
        color: track.accentHex,
        emissive: track.accentHex,
        emissiveIntensity: 0.3,
        roughness: 0.4,
      });
      const pillar = new THREE.Mesh(boxGeom, pMat);
      const t = (i - 3.5) / 3.5;
      const theta = -Math.PI / 2 + t * 0.95;
      const dist = 3.95;
      pillar.position.set(Math.cos(theta) * dist, 0.25, Math.sin(theta) * dist);
      this.scene.add(pillar);
      this.pillars.push(pillar);
    }

    this.checkSupport();
  }

  private async checkSupport(): Promise<void> {
    if (typeof navigator !== 'undefined' && 'xr' in navigator && navigator.xr) {
      try {
        this.supported = await navigator.xr.isSessionSupported('immersive-vr');
      } catch {
        this.supported = false;
      }
    } else {
      this.supported = false;
    }
    this.notify();
  }

  isSupported(): boolean {
    return this.supported;
  }

  isPresenting(): boolean {
    return this.renderer.xr.isPresenting;
  }

  async toggleXR(): Promise<void> {
    const current = this.renderer.xr.getSession();
    if (current) {
      await current.end();
      this.notify();
      return;
    }
    if (!navigator.xr) return;
    const session = await navigator.xr.requestSession('immersive-vr', {
      optionalFeatures: ['local-floor', 'bounded-floor'],
    });
    session.addEventListener('end', () => this.notify());
    await this.renderer.xr.setSession(session);
    this.notify();
  }

  onNote(event: MidiNoteEvent): void {
    if (event.type === 'noteon' && event.channel >= 1 && event.channel <= 8) {
      this.pillarEnergy[event.channel - 1] = 0.6 + event.velocity * 0.8;
    }
  }

  update(dt: number): void {
    for (let i = 0; i < 8; i++) {
      this.pillarEnergy[i] = Math.max(0, this.pillarEnergy[i] - dt * 2.8);
      const h = 0.35 + this.pillarEnergy[i] * 1.1;
      const p = this.pillars[i];
      p.scale.y = h;
      p.position.y = h * 0.5;
      p.material.emissiveIntensity = 0.25 + this.pillarEnergy[i] * 1.4;
    }
  }

  onChange(listener: (supported: boolean, presenting: boolean) => void): () => void {
    this.listeners.add(listener);
    listener(this.supported, this.isPresenting());
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    const presenting = this.isPresenting();
    for (const l of this.listeners) l(this.supported, presenting);
  }

  dispose(): void {
    this.screenTarget.dispose();
    this.screenMesh.geometry.dispose();
    this.screenMesh.material.dispose();
    this.pillars.forEach((p) => {
      p.geometry.dispose();
      p.material.dispose();
    });
    this.listeners.clear();
  }
}
