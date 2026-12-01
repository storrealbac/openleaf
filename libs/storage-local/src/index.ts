import { ownerOf, uncountedWrites, type ProjectMeta, type ProjectStorePort, type RemoteOwner, type SaveCheck, type SaveResult, type StoredProject } from '@core/application';
import { parseAccess } from '@core/domain';
import { readMarksDbName, readMarksStore } from './read-marks';

/**
 * Database layout (version 2):
 * - `projects`: ProjectMeta records, key path `id`. `list()` reads only this store.
 *   `remoteId` (M3b) is derived from `remote` on every save, whatever the caller's
 *   meta says. Version 1 records lacked it; the upgrade to version 2 copies it in
 *   from each record's stored `remote` (one pass over `contents`, once), so
 *   `list()` still reads nothing but this store. A record with no `remoteId`
 *   anyway lists null.
 * - `contents`: `{ state, aux, prefetch, remote, access, compile, chat }` per project, out-of-line key = project id.
 *   `remote` (M2) is the Drive link, or null. A record saved before M2 has no
 *   `remote` key and loads as null: no schema change, no migration step.
 *   `access` (M3b) is the project's access list, or null; a record saved before
 *   M3b has no `access` key, and one that parseAccess refuses, loads as null.
 *   `compile` (M4d) is this device's compile choices, `{ stopOnFirstError, draft }`.
 *   A record saved before M4d has no `compile` key and loads with both false;
 *   each choice that is not a boolean loads as false. No version step: code
 *   from before M4d reads such a record and ignores the key (a save from it
 *   drops the choices, which then load as false; nothing else is lost).
 *   `chat` (M4i) is the project's chat part as the session gives it (bytes, kept
 *   byte for byte, whatever their format), or null. A record saved before M4i
 *   has no `chat` key and loads with null; so does one whose value is not bytes.
 *   No version step: code from before M4i ignores the key (a save from it drops
 *   the chat this device held; the copy in Drive is merged back on the next sync).
 * - `blobs`: one record per binary file content, key `[projectId, sha256Hex]`, value the bytes.
 *   Scoped per project, so removing a project is one key-range delete, and a
 *   content-addressed blob a project already has is never written again.
 * M4g: the link in `contents.remote` also keeps `owner` ({ name, me } or null); a
 * link saved before M4g has none and loads with owner null. The listing record
 * also holds `owner` and `canEdit`, derived from the link on every save (null and
 * true without one), never from the caller's meta. No version step: a listing
 * record saved before M4g lacks them; for one with no link they are null and
 * true; for a linked one, `list()` reads the link from `contents` and writes the
 * two fields into the listing record, once (see `repairLinks`), so an old
 * viewer's project lists canEdit false. Code from before M4g reads the new
 * records and ignores the extra fields (a save from it drops them again, and the
 * next `list()` repairs them).
 * `contents.linkChosenAt`: when the person last chose where the project is saved (StoredProject.linkChosenAt).
 * No version step: a record without it, or with one that is not a number, loads with none (never chosen); code
 * from before it ignores the key, and a save from it drops it.
 * The listing record also holds `writes`, the record's write counter (see `save`).
 * No version step: a record saved before it has none and reads as a counter made
 * from its `updatedAt` (uncountedWrites); code from before it reads the new
 * records and ignores the field (a save from it drops it and changes `updatedAt`,
 * so a writer of this version, whether it read a counter or none, finds the
 * record changed, merges and saves again).
 * Every save and remove is a single transaction over all three stores; an
 * unchecked or urgent save is followed by a second, blobs-only transaction that
 * only repairs (see below).
 */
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
  /** Absent in records saved before M2. */
  remote?: RemoteLink;
  /** Absent in records saved before M3b. */
  access?: unknown;
  /** Absent in records saved before M4d. */
  compile?: unknown;
  /** Absent in records saved before M4i. */
  chat?: unknown;
  /** Absent in records saved before it existed, and in those whose link was never chosen since. */
  linkChosenAt?: unknown;
}

/** When the person last chose where the project is saved, as a field of the loaded record; none when never. */
function readLinkChosenAt(contents: ContentsRecord): { linkChosenAt?: number } {
  const at = contents.linkChosenAt;
  return typeof at === 'number' && at > 0 ? { linkChosenAt: at } : {};
}

type CompileChoices = StoredProject['compile'];

/** The stored choices; each one that is not a boolean, or a record with none, reads as false. */
function readCompile(value: unknown): CompileChoices {
  const record = typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  return { stopOnFirstError: record['stopOnFirstError'] === true, draft: record['draft'] === true };
}

/**
 * What `projects` holds: the meta, with `remoteId` absent in records written before version 2, and `owner`
 * and `canEdit` absent in records written before M4g.
 */
type MetaRecord = Omit<ProjectMeta, 'remoteId' | 'owner' | 'canEdit'> & { remoteId?: unknown; owner?: unknown; canEdit?: unknown; writes?: unknown };

/** A record's write counter, or what stands for it in one saved without (see uncountedWrites). */
function writesOf(record: MetaRecord): number {
  return typeof record.writes === 'number' ? record.writes : uncountedWrites(record.updatedAt);
}

/**
 * The counter of a write that cannot read the record first (unchecked, urgent), or that replaces one without a
 * counter: one more than the writer knew, plus a random fraction, so no other write gives the same counter and a writer
 * holding an earlier one finds it stale.
 */
function freshWrites(known: number): number {
  return Math.max(0, Math.floor(known)) + 1 + 0.001 + Math.random() * 0.998;
}

/** The stored link, or null when there is none or it is not well formed. */
function readRemote(value: unknown): RemoteLink {
  if (typeof value !== 'object' || value === null) return null;
  const { remoteId, revision, syncedAt, syncedFingerprint, canEdit } = value as Record<string, unknown>;
  if (typeof remoteId !== 'string' || typeof revision !== 'string' || typeof syncedAt !== 'number' || typeof syncedFingerprint !== 'string') {
    return null;
  }
  // A link saved before canEdit existed was made by an editor (M2 had no viewers): true.
  // A link saved before owner existed (M4g), or with one that is not well formed, loads with owner null.
  return { remoteId, revision, syncedAt, syncedFingerprint, canEdit: typeof canEdit === 'boolean' ? canEdit : true, owner: ownerOf(value as { owner?: unknown }) };
}

/** What the listing shows of a link: derived from it alone, never from the caller's meta. */
function linkFields(remote: RemoteLink): { remoteId: string | null; owner: RemoteOwner | null; canEdit: boolean } {
  return { remoteId: remote?.remoteId ?? null, owner: remote?.owner ? { ...remote.owner } : null, canEdit: remote?.canEdit ?? true };
}

/** The listed meta of a record; null when a linked record from before M4g has not been repaired yet. */
function listedMeta(record: MetaRecord): ProjectMeta | null {
  const { id, name, updatedAt, sizeBytes } = record;
  const remoteId = typeof record.remoteId === 'string' ? record.remoteId : null;
  if (remoteId === null) return { id, name, updatedAt, sizeBytes, remoteId, owner: null, canEdit: true };
  if (typeof record.canEdit !== 'boolean') return null;
  return { id, name, updatedAt, sizeBytes, remoteId, owner: ownerOf(record), canEdit: record.canEdit };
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

/**
 * Version 1 to 2: writes each listing record's `remoteId` from its project's
 * stored link, inside the upgrade transaction (the database opens only once it
 * has committed).
 */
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

/**
 * Listing records of linked projects saved before M4g lack `owner` and `canEdit`. Reads each one's link
 * from `contents` and writes both into the listing record, in one readwrite transaction (so a save from
 * another tab is either before it, and then the record already has them, or after it). Resolves with
 * the repaired metas, by id, once committed.
 */
function repairLinks(db: IDBDatabase, ids: readonly string[]): Promise<Map<string, ProjectMeta>> {
  const tx = db.transaction([PROJECTS, CONTENTS], 'readwrite');
  const out = new Map<string, ProjectMeta>();
  const done = completion(tx, () => null);
  const projects = tx.objectStore(PROJECTS);
  const contents = tx.objectStore(CONTENTS);
  for (const id of ids) {
    const meta = projects.get(id);
    const content = contents.get(id);
    content.onsuccess = () => {
      const record = meta.result as MetaRecord | undefined;
      if (!record) return;
      const already = listedMeta(record);
      if (already) {
        out.set(id, already);
        return;
      }
      const fields = linkFields(readRemote((content.result as ContentsRecord | undefined)?.remote));
      const { id: key, name, updatedAt, sizeBytes } = record;
      projects.put({ ...record, ...fields });
      out.set(id, { id: key, name, updatedAt, sizeBytes, ...fields });
    };
  }
  return done.then(() => out);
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
 *
 * That holds for a save without a check and for an urgent one. A checked save
 * (two writers of one record: two tabs, a tab and the dashboard) reads the
 * listing record's counter and the blob keys in its transaction and writes only
 * in that read's callback, so it is not for page hide: the session saves
 * urgently there (see SaveCheck). The reconcile step after a save leaves the
 * blobs alone once the counter moved: they then belong to the later writer.
 * After an urgent save that replaced another writer's record, it only puts
 * missing blobs and deletes none: the replaced record's blobs stay stored, so
 * the session loads them to merge that record in, and its next checked save
 * deletes those the merged project no longer uses.
 */
export function createIndexedDbStore(dbName: string = DEFAULT_DB_NAME): ProjectStorePort {
  let connection: Promise<IDBDatabase> | null = null;
  /** The open database, for writes that must be issued before `save` returns. */
  let ready: IDBDatabase | null = null;
  /**
   * Blob hashes this store believes are stored, per project (from its last load or save); none after a failed save
   * or a refused checked one, so the next save writes every blob.
   */
  const knownBlobs = new Map<string, Set<string>>();
  /** The blobs of each project's latest save, for the reconciling step. */
  const latestBlobs = new Map<string, ReadonlyMap<string, Uint8Array>>();
  /** The read marks of the projects in this database (M4i). */
  const marks = readMarksStore(readMarksDbName(dbName));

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

  /** The listing and contents records of a save, as they are put. */
  function records(project: StoredProject, writes: number): { meta: ProjectMeta & { writes: number }; contents: ContentsRecord } {
    const { id, name, updatedAt, sizeBytes } = project.meta;
    // remoteId, owner and canEdit come from the link being saved, never from the caller's meta.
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
              // A caller from before M4g passes none: stored as null.
              owner: link?.owner ?? null,
            }
          : null,
        // Structured-cloned by put, so later changes to the caller's object do not reach the store.
        access: project.access ?? null,
        // Only the two booleans; a caller from before M4d passes none, which stores both false.
        compile: readCompile((project as Partial<StoredProject>).compile),
        // The chat part, byte for byte; a caller from before M4i passes none, which stores null.
        chat: project.chat ? ownBytes(project.chat) : null,
        ...(project.linkChosenAt ? { linkChosenAt: project.linkChosenAt } : {}),
      },
    };
  }

  /** The record a read in a save's transaction found, without its blobs (the save does not read them). */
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

  /**
   * The write of an unchecked or urgent save, all issued before this returns. Settles when the transaction does,
   * with the counter it wrote. Urgent: the listing and contents records are read first, in the same transaction (the
   * write waits for neither), to give back what it replaced; and no blob is deleted (the record it replaced may
   * still need them: when it was another writer's, the reconcile step keeps them too).
   */
  function write(db: IDBDatabase, project: StoredProject, check: SaveCheck | undefined): Promise<SaveResult> {
    const { id } = project.meta;
    const tx = db.transaction([PROJECTS, CONTENTS, BLOBS], 'readwrite');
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
    const read = before;
    return done.then(
      (): SaveResult => {
        const meta = read?.meta.result as MetaRecord | undefined;
        if (!read || (meta && writesOf(meta) === check?.writes)) return { status: 'saved', writes };
        return { status: 'saved', writes, overwritten: meta ? storedOf(meta, read.contents.result as ContentsRecord | undefined) : null };
      },
      (error: unknown) => {
        // What is stored is unknown now: the next save writes every blob, and its reconcile step cleans up.
        knownBlobs.delete(id);
        throw error;
      },
    );
  }

  /**
   * A checked save: reads the listing record and the blob keys, and only when the counter is still `check.writes`
   * puts the records with the next counter and exactly the blob changes, then commits; one transaction, so no other
   * write comes between the comparison and the write. Not for page hide: the write waits for the read.
   */
  function writeChecked(db: IDBDatabase, project: StoredProject, check: SaveCheck): Promise<SaveResult> {
    const { id } = project.meta;
    const tx = db.transaction([PROJECTS, CONTENTS, BLOBS], 'readwrite');
    let thrown: unknown = null;
    let result: SaveResult = { status: 'gone' };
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
      const meta = tx.objectStore(PROJECTS).get(id);
      const blobs = tx.objectStore(BLOBS);
      const keys = blobs.getAllKeys(projectBlobs(id));
      keys.onsuccess = () => {
        try {
          const record = meta.result as MetaRecord | undefined;
          if (!record) return;
          const stored = writesOf(record);
          if (stored !== check.writes) {
            result = { status: 'changed', writes: stored };
            return;
          }
          const writes = typeof record.writes === 'number' ? stored + 1 : freshWrites(0);
          const { meta: listing, contents } = records(project, writes);
          tx.objectStore(PROJECTS).put(listing);
          tx.objectStore(CONTENTS).put(contents, id);
          const present = new Set(keys.result.map(hashOf));
          for (const [hash, bytes] of project.blobs) if (!present.has(hash)) blobs.put(ownBytes(bytes), [id, hash]);
          for (const hash of present) if (!project.blobs.has(hash)) blobs.delete([id, hash]);
          tx.commit();
          result = { status: 'saved', writes };
        } catch (error) {
          fail(error);
        }
      };
    } catch (error) {
      fail(error);
    }
    return done.then(
      () => {
        if (result.status === 'saved') {
          knownBlobs.set(id, new Set(project.blobs.keys()));
          latestBlobs.set(id, project.blobs);
        } else {
          // Another writer saved or removed the record, and may have deleted blobs this store still lists: the next
          // unchecked or urgent save writes every blob it uses, in its own transaction.
          knownBlobs.delete(id);
        }
        return result;
      },
      (error: unknown) => {
        knownBlobs.delete(id);
        throw error;
      },
    );
  }

  /**
   * Makes the stored blobs of `id` match its latest save, while the record is still the one that save wrote (its
   * counter is `writes`): once another writer saved, the blobs are that writer's to keep. `keep`: the save was urgent
   * and replaced another writer's record, whose blobs the session loads again to merge that record in; only missing
   * blobs are put, none is deleted (the session's next checked save drops what the merged project no longer uses).
   */
  async function reconcile(db: IDBDatabase, id: string, writes: number, keep: boolean): Promise<void> {
    const tx = db.transaction([PROJECTS, BLOBS], 'readwrite');
    let thrown: unknown = null;
    const done = completion(tx, () => thrown);
    const meta = tx.objectStore(PROJECTS).get(id);
    const blobs = tx.objectStore(BLOBS);
    const keys = blobs.getAllKeys(projectBlobs(id));
    keys.onsuccess = () => {
      try {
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
      const records = await request<MetaRecord[]>(db.transaction(PROJECTS, 'readonly').objectStore(PROJECTS).getAll());
      const metas = records.map(listedMeta);
      const stale = records.filter((_, i) => metas[i] === null).map((r) => r.id);
      const repaired = stale.length > 0 ? await repairLinks(db, stale).catch(() => new Map<string, ProjectMeta>()) : new Map<string, ProjectMeta>();
      return records
        .map((r, i) => {
          const meta = metas[i] ?? repaired.get(r.id);
          if (meta) return meta;
          // The repair failed or the record went meanwhile: what the listing record says, owner unknown.
          const { id, name, updatedAt, sizeBytes } = r;
          return { id, name, updatedAt, sizeBytes, remoteId: typeof r.remoteId === 'string' ? r.remoteId : null, owner: null, canEdit: true };
        })
        .sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    },

    async load(id: string): Promise<StoredProject | null> {
      const db = await open();
      const tx = db.transaction([PROJECTS, CONTENTS, BLOBS], 'readonly');
      const done = completion(tx, () => null);
      const meta = request<MetaRecord | undefined>(tx.objectStore(PROJECTS).get(id));
      const contents = request<ContentsRecord | undefined>(tx.objectStore(CONTENTS).get(id));
      const blobKeys = request(tx.objectStore(BLOBS).getAllKeys(projectBlobs(id)));
      const blobValues = request<Uint8Array[]>(tx.objectStore(BLOBS).getAll(projectBlobs(id)));
      const [m, c, keys, values] = await Promise.all([meta, contents, blobKeys, blobValues, done]);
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
      // Not async: with the database open, the write is issued before this returns.
      const written = ready ? write(ready, project, check) : open().then((db) => write(db, project, check));
      return written.then(async (result) => {
        if (result.status === 'saved') await reconcile(ready ?? (await open()), project.meta.id, result.writes, Boolean(result.overwritten));
        return result;
      });
    },

    async addLinked(project: StoredProject): Promise<string> {
      const { id } = project.meta;
      const db = await open();
      const tx = db.transaction([PROJECTS, CONTENTS, BLOBS], 'readwrite');
      let thrown: unknown = null;
      let holder = id;
      const done = completion(tx, () => thrown);
      const listing = tx.objectStore(PROJECTS).getAll();
      listing.onsuccess = () => {
        try {
          const others = (listing.result as MetaRecord[]).filter((r) => r.id !== id && project.remote && r.remoteId === project.remote.remoteId);
          const other = others.sort((a, b) => b.updatedAt - a.updatedAt)[0];
          if (other) {
            holder = other.id;
            return;
          }
          const { meta, contents } = records(project, freshWrites(0));
          tx.objectStore(PROJECTS).put(meta);
          tx.objectStore(CONTENTS).put(contents, id);
          const blobs = tx.objectStore(BLOBS);
          for (const [hash, bytes] of project.blobs) blobs.put(ownBytes(bytes), [id, hash]);
        } catch (error) {
          thrown = error;
          tx.abort();
        }
      };
      await done;
      if (holder === id) {
        knownBlobs.set(id, new Set(project.blobs.keys()));
        latestBlobs.set(id, project.blobs);
      }
      return holder;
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

    // M4i: this device's read marks, in a database of their own (see read-marks.ts).
    readMark: (id: string) => marks.read(id),
    setReadMark: (id: string, mark: { id: string; at: number }) => marks.set(id, mark),
  };
}

export { createIndexedDbPersonalWords, PERSONAL_WORDS_DB } from './personal-words';
// M4g: one person's arrangement of the project list, in a database of its own.
export { ORGANIZATION_DB, createIndexedDbOrganization } from './organization';
// M4g Task 6: the sync of one person's own data with their Drive (on/off, the base of the last sync), in a database of its own.
export { PERSONAL_SYNC_DB, createIndexedDbPersonalSyncStore } from './personal-sync';
// M4i: this device's chat read marks, in a database of their own beside the projects'.
export { readMarksDbName } from './read-marks';
