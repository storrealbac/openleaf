import { createHash, webcrypto } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { expect, type APIRequestContext } from '@playwright/test';
import { simContent } from './drive';
import { readZip } from './zip';

export interface Access {
  roomId: string;
  roomKey: string;
  epoch: number;
  editors: { publicKey: string; email: string; addedAt: number }[];
  removed: { publicKey: string; at: number }[];
}

export async function projectFile(request: APIRequestContext, fileId: string): Promise<Map<string, Buffer>> {
  return readZip(await simContent(request, fileId));
}

export async function readAccess(request: APIRequestContext, fileId: string): Promise<Access | null> {
  const raw = (await projectFile(request, fileId)).get('.project/access.json');
  return raw ? (JSON.parse(raw.toString('utf8')) as Access) : null;
}

export async function waitForAccess(request: APIRequestContext, fileId: string, ok: (a: Access) => boolean, timeout = 45_000): Promise<Access> {
  let found: Access | null = null;
  await expect
    .poll(
      async () => {
        found = await readAccess(request, fileId);
        return found !== null && ok(found);
      },
      { timeout },
    )
    .toBe(true);
  if (!found) throw new Error('no access list');
  return found;
}

const SHA = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export interface RawRoomSocket {
  readonly frames: Buffer[];
  send(frame: Uint8Array): void;
  close(): void;
}

export async function rawRoomSocket(relayUrl: string, roomId: string, origin: string): Promise<RawRoomSocket> {
  const NodeWebSocket = WebSocket as unknown as new (url: string, init: { headers: Record<string, string> }) => WebSocket;
  const socket = new NodeWebSocket(`${relayUrl}/r/${roomId}`, { headers: { Origin: origin } });
  socket.binaryType = 'arraybuffer';
  const frames: Buffer[] = [];
  const seen = new Set<string>();
  socket.addEventListener('message', (event: MessageEvent) => {
    const data: unknown = event.data;
    if (!(data instanceof ArrayBuffer)) return;
    const bytes = Buffer.from(data);
    const key = SHA(bytes);
    if (seen.has(key)) return;
    seen.add(key);
    frames.push(bytes);
  });
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener('open', () => resolve(), { once: true });
    socket.addEventListener('error', () => reject(new Error(`could not open ${relayUrl}/r/${roomId}`)), { once: true });
  });
  return {
    frames,
    send: (frame) => socket.send(frame as Uint8Array<ArrayBuffer>),
    close: () => socket.close(),
  };
}

const WIRE_VERSION = 1;
const SIGNATURE_LABEL = 'room-message-signature-v1';
const TYPE_UPDATE = 1;
const TYPE_CHAT_UPDATE = 9;
const enc = new TextEncoder();

function u32(n: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n >>> 0);
  return out;
}
function u16(n: number): Uint8Array {
  const out = new Uint8Array(2);
  new DataView(out.buffer).setUint16(0, n);
  return out;
}
function concat(...parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
function fromBase64url(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text.replace(/-/g, '+').replace(/_/g, '/'), 'base64'));
}

export async function forgedUpdateFrame(access: Access, update: Uint8Array, signed: boolean, kind: 'update' | 'chat-update' = 'update'): Promise<Uint8Array> {
  const subtle = webcrypto.subtle;
  const body = concat(u32(1), new Uint8Array(16), u32(1), u32(update.length), update);
  const sender = webcrypto.getRandomValues(new Uint8Array(16));
  const header = concat(Uint8Array.of(kind === 'chat-update' ? TYPE_CHAT_UPDATE : TYPE_UPDATE, signed ? 1 : 0), sender, u32(1), u16(0), u16(1), u32(body.length), body);
  let plain = header;
  if (signed) {
    const pair = (await subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as unknown as CryptoKeyPair;
    const publicKey = new Uint8Array(await subtle.exportKey('raw', pair.publicKey));
    const signedBytes = concat(enc.encode(SIGNATURE_LABEL), Uint8Array.of(0), enc.encode(access.roomId), u32(access.epoch), header);
    const signature = new Uint8Array(await subtle.sign({ name: 'Ed25519' }, pair.privateKey, signedBytes));
    plain = concat(header, publicKey, signature);
  }
  const key = await subtle.importKey('raw', fromBase64url(access.roomKey), { name: 'AES-GCM' }, false, ['encrypt']);
  const nonce = webcrypto.getRandomValues(new Uint8Array(12));
  const associated = concat(Uint8Array.of(WIRE_VERSION), enc.encode(access.roomId), u32(access.epoch));
  const sealed = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: associated }, key, plain));
  return concat(Uint8Array.of(WIRE_VERSION), nonce, sealed);
}

interface YText {
  insert(index: number, text: string): void;
  toString(): string;
}
interface YMap {
  get(key: string): unknown;
  forEach(f: (value: unknown, key: string) => void): void;
}
interface YDoc {
  getMap(name: string): YMap;
}
interface Yjs {
  Doc: new (options?: { gc?: boolean }) => YDoc;
  applyUpdate(doc: YDoc, update: Uint8Array): void;
  encodeStateVector(doc: YDoc): Uint8Array;
  encodeStateAsUpdate(doc: YDoc, vector?: Uint8Array): Uint8Array;
}

function yjs(): Yjs {
  const require = createRequire(fileURLToPath(new URL('../../libs/collab-yjs/package.json', import.meta.url)));
  return require('yjs') as Yjs;
}

export function contentUpdate(documentBin: Uint8Array, path: string, text: string): Uint8Array {
  const Y = yjs();
  const doc = new Y.Doc({ gc: false });
  Y.applyUpdate(doc, documentBin);
  let target: YText | null = null;
  doc.getMap('files').forEach((record) => {
    const r = record as YMap;
    if (r.get('path') === path && r.get('kind') === 'text') target = r.get('text') as YText;
  });
  if (!target) throw new Error(`no text file ${path} in the document`);
  const before = Y.encodeStateVector(doc);
  (target as YText).insert(0, text);
  return Y.encodeStateAsUpdate(doc, before);
}
