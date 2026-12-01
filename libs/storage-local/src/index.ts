import { ownerOf, supersededAnswer, uncountedWrites, type ProjectMeta, type ProjectStorePort, type RemoteOwner, type SaveCheck, type SaveResult, type StoredProject } from '@core/application';
import { parseAccess } from '@core/domain';
import { readMarksDbName, readMarksStore } from './read-marks';

export const DEFAULT_DB_NAME = 'latex-projects';
const DB_VERSION = 2;
const PROJECTS = 'projects';
const CONTENTS = 'contents';
const BLOBS = 'blobs';

type RemoteLink = StoredProject['remote'];

interface ContentsRecord {
  state: Uint8Array;
  aux: [string, Uint8Array][];
  prefetch: string[];
  remote?: RemoteLink;
  access?: unknown;
  compile?: unknown;
  chat?: unknown;
  linkChosenAt?: unknown;
}

function readLinkChosenAt(contents: ContentsRecord): { linkChosenAt?: number } {
  const at = contents.linkChosenAt;
  return typeof at === 'number' && at > 0 ? { linkChosenAt: at } : {};
}

type CompileChoices = StoredProject['compile'];

function readCompile(value: unknown): CompileChoices {
  const record = typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  return { stopOnFirstError: record['stopOnFirstError'] === true, draft: record['draft'] === true };
}

type MetaRecord = Omit<ProjectMeta, 'remoteId' | 'owner' | 'canEdit'> & { remoteId?: unknown; owner?: unknown; canEdit?: unknown; writes?: unknown };

function writesOf(record: MetaRecord): number {
  return typeof record.writes === 'number' ? record.writes : uncountedWrites(record.updatedAt);
}

function freshWrites(known: number): number {
  return Math.max(0, Math.floor(known)) + 1 + 0.001 + Math.random() * 0.998;
}

function readRemote(value: unknown): RemoteLink {
  if (typeof value !== 'object' || value === null) return null;
  const { remoteId, revision, syncedAt, syncedFingerprint, canEdit } = value as Record<string, unknown>;
  if (typeof remoteId !== 'string' || typeof revision !== 'string' || typeof syncedAt !== 'number' || typeof syncedFingerprint !== 'string') {
    return null;
  }
  return { remoteId, revision, syncedAt, syncedFingerprint, canEdit: typeof canEdit === 'boolean' ? canEdit : true, owner: ownerOf(value as { owner?: unknown }) };
}

function linkFields(remote: RemoteLink): { remoteId: string | null; owner: RemoteOwner | null; canEdit: boolean } {
  return { remoteId: remote?.remoteId ?? null, owner: remote?.owner ? { ...remote.owner } : null, canEdit: remote?.canEdit ?? true };
}

function listedMeta(record: MetaRecord): ProjectMeta | null {
  const { id, name, updatedAt, sizeBytes } = record;
  const remoteId = typeof record.remoteId === 'string' ? record.remoteId : null;
  if (remoteId === null) return { id, name, updatedAt, sizeBytes, remoteId, owner: null, canEdit: true };
  if (typeof record.canEdit !== 'boolean') return null;
  return { id, name, updatedAt, sizeBytes, remoteId, owner: ownerOf(record), canEdit: record.canEdit };
}

function unrepairedMeta(record: MetaRecord): ProjectMeta {
  const { id, name, updatedAt, sizeBytes } = record;
  return { id, name, updatedAt, sizeBytes, remoteId: typeof record.remoteId === 'string' ? record.remoteId : null, owner: null, canEdit: true };
}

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

function ownBytes(bytes: Uint8Array): Uint8Array {
  return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice();
}

function projectBlobs(id: string): IDBKeyRange {
  return IDBKeyRange.bound([id], [id, []]);
}

function hashOf(key: IDBValidKey): string {
  if (Array.isArray(key) && typeof key[1] === 'string') return key[1];
  throw new Error('unexpected key in the blobs store');
}

function addRemoteIds(tx: IDBTransaction): void {
  const projects = tx.objectStore(PROJECTS);
  const cursor = tx.objectStore(CONTENTS).openCursor();
  cursor.onsuccess = () => {
    const c = cursor.result;
    if (!c) return;
    const id = c.key;
    const remoteId = readRemote((c.value as ContentsRecord).remote)?.remoteId ?? null;
    const meta = projects.get(id);
    meta.onsuccess = () => {
      const record = meta.result as MetaRecord | undefined;
      if (record) projects.put({ ...record, remoteId });
    };
    c.continue();
  };
}

function completion(tx: IDBTransaction, syncError: () => unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(asError(tx.error ?? syncError(), 'the storage transaction was aborted'));
  });
}

interface UrgentSave {
  id: string;
  writer: symbol | undefined;
  landed: Promise<{ replaced: number | null; writes: number }>;
}

interface Waiting {
  yield(): void;
  again(urgent: UrgentSave | null): void;
}

export function createIndexedDbStore(dbName: string = DEFAULT_DB_NAME): ProjectStorePort {
  let connection: Promise<IDBDatabase> | null = null;
  let ready: IDBDatabase | null = null;
  const knownBlobs = new Map<string, Set<string>>();
  const latestBlobs = new Map<string, ReadonlyMap<string, Uint8Array>>();
  const marks = readMarksStore(readMarksDbName(dbName));

  const waiting = new Set<Waiting>();

  function forget(): void {
    connection = null;
    ready = null;
    knownBlobs.clear();
  }

  function open(): Promise<IDBDatabase> {
    connection ??= new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(dbName, DB_VERSION);
      req.onupgradeneeded = (event) => {
        const db = req.result;
        if (!db.objectStoreNames.contains(PROJECTS)) db.createObjectStore(PROJECTS, { keyPath: 'id' });
        if (!db.objectStoreNames.contains(CONTENTS)) db.createObjectStore(CONTENTS);
        if (!db.objectStoreNames.contains(BLOBS)) db.createObjectStore(BLOBS);
        const tx = req.transaction;
        if (event.oldVersion >= 1 && event.oldVersion < 2 && tx) addRemoteIds(tx);
      };
      req.onsuccess = () => {
        const db = req.result;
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

  function afterReads<T>(
    db: IDBDatabase,
    mode: IDBTransactionMode,
    stores: readonly string[],
    issue: (tx: IDBTransaction, end: (put: () => T) => void) => void,
    options: { done?: (result: T) => void; failed?: () => void; answer?: (urgent: UrgentSave) => Promise<T> | null } = {},
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      const fail = (error: unknown) => {
        options.failed?.();
        reject(asError(error, 'the storage transaction was aborted'));
      };
      const run = () => {
        let thrown: unknown = null;
        let yielded = false;
        let result: { value: T } | null = null;
        let tx: IDBTransaction;
        try {
          tx = db.transaction(stores, mode);
        } catch (error) {
          fail(error);
          return;
        }
        const abort = (error: unknown) => {
          thrown = error;
          try {
            tx.abort();
          } catch {}
        };
        const entry: Waiting = {
          yield() {
            waiting.delete(entry);
            yielded = true;
            abort(null);
          },
          again(urgent) {
            const answer = (urgent && options.answer?.(urgent)) ?? null;
            if (!answer) run();
            else answer.then(resolve, run);
          },
        };
        waiting.add(entry);
        tx.oncomplete = () => {
          waiting.delete(entry);
          if (!result) {
            fail(new Error('a storage transaction ended before its reads were answered'));
            return;
          }
          options.done?.(result.value);
          resolve(result.value);
        };
        tx.onabort = () => {
          waiting.delete(entry);
          if (!yielded) fail(tx.error ?? thrown);
        };
        try {
          issue(tx, (put) => {
            waiting.delete(entry);
            try {
              result = { value: put() };
              tx.commit();
            } catch (error) {
              abort(error);
            }
          });
        } catch (error) {
          abort(error);
        }
      };
      run();
    });
  }

  function records(project: StoredProject, writes: number): { meta: ProjectMeta & { writes: number }; contents: ContentsRecord } {
    const { id, name, updatedAt, sizeBytes } = project.meta;
    const link = project.remote ? { ...project.remote, owner: ownerOf(project.remote) } : null;
    return {
      meta: { id, name, updatedAt, sizeBytes, ...linkFields(link), writes },
      contents: {
        state: ownBytes(project.state),
        aux: [...project.aux].map(([path, bytes]) => [path, ownBytes(bytes)]),
        prefetch: [...project.prefetch],
        remote: project.remote
          ? {
              remoteId: project.remote.remoteId,
              revision: project.remote.revision,
              syncedAt: project.remote.syncedAt,
              syncedFingerprint: project.remote.syncedFingerprint,
              canEdit: project.remote.canEdit,
              owner: link?.owner ?? null,
            }
          : null,
        access: project.access ?? null,
        compile: readCompile((project as Partial<StoredProject>).compile),
        chat: project.chat ? ownBytes(project.chat) : null,
        ...(project.linkChosenAt ? { linkChosenAt: project.linkChosenAt } : {}),
      },
    };
  }

  function storedOf(meta: MetaRecord, c: ContentsRecord | undefined): StoredProject | null {
    if (!c) return null;
    const remote = readRemote(c.remote);
    return {
      meta: { id: meta.id, name: meta.name, updatedAt: meta.updatedAt, sizeBytes: meta.sizeBytes, ...linkFields(remote) },
      state: c.state,
      blobs: new Map(),
      aux: new Map(c.aux),
      prefetch: c.prefetch,
      remote,
      access: c.access === undefined || c.access === null ? null : parseAccess(c.access),
      compile: readCompile(c.compile),
      chat: c.chat instanceof Uint8Array ? c.chat : null,
      ...readLinkChosenAt(c),
      writes: writesOf(meta),
    };
  }

  function write(db: IDBDatabase, project: StoredProject, check: SaveCheck | undefined): Promise<SaveResult> {
    const { id } = project.meta;
    const yielding = check?.urgent ? [...waiting] : [];
    for (const w of yielding) w.yield();
    let tx: IDBTransaction;
    try {
      tx = db.transaction([PROJECTS, CONTENTS, BLOBS], 'readwrite');
    } catch (error) {
      for (const w of yielding) w.again(null);
      throw error;
    }
    let thrown: unknown = null;
    const done = completion(tx, () => thrown);
    const known = knownBlobs.get(id) ?? new Set<string>();
    const writes = freshWrites(check?.writes ?? 0);
    let before: { meta: IDBRequest; contents: IDBRequest } | null = null;
    try {
      if (check?.urgent) before = { meta: tx.objectStore(PROJECTS).get(id), contents: tx.objectStore(CONTENTS).get(id) };
      const { meta, contents } = records(project, writes);
      tx.objectStore(PROJECTS).put(meta);
      tx.objectStore(CONTENTS).put(contents, id);
      const blobs = tx.objectStore(BLOBS);
      for (const [hash, bytes] of project.blobs) if (!known.has(hash)) blobs.put(ownBytes(bytes), [id, hash]);
      if (!before) for (const hash of known) if (!project.blobs.has(hash)) blobs.delete([id, hash]);
      tx.commit();
    } catch (error) {
      thrown = error;
      try {
        tx.abort();
      } catch {}
    }
    knownBlobs.set(id, new Set(project.blobs.keys()));
    latestBlobs.set(id, project.blobs);
    const read = before;
    if (yielding.length > 0) {
      const landed = done.then(() => {
        const meta = read?.meta.result as MetaRecord | undefined;
        return { replaced: meta ? writesOf(meta) : null, writes };
      });
      for (const w of yielding) w.again({ id, writer: check?.writer, landed });
      landed.catch(() => {});
    }
    return done.then(
      (): SaveResult => {
        const meta = read?.meta.result as MetaRecord | undefined;
        if (!read || (meta && writesOf(meta) === check?.writes)) return { status: 'saved', writes };
        return { status: 'saved', writes, overwritten: meta ? storedOf(meta, read.contents.result as ContentsRecord | undefined) : null };
      },
      (error: unknown) => {
        knownBlobs.delete(id);
        throw error;
      },
    );
  }

  function writeChecked(db: IDBDatabase, project: StoredProject, check: SaveCheck): Promise<SaveResult> {
    const { id } = project.meta;
    return afterReads<SaveResult>(
      db,
      'readwrite',
      [PROJECTS, CONTENTS, BLOBS],
      (tx, end) => {
        const meta = tx.objectStore(PROJECTS).get(id);
        const blobs = tx.objectStore(BLOBS);
        const keys = blobs.getAllKeys(projectBlobs(id));
        keys.onsuccess = () =>
          end(() => {
            const record = meta.result as MetaRecord | undefined;
            if (!record) return { status: 'gone' };
            const stored = writesOf(record);
            if (stored !== check.writes) return { status: 'changed', writes: stored };
            const writes = typeof record.writes === 'number' ? stored + 1 : freshWrites(0);
            const { meta: listing, contents } = records(project, writes);
            tx.objectStore(PROJECTS).put(listing);
            tx.objectStore(CONTENTS).put(contents, id);
            const present = new Set(keys.result.map(hashOf));
            for (const [hash, bytes] of project.blobs) if (!present.has(hash)) blobs.put(ownBytes(bytes), [id, hash]);
            for (const hash of present) if (!project.blobs.has(hash)) blobs.delete([id, hash]);
            return { status: 'saved', writes };
          });
      },
      {
        done: (result) => {
          if (result.status === 'saved') {
            knownBlobs.set(id, new Set(project.blobs.keys()));
            latestBlobs.set(id, project.blobs);
          } else {
            knownBlobs.delete(id);
          }
        },
        failed: () => {
          knownBlobs.delete(id);
        },
        answer: (urgent) =>
          urgent.id === id && check.writer !== undefined && urgent.writer === check.writer
            ? urgent.landed.then(({ replaced, writes }) => supersededAnswer(check.writes, replaced, writes))
            : null,
      },
    );
  }

  function repairLinks(db: IDBDatabase, ids: readonly string[]): Promise<Map<string, ProjectMeta>> {
    return afterReads(db, 'readwrite', [PROJECTS, CONTENTS], (tx, end) => {
      const projects = tx.objectStore(PROJECTS);
      const contents = tx.objectStore(CONTENTS);
      const reads = ids.map((id) => ({ id, meta: projects.get(id), content: contents.get(id) }));
      const last = reads.at(-1)?.content;
      if (!last) return;
      last.onsuccess = () =>
        end(() => {
          const out = new Map<string, ProjectMeta>();
          for (const { id, meta, content } of reads) {
            const record = meta.result as MetaRecord | undefined;
            if (!record) continue;
            const already = listedMeta(record);
            if (already) {
              out.set(id, already);
              continue;
            }
            const fields = linkFields(readRemote((content.result as ContentsRecord | undefined)?.remote));
            const { id: key, name, updatedAt, sizeBytes } = record;
            projects.put({ ...record, ...fields });
            out.set(id, { id: key, name, updatedAt, sizeBytes, ...fields });
          }
          return out;
        });
    });
  }

  function reconcile(db: IDBDatabase, id: string, writes: number, keep: boolean): Promise<void> {
    return afterReads(db, 'readwrite', [PROJECTS, BLOBS], (tx, end) => {
      const meta = tx.objectStore(PROJECTS).get(id);
      const blobs = tx.objectStore(BLOBS);
      const keys = blobs.getAllKeys(projectBlobs(id));
      keys.onsuccess = () =>
        end(() => {
          const latest = latestBlobs.get(id);
          const record = meta.result as MetaRecord | undefined;
          if (!latest || !record || writesOf(record) !== writes) return;
          const stored = new Set(keys.result.map(hashOf));
          for (const [hash, bytes] of latest) if (!stored.has(hash)) blobs.put(ownBytes(bytes), [id, hash]);
          if (keep) {
            knownBlobs.set(id, new Set([...stored, ...latest.keys()]));
            return;
          }
          for (const hash of stored) if (!latest.has(hash)) blobs.delete([id, hash]);
          knownBlobs.set(id, new Set(latest.keys()));
        });
    });
  }

  return {
    async list(): Promise<ProjectMeta[]> {
      const db = await open();
      const records = await afterReads<MetaRecord[]>(db, 'readonly', [PROJECTS], (tx, end) => {
        const listing = tx.objectStore(PROJECTS).getAll();
        listing.onsuccess = () => end(() => listing.result as MetaRecord[]);
      });
      const metas = records.map(listedMeta);
      const stale = records.filter((_, i) => metas[i] === null).map((r) => r.id);
      const repaired = stale.length > 0 ? await repairLinks(db, stale).catch(() => new Map<string, ProjectMeta>()) : new Map<string, ProjectMeta>();
      return records
        .map((r, i) => {
          const meta = metas[i] ?? repaired.get(r.id);
          return meta ?? unrepairedMeta(r);
        })
        .sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    },

    async load(id: string): Promise<StoredProject | null> {
      const db = await open();
      const { m, c, keys, values } = await afterReads<{ m: MetaRecord | undefined; c: ContentsRecord | undefined; keys: IDBValidKey[]; values: Uint8Array[] }>(db, 'readonly', [PROJECTS, CONTENTS, BLOBS], (tx, end) => {
        const meta = tx.objectStore(PROJECTS).get(id);
        const contents = tx.objectStore(CONTENTS).get(id);
        const blobKeys = tx.objectStore(BLOBS).getAllKeys(projectBlobs(id));
        const blobValues = tx.objectStore(BLOBS).getAll(projectBlobs(id));
        blobValues.onsuccess = () =>
          end(() => ({
            m: meta.result as MetaRecord | undefined,
            c: contents.result as ContentsRecord | undefined,
            keys: blobKeys.result,
            values: blobValues.result as Uint8Array[],
          }));
      });
      const blobs = new Map(keys.map((key, i) => [hashOf(key), values[i] ?? new Uint8Array(0)]));
      knownBlobs.set(id, new Set(blobs.keys()));
      if (!m || !c) return null;
      const remote = readRemote(c.remote);
      return {
        meta: { id: m.id, name: m.name, updatedAt: m.updatedAt, sizeBytes: m.sizeBytes, ...linkFields(remote) },
        state: c.state,
        blobs,
        aux: new Map(c.aux),
        prefetch: c.prefetch,
        remote,
        access: c.access === undefined || c.access === null ? null : parseAccess(c.access),
        compile: readCompile(c.compile),
        chat: c.chat instanceof Uint8Array ? c.chat : null,
        ...readLinkChosenAt(c),
        writes: writesOf(m),
      };
    },

    save(project: StoredProject, check?: SaveCheck): Promise<SaveResult> {
      if (check && !check.urgent) return ready ? writeChecked(ready, project, check) : open().then((db) => writeChecked(db, project, check));
      const written = ready ? write(ready, project, check) : open().then((db) => write(db, project, check));
      return written.then(async (result) => {
        if (result.status === 'saved') await reconcile(ready ?? (await open()), project.meta.id, result.writes, Boolean(result.overwritten));
        return result;
      });
    },

    async addLinked(project: StoredProject): Promise<string> {
      const { id } = project.meta;
      const db = await open();
      const holder = await afterReads<string>(db, 'readwrite', [PROJECTS, CONTENTS, BLOBS], (tx, end) => {
        const listing = tx.objectStore(PROJECTS).getAll();
        listing.onsuccess = () =>
          end(() => {
            const others = (listing.result as MetaRecord[]).filter((r) => r.id !== id && project.remote && r.remoteId === project.remote.remoteId);
            const other = others.sort((a, b) => b.updatedAt - a.updatedAt)[0];
            if (other) return other.id;
            const { meta, contents } = records(project, freshWrites(0));
            tx.objectStore(PROJECTS).put(meta);
            tx.objectStore(CONTENTS).put(contents, id);
            const blobs = tx.objectStore(BLOBS);
            for (const [hash, bytes] of project.blobs) blobs.put(ownBytes(bytes), [id, hash]);
            return id;
          });
      });
      if (holder === id) {
        knownBlobs.set(id, new Set(project.blobs.keys()));
        latestBlobs.set(id, project.blobs);
      }
      return holder;
    },

    async remove(id: string): Promise<ProjectMeta | void> {
      const db = await open();
      const tx = db.transaction([PROJECTS, CONTENTS, BLOBS], 'readwrite');
      const done = completion(tx, () => null);
      const listing = tx.objectStore(PROJECTS).get(id);
      tx.objectStore(PROJECTS).delete(id);
      tx.objectStore(CONTENTS).delete(id);
      tx.objectStore(BLOBS).delete(projectBlobs(id));
      tx.commit();
      knownBlobs.set(id, new Set());
      latestBlobs.delete(id);
      await done;
      const record = listing.result as MetaRecord | undefined;
      if (record) return listedMeta(record) ?? unrepairedMeta(record);
    },

    readMark: (id: string) => marks.read(id),
    setReadMark: (id: string, mark: { id: string; at: number }) => marks.set(id, mark),
  };
}

export { createIndexedDbPersonalWords, PERSONAL_WORDS_DB } from './personal-words';
export { ORGANIZATION_DB, createIndexedDbOrganization } from './organization';
export { PERSONAL_SYNC_DB, createIndexedDbPersonalSyncStore } from './personal-sync';
export { readMarksDbName } from './read-marks';
