import type { OpzMidiBus } from './OpzMidiBus';
import { PUNCH_IN_CHANNEL } from './opzMapping';

interface DemoEvent {
  channel: number;
  note: number;
  velocity: number;
  durationSteps: number;
}

const STEP_PATTERN: ReadonlyArray<readonly DemoEvent[]> = [
  // Step 0 (Beat 1)
  [
    { channel: 1, note: 60, velocity: 1.0, durationSteps: 1 },
    { channel: 5, note: 36, velocity: 0.9, durationSteps: 2 },
    { channel: 6, note: 69, velocity: 0.85, durationSteps: 2 },
    { channel: 7, note: 64, velocity: 0.72, durationSteps: 1 },
    { channel: 8, note: 60, velocity: 0.75, durationSteps: 4 },
  ],
  // Step 1
  [{ channel: 3, note: 62, velocity: 0.6, durationSteps: 1 }],
  // Step 2
  [
    { channel: 3, note: 64, velocity: 0.85, durationSteps: 1 },
    { channel: 7, note: 67, velocity: 0.7, durationSteps: 1 },
  ],
  // Step 3
  [{ channel: 5, note: 36, velocity: 0.7, durationSteps: 1 }],
  // Step 4 (Beat 2)
  [
    { channel: 1, note: 60, velocity: 0.95, durationSteps: 1 },
    { channel: 2, note: 60, velocity: 1.0, durationSteps: 1 },
    { channel: 6, note: 72, velocity: 0.85, durationSteps: 2 },
  ],
  // Step 5
  [{ channel: 3, note: 62, velocity: 0.55, durationSteps: 1 }],
  // Step 6
  [
    { channel: 3, note: 64, velocity: 0.8, durationSteps: 1 },
    { channel: 4, note: 60, velocity: 0.8, durationSteps: 2 },
    { channel: 7, note: 71, velocity: 0.75, durationSteps: 1 },
  ],
  // Step 7
  [{ channel: 5, note: 39, velocity: 0.85, durationSteps: 1 }],
  // Step 8 (Beat 3)
  [
    { channel: 1, note: 60, velocity: 1.0, durationSteps: 1 },
    { channel: 8, note: 63, velocity: 0.75, durationSteps: 4 },
  ],
  // Step 9
  [
    { channel: 3, note: 62, velocity: 0.6, durationSteps: 1 },
    { channel: 7, note: 74, velocity: 0.75, durationSteps: 1 },
  ],
  // Step 10
  [
    { channel: 3, note: 64, velocity: 0.85, durationSteps: 1 },
    { channel: 5, note: 41, velocity: 0.85, durationSteps: 2 },
    { channel: 6, note: 75, velocity: 0.85, durationSteps: 1 },
  ],
  // Step 11
  [{ channel: 4, note: 65, velocity: 0.7, durationSteps: 1 }],
  // Step 12 (Beat 4)
  [
    { channel: 1, note: 60, velocity: 0.95, durationSteps: 1 },
    { channel: 2, note: 60, velocity: 1.0, durationSteps: 1 },
    { channel: 7, note: 79, velocity: 0.8, durationSteps: 1 },
  ],
  // Step 13
  [{ channel: 3, note: 62, velocity: 0.65, durationSteps: 1 }],
  // Step 14
  [
    { channel: 1, note: 60, velocity: 0.75, durationSteps: 1 },
    { channel: 3, note: 64, velocity: 0.85, durationSteps: 1 },
    { channel: 6, note: 74, velocity: 0.9, durationSteps: 2 },
  ],
  // Step 15
  [
    { channel: 5, note: 43, velocity: 0.9, durationSteps: 1 },
    { channel: 7, note: 72, velocity: 0.75, durationSteps: 1 },
  ],
];

const DEMO_FILL_FX_SEQUENCE = [103, 102, 108, 109, 106, 114, 118, 119] as const;

export class DemoSequencer {
  private midiBus: OpzMidiBus;
  private playing = false;
  private bpm = 124;
  private stepAccumulator = 0;
  private stepCount = 0;
  private activeReleases: Array<{ releaseAtStep: number; channel: number; note: number }> = [];
  private listeners = new Set<(playing: boolean) => void>();

  constructor(midiBus: OpzMidiBus) {
    this.midiBus = midiBus;
  }

  isPlaying(): boolean {
    return this.playing;
  }

  getBpm(): number {
    return this.bpm;
  }

  setBpm(bpm: number): void {
    this.bpm = Math.max(40, Math.min(200, bpm));
  }

  start(): void {
    if (this.playing) return;
    this.playing = true;
    this.stepAccumulator = 0;
    this.stepCount = 0;
    this.midiBus.triggerClock('start', this.bpm);
    this.fireStep(0);
    this.notify();
  }

  stop(): void {
    if (!this.playing) return;
    this.playing = false;
    this.activeReleases = [];
    this.midiBus.releaseAllVirtualNotes('demo');
    this.midiBus.triggerClock('stop', this.bpm);
    this.notify();
  }

  toggle(): boolean {
    if (this.playing) this.stop();
    else this.start();
    return this.playing;
  }

  update(dt: number): void {
    if (!this.playing) return;
    const stepDuration = 60 / this.bpm / 4; // 16th note
    this.stepAccumulator += dt;
    while (this.stepAccumulator >= stepDuration) {
      this.stepAccumulator -= stepDuration;
      this.stepCount += 1;
      this.fireStep(this.stepCount);
    }
  }

  private fireStep(globalStep: number): void {
    if (globalStep === 0) {
      this.midiBus.triggerClock('clock', this.bpm);
    } else {
      for (let tick = 0; tick < 6; tick++) {
        this.midiBus.triggerClock('clock', this.bpm);
      }
    }

    // Release expired notes
    const remaining: typeof this.activeReleases = [];
    for (const item of this.activeReleases) {
      if (globalStep >= item.releaseAtStep) {
        this.midiBus.triggerNoteOff(item.channel, item.note, 'demo');
      } else {
        remaining.push(item);
      }
    }
    this.activeReleases = remaining;

    const stepInBar = globalStep % 16;
    const bar = Math.floor(globalStep / 16);
    const events = STEP_PATTERN[stepInBar];
    for (const ev of events) {
      this.midiBus.triggerNoteOn(ev.channel, ev.note, ev.velocity, 'demo');
      this.activeReleases.push({
        releaseAtStep: globalStep + ev.durationSteps,
        channel: ev.channel,
        note: ev.note,
      });
    }

    // Musical punch-in fills on bars 3, 7, 11, ... (last 4 steps of every 4th bar)
    if (bar % 4 === 3 && stepInBar === 12) {
      const fxIndex = Math.floor(bar / 4) % DEMO_FILL_FX_SEQUENCE.length;
      const fxNote = DEMO_FILL_FX_SEQUENCE[fxIndex];
      this.midiBus.triggerNoteOn(PUNCH_IN_CHANNEL, fxNote, 0.9, 'demo');
      this.activeReleases.push({
        releaseAtStep: globalStep + 4,
        channel: PUNCH_IN_CHANNEL,
        note: fxNote,
      });
    }
  }

  onChange(listener: (playing: boolean) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const l of this.listeners) l(this.playing);
  }
}
