import * as THREE from 'three';
import type {
  MidiCCEvent,
  MidiClockEvent,
  MidiNoteEvent,
  MuteSnapshot,
  TapeSnapshot,
} from '../midi/types';
import type { VisualizerScene, XrSessionMode } from './VisualizerScene';

const CATNIP_COUNT = 680;
const CLIPPING_COUNT = 760;
const POLLEN_COUNT = 72;
const LEAD_POOL_SIZE = 16;
const LANE_XS = [-3.15, -1.05, 1.05, 3.15] as const;
const SCROLL_Z_MIN = -22;
const SCROLL_Z_MAX = 12;
const SCROLL_SPAN = SCROLL_Z_MAX - SCROLL_Z_MIN;
const MOWER_AIRBORNE_CUT_Y = 0.62;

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

const LEAD_LINES_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const LEAD_LINES_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;

  uniform float uTime;
  uniform float uScroll;
  uniform float uEnergy;
  uniform float uHue;
  uniform float uPrevHue;
  uniform float uPitch;
  uniform float uPattern;
  uniform float uPulse;
  uniform float uSide;

  vec3 neonHue(float h) {
    return 0.48 + 0.36 * cos(6.2831853 * (h + vec3(0.0, 0.33, 0.67)));
  }

  void main() {
    float d = (uSide < 0.0) ? (1.0 - vUv.x) : vUv.x;
    float xDist = d * 16.8;
    float zCoord = vUv.y * 48.0 + uScroll;

    float mask = smoothstep(0.0, 0.025, d)
               * (1.0 - smoothstep(0.92, 1.0, d))
               * smoothstep(0.0, 0.04, vUv.y)
               * (1.0 - smoothstep(0.92, 1.0, vUv.y));

    float density = 1.6 + uPitch * 1.6;
    float flowA = sin(zCoord * 0.46 + uTime * 1.4) * (0.9 + uEnergy * 0.45)
                + cos(xDist * 0.55 - zCoord * 0.24 - uTime * 1.1) * 0.65;
    float phaseA = xDist * density + flowA * 1.65;
    float coreA = pow(max(0.0001, abs(cos(phaseA))), 24.0);
    float haloA = pow(max(0.0001, abs(cos(phaseA))), 8.0);

    float pPhase = 0.0;
    if (uPattern < 0.5) {
      pPhase = (xDist * 1.85 - zCoord * 0.82) * 1.35 + sin(xDist * 1.2 + uTime * 1.8) * 1.1;
    } else if (uPattern < 1.5) {
      pPhase = (xDist * 1.45 + abs(sin(zCoord * 0.38)) * 2.6) * 1.45 + sin(uTime * 2.2) * 0.6;
    } else if (uPattern < 2.5) {
      pPhase = length(vec2(xDist * 0.9, mod(zCoord + 4.0, 8.0) - 4.0)) * (2.2 + uPitch) - uTime * 2.4;
    } else {
      pPhase = (xDist * 2.2 + sin(zCoord * 0.65 - uTime * 2.0) * 1.8) * 1.15;
    }
    float coreB = pow(max(0.0001, abs(cos(pPhase))), 22.0);
    float haloB = pow(max(0.0001, abs(cos(pPhase))), 7.0);

    float railGlow = exp(-pow((xDist - 0.35) * 3.0, 2.0)) * (0.28 + uEnergy * 0.35);
    float waveFront = exp(-pow((d - uPulse * 1.15) * 6.5, 2.0)) * (1.0 - smoothstep(0.65, 1.2, uPulse));

    float lineVal = (coreA * 0.72 + haloA * 0.14) * (0.28 + uEnergy * 0.56)
                  + (coreB * 0.52 + haloB * 0.10) * (0.18 + uEnergy * 0.48)
                  + railGlow * 0.30
                  + waveFront * 0.48 * max(0.2, uEnergy);

    vec3 colA = neonHue(fract(uHue + d * 0.32 + sin(zCoord * 0.14) * 0.12));
    vec3 colB = neonHue(fract(uPrevHue + 0.38 - d * 0.24 + uTime * 0.08));
    vec3 col = mix(colA, colB, clamp(coreB * 0.75 + waveFront * 0.5, 0.0, 1.0));

    float alpha = clamp(lineVal * mask * (0.26 + uEnergy * 0.44), 0.0, 0.56);
    gl_FragColor = vec4(col, alpha);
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
    mowerHex: 0x22d14a, // 1st cat = green mower
    accessory: 'bandana',
  },
  {
    name: 'Tuxedo',
    furHex: 0x1e2028,
    secondaryHex: 0xf8fafc,
    earInnerHex: 0xf4a7b9,
    mowerHex: 0x0ea5e9, // 2nd cat = blue mower
    accessory: 'tophat',
  },
  {
    name: 'Calico',
    furHex: 0xfaf5ee,
    secondaryHex: 0xd97724,
    earInnerHex: 0xf4a7b9,
    mowerHex: 0xfacc15, // 3rd cat = yellow mower
    accessory: 'glasses',
  },
  {
    name: 'Lavender',
    furHex: 0xb8a9d9,
    secondaryHex: 0x6d5c94,
    earInnerHex: 0xf9a8d4,
    mowerHex: 0xe11d48, // 4th cat = red mower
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
  bladePivot: THREE.Group;
  wheels: THREE.Mesh[];
  laneX: number;
  baseZ: number;
  stridePhase: number;
  hopVel: number;
  hopY: number;
  turbo: number;
  tiltImpulse: number;
  leadGroove: number;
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

interface LeadFxParticle {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  hue: number;
  scaleBase: number;
  life: number;
  maxLife: number;
}

export class CatnipBrigadeScene implements VisualizerScene {
  readonly id = 'catnipbrigade' as const;
  readonly keyBinding = '2';
  readonly name = 'Mow Meow';
  readonly description =
    'EyeToys-inspired cats pushing chunky wide mowers through catnip beds with expressive Lead light shows and dreamy Arp skies (VR/AR ready)';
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
  private readonly laneGroundMat: THREE.MeshStandardMaterial;
  private readonly laneRailMat: THREE.MeshBasicMaterial;
  private readonly leadLinesMatL: THREE.ShaderMaterial;
  private readonly leadLinesMatR: THREE.ShaderMaterial;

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
  private readonly nipStubColor = new THREE.Color(0x4ade80);
  private readonly flowerBaseColor = new THREE.Color(0xc084fc);
  private readonly flowerGlowColor = new THREE.Color(0xf0abfc);
  private readonly tripColor = new THREE.Color();
  private readonly tempColor = new THREE.Color();
  private readonly skyFogTarget = new THREE.Color(0x101827);

  // Mowed grass/catnip shard particles (520 emerald/lime/lavender triangular blades)
  private readonly clippingMesh: THREE.InstancedMesh;
  private readonly clippingDummy = new THREE.Object3D();
  private readonly clippings: ClippingParticle[] = [];
  private clippingCursor = 0;
  private readonly shardPalette = [
    new THREE.Color(0x4ade80),
    new THREE.Color(0xa3e635),
    new THREE.Color(0x22c55e),
    new THREE.Color(0x86efac),
    new THREE.Color(0xd8b4fe),
  ];

  // Expressive pitch-differentiated Lead FX pools (rings, comets, beams, stars)
  private readonly leadRingMesh: THREE.InstancedMesh;
  private readonly leadCometMesh: THREE.InstancedMesh;
  private readonly leadBeamMesh: THREE.InstancedMesh;
  private readonly leadStarMesh: THREE.InstancedMesh;
  private readonly leadRings: LeadFxParticle[] = [];
  private readonly leadComets: LeadFxParticle[] = [];
  private readonly leadBeams: LeadFxParticle[] = [];
  private readonly leadStars: LeadFxParticle[] = [];
  private leadRingCursor = 0;
  private leadCometCursor = 0;
  private leadBeamCursor = 0;
  private leadStarCursor = 0;
  private readonly leadDummy = new THREE.Object3D();

  // Arp firefly pollen motes
  private readonly pollenMesh: THREE.InstancedMesh;
  private readonly pollenDummy = new THREE.Object3D();
  private readonly pollenEnergy = new Float32Array(POLLEN_COUNT);

  // Dynamics & CC controls
  private xrMode: XrSessionMode = 'none';
  private marchSpeed = 3.4;
  private regrowthRate = 0.0;
  private bladeBoost = 0;
  private bassWarmth = 0;
  private chordBloom = 0;
  private chordHue = 0.78;
  private chordTripEnergy = 0;
  private chordTripSmoothed = 0;
  private chordTripPhase = 0;
  private chordTwistDir = 1;
  private leadShimmer = 0;
  private leadHue = 0.14;
  private leadPrevHue = 0.62;
  private leadPitch = 0.5;
  private leadPattern = 0;
  private leadGroundEnergy = 0.06;
  private leadGroundSmoothed = 0.06;
  private leadPulseAge = 2.0;
  private groundScroll = 0;
  private leadActiveLane = 0;
  private leadLaneGlow = 0;
  private arpEnergy = 0.25;
  private arpHue = 0.56;
  private arpTargetHue = 0.56;
  private arpFlow = 0;
  private tapeSpeed = 1.0;

  private drumsMuted = false;
  private synthsMuted = false;
  private transportPlaying = false;
  private clockPulseCount = 0;
  private lastClockPulseMs = 0;
  private msPerTick = 60_000 / 124 / 24;
  private clockBpm = 124;
  private fallbackBpm = 124;
  private estimatedBpm = 124;
  private bpmEstimateConfidence = 0;
  private lastBeatMsByCh = new Map<number, number>();
  private prevIntervalByCh = new Map<number, number>();
  private lastMusicalNoteMs = 0;
  private currentBpm = 124;
  private motionFactor = 0;
  private shardFraction = 0;

  private readonly leadPlaneL: THREE.Mesh;
  private readonly leadPlaneR: THREE.Mesh;

  private readonly camLookAt = new THREE.Vector3(0, 1.0, -1.2);

  constructor() {
    this.scene.background = new THREE.Color(0x101827);
    this.scene.fog = new THREE.FogExp2(0x101827, 0.02);

    this.camera = new THREE.PerspectiveCamera(48, 16 / 9, 0.1, 140);
    this.camera.position.set(5.8, 4.1, 8.8);
    this.camera.lookAt(this.camLookAt);

    const hemi = new THREE.HemisphereLight(0xeef2f6, 0x1a4d34, 0.85);
    const sun = new THREE.DirectionalLight(0xfff4dc, 2.3);
    sun.position.set(7, 13, 6);
    const rim = new THREE.DirectionalLight(0xdff2ec, 0.34);
    rim.position.set(-9, 5, -10);
    this.worldRoot.add(hemi, sun, rim);

    const leadLinesGeo = new THREE.PlaneGeometry(16.8, 48);
    leadLinesGeo.rotateX(-Math.PI / 2);
    const makeLeadLinesMat = (side: number): THREE.ShaderMaterial =>
      new THREE.ShaderMaterial({
        vertexShader: LEAD_LINES_VERT,
        fragmentShader: LEAD_LINES_FRAG,
        transparent: true,
        blending: THREE.NormalBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        uniforms: {
          uTime: { value: 0 },
          uScroll: { value: 0 },
          uEnergy: { value: this.leadGroundSmoothed },
          uHue: { value: this.leadHue },
          uPrevHue: { value: this.leadPrevHue },
          uPitch: { value: this.leadPitch },
          uPattern: { value: this.leadPattern },
          uPulse: { value: this.leadPulseAge },
          uSide: { value: side },
        },
      });
    this.leadLinesMatL = makeLeadLinesMat(-1.0);
    this.leadLinesMatR = makeLeadLinesMat(1.0);
    this.leadPlaneL = new THREE.Mesh(leadLinesGeo, this.leadLinesMatL);
    this.leadPlaneL.position.set(-12.6, 0.014, -4.0);
    this.leadPlaneR = new THREE.Mesh(leadLinesGeo, this.leadLinesMatR);
    this.leadPlaneR.position.set(12.6, 0.014, -4.0);
    this.worldRoot.add(this.leadPlaneL, this.leadPlaneR);
    this.disposables.push(leadLinesGeo, this.leadLinesMatL, this.leadLinesMatR);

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
    const lawnMat = new THREE.MeshStandardMaterial({
      color: 0x0f271c,
      roughness: 0.94,
      metalness: 0.02,
    });
    const lawn = new THREE.Mesh(lawnGeo, lawnMat);
    lawn.position.set(0, -0.02, -4);
    this.vrBackdropGroup.add(lawn);
    this.disposables.push(lawnGeo, lawnMat);

    // Darkened charcoal inner ground strictly covering the 4 mowing lanes (x in [-4.2, +4.2])
    const laneGroundGeo = new THREE.PlaneGeometry(8.4, 48);
    laneGroundGeo.rotateX(-Math.PI / 2);
    this.laneGroundMat = new THREE.MeshStandardMaterial({
      color: 0x111519,
      roughness: 0.88,
      metalness: 0.08,
    });
    const laneGround = new THREE.Mesh(laneGroundGeo, this.laneGroundMat);
    laneGround.position.set(0, -0.004, -4);
    this.vrBackdropGroup.add(laneGround);
    this.disposables.push(laneGroundGeo, this.laneGroundMat);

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

    // Subtle AR/Desktop mowing lane runner lines matching 2.10 lane grid
    const laneRailGeo = new THREE.PlaneGeometry(0.07, 36);
    laneRailGeo.rotateX(-Math.PI / 2);
    this.laneRailMat = new THREE.MeshBasicMaterial({
      color: 0x4ade80,
      transparent: true,
      opacity: 0.24,
    });
    this.disposables.push(laneRailGeo, this.laneRailMat);
    for (const lx of [-4.2, -2.1, 0, 2.1, 4.2]) {
      const rail = new THREE.Mesh(laneRailGeo, this.laneRailMat);
      rail.position.set(lx, 0.006, -5.0);
      this.worldRoot.add(rail);
    }

    // Build 4 upright faceted EyeToys cats + chunky wide push mowers facing -Z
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
    this.catnipLeafMesh.frustumCulled = false;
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
    this.catnipFlowerMesh.frustumCulled = false;
    this.catnipFlowerMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

    this.worldRoot.add(this.catnipLeafMesh, this.catnipFlowerMesh);
    this.disposables.push(leafGeo, leafMat, flowerGeo, flowerMat);
    this.initCatnipField();

    // Crisp faceted mowing shards (emerald greens + lavender blossom tips)
    const clipGeo = new THREE.ConeGeometry(0.068, 0.21, 3);
    clipGeo.rotateX(Math.PI / 2);
    const clipMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0x14532d,
      emissiveIntensity: 0.28,
      roughness: 0.5,
      flatShading: true,
    });
    this.clippingMesh = new THREE.InstancedMesh(clipGeo, clipMat, CLIPPING_COUNT);
    this.clippingMesh.frustumCulled = false;
    this.clippingMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.worldRoot.add(this.clippingMesh);
    this.disposables.push(clipGeo, clipMat);

    for (let i = 0; i < CLIPPING_COUNT; i++) {
      this.clippings.push({
        active: false,
        x: 0,
        y: -30,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        rot: 0,
        vRot: 0,
        life: 0,
        maxLife: 0.6,
      });
      this.clippingDummy.position.set(0, -30, 0);
      this.clippingDummy.scale.setScalar(0.001);
      this.clippingDummy.updateMatrix();
      this.clippingMesh.setMatrixAt(i, this.clippingDummy.matrix);
      this.clippingMesh.setColorAt(i, this.shardPalette[0]);
    }
    if (this.clippingMesh.instanceColor) this.clippingMesh.instanceColor.needsUpdate = true;

    // Lead Ch 6 expressive pools (4 pitch-selected FX shapes)
    const leadRingGeo = new THREE.TorusGeometry(0.65, 0.055, 8, 28);
    leadRingGeo.rotateX(Math.PI / 2);
    const leadRingMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.28,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.leadRingMesh = this.initLeadPool(leadRingGeo, leadRingMat, this.leadRings);

    const leadCometGeo = new THREE.OctahedronGeometry(0.24, 0);
    const leadCometMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.34,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.leadCometMesh = this.initLeadPool(leadCometGeo, leadCometMat, this.leadComets);

    const leadBeamGeo = new THREE.CylinderGeometry(0.32, 0.52, 5.5, 6, 1, true);
    const leadBeamMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.12,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.leadBeamMesh = this.initLeadPool(leadBeamGeo, leadBeamMat, this.leadBeams);

    const leadStarGeo = new THREE.IcosahedronGeometry(0.22, 0);
    const leadStarMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.30,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.leadStarMesh = this.initLeadPool(leadStarGeo, leadStarMat, this.leadStars);

    // Arp pollen sparkles floating above catnip rows
    const pollenGeo = new THREE.OctahedronGeometry(0.055, 0);
    const pollenMat = new THREE.MeshBasicMaterial({
      color: 0xfef08a,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
    });
    this.pollenMesh = new THREE.InstancedMesh(pollenGeo, pollenMat, POLLEN_COUNT);
    this.pollenMesh.frustumCulled = false;
    this.pollenMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.worldRoot.add(this.pollenMesh);
    this.disposables.push(pollenGeo, pollenMat);

    this.scene.add(this.worldRoot);
  }

  private initLeadPool(
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    pool: LeadFxParticle[],
  ): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(geo, mat, LEAD_POOL_SIZE);
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.worldRoot.add(mesh);
    this.disposables.push(geo, mat);

    for (let i = 0; i < LEAD_POOL_SIZE; i++) {
      pool.push({
        active: false,
        x: 0,
        y: -30,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        hue: 0,
        scaleBase: 1,
        life: 0,
        maxLife: 1,
      });
      this.leadDummy.position.set(0, -30, 0);
      this.leadDummy.scale.setScalar(0.001);
      this.leadDummy.updateMatrix();
      mesh.setMatrixAt(i, this.leadDummy.matrix);
      mesh.setColorAt(i, this.tempColor.setHSL(0.15, 0.95, 0.65));
    }
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    return mesh;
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
      roughness: 0.5,
      metalness: 0.14,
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

    // Chunky, wide-and-deep push mower positioned directly ahead (-Z) of the cat
    const mowerGroup = new THREE.Group();
    mowerGroup.position.set(0, 0.16, -0.64);
    root.add(mowerGroup);

    const deckGeo = new THREE.BoxGeometry(1.84, 0.18, 1.28);
    const motorGeo = new THREE.CylinderGeometry(0.24, 0.28, 0.2, 8);
    const chuteGeo = new THREE.BoxGeometry(0.28, 0.12, 0.28);
    const handleBarGeo = new THREE.CylinderGeometry(0.026, 0.026, 0.74, 6);
    const crossBarGeo = new THREE.CylinderGeometry(0.026, 0.026, 0.52, 6);
    const wheelGeo = new THREE.CylinderGeometry(0.18, 0.18, 0.1, 12);
    wheelGeo.rotateZ(Math.PI / 2);
    const bladeGeoX = new THREE.BoxGeometry(1.72, 0.025, 0.14);
    const bladeGeoZ = new THREE.BoxGeometry(0.14, 0.025, 1.12);
    this.disposables.push(
      deckGeo,
      motorGeo,
      chuteGeo,
      handleBarGeo,
      crossBarGeo,
      wheelGeo,
      bladeGeoX,
      bladeGeoZ,
    );

    const deck = new THREE.Mesh(deckGeo, mowerDeckMat);
    const motor = new THREE.Mesh(motorGeo, silverMat);
    motor.position.set(0, 0.16, -0.02);
    const chute = new THREE.Mesh(chuteGeo, darkMat);
    chute.position.set(0.98, 0.03, 0.18);
    chute.rotation.y = -0.35;
    mowerGroup.add(deck, motor, chute);

    const bladePivot = new THREE.Group();
    bladePivot.position.y = -0.08;
    const bladeA = new THREE.Mesh(bladeGeoX, silverMat);
    const bladeB = new THREE.Mesh(bladeGeoZ, silverMat);
    bladePivot.add(bladeA, bladeB);
    mowerGroup.add(bladePivot);

    const stemL = new THREE.Mesh(handleBarGeo, silverMat);
    stemL.position.set(-0.24, 0.35, 0.66);
    stemL.rotation.x = 0.78;
    const stemR = new THREE.Mesh(handleBarGeo, silverMat);
    stemR.position.set(0.24, 0.35, 0.66);
    stemR.rotation.x = 0.78;
    const grip = new THREE.Mesh(crossBarGeo, darkMat);
    grip.rotation.z = Math.PI / 2;
    grip.position.set(0, 0.56, 0.88);
    mowerGroup.add(stemL, stemR, grip);

    const wheelOffsets: Array<[number, number, number]> = [
      [-0.95, -0.01, -0.46],
      [0.95, -0.01, -0.46],
      [-0.95, -0.01, 0.46],
      [0.95, -0.01, 0.46],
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
      bladePivot,
      wheels,
      laneX,
      baseZ,
      stridePhase: idx * 1.4,
      hopVel: 0,
      hopY: 0,
      turbo: 0,
      tiltImpulse: 0,
      leadGroove: 0,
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

  private emitClippings(
    x: number,
    y: number,
    z: number,
    count: number,
    speedScale = 1.0,
  ): void {
    if (count <= 0) return;
    const dirSign = Math.abs(this.tapeSpeed) < 0.04 ? 1 : Math.sign(this.tapeSpeed);
    const velMult = Math.max(0.5, Math.min(1.65, 0.55 + 0.5 * speedScale));
    let colorDirty = false;
    for (let k = 0; k < count; k++) {
      const c = this.clippings[this.clippingCursor];
      const slotIdx = this.clippingCursor;
      this.clippingCursor = (this.clippingCursor + 1) % CLIPPING_COUNT;
      const fromBack = Math.random() < 0.25;
      c.active = true;
      if (fromBack) {
        c.x = x + (Math.random() - 0.5) * 1.4;
        c.vx = (Math.random() - 0.5) * 1.6 * velMult;
        c.vy = (1.9 + Math.random() * 2.1) * velMult;
        c.vz = (2.0 + Math.random() * 1.6) * dirSign * velMult;
      } else {
        c.x = x + 0.92 + (Math.random() - 0.3) * 0.22;
        c.vx = (1.8 + Math.random() * 2.8) * velMult;
        c.vy = (2.0 + Math.random() * 2.4) * velMult;
        c.vz = (0.6 + Math.random() * 2.0) * dirSign * velMult;
      }
      c.y = y + 0.14;
      c.z = z + (Math.random() - 0.5) * 0.32;
      c.rot = Math.random() * Math.PI * 2;
      c.vRot = (Math.random() - 0.5) * 16 * velMult;
      c.life = 0;
      c.maxLife = 0.38 + Math.random() * 0.20;

      const colorChoice =
        Math.random() < 0.18
          ? this.shardPalette[4]
          : this.shardPalette[Math.floor(Math.random() * 4)];
      this.clippingMesh.setColorAt(slotIdx, colorChoice);
      colorDirty = true;
    }
    if (colorDirty && this.clippingMesh.instanceColor) {
      this.clippingMesh.instanceColor.needsUpdate = true;
    }
  }

  private spawnLeadEffect(note: number, vel: number): void {
    const pairIdx = note % 2; // 0 = outer pair (±3.15, cats 0 & 3), 1 = inner pair (±1.05, cats 1 & 2)
    const leftIdx = pairIdx === 0 ? 0 : 1;
    const rightIdx = pairIdx === 0 ? 3 : 2;
    const pairAbsX = Math.abs(LANE_XS[leftIdx]);
    const pairZ = 0.5 * (this.cats[leftIdx].root.position.z + this.cats[rightIdx].root.position.z);
    const pitchNorm = (note % 24) / 23;
    const hue = (note % 12) / 12;
    const variant = note % 4;

    if (variant === 0) {
      // Twin expanding halo rings rising up from the symmetric cat pair
      for (const side of [-1, 1]) {
        const p = this.leadRings[this.leadRingCursor];
        this.leadRingCursor = (this.leadRingCursor + 1) % LEAD_POOL_SIZE;
        p.active = true;
        p.x = side * pairAbsX;
        p.y = 0.25;
        p.z = pairZ - 0.2;
        p.vx = 0;
        p.vy = 2.6 + vel * 2.4;
        p.vz = 0;
        p.hue = hue;
        p.scaleBase = 0.78 + pitchNorm * 0.55;
        p.life = 0;
        p.maxLife = 0.9;
      }
    } else if (variant === 1) {
      // Twin mirrored sky comets arcing across above the brigade
      const outward = note % 2 === 1;
      const speedX = 7.8 + vel * 4.5;
      const y = 2.0 + pitchNorm * 2.8;
      const z = -3.0 - (note % 5) * 0.9;
      for (const side of [-1, 1]) {
        const p = this.leadComets[this.leadCometCursor];
        this.leadCometCursor = (this.leadCometCursor + 1) % LEAD_POOL_SIZE;
        p.active = true;
        p.x = outward ? side * 0.75 : side * 5.4;
        p.y = y;
        p.z = z;
        p.vx = outward ? side * speedX : -side * speedX;
        p.vy = 1.6;
        p.vz = -1.2;
        p.hue = hue;
        p.scaleBase = 0.85 + vel * 0.55;
        p.life = 0;
        p.maxLife = 1.0;
      }
    } else if (variant === 2) {
      // Twin rising hexagonal light pillars spotlighting the symmetric cat pair
      for (const side of [-1, 1]) {
        const p = this.leadBeams[this.leadBeamCursor];
        this.leadBeamCursor = (this.leadBeamCursor + 1) % LEAD_POOL_SIZE;
        p.active = true;
        p.x = side * pairAbsX;
        p.y = 2.75;
        p.z = pairZ - 0.3;
        p.vx = 0;
        p.vy = 0;
        p.vz = 0;
        p.hue = hue;
        p.scaleBase = 0.8 + vel * 0.5;
        p.life = 0;
        p.maxLife = 0.72;
      }
    } else {
      // Twin mirrored geometric starbursts high at pitch-mapped ±X & Y
      const starAbsX = 1.1 + pitchNorm * 3.0;
      const y = 1.6 + ((note % 12) / 11) * 2.8;
      const z = -1.6 - (note % 4) * 1.1;
      for (const side of [-1, 1]) {
        const p = this.leadStars[this.leadStarCursor];
        this.leadStarCursor = (this.leadStarCursor + 1) % LEAD_POOL_SIZE;
        p.active = true;
        p.x = side * starAbsX;
        p.y = y;
        p.z = z;
        p.vx = side * 0.35;
        p.vy = 0.8 + vel * 0.7;
        p.vz = 0;
        p.hue = hue;
        p.scaleBase = 0.9 + vel * 0.6;
        p.life = 0;
        p.maxLife = 0.85;
      }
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

  setFallbackBpm(bpm: number): void {
    const clamped = Math.max(40, Math.min(200, bpm));
    this.fallbackBpm = clamped;
    this.estimatedBpm = clamped;
    this.bpmEstimateConfidence = 0;
  }

  private getSpeedRatio(): number {
    return Math.max(
      0.25,
      Math.min(2.4, (this.currentBpm / 120) * (this.marchSpeed / 3.4) * Math.abs(this.tapeSpeed)),
    );
  }

  private observeTempoFromNote(channel: number, now: number): void {
    const prev = this.lastBeatMsByCh.get(channel);
    this.lastBeatMsByCh.set(channel, now);
    if (prev === undefined) return;

    const dt = now - prev;
    const prevDt = this.prevIntervalByCh.get(channel);
    if (dt < 140 || dt > 2200) return;
    this.prevIntervalByCh.set(channel, dt);

    const refBpm = this.bpmEstimateConfidence >= 2 ? this.estimatedBpm : this.fallbackBpm;
    const refStepMs = 60_000 / refBpm / 4;
    const steps = Math.round(dt / refStepMs);
    let impliedBpm = steps >= 1 && steps <= 16 ? 60_000 / ((dt / steps) * 4) : 0;
    const withinRef =
      steps >= 1 &&
      steps <= 16 &&
      impliedBpm >= 40 &&
      impliedBpm <= 200 &&
      Math.abs(dt - steps * refStepMs) / (steps * refStepMs) < 0.16;

    if (!withinRef && prevDt !== undefined && Math.abs(dt - prevDt) / Math.max(dt, prevDt) < 0.08) {
      let bestDiff = Infinity;
      let bestBpm = 0;
      for (const k of [1, 2, 4, 8, 16]) {
        const cand = 60_000 / ((dt / k) * 4);
        if (cand >= 40 && cand <= 200) {
          const diff = Math.abs(cand - this.fallbackBpm);
          if (diff < bestDiff) {
            bestDiff = diff;
            bestBpm = cand;
          }
        }
      }
      if (bestBpm > 0) {
        impliedBpm = bestBpm;
      } else {
        return;
      }
    } else if (!withinRef) {
      return;
    }

    this.estimatedBpm =
      this.bpmEstimateConfidence === 0 ? impliedBpm : this.estimatedBpm * 0.8 + impliedBpm * 0.2;
    this.bpmEstimateConfidence = Math.min(8, this.bpmEstimateConfidence + 1);
  }

  onClock(event: MidiClockEvent): void {
    const now = performance.now();
    if (event.type === 'start') {
      this.transportPlaying = true;
      this.clockPulseCount = 0;
      this.lastClockPulseMs = 0;
      this.lastMusicalNoteMs = now;
      if (typeof event.bpm === 'number' && Number.isFinite(event.bpm) && event.bpm > 0) {
        this.clockBpm = Math.max(40, Math.min(220, event.bpm));
        this.fallbackBpm = Math.max(40, Math.min(200, event.bpm));
        this.msPerTick = 60_000 / this.clockBpm / 24;
      }
    } else if (event.type === 'continue') {
      this.transportPlaying = true;
      this.lastMusicalNoteMs = now;
    } else if (event.type === 'stop') {
      this.transportPlaying = false;
      this.clockPulseCount = 0;
      this.lastClockPulseMs = 0;
      this.lastMusicalNoteMs = 0;
    } else if (event.type === 'clock') {
      const hasEventBpm =
        typeof event.bpm === 'number' &&
        Number.isFinite(event.bpm) &&
        event.bpm >= 40 &&
        event.bpm <= 240;
      if (hasEventBpm && event.bpm !== undefined) {
        this.clockBpm = Math.max(40, Math.min(220, event.bpm));
        this.msPerTick = 60_000 / this.clockBpm / 24;
      } else if (this.lastClockPulseMs > 0) {
        const delta = now - this.lastClockPulseMs;
        if (delta >= 8 && delta <= 64) {
          this.msPerTick =
            this.clockPulseCount < 2 ? delta : this.msPerTick * 0.78 + delta * 0.22;
        }
        this.clockBpm = Math.max(
          40,
          Math.min(220, Math.round(60_000 / (Math.max(8, this.msPerTick) * 24))),
        );
      }
      this.lastClockPulseMs = now;
      this.clockPulseCount += 1;
    }
  }

  onMuteChange(mutes: MuteSnapshot): void {
    this.drumsMuted = mutes.drumsMuted;
    this.synthsMuted = mutes.synthsMuted;

    if (mutes.drumsMuted) {
      this.bladeBoost = 0;
      for (const cat of this.cats) {
        cat.turbo = 0;
        cat.tiltImpulse = 0;
      }
    }

    const synthsVisible = !mutes.synthsMuted;
    this.leadPlaneL.visible = synthsVisible;
    this.leadPlaneR.visible = synthsVisible;
    this.pollenMesh.visible = synthsVisible;
    this.leadRingMesh.visible = synthsVisible;
    this.leadCometMesh.visible = synthsVisible;
    this.leadBeamMesh.visible = synthsVisible;
    this.leadStarMesh.visible = synthsVisible;
    if (mutes.synthsMuted) {
      this.bassWarmth = 0;
      this.leadShimmer = 0;
      this.leadLaneGlow = 0;
      this.leadGroundEnergy = 0;
      this.leadGroundSmoothed = 0;
      this.chordBloom = 0;
      this.chordTripEnergy = 0;
      this.chordTripSmoothed = 0;
      for (const cat of this.cats) {
        cat.leadGroove = 0;
      }
    }
  }

  onResize(width: number, height: number): void {
    this.camera.aspect = width / Math.max(1, height);
    this.camera.updateProjectionMatrix();
  }

  onNote(event: MidiNoteEvent): void {
    if (event.type !== 'noteon') return;
    const now = performance.now();
    if (event.channel >= 1 && event.channel <= 8) {
      this.lastMusicalNoteMs = now;
      const hwClockActive =
        this.transportPlaying && this.clockPulseCount >= 2 && now - this.lastClockPulseMs < 750;
      if (!hwClockActive) {
        this.observeTempoFromNote(event.channel, now);
      }
    }
    const vel = Math.max(0.2, Math.min(1, event.velocity));

    switch (event.channel) {
      case 1: {
        // Kick: beat-scaled hop lift so normal beats bounce cleanly at any BPM while rapid drum FX still lifts high
        const hopTempoScale = Math.max(0.85, Math.min(2.0, this.currentBpm / 120));
        for (const cat of this.cats) {
          cat.hopVel = Math.min(
            5.2 * hopTempoScale,
            Math.max(cat.hopVel, 0) + 2.8 * vel * hopTempoScale,
          );
        }
        break;
      }
      case 2: {
        // Snare: mower deck tilt shudder + speed-scaled clipping spray burst while below airborne cutoff & moving
        const cat = this.cats[event.note % this.cats.length];
        cat.tiltImpulse = (event.note % 2 === 0 ? 1 : -1) * 0.25 * vel;
        if (this.motionFactor > 0.05 && cat.hopY <= MOWER_AIRBORNE_CUT_Y) {
          const speedRatio = this.getSpeedRatio();
          const shardScale = Math.pow(speedRatio, 1.45);
          const count = Math.max(1, Math.min(8, Math.round(4 * shardScale)));
          this.emitClippings(
            cat.root.position.x,
            0.16 + cat.hopY * 0.5,
            cat.root.position.z - 0.64,
            count,
            speedRatio,
          );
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
        if (this.motionFactor > 0.05 && cat.hopY <= MOWER_AIRBORNE_CUT_Y) {
          const speedRatio = this.getSpeedRatio();
          const shardScale = Math.pow(speedRatio, 1.45);
          const count = Math.max(1, Math.min(6, Math.round(3 * shardScale)));
          this.emitClippings(
            cat.root.position.x,
            0.16 + cat.hopY * 0.5,
            cat.root.position.z - 0.64,
            count,
            speedRatio,
          );
        }
        break;
      }
      case 5: {
        // Bass: warm lawn & sky horizon resonance glow
        this.bassWarmth = Math.min(1.4, this.bassWarmth + 0.9 * vel);
        break;
      }
      case 6: {
        // Lead: pitch-differentiated rings/comets/pillars/stars + cat groove + trippy flank ground lines
        this.leadShimmer = Math.min(1.05, this.leadShimmer + 0.72 * vel);
        this.leadPrevHue = this.leadHue;
        this.leadHue = (event.note % 12) / 12;
        this.leadPitch = (event.note % 24) / 23;
        this.leadPattern = event.note % 4;
        this.leadGroundEnergy = Math.min(
          1.0,
          Math.max(this.leadGroundEnergy, 0.42) + 0.42 * vel,
        );
        this.leadPulseAge = 0;
        const pairIdx = event.note % 2;
        this.leadActiveLane = pairIdx;
        this.leadLaneGlow = 1.0;
        const leftCatIdx = pairIdx === 0 ? 0 : 1;
        const rightCatIdx = pairIdx === 0 ? 3 : 2;
        this.cats[leftCatIdx].leadGroove = 1.0;
        this.cats[rightCatIdx].leadGroove = 1.0;
        this.spawnLeadEffect(event.note, vel);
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
        // Chord: smooth non-vibrating spiral wave on uncut catnip; gentle upward stretch on cut stubs (never regrows)
        this.chordBloom = 1.0;
        this.chordTripEnergy = Math.min(1.35, this.chordTripEnergy + 0.85 * vel);
        this.chordTwistDir = event.note % 2 === 0 ? 1 : -1;
        this.chordHue = (event.note % 12) / 12;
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
      this.regrowthRate = event.value * 0.65;
    }
  }

  private updateLeadPool(
    pool: LeadFxParticle[],
    mesh: THREE.InstancedMesh,
    dt: number,
    kind: 'ring' | 'comet' | 'beam' | 'star',
  ): void {
    let colorDirty = false;
    for (let i = 0; i < LEAD_POOL_SIZE; i++) {
      const p = pool[i];
      if (!p.active) continue;
      p.life += dt;
      if (p.life >= p.maxLife) {
        p.active = false;
        this.leadDummy.position.set(0, -30, 0);
        this.leadDummy.scale.setScalar(0.001);
        this.leadDummy.rotation.set(0, 0, 0);
      } else {
        const t = p.life / p.maxLife;
        const fade = Math.sin(t * Math.PI);
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;
        if (kind === 'comet') p.vy -= 4.2 * dt;

        this.leadDummy.position.set(p.x, p.y, p.z);
        if (kind === 'ring') {
          const s = p.scaleBase * (0.75 + t * 2.1);
          this.leadDummy.rotation.set(0, t * 2.2, 0);
          this.leadDummy.scale.set(s, s, Math.max(0.25, fade));
        } else if (kind === 'comet') {
          this.leadDummy.rotation.set(0, Math.atan2(p.vx, p.vz), 0);
          this.leadDummy.scale.set(0.65 * fade, 0.65 * fade, p.scaleBase * 3.8 * fade);
        } else if (kind === 'beam') {
          const w = p.scaleBase * (0.65 + (1 - t) * 0.7) * fade;
          const spinSign = p.x < 0 ? -1 : 1;
          this.leadDummy.rotation.set(0, spinSign * p.life * 2.5, 0);
          this.leadDummy.scale.set(w, 0.4 + fade * 0.85, w);
        } else {
          const s = p.scaleBase * (0.65 + fade * 1.35);
          const spinSign = p.x < 0 ? -1 : 1;
          this.leadDummy.rotation.set(
            p.life * 4.5,
            spinSign * p.life * 6.0,
            spinSign * p.life * 3.2,
          );
          this.leadDummy.scale.setScalar(Math.max(0.001, s));
        }
        this.tempColor.setHSL(p.hue, 0.92, 0.5 + fade * 0.25);
        mesh.setColorAt(i, this.tempColor);
        colorDirty = true;
      }
      this.leadDummy.updateMatrix();
      mesh.setMatrixAt(i, this.leadDummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (colorDirty && mesh.instanceColor) {
      mesh.instanceColor.needsUpdate = true;
    }
  }

  update(dt: number, elapsed: number): void {
    const safeDt = Math.min(0.05, Math.max(0, dt));
    const dir = Math.abs(this.tapeSpeed) < 0.02 ? 0 : Math.sign(this.tapeSpeed);
    const now = performance.now();
    const hwClockActive =
      this.transportPlaying && this.clockPulseCount >= 2 && now - this.lastClockPulseMs < 750;
    const recentNote = this.lastMusicalNoteMs > 0 && now - this.lastMusicalNoteMs < 2200;
    const allMuted = this.drumsMuted && this.synthsMuted;
    const isMusicPlaying = !allMuted && (hwClockActive || this.transportPlaying || recentNote);

    const targetBpm = hwClockActive
      ? this.clockBpm
      : this.bpmEstimateConfidence >= 2
        ? this.estimatedBpm
        : this.fallbackBpm;
    this.currentBpm +=
      (Math.max(40, Math.min(220, targetBpm)) - this.currentBpm) * Math.min(1, safeDt * 6);

    const targetMotion = isMusicPlaying && dir !== 0 ? 1 : 0;
    this.motionFactor += (targetMotion - this.motionFactor) * Math.min(1, safeDt * 7.5);
    if (this.motionFactor < 0.005 && targetMotion === 0) {
      this.motionFactor = 0;
    }

    const bpmRatio = this.currentBpm / 120;
    const speedRatio = this.getSpeedRatio();
    const travel = safeDt * this.marchSpeed * bpmRatio * this.motionFactor * dir;

    this.groundScroll += travel;
    this.bladeBoost = Math.max(0, this.bladeBoost - safeDt * 3.0);
    this.bassWarmth = this.synthsMuted ? 0 : Math.max(0, this.bassWarmth - safeDt * 2.2);
    this.leadShimmer = this.synthsMuted ? 0 : Math.max(0, this.leadShimmer - safeDt * 2.5);
    this.leadLaneGlow = this.synthsMuted ? 0 : Math.max(0, this.leadLaneGlow - safeDt * 1.9);
    this.leadGroundEnergy = this.synthsMuted
      ? 0
      : Math.max(0.05, this.leadGroundEnergy - safeDt * 0.72);
    this.leadGroundSmoothed +=
      (this.leadGroundEnergy - this.leadGroundSmoothed) * Math.min(1, safeDt * 12);
    this.leadPulseAge = Math.min(2.0, this.leadPulseAge + safeDt * 1.15);
    for (const mat of [this.leadLinesMatL, this.leadLinesMatR]) {
      const lu = mat.uniforms;
      lu.uTime.value = elapsed;
      lu.uScroll.value = this.groundScroll;
      lu.uEnergy.value = this.leadGroundSmoothed;
      lu.uHue.value = this.leadHue;
      lu.uPrevHue.value = this.leadPrevHue;
      lu.uPitch.value = this.leadPitch;
      lu.uPattern.value = this.leadPattern;
      lu.uPulse.value = this.leadPulseAge;
    }
    this.chordBloom = this.synthsMuted ? 0 : Math.max(0, this.chordBloom - safeDt * 1.4);

    this.chordTripEnergy = this.synthsMuted ? 0 : Math.max(0, this.chordTripEnergy - safeDt * 0.55);
    this.chordTripSmoothed +=
      (this.chordTripEnergy - this.chordTripSmoothed) * Math.min(1, safeDt * 4.2);
    this.chordTripPhase +=
      safeDt * (0.95 + this.chordTripSmoothed * 0.65) * this.chordTwistDir;

    this.arpEnergy = this.synthsMuted ? 0 : Math.max(0.18, this.arpEnergy - safeDt * 0.65);
    this.arpHue += (this.arpTargetHue - this.arpHue) * Math.min(1, safeDt * 1.8);
    this.arpFlow +=
      safeDt * (0.4 + this.arpEnergy * 1.1) * this.motionFactor * (dir === 0 ? 0 : dir);

    const m = this.motionFactor;
    const hopTempoScale = Math.max(0.85, Math.min(2.0, this.currentBpm / 120));
    const hopDt = Math.min(0.1, Math.abs(dt));
    const hopSteps = Math.max(1, Math.ceil(hopDt / (1 / 60)));
    const hopStepDt = hopDt / hopSteps;

    // Animate cats & chunky mowers marching forward in -Z (stand still when stopped/all muted!)
    for (let i = 0; i < this.cats.length; i++) {
      const cat = this.cats[i];
      cat.turbo = Math.max(0, cat.turbo - safeDt * 1.6);
      cat.leadGroove = this.synthsMuted ? 0 : Math.max(0, cat.leadGroove - safeDt * 2.1);
      cat.tiltImpulse *= Math.exp(-8 * safeDt);

      const turboScale = 1 + cat.turbo * 0.55;
      cat.stridePhase += safeDt * 8.2 * bpmRatio * (1 + cat.turbo * 0.45) * m * dir;

      // Hop lift & soft ceiling clamp (substepped on real frame time so slow frames can't strand cats mid-air)
      const hopGravity = 16.5 * hopTempoScale * hopTempoScale;
      for (let s = 0; s < hopSteps; s++) {
        cat.hopVel -= hopGravity * hopStepDt;
        cat.hopY = Math.max(0, cat.hopY + cat.hopVel * hopStepDt);
        if (cat.hopY > 3.8) {
          cat.hopY = 3.8;
          cat.hopVel = Math.min(0, cat.hopVel);
        }
        if (cat.hopY === 0 && cat.hopVel < 0) cat.hopVel = 0;
      }

      const stride = Math.sin(cat.stridePhase) * m;
      const bob = Math.abs(Math.cos(cat.stridePhase)) * 0.07 * turboScale * m;
      const grooveBounce = Math.sin(elapsed * 18 + i) * 0.08 * cat.leadGroove * m;

      cat.root.position.set(
        cat.laneX,
        cat.hopY,
        cat.baseZ - cat.turbo * 0.65 * m,
      );
      cat.root.rotation.x = Math.min(0.28, cat.hopY * 0.14);
      cat.bodyGroup.position.y = 0.56 + bob + Math.abs(grooveBounce);
      cat.bodyGroup.rotation.z = stride * 0.045 + grooveBounce * 1.2;
      cat.headGroup.rotation.y =
        Math.sin(elapsed * 1.1 + i * 1.7) * 0.16 * m + Math.sin(elapsed * 14) * 0.25 * cat.leadGroove;
      cat.headGroup.rotation.x = -cat.leadGroove * 0.18 * (0.5 + 0.5 * Math.sin(elapsed * 20));
      cat.headGroup.rotation.z = Math.cos(elapsed * 0.9 + i) * 0.05 * m;

      // Alternating paw gait (smoothly returns to neutral stand when still)
      cat.legL.rotation.x = stride * 0.58;
      cat.legR.rotation.x = -stride * 0.58;
      cat.armL.rotation.x = stride * 0.12 - 0.1;
      cat.armR.rotation.x = -stride * 0.12 - 0.1;

      // Upright expressive segmented tail (sways gently while moving, still when parked)
      for (let s = 0; s < cat.tailSegments.length; s++) {
        const seg = cat.tailSegments[s];
        const whip = Math.sin(elapsed * 4.5 + i * 1.3 - s * 0.65) * 0.16 * m;
        seg.rotation.z = whip + grooveBounce * 0.8;
        seg.rotation.x = (s === 0 ? 0.5 : 0.12) + cat.turbo * 0.24 * m;
      }

      // Mower rumble, wheels & spinning cross-blade
      cat.mowerGroup.rotation.z = cat.tiltImpulse;
      cat.mowerGroup.position.y = 0.16 + Math.sin(elapsed * 22 + i) * 0.008 * turboScale * m;
      cat.bladePivot.rotation.y += safeDt * (18 + this.bladeBoost * 24) * bpmRatio * m * dir;
      for (const w of cat.wheels) {
        w.rotation.x -= travel * 5.2;
      }
    }

    // Scroll catnip field +Z relative to cats (-Z forward motion) & slice stalks when moving & grounded
    const shardsPerStalk = Math.max(0.18, Math.min(2.0, Math.pow(speedRatio, 1.5) * 0.78));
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

      if (this.regrowthRate > 0 && this.nipCut[i] > 0) {
        this.nipCut[i] = Math.max(0, this.nipCut[i] - safeDt * this.regrowthRate);
      }

      if (m > 0.05) {
        for (let c = 0; c < this.cats.length; c++) {
          const cat = this.cats[c];
          if (cat.hopY > MOWER_AIRBORNE_CUT_Y) continue;
          const mowerX = cat.root.position.x;
          const mowerZ = cat.root.position.z - 0.64;
          if (
            Math.abs(this.nipX[i] - mowerX) < 1.02 &&
            Math.abs(z - mowerZ) < 0.72 &&
            this.nipCut[i] < 0.85
          ) {
            this.nipCut[i] = 1.0;
            this.shardFraction += shardsPerStalk;
            const emitCount = Math.floor(this.shardFraction);
            this.shardFraction -= emitCount;
            if (emitCount > 0) {
              this.emitClippings(mowerX, 0.16 + cat.hopY * 0.5, mowerZ, emitCount, speedRatio);
            }
          }
        }
      }
    }
    this.syncCatnipInstances(elapsed);

    // Update spraying catnip & blossom shards
    for (let i = 0; i < CLIPPING_COUNT; i++) {
      const c = this.clippings[i];
      if (!c.active) continue;
      c.life += safeDt;
      if (c.life >= c.maxLife) {
        c.active = false;
        this.clippingDummy.position.set(0, -30, 0);
        this.clippingDummy.scale.setScalar(0.001);
      } else {
        c.vy -= 9.5 * safeDt;
        c.x += c.vx * safeDt;
        c.y = Math.max(0.02, c.y + c.vy * safeDt);
        c.z += c.vz * safeDt + travel;
        c.rot += c.vRot * safeDt;
        const fade = 1 - c.life / c.maxLife;
        this.clippingDummy.position.set(c.x, c.y, c.z);
        this.clippingDummy.rotation.set(c.rot, c.rot * 0.7, c.rot * 0.4);
        this.clippingDummy.scale.setScalar(0.62 + fade * 0.65);
      }
      this.clippingDummy.updateMatrix();
      this.clippingMesh.setMatrixAt(i, this.clippingDummy.matrix);
    }
    this.clippingMesh.instanceMatrix.needsUpdate = true;

    // Update Lead pitch-varied pools
    this.updateLeadPool(this.leadRings, this.leadRingMesh, safeDt, 'ring');
    this.updateLeadPool(this.leadComets, this.leadCometMesh, safeDt, 'comet');
    this.updateLeadPool(this.leadBeams, this.leadBeamMesh, safeDt, 'beam');
    this.updateLeadPool(this.leadStars, this.leadStarMesh, safeDt, 'star');

    // Update Arp pollen fireflies
    for (let i = 0; i < POLLEN_COUNT; i++) {
      this.pollenEnergy[i] = this.synthsMuted ? 0 : Math.max(0, this.pollenEnergy[i] - safeDt * 1.4);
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

    this.laneRailMat.opacity = this.synthsMuted ? 0.24 : 0.24 + Math.min(0.32, this.bassWarmth * 0.24);

    // Dreamy soft psychedelic Arp aurora sky, moon halo, fog & sleepy cat
    if (this.vrBackdropGroup.visible) {
      const su = this.skyMat.uniforms;
      su.uTime.value = elapsed;
      su.uArpHue.value = this.arpHue;
      su.uArpEnergy.value = this.synthsMuted ? 0 : this.arpEnergy;
      su.uArpFlow.value = this.arpFlow;
      su.uChordHue.value = this.chordHue;
      su.uBassWarmth.value = 0;

      const breath = 1 + (this.synthsMuted ? 0 : Math.sin(elapsed * 1.1) * 0.04 + this.bassWarmth * 0.06);
      this.sleepyCatGroup.scale.set(1, breath, 1);
      this.sleepyTail.rotation.y = Math.sin(elapsed * 1.7) * 0.25;
      this.orbMat.color.setHSL((this.arpHue + 0.12) % 1, 0.55, 0.78);
      this.orbHaloMat.color.setHSL(this.arpHue, 0.72, 0.72);
      this.orbHaloMat.opacity = this.synthsMuted ? 0 : 0.16 + this.arpEnergy * 0.34;
      if (this.synthsMuted) {
        this.laneGroundMat.emissive.setRGB(0, 0, 0);
      } else {
        this.laneGroundMat.emissive.setHSL(0.4, 0.68, Math.min(0.2, this.bassWarmth * 0.15));
      }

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
    fMat.emissiveIntensity = 0.22 + this.leadShimmer * 0.85 + this.chordBloom * 0.35;
    const trip = this.chordTripSmoothed;
    const leadPairAbsX = Math.abs(LANE_XS[this.leadActiveLane]);

    for (let i = 0; i < CATNIP_COUNT; i++) {
      const cut = this.nipCut[i];
      const baseH = this.nipBaseScale[i];
      const stalkH = baseH * (1 - cut * 0.78);
      const wave = Math.sin(this.nipZ[i] * 0.42 + this.nipX[i] * 0.55 - this.chordTripPhase);
      const ripple = Math.cos(
        this.nipZ[i] * 0.28 - this.nipX[i] * 0.65 + this.chordTripPhase * 0.8,
      );

      if (cut >= 0.5) {
        // Already-mowed cone stub stays cut (never regrows) and rises gently upward on Chord
        const stubBoost = 1 + (0.45 + 0.25 * (wave * 0.5 + 0.5)) * trip;
        const finalH = stalkH * stubBoost;
        this.catnipDummy.position.set(
          this.nipX[i],
          0.06 * trip * (0.5 + 0.5 * wave),
          this.nipZ[i],
        );
        this.catnipDummy.rotation.set(0, this.nipPhase[i], 0);
        this.catnipDummy.scale.set(0.95, finalH, 0.95);
        this.catnipDummy.updateMatrix();
        this.catnipLeafMesh.setMatrixAt(i, this.catnipDummy.matrix);

        this.tempColor.copy(this.nipStubColor);
        if (trip > 0.02) {
          this.tripColor.setHSL(this.chordHue, 0.65, 0.55);
          this.tempColor.lerp(this.tripColor, Math.min(0.45, trip * 0.35));
        }
        this.catnipLeafMesh.setColorAt(i, this.tempColor);

        this.catnipDummy.position.set(this.nipX[i], -10, this.nipZ[i]);
        this.catnipDummy.scale.setScalar(0.001);
        this.catnipDummy.updateMatrix();
        this.catnipFlowerMesh.setMatrixAt(i, this.catnipDummy.matrix);
      } else {
        // Uncut catnip smoothly undulates, twists softly, and lifts helical blossoms on Chord (no jitter!)
        const sway = Math.sin(elapsed * 2.5 + this.nipPhase[i]) * 0.07;
        const tripStretch = 1 + wave * 0.36 * trip;
        const tripLeanX = wave * 0.22 * trip;
        const tripLeanZ = ripple * 0.22 * trip;
        const tripSpinY = this.nipPhase[i] + this.chordTripPhase * 0.28 * trip;
        const finalH = Math.max(0.14, stalkH * tripStretch);

        this.catnipDummy.position.set(this.nipX[i], 0, this.nipZ[i]);
        this.catnipDummy.rotation.set(sway + tripLeanX, tripSpinY, sway * 0.7 + tripLeanZ);
        this.catnipDummy.scale.set(0.85, finalH, 0.85);
        this.catnipDummy.updateMatrix();
        this.catnipLeafMesh.setMatrixAt(i, this.catnipDummy.matrix);

        this.tempColor.copy(this.nipBaseColor);
        if (trip > 0.02) {
          this.tripColor.setHSL((((this.chordHue + wave * 0.16) % 1) + 1) % 1, 0.72, 0.54);
          this.tempColor.lerp(this.tripColor, Math.min(0.65, trip * 0.55));
        }
        this.catnipLeafMesh.setColorAt(i, this.tempColor);

        const flowerScale = Math.max(
          0.001,
          (1 - cut * 1.25) * baseH * (1 + Math.max(0, wave) * 0.28 * trip),
        );
        const liftY = finalH * 0.55 + Math.max(0, wave + 0.3) * 0.5 * trip;
        const orbitX = Math.cos(tripSpinY) * 0.14 * trip;
        const orbitZ = Math.sin(tripSpinY) * 0.14 * trip;

        this.catnipDummy.position.set(this.nipX[i] + orbitX, liftY, this.nipZ[i] + orbitZ);
        this.catnipDummy.rotation.set(tripLeanX * 1.2, tripSpinY, tripLeanZ * 1.2);
        this.catnipDummy.scale.setScalar(flowerScale);
        this.catnipDummy.updateMatrix();
        this.catnipFlowerMesh.setMatrixAt(i, this.catnipDummy.matrix);

        this.tempColor.copy(this.flowerBaseColor).lerp(this.flowerGlowColor, this.leadShimmer * 0.7);
        if (this.leadLaneGlow > 0.02 && Math.abs(Math.abs(this.nipX[i]) - leadPairAbsX) < 1.1) {
          this.tripColor.setHSL(this.leadHue, 0.92, 0.72);
          this.tempColor.lerp(this.tripColor, Math.min(0.85, this.leadLaneGlow * 0.78));
        } else if (trip > 0.02) {
          this.tripColor.setHSL((((this.chordHue + 0.35 + ripple * 0.18) % 1) + 1) % 1, 0.8, 0.68);
          this.tempColor.lerp(this.tripColor, Math.min(0.75, trip * 0.62));
        }
        this.catnipFlowerMesh.setColorAt(i, this.tempColor);
      }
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
    this.leadRingMesh.dispose();
    this.leadCometMesh.dispose();
    this.leadBeamMesh.dispose();
    this.leadStarMesh.dispose();
    this.pollenMesh.dispose();
  }
}
