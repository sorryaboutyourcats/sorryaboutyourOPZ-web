import type { OpzMidiBus } from '../midi/OpzMidiBus';
import {
  DRUM_MUTE_PUNCH_IN_NOTE,
  PUNCH_IN_BY_NOTE,
  PUNCH_IN_CHANNEL,
  SYNTH_MUTE_PUNCH_IN_NOTE,
} from '../midi/opzMapping';
import type { EffectId, MidiNoteEvent, MuteSnapshot } from '../midi/types';

export interface TubeState {
  enabled: boolean;
  bleeding: number;
  fringing: number;
  scanline: number;
}

export interface BinaryState {
  enabled: boolean;
  opacity: number;
  ditherScale: number;
}

export interface BloomState {
  enabled: boolean;
  threshold: number;
  softKnee: number;
  radius: number;
  intensity: number;
}

export interface AnalogGlitchState {
  enabled: boolean;
  scanLineJitter: number;
  verticalJump: number;
  horizontalShake: number;
  colorDrift: number;
}

export interface DigitalGlitchState {
  enabled: boolean;
  intensity: number;
}

export interface MirrorState {
  enabled: boolean;
  repeat: number;
  offset: number;
  roll: number;
  symmetry: boolean;
}

export interface MotionState {
  enabled: boolean;
  frameBlending: number;
}

export interface RampState {
  enabled: boolean;
  color1: [number, number, number];
  color2: [number, number, number];
  angle: number;
  opacity: number;
}

export interface VignetteState {
  enabled: boolean;
  falloff: number;
}

export interface GlitchEffectState {
  enabled: boolean;
  intensity: number;
  flipIntensity: number;
  colorIntensity: number;
}

export interface DegradeState {
  enabled: boolean;
  resolutionBits: number;
  colorBits: number;
}

export interface AsciiState {
  enabled: boolean;
  blendRatio: number;
  scaleFactor: number;
}

export interface HalftoneState {
  enabled: boolean;
  pointSize: number;
  frequency: number;
  angles: [number, number, number];
  monochrome: boolean;
  invert: boolean;
}

export interface PhotomaticState {
  enabled: boolean;
  hue: number;
  saturation: number;
  brightness: number;
  contrast: number;
  invert: boolean;
  mirrorX: boolean;
  mirrorY: boolean;
  zoom: number;
}

interface StackEntry {
  note: number;
  velocity: number;
}

function lerpRgb(
  a: [number, number, number],
  b: [number, number, number],
  t: number,
): [number, number, number] {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

export class FxState {
  readonly tube: TubeState = {
    enabled: false,
    bleeding: 0,
    fringing: 0,
    scanline: 0.5,
  };

  readonly binary: BinaryState = {
    enabled: false,
    opacity: 1,
    ditherScale: 1,
  };

  readonly bloom: BloomState = {
    enabled: false,
    threshold: 0.5,
    softKnee: 1.0,
    radius: 3.5,
    intensity: 0.5,
  };

  readonly analogGlitch: AnalogGlitchState = {
    enabled: false,
    scanLineJitter: 0.248,
    verticalJump: 0,
    horizontalShake: 0,
    colorDrift: 0.07,
  };

  readonly digitalGlitch: DigitalGlitchState = {
    enabled: false,
    intensity: 0.122,
  };

  readonly mirror: MirrorState = {
    enabled: false,
    repeat: 2,
    offset: 45,
    roll: 0,
    symmetry: true,
  };

  readonly motion: MotionState = {
    enabled: false,
    frameBlending: 1,
  };

  readonly ramp: RampState = {
    enabled: false,
    color1: [0, 0, 1],
    color2: [1, 0, 0],
    angle: 90,
    opacity: 1,
  };

  readonly vignette: VignetteState = {
    enabled: false,
    falloff: 0.427,
  };

  readonly glitchEffect: GlitchEffectState = {
    enabled: false,
    intensity: 0,
    flipIntensity: 0,
    colorIntensity: 0.42,
  };

  readonly degrade: DegradeState = {
    enabled: false,
    resolutionBits: 4,
    colorBits: 8,
  };

  readonly ascii: AsciiState = {
    enabled: false,
    blendRatio: 1,
    scaleFactor: 2.77,
  };

  readonly halftone: HalftoneState = {
    enabled: false,
    pointSize: 1,
    frequency: 46.1,
    angles: [75, 45, 15],
    monochrome: false,
    invert: false,
  };

  readonly photomatic: PhotomaticState = {
    enabled: false,
    hue: 0.5,
    saturation: 0.5,
    brightness: 0.5,
    contrast: 0.5,
    invert: false,
    mirrorX: false,
    mirrorY: false,
    zoom: 1,
  };

  private activeNotes = new Set<number>();
  private latchedNotes = new Set<number>();
  private stacks: Record<EffectId, StackEntry[]> = {
    tube: [],
    binary: [],
    bloom: [],
    analogGlitch: [],
    digitalGlitch: [],
    mirror: [],
    motion: [],
    ramp: [],
    vignette: [],
    glitchEffect: [],
    degrade: [],
    ascii: [],
    halftone: [],
    photomatic: [],
  };

  private rampAnimTime = 0;
  private rampAnimSpeed = 0.5;
  private rampColor1From: [number, number, number] = [1, 0.28, 0.98];
  private rampColor1To: [number, number, number] = [0.9, 0.9, 0.9];
  private rampColor2From: [number, number, number] = [0, 0.62, 1];
  private rampColor2To: [number, number, number] = [0.68, 1, 0];

  private listeners = new Set<() => void>();
  private unsubscribeMidi: () => void;

  constructor(midiBus: OpzMidiBus) {
    this.unsubscribeMidi = midiBus.onNote((ev) => this.handleNote(ev));
  }

  private handleNote(ev: MidiNoteEvent): void {
    if (ev.channel !== PUNCH_IN_CHANNEL) return;
    const mapping = PUNCH_IN_BY_NOTE.get(ev.note);
    if (!mapping) return;

    if (ev.type === 'noteon') {
      this.activeNotes.add(ev.note);
      for (const effId of mapping.effectIds) {
        const stack = this.stacks[effId].filter((entry) => entry.note !== ev.note);
        stack.push({ note: ev.note, velocity: ev.velocity });
        this.stacks[effId] = stack;
        this.applyEffectFromStack(effId, true);
      }
      this.notify();
    } else {
      if (this.latchedNotes.has(ev.note)) return;
      this.releaseNoteInternal(ev.note);
    }
  }

  private releaseNoteInternal(note: number): void {
    const mapping = PUNCH_IN_BY_NOTE.get(note);
    if (!mapping) return;
    this.activeNotes.delete(note);
    this.latchedNotes.delete(note);
    for (const effId of mapping.effectIds) {
      this.stacks[effId] = this.stacks[effId].filter((entry) => entry.note !== note);
      this.applyEffectFromStack(effId, false);
    }
    this.notify();
  }

  setNoteLatched(note: number, latched: boolean): void {
    if (latched) {
      this.latchedNotes.add(note);
    } else {
      this.latchedNotes.delete(note);
    }
  }

  isNoteLatched(note: number): boolean {
    return this.latchedNotes.has(note);
  }

  isNoteActive(note: number): boolean {
    return this.activeNotes.has(note);
  }

  getActiveNotes(): ReadonlySet<number> {
    return this.activeNotes;
  }

  isDrumsMuted(): boolean {
    return this.activeNotes.has(DRUM_MUTE_PUNCH_IN_NOTE);
  }

  isSynthsMuted(): boolean {
    return this.activeNotes.has(SYNTH_MUTE_PUNCH_IN_NOTE);
  }

  isChannelMuted(channel: number): boolean {
    if (channel >= 1 && channel <= 4) return this.isDrumsMuted();
    if (channel >= 5 && channel <= 8) return this.isSynthsMuted();
    return false;
  }

  getMuteSnapshot(): MuteSnapshot {
    return {
      drumsMuted: this.isDrumsMuted(),
      synthsMuted: this.isSynthsMuted(),
    };
  }

  private applyEffectFromStack(effectId: EffectId, isNoteOn: boolean): void {
    const stack = this.stacks[effectId];
    if (stack.length === 0) {
      this[effectId].enabled = false;
      return;
    }

    const top = stack[stack.length - 1];
    const mapping = PUNCH_IN_BY_NOTE.get(top.note);
    if (!mapping) return;

    const p = mapping.params;
    switch (effectId) {
      case 'tube': {
        this.tube.enabled = true;
        if (p.tube) {
          this.tube.fringing = p.tube.fringing;
          this.tube.bleeding = p.tube.bleeding;
          this.tube.scanline = p.tube.scanline ?? 0.5;
        }
        break;
      }
      case 'binary': {
        this.binary.enabled = true;
        if (p.binary) {
          this.binary.opacity = p.binary.opacity;
          this.binary.ditherScale = p.binary.ditherScale;
        }
        break;
      }
      case 'bloom': {
        this.bloom.enabled = true;
        if (p.bloom) {
          this.bloom.intensity = p.bloom.intensity;
          this.bloom.radius = p.bloom.radius;
        }
        break;
      }
      case 'analogGlitch': {
        this.analogGlitch.enabled = true;
        if (p.analogGlitch) {
          this.analogGlitch.scanLineJitter = p.analogGlitch.scanLineJitter;
          this.analogGlitch.colorDrift = p.analogGlitch.colorDrift;
          this.analogGlitch.verticalJump = p.analogGlitch.verticalJump;
        }
        break;
      }
      case 'digitalGlitch': {
        this.digitalGlitch.enabled = true;
        if (p.digitalGlitch) {
          this.digitalGlitch.intensity = p.digitalGlitch.intensity;
        }
        break;
      }
      case 'mirror': {
        this.mirror.enabled = true;
        if (p.mirror) {
          this.mirror.repeat = p.mirror.repeat;
          this.mirror.offset = p.mirror.offset;
          this.mirror.symmetry = p.mirror.symmetry;
        }
        break;
      }
      case 'motion': {
        this.motion.enabled = true;
        if (p.motion) {
          this.motion.frameBlending = p.motion.frameBlending;
        }
        break;
      }
      case 'ramp': {
        this.ramp.enabled = true;
        if (p.ramp) {
          this.rampAnimSpeed = p.ramp.speed;
          this.rampColor1From = p.ramp.color1From;
          this.rampColor1To = p.ramp.color1To;
          this.rampColor2From = p.ramp.color2From;
          this.rampColor2To = p.ramp.color2To;
          if (isNoteOn) {
            this.rampAnimTime = 0;
          }
          const t = Math.max(0, Math.min(1, this.rampAnimTime));
          this.ramp.color1 = lerpRgb(this.rampColor1From, this.rampColor1To, t);
          this.ramp.color2 = lerpRgb(this.rampColor2From, this.rampColor2To, t);
        }
        break;
      }
      case 'vignette': {
        this.vignette.enabled = true;
        if (p.vignette) {
          const vel = p.vignette.velocityScaled ? top.velocity : 1;
          this.vignette.falloff = p.vignette.falloff * vel;
        }
        break;
      }
      case 'glitchEffect': {
        this.glitchEffect.enabled = true;
        if (p.glitchEffect) {
          this.glitchEffect.colorIntensity = p.glitchEffect.colorIntensity;
          this.glitchEffect.intensity = p.glitchEffect.intensity;
          this.glitchEffect.flipIntensity = p.glitchEffect.flipIntensity;
        }
        break;
      }
      case 'degrade': {
        this.degrade.enabled = true;
        if (p.degrade) {
          this.degrade.colorBits = p.degrade.colorBits;
          this.degrade.resolutionBits = p.degrade.resolutionBits;
        }
        break;
      }
      case 'ascii': {
        this.ascii.enabled = true;
        if (p.ascii) {
          this.ascii.scaleFactor = p.ascii.scaleFactor;
          this.ascii.blendRatio = p.ascii.blendRatio;
        }
        break;
      }
      case 'halftone': {
        this.halftone.enabled = true;
        if (p.halftone) {
          this.halftone.pointSize = p.halftone.pointSize;
          this.halftone.frequency = p.halftone.frequency;
          this.halftone.angles = p.halftone.angles;
        }
        break;
      }
      case 'photomatic': {
        this.photomatic.enabled = true;
        if (p.photomatic) {
          this.photomatic.hue = p.photomatic.hue;
          this.photomatic.saturation = p.photomatic.saturation;
        }
        break;
      }
    }
  }

  update(dt: number): void {
    if (this.ramp.enabled) {
      this.rampAnimTime = Math.min(1, this.rampAnimTime + dt * this.rampAnimSpeed);
      this.ramp.color1 = lerpRgb(
        this.rampColor1From,
        this.rampColor1To,
        this.rampAnimTime,
      );
      this.ramp.color2 = lerpRgb(
        this.rampColor2From,
        this.rampColor2To,
        this.rampAnimTime,
      );
    }
  }

  hasAnyEnabled(): boolean {
    return (
      this.tube.enabled ||
      this.binary.enabled ||
      this.bloom.enabled ||
      this.analogGlitch.enabled ||
      this.digitalGlitch.enabled ||
      this.mirror.enabled ||
      this.motion.enabled ||
      this.ramp.enabled ||
      this.vignette.enabled ||
      this.glitchEffect.enabled ||
      this.degrade.enabled ||
      this.ascii.enabled ||
      this.halftone.enabled ||
      this.photomatic.enabled
    );
  }

  resetAll(): void {
    this.activeNotes.clear();
    this.latchedNotes.clear();
    (Object.keys(this.stacks) as EffectId[]).forEach((k) => {
      this.stacks[k] = [];
      this[k].enabled = false;
    });
    this.notify();
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const l of this.listeners) l();
  }

  dispose(): void {
    this.unsubscribeMidi();
    this.listeners.clear();
  }
}
