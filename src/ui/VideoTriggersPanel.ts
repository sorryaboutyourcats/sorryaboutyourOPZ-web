import { OPZ_SILENT_TRACK_MAP, OPZ_TRACK_MAP } from '../midi/opzMapping';
import type {
  LoopUndoSnapshot,
  VideoLoopFitMode,
  VideoLoopItemConfig,
  VideoLoopScene,
  VideoLoopSnapshot,
  VideoLoopStyle,
} from '../scenes/VideoLoopScene';
import type { VisualizerModeId } from '../scenes/VisualizerScene';
import {
  AUTOSAVE_LOOPS_ID,
  AUTOSAVE_PRESET_ID,
  VideoPresetStore,
  type VideoPresetSummary,
} from '../video/VideoPresetStore';
import { detectClipsByBlackGaps } from '../video/VideoBlackGapSplitter';
import { analyzeVideoForSmartVj, type AutoSplitMode } from '../video/SmartVjAnalyzer';
import {
  formatMidiNote,
  type VideoBlendMode,
  type VideoCubeSide,
  type VideoEngineSnapshot,
  type VideoFitMode,
  type VideoPlayMode,
  type VideoSliceConfig,
  type VideoTriggerEngine,
  type VideoUndoSnapshot,
} from '../video/VideoTriggerEngine';

const CUBE_SIDE_OPTIONS_HTML = `
  <option value="all">All Sides</option>
  <option value="front">Front</option>
  <option value="back">Back</option>
  <option value="left">Left</option>
  <option value="right">Right</option>
  <option value="top">Top</option>
  <option value="bottom">Bottom</option>
`;

type DrawerTab = 'triggers' | 'loops';

interface PreviewSourceRefs {
  card: HTMLElement;
  subEl: HTMLElement;
  shrinkAllBtn: HTMLButtonElement;
  previewVideo: HTMLVideoElement;
  playBtn: HTMLButtonElement;
  scrubber: HTMLInputElement;
  rangeHighlight: HTMLElement;
  timeReadout: HTMLElement;
  listEl: HTMLElement;
}

interface SliceDomRefs {
  card: HTMLElement;
  sourceId: string;
  collapseBtn: HTMLButtonElement;
  summaryEl: HTMLElement;
  labelInput: HTMLInputElement;
  chField: HTMLElement;
  channelSelect: HTMLSelectElement;
  noteSelect: HTMLSelectElement;
  learnBtn: HTMLButtonElement;
  inInput: HTMLInputElement;
  outInput: HTMLInputElement;
  modeField: HTMLElement;
  modeSelect: HTMLSelectElement;
  syncField: HTMLElement;
  syncSelect: HTMLSelectElement;
  speedField: HTMLElement;
  speedSlider: HTMLInputElement;
  speedVal: HTMLElement;
  muteBtn: HTMLButtonElement;
  monoBtn: HTMLButtonElement;
  volField: HTMLElement;
  volSlider: HTMLInputElement;
  volVal: HTMLElement;
  opacityField: HTMLElement;
  opacitySlider: HTMLInputElement;
  opacityVal: HTMLElement;
  blendField: HTMLElement;
  blendSelect: HTMLSelectElement;
  fitField: HTMLElement;
  fitSelect: HTMLSelectElement;
  cubeSideField: HTMLElement;
  cubeSideSelect: HTMLSelectElement;
}

interface LoopDomRefs {
  card: HTMLElement;
  sourceId: string;
  collapseBtn: HTMLButtonElement;
  orderBadge: HTMLElement;
  summaryEl: HTMLElement;
  labelInput: HTMLInputElement;
  upBtn: HTMLButtonElement;
  downBtn: HTMLButtonElement;
  inInput: HTMLInputElement;
  outInput: HTMLInputElement;
  styleField: HTMLElement;
  styleSelect: HTMLSelectElement;
  sweepField: HTMLElement;
  sweepSelect: HTMLSelectElement;
  holdField: HTMLElement;
  holdSelect: HTMLSelectElement;
  fitField: HTMLElement;
  fitSelect: HTMLSelectElement;
  cubeSideField: HTMLElement;
  cubeSideSelect: HTMLSelectElement;
  muteBtn: HTMLButtonElement;
  monoBtn: HTMLButtonElement;
}

function formatSeconds(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  return mins > 0 ? `${mins}:${rem.toFixed(1).padStart(4, '0')}` : `${rem.toFixed(2)}s`;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatBeatsCompact(beats: number): string {
  if (beats === 0.25) return '¼b';
  if (beats === 0.5) return '½b';
  return `${Number(beats.toFixed(2))}b`;
}

function formatTriggerSummary(slice: VideoSliceConfig): string {
  const ch = slice.channel === 0 ? 'Any' : `Ch${slice.channel}`;
  const note = slice.note === null ? '' : `·${formatMidiNote(slice.note).split(' ')[0]}`;
  return `${ch}${note} · ${slice.startTime.toFixed(1)}–${slice.endTime.toFixed(1)}s`;
}

function formatLoopSummary(item: VideoLoopItemConfig): string {
  return `${item.startTime.toFixed(1)}–${item.endTime.toFixed(1)}s · ${formatBeatsCompact(item.sweepBeats)}×${formatBeatsCompact(item.holdBeats)}`;
}

function triggerConfigFingerprint(snap: VideoEngineSnapshot): string {
  return JSON.stringify({
    enabled: snap.enabled,
    sources: snap.sources.map((s) => [s.id, s.duration, s.width, s.height]),
    slices: snap.slices,
  });
}

function loopConfigFingerprint(snap: VideoLoopSnapshot): string {
  return JSON.stringify({
    sources: snap.sources.map((s) => [s.id, s.duration, s.width, s.height]),
    items: snap.items,
  });
}

export class VideoTriggersPanel {
  private readonly engine: VideoTriggerEngine;
  private readonly loopScene: VideoLoopScene;
  private readonly getActiveModeId: (() => VisualizerModeId) | undefined;
  private readonly store = new VideoPresetStore();

  private readonly drawerEl: HTMLElement;
  private readonly curtainEl: HTMLElement;
  private readonly bodyEl: HTMLElement;
  private readonly bpmBadgeEl: HTMLElement;
  private readonly undoBtn: HTMLButtonElement;
  private readonly redoBtn: HTMLButtonElement;
  private readonly enableBtn: HTMLButtonElement;
  private readonly stopAllBtn: HTMLButtonElement;
  private readonly tabTriggersBtn: HTMLButtonElement;
  private readonly tabLoopsBtn: HTMLButtonElement;
  private readonly triggersPaneEl: HTMLElement;
  private readonly loopsPaneEl: HTMLElement;

  // Triggers tab elements
  private readonly emptyHintEl: HTMLElement;
  private readonly sourcesContainerEl: HTMLElement;
  private readonly fileInputEl: HTMLInputElement;
  private readonly dropzoneEl: HTMLElement;
  private readonly presetNameInput: HTMLInputElement;
  private readonly savePresetBtn: HTMLButtonElement;
  private readonly presetSelect: HTMLSelectElement;
  private readonly loadPresetBtn: HTMLButtonElement;
  private readonly deletePresetBtn: HTMLButtonElement;
  private readonly presetStatusEl: HTMLElement;
  private readonly clearClipsBtn: HTMLButtonElement;

  // BG Loops #8 tab elements
  private readonly loopTransportStatusEl: HTMLElement;
  private readonly loopPlayBtn: HTMLButtonElement;
  private readonly loopEmptyHintEl: HTMLElement;
  private readonly loopSourcesContainerEl: HTMLElement;
  private readonly loopFileInputEl: HTMLInputElement;
  private readonly loopDropzoneEl: HTMLElement;
  private readonly loopPresetNameInput: HTMLInputElement;
  private readonly loopSavePresetBtn: HTMLButtonElement;
  private readonly loopPresetSelect: HTMLSelectElement;
  private readonly loopLoadPresetBtn: HTMLButtonElement;
  private readonly loopDeletePresetBtn: HTMLButtonElement;
  private readonly loopPresetStatusEl: HTMLElement;
  private readonly loopClearBtn: HTMLButtonElement;

  private readonly sourceDom = new Map<string, PreviewSourceRefs>();
  private readonly sliceDom = new Map<string, SliceDomRefs>();
  private readonly selectedSliceBySource = new Map<string, string>();
  private readonly collapsedSliceIds = new Set<string>();

  private readonly loopSourceDom = new Map<string, PreviewSourceRefs>();
  private readonly loopDom = new Map<string, LoopDomRefs>();
  private readonly selectedLoopBySource = new Map<string, string>();
  private readonly collapsedLoopIds = new Set<string>();

  private readonly openListeners = new Set<(open: boolean) => void>();

  private readonly triggerAllModeKeys = new Set<string>();
  private readonly loopAllModeKeys = new Set<string>();

  private readonly triggerUndoStack: VideoUndoSnapshot[] = [];
  private readonly triggerRedoStack: VideoUndoSnapshot[] = [];
  private readonly triggerBlobArchive = new Map<string, Blob>();
  private lastTriggerCoalesceKey = '';
  private lastTriggerCoalesceAt = 0;

  private readonly loopUndoStack: LoopUndoSnapshot[] = [];
  private readonly loopRedoStack: LoopUndoSnapshot[] = [];
  private readonly loopBlobArchive = new Map<string, Blob>();
  private lastLoopCoalesceKey = '';
  private lastLoopCoalesceAt = 0;

  private presets: VideoPresetSummary[] = [];
  private loopPresets: VideoPresetSummary[] = [];
  private activeTab: DrawerTab = 'triggers';
  private openState = false;
  private dragDepth = 0;

  private persistenceReady = false;
  private isRestoringTriggers = false;
  private isRestoringLoops = false;
  private lastTriggerFingerprint = '';
  private lastLoopFingerprint = '';
  private triggerAutosaveTimer: number | null = null;
  private loopAutosaveTimer: number | null = null;
  private transportPollTimer: number | null = null;

  constructor(
    mountRoot: HTMLElement,
    engine: VideoTriggerEngine,
    loopScene: VideoLoopScene,
    getActiveModeId?: () => VisualizerModeId,
  ) {
    this.engine = engine;
    this.loopScene = loopScene;
    this.getActiveModeId = getActiveModeId;

    // Full-window drag-and-drop frosted curtain
    this.curtainEl = document.createElement('div');
    this.curtainEl.className = 'video-drop-curtain';
    this.curtainEl.innerHTML = `
      <div class="video-drop-curtain-card">
        <p class="video-drop-curtain-title">Drop Video Clips Here</p>
        <p class="video-drop-curtain-sub">.mp4 · .webm · .mov — Triggers overlay or BG Loops #8</p>
      </div>
    `;
    mountRoot.appendChild(this.curtainEl);

    // Slide-over right-hand drawer
    this.drawerEl = document.createElement('aside');
    this.drawerEl.className = 'video-drawer';
    this.drawerEl.setAttribute('aria-label', 'Video Triggers & Loops');

    // Header
    const header = document.createElement('div');
    header.className = 'video-drawer-header';

    const titleGroup = document.createElement('div');
    titleGroup.className = 'video-drawer-title-group';
    titleGroup.innerHTML = `
      <h2 class="video-drawer-title">Video</h2>
      <span class="video-bpm-badge" id="video-bpm-badge">124 BPM</span>
    `;
    this.bpmBadgeEl = titleGroup.querySelector('#video-bpm-badge')!;

    const actions = document.createElement('div');
    actions.className = 'video-drawer-actions';

    this.undoBtn = document.createElement('button');
    this.undoBtn.type = 'button';
    this.undoBtn.className = 'video-mini-btn video-undo-btn';
    this.undoBtn.id = 'video-undo-btn';
    this.undoBtn.textContent = '↶ Z';
    this.undoBtn.title = 'Undo [Z / Ctrl+Z]';
    this.undoBtn.disabled = true;
    this.undoBtn.addEventListener('click', () => this.undo());

    this.redoBtn = document.createElement('button');
    this.redoBtn.type = 'button';
    this.redoBtn.className = 'video-mini-btn video-redo-btn';
    this.redoBtn.id = 'video-redo-btn';
    this.redoBtn.textContent = '↷ Y';
    this.redoBtn.title = 'Redo [Y / Ctrl+Y]';
    this.redoBtn.disabled = true;
    this.redoBtn.addEventListener('click', () => this.redo());

    this.enableBtn = document.createElement('button');
    this.enableBtn.type = 'button';
    this.enableBtn.className = 'video-mini-btn active';
    this.enableBtn.id = 'video-enable-btn';
    this.enableBtn.textContent = 'On';
    this.enableBtn.title = 'Enable or bypass all video trigger overlays';
    this.enableBtn.addEventListener('click', () => {
      this.pushTriggerUndo();
      this.engine.setEnabled(!this.engine.getSnapshot().enabled);
    });

    this.stopAllBtn = document.createElement('button');
    this.stopAllBtn.type = 'button';
    this.stopAllBtn.className = 'video-mini-btn';
    this.stopAllBtn.id = 'video-stop-all-btn';
    this.stopAllBtn.textContent = 'Stop';
    this.stopAllBtn.title = 'Stop and hide all active video trigger clips';
    this.stopAllBtn.addEventListener('click', () => this.engine.stopAll());

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'video-mini-btn';
    closeBtn.id = 'video-close-btn';
    closeBtn.textContent = '×';
    closeBtn.title = 'Close Video panel [V]';
    closeBtn.addEventListener('click', () => this.close());

    actions.append(this.undoBtn, this.redoBtn, this.enableBtn, this.stopAllBtn, closeBtn);
    header.append(titleGroup, actions);

    // Tab bar
    const tabBar = document.createElement('div');
    tabBar.className = 'video-drawer-tabs';

    this.tabTriggersBtn = document.createElement('button');
    this.tabTriggersBtn.type = 'button';
    this.tabTriggersBtn.id = 'video-tab-triggers';
    this.tabTriggersBtn.className = 'video-drawer-tab active';
    this.tabTriggersBtn.textContent = 'Triggers';
    this.tabTriggersBtn.addEventListener('click', () => this.setActiveTab('triggers'));

    this.tabLoopsBtn = document.createElement('button');
    this.tabLoopsBtn.type = 'button';
    this.tabLoopsBtn.id = 'video-tab-loops';
    this.tabLoopsBtn.className = 'video-drawer-tab';
    this.tabLoopsBtn.textContent = 'BG Loops #8';
    this.tabLoopsBtn.addEventListener('click', () => this.setActiveTab('loops'));

    tabBar.append(this.tabTriggersBtn, this.tabLoopsBtn);

    this.bodyEl = document.createElement('div');
    this.bodyEl.className = 'video-drawer-body';

    // -------- Pane 1: Video Triggers Overlay --------
    this.triggersPaneEl = document.createElement('div');
    this.triggersPaneEl.className = 'video-pane';

    const triggerPresetsBar = this.buildPresetsBar({
      nameId: 'video-preset-name',
      namePlaceholder: 'Set name (e.g. Live Set 1)',
      saveId: 'video-save-btn',
      selectId: 'video-preset-select',
      loadId: 'video-load-btn',
      deleteId: 'video-delete-preset-btn',
      statusId: 'video-presets-status',
      clearId: 'video-clear-clips-btn',
      onSave: () => void this.handleSavePreset(),
      onLoad: () => void this.handleLoadPreset(),
      onDelete: () => void this.handleDeletePreset(),
      onSelectChange: () => {
        const selected = this.presets.find((p) => p.id === this.presetSelect.value);
        this.loadPresetBtn.disabled = !selected;
        this.deletePresetBtn.disabled = !selected;
        if (selected) this.presetNameInput.value = selected.name;
      },
      onClear: () => {
        if (this.engine.getSnapshot().sources.length === 0) return;
        this.pushTriggerUndo();
        this.engine.clearAll();
        this.setPresetStatus('Cleared current session');
      },
    });
    this.presetNameInput = triggerPresetsBar.nameInput;
    this.savePresetBtn = triggerPresetsBar.saveBtn;
    this.presetSelect = triggerPresetsBar.selectEl;
    this.loadPresetBtn = triggerPresetsBar.loadBtn;
    this.deletePresetBtn = triggerPresetsBar.deleteBtn;
    this.presetStatusEl = triggerPresetsBar.statusEl;
    this.clearClipsBtn = triggerPresetsBar.clearBtn;

    this.dropzoneEl = document.createElement('div');
    this.dropzoneEl.className = 'video-dropzone';
    this.dropzoneEl.id = 'video-dropzone';
    this.dropzoneEl.innerHTML = `
      <p class="video-dropzone-title">+ Drop or click to add trigger clips</p>
      <p class="video-dropzone-sub">Local .mp4 / .webm / .mov · stays 100% in your browser</p>
    `;

    this.fileInputEl = document.createElement('input');
    this.fileInputEl.type = 'file';
    this.fileInputEl.id = 'video-file-input';
    this.fileInputEl.accept = 'video/*,.mp4,.webm,.mov,.m4v,.ogv,.mkv';
    this.fileInputEl.multiple = true;
    this.fileInputEl.className = 'hidden';
    this.fileInputEl.addEventListener('change', () => {
      if (this.fileInputEl.files && this.fileInputEl.files.length > 0) {
        this.pushTriggerUndo();
        this.engine.addFiles(this.fileInputEl.files);
        this.fileInputEl.value = '';
      }
    });
    this.bindDropzone(this.dropzoneEl, this.fileInputEl, (files) => {
      this.pushTriggerUndo();
      const added = this.engine.addFiles(files);
      if (added.length > 0) this.openTab('triggers');
    });

    this.emptyHintEl = document.createElement('div');
    this.emptyHintEl.className = 'video-empty-hint';
    this.emptyHintEl.innerHTML = `
      <strong>Two easy video DJ workflows:</strong>
      <ul>
        <li><strong>Drop 1 long video</strong> and click <strong>+ Add Slice</strong> to mark multiple In/Out cue points on different notes.</li>
        <li><strong>Drop multiple short clips</strong> — clips default to <strong>Ch 16 · Motion</strong> (silent visual track, no OP-Z sound), or bind any key/track using <strong>Learn</strong>.</li>
        <li>Right-click any button/slider for <strong>All Clips</strong> mode · <strong>Z / Y</strong> Undo/Redo.</li>
      </ul>
    `;

    this.sourcesContainerEl = document.createElement('div');
    this.sourcesContainerEl.style.display = 'flex';
    this.sourcesContainerEl.style.flexDirection = 'column';
    this.sourcesContainerEl.style.gap = '10px';

    this.triggersPaneEl.append(
      triggerPresetsBar.root,
      this.dropzoneEl,
      this.fileInputEl,
      this.emptyHintEl,
      this.sourcesContainerEl,
    );

    // -------- Pane 2: BG Loops #8 --------
    this.loopsPaneEl = document.createElement('div');
    this.loopsPaneEl.className = 'video-pane hidden';

    const transportBar = document.createElement('div');
    transportBar.className = 'video-loop-transport';

    this.loopTransportStatusEl = document.createElement('span');
    this.loopTransportStatusEl.id = 'loop-transport-status';
    this.loopTransportStatusEl.className = 'video-loop-transport-status';
    this.loopTransportStatusEl.textContent = 'Add clips for Visualizer #8';

    const transportActions = document.createElement('div');
    transportActions.className = 'video-loop-transport-actions';

    this.loopPlayBtn = document.createElement('button');
    this.loopPlayBtn.type = 'button';
    this.loopPlayBtn.id = 'loop-play-btn';
    this.loopPlayBtn.className = 'video-mini-btn';
    this.loopPlayBtn.textContent = 'Pause';
    this.loopPlayBtn.title = 'Play / pause preview (OP-Z clock overrides automatically)';
    this.loopPlayBtn.addEventListener('click', () => this.loopScene.togglePreviewPlay());

    const loopRestartBtn = document.createElement('button');
    loopRestartBtn.type = 'button';
    loopRestartBtn.id = 'loop-restart-btn';
    loopRestartBtn.className = 'video-mini-btn';
    loopRestartBtn.textContent = 'Restart';
    loopRestartBtn.title = 'Jump back to Loop 1, Beat 0';
    loopRestartBtn.addEventListener('click', () => this.loopScene.restartFromStart());

    transportActions.append(this.loopPlayBtn, loopRestartBtn);
    transportBar.append(this.loopTransportStatusEl, transportActions);

    const loopPresetsBar = this.buildPresetsBar({
      nameId: 'loop-preset-name',
      namePlaceholder: 'Loop set name (e.g. Dance Loops)',
      saveId: 'loop-save-btn',
      selectId: 'loop-preset-select',
      loadId: 'loop-load-btn',
      deleteId: 'loop-delete-preset-btn',
      statusId: 'loop-presets-status',
      clearId: 'loop-clear-btn',
      onSave: () => void this.handleSaveLoopPreset(),
      onLoad: () => void this.handleLoadLoopPreset(),
      onDelete: () => void this.handleDeleteLoopPreset(),
      onSelectChange: () => {
        const selected = this.loopPresets.find((p) => p.id === this.loopPresetSelect.value);
        this.loopLoadPresetBtn.disabled = !selected;
        this.loopDeletePresetBtn.disabled = !selected;
        if (selected) this.loopPresetNameInput.value = selected.name;
      },
      onClear: () => {
        if (this.loopScene.getSnapshot().sources.length === 0) return;
        this.pushLoopUndo();
        this.loopScene.clearAll();
        this.setLoopPresetStatus('Cleared loop sequence');
      },
    });
    this.loopPresetNameInput = loopPresetsBar.nameInput;
    this.loopSavePresetBtn = loopPresetsBar.saveBtn;
    this.loopPresetSelect = loopPresetsBar.selectEl;
    this.loopLoadPresetBtn = loopPresetsBar.loadBtn;
    this.loopDeletePresetBtn = loopPresetsBar.deleteBtn;
    this.loopPresetStatusEl = loopPresetsBar.statusEl;
    this.loopClearBtn = loopPresetsBar.clearBtn;

    this.loopDropzoneEl = document.createElement('div');
    this.loopDropzoneEl.className = 'video-dropzone';
    this.loopDropzoneEl.id = 'loop-dropzone';
    this.loopDropzoneEl.innerHTML = `
      <p class="video-dropzone-title">+ Drop or click to add BG loop videos</p>
      <p class="video-dropzone-sub">Visualizer #8 · beat-synced boomerang background sequence</p>
    `;

    this.loopFileInputEl = document.createElement('input');
    this.loopFileInputEl.type = 'file';
    this.loopFileInputEl.id = 'loop-file-input';
    this.loopFileInputEl.accept = 'video/*,.mp4,.webm,.mov,.m4v,.ogv,.mkv';
    this.loopFileInputEl.multiple = true;
    this.loopFileInputEl.className = 'hidden';
    this.loopFileInputEl.addEventListener('change', () => {
      if (this.loopFileInputEl.files && this.loopFileInputEl.files.length > 0) {
        this.pushLoopUndo();
        this.loopScene.addFiles(this.loopFileInputEl.files);
        this.loopFileInputEl.value = '';
      }
    });
    this.bindDropzone(this.loopDropzoneEl, this.loopFileInputEl, (files) => {
      this.pushLoopUndo();
      const added = this.loopScene.addFiles(files);
      if (added.length > 0) this.openTab('loops');
    });

    this.loopEmptyHintEl = document.createElement('div');
    this.loopEmptyHintEl.className = 'video-empty-hint';
    this.loopEmptyHintEl.innerHTML = `
      <strong>Dancing Loop Sequencer (Visualizer #8):</strong>
      <ul>
        <li>Add videos and mark multiple In/Out loop points with <strong>+ Add Loop</strong>.</li>
        <li>Set <strong>Bounce</strong> (beats per forward/back pass) and <strong>Play For</strong> (beats before advancing to the next loop).</li>
        <li>Pressing Play on your OP-Z (or <strong>Space</strong>) locks strictly to <strong>Loop #1 · Beat 0</strong>; Video Triggers still layer cleanly on top.</li>
        <li>Right-click any button/slider for <strong>All Clips</strong> mode · <strong>Z / Y</strong> Undo/Redo.</li>
      </ul>
    `;

    this.loopSourcesContainerEl = document.createElement('div');
    this.loopSourcesContainerEl.style.display = 'flex';
    this.loopSourcesContainerEl.style.flexDirection = 'column';
    this.loopSourcesContainerEl.style.gap = '10px';

    this.loopsPaneEl.append(
      transportBar,
      loopPresetsBar.root,
      this.loopDropzoneEl,
      this.loopFileInputEl,
      this.loopEmptyHintEl,
      this.loopSourcesContainerEl,
    );

    this.bodyEl.append(this.triggersPaneEl, this.loopsPaneEl);
    this.drawerEl.append(header, tabBar, this.bodyEl);
    mountRoot.appendChild(this.drawerEl);

    this.bindWindowDragDrop();
    this.engine.onChange((snap) => this.syncTriggersFromEngine(snap));
    this.loopScene.onChange((snap) => this.syncLoopsFromScene(snap));
  }

  private buildPresetsBar(opts: {
    nameId: string;
    namePlaceholder: string;
    saveId: string;
    selectId: string;
    loadId: string;
    deleteId: string;
    statusId: string;
    clearId: string;
    onSave: () => void;
    onLoad: () => void;
    onDelete: () => void;
    onSelectChange: () => void;
    onClear: () => void;
  }) {
    const root = document.createElement('div');
    root.className = 'video-presets-bar';

    const saveRow = document.createElement('div');
    saveRow.className = 'video-presets-row';

    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.id = opts.nameId;
    nameInput.className = 'video-input';
    nameInput.placeholder = opts.namePlaceholder;
    nameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        opts.onSave();
      }
    });

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.id = opts.saveId;
    saveBtn.className = 'video-mini-btn active';
    saveBtn.textContent = 'Save';
    saveBtn.title = 'Save clips and settings locally in this browser';
    saveBtn.addEventListener('click', opts.onSave);
    saveRow.append(nameInput, saveBtn);

    const loadRow = document.createElement('div');
    loadRow.className = 'video-presets-row load-row';

    const selectEl = document.createElement('select');
    selectEl.id = opts.selectId;
    selectEl.className = 'video-select';
    selectEl.innerHTML = `<option value="">Saved sets (0)</option>`;
    selectEl.addEventListener('change', opts.onSelectChange);

    const loadBtn = document.createElement('button');
    loadBtn.type = 'button';
    loadBtn.id = opts.loadId;
    loadBtn.className = 'video-mini-btn';
    loadBtn.textContent = 'Load';
    loadBtn.disabled = true;
    loadBtn.addEventListener('click', opts.onLoad);

    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.id = opts.deleteId;
    deleteBtn.className = 'video-mini-btn danger';
    deleteBtn.textContent = '×';
    deleteBtn.disabled = true;
    deleteBtn.title = 'Delete selected saved set';
    deleteBtn.addEventListener('click', opts.onDelete);
    loadRow.append(selectEl, loadBtn, deleteBtn);

    const footerRow = document.createElement('div');
    footerRow.className = 'video-presets-footer';

    const statusEl = document.createElement('span');
    statusEl.id = opts.statusId;
    statusEl.className = 'video-presets-status';
    statusEl.textContent = 'Auto-saves locally in browser';

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.id = opts.clearId;
    clearBtn.className = 'video-mini-btn danger';
    clearBtn.textContent = 'Clear Clips';
    clearBtn.disabled = true;
    clearBtn.addEventListener('click', opts.onClear);

    footerRow.append(statusEl, clearBtn);
    root.append(saveRow, loadRow, footerRow);

    return { root, nameInput, saveBtn, selectEl, loadBtn, deleteBtn, statusEl, clearBtn };
  }

  private bindDropzone(
    dropzone: HTMLElement,
    fileInput: HTMLInputElement,
    onFiles: (files: FileList) => void,
  ): void {
    dropzone.addEventListener('click', () => fileInput.click());
    dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropzone.classList.add('drag-over');
    });
    dropzone.addEventListener('dragleave', () => {
      dropzone.classList.remove('drag-over');
    });
    dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      dropzone.classList.remove('drag-over');
      this.dragDepth = 0;
      this.curtainEl.classList.remove('visible');
      if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
        onFiles(e.dataTransfer.files);
      }
    });
  }

  private bindWindowDragDrop(): void {
    const hasFiles = (e: DragEvent): boolean =>
      Boolean(e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files'));

    window.addEventListener('dragenter', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      this.dragDepth += 1;
      this.curtainEl.classList.add('visible');
    });

    window.addEventListener('dragover', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = 'copy';
      }
    });

    window.addEventListener('dragleave', (e) => {
      if (!hasFiles(e)) return;
      this.dragDepth = Math.max(0, this.dragDepth - 1);
      if (this.dragDepth === 0) {
        this.curtainEl.classList.remove('visible');
      }
    });

    window.addEventListener('drop', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      this.dragDepth = 0;
      this.curtainEl.classList.remove('visible');
      this.dropzoneEl.classList.remove('drag-over');
      this.loopDropzoneEl.classList.remove('drag-over');
      if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
        const dropToLoops =
          (this.openState && this.activeTab === 'loops') ||
          (!this.openState && this.getActiveModeId?.() === 'videoloops');
        if (dropToLoops) {
          this.pushLoopUndo();
          const added = this.loopScene.addFiles(e.dataTransfer.files);
          if (added.length > 0) this.openTab('loops');
        } else {
          this.pushTriggerUndo();
          const added = this.engine.addFiles(e.dataTransfer.files);
          if (added.length > 0) this.openTab('triggers');
        }
      }
    });
  }

  // ---- Undo / Redo & All-Clips Mode Helpers ----

  private pushTriggerUndo(coalesceKey?: string): void {
    const now = performance.now();
    if (
      coalesceKey &&
      coalesceKey === this.lastTriggerCoalesceKey &&
      now - this.lastTriggerCoalesceAt < 800
    ) {
      this.lastTriggerCoalesceAt = now;
      return;
    }
    const { snapshot, blobs } = this.engine.exportUndoState();
    for (const [k, b] of blobs.entries()) {
      this.triggerBlobArchive.set(k, b);
    }
    this.triggerUndoStack.push(snapshot);
    if (this.triggerUndoStack.length > 40) {
      this.triggerUndoStack.shift();
    }
    this.triggerRedoStack.length = 0;
    this.lastTriggerCoalesceKey = coalesceKey ?? '';
    this.lastTriggerCoalesceAt = coalesceKey ? now : 0;
    this.syncUndoRedoButtons();
  }

  private pushLoopUndo(coalesceKey?: string): void {
    const now = performance.now();
    if (
      coalesceKey &&
      coalesceKey === this.lastLoopCoalesceKey &&
      now - this.lastLoopCoalesceAt < 800
    ) {
      this.lastLoopCoalesceAt = now;
      return;
    }
    const { snapshot, blobs } = this.loopScene.exportUndoState();
    for (const [k, b] of blobs.entries()) {
      this.loopBlobArchive.set(k, b);
    }
    this.loopUndoStack.push(snapshot);
    if (this.loopUndoStack.length > 40) {
      this.loopUndoStack.shift();
    }
    this.loopRedoStack.length = 0;
    this.lastLoopCoalesceKey = coalesceKey ?? '';
    this.lastLoopCoalesceAt = coalesceKey ? now : 0;
    this.syncUndoRedoButtons();
  }

  private syncUndoRedoButtons(): void {
    const undoStack = this.activeTab === 'loops' ? this.loopUndoStack : this.triggerUndoStack;
    const redoStack = this.activeTab === 'loops' ? this.loopRedoStack : this.triggerRedoStack;
    this.undoBtn.disabled = undoStack.length === 0;
    this.redoBtn.disabled = redoStack.length === 0;
  }

  undo(): void {
    if (this.activeTab === 'loops') {
      const prev = this.loopUndoStack.pop();
      if (!prev) return;
      const { snapshot: curr, blobs } = this.loopScene.exportUndoState();
      for (const [k, b] of blobs.entries()) this.loopBlobArchive.set(k, b);
      this.loopRedoStack.push(curr);
      this.lastLoopCoalesceKey = '';
      this.lastLoopCoalesceAt = 0;
      this.loopScene.applyUndoState(prev, this.loopBlobArchive);
      this.setLoopPresetStatus('Undid last change');
    } else {
      const prev = this.triggerUndoStack.pop();
      if (!prev) return;
      const { snapshot: curr, blobs } = this.engine.exportUndoState();
      for (const [k, b] of blobs.entries()) this.triggerBlobArchive.set(k, b);
      this.triggerRedoStack.push(curr);
      this.lastTriggerCoalesceKey = '';
      this.lastTriggerCoalesceAt = 0;
      this.engine.applyUndoState(prev, this.triggerBlobArchive);
      this.setPresetStatus('Undid last change');
    }
    this.syncUndoRedoButtons();
  }

  redo(): void {
    if (this.activeTab === 'loops') {
      const next = this.loopRedoStack.pop();
      if (!next) return;
      const { snapshot: curr, blobs } = this.loopScene.exportUndoState();
      for (const [k, b] of blobs.entries()) this.loopBlobArchive.set(k, b);
      this.loopUndoStack.push(curr);
      this.lastLoopCoalesceKey = '';
      this.lastLoopCoalesceAt = 0;
      this.loopScene.applyUndoState(next, this.loopBlobArchive);
      this.setLoopPresetStatus('Redid change');
    } else {
      const next = this.triggerRedoStack.pop();
      if (!next) return;
      const { snapshot: curr, blobs } = this.engine.exportUndoState();
      for (const [k, b] of blobs.entries()) this.triggerBlobArchive.set(k, b);
      this.triggerUndoStack.push(curr);
      this.lastTriggerCoalesceKey = '';
      this.lastTriggerCoalesceAt = 0;
      this.engine.applyUndoState(next, this.triggerBlobArchive);
      this.setPresetStatus('Redid change');
    }
    this.syncUndoRedoButtons();
  }

  private bindAllClipsToggle(
    el: HTMLElement,
    tab: DrawerTab,
    key: string,
    humanName: string,
  ): void {
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const set = tab === 'loops' ? this.loopAllModeKeys : this.triggerAllModeKeys;
      const nowOn = !set.has(key);
      if (nowOn) set.add(key);
      else set.delete(key);

      if (tab === 'loops') {
        const snap = this.loopScene.getSnapshot();
        this.syncLoopsFromScene(snap);
        this.setLoopPresetStatus(
          nowOn
            ? `ALL CLIPS mode ON for ${humanName} — changes apply to all ${snap.items.length} loops (right-click again to exit)`
            : `ALL CLIPS mode OFF for ${humanName}`,
        );
      } else {
        const snap = this.engine.getSnapshot();
        this.syncTriggersFromEngine(snap);
        this.setPresetStatus(
          nowOn
            ? `ALL CLIPS mode ON for ${humanName} — changes apply to all ${snap.slices.length} clips (right-click again to exit)`
            : `ALL CLIPS mode OFF for ${humanName}`,
        );
      }
    });
  }

  // ---- Drawer Open / Tabs / Polling ----

  open(): void {
    if (this.openState) return;
    this.openState = true;
    this.drawerEl.classList.add('open');
    this.syncTransportPoll();
    this.notifyOpenChange();
  }

  openTab(tab: DrawerTab): void {
    this.setActiveTab(tab);
    this.open();
  }

  setActiveTab(tab: DrawerTab): void {
    this.activeTab = tab;
    const isLoops = tab === 'loops';
    this.tabTriggersBtn.classList.toggle('active', !isLoops);
    this.tabLoopsBtn.classList.toggle('active', isLoops);
    this.triggersPaneEl.classList.toggle('hidden', isLoops);
    this.loopsPaneEl.classList.toggle('hidden', !isLoops);
    this.enableBtn.classList.toggle('hidden', isLoops);
    this.stopAllBtn.classList.toggle('hidden', isLoops);
    this.syncUndoRedoButtons();
    this.syncTransportPoll();
  }

  close(): void {
    if (!this.openState) return;
    this.openState = false;
    this.drawerEl.classList.remove('open');
    this.engine.cancelMidiLearn();
    this.syncTransportPoll();
    this.notifyOpenChange();
  }

  toggle(): void {
    if (this.openState) this.close();
    else this.open();
  }

  isOpen(): boolean {
    return this.openState;
  }

  onOpenChange(listener: (open: boolean) => void): () => void {
    this.openListeners.add(listener);
    listener(this.openState);
    return () => this.openListeners.delete(listener);
  }

  private notifyOpenChange(): void {
    for (const listener of this.openListeners) {
      listener(this.openState);
    }
  }

  private syncTransportPoll(): void {
    const shouldPoll = this.openState && this.activeTab === 'loops';
    if (shouldPoll && this.transportPollTimer === null) {
      this.updateLoopTransportReadout();
      this.transportPollTimer = window.setInterval(() => this.updateLoopTransportReadout(), 120);
    } else if (!shouldPoll && this.transportPollTimer !== null) {
      window.clearInterval(this.transportPollTimer);
      this.transportPollTimer = null;
    }
  }

  private updateLoopTransportReadout(): void {
    const info = this.loopScene.getTransportInfo();
    this.bpmBadgeEl.textContent = `${info.currentBpm} BPM`;
    if (info.totalItems === 0) {
      this.loopTransportStatusEl.textContent = 'Add clips for Visualizer #8';
      this.loopPlayBtn.textContent = info.transportState === 'preview' ? 'Pause' : 'Play';
      return;
    }
    const dirArrow = info.direction === 1 ? '→' : '←';
    const syncLabel =
      info.transportState === 'midi-playing'
        ? 'OP-Z Sync'
        : info.transportState === 'midi-stopped'
          ? 'Stopped'
          : info.transportState === 'paused'
            ? 'Paused'
            : 'Preview';
    this.loopTransportStatusEl.textContent = `Loop ${Math.max(1, info.activeIndex + 1)}/${info.totalItems} ${dirArrow} Beat ${info.localBeat.toFixed(1)}/${info.holdBeats} · ${syncLabel}`;
    this.loopPlayBtn.textContent =
      info.transportState === 'preview' || info.transportState === 'midi-playing'
        ? 'Pause'
        : 'Play';
  }

  // ---- IndexedDB Persistence ----

  async initPersistence(): Promise<void> {
    if (!this.store.isAvailable()) {
      this.setPresetStatus('Local save unavailable');
      this.setLoopPresetStatus('Local save unavailable');
      return;
    }
    try {
      await Promise.all([this.refreshPresetList(), this.refreshLoopPresetList()]);

      const autosavedTriggers = await this.store.loadPreset(AUTOSAVE_PRESET_ID);
      if (autosavedTriggers && autosavedTriggers.state.sources.length > 0) {
        this.isRestoringTriggers = true;
        try {
          this.engine.restoreState(autosavedTriggers.state);
          this.lastTriggerFingerprint = triggerConfigFingerprint(this.engine.getSnapshot());
        } finally {
          this.isRestoringTriggers = false;
        }
        const n = autosavedTriggers.state.slices.length;
        this.setPresetStatus(`Restored last session · ${n} ${n === 1 ? 'slice' : 'slices'}`);
      } else {
        this.lastTriggerFingerprint = triggerConfigFingerprint(this.engine.getSnapshot());
      }

      const autosavedLoops = await this.store.loadLoopPreset(AUTOSAVE_LOOPS_ID);
      if (autosavedLoops && autosavedLoops.state.sources.length > 0) {
        this.isRestoringLoops = true;
        try {
          this.loopScene.restoreState(autosavedLoops.state);
          this.lastLoopFingerprint = loopConfigFingerprint(this.loopScene.getSnapshot());
        } finally {
          this.isRestoringLoops = false;
        }
        const n = autosavedLoops.state.items.length;
        this.setLoopPresetStatus(`Restored last session · ${n} ${n === 1 ? 'loop' : 'loops'}`);
      } else {
        this.lastLoopFingerprint = loopConfigFingerprint(this.loopScene.getSnapshot());
      }

      this.persistenceReady = true;
    } catch {
      this.setPresetStatus('Local save unavailable');
      this.setLoopPresetStatus('Local save unavailable');
    }
  }

  private setPresetStatus(msg: string): void {
    this.presetStatusEl.textContent = msg;
    this.presetStatusEl.title = msg;
  }

  private setLoopPresetStatus(msg: string): void {
    this.loopPresetStatusEl.textContent = msg;
    this.loopPresetStatusEl.title = msg;
  }

  private populatePresetDropdown(
    selectEl: HTMLSelectElement,
    loadBtn: HTMLButtonElement,
    deleteBtn: HTMLButtonElement,
    list: VideoPresetSummary[],
    itemNounSingular: string,
    itemNounPlural: string,
    selectId?: string,
  ): void {
    const targetVal = selectId ?? selectEl.value;
    selectEl.innerHTML = '';

    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = `Saved sets (${list.length})`;
    selectEl.appendChild(placeholder);

    for (const p of list) {
      const opt = document.createElement('option');
      opt.value = p.id;
      const noun = p.sliceCount === 1 ? itemNounSingular : itemNounPlural;
      opt.textContent = `${p.name} · ${p.sliceCount} ${noun} (${formatBytes(p.totalBytes)})`;
      selectEl.appendChild(opt);
    }

    const exists = list.some((p) => p.id === targetVal);
    selectEl.value = exists ? targetVal : '';
    loadBtn.disabled = !exists;
    deleteBtn.disabled = !exists;
  }

  private async refreshPresetList(selectId?: string): Promise<void> {
    this.presets = await this.store.listPresets();
    this.populatePresetDropdown(
      this.presetSelect,
      this.loadPresetBtn,
      this.deletePresetBtn,
      this.presets,
      'slice',
      'slices',
      selectId,
    );
  }

  private async refreshLoopPresetList(selectId?: string): Promise<void> {
    this.loopPresets = await this.store.listLoopPresets();
    this.populatePresetDropdown(
      this.loopPresetSelect,
      this.loopLoadPresetBtn,
      this.loopDeletePresetBtn,
      this.loopPresets,
      'loop',
      'loops',
      selectId,
    );
  }

  private scheduleTriggerAutosave(): void {
    if (!this.persistenceReady || this.isRestoringTriggers) return;
    if (this.triggerAutosaveTimer !== null) {
      window.clearTimeout(this.triggerAutosaveTimer);
    }
    this.triggerAutosaveTimer = window.setTimeout(() => {
      this.triggerAutosaveTimer = null;
      void this.store.saveAutosave(this.engine.exportState()).catch(() => {
        this.setPresetStatus('Auto-save failed (storage full?)');
      });
    }, 700);
  }

  private scheduleLoopAutosave(): void {
    if (!this.persistenceReady || this.isRestoringLoops) return;
    if (this.loopAutosaveTimer !== null) {
      window.clearTimeout(this.loopAutosaveTimer);
    }
    this.loopAutosaveTimer = window.setTimeout(() => {
      this.loopAutosaveTimer = null;
      void this.store.saveLoopAutosave(this.loopScene.exportState()).catch(() => {
        this.setLoopPresetStatus('Auto-save failed (storage full?)');
      });
    }, 700);
  }

  private async handleSavePreset(): Promise<void> {
    if (!this.store.isAvailable()) {
      this.setPresetStatus('Local save unavailable');
      return;
    }
    const state = this.engine.exportState();
    if (state.sources.length === 0) {
      this.setPresetStatus('Add at least one clip before saving');
      return;
    }
    const selected = this.presets.find((p) => p.id === this.presetSelect.value);
    const typed = this.presetNameInput.value.trim();
    const name = typed || selected?.name || `Set ${this.presets.length + 1}`;
    const existingMatch = this.presets.find((p) => p.name.toLowerCase() === name.toLowerCase());

    this.savePresetBtn.disabled = true;
    try {
      const saved = await this.store.savePreset(name, state, existingMatch?.id);
      await this.store.saveAutosave(state);
      this.lastTriggerFingerprint = triggerConfigFingerprint(this.engine.getSnapshot());
      await this.refreshPresetList(saved.id);
      this.presetNameInput.value = saved.name;
      this.setPresetStatus(
        `Saved "${saved.name}" · ${saved.sliceCount} ${saved.sliceCount === 1 ? 'slice' : 'slices'} (${formatBytes(saved.totalBytes)})`,
      );
    } catch {
      this.setPresetStatus('Save failed (storage quota exceeded?)');
    } finally {
      this.savePresetBtn.disabled = false;
    }
  }

  private async handleLoadPreset(): Promise<void> {
    const id = this.presetSelect.value;
    if (!id) return;
    this.loadPresetBtn.disabled = true;
    try {
      const loaded = await this.store.loadPreset(id);
      if (!loaded) {
        this.setPresetStatus('Could not load saved set');
        await this.refreshPresetList('');
        return;
      }
      this.isRestoringTriggers = true;
      try {
        this.pushTriggerUndo();
        this.engine.restoreState(loaded.state);
        this.lastTriggerFingerprint = triggerConfigFingerprint(this.engine.getSnapshot());
      } finally {
        this.isRestoringTriggers = false;
      }
      await this.store.saveAutosave(this.engine.exportState());
      const n = loaded.state.slices.length;
      this.setPresetStatus(`Loaded "${loaded.name}" · ${n} ${n === 1 ? 'slice' : 'slices'}`);
    } catch {
      this.setPresetStatus('Failed to load saved set');
    } finally {
      this.loadPresetBtn.disabled = !this.presets.some((p) => p.id === this.presetSelect.value);
    }
  }

  private async handleDeletePreset(): Promise<void> {
    const id = this.presetSelect.value;
    const selected = this.presets.find((p) => p.id === id);
    if (!id || !selected) return;
    this.deletePresetBtn.disabled = true;
    try {
      await this.store.deletePreset(id);
      await this.refreshPresetList('');
      if (this.presetNameInput.value.trim() === selected.name) {
        this.presetNameInput.value = '';
      }
      this.setPresetStatus(`Deleted "${selected.name}"`);
    } catch {
      this.setPresetStatus('Failed to delete saved set');
    } finally {
      this.deletePresetBtn.disabled = !this.presets.some((p) => p.id === this.presetSelect.value);
    }
  }

  private async handleSaveLoopPreset(): Promise<void> {
    if (!this.store.isAvailable()) {
      this.setLoopPresetStatus('Local save unavailable');
      return;
    }
    const state = this.loopScene.exportState();
    if (state.sources.length === 0) {
      this.setLoopPresetStatus('Add at least one clip before saving');
      return;
    }
    const selected = this.loopPresets.find((p) => p.id === this.loopPresetSelect.value);
    const typed = this.loopPresetNameInput.value.trim();
    const name = typed || selected?.name || `Loops ${this.loopPresets.length + 1}`;
    const existingMatch = this.loopPresets.find(
      (p) => p.name.toLowerCase() === name.toLowerCase(),
    );

    this.loopSavePresetBtn.disabled = true;
    try {
      const saved = await this.store.saveLoopPreset(name, state, existingMatch?.id);
      await this.store.saveLoopAutosave(state);
      this.lastLoopFingerprint = loopConfigFingerprint(this.loopScene.getSnapshot());
      await this.refreshLoopPresetList(saved.id);
      this.loopPresetNameInput.value = saved.name;
      this.setLoopPresetStatus(
        `Saved "${saved.name}" · ${saved.sliceCount} ${saved.sliceCount === 1 ? 'loop' : 'loops'} (${formatBytes(saved.totalBytes)})`,
      );
    } catch {
      this.setLoopPresetStatus('Save failed (storage quota exceeded?)');
    } finally {
      this.loopSavePresetBtn.disabled = false;
    }
  }

  private async handleLoadLoopPreset(): Promise<void> {
    const id = this.loopPresetSelect.value;
    if (!id) return;
    this.loopLoadPresetBtn.disabled = true;
    try {
      const loaded = await this.store.loadLoopPreset(id);
      if (!loaded) {
        this.setLoopPresetStatus('Could not load saved loop set');
        await this.refreshLoopPresetList('');
        return;
      }
      this.isRestoringLoops = true;
      try {
        this.pushLoopUndo();
        this.loopScene.restoreState(loaded.state);
        this.lastLoopFingerprint = loopConfigFingerprint(this.loopScene.getSnapshot());
      } finally {
        this.isRestoringLoops = false;
      }
      await this.store.saveLoopAutosave(this.loopScene.exportState());
      const n = loaded.state.items.length;
      this.setLoopPresetStatus(`Loaded "${loaded.name}" · ${n} ${n === 1 ? 'loop' : 'loops'}`);
    } catch {
      this.setLoopPresetStatus('Failed to load saved loop set');
    } finally {
      this.loopLoadPresetBtn.disabled = !this.loopPresets.some(
        (p) => p.id === this.loopPresetSelect.value,
      );
    }
  }

  private async handleDeleteLoopPreset(): Promise<void> {
    const id = this.loopPresetSelect.value;
    const selected = this.loopPresets.find((p) => p.id === id);
    if (!id || !selected) return;
    this.loopDeletePresetBtn.disabled = true;
    try {
      await this.store.deletePreset(id);
      await this.refreshLoopPresetList('');
      if (this.loopPresetNameInput.value.trim() === selected.name) {
        this.loopPresetNameInput.value = '';
      }
      this.setLoopPresetStatus(`Deleted "${selected.name}"`);
    } catch {
      this.setLoopPresetStatus('Failed to delete saved loop set');
    } finally {
      this.loopDeletePresetBtn.disabled = !this.loopPresets.some(
        (p) => p.id === this.loopPresetSelect.value,
      );
    }
  }

  // ---- Shared Preview Source Card Builder ----

  private createPreviewSourceCard(opts: {
    sourceId: string;
    name: string;
    url: string;
    addLabel: string;
    addTitle: string;
    removeTitle: string;
    onAdd: () => void;
    onRemove: () => void;
    onToggleShrinkAll: () => void;
    onSetIn: (t: number) => void;
    onSetOut: (t: number) => void;
    onAutoSplit: (args: {
      btn: HTMLButtonElement;
      controls: HTMLSelectElement[];
      hintEl: HTMLElement;
      mode: AutoSplitMode;
      minGapSec: number;
      maxClips: number;
    }) => void;
    getDuration: () => number;
  }): PreviewSourceRefs {
    const card = document.createElement('section');
    card.className = 'video-source-card';
    card.dataset.sourceId = opts.sourceId;

    const header = document.createElement('div');
    header.className = 'video-source-header';

    const meta = document.createElement('div');
    meta.className = 'video-source-meta';
    const nameEl = document.createElement('div');
    nameEl.className = 'video-source-name';
    nameEl.textContent = opts.name;
    nameEl.title = opts.name;
    const subEl = document.createElement('div');
    subEl.className = 'video-source-sub';
    subEl.textContent = 'Loading…';
    meta.append(nameEl, subEl);

    const actions = document.createElement('div');
    actions.className = 'video-source-actions';

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'video-mini-btn';
    addBtn.textContent = opts.addLabel;
    addBtn.title = opts.addTitle;
    addBtn.addEventListener('click', opts.onAdd);

    const shrinkAllBtn = document.createElement('button');
    shrinkAllBtn.type = 'button';
    shrinkAllBtn.className = 'video-mini-btn video-shrink-all-btn';
    shrinkAllBtn.textContent = 'Shrink';
    shrinkAllBtn.title = 'Shrink or expand all items under this clip';
    shrinkAllBtn.addEventListener('click', opts.onToggleShrinkAll);

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'video-mini-btn danger';
    removeBtn.textContent = '×';
    removeBtn.title = opts.removeTitle;
    removeBtn.addEventListener('click', opts.onRemove);

    actions.append(addBtn, shrinkAllBtn, removeBtn);
    header.append(meta, actions);

    const previewWrap = document.createElement('div');
    previewWrap.className = 'video-preview-wrap';

    const previewVideo = document.createElement('video');
    previewVideo.className = 'video-preview-el';
    previewVideo.src = opts.url;
    previewVideo.muted = true;
    previewVideo.playsInline = true;
    previewVideo.preload = 'metadata';

    const scrubberTrack = document.createElement('div');
    scrubberTrack.className = 'video-scrubber-track';
    const scrubberRail = document.createElement('div');
    scrubberRail.className = 'video-scrubber-rail';
    const rangeHighlight = document.createElement('div');
    rangeHighlight.className = 'video-scrubber-range';
    const scrubber = document.createElement('input');
    scrubber.type = 'range';
    scrubber.className = 'video-scrubber-input';
    scrubber.min = '0';
    scrubber.max = '1';
    scrubber.step = '0.02';
    scrubber.value = '0';
    scrubberTrack.append(scrubberRail, rangeHighlight, scrubber);

    const previewControls = document.createElement('div');
    previewControls.className = 'video-preview-controls';

    const leftBtns = document.createElement('div');
    leftBtns.style.display = 'flex';
    leftBtns.style.alignItems = 'center';
    leftBtns.style.gap = '6px';

    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'video-mini-btn';
    playBtn.textContent = 'Play';
    playBtn.addEventListener('click', () => {
      if (previewVideo.paused) {
        void previewVideo.play().catch(() => {});
      } else {
        previewVideo.pause();
      }
    });

    const timeReadout = document.createElement('span');
    timeReadout.className = 'video-time-readout';
    timeReadout.textContent = '0.00s / …';
    leftBtns.append(playBtn, timeReadout);

    const inOutBtns = document.createElement('div');
    inOutBtns.style.display = 'flex';
    inOutBtns.style.gap = '4px';

    const setInBtn = document.createElement('button');
    setInBtn.type = 'button';
    setInBtn.className = 'video-mini-btn';
    setInBtn.textContent = 'Set In';
    setInBtn.title = 'Set selected Start time to preview playhead';
    setInBtn.addEventListener('click', () => {
      opts.onSetIn(Number(previewVideo.currentTime.toFixed(2)));
    });

    const setOutBtn = document.createElement('button');
    setOutBtn.type = 'button';
    setOutBtn.className = 'video-mini-btn';
    setOutBtn.textContent = 'Set Out';
    setOutBtn.title = 'Set selected End time to preview playhead';
    setOutBtn.addEventListener('click', () => {
      opts.onSetOut(Number(previewVideo.currentTime.toFixed(2)));
    });

    inOutBtns.append(setInBtn, setOutBtn);
    previewControls.append(leftBtns, inOutBtns);

    const autoSplitRow = document.createElement('div');
    autoSplitRow.className = 'video-autosplit-row';

    const autoSplitBtn = document.createElement('button');
    autoSplitBtn.type = 'button';
    autoSplitBtn.className = 'video-mini-btn video-autosplit-btn';
    autoSplitBtn.textContent = '✨ Smart Split';
    autoSplitBtn.title =
      'Analyze this video visually for scene cuts, high-motion loops, and unique angles (or switch to Black Gaps)';

    const modeSelect = document.createElement('select');
    modeSelect.className = 'video-select video-autosplit-mode-select';
    modeSelect.title = 'Choose automatic clip detection mode';
    modeSelect.innerHTML = `
      <option value="smart" selected>✨ Smart VJ</option>
      <option value="gaps">⬛ Black Gaps</option>
    `;

    const countSelect = document.createElement('select');
    countSelect.className = 'video-select video-autosplit-count-select';
    countSelect.title = 'Maximum smart clips to keep';
    countSelect.innerHTML = `
      <option value="6">Up to 6</option>
      <option value="8" selected>Up to 8</option>
      <option value="12">Up to 12</option>
      <option value="16">Up to 16</option>
      <option value="24">Up to 24</option>
    `;

    const gapSelect = document.createElement('select');
    gapSelect.className = 'video-select video-autosplit-gap-select hidden';
    gapSelect.title = 'Minimum blank/black gap length used to split clips';
    gapSelect.innerHTML = `
      <option value="0.06" selected>Gap ≥ 0.06s</option>
      <option value="0.15">Gap ≥ 0.15s</option>
      <option value="0.35">Gap ≥ 0.35s</option>
      <option value="0.75">Gap ≥ 0.75s</option>
    `;

    const autoSplitHintEl = document.createElement('span');
    autoSplitHintEl.className = 'video-autosplit-hint';
    autoSplitHintEl.textContent = 'Sees cuts, motion & skips dupes — no black gaps needed';

    const syncAutoSplitModeUi = (): void => {
      const isSmart = modeSelect.value !== 'gaps';
      countSelect.classList.toggle('hidden', !isSmart);
      gapSelect.classList.toggle('hidden', isSmart);
      autoSplitBtn.textContent = isSmart ? '✨ Smart Split' : '⚡ Auto-Split';
      autoSplitHintEl.textContent = isSmart
        ? 'Sees cuts, motion & skips dupes — no black gaps needed'
        : 'Splits on blank/black gaps (even ~2–5 frames)';
    };
    modeSelect.addEventListener('change', syncAutoSplitModeUi);

    autoSplitBtn.addEventListener('click', () =>
      opts.onAutoSplit({
        btn: autoSplitBtn,
        controls: [modeSelect, countSelect, gapSelect],
        hintEl: autoSplitHintEl,
        mode: (modeSelect.value === 'gaps' ? 'gaps' : 'smart') as AutoSplitMode,
        minGapSec: Number(gapSelect.value) || 0.06,
        maxClips: Number(countSelect.value) || 8,
      }),
    );
    autoSplitRow.append(autoSplitBtn, modeSelect, countSelect, gapSelect, autoSplitHintEl);

    previewWrap.append(previewVideo, scrubberTrack, previewControls, autoSplitRow);

    scrubber.addEventListener('input', () => {
      const t = Number(scrubber.value);
      if (Number.isFinite(t)) {
        try {
          previewVideo.currentTime = t;
        } catch {
          // Ignore seek before metadata ready
        }
        const dur = opts.getDuration();
        timeReadout.textContent = `${formatSeconds(t)} / ${dur > 0 ? formatSeconds(dur) : '…'}`;
      }
    });

    previewVideo.addEventListener('play', () => {
      playBtn.textContent = 'Pause';
    });
    previewVideo.addEventListener('pause', () => {
      playBtn.textContent = 'Play';
    });

    let previewProbing = false;
    previewVideo.addEventListener('timeupdate', () => {
      if (previewProbing) return;
      if (document.activeElement !== scrubber) {
        scrubber.value = String(previewVideo.currentTime);
      }
      const dur = opts.getDuration();
      timeReadout.textContent = `${formatSeconds(previewVideo.currentTime)} / ${dur > 0 ? formatSeconds(dur) : '…'}`;
    });
    previewVideo.addEventListener('loadedmetadata', () => {
      const finishMeta = (): void => {
        const dur = opts.getDuration();
        const effDur = dur > 0 ? dur : Math.max(1, previewVideo.duration || 0);
        if (Number.isFinite(effDur) && effDur > 0) {
          scrubber.max = effDur.toFixed(3);
        }
        const cur = Number.isFinite(previewVideo.currentTime) ? previewVideo.currentTime : 0;
        timeReadout.textContent = `${formatSeconds(cur)} / ${dur > 0 ? formatSeconds(dur) : '…'}`;
      };
      if (previewVideo.duration === Number.POSITIVE_INFINITY) {
        previewProbing = true;
        const onProbeDone = (): void => {
          previewVideo.removeEventListener('timeupdate', onProbeDone);
          previewProbing = false;
          try {
            previewVideo.currentTime = 0;
          } catch {
            // Ignore seek errors
          }
          finishMeta();
        };
        previewVideo.addEventListener('timeupdate', onProbeDone);
        try {
          previewVideo.currentTime = 1e10;
        } catch {
          previewVideo.removeEventListener('timeupdate', onProbeDone);
          previewProbing = false;
          finishMeta();
        }
        return;
      }
      finishMeta();
    });

    const listEl = document.createElement('div');
    listEl.className = 'video-slices-list';
    card.append(header, previewWrap, listEl);

    return {
      card,
      subEl,
      shrinkAllBtn,
      previewVideo,
      playBtn,
      scrubber,
      rangeHighlight,
      timeReadout,
      listEl,
    };
  }

  private destroyPreviewSource(refs: PreviewSourceRefs): void {
    refs.previewVideo.pause();
    refs.previewVideo.removeAttribute('src');
    refs.previewVideo.load();
    refs.card.remove();
  }

  private syncSourceMeta(
    refs: PreviewSourceRefs,
    source: { duration: number; width: number; height: number },
    count: number,
    nounSingular: string,
    nounPlural: string,
    allCollapsed: boolean,
    selRange: { startTime: number; endTime: number } | undefined,
  ): void {
    const dim = source.width > 0 && source.height > 0 ? ` · ${source.width}×${source.height}` : '';
    const durStr = source.duration > 0 ? formatSeconds(source.duration) : 'Loading…';
    refs.subEl.textContent = `${durStr}${dim} · ${count} ${count === 1 ? nounSingular : nounPlural}`;
    refs.shrinkAllBtn.textContent = allCollapsed && count > 0 ? 'Expand' : 'Shrink';
    refs.shrinkAllBtn.disabled = count === 0;

    const dur = source.duration > 0 ? source.duration : Math.max(1, refs.previewVideo.duration || 0);
    if (Number.isFinite(dur) && dur > 0) {
      refs.scrubber.max = dur.toFixed(3);
    }
    const cur = Number.isFinite(refs.previewVideo.currentTime) ? refs.previewVideo.currentTime : 0;
    refs.timeReadout.textContent = `${formatSeconds(cur)} / ${source.duration > 0 ? formatSeconds(source.duration) : '…'}`;

    if (selRange && source.duration > 0) {
      const startPct = Math.max(0, Math.min(100, (selRange.startTime / source.duration) * 100));
      const endTime = selRange.endTime > selRange.startTime ? selRange.endTime : source.duration;
      const endPct = Math.max(startPct, Math.min(100, (endTime / source.duration) * 100));
      refs.rangeHighlight.style.left = `${startPct.toFixed(2)}%`;
      refs.rangeHighlight.style.width = `${Math.max(1.5, endPct - startPct).toFixed(2)}%`;
      refs.rangeHighlight.style.opacity = '0.85';
    } else {
      refs.rangeHighlight.style.left = '0%';
      refs.rangeHighlight.style.width = '0%';
      refs.rangeHighlight.style.opacity = '0';
    }
  }

  // ---- Triggers Tab Sync & Cards ----

  private syncTriggersFromEngine(snap: VideoEngineSnapshot): void {
    this.bpmBadgeEl.textContent = `${snap.currentBpm} BPM`;
    this.tabTriggersBtn.textContent =
      snap.slices.length > 0 ? `Triggers · ${snap.slices.length}` : 'Triggers';
    this.enableBtn.textContent = snap.enabled ? 'On' : 'Bypass';
    this.enableBtn.classList.toggle('active', snap.enabled);
    this.emptyHintEl.classList.toggle('hidden', snap.sources.length > 0);
    this.clearClipsBtn.disabled = snap.sources.length === 0;

    if (this.persistenceReady && !this.isRestoringTriggers) {
      const fp = triggerConfigFingerprint(snap);
      if (fp !== this.lastTriggerFingerprint) {
        this.lastTriggerFingerprint = fp;
        this.scheduleTriggerAutosave();
      }
    }

    const activeSourceIds = new Set(snap.sources.map((s) => s.id));
    const activeSliceIds = new Set(snap.slices.map((sl) => sl.id));
    const playingSet = new Set(snap.activeSliceIds);

    for (const [sliceId, refs] of Array.from(this.sliceDom.entries())) {
      if (!activeSliceIds.has(sliceId)) {
        refs.card.remove();
        this.sliceDom.delete(sliceId);
        this.collapsedSliceIds.delete(sliceId);
      }
    }

    for (const [sourceId, refs] of Array.from(this.sourceDom.entries())) {
      if (!activeSourceIds.has(sourceId)) {
        this.destroyPreviewSource(refs);
        this.sourceDom.delete(sourceId);
        this.selectedSliceBySource.delete(sourceId);
      }
    }

    for (const source of snap.sources) {
      if (!this.sourceDom.has(source.id)) {
        const refs = this.createPreviewSourceCard({
          sourceId: source.id,
          name: source.name,
          url: source.url,
          addLabel: '+ Add Slice',
          addTitle: 'Add another Start/End cue slice from this same video',
          removeTitle: 'Remove this video source and all its slices',
          onAdd: () => {
            this.pushTriggerUndo();
            const created = this.engine.addSlice(source.id);
            if (created) {
              this.selectedSliceBySource.set(source.id, created.id);
              this.syncTriggersFromEngine(this.engine.getSnapshot());
            }
          },
          onRemove: () => {
            this.pushTriggerUndo();
            this.engine.removeSource(source.id);
          },
          onToggleShrinkAll: () => {
            const ids = this.engine
              .getSnapshot()
              .slices.filter((sl) => sl.sourceId === source.id)
              .map((sl) => sl.id);
            const allCollapsed = ids.length > 0 && ids.every((id) => this.collapsedSliceIds.has(id));
            for (const id of ids) {
              if (allCollapsed) this.collapsedSliceIds.delete(id);
              else this.collapsedSliceIds.add(id);
            }
            this.syncTriggersFromEngine(this.engine.getSnapshot());
          },
          onSetIn: (t) => {
            const selId = this.selectedSliceBySource.get(source.id);
            if (selId) {
              this.pushTriggerUndo(`set-in:${selId}`);
              this.engine.updateSlice(selId, { startTime: t });
            }
          },
          onSetOut: (t) => {
            const selId = this.selectedSliceBySource.get(source.id);
            if (selId) {
              this.pushTriggerUndo(`set-out:${selId}`);
              this.engine.updateSlice(selId, { endTime: t });
            }
          },
          onAutoSplit: ({ btn, controls, hintEl, mode, minGapSec, maxClips }) => {
            void (async () => {
              const latestSource = this.engine
                .getSnapshot()
                .sources.find((s) => s.id === source.id);
              if (!latestSource) return;
              const isSmart = mode === 'smart';
              btn.disabled = true;
              for (const ctl of controls) ctl.disabled = true;
              btn.textContent = isSmart ? 'Analyzing… 0%' : 'Scanning… 0%';
              try {
                if (isSmart) {
                  const snapBefore = this.engine.getSnapshot();
                  const result = await analyzeVideoForSmartVj(
                    latestSource.url,
                    latestSource.duration,
                    {
                      target: 'triggers',
                      bpm: snapBefore.currentBpm,
                      maxClips,
                      onProgress: (pct) => {
                        btn.textContent = `Analyzing… ${pct}%`;
                      },
                    },
                  );
                  const snapNow = this.engine.getSnapshot();
                  if (!snapNow.sources.some((s) => s.id === source.id)) return;

                  if (result.clips.length === 0) {
                    hintEl.textContent = result.summary;
                    this.setPresetStatus(result.summary);
                    return;
                  }

                  this.pushTriggerUndo();
                  const baseName = latestSource.name.replace(/\.[^.]+$/, '');
                  const created = this.engine.replaceSourceSlices(
                    source.id,
                    result.clips.map((c, idx) => ({
                      startTime: c.startTime,
                      endTime: c.endTime,
                      label: `${baseName} · #${idx + 1} ${c.tag}`,
                      playMode: c.playMode,
                      syncBeats: c.syncBeats,
                    })),
                  );
                  if (created.length > 0) {
                    this.selectedSliceBySource.set(source.id, created[0].id);
                    if (created.length >= 4) {
                      for (let i = 1; i < created.length; i++) {
                        this.collapsedSliceIds.add(created[i].id);
                      }
                    }
                    this.syncTriggersFromEngine(this.engine.getSnapshot());
                  }
                  hintEl.textContent = result.summary;
                  this.setPresetStatus(result.summary);
                  return;
                }

                const segments = await detectClipsByBlackGaps(
                  latestSource.url,
                  latestSource.duration,
                  {
                    minGapSec,
                    onProgress: (pct) => {
                      btn.textContent = `Scanning… ${pct}%`;
                    },
                  },
                );
                const snapNow = this.engine.getSnapshot();
                if (!snapNow.sources.some((s) => s.id === source.id)) return;

                if (segments.length === 0) {
                  const msg = 'No clips found (video looked all blank)';
                  hintEl.textContent = msg;
                  this.setPresetStatus(msg);
                  return;
                }

                this.pushTriggerUndo();

                if (segments.length === 1) {
                  const existing = snapNow.slices.filter((sl) => sl.sourceId === source.id);
                  if (existing.length === 1) {
                    this.engine.updateSlice(existing[0].id, {
                      startTime: segments[0].startTime,
                      endTime: segments[0].endTime,
                    });
                    this.selectedSliceBySource.set(source.id, existing[0].id);
                  } else {
                    const created = this.engine.replaceSourceSlices(source.id, segments);
                    if (created[0]) this.selectedSliceBySource.set(source.id, created[0].id);
                    this.syncTriggersFromEngine(this.engine.getSnapshot());
                  }
                  const msg = 'Found 1 clip — try Smart VJ mode or lower Gap ≥';
                  hintEl.textContent = msg;
                  this.setPresetStatus(msg);
                  return;
                }

                const created = this.engine.replaceSourceSlices(source.id, segments);
                if (created.length > 0) {
                  this.selectedSliceBySource.set(source.id, created[0].id);
                  if (created.length >= 4) {
                    for (let i = 1; i < created.length; i++) {
                      this.collapsedSliceIds.add(created[i].id);
                    }
                  }
                  this.syncTriggersFromEngine(this.engine.getSnapshot());
                }
                hintEl.textContent = `Created ${created.length} triggers!`;
                this.setPresetStatus(
                  `Auto-Split created ${created.length} triggers from ${latestSource.name}.`,
                );
              } catch (err) {
                const detail = err instanceof Error ? err.message : String(err);
                hintEl.textContent = isSmart
                  ? 'Smart Split failed — check video format'
                  : 'Auto-Split failed — check video format';
                this.setPresetStatus(`Split failed: ${detail}`);
              } finally {
                btn.disabled = false;
                for (const ctl of controls) ctl.disabled = false;
                btn.textContent = isSmart ? '✨ Smart Split' : '⚡ Auto-Split';
              }
            })();
          },
          getDuration: () =>
            this.engine.getSnapshot().sources.find((s) => s.id === source.id)?.duration ?? 0,
        });
        this.sourceDom.set(source.id, refs);
        this.sourcesContainerEl.appendChild(refs.card);
      }
    }

    for (const slice of snap.slices) {
      if (!this.sliceDom.has(slice.id)) {
        const srcRefs = this.sourceDom.get(slice.sourceId);
        if (srcRefs) {
          const refs = this.createSliceCard(slice);
          this.sliceDom.set(slice.id, refs);
          srcRefs.listEl.appendChild(refs.card);
          if (!this.selectedSliceBySource.has(slice.sourceId)) {
            this.selectedSliceBySource.set(slice.sourceId, slice.id);
          }
        }
      }
    }

    // Keep DOM order inside each source list aligned with engine order (so Dup inserts right below original)
    for (const source of snap.sources) {
      const srcRefs = this.sourceDom.get(source.id);
      if (!srcRefs) continue;
      let cursor: Element | null = srcRefs.listEl.firstElementChild;
      for (const slice of snap.slices) {
        if (slice.sourceId !== source.id) continue;
        const refs = this.sliceDom.get(slice.id);
        if (!refs) continue;
        if (refs.card !== cursor) {
          srcRefs.listEl.insertBefore(refs.card, cursor);
        } else {
          cursor = cursor.nextElementSibling;
        }
      }
    }

    for (const source of snap.sources) {
      const sel = this.selectedSliceBySource.get(source.id);
      if (!sel || !activeSliceIds.has(sel)) {
        const firstSlice = snap.slices.find((sl) => sl.sourceId === source.id);
        if (firstSlice) this.selectedSliceBySource.set(source.id, firstSlice.id);
        else this.selectedSliceBySource.delete(source.id);
      }
    }

    const activeEl = document.activeElement;
    for (const slice of snap.slices) {
      const refs = this.sliceDom.get(slice.id);
      if (!refs) continue;
      const isSelected = this.selectedSliceBySource.get(slice.sourceId) === slice.id;
      const isPlaying = playingSet.has(slice.id);
      const isLearning = snap.midiLearnSliceId === slice.id;
      const isCollapsed = this.collapsedSliceIds.has(slice.id);

      refs.card.classList.toggle('selected', isSelected);
      refs.card.classList.toggle('playing', isPlaying);
      refs.card.classList.toggle('collapsed', isCollapsed);
      refs.collapseBtn.textContent = isCollapsed ? '▸' : '▾';
      refs.collapseBtn.setAttribute('aria-expanded', String(!isCollapsed));
      refs.summaryEl.textContent = formatTriggerSummary(slice);

      refs.learnBtn.classList.toggle('learning', isLearning);
      refs.learnBtn.textContent = isLearning ? 'Hit Key/Pad…' : 'Learn';

      if (activeEl !== refs.labelInput) refs.labelInput.value = slice.label;
      if (activeEl !== refs.channelSelect) refs.channelSelect.value = String(slice.channel);
      if (activeEl !== refs.noteSelect) {
        refs.noteSelect.value = slice.note === null ? '' : String(slice.note);
      }
      if (activeEl !== refs.inInput) refs.inInput.value = slice.startTime.toFixed(2);
      if (activeEl !== refs.outInput) refs.outInput.value = slice.endTime.toFixed(2);
      if (activeEl !== refs.modeSelect) refs.modeSelect.value = slice.playMode;
      if (activeEl !== refs.syncSelect) refs.syncSelect.value = String(slice.syncBeats);
      if (activeEl !== refs.speedSlider) refs.speedSlider.value = String(slice.speed);
      refs.speedSlider.disabled = slice.syncBeats > 0;
      refs.speedVal.textContent = slice.syncBeats > 0 ? 'SYNC' : `${slice.speed.toFixed(2)}×`;

      refs.muteBtn.textContent = slice.muted ? '🔇 Mute' : '🔊 On';
      refs.muteBtn.classList.toggle('active', !slice.muted);
      refs.monoBtn.classList.toggle('active', slice.forceMono);
      refs.monoBtn.setAttribute('aria-pressed', String(slice.forceMono));

      if (activeEl !== refs.volSlider) {
        refs.volSlider.value = String(Math.round(slice.volume * 100));
      }
      refs.volVal.textContent = `${Math.round(slice.volume * 100)}%`;

      if (activeEl !== refs.opacitySlider) {
        refs.opacitySlider.value = String(Math.round(slice.opacity * 100));
      }
      refs.opacityVal.textContent = `${Math.round(slice.opacity * 100)}%`;

      if (activeEl !== refs.blendSelect) refs.blendSelect.value = slice.blendMode;
      if (activeEl !== refs.fitSelect) refs.fitSelect.value = slice.fitMode;
      if (activeEl !== refs.cubeSideSelect) refs.cubeSideSelect.value = slice.cubeSide;

      refs.chField.classList.toggle('all-clips-mode', this.triggerAllModeKeys.has('channel'));
      refs.modeField.classList.toggle('all-clips-mode', this.triggerAllModeKeys.has('playMode'));
      refs.syncField.classList.toggle('all-clips-mode', this.triggerAllModeKeys.has('syncBeats'));
      refs.speedField.classList.toggle('all-clips-mode', this.triggerAllModeKeys.has('speed'));
      refs.volField.classList.toggle('all-clips-mode', this.triggerAllModeKeys.has('volume'));
      refs.opacityField.classList.toggle('all-clips-mode', this.triggerAllModeKeys.has('opacity'));
      refs.muteBtn.classList.toggle('all-clips-mode', this.triggerAllModeKeys.has('muted'));
      refs.monoBtn.classList.toggle('all-clips-mode', this.triggerAllModeKeys.has('forceMono'));
      refs.blendField.classList.toggle('all-clips-mode', this.triggerAllModeKeys.has('blendMode'));
      refs.fitField.classList.toggle('all-clips-mode', this.triggerAllModeKeys.has('fitMode'));
      refs.cubeSideField.classList.toggle('all-clips-mode', this.triggerAllModeKeys.has('cubeSide'));
    }

    for (const source of snap.sources) {
      const refs = this.sourceDom.get(source.id);
      if (!refs) continue;
      const srcSlices = snap.slices.filter((sl) => sl.sourceId === source.id);
      const allCollapsed =
        srcSlices.length > 0 && srcSlices.every((sl) => this.collapsedSliceIds.has(sl.id));
      const selId = this.selectedSliceBySource.get(source.id);
      const sel = srcSlices.find((sl) => sl.id === selId);
      this.syncSourceMeta(refs, source, srcSlices.length, 'slice', 'slices', allCollapsed, sel);
    }
  }

  private createSliceCard(slice: VideoSliceConfig): SliceDomRefs {
    const card = document.createElement('div');
    card.className = 'video-slice-card';
    card.dataset.sliceId = slice.id;

    card.addEventListener('pointerdown', () => {
      if (this.selectedSliceBySource.get(slice.sourceId) !== slice.id) {
        this.selectedSliceBySource.set(slice.sourceId, slice.id);
        this.syncTriggersFromEngine(this.engine.getSnapshot());
      }
    });

    const top = document.createElement('div');
    top.className = 'video-slice-top';

    const collapseBtn = document.createElement('button');
    collapseBtn.type = 'button';
    collapseBtn.className = 'video-collapse-btn';
    collapseBtn.textContent = '▾';
    collapseBtn.setAttribute('aria-expanded', 'true');
    collapseBtn.title = 'Shrink / expand slice';
    collapseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.collapsedSliceIds.has(slice.id)) this.collapsedSliceIds.delete(slice.id);
      else this.collapsedSliceIds.add(slice.id);
      this.syncTriggersFromEngine(this.engine.getSnapshot());
    });

    const led = document.createElement('span');
    led.className = 'video-slice-led';

    const labelInput = document.createElement('input');
    labelInput.type = 'text';
    labelInput.className = 'video-slice-label-input';
    labelInput.value = slice.label;
    labelInput.placeholder = 'Cue label';
    labelInput.addEventListener('input', () => {
      this.pushTriggerUndo(`label:${slice.id}`);
      this.engine.updateSlice(slice.id, { label: labelInput.value });
    });

    const summaryEl = document.createElement('span');
    summaryEl.className = 'video-slice-summary';
    summaryEl.textContent = formatTriggerSummary(slice);

    const testBtn = document.createElement('button');
    testBtn.type = 'button';
    testBtn.className = 'video-mini-btn';
    testBtn.textContent = 'Test';
    testBtn.title = 'Trigger or hold slice manually';
    testBtn.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      this.selectedSliceBySource.set(slice.sourceId, slice.id);
      this.engine.triggerSliceManual(slice.id);
    });
    const endTest = (): void => this.engine.releaseSliceManual(slice.id);
    testBtn.addEventListener('pointerup', endTest);
    testBtn.addEventListener('pointerleave', endTest);
    testBtn.addEventListener('pointercancel', endTest);

    const dupBtn = document.createElement('button');
    dupBtn.type = 'button';
    dupBtn.className = 'video-mini-btn video-dup-btn';
    dupBtn.textContent = 'Dup';
    dupBtn.title = 'Duplicate this clip slice';
    dupBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.pushTriggerUndo();
      const created = this.engine.duplicateSlice(slice.id);
      if (created) {
        this.selectedSliceBySource.set(slice.sourceId, created.id);
        this.collapsedSliceIds.delete(created.id);
        this.syncTriggersFromEngine(this.engine.getSnapshot());
      }
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'video-mini-btn danger';
    delBtn.textContent = '×';
    delBtn.title = 'Remove this slice';
    delBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.pushTriggerUndo();
      this.engine.removeSlice(slice.id);
    });

    top.append(collapseBtn, led, labelInput, summaryEl, testBtn, dupBtn, delBtn);

    const body = document.createElement('div');
    body.className = 'video-slice-body';

    const midiRow = document.createElement('div');
    midiRow.className = 'video-row three-col';

    const chField = document.createElement('label');
    chField.className = 'video-field';
    chField.title = 'MIDI track channel · Right-click for All Clips mode';
    chField.innerHTML = `<span class="video-field-label">Channel</span>`;
    const channelSelect = document.createElement('select');
    channelSelect.className = 'video-select';
    channelSelect.innerHTML =
      `<optgroup label="Silent OP-Z Tracks (No Audio)">` +
      OPZ_SILENT_TRACK_MAP.map(
        (t) => `<option value="${t.channel}">Ch ${t.channel} · ${t.name}</option>`,
      ).join('') +
      `</optgroup>` +
      `<optgroup label="OP-Z Instrument Tracks">` +
      `<option value="0">Any Track</option>` +
      OPZ_TRACK_MAP.map(
        (t) => `<option value="${t.channel}">Ch ${t.channel} · ${t.name}</option>`,
      ).join('') +
      `</optgroup>`;
    channelSelect.addEventListener('change', () => {
      const channel = Number(channelSelect.value);
      this.pushTriggerUndo();
      if (this.triggerAllModeKeys.has('channel')) {
        this.engine.updateAllSlices({ channel });
      } else {
        this.engine.updateSlice(slice.id, { channel });
      }
    });
    this.bindAllClipsToggle(chField, 'triggers', 'channel', 'Channel');
    chField.appendChild(channelSelect);

    const noteField = document.createElement('label');
    noteField.className = 'video-field';
    noteField.innerHTML = `<span class="video-field-label">Note</span>`;
    const noteSelect = document.createElement('select');
    noteSelect.className = 'video-select';
    const noteOpts: string[] = [`<option value="">Any Note</option>`];
    for (let n = 0; n <= 127; n++) {
      noteOpts.push(`<option value="${n}">${formatMidiNote(n)}</option>`);
    }
    noteSelect.innerHTML = noteOpts.join('');
    noteSelect.addEventListener('change', () => {
      this.pushTriggerUndo();
      this.engine.updateSlice(slice.id, {
        note: noteSelect.value === '' ? null : Number(noteSelect.value),
      });
    });
    noteField.appendChild(noteSelect);

    const learnBtn = document.createElement('button');
    learnBtn.type = 'button';
    learnBtn.className = 'video-mini-btn video-learn-btn';
    learnBtn.textContent = 'Learn';
    learnBtn.title =
      'Click, then hit any OP-Z key on Motion (Ch 16), Lights (Ch 15), Module (Ch 14), or Tracks 1–8';
    learnBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.engine.startMidiLearn(slice.id);
    });
    midiRow.append(chField, noteField, learnBtn);

    const trimRow = document.createElement('div');
    trimRow.className = 'video-row';

    const inField = document.createElement('label');
    inField.className = 'video-field';
    inField.innerHTML = `<span class="video-field-label">In (sec)</span>`;
    const inInput = document.createElement('input');
    inInput.type = 'number';
    inInput.className = 'video-input';
    inInput.min = '0';
    inInput.step = '0.05';
    inInput.addEventListener('change', () => {
      const val = Number(inInput.value);
      if (Number.isFinite(val)) {
        this.pushTriggerUndo();
        this.engine.updateSlice(slice.id, { startTime: val });
      }
    });
    inField.appendChild(inInput);

    const outField = document.createElement('label');
    outField.className = 'video-field';
    outField.innerHTML = `<span class="video-field-label">Out (sec)</span>`;
    const outInput = document.createElement('input');
    outInput.type = 'number';
    outInput.className = 'video-input';
    outInput.min = '0';
    outInput.step = '0.05';
    outInput.addEventListener('change', () => {
      const val = Number(outInput.value);
      if (Number.isFinite(val)) {
        this.pushTriggerUndo();
        this.engine.updateSlice(slice.id, { endTime: val });
      }
    });
    outField.appendChild(outInput);
    trimRow.append(inField, outField);

    const playRow = document.createElement('div');
    playRow.className = 'video-row tri';

    const modeField = document.createElement('label');
    modeField.className = 'video-field';
    modeField.title = 'Playback mode · Right-click for All Clips mode';
    modeField.innerHTML = `<span class="video-field-label">Mode</span>`;
    const modeSelect = document.createElement('select');
    modeSelect.className = 'video-select';
    modeSelect.innerHTML = `
      <option value="oneshot">One-Shot</option>
      <option value="loop">Loop</option>
      <option value="gate">Hold (Gate)</option>
      <option value="boomerang-oneshot">Boomerang (Once)</option>
      <option value="boomerang">Boomerang (Loop)</option>
      <option value="boomerang-gate">Boomerang (Hold)</option>
    `;
    modeSelect.addEventListener('change', () => {
      const playMode = modeSelect.value as VideoPlayMode;
      this.pushTriggerUndo();
      if (this.triggerAllModeKeys.has('playMode')) {
        this.engine.updateAllSlices({ playMode });
      } else {
        this.engine.updateSlice(slice.id, { playMode });
      }
    });
    this.bindAllClipsToggle(modeField, 'triggers', 'playMode', 'Mode');
    modeField.appendChild(modeSelect);

    const syncField = document.createElement('label');
    syncField.className = 'video-field';
    syncField.title = 'Beat sync length · Right-click for All Clips mode';
    syncField.innerHTML = `<span class="video-field-label">Beat Sync</span>`;
    const syncSelect = document.createElement('select');
    syncSelect.className = 'video-select';
    syncSelect.innerHTML = `
      <option value="0">Off</option>
      <option value="0.25">¼ Beat</option>
      <option value="0.5">½ Beat</option>
      <option value="1">1 Beat</option>
      <option value="2">2 Beats</option>
      <option value="4">4 Beats</option>
      <option value="8">8 Beats</option>
    `;
    syncSelect.addEventListener('change', () => {
      const syncBeats = Number(syncSelect.value);
      this.pushTriggerUndo();
      if (this.triggerAllModeKeys.has('syncBeats')) {
        this.engine.updateAllSlices({ syncBeats });
      } else {
        this.engine.updateSlice(slice.id, { syncBeats });
      }
    });
    this.bindAllClipsToggle(syncField, 'triggers', 'syncBeats', 'Beat Sync');
    syncField.appendChild(syncSelect);

    const speedField = document.createElement('label');
    speedField.className = 'video-field';
    speedField.title = 'Playback speed · Right-click for All Clips mode';
    const speedLabel = document.createElement('span');
    speedLabel.className = 'video-field-label';
    const speedVal = document.createElement('span');
    speedVal.textContent = `${slice.speed.toFixed(2)}×`;
    speedLabel.append(document.createTextNode('Speed'), speedVal);
    const speedSlider = document.createElement('input');
    speedSlider.type = 'range';
    speedSlider.className = 'video-range';
    speedSlider.min = '0.25';
    speedSlider.max = '4';
    speedSlider.step = '0.05';
    speedSlider.addEventListener('input', () => {
      const speed = Number(speedSlider.value);
      const isAll = this.triggerAllModeKeys.has('speed');
      this.pushTriggerUndo(isAll ? 'all:speed' : `speed:${slice.id}`);
      if (isAll) {
        this.engine.updateAllSlices({ speed });
      } else {
        this.engine.updateSlice(slice.id, { speed });
      }
    });
    this.bindAllClipsToggle(speedField, 'triggers', 'speed', 'Speed');
    speedField.append(speedLabel, speedSlider);
    playRow.append(modeField, syncField, speedField);

    const mixRow = document.createElement('div');
    mixRow.className = 'video-row three-col';

    const volField = document.createElement('label');
    volField.className = 'video-field';
    volField.title = 'Clip audio volume · Right-click for All Clips mode';
    const volLabel = document.createElement('span');
    volLabel.className = 'video-field-label';
    const volVal = document.createElement('span');
    volVal.textContent = '100%';
    volLabel.append(document.createTextNode('Vol'), volVal);
    const volSlider = document.createElement('input');
    volSlider.type = 'range';
    volSlider.className = 'video-range';
    volSlider.min = '0';
    volSlider.max = '100';
    volSlider.step = '1';
    volSlider.addEventListener('input', () => {
      const volume = Number(volSlider.value) / 100;
      const isAll = this.triggerAllModeKeys.has('volume');
      this.pushTriggerUndo(isAll ? 'all:volume' : `volume:${slice.id}`);
      if (isAll) {
        this.engine.updateAllSlices({ volume });
      } else {
        this.engine.updateSlice(slice.id, { volume });
      }
    });
    this.bindAllClipsToggle(volField, 'triggers', 'volume', 'Vol');
    volField.append(volLabel, volSlider);

    const opacityField = document.createElement('label');
    opacityField.className = 'video-field';
    opacityField.title = 'Clip overlay opacity · Right-click for All Clips mode';
    const opacityLabel = document.createElement('span');
    opacityLabel.className = 'video-field-label';
    const opacityVal = document.createElement('span');
    opacityVal.textContent = '95%';
    opacityLabel.append(document.createTextNode('Opacity'), opacityVal);
    const opacitySlider = document.createElement('input');
    opacitySlider.type = 'range';
    opacitySlider.className = 'video-range';
    opacitySlider.min = '10';
    opacitySlider.max = '100';
    opacitySlider.step = '1';
    opacitySlider.addEventListener('input', () => {
      const opacity = Number(opacitySlider.value) / 100;
      const isAll = this.triggerAllModeKeys.has('opacity');
      this.pushTriggerUndo(isAll ? 'all:opacity' : `opacity:${slice.id}`);
      if (isAll) {
        this.engine.updateAllSlices({ opacity });
      } else {
        this.engine.updateSlice(slice.id, { opacity });
      }
    });
    this.bindAllClipsToggle(opacityField, 'triggers', 'opacity', 'Opacity');
    opacityField.append(opacityLabel, opacitySlider);

    const muteBtn = document.createElement('button');
    muteBtn.type = 'button';
    muteBtn.className = 'video-mini-btn active';
    muteBtn.textContent = '🔊 On';
    muteBtn.title = 'Toggle clip audio on/off · Right-click for All Clips mode';
    muteBtn.addEventListener('click', () => {
      const current = this.engine.getSnapshot().slices.find((s) => s.id === slice.id);
      if (!current) return;
      const muted = !current.muted;
      this.pushTriggerUndo();
      if (this.triggerAllModeKeys.has('muted')) {
        this.engine.updateAllSlices({ muted });
      } else {
        this.engine.updateSlice(slice.id, { muted });
      }
    });
    this.bindAllClipsToggle(muteBtn, 'triggers', 'muted', 'Mute');

    const monoBtn = document.createElement('button');
    monoBtn.type = 'button';
    monoBtn.className = 'video-mini-btn video-mono-btn';
    monoBtn.textContent = 'Mono';
    monoBtn.setAttribute('aria-pressed', 'false');
    monoBtn.title = 'Force audio to mono (sum L+R channels to center) · Right-click for All Clips mode';
    monoBtn.addEventListener('click', () => {
      const current = this.engine.getSnapshot().slices.find((s) => s.id === slice.id);
      if (!current) return;
      const forceMono = !current.forceMono;
      this.pushTriggerUndo();
      if (this.triggerAllModeKeys.has('forceMono')) {
        this.engine.updateAllSlices({ forceMono });
      } else {
        this.engine.updateSlice(slice.id, { forceMono });
      }
    });
    this.bindAllClipsToggle(monoBtn, 'triggers', 'forceMono', 'Mono');

    const audioBtns = document.createElement('div');
    audioBtns.className = 'video-audio-btns';
    audioBtns.append(muteBtn, monoBtn);
    mixRow.append(volField, opacityField, audioBtns);

    const styleRow = document.createElement('div');
    styleRow.className = 'video-row tri';

    const blendField = document.createElement('label');
    blendField.className = 'video-field';
    blendField.title = 'Overlay blend mode · Right-click for All Clips mode';
    blendField.innerHTML = `<span class="video-field-label">Blend</span>`;
    const blendSelect = document.createElement('select');
    blendSelect.className = 'video-select';
    blendSelect.innerHTML = `
      <option value="normal">Normal</option>
      <option value="screen">Screen</option>
      <option value="lighten">Lighten</option>
      <option value="overlay">Overlay</option>
      <option value="difference">Difference</option>
      <option value="multiply">Multiply</option>
    `;
    blendSelect.addEventListener('change', () => {
      const blendMode = blendSelect.value as VideoBlendMode;
      this.pushTriggerUndo();
      if (this.triggerAllModeKeys.has('blendMode')) {
        this.engine.updateAllSlices({ blendMode });
      } else {
        this.engine.updateSlice(slice.id, { blendMode });
      }
    });
    this.bindAllClipsToggle(blendField, 'triggers', 'blendMode', 'Blend');
    blendField.appendChild(blendSelect);

    const fitField = document.createElement('label');
    fitField.className = 'video-field';
    fitField.title = 'Video framing · Right-click for All Clips mode';
    fitField.innerHTML = `<span class="video-field-label">Fit</span>`;
    const fitSelect = document.createElement('select');
    fitSelect.className = 'video-select';
    fitSelect.innerHTML = `
      <option value="cover">Cover</option>
      <option value="contain">Contain</option>
      <option value="fill">Fill</option>
    `;
    fitSelect.addEventListener('change', () => {
      const fitMode = fitSelect.value as VideoFitMode;
      this.pushTriggerUndo();
      if (this.triggerAllModeKeys.has('fitMode')) {
        this.engine.updateAllSlices({ fitMode });
      } else {
        this.engine.updateSlice(slice.id, { fitMode });
      }
    });
    this.bindAllClipsToggle(fitField, 'triggers', 'fitMode', 'Fit');
    fitField.appendChild(fitSelect);

    const cubeSideField = document.createElement('label');
    cubeSideField.className = 'video-field';
    cubeSideField.title = 'Cube #9 face assignment · Right-click for All Clips mode';
    cubeSideField.innerHTML = `<span class="video-field-label">Cube Side</span>`;
    const cubeSideSelect = document.createElement('select');
    cubeSideSelect.className = 'video-select';
    cubeSideSelect.innerHTML = CUBE_SIDE_OPTIONS_HTML;
    cubeSideSelect.addEventListener('change', () => {
      const cubeSide = cubeSideSelect.value as VideoCubeSide;
      this.pushTriggerUndo();
      if (this.triggerAllModeKeys.has('cubeSide')) {
        this.engine.updateAllSlices({ cubeSide });
      } else {
        this.engine.updateSlice(slice.id, { cubeSide });
      }
    });
    this.bindAllClipsToggle(cubeSideField, 'triggers', 'cubeSide', 'Cube Side');
    cubeSideField.appendChild(cubeSideSelect);
    styleRow.append(blendField, fitField, cubeSideField);

    body.append(midiRow, trimRow, playRow, mixRow, styleRow);
    card.append(top, body);

    return {
      card,
      sourceId: slice.sourceId,
      collapseBtn,
      summaryEl,
      labelInput,
      chField,
      channelSelect,
      noteSelect,
      learnBtn,
      inInput,
      outInput,
      modeField,
      modeSelect,
      syncField,
      syncSelect,
      speedField,
      speedSlider,
      speedVal,
      muteBtn,
      monoBtn,
      volField,
      volSlider,
      volVal,
      opacityField,
      opacitySlider,
      opacityVal,
      blendField,
      blendSelect,
      fitField,
      fitSelect,
      cubeSideField,
      cubeSideSelect,
    };
  }

  // ---- BG Loops #8 Tab Sync & Cards ----

  private syncLoopsFromScene(snap: VideoLoopSnapshot): void {
    this.tabLoopsBtn.textContent =
      snap.items.length > 0 ? `BG Loops #8 · ${snap.items.length}` : 'BG Loops #8';
    this.loopEmptyHintEl.classList.toggle('hidden', snap.sources.length > 0);
    this.loopClearBtn.disabled = snap.sources.length === 0;

    if (this.persistenceReady && !this.isRestoringLoops) {
      const fp = loopConfigFingerprint(snap);
      if (fp !== this.lastLoopFingerprint) {
        this.lastLoopFingerprint = fp;
        this.scheduleLoopAutosave();
      }
    }

    const activeSourceIds = new Set(snap.sources.map((s) => s.id));
    const activeLoopIds = new Set(snap.items.map((it) => it.id));

    for (const [loopId, refs] of Array.from(this.loopDom.entries())) {
      if (!activeLoopIds.has(loopId)) {
        refs.card.remove();
        this.loopDom.delete(loopId);
        this.collapsedLoopIds.delete(loopId);
      }
    }

    for (const [sourceId, refs] of Array.from(this.loopSourceDom.entries())) {
      if (!activeSourceIds.has(sourceId)) {
        this.destroyPreviewSource(refs);
        this.loopSourceDom.delete(sourceId);
        this.selectedLoopBySource.delete(sourceId);
      }
    }

    for (const source of snap.sources) {
      if (!this.loopSourceDom.has(source.id)) {
        const refs = this.createPreviewSourceCard({
          sourceId: source.id,
          name: source.name,
          url: source.url,
          addLabel: '+ Add Loop',
          addTitle: 'Add another Start/End dance loop from this video',
          removeTitle: 'Remove this loop video source and all its loops',
          onAdd: () => {
            this.pushLoopUndo();
            const created = this.loopScene.addLoop(source.id);
            if (created) {
              this.selectedLoopBySource.set(source.id, created.id);
              this.syncLoopsFromScene(this.loopScene.getSnapshot());
            }
          },
          onRemove: () => {
            this.pushLoopUndo();
            this.loopScene.removeSource(source.id);
          },
          onToggleShrinkAll: () => {
            const ids = this.loopScene
              .getSnapshot()
              .items.filter((it) => it.sourceId === source.id)
              .map((it) => it.id);
            const allCollapsed = ids.length > 0 && ids.every((id) => this.collapsedLoopIds.has(id));
            for (const id of ids) {
              if (allCollapsed) this.collapsedLoopIds.delete(id);
              else this.collapsedLoopIds.add(id);
            }
            this.syncLoopsFromScene(this.loopScene.getSnapshot());
          },
          onSetIn: (t) => {
            const selId = this.selectedLoopBySource.get(source.id);
            if (selId) {
              this.pushLoopUndo(`set-in:${selId}`);
              this.loopScene.updateLoop(selId, { startTime: t });
            }
          },
          onSetOut: (t) => {
            const selId = this.selectedLoopBySource.get(source.id);
            if (selId) {
              this.pushLoopUndo(`set-out:${selId}`);
              this.loopScene.updateLoop(selId, { endTime: t });
            }
          },
          onAutoSplit: ({ btn, controls, hintEl, mode, minGapSec, maxClips }) => {
            void (async () => {
              const latestSource = this.loopScene
                .getSnapshot()
                .sources.find((s) => s.id === source.id);
              if (!latestSource) return;
              const isSmart = mode === 'smart';
              btn.disabled = true;
              for (const ctl of controls) ctl.disabled = true;
              btn.textContent = isSmart ? 'Analyzing… 0%' : 'Scanning… 0%';
              try {
                if (isSmart) {
                  const snapBefore = this.loopScene.getSnapshot();
                  const result = await analyzeVideoForSmartVj(
                    latestSource.url,
                    latestSource.duration,
                    {
                      target: 'loops',
                      bpm: snapBefore.currentBpm,
                      maxClips,
                      onProgress: (pct) => {
                        btn.textContent = `Analyzing… ${pct}%`;
                      },
                    },
                  );
                  const snapNow = this.loopScene.getSnapshot();
                  if (!snapNow.sources.some((s) => s.id === source.id)) return;

                  if (result.clips.length === 0) {
                    hintEl.textContent = result.summary;
                    this.setLoopPresetStatus(result.summary);
                    return;
                  }

                  this.pushLoopUndo();
                  const baseName = latestSource.name.replace(/\.[^.]+$/, '');
                  const created = this.loopScene.replaceSourceLoops(
                    source.id,
                    result.clips.map((c, idx) => ({
                      startTime: c.startTime,
                      endTime: c.endTime,
                      label: `${baseName} · #${idx + 1} ${c.tag}`,
                      playStyle: c.loopStyle,
                      sweepBeats: c.loopSweepBeats,
                      holdBeats: c.loopHoldBeats,
                    })),
                  );
                  if (created.length > 0) {
                    this.selectedLoopBySource.set(source.id, created[0].id);
                    if (created.length >= 4) {
                      for (let i = 1; i < created.length; i++) {
                        this.collapsedLoopIds.add(created[i].id);
                      }
                    }
                    this.syncLoopsFromScene(this.loopScene.getSnapshot());
                  }
                  hintEl.textContent = result.summary;
                  this.setLoopPresetStatus(result.summary);
                  return;
                }

                const segments = await detectClipsByBlackGaps(
                  latestSource.url,
                  latestSource.duration,
                  {
                    minGapSec,
                    onProgress: (pct) => {
                      btn.textContent = `Scanning… ${pct}%`;
                    },
                  },
                );
                const snapNow = this.loopScene.getSnapshot();
                if (!snapNow.sources.some((s) => s.id === source.id)) return;

                if (segments.length === 0) {
                  const msg = 'No clips found (video looked all blank)';
                  hintEl.textContent = msg;
                  this.setLoopPresetStatus(msg);
                  return;
                }

                this.pushLoopUndo();

                if (segments.length === 1) {
                  const existing = snapNow.items.filter((it) => it.sourceId === source.id);
                  if (existing.length === 1) {
                    this.loopScene.updateLoop(existing[0].id, {
                      startTime: segments[0].startTime,
                      endTime: segments[0].endTime,
                    });
                    this.selectedLoopBySource.set(source.id, existing[0].id);
                  } else {
                    const created = this.loopScene.replaceSourceLoops(source.id, segments);
                    if (created[0]) this.selectedLoopBySource.set(source.id, created[0].id);
                    this.syncLoopsFromScene(this.loopScene.getSnapshot());
                  }
                  const msg = 'Found 1 clip — try Smart VJ mode or lower Gap ≥';
                  hintEl.textContent = msg;
                  this.setLoopPresetStatus(msg);
                  return;
                }

                const created = this.loopScene.replaceSourceLoops(source.id, segments);
                if (created.length > 0) {
                  this.selectedLoopBySource.set(source.id, created[0].id);
                  if (created.length >= 4) {
                    for (let i = 1; i < created.length; i++) {
                      this.collapsedLoopIds.add(created[i].id);
                    }
                  }
                  this.syncLoopsFromScene(this.loopScene.getSnapshot());
                }
                hintEl.textContent = `Created ${created.length} loops!`;
                this.setLoopPresetStatus(
                  `Auto-Split created ${created.length} loops from ${latestSource.name}.`,
                );
              } catch (err) {
                const detail = err instanceof Error ? err.message : String(err);
                hintEl.textContent = isSmart
                  ? 'Smart Split failed — check video format'
                  : 'Auto-Split failed — check video format';
                this.setLoopPresetStatus(`Split failed: ${detail}`);
              } finally {
                btn.disabled = false;
                for (const ctl of controls) ctl.disabled = false;
                btn.textContent = isSmart ? '✨ Smart Split' : '⚡ Auto-Split';
              }
            })();
          },
          getDuration: () =>
            this.loopScene.getSnapshot().sources.find((s) => s.id === source.id)?.duration ?? 0,
        });
        this.loopSourceDom.set(source.id, refs);
        this.loopSourcesContainerEl.appendChild(refs.card);
      }
    }

    for (const item of snap.items) {
      if (!this.loopDom.has(item.id)) {
        const srcRefs = this.loopSourceDom.get(item.sourceId);
        if (srcRefs) {
          const refs = this.createLoopCard(item);
          this.loopDom.set(item.id, refs);
          srcRefs.listEl.appendChild(refs.card);
          if (!this.selectedLoopBySource.has(item.sourceId)) {
            this.selectedLoopBySource.set(item.sourceId, item.id);
          }
        }
      }
    }

    // Keep DOM order inside each source list aligned with global sequence order
    const orderIndexById = new Map<string, number>();
    snap.items.forEach((it, idx) => orderIndexById.set(it.id, idx));
    for (const source of snap.sources) {
      const srcRefs = this.loopSourceDom.get(source.id);
      if (!srcRefs) continue;
      let cursor: Element | null = srcRefs.listEl.firstElementChild;
      for (const item of snap.items) {
        if (item.sourceId !== source.id) continue;
        const refs = this.loopDom.get(item.id);
        if (!refs) continue;
        if (refs.card !== cursor) {
          srcRefs.listEl.insertBefore(refs.card, cursor);
        } else {
          cursor = cursor.nextElementSibling;
        }
      }
    }

    for (const source of snap.sources) {
      const sel = this.selectedLoopBySource.get(source.id);
      if (!sel || !activeLoopIds.has(sel)) {
        const first = snap.items.find((it) => it.sourceId === source.id);
        if (first) this.selectedLoopBySource.set(source.id, first.id);
        else this.selectedLoopBySource.delete(source.id);
      }
    }

    const activeEl = document.activeElement;
    for (const item of snap.items) {
      const refs = this.loopDom.get(item.id);
      if (!refs) continue;
      const orderIdx = orderIndexById.get(item.id) ?? -1;
      const isSelected = this.selectedLoopBySource.get(item.sourceId) === item.id;
      const isPlaying = snap.activeItemId === item.id;
      const isCollapsed = this.collapsedLoopIds.has(item.id);

      refs.card.classList.toggle('selected', isSelected);
      refs.card.classList.toggle('playing', isPlaying);
      refs.card.classList.toggle('collapsed', isCollapsed);
      refs.collapseBtn.textContent = isCollapsed ? '▸' : '▾';
      refs.collapseBtn.setAttribute('aria-expanded', String(!isCollapsed));
      refs.orderBadge.textContent = `#${orderIdx + 1}`;
      refs.summaryEl.textContent = formatLoopSummary(item);
      refs.upBtn.disabled = orderIdx <= 0;
      refs.downBtn.disabled = orderIdx >= snap.items.length - 1;

      if (activeEl !== refs.labelInput) refs.labelInput.value = item.label;
      if (activeEl !== refs.inInput) refs.inInput.value = item.startTime.toFixed(2);
      if (activeEl !== refs.outInput) refs.outInput.value = item.endTime.toFixed(2);
      if (activeEl !== refs.styleSelect) refs.styleSelect.value = item.playStyle;
      if (activeEl !== refs.sweepSelect) refs.sweepSelect.value = String(item.sweepBeats);
      if (activeEl !== refs.holdSelect) refs.holdSelect.value = String(item.holdBeats);
      if (activeEl !== refs.fitSelect) refs.fitSelect.value = item.fitMode;
      if (activeEl !== refs.cubeSideSelect) refs.cubeSideSelect.value = item.cubeSide;

      refs.muteBtn.textContent = item.muted ? '🔇 Mute' : '🔊 On';
      refs.muteBtn.classList.toggle('active', !item.muted);
      refs.monoBtn.classList.toggle('active', item.forceMono);
      refs.monoBtn.setAttribute('aria-pressed', String(item.forceMono));

      refs.styleField.classList.toggle('all-clips-mode', this.loopAllModeKeys.has('playStyle'));
      refs.sweepField.classList.toggle('all-clips-mode', this.loopAllModeKeys.has('sweepBeats'));
      refs.holdField.classList.toggle('all-clips-mode', this.loopAllModeKeys.has('holdBeats'));
      refs.fitField.classList.toggle('all-clips-mode', this.loopAllModeKeys.has('fitMode'));
      refs.cubeSideField.classList.toggle('all-clips-mode', this.loopAllModeKeys.has('cubeSide'));
      refs.muteBtn.classList.toggle('all-clips-mode', this.loopAllModeKeys.has('muted'));
      refs.monoBtn.classList.toggle('all-clips-mode', this.loopAllModeKeys.has('forceMono'));
    }

    for (const source of snap.sources) {
      const refs = this.loopSourceDom.get(source.id);
      if (!refs) continue;
      const srcItems = snap.items.filter((it) => it.sourceId === source.id);
      const allCollapsed =
        srcItems.length > 0 && srcItems.every((it) => this.collapsedLoopIds.has(it.id));
      const selId = this.selectedLoopBySource.get(source.id);
      const sel = srcItems.find((it) => it.id === selId);
      this.syncSourceMeta(refs, source, srcItems.length, 'loop', 'loops', allCollapsed, sel);
    }

    if (this.openState && this.activeTab === 'loops') {
      this.updateLoopTransportReadout();
    }
  }

  private createLoopCard(item: VideoLoopItemConfig): LoopDomRefs {
    const card = document.createElement('div');
    card.className = 'video-slice-card';
    card.dataset.loopId = item.id;

    card.addEventListener('pointerdown', () => {
      if (this.selectedLoopBySource.get(item.sourceId) !== item.id) {
        this.selectedLoopBySource.set(item.sourceId, item.id);
        this.syncLoopsFromScene(this.loopScene.getSnapshot());
      }
    });

    const top = document.createElement('div');
    top.className = 'video-slice-top';

    const collapseBtn = document.createElement('button');
    collapseBtn.type = 'button';
    collapseBtn.className = 'video-collapse-btn';
    collapseBtn.textContent = '▾';
    collapseBtn.setAttribute('aria-expanded', 'true');
    collapseBtn.title = 'Shrink / expand loop';
    collapseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.collapsedLoopIds.has(item.id)) this.collapsedLoopIds.delete(item.id);
      else this.collapsedLoopIds.add(item.id);
      this.syncLoopsFromScene(this.loopScene.getSnapshot());
    });

    const led = document.createElement('span');
    led.className = 'video-slice-led';

    const orderBadge = document.createElement('span');
    orderBadge.className = 'video-loop-order-badge';
    orderBadge.textContent = '#1';

    const labelInput = document.createElement('input');
    labelInput.type = 'text';
    labelInput.className = 'video-slice-label-input';
    labelInput.value = item.label;
    labelInput.placeholder = 'Loop label';
    labelInput.addEventListener('input', () => {
      this.pushLoopUndo(`label:${item.id}`);
      this.loopScene.updateLoop(item.id, { label: labelInput.value });
    });

    const summaryEl = document.createElement('span');
    summaryEl.className = 'video-slice-summary';

    const upBtn = document.createElement('button');
    upBtn.type = 'button';
    upBtn.className = 'video-mini-btn';
    upBtn.textContent = '↑';
    upBtn.title = 'Move earlier in sequence';
    upBtn.style.padding = '3px 5px';
    upBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.pushLoopUndo();
      this.loopScene.moveLoop(item.id, -1);
    });

    const downBtn = document.createElement('button');
    downBtn.type = 'button';
    downBtn.className = 'video-mini-btn';
    downBtn.textContent = '↓';
    downBtn.title = 'Move later in sequence';
    downBtn.style.padding = '3px 5px';
    downBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.pushLoopUndo();
      this.loopScene.moveLoop(item.id, 1);
    });

    const jumpBtn = document.createElement('button');
    jumpBtn.type = 'button';
    jumpBtn.className = 'video-mini-btn';
    jumpBtn.textContent = 'Jump';
    jumpBtn.title = 'Jump immediately to this loop';
    jumpBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.selectedLoopBySource.set(item.sourceId, item.id);
      this.loopScene.jumpToLoop(item.id);
    });

    const dupBtn = document.createElement('button');
    dupBtn.type = 'button';
    dupBtn.className = 'video-mini-btn video-dup-btn';
    dupBtn.textContent = 'Dup';
    dupBtn.title = 'Duplicate this loop';
    dupBtn.style.padding = '3px 5px';
    dupBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.pushLoopUndo();
      const created = this.loopScene.duplicateLoop(item.id);
      if (created) {
        this.selectedLoopBySource.set(item.sourceId, created.id);
        this.collapsedLoopIds.delete(created.id);
        this.syncLoopsFromScene(this.loopScene.getSnapshot());
      }
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'video-mini-btn danger';
    delBtn.textContent = '×';
    delBtn.title = 'Remove this loop';
    delBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.pushLoopUndo();
      this.loopScene.removeLoop(item.id);
    });

    top.append(collapseBtn, led, orderBadge, labelInput, summaryEl, upBtn, downBtn, jumpBtn, dupBtn, delBtn);

    const body = document.createElement('div');
    body.className = 'video-slice-body';

    const trimRow = document.createElement('div');
    trimRow.className = 'video-row';

    const inField = document.createElement('label');
    inField.className = 'video-field';
    inField.innerHTML = `<span class="video-field-label">In (sec)</span>`;
    const inInput = document.createElement('input');
    inInput.type = 'number';
    inInput.className = 'video-input';
    inInput.min = '0';
    inInput.step = '0.05';
    inInput.addEventListener('change', () => {
      const val = Number(inInput.value);
      if (Number.isFinite(val)) {
        this.pushLoopUndo();
        this.loopScene.updateLoop(item.id, { startTime: val });
      }
    });
    inField.appendChild(inInput);

    const outField = document.createElement('label');
    outField.className = 'video-field';
    outField.innerHTML = `<span class="video-field-label">Out (sec)</span>`;
    const outInput = document.createElement('input');
    outInput.type = 'number';
    outInput.className = 'video-input';
    outInput.min = '0';
    outInput.step = '0.05';
    outInput.addEventListener('change', () => {
      const val = Number(outInput.value);
      if (Number.isFinite(val)) {
        this.pushLoopUndo();
        this.loopScene.updateLoop(item.id, { endTime: val });
      }
    });
    outField.appendChild(outInput);
    trimRow.append(inField, outField);

    const timingRow = document.createElement('div');
    timingRow.className = 'video-row tri';

    const styleField = document.createElement('label');
    styleField.className = 'video-field';
    styleField.title = 'Loop playback style · Right-click for All Clips mode';
    styleField.innerHTML = `<span class="video-field-label">Style</span>`;
    const styleSelect = document.createElement('select');
    styleSelect.className = 'video-select';
    styleSelect.innerHTML = `
      <option value="boomerang">Boomerang</option>
      <option value="forward">Forward Loop</option>
    `;
    styleSelect.addEventListener('change', () => {
      const playStyle = styleSelect.value as VideoLoopStyle;
      this.pushLoopUndo();
      if (this.loopAllModeKeys.has('playStyle')) {
        this.loopScene.updateAllLoops({ playStyle });
      } else {
        this.loopScene.updateLoop(item.id, { playStyle });
      }
    });
    this.bindAllClipsToggle(styleField, 'loops', 'playStyle', 'Style');
    styleField.appendChild(styleSelect);

    const sweepField = document.createElement('label');
    sweepField.className = 'video-field';
    sweepField.title = 'Beats per forward/back pass · Right-click for All Clips mode';
    sweepField.innerHTML = `<span class="video-field-label">Bounce</span>`;
    const sweepSelect = document.createElement('select');
    sweepSelect.className = 'video-select';
    sweepSelect.innerHTML = `
      <option value="0.5">½ Beat</option>
      <option value="1">1 Beat</option>
      <option value="2">2 Beats</option>
      <option value="4">4 Beats</option>
    `;
    sweepSelect.addEventListener('change', () => {
      const sweepBeats = Number(sweepSelect.value);
      this.pushLoopUndo();
      if (this.loopAllModeKeys.has('sweepBeats')) {
        this.loopScene.updateAllLoops({ sweepBeats });
      } else {
        this.loopScene.updateLoop(item.id, { sweepBeats });
      }
    });
    this.bindAllClipsToggle(sweepField, 'loops', 'sweepBeats', 'Bounce');
    sweepField.appendChild(sweepSelect);

    const holdField = document.createElement('label');
    holdField.className = 'video-field';
    holdField.title = 'Beats before advancing to the next loop · Right-click for All Clips mode';
    holdField.innerHTML = `<span class="video-field-label">Play For</span>`;
    const holdSelect = document.createElement('select');
    holdSelect.className = 'video-select';
    holdSelect.innerHTML = `
      <option value="2">2 Beats</option>
      <option value="4">4 Beats</option>
      <option value="8">8 Beats</option>
      <option value="16">16 Beats</option>
      <option value="32">32 Beats</option>
    `;
    holdSelect.addEventListener('change', () => {
      const holdBeats = Number(holdSelect.value);
      this.pushLoopUndo();
      if (this.loopAllModeKeys.has('holdBeats')) {
        this.loopScene.updateAllLoops({ holdBeats });
      } else {
        this.loopScene.updateLoop(item.id, { holdBeats });
      }
    });
    this.bindAllClipsToggle(holdField, 'loops', 'holdBeats', 'Play For');
    holdField.appendChild(holdSelect);
    timingRow.append(styleField, sweepField, holdField);

    const fitRow = document.createElement('div');
    fitRow.className = 'video-row three-col';

    const fitField = document.createElement('label');
    fitField.className = 'video-field';
    fitField.title = 'Video framing · Right-click for All Clips mode';
    fitField.innerHTML = `<span class="video-field-label">Fit</span>`;
    const fitSelect = document.createElement('select');
    fitSelect.className = 'video-select';
    fitSelect.innerHTML = `
      <option value="cover">Cover</option>
      <option value="contain">Contain</option>
      <option value="fill">Fill</option>
    `;
    fitSelect.addEventListener('change', () => {
      const fitMode = fitSelect.value as VideoLoopFitMode;
      this.pushLoopUndo();
      if (this.loopAllModeKeys.has('fitMode')) {
        this.loopScene.updateAllLoops({ fitMode });
      } else {
        this.loopScene.updateLoop(item.id, { fitMode });
      }
    });
    this.bindAllClipsToggle(fitField, 'loops', 'fitMode', 'Fit');
    fitField.appendChild(fitSelect);

    const cubeSideField = document.createElement('label');
    cubeSideField.className = 'video-field';
    cubeSideField.title = 'Cube #9 face assignment · Right-click for All Clips mode';
    cubeSideField.innerHTML = `<span class="video-field-label">Cube Side</span>`;
    const cubeSideSelect = document.createElement('select');
    cubeSideSelect.className = 'video-select';
    cubeSideSelect.innerHTML = CUBE_SIDE_OPTIONS_HTML;
    cubeSideSelect.addEventListener('change', () => {
      const cubeSide = cubeSideSelect.value as VideoCubeSide;
      this.pushLoopUndo();
      if (this.loopAllModeKeys.has('cubeSide')) {
        this.loopScene.updateAllLoops({ cubeSide });
      } else {
        this.loopScene.updateLoop(item.id, { cubeSide });
      }
    });
    this.bindAllClipsToggle(cubeSideField, 'loops', 'cubeSide', 'Cube Side');
    cubeSideField.appendChild(cubeSideSelect);

    const muteBtn = document.createElement('button');
    muteBtn.type = 'button';
    muteBtn.className = 'video-mini-btn';
    muteBtn.textContent = '🔇 Mute';
    muteBtn.title = 'Toggle loop audio on/off · Right-click for All Clips mode';
    muteBtn.addEventListener('click', () => {
      const current = this.loopScene.getSnapshot().items.find((it) => it.id === item.id);
      if (!current) return;
      const muted = !current.muted;
      this.pushLoopUndo();
      if (this.loopAllModeKeys.has('muted')) {
        this.loopScene.updateAllLoops({ muted });
      } else {
        this.loopScene.updateLoop(item.id, { muted });
      }
    });
    this.bindAllClipsToggle(muteBtn, 'loops', 'muted', 'Mute');

    const monoBtn = document.createElement('button');
    monoBtn.type = 'button';
    monoBtn.className = 'video-mini-btn video-mono-btn';
    monoBtn.textContent = 'Mono';
    monoBtn.setAttribute('aria-pressed', 'false');
    monoBtn.title = 'Force audio to mono (sum L+R channels to center) · Right-click for All Clips mode';
    monoBtn.addEventListener('click', () => {
      const current = this.loopScene.getSnapshot().items.find((it) => it.id === item.id);
      if (!current) return;
      const forceMono = !current.forceMono;
      this.pushLoopUndo();
      if (this.loopAllModeKeys.has('forceMono')) {
        this.loopScene.updateAllLoops({ forceMono });
      } else {
        this.loopScene.updateLoop(item.id, { forceMono });
      }
    });
    this.bindAllClipsToggle(monoBtn, 'loops', 'forceMono', 'Mono');

    const audioBtns = document.createElement('div');
    audioBtns.className = 'video-audio-btns';
    audioBtns.append(muteBtn, monoBtn);
    fitRow.append(fitField, cubeSideField, audioBtns);

    body.append(trimRow, timingRow, fitRow);
    card.append(top, body);

    return {
      card,
      sourceId: item.sourceId,
      collapseBtn,
      orderBadge,
      summaryEl,
      labelInput,
      upBtn,
      downBtn,
      inInput,
      outInput,
      styleField,
      styleSelect,
      sweepField,
      sweepSelect,
      holdField,
      holdSelect,
      fitField,
      fitSelect,
      cubeSideField,
      cubeSideSelect,
      muteBtn,
      monoBtn,
    };
  }
}
