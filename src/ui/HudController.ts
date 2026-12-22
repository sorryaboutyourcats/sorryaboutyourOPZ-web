import type { FxState } from '../fx/FxState';
import type { DemoSequencer } from '../midi/DemoSequencer';
import type { OpzMidiBus } from '../midi/OpzMidiBus';
import {
  OPZ_PUNCH_IN_MAP,
  OPZ_TRACK_MAP,
  PUNCH_IN_BY_NOTE,
  PUNCH_IN_CHANNEL,
  TAPE_CHANNEL,
  TRACK_BY_CHANNEL,
} from '../midi/opzMapping';
import type { TapePreset, TapeState } from '../midi/TapeState';
import type {
  MidiAccessStatus,
  MidiDeviceInfo,
  MidiNoteEvent,
  PunchInBank,
  TapeSnapshot,
} from '../midi/types';
import type { VisualizerModeId } from '../scenes/VisualizerScene';
import type { WebcamScene } from '../scenes/WebcamScene';
import type { XrStageRig, XrStatus } from '../xr/XrStageRig';

export interface ModeMeta {
  id: VisualizerModeId;
  key: string;
  label: string;
  title: string;
  description?: string;
}

export interface HudCallbacks {
  onSelectMode: (modeId: VisualizerModeId) => void;
  onToggleFullscreen: () => void;
  onToggleFullscreen169: () => void;
  onToggleVideoPanel?: () => void;
  onStopVideos?: () => void;
  onOpenLoopsPanel?: () => void;
  onRestartLoops?: () => void;
  onCubeBaseChange?: (modeId: VisualizerModeId) => void;
  onCubeStopSpin?: () => void;
  onCubeResetSpin?: () => void;
  onBpmChange?: (bpm: number) => void;
}

export class HudController {
  private root: HTMLElement;
  private midiBus: OpzMidiBus;
  private fxState: FxState;
  private tapeState: TapeState;
  private demo: DemoSequencer;
  private webcamScene: WebcamScene;
  private xrRig: XrStageRig;
  private modes: ModeMeta[];
  private callbacks: HudCallbacks;

  private activeModeId: VisualizerModeId = 'mario';
  private activeBank: PunchInBank = 'drum';
  private latchMode = false;
  private collapsed = false;

  private pillEl!: HTMLElement;
  private midiLedEl!: HTMLElement;
  private pillModeEl!: HTMLElement;
  private hudToggleBtn!: HTMLButtonElement;
  private pillVideosBtn!: HTMLButtonElement;
  private deckVideosBtn!: HTMLButtonElement;
  private musicPlaying = false;
  private pointerHoveringPill = false;
  private pillIdleTimer = 0;
  private musicIdleTimer = 0;
  private modeToastEl!: HTMLElement;
  private deckEl!: HTMLElement;
  private midiSelectEl!: HTMLSelectElement;
  private demoBtn!: HTMLButtonElement;
  private bpmSlider!: HTMLInputElement;
  private bpmLabelEl!: HTMLElement;
  private vrBtn!: HTMLButtonElement;
  private arBtn!: HTMLButtonElement;
  private xrModeBtn!: HTMLButtonElement;
  private webcamControlsEl!: HTMLElement;
  private webcamStartBtn!: HTMLButtonElement;
  private webcamMirrorBtn!: HTMLButtonElement;
  private loopControlsEl!: HTMLElement;
  private cubeControlsEl!: HTMLElement;
  private cubeBaseSelectEl!: HTMLSelectElement;
  private tapeBarEl!: HTMLElement;
  private tapeBadgeEl!: HTMLElement;
  private tapeEventEl!: HTMLElement;
  private tapeLoopBtn!: HTMLButtonElement;
  private tapePresetButtons = new Map<TapePreset, HTMLButtonElement>();
  private latchBtn!: HTMLButtonElement;
  private drumBankBtn!: HTMLButtonElement;
  private synthBankBtn!: HTMLButtonElement;
  private fxGridEl!: HTMLElement;
  private monitorEl!: HTMLElement;

  private modeButtons = new Map<VisualizerModeId, HTMLButtonElement>();
  private trackPadEls = new Map<number, HTMLButtonElement>();
  private trackTimers = new Map<number, number>();
  private fxPadEls = new Map<number, HTMLButtonElement>();
  private toastTimer = 0;
  private ledPulseTimer = 0;

  constructor(
    root: HTMLElement,
    midiBus: OpzMidiBus,
    fxState: FxState,
    tapeState: TapeState,
    demo: DemoSequencer,
    webcamScene: WebcamScene,
    xrRig: XrStageRig,
    modes: ModeMeta[],
    callbacks: HudCallbacks,
  ) {
    this.root = root;
    this.midiBus = midiBus;
    this.fxState = fxState;
    this.tapeState = tapeState;
    this.demo = demo;
    this.webcamScene = webcamScene;
    this.xrRig = xrRig;
    this.modes = modes;
    this.callbacks = callbacks;

    this.renderDOM();
    this.bindSubscriptions();
  }

  private shouldShowFullscreen169(): boolean {
    const screenAspect = window.screen.width / Math.max(1, window.screen.height);
    const viewAspect = window.innerWidth / Math.max(1, window.innerHeight);
    const inIframe = window.self !== window.top;
    return (
      inIframe ||
      Math.abs(screenAspect - 16 / 9) >= 0.06 ||
      Math.abs(viewAspect - 16 / 9) >= 0.06
    );
  }

  private renderDOM(): void {
    this.root.innerHTML = '';

    const show169 = this.shouldShowFullscreen169();
    const inIframe = window.self !== window.top;

    // 1. Top-left compact corner pill
    const pill = document.createElement('div');
    pill.className = 'hud-pill';
    pill.innerHTML = `
      <h1 class="hud-brand">
        <span class="midi-led" id="hud-midi-led"></span>
        <span>OP-Z</span>
      </h1>
      <span class="pill-sep"></span>
      <span class="pill-mode-label" id="hud-pill-mode">1 · Mario & Friends</span>
      <button type="button" class="pill-btn" id="pill-videos-btn" title="Video Triggers Overlay [V]">Clips</button>
      <button type="button" class="pill-btn" id="hud-toggle-btn" title="Toggle HUD (Tab)">Hide HUD [Tab]</button>
      <button type="button" class="pill-btn" id="pill-fullscreen-btn" title="Toggle Fullscreen">Fullscreen</button>
      <button type="button" class="pill-btn" id="pill-fullscreen-169-btn" title="Fullscreen constrained to 16:9 with black sidebars" style="${show169 ? '' : 'display:none'}">Fullscreen (16:9)</button>
      ${inIframe ? '<button type="button" class="pill-btn" id="pill-expand-btn" title="Open full-window standalone view">Expand ↗</button>' : ''}
    `;
    this.root.appendChild(pill);
    this.pillEl = pill;
    this.midiLedEl = pill.querySelector('#hud-midi-led')!;
    this.pillModeEl = pill.querySelector('#hud-pill-mode')!;
    this.pillVideosBtn = pill.querySelector('#pill-videos-btn')!;
    this.pillVideosBtn.addEventListener('click', () => this.callbacks.onToggleVideoPanel?.());
    this.hudToggleBtn = pill.querySelector('#hud-toggle-btn')!;
    this.hudToggleBtn.addEventListener('click', () => this.toggleCollapsed());
    pill.querySelector('#pill-fullscreen-btn')!.addEventListener('click', () => this.callbacks.onToggleFullscreen());
    const pillFs169Btn = pill.querySelector('#pill-fullscreen-169-btn') as HTMLButtonElement;
    pillFs169Btn.addEventListener('click', () => this.callbacks.onToggleFullscreen169());
    pill.querySelector('#pill-expand-btn')?.addEventListener('click', () => {
      window.open('https://sorryaboutyourcats.github.io/sorryaboutyourOPZ-web/', '_blank', 'noopener');
    });
    pill.addEventListener('pointerenter', () => {
      this.pointerHoveringPill = true;
      this.revealPillTemporarily();
    });
    pill.addEventListener('pointerleave', () => {
      this.pointerHoveringPill = false;
      this.schedulePillFade(1200);
    });

    // 2. Top-right mode toast
    this.modeToastEl = document.createElement('div');
    this.modeToastEl.className = 'mode-toast';
    this.root.appendChild(this.modeToastEl);

    // 3. Bottom OP-Z Deck
    this.deckEl = document.createElement('section');
    this.deckEl.className = 'opz-deck';
    this.deckEl.setAttribute('aria-label', 'OP-Z Visualizer Controls');

    // Toolbar
    const toolbar = document.createElement('div');
    toolbar.className = 'deck-toolbar';

    const leftGroup = document.createElement('div');
    leftGroup.className = 'toolbar-group';

    this.midiSelectEl = document.createElement('select');
    this.midiSelectEl.className = 'deck-select';
    this.midiSelectEl.id = 'midi-input-select';
    this.midiSelectEl.setAttribute('aria-label', 'MIDI Input Device');
    this.midiSelectEl.addEventListener('change', () => {
      this.midiBus.selectInput(this.midiSelectEl.value);
    });
    leftGroup.appendChild(this.midiSelectEl);

    const rescanMidiBtn = document.createElement('button');
    rescanMidiBtn.type = 'button';
    rescanMidiBtn.className = 'deck-btn';
    rescanMidiBtn.id = 'midi-rescan-btn';
    rescanMidiBtn.textContent = '↻ MIDI';
    rescanMidiBtn.title = 'Rescan USB / Web MIDI devices';
    rescanMidiBtn.addEventListener('click', () => {
      this.monitorEl.textContent = 'MIDI: Rescanning devices…';
      void this.midiBus.rescan().then(() => {
        const count = this.midiBus.getDevices().length;
        const st = this.midiBus.getStatus();
        this.monitorEl.textContent =
          count > 0
            ? `MIDI: Found ${count} input(s) (${this.midiBus.getDevices().map((d) => d.name).join(', ')})`
            : `MIDI: 0 inputs visible to browser (status: ${st})`;
      });
    });
    leftGroup.appendChild(rescanMidiBtn);

    // Webcam contextual controls
    this.webcamControlsEl = document.createElement('div');
    this.webcamControlsEl.className = 'toolbar-group hidden';

    this.webcamStartBtn = document.createElement('button');
    this.webcamStartBtn.type = 'button';
    this.webcamStartBtn.className = 'deck-btn accent-mint';
    this.webcamStartBtn.id = 'webcam-toggle-btn';
    this.webcamStartBtn.textContent = 'Enable Camera';
    this.webcamStartBtn.addEventListener('click', () => {
      const st = this.webcamScene.getStatus().status;
      if (st === 'active') this.webcamScene.stopWebcam();
      else void this.webcamScene.startWebcam();
    });

    this.webcamMirrorBtn = document.createElement('button');
    this.webcamMirrorBtn.type = 'button';
    this.webcamMirrorBtn.className = 'deck-btn active';
    this.webcamMirrorBtn.id = 'webcam-mirror-btn';
    this.webcamMirrorBtn.textContent = 'Mirror';
    this.webcamMirrorBtn.addEventListener('click', () => {
      this.webcamScene.setMirrored(!this.webcamScene.getStatus().mirrored);
    });

    this.webcamControlsEl.appendChild(this.webcamStartBtn);
    this.webcamControlsEl.appendChild(this.webcamMirrorBtn);
    leftGroup.appendChild(this.webcamControlsEl);

    // Video Loops #8 contextual controls
    this.loopControlsEl = document.createElement('div');
    this.loopControlsEl.className = 'toolbar-group hidden';

    const editLoopsBtn = document.createElement('button');
    editLoopsBtn.type = 'button';
    editLoopsBtn.className = 'deck-btn accent-mint';
    editLoopsBtn.id = 'loops-edit-btn';
    editLoopsBtn.textContent = 'Edit Loops';
    editLoopsBtn.title = 'Open BG Loops #8 tab to drop clips and set boomerang loop points';
    editLoopsBtn.addEventListener('click', () => this.callbacks.onOpenLoopsPanel?.());

    const restartLoopsBtn = document.createElement('button');
    restartLoopsBtn.type = 'button';
    restartLoopsBtn.className = 'deck-btn';
    restartLoopsBtn.id = 'loops-restart-btn';
    restartLoopsBtn.textContent = 'Restart Beat 0';
    restartLoopsBtn.title = 'Snap background loop sequence back to Loop 1, Beat 0';
    restartLoopsBtn.addEventListener('click', () => this.callbacks.onRestartLoops?.());

    this.loopControlsEl.appendChild(editLoopsBtn);
    this.loopControlsEl.appendChild(restartLoopsBtn);
    leftGroup.appendChild(this.loopControlsEl);

    // Cube #9 contextual controls
    this.cubeControlsEl = document.createElement('div');
    this.cubeControlsEl.className = 'toolbar-group hidden';

    this.cubeBaseSelectEl = document.createElement('select');
    this.cubeBaseSelectEl.className = 'deck-select';
    this.cubeBaseSelectEl.id = 'cube-base-select';
    this.cubeBaseSelectEl.setAttribute('aria-label', 'Cube Background Visualizer');
    this.cubeBaseSelectEl.title = 'Visualizer shown on unassigned Cube #9 sides';
    for (const m of this.modes) {
      if (m.id === 'cube') continue;
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = `BG: ${m.key} ${m.label}`;
      this.cubeBaseSelectEl.appendChild(opt);
    }
    this.cubeBaseSelectEl.addEventListener('change', () => {
      this.callbacks.onCubeBaseChange?.(this.cubeBaseSelectEl.value as VisualizerModeId);
    });

    const stopSpinBtn = document.createElement('button');
    stopSpinBtn.type = 'button';
    stopSpinBtn.className = 'deck-btn';
    stopSpinBtn.id = 'cube-stop-spin-btn';
    stopSpinBtn.textContent = 'Stop Spin';
    stopSpinBtn.title = 'Stop cube rotation (or drag & hold still)';
    stopSpinBtn.addEventListener('click', () => this.callbacks.onCubeStopSpin?.());

    const resetSpinBtn = document.createElement('button');
    resetSpinBtn.type = 'button';
    resetSpinBtn.className = 'deck-btn';
    resetSpinBtn.id = 'cube-reset-spin-btn';
    resetSpinBtn.textContent = 'Reset Cube';
    resetSpinBtn.title = 'Reset cube angle & gentle default spin';
    resetSpinBtn.addEventListener('click', () => this.callbacks.onCubeResetSpin?.());

    this.cubeControlsEl.append(this.cubeBaseSelectEl, stopSpinBtn, resetSpinBtn);
    leftGroup.appendChild(this.cubeControlsEl);

    const rightGroup = document.createElement('div');
    rightGroup.className = 'toolbar-group';

    this.demoBtn = document.createElement('button');
    this.demoBtn.type = 'button';
    this.demoBtn.className = 'deck-btn accent-coral';
    this.demoBtn.id = 'demo-toggle-btn';
    this.demoBtn.innerHTML = `<span class="key-badge">Space</span><span>Demo Groove</span>`;
    this.demoBtn.addEventListener('click', () => this.demo.toggle());
    rightGroup.appendChild(this.demoBtn);

    const bpmWrap = document.createElement('label');
    bpmWrap.className = 'bpm-control';
    bpmWrap.innerHTML = `<span id="bpm-val">124 BPM</span>`;
    this.bpmLabelEl = bpmWrap.querySelector('#bpm-val')!;
    this.bpmSlider = document.createElement('input');
    this.bpmSlider.type = 'range';
    this.bpmSlider.min = '40';
    this.bpmSlider.max = '200';
    this.bpmSlider.value = String(this.demo.getBpm());
    this.bpmSlider.className = 'bpm-slider';
    this.bpmSlider.id = 'demo-bpm-slider';
    this.bpmSlider.addEventListener('input', () => {
      const v = Number(this.bpmSlider.value);
      this.demo.setBpm(v);
      this.bpmLabelEl.textContent = `${v} BPM`;
      this.callbacks.onBpmChange?.(v);
    });
    bpmWrap.appendChild(this.bpmSlider);
    rightGroup.appendChild(bpmWrap);

    this.deckVideosBtn = document.createElement('button');
    this.deckVideosBtn.type = 'button';
    this.deckVideosBtn.className = 'deck-btn accent-mint';
    this.deckVideosBtn.id = 'videos-toggle-btn';
    this.deckVideosBtn.title = 'Open Video Triggers drag-and-drop overlay panel [V]';
    this.deckVideosBtn.innerHTML = `<span class="key-badge">V</span><span>Clips</span>`;
    this.deckVideosBtn.addEventListener('click', () => this.callbacks.onToggleVideoPanel?.());
    rightGroup.appendChild(this.deckVideosBtn);

    const fsBtn = document.createElement('button');
    fsBtn.type = 'button';
    fsBtn.className = 'deck-btn';
    fsBtn.id = 'fullscreen-btn';
    fsBtn.textContent = 'Fullscreen';
    fsBtn.addEventListener('click', () => this.callbacks.onToggleFullscreen());
    rightGroup.appendChild(fsBtn);

    const fs169Btn = document.createElement('button');
    fs169Btn.type = 'button';
    fs169Btn.className = 'deck-btn';
    fs169Btn.id = 'fullscreen-169-btn';
    fs169Btn.textContent = 'Fullscreen (16:9)';
    fs169Btn.style.display = show169 ? '' : 'none';
    fs169Btn.addEventListener('click', () => this.callbacks.onToggleFullscreen169());
    rightGroup.appendChild(fs169Btn);

    const syncFs169 = (): void => {
      const display = this.shouldShowFullscreen169() ? '' : 'none';
      pillFs169Btn.style.display = display;
      fs169Btn.style.display = display;
    };
    window.addEventListener('resize', syncFs169);
    document.addEventListener('fullscreenchange', syncFs169);

    if (inIframe) {
      const expandBtn = document.createElement('button');
      expandBtn.type = 'button';
      expandBtn.className = 'deck-btn';
      expandBtn.id = 'expand-btn';
      expandBtn.textContent = 'Expand ↗';
      expandBtn.title = 'Open full-window standalone view';
      expandBtn.addEventListener('click', () => {
        window.open('https://sorryaboutyourcats.github.io/sorryaboutyourOPZ-web/', '_blank', 'noopener');
      });
      rightGroup.appendChild(expandBtn);
    }

    this.vrBtn = document.createElement('button');
    this.vrBtn.type = 'button';
    this.vrBtn.className = 'deck-btn accent-mint';
    this.vrBtn.id = 'webxr-vr-btn';
    this.vrBtn.textContent = 'VR N/A';
    this.vrBtn.disabled = true;
    this.vrBtn.addEventListener('click', () => void this.xrRig.toggleVR());
    rightGroup.appendChild(this.vrBtn);

    this.arBtn = document.createElement('button');
    this.arBtn.type = 'button';
    this.arBtn.className = 'deck-btn accent-mint';
    this.arBtn.id = 'webxr-ar-btn';
    this.arBtn.textContent = 'AR N/A';
    this.arBtn.disabled = true;
    this.arBtn.style.display = 'none';
    this.arBtn.addEventListener('click', () => void this.xrRig.toggleAR());
    rightGroup.appendChild(this.arBtn);

    this.xrModeBtn = document.createElement('button');
    this.xrModeBtn.type = 'button';
    this.xrModeBtn.className = 'deck-btn';
    this.xrModeBtn.id = 'webxr-mode-btn';
    this.xrModeBtn.textContent = 'XR: 3D';
    this.xrModeBtn.title = 'Switch WebXR view between Native 3D stereo and curved Cinema Screen';
    this.xrModeBtn.disabled = true;
    this.xrModeBtn.style.display = 'none';
    this.xrModeBtn.addEventListener('click', () => this.xrRig.togglePreferCinemaScreen());
    rightGroup.appendChild(this.xrModeBtn);

    const panicBtn = document.createElement('button');
    panicBtn.type = 'button';
    panicBtn.className = 'deck-btn';
    panicBtn.id = 'panic-fx-btn';
    panicBtn.innerHTML = `<span class="key-badge">Esc</span><span>Clear FX</span>`;
    panicBtn.addEventListener('click', () => {
      this.fxState.resetAll();
      this.tapeState.reset();
      this.callbacks.onStopVideos?.();
      this.midiBus.releaseAllVirtualNotes();
    });
    rightGroup.appendChild(panicBtn);

    toolbar.appendChild(leftGroup);
    toolbar.appendChild(rightGroup);
    this.deckEl.appendChild(toolbar);

    // Dedicated Visualizers Selector Bar
    const modeBar = document.createElement('div');
    modeBar.className = 'mode-bar';
    modeBar.setAttribute('aria-label', 'Visualizer Modes');
    const modeLabel = document.createElement('span');
    modeLabel.className = 'mode-bar-label';
    modeLabel.textContent = 'Visualizers';
    modeBar.appendChild(modeLabel);

    for (const m of this.modes) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `deck-btn${m.id === this.activeModeId ? ' active' : ''}`;
      btn.id = `mode-btn-${m.id}`;
      btn.title = m.description ?? m.title;
      btn.innerHTML = `<span class="key-badge">${m.key}</span><span>${m.label}</span>`;
      btn.addEventListener('click', () => this.callbacks.onSelectMode(m.id));
      modeBar.appendChild(btn);
      this.modeButtons.set(m.id, btn);
    }
    this.deckEl.appendChild(modeBar);

    // Tape Track Strip (Ch 11)
    this.tapeBarEl = document.createElement('div');
    this.tapeBarEl.className = 'tape-bar';
    this.tapeBarEl.setAttribute('aria-label', 'OP-Z Tape Track Controls');

    const tapeInfo = document.createElement('div');
    tapeInfo.className = 'tape-info';
    tapeInfo.innerHTML = `
      <span class="mode-bar-label">Tape (Ch 11)</span>
      <span class="tape-badge" id="tape-status-badge">CLEAN 1.0×</span>
      <span class="tape-event" id="tape-event-text">Clean (1.0×)</span>
    `;
    this.tapeBadgeEl = tapeInfo.querySelector('#tape-status-badge')!;
    this.tapeEventEl = tapeInfo.querySelector('#tape-event-text')!;

    const tapeActions = document.createElement('div');
    tapeActions.className = 'tape-actions';

    this.tapeLoopBtn = document.createElement('button');
    this.tapeLoopBtn.type = 'button';
    this.tapeLoopBtn.className = 'deck-btn accent-amber';
    this.tapeLoopBtn.id = 'tape-loop-btn';
    this.tapeLoopBtn.textContent = 'Loop';
    this.tapeLoopBtn.title = 'Toggle Ch 11 Tape micro-loop stutter';
    this.tapeLoopBtn.addEventListener('click', () => {
      const active = this.tapeState.getSnapshot().loopActive;
      this.tapeState.setVirtualLoop(!active);
    });
    tapeActions.appendChild(this.tapeLoopBtn);

    const presets: Array<{ preset: TapePreset; label: string }> = [
      { preset: 'half', label: '0.5×' },
      { preset: 'double', label: '2.0×' },
      { preset: 'stop', label: 'Stop' },
      { preset: 'reverse', label: 'Rev' },
    ];
    for (const item of presets) {
      const pBtn = document.createElement('button');
      pBtn.type = 'button';
      pBtn.className = 'deck-btn accent-coral';
      pBtn.id = `tape-preset-${item.preset}`;
      pBtn.textContent = item.label;
      pBtn.addEventListener('click', () => {
        const isActive = pBtn.classList.contains('active');
        this.tapeState.setVirtualPreset(isActive ? 'clean' : item.preset);
      });
      tapeActions.appendChild(pBtn);
      this.tapePresetButtons.set(item.preset, pBtn);
    }

    const tapeResetBtn = document.createElement('button');
    tapeResetBtn.type = 'button';
    tapeResetBtn.className = 'deck-btn';
    tapeResetBtn.id = 'tape-reset-btn';
    tapeResetBtn.textContent = 'Reset';
    tapeResetBtn.addEventListener('click', () => this.tapeState.reset());
    tapeActions.appendChild(tapeResetBtn);

    this.tapeBarEl.appendChild(tapeInfo);
    this.tapeBarEl.appendChild(tapeActions);
    this.deckEl.appendChild(this.tapeBarEl);

    // Track Pads (Ch 1-8)
    const trackHead = document.createElement('div');
    trackHead.className = 'deck-section-head';
    trackHead.innerHTML = `
      <span class="section-label">OP-Z Track Channels (Ch 1–8 · Keys Q–I)</span>
    `;
    this.deckEl.appendChild(trackHead);

    const trackGrid = document.createElement('div');
    trackGrid.className = 'track-grid';
    for (const track of OPZ_TRACK_MAP) {
      const pad = document.createElement('button');
      pad.type = 'button';
      pad.className = 'track-pad';
      pad.id = `track-pad-ch${track.channel}`;
      pad.style.setProperty('--pad-accent', track.accentHex);
      pad.innerHTML = `
        <div class="track-pad-top">
          <span class="track-ch">CH ${track.channel} · ${track.keyHint}</span>
          <span class="track-dot"></span>
        </div>
        <span class="track-name">${track.name}</span>
        <span class="track-chars">${track.characters.join(', ')}</span>
      `;
      pad.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        pad.setPointerCapture(e.pointerId);
        this.midiBus.triggerNoteOn(track.channel, 60, 1, 'virtual');
      });
      const release = () => this.midiBus.triggerNoteOff(track.channel, 60, 'virtual');
      pad.addEventListener('pointerup', release);
      pad.addEventListener('pointercancel', release);

      trackGrid.appendChild(pad);
      this.trackPadEls.set(track.channel, pad);
    }
    this.deckEl.appendChild(trackGrid);

    // Punch-In FX Bank Header & Grid (Ch 13, Notes 101-124)
    const fxHead = document.createElement('div');
    fxHead.className = 'deck-section-head';

    const fxHeadLeft = document.createElement('div');
    fxHeadLeft.className = 'toolbar-group';
    const fxLabel = document.createElement('span');
    fxLabel.className = 'section-label';
    fxLabel.textContent = 'OP-Z Punch-In FX (Ch 13 · Notes 101–124 · Shift+Click or Latch to hold)';
    fxHeadLeft.appendChild(fxLabel);

    const fxHeadRight = document.createElement('div');
    fxHeadRight.className = 'toolbar-group';

    this.drumBankBtn = document.createElement('button');
    this.drumBankBtn.type = 'button';
    this.drumBankBtn.className = 'deck-btn accent-coral active';
    this.drumBankBtn.id = 'bank-drum-btn';
    this.drumBankBtn.textContent = 'Drum FX (101–112)';
    this.drumBankBtn.addEventListener('click', () => this.setActiveBank('drum'));

    this.synthBankBtn = document.createElement('button');
    this.synthBankBtn.type = 'button';
    this.synthBankBtn.className = 'deck-btn accent-amber';
    this.synthBankBtn.id = 'bank-synth-btn';
    this.synthBankBtn.textContent = 'Synth FX (113–124)';
    this.synthBankBtn.addEventListener('click', () => this.setActiveBank('synth'));

    const flipBankHint = document.createElement('button');
    flipBankHint.type = 'button';
    flipBankHint.className = 'deck-btn';
    flipBankHint.id = 'bank-flip-btn';
    flipBankHint.innerHTML = `<span class="key-badge">B</span><span>Switch Bank</span>`;
    flipBankHint.addEventListener('click', () => this.toggleBank());

    this.latchBtn = document.createElement('button');
    this.latchBtn.type = 'button';
    this.latchBtn.className = 'deck-btn accent-amber';
    this.latchBtn.id = 'fx-latch-btn';
    this.latchBtn.textContent = 'Latch: Off';
    this.latchBtn.addEventListener('click', () => {
      this.latchMode = !this.latchMode;
      this.latchBtn.classList.toggle('active', this.latchMode);
      this.latchBtn.textContent = this.latchMode ? 'Latch: On' : 'Latch: Off';
    });

    fxHeadRight.appendChild(this.drumBankBtn);
    fxHeadRight.appendChild(this.synthBankBtn);
    fxHeadRight.appendChild(flipBankHint);
    fxHeadRight.appendChild(this.latchBtn);
    fxHead.appendChild(fxHeadLeft);
    fxHead.appendChild(fxHeadRight);
    this.deckEl.appendChild(fxHead);

    this.fxGridEl = document.createElement('div');
    this.fxGridEl.className = 'fx-grid';
    this.deckEl.appendChild(this.fxGridEl);
    this.renderFxPads();

    // Footer monitor
    const footer = document.createElement('div');
    footer.className = 'deck-footer';
    footer.innerHTML = `
      <span>Keys: 1–${this.modes.length} Modes · Q–I Tracks · A–Enter Punch-In FX · B Bank · Tab HUD · Esc Clear</span>
      <span class="midi-monitor" id="midi-monitor">MIDI: Waiting for OP-Z or virtual trigger…</span>
    `;
    this.monitorEl = footer.querySelector('#midi-monitor')!;
    this.deckEl.appendChild(footer);

    this.root.appendChild(this.deckEl);
  }

  private renderFxPads(): void {
    this.fxGridEl.innerHTML = '';
    this.fxPadEls.clear();

    const items = OPZ_PUNCH_IN_MAP.filter((item) => item.bank === this.activeBank);
    for (const fx of items) {
      const pad = document.createElement('button');
      pad.type = 'button';
      pad.className = `fx-pad${fx.bank === 'synth' ? ' synth-bank' : ''}`;
      pad.id = `fx-pad-${fx.note}`;
      pad.title = `${fx.fxLabel} (${fx.opzLabel}) · Ch 13 Note ${fx.note} · Key ${fx.keyHint}`;
      pad.innerHTML = `
        <div class="fx-pad-top">
          <span class="fx-note">${fx.note}</span>
          <span class="fx-note">${fx.keyHint}</span>
        </div>
        <span class="fx-name">${fx.fxLabel}</span>
        <span class="fx-opz">${fx.opzLabel}</span>
      `;

      let usedLatch = false;
      pad.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        usedLatch = this.latchMode || e.shiftKey;
        if (usedLatch) {
          if (this.fxState.isNoteActive(fx.note)) {
            this.fxState.setNoteLatched(fx.note, false);
            this.midiBus.triggerNoteOff(PUNCH_IN_CHANNEL, fx.note, 'virtual');
          } else {
            this.fxState.setNoteLatched(fx.note, true);
            this.midiBus.triggerNoteOn(PUNCH_IN_CHANNEL, fx.note, 1, 'virtual');
          }
        } else {
          pad.setPointerCapture(e.pointerId);
          this.fxState.setNoteLatched(fx.note, false);
          this.midiBus.triggerNoteOn(PUNCH_IN_CHANNEL, fx.note, 1, 'virtual');
        }
      });

      const releaseMomentary = () => {
        if (!usedLatch && !this.fxState.isNoteLatched(fx.note)) {
          this.midiBus.triggerNoteOff(PUNCH_IN_CHANNEL, fx.note, 'virtual');
        }
      };
      pad.addEventListener('pointerup', releaseMomentary);
      pad.addEventListener('pointercancel', releaseMomentary);

      this.fxGridEl.appendChild(pad);
      this.fxPadEls.set(fx.note, pad);
    }
    this.syncFxPadHighlights();
  }

  private bindSubscriptions(): void {
    this.midiBus.onDevicesChange((devices, selectedId, status) => {
      this.updateMidiDevicesUI(devices, selectedId, status);
    });

    this.midiBus.onNote((ev) => this.handleMidiNoteForUI(ev));

    this.midiBus.onClock((ev) => {
      if (ev.type === 'start' || ev.type === 'continue') {
        this.setMusicPlaying(true);
      } else if (ev.type === 'clock') {
        this.onMusicalActivity();
      } else if (ev.type === 'stop') {
        if (!this.demo.isPlaying()) {
          this.setMusicPlaying(false);
        }
      }
    });

    this.fxState.onChange(() => this.syncFxPadHighlights());

    this.demo.onChange((playing) => {
      this.demoBtn.classList.toggle('active', playing);
      this.demoBtn.innerHTML = playing
        ? `<span class="key-badge">Space</span><span>Stop Demo</span>`
        : `<span class="key-badge">Space</span><span>Demo Groove</span>`;
      this.setMusicPlaying(playing);
    });

    const onPointerActivity = (): void => this.revealPillTemporarily();
    window.addEventListener('pointermove', onPointerActivity, { passive: true });
    window.addEventListener('mousemove', onPointerActivity, { passive: true });
    window.addEventListener('pointerdown', onPointerActivity, { passive: true });

    this.webcamScene.onStatusChange(() => {
      const st = this.webcamScene.getStatus();
      if (st.status === 'active') {
        this.webcamStartBtn.classList.add('active');
        this.webcamStartBtn.textContent = 'Stop Camera';
      } else if (st.status === 'starting') {
        this.webcamStartBtn.textContent = 'Starting…';
      } else {
        this.webcamStartBtn.classList.remove('active');
        this.webcamStartBtn.textContent =
          st.status === 'denied' ? 'Retry Camera' : 'Enable Camera';
      }
      this.webcamMirrorBtn.classList.toggle('active', st.mirrored);
    });

    this.xrRig.onChange((status) => this.syncXrUI(status));

    this.tapeState.onChange((snap) => this.syncTapeUI(snap));

    this.midiBus.onCC((ev) => {
      if (ev.channel === TAPE_CHANNEL) {
        this.monitorEl.textContent = `MIDI [${ev.source.toUpperCase()}]: CH 11 · Tape CC ${ev.cc} → ${Math.round(ev.value * 127)}`;
      }
    });

    this.midiBus.onPitchBend((ev) => {
      if (ev.channel === TAPE_CHANNEL) {
        const pct = Math.round(ev.value * 100);
        this.monitorEl.textContent = `MIDI [${ev.source.toUpperCase()}]: CH 11 · Tape Bend ${pct >= 0 ? '+' : ''}${pct}%`;
      }
    });
  }

  private syncXrUI(st: XrStatus): void {
    this.vrBtn.disabled = !st.vrSupported;
    this.vrBtn.classList.toggle('active', st.activeMode === 'vr');
    this.vrBtn.textContent =
      st.activeMode === 'vr' ? 'Exit VR' : st.vrSupported ? 'Enter VR' : 'VR N/A';
    this.vrBtn.title = st.vrSupported
      ? 'Launch WebXR VR stereo stage (Quest 3 / Steam Frame)'
      : 'WebXR immersive-vr requires a VR browser';

    this.arBtn.disabled = !st.arSupported;
    this.arBtn.classList.toggle('active', st.activeMode === 'ar');
    this.arBtn.textContent =
      st.activeMode === 'ar' ? 'Exit AR' : st.arSupported ? 'Enter AR' : 'AR N/A';
    this.arBtn.title = st.arSupported
      ? 'Launch WebXR AR passthrough (Quest 3 / Steam Frame)'
      : 'WebXR immersive-ar requires an AR passthrough browser';

    this.xrModeBtn.disabled = !st.vrSupported && !st.arSupported;
    this.xrModeBtn.textContent = st.preferCinemaScreen ? 'XR: Screen' : 'XR: 3D';
    this.xrModeBtn.classList.toggle('active', st.preferCinemaScreen);
  }

  private syncTapeUI(snap: TapeSnapshot): void {
    this.tapeBarEl.classList.toggle('altered', snap.active);
    this.tapeBadgeEl.textContent = snap.label;
    this.tapeEventEl.textContent = snap.lastEventText;
    this.tapeLoopBtn.classList.toggle('active', snap.loopActive);

    this.tapePresetButtons.get('half')?.classList.toggle('active', Math.abs(snap.speed - 0.5) < 0.08);
    this.tapePresetButtons.get('double')?.classList.toggle('active', snap.speed > 1.75);
    this.tapePresetButtons.get('stop')?.classList.toggle('active', Math.abs(snap.speed) < 0.05);
    this.tapePresetButtons.get('reverse')?.classList.toggle('active', snap.speed < -0.5);
  }

  private updateMidiDevicesUI(
    devices: MidiDeviceInfo[],
    selectedId: string,
    status: MidiAccessStatus,
  ): void {
    this.midiSelectEl.innerHTML = '';

    const allOpt = document.createElement('option');
    allOpt.value = 'all';
    if (status === 'unsupported') {
      allOpt.textContent = 'Web MIDI Unsupported (Virtual/Demo OK)';
    } else if (status === 'denied') {
      allOpt.textContent = 'Web MIDI Permission Denied';
    } else if (devices.length === 0) {
      allOpt.textContent = 'No MIDI Devices (Waiting for OP-Z)';
    } else {
      allOpt.textContent = `All MIDI Inputs (${devices.length})`;
    }
    this.midiSelectEl.appendChild(allOpt);

    let hasOpz = false;
    for (const dev of devices) {
      if (dev.isOpz) hasOpz = true;
      const opt = document.createElement('option');
      opt.value = dev.id;
      opt.textContent = dev.isOpz ? `★ ${dev.name} (OP-Z)` : dev.name;
      this.midiSelectEl.appendChild(opt);
    }

    this.midiSelectEl.value = selectedId;

    this.midiLedEl.classList.toggle('connected', devices.length > 0);
    this.midiLedEl.classList.toggle('opz', hasOpz);
  }

  private setMusicPlaying(playing: boolean): void {
    this.musicPlaying = playing;
    if (playing) {
      this.schedulePillFade(250);
    } else {
      window.clearTimeout(this.pillIdleTimer);
      this.pillEl.classList.remove('faded');
    }
  }

  private onMusicalActivity(): void {
    const wasPlaying = this.musicPlaying;
    this.musicPlaying = true;
    if (!wasPlaying) {
      this.schedulePillFade(250);
    }
    window.clearTimeout(this.musicIdleTimer);
    this.musicIdleTimer = window.setTimeout(() => {
      if (!this.demo.isPlaying()) {
        this.setMusicPlaying(false);
      }
    }, 2600);
  }

  private revealPillTemporarily(): void {
    this.pillEl.classList.remove('faded');
    window.clearTimeout(this.pillIdleTimer);
    if (this.musicPlaying) {
      this.schedulePillFade(2000);
    }
  }

  private schedulePillFade(delayMs: number): void {
    window.clearTimeout(this.pillIdleTimer);
    if (!this.musicPlaying || this.pointerHoveringPill) return;
    this.pillIdleTimer = window.setTimeout(() => {
      if (this.musicPlaying && !this.pointerHoveringPill) {
        this.pillEl.classList.add('faded');
      }
    }, delayMs);
  }

  private handleMidiNoteForUI(ev: MidiNoteEvent): void {
    if (ev.type === 'noteon') {
      if ((ev.source === 'hardware' || ev.source === 'demo') && ev.channel >= 1 && ev.channel <= 8) {
        this.onMusicalActivity();
      }
      this.midiLedEl.classList.add('pulse');
      window.clearTimeout(this.ledPulseTimer);
      this.ledPulseTimer = window.setTimeout(() => {
        this.midiLedEl.classList.remove('pulse');
      }, 90);

      if (ev.channel >= 1 && ev.channel <= 8 && !this.fxState.isChannelMuted(ev.channel)) {
        const pad = this.trackPadEls.get(ev.channel);
        if (pad) {
          pad.classList.add('triggered');
          window.clearTimeout(this.trackTimers.get(ev.channel));
          const timer = window.setTimeout(() => {
            pad.classList.remove('triggered');
          }, 140);
          this.trackTimers.set(ev.channel, timer);
        }
      }
    }

    // Monitor readout
    if (ev.channel === PUNCH_IN_CHANNEL) {
      const fx = PUNCH_IN_BY_NOTE.get(ev.note);
      const fxDesc = fx ? `${fx.opzLabel} → ${fx.fxLabel}` : `Note ${ev.note}`;
      this.monitorEl.textContent = `MIDI [${ev.source.toUpperCase()}]: CH 13 · ${ev.note} (${fxDesc}) · ${ev.type === 'noteon' ? 'ON' : 'OFF'}`;
    } else if (ev.channel === TAPE_CHANNEL) {
      this.monitorEl.textContent = `MIDI [${ev.source.toUpperCase()}]: CH 11 · Tape Loop Note ${ev.note} · ${ev.type === 'noteon' ? 'ON' : 'OFF'}`;
    } else {
      const tr = TRACK_BY_CHANNEL.get(ev.channel);
      const label = tr ? `${tr.name} (${tr.characters.join('/')})` : `Note ${ev.note}`;
      this.monitorEl.textContent = `MIDI [${ev.source.toUpperCase()}]: CH ${ev.channel} · ${label} · ${ev.type === 'noteon' ? 'ON' : 'OFF'}`;
    }
  }

  private syncFxPadHighlights(): void {
    for (const [note, pad] of this.fxPadEls.entries()) {
      pad.classList.toggle('active', this.fxState.isNoteActive(note));
    }
    const drumsMuted = this.fxState.isDrumsMuted();
    const synthsMuted = this.fxState.isSynthsMuted();
    for (const [ch, pad] of this.trackPadEls.entries()) {
      const muted = (ch >= 1 && ch <= 4 && drumsMuted) || (ch >= 5 && ch <= 8 && synthsMuted);
      pad.classList.toggle('muted', muted);
      if (muted) {
        pad.classList.remove('triggered');
      }
    }
  }

  setActiveMode(modeId: VisualizerModeId, showToast = true): void {
    this.activeModeId = modeId;
    for (const [id, btn] of this.modeButtons.entries()) {
      btn.classList.toggle('active', id === modeId);
    }
    this.webcamControlsEl.classList.toggle('hidden', modeId !== 'webcam');
    this.loopControlsEl.classList.toggle('hidden', modeId !== 'videoloops');
    this.cubeControlsEl.classList.toggle('hidden', modeId !== 'cube');

    const meta = this.modes.find((m) => m.id === modeId);
    if (meta) {
      this.pillModeEl.textContent = `${meta.key} · ${meta.label}`;
      if (showToast) {
        this.modeToastEl.textContent = `${meta.key} · ${meta.title}`;
        this.modeToastEl.classList.add('visible');
        window.clearTimeout(this.toastTimer);
        this.toastTimer = window.setTimeout(() => {
          this.modeToastEl.classList.remove('visible');
        }, 1600);
      }
    }
  }

  setCubeBaseMode(modeId: VisualizerModeId): void {
    if (modeId !== 'cube') {
      this.cubeBaseSelectEl.value = modeId;
    }
  }

  getActiveBank(): PunchInBank {
    return this.activeBank;
  }

  setActiveBank(bank: PunchInBank): void {
    if (this.activeBank === bank) return;
    this.activeBank = bank;
    this.drumBankBtn.classList.toggle('active', bank === 'drum');
    this.synthBankBtn.classList.toggle('active', bank === 'synth');
    this.renderFxPads();
  }

  toggleBank(): void {
    this.setActiveBank(this.activeBank === 'drum' ? 'synth' : 'drum');
  }

  toggleCollapsed(): void {
    this.collapsed = !this.collapsed;
    this.deckEl.classList.toggle('collapsed', this.collapsed);
    this.hudToggleBtn.textContent = this.collapsed ? 'Show HUD [Tab]' : 'Hide HUD [Tab]';
  }

  setVideoPanelState(open: boolean, sliceCount: number, activeCount: number): void {
    const suffix = sliceCount > 0 ? ` · ${sliceCount}` : '';
    const highlighted = open || activeCount > 0;
    if (this.pillVideosBtn) {
      this.pillVideosBtn.textContent = `Clips${suffix}`;
      this.pillVideosBtn.classList.toggle('active', highlighted);
    }
    if (this.deckVideosBtn) {
      this.deckVideosBtn.innerHTML = `<span class="key-badge">V</span><span>Clips${suffix}</span>`;
      this.deckVideosBtn.classList.toggle('active', highlighted);
    }
  }
}
