import * as Y from 'yjs';
import type {
  DocEntry,
  ProjectDocument,
  ProjectDocumentPort,
  ProjectSettings,
  VersionContent,
  VersionInfo,
} from '@core/application';
import type { EngineKind, TextEncoding } from '@core/domain';

/*
 * Layout of the Y.Doc (format 1):
 *
 *   getMap('meta')      format: 1
 *   getMap('settings')  name, mainFile, engine (one key each, so concurrent patches merge)
 *   getMap('files')     file id -> Y.Map record
 *     record            path: string
 *                       kind: 'text'  + text: Y.Text
 *                                     + encoding: 'windows-1252', only for a file
 *                                       that is not UTF-8 (absent means UTF-8, as
 *                                       in every record written before encodings)
 *                       kind: 'binary' + hash: string, size: number
 *
 * Files are keyed by a stable random id, not by path. A rename only rewrites the
 * record's `path`, so the Y.Text, its history and every editor bound to it stay
 * the same object. Two records can claim one path after concurrent edits by two
 * peers; the record with the greatest id wins, the same on every peer.
 */
export const FORMAT = 1;

type Listener = (e: { paths: ReadonlySet<string>; settings: boolean }) => void;

/** Origin of every transaction made through the ProjectDocument API. */
export const API_ORIGIN = Symbol('collab-yjs api');

type FileRecord =
  | { kind: 'text'; path: string; text: Y.Text; encoding: TextEncoding }
  | { kind: 'binary'; path: string; hash: string; size: number };

const ENGINES: readonly EngineKind[] = ['pdflatex', 'xelatex', 'lualatex'];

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

export class YjsProjectDocument implements ProjectDocument {
  readonly ydoc: Y.Doc;
  private readonly files: Y.Map<Y.Map<unknown>>;
  private readonly settings: Y.Map<unknown>;
  private readonly listeners = new Set<Listener>();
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
    for (const [id, value] of this.files) this.index(id, readRecord(value));
    this.files.observeDeep(this.onFilesChanged);
    this.settings.observe(this.onSettingsChanged);
    ydoc.on('afterTransaction', this.flush);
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
    this.files.unobserveDeep(this.onFilesChanged);
    this.settings.unobserve(this.onSettingsChanged);
    this.ydoc.off('afterTransaction', this.flush);
    this.ydoc.destroy();
  }

  // --- versions and merge: M2 Task 1 stubs, implemented by M2 Task 4 ---

  listVersions(): readonly VersionInfo[] {
    throw notImplemented('listVersions');
  }

  createVersion(_at: number, _label?: string): VersionInfo {
    throw notImplemented('createVersion');
  }

  labelVersion(_id: string, _label: string | null): void {
    throw notImplemented('labelVersion');
  }

  readVersion(_id: string): VersionContent {
    throw notImplemented('readVersion');
  }

  restoreVersion(_id: string): void {
    throw notImplemented('restoreVersion');
  }

  merge(_state: Uint8Array): void {
    throw notImplemented('merge');
  }

  referencedHashes(): ReadonlySet<string> {
    throw notImplemented('referencedHashes');
  }

  /** The id and Y.Text of the text file at `path`; throws when there is none. */
  textAt(path: string): { id: string; text: Y.Text } {
    const r = this.winner(path);
    if (!r || r.record.kind !== 'text') throw new Error(`no text file at ${path}`);
    return { id: r.id, text: r.record.text };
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

  private transact(fn: () => void): void {
    if (this.destroyed) throw new Error('document was destroyed');
    this.ydoc.transact(fn, API_ORIGIN);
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

function notImplemented(member: string): Error {
  return new Error(`${member}: not implemented (M2 Task 4)`);
}

function setEncoding(record: Y.Map<unknown> | undefined, encoding: TextEncoding): void {
  if (encoding === 'utf-8') record?.delete('encoding');
  else record?.set('encoding', encoding);
}

function readSettings(map: Y.Map<unknown>): ProjectSettings {
  const name: unknown = map.get('name');
  const mainFile: unknown = map.get('mainFile');
  const engine: unknown = map.get('engine');
  if (typeof name !== 'string' || typeof mainFile !== 'string' || !ENGINES.includes(engine as EngineKind)) {
    throw new Error('project document has no valid settings');
  }
  return { name, mainFile, engine: engine as EngineKind };
}

/** ProjectDocumentPort on one Y.Doc per project. */
export class YjsDocuments implements ProjectDocumentPort {
  create(settings: ProjectSettings): YjsProjectDocument {
    const ydoc = new Y.Doc();
    ydoc.transact(() => {
      ydoc.getMap('meta').set('format', FORMAT);
      const map = ydoc.getMap('settings');
      map.set('name', settings.name);
      map.set('mainFile', settings.mainFile);
      map.set('engine', settings.engine);
    }, API_ORIGIN);
    return new YjsProjectDocument(ydoc);
  }

  decode(state: Uint8Array): YjsProjectDocument {
    const ydoc = new Y.Doc();
    try {
      Y.applyUpdate(ydoc, state);
      const format: unknown = ydoc.getMap('meta').get('format');
      if (format !== FORMAT) throw new Error(`unsupported format ${String(format)}`);
      readSettings(ydoc.getMap('settings'));
    } catch (cause) {
      ydoc.destroy();
      throw new Error('not a collab-yjs project document', { cause });
    }
    return new YjsProjectDocument(ydoc);
  }
}
