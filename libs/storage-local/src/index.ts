import { ownerOf, supersededAnswer, uncountedWrites, type ProjectMeta, type ProjectStorePort, type RemoteOwner, type SaveCheck, type SaveResult, type StoredProject } from '@core/application';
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

/** What the listing record of a project linked before M4g says by itself: owner unknown. */
function unrepairedMeta(record: MetaRecord): ProjectMeta {
  const { id, name, updatedAt, sizeBytes } = record;
  return { id, name, updatedAt, sizeBytes, remoteId: typeof record.remoteId === 'string' ? record.remoteId : null, owner: null, canEdit: true };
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

/** Settles when the transaction commits; rejects with its error when it aborts. */
function completion(tx: IDBTransaction, syncError: () => unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(asError(tx.error ?? syncError(), 'the storage transaction was aborted'));
  });
}

/** An urgent save that others gave way to: whose it is, and, once it has landed, what it replaced and wrote. */
interface UrgentSave {
  id: string;
  writer: symbol | undefined;
  landed: Promise<{ replaced: number | null; writes: number }>;
}

/** A transaction that waits for its reads: an urgent save makes it give way, then run again behind it (null: it could not be issued). */
interface Waiting {
  yield(): void;
  again(urgent: UrgentSave | null): void;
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
 * urgently there (see SaveCheck).
 *
 * A transaction that waits for such a callback never ends when the page goes,
 * and the browser then drops what is behind it too, an urgent save with its
 * commit issued included (measured in Chromium, 2026-12-01). So an urgent save
 * first aborts every transaction of this store that still waits for its reads,
 * of any project (afterReads: the checked saves, the reconcile step, addLinked,
 * the repair of old listing records, load and list), and issues each again
 * right behind itself, in their order; a checked save of its own writer is in
 * it and is only answered. A delete stays in front (after the urgent save it
 * would delete what that one stored) and waits for nothing: its commit is asked
 * for when it is issued. What can still be in front of it: a transaction of
 * another tab, and the upgrade that opens the database.
 *
 * The reconcile step after a save leaves the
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

  /** The transactions that wait for their reads, in the order they were created. */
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

  /**
   * One transaction that reads, and then writes in the callback of its last read, if it writes: `issue` makes the
   * requests and calls `end` in that callback with what to put and what the whole resolves with; the commit is asked
   * for right after. Until then an urgent save may abort it, to have nothing in front of it that waits for this page,
   * and then makes it run again behind itself, unless `answer` says what it resolves with after that urgent save (one
   * that holds its content already). `done` runs once it has committed. An aborted run has written nothing and told
   * nothing, so running it again is the same as having come later.
   */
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
          } catch {
            // Already finished or aborting; the events report the outcome.
          }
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
            // Rejected: the urgent save did not land, and this one runs after all.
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
              // Nothing more to wait for: with the commit asked for, no callback of this page is needed any more.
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
   * with the counter it wrote. Urgent: whatever still waits for its read gives way first (readThenWrite); the listing
   * and contents records are read first, in the same transaction (the write waits for neither), to give back what it
   * replaced; and no blob is deleted (the record it replaced may still need them: when it was another writer's, the
   * reconcile step keeps them too).
   */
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
            // Another writer saved or removed the record, and may have deleted blobs this store still lists: the next
            // unchecked or urgent save writes every blob it uses, in its own transaction.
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

  /**
   * Listing records of linked projects saved before M4g lack `owner` and `canEdit`. Reads each one's link
   * from `contents` and writes both into the listing record, in one readwrite transaction (so a save from
   * another tab is either before it, and then the record already has them, or after it). Resolves with
   * the repaired metas, by id, once committed.
   */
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

  /**
   * Makes the stored blobs of `id` match its latest save, while the record is still the one that save wrote (its
   * counter is `writes`): once another writer saved, the blobs are that writer's to keep. `keep`: the save was urgent
   * and replaced another writer's record, whose blobs the session loads again to merge that record in; only missing
   * blobs are put, none is deleted (the session's next checked save drops what the merged project no longer uses).
   */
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
          // The repair failed or the record went meanwhile.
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
      // Read in the same transaction, before the deletes, which do not wait for it.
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
