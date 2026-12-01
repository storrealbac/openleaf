import * as Y from 'yjs';
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate, outdatedTimeout, removeAwarenessStates } from 'y-protocols/awareness';
import type { DocumentPresence, PresencePeer, PresenceUser } from '@core/application';
import { presenceColor } from '@core/domain';

export const MAX_PRESENCE_BYTES = 16_384;
export const MAX_NAME_LENGTH = 64;
const MAX_PATH_LENGTH = 1_024;
const MAX_ENTRIES = 64;

const REMOTE = Symbol('collab-yjs presence remote');
export const PRESENCE_TIMEOUT_MS: number = outdatedTimeout;
const RENEW_MS = PRESENCE_TIMEOUT_MS / 2;
const CHECK_MS = PRESENCE_TIMEOUT_MS / 10;

export interface RelativeJson { type?: { client: number; clock: number }; item?: { client: number; clock: number }; assoc?: number }
export interface CursorState { anchor: RelativeJson; head: RelativeJson }
interface State { user: PresenceUser; path: string | null; cursor: CursorState | null }
export interface RemoteState { id: string; user: PresenceUser; path: string | null; cursor: CursorState | null }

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

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u001f\u007f-\u009f؜‎‏‪-‮⁦-⁩]/g;
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

export function cleanName(name: string): string {
  const cut = Array.from(name.replace(HIDDEN, '').trim()).slice(0, MAX_NAME_LENGTH).join('');
  return cut === '' ? '?' : cut;
}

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

  remoteStates(): RemoteState[] {
    const a = this.awareness;
    if (!a || this.destroyed) return [];
    const out: RemoteState[] = [];
    for (const [client, state] of a.getStates()) {
      if (client === a.clientID) continue;
      const s = sanitizeState(state, client);
      if (s) out.push({ id: String(client), ...s });
    }
    return out.sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  }

  onRemoteChange(listener: () => void): () => void {
    if (!this.destroyed) this.remoteListeners.add(listener);
    return () => {
      this.remoteListeners.delete(listener);
    };
  }

  setCursor(owner: object, path: string, cursor: CursorState): void {
    if (this.destroyed) return;
    const same = this.local && this.local.owner === owner && this.local.path === path && JSON.stringify(this.local.cursor) === JSON.stringify(cursor);
    if (same) return;
    this.local = { owner, path, cursor };
    if (this.user && this.awareness) this.publish(this.awareness);
  }

  clearCursor(owner: object): void {
    if (this.destroyed || this.local?.owner !== owner) return;
    this.local = null;
    if (this.user && this.awareness) this.publish(this.awareness);
  }

  ownsCursor(owner: object): boolean {
    return this.local?.owner === owner;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.localListeners.clear();
    this.peerListeners.clear();
    this.remoteListeners.clear();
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
