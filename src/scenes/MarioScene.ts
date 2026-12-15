import * as THREE from 'three';
import type { MidiNoteEvent, MuteSnapshot } from '../midi/types';
import type { VisualizerScene } from './VisualizerScene';

interface CharacterDef {
  name: string;
  channel: number;
  speed: number;
  x: number;
  y: number;
  z: number;
  width: number;
  height: number;
  framePaths: string[];
}

interface CharacterInstance {
  def: CharacterDef;
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  textures: THREE.Texture[];
  animTime: number;
  playing: boolean;
}

const assetUrl = (relPath: string): string =>
  `${import.meta.env.BASE_URL}${relPath.replace(/^\/+/, '')}`;

const CHARACTER_DEFS: CharacterDef[] = [
  {
    name: 'Mario',
    channel: 1,
    speed: 2.0,
    x: 4.37,
    y: 2.14,
    z: 0.1,
    width: 2.4,
    height: 3.2,
    framePaths: Array.from({ length: 8 }, (_, i) => assetUrl(`assets/characters/mario/frame-${i + 1}.png`)),
  },
  {
    name: 'Yoshi',
    channel: 1,
    speed: 2.0,
    x: -1.1,
    y: -1.92,
    z: 0.2,
    width: 3.2,
    height: 3.2,
    framePaths: Array.from({ length: 8 }, (_, i) => assetUrl(`assets/characters/yoshi/frame-${i + 1}.png`)),
  },
  {
    name: 'Donkey Kong',
    channel: 1,
    speed: 2.0,
    x: 2.72,
    y: -1.76,
    z: 0.15,
    width: 4.69,
    height: 3.57,
    framePaths: Array.from(
      { length: 9 },
      (_, i) => assetUrl(`assets/characters/donkeykong/frame-${i + 1}.png`),
    ),
  },
  {
    name: 'Samus',
    channel: 2,
    speed: 3.0,
    x: 7.81,
    y: 2.08,
    z: 0.25,
    width: 2.2,
    height: 3.0,
    framePaths: Array.from({ length: 4 }, (_, i) => assetUrl(`assets/characters/samus/frame-${i + 1}.png`)),
  },
  {
    name: 'Lakitu',
    channel: 3,
    speed: 2.0,
    x: 0.21,
    y: 2.72,
    z: 0.3,
    width: 1.96,
    height: 2.66,
    framePaths: Array.from({ length: 5 }, (_, i) => assetUrl(`assets/characters/lakitu/frame-${i + 1}.png`)),
  },
  {
    name: 'Link',
    channel: 4,
    speed: 2.0,
    x: -6.93,
    y: -2.17,
    z: 0.35,
    width: 2.97,
    height: 2.97,
    framePaths: [1, 3, 4, 4].map((n) => assetUrl(`assets/characters/link/frame-${n}.png`)),
  },
  {
    name: 'Kirby',
    channel: 5,
    speed: 2.0,
    x: -5.58,
    y: 1.36,
    z: 0.4,
    width: 1.82,
    height: 1.75,
    framePaths: Array.from({ length: 11 }, (_, i) => assetUrl(`assets/characters/kirby/frame-${i + 1}.png`)),
  },
  {
    name: 'Mega Man',
    channel: 6,
    speed: 2.0,
    x: -7.75,
    y: 1.76,
    z: 0.45,
    width: 2.18,
    height: 2.5,
    framePaths: Array.from(
      { length: 6 },
      (_, i) => assetUrl(`assets/characters/megaman/frame-${i + 1}.png`),
    ),
  },
  {
    name: 'Chun Li',
    channel: 7,
    speed: 2.0,
    x: 6.18,
    y: -1.11,
    z: 0.5,
    width: 2.24,
    height: 4.9,
    framePaths: [1, 2, 3, 4, 5, 1].map((n) => assetUrl(`assets/characters/chunli/frame-${n}.png`)),
  },
  {
    name: 'Rabite',
    channel: 8,
    speed: 2.0,
    x: -4.06,
    y: -2.83,
    z: 0.55,
    width: 1.77,
    height: 1.29,
    framePaths: [1, 2, 8].map((n) => assetUrl(`assets/characters/rabite/frame-${n}.png`)),
  },
];

const BG_BASE_COLOR = new THREE.Color(0.79, 0.79, 0.79);
const BG_FLASH_FROM = new THREE.Color(1.0, 0.28, 0.98);
const BG_FLASH_TO = new THREE.Color(0.9, 0.9, 0.9);

export class MarioScene implements VisualizerScene {
  readonly id = 'mario' as const;
  readonly keyBinding = '1';
  readonly name = 'Mario & Friends';
  readonly description = 'Exact port of Assets/mario.unity (OP-Z Ch 1-8 dancers + Snare BG flash)';

  readonly scene = new THREE.Scene();
  readonly camera: THREE.OrthographicCamera;

  private loader = new THREE.TextureLoader();
  private textureCache = new Map<string, THREE.Texture>();
  private bgMesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private bgAnimTime = 1;
  private bgFlashing = false;
  private characters: CharacterInstance[] = [];

  constructor() {
    this.scene.background = new THREE.Color(0.19, 0.3, 0.47);
    this.camera = new THREE.OrthographicCamera(-8.89, 8.89, 5, -5, 0.1, 100);
    this.camera.position.set(0, 0, 10);
    this.camera.lookAt(0, 0, 0);

    // Background supermarioworld.jpg (2135x1200 @ 100px/unit * (1.28, 1.58))
    const bgTex = this.loadTexture(assetUrl('assets/background/supermarioworld.jpg'), true);
    const bgGeom = new THREE.PlaneGeometry(27.328, 18.96);
    const bgMat = new THREE.MeshBasicMaterial({
      map: bgTex,
      color: BG_BASE_COLOR.clone(),
    });
    this.bgMesh = new THREE.Mesh(bgGeom, bgMat);
    this.bgMesh.position.set(-0.06, 3.05, -2.0);
    this.scene.add(this.bgMesh);

    // Build all 10 character sprites
    for (const def of CHARACTER_DEFS) {
      const textures = def.framePaths.map((p) => this.loadTexture(p, false));
      const geom = new THREE.PlaneGeometry(def.width, def.height);
      const mat = new THREE.MeshBasicMaterial({
        map: textures[0],
        transparent: true,
        alphaTest: 0.05,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(geom, mat);
      mesh.position.set(def.x, def.y, def.z);
      this.scene.add(mesh);

      this.characters.push({
        def,
        mesh,
        textures,
        animTime: 0,
        playing: false,
      });
    }
  }

  private loadTexture(path: string, linearFilter: boolean): THREE.Texture {
    const cached = this.textureCache.get(path);
    if (cached) return cached;
    const tex = this.loader.load(path);
    tex.colorSpace = THREE.SRGBColorSpace;
    if (linearFilter) {
      tex.magFilter = THREE.LinearFilter;
      tex.minFilter = THREE.LinearFilter;
    } else {
      tex.magFilter = THREE.NearestFilter;
      tex.minFilter = THREE.NearestFilter;
      tex.generateMipmaps = false;
    }
    this.textureCache.set(path, tex);
    return tex;
  }

  onResize(width: number, height: number): void {
    const aspect = width / Math.max(1, height);
    const halfH = aspect < 1.75 ? 5 * (1.75 / Math.max(0.6, aspect)) : 5;
    const halfW = halfH * aspect;
    this.camera.left = -halfW;
    this.camera.right = halfW;
    this.camera.top = halfH;
    this.camera.bottom = -halfH;
    this.camera.updateProjectionMatrix();
  }

  onNote(event: MidiNoteEvent): void {
    if (event.type !== 'noteon') return;

    if (event.channel === 2) {
      this.bgAnimTime = 0;
      this.bgFlashing = true;
      this.bgMesh.material.color.copy(BG_FLASH_FROM);
    }

    for (const char of this.characters) {
      if (char.def.channel === event.channel) {
        char.animTime = 0;
        char.playing = true;
        char.mesh.material.map = char.textures[0];
        char.mesh.material.needsUpdate = true;
      }
    }
  }

  onMuteChange(mutes: MuteSnapshot): void {
    for (const char of this.characters) {
      const muted = char.def.channel <= 4 ? mutes.drumsMuted : mutes.synthsMuted;
      char.mesh.visible = !muted;
      if (muted) {
        char.playing = false;
      }
    }
    if (mutes.drumsMuted) {
      this.bgFlashing = false;
      this.bgMesh.material.color.copy(BG_BASE_COLOR);
    }
  }

  update(dt: number): void {
    if (this.bgFlashing) {
      this.bgAnimTime = Math.min(1, this.bgAnimTime + dt * 1.0);
      this.bgMesh.material.color.lerpColors(
        BG_FLASH_FROM,
        BG_FLASH_TO,
        this.bgAnimTime,
      );
      if (this.bgAnimTime >= 1) {
        this.bgFlashing = false;
      }
    }

    for (const char of this.characters) {
      if (!char.playing) continue;
      char.animTime += dt * char.def.speed;
      if (char.animTime >= 1) {
        char.animTime = 1;
        char.playing = false;
      }
      const norm = char.animTime % 1;
      const idx = Math.min(
        char.textures.length - 1,
        Math.floor(norm * char.textures.length),
      );
      if (char.mesh.material.map !== char.textures[idx]) {
        char.mesh.material.map = char.textures[idx];
      }
    }
  }

  dispose(): void {
    this.bgMesh.geometry.dispose();
    this.bgMesh.material.dispose();
    for (const char of this.characters) {
      char.mesh.geometry.dispose();
      char.mesh.material.dispose();
    }
    for (const tex of this.textureCache.values()) {
      tex.dispose();
    }
    this.textureCache.clear();
  }
}
