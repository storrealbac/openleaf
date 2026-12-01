import { fromBase64url, toBase64url, type ProjectAccess } from '@core/domain';
import type { CollabPeer, CollabState } from './api';
import type { ProjectRole } from '../../shared/roles';
import type { CollabTransportPort, RelayStatus, Room } from './collab-transport-port';
import type { CryptoPort } from '../../shared/ports/crypto';
import type { ChatDocument } from '../chat/chat-document-port';
import type { ProjectDocument } from '../../shared/ports/project-document';

export const SEND_WINDOW_MS = 200;
export const ANNOUNCE_MS = 10_000;
export const PRESENT_MS = 25_000;
export const ANSWER_WAIT_MS = 3_000;
export const GAP_MS = 2_000;
export const PARTIAL_MS = 120_000;
export const NONCE_MS = 60_000;
export const TARGETED_EVERY_MS = 2_000;
export const ANSWER_JITTER_MS = 500;
export const CLOCK_SKEW_MS = 60_000;
export const CHUNK_BODY_BYTES = 200_000;
export const MAX_MESSAGE_BYTES = 64 * 1024 * 1024;
export const MAX_BLOB_BYTES = 50 * 1024 * 1024;
export const MAX_PARTIALS_PER_SENDER = 4;
export const MAX_BLOB_REQUEST = 16;
export const OFFER_WAIT_MS = 1_500;
export const COPY_GRACE_MS = 1_000;
export const BLOB_RETRY_MS = 30_000;
export const BLOB_RETRY_MAX_MS = 300_000;
export const LINGER_MS = 120_000;
export const HOLD_MS = 30_000;
export const HOLD_AFTER_READ_MS = 2_000;
export const HOLD_BYTES = 4 * 1024 * 1024;
export const HOLD_EVERY_MS = 60_000;
export const MOVED_CLOSE_MS = 1_000;
export const MOVED_RETRY_MS = 60_000;
const HOLD_OVERHEAD = 256;

export const WIRE_VERSION = 1;
export const SIGNATURE_LABEL = 'room-message-signature-v1';
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const SID_BYTES = 16;
const HEADER_BYTES = 30;
const KEY_BYTES = 32;
const SIGNATURE_BYTES = 64;
export const FRAME_OVERHEAD = 1 + NONCE_BYTES + HEADER_BYTES + KEY_BYTES + SIGNATURE_BYTES + TAG_BYTES;

export type Message =
  | { type: 'update'; seq: number; replyTo: string | null; updates: readonly Uint8Array[] }
  | { type: 'editor-state'; counter: number; time: number; canSave: boolean; leaving: boolean; lastSeq: number; presenceId: string; vector: Uint8Array }
  | { type: 'saved'; revision: string; fingerprint: string }
  | { type: 'moved'; epoch: number }
  | { type: 'sync-request'; everyone: boolean; target: string | null; vector: Uint8Array }
  | { type: 'presence'; bytes: Uint8Array }
  | { type: 'blob-request'; everyone: boolean; hashes: readonly string[] }
  | { type: 'blob'; hash: string; bytes: Uint8Array }
  | { type: 'chat-update'; seq: number; replyTo: string | null; updates: readonly Uint8Array[] }
  | { type: 'chat-state'; vector: Uint8Array }
  | { type: 'chat-request'; everyone: boolean; target: string | null; vector: Uint8Array };

export type MessageType = Message['type'];

const TYPE_CODES: Record<MessageType, number> = {
  update: 1,
  'editor-state': 2,
  saved: 3,
  moved: 4,
  'sync-request': 5,
  presence: 6,
  'blob-request': 7,
  blob: 8,
  'chat-update': 9,
  'chat-state': 10,
  'chat-request': 11,
};
const TYPES_BY_CODE = new Map<number, MessageType>(Object.entries(TYPE_CODES).map(([t, c]) => [c, t as MessageType]));
const SIGNED: ReadonlySet<MessageType> = new Set(['update', 'editor-state', 'saved', 'moved', 'chat-update', 'chat-state']);

export function isSignedType(type: MessageType): boolean {
  return SIGNED.has(type);
}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

class Writer {
  private buf = new Uint8Array(64);
  private n = 0;

  private room(extra: number): void {
    if (this.n + extra <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.n + extra) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.n));
    this.buf = next;
  }

  u8(v: number): this {
    this.room(1);
    this.buf[this.n++] = v & 0xff;
    return this;
  }

  u16(v: number): this {
    this.room(2);
    new DataView(this.buf.buffer).setUint16(this.n, v);
    this.n += 2;
    return this;
  }

  u32(v: number): this {
    this.room(4);
    new DataView(this.buf.buffer).setUint32(this.n, v >>> 0);
    this.n += 4;
    return this;
  }

  f64(v: number): this {
    this.room(8);
    new DataView(this.buf.buffer).setFloat64(this.n, v);
    this.n += 8;
    return this;
  }

  raw(bytes: Uint8Array): this {
    this.room(bytes.length);
    this.buf.set(bytes, this.n);
    this.n += bytes.length;
    return this;
  }

  bytes(bytes: Uint8Array): this {
    return this.u32(bytes.length).raw(bytes);
  }

  str(s: string): this {
    const b = encoder.encode(s);
    if (b.length > 0xffff) throw new Error('string too long for the wire');
    return this.u16(b.length).raw(b);
  }

  done(): Uint8Array {
    return this.buf.slice(0, this.n);
  }
}

class Reader {
  private n = 0;
  private readonly view: DataView;

  constructor(private readonly buf: Uint8Array) {
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  private need(k: number): void {
    if (this.n + k > this.buf.length) throw new RangeError('short body');
  }

  u8(): number {
    this.need(1);
    return this.view.getUint8(this.n++);
  }

  u16(): number {
    this.need(2);
    const v = this.view.getUint16(this.n);
    this.n += 2;
    return v;
  }

  u32(): number {
    this.need(4);
    const v = this.view.getUint32(this.n);
    this.n += 4;
    return v;
  }

  f64(): number {
    this.need(8);
    const v = this.view.getFloat64(this.n);
    this.n += 8;
    return v;
  }

  raw(k: number): Uint8Array {
    this.need(k);
    const out = this.buf.slice(this.n, this.n + k);
    this.n += k;
    return out;
  }

  bytes(): Uint8Array {
    return this.raw(this.u32());
  }

  str(): string {
    return decoder.decode(this.raw(this.u16()));
  }

  rest(): Uint8Array {
    return this.raw(this.buf.length - this.n);
  }

  end(): void {
    if (this.n !== this.buf.length) throw new RangeError('trailing bytes');
  }
}

const HEX = /^[0-9a-f]+$/;
export function toHex(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += b.toString(16).padStart(2, '0');
  return s;
}
function fromHex(hex: string, size: number): Uint8Array {
  if (hex.length !== size * 2 || !HEX.test(hex)) throw new Error(`not ${size} bytes of hex`);
  const out = new Uint8Array(size);
  for (let i = 0; i < size; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
const sid = (id: string | null): Uint8Array => (id === null ? new Uint8Array(SID_BYTES) : fromHex(id, SID_BYTES));
const readSid = (r: Reader): string | null => {
  const b = r.raw(SID_BYTES);
  return b.every((x) => x === 0) ? null : toHex(b);
};

export function encodeBody(m: Message): Uint8Array {
  const w = new Writer();
  switch (m.type) {
    case 'update':
    case 'chat-update':
      w.u32(m.seq).raw(sid(m.replyTo)).u32(m.updates.length);
      for (const u of m.updates) w.bytes(u);
      break;
    case 'editor-state':
      w.u32(m.counter).f64(m.time).u8((m.canSave ? 1 : 0) | (m.leaving ? 2 : 0)).u32(m.lastSeq).str(m.presenceId).bytes(m.vector);
      break;
    case 'saved':
      w.str(m.revision).str(m.fingerprint);
      break;
    case 'moved':
      w.u32(m.epoch);
      break;
    case 'sync-request':
    case 'chat-request':
      w.u8(m.everyone ? 1 : 0).raw(sid(m.target)).bytes(m.vector);
      break;
    case 'presence':
      w.bytes(m.bytes);
      break;
    case 'chat-state':
      w.bytes(m.vector);
      break;
    case 'blob-request':
      if (m.hashes.length === 0 || m.hashes.length > MAX_BLOB_REQUEST) throw new Error('a blob request names 1 to 16 hashes');
      w.u8(m.everyone ? 1 : 0).u8(m.hashes.length);
      for (const h of m.hashes) w.raw(fromHex(h, 32));
      break;
    case 'blob':
      w.raw(fromHex(m.hash, 32)).raw(m.bytes);
      break;
  }
  return w.done();
}

export function decodeBody(type: MessageType, body: Uint8Array): Message | null {
  try {
    const r = new Reader(body);
    let m: Message;
    switch (type) {
      case 'update':
      case 'chat-update': {
        const seq = r.u32();
        const replyTo = readSid(r);
        const n = r.u32();
        const updates: Uint8Array[] = [];
        for (let i = 0; i < n; i++) updates.push(r.bytes());
        m = { type, seq, replyTo, updates };
        break;
      }
      case 'chat-state':
        m = { type, vector: r.bytes() };
        break;
      case 'editor-state': {
        const counter = r.u32();
        const time = r.f64();
        const flags = r.u8();
        if (flags > 3 || !Number.isFinite(time)) return null;
        m = { type, counter, time, canSave: (flags & 1) !== 0, leaving: (flags & 2) !== 0, lastSeq: r.u32(), presenceId: r.str(), vector: r.bytes() };
        break;
      }
      case 'saved':
        m = { type, revision: r.str(), fingerprint: r.str() };
        break;
      case 'moved':
        m = { type, epoch: r.u32() };
        break;
      case 'sync-request':
      case 'chat-request': {
        const flags = r.u8();
        if (flags > 1) return null;
        m = { type, everyone: flags === 1, target: readSid(r), vector: r.bytes() };
        break;
      }
      case 'presence':
        m = { type, bytes: r.bytes() };
        break;
      case 'blob-request': {
        const flags = r.u8();
        const n = r.u8();
        if (flags > 1 || n === 0 || n > MAX_BLOB_REQUEST) return null;
        const hashes: string[] = [];
        for (let i = 0; i < n; i++) hashes.push(toHex(r.raw(32)));
        m = { type, everyone: flags === 1, hashes };
        break;
      }
      case 'blob':
        return { type, hash: toHex(r.raw(32)), bytes: r.rest() };
    }
    r.end();
    return m;
  } catch {
    return null;
  }
}

export interface RoomKeys { roomId: string; epoch: number; key: Uint8Array }

export function roomKeys(access: ProjectAccess): RoomKeys {
  const key = fromBase64url(access.roomKey);
  if (!key || key.length !== 32) throw new Error('the access list holds no valid room key');
  return { roomId: access.roomId, epoch: access.epoch, key };
}

function u32(n: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n >>> 0);
  return out;
}

function concat(...parts: readonly Uint8Array[]): Uint8Array {
  let length = 0;
  for (const p of parts) length += p.length;
  const out = new Uint8Array(length);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function associatedData(keys: RoomKeys): Uint8Array {
  return concat(Uint8Array.of(WIRE_VERSION), encoder.encode(keys.roomId), u32(keys.epoch));
}

function signedBytes(keys: RoomKeys, header: Uint8Array): Uint8Array {
  return concat(encoder.encode(SIGNATURE_LABEL), Uint8Array.of(0), encoder.encode(keys.roomId), u32(keys.epoch), header);
}

export async function sealMessage(
  crypto: CryptoPort,
  keys: RoomKeys,
  sender: string,
  messageId: number,
  message: Message,
  options: { signerKey?: Uint8Array | null; chunkBytes?: number; body?: Uint8Array } = {},
): Promise<Uint8Array[]> {
  const body = options.body ?? encodeBody(message);
  const chunkBytes = options.chunkBytes ?? CHUNK_BODY_BYTES;
  const count = Math.max(1, Math.ceil(body.length / chunkBytes));
  if (count > 0xffff) throw new Error('message too large');
  const signerKey = options.signerKey ?? null;
  const ad = associatedData(keys);
  const frames: Uint8Array[] = [];
  for (let index = 0; index < count; index++) {
    const chunk = body.subarray(index * chunkBytes, Math.min(body.length, (index + 1) * chunkBytes));
    const header = new Writer()
      .u8(TYPE_CODES[message.type])
      .u8(signerKey ? 1 : 0)
      .raw(sid(sender))
      .u32(messageId)
      .u16(index)
      .u16(count)
      .u32(chunk.length)
      .raw(chunk)
      .done();
    const plain = signerKey ? concat(header, signerKey, await crypto.sign(signedBytes(keys, header))) : header;
    const nonce = crypto.randomBytes(NONCE_BYTES);
    const sealed = await crypto.encrypt(keys.key, nonce, plain, ad);
    frames.push(concat(Uint8Array.of(WIRE_VERSION), nonce, sealed));
  }
  return frames;
}

export function frameNonce(frame: Uint8Array): string | null {
  if (frame.length < 1 + NONCE_BYTES + TAG_BYTES + HEADER_BYTES || frame[0] !== WIRE_VERSION) return null;
  return toHex(frame.subarray(1, 1 + NONCE_BYTES));
}

export function openFrame(crypto: CryptoPort, keys: RoomKeys, frame: Uint8Array): Promise<Uint8Array> {
  return crypto.decrypt(keys.key, frame.subarray(1, 1 + NONCE_BYTES), frame.subarray(1 + NONCE_BYTES), associatedData(keys));
}

export interface Inner {
  type: MessageType;
  signed: boolean;
  sender: string;
  messageId: number;
  index: number;
  count: number;
  chunk: Uint8Array;
  signer: Uint8Array | null;
  signature: Uint8Array | null;
  header: Uint8Array;
}

export function parseInner(plain: Uint8Array): Inner | null {
  try {
    const r = new Reader(plain);
    const type = TYPES_BY_CODE.get(r.u8());
    const flags = r.u8();
    if (!type || flags > 1) return null;
    const senderBytes = r.raw(SID_BYTES);
    const messageId = r.u32();
    const index = r.u16();
    const count = r.u16();
    const length = r.u32();
    if (count === 0 || index >= count) return null;
    const chunk = r.raw(length);
    const signed = flags === 1;
    const signer = signed ? r.raw(KEY_BYTES) : null;
    const signature = signed ? r.raw(SIGNATURE_BYTES) : null;
    r.end();
    return { type, signed, sender: toHex(senderBytes), messageId, index, count, chunk, signer, signature, header: plain.subarray(0, HEADER_BYTES + length) };
  } catch {
    return null;
  }
}

export async function verifyInner(crypto: CryptoPort, keys: RoomKeys, inner: Inner): Promise<boolean> {
  if (!inner.signer || !inner.signature) return false;
  return crypto.verify(inner.signer, inner.signature, signedBytes(keys, inner.header));
}

const BULK_EVERY = 5;

export class Pacer {
  private readonly live: { frame: Uint8Array; presence: boolean }[] = [];
  private readonly bulk: Uint8Array[] = [];
  private ahead = 0;
  private readonly sentAt: number[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly perSecond: number,
    private readonly now: () => number,
    private readonly out: (frame: Uint8Array) => void,
  ) {}

  push(frame: Uint8Array, presence = false, bulk = false): void {
    if (presence) {
      const waiting = this.live.find((q) => q.presence);
      if (waiting) {
        waiting.frame = frame;
        return;
      }
    }
    if (bulk) this.bulk.push(frame);
    else this.live.push({ frame, presence });
    this.pump();
  }

  get waiting(): number {
    return this.live.length + this.bulk.length;
  }

  flushAll(): void {
    this.stop();
    for (const q of this.live.splice(0)) this.out(q.frame);
    for (const frame of this.bulk.splice(0)) this.out(frame);
  }

  clear(): void {
    this.stop();
    this.live.length = 0;
    this.bulk.length = 0;
  }

  private stop(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private pump(): void {
    if (this.timer !== null) return;
    while (this.waiting > 0) {
      const now = this.now();
      while (this.sentAt.length > 0 && now - (this.sentAt[0] ?? 0) >= 1000) this.sentAt.shift();
      if (this.sentAt.length >= this.perSecond) {
        const wait = Math.max(1, (this.sentAt[0] ?? now) + 1000 - now);
        this.timer = setTimeout(() => {
          this.timer = null;
          this.pump();
        }, wait);
        return;
      }
      const next = this.next();
      if (!next) return;
      this.sentAt.push(now);
      this.out(next);
    }
  }

  private next(): Uint8Array | undefined {
    if (this.bulk.length === 0 || (this.live.length > 0 && this.ahead < BULK_EVERY - 1)) {
      if (this.bulk.length > 0) this.ahead++;
      return this.live.shift()?.frame;
    }
    this.ahead = 0;
    return this.bulk.shift();
  }
}

export interface CollabHost {
  readonly document: ProjectDocument;
  readonly chat?: ChatDocument;
  readonly crypto: CryptoPort;
  readonly transport: CollabTransportPort;
  now(): number;
  role(): ProjectRole;
  canSave(): boolean;
  hasBlob(hash: string): boolean;
  blob(hash: string): Uint8Array | undefined;
  addBlob(hash: string, bytes: Uint8Array): void;
  peerSaved(revision: string, fingerprint: string): void;
  rereadAccess(urgent: boolean): Promise<void>;
  changed(): void;
  applied?(): void;
}

interface EditorInfo {
  publicKey: string;
  counter: number;
  lastAt: number;
  canSave: boolean;
  presenceId: string;
  vector: Uint8Array;
  maxSeq: number | null;
  missing: Set<number>;
  lastTargeted: number;
  gapTimer: ReturnType<typeof setTimeout> | null;
  chatVector: Uint8Array | null;
  lastChatTargeted: number;
}

interface Partial {
  type: MessageType;
  count: number;
  parts: (Uint8Array | undefined)[];
  got: number;
  bytes: number;
  lastAt: number;
  signer: string | null;
  hash: string | null;
  broken: boolean;
}

interface Wanted {
  askAt: number;
  latest: number;
}

interface Asked {
  due: number;
  everyone: boolean;
}

interface Copy {
  readonly hash: string;
  readonly askers: Set<string>;
  left: number;
  sentAt: number;
  started: boolean;
}

type AnyUpdate = Extract<Message, { type: 'update' | 'chat-update' }>;

interface Held {
  readonly items: { from: string; signer: string | null; message: AnyUpdate }[];
  bytes: number;
  timer: ReturnType<typeof setTimeout>;
}

interface Joined {
  readonly keys: RoomKeys;
  readonly room: Room;
  readonly pacer: Pacer;
  readonly copies: Set<Copy>;
  readonly copyOf: WeakMap<Uint8Array, Copy>;
  readonly asked: Set<number>;
  readonly requests: WeakSet<Uint8Array>;
  statuses: readonly RelayStatus[];
  openedOnce: boolean;
  left: boolean;
  onOpen: (() => void) | null;
  farewell: Farewell | null;
}

interface Goodbye {
  leaving: boolean;
  flush: boolean;
  moved?: number | null;
  later?: number;
}

interface Farewell {
  readonly epoch: number;
  saidAt: number;
  next: ReturnType<typeof setTimeout> | null;
  readonly end: ReturnType<typeof setTimeout>;
}

const isOpen = (j: Joined): boolean => j.statuses.some((s) => s.state === 'open');

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

const sameStatuses = (a: readonly RelayStatus[], b: readonly RelayStatus[]): boolean =>
  a.length === b.length && a.every((s, i) => s.state === b[i]?.state);

export class CollabSession {
  readonly sessionId: string;
  private access: ProjectAccess | null = null;
  private withdrawn: ReadonlySet<string> = new Set();
  private joined: Joined | null = null;
  private lost = false;
  private closed = false;
  private closing = false;
  private readonly farewells = new Set<Joined>();
  private readonly leaves = new Set<Promise<void>>();

  private readonly heard = new Map<string, number>();
  private readonly editors = new Map<string, EditorInfo>();
  private readonly nonces = new Map<string, number>();
  private readonly partials = new Map<string, Map<number, Partial>>();
  private readonly dropped = new Map<string, string>();
  private readonly departed = new Map<string, { counter: number; at: number }>();
  private lostAt = -Infinity;
  private greetedAt = -Infinity;

  private messageId = 0;
  private seq = 0;
  private counter = 0;
  private pending: Uint8Array[] = [];
  private pendingChat: Uint8Array[] = [];
  private readonly chatRefusedFrom = new Set<string>();
  private windowTimer: ReturnType<typeof setTimeout> | null = null;
  private announceTimer: ReturnType<typeof setTimeout> | null = null;
  private expiryTimer: ReturnType<typeof setTimeout> | null = null;
  private waitTimer: ReturnType<typeof setTimeout> | null = null;
  private blobWaitTimer: ReturnType<typeof setTimeout> | null = null;
  private blobRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private blobRetries = 0;
  private readonly jitterTimers = new Set<ReturnType<typeof setTimeout>>();
  private awaiting = false;
  private everyoneSent = false;
  private offerTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly wantedBlobs = new Map<string, Wanted>();
  private readonly requestedBlobs = new Map<string, Asked>();
  private readonly hashing = new Map<string, number>();

  private outChain: Promise<void> = Promise.resolve();
  private inChain: Promise<void> = Promise.resolve();
  private readonly offs: (() => void)[] = [];
  private held: Held | null = null;
  private heldAt = -Infinity;
  readonly stats = { decryptFailures: 0, unknownSigner: 0, badSignature: 0, replays: 0, applied: 0, chatApplied: 0, chatRefused: 0 };

  private deviceKey: Uint8Array | null = null;

  constructor(private readonly host: CollabHost) {
    this.sessionId = toHex(host.crypto.randomBytes(SID_BYTES));
    const doc = host.document;
    this.offs.push(doc.onLocalUpdate((u) => this.localUpdate(u)));
    this.offs.push(doc.presence.onLocalUpdate((b) => this.localPresence(b)));
    this.offs.push(doc.presence.onPeers(() => this.host.changed()));
    if (host.chat) this.offs.push(host.chat.onUpdate((u) => this.localChatUpdate(u)));
  }

  setDeviceKey(key: Uint8Array): void {
    this.deviceKey = key.slice();
  }

  isJoined(): boolean {
    return this.joined !== null;
  }

  isLost(): boolean {
    return this.lost;
  }

  roomId(): string | null {
    return this.joined?.keys.roomId ?? null;
  }

  epoch(): number | null {
    return this.joined?.keys.epoch ?? null;
  }

  join(access: ProjectAccess): void {
    if (this.closed || this.lost) return;
    this.trust(access);
    if (this.joined && this.joined.keys.roomId === access.roomId && this.joined.keys.epoch === access.epoch) return;
    if (this.joined) void this.leaveRoom({ leaving: false, flush: false });
    this.enter(access);
  }

  setAccess(access: ProjectAccess): void {
    if (this.closed || this.lost) return;
    const was = new Set(this.access?.editors.map((e) => e.publicKey).filter((key) => this.listed(key)) ?? []);
    this.trust(access);
    if (!this.joined) return;
    if (this.joined.keys.roomId !== access.roomId || this.joined.keys.epoch !== access.epoch) {
      void this.leaveRoom({ leaving: false, flush: false });
      this.enter(access);
      return;
    }
    this.askDropped((key) => !was.has(key));
  }

  setPending(next: ProjectAccess | null): void {
    if (this.closed || this.lost) return;
    const before = this.withdrawn;
    const removed = new Set<string>();
    if (next && this.access && next.epoch > this.access.epoch) {
      const kept = new Set(next.editors.map((e) => e.publicKey));
      for (const e of this.access.editors) if (!kept.has(e.publicKey)) removed.add(e.publicKey);
    }
    this.withdrawn = removed;
    this.askDropped((key) => before.has(key));
  }

  private trust(access: ProjectAccess | null): void {
    this.access = access;
    this.withdrawn = new Set();
  }

  private askDropped(newly: (key: string) => boolean): void {
    for (const [session, key] of [...this.dropped]) {
      if (!this.listed(key) || !newly(key)) continue;
      this.dropped.delete(session);
      this.targeted(session, true);
    }
  }

  async moveTo(access: ProjectAccess): Promise<void> {
    if (this.closed || this.lost) return;
    const old = this.joined;
    this.trust(access);
    if (old && (old.keys.roomId !== access.roomId || old.keys.epoch !== access.epoch)) {
      this.send({ type: 'moved', epoch: access.epoch }, old);
      this.releaseHeld(true);
      this.joined = null;
      this.resetRoomState();
      const leaving = this.leaveRoom({ leaving: false, flush: false, later: access.epoch }, old);
      this.enter(access);
      await leaving;
      return;
    }
    if (!this.joined) this.enter(access);
  }

  lose(): void {
    if (this.closed || this.lost) return;
    this.lost = true;
    this.endFarewells();
    void this.leaveRoom({ leaving: false, flush: false });
    this.host.changed();
  }

  leave(): Promise<void> {
    this.releaseHeld(true);
    this.endFarewells();
    this.trust(null);
    return this.leaveRoom({ leaving: true, flush: true });
  }

  knowsPeer(): boolean {
    const now = this.host.now();
    for (const at of this.heard.values()) if (now - at < PRESENT_MS) return true;
    return false;
  }

  saver(): 'me' | 'peer' | 'none' {
    const me = this.host.role() === 'editor' && this.host.canSave() ? this.sessionId : null;
    let best = me;
    let who: 'me' | 'peer' = 'me';
    for (const [id, e] of this.freshEditors()) {
      if (!e.canSave) continue;
      if (best === null || id < best) {
        best = id;
        who = 'peer';
      }
    }
    return best === null ? 'none' : who;
  }

  state(): CollabState {
    if (this.lost) return { status: 'access-lost' };
    const j = this.joined;
    if (!j) return { status: 'off' };
    const open = j.statuses.filter((s) => s.state === 'open').length;
    if (open > 0) return { status: 'live', relaysOpen: open, relayCount: j.statuses.length, peers: this.peers(), saver: this.saver() };
    if (j.statuses.length > 0 && j.statuses.every((s) => s.state === 'refused')) return { status: 'unreachable', reason: 'room-full' };
    if (!j.openedOnce && j.statuses.some((s) => s.state === 'connecting')) return { status: 'connecting' };
    return { status: 'unreachable', reason: 'no-relay' };
  }

  peers(): CollabPeer[] {
    const editorsByPresence = new Set([...this.freshEditors()].map(([, e]) => e.presenceId));
    return this.host.document.presence.peers().map((p) => ({
      id: p.id,
      name: p.user.name,
      color: p.user.color,
      role: editorsByPresence.has(p.id) ? 'editor' : 'viewer',
      path: p.path,
    }));
  }

  canSaveChanged(): void {
    if (this.joined && this.knowsPeer()) this.announce();
    this.host.changed();
  }

  saved(revision: string, fingerprint: string): void {
    if (!this.joined || !this.knowsPeer() || this.host.role() !== 'editor') return;
    this.flushWindow();
    this.send({ type: 'saved', revision, fingerprint });
  }

  offerBlob(hash: string): void {
    if (!this.joined || !this.knowsPeer()) return;
    this.flushWindow();
    const now = this.host.now();
    this.sendCopy(hash, [...this.heard].filter(([, at]) => now - at < PRESENT_MS).map(([id]) => id));
  }

  private sendCopy(hash: string, askers: readonly string[]): void {
    const j = this.joined;
    const bytes = this.host.blob(hash);
    if (!j || !bytes || bytes.length > MAX_BLOB_BYTES) return;
    for (const c of j.copies) if (this.host.now() - c.sentAt >= COPY_GRACE_MS) j.copies.delete(c);
    const queued = [...j.copies].find((c) => c.hash === hash && (!c.started || askers.every((id) => c.askers.has(id))));
    if (queued) {
      for (const id of askers) queued.askers.add(id);
      return;
    }
    const copy: Copy = { hash, askers: new Set(askers), left: 0, sentAt: Infinity, started: false };
    j.copies.add(copy);
    this.send({ type: 'blob', hash, bytes }, j, copy);
  }

  async close(stored: ProjectAccess | null = null): Promise<void> {
    if (this.closed) return;
    this.closing = true;
    for (const j of [...this.farewells]) {
      if (j.farewell && j.farewell.next !== null && isOpen(j)) this.send({ type: 'moved', epoch: j.farewell.epoch }, j);
      else this.endFarewell(j);
    }
    if (this.farewells.size > 0) this.leaves.add(this.outChain.then(() => this.endFarewells()));
    const moved = this.joined && stored && stored.epoch > this.joined.keys.epoch ? stored.epoch : null;
    await this.leaveRoom({ leaving: true, flush: true, moved });
    await Promise.allSettled(this.leaves);
    this.closed = true;
    for (const off of this.offs.splice(0)) off();
    this.clearTimers();
  }

  private enter(access: ProjectAccess): void {
    if (this.host.transport.relayCount === 0) return;
    const keys = roomKeys(access);
    const perSecond = Math.max(1, Math.floor(this.host.transport.maxFramesPerSecond / 2));
    let joined: Joined | null = null;
    const pacer = new Pacer(perSecond, () => this.host.now(), (frame) => {
      if (!joined || joined.left) return;
      const copy = joined.copyOf.get(frame);
      if (copy) {
        copy.started = true;
        if (--copy.left === 0) copy.sentAt = this.host.now();
      }
      if (joined.requests.has(frame)) for (const [i, relay] of joined.statuses.entries()) if (relay.state === 'open') joined.asked.add(i);
      joined.room.send(frame);
    });
    const room = this.host.transport.join(access.roomId, {
      onFrame: (frame) => {
        const target = joined;
        if (!target || target.left || this.closed) return;
        this.inChain = this.inChain.then(() => this.receive(frame, target)).catch(() => {});
      },
      onStatus: (relays) => {
        if (joined) this.status(joined, relays);
      },
    });
    joined = { keys, room, pacer, copies: new Set(), copyOf: new WeakMap(), asked: new Set(), requests: new WeakSet(), statuses: room.status(), openedOnce: false, left: false, onOpen: null, farewell: null };
    this.joined = joined;
    if (joined.statuses.some((s) => s.state === 'open')) {
      joined.openedOnce = true;
      this.requestJoin();
    }
    this.host.changed();
  }

  private leaveRoom(say: Goodbye, which: Joined | null = this.joined): Promise<void> {
    const leaving = this.sayGoodbye(say, which);
    const done = (): void => void this.leaves.delete(leaving);
    this.leaves.add(leaving);
    void leaving.then(done, done);
    return leaving;
  }

  private async sayGoodbye(say: Goodbye, which: Joined | null): Promise<void> {
    if (!which || which.left) return;
    const moved = this.host.role() === 'editor' && this.deviceKey ? (say.moved ?? null) : null;
    let told = Promise.resolve(false);
    if (which === this.joined) {
      this.releaseHeld(true);
      if (say.flush) this.flushWindow();
      if (moved !== null) {
        this.send({ type: 'moved', epoch: moved }, which);
        told = this.outChain.then(() => isOpen(which));
      }
      if (say.leaving && this.host.role() === 'editor' && this.knowsPeer()) this.announce(true);
      this.joined = null;
      this.resetRoomState();
    }
    await this.outChain;
    which.pacer.flushAll();
    const untold = moved !== null && (!(await told) || !isOpen(which));
    if (untold && (isOpen(which) || (await this.opened(which, MOVED_CLOSE_MS)))) {
      this.send({ type: 'moved', epoch: moved }, which);
      await this.outChain;
      which.pacer.flushAll();
    }
    if (say.later !== undefined && !isOpen(which) && !this.closing && !this.lost && this.access) {
      this.sayMovedLater(which, say.later);
      return;
    }
    which.left = true;
    which.room.leave();
    if (!this.closed) this.host.changed();
  }

  private sayMovedLater(j: Joined, epoch: number): void {
    j.farewell = { epoch, saidAt: -Infinity, next: null, end: setTimeout(() => this.endFarewell(j), MOVED_RETRY_MS) };
    this.farewells.add(j);
  }

  private cueMoved(j: Joined): void {
    const f = j.farewell;
    if (!f || f.next !== null || j.left) return;
    f.next = setTimeout(() => {
      f.next = null;
      f.saidAt = this.host.now();
      this.send({ type: 'moved', epoch: f.epoch }, j);
    }, Math.max(SEND_WINDOW_MS, f.saidAt + TARGETED_EVERY_MS - this.host.now()));
  }

  private async heardAfterMove(frame: Uint8Array, j: Joined): Promise<void> {
    if (frameNonce(frame) === null) return;
    const plain = await openFrame(this.host.crypto, j.keys, frame).catch(() => null);
    if (plain && parseInner(plain)?.type === 'sync-request') this.cueMoved(j);
  }

  private endFarewell(j: Joined): void {
    const f = j.farewell;
    if (!f || !this.farewells.delete(j)) return;
    clearTimeout(f.end);
    if (f.next !== null) clearTimeout(f.next);
    j.pacer.flushAll();
    j.left = true;
    j.room.leave();
  }

  private endFarewells(): void {
    for (const j of [...this.farewells]) this.endFarewell(j);
  }

  private opened(j: Joined, ms: number): Promise<boolean> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        j.onOpen = null;
        resolve(false);
      }, ms);
      j.onOpen = () => {
        clearTimeout(timer);
        j.onOpen = null;
        resolve(true);
      };
    });
  }

  private resetRoomState(): void {
    this.heard.clear();
    for (const e of this.editors.values()) if (e.gapTimer !== null) clearTimeout(e.gapTimer);
    this.editors.clear();
    this.nonces.clear();
    this.partials.clear();
    this.dropped.clear();
    if (this.held) clearTimeout(this.held.timer);
    this.held = null;
    this.heldAt = -Infinity;
    this.departed.clear();
    this.lostAt = -Infinity;
    this.greetedAt = -Infinity;
    this.pending = [];
    this.pendingChat = [];
    this.chatRefusedFrom.clear();
    this.awaiting = false;
    this.everyoneSent = false;
    this.requestedBlobs.clear();
    this.wantedBlobs.clear();
    this.blobRetries = 0;
    this.clearTimers();
  }

  private clearTimers(): void {
    for (const t of [this.windowTimer, this.announceTimer, this.expiryTimer, this.waitTimer, this.offerTimer, this.blobWaitTimer, this.blobRetryTimer]) if (t !== null) clearTimeout(t);
    this.windowTimer = this.announceTimer = this.expiryTimer = this.waitTimer = this.offerTimer = this.blobWaitTimer = this.blobRetryTimer = null;
    for (const t of this.jitterTimers) clearTimeout(t);
    this.jitterTimers.clear();
    for (const e of this.editors.values()) {
      if (e.gapTimer !== null) clearTimeout(e.gapTimer);
      e.gapTimer = null;
    }
  }

  private status(j: Joined, relays: readonly RelayStatus[]): void {
    if (j.left || this.closed) return;
    const before = j.statuses;
    j.statuses = relays.map((r) => ({ ...r }));
    for (const [i, relay] of relays.entries()) if (relay.state !== 'open') j.asked.delete(i);
    const opened = relays.some((r, i) => r.state === 'open' && before[i]?.state !== 'open');
    if (opened) {
      j.openedOnce = true;
      if (!before.some((s) => s.state === 'open')) for (const copy of j.copies) if (copy.started) copy.askers.clear();
      j.onOpen?.();
      this.cueMoved(j);
      if (j === this.joined) this.breakCopies(null);
      if (j === this.joined && !this.awaiting) this.requestJoin();
    }
    if (!sameStatuses(before, relays)) this.host.changed();
  }

  private send(message: Message, to: Joined | null = this.joined, copy: Copy | null = null): void {
    if (!to || to.left) return;
    const signed = isSignedType(message.type);
    if (signed && (this.host.role() !== 'editor' || !this.deviceKey)) return;
    const id = ++this.messageId;
    const chunkBytes = Math.max(1024, Math.min(CHUNK_BODY_BYTES, this.host.transport.maxFrameBytes - FRAME_OVERHEAD));
    const presence = message.type === 'presence';
    const bulk = message.type === 'blob';
    this.outChain = this.outChain
      .then(async () => {
        const frames = await sealMessage(this.host.crypto, to.keys, this.sessionId, id, message, { signerKey: signed ? this.deviceKey : null, chunkBytes });
        if (to.left) return;
        if (copy) {
          copy.left = frames.length;
          for (const f of frames) to.copyOf.set(f, copy);
        }
        if (message.type === 'sync-request' && message.target === null) for (const f of frames) to.requests.add(f);
        for (const f of frames) to.pacer.push(f, presence, bulk);
      })
      .catch(() => {
        if (copy) to.copies.delete(copy);
      });
  }

  private localUpdate(update: Uint8Array): void {
    if (this.closed || !this.joined || this.host.role() !== 'editor') return;
    this.pending.push(update);
    if (this.windowTimer === null) {
      this.windowTimer = setTimeout(() => {
        this.windowTimer = null;
        this.flushWindow();
      }, SEND_WINDOW_MS);
    }
  }

  private localChatUpdate(update: Uint8Array): void {
    if (this.closed || !this.joined || this.host.role() !== 'editor') return;
    this.pendingChat.push(update);
    if (this.windowTimer === null) {
      this.windowTimer = setTimeout(() => {
        this.windowTimer = null;
        this.flushWindow();
      }, SEND_WINDOW_MS);
    }
  }

  private flushWindow(): void {
    if (this.windowTimer !== null) clearTimeout(this.windowTimer);
    this.windowTimer = null;
    const updates = this.pending;
    const chat = this.pendingChat;
    this.pending = [];
    this.pendingChat = [];
    if (!this.joined || !this.knowsPeer()) return;
    if (updates.length > 0) this.send({ type: 'update', seq: ++this.seq, replyTo: null, updates });
    if (chat.length > 0) this.send({ type: 'chat-update', seq: ++this.seq, replyTo: null, updates: chat });
  }

  private localPresence(bytes: Uint8Array): void {
    if (this.closed || !this.joined || !this.knowsPeer()) return;
    this.send({ type: 'presence', bytes });
  }

  private announce(leaving = false): void {
    if (this.host.role() !== 'editor' || !this.joined) return;
    const doc = this.host.document;
    this.send({
      type: 'editor-state',
      counter: ++this.counter,
      time: this.host.now(),
      canSave: this.host.canSave(),
      leaving,
      lastSeq: this.seq,
      presenceId: doc.presence.id,
      vector: doc.stateVector(),
    });
    if (!leaving && this.host.chat) this.send({ type: 'chat-state', vector: this.host.chat.encodeStateVector() });
    if (!leaving) this.armAnnounce();
  }

  private armAnnounce(): void {
    if (this.announceTimer !== null) clearTimeout(this.announceTimer);
    this.announceTimer = null;
    if (this.host.role() !== 'editor' || !this.joined) return;
    this.announceTimer = setTimeout(() => {
      this.announceTimer = null;
      if (this.joined && (this.knowsPeer() || this.lingering())) this.announce();
    }, ANNOUNCE_MS);
  }

  private requestJoin(): void {
    this.awaiting = true;
    this.everyoneSent = false;
    this.joined?.asked.clear();
    this.sendRequest(false, null);
    this.armWait();
  }

  private armWait(): void {
    if (this.waitTimer !== null) clearTimeout(this.waitTimer);
    this.waitTimer = setTimeout(() => {
      this.waitTimer = null;
      const j = this.joined;
      if (!this.awaiting || !j) return;
      if (!this.knowsPeer() && j.statuses.some((relay, i) => relay.state === 'open' && !j.asked.has(i))) {
        this.requestJoin();
        return;
      }
      if (this.knowsPeer() && !this.everyoneSent) {
        this.everyoneSent = true;
        this.sendRequest(true, null);
        this.armWait();
        return;
      }
      this.answered();
    }, ANSWER_WAIT_MS);
  }

  private sendRequest(everyone: boolean, target: string | null): void {
    this.send({ type: 'sync-request', everyone, target, vector: this.host.document.stateVector() });
    if (this.host.chat && target !== null) this.send({ type: 'chat-request', everyone, target, vector: this.host.chat.encodeStateVector() });
  }

  private answered(): void {
    if (!this.awaiting) return;
    this.awaiting = false;
    if (this.waitTimer !== null) clearTimeout(this.waitTimer);
    this.waitTimer = null;
    for (const [id, e] of this.freshEditors()) {
      this.checkLacks(id, e);
      this.checkChatLacks(id, e);
    }
    this.checkBlobs();
    if (this.knowsPeer()) this.announce();
  }

  private targeted(session: string, force = false): void {
    const e = this.editors.get(session);
    const now = this.host.now();
    if (e && !force && now - e.lastTargeted < TARGETED_EVERY_MS) return;
    if (e) e.lastTargeted = now;
    this.sendRequest(false, session);
  }

  private checkLacks(id: string, e: EditorInfo): void {
    if (this.awaiting || this.held) return;
    let lacks: boolean;
    try {
      lacks = this.host.document.lacks(e.vector);
    } catch {
      return;
    }
    if (lacks) this.targeted(id);
  }

  private checkChatLacks(id: string, e: EditorInfo): void {
    const chat = this.host.chat;
    if (this.awaiting || this.held || !chat || !e.chatVector || this.chatRefusedFrom.has(id)) return;
    if (sameBytes(e.chatVector, chat.encodeStateVector())) return;
    const now = this.host.now();
    if (now - e.lastChatTargeted < TARGETED_EVERY_MS) return;
    e.lastChatTargeted = now;
    this.send({ type: 'chat-request', everyone: false, target: id, vector: chat.encodeStateVector() });
  }

  private missingBlobs(): Set<string> {
    const missing = new Set<string>();
    for (const entry of this.host.document.listFiles().values()) if (entry.kind === 'binary' && !this.host.hasBlob(entry.hash)) missing.add(entry.hash);
    return missing;
  }

  private checkBlobs(live = false): void {
    if (!this.joined) return;
    const now = this.host.now();
    const missing = this.missingBlobs();
    for (const hash of this.wantedBlobs.keys()) if (!missing.has(hash)) this.wantedBlobs.delete(hash);
    for (const hash of missing) {
      if (!this.wantedBlobs.has(hash)) this.wantedBlobs.set(hash, live ? { askAt: now + OFFER_WAIT_MS, latest: now + PARTIAL_MS } : { askAt: now, latest: now });
    }
    if (missing.size === 0) return;
    this.armBlobRetry();
    if (this.awaiting || !this.knowsPeer()) return;
    const ask: string[] = [];
    for (const [hash, wanted] of this.wantedBlobs) {
      if (this.requestedBlobs.has(hash)) continue;
      if (this.copyComing(hash)) {
        wanted.askAt = now + ANSWER_WAIT_MS;
        continue;
      }
      if (wanted.askAt <= now && now < wanted.latest && this.blobArriving()) wanted.askAt = now + OFFER_WAIT_MS;
      if (wanted.askAt <= now) ask.push(hash);
    }
    for (let i = 0; i < ask.length; i += MAX_BLOB_REQUEST) {
      const hashes = ask.slice(i, i + MAX_BLOB_REQUEST);
      for (const h of hashes) this.requestedBlobs.set(h, { due: now + ANSWER_WAIT_MS, everyone: false });
      this.send({ type: 'blob-request', everyone: false, hashes });
    }
    this.armOffer();
    this.armBlobWait();
  }

  private armOffer(): void {
    if (this.offerTimer !== null) return;
    const now = this.host.now();
    let next = Infinity;
    for (const wanted of this.wantedBlobs.values()) if (wanted.askAt > now) next = Math.min(next, wanted.askAt);
    if (!Number.isFinite(next)) return;
    this.offerTimer = setTimeout(() => {
      this.offerTimer = null;
      this.checkBlobs();
    }, next - now);
  }

  private armBlobWait(): void {
    if (this.blobWaitTimer !== null || this.requestedBlobs.size === 0) return;
    const next = Math.min(...[...this.requestedBlobs.values()].map((r) => r.due));
    this.blobWaitTimer = setTimeout(() => {
      this.blobWaitTimer = null;
      this.blobsDue();
    }, Math.max(1, next - this.host.now()));
  }

  private blobsDue(): void {
    const now = this.host.now();
    const still: string[] = [];
    for (const [hash, asked] of this.requestedBlobs) {
      if (this.host.hasBlob(hash)) this.requestedBlobs.delete(hash);
      else if (asked.due > now) continue;
      else if (this.copyComing(hash)) asked.due = now + ANSWER_WAIT_MS;
      else if (asked.everyone) this.requestedBlobs.delete(hash);
      else {
        still.push(hash);
        this.requestedBlobs.set(hash, { due: now + ANSWER_WAIT_MS, everyone: true });
      }
    }
    for (let i = 0; i < still.length; i += MAX_BLOB_REQUEST) this.send({ type: 'blob-request', everyone: true, hashes: still.slice(i, i + MAX_BLOB_REQUEST) });
    if (still.length > 0) this.armBlobRetry();
    this.armBlobWait();
  }

  private armBlobRetry(): void {
    if (this.blobRetryTimer !== null || !this.joined) return;
    const wait = Math.min(BLOB_RETRY_MAX_MS, BLOB_RETRY_MS * 2 ** this.blobRetries);
    this.blobRetryTimer = setTimeout(() => {
      this.blobRetryTimer = null;
      if (!this.joined || this.closed) return;
      if (this.missingBlobs().size === 0) {
        this.blobRetries = 0;
        return;
      }
      if (!this.blobArriving()) {
        this.blobRetries++;
        this.checkBlobs();
      }
      this.armBlobRetry();
    }, wait);
  }

  private copyComing(hash: string): boolean {
    return this.hashing.has(hash) || this.arriving((p) => p.hash === hash);
  }

  private blobArriving(): boolean {
    return this.hashing.size > 0 || this.arriving(() => true);
  }

  private arriving(which: (p: Partial) => boolean): boolean {
    const now = this.host.now();
    for (const mine of this.partials.values()) for (const p of mine.values()) if (p.type === 'blob' && !p.broken && now - p.lastAt < PARTIAL_MS && which(p)) return true;
    return false;
  }

  private breakCopies(from: string | null): void {
    for (const [sender, mine] of this.partials) if (from === null || sender === from) for (const p of mine.values()) p.broken = true;
  }

  private async receive(frame: Uint8Array, j: Joined): Promise<void> {
    if (j.farewell) return this.heardAfterMove(frame, j);
    if (this.closed || j !== this.joined) return;
    const nonce = frameNonce(frame);
    if (nonce === null) return;
    this.pruneNonces();
    if (this.nonces.has(nonce)) {
      this.stats.replays++;
      return;
    }
    let plain: Uint8Array;
    try {
      plain = await openFrame(this.host.crypto, j.keys, frame);
    } catch {
      this.stats.decryptFailures++;
      return;
    }
    if (j !== this.joined || this.closed) return;
    if (this.nonces.has(nonce)) return;
    this.nonces.set(nonce, this.host.now());
    const inner = parseInner(plain);
    if (!inner || inner.sender === this.sessionId) return;
    if (inner.signed !== isSignedType(inner.type)) return;
    let signer: string | null = null;
    if (inner.signed && inner.signer) {
      signer = toBase64url(inner.signer);
      if (this.refuses(inner.sender, signer)) return;
      if (!(await verifyInner(this.host.crypto, j.keys, inner))) {
        this.stats.badSignature++;
        return;
      }
      if (j !== this.joined || this.closed) return;
      if (this.refuses(inner.sender, signer)) return;
    }
    const body = this.assemble(inner, signer);
    if (!body) return;
    const message = decodeBody(inner.type, body);
    if (!message) return;
    if (message.type === 'blob' && this.departed.has(inner.sender) && !this.heard.has(inner.sender)) {
      this.dispatch(inner.sender, signer, message);
      return;
    }
    const first = !this.knowsPeer();
    const before = this.heard.get(inner.sender);
    const now = this.host.now();
    const unknown = before === undefined || now - before >= PRESENT_MS;
    this.heard.set(inner.sender, now);
    if (!this.dispatch(inner.sender, signer, message)) {
      if (before === undefined) this.heard.delete(inner.sender);
      else this.heard.set(inner.sender, before);
      return;
    }
    this.armExpiry();
    if (unknown && message.type !== 'sync-request' && this.heard.has(inner.sender)) this.greet(inner.sender);
    if (first && this.knowsPeer()) {
      if (this.announceTimer === null) this.armAnnounce();
      this.host.changed();
    }
  }

  private listed(publicKey: string): boolean {
    if (this.withdrawn.has(publicKey)) return false;
    return this.access?.editors.some((e) => e.publicKey === publicKey) ?? false;
  }

  private refuses(session: string, signer: string): boolean {
    if (this.listed(signer)) return false;
    this.stats.unknownSigner++;
    this.dropped.set(session, signer);
    if (!this.withdrawn.has(signer)) void this.host.rereadAccess(false);
    return true;
  }

  private pruneNonces(): void {
    const now = this.host.now();
    for (const [n, at] of this.nonces) {
      if (now - at < NONCE_MS) break;
      this.nonces.delete(n);
    }
  }

  private assemble(inner: Inner, signer: string | null): Uint8Array | null {
    if (inner.count === 1) return inner.chunk;
    const now = this.host.now();
    const chunkBytes = CHUNK_BODY_BYTES;
    if (inner.count * chunkBytes > MAX_MESSAGE_BYTES + chunkBytes) return null;
    let mine = this.partials.get(inner.sender);
    if (!mine) {
      mine = new Map();
      this.partials.set(inner.sender, mine);
    }
    for (const [id, p] of mine) if (now - p.lastAt >= PARTIAL_MS) mine.delete(id);
    let p = mine.get(inner.messageId);
    if (!p) {
      while (mine.size >= MAX_PARTIALS_PER_SENDER) {
        const oldest = mine.keys().next().value;
        if (oldest === undefined) break;
        mine.delete(oldest);
      }
      p = { type: inner.type, count: inner.count, parts: new Array<Uint8Array | undefined>(inner.count), got: 0, bytes: 0, lastAt: now, signer, hash: null, broken: inner.index > 0 };
      mine.set(inner.messageId, p);
    }
    if (p.type !== inner.type || p.count !== inner.count || p.signer !== signer) return null;
    if (p.parts[inner.index]) return null;
    p.parts[inner.index] = inner.chunk;
    p.lastAt = now;
    if (inner.type === 'blob' && inner.index === 0 && inner.chunk.length >= 32) p.hash = toHex(inner.chunk.subarray(0, 32));
    p.got++;
    if (p.got > inner.index) p.broken = false;
    p.bytes += inner.chunk.length;
    if (p.bytes > MAX_MESSAGE_BYTES) {
      mine.delete(inner.messageId);
      return null;
    }
    if (p.got < p.count) return null;
    mine.delete(inner.messageId);
    return concat(...(p.parts as Uint8Array[]));
  }

  private dispatch(from: string, signer: string | null, m: Message): boolean {
    switch (m.type) {
      case 'update':
        if (!this.hold(from, signer, m)) this.onUpdate(from, signer, m);
        return true;
      case 'editor-state':
        return this.onEditorState(from, signer, m);
      case 'saved':
        this.host.peerSaved(m.revision, m.fingerprint);
        return true;
      case 'moved':
        if (this.access && m.epoch > this.access.epoch) this.onMoved();
        return true;
      case 'sync-request':
        this.onRequest(from, m);
        return true;
      case 'presence':
        this.host.document.presence.applyRemote(m.bytes);
        return true;
      case 'blob-request':
        this.onBlobRequest(from, m);
        return true;
      case 'blob':
        void this.onBlob(m);
        return true;
      case 'chat-update':
        if (!this.hold(from, signer, m)) this.onChatUpdate(from, signer, m);
        return true;
      case 'chat-state':
        this.onChatState(from, signer, m);
        return true;
      case 'chat-request':
        this.onChatRequest(from, m);
        return true;
    }
  }

  private greet(from: string): void {
    if (this.awaiting) return;
    const now = this.host.now();
    if (now - this.greetedAt < TARGETED_EVERY_MS) return;
    this.greetedAt = now;
    if (this.host.role() === 'editor') {
      this.announce();
      return;
    }
    const snapshot = this.host.document.presence.snapshot();
    if (snapshot) this.send({ type: 'presence', bytes: snapshot });
    else this.targeted(from, true);
  }

  private lingering(): boolean {
    return this.host.now() - this.lostAt < LINGER_MS;
  }

  private departedCounter(from: string): number {
    const d = this.departed.get(from);
    if (!d) return -1;
    if (this.host.now() - d.at >= CLOCK_SKEW_MS) {
      this.departed.delete(from);
      return -1;
    }
    return d.counter;
  }

  private editor(from: string, signer: string | null): EditorInfo {
    let e = this.editors.get(from);
    if (!e) {
      e = { publicKey: signer ?? '', counter: 0, lastAt: -Infinity, canSave: false, presenceId: '', vector: new Uint8Array(), maxSeq: null, missing: new Set(), lastTargeted: -Infinity, gapTimer: null, chatVector: null, lastChatTargeted: -Infinity };
      this.editors.set(from, e);
    }
    return e;
  }

  private onMoved(): void {
    const read = this.host.rereadAccess(true);
    if (!this.held) {
      if (this.host.now() - this.heldAt < HOLD_EVERY_MS) return;
      this.held = { items: [], bytes: 0, timer: setTimeout(() => this.releaseHeld(), HOLD_MS) };
    }
    const held = this.held;
    const ended = (): void => {
      if (this.held !== held) return;
      clearTimeout(held.timer);
      held.timer = setTimeout(() => this.releaseHeld(), HOLD_AFTER_READ_MS);
    };
    void read.then(ended, ended);
  }

  private hold(from: string, signer: string | null, message: AnyUpdate): boolean {
    const held = this.held;
    if (!held) return false;
    if (message.seq > 0) this.track(from, signer, message.seq);
    held.items.push({ from, signer, message });
    held.bytes += message.updates.reduce((n, u) => n + u.length, HOLD_OVERHEAD);
    if (held.bytes > HOLD_BYTES) this.releaseHeld();
    return true;
  }

  private releaseHeld(leaving = false): void {
    const held = this.held;
    if (!held) return;
    this.held = null;
    this.heldAt = this.host.now();
    clearTimeout(held.timer);
    for (const { from, signer, message } of held.items) {
      if (signer === null || (leaving ? !this.listed(signer) : this.refuses(from, signer))) continue;
      if (message.type === 'update') this.onUpdate(from, signer, message, leaving);
      else this.onChatUpdate(from, signer, message);
    }
    if (leaving) return;
    for (const [id, e] of this.freshEditors()) {
      this.checkLacks(id, e);
      this.checkChatLacks(id, e);
    }
  }

  applyHeld(): void {
    this.releaseHeld(true);
  }

  private onUpdate(from: string, signer: string | null, m: Extract<Message, { type: 'update' }>, leaving = false): void {
    const doc = this.host.document;
    for (const u of m.updates) {
      try {
        doc.applyUpdate(u);
        this.stats.applied++;
      } catch {}
    }
    if (leaving) {
      this.host.applied?.();
      return;
    }
    if (m.seq > 0) this.track(from, signer, m.seq);
    if (m.replyTo === this.sessionId) this.answered();
    this.checkBlobs(m.seq > 0);
    this.host.applied?.();
  }

  private onChatUpdate(from: string, signer: string | null, m: Extract<Message, { type: 'chat-update' }>): void {
    const chat = this.host.chat;
    if (m.seq > 0) this.track(from, signer, m.seq);
    if (!chat || this.chatRefusedFrom.has(from)) return;
    if (m.seq > 0) {
      const author = this.emailOf(signer);
      for (const u of m.updates) {
        const authors = chat.authorsOf(u);
        if (authors && authors.some((a) => a.toLowerCase() !== author)) {
          this.stats.chatRefused++;
          this.chatRefusedFrom.add(from);
          return;
        }
      }
    }
    for (const u of m.updates) {
      try {
        chat.applyUpdate(u);
        this.stats.chatApplied++;
      } catch {}
    }
  }

  private emailOf(signer: string | null): string {
    if (signer === null) return '';
    return this.access?.editors.find((e) => e.publicKey === signer)?.email.toLowerCase() ?? '';
  }

  private onChatState(from: string, signer: string | null, m: Extract<Message, { type: 'chat-state' }>): void {
    const e = this.editor(from, signer);
    e.chatVector = m.vector;
    this.checkChatLacks(from, e);
  }

  private onChatRequest(from: string, m: Extract<Message, { type: 'chat-request' }>): void {
    if (this.host.role() !== 'editor' || !this.host.chat) return;
    if (m.target !== null) {
      if (m.target === this.sessionId) this.answerChat(from, m.vector);
      return;
    }
    if (m.everyone || this.isAnswerer()) this.answerChat(from, m.vector);
  }

  private answerChat(asker: string, vector: Uint8Array): void {
    const chat = this.host.chat;
    if (!chat) return;
    this.flushWindow();
    let update: Uint8Array;
    try {
      update = chat.encodeUpdateSince(vector);
    } catch {
      return;
    }
    this.send({ type: 'chat-update', seq: 0, replyTo: asker, updates: [update] });
  }

  private track(from: string, signer: string | null, seq: number): void {
    const e = this.editor(from, signer);
    if (e.maxSeq === null) e.maxSeq = seq;
    else if (seq > e.maxSeq) {
      for (let s = e.maxSeq + 1; s < seq && e.missing.size < 1000; s++) e.missing.add(s);
      e.maxSeq = seq;
    }
    e.missing.delete(seq);
    this.armGap(from, e);
  }

  private armGap(from: string, e: EditorInfo): void {
    if (e.missing.size === 0) {
      if (e.gapTimer !== null) clearTimeout(e.gapTimer);
      e.gapTimer = null;
      return;
    }
    if (e.gapTimer !== null) return;
    e.gapTimer = setTimeout(() => {
      e.gapTimer = null;
      if (e.missing.size === 0 || this.editors.get(from) !== e) return;
      const wait = e.lastTargeted + TARGETED_EVERY_MS - this.host.now();
      if (wait > 0) {
        e.gapTimer = setTimeout(() => {
          e.gapTimer = null;
          this.armGap(from, e);
        }, wait);
        return;
      }
      e.missing.clear();
      this.targeted(from);
    }, GAP_MS);
  }

  private onEditorState(from: string, signer: string | null, m: Extract<Message, { type: 'editor-state' }>): boolean {
    const now = this.host.now();
    if (Math.abs(m.time - now) > CLOCK_SKEW_MS) return false;
    const known = this.editors.get(from);
    if (m.counter <= Math.max(known?.counter ?? -1, this.departedCounter(from))) return false;
    if (m.leaving) {
      if (known?.gapTimer) clearTimeout(known.gapTimer);
      this.breakCopies(from);
      this.editors.delete(from);
      this.departed.set(from, { counter: m.counter, at: now });
      this.heard.delete(from);
      if (!this.knowsPeer()) this.lostAt = -Infinity;
      this.host.changed();
      return true;
    }
    const e = this.editor(from, signer);
    e.publicKey = signer ?? e.publicKey;
    e.counter = m.counter;
    e.lastAt = now;
    e.canSave = m.canSave;
    e.presenceId = m.presenceId;
    e.vector = m.vector;
    if (e.maxSeq === null) e.maxSeq = m.lastSeq;
    else if (m.lastSeq > e.maxSeq) {
      for (let s = e.maxSeq + 1; s <= m.lastSeq && e.missing.size < 1000; s++) e.missing.add(s);
      e.maxSeq = m.lastSeq;
    }
    this.armGap(from, e);
    this.checkLacks(from, e);
    this.armExpiry();
    this.host.changed();
    return true;
  }

  private onRequest(from: string, m: Extract<Message, { type: 'sync-request' }>): void {
    if (m.target === null) {
      this.breakCopies(from);
      for (const copy of this.joined?.copies ?? []) if (copy.started) copy.askers.delete(from);
    }
    if (this.host.role() !== 'editor') return;
    if (m.target !== null) {
      if (m.target === this.sessionId) this.answer(from, m.vector);
      return;
    }
    if (m.everyone || this.isAnswerer()) {
      this.answer(from, m.vector);
      return;
    }
    const r = this.host.crypto.randomBytes(2);
    const delay = (((r[0] ?? 0) << 8) | (r[1] ?? 0)) % (ANSWER_JITTER_MS + 1);
    const timer = setTimeout(() => {
      this.jitterTimers.delete(timer);
      if (this.joined) this.announce();
    }, delay);
    this.jitterTimers.add(timer);
  }

  private isAnswerer(): boolean {
    for (const [id] of this.freshEditors()) if (id < this.sessionId) return false;
    return true;
  }

  private answer(asker: string, vector: Uint8Array): void {
    this.flushWindow();
    let update: Uint8Array | null = null;
    try {
      update = this.host.document.updateSince(vector);
    } catch {}
    this.send({ type: 'update', seq: 0, replyTo: asker, updates: update ? [update] : [] });
    this.announce();
    const snapshot = this.host.document.presence.snapshot();
    if (snapshot) this.send({ type: 'presence', bytes: snapshot });
  }

  private onBlobRequest(from: string, m: Extract<Message, { type: 'blob-request' }>): void {
    if (!m.everyone && !(this.host.role() === 'editor' && this.isAnswerer())) return;
    for (const hash of m.hashes) this.sendCopy(hash, [from]);
  }

  private async onBlob(m: Extract<Message, { type: 'blob' }>): Promise<void> {
    if (m.bytes.length > MAX_BLOB_BYTES || this.host.hasBlob(m.hash)) return;
    const used = [...this.host.document.listFiles().values()].some((e) => e.kind === 'binary' && e.hash === m.hash);
    if (!used) return;
    this.hashing.set(m.hash, (this.hashing.get(m.hash) ?? 0) + 1);
    const actual = await this.host.crypto.sha256Hex(m.bytes).finally(() => {
      const left = (this.hashing.get(m.hash) ?? 1) - 1;
      if (left > 0) this.hashing.set(m.hash, left);
      else this.hashing.delete(m.hash);
    });
    if (actual !== m.hash || this.closed || this.host.hasBlob(m.hash)) return;
    this.requestedBlobs.delete(m.hash);
    this.host.addBlob(m.hash, m.bytes);
  }

  private *freshEditors(): Generator<[string, EditorInfo]> {
    const now = this.host.now();
    for (const [id, e] of this.editors) if (now - e.lastAt < PRESENT_MS) yield [id, e];
  }

  private armExpiry(): void {
    if (this.expiryTimer !== null) clearTimeout(this.expiryTimer);
    this.expiryTimer = null;
    let next = Infinity;
    for (const at of this.heard.values()) next = Math.min(next, at + PRESENT_MS);
    for (const e of this.editors.values()) if (Number.isFinite(e.lastAt)) next = Math.min(next, e.lastAt + PRESENT_MS);
    if (!Number.isFinite(next)) return;
    const now = this.host.now();
    this.expiryTimer = setTimeout(() => {
      this.expiryTimer = null;
      const t = this.host.now();
      const had = this.heard.size > 0;
      for (const [id, at] of this.heard) if (t - at >= PRESENT_MS) this.heard.delete(id);
      for (const [id, e] of this.editors) {
        if (t - e.lastAt < PRESENT_MS) continue;
        if (e.gapTimer !== null) clearTimeout(e.gapTimer);
        this.editors.delete(id);
        if (e.counter > 0) this.departed.set(id, { counter: e.counter, at: t });
      }
      if (had && !this.knowsPeer()) {
        this.lostAt = t;
        if (this.announceTimer === null) this.armAnnounce();
      }
      if (!this.knowsPeer() && !this.lingering() && this.announceTimer !== null) {
        clearTimeout(this.announceTimer);
        this.announceTimer = null;
      }
      this.armExpiry();
      this.host.changed();
    }, Math.max(1, next - now));
  }
}
