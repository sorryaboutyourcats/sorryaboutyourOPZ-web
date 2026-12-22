import * as THREE from 'three';
import type { VideoOverlayLayer } from '../fx/PostProcessPipeline';
import type { MidiNoteEvent, TapeSnapshot } from '../midi/types';
import type { VideoCubeSide } from '../video/VideoTriggerEngine';
import type { VisualizerScene, XrSessionMode } from './VisualizerScene';

const FACE_ORDER: readonly VideoCubeSide[] = [
  'right',  // +X
  'left',   // -X
  'top',    // +Y
  'bottom', // -Y
  'front',  // +Z
  'back',   // -Z
];

const DRAG_RAD_PER_PX = 0.0062;
const MIN_THROW_DIST_PX = 4;
const MIN_THROW_SPEED = 0.06;
const MAX_THROW_SPEED = 18.0;
const DEFAULT_SPIN_SPEED = 0.55;
const MAX_BASE_W = 960;
const MAX_BASE_H = 540;

interface DragSample {
  dx: number;
  dy: number;
  dt: number;
  t: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function createPlaceholderTexture(): THREE.DataTexture {
  const data = new Uint8Array([0, 0, 0, 255]);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createFaceMaterial(placeholderTex: THREE.DataTexture): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      tBase: { value: placeholderTex },
      uHasBase: { value: 0.0 },
      uBaseAspect: { value: 16 / 9 },
      tVideo0: { value: placeholderTex },
      uHasVideo0: { value: 0.0 },
      uVideo0Aspect: { value: 16 / 9 },
      uVideo0Fit: { value: 0 },
      uVideo0Blend: { value: 0 },
      uVideo0Opacity: { value: 1.0 },
      tVideo1: { value: placeholderTex },
      uHasVideo1: { value: 0.0 },
      uVideo1Aspect: { value: 16 / 9 },
      uVideo1Fit: { value: 0 },
      uVideo1Blend: { value: 0 },
      uVideo1Opacity: { value: 1.0 },
      uBeatPulse: { value: 0.0 },
      uEdgeColor: { value: new THREE.Color(0x2dd4bf) },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vNormalView;
      void main() {
        vUv = uv;
        vNormalView = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D tBase;
      uniform float uHasBase;
      uniform float uBaseAspect;

      uniform sampler2D tVideo0;
      uniform float uHasVideo0;
      uniform float uVideo0Aspect;
      uniform int uVideo0Fit;
      uniform int uVideo0Blend;
      uniform float uVideo0Opacity;

      uniform sampler2D tVideo1;
      uniform float uHasVideo1;
      uniform float uVideo1Aspect;
      uniform int uVideo1Fit;
      uniform int uVideo1Blend;
      uniform float uVideo1Opacity;

      uniform float uBeatPulse;
      uniform vec3 uEdgeColor;

      varying vec2 vUv;
      varying vec3 vNormalView;

      float blendOverlayCh(float b, float s) {
        return b < 0.5 ? (2.0 * b * s) : (1.0 - 2.0 * (1.0 - b) * (1.0 - s));
      }

      vec3 applyBlend(vec3 base, vec3 src, int mode) {
        if (mode == 1) return 1.0 - (1.0 - base) * (1.0 - src);
        if (mode == 2) return max(base, src);
        if (mode == 3) {
          return vec3(
            blendOverlayCh(base.r, src.r),
            blendOverlayCh(base.g, src.g),
            blendOverlayCh(base.b, src.b)
          );
        }
        if (mode == 4) return abs(base - src);
        if (mode == 5) return base * src;
        return src;
      }

      vec2 fitUv(vec2 uv, float mediaAspect, int fitMode, out float inside) {
        // Cube faces are 1:1 square
        vec2 outUv = uv;
        inside = 1.0;
        if (fitMode == 0) {
          // cover
          if (1.0 > mediaAspect) {
            outUv.y = (outUv.y - 0.5) * mediaAspect + 0.5;
          } else {
            outUv.x = (outUv.x - 0.5) / max(0.001, mediaAspect) + 0.5;
          }
        } else if (fitMode == 1) {
          // contain
          if (1.0 > mediaAspect) {
            outUv.x = (outUv.x - 0.5) / max(0.001, mediaAspect) + 0.5;
          } else {
            outUv.y = (outUv.y - 0.5) * mediaAspect + 0.5;
          }
          inside =
            step(0.0, outUv.x) * step(outUv.x, 1.0) *
            step(0.0, outUv.y) * step(outUv.y, 1.0);
        }
        return clamp(outUv, 0.0, 1.0);
      }

      vec3 compositeVideo(
        vec3 base,
        sampler2D tex,
        float hasTex,
        float mediaAspect,
        int fitMode,
        int blendMode,
        float opacity
      ) {
        if (hasTex < 0.5) return base;
        float inside = 1.0;
        vec2 uv = fitUv(vUv, mediaAspect, fitMode, inside);
        vec3 src = texture2D(tex, uv).rgb;
        vec3 blended = applyBlend(base, src, blendMode);
        return mix(base, blended, clamp(opacity, 0.0, 1.0) * inside);
      }

      void main() {
        vec3 col;
        if (uHasBase > 0.5) {
          float baseInside = 1.0;
          vec2 bUv = fitUv(vUv, uBaseAspect, 0, baseInside);
          vec3 rawBase = texture2D(tBase, bUv).rgb;
          // Three.js r187 WebGLRenderTarget uses linear workingColorSpace; convert to sRGB to match raw video textures.
          col = pow(max(rawBase, vec3(0.0)), vec3(1.0 / 2.2));
        } else {
          float grad = 0.05 + 0.08 * vUv.y;
          col = vec3(grad * 0.85, grad * 0.95, grad * 1.25);
        }

        col = compositeVideo(col, tVideo0, uHasVideo0, uVideo0Aspect, uVideo0Fit, uVideo0Blend, uVideo0Opacity);
        col = compositeVideo(col, tVideo1, uHasVideo1, uVideo1Aspect, uVideo1Fit, uVideo1Blend, uVideo1Opacity);

        // Gentle directional 3D shading so cube orientation reads clearly without darkening videos
        vec3 lightDir = normalize(vec3(0.35, 0.55, 0.85));
        float shade = mix(0.86, 1.04, clamp(dot(normalize(vNormalView), lightDir) * 0.5 + 0.5, 0.0, 1.0));
        col *= shade;

        // Subtle glowing border along face edges
        float edgeDist = min(min(vUv.x, 1.0 - vUv.x), min(vUv.y, 1.0 - vUv.y));
        float edgeGlow = smoothstep(0.022, 0.0, edgeDist);
        col = mix(col, uEdgeColor * (1.05 + uBeatPulse * 0.45), edgeGlow * (0.42 + uBeatPulse * 0.3));

        gl_FragColor = vec4(col, 1.0);
      }
    `,
    toneMapped: false,
  });
}

function createBackdropMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uPulse: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform float uTime;
      uniform float uPulse;
      varying vec2 vUv;

      void main() {
        vec2 p = vUv - 0.5;
        float d = length(p * vec2(1.4, 1.0));
        float vignette = smoothstep(0.95, 0.08, d);
        vec3 base = vec3(0.018, 0.02, 0.032);
        vec3 auraA = vec3(0.05, 0.24, 0.24);
        vec3 auraB = vec3(0.24, 0.08, 0.07);
        vec3 glow = mix(auraA, auraB, 0.5 + 0.5 * sin(uTime * 0.35 + p.x * 1.4));
        vec3 col = base + glow * vignette * (0.28 + uPulse * 0.25);

        float gridX = smoothstep(0.02, 0.0, abs(fract(vUv.x * 20.0) - 0.5));
        float gridY = smoothstep(0.02, 0.0, abs(fract(vUv.y * 12.0) - 0.5));
        col += vec3(0.18, 0.83, 0.75) * max(gridX, gridY) * vignette * (0.025 + uPulse * 0.03);

        gl_FragColor = vec4(col, 1.0);
      }
    `,
    depthWrite: false,
    toneMapped: false,
  });
}

export class CubeScene implements VisualizerScene {
  readonly id = 'cube' as const;
  readonly keyBinding = '9';
  readonly name = 'Spinning Cube';
  readonly description = '3D video cube — assign clips to any face and drag to spin forever at any speed & angle';
  readonly supportsNativeXr = true;

  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly baseTarget: THREE.WebGLRenderTarget;

  private readonly blankTex: THREE.DataTexture;
  private readonly cubeGroup = new THREE.Group();
  private readonly cubeMesh: THREE.Mesh<THREE.BoxGeometry, THREE.ShaderMaterial[]>;
  private readonly faceMaterials: THREE.ShaderMaterial[];
  private readonly edgesMesh: THREE.LineSegments<THREE.EdgesGeometry, THREE.LineBasicMaterial>;
  private readonly edgeMat: THREE.LineBasicMaterial;
  private readonly backdropMesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly backdropMat: THREE.ShaderMaterial;

  private readonly spinAxis = new THREE.Vector3(0.32, 0.92, 0.22).normalize();
  private readonly dragAxis = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly dragSamples: DragSample[] = [];

  private canvas: HTMLCanvasElement | null = null;
  private active = false;
  private dragging = false;
  private activePointerId: number | null = null;
  private lastX = 0;
  private lastY = 0;
  private lastMoveMs = 0;
  private totalDragDist = 0;

  private spinSpeed = DEFAULT_SPIN_SPEED;
  private beatPulse = 0;
  private tapeSpeed = 1.0;

  private readonly handlePointerDown = (e: PointerEvent): void => {
    if (!this.active || e.button !== 0 || !this.canvas) return;
    this.dragging = true;
    this.activePointerId = e.pointerId;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    this.lastMoveMs = performance.now();
    this.totalDragDist = 0;
    this.dragSamples.length = 0;
    this.canvas.dataset.cubeDragging = '1';
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer events without active capture
    }
  };

  private readonly handlePointerMove = (e: PointerEvent): void => {
    if (!this.dragging || e.pointerId !== this.activePointerId) return;
    const now = performance.now();
    const dx = e.clientX - this.lastX;
    const dy = e.clientY - this.lastY;
    const dt = Math.max(0.004, (now - this.lastMoveMs) / 1000);
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    this.lastMoveMs = now;

    const dist = Math.hypot(dx, dy);
    if (dist > 0.0001) {
      this.totalDragDist += dist;
      this.dragAxis.set(dy, dx, 0).normalize();
      this.tmpQuat.setFromAxisAngle(this.dragAxis, dist * DRAG_RAD_PER_PX);
      this.cubeGroup.quaternion.premultiply(this.tmpQuat).normalize();
      this.dragSamples.push({ dx, dy, dt, t: now });
      this.syncCanvasMetrics();
    }

    const cutoff = now - 110;
    while (this.dragSamples.length > 0 && this.dragSamples[0].t < cutoff) {
      this.dragSamples.shift();
    }
  };

  private readonly handlePointerEnd = (e: PointerEvent): void => {
    if (!this.dragging || e.pointerId !== this.activePointerId) return;
    if (this.canvas) {
      try {
        this.canvas.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore if capture was already released
      }
      this.canvas.dataset.cubeDragging = '0';
    }
    this.dragging = false;
    this.activePointerId = null;

    const now = performance.now();
    const cutoff = now - 120;
    while (this.dragSamples.length > 0 && this.dragSamples[0].t < cutoff) {
      this.dragSamples.shift();
    }

    if (this.totalDragDist >= MIN_THROW_DIST_PX) {
      let sumDx = 0;
      let sumDy = 0;
      let sumDt = 0;
      for (const s of this.dragSamples) {
        sumDx += s.dx;
        sumDy += s.dy;
        sumDt += s.dt;
      }
      const spanSec =
        this.dragSamples.length >= 2
          ? Math.max(0.016, (this.dragSamples[this.dragSamples.length - 1].t - this.dragSamples[0].t) / 1000)
          : Math.max(0.016, sumDt);
      const vx = sumDx / spanSec;
      const vy = sumDy / spanSec;
      const throwSpeed = Math.hypot(vx, vy) * DRAG_RAD_PER_PX;
      if (throwSpeed >= MIN_THROW_SPEED) {
        this.spinAxis.set(vy, vx, 0).normalize();
        this.spinSpeed = clamp(throwSpeed, 0.08, MAX_THROW_SPEED);
      } else {
        // Dragged and held still before releasing -> park/stop cube cleanly
        this.spinSpeed = 0;
      }
    }

    this.dragSamples.length = 0;
    this.syncCanvasMetrics();
  };

  constructor() {
    this.scene.background = new THREE.Color(0x05060b);
    this.camera = new THREE.PerspectiveCamera(44, 16 / 9, 0.1, 100);
    this.camera.position.set(0, 0, 5.2);

    this.baseTarget = new THREE.WebGLRenderTarget(MAX_BASE_W, MAX_BASE_H, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      depthBuffer: true,
      stencilBuffer: false,
    });

    this.blankTex = createPlaceholderTexture();

    this.backdropMat = createBackdropMaterial();
    this.backdropMesh = new THREE.Mesh(new THREE.PlaneGeometry(36, 20), this.backdropMat);
    this.backdropMesh.position.set(0, 0, -12);
    this.scene.add(this.backdropMesh);

    const boxGeo = new THREE.BoxGeometry(2.35, 2.35, 2.35);
    this.faceMaterials = FACE_ORDER.map(() => createFaceMaterial(this.blankTex));
    this.cubeMesh = new THREE.Mesh(boxGeo, this.faceMaterials);

    this.edgeMat = new THREE.LineBasicMaterial({
      color: 0x2dd4bf,
      transparent: true,
      opacity: 0.55,
      toneMapped: false,
    });
    this.edgesMesh = new THREE.LineSegments(new THREE.EdgesGeometry(boxGeo), this.edgeMat);
    this.edgesMesh.scale.setScalar(1.004);

    this.cubeGroup.add(this.cubeMesh);
    this.cubeGroup.add(this.edgesMesh);
    this.scene.add(this.cubeGroup);

    this.applyShowcasePose();
  }

  private applyShowcasePose(): void {
    const euler = new THREE.Euler(0.28, -0.42, 0, 'XYZ');
    this.cubeGroup.quaternion.setFromEuler(euler);
  }

  private syncCanvasMetrics(): void {
    if (!this.canvas) return;
    this.canvas.dataset.cubeSpinSpeed = this.spinSpeed.toFixed(3);
    this.canvas.dataset.cubeSpinAxis = this.spinAxis
      .toArray()
      .map((v) => v.toFixed(3))
      .join(',');
    const q = this.cubeGroup.quaternion;
    this.canvas.dataset.cubeQuat = [q.x, q.y, q.z, q.w].map((v) => v.toFixed(3)).join(',');
  }

  attachCanvas(canvas: HTMLCanvasElement): void {
    if (this.canvas === canvas) return;
    this.detachCanvas();
    this.canvas = canvas;
    canvas.addEventListener('pointerdown', this.handlePointerDown);
    window.addEventListener('pointermove', this.handlePointerMove);
    window.addEventListener('pointerup', this.handlePointerEnd);
    window.addEventListener('pointercancel', this.handlePointerEnd);
    this.syncCanvasMetrics();
  }

  detachCanvas(): void {
    if (!this.canvas) return;
    this.canvas.removeEventListener('pointerdown', this.handlePointerDown);
    window.removeEventListener('pointermove', this.handlePointerMove);
    window.removeEventListener('pointerup', this.handlePointerEnd);
    window.removeEventListener('pointercancel', this.handlePointerEnd);
    this.canvas.dataset.cubeDragging = '0';
    this.dragging = false;
    this.activePointerId = null;
    this.canvas = null;
  }

  resizeBaseTarget(width: number, height: number): void {
    const safeW = Math.max(1, width);
    const safeH = Math.max(1, height);
    const scale = Math.min(1, MAX_BASE_W / safeW, MAX_BASE_H / safeH);
    const targetW = Math.max(320, Math.round(safeW * scale));
    const targetH = Math.max(180, Math.round(safeH * scale));
    if (this.baseTarget.width !== targetW || this.baseTarget.height !== targetH) {
      this.baseTarget.setSize(targetW, targetH);
    }
  }

  setBaseTexture(texture: THREE.Texture | null, aspect: number): void {
    const has = texture ? 1.0 : 0.0;
    const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9;
    const tex = texture ?? this.blankTex;
    for (const mat of this.faceMaterials) {
      mat.uniforms.tBase.value = tex;
      mat.uniforms.uHasBase.value = has;
      mat.uniforms.uBaseAspect.value = safeAspect;
    }
  }

  setFaceLayers(layers: VideoOverlayLayer[]): void {
    for (let i = 0; i < FACE_ORDER.length; i++) {
      const faceName = FACE_ORDER[i];
      const mat = this.faceMaterials[i];
      const matching = layers.filter(
        (layer) => !layer.cubeSide || layer.cubeSide === 'all' || layer.cubeSide === faceName,
      );
      const topTwo = matching.length > 2 ? matching.slice(matching.length - 2) : matching;

      const l0 = topTwo[0];
      if (l0) {
        mat.uniforms.tVideo0.value = l0.texture;
        mat.uniforms.uHasVideo0.value = 1.0;
        mat.uniforms.uVideo0Aspect.value = l0.mediaWidth / Math.max(1, l0.mediaHeight);
        mat.uniforms.uVideo0Fit.value = l0.fitMode;
        mat.uniforms.uVideo0Blend.value = l0.blendMode;
        mat.uniforms.uVideo0Opacity.value = l0.opacity;
      } else {
        mat.uniforms.tVideo0.value = this.blankTex;
        mat.uniforms.uHasVideo0.value = 0.0;
      }

      const l1 = topTwo[1];
      if (l1) {
        mat.uniforms.tVideo1.value = l1.texture;
        mat.uniforms.uHasVideo1.value = 1.0;
        mat.uniforms.uVideo1Aspect.value = l1.mediaWidth / Math.max(1, l1.mediaHeight);
        mat.uniforms.uVideo1Fit.value = l1.fitMode;
        mat.uniforms.uVideo1Blend.value = l1.blendMode;
        mat.uniforms.uVideo1Opacity.value = l1.opacity;
      } else {
        mat.uniforms.tVideo1.value = this.blankTex;
        mat.uniforms.uHasVideo1.value = 0.0;
      }
    }
  }

  stopSpin(): void {
    this.spinSpeed = 0;
    this.syncCanvasMetrics();
  }

  resetSpin(): void {
    this.applyShowcasePose();
    this.spinAxis.set(0.32, 0.92, 0.22).normalize();
    this.spinSpeed = DEFAULT_SPIN_SPEED;
    this.syncCanvasMetrics();
  }

  onEnter(): void {
    this.active = true;
    this.syncCanvasMetrics();
  }

  onExit(): void {
    this.active = false;
    this.dragging = false;
    this.activePointerId = null;
    if (this.canvas) {
      this.canvas.dataset.cubeDragging = '0';
    }
  }

  onResize(width: number, height: number): void {
    const safeW = Math.max(1, width);
    const safeH = Math.max(1, height);
    const aspect = safeW / safeH;
    this.camera.aspect = aspect;
    // Gently pull back on narrow viewports so the full spinning cube always fits cleanly
    this.camera.position.z = aspect < 1.15 ? 5.2 / Math.max(0.55, aspect * 0.87) : 5.2;
    this.camera.updateProjectionMatrix();
    this.backdropMesh.scale.set(Math.max(1, aspect / (16 / 9)), 1, 1);
    this.resizeBaseTarget(safeW, safeH);
  }

  onNote(event: MidiNoteEvent): void {
    if (event.type === 'noteon' && event.channel >= 1 && event.channel <= 8) {
      this.beatPulse = Math.max(this.beatPulse, 0.45 + event.velocity * 0.55);
    }
  }

  onTape(tape: TapeSnapshot): void {
    this.tapeSpeed = tape.speed;
  }

  setXrMode(mode: XrSessionMode): void {
    if (mode !== 'none') {
      this.cubeGroup.position.set(0, 1.45, -2.6);
      this.backdropMesh.visible = false;
    } else {
      this.cubeGroup.position.set(0, 0, 0);
      this.backdropMesh.visible = true;
    }
  }

  update(dt: number, elapsed: number): void {
    this.beatPulse = Math.max(0, this.beatPulse - dt * 3.8);
    this.backdropMat.uniforms.uTime.value = elapsed;
    this.backdropMat.uniforms.uPulse.value = this.beatPulse;
    this.edgeMat.opacity = 0.42 + this.beatPulse * 0.43;

    for (const mat of this.faceMaterials) {
      mat.uniforms.uBeatPulse.value = this.beatPulse;
    }

    if (!this.dragging && this.spinSpeed > 0.0001) {
      const angle = this.spinSpeed * dt * this.tapeSpeed;
      if (Math.abs(angle) > 0.000001) {
        this.tmpQuat.setFromAxisAngle(this.spinAxis, angle);
        this.cubeGroup.quaternion.premultiply(this.tmpQuat).normalize();
      }
    }

    if (this.active) {
      this.syncCanvasMetrics();
    }
  }

  dispose(): void {
    this.detachCanvas();
    this.baseTarget.dispose();
    this.blankTex.dispose();
    this.cubeMesh.geometry.dispose();
    for (const mat of this.faceMaterials) {
      mat.dispose();
    }
    this.edgesMesh.geometry.dispose();
    this.edgeMat.dispose();
    this.backdropMesh.geometry.dispose();
    this.backdropMat.dispose();
  }
}
