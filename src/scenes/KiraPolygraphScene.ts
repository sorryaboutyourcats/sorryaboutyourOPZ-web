import * as THREE from 'three';
import type { MidiCCEvent, MidiNoteEvent, TapeSnapshot } from '../midi/types';
import type { VisualizerScene } from './VisualizerScene';

interface RisoPalette {
  name: string;
  paper: string;
  paperRgb: [number, number, number];
  ink: string;
  guide: string;
  isDark: boolean;
  accents: readonly string[];
}

const PALETTES: readonly RisoPalette[] = [
  {
    name: 'Risograph Daylight',
    paper: '#f4efe6',
    paperRgb: [244, 239, 230],
    ink: '#1e2026',
    guide: 'rgba(30, 32, 38, 0.16)',
    isDark: false,
    accents: ['#e84a36', '#2b59c3', '#f2a922', '#1b998b', '#7b4b94', '#1e2026'],
  },
  {
    name: 'Tokyo Sunset',
    paper: '#f7ead9',
    paperRgb: [247, 234, 217],
    ink: '#241921',
    guide: 'rgba(36, 25, 33, 0.16)',
    isDark: false,
    accents: ['#ff5e4d', '#ff9b3d', '#d93870', '#316b83', '#6b4984', '#241921'],
  },
  {
    name: 'Midnight Ink',
    paper: '#0f131a',
    paperRgb: [15, 19, 26],
    ink: '#f1ede4',
    guide: 'rgba(241, 237, 228, 0.16)',
    isDark: true,
    accents: ['#ff6b57', '#5aa9ff', '#ffcb47', '#3ce0c4', '#c78cff', '#f1ede4'],
  },
];

interface ConcentricRing {
  radius: number;
  maxRadius: number;
  speed: number;
  lineWidth: number;
  colorIdx: number;
  dashed: boolean;
  life: number;
  maxLife: number;
}

interface ZigZagSweep {
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  length: number;
  segments: number;
  amp: number;
  lineWidth: number;
  colorIdx: number;
  life: number;
  maxLife: number;
}

interface BauhausStamp {
  x: number;
  y: number;
  vx: number;
  size: number;
  angle: number;
  spin: number;
  kind: 0 | 1 | 2;
  colorIdx: number;
  life: number;
  maxLife: number;
}

interface ChordBloom {
  x: number;
  y: number;
  radius: number;
  targetRadius: number;
  pillWidth: number;
  angle: number;
  isPill: boolean;
  colorIdx: number;
  life: number;
  maxLife: number;
}

interface ConstellationNode {
  xNorm: number;
  yTarget: number;
  yCurrent: number;
  yVel: number;
  colorIdx: number;
  age: number;
}

const MATRIX_COLS = 16;
const MATRIX_ROWS = 9;
const MAX_RINGS = 28;
const MAX_ZIGZAGS = 20;
const MAX_STAMPS = 22;
const MAX_ARP_NODES = 18;
const MAX_BLOOMS = 18;
const MAX_LEAD_NODES = 18;

export class KiraPolygraphScene implements VisualizerScene {
  readonly id = 'kirapolygraph' as const;
  readonly keyBinding = '4';
  readonly name = 'Kira Polygraph';
  readonly description =
    'Processing-inspired paper-and-ink generative geometry (homage to I Am Robot and Proud)';

  readonly scene = new THREE.Scene();
  readonly camera: THREE.OrthographicCamera;

  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private texture: THREE.CanvasTexture;
  private mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;

  private canvasW = 1280;
  private canvasH = 720;
  private needsClearPaper = true;

  // Controls (CC 1-4)
  private trailPersistence = 0.72;
  private compassSpinRate = 0.16;
  private strokeScale = 1.0;
  private paletteIdx = 0;

  // Dynamic generative state
  private gridPulse = 0;
  private compassAngle = 0;
  private compassTarget = 0;
  private compassVel = 0;

  private bassAmp = 0.08;
  private bassAmpVel = 0;
  private bassWavelength = 2.6;
  private bassPhase = 0;

  private matrixEnergy = new Float32Array(MATRIX_COLS * MATRIX_ROWS);
  private matrixColor = new Uint8Array(MATRIX_COLS * MATRIX_ROWS);

  private rings: ConcentricRing[] = [];
  private zigzags: ZigZagSweep[] = [];
  private stamps: BauhausStamp[] = [];
  private blooms: ChordBloom[] = [];
  private leadNodes: ConstellationNode[] = [];
  private leadCursor = 0;
  private arpNodes: ConstellationNode[] = [];
  private arpCursor = 0;

  private tapeSpeed = 1.0;
  private tapeAlteration = 0;
  private tapeLoopActive = false;

  constructor() {
    this.scene.background = new THREE.Color(0xf4efe6);
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
    this.camera.position.set(0, 0, 5);

    this.canvas = document.createElement('canvas');
    this.canvas.width = this.canvasW;
    this.canvas.height = this.canvasH;
    const context = this.canvas.getContext('2d');
    if (!context) {
      throw new Error('Could not acquire 2D context for KiraPolygraphScene');
    }
    this.ctx = context;

    this.texture = this.makeTexture();
    const geom = new THREE.PlaneGeometry(2, 2);
    const mat = new THREE.MeshBasicMaterial({ map: this.texture });
    this.mesh = new THREE.Mesh(geom, mat);
    this.scene.add(this.mesh);

    // Seed gentle initial Lead + Arp dual-pen polygraph nodes
    for (let i = 0; i < 6; i++) {
      this.leadNodes.push({
        xNorm: 0.18 + (i / 5) * 0.64,
        yTarget: 0.44 + Math.sin(i * 1.1) * 0.12,
        yCurrent: 0.44 + Math.sin(i * 1.1) * 0.12,
        yVel: 0,
        colorIdx: i % 5,
        age: i * 0.25,
      });
      this.arpNodes.push({
        xNorm: 0.14 + (i / 5) * 0.72,
        yTarget: 0.36 - Math.cos(i * 1.25) * 0.11,
        yCurrent: 0.36 - Math.cos(i * 1.25) * 0.11,
        yVel: 0,
        colorIdx: (i + 2) % 5,
        age: i * 0.25,
      });
    }
  }

  private makeTexture(): THREE.CanvasTexture {
    const tex = new THREE.CanvasTexture(this.canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    return tex;
  }

  onEnter(): void {
    this.needsClearPaper = true;
  }

  onResize(width: number, height: number): void {
    const safeW = Math.max(1, width);
    const safeH = Math.max(1, height);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const maxDim = 1600;
    const rawW = Math.round(safeW * dpr);
    const rawH = Math.round(safeH * dpr);
    const scale = Math.min(1, maxDim / Math.max(rawW, rawH));
    const nextW = Math.max(320, Math.round(rawW * scale));
    const nextH = Math.max(240, Math.round(rawH * scale));

    if (nextW !== this.canvasW || nextH !== this.canvasH) {
      this.canvasW = nextW;
      this.canvasH = nextH;
      this.canvas.width = nextW;
      this.canvas.height = nextH;
      this.texture.dispose();
      this.texture = this.makeTexture();
      this.mesh.material.map = this.texture;
      this.mesh.material.needsUpdate = true;
      this.needsClearPaper = true;
    }
  }

  onNote(event: MidiNoteEvent): void {
    if (event.type !== 'noteon') return;
    const vel = Math.max(0.2, Math.min(1, event.velocity));
    const minDim = Math.min(this.canvasW, this.canvasH);
    const colorIdx = event.note % 5;

    switch (event.channel) {
      case 1: {
        // Kick: expanding concentric target rings ("Circles") + subtle grid pulse
        this.gridPulse = Math.min(1.4, this.gridPulse + 0.65 * vel);
        const count = vel > 0.75 ? 2 : 1;
        for (let i = 0; i < count; i++) {
          if (this.rings.length >= MAX_RINGS) this.rings.shift();
          this.rings.push({
            radius: minDim * (0.04 + i * 0.03),
            maxRadius: minDim * (0.42 + vel * 0.34),
            speed: minDim * (0.28 + vel * 0.24 - i * 0.06),
            lineWidth: (2.2 + vel * 5.2 - i * 1.4) * this.strokeScale,
            colorIdx: i === 0 ? 0 : (event.note + i) % 5,
            dashed: i === 1 || event.note % 3 === 0,
            life: 0,
            maxLife: 1.35 + vel * 0.5,
          });
        }
        break;
      }
      case 2: {
        // Snare: diagonal zig-zag / crosshatch bars ("Kira Kira Zig Zag") + 45-deg compass snap
        const dir = event.note % 2 === 0 ? 1 : -1;
        this.compassTarget += dir * (Math.PI / 4);
        for (let i = 0; i < 2; i++) {
          if (this.zigzags.length >= MAX_ZIGZAGS) this.zigzags.shift();
          const diag = (i === 0 ? -Math.PI / 4 : Math.PI / 4) + ((event.note % 5) - 2) * 0.08;
          this.zigzags.push({
            x: this.canvasW * (0.22 + ((event.note * 37 + i * 19) % 56) / 100),
            y: this.canvasH * (0.24 + ((event.note * 23 + i * 31) % 52) / 100),
            vx: Math.cos(diag) * minDim * 0.16 * (i === 0 ? 1 : -1),
            vy: Math.sin(diag) * minDim * 0.16 * (i === 0 ? 1 : -1),
            angle: diag,
            length: minDim * (0.18 + vel * 0.16),
            segments: 7 + (event.note % 5),
            amp: minDim * (0.014 + vel * 0.016),
            lineWidth: (2.2 + vel * 2.5) * this.strokeScale,
            colorIdx: (colorIdx + i) % 6,
            life: 0,
            maxLife: 0.72 + vel * 0.25,
          });
        }
        break;
      }
      case 3: {
        // Perc: ignite cells on the 16x9 Tenori-On dot matrix
        const cellA = (event.note * 7) % (MATRIX_COLS * MATRIX_ROWS);
        const cellB = (cellA + 23) % (MATRIX_COLS * MATRIX_ROWS);
        this.matrixEnergy[cellA] = Math.min(1.4, this.matrixEnergy[cellA] + 0.8 + vel * 0.5);
        this.matrixColor[cellA] = colorIdx;
        if (vel > 0.6) {
          this.matrixEnergy[cellB] = Math.min(1.2, this.matrixEnergy[cellB] + 0.65 * vel);
          this.matrixColor[cellB] = (colorIdx + 2) % 5;
        }
        break;
      }
      case 4: {
        // Sample: rotating Bauhaus split semi-circles & pie wedges gliding along lanes
        if (this.stamps.length >= MAX_STAMPS) this.stamps.shift();
        const fromLeft = event.note % 2 === 0;
        const lane = 0.22 + ((event.note % 5) / 4) * 0.52;
        this.stamps.push({
          x: fromLeft ? this.canvasW * 0.08 : this.canvasW * 0.92,
          y: this.canvasH * lane,
          vx: (fromLeft ? 1 : -1) * this.canvasW * (0.16 + vel * 0.14),
          size: minDim * (0.048 + vel * 0.036),
          angle: (event.note % 8) * (Math.PI / 4),
          spin: (fromLeft ? 1 : -1) * (1.2 + vel * 1.4),
          kind: (event.note % 3) as 0 | 1 | 2,
          colorIdx,
          life: 0,
          maxLife: 2.2,
        });
        break;
      }
      case 5: {
        // Bass: harmonic sine/ribbon wave impulse ("Light and Waves")
        this.bassAmpVel += (1.1 + vel * 1.6);
        this.bassWavelength = 1.6 + ((event.note % 12) / 11) * 3.0;
        break;
      }
      case 6: {
        // Lead: spring-connected pitch constellation polyline across the canvas
        this.leadCursor = (this.leadCursor + 1) % MAX_LEAD_NODES;
        const xNorm = 0.1 + (this.leadCursor / (MAX_LEAD_NODES - 1)) * 0.8;
        const pitchNorm = (event.note % 24) / 23;
        const yTarget = 0.68 - pitchNorm * 0.46;
        if (this.leadNodes.length < MAX_LEAD_NODES) {
          this.leadNodes.push({
            xNorm,
            yTarget,
            yCurrent: yTarget + 0.09,
            yVel: -0.9 * vel,
            colorIdx,
            age: 0,
          });
        } else {
          const node = this.leadNodes[this.leadCursor];
          node.xNorm = xNorm;
          node.yTarget = yTarget;
          node.yVel -= 1.15 * vel;
          node.colorIdx = colorIdx;
          node.age = 0;
        }
        break;
      }
      case 7: {
        // Arp: companion polygraph pitch trace mirroring & interlocking with Lead
        this.arpCursor = (this.arpCursor + 1) % MAX_ARP_NODES;
        const xNorm = 0.08 + (this.arpCursor / (MAX_ARP_NODES - 1)) * 0.84;
        const pitchNorm = (event.note % 24) / 23;
        const yTarget = 0.54 - pitchNorm * 0.38;
        if (this.arpNodes.length < MAX_ARP_NODES) {
          this.arpNodes.push({
            xNorm,
            yTarget,
            yCurrent: yTarget - 0.08,
            yVel: 0.95 * vel,
            colorIdx,
            age: 0,
          });
        } else {
          const node = this.arpNodes[this.arpCursor];
          node.xNorm = xNorm;
          node.yTarget = yTarget;
          node.yVel += 1.15 * vel;
          node.colorIdx = colorIdx;
          node.age = 0;
        }
        break;
      }
      case 8: {
        // Chord: translucent Risograph color blooms behind ink geometry
        if (this.blooms.length >= MAX_BLOOMS) this.blooms.shift();
        const pitchClass = event.note % 12;
        const angle = (pitchClass / 12) * Math.PI * 2;
        const dist = minDim * (0.14 + (event.note % 3) * 0.09);
        this.blooms.push({
          x: this.canvasW * 0.5 + Math.cos(angle) * dist,
          y: this.canvasH * 0.5 + Math.sin(angle) * dist * 0.65,
          radius: minDim * 0.03,
          targetRadius: minDim * (0.13 + vel * 0.12),
          pillWidth: minDim * (0.22 + vel * 0.14),
          angle: angle * 0.5,
          isPill: event.note % 2 === 1,
          colorIdx: pitchClass % 5,
          life: 0,
          maxLife: 2.8,
        });
        break;
      }
      default:
        break;
    }
  }

  onCC(event: MidiCCEvent): void {
    if (event.cc === 1) {
      this.trailPersistence = 0.25 + event.value * 0.68;
    } else if (event.cc === 2) {
      this.compassSpinRate = 0.04 + event.value * 0.85;
    } else if (event.cc === 3) {
      this.strokeScale = 0.6 + event.value * 1.1;
    } else if (event.cc === 4) {
      const idx = Math.min(PALETTES.length - 1, Math.floor(event.value * PALETTES.length));
      if (idx !== this.paletteIdx) {
        this.paletteIdx = idx;
        this.needsClearPaper = true;
      }
    }
  }

  onTape(tape: TapeSnapshot): void {
    this.tapeSpeed = tape.speed;
    this.tapeAlteration = tape.alteration;
    this.tapeLoopActive = tape.loopActive;
  }

  update(dt: number, elapsed: number): void {
    const safeDt = Math.min(0.05, Math.max(0, dt));
    const palette = PALETTES[this.paletteIdx];
    (this.scene.background as THREE.Color).set(palette.paper);

    if (safeDt > 0.0001) {
      const dir = Math.abs(this.tapeSpeed) < 0.02 ? 0 : Math.sign(this.tapeSpeed);

      // Update damped springs & timers
      this.gridPulse = Math.max(0, this.gridPulse - safeDt * 3.2);

      const compassForce = 180 * (this.compassTarget - this.compassAngle) - 18 * this.compassVel;
      this.compassVel += compassForce * safeDt;
      this.compassAngle += this.compassVel * safeDt + this.compassSpinRate * dir * safeDt;

      const bassForce = -110 * (this.bassAmp - 0.08) - 12 * this.bassAmpVel;
      this.bassAmpVel += bassForce * safeDt;
      this.bassAmp = Math.max(0.03, Math.min(0.45, this.bassAmp + this.bassAmpVel * safeDt));
      this.bassPhase += safeDt * (1.8 + this.bassAmp * 6.5) * dir;

      for (let i = 0; i < this.matrixEnergy.length; i++) {
        if (this.matrixEnergy[i] > 0) {
          this.matrixEnergy[i] = Math.max(0, this.matrixEnergy[i] - safeDt * 1.85);
        }
      }

      for (let i = this.rings.length - 1; i >= 0; i--) {
        const r = this.rings[i];
        r.life += safeDt;
        r.radius += r.speed * safeDt;
        if (r.life >= r.maxLife || r.radius > r.maxRadius) {
          this.rings.splice(i, 1);
        }
      }

      for (let i = this.zigzags.length - 1; i >= 0; i--) {
        const z = this.zigzags[i];
        z.life += safeDt;
        z.x += z.vx * safeDt;
        z.y += z.vy * safeDt;
        if (z.life >= z.maxLife) this.zigzags.splice(i, 1);
      }

      for (let i = this.stamps.length - 1; i >= 0; i--) {
        const s = this.stamps[i];
        s.life += safeDt;
        s.x += s.vx * safeDt;
        s.angle += s.spin * safeDt;
        if (s.life >= s.maxLife) this.stamps.splice(i, 1);
      }

      for (let i = this.blooms.length - 1; i >= 0; i--) {
        const b = this.blooms[i];
        b.life += safeDt;
        b.radius += (b.targetRadius - b.radius) * Math.min(1, safeDt * 4.5);
        if (b.life >= b.maxLife) this.blooms.splice(i, 1);
      }

      for (const node of this.leadNodes) {
        node.age += safeDt;
        const f = 140 * (node.yTarget - node.yCurrent) - 14 * node.yVel;
        node.yVel += f * safeDt;
        node.yCurrent += node.yVel * safeDt;
      }

      for (const node of this.arpNodes) {
        node.age += safeDt;
        const f = 165 * (node.yTarget - node.yCurrent) - 13 * node.yVel;
        node.yVel += f * safeDt;
        node.yCurrent += node.yVel * safeDt;
      }
    }

    this.drawCanvas(elapsed, palette);
    this.texture.needsUpdate = true;
  }

  private drawCanvas(elapsed: number, palette: RisoPalette): void {
    const ctx = this.ctx;
    const w = this.canvasW;
    const h = this.canvasH;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const minDim = Math.min(w, h);

    if (this.needsClearPaper) {
      ctx.fillStyle = palette.paper;
      ctx.fillRect(0, 0, w, h);
      this.needsClearPaper = false;
    } else {
      // Soft trail persistence fade back to clean paper
      const fadeAlpha = 1 - this.trailPersistence * 0.65;
      const [pr, pg, pb] = palette.paperRgb;
      ctx.fillStyle = `rgba(${pr}, ${pg}, ${pb}, ${fadeAlpha.toFixed(3)})`;
      ctx.fillRect(0, 0, w, h);
    }

    // 1. Ch 8 Risograph Chord Blooms (multiply on paper, screen on dark)
    ctx.save();
    ctx.globalCompositeOperation = palette.isDark ? 'screen' : 'multiply';
    for (const b of this.blooms) {
      const t = b.life / b.maxLife;
      const alpha = Math.sin(Math.min(1, t) * Math.PI) * 0.36;
      if (alpha <= 0.005) continue;
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.rotate(b.angle);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = palette.accents[b.colorIdx % palette.accents.length];
      if (b.isPill) {
        const rx = b.pillWidth * 0.5;
        const ry = b.radius * 0.52;
        ctx.beginPath();
        ctx.roundRect(-rx, -ry, rx * 2, ry * 2, ry);
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.arc(0, 0, b.radius, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
    ctx.restore();

    // 2. Subtle 16x9 Tenori-On drafting dot matrix + Ch 3 Perc halos
    const padX = w * 0.08;
    const padY = h * 0.1;
    const spanX = w - padX * 2;
    const spanY = h - padY * 2;
    const gridScale = 1 + this.gridPulse * 0.015;

    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(gridScale, gridScale);
    ctx.translate(-cx, -cy);

    for (let r = 0; r < MATRIX_ROWS; r++) {
      for (let c = 0; c < MATRIX_COLS; c++) {
        const idx = r * MATRIX_COLS + c;
        const x = padX + (c / (MATRIX_COLS - 1)) * spanX;
        const y = padY + (r / (MATRIX_ROWS - 1)) * spanY;
        const breathe = 1.6 + Math.sin(elapsed * 1.4 + c * 0.35 + r * 0.5) * 0.45;
        const energy = this.matrixEnergy[idx];

        ctx.fillStyle = palette.guide;
        ctx.beginPath();
        ctx.arc(x, y, breathe, 0, Math.PI * 2);
        ctx.fill();

        if (energy > 0.02) {
          const color = palette.accents[this.matrixColor[idx] % palette.accents.length];
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.8 * this.strokeScale;
          ctx.globalAlpha = Math.min(1, energy);
          const rad = minDim * (0.012 + (1 - Math.min(1, energy * 0.6)) * 0.022);
          ctx.beginPath();
          ctx.arc(x, y, rad, 0, Math.PI * 2);
          ctx.stroke();

          // Crisp hairline tick crosshair
          const tick = rad + minDim * 0.009;
          ctx.beginPath();
          ctx.moveTo(x - tick, y);
          ctx.lineTo(x - rad * 0.65, y);
          ctx.moveTo(x + rad * 0.65, y);
          ctx.lineTo(x + tick, y);
          ctx.moveTo(x, y - tick);
          ctx.lineTo(x, y - rad * 0.65);
          ctx.moveTo(x, y + rad * 0.65);
          ctx.lineTo(x, y + tick);
          ctx.stroke();
          ctx.globalAlpha = 1;
        }
      }
    }
    ctx.restore();

    // 3. Delicate central architectural compass guide (rotates & snaps on Snare)
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(this.compassAngle);
    ctx.strokeStyle = palette.guide;
    ctx.lineWidth = 1.2 * this.strokeScale;
    const compassR = minDim * 0.28;
    ctx.beginPath();
    ctx.arc(0, 0, compassR, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, compassR * 0.54, 0.25, Math.PI * 1.65);
    ctx.stroke();
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * compassR * 0.85, Math.sin(a) * compassR * 0.85);
      ctx.lineTo(Math.cos(a) * compassR * 1.08, Math.sin(a) * compassR * 1.08);
      ctx.stroke();
    }
    ctx.restore();

    // 4. Ch 5 Bass: Multi-layered smooth harmonic sine/ribbon waves ("Light and Waves")
    const waveBaseY = h * 0.78;
    const waveLeft = w * 0.06;
    const waveWidth = w * 0.88;
    const waveLayers = 3;
    for (let layer = 0; layer < waveLayers; layer++) {
      ctx.save();
      ctx.strokeStyle = palette.accents[(layer + 1) % palette.accents.length];
      ctx.lineWidth = (2.8 - layer * 0.65) * this.strokeScale;
      ctx.globalAlpha = 0.85 - layer * 0.2;
      ctx.beginPath();
      const steps = 96;
      for (let s = 0; s <= steps; s++) {
        const u = s / steps;
        const x = waveLeft + u * waveWidth;
        const env = Math.sin(u * Math.PI);
        const y =
          waveBaseY +
          (layer - 1) * minDim * 0.018 +
          Math.sin(u * Math.PI * 2 * this.bassWavelength - this.bassPhase + layer * 0.7) *
            h *
            this.bassAmp *
            0.34 *
            env +
          Math.cos(u * Math.PI * 5 + elapsed * 1.3 + layer) * minDim * 0.008;
        if (s === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    }

    // 5. Ch 1 Kick: Concentric target rings ("Circles")
    for (const r of this.rings) {
      const fade = Math.max(0, 1 - r.life / r.maxLife);
      ctx.save();
      ctx.strokeStyle = palette.accents[r.colorIdx % palette.accents.length];
      ctx.lineWidth = Math.max(0.8, r.lineWidth * fade);
      ctx.globalAlpha = fade * 0.92;
      if (r.dashed) {
        ctx.setLineDash([minDim * 0.015, minDim * 0.012]);
      }
      ctx.beginPath();
      ctx.arc(cx, cy, r.radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 6. Ch 2 Snare: Crisp diagonal zig-zag architectural bars ("Kira Kira Zig Zag")
    for (const z of this.zigzags) {
      const fade = Math.max(0, 1 - z.life / z.maxLife);
      ctx.save();
      ctx.translate(z.x, z.y);
      ctx.rotate(z.angle);
      ctx.strokeStyle = palette.accents[z.colorIdx % palette.accents.length];
      ctx.lineWidth = z.lineWidth;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'miter';
      ctx.globalAlpha = fade;
      ctx.beginPath();
      const halfLen = z.length * 0.5;
      for (let i = 0; i <= z.segments; i++) {
        const px = -halfLen + (i / z.segments) * z.length;
        const py = (i % 2 === 0 ? -1 : 1) * z.amp * fade;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
      ctx.restore();
    }

    // 7. Ch 4 Sample: Rotating Bauhaus split semi-circle / wedge stamps
    for (const s of this.stamps) {
      const t = s.life / s.maxLife;
      const alpha = Math.sin(Math.min(1, t) * Math.PI) * 0.9;
      ctx.save();
      ctx.translate(s.x, s.y);
      ctx.rotate(s.angle);
      ctx.globalAlpha = alpha;
      const accent = palette.accents[s.colorIdx % palette.accents.length];

      if (s.kind === 0) {
        ctx.fillStyle = accent;
        ctx.beginPath();
        ctx.arc(0, 0, s.size, 0, Math.PI);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = palette.ink;
        ctx.lineWidth = 2 * this.strokeScale;
        ctx.beginPath();
        ctx.arc(0, 0, s.size, Math.PI, Math.PI * 2);
        ctx.stroke();
      } else if (s.kind === 1) {
        ctx.fillStyle = accent;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, s.size, 0, Math.PI * 1.5);
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.strokeStyle = accent;
        ctx.lineWidth = 2.6 * this.strokeScale;
        ctx.beginPath();
        ctx.arc(0, 0, s.size * 0.85, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(-s.size, 0);
        ctx.lineTo(s.size, 0);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 8. Ch 6 Lead: Pitch constellation polyline with circular node pins & vertical stems
    if (this.leadNodes.length > 1) {
      const sorted = [...this.leadNodes].sort((a, b) => a.xNorm - b.xNorm);
      ctx.save();
      ctx.strokeStyle = palette.ink;
      ctx.lineWidth = 1.9 * this.strokeScale;
      ctx.globalAlpha = 0.82;
      ctx.beginPath();
      for (let i = 0; i < sorted.length; i++) {
        const px = sorted[i].xNorm * w;
        const py = sorted[i].yCurrent * h;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();

      for (const node of sorted) {
        const px = node.xNorm * w;
        const py = node.yCurrent * h;
        const fresh = Math.max(0, 1 - node.age * 0.45);
        const accent = palette.accents[node.colorIdx % palette.accents.length];

        // Thin vertical stem to baseline
        ctx.strokeStyle = palette.guide;
        ctx.lineWidth = 1.1 * this.strokeScale;
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px, h * 0.72);
        ctx.stroke();

        // Node pin
        const pinR = minDim * (0.006 + fresh * 0.007);
        ctx.fillStyle = fresh > 0.2 ? accent : palette.ink;
        ctx.beginPath();
        ctx.arc(px, py, pinR, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // 9. Ch 7 Arp: Companion polygraph pitch trace with dashed ink polyline, upward stems & tie-lines
    if (this.arpNodes.length > 1) {
      const sortedArp = [...this.arpNodes].sort((a, b) => a.xNorm - b.xNorm);
      const sortedLead = [...this.leadNodes].sort((a, b) => a.xNorm - b.xNorm);

      ctx.save();

      // Subtle harmonic tie-lines linking Arp nodes to nearest Lead nodes
      if (sortedLead.length > 0) {
        ctx.strokeStyle = palette.guide;
        ctx.lineWidth = 1.0 * this.strokeScale;
        ctx.setLineDash([3 * this.strokeScale, 4 * this.strokeScale]);
        for (const node of sortedArp) {
          let nearest = sortedLead[0];
          let bestDist = Math.abs(nearest.xNorm - node.xNorm);
          for (let k = 1; k < sortedLead.length; k++) {
            const d = Math.abs(sortedLead[k].xNorm - node.xNorm);
            if (d < bestDist) {
              bestDist = d;
              nearest = sortedLead[k];
            }
          }
          if (bestDist < 0.085) {
            ctx.beginPath();
            ctx.moveTo(node.xNorm * w, node.yCurrent * h);
            ctx.lineTo(nearest.xNorm * w, nearest.yCurrent * h);
            ctx.stroke();
          }
        }
      }

      // Dashed companion polygraph trace
      const lastArpColor = sortedArp[sortedArp.length - 1]?.colorIdx ?? 1;
      ctx.strokeStyle = palette.accents[(lastArpColor + 1) % palette.accents.length];
      ctx.lineWidth = 1.75 * this.strokeScale;
      ctx.globalAlpha = 0.85;
      ctx.setLineDash([7 * this.strokeScale, 4 * this.strokeScale]);
      ctx.beginPath();
      for (let i = 0; i < sortedArp.length; i++) {
        const px = sortedArp[i].xNorm * w;
        const py = sortedArp[i].yCurrent * h;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
      ctx.setLineDash([]);

      // Upward datum stems & ringed node pins (mirrored against Lead's downward stems)
      for (const node of sortedArp) {
        const px = node.xNorm * w;
        const py = node.yCurrent * h;
        const fresh = Math.max(0, 1 - node.age * 0.45);
        const accent = palette.accents[(node.colorIdx + 1) % palette.accents.length];

        ctx.strokeStyle = palette.guide;
        ctx.lineWidth = 1.05 * this.strokeScale;
        ctx.globalAlpha = 0.72;
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px, h * 0.16);
        ctx.stroke();

        const pinR = minDim * (0.0065 + fresh * 0.0075);
        ctx.globalAlpha = 0.92;
        ctx.strokeStyle = fresh > 0.15 ? accent : palette.ink;
        ctx.lineWidth = 2.0 * this.strokeScale;
        ctx.beginPath();
        ctx.arc(px, py, pinR, 0, Math.PI * 2);
        ctx.stroke();

        if (fresh > 0.25) {
          ctx.fillStyle = accent;
          ctx.beginPath();
          ctx.arc(px, py, pinR * 0.42, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
    }

    // 10. Subtle Tape Ch 11 drafting margin indicator when tape transport is altered
    if (this.tapeAlteration > 0.04 || this.tapeLoopActive || Math.abs(this.tapeSpeed - 1.0) > 0.04) {
      ctx.save();
      ctx.font = `600 ${Math.round(minDim * 0.02)}px monospace`;
      ctx.fillStyle = palette.ink;
      ctx.globalAlpha = 0.55;
      const tapeTag = this.tapeLoopActive
        ? `LOOP ${this.tapeSpeed.toFixed(1)}x`
        : this.tapeSpeed < 0
          ? `REV ${this.tapeSpeed.toFixed(1)}x`
          : Math.abs(this.tapeSpeed) < 0.05
            ? 'TAPE STOP'
            : `TAPE ${this.tapeSpeed.toFixed(1)}x`;
      ctx.fillText(tapeTag, padX, h - padY * 0.35);
      ctx.restore();
    }
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.texture.dispose();
  }
}
