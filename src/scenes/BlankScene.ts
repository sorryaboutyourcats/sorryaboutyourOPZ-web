import * as THREE from 'three';
import type { MidiNoteEvent } from '../midi/types';
import type { VisualizerScene } from './VisualizerScene';

export class BlankScene implements VisualizerScene {
  readonly id = 'blank' as const;
  readonly keyBinding = '3';
  readonly name = 'Nothing (Blackout)';
  readonly description = 'Pure blackout scene matching README key 3';

  readonly scene = new THREE.Scene();
  readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);

  constructor() {
    this.scene.background = new THREE.Color(0x000000);
    this.camera.position.set(0, 0, 1);
  }

  onResize(): void {}
  onNote(_event: MidiNoteEvent): void {}
  update(): void {}
  dispose(): void {}
}
