import type { TextEncoding } from '@core/domain';
import {
  DifferentProjectError,
  cutAuthor,
  readFileLink,
  sameFileLink,
  type DocEntry,
  type FileLink,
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
import { isSpellLanguage } from '../../features/spelling/spell-check-port';
import { derive, editEls, smallestEdit, visibleText, type El } from './memory-anchors';
import { MemoryReview, fileOfValue, parseReviewValue, type ReviewValue } from './memory-review';

/**
 * `encoding` is absent in states encoded before encodings existed: UTF-8.
 * `seq` (M4b): the anchored text (memory-anchors.ts), kept once a file has
 * review records; absent, it is derived from the text and the slot's stamp,
 * the same on every copy.
 */
type Stored = { kind: 'text'; text: string; encoding?: TextEncoding; seq?: El[] } | { kind: 'binary'; hash: string; size: number };
type Listener = (e: { paths: ReadonlySet<string>; settings: boolean }) => void;

/**
 * A Lamport stamp: [clock, actor]. Every write of a file, a removal, a settings
 * key and a version label carries one; merge keeps the greatest. Actors are
 * unique per document instance, so two stamps never tie on different content.
 */
type Stamp = readonly [number, string];
type SettingsKey = keyof ProjectSettings;
/** spellLanguage (M4f): absent in states and updates from before; its stamp then is INITIAL. */
const SETTINGS_KEYS: readonly SettingsKey[] = ['name', 'mainFile', 'engine', 'spellLanguage'];
/** The settings that are content: a version differs by them, and restoring one brings them back (not spellLanguage, a preference). */
const CONTENT_KEYS: readonly SettingsKey[] = ['name', 'mainFile', 'engine'];
type SettingValue = ProjectSettings[SettingsKey];
/** A settings value from another copy, or undefined when it is not one this key takes (a spellLanguage that is no language reads as null). */
function settingFrom(key: SettingsKey, value: unknown): SettingValue {
  if (key === 'spellLanguage') return isSpellLanguage(value) ? value : null;
  return value as SettingValue;
}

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

/** A review record (memory-review.ts); `v` null: removed, which beats any write. */
interface ReviewSlot { v: ReviewValue | null; stamp: Stamp }

/** Whether review slot `a` wins over `b`: a removal over a write, else the greater stamp. */
function beats(a: { v: unknown; stamp: Stamp }, b: { v: unknown; stamp: Stamp }): boolean {
  if ((a.v === null) !== (b.v === null)) return a.v === null;
  return newer(a.stamp, b.stamp);
}

/** A file's link (M4c), by file id; `v` null: unlinked. The greater stamp wins, whole. */
interface LinkSlot { v: FileLink | null; stamp: Stamp }

/** State format 2 (format 1, from M1, had only settings and files). `review` (M4b) and `links` (M4c) are absent in states encoded before. */
interface EncodedV2 {
  v: 2;
  project: string;
  clock: number;
  settings: ProjectSettings;
  settingsStamps: Record<SettingsKey, Stamp>;
  files: [string, Slot][];
  tombstones: [string, Stamp][];
  versions: StoredVersion[];
  review?: [string, ReviewSlot][];
  links?: [string, LinkSlot][];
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
  settings: [SettingsKey, SettingValue, Stamp][];
  versions: StoredVersion[];
  review?: [string, ReviewSlot][];
  links?: [string, LinkSlot][];
}

/** A state vector: the stamp of every slot this copy holds. `review`: key, stamp, 1 for a removal. */
interface EncodedVector {
  sv: 1;
  paths: [string, Stamp][];
  settings: [SettingsKey, Stamp][];
  versions: [string, Stamp][];
  review?: [string, Stamp, 0 | 1][];
  links?: [string, Stamp][];
}

/** Keys of the slots one local change touched. */
interface Dirty { paths: Set<string>; settings: Set<SettingsKey>; versions: Set<string>; review: Set<string>; links: Set<string> }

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
  if ('review' in u && u.review !== undefined && !isReviewSlots(u.review)) throw new Error('not a MemoryProjectDocument update');
  if ('links' in u && u.links !== undefined && !isLinkSlots(u.links)) throw new Error('not a MemoryProjectDocument update');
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
  if ('review' in v && v.review !== undefined && !(Array.isArray(v.review) && v.review.every((x) => Array.isArray(x) && typeof x[0] === 'string' && isStamp(x[1])))) {
    throw new Error('not a MemoryProjectDocument state vector');
  }
  if ('links' in v && v.links !== undefined && !(isPairs(v.links) && v.links.every(([, s]) => isStamp(s)))) throw new Error('not a MemoryProjectDocument state vector');
  return v as EncodedVector;
}

const isReviewSlots = (v: unknown): v is [string, ReviewSlot][] =>
  isPairs(v) && v.every(([, slot]) => typeof slot === 'object' && slot !== null && 'stamp' in slot && isStamp(slot.stamp) && 'v' in slot);

/** Review slots as read from a state or an update: values checked, unreadable ones dropped. */
function readReviewSlots(list: readonly [string, ReviewSlot][] | undefined): [string, ReviewSlot][] {
  const out: [string, ReviewSlot][] = [];
  for (const [key, slot] of list ?? []) {
    const v = slot.v === null ? null : parseReviewValue(slot.v);
    if (slot.v !== null && v === null) continue;
    out.push([key, { v, stamp: slot.stamp }]);
  }
  return out;
}

const isLinkSlots = (v: unknown): v is [string, LinkSlot][] =>
  isPairs(v) && v.every(([, slot]) => typeof slot === 'object' && slot !== null && 'stamp' in slot && isStamp(slot.stamp) && 'v' in slot);

/** Link slots as read from a state or an update: a value that is no link reads as unlinked. */
function readLinkSlots(list: unknown): [string, LinkSlot][] {
  if (!isLinkSlots(list)) return [];
  return list.map(([id, slot]) => [id, { v: slot.v === null ? null : readFileLink(slot.v), stamp: slot.stamp }]);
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
  readonly review: MemoryReview;
  private readonly listeners = new Set<Listener>();
  private readonly localListeners = new Set<(update: Uint8Array) => void>();
  private destroyed = false;
  private readonly actor = uniqueId('actor');
  private versionCount = 0;
  private dirty: Dirty | null = null;
  /** The last editText of each file (by file id), so record() finds the characters it removed. */
  private readonly lastEdits = new Map<string, { from: number; removed: string; inserted: string; ids: readonly string[] }>();
  /** Ids of files erased by the local change in progress; their review records go with them unless written again. */
  private readonly erased = new Set<string>();
  private readonly charPrefix = `${uniqueId('e')}.`;
  private chars = 0;

  constructor(
    private readonly project: string,
    private clock: number,
    private settings: ProjectSettings,
    private readonly settingsStamps: Record<SettingsKey, Stamp>,
    private readonly files: Map<string, Slot>,
    private readonly tombstones: Map<string, Stamp>,
    private readonly versions: Map<string, StoredVersion>,
    now: () => number,
    private readonly reviewSlots: Map<string, ReviewSlot> = new Map(),
    private readonly links: Map<string, LinkSlot> = new Map(),
  ) {
    this.presence = new MemoryPresence(now);
    this.review = new MemoryReview({
      textFile: (path) => {
        const slot = this.files.get(path);
        return slot && slot.file.kind === 'text' ? { id: slotId(path, slot), els: this.elsOf(slot) } : null;
      },
      fileById: (id) => {
        for (const [path, slot] of this.files) if (slot.file.kind === 'text' && slotId(path, slot) === id) return { path, els: this.elsOf(slot) };
        return null;
      },
      writeEls: (path, els) => {
        const slot = this.files.get(path);
        if (!slot || slot.file.kind !== 'text') throw new Error(`no text file at ${path}`);
        this.write(path, { kind: 'text', text: visibleText(els), encoding: slot.file.encoding ?? 'utf-8', seq: [...els] }, slotId(path, slot));
      },
      lastRemoved: (fileId, edit) => {
        const last = this.lastEdits.get(fileId);
        return last && last.from === edit.from && last.removed === edit.removed && last.inserted === edit.inserted ? last.ids : null;
      },
      read: (key) => this.reviewSlots.get(key)?.v,
      keys: () => [...this.reviewSlots.keys()],
      put: (key, value) => this.putReview(key, value),
      newId: (prefix) => (prefix === 'char' ? this.charId() : uniqueId(prefix)),
      textChanged: (paths) => {
        if (paths.length > 0) this.emit(paths, false);
      },
      flush: () => this.flushLocal(),
    });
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

  fileLinks(): ReadonlyMap<string, FileLink> {
    const out = new Map<string, FileLink>();
    for (const [path, slot] of this.files) {
      const link = slot.file.kind === 'text' ? this.links.get(slotId(path, slot))?.v : null;
      if (link) out.set(path, { ...link });
    }
    return out;
  }

  setFileLink(path: string, link: FileLink | null, text?: string): void {
    const checked = link === null ? null : readFileLink(link);
    if (link !== null && checked === null) throw new Error('not a file link');
    const slot = this.files.get(path);
    if (slot?.file.kind === 'binary') throw new Error(`${path} is a binary file`);
    if (!slot && text === undefined) throw new Error(`no text file at ${path}`);
    const current = slot ? (this.links.get(slotId(path, slot))?.v ?? null) : null;
    const textChanged = text !== undefined && (!slot || slot.file.kind !== 'text' || slot.file.text !== text || (slot.file.encoding ?? 'utf-8') !== 'utf-8');
    const linkChanged = !sameFileLink(current, checked);
    if (!textChanged && !linkChanged) return;
    if (textChanged) {
      this.write(path, slot ? this.textAfter(path, text, 'utf-8', 'smallest') : { kind: 'text', text, encoding: 'utf-8' }, slot ? slotId(path, slot) : undefined);
    }
    const now = this.files.get(path);
    if (linkChanged && now) this.putLink(slotId(path, now), checked);
    this.emit([path], false);
    this.flushLocal();
  }

  /** Replacing the text of a text file deletes all of it and inserts the new text, as the Yjs adapter does: anchors collapse. */
  createText(path: string, text: string, encoding: TextEncoding = 'utf-8'): void {
    const id = this.sameKindId(path, 'text');
    this.write(path, id === undefined ? { kind: 'text', text, encoding } : this.textAfter(path, text, encoding, 'replace'), id);
    this.emit([path], false);
    this.flushLocal();
  }

  /** Test helper standing in for an editor: replace a text file's content (by its smallest replacement). A local change, so onLocalUpdate fires. */
  setText(path: string, text: string): void {
    const f = this.files.get(path)?.file;
    if (!f || f.kind !== 'text') throw new Error(`no text file at ${path}`);
    this.write(path, this.textAfter(path, text, f.encoding ?? 'utf-8', 'smallest'), this.sameKindId(path, 'text'));
    this.emit([path], false);
    this.flushLocal();
  }

  /**
   * Test helper standing in for an editor: `removedLength` characters at
   * `from` replaced by `inserted`, as one local change. Review anchors move as
   * with Yjs; DocumentReview.record() then finds the removed characters.
   */
  editText(path: string, from: number, removedLength: number, inserted: string): void {
    const slot = this.files.get(path);
    if (!slot || slot.file.kind !== 'text') throw new Error(`no text file at ${path}`);
    const old = slot.file.text;
    if (from < 0 || removedLength < 0 || from + removedLength > old.length) throw new Error(`edit outside ${path}`);
    const id = slotId(path, slot);
    const { els, removed } = editEls(this.elsOf(slot), from, removedLength, inserted, () => this.charId());
    this.write(path, { kind: 'text', text: visibleText(els), encoding: slot.file.encoding ?? 'utf-8', seq: els }, id);
    this.lastEdits.set(id, { from, removed: old.slice(from, from + removedLength), inserted, ids: removed });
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
      // The anchored text moves with the file (its derived ids depend on the old stamp).
      if (slot) this.write(next, this.anchored(slotId(p, slot), slot) ? { ...slot.file, seq: this.elsOf(slot) } as Stored : slot.file, slotId(p, slot));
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
      review: [...this.reviewSlots],
      links: [...this.links],
    };
    return encoder.encode(JSON.stringify(state));
  }

  destroy(): void {
    this.destroyed = true;
    this.listeners.clear();
    this.localListeners.clear();
    this.presence.destroy();
    this.review.destroy();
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
      this.write(path, this.restored(path, wanted.file, wanted.id), wanted.id);
      touched.push(path);
    }
    const patch: Partial<ProjectSettings> = {};
    for (const key of CONTENT_KEYS) if (this.settings[key] !== v.settings[key]) Object.assign(patch, { [key]: v.settings[key] });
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
      this.write(path, this.restored(path, wanted, vf.id), vf.id);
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
      settings: SETTINGS_KEYS.map((key): [SettingsKey, SettingValue, Stamp] => [key, other.settings[key] ?? null, other.settingsStamps[key] ?? INITIAL]),
      versions: other.versions,
      review: other.review ?? [],
      links: other.links ?? [],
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
      review: [...this.reviewSlots].map(([key, slot]): [string, Stamp, 0 | 1] => [key, slot.stamp, slot.v === null ? 1 : 0]),
      links: [...this.links].map(([id, slot]): [string, Stamp] => [id, slot.stamp]),
    };
    return encoder.encode(JSON.stringify(vector));
  }

  updateSince(vector: Uint8Array): Uint8Array {
    const theirs = parseVector(vector);
    const paths = new Map(theirs.paths);
    const settings = new Map(theirs.settings);
    const versions = new Map(theirs.versions);
    const missing = (mine: Stamp, known: Stamp | undefined): boolean => known === undefined || newer(mine, known);
    const dirty: Dirty = { paths: new Set(), settings: new Set(), versions: new Set(), review: new Set(), links: new Set() };
    const linkStamps = new Map(theirs.links ?? []);
    for (const [id, slot] of this.links) if (missing(slot.stamp, linkStamps.get(id))) dirty.links.add(id);
    const review = new Map((theirs.review ?? []).map(([key, stamp, gone]) => [key, { v: gone === 1 ? null : true, stamp }]));
    for (const [key, slot] of this.reviewSlots) {
      const known = review.get(key);
      if (!known || beats(slot, known)) dirty.review.add(key);
    }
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
    for (const [key, stamp, gone] of theirs.review ?? []) {
      const mine = this.reviewSlots.get(key);
      if (!mine || beats({ v: gone === 1 ? null : true, stamp }, mine)) return true;
    }
    for (const [id, stamp] of theirs.links ?? []) {
      const mine = this.links.get(id)?.stamp;
      if (!mine || newer(stamp, mine)) return true;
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
      const v = settingFrom(key, value);
      if (this.settings[key] !== v) {
        this.settings = { ...this.settings, [key]: v };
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

    // Review records: per key, a removal or else the greater stamp; the listeners hear of the files concerned.
    const reviewPaths = new Set<string>();
    let reviewChanged = false;
    const pathOf = (fileId: string | null): string | null => {
      if (fileId === null) return null;
      for (const [path, slot] of this.files) if (slotId(path, slot) === fileId) return path;
      return null;
    };
    for (const [key, theirs] of readReviewSlots(other.review)) {
      const mine = this.reviewSlots.get(key);
      if (mine && !beats(theirs, mine)) continue;
      const before = mine?.v ?? null;
      this.reviewSlots.set(key, { v: theirs.v, stamp: theirs.stamp });
      if (JSON.stringify(before) === JSON.stringify(theirs.v)) continue;
      reviewChanged = true;
      for (const v of [before, theirs.v]) {
        const path = v ? pathOf(fileOfValue(v, (k) => this.reviewSlots.get(k)?.v)) : null;
        if (path !== null) reviewPaths.add(path);
      }
    }

    // Links: per file id, the greater stamp; the path of a live file whose link changed is reported.
    for (const [id, theirs] of readLinkSlots(other.links)) {
      const mine = this.links.get(id);
      if (mine && !newer(theirs.stamp, mine.stamp)) continue;
      this.links.set(id, theirs);
      if (sameFileLink(mine?.v ?? null, theirs.v)) continue;
      const path = pathOf(id);
      if (path !== null && !touched.includes(path)) touched.push(path);
    }

    if (touched.length > 0 || settingsChanged) this.emit(touched, settingsChanged);
    if (reviewChanged && !this.destroyed) this.review.absorbed(reviewPaths);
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
      review: [],
      links: [],
    };
    for (const id of dirty.links) {
      const slot = this.links.get(id);
      if (slot) update.links?.push([id, slot]);
    }
    for (const key of dirty.review) {
      const slot = this.reviewSlots.get(key);
      if (slot) update.review?.push([key, slot]);
    }
    for (const p of dirty.paths) {
      const slot = this.files.get(p);
      const tomb = this.tombstones.get(p);
      if (slot) update.files.push([p, slot]);
      else if (tomb) update.tombstones.push([p, tomb]);
    }
    for (const key of dirty.settings) update.settings.push([key, this.settings[key] ?? null, this.settingsStamps[key]]);
    for (const id of dirty.versions) {
      const v = this.versions.get(id);
      if (v) update.versions.push(v);
    }
    return encoder.encode(JSON.stringify(update));
  }

  private touch(): Dirty {
    this.dirty ??= { paths: new Set(), settings: new Set(), versions: new Set(), review: new Set(), links: new Set() };
    return this.dirty;
  }

  /** Sends what the local change just made touched to onLocalUpdate, as one update. */
  private flushLocal(): void {
    this.dropOrphans();
    const dirty = this.dirty;
    this.dirty = null;
    if (!dirty || this.destroyed || this.localListeners.size === 0) return;
    if (dirty.paths.size === 0 && dirty.settings.size === 0 && dirty.versions.size === 0 && dirty.review.size === 0 && dirty.links.size === 0) return;
    const update = this.encodeUpdate(dirty);
    for (const listener of [...this.localListeners]) listener(update);
  }

  private next(): Stamp {
    this.clock++;
    return [this.clock, this.actor];
  }

  /** `id`: the file's id; a new one when absent. */
  private write(path: string, file: Stored, id: string = uniqueId('file')): void {
    const old = this.files.get(path);
    // Another file this write replaces goes, review records included.
    if (old && slotId(path, old) !== id) this.erased.add(slotId(path, old));
    this.files.set(path, { file, stamp: this.next(), id });
    this.tombstones.delete(path);
    this.touch().paths.add(path);
    this.erased.delete(id);
    this.lastEdits.delete(id);
  }

  private erase(path: string): void {
    const slot = this.files.get(path);
    if (slot) this.erased.add(slotId(path, slot));
    this.files.delete(path);
    this.tombstones.set(path, this.next());
    this.touch().paths.add(path);
  }

  // --- review ---

  private putReview(key: string, value: ReviewValue | null): void {
    this.reviewSlots.set(key, { v: value, stamp: this.next() });
    this.touch().review.add(key);
  }

  private putLink(fileId: string, link: FileLink | null): void {
    this.links.set(fileId, { v: link, stamp: this.next() });
    this.touch().links.add(fileId);
  }

  /** Whether a review record names this file (then its anchored text must be kept). */
  private hasRecords(fileId: string): boolean {
    for (const slot of this.reviewSlots.values()) {
      const v = slot.v;
      if (v && (v.t === 'thread' || v.t === 'insert' || v.t === 'delete') && v.file === fileId) return true;
    }
    return false;
  }

  private anchored(fileId: string, slot: Slot): boolean {
    return slot.file.kind === 'text' && (slot.file.seq !== undefined || this.hasRecords(fileId));
  }

  /** The anchored text of a text slot: kept, or derived from its text and stamp (the same on every copy). */
  private elsOf(slot: Slot): El[] {
    if (slot.file.kind !== 'text') return [];
    if (Array.isArray(slot.file.seq) && visibleText(slot.file.seq) === slot.file.text) return slot.file.seq;
    return derive(slot.file.text, `~${slot.stamp[0].toString(36)}.`);
  }

  private charId(): string {
    return `${this.charPrefix}${(++this.chars).toString(36)}`;
  }

  /** The stored text a write of `text` at `path` gives: with its anchored text moved along when the file has review records. */
  private textAfter(path: string, text: string, encoding: TextEncoding, how: 'replace' | 'smallest'): Stored {
    const slot = this.files.get(path);
    if (!slot || slot.file.kind !== 'text' || !this.anchored(slotId(path, slot), slot)) return { kind: 'text', text, encoding };
    const old = slot.file.text;
    const edit = how === 'replace' ? (old === text ? null : { from: 0, removedLength: old.length, inserted: text }) : smallestEdit(old, text);
    const seq = edit ? editEls(this.elsOf(slot), edit.from, edit.removedLength, edit.inserted, () => this.charId()).els : this.elsOf(slot);
    return { kind: 'text', text, encoding, seq };
  }

  /** A file a restore writes: a text kept in the same file changes by its smallest replacement, so anchors follow where they can. */
  private restored(path: string, file: Stored, id: string): Stored {
    const slot = this.files.get(path);
    if (file.kind !== 'text' || !slot || slot.file.kind !== 'text' || slotId(path, slot) !== id) return file;
    return this.textAfter(path, file.text, file.encoding ?? 'utf-8', 'smallest');
  }

  /** The review records of files the local change erased go with them. */
  private dropOrphans(): void {
    if (this.erased.size === 0) return;
    const live = new Set([...this.files].map(([path, slot]) => slotId(path, slot)));
    const gone = [...this.erased].filter((id) => !live.has(id));
    this.erased.clear();
    if (gone.length === 0) return;
    // A link goes with its file (M4c), so the file brought back from a version has none.
    for (const id of gone) if (this.links.get(id)?.v) this.putLink(id, null);
    for (const [key, slot] of [...this.reviewSlots]) {
      const v = slot.v;
      if (v && (v.t === 'thread' || v.t === 'insert' || v.t === 'delete') && gone.includes(v.file)) this.putReview(key, null);
    }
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
      CONTENT_KEYS.map((key) => settings[key]),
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
const initialStamps = (): Record<SettingsKey, Stamp> => ({ name: INITIAL, mainFile: INITIAL, engine: INITIAL, spellLanguage: INITIAL });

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
      { ...initialStamps(), ...s.settingsStamps },
      new Map(s.files.map(([p, slot]): [string, Slot] => [p, slot.id === undefined ? { file: { ...slot.file }, stamp: slot.stamp } : { file: { ...slot.file }, stamp: slot.stamp, id: slot.id }])),
      new Map(s.tombstones),
      new Map(s.versions.map((v) => [v.id, copyVersion(v)])),
      this.now,
      new Map(readReviewSlots(s.review)),
      new Map(readLinkSlots(s.links)),
    );
  }
}

export type { MemoryProjectDocument, MemoryPresence };
