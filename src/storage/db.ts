/**
 * IndexedDB project storage (§13.3, §52, §55). One transaction writes the new
 * package and its metadata together and keeps the previous good version, so
 * a failed or interrupted save never destroys the only valid copy.
 */
export interface ProjectMeta {
  id: string;
  name: string;
  created: string;
  modified: string;
  /** bytes of the current saved package */
  size: number;
  rev: number;
  thumbnail: Uint8Array | null;
  formatVersion: number;
}

export interface AutosaveRecord {
  id: string;
  time: string;
  rev: number;
  bytes: Uint8Array;
}

const DB_NAME = 'formative';
const DB_VERSION = 1;

export class StorageError extends Error {
  constructor(message: string, readonly quota = false) {
    super(message);
  }
}

interface Backend {
  get<T>(store: string, key: string): Promise<T | undefined>;
  all<T>(store: string): Promise<T[]>;
  /** atomic multi-store write */
  write(ops: Array<{ store: string; key: string; value: unknown | null }>): Promise<void>;
}

function idbBackend(db: IDBDatabase): Backend {
  const req = <T>(r: IDBRequest<T>) => new Promise<T>((res, rej) => {
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return {
    get: (store, key) => req(db.transaction(store, 'readonly').objectStore(store).get(key)),
    all: (store) => req(db.transaction(store, 'readonly').objectStore(store).getAll()),
    write: (ops) =>
      new Promise<void>((res, rej) => {
        const stores = Array.from(new Set(ops.map((o) => o.store)));
        const tx = db.transaction(stores, 'readwrite');
        for (const o of ops) {
          const st = tx.objectStore(o.store);
          if (o.value === null) st.delete(o.key);
          else st.put(o.value, o.key);
        }
        tx.oncomplete = () => res();
        tx.onabort = tx.onerror = () => {
          const e = tx.error;
          rej(new StorageError(e?.message ?? 'Storage write failed', e?.name === 'QuotaExceededError'));
        };
      }),
  };
}

/** In-memory fallback (private mode / blocked storage): works, but warns that nothing persists. */
function memoryBackend(): Backend {
  const m = new Map<string, Map<string, unknown>>();
  const st = (s: string) => {
    if (!m.has(s)) m.set(s, new Map());
    return m.get(s)!;
  };
  return {
    get: async (s, k) => st(s).get(k) as never,
    all: async (s) => [...st(s).values()] as never,
    write: async (ops) => {
      for (const o of ops) {
        if (o.value === null) st(o.store).delete(o.key);
        else st(o.store).set(o.key, o.value);
      }
    },
  };
}

let backend: Promise<{ b: Backend; persistent: boolean }> | null = null;

export function openStorage(): Promise<{ b: Backend; persistent: boolean }> {
  if (backend) return backend;
  backend = new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') return resolve({ b: memoryBackend(), persistent: false });
    let done = false;
    const fallback = () => {
      if (!done) {
        done = true;
        resolve({ b: memoryBackend(), persistent: false });
      }
    };
    try {
      const r = indexedDB.open(DB_NAME, DB_VERSION);
      r.onupgradeneeded = () => {
        const db = r.result;
        for (const s of ['projects', 'files', 'autosave']) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s);
      };
      r.onsuccess = () => {
        done = true;
        resolve({ b: idbBackend(r.result), persistent: true });
      };
      r.onerror = fallback;
      r.onblocked = fallback;
      setTimeout(fallback, 4000);
    } catch {
      fallback();
    }
  });
  return backend;
}

export async function listProjects(): Promise<ProjectMeta[]> {
  const { b } = await openStorage();
  return (await b.all<ProjectMeta>('projects')).sort((a, z) => z.modified.localeCompare(a.modified));
}

export async function loadProject(id: string): Promise<Uint8Array | undefined> {
  const { b } = await openStorage();
  return b.get<Uint8Array>('files', id);
}

export async function loadPreviousVersion(id: string): Promise<Uint8Array | undefined> {
  const { b } = await openStorage();
  return b.get<Uint8Array>('files', `${id}~prev`);
}

/** Transactional save: new bytes + metadata, previous version kept as ~prev, autosave cleared. */
export async function saveProject(meta: ProjectMeta, bytes: Uint8Array, clearAutosave = true): Promise<void> {
  const { b } = await openStorage();
  const prev = await b.get<Uint8Array>('files', meta.id);
  const ops: Array<{ store: string; key: string; value: unknown | null }> = [
    { store: 'files', key: meta.id, value: bytes },
    { store: 'projects', key: meta.id, value: meta },
  ];
  if (prev) ops.push({ store: 'files', key: `${meta.id}~prev`, value: prev });
  if (clearAutosave) ops.push({ store: 'autosave', key: meta.id, value: null });
  await b.write(ops);
}

export async function writeAutosave(rec: AutosaveRecord): Promise<void> {
  const { b } = await openStorage();
  await b.write([{ store: 'autosave', key: rec.id, value: rec }]);
}

export async function readAutosave(id: string): Promise<AutosaveRecord | undefined> {
  const { b } = await openStorage();
  return b.get<AutosaveRecord>('autosave', id);
}

export async function listAutosaves(): Promise<AutosaveRecord[]> {
  const { b } = await openStorage();
  return b.all<AutosaveRecord>('autosave');
}

export async function clearAutosave(id: string): Promise<void> {
  const { b } = await openStorage();
  await b.write([{ store: 'autosave', key: id, value: null }]);
}

export async function deleteProject(id: string): Promise<void> {
  const { b } = await openStorage();
  await b.write([
    { store: 'files', key: id, value: null },
    { store: 'files', key: `${id}~prev`, value: null },
    { store: 'projects', key: id, value: null },
    { store: 'autosave', key: id, value: null },
  ]);
}

export async function renameProject(id: string, name: string): Promise<void> {
  const { b } = await openStorage();
  const meta = await b.get<ProjectMeta>('projects', id);
  if (!meta) throw new StorageError('Project not found');
  await b.write([{ store: 'projects', key: id, value: { ...meta, name } }]);
}

export async function storageEstimate(): Promise<{ usage: number; quota: number; persisted: boolean } | null> {
  if (typeof navigator === 'undefined' || !navigator.storage?.estimate) return null;
  const e = await navigator.storage.estimate();
  const persisted = navigator.storage.persisted ? await navigator.storage.persisted() : false;
  return { usage: e.usage ?? 0, quota: e.quota ?? 0, persisted };
}

export async function requestPersistence(): Promise<boolean> {
  try {
    return navigator.storage?.persist ? await navigator.storage.persist() : false;
  } catch {
    return false;
  }
}
