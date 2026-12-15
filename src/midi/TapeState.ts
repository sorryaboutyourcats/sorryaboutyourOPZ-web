import type { OpzMidiBus } from './OpzMidiBus';
import { TAPE_CHANNEL } from './opzMapping';
import type { MidiCCEvent, MidiNoteEvent, MidiPitchBendEvent, TapeSnapshot } from './types';

export type TapePreset = 'clean' | 'half' | 'double' | 'stop' | 'reverse';

export class TapeState {
  private heldNotes = new Map<number, number>();
  private coarseSpeed = 1.0;
  private fineSpeed = 1.0;
  private pitchBendDelta = 0;
  private filter = 0.5;
  private resonance = 0.0;
  private activityPulse = 0;

  private loopActive = false;
  private loopLengthSec = 0.25;
  private loopAnchor = 0;
  private loopCursor = 0;
  private tapeElapsed = 0;
  private smoothedAlteration = 0;

  private lastEventText = 'Clean (1.0×)';
  private presetName: string | null = null;

  private listeners = new Set<(snapshot: TapeSnapshot) => void>();
  private unsubNote: () => void;
  private unsubCC: () => void;
  private unsubBend: () => void;

  constructor(midiBus: OpzMidiBus) {
    this.unsubNote = midiBus.onNote((ev) => this.handleNote(ev));
    this.unsubCC = midiBus.onCC((ev) => this.handleCC(ev));
    this.unsubBend = midiBus.onPitchBend((ev) => this.handlePitchBend(ev));
  }

  private handleNote(ev: MidiNoteEvent): void {
    if (ev.channel !== TAPE_CHANNEL) return;

    if (ev.type === 'noteon') {
      this.heldNotes.set(ev.note, ev.velocity);
      const lenNorm = (ev.note % 12) / 11;
      this.loopLengthSec = 0.08 + lenNorm * 0.48;
      if (!this.loopActive) {
        this.loopAnchor = this.tapeElapsed;
        this.loopCursor = 0;
      }
      this.loopActive = true;
      this.activityPulse = 1.0;
      this.presetName = null;
      this.lastEventText = `Loop note ${ev.note} (${Math.round(this.loopLengthSec * 1000)}ms)`;
      this.notify();
    } else {
      this.heldNotes.delete(ev.note);
      if (this.heldNotes.size === 0) {
        this.loopActive = false;
        this.loopCursor = 0;
        this.lastEventText = this.describeCurrentState();
        this.notify();
      }
    }
  }

  private handleCC(ev: MidiCCEvent): void {
    if (ev.channel !== TAPE_CHANNEL) return;
    this.presetName = null;

    if (ev.cc === 1) {
      // OP-Z Tape CC 1 (Speed Coarse): 0 = 1x, 0..0.5 = 1x..2x, 0.5..1.0 = 2x..0x (stop)
      if (ev.value <= 0.5) {
        this.coarseSpeed = 1.0 + (ev.value / 0.5) * 1.0;
      } else {
        this.coarseSpeed = Math.max(0, 2.0 * (1.0 - (ev.value - 0.5) / 0.5));
      }
      this.activityPulse = Math.max(this.activityPulse, 0.75);
      this.lastEventText = `Speed coarse ${this.coarseSpeed.toFixed(2)}×`;
    } else if (ev.cc === 2) {
      // OP-Z Tape CC 2 (Speed Fine): 0.5 = 1x, <0.5 slows/reverses, >0.5 speeds up
      if (ev.value < 0.25) {
        // 0.0 -> -1.0x reverse, 0.25 -> 0.5x half
        this.fineSpeed = -1.0 + (ev.value / 0.25) * 1.5;
      } else if (ev.value <= 0.5) {
        this.fineSpeed = 0.5 + ((ev.value - 0.25) / 0.25) * 0.5;
      } else {
        this.fineSpeed = 1.0 + ((ev.value - 0.5) / 0.5) * 1.0;
      }
      this.activityPulse = Math.max(this.activityPulse, 0.75);
      this.lastEventText = `Speed fine ${this.fineSpeed.toFixed(2)}×`;
    } else if (ev.cc === 3) {
      this.filter = ev.value;
      this.activityPulse = Math.max(this.activityPulse, 0.65);
      this.lastEventText = `Filter ${Math.round(ev.value * 100)}%`;
    } else if (ev.cc === 4) {
      this.resonance = ev.value;
      this.activityPulse = Math.max(this.activityPulse, 0.65);
      this.lastEventText = `Resonance ${Math.round(ev.value * 100)}%`;
    } else {
      // Any other Tape track CC (track level, sends, step params, etc.)
      this.activityPulse = Math.max(this.activityPulse, 0.6);
      this.lastEventText = `CC ${ev.cc} → ${Math.round(ev.value * 127)}`;
    }
    this.notify();
  }

  private handlePitchBend(ev: MidiPitchBendEvent): void {
    if (ev.channel !== TAPE_CHANNEL) return;
    this.presetName = null;
    this.pitchBendDelta = ev.value * 0.85;
    this.activityPulse = Math.max(this.activityPulse, 0.85);
    this.lastEventText = `Scrub ${ev.value >= 0 ? '+' : ''}${Math.round(ev.value * 100)}%`;
    this.notify();
  }

  setVirtualPreset(preset: TapePreset): void {
    this.pitchBendDelta = 0;
    this.activityPulse = 1.0;
    if (preset === 'clean') {
      this.coarseSpeed = 1.0;
      this.fineSpeed = 1.0;
      this.filter = 0.5;
      this.resonance = 0.0;
      this.loopActive = false;
      this.heldNotes.clear();
      this.presetName = null;
      this.activityPulse = 0;
      this.smoothedAlteration = 0;
      this.lastEventText = 'Clean (1.0×)';
    } else if (preset === 'half') {
      this.coarseSpeed = 1.0;
      this.fineSpeed = 0.5;
      this.filter = 0.34;
      this.resonance = 0.25;
      this.presetName = '0.5× HALF';
      this.lastEventText = 'Half speed (0.5×)';
    } else if (preset === 'double') {
      this.coarseSpeed = 1.0;
      this.fineSpeed = 2.0;
      this.filter = 0.68;
      this.resonance = 0.22;
      this.presetName = '2.0× FAST';
      this.lastEventText = 'Double speed (2.0×)';
    } else if (preset === 'stop') {
      this.coarseSpeed = 0.0;
      this.fineSpeed = 1.0;
      this.filter = 0.24;
      this.resonance = 0.35;
      this.presetName = 'STOP 0.0×';
      this.lastEventText = 'Tape Stop (0.0×)';
    } else if (preset === 'reverse') {
      this.coarseSpeed = 1.0;
      this.fineSpeed = -1.0;
      this.filter = 0.42;
      this.resonance = 0.3;
      this.presetName = 'REV -1.0×';
      this.lastEventText = 'Reverse (-1.0×)';
    }
    this.notify();
  }

  setVirtualLoop(active: boolean): void {
    if (active) {
      this.heldNotes.set(60, 1);
      this.loopLengthSec = 0.22;
      this.loopAnchor = this.tapeElapsed;
      this.loopCursor = 0;
      this.loopActive = true;
      this.activityPulse = 1.0;
      this.lastEventText = 'Loop 220ms';
    } else {
      this.heldNotes.clear();
      this.loopActive = false;
      this.loopCursor = 0;
      this.lastEventText = this.describeCurrentState();
    }
    this.notify();
  }

  reset(): void {
    this.setVirtualPreset('clean');
  }

  private getEffectiveSpeed(): number {
    const base = this.coarseSpeed * this.fineSpeed;
    const combined = base + this.pitchBendDelta;
    return Math.max(-1.6, Math.min(2.2, combined));
  }

  private computeTargetAlteration(speed: number): number {
    const speedDelta = Math.min(1, Math.abs(speed - 1.0) * 0.9);
    const filterDelta = Math.abs(this.filter - 0.5) * 1.4;
    const resDelta = this.resonance * 0.85;
    const loopBoost = this.loopActive ? 0.68 : 0;
    return Math.max(
      0,
      Math.min(1, Math.max(speedDelta, loopBoost) * 0.82 + filterDelta * 0.35 + resDelta * 0.4 + this.activityPulse * 0.25),
    );
  }

  private describeCurrentState(): string {
    const spd = this.getEffectiveSpeed();
    if (this.loopActive) return `LOOP ${spd.toFixed(1)}×`;
    if (this.presetName) return this.presetName;
    if (Math.abs(spd - 1.0) > 0.04) {
      if (Math.abs(spd) < 0.04) return 'STOP 0.0×';
      if (spd < 0) return `REV ${spd.toFixed(1)}×`;
      return `SPEED ${spd.toFixed(1)}×`;
    }
    if (Math.abs(this.filter - 0.5) > 0.06 || this.resonance > 0.06) {
      return 'TAPE FX';
    }
    return 'CLEAN 1.0×';
  }

  update(dt: number): { sceneDt: number; tapeElapsed: number; snapshot: TapeSnapshot } {
    const speed = this.getEffectiveSpeed();
    const prevPulseActive = this.activityPulse > 0.05;
    this.activityPulse = Math.max(0, this.activityPulse - dt * 1.8);

    const targetAlt = this.computeTargetAlteration(speed);
    this.smoothedAlteration += (targetAlt - this.smoothedAlteration) * Math.min(1, dt * 10);
    if (this.smoothedAlteration < 0.004 && targetAlt === 0) {
      this.smoothedAlteration = 0;
    }

    if (this.loopActive) {
      const span = Math.max(0.06, this.loopLengthSec);
      const step = dt * (Math.abs(speed) < 0.05 ? 0 : speed);
      this.loopCursor = ((this.loopCursor + step) % span + span) % span;
      this.tapeElapsed = this.loopAnchor + this.loopCursor;
    } else {
      this.tapeElapsed += dt * speed;
    }

    const sceneDt = Math.max(0, dt * Math.abs(speed));
    const snapshot = this.getSnapshot();
    if (prevPulseActive && this.activityPulse <= 0.05) {
      this.notify();
    }
    return {
      sceneDt,
      tapeElapsed: this.tapeElapsed,
      snapshot,
    };
  }

  getSnapshot(): TapeSnapshot {
    const speed = this.getEffectiveSpeed();
    const active =
      this.loopActive ||
      Math.abs(speed - 1.0) > 0.04 ||
      Math.abs(this.filter - 0.5) > 0.06 ||
      this.resonance > 0.06 ||
      this.activityPulse > 0.05;

    return {
      active,
      speed,
      loopActive: this.loopActive,
      loopLengthSec: this.loopLengthSec,
      filter: this.filter,
      resonance: this.resonance,
      alteration: this.smoothedAlteration,
      label: this.describeCurrentState(),
      lastEventText: this.lastEventText,
    };
  }

  onChange(listener: (snapshot: TapeSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    const snap = this.getSnapshot();
    for (const l of this.listeners) l(snap);
  }

  dispose(): void {
    this.unsubNote();
    this.unsubCC();
    this.unsubBend();
    this.listeners.clear();
  }
}
