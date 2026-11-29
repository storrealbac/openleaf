import type { ProjectMeta, ProjectStorePort, StoredProject } from '@core/application';

/**
 * Database layout (version 1):
 * - `projects`: ProjectMeta records, key path `id`. `list()` reads only this store.
 * - `contents`: `{ state, aux, prefetch }` per project, out-of-line key = project id.
 * - `blobs`: one record per binary file content, key `[projectId, sha256Hex]`, value the bytes.
 *   Scoped per project, so removing a project is one key-range delete, and a
 *   content-addressed blob a project already has is never written again.
 * Every save and remove is a single transaction over all three stores.
 */
export const DEFAULT_DB_NAME = 'latex-projects';
const DB_VERSION = 1;
const PROJECTS = 'projects';
const CONTENTS = 'contents';
const BLOBS = 'blobs';

interface ContentsRecord {
  state: Uint8Array;
  aux: [string, Uint8Array][];
  prefetch: string[];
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

/** ProjectStorePort on IndexedDB. Callers must not modify a project's bytes while its save is pending. */
export function createIndexedDbStore(dbName: string = DEFAULT_DB_NAME): ProjectStorePort {
  let connection: Promise<IDBDatabase> | null = null;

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
          connection = null;
        };
        db.onclose = () => {
          connection = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        connection = null;
        reject(asError(req.error, `could not open the ${dbName} database`));
      };
    });
    return connection;
  }

  return {
    async list(): Promise<ProjectMeta[]> {
      const db = await open();
      const records = await request<ProjectMeta[]>(db.transaction(PROJECTS, 'readonly').objectStore(PROJECTS).getAll());
      return records
        .map(({ id, name, updatedAt, sizeBytes }) => ({ id, name, updatedAt, sizeBytes }))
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
      if (!m || !c) return null;
      return {
        meta: { id: m.id, name: m.name, updatedAt: m.updatedAt, sizeBytes: m.sizeBytes },
        state: c.state,
        blobs: new Map(keys.map((key, i) => [hashOf(key), values[i] ?? new Uint8Array(0)])),
        aux: new Map(c.aux),
        prefetch: c.prefetch,
      };
    },

    async save(project: StoredProject): Promise<void> {
      const db = await open();
      const { id } = project.meta;
      const tx = db.transaction([PROJECTS, CONTENTS, BLOBS], 'readwrite');
      let thrown: unknown = null;
      const done = completion(tx, () => thrown);
      const fail = (error: unknown) => {
        thrown = error;
        try {
          tx.abort();
        } catch {
          // Already finished or aborting; `done` reports the outcome.
        }
      };
      try {
        const { name, updatedAt, sizeBytes } = project.meta;
        tx.objectStore(PROJECTS).put({ id, name, updatedAt, sizeBytes } satisfies ProjectMeta);
        const contents: ContentsRecord = {
          state: ownBytes(project.state),
          aux: [...project.aux].map(([path, bytes]) => [path, ownBytes(bytes)]),
          prefetch: [...project.prefetch],
        };
        tx.objectStore(CONTENTS).put(contents, id);
        const blobs = tx.objectStore(BLOBS);
        const existingKeys = blobs.getAllKeys(projectBlobs(id));
        existingKeys.onsuccess = () => {
          try {
            const existing = new Set(existingKeys.result.map(hashOf));
            for (const [hash, bytes] of project.blobs) {
              if (!existing.has(hash)) blobs.put(ownBytes(bytes), [id, hash]);
            }
            for (const hash of existing) {
              if (!project.blobs.has(hash)) blobs.delete([id, hash]);
            }
          } catch (error) {
            fail(error);
          }
        };
      } catch (error) {
        fail(error);
      }
      await done;
    },

    async remove(id: string): Promise<void> {
      const db = await open();
      const tx = db.transaction([PROJECTS, CONTENTS, BLOBS], 'readwrite');
      const done = completion(tx, () => null);
      tx.objectStore(PROJECTS).delete(id);
      tx.objectStore(CONTENTS).delete(id);
      tx.objectStore(BLOBS).delete(projectBlobs(id));
      await done;
    },
  };
}
