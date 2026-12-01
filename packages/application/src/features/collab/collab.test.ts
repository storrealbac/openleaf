// The wire layout and the pacing of collab.ts, on their own. The sessions in a
// room are tested in collab-session.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeCrypto } from '../../shared/testing/fake-crypto';
import {
  CHUNK_BODY_BYTES,
  FRAME_OVERHEAD,
  Pacer,
  WIRE_VERSION,
  decodeBody,
  encodeBody,
  isSignedType,
  openFrame,
  parseInner,
  sealMessage,
  verifyInner,
  type Message,
  type RoomKeys,
} from './collab';

const utf8 = (s: string) => new TextEncoder().encode(s);
const SENDER = '0123456789abcdef0123456789abcdef';
const keysOf = (crypto: FakeCrypto, epoch = 1): RoomKeys => ({ roomId: 'r'.repeat(32), epoch, key: crypto.randomBytes(32) });

const SAMPLES: Message[] = [
  { type: 'update', seq: 7, replyTo: null, updates: [utf8('u1'), utf8('u2')] },
  { type: 'update', seq: 0, replyTo: SENDER, updates: [] },
  { type: 'editor-state', counter: 3, time: 1_700_000_000_123, canSave: true, leaving: false, lastSeq: 9, presenceId: 'presence-1', vector: utf8('sv') },
  { type: 'editor-state', counter: 4, time: 5, canSave: false, leaving: true, lastSeq: 0, presenceId: '', vector: new Uint8Array() },
  { type: 'saved', revision: 'rev-12', fingerprint: 'f'.repeat(16) },
  { type: 'moved', epoch: 2 },
  { type: 'sync-request', everyone: true, target: null, vector: utf8('v') },
  { type: 'sync-request', everyone: false, target: SENDER, vector: utf8('v') },
  { type: 'presence', bytes: utf8('{"p":1}') },
  { type: 'blob-request', everyone: false, hashes: ['ab'.repeat(32), 'cd'.repeat(32)] },
  { type: 'blob', hash: 'ef'.repeat(32), bytes: Uint8Array.from([1, 2, 3]) },
];

describe('message bodies', () => {
  it('every message type encodes and decodes to itself', () => {
    for (const m of SAMPLES) expect(decodeBody(m.type, encodeBody(m))).toEqual(m);
  });

  it('refuses short bodies, trailing bytes and unknown flags', () => {
    for (const m of SAMPLES) {
      const body = encodeBody(m);
      if (m.type !== 'blob') {
        expect(decodeBody(m.type, body.subarray(0, body.length - 1))).toBeNull();
        expect(decodeBody(m.type, Uint8Array.from([...body, 0]))).toBeNull();
      }
    }
    const request = encodeBody({ type: 'sync-request', everyone: false, target: null, vector: utf8('v') });
    request[0] = 4;
    expect(decodeBody('sync-request', request)).toBeNull();
    expect(decodeBody('blob-request', Uint8Array.from([0, 0]))).toBeNull();
  });

  it('only the four messages that change something are signed', () => {
    expect(SAMPLES.filter((m) => isSignedType(m.type)).map((m) => m.type)).toEqual(['update', 'update', 'editor-state', 'editor-state', 'saved', 'moved']);
  });
});

describe('frames', () => {
  it('version byte first, then a 12-byte nonce; the plaintext opens only with the room key, room id and epoch', async () => {
    const crypto = new FakeCrypto();
    const keys = keysOf(crypto);
    const [frame] = await sealMessage(crypto, keys, SENDER, 1, { type: 'moved', epoch: 3 }, { signerKey: await crypto.deviceKey() });
    if (!frame) throw new Error('no frame');
    expect(frame[0]).toBe(WIRE_VERSION);
    const inner = parseInner(await openFrame(crypto, keys, frame));
    expect(inner).toMatchObject({ type: 'moved', signed: true, sender: SENDER, messageId: 1, index: 0, count: 1 });
    await expect(openFrame(crypto, { ...keys, epoch: 2 }, frame)).rejects.toThrow();
    await expect(openFrame(crypto, { ...keys, roomId: 's'.repeat(32) }, frame)).rejects.toThrow();
    await expect(openFrame(crypto, { ...keys, key: crypto.randomBytes(32) }, frame)).rejects.toThrow();
  });

  it('the signature covers the room, the epoch, the type and the chunk position', async () => {
    const crypto = new FakeCrypto();
    const keys = keysOf(crypto);
    const [frame] = await sealMessage(crypto, keys, SENDER, 5, SAMPLES[0] as Message, { signerKey: await crypto.deviceKey() });
    if (!frame) throw new Error('no frame');
    const inner = parseInner(await openFrame(crypto, keys, frame));
    if (!inner) throw new Error('not parsed');
    expect(await verifyInner(crypto, keys, inner)).toBe(true);
    expect(await verifyInner(crypto, { ...keys, epoch: 2 }, inner)).toBe(false);
    expect(await verifyInner(crypto, { ...keys, roomId: 's'.repeat(32) }, inner)).toBe(false);
    const moved = inner.header.slice();
    moved[22] = 1; // chunk index
    expect(await verifyInner(crypto, keys, { ...inner, header: moved })).toBe(false);
    const retyped = inner.header.slice();
    retyped[0] = 2;
    expect(await verifyInner(crypto, keys, { ...inner, header: retyped })).toBe(false);
  });

  it('a body over the chunk size is split into frames that each fit the relay limit', async () => {
    const crypto = new FakeCrypto();
    const keys = keysOf(crypto);
    const big: Message = { type: 'blob', hash: 'aa'.repeat(32), bytes: new Uint8Array(CHUNK_BODY_BYTES * 2 + 10) };
    const frames = await sealMessage(crypto, keys, SENDER, 2, big);
    expect(frames).toHaveLength(3);
    for (const f of frames) expect(f.length).toBeLessThanOrEqual(CHUNK_BODY_BYTES + FRAME_OVERHEAD);
    const inners = await Promise.all(frames.map(async (f) => parseInner(await openFrame(crypto, keys, f))));
    expect(inners.map((i) => [i?.index, i?.count, i?.signed])).toEqual([[0, 3, false], [1, 3, false], [2, 3, false]]);
    // Every frame has its own nonce.
    expect(new Set(frames.map((f) => f.subarray(1, 13).join())).size).toBe(3);
    expect(crypto.nonceReuses).toBe(0);
  });

  it('rejects a plaintext with unknown flags or a bad chunk position', async () => {
    const crypto = new FakeCrypto();
    const keys = keysOf(crypto);
    const [frame] = await sealMessage(crypto, keys, SENDER, 1, { type: 'presence', bytes: utf8('x') });
    if (!frame) throw new Error('no frame');
    const plain = await openFrame(crypto, keys, frame);
    const badFlags = plain.slice();
    badFlags[1] = 2;
    expect(parseInner(badFlags)).toBeNull();
    const badIndex = plain.slice();
    badIndex[23] = 1; // index 1 of count 1
    expect(parseInner(badIndex)).toBeNull();
    const badType = plain.slice();
    badType[0] = 99;
    expect(parseInner(badType)).toBeNull();
  });
});

describe('Pacer', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 1_000_000 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps 200 queued frames under the pace, in order, and empties the queue', async () => {
    const sent: { at: number; n: number }[] = [];
    const pacer = new Pacer(25, () => Date.now(), (f) => sent.push({ at: Date.now(), n: f[0] ?? 0 }));
    for (let i = 0; i < 200; i++) pacer.push(Uint8Array.of(i));
    expect(sent).toHaveLength(25);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sent.map((s) => s.n)).toEqual(Array.from({ length: 200 }, (_, i) => i));
    // No window of one second holds more than 25.
    for (const s of sent) expect(sent.filter((t) => t.at >= s.at && t.at < s.at + 1000).length).toBeLessThanOrEqual(25);
    expect(pacer.waiting).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a newer presence frame replaces the one waiting; other frames keep their order', () => {
    const sent: number[] = [];
    const pacer = new Pacer(1, () => Date.now(), (f) => sent.push(f[0] ?? 0));
    pacer.push(Uint8Array.of(1));
    pacer.push(Uint8Array.of(2), true);
    pacer.push(Uint8Array.of(3));
    pacer.push(Uint8Array.of(4), true);
    expect(pacer.waiting).toBe(2);
    pacer.flushAll();
    expect(sent).toEqual([1, 4, 3]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a live frame goes ahead of the binary chunks that wait; each queue keeps its order', async () => {
    const sent: number[] = [];
    const pacer = new Pacer(5, () => Date.now(), (f) => sent.push(f[0] ?? 0));
    for (let i = 0; i < 12; i++) pacer.push(Uint8Array.of(100 + i), false, true);
    expect(sent).toEqual([100, 101, 102, 103, 104]);
    pacer.push(Uint8Array.of(1));
    pacer.push(Uint8Array.of(2), true);
    pacer.push(Uint8Array.of(3));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sent.slice(5)).toEqual([1, 2, 3, 105, 106]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sent.slice(10)).toEqual([107, 108, 109, 110, 111]);
    expect(pacer.waiting).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('binary chunks still get one frame of every five while live frames keep waiting, and nothing is lost on a flush', async () => {
    const sent: number[] = [];
    const pacer = new Pacer(5, () => Date.now(), (f) => sent.push(f[0] ?? 0));
    for (let i = 0; i < 5; i++) pacer.push(Uint8Array.of(i));
    for (let i = 0; i < 4; i++) pacer.push(Uint8Array.of(100 + i), false, true);
    for (let i = 5; i < 40; i++) pacer.push(Uint8Array.of(i));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sent.slice(5)).toEqual([5, 6, 7, 8, 100, 9, 10, 11, 12, 101]);
    pacer.flushAll();
    expect(sent.filter((n) => n < 100)).toEqual(Array.from({ length: 40 }, (_, i) => i));
    expect(sent.filter((n) => n >= 100)).toEqual([100, 101, 102, 103]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
