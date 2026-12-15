import * as THREE from 'three';
import { OPZ_TRACK_MAP } from '../midi/opzMapping';
import type { MidiCCEvent, MidiNoteEvent } from '../midi/types';
import type { VisualizerScene } from './VisualizerScene';

const COLS_PER_ROW = 24;

export class Stage3DScene implements VisualizerScene {
  readonly id = 'stage3d' as const;
  readonly keyBinding = '3';
  readonly name = '3D Stage (OP-Z Walls)';
  readonly description = '8-row 3D reactive pillar stage inspired by tripp new.unity — ready to extend for WebXR';

  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;

  private rowMeshes: THREE.InstancedMesh[] = [];
  private rowEnergy = new Float32Array(8);
  private rowVelocity = new Float32Array(8);
  private rowPhase = new Float32Array(8);
  private dummy = new THREE.Object3D();

  private orbitSpeed = 0.22;
  private waveBoost = 1.0;

  constructor() {
    this.scene.background = new THREE.Color(0x090b0f);
    this.scene.fog = new THREE.FogExp2(0x090b0f, 0.028);

    this.camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.1, 120);
    this.camera.position.set(0, 6.5, 18);
    this.camera.lookAt(0, 0.5, 0);

    const ambient = new THREE.AmbientLight(0xdbeafe, 0.45);
    this.scene.add(ambient);

    const keyLight = new THREE.DirectionalLight(0xfff1e6, 2.2);
    keyLight.position.set(10, 18, 12);
    this.scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x38bdf8, 1.35);
    rimLight.position.set(-14, 8, -10);
    this.scene.add(rimLight);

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
      this.scene.add(instanced);
      this.rowMeshes.push(instanced);
    }

    // Reflective horizon floor plane
    const floorGeom = new THREE.PlaneGeometry(80, 80);
    const floorMat = new THREE.MeshStandardMaterial({
      color: 0x0e1118,
      roughness: 0.55,
      metalness: 0.4,
    });
    const floor = new THREE.Mesh(floorGeom, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.05;
    this.scene.add(floor);

    this.updateMatrices(0);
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

  onCC(event: MidiCCEvent): void {
    if (event.cc === 1) {
      this.waveBoost = 0.5 + event.value * 2.0;
    } else if (event.cc === 2) {
      this.orbitSpeed = 0.05 + event.value * 0.8;
    }
  }

  update(dt: number, elapsed: number): void {
    // Critically damped spring per track channel
    const stiffness = 120;
    const damping = 14;
    for (let r = 0; r < 8; r++) {
      const force = -stiffness * this.rowEnergy[r] - damping * this.rowVelocity[r];
      this.rowVelocity[r] += force * dt;
      this.rowEnergy[r] = Math.max(0, this.rowEnergy[r] + this.rowVelocity[r] * dt);
    }

    // Gentle orbital camera motion
    const angle = elapsed * this.orbitSpeed;
    const radius = 17.5 + Math.sin(elapsed * 0.35) * 2.5;
    this.camera.position.set(
      Math.sin(angle) * radius,
      5.8 + Math.sin(elapsed * 0.5) * 1.4,
      Math.cos(angle) * radius,
    );
    this.camera.lookAt(0, 1.2, 0);

    this.updateMatrices(elapsed);
  }

  private updateMatrices(elapsed: number): void {
    for (let r = 0; r < 8; r++) {
      const mesh = this.rowMeshes[r];
      const energy = this.rowEnergy[r];
      const z = (r - 3.5) * 1.55;
      const mat = mesh.material as THREE.MeshStandardMaterial;
      mat.emissiveIntensity = 0.18 + Math.min(1.8, energy * 0.65);

      for (let c = 0; c < COLS_PER_ROW; c++) {
        const x = (c - (COLS_PER_ROW - 1) / 2) * 0.85;
        const ripple =
          Math.sin(c * 0.45 - elapsed * 4.2 + this.rowPhase[r] + r * 0.6) * 0.5 + 0.5;
        const h =
          0.35 +
          ripple * 0.65 +
          energy * (0.65 + ripple * 1.35) * this.waveBoost;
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
  }
}
