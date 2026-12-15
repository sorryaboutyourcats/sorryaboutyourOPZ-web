import * as THREE from 'three';
import type { MidiCCEvent, MidiNoteEvent, MuteSnapshot, TapeSnapshot } from '../midi/types';
import type { VisualizerScene, XrSessionMode } from './VisualizerScene';

const RING_COUNT = 28;
const PETAL_COUNT = 24;
const MOTE_COUNT = 460;
const PERC_SHARD_COUNT = 96;
const MONOLITH_COUNT = 18;
const OUTER_RAIL_COUNT = 16;
const COMET_COUNT = 12;
const RIBBON_SEGMENTS = 64;
const TUNNEL_RADIUS = 9.2;
const TUNNEL_LENGTH = 96;
const PORTAL_Z = -44;

interface BardoPalette {
  name: string;
  bg: number;
  colorA: number;
  colorB: number;
  colorC: number;
  portalHex: number;
}

const BARDO_PALETTES: readonly BardoPalette[] = [
  {
    name: 'Lotus Nirvana',
    bg: 0x05020d,
    colorA: 0x3b82f6,
    colorB: 0xe879f9,
    colorC: 0xfde047,
    portalHex: 0xfffbeb,
  },
  {
    name: 'Astral Clear Light',
    bg: 0x030712,
    colorA: 0x06b6d4,
    colorB: 0xa855f7,
    colorC: 0xf472b6,
    portalHex: 0xf0f9ff,
  },
  {
    name: 'Solar Amrita',
    bg: 0x0d0408,
    colorA: 0xf97316,
    colorB: 0xfacc15,
    colorC: 0xf43f5e,
    portalHex: 0xfef9c3,
  },
  {
    name: 'Emerald Bardo',
    bg: 0x020c0a,
    colorA: 0x10b981,
    colorB: 0x38bdf8,
    colorC: 0xc084fc,
    portalHex: 0xecfdf5,
  },
];

const TUNNEL_VERT = /* glsl */ `
  varying vec3 vLocalPos;
  varying float vRidge;

  uniform float uFlow;
  uniform float uSymmetry;
  uniform float uSampleSculpt;

  void main() {
    float angle = atan(position.y, position.x);
    float sym = floor(uSymmetry + 0.5);
    float halfSym = max(2.0, floor(sym * 0.5));

    float ridge = sin(angle * halfSym + position.z * 0.14 - uFlow * 1.2)
      * cos(angle * sym - position.z * 0.09 + uFlow * 0.7);
    vec2 radial = normalize(position.xy);
    vec3 displaced = position + vec3(radial * (ridge * uSampleSculpt * 1.55), 0.0);

    vLocalPos = position;
    vRidge = ridge;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(displaced, 1.0);
  }
`;

const TUNNEL_FRAG = /* glsl */ `
  precision highp float;
  varying vec3 vLocalPos;
  varying float vRidge;

  uniform float uFlow;
  uniform float uTwist;
  uniform float uSymmetry;
  uniform float uBassPulse;
  uniform float uKickWave;
  uniform float uWarp;
  uniform float uSampleSculpt;
  uniform float uArpLines;
  uniform float uArFade;
  uniform vec3 uColorA;
  uniform vec3 uColorB;
  uniform vec3 uColorC;

  void main() {
    // Continuous Cartesian angle guarantees 100% seamless 360-degree wrap around bottom/sides
    float angle = atan(vLocalPos.y, vLocalPos.x);
    float depthT = clamp(0.5 - vLocalPos.z / 96.0, 0.0, 1.0);

    float sym = floor(uSymmetry + 0.5);
    float halfSym = max(2.0, floor(sym * 0.5));
    float doubleHalfSym = halfSym * 2.0;

    float spiral = angle * sym + depthT * (14.0 + uTwist * 8.0) - uFlow * 1.4;
    float counter = angle * halfSym - depthT * 10.0 - uFlow * 2.1;
    float lattice = angle * doubleHalfSym - depthT * 16.0 - uFlow * 2.6;

    float band1 = 0.5 + 0.5 * sin(spiral + sin(counter) * (1.1 + uWarp * 1.4));
    float band2 = 0.5 + 0.5 * cos(lattice + depthT * 18.0 - uFlow * 1.6);
    float sacredLattice = pow(max(0.0, sin(angle * sym) * sin(depthT * 36.0 - uFlow * 4.5)), 2.0);
    float outerRails = pow(abs(cos(angle * 8.0)), 22.0) * (0.22 + uArpLines * 0.85);

    // Traveling shockwave from portal or viewer
    float pulseWave = exp(-pow(fract(depthT * 2.4 - uFlow * 0.65) - 0.5, 2.0) * 32.0) * uKickWave;

    vec3 col = mix(uColorA, uColorB, band1);
    col = mix(col, uColorC, pow(band2, 1.5) * 0.7);
    col += uColorC * sacredLattice * (0.42 + uBassPulse * 0.7);
    col += mix(uColorB, uColorC, 0.5) * outerRails * (0.75 + uArpLines * 0.9);
    col += uColorC * max(0.0, vRidge) * uSampleSculpt * 0.55;
    col += vec3(1.0, 0.96, 0.85) * pulseWave * 0.9;

    // Brighten dramatically toward the crossing portal end (depthT -> 1)
    float farGlow = pow(depthT, 2.2) * (1.35 + uBassPulse * 0.6);
    col = mix(col, vec3(1.0, 0.98, 0.92), clamp(farGlow * 0.78, 0.0, 0.92));

    // Near fade so viewer isn't harsh-clipped, stronger in AR passthrough so it floats as a dimensional gateway
    float nearMask = smoothstep(mix(0.02, 0.28, uArFade), mix(0.18, 0.58, uArFade), depthT);
    float edgeMask = 0.35 + 0.65 * pow(band1 * 0.6 + band2 * 0.4, 0.85);
    float alpha = mix(1.0, clamp(nearMask * (0.42 + edgeMask * 0.55 + farGlow * 0.5), 0.0, 0.94), uArFade);

    if (alpha < 0.01) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

interface CometItem {
  active: boolean;
  angle: number;
  rad: number;
  z: number;
  speed: number;
  length: number;
  hue: number;
  life: number;
  maxLife: number;
}

export class BardoCrossingScene implements VisualizerScene {
  readonly id = 'bardocrossing' as const;
  readonly keyBinding = '3';
  readonly name = 'Tunnel';
  readonly description =
    'Seamless 360° Panoramical-inspired psychedelic light tunnel, crystal shards, outer Arp rails & 3D Lead ribbons (VR/AR ready)';
  readonly supportsNativeXr = true;

  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;

  private readonly tunnelRoot = new THREE.Group();
  private readonly disposables: Array<{ dispose(): void }> = [];

  private readonly innerLight: THREE.PointLight;
  private readonly tunnelMat: THREE.ShaderMaterial;
  private readonly tunnelMesh: THREE.Mesh;

  // Blinding far crossing singularity + lotus iris + Lead star flare
  private readonly portalCoreMat: THREE.MeshBasicMaterial;
  private readonly portalHaloMat: THREE.MeshBasicMaterial;
  private readonly petalMesh: THREE.InstancedMesh;
  private readonly petalDummy = new THREE.Object3D();
  private readonly leadStarGroup = new THREE.Group();
  private readonly leadStarMat: THREE.MeshBasicMaterial;

  // Instanced sacred mandala rib rings traveling along Z
  private readonly ringMesh: THREE.InstancedMesh;
  private readonly ringDummy = new THREE.Object3D();
  private readonly ringZ = new Float32Array(RING_COUNT);
  private readonly ringPhase = new Float32Array(RING_COUNT);
  private readonly ringArpPulse = new Float32Array(RING_COUNT);
  private readonly ringColorTemp = new THREE.Color();

  // Panoramical Perc crystalline shard ridges (Ch 3)
  private readonly percShardMesh: THREE.InstancedMesh;
  private readonly shardDummy = new THREE.Object3D();
  private readonly shardEnergy = new Float32Array(PERC_SHARD_COUNT);
  private readonly shardColorTemp = new THREE.Color();

  // Panoramical Sample floating monolith slabs (Ch 4)
  private readonly monolithMesh: THREE.InstancedMesh;
  private readonly monolithDummy = new THREE.Object3D();
  private readonly monolithColorTemp = new THREE.Color();

  // Arp 16 luminous outer longitudinal rails (Ch 7)
  private readonly outerRailMesh: THREE.InstancedMesh;
  private readonly railDummy = new THREE.Object3D();
  private readonly railEnergy = new Float32Array(OUTER_RAIL_COUNT);
  private readonly railColorTemp = new THREE.Color();

  // 3 Thick Volumetric 3D Lead Ribbons + 12 Soaring Lead Comets (Ch 6)
  private readonly ribbonMeshes: THREE.Mesh[] = [];
  private readonly ribbonMats: THREE.MeshBasicMaterial[] = [];
  private readonly cometMesh: THREE.InstancedMesh;
  private readonly cometDummy = new THREE.Object3D();
  private readonly comets: CometItem[] = [];
  private cometCursor = 0;

  // 460 Soul motes rushing toward / out of the portal
  private readonly moteMesh: THREE.InstancedMesh;
  private readonly moteDummy = new THREE.Object3D();
  private readonly moteAngle = new Float32Array(MOTE_COUNT);
  private readonly moteRad = new Float32Array(MOTE_COUNT);
  private readonly moteZ = new Float32Array(MOTE_COUNT);
  private readonly moteFlash = new Float32Array(MOTE_COUNT);
  private readonly moteBaseColor = new THREE.Color(0x93c5fd);
  private readonly moteFlashColor = new THREE.Color(0xffffff);

  // Scratch colors (avoid per-frame allocations)
  private readonly targetColorA = new THREE.Color();
  private readonly targetColorB = new THREE.Color();
  private readonly targetColorC = new THREE.Color();
  private readonly upVec = new THREE.Vector3(0, 1, 0);
  private readonly dirVec = new THREE.Vector3();
  private readonly sideVec = new THREE.Vector3();

  // Dynamics & OP-Z controls
  private xrMode: XrSessionMode = 'none';
  private paletteIdx = 0;
  private flowTime = 0;
  private travelSpeed = 12.0;
  private twistSpeed = 0.65;
  private symmetryCount = 8;

  private kickWave = 0;
  private snareSpin = 0;
  private snareSpinDir = 1;
  private percGlint = 0;
  private percWaveCursor = 0;
  private percHue = 0.08;
  private sampleWarp = 0;
  private sampleSculpt = 0;
  private monolithFlip = 0;
  private monolithFlipDir = 1;
  private bassBreath = 0;
  private leadAmp = 0.42;
  private leadPulse = 0;
  private leadHue = 0.85;
  private arpLinesPulse = 0;
  private arpHue = 0.52;
  private tapeSpeed = 1.0;
  private tapeFilter = 0.5;
  private tapeResonance = 0;

  constructor() {
    const pal = BARDO_PALETTES[0];
    this.scene.background = new THREE.Color(pal.bg);
    this.scene.fog = new THREE.FogExp2(pal.bg, 0.012);

    this.camera = new THREE.PerspectiveCamera(68, 16 / 9, 0.1, 140);
    this.camera.position.set(0, 0, 5.5);
    this.camera.lookAt(0, 0, PORTAL_Z);

    // Interior Panoramical lighting for faceted shards & floating monoliths
    const hemi = new THREE.HemisphereLight(0xe0e7ff, 0x3b0764, 1.1);
    this.innerLight = new THREE.PointLight(0xfef08a, 4.5, 65);
    this.innerLight.position.set(0, 0, -14);
    this.tunnelRoot.add(hemi, this.innerLight);

    // 1. Seamless shader-driven 360° psychedelic crossing tunnel (Cartesian angle + Panoramical morph)
    const tunnelGeo = new THREE.CylinderGeometry(
      TUNNEL_RADIUS,
      TUNNEL_RADIUS,
      TUNNEL_LENGTH,
      64,
      48,
      true,
    );
    tunnelGeo.rotateX(Math.PI / 2);

    this.tunnelMat = new THREE.ShaderMaterial({
      vertexShader: TUNNEL_VERT,
      fragmentShader: TUNNEL_FRAG,
      side: THREE.BackSide,
      transparent: false,
      depthWrite: true,
      uniforms: {
        uFlow: { value: 0 },
        uTwist: { value: 0.6 },
        uSymmetry: { value: 8.0 },
        uBassPulse: { value: 0 },
        uKickWave: { value: 0 },
        uWarp: { value: 0 },
        uSampleSculpt: { value: 0 },
        uArpLines: { value: 0 },
        uArFade: { value: 0 },
        uColorA: { value: new THREE.Color(pal.colorA) },
        uColorB: { value: new THREE.Color(pal.colorB) },
        uColorC: { value: new THREE.Color(pal.colorC) },
      },
    });
    this.tunnelMesh = new THREE.Mesh(tunnelGeo, this.tunnelMat);
    this.tunnelMesh.position.z = -18;
    this.tunnelRoot.add(this.tunnelMesh);
    this.disposables.push(tunnelGeo, this.tunnelMat);

    // 2. Blinding White-Gold Crossing Portal, Lotus Iris & Lead Star Flare
    const coreGeo = new THREE.CircleGeometry(4.4, 48);
    this.portalCoreMat = new THREE.MeshBasicMaterial({
      color: pal.portalHex,
      transparent: true,
      opacity: 0.96,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const coreMesh = new THREE.Mesh(coreGeo, this.portalCoreMat);
    coreMesh.position.z = PORTAL_Z;
    this.tunnelRoot.add(coreMesh);

    const haloGeo = new THREE.RingGeometry(4.0, 10.5, 48);
    this.portalHaloMat = new THREE.MeshBasicMaterial({
      color: pal.colorC,
      transparent: true,
      opacity: 0.55,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const haloMesh = new THREE.Mesh(haloGeo, this.portalHaloMat);
    haloMesh.position.z = PORTAL_Z + 0.15;
    this.tunnelRoot.add(haloMesh);
    this.disposables.push(coreGeo, this.portalCoreMat, haloGeo, this.portalHaloMat);

    this.leadStarMat = new THREE.MeshBasicMaterial({
      color: 0xfde047,
      transparent: true,
      opacity: 0.45,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const starBladeGeo = new THREE.PlaneGeometry(1.1, 14.5);
    const bladeA = new THREE.Mesh(starBladeGeo, this.leadStarMat);
    const bladeB = new THREE.Mesh(starBladeGeo, this.leadStarMat);
    bladeB.rotation.z = Math.PI * 0.5;
    const starRingGeo = new THREE.RingGeometry(5.6, 6.2, 32);
    const starRing = new THREE.Mesh(starRingGeo, this.leadStarMat);
    this.leadStarGroup.add(bladeA, bladeB, starRing);
    this.leadStarGroup.position.z = PORTAL_Z + 0.8;
    this.tunnelRoot.add(this.leadStarGroup);
    this.disposables.push(starBladeGeo, starRingGeo, this.leadStarMat);

    // Lotus petals orbiting the crossing aperture
    const petalGeo = new THREE.ConeGeometry(0.95, 5.2, 4);
    const petalMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.42,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.petalMesh = new THREE.InstancedMesh(petalGeo, petalMat, PETAL_COUNT);
    this.petalMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.petalMesh.position.z = PORTAL_Z + 0.5;
    this.tunnelRoot.add(this.petalMesh);
    this.disposables.push(petalGeo, petalMat);

    // 3. 28 Sacred Mandala Rib Rings rushing along Z (pulse on Arp & Kick)
    const ringGeo = new THREE.TorusGeometry(TUNNEL_RADIUS * 0.9, 0.085, 8, 8);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.ringMesh = new THREE.InstancedMesh(ringGeo, ringMat, RING_COUNT);
    this.ringMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.tunnelRoot.add(this.ringMesh);
    this.disposables.push(ringGeo, ringMat);

    for (let i = 0; i < RING_COUNT; i++) {
      this.ringZ[i] = PORTAL_Z + (i / RING_COUNT) * 62;
      this.ringPhase[i] = i * 0.45;
      this.ringColorTemp.setHSL((i / RING_COUNT) % 1, 0.9, 0.65);
      this.ringMesh.setColorAt(i, this.ringColorTemp);
    }
    if (this.ringMesh.instanceColor) this.ringMesh.instanceColor.needsUpdate = true;

    // 4. Ch 3 Perc: 96 Panoramical Crystalline Shard Ridges erupting radially inward
    const shardGeo = new THREE.ConeGeometry(0.46, 3.0, 3);
    shardGeo.rotateX(Math.PI / 2); // Align cone tip with +Z so lookAt(0,0,z) points tip inward
    const shardMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.28,
      metalness: 0.35,
      flatShading: true,
    });
    this.percShardMesh = new THREE.InstancedMesh(shardGeo, shardMat, PERC_SHARD_COUNT);
    this.percShardMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.tunnelRoot.add(this.percShardMesh);
    this.disposables.push(shardGeo, shardMat);

    // 5. Ch 4 Sample: 18 Panoramical Floating Monolith Slabs orbiting inside the tunnel
    const monolithGeo = new THREE.BoxGeometry(1.1, 0.38, 2.6);
    const monolithMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.22,
      metalness: 0.45,
      emissive: 0x38bdf8,
      emissiveIntensity: 0.35,
      flatShading: true,
    });
    this.monolithMesh = new THREE.InstancedMesh(monolithGeo, monolithMat, MONOLITH_COUNT);
    this.monolithMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.tunnelRoot.add(this.monolithMesh);
    this.disposables.push(monolithGeo, monolithMat);

    // 6. Ch 7 Arp: 16 Outer Lattice Energy Rails running full length along TUNNEL_RADIUS * 0.92
    const railGeo = new THREE.BoxGeometry(0.11, 0.11, 66);
    const railMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.outerRailMesh = new THREE.InstancedMesh(railGeo, railMat, OUTER_RAIL_COUNT);
    this.outerRailMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.tunnelRoot.add(this.outerRailMesh);
    this.disposables.push(railGeo, railMat);
    for (let i = 0; i < OUTER_RAIL_COUNT; i++) {
      this.railColorTemp.setHSL((i / OUTER_RAIL_COUNT) % 1, 0.85, 0.6);
      this.outerRailMesh.setColorAt(i, this.railColorTemp);
    }
    if (this.outerRailMesh.instanceColor) this.outerRailMesh.instanceColor.needsUpdate = true;

    // 7. Ch 6 Lead: 3 Volumetric Glowing 3D Ribbon Strips + 12 Soaring Comet Streaks
    const ribbonIndices: number[] = [];
    for (let i = 0; i < RIBBON_SEGMENTS - 1; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      ribbonIndices.push(a, b, c, b, d, c);
    }
    for (let h = 0; h < 3; h++) {
      const rGeo = new THREE.BufferGeometry();
      const posArr = new Float32Array(RIBBON_SEGMENTS * 2 * 3);
      rGeo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
      rGeo.setIndex(ribbonIndices);
      const rMat = new THREE.MeshBasicMaterial({
        color: h === 0 ? pal.colorA : h === 1 ? pal.colorB : pal.colorC,
        transparent: true,
        opacity: 0.78,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const rMesh = new THREE.Mesh(rGeo, rMat);
      rMesh.frustumCulled = false;
      this.ribbonMeshes.push(rMesh);
      this.ribbonMats.push(rMat);
      this.tunnelRoot.add(rMesh);
      this.disposables.push(rGeo, rMat);
    }

    const cometGeo = new THREE.OctahedronGeometry(0.32, 0);
    const cometMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.cometMesh = new THREE.InstancedMesh(cometGeo, cometMat, COMET_COUNT);
    this.cometMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.tunnelRoot.add(this.cometMesh);
    this.disposables.push(cometGeo, cometMat);
    for (let i = 0; i < COMET_COUNT; i++) {
      this.comets.push({
        active: false,
        angle: 0,
        rad: 4,
        z: PORTAL_Z,
        speed: 35,
        length: 6,
        hue: 0.85,
        life: 0,
        maxLife: 1.0,
      });
      this.cometDummy.position.set(0, 0, PORTAL_Z - 40);
      this.cometDummy.scale.setScalar(0.001);
      this.cometDummy.updateMatrix();
      this.cometMesh.setMatrixAt(i, this.cometDummy.matrix);
    }

    // 8. 460 Luminous Soul Motes
    const moteGeo = new THREE.OctahedronGeometry(0.12, 0);
    const moteMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.88,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.moteMesh = new THREE.InstancedMesh(moteGeo, moteMat, MOTE_COUNT);
    this.moteMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.tunnelRoot.add(this.moteMesh);
    this.disposables.push(moteGeo, moteMat);

    for (let i = 0; i < MOTE_COUNT; i++) {
      this.moteAngle[i] = Math.random() * Math.PI * 2;
      this.moteRad[i] = 2.0 + Math.random() * (TUNNEL_RADIUS - 2.4);
      this.moteZ[i] = PORTAL_Z + Math.random() * 64;
      this.moteMesh.setColorAt(i, this.moteBaseColor);
    }
    if (this.moteMesh.instanceColor) this.moteMesh.instanceColor.needsUpdate = true;

    this.scene.add(this.tunnelRoot);
  }

  private launchLeadComet(note: number, vel: number): void {
    const c = this.comets[this.cometCursor];
    this.cometCursor = (this.cometCursor + 1) % COMET_COUNT;
    c.active = true;
    c.angle = ((note % 24) / 24) * Math.PI * 2 + Math.random() * 0.25;
    c.rad = 2.4 + ((note % 7) / 6) * 3.8;
    c.z = 8;
    c.speed = 32 + vel * 24;
    c.length = 5.5 + vel * 5.5;
    c.hue = (note % 24) / 24;
    c.life = 0;
    c.maxLife = 1.35;
  }

  setXrMode(mode: XrSessionMode): void {
    this.xrMode = mode;
    const pal = BARDO_PALETTES[this.paletteIdx];
    if (mode === 'ar') {
      this.scene.background = null;
      this.scene.fog = null;
      this.tunnelMat.transparent = true;
      this.tunnelMat.depthWrite = false;
      this.tunnelMat.needsUpdate = true;
      this.tunnelMat.uniforms.uArFade.value = 1.0;
      this.tunnelRoot.scale.set(0.32, 0.32, 0.36);
      this.tunnelRoot.position.set(0, 1.45, -2.2);
    } else if (mode === 'vr') {
      this.scene.background = new THREE.Color(pal.bg);
      this.scene.fog = new THREE.FogExp2(pal.bg, 0.012);
      this.tunnelMat.transparent = false;
      this.tunnelMat.depthWrite = true;
      this.tunnelMat.needsUpdate = true;
      this.tunnelMat.uniforms.uArFade.value = 0.0;
      this.tunnelRoot.scale.set(1, 1, 1);
      this.tunnelRoot.position.set(0, 1.55, 0);
    } else {
      this.scene.background = new THREE.Color(pal.bg);
      this.scene.fog = new THREE.FogExp2(pal.bg, 0.012);
      this.tunnelMat.transparent = false;
      this.tunnelMat.depthWrite = true;
      this.tunnelMat.needsUpdate = true;
      this.tunnelMat.uniforms.uArFade.value = 0.0;
      this.tunnelRoot.scale.set(1, 1, 1);
      this.tunnelRoot.position.set(0, 0, 0);
    }
  }

  onTape(tape: TapeSnapshot): void {
    this.tapeSpeed = tape.speed;
    this.tapeFilter = tape.filter;
    this.tapeResonance = tape.resonance;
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
        // Kick: portal shockwave & mandala pulse
        this.kickWave = Math.min(1.8, this.kickWave + 1.15 * vel);
        break;
      }
      case 2: {
        // Snare: flip iris lotus spin direction & sharp angular twist
        this.snareSpinDir *= -1;
        this.snareSpin += this.snareSpinDir * (2.6 * vel);
        break;
      }
      case 3: {
        // Perc: Panoramical sweeping crystalline shard eruption + inner mote sparkle
        this.percGlint = Math.min(1.5, this.percGlint + 1.1 * vel);
        this.percHue = (event.note % 16) / 16;
        this.percWaveCursor = (this.percWaveCursor + 1) % 12;
        const baseRing = this.percWaveCursor;
        const altRing = (baseRing + 6) % 12;
        for (let a = 0; a < 8; a++) {
          this.shardEnergy[baseRing * 8 + a] = Math.min(1.8, this.shardEnergy[baseRing * 8 + a] + 1.3 * vel);
          if ((event.note + a) % 2 === 0) {
            this.shardEnergy[altRing * 8 + a] = Math.min(1.5, this.shardEnergy[altRing * 8 + a] + 0.9 * vel);
          }
        }
        for (let k = 0; k < 24; k++) {
          const idx = (event.note * 19 + k * 23) % MOTE_COUNT;
          this.moteFlash[idx] = 1.0;
        }
        break;
      }
      case 4: {
        // Sample: Panoramical sculptural wall morph + floating monolith angular snap
        this.sampleWarp = Math.min(1.6, this.sampleWarp + 1.25 * vel);
        this.sampleSculpt = Math.min(1.5, this.sampleSculpt + 1.15 * vel);
        this.monolithFlipDir *= -1;
        this.monolithFlip += this.monolithFlipDir * (0.95 * vel);
        break;
      }
      case 5: {
        // Bass: deep cosmic breathing inside tunnel & halo
        this.bassBreath = Math.min(1.5, this.bassBreath + 1.05 * vel);
        break;
      }
      case 6: {
        // Lead: surge thick volumetric 3D ribbons + launch glowing comet + portal star flare
        this.leadAmp = Math.min(2.1, 0.55 + vel * 1.35);
        this.leadPulse = Math.min(1.6, this.leadPulse + 1.2 * vel);
        this.leadHue = (event.note % 24) / 24;
        this.launchLeadComet(event.note, vel);
        break;
      }
      case 7: {
        // Arp: ignite 16 outer longitudinal lattice rails + pulse outer mandala rings
        this.arpLinesPulse = Math.min(1.5, this.arpLinesPulse + 1.15 * vel);
        this.arpHue = (event.note % 18) / 18;
        const railIdx = event.note % OUTER_RAIL_COUNT;
        const oppIdx = (railIdx + OUTER_RAIL_COUNT / 2) % OUTER_RAIL_COUNT;
        const prevIdx = (railIdx + OUTER_RAIL_COUNT - 1) % OUTER_RAIL_COUNT;
        const nextIdx = (railIdx + 1) % OUTER_RAIL_COUNT;
        this.railEnergy[railIdx] = 1.4 * vel;
        this.railEnergy[oppIdx] = Math.max(this.railEnergy[oppIdx], 1.1 * vel);
        this.railEnergy[prevIdx] = Math.max(this.railEnergy[prevIdx], 0.55 * vel);
        this.railEnergy[nextIdx] = Math.max(this.railEnergy[nextIdx], 0.55 * vel);
        for (let r = 0; r < RING_COUNT; r++) {
          if (r % 3 === event.note % 3) {
            this.ringArpPulse[r] = Math.min(1.5, this.ringArpPulse[r] + 1.0 * vel);
          }
        }
        for (let k = 0; k < 14; k++) {
          const idx = (event.note * 13 + k * 31) % MOTE_COUNT;
          this.moteFlash[idx] = Math.max(this.moteFlash[idx], 0.85 * vel);
        }
        break;
      }
      case 8: {
        // Chord: shift astral palette across Bardo stages
        this.paletteIdx = event.note % BARDO_PALETTES.length;
        const pal = BARDO_PALETTES[this.paletteIdx];
        if (this.xrMode !== 'ar') {
          (this.scene.background as THREE.Color).set(pal.bg);
          if (this.scene.fog instanceof THREE.FogExp2) {
            this.scene.fog.color.set(pal.bg);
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
      this.travelSpeed = 4.0 + event.value * 24.0;
    } else if (event.cc === 2) {
      this.twistSpeed = 0.1 + event.value * 2.2;
    } else if (event.cc === 3) {
      // Strictly even integer symmetry for 100% seamless wrap
      this.symmetryCount = 4 + Math.round(event.value * 6) * 2;
    } else if (event.cc === 4) {
      this.paletteIdx = Math.min(
        BARDO_PALETTES.length - 1,
        Math.floor(event.value * BARDO_PALETTES.length),
      );
    }
  }

  onMuteChange(mutes: MuteSnapshot): void {
    this.percShardMesh.visible = !mutes.drumsMuted;
    this.monolithMesh.visible = !mutes.drumsMuted;
    if (mutes.drumsMuted) {
      this.kickWave = 0;
      this.snareSpin = 0;
      this.percGlint = 0;
      this.sampleWarp = 0;
      this.sampleSculpt = 0;
      this.monolithFlip = 0;
      this.shardEnergy.fill(0);
    }

    this.leadStarGroup.visible = !mutes.synthsMuted;
    this.outerRailMesh.visible = !mutes.synthsMuted;
    this.cometMesh.visible = !mutes.synthsMuted;
    for (const m of this.ribbonMeshes) {
      m.visible = !mutes.synthsMuted;
    }
    if (mutes.synthsMuted) {
      this.bassBreath = 0;
      this.leadPulse = 0;
      this.arpLinesPulse = 0;
      this.railEnergy.fill(0);
      this.ringArpPulse.fill(0);
    }
  }

  update(dt: number, elapsed: number): void {
    const safeDt = Math.min(0.05, Math.max(0, dt));
    const dir = Math.abs(this.tapeSpeed) < 0.02 ? 0 : Math.sign(this.tapeSpeed);
    const pal = BARDO_PALETTES[this.paletteIdx];

    this.kickWave = Math.max(0, this.kickWave - safeDt * 2.4);
    this.snareSpin *= Math.exp(-3.8 * safeDt);
    this.percGlint = Math.max(0, this.percGlint - safeDt * 3.0);
    this.sampleWarp = Math.max(0, this.sampleWarp - safeDt * 2.0);
    this.sampleSculpt = Math.max(0, this.sampleSculpt - safeDt * 1.65);
    this.monolithFlip *= Math.exp(-3.2 * safeDt);
    this.bassBreath = Math.max(0, this.bassBreath - safeDt * 2.2);
    this.leadAmp += (0.42 - this.leadAmp) * Math.min(1, safeDt * 2.5);
    this.leadPulse = Math.max(0, this.leadPulse - safeDt * 2.4);
    this.arpLinesPulse = Math.max(0, this.arpLinesPulse - safeDt * 2.8);

    this.flowTime += safeDt * (this.travelSpeed * 0.28 + this.sampleWarp * 0.9) * dir;

    // Smoothly interpolate tunnel shader uniforms & colors (scratch instances, zero allocs)
    const u = this.tunnelMat.uniforms;
    u.uFlow.value = this.flowTime;
    u.uTwist.value = this.twistSpeed + this.tapeResonance * 1.1;
    u.uSymmetry.value = this.symmetryCount;
    u.uBassPulse.value = this.bassBreath + (1 - this.tapeFilter) * 0.35;
    u.uKickWave.value = this.kickWave;
    u.uWarp.value = this.sampleWarp + Math.abs(this.tapeSpeed - 1.0) * 0.5 + this.tapeResonance * 0.5;
    u.uSampleSculpt.value = this.sampleSculpt;
    u.uArpLines.value = this.arpLinesPulse;

    const colorLerp = Math.min(1, safeDt * 4 + 0.05);
    this.targetColorA.set(pal.colorA);
    this.targetColorB.set(pal.colorB);
    this.targetColorC.set(pal.colorC);
    (u.uColorA.value as THREE.Color).lerp(this.targetColorA, colorLerp);
    (u.uColorB.value as THREE.Color).lerp(this.targetColorB, colorLerp);
    (u.uColorC.value as THREE.Color).lerp(this.targetColorC, colorLerp);

    // Inner Panoramical point light hue blend
    this.innerLight.color.setHSL((this.percHue + this.sampleSculpt * 0.2) % 1, 0.8, 0.68);
    this.innerLight.intensity = 3.5 + this.percGlint * 2.5 + this.sampleSculpt * 2.2;

    // Portal singularity pulse, iris lotus corona & Lead Star Flare
    const irisScale = 1 + this.bassBreath * 0.24 + this.kickWave * 0.16;
    this.portalCoreMat.color.set(pal.portalHex);
    this.portalHaloMat.color.set(pal.colorC);
    this.portalHaloMat.opacity = 0.42 + this.bassBreath * 0.32 + this.percGlint * 0.2;

    this.leadStarMat.color.setHSL(this.leadHue, 0.92, 0.72);
    this.leadStarMat.opacity = 0.24 + this.leadPulse * 0.62;
    this.leadStarGroup.rotation.z += safeDt * (0.45 + this.leadPulse * 2.2) * (dir === 0 ? 0 : dir);
    this.leadStarGroup.scale.setScalar(0.8 + this.leadPulse * 0.55);

    for (let i = 0; i < PETAL_COUNT; i++) {
      const a = (i / PETAL_COUNT) * Math.PI * 2 + elapsed * 0.28 * dir + this.snareSpin * 0.15;
      const rad = 5.4 * irisScale + Math.sin(elapsed * 2.4 + i) * 0.45;
      this.petalDummy.position.set(Math.cos(a) * rad, Math.sin(a) * rad, 0);
      this.petalDummy.rotation.set(0, 0, a - Math.PI * 0.5);
      const scaleS = 0.72 + (i % 2 === 0 ? this.bassBreath : this.percGlint) * 0.45;
      this.petalDummy.scale.set(scaleS, 0.85 + this.kickWave * 0.4, scaleS);
      this.petalDummy.updateMatrix();
      this.petalMesh.setMatrixAt(i, this.petalDummy.matrix);
    }
    this.petalMesh.instanceMatrix.needsUpdate = true;

    // Sacred Mandala Rib Rings rushing along Z (Arp pulses thickness & electric color)
    const zSpan = 62;
    const zTravel = safeDt * this.travelSpeed * dir;
    for (let i = 0; i < RING_COUNT; i++) {
      let z = this.ringZ[i] + zTravel;
      if (z > PORTAL_Z + zSpan) z -= zSpan;
      else if (z < PORTAL_Z) z += zSpan;
      this.ringZ[i] = z;

      this.ringArpPulse[i] = Math.max(0, this.ringArpPulse[i] - safeDt * 2.8);
      const t = (z - PORTAL_Z) / zSpan;
      const pulse =
        (0.86 + this.kickWave * 0.18 + this.ringArpPulse[i] * 0.14 + Math.sin(elapsed * 2.2 + i * 0.5) * 0.05) *
        (0.55 + t * 0.45);
      this.ringDummy.position.set(0, 0, z);
      this.ringDummy.rotation.set(
        0,
        0,
        this.ringPhase[i] + elapsed * 0.32 * (i % 2 === 0 ? 1 : -1) * dir + this.snareSpin * 0.2,
      );
      this.ringDummy.scale.set(pulse, pulse, pulse * (1 + this.ringArpPulse[i] * 1.4));
      this.ringDummy.updateMatrix();
      this.ringMesh.setMatrixAt(i, this.ringDummy.matrix);

      this.ringColorTemp.lerpColors(
        u.uColorA.value as THREE.Color,
        u.uColorC.value as THREE.Color,
        (i / RING_COUNT + Math.sin(elapsed) * 0.25 + 1) % 1,
      );
      if (this.ringArpPulse[i] > 0.05) {
        this.shardColorTemp.setHSL(this.arpHue, 0.95, 0.72);
        this.ringColorTemp.lerp(this.shardColorTemp, Math.min(1, this.ringArpPulse[i] * 0.85));
      }
      this.ringMesh.setColorAt(i, this.ringColorTemp);
    }
    this.ringMesh.instanceMatrix.needsUpdate = true;
    if (this.ringMesh.instanceColor) this.ringMesh.instanceColor.needsUpdate = true;

    // Ch 3 Perc: 96 Panoramical Crystalline Shard Ridges pointing radially inward from wall
    const shardZSpan = 56;
    for (let r = 0; r < 12; r++) {
      const rz = -42 + (((r / 12) * shardZSpan + this.flowTime * 3.8) % shardZSpan + shardZSpan) % shardZSpan;
      for (let a = 0; a < 8; a++) {
        const idx = r * 8 + a;
        this.shardEnergy[idx] = Math.max(0, this.shardEnergy[idx] - safeDt * 3.1);
        const e = this.shardEnergy[idx];
        const theta = (a / 8) * Math.PI * 2 + r * 0.22 + elapsed * 0.18 * dir;
        const wallR = TUNNEL_RADIUS * 0.94 - e * 1.35;
        const sx = Math.cos(theta) * wallR;
        const sy = Math.sin(theta) * wallR;
        this.shardDummy.position.set(sx, sy, rz);
        this.shardDummy.lookAt(0, 0, rz);
        this.shardDummy.rotateZ(elapsed * 0.9 + idx * 0.3);
        const wScale = 0.65 + e * 0.85;
        const lenScale = 0.35 + e * 1.35;
        this.shardDummy.scale.set(wScale, wScale, lenScale);
        this.shardDummy.updateMatrix();
        this.percShardMesh.setMatrixAt(idx, this.shardDummy.matrix);

        this.shardColorTemp.setHSL((this.percHue + r * 0.04 + e * 0.14) % 1, 0.88, 0.42 + Math.min(0.45, e * 0.38));
        this.percShardMesh.setColorAt(idx, this.shardColorTemp);
      }
    }
    this.percShardMesh.instanceMatrix.needsUpdate = true;
    if (this.percShardMesh.instanceColor) this.percShardMesh.instanceColor.needsUpdate = true;

    // Ch 4 Sample: 18 Panoramical Floating Monolith Slabs sculpturally gliding inside tunnel
    for (let i = 0; i < MONOLITH_COUNT; i++) {
      const frac = i / MONOLITH_COUNT;
      const mz = PORTAL_Z + 4 + (((frac * 58 + this.flowTime * 5.2) % 58 + 58) % 58);
      const mAngle = frac * Math.PI * 4 + elapsed * 0.38 * dir + this.monolithFlip;
      const mRad = TUNNEL_RADIUS * 0.64 - this.sampleSculpt * 1.15;
      this.monolithDummy.position.set(Math.cos(mAngle) * mRad, Math.sin(mAngle) * mRad, mz);
      this.monolithDummy.rotation.set(
        Math.sin(elapsed * 1.2 + i) * 0.35 * (1 + this.sampleSculpt),
        mAngle + this.monolithFlip * 0.8,
        mAngle + Math.PI * 0.5,
      );
      const ms = 0.85 + this.sampleSculpt * 0.65;
      this.monolithDummy.scale.set(ms, 0.75 + this.sampleSculpt * 0.5, ms * 1.15);
      this.monolithDummy.updateMatrix();
      this.monolithMesh.setMatrixAt(i, this.monolithDummy.matrix);

      this.monolithColorTemp.setHSL(
        (0.55 + frac * 0.45 + this.sampleSculpt * 0.25) % 1,
        0.85,
        0.52 + Math.min(0.32, this.sampleSculpt * 0.25),
      );
      this.monolithMesh.setColorAt(i, this.monolithColorTemp);
    }
    this.monolithMesh.instanceMatrix.needsUpdate = true;
    if (this.monolithMesh.instanceColor) this.monolithMesh.instanceColor.needsUpdate = true;

    // Ch 7 Arp: 16 Outer Longitudinal Lattice Rails around perimeter
    const railBaseZ = PORTAL_Z + 33;
    for (let i = 0; i < OUTER_RAIL_COUNT; i++) {
      this.railEnergy[i] = Math.max(0, this.railEnergy[i] - safeDt * 3.4);
      const e = this.railEnergy[i];
      const theta = (i / OUTER_RAIL_COUNT) * Math.PI * 2 + elapsed * 0.14 * dir;
      const rad = TUNNEL_RADIUS * 0.91 - e * 0.55;
      this.railDummy.position.set(Math.cos(theta) * rad, Math.sin(theta) * rad, railBaseZ);
      this.railDummy.rotation.set(0, 0, theta);
      const thick = 0.75 + e * 2.35;
      this.railDummy.scale.set(thick, thick, 1);
      this.railDummy.updateMatrix();
      this.outerRailMesh.setMatrixAt(i, this.railDummy.matrix);

      this.railColorTemp.setHSL((this.arpHue + (i / OUTER_RAIL_COUNT) * 0.25) % 1, 0.92, 0.45 + Math.min(0.45, e * 0.4));
      this.outerRailMesh.setColorAt(i, this.railColorTemp);
    }
    this.outerRailMesh.instanceMatrix.needsUpdate = true;
    if (this.outerRailMesh.instanceColor) this.outerRailMesh.instanceColor.needsUpdate = true;

    // Ch 6 Lead: 3 Thick Volumetric 3D Ribbons twisting toward infinity
    const widthHalf = 0.16 + this.leadPulse * 0.36;
    for (let h = 0; h < this.ribbonMeshes.length; h++) {
      const mesh = this.ribbonMeshes[h];
      const posAttr = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      const offsetAngle = (h * Math.PI * 2) / 3;
      this.ribbonMats[h].color.setHSL((this.leadHue + h * 0.18) % 1, 0.92, 0.65 + this.leadPulse * 0.14);
      this.ribbonMats[h].opacity = 0.62 + this.leadPulse * 0.34;

      for (let i = 0; i < RIBBON_SEGMENTS; i++) {
        const frac = i / (RIBBON_SEGMENTS - 1);
        const z = 14 - frac * 58;
        const r =
          TUNNEL_RADIUS * 0.66 * (1 - frac * 0.46) +
          Math.sin(frac * 12 - this.flowTime * 2.2) * this.leadAmp;
        const theta = offsetAngle + frac * 11.5 - this.flowTime * 0.95;
        const cx = Math.cos(theta) * r;
        const cy = Math.sin(theta) * r;

        // Tangent approximation perpendicular ribbon normal for wide volumetric 3D strip
        this.dirVec.set(-Math.sin(theta), Math.cos(theta), -0.45).normalize();
        this.sideVec.crossVectors(this.dirVec, this.upVec).normalize();
        const wScale = widthHalf * (1 - frac * 0.45);
        posAttr.setXYZ(i * 2, cx - this.sideVec.x * wScale, cy - this.sideVec.y * wScale, z);
        posAttr.setXYZ(i * 2 + 1, cx + this.sideVec.x * wScale, cy + this.sideVec.y * wScale, z);
      }
      posAttr.needsUpdate = true;
    }

    // Ch 6 Lead: 12 Soaring Comet Trails shooting into/out of the portal
    for (let i = 0; i < COMET_COUNT; i++) {
      const c = this.comets[i];
      if (!c.active) continue;
      c.life += safeDt;
      c.z -= c.speed * safeDt * (dir === 0 ? 0 : dir);
      if (c.life >= c.maxLife || c.z < PORTAL_Z - 4 || c.z > 16) {
        c.active = false;
        this.cometDummy.position.set(0, 0, PORTAL_Z - 40);
        this.cometDummy.scale.setScalar(0.001);
      } else {
        const fade = Math.sin(Math.min(1, c.life / c.maxLife) * Math.PI);
        const rad = c.rad * (1 - Math.max(0, (12 - c.z) / 68) * 0.4);
        this.cometDummy.position.set(Math.cos(c.angle) * rad, Math.sin(c.angle) * rad, c.z);
        this.cometDummy.rotation.set(0, 0, c.angle);
        this.cometDummy.scale.set(0.45 + fade * 0.65, 0.45 + fade * 0.65, c.length * (0.5 + fade));
        this.shardColorTemp.setHSL(c.hue, 0.95, 0.7);
        this.cometMesh.setColorAt(i, this.shardColorTemp);
      }
      this.cometDummy.updateMatrix();
      this.cometMesh.setMatrixAt(i, this.cometDummy.matrix);
    }
    this.cometMesh.instanceMatrix.needsUpdate = true;
    if (this.cometMesh.instanceColor) this.cometMesh.instanceColor.needsUpdate = true;

    // 460 Luminous Soul Motes streaming along the tunnel
    let moteColorDirty = false;
    for (let i = 0; i < MOTE_COUNT; i++) {
      let z = this.moteZ[i] + zTravel * (1.25 + (i % 5) * 0.12);
      if (z > PORTAL_Z + zSpan) z -= zSpan;
      else if (z < PORTAL_Z) z += zSpan;
      this.moteZ[i] = z;

      if (this.moteFlash[i] > 0) {
        this.moteFlash[i] = Math.max(0, this.moteFlash[i] - safeDt * 2.5);
        this.ringColorTemp.copy(this.moteBaseColor).lerp(this.moteFlashColor, this.moteFlash[i]);
        this.moteMesh.setColorAt(i, this.ringColorTemp);
        moteColorDirty = true;
      }

      const theta = this.moteAngle[i] + elapsed * 0.45 * dir;
      const r = this.moteRad[i] * (1 - Math.max(0, (12 - z) / 68) * 0.35);
      const s = 0.55 + this.moteFlash[i] * 1.7 + this.percGlint * 0.45;
      this.moteDummy.position.set(Math.cos(theta) * r, Math.sin(theta) * r, z);
      this.moteDummy.rotation.set(elapsed * 2 + i, elapsed * 1.4, 0);
      this.moteDummy.scale.setScalar(s);
      this.moteDummy.updateMatrix();
      this.moteMesh.setMatrixAt(i, this.moteDummy.matrix);
    }
    this.moteMesh.instanceMatrix.needsUpdate = true;
    if (moteColorDirty && this.moteMesh.instanceColor) {
      this.moteMesh.instanceColor.needsUpdate = true;
    }

    // Desktop gentle floating viewpoint looking into the crossing portal
    if (this.xrMode === 'none') {
      this.camera.position.set(
        Math.sin(elapsed * 0.25) * 1.15,
        Math.cos(elapsed * 0.19) * 0.85,
        5.5 + Math.sin(elapsed * 0.3) * 0.8,
      );
      this.camera.lookAt(Math.sin(elapsed * 0.15) * 0.8, Math.cos(elapsed * 0.14) * 0.6, PORTAL_Z);
    }
  }

  dispose(): void {
    for (const d of this.disposables) {
      d.dispose();
    }
    this.petalMesh.dispose();
    this.ringMesh.dispose();
    this.percShardMesh.dispose();
    this.monolithMesh.dispose();
    this.outerRailMesh.dispose();
    this.cometMesh.dispose();
    this.moteMesh.dispose();
  }
}
