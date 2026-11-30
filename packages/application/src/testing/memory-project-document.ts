import type { TextEncoding } from '@core/domain';
import {
  DifferentProjectError,
  type DocEntry,
  type ProjectDocument,
  type ProjectDocumentPort,
  type ProjectSettings,
  type VersionContent,
  type VersionFile,
  type VersionInfo,
} from '../ports/project-document';

/** `encoding` is absent in states encoded before encodings existed: UTF-8. */
type Stored = { kind: 'text'; text: string; encoding?: TextEncoding } | { kind: 'binary'; hash: string; size: number };
type Listener = (e: { paths: ReadonlySet<string>; settings: boolean }) => void;

/**
 * A Lamport stamp: [clock, actor]. Every write of a file, a removal, a settings
 * key and a version label carries one; merge keeps the greatest. Actors are
 * unique per document instance, so two stamps never tie on different content.
 */
type Stamp = readonly [number, string];
type SettingsKey = keyof ProjectSettings;
const SETTINGS_KEYS: readonly SettingsKey[] = ['name', 'mainFile', 'engine'];

interface Slot { file: Stored; stamp: Stamp }
interface StoredVersion {
  id: string;
  at: number;
  label: string | null;
  labelStamp: Stamp;
  settings: ProjectSettings;
  files: [string, VersionFile][];
}

/** State format 2 (format 1, from M1, had only settings and files). */
interface EncodedV2 {
  v: 2;
  project: string;
  clock: number;
  settings: ProjectSettings;
  settingsStamps: Record<SettingsKey, Stamp>;
  files: [string, Slot][];
  tombstones: [string, Stamp][];
  versions: StoredVersion[];
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();
let instances = 0;

function uniqueId(prefix: string): string {
  instances++;
  return `${prefix}-${instances.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function newer(a: Stamp, b: Stamp): boolean {
  return a[0] !== b[0] ? a[0] > b[0] : a[1] > b[1];
}

function sameFile(a: Stored | undefined, b: Stored | undefined): boolean {
  if (!a || !b) return a === b;
  if (a.kind === 'text' && b.kind === 'text') return a.text === b.text && (a.encoding ?? 'utf-8') === (b.encoding ?? 'utf-8');
  if (a.kind === 'binary' && b.kind === 'binary') return a.hash === b.hash && a.size === b.size;
  return false;
}

function toVersionFile(f: Stored): VersionFile {
  return f.kind === 'text' ? { kind: 'text', text: f.text, encoding: f.encoding ?? 'utf-8' } : { kind: 'binary', hash: f.hash, size: f.size };
}

function fromVersionFile(f: VersionFile): Stored {
  return f.kind === 'text' ? { kind: 'text', text: f.text, encoding: f.encoding } : { kind: 'binary', hash: f.hash, size: f.size };
}

/** Files equal to `prefix` or under the folder `prefix/`. */
function matching(files: ReadonlyMap<string, unknown>, prefix: string): string[] {
  return [...files.keys()].filter((p) => p === prefix || p.startsWith(`${prefix}/`));
}

/**
 * ProjectDocument in memory, with versions and merge.
 *
 * Merge is deliberately simple: whole files, settings keys and version labels,
 * the later write winning (by Lamport stamp), removals included. Two copies that
 * merge each other's states converge, but concurrent edits of one text keep only
 * one of them. Merging inside one text is a property of the CRDT and is tested
 * on the Yjs adapter (libs/collab-yjs), not in the shared contract.
 */
class MemoryProjectDocument implements ProjectDocument {
  private readonly listeners = new Set<Listener>();
  private destroyed = false;
  private readonly actor = uniqueId('actor');
  private versionCount = 0;

  constructor(
    private readonly project: string,
    private clock: number,
    private settings: ProjectSettings,
    private readonly settingsStamps: Record<SettingsKey, Stamp>,
    private readonly files: Map<string, Slot>,
    private readonly tombstones: Map<string, Stamp>,
    private readonly versions: Map<string, StoredVersion>,
  ) {}

  listFiles(): ReadonlyMap<string, DocEntry> {
    return new Map(
      [...this.files].map(([path, { file: f }]): [string, DocEntry] => [
        path,
        f.kind === 'text' ? { kind: 'text', encoding: f.encoding ?? 'utf-8' } : { kind: 'binary', hash: f.hash, size: f.size },
      ]),
    );
  }

  readText(path: string): string {
    const f = this.files.get(path)?.file;
    if (!f || f.kind !== 'text') throw new Error(`no text file at ${path}`);
    return f.text;
  }

  createText(path: string, text: string, encoding: TextEncoding = 'utf-8'): void {
    this.write(path, { kind: 'text', text, encoding });
    this.emit([path], false);
  }

  /** Test helper standing in for an editor: replace a text file's content. */
  setText(path: string, text: string): void {
    const f = this.files.get(path)?.file;
    if (!f || f.kind !== 'text') throw new Error(`no text file at ${path}`);
    this.write(path, { ...f, text });
    this.emit([path], false);
  }

  setBinary(path: string, hash: string, size: number): void {
    this.write(path, { kind: 'binary', hash, size });
    this.emit([path], false);
  }

  rename(from: string, to: string): void {
    const moved = matching(this.files, from);
    if (moved.length === 0) throw new Error(`nothing to rename at ${from}`);
    const touched: string[] = [];
    const entries = moved.map((p) => [p, this.files.get(p)?.file] as const);
    for (const [p] of entries) this.erase(p);
    for (const [p, f] of entries) {
      const next = to + p.slice(from.length);
      if (f) this.write(next, f);
      touched.push(p, next);
    }
    this.emit(touched, false);
  }

  remove(path: string): void {
    const removed = matching(this.files, path);
    if (removed.length === 0) return;
    for (const p of removed) this.erase(p);
    this.emit(removed, false);
  }

  getSettings(): ProjectSettings {
    return { ...this.settings };
  }

  setSettings(patch: Partial<ProjectSettings>): void {
    this.applySettings(patch);
    this.emit([], true);
  }

  onChange(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  encode(): Uint8Array {
    const state: EncodedV2 = {
      v: 2,
      project: this.project,
      clock: this.clock,
      settings: this.settings,
      settingsStamps: this.settingsStamps,
      files: [...this.files],
      tombstones: [...this.tombstones],
      versions: [...this.versions.values()],
    };
    return encoder.encode(JSON.stringify(state));
  }

  destroy(): void {
    this.destroyed = true;
    this.listeners.clear();
  }

  // --- versions ---

  listVersions(): readonly VersionInfo[] {
    return this.sortedVersions().map(({ id, at, label }) => ({ id, at, label }));
  }

  createVersion(at: number, label?: string): VersionInfo {
    const current = this.content();
    const last = this.sortedVersions().at(-1);
    if (label === undefined && last && sameContent(last, current)) return { id: last.id, at: last.at, label: last.label };
    const id = `${this.actor}-v${++this.versionCount}`;
    const version: StoredVersion = { id, at, label: label ?? null, labelStamp: this.next(), ...current };
    this.versions.set(id, version);
    return { id, at, label: version.label };
  }

  labelVersion(id: string, label: string | null): void {
    const v = this.version(id);
    v.label = label;
    v.labelStamp = this.next();
  }

  readVersion(id: string): VersionContent {
    const v = this.version(id);
    return { settings: { ...v.settings }, files: new Map(v.files.map(([p, f]) => [p, { ...f }])) };
  }

  restoreVersion(id: string): void {
    const v = this.version(id);
    const target = new Map(v.files);
    const touched: string[] = [];
    for (const path of [...this.files.keys()]) {
      if (!target.has(path)) {
        this.erase(path);
        touched.push(path);
      }
    }
    for (const [path, f] of target) {
      const wanted = fromVersionFile(f);
      if (sameFile(this.files.get(path)?.file, wanted)) continue;
      this.write(path, wanted);
      touched.push(path);
    }
    const patch: Partial<ProjectSettings> = {};
    for (const key of SETTINGS_KEYS) if (this.settings[key] !== v.settings[key]) Object.assign(patch, { [key]: v.settings[key] });
    const settingsChanged = Object.keys(patch).length > 0;
    if (settingsChanged) this.applySettings(patch);
    if (touched.length > 0 || settingsChanged) this.emit(touched, settingsChanged);
  }

  referencedHashes(): ReadonlySet<string> {
    const hashes = new Set<string>();
    for (const { file } of this.files.values()) if (file.kind === 'binary') hashes.add(file.hash);
    for (const v of this.versions.values()) {
      if (v.label === null) continue;
      for (const [, f] of v.files) if (f.kind === 'binary') hashes.add(f.hash);
    }
    return hashes;
  }

  // --- merge ---

  merge(state: Uint8Array): void {
    const other = parse(state);
    if (other.v !== 2 || other.project !== this.project) throw new DifferentProjectError('the state belongs to another project');
    this.clock = Math.max(this.clock, other.clock);

    const theirFiles = new Map(other.files);
    const theirTombs = new Map(other.tombstones);
    const touched: string[] = [];
    const paths = new Set([...this.files.keys(), ...this.tombstones.keys(), ...theirFiles.keys(), ...theirTombs.keys()]);
    for (const path of paths) {
      // The greatest stamp among both sides' file and removal decides.
      const candidates: { stamp: Stamp; file: Stored | null }[] = [];
      const mine = this.files.get(path);
      const myTomb = this.tombstones.get(path);
      const theirs = theirFiles.get(path);
      const theirTomb = theirTombs.get(path);
      if (mine) candidates.push({ stamp: mine.stamp, file: mine.file });
      if (myTomb) candidates.push({ stamp: myTomb, file: null });
      if (theirs) candidates.push({ stamp: theirs.stamp, file: theirs.file });
      if (theirTomb) candidates.push({ stamp: theirTomb, file: null });
      let best = candidates[0];
      for (const c of candidates) if (best && newer(c.stamp, best.stamp)) best = c;
      if (!best) continue;
      const before = mine?.file;
      if (best.file) {
        this.files.set(path, { file: best.file, stamp: best.stamp });
        this.tombstones.delete(path);
      } else {
        this.files.delete(path);
        this.tombstones.set(path, best.stamp);
      }
      if (!sameFile(before, best.file ?? undefined)) touched.push(path);
    }

    let settingsChanged = false;
    for (const key of SETTINGS_KEYS) {
      const theirStamp = other.settingsStamps[key];
      if (!newer(theirStamp, this.settingsStamps[key])) continue;
      this.settingsStamps[key] = theirStamp;
      if (this.settings[key] !== other.settings[key]) {
        this.settings = { ...this.settings, [key]: other.settings[key] };
        settingsChanged = true;
      }
    }

    for (const v of other.versions) {
      const mineV = this.versions.get(v.id);
      if (!mineV) this.versions.set(v.id, { ...v, settings: { ...v.settings }, files: v.files.map(([p, f]) => [p, { ...f }]) });
      else if (newer(v.labelStamp, mineV.labelStamp)) {
        mineV.label = v.label;
        mineV.labelStamp = v.labelStamp;
      }
    }

    if (touched.length > 0 || settingsChanged) this.emit(touched, settingsChanged);
  }

  // --- internals ---

  private next(): Stamp {
    this.clock++;
    return [this.clock, this.actor];
  }

  private write(path: string, file: Stored): void {
    this.files.set(path, { file, stamp: this.next() });
    this.tombstones.delete(path);
  }

  private erase(path: string): void {
    this.files.delete(path);
    this.tombstones.set(path, this.next());
  }

  private applySettings(patch: Partial<ProjectSettings>): void {
    this.settings = { ...this.settings, ...patch };
    for (const key of SETTINGS_KEYS) if (patch[key] !== undefined) this.settingsStamps[key] = this.next();
  }

  private content(): { settings: ProjectSettings; files: [string, VersionFile][] } {
    const files = [...this.files].map(([p, { file }]): [string, VersionFile] => [p, toVersionFile(file)]);
    files.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return { settings: { ...this.settings }, files };
  }

  private version(id: string): StoredVersion {
    const v = this.versions.get(id);
    if (!v) throw new Error(`no version ${id}`);
    return v;
  }

  private sortedVersions(): StoredVersion[] {
    return [...this.versions.values()].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  private emit(paths: readonly string[], settings: boolean): void {
    if (this.destroyed) return;
    const event = { paths: new Set(paths), settings };
    for (const listener of [...this.listeners]) listener(event);
  }
}

function sameContent(v: StoredVersion, c: { settings: ProjectSettings; files: [string, VersionFile][] }): boolean {
  return JSON.stringify([v.settings, [...v.files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))]) === JSON.stringify([c.settings, c.files]);
}

const INITIAL: Stamp = [0, ''];
const initialStamps = (): Record<SettingsKey, Stamp> => ({ name: INITIAL, mainFile: INITIAL, engine: INITIAL });

/** A v1 state (M1) or a v2 state; throws for anything else. */
function parse(state: Uint8Array): EncodedV2 | { v: 1; settings: ProjectSettings; files: [string, Stored][] } {
  const parsed: unknown = JSON.parse(decoder.decode(state));
  if (typeof parsed !== 'object' || parsed === null || !('v' in parsed) || !('settings' in parsed) || !('files' in parsed) || !Array.isArray(parsed.files)) {
    throw new Error('not a MemoryProjectDocument state');
  }
  if (parsed.v === 1) return parsed as { v: 1; settings: ProjectSettings; files: [string, Stored][] };
  if (parsed.v === 2 && 'project' in parsed && typeof parsed.project === 'string') return parsed as EncodedV2;
  throw new Error('not a MemoryProjectDocument state');
}

/** ProjectDocumentPort in memory; encode() is JSON. The real adapter is libs/collab-yjs. */
export class MemoryProjectDocumentPort implements ProjectDocumentPort {
  create(settings: ProjectSettings): MemoryProjectDocument {
    return new MemoryProjectDocument(uniqueId('project'), 0, { ...settings }, initialStamps(), new Map(), new Map(), new Map());
  }

  decode(state: Uint8Array): MemoryProjectDocument {
    const s = parse(state);
    if (s.v === 1) {
      // An M1 state has no project key: it gets a new one, so it merges with nothing but its own copies.
      const files = new Map(s.files.map(([p, file]): [string, Slot] => [p, { file, stamp: INITIAL }]));
      return new MemoryProjectDocument(uniqueId('project'), 0, { ...s.settings }, initialStamps(), files, new Map(), new Map());
    }
    return new MemoryProjectDocument(
      s.project,
      s.clock,
      { ...s.settings },
      { ...s.settingsStamps },
      new Map(s.files.map(([p, slot]) => [p, { file: { ...slot.file }, stamp: slot.stamp }])),
      new Map(s.tombstones),
      new Map(s.versions.map((v) => [v.id, { ...v, settings: { ...v.settings }, files: v.files.map(([p, f]) => [p, { ...f }]) }])),
    );
  }
}

export type { MemoryProjectDocument };
