import type { TextEncoding } from '@core/domain';
import {
  DifferentProjectError,
  cutAuthor,
  type DocEntry,
  type DocumentPresence,
  type PresencePeer,
  type PresenceUser,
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

/**
 * `id` (M4a): the file's id, kept across renames and edits; a new one when the
 * file is created again or changes kind. Absent in states encoded before M4a:
 * such a slot reads as pathId(path), the same on every copy.
 */
interface Slot { file: Stored; stamp: Stamp; id?: string }
/** A version's file as stored; `id` is absent in versions recorded before M4a. */
type StoredVersionFile =
  | VersionFile
  | { kind: 'text'; text: string; encoding: TextEncoding; id?: undefined }
  | { kind: 'binary'; hash: string; size: number; id?: undefined };
interface StoredVersion {
  id: string;
  at: number;
  label: string | null;
  labelStamp: Stamp;
  /** M4a; absent in versions recorded before. Untrusted: cut on read too. */
  author?: string | null;
  settings: ProjectSettings;
  files: [string, StoredVersionFile][];
}

/** The id of a file in a state or version from before file ids: derived from its path, so files match by path. */
export const pathId = (path: string): string => `path:${path}`;
const slotId = (path: string, slot: Slot): string => slot.id ?? pathId(path);
const fileOfVersion = (path: string, f: StoredVersionFile): VersionFile => ({ ...f, id: f.id ?? pathId(path) }) as VersionFile;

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

/**
 * An update (applyUpdate, onLocalUpdate, updateSince): the slots of a state
 * that changed, each with its stamp. Applying one keeps, per slot, the greater
 * stamp, so updates apply in any order and any number of times.
 */
interface EncodedUpdate {
  u: 1;
  project: string;
  clock: number;
  files: [string, Slot][];
  tombstones: [string, Stamp][];
  settings: [SettingsKey, string, Stamp][];
  versions: StoredVersion[];
}

/** A state vector: the stamp of every slot this copy holds. */
interface EncodedVector {
  sv: 1;
  paths: [string, Stamp][];
  settings: [SettingsKey, Stamp][];
  versions: [string, Stamp][];
}

/** Keys of the slots one local change touched. */
interface Dirty { paths: Set<string>; settings: Set<SettingsKey>; versions: Set<string> }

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

function toVersionFile(f: Stored, id: string): VersionFile {
  return f.kind === 'text' ? { kind: 'text', id, text: f.text, encoding: f.encoding ?? 'utf-8' } : { kind: 'binary', id, hash: f.hash, size: f.size };
}

function fromVersionFile(f: VersionFile): Stored {
  return f.kind === 'text' ? { kind: 'text', text: f.text, encoding: f.encoding } : { kind: 'binary', hash: f.hash, size: f.size };
}

const copyVersion = (v: StoredVersion): StoredVersion => ({ ...v, settings: { ...v.settings }, files: v.files.map(([p, f]) => [p, { ...f }]) });
const versionInfo = (v: StoredVersion): VersionInfo => ({ id: v.id, at: v.at, label: v.label, author: cutAuthor(v.author) });

/** Files equal to `prefix` or under the folder `prefix/`. */
function matching(files: ReadonlyMap<string, unknown>, prefix: string): string[] {
  return [...files.keys()].filter((p) => p === prefix || p.startsWith(`${prefix}/`));
}

const isStamp = (v: unknown): v is Stamp => Array.isArray(v) && v.length === 2 && typeof v[0] === 'number' && typeof v[1] === 'string';
const isPairs = (v: unknown): v is [unknown, unknown][] => Array.isArray(v) && v.every((x) => Array.isArray(x) && x.length === 2 && typeof x[0] === 'string');

function parseJson(bytes: Uint8Array): unknown {
  return JSON.parse(decoder.decode(bytes));
}

/** An update, or throws. */
function parseUpdate(bytes: Uint8Array): EncodedUpdate {
  const u = parseJson(bytes);
  if (
    typeof u !== 'object' || u === null || !('u' in u) || u.u !== 1 ||
    !('project' in u) || typeof u.project !== 'string' || !('clock' in u) || typeof u.clock !== 'number' ||
    !('files' in u) || !isPairs(u.files) || !('tombstones' in u) || !isPairs(u.tombstones) ||
    !('settings' in u) || !Array.isArray(u.settings) || !('versions' in u) || !Array.isArray(u.versions)
  ) {
    throw new Error('not a MemoryProjectDocument update');
  }
  if (!u.tombstones.every(([, s]) => isStamp(s))) throw new Error('not a MemoryProjectDocument update');
  return u as EncodedUpdate;
}

/** A state vector, or throws. */
function parseVector(bytes: Uint8Array): EncodedVector {
  const v = parseJson(bytes);
  if (
    typeof v !== 'object' || v === null || !('sv' in v) || v.sv !== 1 ||
    !('paths' in v) || !isPairs(v.paths) || !('settings' in v) || !isPairs(v.settings) || !('versions' in v) || !isPairs(v.versions)
  ) {
    throw new Error('not a MemoryProjectDocument state vector');
  }
  for (const list of [v.paths, v.settings, v.versions]) if (!list.every(([, s]) => isStamp(s))) throw new Error('not a MemoryProjectDocument state vector');
  return v as EncodedVector;
}

// --- presence ---

/** A peer counts as present for this long after its last update (y-protocols' outdatedTimeout). */
export const PRESENCE_TIMEOUT_MS = 30_000;
/** This copy renews its own presence when it sent nothing for this long, as y-protocols does. */
export const PRESENCE_RENEW_MS = 15_000;
/** How often timeouts and renewals are checked. */
export const PRESENCE_CHECK_MS = 3_000;

interface EncodedPresence { p: 1; id: string; clock: number; user: PresenceUser | null; path: string | null }
interface RemotePresence { clock: number; user: PresenceUser | null; path: string | null; seen: number }

function parsePresence(bytes: Uint8Array): EncodedPresence | null {
  let v: unknown;
  try {
    v = parseJson(bytes);
  } catch {
    return null;
  }
  if (typeof v !== 'object' || v === null || !('p' in v) || v.p !== 1) return null;
  if (!('id' in v) || typeof v.id !== 'string' || v.id === '') return null;
  if (!('clock' in v) || typeof v.clock !== 'number' || !Number.isSafeInteger(v.clock)) return null;
  if (!('path' in v) || (v.path !== null && typeof v.path !== 'string')) return null;
  if (!('user' in v)) return null;
  const user = v.user;
  if (user !== null && (typeof user !== 'object' || !('name' in user) || typeof user.name !== 'string' || !('color' in user) || typeof user.color !== 'string')) return null;
  return {
    p: 1,
    id: v.id,
    clock: v.clock,
    user: user === null ? null : { name: (user as PresenceUser).name, color: (user as PresenceUser).color },
    path: v.path as string | null,
  };
}

/**
 * Presence in memory, with the timing of y-protocols' awareness: a peer that
 * sent nothing for PRESENCE_TIMEOUT_MS is gone (checked every
 * PRESENCE_CHECK_MS, so gone between 30 and 33 s), and this copy renews its own
 * presence after PRESENCE_RENEW_MS without a change, through onLocalUpdate.
 * Time comes from the port's `now` (default Date.now) and timers from
 * setInterval, so fake timers drive both. The interval runs only while this
 * copy has a user or knows a peer, and destroy() clears it.
 */
class MemoryPresence implements DocumentPresence {
  readonly id = uniqueId('presence');
  private user: PresenceUser | null = null;
  private path: string | null = null;
  private clock = 0;
  private lastLocal = 0;
  private readonly remote = new Map<string, RemotePresence>();
  private readonly localListeners = new Set<(bytes: Uint8Array) => void>();
  private readonly peerListeners = new Set<(peers: readonly PresencePeer[]) => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private destroyed = false;

  constructor(private readonly now: () => number) {}

  setUser(user: PresenceUser | null): void {
    if (this.destroyed) return;
    this.user = user ? { name: user.name, color: user.color } : null;
    this.bump();
  }

  /** Test helper standing in for an editor binding: the file this copy's cursor is in. */
  setPath(path: string | null): void {
    if (this.destroyed) return;
    this.path = path;
    if (this.user) this.bump();
  }

  onLocalUpdate(listener: (bytes: Uint8Array) => void): () => void {
    this.localListeners.add(listener);
    return () => {
      this.localListeners.delete(listener);
    };
  }

  snapshot(): Uint8Array | null {
    return this.user ? this.encodeSelf() : null;
  }

  applyRemote(bytes: Uint8Array): void {
    if (this.destroyed) return;
    const p = parsePresence(bytes);
    if (!p || p.id === this.id) return;
    const known = this.remote.get(p.id);
    if (known && p.clock <= known.clock) return;
    const wasShown = known !== undefined && known.user !== null;
    const changed = !known || JSON.stringify([known.user, known.path]) !== JSON.stringify([p.user, p.path]);
    // A null user is kept as a marker until it times out, so an older update cannot bring the peer back.
    this.remote.set(p.id, { clock: p.clock, user: p.user, path: p.path, seen: this.now() });
    if (changed && (wasShown || p.user !== null)) this.emitPeers();
    this.ensureTimer();
  }

  peers(): readonly PresencePeer[] {
    const out: PresencePeer[] = [];
    for (const [id, r] of this.remote) if (r.user) out.push({ id, user: { ...r.user }, path: r.path });
    return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  onPeers(listener: (peers: readonly PresencePeer[]) => void): () => void {
    this.peerListeners.add(listener);
    return () => {
      this.peerListeners.delete(listener);
    };
  }

  destroy(): void {
    this.destroyed = true;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.localListeners.clear();
    this.peerListeners.clear();
    this.remote.clear();
  }

  private bump(): void {
    this.clock++;
    this.lastLocal = this.now();
    const bytes = this.encodeSelf();
    for (const l of [...this.localListeners]) l(bytes);
    this.ensureTimer();
  }

  private encodeSelf(): Uint8Array {
    const p: EncodedPresence = { p: 1, id: this.id, clock: this.clock, user: this.user, path: this.user ? this.path : null };
    return encoder.encode(JSON.stringify(p));
  }

  private ensureTimer(): void {
    if (this.timer !== null || this.destroyed) return;
    if (!this.user && this.remote.size === 0) return;
    this.timer = setInterval(() => this.check(), PRESENCE_CHECK_MS);
  }

  private check(): void {
    const now = this.now();
    let gone = false;
    for (const [id, r] of this.remote) {
      if (now - r.seen < PRESENCE_TIMEOUT_MS) continue;
      this.remote.delete(id);
      if (r.user) gone = true;
    }
    if (gone) this.emitPeers();
    if (this.user && now - this.lastLocal >= PRESENCE_RENEW_MS) this.bump();
    if (!this.user && this.remote.size === 0 && this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private emitPeers(): void {
    const peers = this.peers();
    for (const l of [...this.peerListeners]) l(peers);
  }
}

/**
 * ProjectDocument in memory, with versions, merge, incremental updates and presence.
 *
 * Merge is deliberately simple: whole files, settings keys and version labels,
 * the later write winning (by Lamport stamp), removals included. Two copies that
 * merge each other's states converge, but concurrent edits of one text keep only
 * one of them. Merging inside one text is a property of the CRDT and is tested
 * on the Yjs adapter (libs/collab-yjs), not in the shared contract.
 *
 * Updates are the same merge, slot by slot: an update carries the slots one
 * change touched (onLocalUpdate) or the slots a state vector lacks
 * (updateSince); the state vector lists the stamp of every slot. So updates
 * apply in any order and twice, and lacks() is false exactly when the other
 * copy holds no slot newer than this copy's.
 */
class MemoryProjectDocument implements ProjectDocument {
  readonly presence: MemoryPresence;
  private readonly listeners = new Set<Listener>();
  private readonly localListeners = new Set<(update: Uint8Array) => void>();
  private destroyed = false;
  private readonly actor = uniqueId('actor');
  private versionCount = 0;
  private dirty: Dirty | null = null;

  constructor(
    private readonly project: string,
    private clock: number,
    private settings: ProjectSettings,
    private readonly settingsStamps: Record<SettingsKey, Stamp>,
    private readonly files: Map<string, Slot>,
    private readonly tombstones: Map<string, Stamp>,
    private readonly versions: Map<string, StoredVersion>,
    now: () => number,
  ) {
    this.presence = new MemoryPresence(now);
  }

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
    this.write(path, { kind: 'text', text, encoding }, this.sameKindId(path, 'text'));
    this.emit([path], false);
    this.flushLocal();
  }

  /** Test helper standing in for an editor: replace a text file's content. A local change, so onLocalUpdate fires. */
  setText(path: string, text: string): void {
    const f = this.files.get(path)?.file;
    if (!f || f.kind !== 'text') throw new Error(`no text file at ${path}`);
    this.write(path, { ...f, text }, this.sameKindId(path, 'text'));
    this.emit([path], false);
    this.flushLocal();
  }

  setBinary(path: string, hash: string, size: number): void {
    this.write(path, { kind: 'binary', hash, size }, this.sameKindId(path, 'binary'));
    this.emit([path], false);
    this.flushLocal();
  }

  rename(from: string, to: string): void {
    const moved = matching(this.files, from);
    if (moved.length === 0) throw new Error(`nothing to rename at ${from}`);
    const touched: string[] = [];
    const entries = moved.map((p) => [p, this.files.get(p)] as const);
    for (const [p] of entries) this.erase(p);
    for (const [p, slot] of entries) {
      const next = to + p.slice(from.length);
      if (slot) this.write(next, slot.file, slotId(p, slot));
      touched.push(p, next);
    }
    this.emit(touched, false);
    this.flushLocal();
  }

  remove(path: string): void {
    const removed = matching(this.files, path);
    if (removed.length === 0) return;
    for (const p of removed) this.erase(p);
    this.emit(removed, false);
    this.flushLocal();
  }

  getSettings(): ProjectSettings {
    return { ...this.settings };
  }

  setSettings(patch: Partial<ProjectSettings>): void {
    this.applySettings(patch);
    this.emit([], true);
    this.flushLocal();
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
    this.localListeners.clear();
    this.presence.destroy();
  }

  // --- versions ---

  listVersions(): readonly VersionInfo[] {
    return this.sortedVersions().map(versionInfo);
  }

  createVersion(at: number, label?: string, author?: string): VersionInfo {
    const current = this.content();
    const last = this.sortedVersions().at(-1);
    if (label === undefined && last && sameContent(last, current)) return versionInfo(last);
    const id = `${this.actor}-v${++this.versionCount}`;
    const version: StoredVersion = { id, at, label: label ?? null, labelStamp: this.next(), author: cutAuthor(author), ...current };
    this.versions.set(id, version);
    this.touch().versions.add(id);
    this.flushLocal();
    return versionInfo(version);
  }

  labelVersion(id: string, label: string | null): void {
    const v = this.version(id);
    v.label = label;
    v.labelStamp = this.next();
    this.touch().versions.add(id);
    this.flushLocal();
  }

  readVersion(id: string): VersionContent {
    const v = this.version(id);
    return { settings: { ...v.settings }, files: new Map(v.files.map(([p, f]) => [p, fileOfVersion(p, f)])) };
  }

  restoreVersion(id: string, keep: ReadonlySet<string> = new Set()): void {
    const v = this.version(id);
    // What each path holds afterwards: the version's files, except those kept, and the kept files where they are now.
    const target = new Map<string, { file: Stored; id: string }>();
    for (const [path, f] of v.files) {
      const vf = fileOfVersion(path, f);
      if (!keep.has(vf.id)) target.set(path, { file: fromVersionFile(vf), id: vf.id });
    }
    for (const [path, slot] of this.files) if (keep.has(slotId(path, slot))) target.set(path, { file: slot.file, id: slotId(path, slot) });
    const touched: string[] = [];
    for (const path of [...this.files.keys()]) {
      if (!target.has(path)) {
        this.erase(path);
        touched.push(path);
      }
    }
    for (const [path, wanted] of target) {
      const slot = this.files.get(path);
      if (slot && slotId(path, slot) === wanted.id && sameFile(slot.file, wanted.file)) continue;
      this.write(path, wanted.file, wanted.id);
      touched.push(path);
    }
    const patch: Partial<ProjectSettings> = {};
    for (const key of SETTINGS_KEYS) if (this.settings[key] !== v.settings[key]) Object.assign(patch, { [key]: v.settings[key] });
    const settingsChanged = Object.keys(patch).length > 0;
    if (settingsChanged) this.applySettings(patch);
    if (touched.length > 0 || settingsChanged) this.emit(touched, settingsChanged);
    this.flushLocal();
  }

  restoreVersionFile(id: string, path: string): void {
    const v = this.version(id);
    const stored = v.files.find(([p]) => p === path)?.[1];
    if (!stored) throw new Error(`version ${id} has no file at ${path}`);
    const vf = fileOfVersion(path, stored);
    const wanted = fromVersionFile(vf);
    const touched: string[] = [];
    const now = [...this.files].find(([p, slot]) => slotId(p, slot) === vf.id)?.[0];
    if (now !== undefined && now !== path) {
      this.erase(now);
      touched.push(now);
    }
    const slot = this.files.get(path);
    // Another file at `path` is replaced: write() overwrites its slot.
    if (!slot || slotId(path, slot) !== vf.id || !sameFile(slot.file, wanted)) {
      this.write(path, wanted, vf.id);
      touched.push(path);
    }
    if (touched.length > 0) this.emit(touched, false);
    this.flushLocal();
  }

  fileIds(): ReadonlyMap<string, string> {
    return new Map([...this.files].map(([path, slot]) => [path, slotId(path, slot)]));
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

  // --- merge and updates ---

  merge(state: Uint8Array): void {
    const other = parse(state);
    if (other.v !== 2 || other.project !== this.project) throw new DifferentProjectError('the state belongs to another project');
    this.absorb({
      u: 1,
      project: other.project,
      clock: other.clock,
      files: other.files,
      tombstones: other.tombstones,
      settings: SETTINGS_KEYS.map((key) => [key, other.settings[key], other.settingsStamps[key]]),
      versions: other.versions,
    });
  }

  onLocalUpdate(listener: (update: Uint8Array) => void): () => void {
    this.localListeners.add(listener);
    return () => {
      this.localListeners.delete(listener);
    };
  }

  applyUpdate(update: Uint8Array): void {
    const u = parseUpdate(update);
    if (u.project !== this.project) throw new DifferentProjectError('the update belongs to another project');
    this.absorb(u);
  }

  stateVector(): Uint8Array {
    const vector: EncodedVector = {
      sv: 1,
      paths: [...[...this.files].map(([p, s]): [string, Stamp] => [p, s.stamp]), ...this.tombstones],
      settings: SETTINGS_KEYS.map((key): [SettingsKey, Stamp] => [key, this.settingsStamps[key]]),
      versions: [...this.versions.values()].map((v): [string, Stamp] => [v.id, v.labelStamp]),
    };
    return encoder.encode(JSON.stringify(vector));
  }

  updateSince(vector: Uint8Array): Uint8Array {
    const theirs = parseVector(vector);
    const paths = new Map(theirs.paths);
    const settings = new Map(theirs.settings);
    const versions = new Map(theirs.versions);
    const missing = (mine: Stamp, known: Stamp | undefined): boolean => known === undefined || newer(mine, known);
    const dirty: Dirty = { paths: new Set(), settings: new Set(), versions: new Set() };
    for (const [p, s] of this.files) if (missing(s.stamp, paths.get(p))) dirty.paths.add(p);
    for (const [p, s] of this.tombstones) if (missing(s, paths.get(p))) dirty.paths.add(p);
    for (const key of SETTINGS_KEYS) if (missing(this.settingsStamps[key], settings.get(key))) dirty.settings.add(key);
    for (const v of this.versions.values()) if (missing(v.labelStamp, versions.get(v.id))) dirty.versions.add(v.id);
    return this.encodeUpdate(dirty);
  }

  lacks(vector: Uint8Array): boolean {
    const theirs = parseVector(vector);
    for (const [p, s] of theirs.paths) {
      const mine = this.files.get(p)?.stamp ?? this.tombstones.get(p);
      if (!mine || newer(s, mine)) return true;
    }
    for (const [key, s] of theirs.settings) {
      const mine = SETTINGS_KEYS.includes(key) ? this.settingsStamps[key] : undefined;
      if (!mine || newer(s, mine)) return true;
    }
    for (const [id, s] of theirs.versions) {
      const mine = this.versions.get(id)?.labelStamp;
      if (!mine || newer(s, mine)) return true;
    }
    return false;
  }

  // --- internals ---

  /** Keeps, per slot, the greater stamp of this copy and the update; fires onChange for what changed, never onLocalUpdate. */
  private absorb(other: EncodedUpdate): void {
    this.clock = Math.max(this.clock, other.clock);

    const theirFiles = new Map(other.files);
    const theirTombs = new Map(other.tombstones);
    const touched: string[] = [];
    const paths = new Set([...theirFiles.keys(), ...theirTombs.keys()]);
    for (const path of paths) {
      // The greatest stamp among both sides' file and removal decides.
      const candidates: { stamp: Stamp; file: Stored | null; id?: string }[] = [];
      const mine = this.files.get(path);
      const myTomb = this.tombstones.get(path);
      const theirs = theirFiles.get(path);
      const theirTomb = theirTombs.get(path);
      if (mine) candidates.push({ stamp: mine.stamp, file: mine.file, id: mine.id });
      if (myTomb) candidates.push({ stamp: myTomb, file: null });
      if (theirs) candidates.push({ stamp: theirs.stamp, file: theirs.file, id: theirs.id });
      if (theirTomb) candidates.push({ stamp: theirTomb, file: null });
      let best = candidates[0];
      for (const c of candidates) if (best && newer(c.stamp, best.stamp)) best = c;
      if (!best) continue;
      const before = mine?.file;
      if (best.file) {
        this.files.set(path, best.id === undefined ? { file: { ...best.file }, stamp: best.stamp } : { file: { ...best.file }, stamp: best.stamp, id: best.id });
        this.tombstones.delete(path);
      } else {
        this.files.delete(path);
        this.tombstones.set(path, best.stamp);
      }
      if (!sameFile(before, best.file ?? undefined)) touched.push(path);
    }

    let settingsChanged = false;
    for (const [key, value, theirStamp] of other.settings) {
      if (!SETTINGS_KEYS.includes(key) || !newer(theirStamp, this.settingsStamps[key])) continue;
      this.settingsStamps[key] = theirStamp;
      if (this.settings[key] !== value) {
        this.settings = { ...this.settings, [key]: value };
        settingsChanged = true;
      }
    }

    for (const v of other.versions) {
      const mineV = this.versions.get(v.id);
      if (!mineV) this.versions.set(v.id, copyVersion(v));
      else if (newer(v.labelStamp, mineV.labelStamp)) {
        mineV.label = v.label;
        mineV.labelStamp = v.labelStamp;
      }
    }

    if (touched.length > 0 || settingsChanged) this.emit(touched, settingsChanged);
  }

  private encodeUpdate(dirty: Dirty): Uint8Array {
    const update: EncodedUpdate = {
      u: 1,
      project: this.project,
      clock: this.clock,
      files: [],
      tombstones: [],
      settings: [],
      versions: [],
    };
    for (const p of dirty.paths) {
      const slot = this.files.get(p);
      const tomb = this.tombstones.get(p);
      if (slot) update.files.push([p, slot]);
      else if (tomb) update.tombstones.push([p, tomb]);
    }
    for (const key of dirty.settings) update.settings.push([key, this.settings[key], this.settingsStamps[key]]);
    for (const id of dirty.versions) {
      const v = this.versions.get(id);
      if (v) update.versions.push(v);
    }
    return encoder.encode(JSON.stringify(update));
  }

  private touch(): Dirty {
    this.dirty ??= { paths: new Set(), settings: new Set(), versions: new Set() };
    return this.dirty;
  }

  /** Sends what the local change just made touched to onLocalUpdate, as one update. */
  private flushLocal(): void {
    const dirty = this.dirty;
    this.dirty = null;
    if (!dirty || this.destroyed || this.localListeners.size === 0) return;
    if (dirty.paths.size === 0 && dirty.settings.size === 0 && dirty.versions.size === 0) return;
    const update = this.encodeUpdate(dirty);
    for (const listener of [...this.localListeners]) listener(update);
  }

  private next(): Stamp {
    this.clock++;
    return [this.clock, this.actor];
  }

  /** `id`: the file's id; a new one when absent. */
  private write(path: string, file: Stored, id: string = uniqueId('file')): void {
    this.files.set(path, { file, stamp: this.next(), id });
    this.tombstones.delete(path);
    this.touch().paths.add(path);
  }

  private erase(path: string): void {
    this.files.delete(path);
    this.tombstones.set(path, this.next());
    this.touch().paths.add(path);
  }

  /** The id of the file at `path` when it is of that kind (an edit keeps it); undefined otherwise (a new file). */
  private sameKindId(path: string, kind: Stored['kind']): string | undefined {
    const slot = this.files.get(path);
    return slot && slot.file.kind === kind ? slotId(path, slot) : undefined;
  }

  private applySettings(patch: Partial<ProjectSettings>): void {
    this.settings = { ...this.settings, ...patch };
    for (const key of SETTINGS_KEYS) {
      if (patch[key] === undefined) continue;
      this.settingsStamps[key] = this.next();
      this.touch().settings.add(key);
    }
  }

  private content(): { settings: ProjectSettings; files: [string, VersionFile][] } {
    const files = [...this.files].map(([p, slot]): [string, VersionFile] => [p, toVersionFile(slot.file, slotId(p, slot))]);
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

/** Same settings and files, file ids included (the Yjs adapter compares record ids too), whatever the key order. */
function sameContent(v: StoredVersion, c: { settings: ProjectSettings; files: [string, VersionFile][] }): boolean {
  const canon = (settings: ProjectSettings, files: readonly [string, StoredVersionFile][]): string =>
    JSON.stringify([
      [settings.name, settings.mainFile, settings.engine],
      files
        .map(([p, f]) => {
          const vf = fileOfVersion(p, f);
          return [p, vf.id, vf.kind === 'text' ? ['text', vf.text, vf.encoding] : ['binary', vf.hash, vf.size]] as const;
        })
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    ]);
  return canon(v.settings, v.files) === canon(c.settings, c.files);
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

export interface MemoryProjectDocumentPortOptions {
  /** Clock of presence timeouts. Default Date.now (which fake timers control). */
  now?: () => number;
}

/** ProjectDocumentPort in memory; encode() is JSON. The real adapter is libs/collab-yjs. */
export class MemoryProjectDocumentPort implements ProjectDocumentPort {
  private readonly now: () => number;

  constructor(options: MemoryProjectDocumentPortOptions = {}) {
    this.now = options.now ?? (() => Date.now());
  }

  create(settings: ProjectSettings): MemoryProjectDocument {
    return new MemoryProjectDocument(uniqueId('project'), 0, { ...settings }, initialStamps(), new Map(), new Map(), new Map(), this.now);
  }

  decode(state: Uint8Array): MemoryProjectDocument {
    const s = parse(state);
    if (s.v === 1) {
      // An M1 state has no project key: it gets a new one, so it merges with nothing but its own copies.
      const files = new Map(s.files.map(([p, file]): [string, Slot] => [p, { file, stamp: INITIAL }]));
      return new MemoryProjectDocument(uniqueId('project'), 0, { ...s.settings }, initialStamps(), files, new Map(), new Map(), this.now);
    }
    return new MemoryProjectDocument(
      s.project,
      s.clock,
      { ...s.settings },
      { ...s.settingsStamps },
      new Map(s.files.map(([p, slot]): [string, Slot] => [p, slot.id === undefined ? { file: { ...slot.file }, stamp: slot.stamp } : { file: { ...slot.file }, stamp: slot.stamp, id: slot.id }])),
      new Map(s.tombstones),
      new Map(s.versions.map((v) => [v.id, copyVersion(v)])),
      this.now,
    );
  }
}

export type { MemoryProjectDocument, MemoryPresence };
