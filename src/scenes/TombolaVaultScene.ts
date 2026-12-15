import * as THREE from 'three';
import type { MidiCCEvent, MidiNoteEvent, MuteSnapshot, TapeSnapshot } from '../midi/types';
import type { VisualizerScene, XrSessionMode } from './VisualizerScene';

const MARBLE_COUNT = 180;
const DRUM_RADIUS = 4.0;
const DRUM_HALF_DEPTH = 1.65;
const BAFFLE_COUNT = 6;
const BAFFLE_INNER_R = 2.65;
const SPARK_COUNT = 56;
const CEILING_TICKS = 24;

const MARBLE_PALETTE = [
  0xff5a36, // OP-Z coral
  0xf5a623, // OP-Z amber
  0x2dd4bf, // mint
  0x38bdf8, // sky
  0xa3e635, // lime
  0xc084fc, // lilac
  0xf4f4f5, // ivory
] as const;

interface SparkItem {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
}

export class TombolaVaultScene implements VisualizerScene {
  readonly id = 'tombolavault' as const;
  readonly keyBinding = '5';
  readonly name = 'Tombola';
  readonly description =
    'Physics-driven marble tombola drum inside a Lidelsen-style OP-Z projection chamber (VR/AR ready)';
  readonly supportsNativeXr = true;

  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  private readonly worldRoot = new THREE.Group();
  private chamberMesh: THREE.Mesh;

  // Architectural chamber & Lidelsen ceiling projection
  private ribMat: THREE.MeshStandardMaterial;
  private ceilingRings: Array<{ mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial }> = [];
  private ceilingTicks: THREE.Mesh[] = [];
  private ceilingTickMat: THREE.MeshBasicMaterial;
  private ceilingWashMat: THREE.MeshBasicMaterial;
  private leadBeamGroup = new THREE.Group();
  private leadBeamMat: THREE.MeshBasicMaterial;
  private floorSubRings: THREE.Mesh[] = [];
  private floorSubMat: THREE.MeshBasicMaterial;
  private smokeConeMat: THREE.MeshBasicMaterial;
  private smokeConeMesh: THREE.Mesh;

  // Tombola drum + gyroscope gimbals
  private drumGroup = new THREE.Group();
  private drumWireMat: THREE.MeshBasicMaterial;
  private gimbalRings: THREE.Mesh[] = [];
  private gimbalTargetRot = [
    new THREE.Euler(0.35, 0.2, 0),
    new THREE.Euler(-0.4, 0.8, 0.3),
    new THREE.Euler(0.7, -0.4, -0.5),
  ];

  // Marble physics (in drumGroup local space)
  private marbleMesh: THREE.InstancedMesh;
  private marbleMat: THREE.MeshStandardMaterial;
  private marbleDummy = new THREE.Object3D();
  private pos = new Float32Array(MARBLE_COUNT * 3);
  private vel = new Float32Array(MARBLE_COUNT * 3);
  private radius = new Float32Array(MARBLE_COUNT);
  private colorGroup = new Uint8Array(MARBLE_COUNT);
  private marbleFlash = new Float32Array(MARBLE_COUNT);
  private baseColorObjs = MARBLE_PALETTE.map((hex) => new THREE.Color(hex));
  private tempColor = new THREE.Color();

  // Collision spark pool (worldRoot space)
  private sparkMesh: THREE.InstancedMesh;
  private sparkDummy = new THREE.Object3D();
  private sparks: SparkItem[] = [];
  private sparkCursor = 0;

  // Dynamics & CC state
  private drumAngle = 0;
  private drumBaseSpin = 0.9;
  private drumExtraSpin = 0;
  private spinDirection = 1;
  private gravityStrength = 14.5;
  private camOrbitSpeed = 0.24;
  private camDistScale = 1.0;
  private beamIntensity = 1.0;

  private ribStrobe = 0;
  private bassPulse = 0;
  private tickFlash = 0;
  private conePulse = 0;
  private targetHue = 0.52;
  private currentHue = 0.52;
  private leadTargetAzimuth = 0;
  private leadAzimuth = 0;
  private leadHue = 0.06;
  private xrMode: XrSessionMode = 'none';
  private tapeSpeed = 1.0;

  private disposables: Array<{ dispose(): void }> = [];

  constructor() {
    this.scene.background = new THREE.Color(0x080a0f);
    this.scene.fog = new THREE.FogExp2(0x080a0f, 0.018);

    this.camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 160);
    this.camera.position.set(0, 3.4, 15.5);
    this.camera.lookAt(0, 1.5, 0);

    const ambient = new THREE.AmbientLight(0xcbd5e1, 0.42);
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.9);
    keyLight.position.set(8, 16, 12);
    const upLight = new THREE.PointLight(0x38bdf8, 4.5, 28);
    upLight.position.set(0, -4.5, 0);
    const rimLight = new THREE.DirectionalLight(0xff6b4a, 1.15);
    rimLight.position.set(-12, 6, -10);
    this.worldRoot.add(ambient, keyLight, upLight, rimLight);

    // 1. Matte-graphite Swedish architectural cube chamber + edge ribs
    const chamberGeo = new THREE.BoxGeometry(28, 22, 28);
    const chamberMat = new THREE.MeshStandardMaterial({
      color: 0x0c0f16,
      roughness: 0.92,
      metalness: 0.15,
      side: THREE.BackSide,
    });
    this.chamberMesh = new THREE.Mesh(chamberGeo, chamberMat);
    this.chamberMesh.position.y = 4.5;
    this.worldRoot.add(this.chamberMesh);
    this.disposables.push(chamberGeo, chamberMat);

    this.ribMat = new THREE.MeshStandardMaterial({
      color: 0x2a3140,
      emissive: 0xe2e8f0,
      emissiveIntensity: 0.08,
      roughness: 0.35,
      metalness: 0.6,
    });
    const pillarGeo = new THREE.BoxGeometry(0.18, 22, 0.18);
    this.disposables.push(this.ribMat, pillarGeo);
    const corners: Array<[number, number]> = [
      [-13.8, -13.8],
      [13.8, -13.8],
      [-13.8, 13.8],
      [13.8, 13.8],
      [-13.8, 0],
      [13.8, 0],
      [0, -13.8],
      [0, 13.8],
    ];
    for (const [cx, cz] of corners) {
      const p = new THREE.Mesh(pillarGeo, this.ribMat);
      p.position.set(cx, 4.5, cz);
      this.worldRoot.add(p);
    }

    // 2. Projector plinth & floor sub-woofer rings
    const plinthGeo = new THREE.CylinderGeometry(2.4, 3.1, 0.9, 16);
    const plinthMat = new THREE.MeshStandardMaterial({
      color: 0x161b24,
      roughness: 0.4,
      metalness: 0.75,
    });
    const plinth = new THREE.Mesh(plinthGeo, plinthMat);
    plinth.position.y = -6.0;
    this.worldRoot.add(plinth);
    this.disposables.push(plinthGeo, plinthMat);

    this.floorSubMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.45,
      side: THREE.DoubleSide,
    });
    this.disposables.push(this.floorSubMat);
    for (let i = 0; i < 3; i++) {
      const rGeo = new THREE.RingGeometry(3.6 + i * 1.4, 3.74 + i * 1.4, 48);
      rGeo.rotateX(-Math.PI / 2);
      const rMesh = new THREE.Mesh(rGeo, this.floorSubMat);
      rMesh.position.y = -6.42;
      this.worldRoot.add(rMesh);
      this.floorSubRings.push(rMesh);
      this.disposables.push(rGeo);
    }

    // Volumetric Lidelsen smoke-cone upward projection beam
    const coneGeo = new THREE.CylinderGeometry(9.5, 1.15, 20.5, 32, 1, true);
    this.smokeConeMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.08,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.smokeConeMesh = new THREE.Mesh(coneGeo, this.smokeConeMat);
    this.smokeConeMesh.position.y = 4.4;
    this.worldRoot.add(this.smokeConeMesh);
    this.disposables.push(coneGeo, this.smokeConeMat);

    // 3. Lidelsen overhead ceiling projection rings, wash & radial ticks
    this.ceilingWashMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.14,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const washGeo = new THREE.CircleGeometry(12.5, 48);
    washGeo.rotateX(Math.PI / 2);
    const washMesh = new THREE.Mesh(washGeo, this.ceilingWashMat);
    washMesh.position.y = 15.42;
    this.worldRoot.add(washMesh);
    this.disposables.push(this.ceilingWashMat, washGeo);

    for (let i = 0; i < 4; i++) {
      const ringGeo = new THREE.RingGeometry(2.2 + i * 2.2, 2.38 + i * 2.2, 64);
      ringGeo.rotateX(Math.PI / 2);
      const mat = new THREE.MeshBasicMaterial({
        color: i % 2 === 0 ? 0x38bdf8 : 0xff5a36,
        transparent: true,
        opacity: 0.5,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(ringGeo, mat);
      mesh.position.y = 15.38 - i * 0.02;
      this.worldRoot.add(mesh);
      this.ceilingRings.push({ mesh, mat });
      this.disposables.push(ringGeo, mat);
    }

    const tickGeo = new THREE.BoxGeometry(0.12, 0.04, 0.9);
    this.ceilingTickMat = new THREE.MeshBasicMaterial({
      color: 0xfef08a,
      transparent: true,
      opacity: 0.35,
      blending: THREE.AdditiveBlending,
    });
    this.disposables.push(tickGeo, this.ceilingTickMat);
    for (let i = 0; i < CEILING_TICKS; i++) {
      const tick = new THREE.Mesh(tickGeo, this.ceilingTickMat);
      const a = (i / CEILING_TICKS) * Math.PI * 2;
      tick.position.set(Math.cos(a) * 10.2, 15.36, Math.sin(a) * 10.2);
      tick.rotation.y = -a + Math.PI / 2;
      this.worldRoot.add(tick);
      this.ceilingTicks.push(tick);
    }

    // Lead pitch projection beam arc on ceiling
    const beamArcGeo = new THREE.RingGeometry(4.6, 8.8, 24, 1, -0.22, 0.44);
    beamArcGeo.rotateX(Math.PI / 2);
    this.leadBeamMat = new THREE.MeshBasicMaterial({
      color: 0xff5a36,
      transparent: true,
      opacity: 0.65,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    const beamArc = new THREE.Mesh(beamArcGeo, this.leadBeamMat);
    beamArc.position.y = 15.34;
    this.leadBeamGroup.add(beamArc);
    this.worldRoot.add(this.leadBeamGroup);
    this.disposables.push(beamArcGeo, this.leadBeamMat);

    // 4. Central Virtual Tombola Drum + 6 internal lifter baffles + 3 gimbal rings
    this.drumGroup.position.set(0, 0.7, 0);
    this.worldRoot.add(this.drumGroup);

    const drumCylGeo = new THREE.CylinderGeometry(
      DRUM_RADIUS,
      DRUM_RADIUS,
      DRUM_HALF_DEPTH * 2,
      16,
      1,
      true,
    );
    drumCylGeo.rotateX(Math.PI / 2);
    const drumGlassMat = new THREE.MeshPhysicalMaterial({
      color: 0xe2e8f0,
      transparent: true,
      opacity: 0.14,
      roughness: 0.15,
      metalness: 0.1,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const drumMesh = new THREE.Mesh(drumCylGeo, drumGlassMat);
    this.drumGroup.add(drumMesh);
    this.disposables.push(drumCylGeo, drumGlassMat);

    this.drumWireMat = new THREE.MeshBasicMaterial({
      color: 0x7dd3fc,
      wireframe: true,
      transparent: true,
      opacity: 0.28,
    });
    const wireDrum = new THREE.Mesh(drumCylGeo, this.drumWireMat);
    this.drumGroup.add(wireDrum);
    this.disposables.push(this.drumWireMat);

    const rimGeo = new THREE.TorusGeometry(DRUM_RADIUS + 0.04, 0.08, 12, 48);
    const rimMat = new THREE.MeshStandardMaterial({
      color: 0xd4d4d8,
      metalness: 0.85,
      roughness: 0.22,
    });
    const rimFront = new THREE.Mesh(rimGeo, rimMat);
    rimFront.position.z = DRUM_HALF_DEPTH;
    const rimBack = new THREE.Mesh(rimGeo, rimMat);
    rimBack.position.z = -DRUM_HALF_DEPTH;
    this.drumGroup.add(rimFront, rimBack);
    this.disposables.push(rimGeo, rimMat);

    // 6 internal lifter baffles
    const baffleW = DRUM_RADIUS - BAFFLE_INNER_R;
    const baffleGeo = new THREE.BoxGeometry(baffleW, 0.1, DRUM_HALF_DEPTH * 1.94);
    const baffleMat = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      metalness: 0.6,
      roughness: 0.35,
      transparent: true,
      opacity: 0.65,
    });
    this.disposables.push(baffleGeo, baffleMat);
    for (let b = 0; b < BAFFLE_COUNT; b++) {
      const a = (b / BAFFLE_COUNT) * Math.PI * 2;
      const midR = (BAFFLE_INNER_R + DRUM_RADIUS) * 0.5;
      const baffle = new THREE.Mesh(baffleGeo, baffleMat);
      baffle.position.set(Math.cos(a) * midR, Math.sin(a) * midR, 0);
      baffle.rotation.z = a;
      this.drumGroup.add(baffle);
    }

    // 3 outer gyroscope gimbal rings
    for (let g = 0; g < 3; g++) {
      const gGeo = new THREE.TorusGeometry(4.75 + g * 0.55, 0.055, 10, 64);
      const gMat = new THREE.MeshStandardMaterial({
        color: g === 0 ? 0xff5a36 : g === 1 ? 0x2dd4bf : 0xf5a623,
        emissive: g === 0 ? 0xff5a36 : g === 1 ? 0x2dd4bf : 0xf5a623,
        emissiveIntensity: 0.35,
        metalness: 0.7,
        roughness: 0.25,
      });
      const gMesh = new THREE.Mesh(gGeo, gMat);
      gMesh.position.copy(this.drumGroup.position);
      gMesh.rotation.copy(this.gimbalTargetRot[g]);
      this.worldRoot.add(gMesh);
      this.gimbalRings.push(gMesh);
      this.disposables.push(gGeo, gMat);
    }

    // 5. 180 Glossy Marbles inside drumGroup
    const marbleGeo = new THREE.SphereGeometry(1, 16, 12);
    this.marbleMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.16,
      metalness: 0.18,
    });
    this.marbleMesh = new THREE.InstancedMesh(marbleGeo, this.marbleMat, MARBLE_COUNT);
    this.marbleMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.drumGroup.add(this.marbleMesh);
    this.disposables.push(marbleGeo, this.marbleMat);

    this.initMarbles();

    // 6. Collision spark pool (worldRoot space)
    const sparkGeo = new THREE.OctahedronGeometry(0.11, 0);
    const sparkMat = new THREE.MeshBasicMaterial({
      color: 0xfef08a,
      blending: THREE.AdditiveBlending,
      transparent: true,
      opacity: 0.9,
    });
    this.sparkMesh = new THREE.InstancedMesh(sparkGeo, sparkMat, SPARK_COUNT);
    this.sparkMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.worldRoot.add(this.sparkMesh);
    this.disposables.push(sparkGeo, sparkMat);

    for (let i = 0; i < SPARK_COUNT; i++) {
      this.sparks.push({
        active: false,
        x: 0,
        y: -30,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        life: 0,
        maxLife: 0.4,
      });
      this.sparkDummy.position.set(0, -30, 0);
      this.sparkDummy.scale.setScalar(0.001);
      this.sparkDummy.updateMatrix();
      this.sparkMesh.setMatrixAt(i, this.sparkDummy.matrix);
    }

    this.scene.add(this.worldRoot);
  }

  private initMarbles(): void {
    for (let i = 0; i < MARBLE_COUNT; i++) {
      const r = 0.17 + (i % 4) * 0.025;
      this.radius[i] = r;
      const angle = (i * 2.39996) % (Math.PI * 2);
      const rad = Math.sqrt((i + 0.5) / MARBLE_COUNT) * (DRUM_RADIUS - 0.65);
      this.pos[i * 3] = Math.cos(angle) * rad;
      this.pos[i * 3 + 1] = Math.sin(angle) * rad;
      this.pos[i * 3 + 2] = ((i % 7) / 6 - 0.5) * (DRUM_HALF_DEPTH * 1.4);
      this.vel[i * 3] = (Math.random() - 0.5) * 1.2;
      this.vel[i * 3 + 1] = (Math.random() - 0.5) * 1.2;
      this.vel[i * 3 + 2] = (Math.random() - 0.5) * 0.8;

      const cIdx = i % MARBLE_PALETTE.length;
      this.colorGroup[i] = cIdx;
      this.marbleMesh.setColorAt(i, this.baseColorObjs[cIdx]);
    }
    if (this.marbleMesh.instanceColor) {
      this.marbleMesh.instanceColor.needsUpdate = true;
    }
    this.syncMarbleMatrices();
  }

  private spawnWorldSpark(localX: number, localY: number, localZ: number, burstSpeed = 3.5): void {
    const s = this.sparks[this.sparkCursor];
    this.sparkCursor = (this.sparkCursor + 1) % SPARK_COUNT;
    const cosA = Math.cos(this.drumAngle);
    const sinA = Math.sin(this.drumAngle);
    s.active = true;
    s.x = localX * cosA - localY * sinA + this.drumGroup.position.x;
    s.y = localX * sinA + localY * cosA + this.drumGroup.position.y;
    s.z = localZ + this.drumGroup.position.z;
    s.vx = (Math.random() - 0.5) * burstSpeed;
    s.vy = (Math.random() - 0.2) * burstSpeed;
    s.vz = (Math.random() - 0.5) * burstSpeed;
    s.life = 0;
    s.maxLife = 0.28 + Math.random() * 0.24;
  }

  onResize(width: number, height: number): void {
    this.camera.aspect = width / Math.max(1, height);
    this.camera.updateProjectionMatrix();
  }

  onNote(event: MidiNoteEvent): void {
    if (event.type !== 'noteon') return;
    const vel = Math.max(0.2, Math.min(1, event.velocity));

    switch (event.channel) {
      case 1: {
        // Kick: upward world-space pop impulse launching marbles + volumetric cone pulse
        this.conePulse = Math.min(1.5, this.conePulse + 1.0 * vel);
        const cosA = Math.cos(-this.drumAngle);
        const sinA = Math.sin(-this.drumAngle);
        const worldUpImpulse = 7.2 * vel;
        const lx = -worldUpImpulse * sinA;
        const ly = worldUpImpulse * cosA;
        for (let i = 0; i < MARBLE_COUNT; i++) {
          this.vel[i * 3] += lx + (Math.random() - 0.5) * 1.4;
          this.vel[i * 3 + 1] += ly + (Math.random() - 0.5) * 1.4;
          this.vel[i * 3 + 2] += (Math.random() - 0.5) * 1.6;
        }
        break;
      }
      case 2: {
        // Snare: sharp rotational torque kick on drum + architectural rib strobe
        if (event.note % 3 === 0) {
          this.spinDirection *= -1;
        }
        this.drumExtraSpin += this.spinDirection * (3.8 + 2.8 * vel);
        this.ribStrobe = Math.min(1.6, this.ribStrobe + 1.15 * vel);
        break;
      }
      case 3: {
        // Perc: bright collision spark bursts + radial ceiling gauge ticks
        this.tickFlash = Math.min(1.4, this.tickFlash + 1.0 * vel);
        for (let k = 0; k < 6; k++) {
          const idx = (event.note * 13 + k * 29) % MARBLE_COUNT;
          this.spawnWorldSpark(
            this.pos[idx * 3],
            this.pos[idx * 3 + 1],
            this.pos[idx * 3 + 2],
            5.0,
          );
          this.marbleFlash[idx] = 1.0;
        }
        break;
      }
      case 4: {
        // Sample: swirling tangential cyclone vortex impulse inside the drum
        const dir = event.note % 2 === 0 ? 1 : -1;
        for (let i = 0; i < MARBLE_COUNT; i++) {
          const x = this.pos[i * 3];
          const y = this.pos[i * 3 + 1];
          const len = Math.max(0.25, Math.hypot(x, y));
          const tx = (-y / len) * dir;
          const ty = (x / len) * dir;
          this.vel[i * 3] += tx * (6.2 * vel);
          this.vel[i * 3 + 1] += ty * (6.2 * vel);
        }
        break;
      }
      case 5: {
        // Bass: floor sub-woofer rings, drum wireframe glow & beam opacity pulse
        this.bassPulse = Math.min(1.5, this.bassPulse + 0.95 * vel);
        break;
      }
      case 6: {
        // Lead: sweep ceiling projection beam azimuth & hue by pitch
        const pitchNorm = (event.note % 24) / 23;
        this.leadTargetAzimuth = pitchNorm * Math.PI * 2;
        this.leadHue = (pitchNorm + 0.04) % 1;
        break;
      }
      case 7: {
        // Arp: flash and briefly enlarge a pitch-selected color group of marbles
        const targetGroup = event.note % MARBLE_PALETTE.length;
        for (let i = 0; i < MARBLE_COUNT; i++) {
          if (this.colorGroup[i] === targetGroup) {
            this.marbleFlash[i] = Math.max(this.marbleFlash[i], 0.95 * vel);
          }
        }
        break;
      }
      case 8: {
        // Chord: tilt the 3 outer gimbal rings & shift ceiling projection wash hue
        this.targetHue = (event.note % 12) / 12;
        for (let g = 0; g < 3; g++) {
          this.gimbalTargetRot[g].set(
            ((event.note * (g + 2)) % 11) * 0.35 - 1.5,
            ((event.note * (g + 3)) % 13) * 0.45,
            ((event.note * (g + 1)) % 7) * 0.32 - 0.9,
          );
        }
        break;
      }
      default:
        break;
    }
  }

  onCC(event: MidiCCEvent): void {
    if (event.cc === 1) {
      this.drumBaseSpin = 0.2 + event.value * 3.0;
    } else if (event.cc === 2) {
      // 0 = zero-G floating marble cloud, 1 = heavy 24 m/s^2 gravity
      this.gravityStrength = event.value * 24.0;
    } else if (event.cc === 3) {
      this.camOrbitSpeed = 0.06 + event.value * 0.65;
      this.camDistScale = 0.8 + (1 - event.value) * 0.42;
    } else if (event.cc === 4) {
      this.beamIntensity = 0.2 + event.value * 1.6;
    }
  }

  onMuteChange(mutes: MuteSnapshot): void {
    this.sparkMesh.visible = !mutes.drumsMuted;
    for (const t of this.ceilingTicks) {
      t.visible = !mutes.drumsMuted;
    }
    if (mutes.drumsMuted) {
      this.conePulse = 0;
      this.ribStrobe = 0;
      this.tickFlash = 0;
      this.drumExtraSpin = 0;
    }

    this.leadBeamGroup.visible = !mutes.synthsMuted;
    for (const r of this.floorSubRings) {
      r.visible = !mutes.synthsMuted;
    }
    if (mutes.synthsMuted) {
      this.bassPulse = 0;
      this.marbleFlash.fill(0);
    }
  }

  setXrMode(mode: XrSessionMode): void {
    this.xrMode = mode;
    if (mode === 'ar') {
      this.scene.background = null;
      this.scene.fog = null;
      this.chamberMesh.visible = false;
      this.worldRoot.scale.setScalar(0.2);
      this.worldRoot.position.set(0, 1.35, -2.5);
    } else if (mode === 'vr') {
      this.scene.background = new THREE.Color(0x080a0f);
      this.scene.fog = new THREE.FogExp2(0x080a0f, 0.024);
      this.chamberMesh.visible = true;
      this.worldRoot.scale.setScalar(0.32);
      this.worldRoot.position.set(0, 1.25, -3.2);
    } else {
      this.scene.background = new THREE.Color(0x080a0f);
      this.scene.fog = new THREE.FogExp2(0x080a0f, 0.018);
      this.chamberMesh.visible = true;
      this.worldRoot.scale.setScalar(1);
      this.worldRoot.position.set(0, 0, 0);
    }
  }

  onTape(tape: TapeSnapshot): void {
    this.tapeSpeed = tape.speed;
  }

  update(dt: number, elapsed: number): void {
    const clampedDt = Math.min(0.033, Math.max(0, dt));
    const dirSign = Math.abs(this.tapeSpeed) < 0.02 ? 0 : Math.sign(this.tapeSpeed);
    const frozen = clampedDt < 0.0001 || dirSign === 0;

    if (!frozen) {
      // Drum spin
      this.drumExtraSpin *= Math.exp(-3.4 * clampedDt);
      const angularVel =
        this.drumBaseSpin * this.spinDirection * dirSign + this.drumExtraSpin * dirSign;
      this.drumAngle += angularVel * clampedDt;
      this.drumGroup.rotation.z = this.drumAngle;

      // Gimbal ring smooth orientation
      for (let g = 0; g < 3; g++) {
        const ring = this.gimbalRings[g];
        const tgt = this.gimbalTargetRot[g];
        ring.rotation.x += (tgt.x - ring.rotation.x) * Math.min(1, clampedDt * 3.5);
        ring.rotation.y +=
          (tgt.y + elapsed * (0.18 + g * 0.09) - ring.rotation.y) * Math.min(1, clampedDt * 2.5);
        ring.rotation.z += (tgt.z - ring.rotation.z) * Math.min(1, clampedDt * 3.5);
      }

      // Physics substeps (2x, strictly positive dt)
      const subDt = clampedDt * 0.5;
      this.stepMarblePhysics(subDt);
      this.stepMarblePhysics(subDt);

      // Decay marble flash & update colors
      let colorDirty = false;
      for (let i = 0; i < MARBLE_COUNT; i++) {
        if (this.marbleFlash[i] > 0) {
          this.marbleFlash[i] = Math.max(0, this.marbleFlash[i] - clampedDt * 2.4);
          const base = this.baseColorObjs[this.colorGroup[i]];
          this.tempColor.copy(base).lerp(this.baseColorObjs[6], this.marbleFlash[i] * 0.85);
          this.marbleMesh.setColorAt(i, this.tempColor);
          colorDirty = true;
        }
      }
      if (colorDirty && this.marbleMesh.instanceColor) {
        this.marbleMesh.instanceColor.needsUpdate = true;
      }

      // Update sparks
      for (let i = 0; i < SPARK_COUNT; i++) {
        const s = this.sparks[i];
        if (!s.active) continue;
        s.life += clampedDt;
        if (s.life >= s.maxLife) {
          s.active = false;
          this.sparkDummy.position.set(0, -30, 0);
          this.sparkDummy.scale.setScalar(0.001);
        } else {
          s.vy -= 6.0 * clampedDt;
          s.x += s.vx * clampedDt;
          s.y += s.vy * clampedDt;
          s.z += s.vz * clampedDt;
          const fade = 1 - s.life / s.maxLife;
          this.sparkDummy.position.set(s.x, s.y, s.z);
          this.sparkDummy.scale.setScalar(0.5 + fade * 1.1);
          this.sparkDummy.rotation.set(elapsed * 8 + i, elapsed * 5, 0);
        }
        this.sparkDummy.updateMatrix();
        this.sparkMesh.setMatrixAt(i, this.sparkDummy.matrix);
      }
      this.sparkMesh.instanceMatrix.needsUpdate = true;

      // Chamber & Lidelsen projection lighting
      this.ribStrobe = Math.max(0, this.ribStrobe - clampedDt * 5.2);
      this.bassPulse = Math.max(0, this.bassPulse - clampedDt * 2.8);
      this.tickFlash = Math.max(0, this.tickFlash - clampedDt * 3.8);
      this.conePulse = Math.max(0, this.conePulse - clampedDt * 3.2);

      this.currentHue += (this.targetHue - this.currentHue) * Math.min(1, clampedDt * 2.5);
      this.leadAzimuth += (this.leadTargetAzimuth - this.leadAzimuth) * Math.min(1, clampedDt * 8.0);
    }

    this.syncMarbleMatrices();

    this.ribMat.emissiveIntensity = 0.06 + this.ribStrobe * 1.6;
    this.drumWireMat.opacity = 0.2 + this.bassPulse * 0.42;

    this.smokeConeMat.color.setHSL(this.currentHue, 0.78, 0.56);
    this.smokeConeMat.opacity = (0.06 + this.conePulse * 0.1 + this.bassPulse * 0.06) * this.beamIntensity;
    this.smokeConeMesh.rotation.y = elapsed * 0.35;

    this.ceilingWashMat.color.setHSL(this.currentHue, 0.75, 0.52);
    this.ceilingWashMat.opacity = (0.1 + this.bassPulse * 0.14) * this.beamIntensity;

    this.floorSubMat.color.setHSL(this.currentHue, 0.8, 0.58);
    this.floorSubMat.opacity = 0.3 + this.bassPulse * 0.55;
    for (let i = 0; i < this.floorSubRings.length; i++) {
      const s = 1 + this.bassPulse * (0.06 + i * 0.03);
      this.floorSubRings[i].scale.setScalar(s);
    }

    for (let i = 0; i < this.ceilingRings.length; i++) {
      const entry = this.ceilingRings[i];
      const pulse = 1 + Math.sin(elapsed * 2.2 - i * 0.8) * 0.04 + this.bassPulse * 0.08;
      entry.mesh.scale.setScalar(pulse);
      entry.mat.opacity = (0.32 + this.conePulse * 0.35) * this.beamIntensity;
      entry.mat.color.setHSL((this.currentHue + i * 0.12) % 1, 0.85, 0.58);
    }

    this.ceilingTickMat.opacity = (0.2 + this.tickFlash * 0.75) * this.beamIntensity;
    for (let i = 0; i < this.ceilingTicks.length; i++) {
      const t = this.ceilingTicks[i];
      t.scale.z = 1 + this.tickFlash * 0.85;
    }

    this.leadBeamGroup.rotation.y = this.leadAzimuth;
    this.leadBeamMat.color.setHSL(this.leadHue, 0.9, 0.6);
    this.leadBeamMat.opacity = (0.35 + this.conePulse * 0.45) * this.beamIntensity;

    if (this.xrMode === 'none') {
      // Orbiting camera on desktop
      const orbit = elapsed * this.camOrbitSpeed;
      const dist = 14.8 * this.camDistScale;
      this.camera.position.set(
        Math.sin(orbit) * dist,
        2.6 + Math.sin(elapsed * 0.32) * 2.2,
        Math.cos(orbit) * dist,
      );
      this.camera.lookAt(0, 1.4, 0);
    }
  }

  private stepMarblePhysics(dt: number): void {
    // Rotate world gravity (0, -g, 0) into drum's local coordinate frame
    const cosA = Math.cos(-this.drumAngle);
    const sinA = Math.sin(-this.drumAngle);
    const gx = -this.gravityStrength * sinA;
    const gy = this.gravityStrength * -cosA;

    const maxSpeed = 24;
    const drag = Math.exp(-0.32 * dt);

    for (let i = 0; i < MARBLE_COUNT; i++) {
      const idx = i * 3;
      const r = this.radius[i];
      let vx = this.vel[idx] * drag + gx * dt;
      let vy = this.vel[idx + 1] * drag + gy * dt;
      let vz = this.vel[idx + 2] * drag;

      // Clamp velocity
      const spd = Math.hypot(vx, vy, vz);
      if (!Number.isFinite(spd)) {
        vx = 0;
        vy = 0;
        vz = 0;
      } else if (spd > maxSpeed) {
        const s = maxSpeed / spd;
        vx *= s;
        vy *= s;
        vz *= s;
      }

      let px = this.pos[idx] + vx * dt;
      let py = this.pos[idx + 1] + vy * dt;
      let pz = this.pos[idx + 2] + vz * dt;

      if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) {
        px = 0;
        py = 0;
        pz = 0;
      }

      // End-cap bounds (z)
      const zLimit = DRUM_HALF_DEPTH - r;
      if (pz > zLimit) {
        pz = zLimit;
        vz = -Math.abs(vz) * 0.72;
      } else if (pz < -zLimit) {
        pz = -zLimit;
        vz = Math.abs(vz) * 0.72;
      }

      // Outer cylinder radial wall
      const distR = Math.hypot(px, py);
      const maxR = DRUM_RADIUS - r;
      if (distR > maxR && distR > 1e-5) {
        const nx = px / distR;
        const ny = py / distR;
        px = nx * maxR;
        py = ny * maxR;
        const vn = vx * nx + vy * ny;
        if (vn > 0) {
          vx -= 1.68 * vn * nx;
          vy -= 1.68 * vn * ny;
          if (vn > 6.5 && Math.random() < 0.14) {
            this.spawnWorldSpark(px, py, pz, 2.8);
          }
        }
      }

      // 6 internal radial lifter baffles (BAFFLE_INNER_R..DRUM_RADIUS)
      const curR = Math.hypot(px, py);
      if (curR > BAFFLE_INNER_R - r) {
        const halfThick = 0.05 + r;
        for (let b = 0; b < BAFFLE_COUNT; b++) {
          const a = (b / BAFFLE_COUNT) * Math.PI * 2;
          const bx = Math.cos(a);
          const by = Math.sin(a);
          const projR = px * bx + py * by;
          if (projR >= BAFFLE_INNER_R - r && projR <= DRUM_RADIUS) {
            // Signed perpendicular distance to baffle plane
            const perp = -px * by + py * bx;
            if (Math.abs(perp) < halfThick) {
              const sign = perp >= 0 ? 1 : -1;
              const nx = -by * sign;
              const ny = bx * sign;
              const push = halfThick - Math.abs(perp);
              px += nx * push;
              py += ny * push;
              const vn = vx * nx + vy * ny;
              if (vn < 0) {
                vx -= 1.62 * vn * nx;
                vy -= 1.62 * vn * ny;
              }
            }
          }
        }
      }

      this.pos[idx] = px;
      this.pos[idx + 1] = py;
      this.pos[idx + 2] = pz;
      this.vel[idx] = vx;
      this.vel[idx + 1] = vy;
      this.vel[idx + 2] = vz;
    }

    // Pairwise marble-marble elastic collisions
    for (let i = 0; i < MARBLE_COUNT; i++) {
      const i3 = i * 3;
      const ri = this.radius[i];
      for (let j = i + 1; j < MARBLE_COUNT; j++) {
        const j3 = j * 3;
        const minDist = ri + this.radius[j];
        const dx = this.pos[j3] - this.pos[i3];
        if (Math.abs(dx) > minDist) continue;
        const dy = this.pos[j3 + 1] - this.pos[i3 + 1];
        if (Math.abs(dy) > minDist) continue;
        const dz = this.pos[j3 + 2] - this.pos[i3 + 2];
        const distSq = dx * dx + dy * dy + dz * dz;
        if (distSq >= minDist * minDist || distSq < 1e-8) continue;

        const dist = Math.sqrt(distSq);
        const nx = dx / dist;
        const ny = dy / dist;
        const nz = dz / dist;
        const overlap = (minDist - dist) * 0.5;

        this.pos[i3] -= nx * overlap;
        this.pos[i3 + 1] -= ny * overlap;
        this.pos[i3 + 2] -= nz * overlap;
        this.pos[j3] += nx * overlap;
        this.pos[j3 + 1] += ny * overlap;
        this.pos[j3 + 2] += nz * overlap;

        const rvx = this.vel[j3] - this.vel[i3];
        const rvy = this.vel[j3 + 1] - this.vel[i3 + 1];
        const rvz = this.vel[j3 + 2] - this.vel[i3 + 2];
        const relVelN = rvx * nx + rvy * ny + rvz * nz;

        if (relVelN < 0) {
          const jImp = -(1 + 0.72) * relVelN * 0.5;
          this.vel[i3] -= jImp * nx;
          this.vel[i3 + 1] -= jImp * ny;
          this.vel[i3 + 2] -= jImp * nz;
          this.vel[j3] += jImp * nx;
          this.vel[j3 + 1] += jImp * ny;
          this.vel[j3 + 2] += jImp * nz;

          if (-relVelN > 8.0 && Math.random() < 0.08) {
            this.spawnWorldSpark(
              (this.pos[i3] + this.pos[j3]) * 0.5,
              (this.pos[i3 + 1] + this.pos[j3 + 1]) * 0.5,
              (this.pos[i3 + 2] + this.pos[j3 + 2]) * 0.5,
              3.2,
            );
          }
        }
      }
    }
  }

  private syncMarbleMatrices(): void {
    for (let i = 0; i < MARBLE_COUNT; i++) {
      const idx = i * 3;
      const scale = this.radius[i] * (1 + this.marbleFlash[i] * 0.42);
      this.marbleDummy.position.set(this.pos[idx], this.pos[idx + 1], this.pos[idx + 2]);
      this.marbleDummy.scale.setScalar(scale);
      this.marbleDummy.updateMatrix();
      this.marbleMesh.setMatrixAt(i, this.marbleDummy.matrix);
    }
    this.marbleMesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    for (const d of this.disposables) {
      d.dispose();
    }
    this.marbleMesh.dispose();
    this.sparkMesh.dispose();
  }
}
