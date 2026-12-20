import type { EffectId, OpzTrackId, PunchInBank } from './types';

export interface OpzTrackMapping {
  channel: number;
  trackId: OpzTrackId;
  name: string;
  characters: string[];
  accentHex: string;
  keyHint: string;
}

/**
 * OP-Z Track Channels (Ch 1-8), matching Assets/mario.unity and README.md.
 */
export const OPZ_TRACK_MAP: readonly OpzTrackMapping[] = [
  {
    channel: 1,
    trackId: 'kick',
    name: 'Kick',
    characters: ['Mario', 'Yoshi', 'Donkey Kong'],
    accentHex: '#ff5a36',
    keyHint: 'Q',
  },
  {
    channel: 2,
    trackId: 'snare',
    name: 'Snare',
    characters: ['Samus', 'BG Light'],
    accentHex: '#f5a623',
    keyHint: 'W',
  },
  {
    channel: 3,
    trackId: 'perc',
    name: 'Perc',
    characters: ['Lakitu'],
    accentHex: '#38bdf8',
    keyHint: 'E',
  },
  {
    channel: 4,
    trackId: 'sample',
    name: 'Sample',
    characters: ['Link'],
    accentHex: '#4ade80',
    keyHint: 'R',
  },
  {
    channel: 5,
    trackId: 'bass',
    name: 'Bass',
    characters: ['Kirby'],
    accentHex: '#fb7185',
    keyHint: 'T',
  },
  {
    channel: 6,
    trackId: 'lead',
    name: 'Lead',
    characters: ['Mega Man'],
    accentHex: '#60a5fa',
    keyHint: 'Y',
  },
  {
    channel: 7,
    trackId: 'arp',
    name: 'Arp',
    characters: ['Chun Li'],
    accentHex: '#facc15',
    keyHint: 'U',
  },
  {
    channel: 8,
    trackId: 'chord',
    name: 'Chord',
    characters: ['Rabite'],
    accentHex: '#2dd4bf',
    keyHint: 'I',
  },
] as const;

export const TAPE_CHANNEL = 11;
export const PUNCH_IN_CHANNEL = 13;
export const MODULE_CHANNEL = 14;
export const LIGHTS_CHANNEL = 15;
export const MOTION_CHANNEL = 16;

export interface OpzSilentTrackMapping {
  channel: number;
  name: string;
  description: string;
}

export const OPZ_SILENT_TRACK_MAP: readonly OpzSilentTrackMapping[] = [
  { channel: MOTION_CHANNEL, name: 'Motion', description: 'Silent visual/screen track' },
  { channel: LIGHTS_CHANNEL, name: 'Lights', description: 'Silent DMX track' },
  { channel: MODULE_CHANNEL, name: 'Module', description: 'Silent module/MIDI out track' },
] as const;

export const DRUM_MUTE_PUNCH_IN_NOTE = 101;
export const SYNTH_MUTE_PUNCH_IN_NOTE = 113;

export type PunchInParams = {
  binary?: { opacity: number; ditherScale: number };
  tube?: { fringing: number; bleeding: number; scanline?: number };
  bloom?: { intensity: number; radius: number };
  degrade?: { colorBits: number; resolutionBits: number };
  digitalGlitch?: { intensity: number };
  ascii?: { scaleFactor: number; blendRatio: number };
  ramp?: {
    speed: number;
    color1From: [number, number, number];
    color1To: [number, number, number];
    color2From: [number, number, number];
    color2To: [number, number, number];
  };
  analogGlitch?: {
    scanLineJitter: number;
    colorDrift: number;
    verticalJump: number;
  };
  mirror?: { repeat: number; offset: number; symmetry: boolean };
  glitchEffect?: {
    colorIntensity: number;
    intensity: number;
    flipIntensity: number;
  };
  motion?: { frameBlending: number };
  photomatic?: { hue: number; saturation: number };
  vignette?: { falloff: number; velocityScaled?: boolean };
  halftone?: {
    pointSize: number;
    frequency: number;
    angles: [number, number, number];
  };
};

export interface OpzPunchInMapping {
  note: number;
  bank: PunchInBank;
  opzLabel: string;
  fxLabel: string;
  effectIds: EffectId[];
  keyHint: string;
  params: PunchInParams;
}

export const PUNCH_IN_KEY_HINTS = [
  'A',
  'S',
  'D',
  'F',
  'G',
  'H',
  'J',
  'K',
  'L',
  ';',
  "'",
  'Enter',
] as const;

/**
 * OP-Z Performance / Punch-In FX Channel 13 Notes 101-124.
 * Every parameter matches the exact Klak wiring values in Assets/mario.unity.
 */
export const OPZ_PUNCH_IN_MAP: readonly OpzPunchInMapping[] = [
  // Drum Punch-In FX (Notes 101-112)
  {
    note: 101,
    bank: 'drum',
    opzLabel: 'drum mute',
    fxLabel: 'Binary A',
    effectIds: ['binary'],
    keyHint: 'A',
    params: { binary: { opacity: 1.0, ditherScale: 1.0 } },
  },
  {
    note: 102,
    bank: 'drum',
    opzLabel: 'filter sweep',
    fxLabel: 'Tube A',
    effectIds: ['tube'],
    keyHint: 'S',
    params: { tube: { fringing: 0.25, bleeding: 1.0, scanline: 0.5 } },
  },
  {
    note: 103,
    bank: 'drum',
    opzLabel: 'loop 1',
    fxLabel: 'Bloom A',
    effectIds: ['bloom'],
    keyHint: 'D',
    params: { bloom: { intensity: 0.5, radius: 3.0 } },
  },
  {
    note: 104,
    bank: 'drum',
    opzLabel: 'stereo',
    fxLabel: 'Degrade A',
    effectIds: ['degrade'],
    keyHint: 'F',
    params: { degrade: { colorBits: 3, resolutionBits: 8 } },
  },
  {
    note: 105,
    bank: 'drum',
    opzLabel: 'loop 2',
    fxLabel: 'Digital Glitch A',
    effectIds: ['digitalGlitch'],
    keyHint: 'G',
    params: { digitalGlitch: { intensity: 0.122 } },
  },
  {
    note: 106,
    bank: 'drum',
    opzLabel: 'pitch',
    fxLabel: 'ASCII',
    effectIds: ['ascii'],
    keyHint: 'H',
    params: { ascii: { scaleFactor: 2.77, blendRatio: 1.0 } },
  },
  {
    note: 107,
    bank: 'drum',
    opzLabel: 'follow / echo',
    fxLabel: 'Ramp A',
    effectIds: ['ramp'],
    keyHint: 'J',
    params: {
      ramp: {
        speed: 0.5,
        color1From: [1.0, 0.28, 0.98],
        color1To: [0.9, 0.9, 0.9],
        color2From: [0.0, 0.62, 1.0],
        color2To: [0.68, 1.0, 0.0],
      },
    },
  },
  {
    note: 108,
    bank: 'drum',
    opzLabel: 'ramp up / fill 1',
    fxLabel: 'Analog Glitch A',
    effectIds: ['analogGlitch'],
    keyHint: 'K',
    params: {
      analogGlitch: { scanLineJitter: 0.248, colorDrift: 0.18, verticalJump: 0.0 },
    },
  },
  {
    note: 109,
    bank: 'drum',
    opzLabel: 'short',
    fxLabel: 'Mirror A',
    effectIds: ['mirror'],
    keyHint: 'L',
    params: { mirror: { repeat: 2, offset: 45.0, symmetry: true } },
  },
  {
    note: 110,
    bank: 'drum',
    opzLabel: 'ramp down / fill 2',
    fxLabel: 'Glitch',
    effectIds: ['glitchEffect'],
    keyHint: ';',
    params: {
      glitchEffect: { colorIntensity: 0.42, intensity: 0.0, flipIntensity: 0.0 },
    },
  },
  {
    note: 111,
    bank: 'drum',
    opzLabel: 'long',
    fxLabel: 'Motion + Hue A',
    effectIds: ['motion', 'photomatic'],
    keyHint: "'",
    params: {
      motion: { frameBlending: 1.0 },
      photomatic: { hue: 0.765, saturation: 0.8 },
    },
  },
  {
    note: 112,
    bank: 'drum',
    opzLabel: 'random',
    fxLabel: 'Vignette A',
    effectIds: ['vignette'],
    keyHint: 'Enter',
    params: { vignette: { falloff: 0.427, velocityScaled: false } },
  },

  // Synth Punch-In FX (Notes 113-124)
  {
    note: 113,
    bank: 'synth',
    opzLabel: 'synth mute',
    fxLabel: 'Binary B',
    effectIds: ['binary'],
    keyHint: 'A',
    params: { binary: { opacity: 0.642, ditherScale: 2.0 } },
  },
  {
    note: 114,
    bank: 'synth',
    opzLabel: 'filter sweep',
    fxLabel: 'Tube B',
    effectIds: ['tube'],
    keyHint: 'S',
    params: { tube: { fringing: 1.0, bleeding: 0.25, scanline: 0.5 } },
  },
  {
    note: 115,
    bank: 'synth',
    opzLabel: 'loop 1',
    fxLabel: 'Bloom B',
    effectIds: ['bloom'],
    keyHint: 'D',
    params: { bloom: { intensity: 1.0, radius: 1.0 } },
  },
  {
    note: 116,
    bank: 'synth',
    opzLabel: 'stereo',
    fxLabel: 'Degrade B',
    effectIds: ['degrade'],
    keyHint: 'F',
    params: { degrade: { colorBits: 8, resolutionBits: 4 } },
  },
  {
    note: 117,
    bank: 'synth',
    opzLabel: 'loop 2',
    fxLabel: 'Digital Glitch B',
    effectIds: ['digitalGlitch'],
    keyHint: 'G',
    params: { digitalGlitch: { intensity: 0.75 } },
  },
  {
    note: 118,
    bank: 'synth',
    opzLabel: 'pitch',
    fxLabel: 'Halftone',
    effectIds: ['halftone'],
    keyHint: 'H',
    params: { halftone: { pointSize: 1.0, frequency: 46.1, angles: [75, 45, 15] } },
  },
  {
    note: 119,
    bank: 'synth',
    opzLabel: 'follow / echo',
    fxLabel: 'Ramp B',
    effectIds: ['ramp'],
    keyHint: 'J',
    params: {
      ramp: {
        speed: 222.0,
        color1From: [1.0, 0.28, 0.0],
        color1To: [1.0, 0.0, 0.79],
        color2From: [0.98, 1.0, 0.0],
        color2To: [0.55, 0.0, 1.0],
      },
    },
  },
  {
    note: 120,
    bank: 'synth',
    opzLabel: 'ramp up / fill 1',
    fxLabel: 'Analog Glitch B',
    effectIds: ['analogGlitch'],
    keyHint: 'K',
    params: {
      analogGlitch: { scanLineJitter: 0.248, verticalJump: 0.06, colorDrift: 0.0 },
    },
  },
  {
    note: 121,
    bank: 'synth',
    opzLabel: 'short',
    fxLabel: 'Mirror B',
    effectIds: ['mirror'],
    keyHint: 'L',
    params: { mirror: { repeat: 2, offset: -135.4, symmetry: true } },
  },
  {
    note: 122,
    bank: 'synth',
    opzLabel: 'ramp down / fill 2',
    fxLabel: 'Desaturation',
    effectIds: ['photomatic'],
    keyHint: ';',
    params: { photomatic: { hue: 1.0, saturation: 0.2 } },
  },
  {
    note: 123,
    bank: 'synth',
    opzLabel: 'long',
    fxLabel: 'Motion + Hue B',
    effectIds: ['motion', 'photomatic'],
    keyHint: "'",
    params: {
      motion: { frameBlending: 1.0 },
      photomatic: { hue: 1.0, saturation: 1.0 },
    },
  },
  {
    note: 124,
    bank: 'synth',
    opzLabel: 'random',
    fxLabel: 'Vignette B',
    effectIds: ['vignette'],
    keyHint: 'Enter',
    params: { vignette: { falloff: 0.7, velocityScaled: true } },
  },
] as const;

export const PUNCH_IN_BY_NOTE = new Map<number, OpzPunchInMapping>(
  OPZ_PUNCH_IN_MAP.map((item) => [item.note, item]),
);

export const TRACK_BY_CHANNEL = new Map<number, OpzTrackMapping>(
  OPZ_TRACK_MAP.map((item) => [item.channel, item]),
);
