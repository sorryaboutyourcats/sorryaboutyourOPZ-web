import type * as THREE from 'three';
import type { MidiCCEvent, MidiNoteEvent } from '../midi/types';

export type VisualizerModeId =
  | 'mario'
  | 'webcam'
  | 'stage3d'
  | 'kirapolygraph'
  | 'pebblepilgrims'
  | 'tombolavault'
  | 'myceliumloom';

export interface VisualizerScene {
  readonly id: VisualizerModeId;
  readonly keyBinding: string;
  readonly name: string;
  readonly description: string;
  readonly scene: THREE.Scene;
  readonly camera: THREE.Camera;

  onEnter?(): void;
  onExit?(): void;
  onResize(width: number, height: number): void;
  onNote(event: MidiNoteEvent): void;
  onCC?(event: MidiCCEvent): void;
  update(dt: number, elapsed: number): void;
  dispose(): void;
}
