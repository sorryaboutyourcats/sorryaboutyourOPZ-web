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

export interface MuteSnapshot {
  drumsMuted: boolean;
  synthsMuted: boolean;
}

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

export interface MidiPitchBendEvent {
  /** 1-indexed MIDI channel (1..16) */
  channel: number;
  /** Normalized pitch bend (-1..1, 0 = center) */
  value: number;
  source: MidiEventSource;
  timestamp: number;
}

export interface TapeSnapshot {
  active: boolean;
  /** Effective playback speed multiplier (-1.5..2.2, 1.0 = normal, 0 = tape stop) */
  speed: number;
  loopActive: boolean;
  loopLengthSec: number;
  filter: number;
  resonance: number;
  /** 0..1 smoothed intensity of tape alteration from clean 1.0x */
  alteration: number;
  label: string;
  lastEventText: string;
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
