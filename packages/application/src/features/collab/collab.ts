/*
 * The collaboration session: one project's encrypted room on untrusted relays.
 *
 * WIRE LAYOUT, version 1. All integers are big-endian.
 *
 * Frame (what a relay carries; nothing in it is readable without the room key):
 *
 *   offset  size  field
 *   0       1     version = 1 (a later layout changes this byte first)
 *   1       12    nonce: 12 random bytes, fresh for every frame
 *   13      n+16  AES-256-GCM ciphertext of the plaintext below, ending with the 16-byte tag
 *
 *   key:             the room key (32 bytes, from the access list)
 *   associated data: version (1) || roomId (32 bytes, its ASCII text) || epoch (u32)
 *   So a frame decrypts only in the room and epoch it was made for.
 *
 * Plaintext:
 *
 *   offset  size  field
 *   0       1     message type: 1 update, 2 editor-state, 3 saved, 4 moved,
 *                 5 sync-request, 6 presence, 7 blob-request, 8 blob,
 *                 9 chat-update, 10 chat-state, 11 chat-request (M4i)
 *   1       1     flags: bit 0 = signed; the other bits are 0
 *   2       16    sender session id (16 random bytes, one per open session)
 *   18      4     message id (u32, per sender, starts at 1, +1 per message)
 *   22      2     chunk index (u16, 0-based)
 *   24      2     chunk count (u16, 1 or more)
 *   26      4     L, the length of this chunk of the body (u32)
 *   30      L     this chunk of the body
 *   signed only:
 *   30+L    32    signer: the Ed25519 public key of the sender's device
 *   62+L    64    Ed25519 signature
 *
 *   Signed bytes: SIGNATURE_LABEL (the ASCII text "room-message-signature-v1")
 *   || 0x00 || roomId (32 bytes) || epoch (u32) || plaintext[0, 30+L), that is
 *   the type, flags, sender, message id, the chunk's position and the chunk.
 *   update, editor-state, saved, moved, chat-update and chat-state must be
 *   signed; the other types must not be. A body over CHUNK_BODY_BYTES is split, each chunk in its own frame
 *   with its own signature, and is used only once every chunk arrived.
 *
 * Bodies (str: u16 length + UTF-8; bytes: u32 length + bytes; sid: 16 bytes,
 * all zero for "none"; hash: the 32 bytes of a SHA-256):
 *
 *   update        u32 seq (0: an answer, outside the sequence) | sid replyTo | u32 n | n × bytes update
 *   editor-state  u32 counter | f64 time (ms since 1970) | u8 flags (bit 0 canSave, bit 1 leaving)
 *                 | u32 lastSeq (the last update seq sent) | str presence id | bytes state vector
 *   saved         str revision | str content fingerprint
 *   moved         u32 epoch (the new one; nothing else)
 *   sync-request  u8 flags (bit 0 everyone) | sid target (zero: untargeted) | bytes state vector
 *   presence      bytes presence update
 *   blob-request  u8 flags (bit 0 everyone) | u8 n (1 to 16) | n × hash
 *   blob          hash | the rest: the bytes
 *   chat-update   as update, for the chat document; its seq is the sender's one sequence, shared with update
 *   chat-state    bytes chat state vector (sent right after each editor-state that is not `leaving`)
 *   chat-request  as sync-request, with the chat's state vector (beside every targeted sync-request, and on its own when an announced chat-state differs)
 *
 * The chat (M4i) is a second document carried the same way: a chat update is
 * signed and checked against the access list like content, a viewer's is
 * refused and counted (unknownSigner) by every client, and the chat's state
 * vector is announced and healed like the document's (a gap in the shared
 * sequence asks for both). Who wrote a change: the signer's email in the
 * access list. A chat-update with seq > 0 (a change its sender just made)
 * whose message versions name another author (ChatDocument.authorsOf) is
 * refused whole, counted (chatRefused), and every later chat-update from that
 * session in this room is ignored, answers included. An answer (seq 0)
 * carries other people's messages, so its authors are not checked; what any
 * copy holds is shown through the domain's chatView alike everywhere.
 * Older clients ignore the three new types (an unknown type is dropped).
 *
 * Trust comes from this device's own copy of the access list: a signature
 * counts only when its signer is in `editors` there. Nothing received through
 * the room adds a key, changes the room or changes a role.
 */
import { fromBase64url, toBase64url, type ProjectAccess } from '@core/domain';
import type { CollabPeer, CollabState } from './api';
import type { ProjectRole } from '../../shared/roles';
import type { CollabTransportPort, RelayStatus, Room } from './collab-transport-port';
import type { CryptoPort } from '../../shared/ports/crypto';
import type { ChatDocument } from '../chat/chat-document-port';
import type { ProjectDocument } from '../../shared/ports/project-document';

// --- the plan's constants ---

export const SEND_WINDOW_MS = 200;
export const ANNOUNCE_MS = 10_000;
export const PRESENT_MS = 25_000;
export const ANSWER_WAIT_MS = 3_000;
export const GAP_MS = 2_000;
/**
 * A partial chunked message is dropped after this long with no new chunk. A
 * background tab's timers fire about once a minute, so a slow sender's chunks
 * can come a minute apart: a shorter wait would restart its copy forever.
 */
export const PARTIAL_MS = 120_000;
export const NONCE_MS = 60_000;
/** Rule 3: at most one targeted request per editor this often. */
export const TARGETED_EVERY_MS = 2_000;
/** Rule 2: a non-answering editor answers after a random delay up to this. */
export const ANSWER_JITTER_MS = 500;
/** An editor-state whose time is further than this from the receiver's clock is ignored. */
export const CLOCK_SKEW_MS = 60_000;
export const CHUNK_BODY_BYTES = 200_000;
export const MAX_MESSAGE_BYTES = 64 * 1024 * 1024;
export const MAX_BLOB_BYTES = 50 * 1024 * 1024;
export const MAX_PARTIALS_PER_SENDER = 4;
export const MAX_BLOB_REQUEST = 16;
/**
 * Rule 12: the bytes of a binary that someone just added follow the update that
 * names it, so that binary is asked for only when they did not start to arrive
 * in this time.
 */
export const OFFER_WAIT_MS = 1_500;
/**
 * A copy of a binary still answers its askers this long after its last frame
 * left: a request that was already on its way then is for that copy. Shorter
 * than OFFER_WAIT_MS and ANSWER_WAIT_MS: who asks again after those did not get it.
 */
export const COPY_GRACE_MS = 1_000;
/** Rule 12: a binary still missing after `everyone` is asked for again after this long, doubling each time up to BLOB_RETRY_MAX_MS. */
export const BLOB_RETRY_MS = 30_000;
export const BLOB_RETRY_MAX_MS = 300_000;
/**
 * After every peer went silent (no `leaving`), an editor keeps announcing for
 * this long. A background tab's timers are throttled to about one per minute,
 * so its frames can arrive more than PRESENT_MS apart; without this both
 * sides would forget each other and fall silent for good.
 */
export const LINGER_MS = 120_000;
/**
 * Between `moved` and the end of the read of Drive it sets off, the updates of
 * the old room wait, because the list to check them against is on its way
 * (hold()). They wait at most HOLD_MS and HOLD_BYTES, and at most
 * HOLD_AFTER_READ_MS once that read ended without a new room; then they are
 * applied as without the `moved`. A new wait starts at the earliest HOLD_EVERY_MS
 * after the last one, so that no one can stop the room with `moved` messages.
 */
export const HOLD_MS = 30_000;
export const HOLD_AFTER_READ_MS = 2_000;
export const HOLD_BYTES = 4 * 1024 * 1024;
export const HOLD_EVERY_MS = 60_000;
/** A session closed before its rotation's answer says `moved` as it leaves; with no relay open it waits this long for one. */
export const MOVED_CLOSE_MS = 1_000;
/**
 * After a rotation made with no relay open, the old room stays joined this long only to say `moved` there when one
 * opens: as long as the others' periodic Drive check (drive-sync's REMOTE_CHECK_MS) takes to tell them the same.
 */
export const MOVED_RETRY_MS = 60_000;
/** What a held update counts for besides its bytes. */
const HOLD_OVERHEAD = 256;

export const WIRE_VERSION = 1;
export const SIGNATURE_LABEL = 'room-message-signature-v1';
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const SID_BYTES = 16;
const HEADER_BYTES = 30;
const KEY_BYTES = 32;
const SIGNATURE_BYTES = 64;
/** Frame bytes around a chunk: version, nonce, header, signer, signature, tag. */
export const FRAME_OVERHEAD = 1 + NONCE_BYTES + HEADER_BYTES + KEY_BYTES + SIGNATURE_BYTES + TAG_BYTES;

// --- messages ---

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

/** Whether a message type must be signed (and no other type may be). */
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

/** Reads a body; every method throws on a short or malformed input. */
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

/** The body of a message. */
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

/** The message of a body, or null for a body that is not one (wrong length, unknown flags, trailing bytes). */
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

// --- frames ---

/** The room a frame belongs to, and its key. */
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

/** One message's frames, in order. `signer`: sign with the device key (must be given for the signed types). */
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

/** A frame's nonce as text, or null for a frame that is not version 1 or too short. */
export function frameNonce(frame: Uint8Array): string | null {
  if (frame.length < 1 + NONCE_BYTES + TAG_BYTES + HEADER_BYTES || frame[0] !== WIRE_VERSION) return null;
  return toHex(frame.subarray(1, 1 + NONCE_BYTES));
}

/** The plaintext of a frame; rejects (DecryptError) when it was not made with these keys. */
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
  /** What the signature covers (header and chunk). */
  header: Uint8Array;
}

/** A plaintext's fields, or null for one that is not well formed. */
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

// --- pacing ---

/** While live frames and binary chunks both wait, one frame in this many is a chunk. */
const BULK_EVERY = 5;

/**
 * Sends frames at most `perSecond` in any second; the rest wait, in two queues,
 * each in order. The live one (text, announcements, requests) goes ahead of the
 * chunks of binaries, so typing never waits for an image; while both wait, a
 * chunk still goes out every BULK_EVERY frames. A presence frame never waits
 * behind another presence frame: the newer one takes the older one's place.
 */
export class Pacer {
  private readonly live: { frame: Uint8Array; presence: boolean }[] = [];
  private readonly bulk: Uint8Array[] = [];
  /** Live frames sent ahead of waiting chunks since the last chunk. */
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

  /** Sends everything still queued now, whatever the pace (a session leaving the room). */
  flushAll(): void {
    this.stop();
    for (const q of this.live.splice(0)) this.out(q.frame);
    for (const frame of this.bulk.splice(0)) this.out(frame);
  }

  /** Drops what is queued and stops the timer. */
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

// --- the session ---

/** What the collaboration session needs from the project session that owns it. */
export interface CollabHost {
  readonly document: ProjectDocument;
  /** M4i: the project's chat, carried as a second document. */
  readonly chat?: ChatDocument;
  readonly crypto: CryptoPort;
  readonly transport: CollabTransportPort;
  now(): number;
  /** This session's role now (a viewer never signs). */
  role(): ProjectRole;
  /** This session can upload now (an editor with a token). */
  canSave(): boolean;
  hasBlob(hash: string): boolean;
  blob(hash: string): Uint8Array | undefined;
  /** A verified binary arrived (its hash checked, the document uses it). */
  addBlob(hash: string, bytes: Uint8Array): void;
  /** A verified `saved` from another editor. */
  peerSaved(revision: string, fingerprint: string): void;
  /** Re-read the access list from Drive: rate limited unless urgent. Resolves, and never rejects, once the read ended, whatever its result. */
  rereadAccess(urgent: boolean): Promise<void>;
  /** The state, the peers or the saver changed. */
  changed(): void;
  /** A peer's updates were applied to the document (one may carry only a version or a label, which fires no onChange). */
  applied?(): void;
}

interface EditorInfo {
  publicKey: string;
  counter: number;
  lastAt: number;
  canSave: boolean;
  presenceId: string;
  vector: Uint8Array;
  /** The highest update seq received (null: none yet). */
  maxSeq: number | null;
  missing: Set<number>;
  lastTargeted: number;
  gapTimer: ReturnType<typeof setTimeout> | null;
  /** M4i: the chat's state vector as last announced, and the last targeted chat request. */
  chatVector: Uint8Array | null;
  lastChatTargeted: number;
}

interface Partial {
  type: MessageType;
  count: number;
  parts: (Uint8Array | undefined)[];
  got: number;
  bytes: number;
  /** When its last chunk arrived. */
  lastAt: number;
  signer: string | null;
  /** A blob's hash, once its first chunk arrived. */
  hash: string | null;
  /** Some of it may never come: a relay connection was lost since its last chunk (breakCopies), or it began in the middle. */
  broken: boolean;
}

/** A binary the files use and this session lacks. */
interface Wanted {
  /** Not asked for before this time: its bytes were offered and may be on their way. */
  askAt: number;
  /** Asked for from this time on whatever else arrives. */
  latest: number;
}

/** A binary asked for in a request round. */
interface Asked {
  /** When the answer should have started to arrive. */
  due: number;
  /** The round's second request, to everyone, went out. */
  everyone: boolean;
}

/** A copy of a binary that this session sends: from the request until COPY_GRACE_MS after its last frame left the Pacer. */
interface Copy {
  readonly hash: string;
  /** The sessions it answers (for an offer, the peers known then). */
  readonly askers: Set<string>;
  /** Frames still in the Pacer. */
  left: number;
  /** When its last frame left. */
  sentAt: number;
  /** Its first frame left: a session that asks from now on cannot use it. */
  started: boolean;
}

type AnyUpdate = Extract<Message, { type: 'update' | 'chat-update' }>;

/** The updates that wait, after a `moved`, for the read of Drive. */
interface Held {
  readonly items: { from: string; signer: string | null; message: AnyUpdate }[];
  bytes: number;
  timer: ReturnType<typeof setTimeout>;
}

/** One room joined: its keys, its socket set and its own pace. */
interface Joined {
  readonly keys: RoomKeys;
  readonly room: Room;
  readonly pacer: Pacer;
  /** The copies of binaries being sent, and the copy each of their frames belongs to. */
  readonly copies: Set<Copy>;
  readonly copyOf: WeakMap<Uint8Array, Copy>;
  /** The relays (by position) that took the last untargeted request and have been open since; its frames, until they left. */
  readonly asked: Set<number>;
  readonly requests: WeakSet<Uint8Array>;
  statuses: readonly RelayStatus[];
  openedOnce: boolean;
  left: boolean;
  /** Called once when a relay of this room opens (opened()). */
  onOpen: (() => void) | null;
  /** Set once the session moved on and only says `moved` here (sayMovedLater). */
  farewell: Farewell | null;
}

/** What leaveRoom() says before it goes. */
interface Goodbye {
  leaving: boolean;
  flush: boolean;
  moved?: number | null;
  later?: number;
}

/** What a room moved out of with no relay open still has to say. */
interface Farewell {
  readonly epoch: number;
  /** When `moved` was last said. */
  saidAt: number;
  /** The next `moved`, when one is due. */
  next: ReturnType<typeof setTimeout> | null;
  /** The end of it (MOVED_RETRY_MS). */
  readonly end: ReturnType<typeof setTimeout>;
}

const isOpen = (j: Joined): boolean => j.statuses.some((s) => s.state === 'open');

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

const sameStatuses = (a: readonly RelayStatus[], b: readonly RelayStatus[]): boolean =>
  a.length === b.length && a.every((s, i) => s.state === b[i]?.state);

/**
 * A project's collaboration session. The state machine:
 *
 *   idle ──join()──▶ in room ──moveTo()/a new room in setAccess()──▶ in the new room
 *     ▲                 │  ╲
 *     │              leave() lose()──▶ lost (access-lost; terminal)
 *     └─────────────────┘
 *   any ──close()──▶ closed (terminal)
 *
 * In a room the relay statuses give the CollabState: some open: live; none
 * open and every one refused: unreachable (room-full); still connecting and
 * never open in this room: connecting; otherwise unreachable (no-relay).
 * Sending and receiving follow the plan's protocol rules 1 to 6 and 12; the
 * saving rules (7 to 9) are the project session's, fed by saver() and `saved`.
 */
export class CollabSession {
  readonly sessionId: string;
  private access: ProjectAccess | null = null;
  /** Keys that a rotation made here, still on its way to Drive, removes (setPending): not trusted. */
  private withdrawn: ReadonlySet<string> = new Set();
  private joined: Joined | null = null;
  private lost = false;
  private closed = false;
  /** close() has started. */
  private closing = false;
  /** Rooms moved out of with no relay open (sayMovedLater). */
  private readonly farewells = new Set<Joined>();
  /** The leaves in progress: close() waits for them too. */
  private readonly leaves = new Set<Promise<void>>();

  /** Session ids heard from in this room, with the time last heard. */
  private readonly heard = new Map<string, number>();
  private readonly editors = new Map<string, EditorInfo>();
  private readonly nonces = new Map<string, number>();
  private readonly partials = new Map<string, Map<number, Partial>>();
  /** Sessions whose signed frames were dropped for an unknown signer, with that signer. */
  private readonly dropped = new Map<string, string>();
  /** Sessions that left or went stale, with their last editor-state counter, kept CLOCK_SKEW_MS (a replayed state is refused by counter, an older one by its time). */
  private readonly departed = new Map<string, { counter: number; at: number }>();
  /** When the last peer was forgotten by timeout; -Infinity after a clean `leaving`. */
  private lostAt = -Infinity;
  /** The last greeting to a session heard again. */
  private greetedAt = -Infinity;

  private messageId = 0;
  private seq = 0;
  private counter = 0;
  private pending: Uint8Array[] = [];
  private pendingChat: Uint8Array[] = [];
  /** Sessions whose chat update named an author other than its signer: their chat is ignored in this room. */
  private readonly chatRefusedFrom = new Set<string>();
  private windowTimer: ReturnType<typeof setTimeout> | null = null;
  private announceTimer: ReturnType<typeof setTimeout> | null = null;
  private expiryTimer: ReturnType<typeof setTimeout> | null = null;
  private waitTimer: ReturnType<typeof setTimeout> | null = null;
  private blobWaitTimer: ReturnType<typeof setTimeout> | null = null;
  private blobRetryTimer: ReturnType<typeof setTimeout> | null = null;
  /** Rounds asked by blobRetryTimer since a binary went missing; sets its back-off. */
  private blobRetries = 0;
  private readonly jitterTimers = new Set<ReturnType<typeof setTimeout>>();
  /** A join request is out and no answer came yet. */
  private awaiting = false;
  private everyoneSent = false;
  private offerTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly wantedBlobs = new Map<string, Wanted>();
  private readonly requestedBlobs = new Map<string, Asked>();
  /** The copies being hashed, by the hash they are sent as. */
  private readonly hashing = new Map<string, number>();

  private outChain: Promise<void> = Promise.resolve();
  private inChain: Promise<void> = Promise.resolve();
  private readonly offs: (() => void)[] = [];
  private held: Held | null = null;
  /** When the last wait ended (HOLD_EVERY_MS). */
  private heldAt = -Infinity;
  /** Counters for tests and diagnostics. */
  readonly stats = { decryptFailures: 0, unknownSigner: 0, badSignature: 0, replays: 0, applied: 0, chatApplied: 0, chatRefused: 0 };

  /** This device's public key; nothing is signed without it. */
  private deviceKey: Uint8Array | null = null;

  constructor(private readonly host: CollabHost) {
    this.sessionId = toHex(host.crypto.randomBytes(SID_BYTES));
    const doc = host.document;
    this.offs.push(doc.onLocalUpdate((u) => this.localUpdate(u)));
    this.offs.push(doc.presence.onLocalUpdate((b) => this.localPresence(b)));
    this.offs.push(doc.presence.onPeers(() => this.host.changed()));
    if (host.chat) this.offs.push(host.chat.onUpdate((u) => this.localChatUpdate(u)));
  }

  // --- what the project session asks ---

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

  /** Joins the access list's room (leaving another one first). */
  join(access: ProjectAccess): void {
    if (this.closed || this.lost) return;
    this.trust(access);
    if (this.joined && this.joined.keys.roomId === access.roomId && this.joined.keys.epoch === access.epoch) return;
    // A room left for another: nothing more goes into it (a removed person may still be there).
    if (this.joined) void this.leaveRoom({ leaving: false, flush: false });
    this.enter(access);
  }

  /**
   * Trust and room from this device's access list. A new room is joined (the
   * old one left); keys that became listed get a targeted request, since what
   * they sent before was dropped.
   */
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

  /**
   * The access list this device is writing to Drive, or null when none is on its way. A rotation withdraws the trust
   * in the keys it removes at once, not at the upload's answer; when the write failed (null until the next try) they
   * are trusted again, and get a targeted request for what was dropped meanwhile.
   */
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

  /** The access list that decides whose signatures count from now on. */
  private trust(access: ProjectAccess | null): void {
    this.access = access;
    this.withdrawn = new Set();
  }

  /** A targeted request to every session whose frames were dropped for a key that is trusted now and was not (`newly`). */
  private askDropped(newly: (key: string) => boolean): void {
    for (const [session, key] of [...this.dropped]) {
      if (!this.listed(key) || !newly(key)) continue;
      this.dropped.delete(session);
      this.targeted(session, true);
    }
  }

  /**
   * The rotating editor: `moved` in the old room, then the new room. Resolves once `moved` went out, or, with no relay
   * open to take it, once it is left to sayMovedLater(): the new room never waits for the old one.
   */
  async moveTo(access: ProjectAccess): Promise<void> {
    if (this.closed || this.lost) return;
    const old = this.joined;
    this.trust(access);
    if (old && (old.keys.roomId !== access.roomId || old.keys.epoch !== access.epoch)) {
      // Only the epoch goes into the old room: the new room's id and key travel through Drive alone.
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

  /** The room moved and Drive refused the file: leave, for good. */
  lose(): void {
    if (this.closed || this.lost) return;
    this.lost = true;
    this.endFarewells();
    void this.leaveRoom({ leaving: false, flush: false });
    this.host.changed();
  }

  /** Leaves the room (sharing off, unlinked). */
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

  /** Who saves: this session, another editor present, or no one who can. */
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

  /** canSave changed (a token came or went): announce it (rule 5). */
  canSaveChanged(): void {
    if (this.joined && this.knowsPeer()) this.announce();
    this.host.changed();
  }

  /** This session uploaded: tell the room (only an editor, only with a peer). */
  saved(revision: string, fingerprint: string): void {
    if (!this.joined || !this.knowsPeer() || this.host.role() !== 'editor') return;
    this.flushWindow();
    this.send({ type: 'saved', revision, fingerprint });
  }

  /** A binary was added here: send it when someone is there to get it (rule 12). */
  offerBlob(hash: string): void {
    if (!this.joined || !this.knowsPeer()) return;
    // The update naming the file goes first, so the receiver knows the document uses the hash.
    this.flushWindow();
    const now = this.host.now();
    this.sendCopy(hash, [...this.heard].filter(([, at]) => now - at < PRESENT_MS).map(([id]) => id));
  }

  /**
   * Queues a copy of a binary for these sessions, unless one that serves them is
   * queued already: one that has not started, or one that is being sent to them.
   */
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

  /**
   * Sends what waits in the send window and `leaving`, leaves the room, and stops every timer and listener. `stored`:
   * the project's access list. When it names a higher epoch than the room's, this device rotated and will not see the
   * answer of that write: the room is told with `moved`, so that the others read Drive now. Resolves once every leave,
   * also one already in progress (lose(), a move), has closed its sockets.
   */
  async close(stored: ProjectAccess | null = null): Promise<void> {
    if (this.closed) return;
    this.closing = true;
    // A `moved` that waits for its moment in a room moved out of goes out now; with no relay open there, it is given up.
    for (const j of [...this.farewells]) {
      if (j.farewell && j.farewell.next !== null && isOpen(j)) this.send({ type: 'moved', epoch: j.farewell.epoch }, j);
      else this.endFarewell(j);
    }
    if (this.farewells.size > 0) this.leaves.add(this.outChain.then(() => this.endFarewells()));
    const moved = this.joined && stored && stored.epoch > this.joined.keys.epoch ? stored.epoch : null;
    await this.leaveRoom({ leaving: true, flush: true, moved });
    // The one wait for them all: the leaves in progress, and the rooms moved out of.
    await Promise.allSettled(this.leaves);
    this.closed = true;
    for (const off of this.offs.splice(0)) off();
    this.clearTimers();
  }

  // --- rooms ---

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

  /**
   * Leaves a room: optionally sends what waits in the send window and
   * `leaving`, hands every frame produced so far to the room, then closes it.
   * A room left for a new one gets no window flush: what was typed goes to the
   * new room (through its sync), not to people who may have been removed.
   * `moved`: the epoch of a rotation the room was not told of; that frame waits
   * a little for a relay when none is open. `later`: as `moved`, for a session
   * that goes on in another room: that frame waits for a relay by itself.
   */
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
    /** Whether a relay was open when `moved` was sealed: one that opens while `leaving` is sealed did not get it. */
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

  /**
   * A rotation made with no relay open: `moved` reached no one, and this session is in the new room already. The old
   * room's sockets go on trying for MOVED_RETRY_MS, only to say `moved` when a relay opens and to whoever joins there
   * (a session whose relay opened asks with a sync-request). Nothing else of that room is read or answered.
   */
  private sayMovedLater(j: Joined, epoch: number): void {
    j.farewell = { epoch, saidAt: -Infinity, next: null, end: setTimeout(() => this.endFarewell(j), MOVED_RETRY_MS) };
    this.farewells.add(j);
  }

  /** `moved` goes out in a moment, for everyone who joined by then, and at most every TARGETED_EVERY_MS. */
  private cueMoved(j: Joined): void {
    const f = j.farewell;
    if (!f || f.next !== null || j.left) return;
    f.next = setTimeout(() => {
      f.next = null;
      f.saidAt = this.host.now();
      this.send({ type: 'moved', epoch: f.epoch }, j);
    }, Math.max(SEND_WINDOW_MS, f.saidAt + TARGETED_EVERY_MS - this.host.now()));
  }

  /** A frame of a room moved out of: a join is answered with `moved`. */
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

  /** True once a relay of the room opens, false after `ms` without one. */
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
      // With no relay open, what this session sent of a copy is lost: whoever asks for that binary now needs another one.
      if (!before.some((s) => s.state === 'open')) for (const copy of j.copies) if (copy.started) copy.askers.clear();
      j.onOpen?.();
      this.cueMoved(j);
      if (j === this.joined) this.breakCopies(null);
      // Rule 1: a relay opening is the cue to resync, unless a request is out already (then the end of its wait sees
      // whether this relay was asked).
      if (j === this.joined && !this.awaiting) this.requestJoin();
    }
    if (!sameStatuses(before, relays)) this.host.changed();
  }

  // --- sending ---

  /** Seals and queues one message, in production order. */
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

  /**
   * Rule 4: what the window collected, as one update (and the chat's as one
   * chat-update, next in the same sequence). Nothing goes out while no peer is
   * known: the state vectors bring it later.
   */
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

  /** Rule 5: on the interval while a peer is known. */
  private armAnnounce(): void {
    if (this.announceTimer !== null) clearTimeout(this.announceTimer);
    this.announceTimer = null;
    if (this.host.role() !== 'editor' || !this.joined) return;
    this.announceTimer = setTimeout(() => {
      this.announceTimer = null;
      if (this.joined && (this.knowsPeer() || this.lingering())) this.announce();
    }, ANNOUNCE_MS);
  }

  /**
   * Rule 1: the join request, then `everyone` when a peer is known and no answer came. When nobody is known at the end
   * of the wait and a relay is open that did not take the request (it opened after, or closed and opened again), the
   * people there were not asked: the same request goes out again.
   */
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
    // A targeted request (a gap, a lack, a key newly listed) asks for the chat too. A join asks for the document only:
    // the answers' chat-state then shows what the chat lacks (checkChatLacks), so a lone session still sends one frame.
    if (this.host.chat && target !== null) this.send({ type: 'chat-request', everyone, target, vector: this.host.chat.encodeStateVector() });
  }

  /** The join is answered (or nobody is there): check what the announced states hold, and announce. */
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

  /** Rule 3: a targeted request, at most one per editor every TARGETED_EVERY_MS. */
  private targeted(session: string, force = false): void {
    const e = this.editors.get(session);
    const now = this.host.now();
    if (e && !force && now - e.lastTargeted < TARGETED_EVERY_MS) return;
    if (e) e.lastTargeted = now;
    this.sendRequest(false, session);
  }

  private checkLacks(id: string, e: EditorInfo): void {
    // While updates wait, what is announced may be among them.
    if (this.awaiting || this.held) return;
    let lacks: boolean;
    try {
      lacks = this.host.document.lacks(e.vector);
    } catch {
      return;
    }
    if (lacks) this.targeted(id);
  }

  /**
   * The chat's rule 3: an editor whose announced chat differs from this one's
   * gets a targeted chat request (at most one every TARGETED_EVERY_MS). The
   * vectors are compared as bytes (the ChatDocument port has no `lacks`): both
   * sides then ask, and each answer brings what the asker lacks.
   */
  private checkChatLacks(id: string, e: EditorInfo): void {
    const chat = this.host.chat;
    if (this.awaiting || this.held || !chat || !e.chatVector || this.chatRefusedFrom.has(id)) return;
    if (sameBytes(e.chatVector, chat.encodeStateVector())) return;
    const now = this.host.now();
    if (now - e.lastChatTargeted < TARGETED_EVERY_MS) return;
    e.lastChatTargeted = now;
    this.send({ type: 'chat-request', everyone: false, target: id, vector: chat.encodeStateVector() });
  }

  /** The binaries the current files use and this session lacks. */
  private missingBlobs(): Set<string> {
    const missing = new Set<string>();
    for (const entry of this.host.document.listFiles().values()) if (entry.kind === 'binary' && !this.host.hasBlob(entry.hash)) missing.add(entry.hash);
    return missing;
  }

  /**
   * Rule 12: ask for binaries the current files use and this session lacks, but
   * not for one whose copy is coming in or being hashed, nor yet for one that a
   * peer just added (`live`: the update is a change its sender just made), whose
   * bytes follow that update.
   */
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
        // Looked at again soon: the rest of the copy may be lost.
        wanted.askAt = now + ANSWER_WAIT_MS;
        continue;
      }
      // Binaries added together come one after the other: while one is coming, the next offer may still follow it.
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

  /** Looks again when the first offered binary should have started to arrive, or a copy that is coming in should have ended. */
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

  /**
   * Rule 12, the answers that did not come: first everyone is asked; after that
   * the round is over and a later update, or the retry, starts another one. A
   * binary whose copy is coming in or being hashed stays asked for meanwhile.
   */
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

  /**
   * Rule 12 in a quiet room: the copies asked for may all be lost, and no
   * update may come to set off checkBlobs again. So while a binary is still
   * missing, a new round is asked later, backing off, and not while a copy is
   * still coming in or being hashed (it would only add another copy of the same
   * bytes).
   */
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

  /** A copy of this binary is coming in or being hashed. */
  private copyComing(hash: string): boolean {
    return this.hashing.has(hash) || this.arriving((p) => p.hash === hash);
  }

  /** Some binary's copy is coming in or being hashed. */
  private blobArriving(): boolean {
    return this.hashing.size > 0 || this.arriving(() => true);
  }

  /** Some binary's chunks are still coming in (a partial that got a chunk less than PARTIAL_MS ago). */
  private arriving(which: (p: Partial) => boolean): boolean {
    const now = this.host.now();
    for (const mine of this.partials.values()) for (const p of mine.values()) if (p.type === 'blob' && !p.broken && now - p.lastAt < PARTIAL_MS && which(p)) return true;
    return false;
  }

  /**
   * A relay connection was lost, this session's (null) or that peer's, or the peer
   * left: chunks of a copy may be lost too, so the copy is not waited for. The
   * next chunk, when none before it is missing, shows that it goes on (through
   * the other relay), and it is waited for again (assemble).
   */
  private breakCopies(from: string | null): void {
    for (const [sender, mine] of this.partials) if (from === null || sender === from) for (const p of mine.values()) p.broken = true;
  }

  // --- receiving ---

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
    // A second copy (the other relay) is dropped, also while this one is still being checked.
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
      // A rotation may have been decided here while the signature was checked.
      if (this.refuses(inner.sender, signer)) return;
    }
    const body = this.assemble(inner, signer);
    if (!body) return;
    const message = decodeBody(inner.type, body);
    if (!message) return;
    if (message.type === 'blob' && this.departed.has(inner.sender) && !this.heard.has(inner.sender)) {
      // The rest of an image can come after its sender's `leaving`, which goes ahead of it: the bytes count, the sender stays gone.
      this.dispatch(inner.sender, signer, message);
      return;
    }
    const first = !this.knowsPeer();
    const before = this.heard.get(inner.sender);
    const now = this.host.now();
    const unknown = before === undefined || now - before >= PRESENT_MS;
    this.heard.set(inner.sender, now);
    if (!this.dispatch(inner.sender, signer, message)) {
      // Refused (a replayed or stale editor-state): it does not make the sender present.
      if (before === undefined) this.heard.delete(inner.sender);
      else this.heard.set(inner.sender, before);
      return;
    }
    this.armExpiry();
    // A session not known now (new, or forgotten while its timers were throttled) is greeted like
    // a joiner: this editor's state goes out, the other side then asks for what it lacks (rule 3).
    // A sync-request is a join and is answered by rule 2 instead.
    if (unknown && message.type !== 'sync-request' && this.heard.has(inner.sender)) this.greet(inner.sender);
    if (first && this.knowsPeer()) {
      // Rule 5: announcements run while a peer is known.
      if (this.announceTimer === null) this.armAnnounce();
      this.host.changed();
    }
  }

  private listed(publicKey: string): boolean {
    if (this.withdrawn.has(publicKey)) return false;
    return this.access?.editors.some((e) => e.publicKey === publicKey) ?? false;
  }

  /** True for a signer not trusted now: its session is remembered, and Drive is read again for its key unless it was removed here. */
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

  /** The whole body once every chunk arrived; null while some are missing or the message is refused. */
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

  /** Handles one message; false when it was refused. */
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

  /**
   * To a session heard again (at most every TARGETED_EVERY_MS): an editor sends
   * its state (the other side asks for what it lacks, rule 3); a viewer makes
   * itself known with its presence, or with a request when it shows none.
   */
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

  /** The last counter of a session that left or went stale, while it is remembered. */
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

  /**
   * Drive holds a list with a higher epoch: it is read now. Until that read ends,
   * this session cannot tell the people who stay from the one who was removed,
   * so the updates wait (hold). `setAccess` with the new room ends the wait.
   */
  private onMoved(): void {
    const read = this.host.rereadAccess(true);
    if (!this.held) {
      if (this.host.now() - this.heldAt < HOLD_EVERY_MS) return;
      this.held = { items: [], bytes: 0, timer: setTimeout(() => this.releaseHeld(), HOLD_MS) };
    }
    const held = this.held;
    const ended = (): void => {
      if (this.held !== held) return;
      // The read ended and the room is the same: it failed, or Drive has no new list.
      clearTimeout(held.timer);
      held.timer = setTimeout(() => this.releaseHeld(), HOLD_AFTER_READ_MS);
    };
    void read.then(ended, ended);
  }

  /** Keeps an update until the wait ends; false when there is no wait. */
  private hold(from: string, signer: string | null, message: AnyUpdate): boolean {
    const held = this.held;
    if (!held) return false;
    // It arrived, so its number is not a gap.
    if (message.seq > 0) this.track(from, signer, message.seq);
    held.items.push({ from, signer, message });
    held.bytes += message.updates.reduce((n, u) => n + u.length, HOLD_OVERHEAD);
    if (held.bytes > HOLD_BYTES) this.releaseHeld();
    return true;
  }

  /**
   * Ends the wait: what is signed by a key listed now is applied, the rest is
   * dropped. `leaving`: the session leaves this room, so only the content counts
   * and nothing is answered or asked in it.
   */
  private releaseHeld(leaving = false): void {
    const held = this.held;
    if (!held) return;
    this.held = null;
    this.heldAt = this.host.now();
    clearTimeout(held.timer);
    for (const { from, signer, message } of held.items) {
      // In the room it stays in, an unknown signer is remembered and looked up as for a frame that just came.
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

  /** Applies what a `moved` made wait: the session is about to close, and its read of Drive will not end. */
  applyHeld(): void {
    this.releaseHeld(true);
  }

  private onUpdate(from: string, signer: string | null, m: Extract<Message, { type: 'update' }>, leaving = false): void {
    const doc = this.host.document;
    for (const u of m.updates) {
      try {
        doc.applyUpdate(u);
        this.stats.applied++;
      } catch {
        // Not an update this document reads: ignored.
      }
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

  /**
   * A chat update (M4i). The signer is a listed editor (receive() checked).
   * A change its sender just made (seq > 0) must name the signer as the author
   * of every message version it carries; otherwise the whole message is
   * refused and that session's chat ignored from then on in this room.
   */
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
      } catch {
        // Not an update this chat reads: ignored.
      }
    }
  }

  /** The email the access list gives a signer, in lower case; '' when none. */
  private emailOf(signer: string | null): string {
    if (signer === null) return '';
    return this.access?.editors.find((e) => e.publicKey === signer)?.email.toLowerCase() ?? '';
  }

  private onChatState(from: string, signer: string | null, m: Extract<Message, { type: 'chat-state' }>): void {
    const e = this.editor(from, signer);
    e.chatVector = m.vector;
    this.checkChatLacks(from, e);
  }

  /** As onRequest, for the chat: the answerer (or everyone, or the target) answers; the others' state goes out with the document's request. */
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
      // A vector this chat cannot read: nothing to answer with.
      return;
    }
    this.send({ type: 'chat-update', seq: 0, replyTo: asker, updates: [update] });
  }

  /** Sequence numbers: a gap is acted on after GAP_MS (rule 3). */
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
      // A clean goodbye: no need to linger for it.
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
      // A join: a relay of that session opened. What it was sending may be lost, and so may what it was being sent.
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
    // Every other editor answers with its editor-state only, after a random delay.
    const r = this.host.crypto.randomBytes(2);
    const delay = (((r[0] ?? 0) << 8) | (r[1] ?? 0)) % (ANSWER_JITTER_MS + 1);
    const timer = setTimeout(() => {
      this.jitterTimers.delete(timer);
      if (this.joined) this.announce();
    }, delay);
    this.jitterTimers.add(timer);
  }

  /** Rule 2: the lowest session id among the present editors, this one included. */
  private isAnswerer(): boolean {
    for (const [id] of this.freshEditors()) if (id < this.sessionId) return false;
    return true;
  }

  /** A full answer: what the asker lacks, this editor's state, its presence. */
  private answer(asker: string, vector: Uint8Array): void {
    this.flushWindow();
    let update: Uint8Array | null = null;
    try {
      update = this.host.document.updateSince(vector);
    } catch {
      // A vector this document cannot read: the asker gets the state announcement only.
    }
    this.send({ type: 'update', seq: 0, replyTo: asker, updates: update ? [update] : [] });
    this.announce();
    const snapshot = this.host.document.presence.snapshot();
    if (snapshot) this.send({ type: 'presence', bytes: snapshot });
  }

  private onBlobRequest(from: string, m: Extract<Message, { type: 'blob-request' }>): void {
    if (!m.everyone && !(this.host.role() === 'editor' && this.isAnswerer())) return;
    for (const hash of m.hashes) this.sendCopy(hash, [from]);
  }

  /** Rule 12: kept only when the document uses the hash, this session lacks it, and the bytes hash to it. */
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

  // --- presence of editors ---

  private *freshEditors(): Generator<[string, EditorInfo]> {
    const now = this.host.now();
    for (const [id, e] of this.editors) if (now - e.lastAt < PRESENT_MS) yield [id, e];
  }

  /** One timer for the next moment a peer goes stale; the saver may change then. */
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
      // Entries due now are already stale for knowsPeer(): what counts is that some were still held.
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
