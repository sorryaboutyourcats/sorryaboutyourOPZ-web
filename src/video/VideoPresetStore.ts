import type { PersistedLoopState, VideoLoopItemConfig } from '../scenes/VideoLoopScene';
import type {
  PersistedVideoState,
  VideoSliceConfig,
  VideoSourcePersistenceMeta,
} from './VideoTriggerEngine';

export const AUTOSAVE_PRESET_ID = '__autosave__';
export const AUTOSAVE_LOOPS_ID = '__autosave_loops__';

const DB_NAME = 'opz-video-triggers-db';
const DB_VERSION = 1;
const STORE_BLOBS = 'blobs';
const STORE_PRESETS = 'presets';

interface BlobRecord {
  key: string;
  blob: Blob;
  size: number;
  mimeType: string;
}

interface PresetRecord {
  id: string;
  kind?: 'triggers' | 'loops';
  name: string;
  updatedAt: number;
  enabled: boolean;
  sources: VideoSourcePersistenceMeta[];
  slices: VideoSliceConfig[];
  loopItems?: VideoLoopItemConfig[];
  totalBytes: number;
}

export interface VideoPresetSummary {
  id: string;
  name: string;
  updatedAt: number;
  sourceCount: number;
  sliceCount: number;
  totalBytes: number;
}

function toSummary(rec: PresetRecord): VideoPresetSummary {
  return {
    id: rec.id,
    name: rec.name,
    updatedAt: rec.updatedAt,
    sourceCount: rec.sources.length,
    sliceCount: rec.kind === 'loops' ? (rec.loopItems?.length ?? 0) : rec.slices.length,
    totalBytes: rec.totalBytes,
  };
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

export class VideoPresetStore {
  private dbPromise: Promise<IDBDatabase> | null = null;

  isAvailable(): boolean {
    return typeof indexedDB !== 'undefined' && indexedDB !== null;
  }

  private openDb(): Promise<IDBDatabase> {
    if (!this.isAvailable()) {
      return Promise.reject(new Error('IndexedDB is unavailable in this browser context'));
    }
    if (this.dbPromise) {
      return this.dbPromise;
    }
    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      let req: IDBOpenDBRequest;
      try {
        req = indexedDB.open(DB_NAME, DB_VERSION);
      } catch (err) {
        this.dbPromise = null;
        reject(err instanceof Error ? err : new Error('Failed to open IndexedDB'));
        return;
      }

      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_BLOBS)) {
          db.createObjectStore(STORE_BLOBS, { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains(STORE_PRESETS)) {
          db.createObjectStore(STORE_PRESETS, { keyPath: 'id' });
        }
      };

      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          this.dbPromise = null;
        };
        resolve(db);
      };

      req.onerror = () => {
        this.dbPromise = null;
        reject(req.error ?? new Error('Failed to open IndexedDB'));
      };

      req.onblocked = () => {
        this.dbPromise = null;
        reject(new Error('IndexedDB open blocked by another tab'));
      };
    });
    return this.dbPromise;
  }

  async listPresets(): Promise<VideoPresetSummary[]> {
    const db = await this.openDb();
    const tx = db.transaction(STORE_PRESETS, 'readonly');
    const store = tx.objectStore(STORE_PRESETS);
    const all = (await reqToPromise(store.getAll())) as PresetRecord[];
    await txDone(tx);
    return all
      .filter((r) => r.id !== AUTOSAVE_PRESET_ID && r.id !== AUTOSAVE_LOOPS_ID && r.kind !== 'loops')
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map(toSummary);
  }

  async listLoopPresets(): Promise<VideoPresetSummary[]> {
    const db = await this.openDb();
    const tx = db.transaction(STORE_PRESETS, 'readonly');
    const store = tx.objectStore(STORE_PRESETS);
    const all = (await reqToPromise(store.getAll())) as PresetRecord[];
    await txDone(tx);
    return all
      .filter((r) => r.id !== AUTOSAVE_LOOPS_ID && r.id !== AUTOSAVE_PRESET_ID && r.kind === 'loops')
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map(toSummary);
  }

  private async writeRecordWithBlobs(
    record: PresetRecord,
    sources: Array<{ meta: VideoSourcePersistenceMeta; blob: Blob }>,
  ): Promise<PresetRecord> {
    const db = await this.openDb();

    const uniqueBlobs = new Map<string, Blob>();
    for (const s of sources) {
      if (!uniqueBlobs.has(s.meta.blobKey)) {
        uniqueBlobs.set(s.meta.blobKey, s.blob);
      }
    }

    let totalBytes = 0;
    for (const blob of uniqueBlobs.values()) {
      totalBytes += blob.size;
    }
    record.totalBytes = totalBytes;

    const tx = db.transaction([STORE_BLOBS, STORE_PRESETS], 'readwrite');
    const blobStore = tx.objectStore(STORE_BLOBS);
    const presetStore = tx.objectStore(STORE_PRESETS);
    const done = txDone(tx);

    // Deduplicate blob writes using synchronous IDB request callbacks inside this tx.
    const existingKeys = new Set<IDBValidKey>();
    await new Promise<void>((resolve, reject) => {
      const keysReq = blobStore.getAllKeys();
      keysReq.onsuccess = () => {
        for (const k of keysReq.result) {
          existingKeys.add(k);
        }
        for (const [key, blob] of uniqueBlobs.entries()) {
          if (!existingKeys.has(key)) {
            const entry: BlobRecord = {
              key,
              blob,
              size: blob.size,
              mimeType: blob.type || 'video/mp4',
            };
            blobStore.put(entry);
          }
        }
        presetStore.put(record);
        resolve();
      };
      keysReq.onerror = () => reject(keysReq.error ?? new Error('Failed to read blob keys'));
    });

    await done;
    return record;
  }

  private async writePresetRecord(
    id: string,
    name: string,
    state: PersistedVideoState,
  ): Promise<PresetRecord> {
    const record: PresetRecord = {
      id,
      kind: 'triggers',
      name,
      updatedAt: Date.now(),
      enabled: state.enabled,
      sources: state.sources.map((s) => ({ ...s.meta })),
      slices: state.slices.map((sl) => ({ ...sl })),
      totalBytes: 0,
    };
    return this.writeRecordWithBlobs(record, state.sources);
  }

  private async writeLoopPresetRecord(
    id: string,
    name: string,
    state: PersistedLoopState,
  ): Promise<PresetRecord> {
    const record: PresetRecord = {
      id,
      kind: 'loops',
      name,
      updatedAt: Date.now(),
      enabled: true,
      sources: state.sources.map((s) => ({ ...s.meta })),
      slices: [],
      loopItems: state.items.map((it) => ({ ...it })),
      totalBytes: 0,
    };
    return this.writeRecordWithBlobs(record, state.sources);
  }

  async savePreset(
    name: string,
    state: PersistedVideoState,
    existingId?: string,
  ): Promise<VideoPresetSummary> {
    const trimmed = name.trim() || 'Untitled Set';
    const id =
      existingId && existingId !== AUTOSAVE_PRESET_ID && existingId !== AUTOSAVE_LOOPS_ID
        ? existingId
        : `preset-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const record = await this.writePresetRecord(id, trimmed, state);
    await this.collectGarbageBlobs();
    return toSummary(record);
  }

  async saveAutosave(state: PersistedVideoState): Promise<void> {
    if (state.sources.length === 0) {
      await this.deletePreset(AUTOSAVE_PRESET_ID);
      return;
    }
    await this.writePresetRecord(AUTOSAVE_PRESET_ID, 'Last Session', state);
    await this.collectGarbageBlobs();
  }

  async saveLoopPreset(
    name: string,
    state: PersistedLoopState,
    existingId?: string,
  ): Promise<VideoPresetSummary> {
    const trimmed = name.trim() || 'Untitled Loops';
    const id =
      existingId && existingId !== AUTOSAVE_LOOPS_ID && existingId !== AUTOSAVE_PRESET_ID
        ? existingId
        : `loop-preset-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const record = await this.writeLoopPresetRecord(id, trimmed, state);
    await this.collectGarbageBlobs();
    return toSummary(record);
  }

  async saveLoopAutosave(state: PersistedLoopState): Promise<void> {
    if (state.sources.length === 0) {
      await this.deletePreset(AUTOSAVE_LOOPS_ID);
      return;
    }
    await this.writeLoopPresetRecord(AUTOSAVE_LOOPS_ID, 'Last Loop Session', state);
    await this.collectGarbageBlobs();
  }

  private async readBlobsForRecord(record: PresetRecord): Promise<{
    sources: Array<{ meta: VideoSourcePersistenceMeta; blob: Blob }>;
    validSourceIds: Set<string>;
  }> {
    const db = await this.openDb();
    const tx = db.transaction(STORE_BLOBS, 'readonly');
    const blobStore = tx.objectStore(STORE_BLOBS);
    const blobMap = new Map<string, Blob>();
    const uniqueKeys = Array.from(new Set(record.sources.map((s) => s.blobKey)));
    await Promise.all(
      uniqueKeys.map(async (key) => {
        const entry = (await reqToPromise(blobStore.get(key))) as BlobRecord | undefined;
        if (entry?.blob) {
          blobMap.set(key, entry.blob);
        }
      }),
    );
    await txDone(tx);

    const sources: Array<{ meta: VideoSourcePersistenceMeta; blob: Blob }> = [];
    const validSourceIds = new Set<string>();
    for (const meta of record.sources) {
      const blob = blobMap.get(meta.blobKey);
      if (!blob) continue;
      sources.push({ meta: { ...meta }, blob });
      validSourceIds.add(meta.id);
    }
    return { sources, validSourceIds };
  }

  async loadPreset(id: string): Promise<{ name: string; state: PersistedVideoState } | null> {
    const db = await this.openDb();
    const tx = db.transaction(STORE_PRESETS, 'readonly');
    const record = (await reqToPromise(tx.objectStore(STORE_PRESETS).get(id))) as PresetRecord | undefined;
    await txDone(tx);
    if (!record || record.kind === 'loops') {
      return null;
    }

    const { sources, validSourceIds } = await this.readBlobsForRecord(record);
    if (sources.length === 0) {
      return null;
    }

    const slices = record.slices
      .filter((sl) => validSourceIds.has(sl.sourceId))
      .map((sl) => ({ ...sl }));

    return {
      name: record.name,
      state: {
        enabled: record.enabled,
        sources,
        slices,
      },
    };
  }

  async loadLoopPreset(id: string): Promise<{ name: string; state: PersistedLoopState } | null> {
    const db = await this.openDb();
    const tx = db.transaction(STORE_PRESETS, 'readonly');
    const record = (await reqToPromise(tx.objectStore(STORE_PRESETS).get(id))) as PresetRecord | undefined;
    await txDone(tx);
    if (!record || record.kind !== 'loops') {
      return null;
    }

    const { sources, validSourceIds } = await this.readBlobsForRecord(record);
    if (sources.length === 0) {
      return null;
    }

    const items = (record.loopItems ?? [])
      .filter((it) => validSourceIds.has(it.sourceId))
      .map((it) => ({ ...it }));

    return {
      name: record.name,
      state: {
        sources,
        items,
      },
    };
  }

  async deletePreset(id: string): Promise<void> {
    const db = await this.openDb();
    const tx = db.transaction(STORE_PRESETS, 'readwrite');
    tx.objectStore(STORE_PRESETS).delete(id);
    await txDone(tx);
    await this.collectGarbageBlobs();
  }

  private async collectGarbageBlobs(): Promise<void> {
    const db = await this.openDb();
    const tx = db.transaction([STORE_PRESETS, STORE_BLOBS], 'readwrite');
    const presetStore = tx.objectStore(STORE_PRESETS);
    const blobStore = tx.objectStore(STORE_BLOBS);
    const done = txDone(tx);

    const referenced = new Set<string>();
    await new Promise<void>((resolve, reject) => {
      const presetsReq = presetStore.getAll();
      presetsReq.onsuccess = () => {
        const presets = presetsReq.result as PresetRecord[];
        for (const p of presets) {
          for (const src of p.sources) {
            referenced.add(src.blobKey);
          }
        }
        const keysReq = blobStore.getAllKeys();
        keysReq.onsuccess = () => {
          for (const key of keysReq.result) {
            if (typeof key === 'string' && !referenced.has(key)) {
              blobStore.delete(key);
            }
          }
          resolve();
        };
        keysReq.onerror = () => reject(keysReq.error ?? new Error('Failed to list blob keys'));
      };
      presetsReq.onerror = () => reject(presetsReq.error ?? new Error('Failed to list presets'));
    });

    await done;
  }
}
