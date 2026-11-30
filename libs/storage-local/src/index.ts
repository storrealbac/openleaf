import type { ProjectMeta, ProjectStorePort, StoredProject } from '@core/application';

/**
 * Database layout (version 1):
 * - `projects`: ProjectMeta records, key path `id`. `list()` reads only this store.
 * - `contents`: `{ state, aux, prefetch, remote }` per project, out-of-line key = project id.
 *   `remote` (M2) is the Drive link, or null. A record saved before M2 has no
 *   `remote` key and loads as null: no schema change, no migration step.
 * - `blobs`: one record per binary file content, key `[projectId, sha256Hex]`, value the bytes.
 *   Scoped per project, so removing a project is one key-range delete, and a
 *   content-addressed blob a project already has is never written again.
 * Every save and remove is a single transaction over all three stores; a save is
 * followed by a second, blobs-only transaction that only repairs (see below).
 */
export const DEFAULT_DB_NAME = 'latex-projects';
const DB_VERSION = 1;
const PROJECTS = 'projects';
const CONTENTS = 'contents';
const BLOBS = 'blobs';

type RemoteLink = StoredProject['remote'];

interface ContentsRecord {
  state: Uint8Array;
  aux: [string, Uint8Array][];
  prefetch: string[];
  /** Absent in records saved before M2. */
  remote?: RemoteLink;
}

/** The stored link, or null when there is none or it is not well formed. */
function readRemote(value: unknown): RemoteLink {
  if (typeof value !== 'object' || value === null) return null;
  const { remoteId, revision, syncedAt, syncedFingerprint } = value as Record<string, unknown>;
  if (typeof remoteId !== 'string' || typeof revision !== 'string' || typeof syncedAt !== 'number' || typeof syncedFingerprint !== 'string') {
    return null;
  }
  return { remoteId, revision, syncedAt, syncedFingerprint };
}

/**
 * The browser refused a write for lack of storage space. Its `name` is
 * `QuotaExceededError`, like the DOMException it wraps (`cause`), so callers can
 * recognise it with `instanceof` or, without importing this package, by name.
 */
export class StorageQuotaError extends Error {
  override readonly name = 'QuotaExceededError';
  constructor(cause: unknown) {
    super('Not enough storage space to save the project', { cause });
  }
}

function asError(error: unknown, fallback: string): Error {
  if (error instanceof Error && error.name === 'QuotaExceededError' && !(error instanceof StorageQuotaError)) {
    return new StorageQuotaError(error);
  }
  if (error instanceof Error) return error;
  return new Error(fallback, { cause: error });
}

/**
 * The bytes a view covers, ready to store. IndexedDB structured-clones the
 * value when it is put, and cloning a view clones its whole buffer: a view on
 * part of a buffer is sliced first.
 */
function ownBytes(bytes: Uint8Array): Uint8Array {
  return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice();
}

function projectBlobs(id: string): IDBKeyRange {
  // Array keys sort after strings, so [id] <= [id, hash] <= [id, []] for every string hash.
  return IDBKeyRange.bound([id], [id, []]);
}

function hashOf(key: IDBValidKey): string {
  if (Array.isArray(key) && typeof key[1] === 'string') return key[1];
  throw new Error('unexpected key in the blobs store');
}

/** Settles when the transaction commits; rejects with its error when it aborts. */
function completion(tx: IDBTransaction, syncError: () => unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(asError(tx.error ?? syncError(), 'the storage transaction was aborted'));
  });
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(asError(req.error, 'a storage request failed'));
  });
}

/**
 * ProjectStorePort on IndexedDB. Callers must not modify a project's bytes while its save is pending.
 *
 * A save may start while the page is being hidden (pagehide), when no later task
 * is sure to run. So once the database is open, `save` issues its whole write
 * before it returns: one readwrite transaction holding only puts and deletes,
 * committed explicitly, with no request whose result it waits for. Which blobs
 * to write comes from what this store last loaded or saved for the project. A
 * second transaction then reconciles the blobs with what is really stored
 * (another tab may have changed them): it puts referenced blobs that are missing
 * and deletes unreferenced ones. If the page goes before that second step, the
 * next save does it. IndexedDB runs readwrite transactions over the same stores
 * in creation order, so overlapping saves of one project take effect in call order.
 */
export function createIndexedDbStore(dbName: string = DEFAULT_DB_NAME): ProjectStorePort {
  let connection: Promise<IDBDatabase> | null = null;
  /** The open database, for writes that must be issued before `save` returns. */
  let ready: IDBDatabase | null = null;
  /** Blob hashes this store believes are stored, per project (from its last load or save). */
  const knownBlobs = new Map<string, Set<string>>();
  /** The blobs of each project's latest save, for the reconciling step. */
  const latestBlobs = new Map<string, ReadonlyMap<string, Uint8Array>>();

  function forget(): void {
    connection = null;
    ready = null;
    knownBlobs.clear();
  }

  function open(): Promise<IDBDatabase> {
    connection ??= new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(dbName, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(PROJECTS)) db.createObjectStore(PROJECTS, { keyPath: 'id' });
        if (!db.objectStoreNames.contains(CONTENTS)) db.createObjectStore(CONTENTS);
        if (!db.objectStoreNames.contains(BLOBS)) db.createObjectStore(BLOBS);
      };
      req.onsuccess = () => {
        const db = req.result;
        // Another tab (or a test) wants to upgrade or delete the database: let it,
        // and reopen on the next call.
        db.onversionchange = () => {
          db.close();
          forget();
        };
        db.onclose = forget;
        ready = db;
        resolve(db);
      };
      req.onerror = () => {
        connection = null;
        reject(asError(req.error, `could not open the ${dbName} database`));
      };
    });
    return connection;
  }

  /** The write of one save, all issued before this returns. Settles when the transaction does. */
  function write(db: IDBDatabase, project: StoredProject): Promise<void> {
    const { id } = project.meta;
    const tx = db.transaction([PROJECTS, CONTENTS, BLOBS], 'readwrite');
    let thrown: unknown = null;
    const done = completion(tx, () => thrown);
    const known = knownBlobs.get(id) ?? new Set<string>();
    try {
      const { name, updatedAt, sizeBytes } = project.meta;
      // M3b Task 4 stores remoteId (from project.remote) in this record.
      tx.objectStore(PROJECTS).put({ id, name, updatedAt, sizeBytes } satisfies Omit<ProjectMeta, 'remoteId'>);
      const contents: ContentsRecord = {
        state: ownBytes(project.state),
        aux: [...project.aux].map(([path, bytes]) => [path, ownBytes(bytes)]),
        prefetch: [...project.prefetch],
        remote: project.remote
          ? {
              remoteId: project.remote.remoteId,
              revision: project.remote.revision,
              syncedAt: project.remote.syncedAt,
              syncedFingerprint: project.remote.syncedFingerprint,
            }
          : null,
      };
      tx.objectStore(CONTENTS).put(contents, id);
      const blobs = tx.objectStore(BLOBS);
      for (const [hash, bytes] of project.blobs) if (!known.has(hash)) blobs.put(ownBytes(bytes), [id, hash]);
      for (const hash of known) if (!project.blobs.has(hash)) blobs.delete([id, hash]);
      // Ask for the commit now, rather than when the page next returns to the event loop.
      tx.commit();
    } catch (error) {
      thrown = error;
      try {
        tx.abort();
      } catch {
        // Already finished or aborting; `done` reports the outcome.
      }
    }
    knownBlobs.set(id, new Set(project.blobs.keys()));
    latestBlobs.set(id, project.blobs);
    return done.catch((error: unknown) => {
      // What is stored is unknown now: the next save writes every blob, and its reconcile step cleans up.
      knownBlobs.delete(id);
      throw error;
    });
  }

  /** Makes the stored blobs of `id` match its latest save. */
  async function reconcile(db: IDBDatabase, id: string): Promise<void> {
    const tx = db.transaction(BLOBS, 'readwrite');
    let thrown: unknown = null;
    const done = completion(tx, () => thrown);
    const blobs = tx.objectStore(BLOBS);
    const keys = blobs.getAllKeys(projectBlobs(id));
    keys.onsuccess = () => {
      try {
        const latest = latestBlobs.get(id);
        if (!latest) return;
        const stored = new Set(keys.result.map(hashOf));
        for (const [hash, bytes] of latest) if (!stored.has(hash)) blobs.put(ownBytes(bytes), [id, hash]);
        for (const hash of stored) if (!latest.has(hash)) blobs.delete([id, hash]);
        knownBlobs.set(id, new Set(latest.keys()));
      } catch (error) {
        thrown = error;
        tx.abort();
      }
    };
    await done;
  }

  return {
    async list(): Promise<ProjectMeta[]> {
      const db = await open();
      const records = await request<ProjectMeta[]>(db.transaction(PROJECTS, 'readonly').objectStore(PROJECTS).getAll());
      return records
        .map(({ id, name, updatedAt, sizeBytes }) => ({ id, name, updatedAt, sizeBytes, remoteId: null })) // M3b Task 4: the stored remoteId
        .sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    },

    async load(id: string): Promise<StoredProject | null> {
      const db = await open();
      const tx = db.transaction([PROJECTS, CONTENTS, BLOBS], 'readonly');
      const done = completion(tx, () => null);
      const meta = request<ProjectMeta | undefined>(tx.objectStore(PROJECTS).get(id));
      const contents = request<ContentsRecord | undefined>(tx.objectStore(CONTENTS).get(id));
      const blobKeys = request(tx.objectStore(BLOBS).getAllKeys(projectBlobs(id)));
      const blobValues = request<Uint8Array[]>(tx.objectStore(BLOBS).getAll(projectBlobs(id)));
      const [m, c, keys, values] = await Promise.all([meta, contents, blobKeys, blobValues, done]);
      const blobs = new Map(keys.map((key, i) => [hashOf(key), values[i] ?? new Uint8Array(0)]));
      knownBlobs.set(id, new Set(blobs.keys()));
      if (!m || !c) return null;
      return {
        meta: { id: m.id, name: m.name, updatedAt: m.updatedAt, sizeBytes: m.sizeBytes, remoteId: null }, // M3b Task 4: the stored remoteId
        state: c.state,
        blobs,
        aux: new Map(c.aux),
        prefetch: c.prefetch,
        remote: readRemote(c.remote),
        // M3b Task 4 stores the access list with the record; until then it is not kept.
        access: null,
      };
    },

    save(project: StoredProject): Promise<void> {
      // Not async: with the database open, the write is issued before this returns.
      const written = ready ? write(ready, project) : open().then((db) => write(db, project));
      return written.then(async () => reconcile(ready ?? (await open()), project.meta.id));
    },

    async remove(id: string): Promise<void> {
      const db = await open();
      const tx = db.transaction([PROJECTS, CONTENTS, BLOBS], 'readwrite');
      const done = completion(tx, () => null);
      tx.objectStore(PROJECTS).delete(id);
      tx.objectStore(CONTENTS).delete(id);
      tx.objectStore(BLOBS).delete(projectBlobs(id));
      knownBlobs.set(id, new Set());
      latestBlobs.delete(id);
      await done;
    },
  };
}
