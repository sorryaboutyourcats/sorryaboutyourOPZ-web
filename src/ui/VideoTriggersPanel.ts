import { OPZ_SILENT_TRACK_MAP, OPZ_TRACK_MAP } from '../midi/opzMapping';
import {
  AUTOSAVE_PRESET_ID,
  VideoPresetStore,
  type VideoPresetSummary,
} from '../video/VideoPresetStore';
import {
  formatMidiNote,
  type VideoBlendMode,
  type VideoEngineSnapshot,
  type VideoFitMode,
  type VideoPlayMode,
  type VideoSliceConfig,
  type VideoSource,
  type VideoTriggerEngine,
} from '../video/VideoTriggerEngine';

interface SourceDomRefs {
  card: HTMLElement;
  subEl: HTMLElement;
  previewVideo: HTMLVideoElement;
  playBtn: HTMLButtonElement;
  scrubber: HTMLInputElement;
  rangeHighlight: HTMLElement;
  timeReadout: HTMLElement;
  slicesList: HTMLElement;
}

interface SliceDomRefs {
  card: HTMLElement;
  sourceId: string;
  labelInput: HTMLInputElement;
  channelSelect: HTMLSelectElement;
  noteSelect: HTMLSelectElement;
  learnBtn: HTMLButtonElement;
  inInput: HTMLInputElement;
  outInput: HTMLInputElement;
  modeSelect: HTMLSelectElement;
  syncSelect: HTMLSelectElement;
  speedSlider: HTMLInputElement;
  speedVal: HTMLElement;
  muteBtn: HTMLButtonElement;
  volSlider: HTMLInputElement;
  volVal: HTMLElement;
  opacitySlider: HTMLInputElement;
  opacityVal: HTMLElement;
  blendSelect: HTMLSelectElement;
  fitSelect: HTMLSelectElement;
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

function configFingerprint(snap: VideoEngineSnapshot): string {
  return JSON.stringify({
    enabled: snap.enabled,
    sources: snap.sources.map((s) => [s.id, s.duration, s.width, s.height]),
    slices: snap.slices,
  });
}

export class VideoTriggersPanel {
  private readonly engine: VideoTriggerEngine;
  private readonly store = new VideoPresetStore();
  private readonly drawerEl: HTMLElement;
  private readonly curtainEl: HTMLElement;
  private readonly bodyEl: HTMLElement;
  private readonly emptyHintEl: HTMLElement;
  private readonly sourcesContainerEl: HTMLElement;
  private readonly bpmBadgeEl: HTMLElement;
  private readonly enableBtn: HTMLButtonElement;
  private readonly fileInputEl: HTMLInputElement;
  private readonly dropzoneEl: HTMLElement;

  private readonly presetNameInput: HTMLInputElement;
  private readonly savePresetBtn: HTMLButtonElement;
  private readonly presetSelect: HTMLSelectElement;
  private readonly loadPresetBtn: HTMLButtonElement;
  private readonly deletePresetBtn: HTMLButtonElement;
  private readonly presetStatusEl: HTMLElement;
  private readonly clearClipsBtn: HTMLButtonElement;

  private readonly sourceDom = new Map<string, SourceDomRefs>();
  private readonly sliceDom = new Map<string, SliceDomRefs>();
  private readonly selectedSliceBySource = new Map<string, string>();
  private readonly openListeners = new Set<(open: boolean) => void>();

  private presets: VideoPresetSummary[] = [];
  private openState = false;
  private dragDepth = 0;
  private persistenceReady = false;
  private isRestoring = false;
  private lastConfigFingerprint = '';
  private autosaveTimer: number | null = null;

  constructor(mountRoot: HTMLElement, engine: VideoTriggerEngine) {
    this.engine = engine;

    // Full-window drag-and-drop frosted curtain
    this.curtainEl = document.createElement('div');
    this.curtainEl.className = 'video-drop-curtain';
    this.curtainEl.innerHTML = `
      <div class="video-drop-curtain-card">
        <p class="video-drop-curtain-title">Drop Video Clips Here</p>
        <p class="video-drop-curtain-sub">.mp4 · .webm · .mov — map to OP-Z notes &amp; slices</p>
      </div>
    `;
    mountRoot.appendChild(this.curtainEl);

    // Slide-over right-hand drawer
    this.drawerEl = document.createElement('aside');
    this.drawerEl.className = 'video-drawer';
    this.drawerEl.setAttribute('aria-label', 'Video Triggers Overlay');

    const header = document.createElement('div');
    header.className = 'video-drawer-header';

    const titleGroup = document.createElement('div');
    titleGroup.className = 'video-drawer-title-group';
    titleGroup.innerHTML = `
      <h2 class="video-drawer-title">Video Triggers</h2>
      <span class="video-bpm-badge" id="video-bpm-badge">124 BPM</span>
    `;
    this.bpmBadgeEl = titleGroup.querySelector('#video-bpm-badge')!;

    const actions = document.createElement('div');
    actions.className = 'video-drawer-actions';

    this.enableBtn = document.createElement('button');
    this.enableBtn.type = 'button';
    this.enableBtn.className = 'video-mini-btn active';
    this.enableBtn.id = 'video-enable-btn';
    this.enableBtn.textContent = 'On';
    this.enableBtn.title = 'Enable or bypass all video overlays';
    this.enableBtn.addEventListener('click', () => {
      this.engine.setEnabled(!this.engine.getSnapshot().enabled);
    });

    const stopAllBtn = document.createElement('button');
    stopAllBtn.type = 'button';
    stopAllBtn.className = 'video-mini-btn';
    stopAllBtn.id = 'video-stop-all-btn';
    stopAllBtn.textContent = 'Stop';
    stopAllBtn.title = 'Stop and hide all active video clips';
    stopAllBtn.addEventListener('click', () => this.engine.stopAll());

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'video-mini-btn';
    closeBtn.id = 'video-close-btn';
    closeBtn.textContent = '×';
    closeBtn.title = 'Close Video Triggers panel [V]';
    closeBtn.addEventListener('click', () => this.close());

    actions.append(this.enableBtn, stopAllBtn, closeBtn);
    header.append(titleGroup, actions);

    this.bodyEl = document.createElement('div');
    this.bodyEl.className = 'video-drawer-body';

    const presetsBar = document.createElement('div');
    presetsBar.className = 'video-presets-bar';

    const saveRow = document.createElement('div');
    saveRow.className = 'video-presets-row';

    this.presetNameInput = document.createElement('input');
    this.presetNameInput.type = 'text';
    this.presetNameInput.id = 'video-preset-name';
    this.presetNameInput.className = 'video-input';
    this.presetNameInput.placeholder = 'Set name (e.g. Live Set 1)';
    this.presetNameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void this.handleSavePreset();
      }
    });

    this.savePresetBtn = document.createElement('button');
    this.savePresetBtn.type = 'button';
    this.savePresetBtn.id = 'video-save-btn';
    this.savePresetBtn.className = 'video-mini-btn active';
    this.savePresetBtn.textContent = 'Save';
    this.savePresetBtn.title = 'Save current clips, cue slices, and mappings in this browser';
    this.savePresetBtn.addEventListener('click', () => {
      void this.handleSavePreset();
    });
    saveRow.append(this.presetNameInput, this.savePresetBtn);

    const loadRow = document.createElement('div');
    loadRow.className = 'video-presets-row load-row';

    this.presetSelect = document.createElement('select');
    this.presetSelect.id = 'video-preset-select';
    this.presetSelect.className = 'video-select';
    this.presetSelect.innerHTML = `<option value="">Saved sets (0)</option>`;
    this.presetSelect.addEventListener('change', () => {
      const selected = this.presets.find((p) => p.id === this.presetSelect.value);
      this.loadPresetBtn.disabled = !selected;
      this.deletePresetBtn.disabled = !selected;
      if (selected) {
        this.presetNameInput.value = selected.name;
      }
    });

    this.loadPresetBtn = document.createElement('button');
    this.loadPresetBtn.type = 'button';
    this.loadPresetBtn.id = 'video-load-btn';
    this.loadPresetBtn.className = 'video-mini-btn';
    this.loadPresetBtn.textContent = 'Load';
    this.loadPresetBtn.disabled = true;
    this.loadPresetBtn.title = 'Load the selected saved set';
    this.loadPresetBtn.addEventListener('click', () => {
      void this.handleLoadPreset();
    });

    this.deletePresetBtn = document.createElement('button');
    this.deletePresetBtn.type = 'button';
    this.deletePresetBtn.id = 'video-delete-preset-btn';
    this.deletePresetBtn.className = 'video-mini-btn danger';
    this.deletePresetBtn.textContent = '×';
    this.deletePresetBtn.disabled = true;
    this.deletePresetBtn.title = 'Delete the selected saved set';
    this.deletePresetBtn.addEventListener('click', () => {
      void this.handleDeletePreset();
    });
    loadRow.append(this.presetSelect, this.loadPresetBtn, this.deletePresetBtn);

    const footerRow = document.createElement('div');
    footerRow.className = 'video-presets-footer';

    this.presetStatusEl = document.createElement('span');
    this.presetStatusEl.id = 'video-presets-status';
    this.presetStatusEl.className = 'video-presets-status';
    this.presetStatusEl.textContent = 'Auto-saves locally in browser';

    this.clearClipsBtn = document.createElement('button');
    this.clearClipsBtn.type = 'button';
    this.clearClipsBtn.id = 'video-clear-clips-btn';
    this.clearClipsBtn.className = 'video-mini-btn danger';
    this.clearClipsBtn.textContent = 'Clear Clips';
    this.clearClipsBtn.disabled = true;
    this.clearClipsBtn.title = 'Remove all loaded clips from the current session';
    this.clearClipsBtn.addEventListener('click', () => {
      this.engine.clearAll();
      this.setPresetStatus('Cleared current session');
    });

    footerRow.append(this.presetStatusEl, this.clearClipsBtn);
    presetsBar.append(saveRow, loadRow, footerRow);

    this.dropzoneEl = document.createElement('div');
    this.dropzoneEl.className = 'video-dropzone';
    this.dropzoneEl.id = 'video-dropzone';
    this.dropzoneEl.innerHTML = `
      <p class="video-dropzone-title">+ Drop or click to add video clips</p>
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
        this.engine.addFiles(this.fileInputEl.files);
        this.fileInputEl.value = '';
      }
    });

    this.dropzoneEl.addEventListener('click', () => this.fileInputEl.click());
    this.dropzoneEl.addEventListener('dragover', (e) => {
      e.preventDefault();
      this.dropzoneEl.classList.add('drag-over');
    });
    this.dropzoneEl.addEventListener('dragleave', () => {
      this.dropzoneEl.classList.remove('drag-over');
    });
    this.dropzoneEl.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.dropzoneEl.classList.remove('drag-over');
      this.dragDepth = 0;
      this.curtainEl.classList.remove('visible');
      if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
        const added = this.engine.addFiles(e.dataTransfer.files);
        if (added.length > 0) this.open();
      }
    });

    this.emptyHintEl = document.createElement('div');
    this.emptyHintEl.className = 'video-empty-hint';
    this.emptyHintEl.innerHTML = `
      <strong>Two easy video DJ workflows:</strong>
      <ul>
        <li><strong>Drop 1 long video</strong> and click <strong>+ Add Slice</strong> to mark multiple In/Out cue points on different notes.</li>
        <li><strong>Drop multiple short clips</strong> — clips default to <strong>Ch 16 · Motion</strong> (silent visual track, no OP-Z sound), or bind any key/track using <strong>Learn</strong>.</li>
      </ul>
    `;

    this.sourcesContainerEl = document.createElement('div');
    this.sourcesContainerEl.style.display = 'flex';
    this.sourcesContainerEl.style.flexDirection = 'column';
    this.sourcesContainerEl.style.gap = '10px';

    this.bodyEl.append(
      presetsBar,
      this.dropzoneEl,
      this.fileInputEl,
      this.emptyHintEl,
      this.sourcesContainerEl,
    );
    this.drawerEl.append(header, this.bodyEl);
    mountRoot.appendChild(this.drawerEl);

    this.bindWindowDragDrop();
    this.engine.onChange((snap) => this.syncFromEngine(snap));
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
      if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
        const added = this.engine.addFiles(e.dataTransfer.files);
        if (added.length > 0) this.open();
      }
    });
  }

  open(): void {
    if (this.openState) return;
    this.openState = true;
    this.drawerEl.classList.add('open');
    this.notifyOpenChange();
  }

  close(): void {
    if (!this.openState) return;
    this.openState = false;
    this.drawerEl.classList.remove('open');
    this.engine.cancelMidiLearn();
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

  async initPersistence(): Promise<void> {
    if (!this.store.isAvailable()) {
      this.setPresetStatus('Local save unavailable');
      return;
    }
    try {
      await this.refreshPresetList();
      const autosaved = await this.store.loadPreset(AUTOSAVE_PRESET_ID);
      if (autosaved && autosaved.state.sources.length > 0) {
        this.isRestoring = true;
        try {
          this.engine.restoreState(autosaved.state);
          this.lastConfigFingerprint = configFingerprint(this.engine.getSnapshot());
        } finally {
          this.isRestoring = false;
        }
        const n = autosaved.state.slices.length;
        this.setPresetStatus(`Restored last session · ${n} ${n === 1 ? 'slice' : 'slices'}`);
      } else {
        this.lastConfigFingerprint = configFingerprint(this.engine.getSnapshot());
      }
      this.persistenceReady = true;
    } catch {
      this.setPresetStatus('Local save unavailable');
    }
  }

  private setPresetStatus(msg: string): void {
    this.presetStatusEl.textContent = msg;
    this.presetStatusEl.title = msg;
  }

  private async refreshPresetList(selectId?: string): Promise<void> {
    this.presets = await this.store.listPresets();
    const targetVal = selectId ?? this.presetSelect.value;
    this.presetSelect.innerHTML = '';

    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = `Saved sets (${this.presets.length})`;
    this.presetSelect.appendChild(placeholder);

    for (const p of this.presets) {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = `${p.name} · ${p.sliceCount} ${p.sliceCount === 1 ? 'slice' : 'slices'} (${formatBytes(p.totalBytes)})`;
      this.presetSelect.appendChild(opt);
    }

    const exists = this.presets.some((p) => p.id === targetVal);
    this.presetSelect.value = exists ? targetVal : '';
    this.loadPresetBtn.disabled = !exists;
    this.deletePresetBtn.disabled = !exists;
  }

  private scheduleAutosave(): void {
    if (!this.persistenceReady || this.isRestoring) return;
    if (this.autosaveTimer !== null) {
      window.clearTimeout(this.autosaveTimer);
    }
    this.autosaveTimer = window.setTimeout(() => {
      this.autosaveTimer = null;
      const state = this.engine.exportState();
      void this.store.saveAutosave(state).catch(() => {
        this.setPresetStatus('Auto-save failed (storage full?)');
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
    const existingMatch = this.presets.find(
      (p) => p.name.toLowerCase() === name.toLowerCase(),
    );

    this.savePresetBtn.disabled = true;
    try {
      const saved = await this.store.savePreset(name, state, existingMatch?.id);
      await this.store.saveAutosave(state);
      this.lastConfigFingerprint = configFingerprint(this.engine.getSnapshot());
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
      this.isRestoring = true;
      try {
        this.engine.restoreState(loaded.state);
        this.lastConfigFingerprint = configFingerprint(this.engine.getSnapshot());
      } finally {
        this.isRestoring = false;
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

  private syncFromEngine(snap: VideoEngineSnapshot): void {
    this.bpmBadgeEl.textContent = `${snap.currentBpm} BPM`;
    this.enableBtn.textContent = snap.enabled ? 'On' : 'Bypass';
    this.enableBtn.classList.toggle('active', snap.enabled);
    this.emptyHintEl.classList.toggle('hidden', snap.sources.length > 0);
    this.clearClipsBtn.disabled = snap.sources.length === 0;

    if (this.persistenceReady && !this.isRestoring) {
      const fp = configFingerprint(snap);
      if (fp !== this.lastConfigFingerprint) {
        this.lastConfigFingerprint = fp;
        this.scheduleAutosave();
      }
    }

    const activeSourceIds = new Set(snap.sources.map((s) => s.id));
    const activeSliceIds = new Set(snap.slices.map((sl) => sl.id));
    const playingSet = new Set(snap.activeSliceIds);

    // 1. Remove deleted slices
    for (const [sliceId, refs] of Array.from(this.sliceDom.entries())) {
      if (!activeSliceIds.has(sliceId)) {
        refs.card.remove();
        this.sliceDom.delete(sliceId);
      }
    }

    // 2. Remove deleted sources
    for (const [sourceId, refs] of Array.from(this.sourceDom.entries())) {
      if (!activeSourceIds.has(sourceId)) {
        refs.previewVideo.pause();
        refs.previewVideo.removeAttribute('src');
        refs.previewVideo.load();
        refs.card.remove();
        this.sourceDom.delete(sourceId);
        this.selectedSliceBySource.delete(sourceId);
      }
    }

    // 3. Add any new sources
    for (const source of snap.sources) {
      if (!this.sourceDom.has(source.id)) {
        const refs = this.createSourceCard(source);
        this.sourceDom.set(source.id, refs);
        this.sourcesContainerEl.appendChild(refs.card);
      }
    }

    // 4. Add any new slices into their parent source's list
    for (const slice of snap.slices) {
      if (!this.sliceDom.has(slice.id)) {
        const srcRefs = this.sourceDom.get(slice.sourceId);
        if (srcRefs) {
          const refs = this.createSliceCard(slice);
          this.sliceDom.set(slice.id, refs);
          srcRefs.slicesList.appendChild(refs.card);
          if (!this.selectedSliceBySource.has(slice.sourceId)) {
            this.selectedSliceBySource.set(slice.sourceId, slice.id);
          }
        }
      }
    }

    // 5. Ensure every source points to a valid selected slice
    for (const source of snap.sources) {
      const sel = this.selectedSliceBySource.get(source.id);
      if (!sel || !activeSliceIds.has(sel)) {
        const firstSlice = snap.slices.find((sl) => sl.sourceId === source.id);
        if (firstSlice) {
          this.selectedSliceBySource.set(source.id, firstSlice.id);
        } else {
          this.selectedSliceBySource.delete(source.id);
        }
      }
    }

    // 6. Lightweight state sync (never rebuilds preview <video> or disrupts focused inputs)
    const activeEl = document.activeElement;
    for (const slice of snap.slices) {
      const refs = this.sliceDom.get(slice.id);
      if (!refs) continue;
      const isSelected = this.selectedSliceBySource.get(slice.sourceId) === slice.id;
      const isPlaying = playingSet.has(slice.id);
      const isLearning = snap.midiLearnSliceId === slice.id;

      refs.card.classList.toggle('selected', isSelected);
      refs.card.classList.toggle('playing', isPlaying);
      refs.learnBtn.classList.toggle('learning', isLearning);
      refs.learnBtn.textContent = isLearning ? 'Hit Key/Pad…' : 'Learn';

      if (activeEl !== refs.labelInput) {
        refs.labelInput.value = slice.label;
      }
      if (activeEl !== refs.channelSelect) {
        refs.channelSelect.value = String(slice.channel);
      }
      if (activeEl !== refs.noteSelect) {
        refs.noteSelect.value = slice.note === null ? '' : String(slice.note);
      }
      if (activeEl !== refs.inInput) {
        refs.inInput.value = slice.startTime.toFixed(2);
      }
      if (activeEl !== refs.outInput) {
        refs.outInput.value = slice.endTime.toFixed(2);
      }
      if (activeEl !== refs.modeSelect) {
        refs.modeSelect.value = slice.playMode;
      }
      if (activeEl !== refs.syncSelect) {
        refs.syncSelect.value = String(slice.syncBeats);
      }
      if (activeEl !== refs.speedSlider) {
        refs.speedSlider.value = String(slice.speed);
      }
      refs.speedSlider.disabled = slice.syncBeats > 0;
      refs.speedVal.textContent = slice.syncBeats > 0 ? 'SYNC' : `${slice.speed.toFixed(2)}×`;

      refs.muteBtn.textContent = slice.muted ? '🔇 Mute' : '🔊 On';
      refs.muteBtn.classList.toggle('active', !slice.muted);

      if (activeEl !== refs.volSlider) {
        refs.volSlider.value = String(Math.round(slice.volume * 100));
      }
      refs.volVal.textContent = `${Math.round(slice.volume * 100)}%`;

      if (activeEl !== refs.opacitySlider) {
        refs.opacitySlider.value = String(Math.round(slice.opacity * 100));
      }
      refs.opacityVal.textContent = `${Math.round(slice.opacity * 100)}%`;

      if (activeEl !== refs.blendSelect) {
        refs.blendSelect.value = slice.blendMode;
      }
      if (activeEl !== refs.fitSelect) {
        refs.fitSelect.value = slice.fitMode;
      }
    }

    for (const source of snap.sources) {
      this.syncSourcePreviewMeta(source, snap.slices);
    }
  }

  private syncSourcePreviewMeta(source: VideoSource, allSlices: VideoSliceConfig[]): void {
    const refs = this.sourceDom.get(source.id);
    if (!refs) return;

    const count = allSlices.filter((s) => s.sourceId === source.id).length;
    const dim = source.width > 0 && source.height > 0 ? ` · ${source.width}×${source.height}` : '';
    const durStr = source.duration > 0 ? formatSeconds(source.duration) : 'Loading…';
    refs.subEl.textContent = `${durStr}${dim} · ${count} ${count === 1 ? 'slice' : 'slices'}`;

    const dur = source.duration > 0 ? source.duration : Math.max(1, refs.previewVideo.duration || 0);
    if (Number.isFinite(dur) && dur > 0) {
      refs.scrubber.max = dur.toFixed(3);
    }
    const cur = Number.isFinite(refs.previewVideo.currentTime) ? refs.previewVideo.currentTime : 0;
    refs.timeReadout.textContent = `${formatSeconds(cur)} / ${source.duration > 0 ? formatSeconds(source.duration) : '…'}`;

    const selectedId = this.selectedSliceBySource.get(source.id);
    const selSlice = allSlices.find((s) => s.id === selectedId);
    if (selSlice && source.duration > 0) {
      const startPct = Math.max(0, Math.min(100, (selSlice.startTime / source.duration) * 100));
      const endTime = selSlice.endTime > selSlice.startTime ? selSlice.endTime : source.duration;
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

  private createSourceCard(source: VideoSource): SourceDomRefs {
    const card = document.createElement('section');
    card.className = 'video-source-card';
    card.dataset.sourceId = source.id;

    const header = document.createElement('div');
    header.className = 'video-source-header';

    const meta = document.createElement('div');
    meta.className = 'video-source-meta';
    const nameEl = document.createElement('div');
    nameEl.className = 'video-source-name';
    nameEl.textContent = source.name;
    nameEl.title = source.name;
    const subEl = document.createElement('div');
    subEl.className = 'video-source-sub';
    subEl.textContent = 'Loading…';
    meta.append(nameEl, subEl);

    const actions = document.createElement('div');
    actions.className = 'video-source-actions';

    const addSliceBtn = document.createElement('button');
    addSliceBtn.type = 'button';
    addSliceBtn.className = 'video-mini-btn';
    addSliceBtn.textContent = '+ Add Slice';
    addSliceBtn.title = 'Add another Start/End cue slice from this same video';
    addSliceBtn.addEventListener('click', () => {
      const created = this.engine.addSlice(source.id);
      if (created) {
        this.selectedSliceBySource.set(source.id, created.id);
        this.syncFromEngine(this.engine.getSnapshot());
      }
    });

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'video-mini-btn danger';
    removeBtn.textContent = '×';
    removeBtn.title = 'Remove this video source and all its slices';
    removeBtn.addEventListener('click', () => this.engine.removeSource(source.id));

    actions.append(addSliceBtn, removeBtn);
    header.append(meta, actions);

    // Interactive Cue Preview & In/Out scrubber
    const previewWrap = document.createElement('div');
    previewWrap.className = 'video-preview-wrap';

    const previewVideo = document.createElement('video');
    previewVideo.className = 'video-preview-el';
    previewVideo.src = source.url;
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
    setInBtn.title = 'Set selected slice Start time to preview playhead';
    setInBtn.addEventListener('click', () => {
      const selId = this.selectedSliceBySource.get(source.id);
      if (!selId) return;
      this.engine.updateSlice(selId, { startTime: Number(previewVideo.currentTime.toFixed(2)) });
    });

    const setOutBtn = document.createElement('button');
    setOutBtn.type = 'button';
    setOutBtn.className = 'video-mini-btn';
    setOutBtn.textContent = 'Set Out';
    setOutBtn.title = 'Set selected slice End time to preview playhead';
    setOutBtn.addEventListener('click', () => {
      const selId = this.selectedSliceBySource.get(source.id);
      if (!selId) return;
      this.engine.updateSlice(selId, { endTime: Number(previewVideo.currentTime.toFixed(2)) });
    });

    inOutBtns.append(setInBtn, setOutBtn);
    previewControls.append(leftBtns, inOutBtns);
    previewWrap.append(previewVideo, scrubberTrack, previewControls);

    scrubber.addEventListener('input', () => {
      const t = Number(scrubber.value);
      if (Number.isFinite(t)) {
        try {
          previewVideo.currentTime = t;
        } catch {
          // Ignore seek before metadata ready
        }
        const snap = this.engine.getSnapshot();
        const latestSource = snap.sources.find((s) => s.id === source.id);
        if (latestSource) {
          timeReadout.textContent = `${formatSeconds(t)} / ${latestSource.duration > 0 ? formatSeconds(latestSource.duration) : '…'}`;
        }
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
      const snap = this.engine.getSnapshot();
      const latestSource = snap.sources.find((s) => s.id === source.id);
      if (latestSource) {
        timeReadout.textContent = `${formatSeconds(previewVideo.currentTime)} / ${latestSource.duration > 0 ? formatSeconds(latestSource.duration) : '…'}`;
      }
    });
    previewVideo.addEventListener('loadedmetadata', () => {
      const finishPreviewMeta = (): void => {
        const snap = this.engine.getSnapshot();
        const latestSource = snap.sources.find((s) => s.id === source.id);
        if (latestSource) {
          this.syncSourcePreviewMeta(latestSource, snap.slices);
        }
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
          finishPreviewMeta();
        };
        previewVideo.addEventListener('timeupdate', onProbeDone);
        try {
          previewVideo.currentTime = 1e10;
        } catch {
          previewVideo.removeEventListener('timeupdate', onProbeDone);
          previewProbing = false;
          finishPreviewMeta();
        }
        return;
      }
      finishPreviewMeta();
    });

    const slicesList = document.createElement('div');
    slicesList.className = 'video-slices-list';

    card.append(header, previewWrap, slicesList);

    return {
      card,
      subEl,
      previewVideo,
      playBtn,
      scrubber,
      rangeHighlight,
      timeReadout,
      slicesList,
    };
  }

  private createSliceCard(slice: VideoSliceConfig): SliceDomRefs {
    const card = document.createElement('div');
    card.className = 'video-slice-card';
    card.dataset.sliceId = slice.id;

    card.addEventListener('pointerdown', () => {
      if (this.selectedSliceBySource.get(slice.sourceId) !== slice.id) {
        this.selectedSliceBySource.set(slice.sourceId, slice.id);
        this.syncFromEngine(this.engine.getSnapshot());
      }
    });

    // Header row: LED, label, Test, Delete
    const top = document.createElement('div');
    top.className = 'video-slice-top';

    const led = document.createElement('span');
    led.className = 'video-slice-led';

    const labelInput = document.createElement('input');
    labelInput.type = 'text';
    labelInput.className = 'video-slice-label-input';
    labelInput.value = slice.label;
    labelInput.placeholder = 'Cue label';
    labelInput.addEventListener('input', () => {
      this.engine.updateSlice(slice.id, { label: labelInput.value });
    });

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

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'video-mini-btn danger';
    delBtn.textContent = '×';
    delBtn.title = 'Remove this slice';
    delBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.engine.removeSlice(slice.id);
    });

    top.append(led, labelInput, testBtn, delBtn);

    // Row 1: Channel, Note, MIDI Learn
    const midiRow = document.createElement('div');
    midiRow.className = 'video-row three-col';

    const chField = document.createElement('label');
    chField.className = 'video-field';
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
      this.engine.updateSlice(slice.id, { channel: Number(channelSelect.value) });
    });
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
      this.engine.updateSlice(slice.id, {
        note: noteSelect.value === '' ? null : Number(noteSelect.value),
      });
    });
    noteField.appendChild(noteSelect);

    const learnBtn = document.createElement('button');
    learnBtn.type = 'button';
    learnBtn.className = 'video-mini-btn video-learn-btn';
    learnBtn.textContent = 'Learn';
    learnBtn.title = 'Click, then hit any OP-Z key on Motion (Ch 16), Lights (Ch 15), Module (Ch 14), or Tracks 1–8';
    learnBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.engine.startMidiLearn(slice.id);
    });

    midiRow.append(chField, noteField, learnBtn);

    // Row 2: In / Out trim (seconds)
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
        this.engine.updateSlice(slice.id, { endTime: val });
      }
    });
    outField.appendChild(outInput);

    trimRow.append(inField, outField);

    // Row 3: Play mode, Beat sync, Speed
    const playRow = document.createElement('div');
    playRow.className = 'video-row tri';

    const modeField = document.createElement('label');
    modeField.className = 'video-field';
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
      this.engine.updateSlice(slice.id, { playMode: modeSelect.value as VideoPlayMode });
    });
    modeField.appendChild(modeSelect);

    const syncField = document.createElement('label');
    syncField.className = 'video-field';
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
      this.engine.updateSlice(slice.id, { syncBeats: Number(syncSelect.value) });
    });
    syncField.appendChild(syncSelect);

    const speedField = document.createElement('label');
    speedField.className = 'video-field';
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
      this.engine.updateSlice(slice.id, { speed: Number(speedSlider.value) });
    });
    speedField.append(speedLabel, speedSlider);

    playRow.append(modeField, syncField, speedField);

    // Row 4: Audio toggle, Volume, Opacity
    const mixRow = document.createElement('div');
    mixRow.className = 'video-row three-col';

    const volField = document.createElement('label');
    volField.className = 'video-field';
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
      this.engine.updateSlice(slice.id, { volume: Number(volSlider.value) / 100 });
    });
    volField.append(volLabel, volSlider);

    const opacityField = document.createElement('label');
    opacityField.className = 'video-field';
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
      this.engine.updateSlice(slice.id, { opacity: Number(opacitySlider.value) / 100 });
    });
    opacityField.append(opacityLabel, opacitySlider);

    const muteBtn = document.createElement('button');
    muteBtn.type = 'button';
    muteBtn.className = 'video-mini-btn active';
    muteBtn.textContent = '🔊 On';
    muteBtn.title = 'Toggle clip audio on/off';
    muteBtn.addEventListener('click', () => {
      const current = this.engine.getSnapshot().slices.find((s) => s.id === slice.id);
      if (current) {
        this.engine.updateSlice(slice.id, { muted: !current.muted });
      }
    });

    mixRow.append(volField, opacityField, muteBtn);

    // Row 5: Blend Mode & Fit Mode
    const styleRow = document.createElement('div');
    styleRow.className = 'video-row';

    const blendField = document.createElement('label');
    blendField.className = 'video-field';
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
      this.engine.updateSlice(slice.id, { blendMode: blendSelect.value as VideoBlendMode });
    });
    blendField.appendChild(blendSelect);

    const fitField = document.createElement('label');
    fitField.className = 'video-field';
    fitField.innerHTML = `<span class="video-field-label">Fit</span>`;
    const fitSelect = document.createElement('select');
    fitSelect.className = 'video-select';
    fitSelect.innerHTML = `
      <option value="cover">Cover</option>
      <option value="contain">Contain</option>
      <option value="fill">Fill</option>
    `;
    fitSelect.addEventListener('change', () => {
      this.engine.updateSlice(slice.id, { fitMode: fitSelect.value as VideoFitMode });
    });
    fitField.appendChild(fitSelect);

    styleRow.append(blendField, fitField);

    card.append(top, midiRow, trimRow, playRow, mixRow, styleRow);

    return {
      card,
      sourceId: slice.sourceId,
      labelInput,
      channelSelect,
      noteSelect,
      learnBtn,
      inInput,
      outInput,
      modeSelect,
      syncSelect,
      speedSlider,
      speedVal,
      muteBtn,
      volSlider,
      volVal,
      opacitySlider,
      opacityVal,
      blendSelect,
      fitSelect,
    };
  }
}
