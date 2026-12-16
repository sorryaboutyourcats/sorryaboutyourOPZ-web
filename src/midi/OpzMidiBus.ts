import type {
  MidiAccessStatus,
  MidiCCEvent,
  MidiClockEvent,
  MidiDeviceInfo,
  MidiEventSource,
  MidiNoteEvent,
  MidiPitchBendEvent,
} from './types';

type NoteListener = (event: MidiNoteEvent) => void;
type CCListener = (event: MidiCCEvent) => void;
type PitchBendListener = (event: MidiPitchBendEvent) => void;
type ClockListener = (event: MidiClockEvent) => void;
type DevicesListener = (
  devices: MidiDeviceInfo[],
  selectedId: string,
  status: MidiAccessStatus,
) => void;

const OPZ_NAME_REGEX = /op-?z|teenage\s*engineering/i;

export class OpzMidiBus {
  private midiAccess: MIDIAccess | null = null;
  private status: MidiAccessStatus = 'initializing';
  private selectedInputId: string = 'all';
  private devices: MidiDeviceInfo[] = [];

  private noteListeners = new Set<NoteListener>();
  private ccListeners = new Set<CCListener>();
  private pitchBendListeners = new Set<PitchBendListener>();
  private clockListeners = new Set<ClockListener>();
  private devicesListeners = new Set<DevicesListener>();

  private activeVirtualNotes = new Map<string, { channel: number; note: number; source: MidiEventSource }>();
  private lastClockTime = 0;
  private smoothedBpm = 120;

  async init(): Promise<void> {
    if (typeof navigator === 'undefined' || typeof navigator.requestMIDIAccess !== 'function') {
      this.status = 'unsupported';
      this.notifyDevicesChange();
      return;
    }

    // Request standard MIDI first (we don't use SysEx, and Linux/SteamOS Chromium can reject sysex: true)
    try {
      this.midiAccess = await navigator.requestMIDIAccess({ sysex: false });
      this.status = 'ready';
    } catch {
      try {
        this.midiAccess = await navigator.requestMIDIAccess();
        this.status = 'ready';
      } catch {
        this.status = 'denied';
        this.notifyDevicesChange();
        return;
      }
    }

    this.midiAccess.onstatechange = () => {
      this.syncDevices();
    };
    this.syncDevices(true);
  }

  async rescan(): Promise<void> {
    await this.init();
  }

  private syncDevices(allowAutoSelectOpz = false): void {
    if (!this.midiAccess) return;

    const list: MidiDeviceInfo[] = [];
    this.midiAccess.inputs.forEach((input) => {
      const name = input.name || 'MIDI Input';
      const manufacturer = input.manufacturer || '';
      const isOpz = OPZ_NAME_REGEX.test(name) || OPZ_NAME_REGEX.test(manufacturer);
      list.push({
        id: input.id,
        name,
        manufacturer,
        state: input.state === 'connected' ? 'connected' : 'disconnected',
        isOpz,
      });
    });

    this.devices = list;

    if (allowAutoSelectOpz || this.selectedInputId === 'all') {
      const opz = list.find((d) => d.isOpz && d.state === 'connected');
      if (opz) {
        this.selectedInputId = opz.id;
      }
    } else if (!list.some((d) => d.id === this.selectedInputId && d.state === 'connected')) {
      const opz = list.find((d) => d.isOpz && d.state === 'connected');
      this.selectedInputId = opz ? opz.id : 'all';
    }

    this.attachInputHandlers();
    this.notifyDevicesChange();
  }

  private attachInputHandlers(): void {
    if (!this.midiAccess) return;
    this.midiAccess.inputs.forEach((input) => {
      const shouldListen =
        this.selectedInputId === 'all' || input.id === this.selectedInputId;
      if (shouldListen) {
        if (typeof input.open === 'function' && input.connection !== 'open') {
          void input.open().catch(() => {});
        }
        input.onmidimessage = (ev: MIDIMessageEvent) => this.handleRawMidiMessage(ev);
      } else {
        input.onmidimessage = null;
      }
    });
  }

  selectInput(id: string): void {
    this.selectedInputId = id;
    this.attachInputHandlers();
    this.notifyDevicesChange();
  }

  getSelectedInputId(): string {
    return this.selectedInputId;
  }

  getDevices(): MidiDeviceInfo[] {
    return this.devices;
  }

  getStatus(): MidiAccessStatus {
    return this.status;
  }

  getBpm(): number {
    return this.smoothedBpm;
  }

  private handleRawMidiMessage(ev: MIDIMessageEvent): void {
    const data = ev.data;
    if (!data || data.length === 0) return;

    const status = data[0];
    const now = ev.timeStamp || performance.now();

    // Realtime system messages (0xF8..0xFC)
    if (status >= 0xf8) {
      if (status === 0xf8) {
        if (this.lastClockTime > 0) {
          const deltaMs = now - this.lastClockTime;
          if (deltaMs > 1 && deltaMs < 500) {
            const instantBpm = 60000 / (deltaMs * 24);
            this.smoothedBpm = this.smoothedBpm * 0.9 + instantBpm * 0.1;
          }
        }
        this.lastClockTime = now;
        this.emitClock({ type: 'clock', bpm: this.smoothedBpm, timestamp: now });
      } else if (status === 0xfa) {
        this.emitClock({ type: 'start', bpm: this.smoothedBpm, timestamp: now });
      } else if (status === 0xfb) {
        this.emitClock({ type: 'continue', bpm: this.smoothedBpm, timestamp: now });
      } else if (status === 0xfc) {
        this.emitClock({ type: 'stop', bpm: this.smoothedBpm, timestamp: now });
      }
      return;
    }

    if (status >= 0xf0) return; // Ignore SysEx / system common for now

    const messageType = status & 0xf0;
    const channel = (status & 0x0f) + 1; // 1..16
    const data1 = data.length > 1 ? data[1] : 0;
    const data2 = data.length > 2 ? data[2] : 0;

    if (messageType === 0x90) {
      if (data2 > 0) {
        this.emitNote({
          type: 'noteon',
          channel,
          note: data1,
          velocity: data2 / 127,
          source: 'hardware',
          timestamp: now,
        });
      } else {
        this.emitNote({
          type: 'noteoff',
          channel,
          note: data1,
          velocity: 0,
          source: 'hardware',
          timestamp: now,
        });
      }
    } else if (messageType === 0x80) {
      this.emitNote({
        type: 'noteoff',
        channel,
        note: data1,
        velocity: 0,
        source: 'hardware',
        timestamp: now,
      });
    } else if (messageType === 0xb0) {
      this.emitCC({
        channel,
        cc: data1,
        value: data2 / 127,
        source: 'hardware',
        timestamp: now,
      });
    } else if (messageType === 0xe0) {
      const raw14 = ((data2 & 0x7f) << 7) | (data1 & 0x7f);
      const normalized = Math.max(-1, Math.min(1, (raw14 - 8192) / 8192));
      this.emitPitchBend({
        channel,
        value: normalized,
        source: 'hardware',
        timestamp: now,
      });
    }
  }

  triggerNoteOn(
    channel: number,
    note: number,
    velocity = 1,
    source: MidiEventSource = 'virtual',
  ): void {
    const key = `${source}:${channel}:${note}`;
    this.activeVirtualNotes.set(key, { channel, note, source });
    this.emitNote({
      type: 'noteon',
      channel,
      note,
      velocity: Math.max(0, Math.min(1, velocity)),
      source,
      timestamp: performance.now(),
    });
  }

  triggerNoteOff(
    channel: number,
    note: number,
    source: MidiEventSource = 'virtual',
  ): void {
    const key = `${source}:${channel}:${note}`;
    this.activeVirtualNotes.delete(key);
    this.emitNote({
      type: 'noteoff',
      channel,
      note,
      velocity: 0,
      source,
      timestamp: performance.now(),
    });
  }

  triggerCC(
    channel: number,
    cc: number,
    value: number,
    source: MidiEventSource = 'virtual',
  ): void {
    this.emitCC({
      channel,
      cc,
      value: Math.max(0, Math.min(1, value)),
      source,
      timestamp: performance.now(),
    });
  }

  triggerPitchBend(
    channel: number,
    value: number,
    source: MidiEventSource = 'virtual',
  ): void {
    this.emitPitchBend({
      channel,
      value: Math.max(-1, Math.min(1, value)),
      source,
      timestamp: performance.now(),
    });
  }

  triggerClock(type: MidiClockEvent['type'], bpm = this.smoothedBpm): void {
    this.smoothedBpm = bpm;
    this.emitClock({
      type,
      bpm,
      timestamp: performance.now(),
    });
  }

  releaseAllVirtualNotes(sourceFilter?: MidiEventSource): void {
    const toRelease = Array.from(this.activeVirtualNotes.entries());
    for (const [key, item] of toRelease) {
      if (sourceFilter && item.source !== sourceFilter) continue;
      this.activeVirtualNotes.delete(key);
      this.emitNote({
        type: 'noteoff',
        channel: item.channel,
        note: item.note,
        velocity: 0,
        source: item.source,
        timestamp: performance.now(),
      });
    }
  }

  onNote(listener: NoteListener): () => void {
    this.noteListeners.add(listener);
    return () => this.noteListeners.delete(listener);
  }

  onCC(listener: CCListener): () => void {
    this.ccListeners.add(listener);
    return () => this.ccListeners.delete(listener);
  }

  onPitchBend(listener: PitchBendListener): () => void {
    this.pitchBendListeners.add(listener);
    return () => this.pitchBendListeners.delete(listener);
  }

  onClock(listener: ClockListener): () => void {
    this.clockListeners.add(listener);
    return () => this.clockListeners.delete(listener);
  }

  onDevicesChange(listener: DevicesListener): () => void {
    this.devicesListeners.add(listener);
    listener(this.devices, this.selectedInputId, this.status);
    return () => this.devicesListeners.delete(listener);
  }

  private emitNote(event: MidiNoteEvent): void {
    for (const listener of this.noteListeners) listener(event);
  }

  private emitCC(event: MidiCCEvent): void {
    for (const listener of this.ccListeners) listener(event);
  }

  private emitPitchBend(event: MidiPitchBendEvent): void {
    for (const listener of this.pitchBendListeners) listener(event);
  }

  private emitClock(event: MidiClockEvent): void {
    for (const listener of this.clockListeners) listener(event);
  }

  private notifyDevicesChange(): void {
    for (const listener of this.devicesListeners) {
      listener(this.devices, this.selectedInputId, this.status);
    }
  }

  dispose(): void {
    if (this.midiAccess) {
      this.midiAccess.onstatechange = null;
      this.midiAccess.inputs.forEach((input) => {
        input.onmidimessage = null;
      });
    }
    this.noteListeners.clear();
    this.ccListeners.clear();
    this.pitchBendListeners.clear();
    this.clockListeners.clear();
    this.devicesListeners.clear();
  }
}
