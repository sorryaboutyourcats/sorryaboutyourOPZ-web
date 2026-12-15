import * as THREE from 'three';
import type { MidiCCEvent, MidiNoteEvent, TapeSnapshot } from '../midi/types';
import type { VisualizerScene, XrSessionMode } from './VisualizerScene';

const RING_COUNT = 28;
const PETAL_COUNT = 24;
const MOTE_COUNT = 460;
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
  varying vec2 vUv;
  varying float vLocalZ;

  void main() {
    vUv = uv;
    // Cylinder was rotated along Z so local Z spans roughly [-length/2, +length/2]
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vLocalZ = position.z;
    gl_Position = projectionMatrix * mvPos;
  }
`;

const TUNNEL_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  varying float vLocalZ;

  uniform float uFlow;
  uniform float uTwist;
  uniform float uSymmetry;
  uniform float uBassPulse;
  uniform float uKickWave;
  uniform float uWarp;
  uniform float uArFade;
  uniform vec3 uColorA;
  uniform vec3 uColorB;
  uniform vec3 uColorC;

  void main() {
    float angle = vUv.x * 6.28318530718;
    // vUv.y = 0 at far -Z end after rotateX(PI/2), 1 at near +Z end (depends on orientation; handled symmetrically)
    float depthT = clamp(0.5 - vLocalZ / 96.0, 0.0, 1.0);

    float spiral = angle * uSymmetry + depthT * (14.0 + uTwist * 8.0) - uFlow * 1.4;
    float counter = angle * (uSymmetry * 0.5) - depthT * 10.0 - uFlow * 2.1;

    float band1 = 0.5 + 0.5 * sin(spiral + sin(counter) * (1.1 + uWarp * 1.4));
    float band2 = 0.5 + 0.5 * cos(counter * 1.6 - uFlow * 1.8 + depthT * 18.0);
    float sacredLattice = pow(max(0.0, sin(angle * uSymmetry) * sin(depthT * 36.0 - uFlow * 4.5)), 2.0);

    // Traveling shockwave from portal or viewer
    float pulseWave = exp(-pow(fract(depthT * 2.4 - uFlow * 0.65) - 0.5, 2.0) * 32.0) * uKickWave;

    vec3 col = mix(uColorA, uColorB, band1);
    col = mix(col, uColorC, pow(band2, 1.6) * 0.72);
    col += uColorC * sacredLattice * (0.45 + uBassPulse * 0.7);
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

export class BardoCrossingScene implements VisualizerScene {
  readonly id = 'bardocrossing' as const;
  readonly keyBinding = '7';
  readonly name = 'Bardo Crossing';
  readonly description =
    'Psychedelic 360° afterlife crossing light tunnel & fractal iris portal (VR/AR ready)';
  readonly supportsNativeXr = true;

  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;

  private readonly tunnelRoot = new THREE.Group();
  private readonly disposables: Array<{ dispose(): void }> = [];

  private readonly tunnelMat: THREE.ShaderMaterial;
  private readonly tunnelMesh: THREE.Mesh;

  // Blinding far crossing singularity + lotus iris
  private readonly portalCoreMat: THREE.MeshBasicMaterial;
  private readonly portalHaloMat: THREE.MeshBasicMaterial;
  private readonly petalMesh: THREE.InstancedMesh;
  private readonly petalDummy = new THREE.Object3D();

  // Instanced sacred mandala rib rings traveling along Z
  private readonly ringMesh: THREE.InstancedMesh;
  private readonly ringDummy = new THREE.Object3D();
  private readonly ringZ = new Float32Array(RING_COUNT);
  private readonly ringPhase = new Float32Array(RING_COUNT);
  private readonly ringColorTemp = new THREE.Color();

  // 3 Helical memory ribbons
  private readonly helixLines: THREE.Line[] = [];
  private readonly helixBaseMat: THREE.LineBasicMaterial[] = [];
  private readonly helixPointsPerLine = 96;

  // 460 Soul motes rushing toward / out of the portal
  private readonly moteMesh: THREE.InstancedMesh;
  private readonly moteDummy = new THREE.Object3D();
  private readonly moteAngle = new Float32Array(MOTE_COUNT);
  private readonly moteRad = new Float32Array(MOTE_COUNT);
  private readonly moteZ = new Float32Array(MOTE_COUNT);
  private readonly moteFlash = new Float32Array(MOTE_COUNT);
  private readonly moteBaseColor = new THREE.Color(0x93c5fd);
  private readonly moteFlashColor = new THREE.Color(0xffffff);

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
  private sampleWarp = 0;
  private bassBreath = 0;
  private leadAmp = 0.35;
  private leadHue = 0.85;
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

    // 1. Shader-driven 360° psychedelic crossing tunnel
    const tunnelGeo = new THREE.CylinderGeometry(
      TUNNEL_RADIUS,
      TUNNEL_RADIUS,
      TUNNEL_LENGTH,
      64,
      24,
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

    // 2. Blinding White-Gold Crossing Portal & Lotus Iris at PORTAL_Z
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

    // 3. 28 Sacred Mandala Rib Rings rushing along Z
    const ringGeo = new THREE.TorusGeometry(TUNNEL_RADIUS * 0.9, 0.08, 8, 8);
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

    // 4. 3 Helical Memory Ribbons
    for (let h = 0; h < 3; h++) {
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i < this.helixPointsPerLine; i++) {
        pts.push(new THREE.Vector3(0, 0, -i * 0.6));
      }
      const hGeo = new THREE.BufferGeometry().setFromPoints(pts);
      const hMat = new THREE.LineBasicMaterial({
        color: h === 0 ? pal.colorA : h === 1 ? pal.colorB : pal.colorC,
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
      });
      const line = new THREE.Line(hGeo, hMat);
      this.helixLines.push(line);
      this.helixBaseMat.push(hMat);
      this.tunnelRoot.add(line);
      this.disposables.push(hGeo, hMat);
    }

    // 5. 460 Luminous Soul Motes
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

  setXrMode(mode: XrSessionMode): void {
    this.xrMode = mode;
    const pal = BARDO_PALETTES[this.paletteIdx];
    if (mode === 'ar') {
      // AR passthrough: turn tunnel into a floating swirling dimensional portal hovering in the user's room!
      this.scene.background = null;
      this.scene.fog = null;
      this.tunnelMat.transparent = true;
      this.tunnelMat.depthWrite = false;
      this.tunnelMat.needsUpdate = true;
      this.tunnelMat.uniforms.uArFade.value = 1.0;
      this.tunnelRoot.scale.set(0.32, 0.32, 0.36);
      this.tunnelRoot.position.set(0, 1.45, -2.2);
    } else if (mode === 'vr') {
      // VR 360° surround crossing tunnel around standing eye height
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
        // Perc: crystalline glint across random soul motes
        this.percGlint = Math.min(1.5, this.percGlint + 1.1 * vel);
        for (let k = 0; k < 24; k++) {
          const idx = (event.note * 19 + k * 23) % MOTE_COUNT;
          this.moteFlash[idx] = 1.0;
        }
        break;
      }
      case 4: {
        // Sample: chromatic warp surge inside the tunnel shader
        this.sampleWarp = Math.min(1.6, this.sampleWarp + 1.25 * vel);
        break;
      }
      case 5: {
        // Bass: deep cosmic breathing inside tunnel & halo
        this.bassBreath = Math.min(1.5, this.bassBreath + 1.05 * vel);
        break;
      }
      case 6: {
        // Lead: surge helical memory ribbons & hue
        this.leadAmp = Math.min(1.8, 0.35 + vel * 1.15);
        this.leadHue = (event.note % 24) / 24;
        break;
      }
      case 7: {
        // Arp: cascade shimmer along orbital soul motes
        for (let k = 0; k < 16; k++) {
          const idx = (event.note * 13 + k * 31) % MOTE_COUNT;
          this.moteFlash[idx] = Math.max(this.moteFlash[idx], 0.9 * vel);
        }
        break;
      }
      case 8: {
        // Chord: shift astral palette across Bardo stages
        this.paletteIdx = (event.note % BARDO_PALETTES.length);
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
      this.symmetryCount = 4 + Math.round(event.value * 12);
    } else if (event.cc === 4) {
      this.paletteIdx = Math.min(
        BARDO_PALETTES.length - 1,
        Math.floor(event.value * BARDO_PALETTES.length),
      );
    }
  }

  update(dt: number, elapsed: number): void {
    const safeDt = Math.min(0.05, Math.max(0, dt));
    const dir = Math.abs(this.tapeSpeed) < 0.02 ? 0 : Math.sign(this.tapeSpeed);
    const pal = BARDO_PALETTES[this.paletteIdx];

    this.kickWave = Math.max(0, this.kickWave - safeDt * 2.4);
    this.snareSpin *= Math.exp(-3.8 * safeDt);
    this.percGlint = Math.max(0, this.percGlint - safeDt * 3.4);
    this.sampleWarp = Math.max(0, this.sampleWarp - safeDt * 2.1);
    this.bassBreath = Math.max(0, this.bassBreath - safeDt * 2.2);
    this.leadAmp += (0.32 - this.leadAmp) * Math.min(1, safeDt * 2.5);

    this.flowTime += safeDt * (this.travelSpeed * 0.28 + this.sampleWarp * 0.9) * dir;

    // Smoothly interpolate tunnel shader uniforms & colors
    const u = this.tunnelMat.uniforms;
    u.uFlow.value = this.flowTime;
    u.uTwist.value = this.twistSpeed + this.tapeResonance * 1.1;
    u.uSymmetry.value = this.symmetryCount;
    u.uBassPulse.value = this.bassBreath + (1 - this.tapeFilter) * 0.35;
    u.uKickWave.value = this.kickWave;
    u.uWarp.value = this.sampleWarp + Math.abs(this.tapeSpeed - 1.0) * 0.5 + this.tapeResonance * 0.5;
    (u.uColorA.value as THREE.Color).lerp(new THREE.Color(pal.colorA), Math.min(1, safeDt * 4 + 0.05));
    (u.uColorB.value as THREE.Color).lerp(new THREE.Color(pal.colorB), Math.min(1, safeDt * 4 + 0.05));
    (u.uColorC.value as THREE.Color).lerp(new THREE.Color(pal.colorC), Math.min(1, safeDt * 4 + 0.05));

    // Portal singularity pulse & iris lotus corona
    const irisScale = 1 + this.bassBreath * 0.24 + this.kickWave * 0.16;
    this.portalCoreMat.color.set(pal.portalHex);
    this.portalHaloMat.color.set(pal.colorC);
    this.portalHaloMat.opacity = 0.42 + this.bassBreath * 0.32 + this.percGlint * 0.2;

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

    // Sacred Mandala Rib Rings flowing out of / back into PORTAL_Z
    const zSpan = 62;
    const zTravel = safeDt * this.travelSpeed * dir;
    for (let i = 0; i < RING_COUNT; i++) {
      let z = this.ringZ[i] + zTravel;
      if (z > PORTAL_Z + zSpan) z -= zSpan;
      else if (z < PORTAL_Z) z += zSpan;
      this.ringZ[i] = z;

      const t = (z - PORTAL_Z) / zSpan;
      const pulse = (0.86 + this.kickWave * 0.18 + Math.sin(elapsed * 2.2 + i * 0.5) * 0.05) * (0.55 + t * 0.45);
      this.ringDummy.position.set(0, 0, z);
      this.ringDummy.rotation.set(0, 0, this.ringPhase[i] + elapsed * 0.32 * (i % 2 === 0 ? 1 : -1) * dir + this.snareSpin * 0.2);
      this.ringDummy.scale.setScalar(pulse);
      this.ringDummy.updateMatrix();
      this.ringMesh.setMatrixAt(i, this.ringDummy.matrix);

      this.ringColorTemp.lerpColors(u.uColorA.value as THREE.Color, u.uColorC.value as THREE.Color, (i / RING_COUNT + Math.sin(elapsed) * 0.25 + 1) % 1);
      this.ringMesh.setColorAt(i, this.ringColorTemp);
    }
    this.ringMesh.instanceMatrix.needsUpdate = true;
    if (this.ringMesh.instanceColor) this.ringMesh.instanceColor.needsUpdate = true;

    // 3 Helical Memory Ribbons twisting toward infinity
    for (let h = 0; h < this.helixLines.length; h++) {
      const line = this.helixLines[h];
      const posAttr = line.geometry.getAttribute('position') as THREE.BufferAttribute;
      const offsetAngle = (h * Math.PI * 2) / 3;
      this.helixBaseMat[h].color.setHSL((this.leadHue + h * 0.18) % 1, 0.9, 0.65);

      for (let i = 0; i < this.helixPointsPerLine; i++) {
        const frac = i / (this.helixPointsPerLine - 1);
        const z = 14 - frac * 58;
        const r = TUNNEL_RADIUS * 0.68 * (1 - frac * 0.45) + Math.sin(frac * 12 - this.flowTime * 2) * this.leadAmp;
        const theta = offsetAngle + frac * 11.5 - this.flowTime * 0.9;
        posAttr.setXYZ(i, Math.cos(theta) * r, Math.sin(theta) * r, z);
      }
      posAttr.needsUpdate = true;
    }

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
    this.moteMesh.dispose();
  }
}
