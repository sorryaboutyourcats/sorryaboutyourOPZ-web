import * as THREE from 'three';
import type { MidiNoteEvent } from '../midi/types';
import type { VisualizerScene } from './VisualizerScene';

export interface WebcamCameraDevice {
  deviceId: string;
  label: string;
}

export class WebcamScene implements VisualizerScene {
  readonly id = 'webcam' as const;
  readonly keyBinding = '2';
  readonly name = 'sorryaboutyourwebcam';
  readonly description = 'Live webcam canvas with OP-Z punch-in shaders (plus reactive standby test card)';

  readonly scene = new THREE.Scene();
  readonly camera: THREE.OrthographicCamera;

  private quadMesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial | THREE.ShaderMaterial>;
  private fallbackMaterial: THREE.ShaderMaterial;
  private videoMaterial: THREE.MeshBasicMaterial | null = null;
  private videoElement: HTMLVideoElement | null = null;
  private videoTexture: THREE.VideoTexture | null = null;
  private stream: MediaStream | null = null;

  private viewWidth = 1280;
  private viewHeight = 720;
  private videoAspect = 16 / 9;
  private mirrored = true;
  private active = false;
  private webcamStatus: 'idle' | 'starting' | 'active' | 'denied' | 'unavailable' = 'idle';
  private errorMessage = '';
  private beatPulse = 0;

  private statusListeners = new Set<() => void>();

  constructor() {
    this.scene.background = new THREE.Color(0x050507);
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
    this.camera.position.set(0, 0, 5);

    this.fallbackMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uPulse: { value: 0 },
        uResolution: { value: new THREE.Vector2(1280, 720) },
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
        uniform vec2 uResolution;
        varying vec2 vUv;

        void main() {
          vec2 uv = vUv;
          // Broadcast-style color bars for testing punch-in shaders without a camera
          float bar = floor(uv.x * 7.0);
          vec3 col = vec3(0.08);
          if (bar < 1.0) col = vec3(0.86, 0.86, 0.86);
          else if (bar < 2.0) col = vec3(0.92, 0.78, 0.18);
          else if (bar < 3.0) col = vec3(0.18, 0.82, 0.78);
          else if (bar < 4.0) col = vec3(0.24, 0.78, 0.36);
          else if (bar < 5.0) col = vec3(0.95, 0.35, 0.22);
          else if (bar < 6.0) col = vec3(0.84, 0.22, 0.24);
          else col = vec3(0.18, 0.42, 0.86);

          // Lower diagnostic gradient + reactive oscilloscope line
          if (uv.y < 0.28) {
            col = mix(vec3(0.04, 0.04, 0.05), vec3(0.95, 0.95, 0.95), uv.x);
          }

          float wave = 0.5 + 0.12 * sin(uv.x * 16.0 + uTime * 3.2) * (0.35 + uPulse * 1.4);
          float line = smoothstep(0.012, 0.0, abs(uv.y - wave));
          col = mix(col * (0.72 + 0.28 * uPulse), vec3(1.0, 0.96, 0.88), line);

          // Subtle vignette
          float vig = smoothstep(1.25, 0.25, length(uv - 0.5));
          col *= mix(0.65, 1.0, vig);

          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });

    this.quadMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.fallbackMaterial);
    this.scene.add(this.quadMesh);
  }

  getStatus() {
    return {
      status: this.webcamStatus,
      errorMessage: this.errorMessage,
      mirrored: this.mirrored,
    };
  }

  onStatusChange(listener: () => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  private notifyStatus(): void {
    for (const l of this.statusListeners) l();
  }

  async listCameras(): Promise<WebcamCameraDevice[]> {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((d) => d.kind === 'videoinput')
      .map((d, i) => ({
        deviceId: d.deviceId,
        label: d.label || `Camera ${i + 1}`,
      }));
  }

  async startWebcam(deviceId?: string): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia) {
      this.webcamStatus = 'unavailable';
      this.errorMessage = 'Camera API unavailable in this browser context.';
      this.notifyStatus();
      return;
    }

    this.stopWebcamStreamOnly();
    this.webcamStatus = 'starting';
    this.errorMessage = '';
    this.notifyStatus();

    try {
      const constraints: MediaStreamConstraints = {
        video: deviceId
          ? { deviceId: { exact: deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
          : { width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      };
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      if (!this.active && this.webcamStatus !== 'starting') {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      this.stream = stream;
      const video = document.createElement('video');
      video.playsInline = true;
      video.muted = true;
      video.autoplay = true;
      video.srcObject = stream;
      await video.play();

      this.videoElement = video;
      this.videoAspect =
        video.videoWidth && video.videoHeight
          ? video.videoWidth / video.videoHeight
          : 16 / 9;

      this.videoTexture = new THREE.VideoTexture(video);
      this.videoTexture.colorSpace = THREE.SRGBColorSpace;
      this.videoTexture.minFilter = THREE.LinearFilter;
      this.videoTexture.magFilter = THREE.LinearFilter;

      this.videoMaterial = new THREE.MeshBasicMaterial({
        map: this.videoTexture,
      });
      this.quadMesh.material = this.videoMaterial;
      this.webcamStatus = 'active';
      this.updateQuadFit();
      this.notifyStatus();
    } catch (err) {
      this.webcamStatus = 'denied';
      this.errorMessage =
        err instanceof Error ? err.message : 'Unable to access webcam.';
      this.quadMesh.material = this.fallbackMaterial;
      this.notifyStatus();
    }
  }

  private stopWebcamStreamOnly(): void {
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.videoElement) {
      this.videoElement.pause();
      this.videoElement.srcObject = null;
      this.videoElement = null;
    }
    if (this.videoTexture) {
      this.videoTexture.dispose();
      this.videoTexture = null;
    }
    if (this.videoMaterial) {
      this.videoMaterial.dispose();
      this.videoMaterial = null;
    }
    this.quadMesh.material = this.fallbackMaterial;
  }

  stopWebcam(): void {
    this.stopWebcamStreamOnly();
    this.webcamStatus = 'idle';
    this.updateQuadFit();
    this.notifyStatus();
  }

  setMirrored(mirrored: boolean): void {
    this.mirrored = mirrored;
    this.updateQuadFit();
    this.notifyStatus();
  }

  onEnter(): void {
    this.active = true;
  }

  onExit(): void {
    this.active = false;
  }

  onResize(width: number, height: number): void {
    this.viewWidth = Math.max(1, width);
    this.viewHeight = Math.max(1, height);
    (this.fallbackMaterial.uniforms.uResolution.value as THREE.Vector2).set(
      this.viewWidth,
      this.viewHeight,
    );
    this.updateQuadFit();
  }

  private updateQuadFit(): void {
    const viewAspect = this.viewWidth / this.viewHeight;
    this.camera.left = -viewAspect;
    this.camera.right = viewAspect;
    this.camera.top = 1;
    this.camera.bottom = -1;
    this.camera.updateProjectionMatrix();

    if (this.webcamStatus === 'active') {
      // Cover-fit live video
      let scaleX = viewAspect;
      let scaleY = 1;
      if (viewAspect > this.videoAspect) {
        scaleX = viewAspect;
        scaleY = viewAspect / this.videoAspect;
      } else {
        scaleY = 1;
        scaleX = this.videoAspect;
      }
      this.quadMesh.scale.set(this.mirrored ? -scaleX : scaleX, scaleY, 1);
    } else {
      this.quadMesh.scale.set(viewAspect, 1, 1);
    }
  }

  onNote(event: MidiNoteEvent): void {
    if (event.type === 'noteon' && event.channel >= 1 && event.channel <= 8) {
      this.beatPulse = Math.max(this.beatPulse, 0.5 + event.velocity * 0.5);
    }
  }

  update(dt: number, elapsed: number): void {
    this.beatPulse = Math.max(0, this.beatPulse - dt * 3.5);
    this.fallbackMaterial.uniforms.uTime.value = elapsed;
    this.fallbackMaterial.uniforms.uPulse.value = this.beatPulse;
  }

  dispose(): void {
    this.stopWebcam();
    this.quadMesh.geometry.dispose();
    this.fallbackMaterial.dispose();
    this.statusListeners.clear();
  }
}
