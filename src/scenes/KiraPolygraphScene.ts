import * as THREE from 'three';
import type {
  MidiCCEvent,
  MidiClockEvent,
  MidiNoteEvent,
  MuteSnapshot,
  TapeSnapshot,
} from '../midi/types';
import type { VisualizerScene } from './VisualizerScene';

interface RisoPalette {
  name: string;
  paper: string;
  paperRgb: [number, number, number];
  ink: string;
  guide: string;
  dotColor: string;
  isDark: boolean;
  accents: readonly string[];
}

const PALETTES: readonly RisoPalette[] = [
  {
    name: 'Risograph Daylight',
    paper: '#f4efe6',
    paperRgb: [244, 239, 230],
    ink: '#1e2026',
    guide: 'rgba(30, 32, 38, 0.16)',
    dotColor: 'rgba(30, 32, 38, 0.055)',
    isDark: false,
    accents: ['#e84a36', '#2b59c3', '#f2a922', '#1b998b', '#7b4b94', '#1e2026'],
  },
  {
    name: 'Tokyo Sunset',
    paper: '#f7ead9',
    paperRgb: [247, 234, 217],
    ink: '#241921',
    guide: 'rgba(36, 25, 33, 0.16)',
    dotColor: 'rgba(36, 25, 33, 0.055)',
    isDark: false,
    accents: ['#ff5e4d', '#ff9b3d', '#d93870', '#316b83', '#6b4984', '#241921'],
  },
  {
    name: 'Midnight Ink',
    paper: '#0f131a',
    paperRgb: [15, 19, 26],
    ink: '#f1ede4',
    guide: 'rgba(241, 237, 228, 0.16)',
    dotColor: 'rgba(241, 237, 228, 0.07)',
    isDark: true,
    accents: ['#ff6b57', '#5aa9ff', '#ffcb47', '#3ce0c4', '#c78cff', '#f1ede4'],
  },
];

interface ZigZagSweep {
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  length: number;
  segments: number;
  amp: number;
  lineWidth: number;
  colorIdx: number;
  life: number;
  maxLife: number;
}

interface BauhausStamp {
  x: number;
  y: number;
  vx: number;
  size: number;
  angle: number;
  spin: number;
  kind: 0 | 1 | 2;
  colorIdx: number;
  life: number;
  maxLife: number;
}

interface ChordBloom {
  x: number;
  y: number;
  radius: number;
  targetRadius: number;
  pillWidth: number;
  angle: number;
  isPill: boolean;
  colorIdx: number;
  life: number;
  maxLife: number;
}

interface StepNode {
  step: number;
  active: boolean;
  yTarget: number;
  yCurrent: number;
  yVel: number;
  colorIdx: number;
  age: number;
}

const MATRIX_COLS = 16;
const MATRIX_ROWS = 9;
const STEP_COUNT = 16;
const MAX_ZIGZAGS = 20;
const MAX_STAMPS = 22;
const MAX_BLOOMS = 18;

export class KiraPolygraphScene implements VisualizerScene {
  readonly id = 'kirapolygraph' as const;
  readonly keyBinding = '4';
  readonly name = 'Kirapoly';
  readonly description =
    'Processing-inspired paper-and-ink 16-step polygraph (homage to I Am Robot and Proud)';

  readonly scene = new THREE.Scene();
  readonly camera: THREE.OrthographicCamera;

  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private texture: THREE.CanvasTexture;
  private mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;

  private canvasW = 1280;
  private canvasH = 720;
  private lastCssW = 1280;
  private lastCssH = 720;
  private qualityScale = 1.0;
  private needsClearPaper = true;

  // Controls (CC 1-4)
  private trailPersistence = 0.42;
  private compassSpinRate = 0.16;
  private strokeScale = 1.0;
  private paletteIdx = 0;

  // Dynamic generative state
  private drumsMuted = false;
  private synthsMuted = false;
  private gridPulse = 0;
  private kickEnergy = 0;
  private kickDisp = 0;
  private kickVel = 0;
  private kickColorIdx = 0;
  private compassAngle = 0;
  private compassTarget = 0;
  private compassVel = 0;

  private bassAmp = 0.08;
  private bassAmpVel = 0;
  private bassWavelength = 2.6;
  private bassPhase = 0;

  private matrixEnergy = new Float32Array(MATRIX_COLS * MATRIX_ROWS);
  private matrixColor = new Uint8Array(MATRIX_COLS * MATRIX_ROWS);

  private zigzags: ZigZagSweep[] = [];
  private stamps: BauhausStamp[] = [];
  private blooms: ChordBloom[] = [];

  // Fixed 16-step OP-Z Lead & Arp tracks (column 0 = leftmost .. column 15 = rightmost)
  private leadSlots: StepNode[] = [];
  private arpSlots: StepNode[] = [];
  private transportPlaying = false;
  private clockTicks = -1;
  private clockPulseCount = 0;
  private lastClockPulseMs = 0;
  private msPerTick = 60_000 / 124 / 24;
  private gridAnchorMs = 0;
  private fallbackBpm = 124;
  private estimatedBpm = 124;
  private bpmEstimateConfidence = 0;
  private lastBeatMsByCh = new Map<number, number>();
  private prevIntervalByCh = new Map<number, number>();
  private lastAnyNoteMs = 0;
  private currentStep = 0;
  private previewMode = true;
  private syncStatusLabel = 'AUTO 124 BPM';

  private tapeSpeed = 1.0;
  private tapeAlteration = 0;
  private tapeLoopActive = false;

  constructor() {
    this.scene.background = new THREE.Color(0xf4efe6);
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
    this.camera.position.set(0, 0, 5);

    this.canvas = document.createElement('canvas');
    this.canvas.width = this.canvasW;
    this.canvas.height = this.canvasH;
    const context = this.canvas.getContext('2d');
    if (!context) {
      throw new Error('Could not acquire 2D context for KiraPolygraphScene');
    }
    this.ctx = context;

    this.texture = this.makeTexture();
    const geom = new THREE.PlaneGeometry(2, 2);
    const mat = new THREE.MeshBasicMaterial({ map: this.texture });
    this.mesh = new THREE.Mesh(geom, mat);
    this.scene.add(this.mesh);

    // Pre-allocate all 16 fixed step slots and seed a subtle resting preview until first play/start
    for (let i = 0; i < STEP_COUNT; i++) {
      const leadY = 0.48 + Math.sin(i * 0.55) * 0.09;
      const arpY = 0.36 - Math.cos(i * 0.55) * 0.08;
      this.leadSlots.push({
        step: i,
        active: true,
        yTarget: leadY,
        yCurrent: leadY,
        yVel: 0,
        colorIdx: i % 5,
        age: 1.5,
      });
      this.arpSlots.push({
        step: i,
        active: true,
        yTarget: arpY,
        yCurrent: arpY,
        yVel: 0,
        colorIdx: (i + 2) % 5,
        age: 1.5,
      });
    }
  }

  private makeTexture(): THREE.CanvasTexture {
    const tex = new THREE.CanvasTexture(this.canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    return tex;
  }

  onEnter(): void {
    this.needsClearPaper = true;
  }

  setFallbackBpm(bpm: number): void {
    const clamped = Math.max(40, Math.min(200, bpm));
    this.fallbackBpm = clamped;
    this.estimatedBpm = clamped;
    this.bpmEstimateConfidence = 0;
    const now = performance.now();
    if (!this.isHardwareClockActive(now)) {
      this.syncStatusLabel = `AUTO ${Math.round(clamped)} BPM`;
    }
  }

  setQualityScale(scale: number): void {
    const clamped = Math.max(0.3, Math.min(1, scale));
    if (Math.abs(clamped - this.qualityScale) < 0.02) return;
    this.qualityScale = clamped;
    this.onResize(this.lastCssW, this.lastCssH);
  }

  onResize(width: number, height: number): void {
    const safeW = Math.max(1, width);
    const safeH = Math.max(1, height);
    this.lastCssW = safeW;
    this.lastCssH = safeH;
    const dpr = Math.min(2, window.devicePixelRatio || 1) * this.qualityScale;
    const maxDim = 5120;
    const rawW = Math.round(safeW * dpr);
    const rawH = Math.round(safeH * dpr);
    const scale = Math.min(1, maxDim / Math.max(rawW, rawH));
    const nextW = Math.max(320, Math.round(rawW * scale));
    const nextH = Math.max(240, Math.round(rawH * scale));

    if (nextW !== this.canvasW || nextH !== this.canvasH) {
      let snapshot: HTMLCanvasElement | null = null;
      if (!this.needsClearPaper && this.canvasW > 0 && this.canvasH > 0) {
        snapshot = document.createElement('canvas');
        snapshot.width = this.canvasW;
        snapshot.height = this.canvasH;
        snapshot.getContext('2d')?.drawImage(this.canvas, 0, 0);
      }
      this.canvasW = nextW;
      this.canvasH = nextH;
      this.canvas.width = nextW;
      this.canvas.height = nextH;
      if (snapshot) {
        this.ctx.drawImage(snapshot, 0, 0, nextW, nextH);
      } else {
        this.needsClearPaper = true;
      }
      this.texture.dispose();
      this.texture = this.makeTexture();
      this.mesh.material.map = this.texture;
      this.mesh.material.needsUpdate = true;
    }
  }

  onNote(event: MidiNoteEvent): void {
    if (event.type !== 'noteon') return;
    const now = performance.now();
    if (event.channel >= 1 && event.channel <= 8 && !this.isHardwareClockActive(now)) {
      this.observeTempoFromNote(event.channel, now);
    }
    const vel = Math.max(0.2, Math.min(1, event.velocity));
    const minDim = Math.min(this.canvasW, this.canvasH);
    const colorIdx = event.note % 5;

    switch (event.channel) {
      case 1: {
        // Kick: crisp spring-loaded outer architectural registration pulse & grid breath
        this.gridPulse = Math.min(1.3, this.gridPulse + 0.7 * vel);
        this.kickEnergy = Math.min(1.2, Math.max(this.kickEnergy, 0.55) + 0.72 * vel);
        this.kickVel += 10.5 + vel * 9.5;
        this.kickColorIdx = event.note % 2 === 0 ? 0 : event.note % 5;
        break;
      }
      case 2: {
        // Snare: diagonal zig-zag / crosshatch bars ("Kira Kira Zig Zag") + 45-deg compass snap
        const dir = event.note % 2 === 0 ? 1 : -1;
        this.compassTarget += dir * (Math.PI / 4);
        for (let i = 0; i < 2; i++) {
          if (this.zigzags.length >= MAX_ZIGZAGS) this.zigzags.shift();
          const diag = (i === 0 ? -Math.PI / 4 : Math.PI / 4) + ((event.note % 5) - 2) * 0.08;
          this.zigzags.push({
            x: this.canvasW * (0.22 + ((event.note * 37 + i * 19) % 56) / 100),
            y: this.canvasH * (0.24 + ((event.note * 23 + i * 31) % 52) / 100),
            vx: Math.cos(diag) * minDim * 0.16 * (i === 0 ? 1 : -1),
            vy: Math.sin(diag) * minDim * 0.16 * (i === 0 ? 1 : -1),
            angle: diag,
            length: minDim * (0.18 + vel * 0.16),
            segments: 7 + (event.note % 5),
            amp: minDim * (0.014 + vel * 0.016),
            lineWidth: (2.2 + vel * 2.5) * this.strokeScale,
            colorIdx: (colorIdx + i) % 6,
            life: 0,
            maxLife: 0.72 + vel * 0.25,
          });
        }
        break;
      }
      case 3: {
        // Perc: ignite cells on the 16x9 Tenori-On dot matrix
        const cellA = (event.note * 7) % (MATRIX_COLS * MATRIX_ROWS);
        const cellB = (cellA + 23) % (MATRIX_COLS * MATRIX_ROWS);
        this.matrixEnergy[cellA] = Math.min(1.4, this.matrixEnergy[cellA] + 0.8 + vel * 0.5);
        this.matrixColor[cellA] = colorIdx;
        if (vel > 0.6) {
          this.matrixEnergy[cellB] = Math.min(1.2, this.matrixEnergy[cellB] + 0.65 * vel);
          this.matrixColor[cellB] = (colorIdx + 2) % 5;
        }
        break;
      }
      case 4: {
        // Sample: rotating Bauhaus split semi-circles & pie wedges gliding along lanes
        if (this.stamps.length >= MAX_STAMPS) this.stamps.shift();
        const fromLeft = event.note % 2 === 0;
        const lane = 0.22 + ((event.note % 5) / 4) * 0.52;
        this.stamps.push({
          x: fromLeft ? this.canvasW * 0.08 : this.canvasW * 0.92,
          y: this.canvasH * lane,
          vx: (fromLeft ? 1 : -1) * this.canvasW * (0.16 + vel * 0.14),
          size: minDim * (0.048 + vel * 0.036),
          angle: (event.note % 8) * (Math.PI / 4),
          spin: (fromLeft ? 1 : -1) * (1.2 + vel * 1.4),
          kind: (event.note % 3) as 0 | 1 | 2,
          colorIdx,
          life: 0,
          maxLife: 2.2,
        });
        break;
      }
      case 5: {
        // Bass: harmonic sine/ribbon wave impulse ("Light and Waves")
        this.bassAmpVel += (1.1 + vel * 1.6);
        this.bassWavelength = 1.6 + ((event.note % 12) / 11) * 3.0;
        break;
      }
      case 6: {
        // Lead: exact 16-step OP-Z horizontal slot with immediate zero-lag snap + recoil
        if (this.previewMode) this.clearPreview();
        const step = this.resolveStep(now);
        const pitchNorm = (event.note % 24) / 23;
        const yTarget = 0.64 - pitchNorm * 0.4;
        const slot = this.leadSlots[step];
        if (!slot.active) {
          slot.active = true;
          slot.yTarget = yTarget;
          slot.yCurrent = yTarget;
          slot.yVel = -0.55 * vel;
        } else {
          slot.yTarget = yTarget;
          slot.yCurrent += (yTarget - slot.yCurrent) * 0.72;
          slot.yVel = (yTarget - slot.yCurrent) * 6 - 0.55 * vel;
        }
        slot.colorIdx = colorIdx;
        slot.age = 0;
        break;
      }
      case 7: {
        // Arp: exact 16-step companion polygraph slot with immediate zero-lag snap + recoil
        if (this.previewMode) this.clearPreview();
        const step = this.resolveStep(now);
        const pitchNorm = (event.note % 24) / 23;
        const yTarget = 0.56 - pitchNorm * 0.36;
        const slot = this.arpSlots[step];
        if (!slot.active) {
          slot.active = true;
          slot.yTarget = yTarget;
          slot.yCurrent = yTarget;
          slot.yVel = 0.55 * vel;
        } else {
          slot.yTarget = yTarget;
          slot.yCurrent += (yTarget - slot.yCurrent) * 0.72;
          slot.yVel = (yTarget - slot.yCurrent) * 6 + 0.55 * vel;
        }
        slot.colorIdx = colorIdx;
        slot.age = 0;
        break;
      }
      case 8: {
        // Chord: translucent Risograph color blooms behind ink geometry
        if (this.blooms.length >= MAX_BLOOMS) this.blooms.shift();
        const pitchClass = event.note % 12;
        const angle = (pitchClass / 12) * Math.PI * 2;
        const dist = minDim * (0.14 + (event.note % 3) * 0.09);
        this.blooms.push({
          x: this.canvasW * 0.5 + Math.cos(angle) * dist,
          y: this.canvasH * 0.5 + Math.sin(angle) * dist * 0.65,
          radius: minDim * 0.03,
          targetRadius: minDim * (0.13 + vel * 0.12),
          pillWidth: minDim * (0.22 + vel * 0.14),
          angle: angle * 0.5,
          isPill: event.note % 2 === 1,
          colorIdx: pitchClass % 5,
          life: 0,
          maxLife: 2.8,
        });
        break;
      }
      default:
        break;
    }
  }

  private clearPreview(): void {
    this.previewMode = false;
    for (let i = 0; i < STEP_COUNT; i++) {
      this.leadSlots[i].active = false;
      this.arpSlots[i].active = false;
    }
  }

  private isHardwareClockActive(now: number): boolean {
    return (
      this.transportPlaying &&
      this.clockTicks >= 0 &&
      this.clockPulseCount >= 3 &&
      now - this.lastClockPulseMs < 600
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
        if (cand >= 60 && cand <= 185) {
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
    if (!this.isHardwareClockActive(now)) {
      this.syncStatusLabel =
        this.bpmEstimateConfidence >= 2
          ? `EST ${Math.round(this.estimatedBpm)} BPM`
          : `AUTO ${Math.round(this.fallbackBpm)} BPM`;
    }
  }

  private resolveStep(now: number): number {
    if (this.isHardwareClockActive(now)) {
      const fracTick = Math.min(
        1.35,
        Math.max(0, (now - this.lastClockPulseMs) / Math.max(4, this.msPerTick)),
      );
      const step = Math.floor((Math.max(0, this.clockTicks) + fracTick + 0.85) / 6) % STEP_COUNT;
      this.currentStep = step;
      this.lastAnyNoteMs = now;
      return step;
    }

    const idleReset = now - this.lastAnyNoteMs > 3000;
    if (!this.transportPlaying || this.gridAnchorMs === 0 || idleReset) {
      this.transportPlaying = true;
      this.gridAnchorMs = now;
      this.clockTicks = this.clockPulseCount >= 3 && now - this.lastClockPulseMs < 600 ? 0 : -1;
      if (this.clockTicks < 0) {
        this.clockPulseCount = 0;
      }
    }

    const bpm = this.bpmEstimateConfidence >= 2 ? this.estimatedBpm : this.fallbackBpm;
    const stepMs = 60_000 / Math.max(40, Math.min(200, bpm)) / 4;
    const elapsed = Math.max(0, now - this.gridAnchorMs);
    const stepFloat = elapsed / stepMs;
    const nearestGrid = Math.round(stepFloat);
    const phaseError = stepFloat - nearestGrid;
    if (Math.abs(phaseError) < 0.45) {
      this.gridAnchorMs += phaseError * stepMs * 0.18;
    }
    const step = ((nearestGrid % STEP_COUNT) + STEP_COUNT) % STEP_COUNT;
    this.currentStep = step;
    this.lastAnyNoteMs = now;
    return step;
  }

  onClock(event: MidiClockEvent): void {
    const now = performance.now();
    if (event.type === 'start') {
      this.transportPlaying = true;
      this.clockTicks = -1;
      this.clockPulseCount = 0;
      this.lastClockPulseMs = 0;
      this.gridAnchorMs = now;
      this.lastAnyNoteMs = now;
      this.currentStep = 0;
      if (typeof event.bpm === 'number' && Number.isFinite(event.bpm) && event.bpm > 0) {
        this.fallbackBpm = Math.max(40, Math.min(200, event.bpm));
        this.estimatedBpm = this.fallbackBpm;
        this.msPerTick = 60_000 / this.fallbackBpm / 24;
        this.syncStatusLabel = `CLK ${Math.round(this.fallbackBpm)} BPM`;
      } else {
        this.syncStatusLabel = `AUTO ${Math.round(this.fallbackBpm)} BPM`;
      }
      this.clearPreview();
    } else if (event.type === 'continue') {
      this.transportPlaying = true;
      if (this.gridAnchorMs === 0) {
        this.gridAnchorMs = now;
      }
      this.lastAnyNoteMs = now;
    } else if (event.type === 'stop') {
      this.transportPlaying = false;
      this.clockTicks = -1;
      this.clockPulseCount = 0;
      this.lastClockPulseMs = 0;
      this.gridAnchorMs = 0;
      this.currentStep = 0;
      this.syncStatusLabel = `AUTO ${Math.round(this.fallbackBpm)} BPM`;
    } else if (event.type === 'clock') {
      const hasEventBpm =
        typeof event.bpm === 'number' &&
        Number.isFinite(event.bpm) &&
        event.bpm >= 40 &&
        event.bpm <= 240;
      if (hasEventBpm && event.bpm !== undefined) {
        this.msPerTick = 60_000 / event.bpm / 24;
      } else if (this.lastClockPulseMs > 0) {
        const delta = now - this.lastClockPulseMs;
        if (delta >= 8 && delta <= 64) {
          this.msPerTick =
            this.clockPulseCount < 2 ? delta : this.msPerTick * 0.78 + delta * 0.22;
        }
      }
      this.lastClockPulseMs = now;
      this.clockPulseCount += 1;
      const clockBpm =
        hasEventBpm && event.bpm !== undefined
          ? Math.round(event.bpm)
          : Math.max(40, Math.min(240, Math.round(60_000 / (Math.max(8, this.msPerTick) * 24))));
      if (this.clockPulseCount >= 3) {
        this.estimatedBpm = Math.max(40, Math.min(200, clockBpm));
        this.bpmEstimateConfidence = 8;
        this.syncStatusLabel = `CLK ${clockBpm} BPM`;
      }
      if (this.transportPlaying) {
        this.clockTicks += 1;
        this.currentStep = Math.floor(Math.max(0, this.clockTicks) / 6) % STEP_COUNT;
      }
    }
  }

  onCC(event: MidiCCEvent): void {
    if (event.cc === 1) {
      this.trailPersistence = 0.15 + event.value * 0.65;
    } else if (event.cc === 2) {
      this.compassSpinRate = 0.04 + event.value * 0.85;
    } else if (event.cc === 3) {
      this.strokeScale = 0.6 + event.value * 1.1;
    } else if (event.cc === 4) {
      const idx = Math.min(PALETTES.length - 1, Math.floor(event.value * PALETTES.length));
      if (idx !== this.paletteIdx) {
        this.paletteIdx = idx;
        this.needsClearPaper = true;
      }
    }
  }

  onTape(tape: TapeSnapshot): void {
    this.tapeSpeed = tape.speed;
    this.tapeAlteration = tape.alteration;
    this.tapeLoopActive = tape.loopActive;
  }

  onMuteChange(mutes: MuteSnapshot): void {
    const changed =
      this.drumsMuted !== mutes.drumsMuted || this.synthsMuted !== mutes.synthsMuted;
    this.drumsMuted = mutes.drumsMuted;
    this.synthsMuted = mutes.synthsMuted;

    if (mutes.drumsMuted) {
      this.kickEnergy = 0;
      this.kickDisp = 0;
      this.kickVel = 0;
      this.gridPulse = 0;
      this.zigzags.length = 0;
      this.stamps.length = 0;
      this.matrixEnergy.fill(0);
    }
    if (mutes.synthsMuted) {
      this.blooms.length = 0;
      this.bassAmp = 0.08;
      this.bassAmpVel = 0;
    }
    if (changed) {
      this.needsClearPaper = true;
    }
  }

  update(dt: number, elapsed: number): void {
    const safeDt = Math.min(0.05, Math.max(0, dt));
    const palette = PALETTES[this.paletteIdx];
    (this.scene.background as THREE.Color).set(palette.paper);

    if (this.transportPlaying) {
      const now = performance.now();
      if (this.isHardwareClockActive(now)) {
        const fracTick = Math.min(
          1.2,
          Math.max(0, (now - this.lastClockPulseMs) / Math.max(4, this.msPerTick)),
        );
        this.currentStep =
          Math.floor((Math.max(0, this.clockTicks) + fracTick + 0.25) / 6) % STEP_COUNT;
      } else if (this.gridAnchorMs > 0) {
        const bpm = this.bpmEstimateConfidence >= 2 ? this.estimatedBpm : this.fallbackBpm;
        const stepMs = 60_000 / Math.max(40, Math.min(200, bpm)) / 4;
        const elapsedSteps = Math.max(0, now - this.gridAnchorMs) / stepMs;
        this.currentStep = Math.floor(elapsedSteps) % STEP_COUNT;
      }
    }

    if (safeDt > 0.0001) {
      const dir = Math.abs(this.tapeSpeed) < 0.02 ? 0 : Math.sign(this.tapeSpeed);

      // Update damped springs & timers
      this.gridPulse = Math.max(0, this.gridPulse - safeDt * 3.2);
      this.kickEnergy = Math.max(0, this.kickEnergy - safeDt * 3.4);
      const kickForce = -240 * this.kickDisp - 22 * this.kickVel;
      this.kickVel += kickForce * safeDt;
      this.kickDisp = Math.max(-0.35, Math.min(1.4, this.kickDisp + this.kickVel * safeDt));

      const compassForce = 180 * (this.compassTarget - this.compassAngle) - 18 * this.compassVel;
      this.compassVel += compassForce * safeDt;
      this.compassAngle += this.compassVel * safeDt + this.compassSpinRate * dir * safeDt;

      const bassForce = -110 * (this.bassAmp - 0.08) - 12 * this.bassAmpVel;
      this.bassAmpVel += bassForce * safeDt;
      this.bassAmp = Math.max(0.03, Math.min(0.45, this.bassAmp + this.bassAmpVel * safeDt));
      this.bassPhase += safeDt * (1.8 + this.bassAmp * 6.5) * dir;

      for (let i = 0; i < this.matrixEnergy.length; i++) {
        if (this.matrixEnergy[i] > 0) {
          this.matrixEnergy[i] = Math.max(0, this.matrixEnergy[i] - safeDt * 1.85);
        }
      }

      for (let i = this.zigzags.length - 1; i >= 0; i--) {
        const z = this.zigzags[i];
        z.life += safeDt;
        z.x += z.vx * safeDt;
        z.y += z.vy * safeDt;
        if (z.life >= z.maxLife) this.zigzags.splice(i, 1);
      }

      for (let i = this.stamps.length - 1; i >= 0; i--) {
        const s = this.stamps[i];
        s.life += safeDt;
        s.x += s.vx * safeDt;
        s.angle += s.spin * safeDt;
        if (s.life >= s.maxLife) this.stamps.splice(i, 1);
      }

      for (let i = this.blooms.length - 1; i >= 0; i--) {
        const b = this.blooms[i];
        b.life += safeDt;
        b.radius += (b.targetRadius - b.radius) * Math.min(1, safeDt * 4.5);
        if (b.life >= b.maxLife) this.blooms.splice(i, 1);
      }

      for (const node of this.leadSlots) {
        if (!node.active) continue;
        node.age += safeDt;
        const f = 180 * (node.yTarget - node.yCurrent) - 22 * node.yVel;
        node.yVel += f * safeDt;
        node.yCurrent += node.yVel * safeDt;
      }

      for (const node of this.arpSlots) {
        if (!node.active) continue;
        node.age += safeDt;
        const f = 190 * (node.yTarget - node.yCurrent) - 22 * node.yVel;
        node.yVel += f * safeDt;
        node.yCurrent += node.yVel * safeDt;
      }
    }

    this.drawCanvas(elapsed, palette);
    this.texture.needsUpdate = true;
  }

  private drawCanvas(elapsed: number, palette: RisoPalette): void {
    const ctx = this.ctx;
    const w = this.canvasW;
    const h = this.canvasH;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const minDim = Math.min(w, h);

    if (this.needsClearPaper) {
      ctx.fillStyle = palette.paper;
      ctx.fillRect(0, 0, w, h);
      this.needsClearPaper = false;
    } else {
      // Crisp trail persistence fade so traces stay clean without ghost cobwebs
      const fadeAlpha = 1 - this.trailPersistence * 0.42;
      const [pr, pg, pb] = palette.paperRgb;
      ctx.fillStyle = `rgba(${pr}, ${pg}, ${pb}, ${fadeAlpha.toFixed(3)})`;
      ctx.fillRect(0, 0, w, h);
    }

    // 1. Ch 8 Risograph Chord Blooms (multiply on paper, screen on dark)
    if (!this.synthsMuted) {
      ctx.save();
      ctx.globalCompositeOperation = palette.isDark ? 'screen' : 'multiply';
      for (const b of this.blooms) {
        const t = b.life / b.maxLife;
        const alpha = Math.sin(Math.min(1, t) * Math.PI) * 0.36;
        if (alpha <= 0.005) continue;
        ctx.save();
        ctx.translate(b.x, b.y);
        ctx.rotate(b.angle);
        ctx.globalAlpha = alpha;
        ctx.fillStyle = palette.accents[b.colorIdx % palette.accents.length];
        if (b.isPill) {
          const rx = b.pillWidth * 0.5;
          const ry = b.radius * 0.52;
          ctx.beginPath();
          ctx.roundRect(-rx, -ry, rx * 2, ry * 2, ry);
          ctx.fill();
        } else {
          ctx.beginPath();
          ctx.arc(0, 0, b.radius, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
      ctx.restore();
    }

    // 2. Subtle 16x9 Tenori-On drafting dot matrix (faded softly into background) + Ch 3 Perc halos
    const padX = w * 0.08;
    const padY = h * 0.1;
    const spanX = w - padX * 2;
    const spanY = h - padY * 2;
    const gridScale = 1 + (this.drumsMuted ? 0 : this.gridPulse * 0.015);

    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(gridScale, gridScale);
    ctx.translate(-cx, -cy);

    for (let r = 0; r < MATRIX_ROWS; r++) {
      for (let c = 0; c < MATRIX_COLS; c++) {
        const idx = r * MATRIX_COLS + c;
        const x = padX + (c / (MATRIX_COLS - 1)) * spanX;
        const y = padY + (r / (MATRIX_ROWS - 1)) * spanY;
        const dx = c / (MATRIX_COLS - 1) - 0.5;
        const dy = r / (MATRIX_ROWS - 1) - 0.5;
        const distNorm = Math.min(1, Math.hypot(dx * 1.4, dy * 1.4));
        const breathe = 1.05 + Math.sin(elapsed * 1.4 + c * 0.35 + r * 0.5) * 0.22;
        const energy = this.matrixEnergy[idx];

        ctx.globalAlpha = Math.max(0.22, 1 - distNorm * 0.65);
        ctx.fillStyle = palette.dotColor;
        ctx.beginPath();
        ctx.arc(x, y, breathe, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;

        if (energy > 0.02 && !this.drumsMuted) {
          const color = palette.accents[this.matrixColor[idx] % palette.accents.length];
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.8 * this.strokeScale;
          ctx.globalAlpha = Math.min(1, energy);
          const rad = minDim * (0.012 + (1 - Math.min(1, energy * 0.6)) * 0.022);
          ctx.beginPath();
          ctx.arc(x, y, rad, 0, Math.PI * 2);
          ctx.stroke();

          // Crisp hairline tick crosshair
          const tick = rad + minDim * 0.009;
          ctx.beginPath();
          ctx.moveTo(x - tick, y);
          ctx.lineTo(x - rad * 0.65, y);
          ctx.moveTo(x + rad * 0.65, y);
          ctx.lineTo(x + tick, y);
          ctx.moveTo(x, y - tick);
          ctx.lineTo(x, y - rad * 0.65);
          ctx.moveTo(x, y + rad * 0.65);
          ctx.lineTo(x, y + tick);
          ctx.stroke();
          ctx.globalAlpha = 1;
        }
      }
    }
    ctx.restore();

    // 3. Delicate central architectural compass guide (rotates & snaps on Snare, gently breathes on Kick)
    const kickAccent = palette.accents[this.kickColorIdx % palette.accents.length];
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(this.compassAngle);
    ctx.strokeStyle = palette.guide;
    ctx.lineWidth = 1.2 * this.strokeScale;
    const compassR =
      minDim * (0.28 + (this.drumsMuted ? 0 : Math.max(-0.08, this.kickDisp) * 0.024));
    ctx.beginPath();
    ctx.arc(0, 0, compassR, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, compassR * 0.54, 0.25, Math.PI * 1.65);
    ctx.stroke();
    if (!this.drumsMuted && this.kickEnergy > 0.05) {
      ctx.strokeStyle = kickAccent;
      ctx.globalAlpha = 0.28 + this.kickEnergy * 0.55;
      ctx.lineWidth = (1.2 + this.kickEnergy * 1.1) * this.strokeScale;
    }
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * compassR * 0.85, Math.sin(a) * compassR * 0.85);
      ctx.lineTo(Math.cos(a) * compassR * 1.08, Math.sin(a) * compassR * 1.08);
      ctx.stroke();
    }
    ctx.restore();

    // 4. Ch 5 Bass: Multi-layered smooth harmonic sine/ribbon waves ("Light and Waves")
    if (!this.synthsMuted) {
      const waveBaseY = h * 0.78;
      const waveLeft = w * 0.06;
      const waveWidth = w * 0.88;
      const waveLayers = 3;
      for (let layer = 0; layer < waveLayers; layer++) {
        ctx.save();
        ctx.strokeStyle = palette.accents[(layer + 1) % palette.accents.length];
        ctx.lineWidth = (2.8 - layer * 0.65) * this.strokeScale;
        ctx.globalAlpha = 0.85 - layer * 0.2;
        ctx.beginPath();
        const steps = 96;
        for (let s = 0; s <= steps; s++) {
          const u = s / steps;
          const x = waveLeft + u * waveWidth;
          const env = Math.sin(u * Math.PI);
          const y =
            waveBaseY +
            (layer - 1) * minDim * 0.018 +
            Math.sin(u * Math.PI * 2 * this.bassWavelength - this.bassPhase + layer * 0.7) *
              h *
              this.bassAmp *
              0.34 *
              env +
            Math.cos(u * Math.PI * 5 + elapsed * 1.3 + layer) * minDim * 0.008;
          if (s === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.restore();
      }
    }

    if (!this.drumsMuted) {
      // 5. Ch 1 Kick: Clean architectural outer registration frame & corner brackets (keeps center clear)
      const fx0 = padX * 0.46;
      const fy0 = padY * 0.46;
      const kOff = Math.max(-0.2, this.kickDisp) * minDim * 0.015;
      const x0 = fx0 - kOff;
      const y0 = fy0 - kOff;
      const x1 = w - fx0 + kOff;
      const y1 = h - fy0 + kOff;
      const arm = minDim * (0.034 + this.kickEnergy * 0.016);
      const tickLen = minDim * (0.01 + this.kickEnergy * 0.02);

      ctx.save();
      // Faint persistent guide brackets + cardinal ticks
      ctx.strokeStyle = palette.guide;
      ctx.globalAlpha = 0.32;
      ctx.lineWidth = 1.1 * this.strokeScale;
      ctx.beginPath();
      // Corners
      ctx.moveTo(x0, y0 + arm);
      ctx.lineTo(x0, y0);
      ctx.lineTo(x0 + arm, y0);
      ctx.moveTo(x1 - arm, y0);
      ctx.lineTo(x1, y0);
      ctx.lineTo(x1, y0 + arm);
      ctx.moveTo(x0, y1 - arm);
      ctx.lineTo(x0, y1);
      ctx.lineTo(x0 + arm, y1);
      ctx.moveTo(x1 - arm, y1);
      ctx.lineTo(x1, y1);
      ctx.lineTo(x1, y1 - arm);
      // Cardinal midpoint ticks
      ctx.moveTo(cx, y0);
      ctx.lineTo(cx, y0 + tickLen);
      ctx.moveTo(cx, y1);
      ctx.lineTo(cx, y1 - tickLen);
      ctx.moveTo(x0, cy);
      ctx.lineTo(x0 + tickLen, cy);
      ctx.moveTo(x1, cy);
      ctx.lineTo(x1 - tickLen, cy);
      ctx.stroke();

      if (this.kickEnergy > 0.02) {
        // Hairline outer frame on Kick
        ctx.strokeStyle = kickAccent;
        ctx.globalAlpha = Math.min(0.42, this.kickEnergy * 0.38);
        ctx.lineWidth = (1.0 + this.kickEnergy * 0.7) * this.strokeScale;
        ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);

        // Bold accented corner brackets + cardinal ticks on Kick
        ctx.globalAlpha = Math.min(0.92, 0.25 + this.kickEnergy * 0.68);
        ctx.lineWidth = (1.6 + this.kickEnergy * 1.4) * this.strokeScale;
        ctx.beginPath();
        ctx.moveTo(x0, y0 + arm);
        ctx.lineTo(x0, y0);
        ctx.lineTo(x0 + arm, y0);
        ctx.moveTo(x1 - arm, y0);
        ctx.lineTo(x1, y0);
        ctx.lineTo(x1, y0 + arm);
        ctx.moveTo(x0, y1 - arm);
        ctx.lineTo(x0, y1);
        ctx.lineTo(x0 + arm, y1);
        ctx.moveTo(x1 - arm, y1);
        ctx.lineTo(x1, y1);
        ctx.lineTo(x1, y1 - arm);
        ctx.moveTo(cx, y0);
        ctx.lineTo(cx, y0 + tickLen);
        ctx.moveTo(cx, y1);
        ctx.lineTo(cx, y1 - tickLen);
        ctx.moveTo(x0, cy);
        ctx.lineTo(x0 + tickLen, cy);
        ctx.moveTo(x1, cy);
        ctx.lineTo(x1 - tickLen, cy);
        ctx.stroke();
      }

      if (this.kickEnergy > 0.04) {
        const sq = minDim * (0.0032 + this.kickEnergy * 0.0028);
        const inset = minDim * 0.011;
        ctx.fillStyle = kickAccent;
        ctx.globalAlpha = Math.min(0.9, 0.25 + this.kickEnergy * 0.65);
        for (const [sx, sy] of [
          [x0 + inset, y0 + inset],
          [x1 - inset, y0 + inset],
          [x0 + inset, y1 - inset],
          [x1 - inset, y1 - inset],
        ]) {
          ctx.fillRect(sx - sq * 0.5, sy - sq * 0.5, sq, sq);
        }
      }
      ctx.restore();

      // 6. Ch 2 Snare: Crisp diagonal zig-zag architectural bars ("Kira Kira Zig Zag")
      for (const z of this.zigzags) {
        const fade = Math.max(0, 1 - z.life / z.maxLife);
        ctx.save();
        ctx.translate(z.x, z.y);
        ctx.rotate(z.angle);
        ctx.strokeStyle = palette.accents[z.colorIdx % palette.accents.length];
        ctx.lineWidth = z.lineWidth;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'miter';
        ctx.globalAlpha = fade;
        ctx.beginPath();
        const halfLen = z.length * 0.5;
        for (let i = 0; i <= z.segments; i++) {
          const px = -halfLen + (i / z.segments) * z.length;
          const py = (i % 2 === 0 ? -1 : 1) * z.amp * fade;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
        ctx.restore();
      }

      // 7. Ch 4 Sample: Rotating Bauhaus split semi-circle / wedge stamps
      for (const s of this.stamps) {
        const t = s.life / s.maxLife;
        const alpha = Math.sin(Math.min(1, t) * Math.PI) * 0.9;
        ctx.save();
        ctx.translate(s.x, s.y);
        ctx.rotate(s.angle);
        ctx.globalAlpha = alpha;
        const accent = palette.accents[s.colorIdx % palette.accents.length];

        if (s.kind === 0) {
          ctx.fillStyle = accent;
          ctx.beginPath();
          ctx.arc(0, 0, s.size, 0, Math.PI);
          ctx.closePath();
          ctx.fill();
          ctx.strokeStyle = palette.ink;
          ctx.lineWidth = 2 * this.strokeScale;
          ctx.beginPath();
          ctx.arc(0, 0, s.size, Math.PI, Math.PI * 2);
          ctx.stroke();
        } else if (s.kind === 1) {
          ctx.fillStyle = accent;
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.arc(0, 0, s.size, 0, Math.PI * 1.5);
          ctx.closePath();
          ctx.fill();
        } else {
          ctx.strokeStyle = accent;
          ctx.lineWidth = 2.6 * this.strokeScale;
          ctx.beginPath();
          ctx.arc(0, 0, s.size * 0.85, 0, Math.PI * 2);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(-s.size, 0);
          ctx.lineTo(s.size, 0);
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // Subtle 16-step OP-Z horizontal tick rail (step 0 leftmost .. step 15 rightmost)
    ctx.save();
    for (let i = 0; i < STEP_COUNT; i++) {
      const tx = padX + (i / (STEP_COUNT - 1)) * spanX;
      const isNow = this.transportPlaying && i === this.currentStep;
      ctx.strokeStyle = isNow ? palette.accents[0] : palette.guide;
      ctx.globalAlpha = isNow ? 0.72 : 0.32;
      ctx.lineWidth = (isNow ? 1.8 : 1.0) * this.strokeScale;
      ctx.beginPath();
      ctx.moveTo(tx, h * 0.715);
      ctx.lineTo(tx, h * 0.715 + (isNow ? 8 : 4));
      ctx.stroke();
    }
    ctx.restore();

    if (!this.synthsMuted) {
      const activeLead = this.leadSlots.filter((s) => s.active);
      const activeArp = this.arpSlots.filter((s) => s.active);

      // Whisper-thin vertical harmonic tie-lines ONLY where Lead & Arp share the exact same step column
      ctx.save();
      ctx.strokeStyle = palette.guide;
      ctx.lineWidth = 1.0 * this.strokeScale;
      ctx.globalAlpha = 0.45;
      for (let i = 0; i < STEP_COUNT; i++) {
        const leadSlot = this.leadSlots[i];
        const arpSlot = this.arpSlots[i];
        if (!leadSlot.active || !arpSlot.active) continue;
        const px = padX + (i / (STEP_COUNT - 1)) * spanX;
        ctx.beginPath();
        ctx.moveTo(px, leadSlot.yCurrent * h);
        ctx.lineTo(px, arpSlot.yCurrent * h);
        ctx.stroke();
      }
      ctx.restore();

      // 8. Ch 6 Lead: Clean straight 16-step polygraph trace & solid circular pins
      if (activeLead.length > 0) {
        ctx.save();
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        if (activeLead.length > 1) {
          ctx.strokeStyle = palette.ink;
          ctx.lineWidth = 2.1 * this.strokeScale;
          ctx.globalAlpha = 0.86;
          ctx.beginPath();
          for (let i = 0; i < activeLead.length; i++) {
            const slot = activeLead[i];
            const px = padX + (slot.step / (STEP_COUNT - 1)) * spanX;
            const py = slot.yCurrent * h;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.stroke();
        }

        for (const slot of activeLead) {
          const px = padX + (slot.step / (STEP_COUNT - 1)) * spanX;
          const py = slot.yCurrent * h;
          const fresh = Math.max(0, 1 - slot.age * 0.45);
          const accent = palette.accents[slot.colorIdx % palette.accents.length];
          const pinR = minDim * (0.0055 + fresh * 0.0065);
          ctx.globalAlpha = 0.94;
          ctx.fillStyle = fresh > 0.2 ? accent : palette.ink;
          ctx.beginPath();
          ctx.arc(px, py, pinR, 0, Math.PI * 2);
          ctx.fill();

          if (slot.age < 0.28) {
            const ringT = slot.age / 0.28;
            ctx.save();
            ctx.strokeStyle = accent;
            ctx.globalAlpha = (1 - ringT) * 0.72;
            ctx.lineWidth = (2.0 - ringT * 1.1) * this.strokeScale;
            ctx.beginPath();
            ctx.arc(px, py, pinR * (1.2 + ringT * 2.0), 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
          }
        }
        ctx.restore();
      }

      // 9. Ch 7 Arp: Companion straight dashed 16-step polygraph trace & clean paper-cored ringed pins
      if (activeArp.length > 0) {
        ctx.save();
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        if (activeArp.length > 1) {
          const lastArpColor = activeArp[activeArp.length - 1]?.colorIdx ?? 1;
          ctx.strokeStyle = palette.accents[(lastArpColor + 1) % palette.accents.length];
          ctx.lineWidth = 1.8 * this.strokeScale;
          ctx.globalAlpha = 0.85;
          ctx.setLineDash([8 * this.strokeScale, 5 * this.strokeScale]);
          ctx.beginPath();
          for (let i = 0; i < activeArp.length; i++) {
            const slot = activeArp[i];
            const px = padX + (slot.step / (STEP_COUNT - 1)) * spanX;
            const py = slot.yCurrent * h;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.stroke();
          ctx.setLineDash([]);
        }

        for (const slot of activeArp) {
          const px = padX + (slot.step / (STEP_COUNT - 1)) * spanX;
          const py = slot.yCurrent * h;
          const fresh = Math.max(0, 1 - slot.age * 0.45);
          const accent = palette.accents[(slot.colorIdx + 1) % palette.accents.length];
          const pinR = minDim * (0.006 + fresh * 0.0065);

          ctx.globalAlpha = 1;
          ctx.fillStyle = palette.paper;
          ctx.beginPath();
          ctx.arc(px, py, pinR, 0, Math.PI * 2);
          ctx.fill();

          ctx.globalAlpha = 0.94;
          ctx.strokeStyle = fresh > 0.15 ? accent : palette.ink;
          ctx.lineWidth = 1.9 * this.strokeScale;
          ctx.beginPath();
          ctx.arc(px, py, pinR, 0, Math.PI * 2);
          ctx.stroke();

          if (fresh > 0.25) {
            ctx.fillStyle = accent;
            ctx.beginPath();
            ctx.arc(px, py, pinR * 0.4, 0, Math.PI * 2);
            ctx.fill();
          }

          if (slot.age < 0.28) {
            const ringT = slot.age / 0.28;
            ctx.save();
            ctx.strokeStyle = accent;
            ctx.globalAlpha = (1 - ringT) * 0.72;
            ctx.lineWidth = (2.0 - ringT * 1.1) * this.strokeScale;
            ctx.beginPath();
            ctx.arc(px, py, pinR * (1.25 + ringT * 2.1), 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
          }
        }
        ctx.restore();
      }
    }

    // 10. Subtle Tape Ch 11 drafting margin indicator & discrete sync badge
    if (this.tapeAlteration > 0.04 || this.tapeLoopActive || Math.abs(this.tapeSpeed - 1.0) > 0.04) {
      ctx.save();
      ctx.font = `600 ${Math.round(minDim * 0.02)}px monospace`;
      ctx.fillStyle = palette.ink;
      ctx.globalAlpha = 0.55;
      const tapeTag = this.tapeLoopActive
        ? `LOOP ${this.tapeSpeed.toFixed(1)}x`
        : this.tapeSpeed < 0
          ? `REV ${this.tapeSpeed.toFixed(1)}x`
          : Math.abs(this.tapeSpeed) < 0.05
            ? 'TAPE STOP'
            : `TAPE ${this.tapeSpeed.toFixed(1)}x`;
      ctx.fillText(tapeTag, padX, h - padY * 0.35);
      ctx.restore();
    }

    ctx.save();
    ctx.font = `600 ${Math.round(minDim * 0.017)}px monospace`;
    ctx.fillStyle = palette.ink;
    ctx.globalAlpha = 0.45;
    ctx.textAlign = 'right';
    ctx.fillText(this.syncStatusLabel, w - padX, h - padY * 0.35);
    ctx.restore();
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.texture.dispose();
  }
}
