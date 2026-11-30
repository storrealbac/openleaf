import * as Y from 'yjs';
import {
  DifferentProjectError,
  cutAuthor,
  isSpellLanguage,
  readFileLink,
  sameFileLink,
  type DocEntry,
  type FileLink,
  type ProjectDocument,
  type ProjectDocumentPort,
  type ProjectSettings,
  type VersionContent,
  type VersionFile,
  type VersionInfo,
} from '@core/application';
import { readEngine, type TextEncoding } from '@core/domain';
import { YjsPresence } from './presence';
import { YjsReview } from './review/review';

/*
 * Layout of the Y.Doc (format 1):
 *
 *   getMap('meta')      format: 1
 *                       project: random id, the project key (absent in documents
 *                                created before M2; see projectKey)
 *   getMap('settings')  name, mainFile, engine (one key each, so concurrent patches merge)
 *                       spellLanguage (M4f): absent in a document from before
 *                       M4f; null or one of SPELL_LANGUAGES. A preference, not
 *                       content: not in a version, and a restore leaves it.
 *                       Read back through isSpellLanguage (anything else: null)
 *   getMap('files')     file id -> Y.Map record
 *     record            path: string
 *                       kind: 'text'  + text: Y.Text
 *                                     + encoding: 'windows-1252', only for a file
 *                                       that is not UTF-8 (absent means UTF-8, as
 *                                       in every record written before encodings)
 *                       kind: 'binary' + hash: string, size: number
 *                       link: { provider, libraryId, libraryName, collectionId,
 *                               collectionName, format, version, refreshedAt,
 *                               refreshedBy }, a text file's link (M4c): one plain
 *                               value, so concurrent writes never mix fields (the
 *                               later write wins whole; Y.Map's rule for writes
 *                               neither copy had seen). In the record, so it
 *                               follows a rename and goes with the record; absent
 *                               in older records, which read as unlinked. Read
 *                               back through readFileLink: written by another
 *                               device. Not in versions (their entries are built
 *                               from path, id, kind, encoding, hash and size)
 *   getMap('versions')  version id -> Y.Map record (M2)
 *     record            at: number, label: string | null (its own key, so a label
 *                       set on one copy and a version made on another both merge)
 *                       author: string, the name its recorder gave, cut to
 *                               MAX_AUTHOR_LENGTH (M4a; absent when none was
 *                               given and in every version recorded before M4a,
 *                               which read as author null). Written by another
 *                               person's device: read back through cutAuthor,
 *                               never interpreted
 *                       snapshot: Uint8Array, Y.encodeSnapshot of the document
 *                                 just before the version was recorded
 *                       settings: { name, mainFile, engine } at that moment
 *                       files: [{ path, id, kind, encoding | hash, size }], the
 *                              file list at that moment, with each file's record id
 *                              (since M2, so every version has them). The record
 *                              id is VersionFile.id and fileIds(): it survives
 *                              renames, which is how history tells a rename from
 *                              a removal and an addition
 *   getMap('review'), getMap('reviewThreads'), getMap('reviewChanges'),
 *   getMap('reviewRevived')   comments and track changes (M4b; absent in older
 *                       documents, which read as having none). Layout in
 *                       review/review.ts
 *
 * Files are keyed by a stable random id, not by path. A rename only rewrites the
 * record's `path`, so the Y.Text, its history and every editor bound to it stay
 * the same object. Two records can claim one path after concurrent edits by two
 * peers; the record with the greatest id wins, the same on every peer.
 *
 * Garbage collection is off on every Y.Doc this module makes (`gc: false`): a
 * version's texts are read back from its snapshot, which needs the content
 * deleted since then to still exist. Documents saved before M2 were written with
 * collection on; what was deleted before they were first opened here is gone, so
 * their history starts at that first opening (they hold no versions before it).
 * Versions recorded from then on are complete: anything deleted before the first
 * version is deleted in every version too, and nothing is collected afterwards.
 *
 * Updates (M3b). onLocalUpdate passes on Yjs's own update of every transaction
 * on this Y.Doc whose origin is not MERGE_ORIGIN or REMOTE_ORIGIN: the API's
 * methods (API_ORIGIN, versions included, since they write into the document),
 * restoreVersion (RESTORE_ORIGIN), a bound editor (y-codemirror's sync origin),
 * its undo manager, and any other direct edit of the Y.Doc. merge() and
 * applyUpdate() are the only ways in for another copy's changes, and they use
 * those two origins, so a change never echoes back. applyUpdate decodes the
 * whole update before applying it (see applyUpdate), because Y.applyUpdate can
 * apply part of a malformed update before it throws.
 */
export const FORMAT = 1;

type Listener = (e: { paths: ReadonlySet<string>; settings: boolean }) => void;

/** Origin of every transaction made through the ProjectDocument API. */
export const API_ORIGIN = Symbol('collab-yjs api');
/**
 * Origin of the transaction a restoreVersion makes. Editor bindings track it, so
 * undo in an editor bound to a restored text reverts the restore of that text.
 */
export const RESTORE_ORIGIN = Symbol('collab-yjs restore');
/** Origin of the transaction a merge makes. No editor's undo tracks it. */
export const MERGE_ORIGIN = Symbol('collab-yjs merge');
/** Origin of the transaction an applyUpdate makes (a peer's change). No editor's undo tracks it, and onLocalUpdate skips it. */
export const REMOTE_ORIGIN = Symbol('collab-yjs remote');

type FileRecord =
  | { kind: 'text'; path: string; text: Y.Text; encoding: TextEncoding }
  | { kind: 'binary'; path: string; hash: string; size: number };

/** One file of a version, as stored in its record. */
type VersionEntry =
  | { path: string; id: string; kind: 'text'; encoding: TextEncoding }
  | { path: string; id: string; kind: 'binary'; hash: string; size: number };

interface StoredVersion {
  id: string;
  at: number;
  label: string | null;
  author: string | null;
  snapshot: Uint8Array;
  settings: ProjectSettings;
  files: VersionEntry[];
}

function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function under(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

function readRecord(value: unknown): FileRecord | null {
  if (!(value instanceof Y.Map)) return null;
  const path: unknown = value.get('path');
  const kind: unknown = value.get('kind');
  if (typeof path !== 'string') return null;
  if (kind === 'text') {
    const text: unknown = value.get('text');
    const encoding: TextEncoding = value.get('encoding') === 'windows-1252' ? 'windows-1252' : 'utf-8';
    return text instanceof Y.Text ? { kind, path, text, encoding } : null;
  }
  if (kind === 'binary') {
    const hash: unknown = value.get('hash');
    const size: unknown = value.get('size');
    return typeof hash === 'string' && typeof size === 'number' ? { kind, path, hash, size } : null;
  }
  return null;
}

/**
 * The clocks of a Yjs state vector (varuint count, then varuint client and
 * clock pairs, nothing after), or throws. Stricter than Y.decodeStateVector,
 * which reads past the end of short input without complaint.
 */
function readStateVector(bytes: Uint8Array): Map<number, number> {
  let pos = 0;
  const varuint = (): number => {
    let num = 0;
    let mult = 1;
    for (;;) {
      const byte = bytes[pos++];
      if (byte === undefined) throw new Error('not a state vector: it ends too early');
      num += (byte & 0x7f) * mult;
      if (num > Number.MAX_SAFE_INTEGER) throw new Error('not a state vector: a number is out of range');
      if (byte < 0x80) return num;
      mult *= 128;
    }
  };
  const out = new Map<number, number>();
  const count = varuint();
  for (let i = 0; i < count; i++) {
    const client = varuint();
    out.set(client, varuint());
  }
  if (pos !== bytes.length) throw new Error('not a state vector: bytes follow its end');
  return out;
}

export class YjsProjectDocument implements ProjectDocument {
  readonly ydoc: Y.Doc;
  private readonly files: Y.Map<Y.Map<unknown>>;
  private readonly settings: Y.Map<unknown>;
  private readonly versions: Y.Map<unknown>;
  readonly presence = new YjsPresence();
  /** Comments and track changes (review/review.ts has the layout). */
  readonly review: YjsReview;
  private readonly listeners = new Set<Listener>();
  private readonly localListeners = new Set<(update: Uint8Array) => void>();
  /** Mirror of every valid record, so a deleted record's old path is still known. */
  private readonly records = new Map<string, FileRecord>();
  private readonly byPath = new Map<string, Set<string>>();
  private pendingPaths = new Set<string>();
  private pendingSettings = false;
  private destroyed = false;

  constructor(ydoc: Y.Doc) {
    this.ydoc = ydoc;
    this.files = ydoc.getMap('files');
    this.settings = ydoc.getMap('settings');
    this.versions = ydoc.getMap('versions');
    for (const [id, value] of this.files) this.index(id, readRecord(value));
    this.files.observeDeep(this.onFilesChanged);
    this.settings.observe(this.onSettingsChanged);
    ydoc.on('afterTransaction', this.flush);
    ydoc.on('update', this.onUpdate);
    this.review = new YjsReview({
      ydoc,
      origin: API_ORIGIN,
      newId,
      textAt: (path) => this.textAt(path),
      liveText: (id) => this.liveText(id),
      pathOf: (id) => this.pathOf(id),
    });
  }

  listFiles(): ReadonlyMap<string, DocEntry> {
    const out = new Map<string, DocEntry>();
    for (const path of this.byPath.keys()) {
      const r = this.winner(path);
      if (!r) continue;
      out.set(path, r.record.kind === 'text' ? { kind: 'text', encoding: r.record.encoding } : { kind: 'binary', hash: r.record.hash, size: r.record.size });
    }
    return out;
  }

  readText(path: string): string {
    return this.textAt(path).text.toString();
  }

  fileLinks(): ReadonlyMap<string, FileLink> {
    const out = new Map<string, FileLink>();
    for (const path of this.byPath.keys()) {
      const w = this.winner(path);
      if (w?.record.kind !== 'text') continue;
      const link = readFileLink(this.files.get(w.id)?.get('link'));
      if (link) out.set(path, link);
    }
    return out;
  }

  /** One transaction: the text by its smallest replacement (editors bound to it keep their place), then the link. */
  setFileLink(path: string, link: FileLink | null, text?: string): void {
    const checked = link === null ? null : readFileLink(link);
    if (link !== null && checked === null) throw new Error('not a file link');
    const current = this.winner(path);
    if (current?.record.kind === 'binary') throw new Error(`${path} is a binary file`);
    if (!current && text === undefined) throw new Error(`no text file at ${path}`);
    const record = current ? this.files.get(current.id) : undefined;
    const before = record ? readFileLink(record.get('link')) : null;
    const textChanged = text !== undefined && (current?.record.kind !== 'text' || current.record.encoding !== 'utf-8' || current.record.text.toString() !== text);
    const linkChanged = !sameFileLink(before, checked);
    if (!textChanged && !linkChanged) return;
    this.transact(() => {
      let target = record;
      if (!current || current.record.kind !== 'text' || !target) {
        target = new Y.Map<unknown>();
        this.files.set(newId(), target);
        const ytext = new Y.Text();
        target.set('path', path);
        target.set('kind', 'text');
        target.set('text', ytext);
        ytext.insert(0, text ?? '');
      } else if (text !== undefined) {
        this.dropAt(path, current.id);
        if (current.record.encoding !== 'utf-8') setEncoding(target, 'utf-8');
        replaceText(current.record.text, text);
      }
      if (checked) target.set('link', { ...checked });
      else if (target.has('link')) target.delete('link');
    });
  }

  createText(path: string, text: string, encoding: TextEncoding = 'utf-8'): void {
    this.transact(() => {
      const current = this.winner(path);
      if (current?.record.kind === 'text') {
        this.dropAt(path, current.id);
        if (current.record.encoding !== encoding) setEncoding(this.files.get(current.id), encoding);
        const ytext = current.record.text;
        if (ytext.toString() !== text) {
          ytext.delete(0, ytext.length);
          ytext.insert(0, text);
        }
        return;
      }
      this.dropAt(path);
      const record = new Y.Map<unknown>();
      this.files.set(newId(), record);
      const ytext = new Y.Text();
      record.set('path', path);
      record.set('kind', 'text');
      setEncoding(record, encoding);
      record.set('text', ytext);
      ytext.insert(0, text);
    });
  }

  setBinary(path: string, hash: string, size: number): void {
    this.transact(() => {
      const current = this.winner(path);
      if (current?.record.kind === 'binary') {
        this.dropAt(path, current.id);
        const record = this.files.get(current.id);
        record?.set('hash', hash);
        record?.set('size', size);
        return;
      }
      this.dropAt(path);
      const record = new Y.Map<unknown>();
      this.files.set(newId(), record);
      record.set('path', path);
      record.set('kind', 'binary');
      record.set('hash', hash);
      record.set('size', size);
    });
  }

  rename(from: string, to: string): void {
    const moving = [...this.records].filter(([, r]) => under(r.path, from));
    if (moving.length === 0) throw new Error(`nothing to rename at ${from}`);
    if (from === to) return;
    const movingIds = new Set(moving.map(([id]) => id));
    this.transact(() => {
      for (const [id, r] of moving) {
        const next = to + r.path.slice(from.length);
        for (const other of this.byPath.get(next) ?? []) if (!movingIds.has(other)) this.files.delete(other);
        this.files.get(id)?.set('path', next);
      }
    });
  }

  remove(path: string): void {
    const ids = [...this.records].filter(([, r]) => under(r.path, path)).map(([id]) => id);
    if (ids.length === 0) return;
    this.transact(() => {
      for (const id of ids) this.files.delete(id);
    });
  }

  getSettings(): ProjectSettings {
    return readSettings(this.settings);
  }

  setSettings(patch: Partial<ProjectSettings>): void {
    this.transact(() => {
      if (patch.name !== undefined) this.settings.set('name', patch.name);
      if (patch.mainFile !== undefined) this.settings.set('mainFile', patch.mainFile);
      if (patch.engine !== undefined) this.settings.set('engine', patch.engine);
      if (patch.spellLanguage !== undefined) this.settings.set('spellLanguage', isSpellLanguage(patch.spellLanguage) ? patch.spellLanguage : null);
    });
  }

  onChange(listener: Listener): () => void {
    if (!this.destroyed) this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  encode(): Uint8Array {
    return Y.encodeStateAsUpdate(this.ydoc);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.listeners.clear();
    this.localListeners.clear();
    this.presence.destroy();
    this.review.destroy();
    this.files.unobserveDeep(this.onFilesChanged);
    this.settings.unobserve(this.onSettingsChanged);
    this.ydoc.off('afterTransaction', this.flush);
    this.ydoc.off('update', this.onUpdate);
    this.ydoc.destroy();
  }

  // --- versions ---

  listVersions(): readonly VersionInfo[] {
    return this.storedVersions().map(info);
  }

  createVersion(at: number, label?: string, author?: string): VersionInfo {
    if (this.destroyed) throw new Error('document was destroyed');
    if (label === undefined) {
      const last = this.storedVersions().at(-1);
      if (last && this.unchangedSince(last)) return info(last);
    }
    // The snapshot is taken before the version record is written, so it holds
    // exactly the files and settings listed beside it.
    const snapshot = Y.encodeSnapshot(Y.snapshot(this.ydoc));
    const settings = this.getSettings();
    const files = this.currentEntries();
    const id = newId();
    const name = cutAuthor(author);
    this.transact(() => {
      const record = new Y.Map<unknown>();
      this.versions.set(id, record);
      record.set('at', at);
      record.set('label', label ?? null);
      if (name !== null) record.set('author', name);
      record.set('snapshot', snapshot);
      record.set('settings', { name: settings.name, mainFile: settings.mainFile, engine: settings.engine });
      record.set('files', files.map(entryToPlain));
    });
    return { id, at, label: label ?? null, author: name };
  }

  labelVersion(id: string, label: string | null): void {
    this.version(id);
    this.transact(() => {
      const record = this.versions.get(id);
      if (record instanceof Y.Map) record.set('label', label);
    });
  }

  readVersion(id: string): VersionContent {
    const v = this.version(id);
    const texts = this.versionTexts(v);
    const files = new Map<string, VersionFile>();
    for (const e of v.files) {
      files.set(
        e.path,
        e.kind === 'text' ? { kind: 'text', id: e.id, text: texts.get(e.id) ?? '', encoding: e.encoding } : { kind: 'binary', id: e.id, hash: e.hash, size: e.size },
      );
    }
    return { settings: { ...v.settings }, files };
  }

  /**
   * One transaction, as new changes, that makes files and settings equal to the
   * version. A file whose record still exists keeps it (moved back to its old
   * path when it was renamed since), so editors bound to it keep working; its
   * text is changed in place by the smallest replacement. A file removed since
   * gets a new record. Only what differs is written, so onChange lists exactly
   * the paths that change.
   *
   * `keep` (M4a): record ids left exactly as they are. A live record among them
   * is not touched; a file of the version among them is not restored, and
   * neither is a file of the version whose path a kept record holds now (the
   * kept record keeps the path, as in the in-memory fake).
   */
  restoreVersion(id: string, keep: ReadonlySet<string> = new Set()): void {
    const v = this.version(id);
    if (this.destroyed) throw new Error('document was destroyed');
    const live = new Map(this.records);
    const keptPaths = new Set([...live].filter(([recordId]) => keep.has(recordId)).map(([, r]) => r.path));
    const entries = v.files.filter((e) => !keep.has(e.id) && !keptPaths.has(e.path));
    const texts = this.versionTexts({ ...v, files: entries });
    const reuse = new Set(entries.filter((e) => live.get(e.id)?.kind === e.kind).map((e) => e.id));
    const current = this.getSettings();
    this.transact(() => {
      for (const recordId of live.keys()) if (!reuse.has(recordId) && !keep.has(recordId)) this.files.delete(recordId);
      for (const e of entries) this.restoreEntry(e, reuse.has(e.id) ? live.get(e.id) : undefined, texts.get(e.id) ?? '');
      if (current.name !== v.settings.name) this.settings.set('name', v.settings.name);
      if (current.mainFile !== v.settings.mainFile) this.settings.set('mainFile', v.settings.mainFile);
      if (current.engine !== v.settings.engine) this.settings.set('engine', v.settings.engine);
    }, RESTORE_ORIGIN);
  }

  /**
   * One transaction, as new changes, that makes the file at `path` equal to
   * that version's file there, as restoreVersion does for every file: its
   * record kept (moved back when renamed since) and its text changed by the
   * smallest replacement, or a new record when it was removed. Any other record
   * at `path` is removed: the restored file takes the path. Nothing else is
   * written, so onChange names `path`, and the record's current path when it
   * moves back.
   */
  restoreVersionFile(id: string, path: string): void {
    const v = this.version(id);
    if (this.destroyed) throw new Error('document was destroyed');
    const e = v.files.find((f) => f.path === path);
    if (!e) throw new Error(`version ${id} has no file at ${path}`);
    const texts = this.versionTexts({ ...v, files: [e] });
    const was = this.records.get(e.id);
    const reuse = was?.kind === e.kind ? was : undefined;
    this.transact(() => {
      for (const other of [...(this.byPath.get(path) ?? [])]) if (other !== e.id || !reuse) this.files.delete(other);
      this.restoreEntry(e, reuse, texts.get(e.id) ?? '');
    }, RESTORE_ORIGIN);
  }

  fileIds(): ReadonlyMap<string, string> {
    const out = new Map<string, string>();
    for (const path of this.byPath.keys()) {
      const w = this.winner(path);
      if (w) out.set(path, w.id);
    }
    return out;
  }

  /** Inside a transaction: makes the version's file `e` live, in record `was` (its live record) when given, else in a new one. */
  private restoreEntry(e: VersionEntry, was: FileRecord | undefined, text: string): void {
    const record = was ? this.files.get(e.id) : undefined;
    if (!was || !record) {
      const created = new Y.Map<unknown>();
      this.files.set(newId(), created);
      created.set('path', e.path);
      created.set('kind', e.kind);
      if (e.kind === 'text') {
        setEncoding(created, e.encoding);
        const ytext = new Y.Text();
        created.set('text', ytext);
        ytext.insert(0, text);
      } else {
        created.set('hash', e.hash);
        created.set('size', e.size);
      }
      return;
    }
    if (was.path !== e.path) record.set('path', e.path);
    if (was.kind === 'text' && e.kind === 'text') {
      if (was.encoding !== e.encoding) setEncoding(record, e.encoding);
      replaceText(was.text, text);
    } else if (was.kind === 'binary' && e.kind === 'binary') {
      if (was.hash !== e.hash) record.set('hash', e.hash);
      if (was.size !== e.size) record.set('size', e.size);
    }
  }

  // --- updates ---

  onLocalUpdate(listener: (update: Uint8Array) => void): () => void {
    if (!this.destroyed) this.localListeners.add(listener);
    return () => {
      this.localListeners.delete(listener);
    };
  }

  /**
   * Applies another copy's update, in one transaction with REMOTE_ORIGIN, so
   * onChange fires once before this returns (not at all when the update brings
   * nothing new), onLocalUpdate does not fire, and no editor's undo tracks it.
   * An update whose base this copy lacks is held by Yjs until the base arrives.
   *
   * Y.applyUpdate reads the structs, integrates them, and only then reads the
   * delete set (readUpdateV2 in yjs/src/utils/encoding.js); its transaction
   * keeps whatever was integrated when a later read throws, so a cut-off update
   * would be half applied. So the whole update is decoded first with
   * Y.decodeUpdate, which reads structs and delete set alike, and bytes it
   * cannot read are refused before anything changes. (Bytes after a complete
   * update are ignored, by Yjs as by this check.)
   */
  applyUpdate(update: Uint8Array): void {
    if (this.destroyed) throw new Error('document was destroyed');
    try {
      Y.decodeUpdate(update);
    } catch (cause) {
      throw new Error('not a document update', { cause });
    }
    Y.applyUpdate(this.ydoc, update, REMOTE_ORIGIN);
  }

  stateVector(): Uint8Array {
    return Y.encodeStateVector(this.ydoc);
  }

  updateSince(vector: Uint8Array): Uint8Array {
    readStateVector(vector);
    return Y.encodeStateAsUpdate(this.ydoc, vector);
  }

  /**
   * Whether a copy with `vector` holds an insertion this copy lacks: some client
   * whose clock there is above the clock here. Deletions are not in a Yjs state
   * vector, so a copy that only lacks a deletion lacks nothing by this test; the
   * collaboration session repairs a lost deletion through its sequence numbers.
   */
  lacks(vector: Uint8Array): boolean {
    const theirs = readStateVector(vector);
    for (const [client, clock] of theirs) if (clock > Y.getState(this.ydoc.store, client)) return true;
    return false;
  }

  referencedHashes(): ReadonlySet<string> {
    const hashes = new Set<string>();
    for (const entry of this.listFiles().values()) if (entry.kind === 'binary') hashes.add(entry.hash);
    for (const v of this.storedVersions()) {
      if (v.label === null) continue;
      for (const e of v.files) if (e.kind === 'binary') hashes.add(e.hash);
    }
    return hashes;
  }

  // --- merge ---

  /**
   * Applies another encoded state of the same project. The state is first
   * decoded on its own and checked (format, settings, project key), so a state
   * that is refused changes nothing. The merge is one Yjs transaction: onChange
   * fires once, before this returns, with exactly the paths it touched.
   */
  merge(state: Uint8Array): void {
    if (this.destroyed) throw new Error('document was destroyed');
    const incoming = decodeChecked(state);
    const theirs = projectKey(incoming);
    incoming.destroy();
    const mine = projectKey(this.ydoc);
    if (theirs !== mine) throw new DifferentProjectError('the state belongs to another project');
    Y.applyUpdate(this.ydoc, state, MERGE_ORIGIN);
  }

  /** The id and Y.Text of the text file at `path`; throws when there is none. */
  textAt(path: string): { id: string; text: Y.Text } {
    const r = this.winner(path);
    if (!r || r.record.kind !== 'text') throw new Error(`no text file at ${path}`);
    return { id: r.id, text: r.record.text };
  }

  /** The path and Y.Text of record `id` while it is the live text file at its path; null otherwise. */
  liveText(id: string): { path: string; text: Y.Text } | null {
    if (this.destroyed) return null;
    const r = this.records.get(id);
    if (r?.kind !== 'text' || this.winner(r.path)?.id !== id) return null;
    return { path: r.path, text: r.text };
  }

  /** The current path of record `id`, or null once it is gone. */
  pathOf(id: string): string | null {
    return this.destroyed ? null : (this.records.get(id)?.path ?? null);
  }

  /** Whether `text` is still the live text of record `id` (not removed, not replaced). */
  isLive(id: string, text: Y.Text): boolean {
    if (this.destroyed) return false;
    const r = this.records.get(id);
    return r?.kind === 'text' && r.text === text;
  }

  get isDestroyed(): boolean {
    return this.destroyed;
  }

  private transact(fn: () => void, origin: symbol = API_ORIGIN): void {
    if (this.destroyed) throw new Error('document was destroyed');
    this.ydoc.transact(fn, origin);
  }

  /** Every well-formed version record, oldest first (by `at`, then id, the same on every copy). */
  private storedVersions(): StoredVersion[] {
    const out: StoredVersion[] = [];
    for (const [id, value] of this.versions) {
      const v = parseVersion(id, value);
      if (v) out.push(v);
    }
    return out.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  private version(id: string): StoredVersion {
    const v = parseVersion(id, this.versions.get(id));
    if (!v) throw new Error(`no version ${id}`);
    return v;
  }

  /** The current file list, by path, with each winning record's id. */
  private currentEntries(): VersionEntry[] {
    const out: VersionEntry[] = [];
    for (const path of [...this.byPath.keys()].sort()) {
      const w = this.winner(path);
      if (!w) continue;
      const r = w.record;
      out.push(r.kind === 'text' ? { path, id: w.id, kind: 'text', encoding: r.encoding } : { path, id: w.id, kind: 'binary', hash: r.hash, size: r.size });
    }
    return out;
  }

  /** Whether settings, the file list (record ids included) and every text are as they were at `v`. */
  private unchangedSince(v: StoredVersion): boolean {
    const s = this.getSettings();
    if (s.name !== v.settings.name || s.mainFile !== v.settings.mainFile || s.engine !== v.settings.engine) return false;
    const now = this.currentEntries();
    const then = [...v.files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    if (now.length !== then.length) return false;
    for (let i = 0; i < now.length; i++) if (!sameEntry(now[i], then[i])) return false;
    const snapshot = Y.decodeSnapshot(v.snapshot);
    for (const e of now) {
      if (e.kind !== 'text') continue;
      const r = this.records.get(e.id);
      if (r?.kind !== 'text') return false;
      if (textAtSnapshot(r.text, snapshot) !== r.text.toString()) return false;
    }
    return true;
  }

  /**
   * The text of every text file of `v`, by record id. A record still in the
   * document is read in place with Y.Text#toDelta(snapshot); the texts of records
   * removed since are read from a copy of the document as it was, made with
   * Y.createDocFromSnapshot. Both need the deleted content, hence `gc: false`.
   */
  private versionTexts(v: StoredVersion): Map<string, string> {
    const out = new Map<string, string>();
    const textEntries = v.files.filter((e) => e.kind === 'text');
    if (textEntries.length === 0) return out;
    const snapshot = Y.decodeSnapshot(v.snapshot);
    const gone: VersionEntry[] = [];
    for (const e of textEntries) {
      const r = this.records.get(e.id);
      if (r?.kind === 'text') out.set(e.id, textAtSnapshot(r.text, snapshot));
      else gone.push(e);
    }
    if (gone.length === 0) return out;
    let past: Y.Doc;
    try {
      past = Y.createDocFromSnapshot(this.ydoc, snapshot, new Y.Doc({ gc: false }));
    } catch (cause) {
      throw new Error(`version ${v.id} cannot be read: this copy lacks part of its history`, { cause });
    }
    try {
      const files = past.getMap('files');
      for (const e of gone) {
        const r = readRecord(files.get(e.id));
        if (r?.kind !== 'text') throw new Error(`version ${v.id} cannot be read: ${e.path} is missing from its snapshot`);
        out.set(e.id, r.text.toString());
      }
    } finally {
      past.destroy();
    }
    return out;
  }

  /** Deletes every record at `path` except `keep`. */
  private dropAt(path: string, keep?: string): void {
    for (const id of [...(this.byPath.get(path) ?? [])]) if (id !== keep) this.files.delete(id);
  }

  private winner(path: string): { id: string; record: FileRecord } | null {
    const ids = this.byPath.get(path);
    if (!ids || ids.size === 0) return null;
    let best = '';
    for (const id of ids) if (id > best) best = id;
    const record = this.records.get(best);
    return record ? { id: best, record } : null;
  }

  private index(id: string, record: FileRecord | null): void {
    const old = this.records.get(id);
    if (old) {
      const set = this.byPath.get(old.path);
      set?.delete(id);
      if (set?.size === 0) this.byPath.delete(old.path);
      this.records.delete(id);
    }
    if (record) {
      this.records.set(id, record);
      const set = this.byPath.get(record.path) ?? new Set<string>();
      set.add(id);
      this.byPath.set(record.path, set);
    }
  }

  private readonly onFilesChanged = (events: Y.YEvent<Y.AbstractType<unknown>>[]): void => {
    const recordChanged = new Set<string>();
    const textChanged = new Set<string>();
    for (const event of events) {
      if (event.target === this.files) {
        for (const id of event.changes.keys.keys()) recordChanged.add(id);
        continue;
      }
      const id = event.path[0];
      if (typeof id !== 'string') continue;
      if (event.target instanceof Y.Text) textChanged.add(id);
      else recordChanged.add(id);
    }
    for (const id of recordChanged) {
      const before = this.records.get(id);
      const after = readRecord(this.files.get(id));
      if (before) this.pendingPaths.add(before.path);
      if (after) this.pendingPaths.add(after.path);
      this.index(id, after);
    }
    for (const id of textChanged) {
      if (recordChanged.has(id)) continue;
      const r = this.records.get(id);
      if (r && this.winner(r.path)?.id === id) this.pendingPaths.add(r.path);
    }
  };

  private readonly onUpdate = (update: Uint8Array, origin: unknown): void => {
    if (this.destroyed || origin === MERGE_ORIGIN || origin === REMOTE_ORIGIN) return;
    for (const listener of [...this.localListeners]) listener(update);
  };

  private readonly onSettingsChanged = (): void => {
    this.pendingSettings = true;
  };

  /** One change event per Yjs transaction, whatever its origin (API, editor, remote peer). */
  private readonly flush = (): void => {
    const paths = this.pendingPaths;
    const settings = this.pendingSettings;
    this.pendingPaths = new Set();
    this.pendingSettings = false;
    if (this.destroyed || (paths.size === 0 && !settings)) return;
    const event = { paths: paths as ReadonlySet<string>, settings };
    for (const listener of [...this.listeners]) listener(event);
  };
}

function info(v: StoredVersion): VersionInfo {
  return { id: v.id, at: v.at, label: v.label, author: v.author };
}

function entryToPlain(e: VersionEntry): Record<string, string | number> {
  return e.kind === 'text'
    ? { path: e.path, id: e.id, kind: 'text', encoding: e.encoding }
    : { path: e.path, id: e.id, kind: 'binary', hash: e.hash, size: e.size };
}

function sameEntry(a: VersionEntry | undefined, b: VersionEntry | undefined): boolean {
  if (!a || !b) return false;
  if (a.path !== b.path || a.id !== b.id) return false;
  if (a.kind === 'text' && b.kind === 'text') return a.encoding === b.encoding;
  if (a.kind === 'binary' && b.kind === 'binary') return a.hash === b.hash && a.size === b.size;
  return false;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseEntry(value: unknown): VersionEntry | null {
  if (!isObject(value)) return null;
  const { path, id, kind } = value;
  if (typeof path !== 'string' || typeof id !== 'string') return null;
  if (kind === 'text') return { path, id, kind, encoding: value.encoding === 'windows-1252' ? 'windows-1252' : 'utf-8' };
  if (kind === 'binary' && typeof value.hash === 'string' && typeof value.size === 'number') {
    return { path, id, kind, hash: value.hash, size: value.size };
  }
  return null;
}

/** A version record, or null when it is not one (a record this code cannot read is skipped, never fatal). */
function parseVersion(id: string, value: unknown): StoredVersion | null {
  if (!(value instanceof Y.Map)) return null;
  const at: unknown = value.get('at');
  const label: unknown = value.get('label');
  const snapshot: unknown = value.get('snapshot');
  const settings: unknown = value.get('settings');
  const files: unknown = value.get('files');
  if (typeof at !== 'number' || (label !== null && typeof label !== 'string') || !(snapshot instanceof Uint8Array)) return null;
  if (!isObject(settings) || !Array.isArray(files)) return null;
  const { name, mainFile } = settings;
  // Total over every engine name an earlier version wrote ('lualatex' is kept as the request it is); any other value skips the version, as before.
  const engine = readEngine(settings.engine)?.setting;
  if (typeof name !== 'string' || typeof mainFile !== 'string' || engine === undefined) return null;
  const entries: VersionEntry[] = [];
  for (const f of files as unknown[]) {
    const e = parseEntry(f);
    if (!e) return null;
    entries.push(e);
  }
  return { id, at, label, author: cutAuthor(value.get('author')), snapshot, settings: { name, mainFile, engine }, files: entries };
}

/** The string content of `ytext` as it was at `snapshot` (Y.Text#toDelta with a snapshot; needs `gc: false`). */
function textAtSnapshot(ytext: Y.Text, snapshot: Y.Snapshot): string {
  const ops: unknown = ytext.toDelta(snapshot);
  let out = '';
  if (Array.isArray(ops)) for (const op of ops as unknown[]) if (isObject(op) && typeof op.insert === 'string') out += op.insert;
  return out;
}

const isHighSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff;

/**
 * Makes `ytext` read `next` by replacing only the part between their common
 * prefix and suffix, so concurrent edits elsewhere in the text survive a merge.
 * The cut never falls inside a surrogate pair: Yjs would turn a split pair into
 * U+FFFD.
 */
function replaceText(ytext: Y.Text, next: string): void {
  const cur = ytext.toString();
  if (cur === next) return;
  let start = 0;
  const max = Math.min(cur.length, next.length);
  while (start < max && cur.charCodeAt(start) === next.charCodeAt(start)) start++;
  if (start > 0 && isHighSurrogate(cur.charCodeAt(start - 1))) start--;
  let end = 0;
  while (end < max - start && cur.charCodeAt(cur.length - 1 - end) === next.charCodeAt(next.length - 1 - end)) end++;
  if (end > 0 && isLowSurrogate(cur.charCodeAt(cur.length - end))) end--;
  const removed = cur.length - start - end;
  const inserted = next.slice(start, next.length - end);
  if (removed > 0) ytext.delete(start, removed);
  if (inserted.length > 0) ytext.insert(start, inserted);
}

/**
 * The project key, which `merge` compares. A document made here since M2 holds a
 * random one in `meta.project`. A document saved before M2 has none; its key is
 * derived from the id (client and clock) of the Yjs item holding `meta.format`,
 * which its `create()` wrote once and nothing rewrites. Every copy of one old
 * project holds that same item, so every device derives the same key, without
 * writing anything; projects created apart have different items. The derived
 * key is never written into the document, so copies that did and did not pass
 * through this code still agree.
 */
export function projectKey(ydoc: Y.Doc): string | null {
  const meta = ydoc.getMap('meta');
  const stored: unknown = meta.get('project');
  if (typeof stored === 'string') return stored;
  const item = meta._map.get('format');
  return item ? `m1:${item.id.client}:${item.id.clock}` : null;
}

/** Applies `state` to a fresh Y.Doc and checks it is one of this module's documents; throws otherwise. */
function decodeChecked(state: Uint8Array): Y.Doc {
  const ydoc = new Y.Doc({ gc: false });
  try {
    Y.applyUpdate(ydoc, state);
    const format: unknown = ydoc.getMap('meta').get('format');
    if (format !== FORMAT) throw new Error(`unsupported format ${String(format)}`);
    readSettings(ydoc.getMap('settings'));
  } catch (cause) {
    ydoc.destroy();
    throw new Error('not a collab-yjs project document', { cause });
  }
  return ydoc;
}

function setEncoding(record: Y.Map<unknown> | undefined, encoding: TextEncoding): void {
  if (encoding === 'utf-8') record?.delete('encoding');
  else record?.set('encoding', encoding);
}

function readSettings(map: Y.Map<unknown>): ProjectSettings {
  const name: unknown = map.get('name');
  const mainFile: unknown = map.get('mainFile');
  // Only read, never rewritten: a project saved with 'lualatex' keeps it (readEngine compiles it with XeLaTeX).
  // A value readEngine does not know makes the settings invalid, as before LuaLaTeX was removed.
  const engine = readEngine(map.get('engine'))?.setting;
  if (typeof name !== 'string' || typeof mainFile !== 'string' || engine === undefined) {
    throw new Error('project document has no valid settings');
  }
  if (!map.has('spellLanguage')) return { name, mainFile, engine };
  const spellLanguage: unknown = map.get('spellLanguage');
  return { name, mainFile, engine, spellLanguage: isSpellLanguage(spellLanguage) ? spellLanguage : null };
}

/** ProjectDocumentPort on one Y.Doc per project. */
export class YjsDocuments implements ProjectDocumentPort {
  create(settings: ProjectSettings): YjsProjectDocument {
    const ydoc = new Y.Doc({ gc: false });
    ydoc.transact(() => {
      const meta = ydoc.getMap('meta');
      meta.set('format', FORMAT);
      meta.set('project', newId() + newId());
      const map = ydoc.getMap('settings');
      map.set('name', settings.name);
      map.set('mainFile', settings.mainFile);
      map.set('engine', settings.engine);
      if (settings.spellLanguage !== undefined) map.set('spellLanguage', isSpellLanguage(settings.spellLanguage) ? settings.spellLanguage : null);
    }, API_ORIGIN);
    return new YjsProjectDocument(ydoc);
  }

  /** Garbage collection is off on the decoded Y.Doc, also for a document saved before M2 (see the layout note). */
  decode(state: Uint8Array): YjsProjectDocument {
    return new YjsProjectDocument(decodeChecked(state));
  }
}
