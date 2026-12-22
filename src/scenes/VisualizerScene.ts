import type * as THREE from 'three';
import type {
  MidiCCEvent,
  MidiClockEvent,
  MidiNoteEvent,
  MuteSnapshot,
  TapeSnapshot,
} from '../midi/types';

export type VisualizerModeId =
  | 'mario'
  | 'webcam'
  | 'stage3d'
  | 'kirapolygraph'
  | 'catnipbrigade'
  | 'tombolavault'
  | 'bardocrossing'
  | 'videoloops'
  | 'cube';

export type XrSessionMode = 'none' | 'vr' | 'ar';

export interface VisualizerScene {
  readonly id: VisualizerModeId;
  readonly keyBinding: string;
  readonly name: string;
  readonly description: string;
  readonly scene: THREE.Scene;
  readonly camera: THREE.Camera;
  readonly supportsNativeXr?: boolean;

  onEnter?(): void;
  onExit?(): void;
  onResize(width: number, height: number): void;
  onNote(event: MidiNoteEvent): void;
  onCC?(event: MidiCCEvent): void;
  onClock?(event: MidiClockEvent): void;
  onTape?(tape: TapeSnapshot): void;
  onMuteChange?(mutes: MuteSnapshot): void;
  setXrMode?(mode: XrSessionMode): void;
  setQualityScale?(scale: number): void;
  update(dt: number, elapsed: number): void;
  dispose(): void;
}
