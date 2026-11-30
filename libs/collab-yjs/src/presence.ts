import * as Y from 'yjs';
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate, outdatedTimeout, removeAwarenessStates } from 'y-protocols/awareness';
import type { DocumentPresence, PresencePeer, PresenceUser } from '@core/application';
import { presenceColor } from '@core/domain';

/*
 * Presence on one y-protocols Awareness per document.
 *
 * Wire format: y-protocols' awareness update, unchanged (varuint count, then per
 * client: varuint client id, varuint clock, JSON state). This copy's state is
 *
 *   { user: { name, color }, path: string | null, cursor: { anchor, head } | null }
 *
 * where anchor and head are Y.relativePositionToJSON of positions in the file's
 * Y.Text, so a cursor stays on its character while others type before it. A
 * copy with no user publishes the null state (y-protocols' "gone").
 *
 * The awareness lives on a Y.Doc of its own that holds nothing: its clientID is
 * the presence id, so the id never changes, even when Yjs gives the project's
 * Y.Doc a new clientID after seeing its own id in a peer's update. The awareness,
 * and with it its check interval, is made on first use (a user set, or presence
 * received), so a project nobody shares runs no timer. destroy() clears it.
 *
 * Timing is y-protocols' (a peer is gone 30 s after its last update, checked
 * every 3 s; this copy renews its own state after 15 s), but the check is this
 * module's: y-protocols reads the clock through lib0's `getUnixTime`, a copy of
 * Date.now taken when lib0 loads, which fake timers cannot move. So the
 * awareness's own interval is replaced, in its `_checkInterval` slot (which
 * Awareness#destroy clears), by one that reads Date.now when it runs.
 *
 * Bytes from a peer are untrusted. applyRemote decodes the whole update itself
 * first, strictly (any malformed part, trailing bytes, or more than
 * MAX_PRESENCE_BYTES: the whole update is ignored), drops entries that claim
 * this copy's id, rewrites each state to the fields above (a name cut to
 * MAX_NAME_LENGTH code points without control or direction characters, a color
 * that is not #rgb or #rrggbb replaced by presenceColor(id), a path that is not
 * a short string dropped, a cursor that is not two well-formed relative
 * positions dropped), and only then hands a re-encoded update to y-protocols.
 */

export const MAX_PRESENCE_BYTES = 16_384;
export const MAX_NAME_LENGTH = 64;
const MAX_PATH_LENGTH = 1_024;
const MAX_ENTRIES = 64;

const REMOTE = Symbol('collab-yjs presence remote');
/** A peer is gone this long after its last update (y-protocols' outdatedTimeout, 30 s). */
export const PRESENCE_TIMEOUT_MS: number = outdatedTimeout;
const RENEW_MS = PRESENCE_TIMEOUT_MS / 2;
const CHECK_MS = PRESENCE_TIMEOUT_MS / 10;

/** Y.relativePositionToJSON of a position inside a nested Y.Text (never a root type, so no `tname`). */
export interface RelativeJson { type?: { client: number; clock: number }; item?: { client: number; clock: number }; assoc?: number }
export interface CursorState { anchor: RelativeJson; head: RelativeJson }
interface State { user: PresenceUser; path: string | null; cursor: CursorState | null }
/** A peer as the binding sees it: a sanitized state. */
export interface RemoteState { id: string; user: PresenceUser; path: string | null; cursor: CursorState | null }

// --- strict decoding of y-protocols' layout ---

class Reader {
  pos = 0;
  constructor(private readonly bytes: Uint8Array) {}
  get done(): boolean {
    return this.pos === this.bytes.length;
  }
  varuint(): number {
    let num = 0;
    let mult = 1;
    for (;;) {
      const byte = this.bytes[this.pos++];
      if (byte === undefined) throw new Error('end of bytes');
      num += (byte & 0x7f) * mult;
      if (num > Number.MAX_SAFE_INTEGER) throw new Error('integer out of range');
      if (byte < 0x80) return num;
      mult *= 128;
    }
  }
  string(): string {
    const length = this.varuint();
    if (this.pos + length > this.bytes.length) throw new Error('end of bytes');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(this.bytes.subarray(this.pos, this.pos + length));
    this.pos += length;
    return text;
  }
}

class Writer {
  private readonly out: number[] = [];
  varuint(n: number): void {
    while (n > 0x7f) {
      this.out.push((n % 128) | 0x80);
      n = Math.floor(n / 128);
    }
    this.out.push(n);
  }
  string(s: string): void {
    const bytes = new TextEncoder().encode(s);
    this.varuint(bytes.length);
    for (const b of bytes) this.out.push(b);
  }
  bytes(): Uint8Array {
    return Uint8Array.from(this.out);
  }
}

interface Entry { client: number; clock: number; state: State | null }

function decodeEntries(bytes: Uint8Array): Entry[] | null {
  if (bytes.length === 0 || bytes.length > MAX_PRESENCE_BYTES) return null;
  try {
    const r = new Reader(bytes);
    const count = r.varuint();
    if (count === 0 || count > MAX_ENTRIES) return null;
    const out: Entry[] = [];
    for (let i = 0; i < count; i++) {
      const client = r.varuint();
      const clock = r.varuint();
      const json: unknown = JSON.parse(r.string());
      out.push({ client, clock, state: sanitizeState(json, client) });
    }
    return r.done ? out : null;
  } catch {
    return null;
  }
}

function encodeEntries(entries: readonly Entry[]): Uint8Array {
  const w = new Writer();
  w.varuint(entries.length);
  for (const e of entries) {
    w.varuint(e.client);
    w.varuint(e.clock);
    w.string(JSON.stringify(e.state));
  }
  return w.bytes();
}

// --- sanitizing ---

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// C0 and C1 controls, and the characters that reorder text (bidi marks, embeddings, overrides, isolates).
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u001f\u007f-\u009f؜‎‏‪-‮⁦-⁩]/g;
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/** A name safe to show: no control or direction characters, at most MAX_NAME_LENGTH code points, never empty. */
export function cleanName(name: string): string {
  const cut = Array.from(name.replace(HIDDEN, '').trim()).slice(0, MAX_NAME_LENGTH).join('');
  return cut === '' ? '?' : cut;
}

/** #rrggbb in lower case, or `fallback` for anything that is not a plain hex color. */
export function cleanColor(color: unknown, fallback: string): string {
  if (typeof color !== 'string' || !HEX.test(color)) return fallback;
  const hex = color.slice(1).toLowerCase();
  return `#${hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex}`;
}

function cleanId(value: unknown): { client: number; clock: number } | null {
  if (!isObject(value)) return null;
  const { client, clock } = value;
  if (!Number.isSafeInteger(client) || !Number.isSafeInteger(clock) || (client as number) < 0 || (clock as number) < 0) return null;
  return { client: client as number, clock: clock as number };
}

function cleanRelative(value: unknown): RelativeJson | null {
  if (!isObject(value)) return null;
  const out: RelativeJson = {};
  for (const key of Object.keys(value)) if (key !== 'type' && key !== 'item' && key !== 'assoc') return null;
  if (value.type !== undefined) {
    const id = cleanId(value.type);
    if (!id) return null;
    out.type = id;
  }
  if (value.item !== undefined) {
    const id = cleanId(value.item);
    if (!id) return null;
    out.item = id;
  }
  if (!out.type && !out.item) return null;
  if (value.assoc !== undefined) {
    if (value.assoc !== 0 && value.assoc !== -1 && value.assoc !== 1) return null;
    out.assoc = value.assoc;
  }
  return out;
}

function sanitizeState(value: unknown, client: number): State | null {
  if (!isObject(value) || !isObject(value.user)) return null;
  const { name, color } = value.user;
  if (typeof name !== 'string') return null;
  const user = { name: cleanName(name), color: cleanColor(color, presenceColor(String(client))) };
  const path = typeof value.path === 'string' && value.path.length <= MAX_PATH_LENGTH && !/[\u0000-\u001f]/.test(value.path) ? value.path : null; // eslint-disable-line no-control-regex
  let cursor: CursorState | null = null;
  if (isObject(value.cursor)) {
    const anchor = cleanRelative(value.cursor.anchor);
    const head = cleanRelative(value.cursor.head);
    if (anchor && head) cursor = { anchor, head };
  }
  return { user, path, cursor };
}

/** The local cursor, set by an editor binding. `owner` is the binding that set it. */
interface LocalCursor { owner: object; path: string; cursor: CursorState }

export class YjsPresence implements DocumentPresence {
  readonly id: string;
  private readonly idDoc = new Y.Doc();
  private awareness: Awareness | null = null;
  private user: PresenceUser | null = null;
  private local: LocalCursor | null = null;
  private readonly localListeners = new Set<(bytes: Uint8Array) => void>();
  private readonly peerListeners = new Set<(peers: readonly PresencePeer[]) => void>();
  private readonly remoteListeners = new Set<() => void>();
  private shownPeers = '[]';
  /** When each peer's state last arrived, and when this copy last published its own (Date.now). */
  private readonly lastSeen = new Map<number, number>();
  private lastLocal = 0;
  private destroyed = false;

  constructor() {
    this.id = String(this.idDoc.clientID);
  }

  setUser(user: PresenceUser | null): void {
    if (this.destroyed) return;
    this.user = user ? { name: user.name, color: user.color } : null;
    if (this.user) this.publish(this.ensure());
    else this.awareness?.setLocalState(null);
  }

  onLocalUpdate(listener: (bytes: Uint8Array) => void): () => void {
    if (!this.destroyed) this.localListeners.add(listener);
    return () => {
      this.localListeners.delete(listener);
    };
  }

  snapshot(): Uint8Array | null {
    const a = this.awareness;
    if (!a || this.destroyed || a.getLocalState() === null) return null;
    return encodeAwarenessUpdate(a, [a.clientID]);
  }

  applyRemote(bytes: Uint8Array): void {
    if (this.destroyed) return;
    const entries = decodeEntries(bytes);
    if (!entries) return;
    const own = Number(this.id);
    const others = entries.filter((e) => e.client !== own);
    if (others.length === 0) return;
    const a = this.ensure();
    applyAwarenessUpdate(a, encodeEntries(others), REMOTE);
    const now = Date.now();
    for (const e of others) if (a.meta.get(e.client)?.clock === e.clock) this.lastSeen.set(e.client, now);
  }

  peers(): readonly PresencePeer[] {
    return this.remoteStates().map(({ id, user, path }) => ({ id, user: { ...user }, path }));
  }

  onPeers(listener: (peers: readonly PresencePeer[]) => void): () => void {
    if (!this.destroyed) this.peerListeners.add(listener);
    return () => {
      this.peerListeners.delete(listener);
    };
  }

  /** Every peer with a user, sorted by id, as the binding draws them. */
  remoteStates(): RemoteState[] {
    const a = this.awareness;
    if (!a || this.destroyed) return [];
    const out: RemoteState[] = [];
    for (const [client, state] of a.getStates()) {
      if (client === a.clientID) continue;
      // Only sanitized states are ever applied; read them defensively all the same.
      const s = sanitizeState(state, client);
      if (s) out.push({ id: String(client), ...s });
    }
    return out.sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  }

  /** Called whenever a peer's state changes (joins, moves, leaves, times out). */
  onRemoteChange(listener: () => void): () => void {
    if (!this.destroyed) this.remoteListeners.add(listener);
    return () => {
      this.remoteListeners.delete(listener);
    };
  }

  /** This copy's cursor, from the editor binding `owner`. Published while this copy has a user. */
  setCursor(owner: object, path: string, cursor: CursorState): void {
    if (this.destroyed) return;
    const same = this.local && this.local.owner === owner && this.local.path === path && JSON.stringify(this.local.cursor) === JSON.stringify(cursor);
    if (same) return;
    this.local = { owner, path, cursor };
    if (this.user && this.awareness) this.publish(this.awareness);
  }

  /** Clears the cursor if `owner` set it last (an editor that closes or loses its file). */
  clearCursor(owner: object): void {
    if (this.destroyed || this.local?.owner !== owner) return;
    this.local = null;
    if (this.user && this.awareness) this.publish(this.awareness);
  }

  /** Whether `owner` set the cursor last. */
  ownsCursor(owner: object): boolean {
    return this.local?.owner === owner;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.localListeners.clear();
    this.peerListeners.clear();
    this.remoteListeners.clear();
    // Awareness#destroy clears its interval; the Y.Doc holds nothing else.
    this.awareness?.destroy();
    this.awareness = null;
    this.idDoc.destroy();
  }

  private check(a: Awareness): void {
    if (this.destroyed) return;
    const now = Date.now();
    if (a.getLocalState() !== null && now - this.lastLocal >= RENEW_MS) a.setLocalState(a.getLocalState());
    const gone: number[] = [];
    for (const client of a.getStates().keys()) {
      if (client !== a.clientID && now - (this.lastSeen.get(client) ?? 0) >= PRESENCE_TIMEOUT_MS) gone.push(client);
    }
    for (const client of gone) this.lastSeen.delete(client);
    if (gone.length > 0) removeAwarenessStates(a, gone, 'timeout');
  }

  private publish(a: Awareness): void {
    if (!this.user) return;
    const state: State = { user: { ...this.user }, path: this.local?.path ?? null, cursor: this.local?.cursor ?? null };
    a.setLocalState(state as unknown as Record<string, unknown>);
  }

  private ensure(): Awareness {
    if (this.awareness) return this.awareness;
    const a = new Awareness(this.idDoc);
    // Its constructor publishes the empty state {}; this copy starts with no user.
    a.setLocalState(null);
    clearInterval(a._checkInterval as ReturnType<typeof setInterval>);
    a._checkInterval = setInterval(() => this.check(a), CHECK_MS);
    a.on('update', (_changes: unknown, origin: unknown) => {
      if (this.destroyed || origin !== 'local') return;
      this.lastLocal = Date.now();
      const bytes = encodeAwarenessUpdate(a, [a.clientID]);
      for (const l of [...this.localListeners]) l(bytes);
    });
    a.on('change', (_changes: unknown, origin: unknown) => {
      if (this.destroyed || origin === 'local') return;
      for (const l of [...this.remoteListeners]) l();
      const peers = this.peers();
      const key = JSON.stringify(peers);
      if (key === this.shownPeers) return;
      this.shownPeers = key;
      for (const l of [...this.peerListeners]) l(peers);
    });
    this.awareness = a;
    return a;
  }
}
