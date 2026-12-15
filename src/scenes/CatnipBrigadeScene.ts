import * as THREE from 'three';
import type { MidiCCEvent, MidiNoteEvent, TapeSnapshot } from '../midi/types';
import type { VisualizerScene, XrSessionMode } from './VisualizerScene';

const CATNIP_COUNT = 680;
const CLIPPING_COUNT = 160;
const POLLEN_COUNT = 72;
const LANE_XS = [-3.15, -1.05, 1.05, 3.15] as const;
const SCROLL_Z_MIN = -22;
const SCROLL_Z_MAX = 12;
const SCROLL_SPAN = SCROLL_Z_MAX - SCROLL_Z_MIN;

const SKY_VERT = /* glsl */ `
  varying vec3 vWorldDir;
  void main() {
    vWorldDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SKY_FRAG = /* glsl */ `
  precision highp float;
  varying vec3 vWorldDir;

  uniform float uTime;
  uniform float uArpHue;
  uniform float uArpEnergy;
  uniform float uArpFlow;
  uniform float uChordHue;
  uniform float uBassWarmth;

  vec3 softHue(float h) {
    return 0.52 + 0.36 * cos(6.2831853 * (h + vec3(0.0, 0.33, 0.67)));
  }

  void main() {
    vec3 dir = normalize(vWorldDir);
    float up = clamp(dir.y * 0.5 + 0.5, 0.0, 1.0);
    float horizonMask = smoothstep(-0.08, 0.52, dir.y) * (1.0 - smoothstep(0.45, 0.96, dir.y));

    vec3 deepTop = vec3(0.045, 0.06, 0.13);
    vec3 twilightMid = mix(vec3(0.08, 0.11, 0.22), softHue(uArpHue) * 0.32, 0.25 + uArpEnergy * 0.35);

    // Soft domain-warped liquid aurora ribbons
    float w1 = sin(dir.x * 3.1 + dir.z * 2.4 + uArpFlow * 0.65 + sin(dir.y * 4.2 - uTime * 0.25) * 0.9);
    float w2 = cos(dir.z * 3.8 - dir.x * 2.1 - uArpFlow * 0.45 + cos(dir.y * 5.0 + uTime * 0.22) * 0.8);
    float ribbon = smoothstep(-0.2, 0.95, sin(dir.y * 6.0 + w1 * 1.3 + w2 * 0.9 - uArpFlow * 0.8) * 0.5 + 0.5);
    float mist = 0.5 + 0.5 * sin(w1 * 1.4 - w2 * 1.1 + uTime * 0.18);

    vec3 pastelA = mix(softHue(uArpHue), vec3(0.55, 0.92, 0.84), 0.25);
    vec3 pastelB = mix(softHue(fract(uArpHue + 0.22)), vec3(0.84, 0.68, 0.98), 0.3);
    vec3 chordTint = softHue(uChordHue);

    vec3 sky = mix(twilightMid, deepTop, smoothstep(0.1, 0.85, max(0.0, dir.y)));
    float auroraStrength = (0.18 + uArpEnergy * 0.42) * horizonMask;
    sky += mix(pastelA, pastelB, mist) * ribbon * auroraStrength;
    sky += chordTint * (0.04 + uBassWarmth * 0.08) * (1.0 - smoothstep(0.0, 0.65, abs(dir.y)));

    // Gentle horizon mist
    vec3 horizonGlow = mix(vec3(0.07, 0.11, 0.18), pastelA * 0.35, 0.3 + uArpEnergy * 0.35);
    sky = mix(horizonGlow, sky, smoothstep(-0.08, 0.18, up - 0.42));

    gl_FragColor = vec4(clamp(sky, 0.0, 0.92), 1.0);
  }
`;

interface CatPreset {
  name: string;
  furHex: number;
  secondaryHex: number;
  earInnerHex: number;
  mowerHex: number;
  accessory: 'bandana' | 'tophat' | 'glasses' | 'stripedhat';
}

const CAT_PRESETS: readonly CatPreset[] = [
  {
    name: 'Ginger',
    furHex: 0xe57a29,
    secondaryHex: 0xfff7ed,
    earInnerHex: 0xf4a7b9,
    mowerHex: 0xe11d48,
    accessory: 'bandana',
  },
  {
    name: 'Tuxedo',
    furHex: 0x1e2028,
    secondaryHex: 0xf8fafc,
    earInnerHex: 0xf4a7b9,
    mowerHex: 0x0ea5e9,
    accessory: 'tophat',
  },
  {
    name: 'Calico',
    furHex: 0xfaf5ee,
    secondaryHex: 0xd97724,
    earInnerHex: 0xf4a7b9,
    mowerHex: 0x10b981,
    accessory: 'glasses',
  },
  {
    name: 'Lavender',
    furHex: 0xb8a9d9,
    secondaryHex: 0x6d5c94,
    earInnerHex: 0xf9a8d4,
    mowerHex: 0xf59e0b,
    accessory: 'stripedhat',
  },
];

interface CatRig {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  headGroup: THREE.Group;
  legL: THREE.Group;
  legR: THREE.Group;
  armL: THREE.Group;
  armR: THREE.Group;
  tailSegments: THREE.Group[];
  mowerGroup: THREE.Group;
  bladeMesh: THREE.Mesh;
  wheels: THREE.Mesh[];
  laneX: number;
  baseZ: number;
  stridePhase: number;
  hopVel: number;
  hopY: number;
  turbo: number;
  tiltImpulse: number;
}

interface ClippingParticle {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rot: number;
  vRot: number;
  life: number;
  maxLife: number;
}

export class CatnipBrigadeScene implements VisualizerScene {
  readonly id = 'catnipbrigade' as const;
  readonly keyBinding = '2';
  readonly name = 'Mow Meow';
  readonly description =
    'EyeToys-inspired cats pushing wide mowers through undulating catnip beds beneath a dreamy Arp aurora sky (VR/AR ready)';
  readonly supportsNativeXr = true;

  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;

  private readonly worldRoot = new THREE.Group();
  private readonly vrBackdropGroup = new THREE.Group();
  private readonly disposables: Array<{ dispose(): void }> = [];

  private readonly cats: CatRig[] = [];
  private readonly sleepyCatGroup = new THREE.Group();
  private readonly sleepyTail: THREE.Group;
  private readonly skyMat: THREE.ShaderMaterial;
  private readonly orbMat: THREE.MeshBasicMaterial;
  private readonly orbHaloMat: THREE.MeshBasicMaterial;
  private readonly lawnStripeMat: THREE.MeshStandardMaterial;

  // Instanced catnip stalks & blossom clusters
  private readonly catnipLeafMesh: THREE.InstancedMesh;
  private readonly catnipFlowerMesh: THREE.InstancedMesh;
  private readonly catnipDummy = new THREE.Object3D();
  private readonly nipX = new Float32Array(CATNIP_COUNT);
  private readonly nipZ = new Float32Array(CATNIP_COUNT);
  private readonly nipBaseScale = new Float32Array(CATNIP_COUNT);
  private readonly nipCut = new Float32Array(CATNIP_COUNT); // 0 = tall, 1 = cleanly mowed
  private readonly nipPhase = new Float32Array(CATNIP_COUNT);
  private readonly nipBaseColor = new THREE.Color(0x22c55e);
  private readonly nipRegrowColor = new THREE.Color(0x86efac);
  private readonly flowerBaseColor = new THREE.Color(0xc084fc);
  private readonly flowerGlowColor = new THREE.Color(0xf0abfc);
  private readonly tripColor = new THREE.Color();
  private readonly tempColor = new THREE.Color();
  private readonly skyFogTarget = new THREE.Color(0x101827);

  // Mowed grass/catnip clippings particles
  private readonly clippingMesh: THREE.InstancedMesh;
  private readonly clippingDummy = new THREE.Object3D();
  private readonly clippings: ClippingParticle[] = [];
  private clippingCursor = 0;

  // Arp firefly pollen motes
  private readonly pollenMesh: THREE.InstancedMesh;
  private readonly pollenDummy = new THREE.Object3D();
  private readonly pollenEnergy = new Float32Array(POLLEN_COUNT);

  // Dynamics & CC controls
  private xrMode: XrSessionMode = 'none';
  private marchSpeed = 3.4;
  private regrowthRate = 0.22;
  private bladeBoost = 0;
  private bassWarmth = 0;
  private chordBloom = 0;
  private chordHue = 0.78;
  private chordTripEnergy = 0;
  private chordTripPhase = 0;
  private chordTwistDir = 1;
  private leadShimmer = 0;
  private arpEnergy = 0.25;
  private arpHue = 0.56;
  private arpTargetHue = 0.56;
  private arpFlow = 0;
  private tapeSpeed = 1.0;

  private readonly camLookAt = new THREE.Vector3(0, 1.0, -1.2);

  constructor() {
    this.scene.background = new THREE.Color(0x101827);
    this.scene.fog = new THREE.FogExp2(0x101827, 0.02);

    this.camera = new THREE.PerspectiveCamera(48, 16 / 9, 0.1, 140);
    this.camera.position.set(5.8, 4.1, 8.8);
    this.camera.lookAt(this.camLookAt);

    const hemi = new THREE.HemisphereLight(0xc4b5fd, 0x164e34, 0.95);
    const sun = new THREE.DirectionalLight(0xfff1d6, 2.25);
    sun.position.set(7, 13, 6);
    const rim = new THREE.DirectionalLight(0x38bdf8, 0.9);
    rim.position.set(-9, 5, -10);
    this.worldRoot.add(hemi, sun, rim);

    // VR/Desktop backdrop: seamless soft psychedelic Arp aurora sky dome, rolling lawn, distant hill, sleepy cat
    const skyGeo = new THREE.SphereGeometry(64, 36, 24);
    this.skyMat = new THREE.ShaderMaterial({
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        uArpHue: { value: this.arpHue },
        uArpEnergy: { value: this.arpEnergy },
        uArpFlow: { value: 0 },
        uChordHue: { value: this.chordHue },
        uBassWarmth: { value: 0 },
      },
    });
    const skyDome = new THREE.Mesh(skyGeo, this.skyMat);
    this.vrBackdropGroup.add(skyDome);
    this.disposables.push(skyGeo, this.skyMat);

    const lawnGeo = new THREE.PlaneGeometry(42, 48);
    lawnGeo.rotateX(-Math.PI / 2);
    this.lawnStripeMat = new THREE.MeshStandardMaterial({
      color: 0x133324,
      roughness: 0.92,
      metalness: 0.04,
    });
    const lawn = new THREE.Mesh(lawnGeo, this.lawnStripeMat);
    lawn.position.set(0, -0.02, -4);
    this.vrBackdropGroup.add(lawn);
    this.disposables.push(lawnGeo, this.lawnStripeMat);

    // Horizon hill at -Z
    const hillGeo = new THREE.SphereGeometry(18, 28, 16, 0, Math.PI * 2, 0, Math.PI * 0.5);
    const hillMat = new THREE.MeshStandardMaterial({
      color: 0x112a21,
      roughness: 0.95,
      flatShading: true,
    });
    const hill = new THREE.Mesh(hillGeo, hillMat);
    hill.scale.set(1.6, 0.36, 0.95);
    hill.position.set(0, -1.2, -25);
    this.vrBackdropGroup.add(hill);
    this.disposables.push(hillGeo, hillMat);

    // Rising glowing moon/sun orb + soft Arp aura halo
    const orbGeo = new THREE.SphereGeometry(2.6, 24, 18);
    this.orbMat = new THREE.MeshBasicMaterial({
      color: 0xfde68a,
      transparent: true,
      opacity: 0.88,
    });
    const orb = new THREE.Mesh(orbGeo, this.orbMat);
    orb.position.set(0, 5.2, -31);
    this.vrBackdropGroup.add(orb);

    const orbHaloGeo = new THREE.RingGeometry(2.9, 5.4, 48);
    this.orbHaloMat = new THREE.MeshBasicMaterial({
      color: 0xa7f3d0,
      transparent: true,
      opacity: 0.25,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const orbHalo = new THREE.Mesh(orbHaloGeo, this.orbHaloMat);
    orbHalo.position.set(0, 5.2, -31.2);
    this.vrBackdropGroup.add(orbHalo);
    this.disposables.push(orbGeo, this.orbMat, orbHaloGeo, this.orbHaloMat);

    // Giant sleepy cat curled on the distant hill
    this.sleepyTail = this.buildSleepyHillCat();
    this.sleepyCatGroup.position.set(5.4, 4.1, -24.5);
    this.sleepyCatGroup.rotation.y = -0.45;
    this.vrBackdropGroup.add(this.sleepyCatGroup);

    this.worldRoot.add(this.vrBackdropGroup);

    // Subtle AR/Desktop mowing lane runner lines matching widened 2.10 lane grid (stays visible in AR!)
    const laneRailGeo = new THREE.PlaneGeometry(0.07, 18);
    laneRailGeo.rotateX(-Math.PI / 2);
    const laneRailMat = new THREE.MeshBasicMaterial({
      color: 0x4ade80,
      transparent: true,
      opacity: 0.22,
    });
    this.disposables.push(laneRailGeo, laneRailMat);
    for (const lx of [-4.2, -2.1, 0, 2.1, 4.2]) {
      const rail = new THREE.Mesh(laneRailGeo, laneRailMat);
      rail.position.set(lx, 0.005, -2.5);
      this.worldRoot.add(rail);
    }

    // Build 4 upright faceted EyeToys cats + wide push mowers all facing & mowing along -Z
    CAT_PRESETS.forEach((preset, idx) => {
      const rig = this.buildCatAndMowerRig(preset, idx);
      this.cats.push(rig);
      this.worldRoot.add(rig.root);
    });

    // Instanced catnip bed (emerald leaf tufts + lavender flower tops)
    const leafGeo = new THREE.ConeGeometry(0.16, 0.56, 5);
    leafGeo.translate(0, 0.28, 0);
    const leafMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.72,
      flatShading: true,
    });
    this.catnipLeafMesh = new THREE.InstancedMesh(leafGeo, leafMat, CATNIP_COUNT);
    this.catnipLeafMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

    const flowerGeo = new THREE.DodecahedronGeometry(0.088, 0);
    const flowerMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.5,
      emissive: 0x7e22ce,
      emissiveIntensity: 0.25,
      flatShading: true,
    });
    this.catnipFlowerMesh = new THREE.InstancedMesh(flowerGeo, flowerMat, CATNIP_COUNT);
    this.catnipFlowerMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

    this.worldRoot.add(this.catnipLeafMesh, this.catnipFlowerMesh);
    this.disposables.push(leafGeo, leafMat, flowerGeo, flowerMat);
    this.initCatnipField();

    // Green catnip clippings spraying out behind the mowers
    const clipGeo = new THREE.BoxGeometry(0.07, 0.03, 0.14);
    const clipMat = new THREE.MeshStandardMaterial({
      color: 0x4ade80,
      roughness: 0.6,
      flatShading: true,
    });
    this.clippingMesh = new THREE.InstancedMesh(clipGeo, clipMat, CLIPPING_COUNT);
    this.clippingMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.worldRoot.add(this.clippingMesh);
    this.disposables.push(clipGeo, clipMat);

    for (let i = 0; i < CLIPPING_COUNT; i++) {
      this.clippings.push({
        active: false,
        x: 0,
        y: -10,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        rot: 0,
        vRot: 0,
        life: 0,
        maxLife: 0.55,
      });
      this.clippingDummy.position.set(0, -10, 0);
      this.clippingDummy.scale.setScalar(0.001);
      this.clippingDummy.updateMatrix();
      this.clippingMesh.setMatrixAt(i, this.clippingDummy.matrix);
    }

    // Arp pollen sparkles floating above catnip rows
    const pollenGeo = new THREE.OctahedronGeometry(0.055, 0);
    const pollenMat = new THREE.MeshBasicMaterial({
      color: 0xfef08a,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
    });
    this.pollenMesh = new THREE.InstancedMesh(pollenGeo, pollenMat, POLLEN_COUNT);
    this.pollenMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.worldRoot.add(this.pollenMesh);
    this.disposables.push(pollenGeo, pollenMat);

    this.scene.add(this.worldRoot);
  }

  private buildSleepyHillCat(): THREE.Group {
    const hillMat = new THREE.MeshStandardMaterial({
      color: 0x262135,
      roughness: 0.88,
      flatShading: true,
    });
    const earGeo = new THREE.ConeGeometry(0.45, 0.9, 4);
    const bodyGeo = new THREE.DodecahedronGeometry(2.0, 0);
    const headGeo = new THREE.DodecahedronGeometry(1.05, 0);
    const tailGeo = new THREE.CylinderGeometry(0.22, 0.28, 2.6, 5);
    this.disposables.push(hillMat, earGeo, bodyGeo, headGeo, tailGeo);

    const body = new THREE.Mesh(bodyGeo, hillMat);
    body.scale.set(1.25, 0.72, 1.0);
    this.sleepyCatGroup.add(body);

    const head = new THREE.Mesh(headGeo, hillMat);
    head.position.set(-1.7, 0.45, 0.55);
    this.sleepyCatGroup.add(head);

    const earL = new THREE.Mesh(earGeo, hillMat);
    earL.position.set(-2.05, 1.45, 0.2);
    earL.rotation.z = 0.28;
    const earR = new THREE.Mesh(earGeo, hillMat);
    earR.position.set(-1.35, 1.45, 0.85);
    earR.rotation.z = -0.22;
    this.sleepyCatGroup.add(earL, earR);

    const tailPivot = new THREE.Group();
    tailPivot.position.set(1.8, -0.1, 0.2);
    const tail = new THREE.Mesh(tailGeo, hillMat);
    tail.rotation.z = -Math.PI * 0.42;
    tail.position.set(1.1, 0.2, 0);
    tailPivot.add(tail);
    this.sleepyCatGroup.add(tailPivot);
    return tailPivot;
  }

  private buildCatAndMowerRig(preset: CatPreset, idx: number): CatRig {
    const root = new THREE.Group();
    const laneX = LANE_XS[idx];
    const baseZ = (idx % 2 === 0 ? -0.45 : 0.45) + (idx - 1.5) * 0.15;
    root.position.set(laneX, 0, baseZ);

    const furMat = new THREE.MeshStandardMaterial({
      color: preset.furHex,
      roughness: 0.75,
      flatShading: true,
    });
    const secMat = new THREE.MeshStandardMaterial({
      color: preset.secondaryHex,
      roughness: 0.72,
      flatShading: true,
    });
    const innerEarMat = new THREE.MeshStandardMaterial({
      color: preset.earInnerHex,
      roughness: 0.7,
      flatShading: true,
    });
    const darkMat = new THREE.MeshStandardMaterial({
      color: 0x111827,
      roughness: 0.45,
      metalness: 0.25,
      flatShading: true,
    });
    const mowerDeckMat = new THREE.MeshStandardMaterial({
      color: preset.mowerHex,
      roughness: 0.32,
      metalness: 0.35,
      flatShading: true,
    });
    const silverMat = new THREE.MeshStandardMaterial({
      color: 0xcbd5e1,
      roughness: 0.28,
      metalness: 0.78,
      flatShading: true,
    });
    this.disposables.push(furMat, secMat, innerEarMat, darkMat, mowerDeckMat, silverMat);

    // Body group (cats face -Z!)
    const bodyGroup = new THREE.Group();
    bodyGroup.position.set(0, 0.56, 0.48);
    root.add(bodyGroup);

    const torsoGeo = new THREE.BoxGeometry(0.42, 0.48, 0.34);
    const bellyGeo = new THREE.BoxGeometry(0.28, 0.38, 0.06);
    const torso = new THREE.Mesh(torsoGeo, furMat);
    const belly = new THREE.Mesh(bellyGeo, secMat);
    belly.position.set(0, -0.02, -0.16);
    bodyGroup.add(torso, belly);
    this.disposables.push(torsoGeo, bellyGeo);

    // Head
    const headGroup = new THREE.Group();
    headGroup.position.set(0, 0.42, -0.02);
    bodyGroup.add(headGroup);

    const craniumGeo = new THREE.DodecahedronGeometry(0.26, 0);
    const cranium = new THREE.Mesh(craniumGeo, furMat);
    headGroup.add(cranium);

    const muzzleGeo = new THREE.BoxGeometry(0.18, 0.11, 0.12);
    const muzzle = new THREE.Mesh(muzzleGeo, secMat);
    muzzle.position.set(0, -0.06, -0.21);
    headGroup.add(muzzle);

    const noseGeo = new THREE.BoxGeometry(0.055, 0.04, 0.04);
    const nose = new THREE.Mesh(noseGeo, innerEarMat);
    nose.position.set(0, -0.02, -0.27);
    headGroup.add(nose);

    const eyeGeo = new THREE.BoxGeometry(0.045, 0.055, 0.03);
    const eyeL = new THREE.Mesh(eyeGeo, darkMat);
    eyeL.position.set(-0.09, 0.03, -0.23);
    const eyeR = new THREE.Mesh(eyeGeo, darkMat);
    eyeR.position.set(0.09, 0.03, -0.23);
    headGroup.add(eyeL, eyeR);

    const earGeo = new THREE.ConeGeometry(0.085, 0.18, 4);
    const earL = new THREE.Mesh(earGeo, furMat);
    earL.position.set(-0.15, 0.25, 0.0);
    earL.rotation.set(0, Math.PI * 0.25, 0.22);
    const earR = new THREE.Mesh(earGeo, furMat);
    earR.position.set(0.15, 0.25, 0.0);
    earR.rotation.set(0, Math.PI * 0.25, -0.22);
    headGroup.add(earL, earR);
    this.disposables.push(craniumGeo, muzzleGeo, noseGeo, eyeGeo, earGeo);

    // Character-specific EyeToys accessories
    if (preset.accessory === 'bandana') {
      const scarfMat = new THREE.MeshStandardMaterial({ color: 0x14b8a6, flatShading: true });
      const collarGeo = new THREE.CylinderGeometry(0.19, 0.22, 0.08, 8);
      const knotGeo = new THREE.ConeGeometry(0.13, 0.19, 3);
      const collar = new THREE.Mesh(collarGeo, scarfMat);
      collar.position.set(0, -0.18, -0.02);
      const knot = new THREE.Mesh(knotGeo, scarfMat);
      knot.position.set(0, -0.25, -0.15);
      knot.rotation.x = Math.PI * 0.9;
      headGroup.add(collar, knot);
      this.disposables.push(scarfMat, collarGeo, knotGeo);
    } else if (preset.accessory === 'tophat') {
      const brimGeo = new THREE.CylinderGeometry(0.24, 0.24, 0.03, 10);
      const crownGeo = new THREE.CylinderGeometry(0.15, 0.16, 0.24, 10);
      const brim = new THREE.Mesh(brimGeo, darkMat);
      brim.position.set(0, 0.24, 0);
      const crown = new THREE.Mesh(crownGeo, darkMat);
      crown.position.set(0, 0.36, 0);
      headGroup.add(brim, crown);
      this.disposables.push(brimGeo, crownGeo);
    } else if (preset.accessory === 'glasses') {
      const specGeo = new THREE.TorusGeometry(0.068, 0.014, 6, 12);
      const specMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.2 });
      const gL = new THREE.Mesh(specGeo, specMat);
      gL.position.set(-0.095, 0.03, -0.255);
      const gR = new THREE.Mesh(specGeo, specMat);
      gR.position.set(0.095, 0.03, -0.255);
      headGroup.add(gL, gR);
      this.disposables.push(specGeo, specMat);
    } else if (preset.accessory === 'stripedhat') {
      const capGeo = new THREE.ConeGeometry(0.18, 0.24, 8);
      const capMat = new THREE.MeshStandardMaterial({ color: 0xf43f5e, flatShading: true });
      const cap = new THREE.Mesh(capGeo, capMat);
      cap.position.set(0, 0.32, 0.02);
      headGroup.add(cap);
      this.disposables.push(capGeo, capMat);
    }

    // Hind legs & forepaws reaching toward the mower handlebar
    const legGeo = new THREE.BoxGeometry(0.12, 0.36, 0.14);
    const pawGeo = new THREE.BoxGeometry(0.12, 0.08, 0.18);
    const armGeo = new THREE.BoxGeometry(0.1, 0.1, 0.38);
    this.disposables.push(legGeo, pawGeo, armGeo);

    const legL = new THREE.Group();
    legL.position.set(-0.12, -0.22, 0.02);
    const legMeshL = new THREE.Mesh(legGeo, furMat);
    legMeshL.position.y = -0.16;
    const pawMeshL = new THREE.Mesh(pawGeo, secMat);
    pawMeshL.position.set(0, -0.32, -0.04);
    legL.add(legMeshL, pawMeshL);

    const legR = new THREE.Group();
    legR.position.set(0.12, -0.22, 0.02);
    const legMeshR = new THREE.Mesh(legGeo, furMat);
    legMeshR.position.y = -0.16;
    const pawMeshR = new THREE.Mesh(pawGeo, secMat);
    pawMeshR.position.set(0, -0.32, -0.04);
    legR.add(legMeshR, pawMeshR);
    bodyGroup.add(legL, legR);

    const armL = new THREE.Group();
    armL.position.set(-0.21, 0.08, -0.12);
    const armMeshL = new THREE.Mesh(armGeo, furMat);
    armMeshL.position.set(0, 0, -0.16);
    armL.add(armMeshL);

    const armR = new THREE.Group();
    armR.position.set(0.21, 0.08, -0.12);
    const armMeshR = new THREE.Mesh(armGeo, furMat);
    armMeshR.position.set(0, 0, -0.16);
    armR.add(armMeshR);
    bodyGroup.add(armL, armR);

    // 5-segment upright expressive cat tail
    const tailSegments: THREE.Group[] = [];
    const segGeo = new THREE.CylinderGeometry(0.045, 0.05, 0.17, 6);
    this.disposables.push(segGeo);
    let tailParent = bodyGroup;
    for (let s = 0; s < 5; s++) {
      const segPivot = new THREE.Group();
      if (s === 0) {
        segPivot.position.set(0, -0.14, 0.18);
        segPivot.rotation.x = 0.5;
      } else {
        segPivot.position.set(0, 0.15, 0);
      }
      const segMesh = new THREE.Mesh(segGeo, s === 4 ? secMat : furMat);
      segMesh.position.y = 0.08;
      segPivot.add(segMesh);
      tailParent.add(segPivot);
      tailSegments.push(segPivot);
      tailParent = segPivot;
    }

    // Wide push mower positioned directly ahead (-Z) of the cat to clear nearly all catnip
    const mowerGroup = new THREE.Group();
    mowerGroup.position.set(0, 0.16, -0.46);
    root.add(mowerGroup);

    const deckGeo = new THREE.BoxGeometry(1.84, 0.16, 0.78);
    const motorGeo = new THREE.CylinderGeometry(0.2, 0.24, 0.18, 8);
    const chuteGeo = new THREE.BoxGeometry(0.24, 0.1, 0.22);
    const handleBarGeo = new THREE.CylinderGeometry(0.025, 0.025, 0.66, 6);
    const crossBarGeo = new THREE.CylinderGeometry(0.026, 0.026, 0.52, 6);
    const wheelGeo = new THREE.CylinderGeometry(0.16, 0.16, 0.08, 12);
    wheelGeo.rotateZ(Math.PI / 2);
    const bladeGeo = new THREE.BoxGeometry(1.72, 0.025, 0.1);
    this.disposables.push(deckGeo, motorGeo, chuteGeo, handleBarGeo, crossBarGeo, wheelGeo, bladeGeo);

    const deck = new THREE.Mesh(deckGeo, mowerDeckMat);
    const motor = new THREE.Mesh(motorGeo, silverMat);
    motor.position.set(0, 0.15, -0.02);
    const chute = new THREE.Mesh(chuteGeo, darkMat);
    chute.position.set(0.96, 0.02, 0.12);
    chute.rotation.y = -0.35;
    mowerGroup.add(deck, motor, chute);

    const bladeMesh = new THREE.Mesh(bladeGeo, silverMat);
    bladeMesh.position.y = -0.07;
    mowerGroup.add(bladeMesh);

    const stemL = new THREE.Mesh(handleBarGeo, silverMat);
    stemL.position.set(-0.24, 0.34, 0.48);
    stemL.rotation.x = 0.72;
    const stemR = new THREE.Mesh(handleBarGeo, silverMat);
    stemR.position.set(0.24, 0.34, 0.48);
    stemR.rotation.x = 0.72;
    const grip = new THREE.Mesh(crossBarGeo, darkMat);
    grip.rotation.z = Math.PI / 2;
    grip.position.set(0, 0.56, 0.7);
    mowerGroup.add(stemL, stemR, grip);

    const wheelOffsets: Array<[number, number, number]> = [
      [-0.94, -0.02, -0.26],
      [0.94, -0.02, -0.26],
      [-0.94, -0.02, 0.26],
      [0.94, -0.02, 0.26],
    ];
    const wheels: THREE.Mesh[] = [];
    for (const [wx, wy, wz] of wheelOffsets) {
      const w = new THREE.Mesh(wheelGeo, darkMat);
      w.position.set(wx, wy, wz);
      mowerGroup.add(w);
      wheels.push(w);
    }

    return {
      root,
      bodyGroup,
      headGroup,
      legL,
      legR,
      armL,
      armR,
      tailSegments,
      mowerGroup,
      bladeMesh,
      wheels,
      laneX,
      baseZ,
      stridePhase: idx * 1.4,
      hopVel: 0,
      hopY: 0,
      turbo: 0,
      tiltImpulse: 0,
    };
  }

  private initCatnipField(): void {
    for (let i = 0; i < CATNIP_COUNT; i++) {
      const laneIdx = i % LANE_XS.length;
      const laneCenter = LANE_XS[laneIdx];
      const spread = (Math.random() - 0.5) * 2.02;
      this.nipX[i] = laneCenter + spread;
      this.nipZ[i] = SCROLL_Z_MIN + Math.random() * SCROLL_SPAN;
      this.nipBaseScale[i] = 0.72 + Math.random() * 0.62;
      this.nipCut[i] = 0;
      this.nipPhase[i] = Math.random() * Math.PI * 2;
    }
    this.syncCatnipInstances(0);
  }

  private emitClippings(x: number, y: number, z: number, count: number): void {
    const dirSign = Math.abs(this.tapeSpeed) < 0.04 ? 1 : Math.sign(this.tapeSpeed);
    for (let k = 0; k < count; k++) {
      const c = this.clippings[this.clippingCursor];
      this.clippingCursor = (this.clippingCursor + 1) % CLIPPING_COUNT;
      c.active = true;
      c.x = x + 0.85 + (Math.random() - 0.3) * 0.2;
      c.y = y + 0.12;
      c.z = z + (Math.random() - 0.5) * 0.2;
      c.vx = 1.6 + Math.random() * 2.4;
      c.vy = 1.8 + Math.random() * 2.2;
      c.vz = (1.2 + Math.random() * 2.0) * dirSign;
      c.rot = Math.random() * Math.PI * 2;
      c.vRot = (Math.random() - 0.5) * 14;
      c.life = 0;
      c.maxLife = 0.45 + Math.random() * 0.25;
    }
  }

  setXrMode(mode: XrSessionMode): void {
    this.xrMode = mode;
    if (mode === 'ar') {
      this.scene.background = null;
      this.scene.fog = null;
      this.vrBackdropGroup.visible = false;
      this.worldRoot.scale.setScalar(0.36);
      this.worldRoot.position.set(0, 0.0, -2.8);
    } else if (mode === 'vr') {
      this.scene.background = new THREE.Color(0x101827);
      this.scene.fog = new THREE.FogExp2(0x101827, 0.03);
      this.vrBackdropGroup.visible = true;
      this.worldRoot.scale.setScalar(0.42);
      this.worldRoot.position.set(0, 0.0, -3.5);
    } else {
      this.scene.background = new THREE.Color(0x101827);
      this.scene.fog = new THREE.FogExp2(0x101827, 0.02);
      this.vrBackdropGroup.visible = true;
      this.worldRoot.scale.setScalar(1);
      this.worldRoot.position.set(0, 0, 0);
    }
  }

  onTape(tape: TapeSnapshot): void {
    this.tapeSpeed = tape.speed;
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
        // Kick: lift brigade into the air cleanly (airborne mowers skip cutting ground catnip)
        for (const cat of this.cats) {
          cat.hopVel = Math.min(5.2, Math.max(cat.hopVel, 0) + 2.8 * vel);
        }
        break;
      }
      case 2: {
        // Snare: mower deck tilt shudder + clipping spray burst only while grounded
        const cat = this.cats[event.note % this.cats.length];
        cat.tiltImpulse = (event.note % 2 === 0 ? 1 : -1) * 0.25 * vel;
        if (cat.hopY <= 0.14) {
          this.emitClippings(cat.root.position.x, 0.14, cat.root.position.z - 0.45, 7);
        }
        break;
      }
      case 3: {
        // Perc: rotary blade spin surge
        this.bladeBoost = Math.min(2.0, this.bladeBoost + 1.1 * vel);
        break;
      }
      case 4: {
        // Sample: individual cat sprint turbo + tail streams back
        const idx = event.note % this.cats.length;
        const cat = this.cats[idx];
        cat.turbo = Math.min(1.5, cat.turbo + 1.2 * vel);
        if (cat.hopY <= 0.14) {
          this.emitClippings(cat.root.position.x, 0.14, cat.root.position.z - 0.45, 5);
        }
        break;
      }
      case 5: {
        // Bass: warm lawn & sky horizon resonance glow
        this.bassWarmth = Math.min(1.4, this.bassWarmth + 0.9 * vel);
        break;
      }
      case 6: {
        // Lead: shimmer catnip flowers
        this.leadShimmer = Math.min(1.5, this.leadShimmer + 1.0 * vel);
        break;
      }
      case 7: {
        // Arp: softly steer dreamy aurora sky colors + orb halo + pollen fireflies
        this.arpEnergy = Math.min(1.3, this.arpEnergy + 0.55 * vel);
        this.arpTargetHue = (event.note % 12) / 12;
        for (let i = 0; i < 6; i++) {
          const pIdx = (event.note * 11 + i * 17) % POLLEN_COUNT;
          this.pollenEnergy[pIdx] = Math.min(1.5, this.pollenEnergy[pIdx] + 1.1 * vel);
        }
        break;
      }
      case 8: {
        // Chord: trippy spiral catnip wave + corkscrew levitation + regrowth burst
        this.chordBloom = 1.0;
        this.chordTripEnergy = Math.min(1.6, this.chordTripEnergy + 0.95 * vel);
        this.chordTwistDir = event.note % 2 === 0 ? 1 : -1;
        this.chordHue = (event.note % 12) / 12;
        for (let i = 0; i < CATNIP_COUNT; i++) {
          if (this.nipCut[i] > 0.25 && Math.random() < 0.32) {
            this.nipCut[i] = Math.max(0, this.nipCut[i] - 0.55);
          }
        }
        break;
      }
      default:
        break;
    }
  }

  onCC(event: MidiCCEvent): void {
    if (event.cc === 1) {
      this.marchSpeed = 1.2 + event.value * 5.2;
    } else if (event.cc === 2) {
      this.regrowthRate = 0.08 + event.value * 0.65;
    }
  }

  update(dt: number, elapsed: number): void {
    const safeDt = Math.min(0.05, Math.max(0, dt));
    const dir = Math.abs(this.tapeSpeed) < 0.02 ? 0 : Math.sign(this.tapeSpeed);
    const travel = safeDt * this.marchSpeed * dir;

    this.bladeBoost = Math.max(0, this.bladeBoost - safeDt * 3.0);
    this.bassWarmth = Math.max(0, this.bassWarmth - safeDt * 2.2);
    this.leadShimmer = Math.max(0, this.leadShimmer - safeDt * 2.5);
    this.chordBloom = Math.max(0, this.chordBloom - safeDt * 1.4);
    this.chordTripEnergy = Math.max(0, this.chordTripEnergy - safeDt * 0.72);
    this.chordTripPhase += safeDt * (2.6 + this.chordTripEnergy * 3.8) * this.chordTwistDir;

    this.arpEnergy = Math.max(0.18, this.arpEnergy - safeDt * 0.65);
    this.arpHue += (this.arpTargetHue - this.arpHue) * Math.min(1, safeDt * 1.8);
    this.arpFlow += safeDt * (0.4 + this.arpEnergy * 1.1) * (dir === 0 ? 0 : dir);

    // Animate cats & mowers marching forward in -Z (moonwalk cleanly when tape reverses!)
    for (let i = 0; i < this.cats.length; i++) {
      const cat = this.cats[i];
      cat.turbo = Math.max(0, cat.turbo - safeDt * 1.6);
      cat.tiltImpulse *= Math.exp(-8 * safeDt);

      const speedFactor = (1 + cat.turbo * 0.55) * (Math.abs(this.tapeSpeed) < 0.02 ? 0 : 1);
      cat.stridePhase += safeDt * 8.5 * speedFactor * dir;

      // Hop lift & soft ceiling clamp
      cat.hopVel -= 14.5 * safeDt;
      cat.hopY = Math.max(0, cat.hopY + cat.hopVel * safeDt);
      if (cat.hopY > 3.8) {
        cat.hopY = 3.8;
        cat.hopVel = Math.min(0, cat.hopVel);
      }
      if (cat.hopY === 0 && cat.hopVel < 0) cat.hopVel = 0;

      const stride = Math.sin(cat.stridePhase);
      const bob = Math.abs(Math.cos(cat.stridePhase)) * 0.07 * speedFactor;

      cat.root.position.set(
        cat.laneX,
        cat.hopY,
        cat.baseZ - cat.turbo * 0.65,
      );
      cat.root.rotation.x = Math.min(0.28, cat.hopY * 0.14);
      cat.bodyGroup.position.y = 0.56 + bob;
      cat.bodyGroup.rotation.z = stride * 0.045;
      cat.headGroup.rotation.y = Math.sin(elapsed * 1.1 + i * 1.7) * 0.16;
      cat.headGroup.rotation.z = Math.cos(elapsed * 0.9 + i) * 0.05;

      // Alternating paw gait
      cat.legL.rotation.x = stride * 0.58;
      cat.legR.rotation.x = -stride * 0.58;
      cat.armL.rotation.x = stride * 0.12 - 0.1;
      cat.armR.rotation.x = -stride * 0.12 - 0.1;

      // Upright expressive segmented tail (sways gently at walk, streams back on sprint!)
      for (let s = 0; s < cat.tailSegments.length; s++) {
        const seg = cat.tailSegments[s];
        const whip = Math.sin(elapsed * 4.5 + i * 1.3 - s * 0.65) * 0.16;
        seg.rotation.z = whip;
        seg.rotation.x = (s === 0 ? 0.5 : 0.12) + cat.turbo * 0.24;
      }

      // Mower rumble, wheels & spinning wide blade
      cat.mowerGroup.rotation.z = cat.tiltImpulse;
      cat.mowerGroup.position.y = 0.16 + Math.sin(elapsed * 22 + i) * 0.008 * speedFactor;
      cat.bladeMesh.rotation.y += safeDt * (18 + this.bladeBoost * 24) * dir;
      for (const w of cat.wheels) {
        w.rotation.x -= travel * 5.2;
      }
    }

    // Scroll catnip field +Z relative to cats (-Z forward motion) & slice stalks when grounded
    for (let i = 0; i < CATNIP_COUNT; i++) {
      let z = this.nipZ[i] + travel;
      if (z > SCROLL_Z_MAX) {
        z -= SCROLL_SPAN;
        this.nipCut[i] = 0;
      } else if (z < SCROLL_Z_MIN) {
        z += SCROLL_SPAN;
        this.nipCut[i] = 0;
      }
      this.nipZ[i] = z;

      // Gradually regrow cut catnip stalks
      if (this.nipCut[i] > 0) {
        this.nipCut[i] = Math.max(0, this.nipCut[i] - safeDt * this.regrowthRate);
      }

      // Check collision against the 4 wide mower decks ONLY when cat & mower are on the ground
      for (let c = 0; c < this.cats.length; c++) {
        const cat = this.cats[c];
        if (cat.hopY > 0.14) continue;
        const mowerX = cat.root.position.x;
        const mowerZ = cat.root.position.z - 0.46;
        if (
          Math.abs(this.nipX[i] - mowerX) < 1.02 &&
          Math.abs(z - mowerZ) < 0.5 &&
          this.nipCut[i] < 0.85
        ) {
          this.nipCut[i] = 1.0;
          if (Math.random() < 0.22) {
            this.emitClippings(mowerX, 0.14, mowerZ, 1);
          }
        }
      }
    }
    this.syncCatnipInstances(elapsed);

    // Update spraying catnip clippings
    for (let i = 0; i < CLIPPING_COUNT; i++) {
      const c = this.clippings[i];
      if (!c.active) continue;
      c.life += safeDt;
      if (c.life >= c.maxLife) {
        c.active = false;
        this.clippingDummy.position.set(0, -10, 0);
        this.clippingDummy.scale.setScalar(0.001);
      } else {
        c.vy -= 9.5 * safeDt;
        c.x += c.vx * safeDt;
        c.y = Math.max(0.02, c.y + c.vy * safeDt);
        c.z += c.vz * safeDt + travel;
        c.rot += c.vRot * safeDt;
        const fade = 1 - c.life / c.maxLife;
        this.clippingDummy.position.set(c.x, c.y, c.z);
        this.clippingDummy.rotation.set(c.rot, c.rot * 0.7, 0);
        this.clippingDummy.scale.setScalar(0.75 + fade * 0.85);
      }
      this.clippingDummy.updateMatrix();
      this.clippingMesh.setMatrixAt(i, this.clippingDummy.matrix);
    }
    this.clippingMesh.instanceMatrix.needsUpdate = true;

    // Update Arp pollen fireflies
    for (let i = 0; i < POLLEN_COUNT; i++) {
      this.pollenEnergy[i] = Math.max(0, this.pollenEnergy[i] - safeDt * 1.4);
      const lane = LANE_XS[i % LANE_XS.length];
      const px = lane + Math.sin(elapsed * 1.6 + i * 2.1) * 0.85;
      const py = 0.55 + Math.sin(elapsed * 2.2 + i) * 0.5 * 1.3 + 0.65;
      const pz = -8 + ((i * 1.7 + elapsed * 1.2) % 16);
      const s = 0.45 + this.pollenEnergy[i] * 1.6;
      this.pollenDummy.position.set(px, py, pz);
      this.pollenDummy.scale.setScalar(s);
      this.pollenDummy.rotation.y = elapsed * 2.0 + i;
      this.pollenDummy.updateMatrix();
      this.pollenMesh.setMatrixAt(i, this.pollenDummy.matrix);
    }
    this.pollenMesh.instanceMatrix.needsUpdate = true;

    // Dreamy soft psychedelic Arp aurora sky, moon halo, fog & sleepy cat
    if (this.vrBackdropGroup.visible) {
      const su = this.skyMat.uniforms;
      su.uTime.value = elapsed;
      su.uArpHue.value = this.arpHue;
      su.uArpEnergy.value = this.arpEnergy;
      su.uArpFlow.value = this.arpFlow;
      su.uChordHue.value = this.chordHue;
      su.uBassWarmth.value = this.bassWarmth;

      const breath = 1 + Math.sin(elapsed * 1.1) * 0.04 + this.bassWarmth * 0.06;
      this.sleepyCatGroup.scale.set(1, breath, 1);
      this.sleepyTail.rotation.y = Math.sin(elapsed * 1.7) * 0.25;
      this.orbMat.color.setHSL((this.arpHue + 0.12) % 1, 0.55, 0.78);
      this.orbHaloMat.color.setHSL(this.arpHue, 0.72, 0.72);
      this.orbHaloMat.opacity = 0.16 + this.arpEnergy * 0.34;
      this.lawnStripeMat.emissive.setHSL(0.36, 0.65, 0.04 + this.bassWarmth * 0.06);

      if (this.scene.fog instanceof THREE.FogExp2) {
        this.skyFogTarget.setHSL(this.arpHue, 0.38, 0.12);
        this.scene.fog.color.lerp(this.skyFogTarget, Math.min(1, safeDt * 2.5 + 0.05));
      }
    }

    // Desktop gentle camera orbit (headset owns camera pose in VR/AR)
    if (this.xrMode === 'none') {
      const sway = Math.sin(elapsed * 0.24) * 2.6;
      this.camera.position.set(5.4 + sway * 0.85, 3.8 + Math.sin(elapsed * 0.38) * 0.55, 8.6);
      this.camera.lookAt(this.camLookAt);
    }
  }

  private syncCatnipInstances(elapsed: number): void {
    const fMat = this.catnipFlowerMesh.material as THREE.MeshStandardMaterial;
    fMat.emissiveIntensity = 0.22 + this.leadShimmer * 0.85 + this.chordBloom * 0.45;
    const trip = this.chordTripEnergy;

    for (let i = 0; i < CATNIP_COUNT; i++) {
      const cut = this.nipCut[i];
      const baseH = this.nipBaseScale[i];
      const stalkH = baseH * (1 - cut * 0.78);
      const sway = Math.sin(elapsed * 2.8 + this.nipPhase[i]) * 0.08 * (1 - cut);

      // Chord (Ch 8) trippy rubbery spiral wave + corkscrew + prismatic hue sweep
      const wave = Math.sin(this.nipZ[i] * 0.42 + this.nipX[i] * 0.55 - this.chordTripPhase);
      const ripple = Math.cos(this.nipZ[i] * 0.28 - this.nipX[i] * 0.65 + this.chordTripPhase * 0.8);
      const tripStretch = 1 + wave * 0.52 * trip;
      const tripLeanX = wave * 0.48 * trip * (1 - cut * 0.6);
      const tripLeanZ = ripple * 0.48 * trip * (1 - cut * 0.6);
      const tripSpinY = this.nipPhase[i] + this.chordTripPhase * 1.4 * trip;
      const finalH = Math.max(0.1, stalkH * tripStretch);

      this.catnipDummy.position.set(this.nipX[i], 0, this.nipZ[i]);
      this.catnipDummy.rotation.set(sway + tripLeanX, tripSpinY, sway * 0.7 + tripLeanZ);
      this.catnipDummy.scale.set(0.85 + cut * 0.15, finalH, 0.85 + cut * 0.15);
      this.catnipDummy.updateMatrix();
      this.catnipLeafMesh.setMatrixAt(i, this.catnipDummy.matrix);

      this.tempColor
        .copy(this.nipBaseColor)
        .lerp(this.nipRegrowColor, Math.max(cut * 0.55, this.chordBloom * 0.35));
      if (trip > 0.02) {
        this.tripColor.setHSL((((this.chordHue + wave * 0.18) % 1) + 1) % 1, 0.78, 0.56);
        this.tempColor.lerp(this.tripColor, Math.min(0.75, trip * 0.65));
      }
      this.catnipLeafMesh.setColorAt(i, this.tempColor);

      // Detach & helically orbit catnip blossoms above stalks during Chord trip wave
      const flowerScale = Math.max(0.001, (1 - cut * 1.25) * baseH * (1 + Math.max(0, wave) * 0.35 * trip));
      const liftY = finalH * 0.55 + Math.max(0, wave + 0.3) * 0.65 * trip;
      const orbitX = Math.cos(tripSpinY) * 0.18 * trip;
      const orbitZ = Math.sin(tripSpinY) * 0.18 * trip;

      this.catnipDummy.position.set(this.nipX[i] + orbitX, liftY, this.nipZ[i] + orbitZ);
      this.catnipDummy.rotation.set(tripLeanX * 1.4, tripSpinY, tripLeanZ * 1.4);
      this.catnipDummy.scale.setScalar(flowerScale);
      this.catnipDummy.updateMatrix();
      this.catnipFlowerMesh.setMatrixAt(i, this.catnipDummy.matrix);

      this.tempColor.copy(this.flowerBaseColor).lerp(this.flowerGlowColor, this.leadShimmer * 0.7);
      if (trip > 0.02) {
        this.tripColor.setHSL((((this.chordHue + 0.35 + ripple * 0.2) % 1) + 1) % 1, 0.85, 0.7);
        this.tempColor.lerp(this.tripColor, Math.min(0.85, trip * 0.7));
      }
      this.catnipFlowerMesh.setColorAt(i, this.tempColor);
    }
    this.catnipLeafMesh.instanceMatrix.needsUpdate = true;
    this.catnipFlowerMesh.instanceMatrix.needsUpdate = true;
    if (this.catnipLeafMesh.instanceColor) this.catnipLeafMesh.instanceColor.needsUpdate = true;
    if (this.catnipFlowerMesh.instanceColor) this.catnipFlowerMesh.instanceColor.needsUpdate = true;
  }

  dispose(): void {
    for (const d of this.disposables) {
      d.dispose();
    }
    this.catnipLeafMesh.dispose();
    this.catnipFlowerMesh.dispose();
    this.clippingMesh.dispose();
    this.pollenMesh.dispose();
  }
}
