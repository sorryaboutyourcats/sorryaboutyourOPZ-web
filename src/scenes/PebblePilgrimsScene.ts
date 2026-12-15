import * as THREE from 'three';
import type { MidiCCEvent, MidiNoteEvent } from '../midi/types';
import type { VisualizerScene } from './VisualizerScene';

interface SkyMood {
  topHex: number;
  horizonHex: number;
  fogHex: number;
  groundHex: number;
  sunHex: number;
  sunTint: number;
}

const SKY_MOODS: readonly SkyMood[] = [
  {
    // Apricot Dawn
    topHex: 0x3a4e7a,
    horizonHex: 0xf4a688,
    fogHex: 0xe39e88,
    groundHex: 0x45695a,
    sunHex: 0xffe4b8,
    sunTint: 0xffd2b0,
  },
  {
    // Sage Meadow
    topHex: 0x2d6d82,
    horizonHex: 0xb7dfc7,
    fogHex: 0x9bc7b4,
    groundHex: 0x3b725e,
    sunHex: 0xfff5d6,
    sunTint: 0xfff0cc,
  },
  {
    // Indigo Twilight
    topHex: 0x151a3d,
    horizonHex: 0x8d6598,
    fogHex: 0x5c4774,
    groundHex: 0x2a3b4c,
    sunHex: 0xffc7a6,
    sunTint: 0xdca5df,
  },
  {
    // Plum Moonrise
    topHex: 0x101326,
    horizonHex: 0x4b3b6b,
    fogHex: 0x2c2848,
    groundHex: 0x243342,
    sunHex: 0xe2e8ff,
    sunTint: 0x9bb2ff,
  },
];

interface PilgrimRig {
  root: THREE.Group;
  body: THREE.Group;
  head: THREE.Group;
  hat: THREE.Object3D;
  leftFoot: THREE.Mesh;
  rightFoot: THREE.Mesh;
  leftEye: THREE.Mesh;
  rightEye: THREE.Mesh;
  lanternPivot: THREE.Group | null;
  phase: number;
  baseX: number;
  baseZ: number;
  bounce: number;
  bounceVel: number;
  hatWiggle: number;
  hatWiggleVel: number;
  blinkTimer: number;
}

interface TreeItem {
  group: THREE.Group;
  canopy: THREE.Object3D;
  x: number;
  z: number;
  scale: number;
  swayPhase: number;
}

interface DustPuff {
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

interface BirdItem {
  group: THREE.Group;
  leftWing: THREE.Mesh;
  rightWing: THREE.Mesh;
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
  flapPhase: number;
}

interface TrailTotem {
  group: THREE.Group;
  capMat: THREE.MeshStandardMaterial;
  active: boolean;
  x: number;
  z: number;
  scale: number;
  targetScale: number;
  life: number;
  maxLife: number;
}

const TERRAIN_SIZE = 90;
const TERRAIN_SEGMENTS = 44;
const TREE_COUNT = 32;
const CLOUD_COUNT = 8;
const DUST_COUNT = 28;
const BIRD_COUNT = 10;
const TOTEM_COUNT = 16;
const SPIRIT_TRAIL_POINTS = 28;

export class PebblePilgrimsScene implements VisualizerScene {
  readonly id = 'pebblepilgrims' as const;
  readonly keyBinding = '5';
  readonly name = 'Pebble Pilgrims';
  readonly description =
    'Minimalist 3D folk-tale march inspired by Eran Hilleli’s OP-Z Videolab Z-Land';

  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;

  // Lighting & atmosphere
  private skyMat: THREE.ShaderMaterial;
  private sunGroup = new THREE.Group();
  private sunMat: THREE.MeshBasicMaterial;
  private sunHaloMat: THREE.MeshBasicMaterial;
  private hemiLight: THREE.HemisphereLight;
  private dirLight: THREE.DirectionalLight;
  private fog: THREE.FogExp2;

  private moodIndex = 0;
  private currentTopColor = new THREE.Color(SKY_MOODS[0].topHex);
  private currentHorizonColor = new THREE.Color(SKY_MOODS[0].horizonHex);
  private currentFogColor = new THREE.Color(SKY_MOODS[0].fogHex);
  private currentGroundColor = new THREE.Color(SKY_MOODS[0].groundHex);
  private currentSunColor = new THREE.Color(SKY_MOODS[0].sunHex);
  private currentTintColor = new THREE.Color(SKY_MOODS[0].sunTint);

  // Terrain
  private terrainMesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
  private terrainGeo: THREE.PlaneGeometry;
  private terrainMat: THREE.MeshStandardMaterial;
  private scrollDistance = 0;
  private marchSpeed = 3.2;
  private hillAmplitude = 1.15;
  private hillTargetAmplitude = 1.15;

  // Scenery
  private trees: TreeItem[] = [];
  private clouds: Array<{ group: THREE.Group; speed: number; baseY: number }> = [];
  private fireflies: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  private fireflyBasePositions: Float32Array;

  // Cast
  private pilgrims: PilgrimRig[] = [];
  private dogGroup = new THREE.Group();
  private dogBodyGroup = new THREE.Group();
  private dogTailSegments: THREE.Mesh[] = [];
  private dogLeftEar!: THREE.Mesh;
  private dogRightEar!: THREE.Mesh;
  private dogJumpY = 0;
  private dogJumpVel = 0;
  private dogSpin = 0;
  private dogSpinVel = 0;

  private giantGroup = new THREE.Group();
  private giantHead!: THREE.Group;
  private giantLeftArm!: THREE.Group;
  private giantRightArm!: THREE.Group;
  private giantEyeMat!: THREE.MeshStandardMaterial;
  private giantWake = 0;
  private giantStepPhase = 0;
  private giantBob = 0;

  // Spirit orb + ribbon (Ch 6 Lead)
  private spiritOrb: THREE.Mesh<THREE.SphereGeometry, THREE.MeshStandardMaterial>;
  private spiritLight: THREE.PointLight;
  private spiritLine: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private spiritTrail: THREE.Vector3[] = [];
  private spiritAngle = 0;
  private spiritTargetHeight = 2.6;
  private spiritCurrentHeight = 2.6;

  // Pooled reactive props
  private dustMesh: THREE.InstancedMesh;
  private dustDummy = new THREE.Object3D();
  private dustPuffs: DustPuff[] = [];
  private dustCursor = 0;

  private birds: BirdItem[] = [];
  private birdCursor = 0;
  private totems: TrailTotem[] = [];
  private totemCursor = 0;

  // CC / kinetic states
  private canopyWiggle = 0;
  private canopyWiggleVel = 0;
  private sunPulse = 0;
  private cameraOrbitOffset = 0;
  private baseFogDensity = 0.017;
  private manualMoodBlend: number | null = null;

  private disposables: Array<{ dispose(): void }> = [];

  constructor() {
    this.camera = new THREE.PerspectiveCamera(44, 16 / 9, 0.1, 180);
    this.camera.position.set(8.5, 4.4, 12.5);
    this.camera.lookAt(0, 1.8, -1.5);

    this.fog = new THREE.FogExp2(SKY_MOODS[0].fogHex, this.baseFogDensity);
    this.scene.fog = this.fog;
    this.scene.background = new THREE.Color(SKY_MOODS[0].horizonHex);

    // Gradient sky dome
    const skyGeo = new THREE.SphereGeometry(110, 24, 16);
    this.skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uTopColor: { value: this.currentTopColor.clone() },
        uBottomColor: { value: this.currentHorizonColor.clone() },
      },
      vertexShader: /* glsl */ `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform vec3 uTopColor;
        uniform vec3 uBottomColor;
        varying vec3 vWorldPos;
        void main() {
          float h = clamp(normalize(vWorldPos).y * 1.45 + 0.15, 0.0, 1.0);
          vec3 col = mix(uBottomColor, uTopColor, smoothstep(0.0, 1.0, h));
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    const skyDome = new THREE.Mesh(skyGeo, this.skyMat);
    this.scene.add(skyDome);
    this.disposables.push(skyGeo, this.skyMat);

    // Oversized pastel sun/moon + halo ring
    const sunGeo = new THREE.CircleGeometry(7.2, 48);
    this.sunMat = new THREE.MeshBasicMaterial({
      color: SKY_MOODS[0].sunHex,
      fog: false,
    });
    const sunDisc = new THREE.Mesh(sunGeo, this.sunMat);
    const haloGeo = new THREE.RingGeometry(8.1, 8.75, 48);
    this.sunHaloMat = new THREE.MeshBasicMaterial({
      color: SKY_MOODS[0].sunHex,
      transparent: true,
      opacity: 0.42,
      fog: false,
      side: THREE.DoubleSide,
    });
    const haloMesh = new THREE.Mesh(haloGeo, this.sunHaloMat);
    this.sunGroup.add(sunDisc, haloMesh);
    this.sunGroup.position.set(-14, 18, -58);
    this.scene.add(this.sunGroup);
    this.disposables.push(sunGeo, this.sunMat, haloGeo, this.sunHaloMat);

    // Lights
    this.hemiLight = new THREE.HemisphereLight(0xffead8, 0x2d4a3e, 1.05);
    this.scene.add(this.hemiLight);

    this.dirLight = new THREE.DirectionalLight(0xffdfb8, 2.0);
    this.dirLight.position.set(-12, 22, 14);
    this.scene.add(this.dirLight);

    // Faceted low-poly rolling terrain
    this.terrainGeo = new THREE.PlaneGeometry(
      TERRAIN_SIZE,
      TERRAIN_SIZE,
      TERRAIN_SEGMENTS,
      TERRAIN_SEGMENTS,
    );
    this.terrainGeo.rotateX(-Math.PI / 2);
    this.terrainMat = new THREE.MeshStandardMaterial({
      color: SKY_MOODS[0].groundHex,
      roughness: 0.9,
      metalness: 0.05,
      flatShading: true,
    });
    this.terrainMesh = new THREE.Mesh(this.terrainGeo, this.terrainMat);
    this.scene.add(this.terrainMesh);
    this.disposables.push(this.terrainGeo, this.terrainMat);

    // Stylized trees + clouds + fireflies
    this.buildTrees();
    this.buildClouds();

    const fireflyCount = 90;
    this.fireflyBasePositions = new Float32Array(fireflyCount * 3);
    const fireflyGeo = new THREE.BufferGeometry();
    for (let i = 0; i < fireflyCount; i++) {
      this.fireflyBasePositions[i * 3] = (Math.random() - 0.5) * 32;
      this.fireflyBasePositions[i * 3 + 1] = 0.7 + Math.random() * 6.5;
      this.fireflyBasePositions[i * 3 + 2] = (Math.random() - 0.5) * 38;
    }
    fireflyGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(this.fireflyBasePositions), 3),
    );
    const fireflyMat = new THREE.PointsMaterial({
      color: 0xffeaa7,
      size: 0.16,
      transparent: true,
      opacity: 0.75,
    });
    this.fireflies = new THREE.Points(fireflyGeo, fireflyMat);
    this.scene.add(this.fireflies);
    this.disposables.push(fireflyGeo, fireflyMat);

    // Cast: 3 Pilgrims, Sphere Dog, Sleepy Giant
    this.buildFellowship();
    this.buildSphereDog();
    this.buildSleepyGiant();

    // Spirit orb & trail (Ch 6 Lead)
    const orbGeo = new THREE.SphereGeometry(0.24, 16, 16);
    const orbMat = new THREE.MeshStandardMaterial({
      color: 0x99f6e4,
      emissive: 0x2dd4bf,
      emissiveIntensity: 1.6,
      roughness: 0.2,
    });
    this.spiritOrb = new THREE.Mesh(orbGeo, orbMat);
    this.spiritLight = new THREE.PointLight(0x5eead4, 2.4, 8);
    this.spiritOrb.add(this.spiritLight);
    this.scene.add(this.spiritOrb);
    this.disposables.push(orbGeo, orbMat);

    for (let i = 0; i < SPIRIT_TRAIL_POINTS; i++) {
      this.spiritTrail.push(new THREE.Vector3(0, 2.5, 0));
    }
    const trailGeo = new THREE.BufferGeometry().setFromPoints(this.spiritTrail);
    const trailMat = new THREE.LineBasicMaterial({
      color: 0x5eead4,
      transparent: true,
      opacity: 0.7,
    });
    this.spiritLine = new THREE.Line(trailGeo, trailMat);
    this.scene.add(this.spiritLine);
    this.disposables.push(trailGeo, trailMat);

    // Pooled dust puffs (Ch 1 Kick)
    const dustGeo = new THREE.DodecahedronGeometry(0.18, 0);
    const dustMat = new THREE.MeshStandardMaterial({
      color: 0xfef3c7,
      roughness: 0.95,
      flatShading: true,
    });
    this.dustMesh = new THREE.InstancedMesh(dustGeo, dustMat, DUST_COUNT);
    this.dustMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.scene.add(this.dustMesh);
    this.disposables.push(dustGeo, dustMat);
    for (let i = 0; i < DUST_COUNT; i++) {
      this.dustPuffs.push({
        active: false,
        x: 0,
        y: -20,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        life: 0,
        maxLife: 0.6,
      });
      this.dustDummy.position.set(0, -20, 0);
      this.dustDummy.scale.setScalar(0.001);
      this.dustDummy.updateMatrix();
      this.dustMesh.setMatrixAt(i, this.dustDummy.matrix);
    }

    // Pooled chevron birds (Ch 2 Snare)
    this.buildBirds();
    // Pooled trailside geometric mushrooms/totems (Ch 7 Arp)
    this.buildTotems();

    this.updateTerrainVertices(0);
    this.updateScenery(0, 0);
  }

  private sampleTerrainHeight(worldX: number, worldZ: number): number {
    const travelZ = worldZ - this.scrollDistance;
    // Keep a gentle valley trail near x = 0 while hills roll dramatically to the sides
    const pathMask = Math.min(1, Math.pow(Math.abs(worldX) / 5.2, 1.5));
    const macro =
      Math.sin(worldX * 0.14 + travelZ * 0.08) * 1.45 +
      Math.cos(travelZ * 0.12 - worldX * 0.09) * 1.1;
    const micro = Math.sin(worldX * 0.42 + travelZ * 0.35) * 0.22;
    const trailWave = Math.sin(travelZ * 0.18) * 0.25;
    return trailWave + (macro * this.hillAmplitude + micro) * pathMask;
  }

  private buildTrees(): void {
    const trunkGeo = new THREE.CylinderGeometry(0.1, 0.14, 1.4, 6);
    const trunkMat = new THREE.MeshStandardMaterial({
      color: 0x5c4338,
      roughness: 0.9,
      flatShading: true,
    });
    const lollipopGeo = new THREE.IcosahedronGeometry(0.85, 1);
    const coneGeo = new THREE.ConeGeometry(0.95, 1.9, 7);
    const foliageColors = [0x2a5c55, 0x3b7a68, 0xc97b63, 0x4f6d8a];
    const foliageMats = foliageColors.map(
      (c) =>
        new THREE.MeshStandardMaterial({
          color: c,
          roughness: 0.82,
          flatShading: true,
        }),
    );
    this.disposables.push(trunkGeo, trunkMat, lollipopGeo, coneGeo, ...foliageMats);

    for (let i = 0; i < TREE_COUNT; i++) {
      const group = new THREE.Group();
      const trunk = new THREE.Mesh(trunkGeo, trunkMat);
      trunk.position.y = 0.7;
      group.add(trunk);

      const mat = foliageMats[i % foliageMats.length];
      let canopy: THREE.Object3D;
      if (i % 2 === 0) {
        canopy = new THREE.Mesh(lollipopGeo, mat);
        canopy.position.y = 1.95;
      } else {
        const coneStack = new THREE.Group();
        const c1 = new THREE.Mesh(coneGeo, mat);
        c1.position.y = 1.6;
        const c2 = new THREE.Mesh(coneGeo, mat);
        c2.scale.setScalar(0.72);
        c2.position.y = 2.45;
        coneStack.add(c1, c2);
        canopy = coneStack;
      }
      group.add(canopy);
      this.scene.add(group);

      const side = i % 2 === 0 ? -1 : 1;
      const x = side * (4.2 + ((i * 3.17) % 18));
      const z = -42 + (i / TREE_COUNT) * 70;
      const scale = 0.8 + ((i * 0.37) % 1.05);
      this.trees.push({
        group,
        canopy,
        x,
        z,
        scale,
        swayPhase: i * 0.7,
      });
    }
  }

  private buildClouds(): void {
    const puffGeo = new THREE.IcosahedronGeometry(1.1, 1);
    const cloudMat = new THREE.MeshStandardMaterial({
      color: 0xfff4eb,
      roughness: 0.95,
      flatShading: true,
      transparent: true,
      opacity: 0.86,
    });
    this.disposables.push(puffGeo, cloudMat);

    for (let i = 0; i < CLOUD_COUNT; i++) {
      const group = new THREE.Group();
      for (let p = 0; p < 3; p++) {
        const m = new THREE.Mesh(puffGeo, cloudMat);
        m.position.set((p - 1) * 1.15, p === 1 ? 0.35 : 0, (p % 2) * 0.25);
        m.scale.set(1.2, 0.58, 0.85);
        group.add(m);
      }
      const baseY = 10 + (i % 4) * 2.2;
      group.position.set(-28 + i * 8, baseY, -24 - (i % 3) * 10);
      this.scene.add(group);
      this.clouds.push({ group, speed: 0.45 + (i % 3) * 0.22, baseY });
    }
  }

  private buildFellowship(): void {
    const skinMat = new THREE.MeshStandardMaterial({ color: 0xf7d7c4, roughness: 0.7 });
    const eyeMat = new THREE.MeshBasicMaterial({ color: 0x1e2028 });
    const footMat = new THREE.MeshStandardMaterial({ color: 0x3b2f2f, roughness: 0.85 });
    const cloakColors = [0xff6b4a, 0x3b82f6, 0xf59e0b];
    const hatColors = [0x2a2d43, 0xe8d5b7, 0x2dd4bf];

    const cloakGeo = new THREE.ConeGeometry(0.46, 1.15, 10);
    const headGeo = new THREE.SphereGeometry(0.28, 14, 14);
    const eyeGeo = new THREE.SphereGeometry(0.038, 8, 8);
    const footGeo = new THREE.SphereGeometry(0.11, 10, 10);
    const tallHatGeo = new THREE.ConeGeometry(0.3, 0.68, 10);
    const brimGeo = new THREE.CylinderGeometry(0.46, 0.46, 0.06, 12);
    const crownGeo = new THREE.CylinderGeometry(0.24, 0.28, 0.28, 10);
    const hoodGeo = new THREE.SphereGeometry(0.31, 12, 12);
    const earGeo = new THREE.ConeGeometry(0.09, 0.26, 6);
    const lanternGeo = new THREE.OctahedronGeometry(0.14, 0);
    const lanternMat = new THREE.MeshStandardMaterial({
      color: 0xffedd5,
      emissive: 0xff9f1c,
      emissiveIntensity: 2.0,
    });
    const rodGeo = new THREE.CylinderGeometry(0.02, 0.02, 1.15, 6);

    this.disposables.push(
      skinMat,
      eyeMat,
      footMat,
      cloakGeo,
      headGeo,
      eyeGeo,
      footGeo,
      tallHatGeo,
      brimGeo,
      crownGeo,
      hoodGeo,
      earGeo,
      lanternGeo,
      lanternMat,
      rodGeo,
    );

    const offsets = [
      { x: 0, z: -0.4, phase: 0 },
      { x: -1.35, z: 0.85, phase: 2.1 },
      { x: 1.35, z: 1.05, phase: 4.2 },
    ];

    for (let i = 0; i < 3; i++) {
      const root = new THREE.Group();
      const body = new THREE.Group();
      root.add(body);

      const cloakMat = new THREE.MeshStandardMaterial({
        color: cloakColors[i],
        roughness: 0.72,
        flatShading: true,
      });
      const hatMat = new THREE.MeshStandardMaterial({
        color: hatColors[i],
        roughness: 0.7,
        flatShading: true,
      });
      this.disposables.push(cloakMat, hatMat);

      const cloak = new THREE.Mesh(cloakGeo, cloakMat);
      cloak.position.y = 0.72;
      body.add(cloak);

      const head = new THREE.Group();
      head.position.y = 1.42;
      const headMesh = new THREE.Mesh(headGeo, skinMat);
      head.add(headMesh);

      const leftEye = new THREE.Mesh(eyeGeo, eyeMat);
      leftEye.position.set(-0.09, 0.02, -0.25);
      const rightEye = new THREE.Mesh(eyeGeo, eyeMat);
      rightEye.position.set(0.09, 0.02, -0.25);
      head.add(leftEye, rightEye);

      let hat: THREE.Object3D;
      if (i === 0) {
        // Tall pointed wizard cone
        const cone = new THREE.Mesh(tallHatGeo, hatMat);
        cone.position.y = 0.42;
        hat = cone;
      } else if (i === 1) {
        // Wide traveler brim hat
        const group = new THREE.Group();
        const brim = new THREE.Mesh(brimGeo, hatMat);
        const crown = new THREE.Mesh(crownGeo, hatMat);
        crown.position.y = 0.14;
        group.add(brim, crown);
        group.position.y = 0.2;
        hat = group;
      } else {
        // Twin-ear hood
        const group = new THREE.Group();
        const hood = new THREE.Mesh(hoodGeo, hatMat);
        const earL = new THREE.Mesh(earGeo, hatMat);
        earL.position.set(-0.18, 0.3, 0);
        earL.rotation.z = 0.35;
        const earR = new THREE.Mesh(earGeo, hatMat);
        earR.position.set(0.18, 0.3, 0);
        earR.rotation.z = -0.35;
        group.add(hood, earL, earR);
        hat = group;
      }
      head.add(hat);
      body.add(head);

      const leftFoot = new THREE.Mesh(footGeo, footMat);
      leftFoot.position.set(-0.16, 0.12, 0);
      const rightFoot = new THREE.Mesh(footGeo, footMat);
      rightFoot.position.set(0.16, 0.12, 0);
      root.add(leftFoot, rightFoot);

      let lanternPivot: THREE.Group | null = null;
      if (i === 0) {
        const staff = new THREE.Mesh(rodGeo, footMat);
        staff.position.set(0.45, 0.85, -0.15);
        body.add(staff);

        lanternPivot = new THREE.Group();
        lanternPivot.position.set(0.45, 1.38, -0.18);
        const bulb = new THREE.Mesh(lanternGeo, lanternMat);
        bulb.position.y = -0.2;
        const glow = new THREE.PointLight(0xffae42, 2.2, 6);
        glow.position.y = -0.2;
        lanternPivot.add(bulb, glow);
        body.add(lanternPivot);
      }

      root.position.set(offsets[i].x, 0, offsets[i].z);
      this.scene.add(root);

      this.pilgrims.push({
        root,
        body,
        head,
        hat,
        leftFoot,
        rightFoot,
        leftEye,
        rightEye,
        lanternPivot,
        phase: offsets[i].phase,
        baseX: offsets[i].x,
        baseZ: offsets[i].z,
        bounce: 0,
        bounceVel: 0,
        hatWiggle: 0,
        hatWiggleVel: 0,
        blinkTimer: 1.5 + i * 0.9,
      });
    }
  }

  private buildSphereDog(): void {
    const dogMat = new THREE.MeshStandardMaterial({
      color: 0xfef08a,
      roughness: 0.55,
    });
    const earMat = new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      roughness: 0.65,
    });
    const noseMat = new THREE.MeshBasicMaterial({ color: 0x1e2028 });

    const torsoGeo = new THREE.SphereGeometry(0.28, 14, 14);
    const chestGeo = new THREE.SphereGeometry(0.24, 14, 14);
    const headGeo = new THREE.SphereGeometry(0.23, 14, 14);
    const earGeo = new THREE.SphereGeometry(0.09, 10, 10);
    const tailGeo = new THREE.SphereGeometry(0.075, 10, 10);
    const noseGeo = new THREE.SphereGeometry(0.045, 8, 8);

    this.disposables.push(dogMat, earMat, noseMat, torsoGeo, chestGeo, headGeo, earGeo, tailGeo, noseGeo);

    const rump = new THREE.Mesh(torsoGeo, dogMat);
    rump.scale.set(0.95, 0.9, 1.2);
    rump.position.set(0, 0.34, 0.14);

    const chest = new THREE.Mesh(chestGeo, dogMat);
    chest.position.set(0, 0.38, -0.14);

    const head = new THREE.Mesh(headGeo, dogMat);
    head.position.set(0, 0.62, -0.32);

    const nose = new THREE.Mesh(noseGeo, noseMat);
    nose.position.set(0, 0.6, -0.54);

    this.dogLeftEar = new THREE.Mesh(earGeo, earMat);
    this.dogLeftEar.scale.set(0.7, 1.5, 0.7);
    this.dogLeftEar.position.set(-0.2, 0.62, -0.26);

    this.dogRightEar = new THREE.Mesh(earGeo, earMat);
    this.dogRightEar.scale.set(0.7, 1.5, 0.7);
    this.dogRightEar.position.set(0.2, 0.62, -0.26);

    this.dogBodyGroup.add(rump, chest, head, nose, this.dogLeftEar, this.dogRightEar);

    for (let t = 0; t < 4; t++) {
      const seg = new THREE.Mesh(tailGeo, t % 2 === 0 ? dogMat : earMat);
      seg.scale.setScalar(1 - t * 0.15);
      seg.position.set(0, 0.45 + t * 0.08, 0.36 + t * 0.1);
      this.dogBodyGroup.add(seg);
      this.dogTailSegments.push(seg);
    }

    this.dogGroup.add(this.dogBodyGroup);
    this.dogGroup.position.set(0.8, 0, -2.2);
    this.scene.add(this.dogGroup);
  }

  private buildSleepyGiant(): void {
    const rockMat = new THREE.MeshStandardMaterial({
      color: 0x3b4259,
      roughness: 0.88,
      flatShading: true,
    });
    const cloakMat = new THREE.MeshStandardMaterial({
      color: 0x525d7a,
      roughness: 0.85,
      flatShading: true,
    });
    this.giantEyeMat = new THREE.MeshStandardMaterial({
      color: 0xffe4b5,
      emissive: 0xffb703,
      emissiveIntensity: 0.75,
    });

    const torsoGeo = new THREE.CylinderGeometry(1.7, 2.5, 6.2, 7);
    const headGeo = new THREE.DodecahedronGeometry(1.35, 1);
    const armGeo = new THREE.CapsuleGeometry(0.42, 3.6, 4, 8);
    const eyeGeo = new THREE.SphereGeometry(0.16, 10, 10);

    this.disposables.push(rockMat, cloakMat, this.giantEyeMat, torsoGeo, headGeo, armGeo, eyeGeo);

    const torso = new THREE.Mesh(torsoGeo, cloakMat);
    torso.position.y = 3.1;
    this.giantGroup.add(torso);

    this.giantHead = new THREE.Group();
    this.giantHead.position.set(0, 6.9, 0.1);
    const headMesh = new THREE.Mesh(headGeo, rockMat);
    const eyeL = new THREE.Mesh(eyeGeo, this.giantEyeMat);
    eyeL.position.set(-0.42, 0.05, 1.15);
    eyeL.scale.set(1.3, 0.55, 0.6);
    const eyeR = new THREE.Mesh(eyeGeo, this.giantEyeMat);
    eyeR.position.set(0.42, 0.05, 1.15);
    eyeR.scale.set(1.3, 0.55, 0.6);
    this.giantHead.add(headMesh, eyeL, eyeR);
    this.giantGroup.add(this.giantHead);

    this.giantLeftArm = new THREE.Group();
    this.giantLeftArm.position.set(-2.15, 5.2, 0);
    const armL = new THREE.Mesh(armGeo, rockMat);
    armL.position.y = -1.9;
    this.giantLeftArm.add(armL);

    this.giantRightArm = new THREE.Group();
    this.giantRightArm.position.set(2.15, 5.2, 0);
    const armR = new THREE.Mesh(armGeo, rockMat);
    armR.position.y = -1.9;
    this.giantRightArm.add(armR);

    this.giantGroup.add(this.giantLeftArm, this.giantRightArm);
    this.giantGroup.position.set(-7.5, 0.5, -18.5);
    this.giantGroup.rotation.y = 0.32;
    this.scene.add(this.giantGroup);
  }

  private buildBirds(): void {
    const wingGeo = new THREE.BoxGeometry(0.32, 0.03, 0.12);
    const birdMat = new THREE.MeshBasicMaterial({ color: 0xfefce8 });
    this.disposables.push(wingGeo, birdMat);

    for (let i = 0; i < BIRD_COUNT; i++) {
      const group = new THREE.Group();
      const leftWing = new THREE.Mesh(wingGeo, birdMat);
      leftWing.position.x = -0.15;
      const rightWing = new THREE.Mesh(wingGeo, birdMat);
      rightWing.position.x = 0.15;
      group.add(leftWing, rightWing);
      group.visible = false;
      this.scene.add(group);
      this.birds.push({
        group,
        leftWing,
        rightWing,
        active: false,
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        life: 0,
        maxLife: 3.5,
        flapPhase: i * 0.8,
      });
    }
  }

  private buildTotems(): void {
    const stemGeo = new THREE.CylinderGeometry(0.06, 0.08, 0.45, 6);
    const stemMat = new THREE.MeshStandardMaterial({ color: 0xf5ebe0, roughness: 0.8 });
    const capGeo = new THREE.ConeGeometry(0.28, 0.28, 8);
    this.disposables.push(stemGeo, stemMat, capGeo);

    for (let i = 0; i < TOTEM_COUNT; i++) {
      const group = new THREE.Group();
      const stem = new THREE.Mesh(stemGeo, stemMat);
      stem.position.y = 0.22;
      const capMat = new THREE.MeshStandardMaterial({
        color: 0xf472b6,
        emissive: 0xf472b6,
        emissiveIntensity: 0.75,
        flatShading: true,
      });
      this.disposables.push(capMat);
      const cap = new THREE.Mesh(capGeo, capMat);
      cap.position.y = 0.46;
      group.add(stem, cap);
      group.visible = false;
      this.scene.add(group);
      this.totems.push({
        group,
        capMat,
        active: false,
        x: 0,
        z: 0,
        scale: 0,
        targetScale: 1,
        life: 0,
        maxLife: 4.5,
      });
    }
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
        // Kick: fellowship rhythmic march bounce + dust puffs + giant gentle step
        this.giantStepPhase += 0.85;
        this.giantBob = Math.min(0.65, this.giantBob + 0.35 * vel);
        for (const p of this.pilgrims) {
          p.bounceVel += 4.5 * vel;
          const puff = this.dustPuffs[this.dustCursor];
          this.dustCursor = (this.dustCursor + 1) % DUST_COUNT;
          puff.active = true;
          puff.x = p.root.position.x + (Math.random() - 0.5) * 0.25;
          puff.y = p.root.position.y + 0.1;
          puff.z = p.root.position.z + 0.2;
          puff.vx = (Math.random() - 0.5) * 0.7;
          puff.vy = 0.65 + Math.random() * 0.5;
          puff.vz = 1.2;
          puff.life = 0;
          puff.maxLife = 0.55 + Math.random() * 0.25;
        }
        break;
      }
      case 2: {
        // Snare: sphere dog leap & spin + chevron bird flock
        if (this.dogJumpY < 0.25) {
          this.dogJumpVel = 6.2 * (0.65 + 0.35 * vel);
        }
        this.dogSpinVel += (event.note % 2 === 0 ? 1 : -1) * (5.5 + 3.0 * vel);

        const spawnCount = vel > 0.7 ? 2 : 1;
        for (let i = 0; i < spawnCount; i++) {
          const b = this.birds[this.birdCursor];
          this.birdCursor = (this.birdCursor + 1) % BIRD_COUNT;
          b.active = true;
          b.x = (Math.random() - 0.5) * 5;
          b.y = 3.4 + Math.random() * 2.2;
          b.z = -3 - Math.random() * 5;
          b.vx = (event.note % 2 === 0 ? 1 : -1) * (2.2 + Math.random() * 1.4);
          b.vy = 0.9 + Math.random() * 0.8;
          b.vz = -1.6 - Math.random() * 1.4;
          b.life = 0;
          b.maxLife = 3.2;
          b.group.visible = true;
        }
        break;
      }
      case 3: {
        // Perc: spring-wiggle hats & canopies
        this.canopyWiggleVel += (event.note % 2 === 0 ? 1 : -1) * 3.8 * vel;
        for (const p of this.pilgrims) {
          p.hatWiggleVel += (Math.random() > 0.5 ? 1 : -1) * 5.0 * vel;
        }
        break;
      }
      case 4: {
        // Sample: wake the sleepy giant!
        this.giantWake = Math.min(1.5, this.giantWake + 0.95 * vel);
        break;
      }
      case 5: {
        // Bass: hill amplitude swell + sun halo pulse
        this.hillTargetAmplitude = 0.85 + vel * 1.25;
        this.sunPulse = Math.min(1.4, this.sunPulse + 0.8 * vel);
        break;
      }
      case 6: {
        // Lead: spirit-orb elevation + pitch hue
        const pitchNorm = (event.note % 24) / 23;
        this.spiritTargetHeight = 1.6 + pitchNorm * 3.6;
        const hue = ((event.note % 12) / 12 + 0.45) % 1;
        this.spiritOrb.material.emissive.setHSL(hue, 0.85, 0.55);
        this.spiritOrb.material.color.setHSL(hue, 0.85, 0.72);
        this.spiritLight.color.setHSL(hue, 0.9, 0.65);
        this.spiritLine.material.color.setHSL(hue, 0.9, 0.68);
        break;
      }
      case 7: {
        // Arp: pop colorful trailside mushrooms & totems synced to pitch
        const totem = this.totems[this.totemCursor];
        this.totemCursor = (this.totemCursor + 1) % TOTEM_COUNT;
        const side = event.note % 2 === 0 ? -1 : 1;
        totem.active = true;
        totem.x = side * (2.2 + (event.note % 5) * 0.45);
        totem.z = -14 - Math.random() * 4;
        totem.scale = 0.05;
        totem.targetScale = 0.75 + vel * 0.65;
        totem.life = 0;
        totem.maxLife = 4.6;
        const hue = (event.note % 12) / 12;
        totem.capMat.color.setHSL(hue, 0.82, 0.6);
        totem.capMat.emissive.setHSL(hue, 0.9, 0.45);
        totem.group.visible = true;
        break;
      }
      case 8: {
        // Chord: cycle folk-tale sky moods
        this.manualMoodBlend = null;
        this.moodIndex = Math.abs(event.note) % SKY_MOODS.length;
        break;
      }
      default:
        break;
    }
  }

  onCC(event: MidiCCEvent): void {
    if (event.cc === 1) {
      this.marchSpeed = 0.8 + event.value * 5.8;
    } else if (event.cc === 2) {
      this.cameraOrbitOffset = (event.value - 0.5) * 1.4;
    } else if (event.cc === 3) {
      this.baseFogDensity = 0.006 + event.value * 0.028;
    } else if (event.cc === 4) {
      this.manualMoodBlend = event.value * (SKY_MOODS.length - 1);
    }
  }

  update(dt: number, elapsed: number): void {
    const safeDt = Math.min(0.05, Math.max(0.001, dt));
    this.scrollDistance += this.marchSpeed * safeDt;

    // Sky mood interpolation
    let targetTop: THREE.Color;
    let targetHorizon: THREE.Color;
    let targetFog: THREE.Color;
    let targetGround: THREE.Color;
    let targetSun: THREE.Color;
    let targetTint: THREE.Color;

    if (this.manualMoodBlend !== null) {
      const idxA = Math.floor(this.manualMoodBlend);
      const idxB = Math.min(SKY_MOODS.length - 1, idxA + 1);
      const alpha = this.manualMoodBlend - idxA;
      const a = SKY_MOODS[idxA];
      const b = SKY_MOODS[idxB];
      targetTop = new THREE.Color(a.topHex).lerp(new THREE.Color(b.topHex), alpha);
      targetHorizon = new THREE.Color(a.horizonHex).lerp(new THREE.Color(b.horizonHex), alpha);
      targetFog = new THREE.Color(a.fogHex).lerp(new THREE.Color(b.fogHex), alpha);
      targetGround = new THREE.Color(a.groundHex).lerp(new THREE.Color(b.groundHex), alpha);
      targetSun = new THREE.Color(a.sunHex).lerp(new THREE.Color(b.sunHex), alpha);
      targetTint = new THREE.Color(a.sunTint).lerp(new THREE.Color(b.sunTint), alpha);
    } else {
      const mood = SKY_MOODS[this.moodIndex];
      targetTop = new THREE.Color(mood.topHex);
      targetHorizon = new THREE.Color(mood.horizonHex);
      targetFog = new THREE.Color(mood.fogHex);
      targetGround = new THREE.Color(mood.groundHex);
      targetSun = new THREE.Color(mood.sunHex);
      targetTint = new THREE.Color(mood.sunTint);
    }

    const blend = Math.min(1, safeDt * 1.8);
    this.currentTopColor.lerp(targetTop, blend);
    this.currentHorizonColor.lerp(targetHorizon, blend);
    this.currentFogColor.lerp(targetFog, blend);
    this.currentGroundColor.lerp(targetGround, blend);
    this.currentSunColor.lerp(targetSun, blend);
    this.currentTintColor.lerp(targetTint, blend);

    (this.skyMat.uniforms.uTopColor.value as THREE.Color).copy(this.currentTopColor);
    (this.skyMat.uniforms.uBottomColor.value as THREE.Color).copy(this.currentHorizonColor);
    this.fog.color.copy(this.currentFogColor);
    this.fog.density = this.baseFogDensity;
    (this.scene.background as THREE.Color).copy(this.currentHorizonColor);
    this.terrainMat.color.copy(this.currentGroundColor);
    this.sunMat.color.copy(this.currentSunColor);
    this.sunHaloMat.color.copy(this.currentSunColor);
    this.dirLight.color.copy(this.currentTintColor);

    // Sun halo pulse decay
    this.sunPulse = Math.max(0, this.sunPulse - safeDt * 1.8);
    const sunScale = 1 + this.sunPulse * 0.14 + Math.sin(elapsed * 0.7) * 0.025;
    this.sunGroup.scale.setScalar(sunScale);

    // Hill amplitude easing
    this.hillAmplitude += (this.hillTargetAmplitude - this.hillAmplitude) * Math.min(1, safeDt * 3.5);
    this.hillTargetAmplitude += (1.15 - this.hillTargetAmplitude) * Math.min(1, safeDt * 1.1);

    // Canopy spring wiggle
    const canopyForce = -130 * this.canopyWiggle - 11 * this.canopyWiggleVel;
    this.canopyWiggleVel += canopyForce * safeDt;
    this.canopyWiggle += this.canopyWiggleVel * safeDt;

    this.updateTerrainVertices(elapsed);
    this.updateScenery(safeDt, elapsed);
    this.updateCharacters(safeDt, elapsed);
    this.updateEffects(safeDt, elapsed);

    // Gentle framing camera orbit
    const camAngle = this.cameraOrbitOffset + Math.sin(elapsed * 0.18) * 0.28;
    const camRadius = 13.5 + Math.sin(elapsed * 0.25) * 1.1;
    this.camera.position.set(
      Math.sin(camAngle) * camRadius + 3.2,
      4.2 + Math.sin(elapsed * 0.35) * 0.45,
      Math.cos(camAngle) * camRadius,
    );
    this.camera.lookAt(-0.4, 2.0, -2.5);
  }

  private updateTerrainVertices(_elapsed: number): void {
    const posAttr = this.terrainGeo.attributes.position as THREE.BufferAttribute;
    const count = posAttr.count;
    for (let i = 0; i < count; i++) {
      const x = posAttr.getX(i);
      const z = posAttr.getZ(i);
      posAttr.setY(i, this.sampleTerrainHeight(x, z));
    }
    posAttr.needsUpdate = true;
    this.terrainGeo.computeVertexNormals();
  }

  private updateScenery(dt: number, elapsed: number): void {
    for (const tree of this.trees) {
      tree.z += this.marchSpeed * dt;
      if (tree.z > 28) {
        tree.z -= 70;
      }
      const y = this.sampleTerrainHeight(tree.x, tree.z);
      tree.group.position.set(tree.x, y - 0.12, tree.z);
      tree.group.scale.setScalar(tree.scale);
      tree.canopy.rotation.z =
        Math.sin(elapsed * 1.5 + tree.swayPhase) * 0.04 + this.canopyWiggle * 0.12;
    }

    for (const cloud of this.clouds) {
      cloud.group.position.x += cloud.speed * dt;
      if (cloud.group.position.x > 34) {
        cloud.group.position.x = -34;
      }
      cloud.group.position.y = cloud.baseY + Math.sin(elapsed * 0.5 + cloud.baseY) * 0.25;
    }

    const ffAttr = this.fireflies.geometry.attributes.position as THREE.BufferAttribute;
    const ffCount = ffAttr.count;
    for (let i = 0; i < ffCount; i++) {
      const bx = this.fireflyBasePositions[i * 3];
      const by = this.fireflyBasePositions[i * 3 + 1];
      const bz = this.fireflyBasePositions[i * 3 + 2];
      ffAttr.setXYZ(
        i,
        bx + Math.sin(elapsed * 0.9 + i) * 0.7,
        by + Math.cos(elapsed * 1.3 + i * 0.7) * 0.45,
        ((bz + this.scrollDistance * 0.45 + 19) % 38) - 19,
      );
    }
    ffAttr.needsUpdate = true;
  }

  private updateCharacters(dt: number, elapsed: number): void {
    // 3 Pilgrims marching
    for (const p of this.pilgrims) {
      const bf = -140 * p.bounce - 14 * p.bounceVel;
      p.bounceVel += bf * dt;
      p.bounce = Math.max(0, p.bounce + p.bounceVel * dt);

      const hf = -160 * p.hatWiggle - 12 * p.hatWiggleVel;
      p.hatWiggleVel += hf * dt;
      p.hatWiggle += p.hatWiggleVel * dt;

      const stride = elapsed * (this.marchSpeed * 2.1 + 1.5) + p.phase;
      const walkBob = Math.abs(Math.sin(stride)) * 0.14;
      const groundY = this.sampleTerrainHeight(p.baseX, p.baseZ);

      p.root.position.set(
        p.baseX + Math.sin(elapsed * 0.5 + p.phase) * 0.15,
        groundY,
        p.baseZ,
      );
      p.body.position.y = walkBob + p.bounce * 0.36;
      p.body.rotation.z = Math.cos(stride) * 0.055;
      p.head.rotation.x = Math.sin(stride * 0.5) * 0.08;
      p.hat.rotation.z = p.hatWiggle * 0.2;

      p.leftFoot.position.z = Math.sin(stride) * 0.24;
      p.leftFoot.position.y = 0.11 + Math.max(0, Math.cos(stride)) * 0.12;
      p.rightFoot.position.z = -Math.sin(stride) * 0.24;
      p.rightFoot.position.y = 0.11 + Math.max(0, -Math.cos(stride)) * 0.12;

      if (p.lanternPivot) {
        p.lanternPivot.rotation.z = Math.sin(stride * 0.8) * 0.22 + this.canopyWiggle * 0.16;
        p.lanternPivot.rotation.x = Math.cos(stride * 0.7) * 0.15;
      }

      // Cute blinking eyes
      p.blinkTimer -= dt;
      const blinkScale = p.blinkTimer < 0.08 ? 0.15 : 1;
      if (p.blinkTimer <= 0) {
        p.blinkTimer = 2.4 + Math.random() * 2.8;
      }
      p.leftEye.scale.y = blinkScale;
      p.rightEye.scale.y = blinkScale;
    }

    // Sphere Dog weaving ahead
    if (this.dogJumpY > 0 || this.dogJumpVel !== 0) {
      this.dogJumpVel -= 18.0 * dt;
      this.dogJumpY += this.dogJumpVel * dt;
      if (this.dogJumpY <= 0) {
        this.dogJumpY = 0;
        this.dogJumpVel = 0;
      }
    }
    this.dogSpin += this.dogSpinVel * dt;
    this.dogSpinVel *= Math.exp(-5.0 * dt);

    const dogX = Math.sin(elapsed * 1.4) * 1.65;
    const dogZ = -2.4 + Math.cos(elapsed * 0.9) * 0.55;
    const dogGround = this.sampleTerrainHeight(dogX, dogZ);
    const gallop = Math.abs(Math.sin(elapsed * (this.marchSpeed * 2.4 + 2.5))) * 0.16;
    this.dogGroup.position.set(dogX, dogGround + this.dogJumpY + gallop, dogZ);
    this.dogGroup.rotation.y = Math.cos(elapsed * 1.4) * 0.45 + this.dogSpin;
    this.dogLeftEar.rotation.z = 0.2 + Math.sin(elapsed * 8) * 0.2;
    this.dogRightEar.rotation.z = -0.2 - Math.sin(elapsed * 8) * 0.2;
    for (let t = 0; t < this.dogTailSegments.length; t++) {
      this.dogTailSegments[t].position.x = Math.sin(elapsed * 12 - t * 0.5) * 0.09 * (t + 1) * 0.45;
    }

    // Sleepy Giant looming behind the ridge
    this.giantWake = Math.max(0, this.giantWake - dt * 0.65);
    this.giantBob = Math.max(0, this.giantBob - dt * 2.2);
    const giantGround = this.sampleTerrainHeight(-7.5, -18.5);
    this.giantGroup.position.y =
      giantGround - 0.8 + Math.abs(Math.sin(this.giantStepPhase)) * 0.25 + this.giantBob * 0.4;
    this.giantHead.rotation.z = Math.sin(elapsed * 0.6) * 0.06 + this.giantWake * 0.16;
    this.giantHead.rotation.y = Math.sin(elapsed * 0.4) * 0.15;
    this.giantEyeMat.emissiveIntensity = 0.65 + this.giantWake * 2.2;
    this.giantLeftArm.rotation.z = -0.1 + Math.sin(elapsed * 0.9) * 0.12 - this.giantWake * 0.55;
    this.giantRightArm.rotation.z = 0.1 - Math.sin(elapsed * 0.9) * 0.12 + this.giantWake * 0.55;
  }

  private updateEffects(dt: number, elapsed: number): void {
    // Spirit orb & trail
    this.spiritAngle += dt * 1.55;
    this.spiritCurrentHeight +=
      (this.spiritTargetHeight - this.spiritCurrentHeight) * Math.min(1, dt * 6);
    const sx = Math.cos(this.spiritAngle) * 2.6;
    const sz = Math.sin(this.spiritAngle) * 2.2 - 0.3;
    const sy =
      this.sampleTerrainHeight(sx, sz) + this.spiritCurrentHeight + Math.sin(elapsed * 3.1) * 0.25;
    this.spiritOrb.position.set(sx, sy, sz);

    this.spiritTrail.pop();
    this.spiritTrail.unshift(new THREE.Vector3(sx, sy, sz));
    const trailPos = this.spiritLine.geometry.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < SPIRIT_TRAIL_POINTS; i++) {
      const pt = this.spiritTrail[i];
      trailPos.setXYZ(i, pt.x, pt.y, pt.z + i * 0.14);
    }
    trailPos.needsUpdate = true;

    // Dust puffs
    for (let i = 0; i < DUST_COUNT; i++) {
      const p = this.dustPuffs[i];
      if (!p.active) continue;
      p.life += dt;
      if (p.life >= p.maxLife) {
        p.active = false;
        this.dustDummy.position.set(0, -20, 0);
        this.dustDummy.scale.setScalar(0.001);
      } else {
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += (p.vz + this.marchSpeed * 0.5) * dt;
        const fade = 1 - p.life / p.maxLife;
        this.dustDummy.position.set(p.x, p.y, p.z);
        this.dustDummy.scale.setScalar(0.4 + fade * 0.9);
      }
      this.dustDummy.updateMatrix();
      this.dustMesh.setMatrixAt(i, this.dustDummy.matrix);
    }
    this.dustMesh.instanceMatrix.needsUpdate = true;

    // Chevron birds
    for (const b of this.birds) {
      if (!b.active) continue;
      b.life += dt;
      if (b.life >= b.maxLife) {
        b.active = false;
        b.group.visible = false;
        continue;
      }
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.z += b.vz * dt;
      b.group.position.set(b.x, b.y, b.z);
      const flap = Math.sin(elapsed * 16 + b.flapPhase) * 0.55;
      b.leftWing.rotation.z = flap;
      b.rightWing.rotation.z = -flap;
      const scale = Math.sin((b.life / b.maxLife) * Math.PI);
      b.group.scale.setScalar(Math.max(0.01, scale));
    }

    // Trailside geometric mushrooms / totems
    for (const totem of this.totems) {
      if (!totem.active) continue;
      totem.life += dt;
      totem.z += this.marchSpeed * dt;
      if (totem.life >= totem.maxLife || totem.z > 16) {
        totem.active = false;
        totem.group.visible = false;
        continue;
      }
      const env = totem.life > totem.maxLife - 0.6 ? Math.max(0, (totem.maxLife - totem.life) / 0.6) : 1;
      totem.scale += (totem.targetScale * env - totem.scale) * Math.min(1, dt * 10);
      const y = this.sampleTerrainHeight(totem.x, totem.z);
      totem.group.position.set(totem.x, y - 0.05, totem.z);
      totem.group.scale.setScalar(Math.max(0.01, totem.scale));
    }
  }

  dispose(): void {
    for (const d of this.disposables) {
      d.dispose();
    }
    this.dustMesh.dispose();
  }
}
