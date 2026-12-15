import * as THREE from 'three';
import { OPZ_TRACK_MAP } from '../midi/opzMapping';
import type { MidiCCEvent, MidiNoteEvent, MuteSnapshot, TapeSnapshot } from '../midi/types';
import type { VisualizerScene, XrSessionMode } from './VisualizerScene';

const COLS_PER_ROW = 24;

export class Stage3DScene implements VisualizerScene {
  readonly id = 'stage3d' as const;
  readonly keyBinding = '6';
  readonly name = 'Lines';
  readonly description = '8-row 3D reactive pillar stage with native VR & AR passthrough support';
  readonly supportsNativeXr = true;

  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;

  private readonly stageRoot = new THREE.Group();
  private readonly floor: THREE.Mesh;
  private rowMeshes: THREE.InstancedMesh[] = [];
  private rowEnergy = new Float32Array(8);
  private rowVelocity = new Float32Array(8);
  private rowPhase = new Float32Array(8);
  private dummy = new THREE.Object3D();

  private orbitSpeed = 0.22;
  private waveBoost = 1.0;
  private xrMode: XrSessionMode = 'none';
  private tapeSpeed = 1.0;
  private tapeBoost = 0;

  constructor() {
    this.scene.background = new THREE.Color(0x090b0f);
    this.scene.fog = new THREE.FogExp2(0x090b0f, 0.028);

    this.camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.1, 120);
    this.camera.position.set(0, 6.5, 18);
    this.camera.lookAt(0, 0.5, 0);

    const ambient = new THREE.AmbientLight(0xdbeafe, 0.5);
    this.stageRoot.add(ambient);

    const keyLight = new THREE.DirectionalLight(0xfff1e6, 2.2);
    keyLight.position.set(10, 18, 12);
    this.stageRoot.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x38bdf8, 1.35);
    rimLight.position.set(-14, 8, -10);
    this.stageRoot.add(rimLight);

    const boxGeom = new THREE.BoxGeometry(0.62, 1.0, 0.62);

    // 8 rows, one per OP-Z track channel (Ch 1-8)
    for (let r = 0; r < 8; r++) {
      const track = OPZ_TRACK_MAP[r];
      const mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(track.accentHex),
        roughness: 0.35,
        metalness: 0.25,
        emissive: new THREE.Color(track.accentHex),
        emissiveIntensity: 0.2,
      });

      const instanced = new THREE.InstancedMesh(boxGeom, mat, COLS_PER_ROW);
      this.stageRoot.add(instanced);
      this.rowMeshes.push(instanced);
    }

    // Reflective horizon floor plane (hidden in AR passthrough)
    const floorGeom = new THREE.PlaneGeometry(80, 80);
    const floorMat = new THREE.MeshStandardMaterial({
      color: 0x0e1118,
      roughness: 0.55,
      metalness: 0.4,
    });
    this.floor = new THREE.Mesh(floorGeom, floorMat);
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.position.y = -0.05;
    this.stageRoot.add(this.floor);

    this.scene.add(this.stageRoot);
    this.updateMatrices(0);
  }

  setXrMode(mode: XrSessionMode): void {
    this.xrMode = mode;
    if (mode === 'ar') {
      this.scene.background = null;
      this.scene.fog = null;
      this.floor.visible = false;
      this.stageRoot.scale.setScalar(0.24);
      this.stageRoot.position.set(0, 0.45, -3.2);
    } else if (mode === 'vr') {
      this.scene.background = new THREE.Color(0x090b0f);
      this.scene.fog = new THREE.FogExp2(0x090b0f, 0.04);
      this.floor.visible = true;
      this.stageRoot.scale.setScalar(0.38);
      this.stageRoot.position.set(0, 0.25, -4.4);
    } else {
      this.scene.background = new THREE.Color(0x090b0f);
      this.scene.fog = new THREE.FogExp2(0x090b0f, 0.028);
      this.floor.visible = true;
      this.stageRoot.scale.setScalar(1);
      this.stageRoot.position.set(0, 0, 0);
    }
  }

  onTape(tape: TapeSnapshot): void {
    this.tapeSpeed = tape.speed;
    this.tapeBoost = tape.active ? tape.alteration * 0.45 + tape.resonance * 0.35 : 0;
  }

  onResize(width: number, height: number): void {
    this.camera.aspect = width / Math.max(1, height);
    this.camera.updateProjectionMatrix();
  }

  onNote(event: MidiNoteEvent): void {
    if (event.type !== 'noteon') return;
    if (event.channel >= 1 && event.channel <= 8) {
      const idx = event.channel - 1;
      this.rowVelocity[idx] += 10.5 * (0.4 + event.velocity * 0.6);
      this.rowPhase[idx] = (event.note % 12) * 0.5;
    }
  }

  onMuteChange(mutes: MuteSnapshot): void {
    for (let r = 0; r < 8; r++) {
      const muted = r < 4 ? mutes.drumsMuted : mutes.synthsMuted;
      this.rowMeshes[r].visible = !muted;
      if (muted) {
        this.rowEnergy[r] = 0;
        this.rowVelocity[r] = 0;
      }
    }
  }

  onCC(event: MidiCCEvent): void {
    if (event.cc === 1) {
      this.waveBoost = 0.5 + event.value * 2.0;
    } else if (event.cc === 2) {
      this.orbitSpeed = 0.05 + event.value * 0.8;
    }
  }

  update(dt: number, elapsed: number): void {
    const safeDt = Math.min(0.05, Math.max(0.0001, dt));
    // Critically damped spring per track channel
    const stiffness = 120;
    const damping = 14;
    for (let r = 0; r < 8; r++) {
      const force = -stiffness * this.rowEnergy[r] - damping * this.rowVelocity[r];
      this.rowVelocity[r] += force * safeDt;
      this.rowEnergy[r] = Math.max(0, this.rowEnergy[r] + this.rowVelocity[r] * safeDt);
    }

    if (this.xrMode === 'none') {
      // Gentle orbital camera motion on desktop
      const angle = elapsed * this.orbitSpeed;
      const radius = 17.5 + Math.sin(elapsed * 0.35) * 2.5;
      this.camera.position.set(
        Math.sin(angle) * radius,
        5.8 + Math.sin(elapsed * 0.5) * 1.4,
        Math.cos(angle) * radius,
      );
      this.camera.lookAt(0, 1.2, 0);
    } else {
      this.stageRoot.rotation.y = Math.sin(elapsed * 0.14) * 0.14 * Math.sign(this.tapeSpeed || 1);
    }

    this.updateMatrices(elapsed);
  }

  private updateMatrices(elapsed: number): void {
    for (let r = 0; r < 8; r++) {
      const mesh = this.rowMeshes[r];
      const energy = this.rowEnergy[r];
      const z = (r - 3.5) * 1.55;
      const mat = mesh.material as THREE.MeshStandardMaterial;
      mat.emissiveIntensity = 0.18 + Math.min(1.8, energy * 0.65) + this.tapeBoost * 0.4;

      for (let c = 0; c < COLS_PER_ROW; c++) {
        const x = (c - (COLS_PER_ROW - 1) / 2) * 0.85;
        const ripple =
          Math.sin(c * 0.45 - elapsed * 4.2 + this.rowPhase[r] + r * 0.6) * 0.5 + 0.5;
        const h =
          0.35 +
          ripple * 0.65 +
          energy * (0.65 + ripple * 1.35) * (this.waveBoost + this.tapeBoost);
        this.dummy.position.set(x, h * 0.5, z);
        this.dummy.scale.set(1, h, 1);
        this.dummy.updateMatrix();
        mesh.setMatrixAt(c, this.dummy.matrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  dispose(): void {
    for (const m of this.rowMeshes) {
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
    this.floor.geometry.dispose();
    (this.floor.material as THREE.Material).dispose();
  }
}
