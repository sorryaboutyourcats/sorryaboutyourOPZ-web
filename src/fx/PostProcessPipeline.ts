import * as THREE from 'three';
import type { FxState } from './FxState';
import type { TapeSnapshot } from '../midi/types';
import type { VideoCubeSide } from '../video/VideoTriggerEngine';
import {
  createAnalogGlitchMaterial,
  createAsciiMaterial,
  createBinaryMaterial,
  createBloomDownsampleMaterial,
  createBloomFinalMaterial,
  createBloomPrefilterMaterial,
  createBloomUpsampleMaterial,
  createCopyMaterial,
  createDegradeMaterial,
  createDigitalGlitchMaterial,
  createGlitchEffectMaterial,
  createHalftoneMaterial,
  createMirrorMaterial,
  createMotionMaterial,
  createPhotomaticMaterial,
  createRampMaterial,
  createTapeMaterial,
  createTubeMaterial,
  createVideoOverlayMaterial,
  createVignetteMaterial,
} from './shaders';

export interface VideoOverlayLayer {
  texture: THREE.Texture;
  mediaWidth: number;
  mediaHeight: number;
  opacity: number;
  blendMode: number;
  fitMode: number;
  cubeSide?: VideoCubeSide;
}

const BLOOM_LEVELS = 5;

function createBayer2x2Texture(): THREE.DataTexture {
  const data = new Uint8Array([
    0, 0, 0, 255,
    128, 128, 128, 255,
    192, 192, 192, 255,
    64, 64, 64, 255,
  ]);
  const tex = new THREE.DataTexture(data, 2, 2, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.needsUpdate = true;
  return tex;
}

function createDigitalGlitchNoiseTexture(): THREE.DataTexture {
  const data = new Uint8Array(64 * 32 * 4);
  const tex = new THREE.DataTexture(data, 64, 32, THREE.RGBAFormat);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  updateDigitalGlitchNoise(tex, data);
  return tex;
}

function updateDigitalGlitchNoise(tex: THREE.DataTexture, data: Uint8Array): void {
  let r = Math.floor(Math.random() * 255);
  let g = Math.floor(Math.random() * 255);
  let b = Math.floor(Math.random() * 255);
  let a = Math.floor(Math.random() * 255);
  for (let i = 0; i < data.length; i += 4) {
    if (Math.random() > 0.89) {
      r = Math.floor(Math.random() * 255);
      g = Math.floor(Math.random() * 255);
      b = Math.floor(Math.random() * 255);
      a = Math.floor(Math.random() * 255);
    }
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = a;
  }
  tex.needsUpdate = true;
}

function makeRT(w: number, h: number, linearFilter = true): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(Math.max(1, w), Math.max(1, h), {
    minFilter: linearFilter ? THREE.LinearFilter : THREE.NearestFilter,
    magFilter: linearFilter ? THREE.LinearFilter : THREE.NearestFilter,
    format: THREE.RGBAFormat,
    depthBuffer: true,
    stencilBuffer: false,
  });
}

export class PostProcessPipeline {
  private renderer: THREE.WebGLRenderer;
  private width = 1280;
  private height = 720;

  private quadScene = new THREE.Scene();
  private quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private quadMesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;

  private rtA: THREE.WebGLRenderTarget;
  private rtB: THREE.WebGLRenderTarget;

  // Bloom mip chain
  private bloomPrefilterRT: THREE.WebGLRenderTarget;
  private bloomDownRTs: THREE.WebGLRenderTarget[] = [];
  private bloomUpRTs: THREE.WebGLRenderTarget[] = [];

  // Digital glitch resources
  private digitalNoiseTex: THREE.DataTexture;
  private trashRT1: THREE.WebGLRenderTarget;
  private trashRT2: THREE.WebGLRenderTarget;
  private trashSeeded = false;

  // Motion frame blending ring buffer (4 history frames)
  private motionRTs: THREE.WebGLRenderTarget[] = [];
  private motionSeeded = false;

  // Bayer & Glitch displacement assets
  private bayerTex: THREE.DataTexture;
  private glitchDispTex: THREE.Texture;

  // Stateful timing for shaders
  private frameCount = 0;
  private verticalJumpTime = 0;
  private glitchFlicker = 0;
  private glitchFlickerTarget = 0.5;
  private glitchUp = 0;
  private glitchUpTarget = 0.05;
  private glitchDown = 0;
  private glitchDownTarget = 0.05;

  // Materials
  private copyMat: THREE.ShaderMaterial;
  private tubeMat: THREE.ShaderMaterial;
  private binaryMat: THREE.ShaderMaterial;
  private bloomPrefilterMat: THREE.ShaderMaterial;
  private bloomDownMat: THREE.ShaderMaterial;
  private bloomUpMat: THREE.ShaderMaterial;
  private bloomFinalMat: THREE.ShaderMaterial;
  private analogGlitchMat: THREE.ShaderMaterial;
  private digitalGlitchMat: THREE.ShaderMaterial;
  private mirrorMat: THREE.ShaderMaterial;
  private motionMat: THREE.ShaderMaterial;
  private rampMat: THREE.ShaderMaterial;
  private vignetteMat: THREE.ShaderMaterial;
  private glitchEffectMat: THREE.ShaderMaterial;
  private degradeMat: THREE.ShaderMaterial;
  private asciiMat: THREE.ShaderMaterial;
  private halftoneMat: THREE.ShaderMaterial;
  private photomaticMat: THREE.ShaderMaterial;
  private tapeMat: THREE.ShaderMaterial;
  private videoOverlayMat: THREE.ShaderMaterial;

  constructor(renderer: THREE.WebGLRenderer, width: number, height: number) {
    this.renderer = renderer;
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);

    this.rtA = makeRT(this.width, this.height);
    this.rtB = makeRT(this.width, this.height);

    this.bloomPrefilterRT = makeRT(this.width, this.height);
    let bw = Math.max(2, Math.floor(this.width / 2));
    let bh = Math.max(2, Math.floor(this.height / 2));
    for (let i = 0; i < BLOOM_LEVELS; i++) {
      this.bloomDownRTs.push(makeRT(bw, bh));
      this.bloomUpRTs.push(makeRT(bw, bh));
      bw = Math.max(2, Math.floor(bw / 2));
      bh = Math.max(2, Math.floor(bh / 2));
    }

    this.digitalNoiseTex = createDigitalGlitchNoiseTexture();
    this.trashRT1 = makeRT(this.width, this.height);
    this.trashRT2 = makeRT(this.width, this.height);

    for (let i = 0; i < 4; i++) {
      this.motionRTs.push(makeRT(this.width, this.height));
    }

    this.bayerTex = createBayer2x2Texture();
    this.glitchDispTex = new THREE.TextureLoader().load(
      `${import.meta.env.BASE_URL}assets/characters/chunli/frame-4.png`,
    );
    this.glitchDispTex.wrapS = THREE.RepeatWrapping;
    this.glitchDispTex.wrapT = THREE.RepeatWrapping;
    this.glitchDispTex.magFilter = THREE.NearestFilter;
    this.glitchDispTex.minFilter = THREE.NearestFilter;

    this.copyMat = createCopyMaterial();
    this.tubeMat = createTubeMaterial();
    this.binaryMat = createBinaryMaterial(this.bayerTex);
    this.bloomPrefilterMat = createBloomPrefilterMaterial();
    this.bloomDownMat = createBloomDownsampleMaterial();
    this.bloomUpMat = createBloomUpsampleMaterial();
    this.bloomFinalMat = createBloomFinalMaterial();
    this.analogGlitchMat = createAnalogGlitchMaterial();
    this.digitalGlitchMat = createDigitalGlitchMaterial(this.digitalNoiseTex);
    this.mirrorMat = createMirrorMaterial();
    this.motionMat = createMotionMaterial();
    this.rampMat = createRampMaterial();
    this.vignetteMat = createVignetteMaterial();
    this.glitchEffectMat = createGlitchEffectMaterial(this.glitchDispTex);
    this.degradeMat = createDegradeMaterial();
    this.asciiMat = createAsciiMaterial();
    this.halftoneMat = createHalftoneMaterial();
    this.photomaticMat = createPhotomaticMaterial();
    this.tapeMat = createTapeMaterial();
    this.videoOverlayMat = createVideoOverlayMaterial();

    const geom = new THREE.PlaneGeometry(2, 2);
    this.quadMesh = new THREE.Mesh(geom, this.copyMat);
    this.quadMesh.frustumCulled = false;
    this.quadScene.add(this.quadMesh);
  }

  resize(width: number, height: number): void {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;

    this.rtA.setSize(w, h);
    this.rtB.setSize(w, h);
    this.bloomPrefilterRT.setSize(w, h);

    let bw = Math.max(2, Math.floor(w / 2));
    let bh = Math.max(2, Math.floor(h / 2));
    for (let i = 0; i < BLOOM_LEVELS; i++) {
      this.bloomDownRTs[i].setSize(bw, bh);
      this.bloomUpRTs[i].setSize(bw, bh);
      bw = Math.max(2, Math.floor(bw / 2));
      bh = Math.max(2, Math.floor(bh / 2));
    }

    this.trashRT1.setSize(w, h);
    this.trashRT2.setSize(w, h);
    this.trashSeeded = false;

    for (const mrt of this.motionRTs) {
      mrt.setSize(w, h);
    }
    this.motionSeeded = false;
  }

  private blit(
    srcTex: THREE.Texture,
    mat: THREE.ShaderMaterial,
    dst: THREE.WebGLRenderTarget | null,
  ): void {
    mat.uniforms.tDiffuse.value = srcTex;
    this.quadMesh.material = mat;
    this.renderer.setRenderTarget(dst);
    this.renderer.render(this.quadScene, this.quadCamera);
  }

  render(
    scene: THREE.Scene,
    camera: THREE.Camera,
    fx: FxState,
    dt: number,
    elapsed: number,
    outputTarget: THREE.WebGLRenderTarget | null = null,
    tape?: TapeSnapshot,
    overlayLayers?: readonly VideoOverlayLayer[],
  ): void {
    this.frameCount += 1;
    const tapeActive = Boolean(tape && tape.alteration > 0.015);
    const hasOverlays = Boolean(overlayLayers && overlayLayers.length > 0);

    // Update stateful time-dependent shaders
    if (fx.analogGlitch.enabled) {
      this.verticalJumpTime += dt * fx.analogGlitch.verticalJump * 11.3;
    }

    if (fx.digitalGlitch.enabled) {
      const thresh = 0.9 - 0.4 * fx.digitalGlitch.intensity;
      if (Math.random() > thresh) {
        updateDigitalGlitchNoise(
          this.digitalNoiseTex,
          this.digitalNoiseTex.image.data as Uint8Array,
        );
      }
    }

    if (fx.glitchEffect.enabled) {
      const ci = fx.glitchEffect.colorIntensity;
      const fi = fx.glitchEffect.flipIntensity;
      const gi = fx.glitchEffect.intensity;

      this.glitchFlicker += dt * ci;
      if (this.glitchFlicker > this.glitchFlickerTarget) {
        this.glitchEffectMat.uniforms.uFilterRadius.value =
          (Math.random() * 6 - 3) * ci;
        const ang = Math.random() * Math.PI * 2 * ci;
        const dx = Math.cos(ang) - Math.sin(ang);
        const dy = Math.sin(ang) + Math.cos(ang);
        (this.glitchEffectMat.uniforms.uDirection.value as THREE.Vector2).set(dx, dy);
        this.glitchFlicker = 0;
        this.glitchFlickerTarget = Math.random();
      }
      if (ci === 0) {
        this.glitchEffectMat.uniforms.uFilterRadius.value = 0;
      }

      this.glitchUp += dt * fi;
      if (this.glitchUp > this.glitchUpTarget) {
        this.glitchEffectMat.uniforms.uFlipUp.value =
          Math.random() < 0.1 * fi ? Math.random() * fi : 0;
        this.glitchUp = 0;
        this.glitchUpTarget = Math.random() / 10;
      }
      if (fi === 0) this.glitchEffectMat.uniforms.uFlipUp.value = 0;

      this.glitchDown += dt * fi;
      if (this.glitchDown > this.glitchDownTarget) {
        this.glitchEffectMat.uniforms.uFlipDown.value =
          Math.random() < 0.1 * fi ? 1 - Math.random() * fi : 1;
        this.glitchDown = 0;
        this.glitchDownTarget = Math.random() / 10;
      }
      if (fi === 0) this.glitchEffectMat.uniforms.uFlipDown.value = 1;

      if (Math.random() < 0.05 * gi) {
        this.glitchEffectMat.uniforms.uDisplace.value = Math.random() * gi;
        this.glitchEffectMat.uniforms.uScale.value = 1 - Math.random() * gi;
      } else {
        this.glitchEffectMat.uniforms.uDisplace.value = 0;
      }
      this.glitchEffectMat.uniforms.uIntensity.value = gi;
      this.glitchEffectMat.uniforms.uColorIntensity.value = ci;
    }

    // Fast path: no effects or video overlays — render directly into outputTarget (screen or VR cinema target)
    if (!fx.hasAnyEnabled() && !tapeActive && !hasOverlays) {
      this.motionSeeded = false;
      this.renderer.setRenderTarget(outputTarget);
      if (outputTarget !== null) {
        this.renderer.clear();
      }
      this.renderer.render(scene, camera);
      return;
    }

    // Render base scene into rtA
    this.renderer.setRenderTarget(this.rtA);
    this.renderer.clear();
    this.renderer.render(scene, camera);

    let readRT = this.rtA;
    let writeRT = this.rtB;
    const swap = () => {
      const tmp = readRT;
      readRT = writeRT;
      writeRT = tmp;
    };

    // Composite active video trigger layers into the frame BEFORE Punch-In FX passes
    if (hasOverlays && overlayLayers) {
      for (const layer of overlayLayers) {
        this.videoOverlayMat.uniforms.tOverlay.value = layer.texture;
        (this.videoOverlayMat.uniforms.uViewportSize.value as THREE.Vector2).set(
          this.width,
          this.height,
        );
        (this.videoOverlayMat.uniforms.uMediaSize.value as THREE.Vector2).set(
          Math.max(1, layer.mediaWidth),
          Math.max(1, layer.mediaHeight),
        );
        this.videoOverlayMat.uniforms.uOpacity.value = layer.opacity;
        this.videoOverlayMat.uniforms.uBlendMode.value = layer.blendMode;
        this.videoOverlayMat.uniforms.uFitMode.value = layer.fitMode;
        this.blit(readRT.texture, this.videoOverlayMat, writeRT);
        swap();
      }
    }

    // Pass 1: Tube
    if (fx.tube.enabled) {
      const bleedWidth = 0.04 * fx.tube.bleeding;
      const bleedStep = 2.5 / this.width;
      const bleedTaps = Math.min(32, Math.max(1, Math.ceil(bleedWidth / bleedStep)));
      const bleedDelta = bleedWidth / bleedTaps;
      this.tubeMat.uniforms.uBleedTaps.value = bleedTaps;
      this.tubeMat.uniforms.uBleedDelta.value = bleedDelta;
      this.tubeMat.uniforms.uFringeDelta.value = 0.0025 * fx.tube.fringing;
      this.tubeMat.uniforms.uScanline.value = fx.tube.scanline;
      this.blit(readRT.texture, this.tubeMat, writeRT);
      swap();
    }

    // Pass 2: Binary
    if (fx.binary.enabled) {
      this.binaryMat.uniforms.uScale.value = fx.binary.ditherScale;
      this.binaryMat.uniforms.uOpacity.value = fx.binary.opacity;
      (this.binaryMat.uniforms.uResolution.value as THREE.Vector2).set(
        this.width,
        this.height,
      );
      this.blit(readRT.texture, this.binaryMat, writeRT);
      swap();
    }

    // Pass 3: Bloom
    if (fx.bloom.enabled) {
      this.runBloomPass(readRT, writeRT, fx);
      swap();
    }

    // Pass 4: Analog Glitch
    if (fx.analogGlitch.enabled) {
      const slj = fx.analogGlitch.scanLineJitter;
      const slThresh = Math.max(0, Math.min(1, 1.0 - slj * 1.2));
      const slDisp = 0.002 + Math.pow(slj, 3) * 0.05;
      this.analogGlitchMat.uniforms.uTime.value = elapsed * 0.05;
      (this.analogGlitchMat.uniforms.uScanLineJitter.value as THREE.Vector2).set(
        slDisp,
        slThresh,
      );
      (this.analogGlitchMat.uniforms.uVerticalJump.value as THREE.Vector2).set(
        fx.analogGlitch.verticalJump,
        this.verticalJumpTime,
      );
      this.analogGlitchMat.uniforms.uHorizontalShake.value =
        fx.analogGlitch.horizontalShake * 0.2;
      (this.analogGlitchMat.uniforms.uColorDrift.value as THREE.Vector2).set(
        fx.analogGlitch.colorDrift * 0.04,
        elapsed * 606.11,
      );
      this.blit(readRT.texture, this.analogGlitchMat, writeRT);
      swap();
    }

    // Pass 5: Digital Glitch
    if (fx.digitalGlitch.enabled) {
      if (!this.trashSeeded) {
        this.blit(readRT.texture, this.copyMat, this.trashRT1);
        this.blit(readRT.texture, this.copyMat, this.trashRT2);
        this.trashSeeded = true;
      } else {
        if (this.frameCount % 13 === 0) {
          this.blit(readRT.texture, this.copyMat, this.trashRT1);
        }
        if (this.frameCount % 73 === 0) {
          this.blit(readRT.texture, this.copyMat, this.trashRT2);
        }
      }
      this.digitalGlitchMat.uniforms.uIntensity.value = fx.digitalGlitch.intensity;
      this.digitalGlitchMat.uniforms.uTrashTex.value =
        Math.random() > 0.5 ? this.trashRT1.texture : this.trashRT2.texture;
      this.blit(readRT.texture, this.digitalGlitchMat, writeRT);
      swap();
    }

    // Pass 6: Mirror
    if (fx.mirror.enabled) {
      const div = (Math.PI * 2) / Math.max(1, Math.round(fx.mirror.repeat));
      this.mirrorMat.uniforms.uDivisor.value = div;
      this.mirrorMat.uniforms.uOffset.value = (fx.mirror.offset * Math.PI) / 180;
      this.mirrorMat.uniforms.uRoll.value = (fx.mirror.roll * Math.PI) / 180;
      this.mirrorMat.uniforms.uSymmetry.value = fx.mirror.symmetry ? 1.0 : 0.0;
      this.blit(readRT.texture, this.mirrorMat, writeRT);
      swap();
    }

    // Pass 7: Motion (Frame Blending)
    if (fx.motion.enabled) {
      if (!this.motionSeeded) {
        for (const mrt of this.motionRTs) {
          this.blit(readRT.texture, this.copyMat, mrt);
        }
        this.motionSeeded = true;
      }
      this.motionMat.uniforms.uHist1.value = this.motionRTs[0].texture;
      this.motionMat.uniforms.uHist2.value = this.motionRTs[1].texture;
      this.motionMat.uniforms.uHist3.value = this.motionRTs[2].texture;
      this.motionMat.uniforms.uHist4.value = this.motionRTs[3].texture;
      this.motionMat.uniforms.uFrameBlending.value = fx.motion.frameBlending;
      this.blit(readRT.texture, this.motionMat, writeRT);

      // Rotate ring buffer and record raw readRT before blend
      const oldest = this.motionRTs.pop()!;
      this.blit(readRT.texture, this.copyMat, oldest);
      this.motionRTs.unshift(oldest);

      swap();
    } else {
      this.motionSeeded = false;
    }

    // Pass 8: Ramp
    if (fx.ramp.enabled) {
      const c1 = fx.ramp.color1;
      const c2 = fx.ramp.color2;
      const blend = fx.ramp.opacity;
      const mid = 0.5;
      (this.rampMat.uniforms.uColor1.value as THREE.Color).setRGB(
        mid + (c1[0] - mid) * blend,
        mid + (c1[1] - mid) * blend,
        mid + (c1[2] - mid) * blend,
      );
      (this.rampMat.uniforms.uColor2.value as THREE.Color).setRGB(
        mid + (c2[0] - mid) * blend,
        mid + (c2[1] - mid) * blend,
        mid + (c2[2] - mid) * blend,
      );
      const phi = (fx.ramp.angle * Math.PI) / 180;
      (this.rampMat.uniforms.uDirection.value as THREE.Vector2).set(
        Math.cos(phi),
        Math.sin(phi),
      );
      this.blit(readRT.texture, this.rampMat, writeRT);
      swap();
    }

    // Pass 9: Vignette
    if (fx.vignette.enabled) {
      (this.vignetteMat.uniforms.uAspect.value as THREE.Vector2).set(
        this.width / Math.max(1, this.height),
        1,
      );
      this.vignetteMat.uniforms.uFalloff.value = fx.vignette.falloff;
      this.blit(readRT.texture, this.vignetteMat, writeRT);
      swap();
    }

    // Pass 10: GlitchEffect
    if (fx.glitchEffect.enabled) {
      this.blit(readRT.texture, this.glitchEffectMat, writeRT);
      swap();
    }

    // Pass 11: Degrade
    if (fx.degrade.enabled) {
      this.degradeMat.uniforms.uColorDepth.value = Math.pow(
        2,
        Math.max(1, fx.degrade.colorBits) - 1,
      );
      this.degradeMat.uniforms.uDownsample.value = Math.pow(
        2,
        Math.max(0, 8 - fx.degrade.resolutionBits),
      );
      (this.degradeMat.uniforms.uResolution.value as THREE.Vector2).set(
        this.width,
        this.height,
      );
      this.blit(readRT.texture, this.degradeMat, writeRT);
      swap();
    }

    // Pass 12: AsciiArtFx
    if (fx.ascii.enabled) {
      (this.asciiMat.uniforms.uResolution.value as THREE.Vector2).set(
        this.width,
        this.height,
      );
      this.asciiMat.uniforms.uScale.value = fx.ascii.scaleFactor;
      this.asciiMat.uniforms.uAlpha.value = fx.ascii.blendRatio;
      this.blit(readRT.texture, this.asciiMat, writeRT);
      swap();
    }

    // Pass 13: Halftone
    if (fx.halftone.enabled) {
      (this.halftoneMat.uniforms.uResolution.value as THREE.Vector2).set(
        this.width,
        this.height,
      );
      this.halftoneMat.uniforms.uPointSize.value = fx.halftone.pointSize;
      this.halftoneMat.uniforms.uFrequency.value = fx.halftone.frequency;
      const rad = Math.PI / 180;
      const [a, b, c] = fx.halftone.angles;
      (this.halftoneMat.uniforms.uSines.value as THREE.Vector3).set(
        Math.sin(a * rad),
        Math.sin(b * rad),
        Math.sin(c * rad),
      );
      (this.halftoneMat.uniforms.uCosines.value as THREE.Vector3).set(
        Math.cos(a * rad),
        Math.cos(b * rad),
        Math.cos(c * rad),
      );
      this.halftoneMat.uniforms.uMono.value = fx.halftone.monochrome ? 1 : 0;
      this.halftoneMat.uniforms.uInvert.value = fx.halftone.invert ? 1 : 0;
      this.blit(readRT.texture, this.halftoneMat, writeRT);
      swap();
    }

    // Pass 14: Photomatic
    if (fx.photomatic.enabled) {
      const hue = (((fx.photomatic.hue - 0.5) % 1) + 1) % 1;
      (this.photomaticMat.uniforms.uHsbc.value as THREE.Vector4).set(
        hue,
        fx.photomatic.saturation,
        fx.photomatic.brightness,
        fx.photomatic.contrast,
      );
      (this.photomaticMat.uniforms.uFx.value as THREE.Vector4).set(
        fx.photomatic.mirrorX ? 1 : 0,
        fx.photomatic.mirrorY ? 1 : 0,
        fx.photomatic.invert ? 1 : 0,
        fx.photomatic.zoom,
      );
      this.blit(readRT.texture, this.photomaticMat, writeRT);
      swap();
    }

    // Pass 15: OP-Z Tape track alteration
    if (tapeActive && tape) {
      this.tapeMat.uniforms.uTime.value = elapsed;
      this.tapeMat.uniforms.uAmount.value = tape.alteration;
      this.tapeMat.uniforms.uSpeed.value = tape.speed;
      this.tapeMat.uniforms.uFilter.value = tape.filter;
      this.tapeMat.uniforms.uResonance.value = tape.resonance;
      this.tapeMat.uniforms.uLoop.value = tape.loopActive ? 1 : 0;
      this.blit(readRT.texture, this.tapeMat, writeRT);
      swap();
    }

    // Final blit to output target (null = screen)
    this.blit(readRT.texture, this.copyMat, outputTarget);
  }

  private runBloomPass(
    sourceRT: THREE.WebGLRenderTarget,
    destRT: THREE.WebGLRenderTarget,
    fx: FxState,
  ): void {
    const logh = Math.log2(this.height) + fx.bloom.radius - 8;
    const loghI = Math.floor(logh);
    const iterations = Math.max(1, Math.min(BLOOM_LEVELS, loghI));
    const sampleScale = 0.5 + logh - loghI;

    const thresh = Math.pow(Math.max(0, fx.bloom.threshold), 2.2);
    const knee = thresh * fx.bloom.softKnee + 1e-5;
    this.bloomPrefilterMat.uniforms.uThreshold.value = thresh;
    (this.bloomPrefilterMat.uniforms.uCurve.value as THREE.Vector3).set(
      thresh - knee,
      knee * 2,
      0.25 / knee,
    );

    this.blit(sourceRT.texture, this.bloomPrefilterMat, this.bloomPrefilterRT);

    let last = this.bloomPrefilterRT;
    for (let i = 0; i < iterations; i++) {
      (this.bloomDownMat.uniforms.uTexelSize.value as THREE.Vector2).set(
        1 / Math.max(1, last.width),
        1 / Math.max(1, last.height),
      );
      this.blit(last.texture, this.bloomDownMat, this.bloomDownRTs[i]);
      last = this.bloomDownRTs[i];
    }

    for (let i = iterations - 2; i >= 0; i--) {
      const base = this.bloomDownRTs[i];
      this.bloomUpMat.uniforms.tBaseTex.value = base.texture;
      (this.bloomUpMat.uniforms.uTexelSize.value as THREE.Vector2).set(
        1 / Math.max(1, last.width),
        1 / Math.max(1, last.height),
      );
      this.bloomUpMat.uniforms.uSampleScale.value = sampleScale;
      this.blit(last.texture, this.bloomUpMat, this.bloomUpRTs[i]);
      last = this.bloomUpRTs[i];
    }

    this.bloomFinalMat.uniforms.tBaseTex.value = sourceRT.texture;
    (this.bloomFinalMat.uniforms.uTexelSize.value as THREE.Vector2).set(
      1 / Math.max(1, last.width),
      1 / Math.max(1, last.height),
    );
    this.bloomFinalMat.uniforms.uSampleScale.value = sampleScale;
    this.bloomFinalMat.uniforms.uIntensity.value = fx.bloom.intensity;
    this.blit(last.texture, this.bloomFinalMat, destRT);
  }

  dispose(): void {
    this.rtA.dispose();
    this.rtB.dispose();
    this.bloomPrefilterRT.dispose();
    this.bloomDownRTs.forEach((rt) => rt.dispose());
    this.bloomUpRTs.forEach((rt) => rt.dispose());
    this.trashRT1.dispose();
    this.trashRT2.dispose();
    this.motionRTs.forEach((rt) => rt.dispose());
    this.bayerTex.dispose();
    this.digitalNoiseTex.dispose();
    this.glitchDispTex.dispose();
    this.tapeMat.dispose();
    this.videoOverlayMat.dispose();
    this.quadMesh.geometry.dispose();
  }
}
