import * as THREE from 'three';
import { OPZ_TRACK_MAP } from '../midi/opzMapping';
import type { MidiCCEvent, MidiNoteEvent } from '../midi/types';
import type { VisualizerScene } from './VisualizerScene';

const ORGANELLE_COUNT = 8;
const FILAMENT_POOL = 96;
const SEGMENTS_PER_FILAMENT = 20;
const SYNAPSE_POOL = 120;
const DEWDROP_POOL = 48;
const BUD_POOL = 48;
const SPORE_CLOUD_COUNT = 360;
const SHUTTLE_TRAIL_LEN = 32;

interface BiomePalette {
  name: string;
  primaryHex: number;
  secondaryHex: number;
  rimHex: number;
}

const BIOMES: readonly BiomePalette[] = [
  {
    name: 'Abyssal Coral-Teal',
    primaryHex: 0x2dd4bf,
    secondaryHex: 0xff5a36,
    rimHex: 0x38bdf8,
  },
  {
    name: 'Amber Mycelia',
    primaryHex: 0xf59e0b,
    secondaryHex: 0xfb7185,
    rimHex: 0xfef08a,
  },
  {
    name: 'Ultraviolet Jellyfish',
    primaryHex: 0xa855f7,
    secondaryHex: 0x22d3ee,
    rimHex: 0xf472b6,
  },
  {
    name: 'Jade Radiolaria',
    primaryHex: 0x34d399,
    secondaryHex: 0x60a5fa,
    rimHex: 0xa3e635,
  },
];

interface OrganelleNode {
  group: THREE.Group;
  coreMat: THREE.MeshStandardMaterial;
  haloMesh: THREE.Mesh;
  pos: THREE.Vector3;
  baseOrbitAngle: number;
  orbitRadius: number;
  heightOffset: number;
  pulse: number;
  accentColor: THREE.Color;
}

interface FilamentBridge {
  active: boolean;
  fromIdx: number;
  toIdx: number;
  useShuttleStart: boolean;
  startPos: THREE.Vector3;
  ctrlPos: THREE.Vector3;
  endPos: THREE.Vector3;
  startOffset: THREE.Vector3;
  ctrlOffset: THREE.Vector3;
  endOffset: THREE.Vector3;
  colorA: THREE.Color;
  colorB: THREE.Color;
  growth: number;
  age: number;
  maxAge: number;
  curlPhase: number;
}

interface SynapticPulse {
  active: boolean;
  filamentIdx: number;
  t: number;
  speed: number;
  size: number;
  color: THREE.Color;
}

interface DewdropPearl {
  active: boolean;
  filamentIdx: number;
  u: number;
  life: number;
  maxLife: number;
  scale: number;
}

interface FruitingBud {
  active: boolean;
  pos: THREE.Vector3;
  rotAxis: THREE.Vector3;
  life: number;
  maxLife: number;
  targetScale: number;
  color: THREE.Color;
}

export class MyceliumLoomScene implements VisualizerScene {
  readonly id = 'myceliumloom' as const;
  readonly keyBinding = '7';
  readonly name = 'Mycelium Loom';
  readonly description =
    'Living 3D bioluminescent mycorrhizal network that weaves itself from OP-Z track conversations';

  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;

  // Core iridescent gossamer membrane
  private membraneMat: THREE.ShaderMaterial;
  private membraneMesh: THREE.Mesh<THREE.IcosahedronGeometry, THREE.ShaderMaterial>;
  private coreLight: THREE.PointLight;

  // Organelles
  private organelles: OrganelleNode[] = [];

  // Conversational filaments (single LineSegments draw call)
  private filaments: FilamentBridge[] = [];
  private filamentCursor = 0;
  private filamentLineGeo: THREE.BufferGeometry;
  private filamentPositions: Float32Array;
  private filamentColors: Float32Array;

  // Synaptic pulses (InstancedMesh)
  private synapseMesh: THREE.InstancedMesh;
  private synapses: SynapticPulse[] = [];
  private synapseCursor = 0;

  // Refractive dewdrop pearls (Ch 4 Sample)
  private dewdropMesh: THREE.InstancedMesh;
  private dewdrops: DewdropPearl[] = [];
  private dewdropCursor = 0;

  // Fruiting-body buds (Ch 7 Arp)
  private budMesh: THREE.InstancedMesh;
  private buds: FruitingBud[] = [];
  private budCursor = 0;

  // Bioluminescent pollen/spore cloud (Ch 2 Snare bursts + curl drift)
  private sporeGeo: THREE.BufferGeometry;
  private sporeMat: THREE.ShaderMaterial;
  private sporePositions: Float32Array;
  private sporeVelocities: Float32Array;
  private sporePhases: Float32Array;

  // Weaver's Shuttle + ribbon trail (Ch 6 Lead)
  private shuttleMesh: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
  private shuttleLine: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private shuttleTrail: THREE.Vector3[] = [];
  private shuttleAngle = 0;
  private shuttleTargetY = 0.6;
  private shuttleTargetR = 4.2;
  private shuttlePos = new THREE.Vector3(4.2, 0.6, 0);

  // Musical conversation tracker
  private lastTrackIdx = 0;
  private lastNote = 60;

  // Reactive & CC state
  private biomeIndex = 0;
  private paletteA = new THREE.Color(BIOMES[0].primaryHex);
  private paletteB = new THREE.Color(BIOMES[0].secondaryHex);
  private paletteRim = new THREE.Color(BIOMES[0].rimHex);

  private kickWave = 0;
  private bassSwell = 0;
  private rippleStrength = 0;

  private orbitSpeed = 0.28;
  private curlAmplitude = 1.0;
  private veilOpacity = 0.68;
  private cameraElevOffset = 0;

  private dummy = new THREE.Object3D();
  private tempVecA = new THREE.Vector3();
  private tempVecB = new THREE.Vector3();
  private tempColor = new THREE.Color();
  private disposables: Array<{ dispose(): void }> = [];

  constructor() {
    this.scene.background = new THREE.Color(0x04060b);
    this.scene.fog = new THREE.FogExp2(0x04060b, 0.024);

    this.camera = new THREE.PerspectiveCamera(52, 16 / 9, 0.1, 140);
    this.camera.position.set(0, 3.2, 14.2);
    this.camera.lookAt(0, 0, 0);

    const ambient = new THREE.AmbientLight(0x94a3b8, 0.35);
    this.coreLight = new THREE.PointLight(0x2dd4bf, 3.5, 22);
    const rimLight = new THREE.DirectionalLight(0x60a5fa, 1.3);
    rimLight.position.set(10, 12, -8);
    this.scene.add(ambient, this.coreLight, rimLight);

    // 1. Central Iridescent Gossamer Membrane (Custom GLSL ShaderMaterial)
    const membraneGeo = new THREE.IcosahedronGeometry(2.3, 5);
    this.membraneMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uKickWave: { value: 0 },
        uBassSwell: { value: 0 },
        uRipple: { value: 0 },
        uOpacity: { value: this.veilOpacity },
        uPaletteA: { value: this.paletteA.clone() },
        uPaletteB: { value: this.paletteB.clone() },
        uPaletteRim: { value: this.paletteRim.clone() },
      },
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform float uKickWave;
        uniform float uBassSwell;
        uniform float uRipple;

        varying vec3 vNormalDir;
        varying vec3 vViewDir;
        varying vec3 vLocalPos;
        varying float vWave;

        void main() {
          vec3 p = position;
          float n1 = sin(p.x * 2.4 + uTime * 1.4) * cos(p.y * 2.2 - uTime * 1.1) * sin(p.z * 2.6 + uTime * 0.9);
          float n2 = sin(length(p.xy) * 4.5 - uTime * 3.2 + uRipple * 4.0) * 0.5;
          float peristaltic = sin(p.y * 3.0 - uTime * 5.0) * uKickWave * 0.24;
          float disp = n1 * (0.2 + uBassSwell * 0.26) + n2 * (0.08 + uRipple * 0.14) + peristaltic;

          vec3 displaced = p + normal * disp;
          vWave = disp;
          vLocalPos = displaced;

          vec4 worldPos = modelMatrix * vec4(displaced, 1.0);
          vNormalDir = normalize(mat3(modelMatrix) * normal);
          vViewDir = normalize(cameraPosition - worldPos.xyz);

          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uKickWave;
        uniform float uBassSwell;
        uniform float uOpacity;
        uniform vec3 uPaletteA;
        uniform vec3 uPaletteB;
        uniform vec3 uPaletteRim;

        varying vec3 vNormalDir;
        varying vec3 vViewDir;
        varying vec3 vLocalPos;
        varying float vWave;

        vec3 spectral(float t) {
          return 0.5 + 0.5 * cos(6.28318 * (t + vec3(0.0, 0.33, 0.67)));
        }

        void main() {
          vec3 N = normalize(vNormalDir);
          vec3 V = normalize(vViewDir);
          float ndotv = abs(dot(N, V));
          float fresnel = pow(clamp(1.0 - ndotv, 0.0, 1.0), 2.15);

          // Cellular mycorrhizal vein interference lines
          float cellA = sin(vLocalPos.x * 4.2 + uTime * 0.9) * cos(vLocalPos.y * 4.4 - uTime * 0.7) * sin(vLocalPos.z * 4.0 + uTime * 0.8);
          float cellB = sin((vLocalPos.x + vLocalPos.y) * 5.2 - uTime * 1.4);
          float veins = smoothstep(0.18, 0.0, abs(cellA + cellB * 0.35));

          // Thin-film soap-bubble iridescence modulated by viewing angle & displacement
          vec3 thinFilm = spectral(fresnel * 1.25 + vWave * 1.8 + uTime * 0.07);
          vec3 biome = mix(uPaletteA, uPaletteB, 0.5 + 0.5 * sin(vLocalPos.y * 1.5 + uTime * 0.6));
          vec3 col = mix(biome, thinFilm, 0.42) * (0.45 + 0.65 * fresnel + uBassSwell * 0.35);
          col += uPaletteRim * veins * (0.55 + uKickWave * 0.85);
          col += uPaletteRim * pow(fresnel, 3.0) * 0.7;

          float alpha = clamp((fresnel * 0.65 + veins * 0.42 + 0.08) * uOpacity, 0.04, 0.92);
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });
    this.membraneMesh = new THREE.Mesh(membraneGeo, this.membraneMat);
    this.scene.add(this.membraneMesh);
    this.disposables.push(membraneGeo, this.membraneMat);

    // 2. 8 Organelle Spore-Hearts (Ch 1-8)
    const coreGeo = new THREE.IcosahedronGeometry(0.26, 2);
    const shellGeo = new THREE.SphereGeometry(0.46, 16, 12);
    const haloGeo = new THREE.TorusGeometry(0.64, 0.018, 8, 36);
    const shellMat = new THREE.MeshPhysicalMaterial({
      color: 0xe2e8f0,
      transparent: true,
      opacity: 0.22,
      roughness: 0.1,
      metalness: 0.1,
      depthWrite: false,
    });
    this.disposables.push(coreGeo, shellGeo, haloGeo, shellMat);

    for (let i = 0; i < ORGANELLE_COUNT; i++) {
      const track = OPZ_TRACK_MAP[i];
      const accent = new THREE.Color(track.accentHex);
      const group = new THREE.Group();

      const coreMat = new THREE.MeshStandardMaterial({
        color: accent,
        emissive: accent,
        emissiveIntensity: 1.4,
        roughness: 0.25,
      });
      const coreMesh = new THREE.Mesh(coreGeo, coreMat);
      const shellMesh = new THREE.Mesh(shellGeo, shellMat);
      const haloMat = new THREE.MeshBasicMaterial({
        color: accent,
        transparent: true,
        opacity: 0.55,
      });
      const haloMesh = new THREE.Mesh(haloGeo, haloMat);
      haloMesh.rotation.x = Math.PI * 0.38;

      group.add(coreMesh, shellMesh, haloMesh);
      this.scene.add(group);
      this.disposables.push(coreMat, haloMat);

      const angle = (i / ORGANELLE_COUNT) * Math.PI * 2;
      const orbitRadius = i % 2 === 0 ? 5.1 : 6.1;
      const heightOffset = ((i % 4) - 1.5) * 1.45;
      const pos = new THREE.Vector3(
        Math.cos(angle) * orbitRadius,
        heightOffset,
        Math.sin(angle) * orbitRadius,
      );
      group.position.copy(pos);

      this.organelles.push({
        group,
        coreMat,
        haloMesh,
        pos,
        baseOrbitAngle: angle,
        orbitRadius,
        heightOffset,
        pulse: 0,
        accentColor: accent,
      });
    }

    // 3. Dynamic LineSegments pool for 96 organic conversational filaments
    const totalVerts = FILAMENT_POOL * SEGMENTS_PER_FILAMENT * 2;
    this.filamentPositions = new Float32Array(totalVerts * 3);
    this.filamentColors = new Float32Array(totalVerts * 3);
    this.filamentLineGeo = new THREE.BufferGeometry();
    this.filamentLineGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(this.filamentPositions, 3),
    );
    this.filamentLineGeo.setAttribute(
      'color',
      new THREE.BufferAttribute(this.filamentColors, 3),
    );
    const filamentMat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const filamentLines = new THREE.LineSegments(this.filamentLineGeo, filamentMat);
    filamentLines.frustumCulled = false;
    this.scene.add(filamentLines);
    this.disposables.push(this.filamentLineGeo, filamentMat);

    for (let i = 0; i < FILAMENT_POOL; i++) {
      this.filaments.push({
        active: false,
        fromIdx: 0,
        toIdx: 1,
        useShuttleStart: false,
        startPos: new THREE.Vector3(),
        ctrlPos: new THREE.Vector3(),
        endPos: new THREE.Vector3(),
        startOffset: new THREE.Vector3(),
        ctrlOffset: new THREE.Vector3(),
        endOffset: new THREE.Vector3(),
        colorA: new THREE.Color(0xffffff),
        colorB: new THREE.Color(0xffffff),
        growth: 0,
        age: 0,
        maxAge: 6.5,
        curlPhase: i * 0.7,
      });
    }

    // 4. Synaptic action-potential pulses (120 additive glowing beads)
    const synGeo = new THREE.SphereGeometry(0.085, 8, 8);
    const synMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      blending: THREE.AdditiveBlending,
      transparent: true,
      opacity: 0.95,
    });
    this.synapseMesh = new THREE.InstancedMesh(synGeo, synMat, SYNAPSE_POOL);
    this.synapseMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.synapseMesh.frustumCulled = false;
    this.scene.add(this.synapseMesh);
    this.disposables.push(synGeo, synMat);

    for (let i = 0; i < SYNAPSE_POOL; i++) {
      this.synapses.push({
        active: false,
        filamentIdx: 0,
        t: 0,
        speed: 1.5,
        size: 1,
        color: new THREE.Color(0xffffff),
      });
      this.synapseMesh.setColorAt(i, this.tempColor.setHex(0xffffff));
      this.dummy.position.set(0, -100, 0);
      this.dummy.scale.setScalar(0.001);
      this.dummy.updateMatrix();
      this.synapseMesh.setMatrixAt(i, this.dummy.matrix);
    }

    // 5. Dewdrop pearls (Ch 4 Sample)
    const dewGeo = new THREE.SphereGeometry(0.14, 14, 12);
    const dewMat = new THREE.MeshPhysicalMaterial({
      color: 0xe0f2fe,
      emissive: 0x38bdf8,
      emissiveIntensity: 0.6,
      roughness: 0.08,
      metalness: 0.25,
    });
    this.dewdropMesh = new THREE.InstancedMesh(dewGeo, dewMat, DEWDROP_POOL);
    this.dewdropMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.dewdropMesh.frustumCulled = false;
    this.scene.add(this.dewdropMesh);
    this.disposables.push(dewGeo, dewMat);

    for (let i = 0; i < DEWDROP_POOL; i++) {
      this.dewdrops.push({
        active: false,
        filamentIdx: 0,
        u: 0.5,
        life: 0,
        maxLife: 3.5,
        scale: 1,
      });
      this.dummy.position.set(0, -100, 0);
      this.dummy.scale.setScalar(0.001);
      this.dummy.updateMatrix();
      this.dewdropMesh.setMatrixAt(i, this.dummy.matrix);
    }

    // 6. Crystalline fruiting-body buds (Ch 7 Arp)
    const budGeo = new THREE.OctahedronGeometry(0.18, 0);
    const budMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.2,
      metalness: 0.35,
      emissive: 0x1e293b,
      emissiveIntensity: 0.6,
    });
    this.budMesh = new THREE.InstancedMesh(budGeo, budMat, BUD_POOL);
    this.budMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.budMesh.frustumCulled = false;
    this.scene.add(this.budMesh);
    this.disposables.push(budGeo, budMat);

    for (let i = 0; i < BUD_POOL; i++) {
      this.buds.push({
        active: false,
        pos: new THREE.Vector3(),
        rotAxis: new THREE.Vector3(0, 1, 0),
        life: 0,
        maxLife: 2.6,
        targetScale: 1,
        color: new THREE.Color(0xfacc15),
      });
      this.budMesh.setColorAt(i, this.tempColor.setHex(0xfacc15));
      this.dummy.position.set(0, -100, 0);
      this.dummy.scale.setScalar(0.001);
      this.dummy.updateMatrix();
      this.budMesh.setMatrixAt(i, this.dummy.matrix);
    }

    // 7. Bioluminescent pollen/spore cloud (360 particles with soft glow ShaderMaterial)
    this.sporePositions = new Float32Array(SPORE_CLOUD_COUNT * 3);
    this.sporeVelocities = new Float32Array(SPORE_CLOUD_COUNT * 3);
    this.sporePhases = new Float32Array(SPORE_CLOUD_COUNT);
    const sporeColors = new Float32Array(SPORE_CLOUD_COUNT * 3);
    for (let i = 0; i < SPORE_CLOUD_COUNT; i++) {
      const a = Math.random() * Math.PI * 2;
      const rad = 2.6 + Math.random() * 6.8;
      this.sporePositions[i * 3] = Math.cos(a) * rad;
      this.sporePositions[i * 3 + 1] = (Math.random() - 0.5) * 6.5;
      this.sporePositions[i * 3 + 2] = Math.sin(a) * rad;
      this.sporePhases[i] = Math.random() * Math.PI * 2;
      const c = this.organelles[i % ORGANELLE_COUNT].accentColor;
      sporeColors[i * 3] = c.r;
      sporeColors[i * 3 + 1] = c.g;
      sporeColors[i * 3 + 2] = c.b;
    }
    this.sporeGeo = new THREE.BufferGeometry();
    this.sporeGeo.setAttribute('position', new THREE.BufferAttribute(this.sporePositions, 3));
    this.sporeGeo.setAttribute('color', new THREE.BufferAttribute(sporeColors, 3));
    this.sporeMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uPixelRatio: { value: Math.min(2, window.devicePixelRatio || 1) },
      },
      vertexShader: /* glsl */ `
        attribute vec3 color;
        varying vec3 vColor;
        uniform float uPixelRatio;
        void main() {
          vColor = color;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = clamp((38.0 * uPixelRatio) / max(1.0, -mv.z), 2.0, 20.0);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        void main() {
          float d = length(gl_PointCoord - vec2(0.5));
          if (d > 0.5) discard;
          float glow = pow(1.0 - d * 2.0, 1.8);
          gl_FragColor = vec4(vColor, glow * 0.85);
        }
      `,
    });
    const sporePoints = new THREE.Points(this.sporeGeo, this.sporeMat);
    this.scene.add(sporePoints);
    this.disposables.push(this.sporeGeo, this.sporeMat);

    // 8. Weaver's Shuttle + ribbon trail (Ch 6 Lead)
    const shuttleGeo = new THREE.SphereGeometry(0.16, 12, 12);
    const shuttleMat = new THREE.MeshBasicMaterial({
      color: 0x60a5fa,
      blending: THREE.AdditiveBlending,
    });
    this.shuttleMesh = new THREE.Mesh(shuttleGeo, shuttleMat);
    this.scene.add(this.shuttleMesh);
    this.disposables.push(shuttleGeo, shuttleMat);

    for (let i = 0; i < SHUTTLE_TRAIL_LEN; i++) {
      this.shuttleTrail.push(this.shuttlePos.clone());
    }
    const shuttleTrailGeo = new THREE.BufferGeometry().setFromPoints(this.shuttleTrail);
    const shuttleTrailMat = new THREE.LineBasicMaterial({
      color: 0x93c5fd,
      transparent: true,
      opacity: 0.78,
      blending: THREE.AdditiveBlending,
    });
    this.shuttleLine = new THREE.Line(shuttleTrailGeo, shuttleTrailMat);
    this.shuttleLine.frustumCulled = false;
    this.scene.add(this.shuttleLine);
    this.disposables.push(shuttleTrailGeo, shuttleTrailMat);

    // Seed 16 initial living filaments so the network looks alive right away
    for (let i = 0; i < 16; i++) {
      const fromIdx = i % ORGANELLE_COUNT;
      const toIdx = (i + 3) % ORGANELLE_COUNT;
      const fIdx = this.weaveFilament(fromIdx, toIdx, 60 + i, 0.75, false);
      this.filaments[fIdx].growth = 1;
      this.spawnSynapse(fIdx, 0.8, 0.9, this.organelles[fromIdx].accentColor);
    }
    this.updateGeometryBuffers(0);
  }

  private weaveFilament(
    fromIdx: number,
    toIdx: number,
    note: number,
    velocity: number,
    useShuttleStart: boolean,
  ): number {
    const idx = this.filamentCursor;
    this.filamentCursor = (this.filamentCursor + 1) % FILAMENT_POOL;
    const f = this.filaments[idx];
    const orgA = this.organelles[fromIdx];
    const orgB = this.organelles[toIdx];

    f.active = true;
    f.fromIdx = fromIdx;
    f.toIdx = toIdx;
    f.useShuttleStart = useShuttleStart;
    f.growth = 0.04;
    f.age = 0;
    f.maxAge = 6.5 + velocity * 3.5;
    f.curlPhase = (note % 17) * 0.5;

    const pitchAngle = ((note % 12) / 12) * Math.PI * 2;
    f.startOffset.set(
      Math.cos(pitchAngle) * 0.32,
      ((note % 7) - 3) * 0.1,
      Math.sin(pitchAngle) * 0.32,
    );
    f.endOffset.set(
      -Math.cos(pitchAngle) * 0.3,
      ((note % 5) - 2) * 0.1,
      -Math.sin(pitchAngle) * 0.3,
    );

    // Organic arch control offset bowed outward around center
    const mid = this.tempVecA
      .copy(useShuttleStart ? this.shuttlePos : orgA.pos)
      .add(orgB.pos)
      .multiplyScalar(0.5);
    const outLen = Math.max(0.5, mid.length());
    const archScale = (1.6 + (note % 5) * 0.55) * (fromIdx === toIdx ? 1.8 : 1.0);
    f.ctrlOffset
      .copy(mid)
      .divideScalar(outLen)
      .multiplyScalar(archScale);
    f.ctrlOffset.y += ((note % 9) - 4) * 0.45;

    f.colorA.copy(useShuttleStart ? this.shuttleMesh.material.color : orgA.accentColor);
    f.colorB.copy(orgB.accentColor);

    this.syncFilamentEndpoints(f, 0);
    return idx;
  }

  private syncFilamentEndpoints(f: FilamentBridge, elapsed: number): void {
    const startOrigin = f.useShuttleStart ? this.shuttlePos : this.organelles[f.fromIdx].pos;
    const endOrigin = this.organelles[f.toIdx].pos;
    f.startPos.copy(startOrigin).add(f.startOffset);
    f.endPos.copy(endOrigin).add(f.endOffset);
    f.ctrlPos
      .copy(f.startPos)
      .add(f.endPos)
      .multiplyScalar(0.5)
      .add(f.ctrlOffset);
    const curl = this.curlAmplitude * 0.55;
    f.ctrlPos.x += Math.sin(elapsed * 1.3 + f.curlPhase) * curl;
    f.ctrlPos.y += Math.cos(elapsed * 1.1 + f.curlPhase * 1.3) * curl * 0.7;
  }

  private evalFilamentPoint(f: FilamentBridge, t: number, out: THREE.Vector3): THREE.Vector3 {
    const omt = 1 - t;
    out.set(
      omt * omt * f.startPos.x + 2 * omt * t * f.ctrlPos.x + t * t * f.endPos.x,
      omt * omt * f.startPos.y + 2 * omt * t * f.ctrlPos.y + t * t * f.endPos.y,
      omt * omt * f.startPos.z + 2 * omt * t * f.ctrlPos.z + t * t * f.endPos.z,
    );
    return out;
  }

  private spawnSynapse(
    filamentIdx: number,
    speed: number,
    size: number,
    color: THREE.Color,
  ): void {
    const s = this.synapses[this.synapseCursor];
    this.synapseCursor = (this.synapseCursor + 1) % SYNAPSE_POOL;
    s.active = true;
    s.filamentIdx = filamentIdx;
    s.t = 0;
    s.speed = speed;
    s.size = size;
    s.color.copy(color);
    this.synapseMesh.setColorAt(this.synapseCursor === 0 ? SYNAPSE_POOL - 1 : this.synapseCursor - 1, color);
    if (this.synapseMesh.instanceColor) {
      this.synapseMesh.instanceColor.needsUpdate = true;
    }
  }

  onResize(width: number, height: number): void {
    this.camera.aspect = width / Math.max(1, height);
    this.camera.updateProjectionMatrix();
  }

  onNote(event: MidiNoteEvent): void {
    if (event.type !== 'noteon') return;
    if (event.channel < 1 || event.channel > 8) return;

    const vel = Math.max(0.2, Math.min(1, event.velocity));
    const trackIdx = event.channel - 1;
    const org = this.organelles[trackIdx];
    org.pulse = Math.min(1.6, org.pulse + 1.0 * vel);

    // Musical conversation weaving: connect previous active track -> current track
    const prevIdx =
      this.lastTrackIdx === trackIdx ? (trackIdx + 3) % ORGANELLE_COUNT : this.lastTrackIdx;
    const fIdx = this.weaveFilament(prevIdx, trackIdx, event.note, vel, event.channel === 6);
    this.spawnSynapse(
      fIdx,
      1.35 + vel * 1.4,
      0.8 + vel * 0.7,
      this.organelles[prevIdx].accentColor,
    );

    this.lastTrackIdx = trackIdx;
    this.lastNote = event.note;

    switch (event.channel) {
      case 1: {
        // Kick: peristaltic bioluminescent shockwave & expand connected organelles
        this.kickWave = Math.min(1.5, this.kickWave + 1.1 * vel);
        for (const node of this.organelles) {
          node.pulse = Math.min(1.5, node.pulse + 0.42 * vel);
        }
        break;
      }
      case 2: {
        // Snare: burst luminous spores outward into curl-drifting cloud + fork tendril
        for (let k = 0; k < 24; k++) {
          const idx = (event.note * 19 + k * 13) % SPORE_CLOUD_COUNT;
          const a = Math.random() * Math.PI * 2;
          const spd = 2.4 + vel * 3.8;
          this.sporeVelocities[idx * 3] += Math.cos(a) * spd;
          this.sporeVelocities[idx * 3 + 1] += (Math.random() - 0.35) * spd;
          this.sporeVelocities[idx * 3 + 2] += Math.sin(a) * spd;
        }
        const forkIdx = this.weaveFilament(
          trackIdx,
          (trackIdx + 5) % ORGANELLE_COUNT,
          event.note + 7,
          vel,
          false,
        );
        this.spawnSynapse(forkIdx, 2.2, 1.1, org.accentColor);
        break;
      }
      case 3: {
        // Perc: rapid synaptic spark cascades racing along 4 active bridges
        let spawned = 0;
        for (let attempt = 0; attempt < FILAMENT_POOL && spawned < 4; attempt++) {
          const checkIdx = (event.note * 7 + attempt * 11) % FILAMENT_POOL;
          if (this.filaments[checkIdx].active) {
            this.spawnSynapse(checkIdx, 2.4 + vel * 1.2, 1.15, org.accentColor);
            spawned++;
          }
        }
        break;
      }
      case 4: {
        // Sample: condense refractive dewdrop pearls at midpoints of active hyphae
        let chosen = fIdx;
        for (let attempt = 0; attempt < 16; attempt++) {
          const cand = (this.lastNote + attempt * 9) % FILAMENT_POOL;
          if (this.filaments[cand].active) {
            chosen = cand;
            break;
          }
        }
        const d = this.dewdrops[this.dewdropCursor];
        this.dewdropCursor = (this.dewdropCursor + 1) % DEWDROP_POOL;
        d.active = true;
        d.filamentIdx = chosen;
        d.u = 0.25 + ((event.note % 5) / 4) * 0.5;
        d.life = 0;
        d.maxLife = 3.2 + vel * 1.6;
        d.scale = 0.75 + vel * 0.8;
        break;
      }
      case 5: {
        // Bass: deep sub-harmonic membrane breathing & core luminescence swell
        this.bassSwell = Math.min(1.5, this.bassSwell + 1.05 * vel);
        break;
      }
      case 6: {
        // Lead: drive the Weaver's Shuttle along a live 3D pitch-helix
        const pitchNorm = (event.note % 24) / 23;
        this.shuttleTargetY = (pitchNorm - 0.5) * 5.2;
        this.shuttleTargetR = 3.2 + Math.sin(pitchNorm * Math.PI) * 2.2;
        this.shuttleAngle += 0.75;
        const hue = (pitchNorm + 0.55) % 1;
        this.shuttleMesh.material.color.setHSL(hue, 0.9, 0.65);
        this.shuttleLine.material.color.setHSL(hue, 0.85, 0.72);
        break;
      }
      case 7: {
        // Arp: bloom crystalline fruiting-body buds along outer radial halo
        const budIdx = this.budCursor;
        this.budCursor = (this.budCursor + 1) % BUD_POOL;
        const b = this.buds[budIdx];
        const a = ((event.note % 16) / 16) * Math.PI * 2 + this.shuttleAngle * 0.3;
        const rad = 6.2 + (event.note % 3) * 0.85;
        b.active = true;
        b.pos.set(Math.cos(a) * rad, ((event.note % 9) - 4) * 0.65, Math.sin(a) * rad);
        b.rotAxis.set(Math.sin(a), 1, Math.cos(a)).normalize();
        b.life = 0;
        b.maxLife = 2.8 + vel;
        b.targetScale = 0.75 + vel * 0.9;
        b.color.setHSL((event.note % 12) / 12, 0.85, 0.62);
        this.budMesh.setColorAt(budIdx, b.color);
        if (this.budMesh.instanceColor) {
          this.budMesh.instanceColor.needsUpdate = true;
        }
        break;
      }
      case 8: {
        // Chord: morph thin-film iridescent biome & send interference ripple
        this.biomeIndex = Math.abs(event.note) % BIOMES.length;
        this.rippleStrength = Math.min(1.5, this.rippleStrength + 1.15 * vel);
        break;
      }
      default:
        break;
    }
  }

  onCC(event: MidiCCEvent): void {
    if (event.cc === 1) {
      this.orbitSpeed = 0.06 + event.value * 0.85;
    } else if (event.cc === 2) {
      this.curlAmplitude = 0.25 + event.value * 2.2;
    } else if (event.cc === 3) {
      this.veilOpacity = 0.22 + event.value * 0.7;
    } else if (event.cc === 4) {
      this.cameraElevOffset = (event.value - 0.5) * 6.0;
    }
  }

  update(dt: number, elapsed: number): void {
    const safeDt = Math.min(0.05, Math.max(0.001, dt));

    // Smoothly morph iridescent biome palette
    const biome = BIOMES[this.biomeIndex];
    const lerpAmt = Math.min(1, safeDt * 1.8);
    this.paletteA.lerp(this.tempColor.setHex(biome.primaryHex), lerpAmt);
    this.paletteB.lerp(this.tempColor.setHex(biome.secondaryHex), lerpAmt);
    this.paletteRim.lerp(this.tempColor.setHex(biome.rimHex), lerpAmt);

    this.kickWave = Math.max(0, this.kickWave - safeDt * 2.6);
    this.bassSwell = Math.max(0, this.bassSwell - safeDt * 2.1);
    this.rippleStrength = Math.max(0, this.rippleStrength - safeDt * 1.4);

    // Update central iridescent veil uniforms
    this.membraneMat.uniforms.uTime.value = elapsed;
    this.membraneMat.uniforms.uKickWave.value = this.kickWave;
    this.membraneMat.uniforms.uBassSwell.value = this.bassSwell;
    this.membraneMat.uniforms.uRipple.value = this.rippleStrength;
    this.membraneMat.uniforms.uOpacity.value = this.veilOpacity;
    (this.membraneMat.uniforms.uPaletteA.value as THREE.Color).copy(this.paletteA);
    (this.membraneMat.uniforms.uPaletteB.value as THREE.Color).copy(this.paletteB);
    (this.membraneMat.uniforms.uPaletteRim.value as THREE.Color).copy(this.paletteRim);
    this.membraneMesh.rotation.y = elapsed * 0.12;
    this.membraneMesh.rotation.x = Math.sin(elapsed * 0.23) * 0.14;

    this.coreLight.color.copy(this.paletteA);
    this.coreLight.intensity = 2.8 + this.bassSwell * 2.5 + this.kickWave * 1.8;

    // Update 8 organelles
    for (let i = 0; i < ORGANELLE_COUNT; i++) {
      const org = this.organelles[i];
      org.pulse = Math.max(0, org.pulse - safeDt * 2.6);
      const a = org.baseOrbitAngle + elapsed * this.orbitSpeed * (i % 2 === 0 ? 1 : -0.75);
      const rad = org.orbitRadius + Math.sin(elapsed * 0.7 + i) * 0.45 + org.pulse * 0.25;
      const y = org.heightOffset + Math.sin(elapsed * 0.9 + i * 1.2) * 0.65;
      org.pos.set(Math.cos(a) * rad, y, Math.sin(a) * rad);
      org.group.position.copy(org.pos);
      org.group.scale.setScalar(1 + org.pulse * 0.45);
      org.coreMat.emissiveIntensity = 1.1 + org.pulse * 2.1;
      org.haloMesh.rotation.y = elapsed * (0.9 + i * 0.1);
      org.haloMesh.rotation.z = elapsed * 0.5;
    }

    // Update Weaver's Shuttle
    this.shuttleAngle += safeDt * (1.2 + this.orbitSpeed);
    const curY = this.shuttlePos.y + (this.shuttleTargetY - this.shuttlePos.y) * Math.min(1, safeDt * 6);
    const curR =
      Math.hypot(this.shuttlePos.x, this.shuttlePos.z) +
      (this.shuttleTargetR - Math.hypot(this.shuttlePos.x, this.shuttlePos.z)) * Math.min(1, safeDt * 5);
    this.shuttlePos.set(
      Math.cos(this.shuttleAngle) * curR,
      curY + Math.sin(elapsed * 2.4) * 0.22,
      Math.sin(this.shuttleAngle) * curR,
    );
    this.shuttleMesh.position.copy(this.shuttlePos);
    this.shuttleTrail.pop();
    this.shuttleTrail.unshift(this.shuttlePos.clone());
    const shuttleAttr = this.shuttleLine.geometry.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < SHUTTLE_TRAIL_LEN; i++) {
      const pt = this.shuttleTrail[i];
      shuttleAttr.setXYZ(i, pt.x, pt.y, pt.z);
    }
    shuttleAttr.needsUpdate = true;

    // Update filaments, synapses, dewdrops, fruiting buds, and spore cloud
    this.updateGeometryBuffers(safeDt, elapsed);
    this.updateSpores(safeDt, elapsed);

    // Orbit camera gently around network
    const camAngle = elapsed * (this.orbitSpeed * 0.55);
    const camDist = 13.8 + Math.sin(elapsed * 0.25) * 1.4;
    this.camera.position.set(
      Math.sin(camAngle) * camDist,
      2.6 + this.cameraElevOffset + Math.sin(elapsed * 0.35) * 1.1,
      Math.cos(camAngle) * camDist,
    );
    this.camera.lookAt(0, 0, 0);
  }

  private updateGeometryBuffers(dt: number, elapsed = 0): void {
    // 1. Filaments -> dynamic LineSegments buffers
    for (let i = 0; i < FILAMENT_POOL; i++) {
      const f = this.filaments[i];
      const baseVert = i * SEGMENTS_PER_FILAMENT * 2;
      if (!f.active) {
        for (let s = 0; s < SEGMENTS_PER_FILAMENT * 2; s++) {
          const v = (baseVert + s) * 3;
          this.filamentPositions[v] = 0;
          this.filamentPositions[v + 1] = 0;
          this.filamentPositions[v + 2] = 0;
          this.filamentColors[v] = 0;
          this.filamentColors[v + 1] = 0;
          this.filamentColors[v + 2] = 0;
        }
        continue;
      }

      f.age += dt;
      f.growth = Math.min(1, f.growth + dt * 2.8);
      if (f.age >= f.maxAge) {
        f.active = false;
        continue;
      }

      this.syncFilamentEndpoints(f, elapsed);
      const ageRatio = f.age / f.maxAge;
      const fade = ageRatio > 0.7 ? Math.max(0, (1 - ageRatio) / 0.3) : 1;

      for (let s = 0; s < SEGMENTS_PER_FILAMENT; s++) {
        const u0 = (s / SEGMENTS_PER_FILAMENT) * f.growth;
        const u1 = ((s + 1) / SEGMENTS_PER_FILAMENT) * f.growth;
        this.evalFilamentPoint(f, u0, this.tempVecA);
        this.evalFilamentPoint(f, u1, this.tempVecB);

        const idx0 = (baseVert + s * 2) * 3;
        const idx1 = (baseVert + s * 2 + 1) * 3;

        this.filamentPositions[idx0] = this.tempVecA.x;
        this.filamentPositions[idx0 + 1] = this.tempVecA.y;
        this.filamentPositions[idx0 + 2] = this.tempVecA.z;

        this.filamentPositions[idx1] = this.tempVecB.x;
        this.filamentPositions[idx1 + 1] = this.tempVecB.y;
        this.filamentPositions[idx1 + 2] = this.tempVecB.z;

        this.tempColor.copy(f.colorA).lerp(f.colorB, u0);
        this.filamentColors[idx0] = this.tempColor.r * fade;
        this.filamentColors[idx0 + 1] = this.tempColor.g * fade;
        this.filamentColors[idx0 + 2] = this.tempColor.b * fade;

        this.tempColor.copy(f.colorA).lerp(f.colorB, u1);
        this.filamentColors[idx1] = this.tempColor.r * fade;
        this.filamentColors[idx1 + 1] = this.tempColor.g * fade;
        this.filamentColors[idx1 + 2] = this.tempColor.b * fade;
      }
    }
    (this.filamentLineGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.filamentLineGeo.attributes.color as THREE.BufferAttribute).needsUpdate = true;

    // 2. Synaptic action-potential light beads along active filaments
    for (let i = 0; i < SYNAPSE_POOL; i++) {
      const s = this.synapses[i];
      if (!s.active) {
        this.dummy.position.set(0, -100, 0);
        this.dummy.scale.setScalar(0.001);
        this.dummy.updateMatrix();
        this.synapseMesh.setMatrixAt(i, this.dummy.matrix);
        continue;
      }
      const f = this.filaments[s.filamentIdx];
      if (!f || !f.active) {
        s.active = false;
        this.dummy.position.set(0, -100, 0);
        this.dummy.scale.setScalar(0.001);
        this.dummy.updateMatrix();
        this.synapseMesh.setMatrixAt(i, this.dummy.matrix);
        continue;
      }

      s.t += s.speed * dt;
      if (s.t >= 1) {
        s.active = false;
        const targetOrg = this.organelles[f.toIdx];
        targetOrg.pulse = Math.min(1.6, targetOrg.pulse + 0.35);
        this.dummy.position.set(0, -100, 0);
        this.dummy.scale.setScalar(0.001);
      } else {
        const u = Math.min(f.growth, s.t * f.growth);
        this.evalFilamentPoint(f, u, this.tempVecA);
        const pulseScale = s.size * (0.85 + Math.sin(s.t * Math.PI) * 0.65);
        this.dummy.position.copy(this.tempVecA);
        this.dummy.scale.setScalar(pulseScale);
      }
      this.dummy.updateMatrix();
      this.synapseMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.synapseMesh.instanceMatrix.needsUpdate = true;

    // 3. Dewdrop pearls
    for (let i = 0; i < DEWDROP_POOL; i++) {
      const d = this.dewdrops[i];
      if (!d.active) continue;
      const f = this.filaments[d.filamentIdx];
      d.life += dt;
      if (!f || !f.active || d.life >= d.maxLife) {
        d.active = false;
        this.dummy.position.set(0, -100, 0);
        this.dummy.scale.setScalar(0.001);
      } else {
        this.evalFilamentPoint(f, Math.min(f.growth, d.u), this.tempVecA);
        const env = Math.sin((d.life / d.maxLife) * Math.PI);
        this.dummy.position.copy(this.tempVecA);
        this.dummy.scale.setScalar(Math.max(0.01, d.scale * env));
      }
      this.dummy.updateMatrix();
      this.dewdropMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.dewdropMesh.instanceMatrix.needsUpdate = true;

    // 4. Crystalline fruiting-body buds
    for (let i = 0; i < BUD_POOL; i++) {
      const b = this.buds[i];
      if (!b.active) continue;
      b.life += dt;
      if (b.life >= b.maxLife) {
        b.active = false;
        this.dummy.position.set(0, -100, 0);
        this.dummy.scale.setScalar(0.001);
      } else {
        const t = b.life / b.maxLife;
        const env = t < 0.2 ? t / 0.2 : Math.max(0, (1 - t) / 0.8);
        this.dummy.position.copy(b.pos);
        this.dummy.position.y += Math.sin(elapsed * 2 + i) * 0.15;
        this.dummy.rotation.set(elapsed * 1.4 + i, elapsed * 1.9, i);
        this.dummy.scale.setScalar(Math.max(0.01, b.targetScale * env));
      }
      this.dummy.updateMatrix();
      this.budMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.budMesh.instanceMatrix.needsUpdate = true;
  }

  private updateSpores(dt: number, elapsed: number): void {
    const drag = Math.exp(-2.2 * dt);
    for (let i = 0; i < SPORE_CLOUD_COUNT; i++) {
      const idx = i * 3;
      const phase = this.sporePhases[i];
      let x = this.sporePositions[idx];
      let y = this.sporePositions[idx + 1];
      let z = this.sporePositions[idx + 2];

      // Gentle curl drift around the membrane
      const curlX = Math.sin(y * 0.7 + elapsed * 0.6 + phase) * 0.45;
      const curlY = Math.cos(x * 0.6 - elapsed * 0.5 + phase) * 0.35;
      const curlZ = Math.sin(x * 0.5 + z * 0.5 + elapsed * 0.7) * 0.45;

      this.sporeVelocities[idx] = this.sporeVelocities[idx] * drag + curlX * dt;
      this.sporeVelocities[idx + 1] = this.sporeVelocities[idx + 1] * drag + curlY * dt;
      this.sporeVelocities[idx + 2] = this.sporeVelocities[idx + 2] * drag + curlZ * dt;

      x += this.sporeVelocities[idx] * dt;
      y += this.sporeVelocities[idx + 1] * dt;
      z += this.sporeVelocities[idx + 2] * dt;

      // Soft radial containment between r = 2.4 and r = 10.5
      const r = Math.hypot(x, z);
      if (r > 10.5 || r < 2.4) {
        const targetR = r > 10.5 ? 9.5 : 2.8;
        const s = targetR / Math.max(0.1, r);
        x += (x * s - x) * Math.min(1, dt * 2.5);
        z += (z * s - z) * Math.min(1, dt * 2.5);
      }
      if (Math.abs(y) > 5.2) {
        y *= 0.96;
      }

      this.sporePositions[idx] = x;
      this.sporePositions[idx + 1] = y;
      this.sporePositions[idx + 2] = z;
    }
    (this.sporeGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  }

  dispose(): void {
    for (const d of this.disposables) {
      d.dispose();
    }
    this.synapseMesh.dispose();
    this.dewdropMesh.dispose();
    this.budMesh.dispose();
  }
}
