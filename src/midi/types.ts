export type MidiEventSource = 'hardware' | 'virtual' | 'demo';

export type OpzTrackId =
  | 'kick'
  | 'snare'
  | 'perc'
  | 'sample'
  | 'bass'
  | 'lead'
  | 'arp'
  | 'chord';

export type EffectId =
  | 'tube'
  | 'binary'
  | 'bloom'
  | 'analogGlitch'
  | 'digitalGlitch'
  | 'mirror'
  | 'motion'
  | 'ramp'
  | 'vignette'
  | 'glitchEffect'
  | 'degrade'
  | 'ascii'
  | 'halftone'
  | 'photomatic';

export type PunchInBank = 'drum' | 'synth';

export interface MidiNoteEvent {
  type: 'noteon' | 'noteoff';
  /** 1-indexed MIDI channel (1..16) */
  channel: number;
  /** MIDI note number (0..127) */
  note: number;
  /** Normalized velocity (0..1) */
  velocity: number;
  source: MidiEventSource;
  timestamp: number;
}

export interface MidiCCEvent {
  /** 1-indexed MIDI channel (1..16) */
  channel: number;
  /** MIDI CC number (0..127) */
  cc: number;
  /** Normalized value (0..1) */
  value: number;
  source: MidiEventSource;
  timestamp: number;
}

export interface MidiClockEvent {
  type: 'clock' | 'start' | 'continue' | 'stop';
  bpm: number;
  timestamp: number;
}

export interface MidiDeviceInfo {
  id: string;
  name: string;
  manufacturer: string;
  state: 'connected' | 'disconnected';
  isOpz: boolean;
}

export type MidiAccessStatus =
  | 'initializing'
  | 'ready'
  | 'unsupported'
  | 'denied';
