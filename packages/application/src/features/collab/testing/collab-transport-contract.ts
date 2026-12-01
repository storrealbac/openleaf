import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CollabTransportPort, RelayStatus, RoomHandlers } from '../collab-transport-port';
import { registrar, utf8, type ContractOptions } from '../../../shared/testing/contracts/helpers';

export interface CollabTransportHarness {
  transport: CollabTransportPort;
  accept(relay: number): void | Promise<void>;
  deliver(relay: number, roomId: string, frame: Uint8Array): void | Promise<void>;
  sent(relay: number, roomId: string): Uint8Array[];
  silence(relay: number): void | Promise<void>;
  close(relay: number, code: number): void | Promise<void>;
  restore(relay: number): void | Promise<void>;
  openSockets(relay?: number): number;
}

const C = {
  limits: 'limits: at least two relays, a frame of more than 200,000 bytes, and a positive rate',
  opens: 'join: every relay starts connecting and turns open when it accepts, telling onStatus',
  sends: 'send: a frame goes to every open relay, unchanged, and to none that is not open',
  dropped: 'send: a frame sent while no relay is open is dropped, not sent later',
  order: 'send: frames keep their order at each relay',
  receives: 'receive: a frame from a relay reaches onFrame unchanged, once per relay that delivers it',
  noEcho: 'send: a sent frame is never passed back to onFrame',
  rooms: 'rooms: two rooms on one transport are kept apart',
  refused: 'close: "room full" (4001) and "too many from this address" (4004) make a relay refused; the other stays open',
  reconnects: 'close: any other code makes the relay reconnect, open again within 2 s',
  silent: 'silence: a relay that stops answering is not open within 21 s, the other still carries frames, and it opens again once it answers',
  quiet: 'quiet: a relay that answers the heartbeat stays open through a minute without frames',
  leave: 'leave: every socket closes and no handler is called afterwards',
} as const;

export const COLLAB_TRANSPORT_CASES: readonly string[] = Object.values(C);

const ROOM = 'room-aaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const OTHER_ROOM = 'room-bbbbbbbbbbbbbbbbbbbbbbbbbbbb';

interface Recorder extends RoomHandlers {
  frames: Uint8Array[];
  statuses: (readonly RelayStatus[])[];
}

function recorder(): Recorder {
  const frames: Uint8Array[] = [];
  const statuses: (readonly RelayStatus[])[] = [];
  return {
    frames,
    statuses,
    onFrame: (frame) => frames.push(frame.slice()),
    onStatus: (relays) => statuses.push(relays.map((r) => ({ ...r }))),
  };
}

const states = (relays: readonly RelayStatus[]): RelayStatus['state'][] => relays.map((r) => r.state);

async function settle(ms = 50): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
}

export function collabTransportContract(factory: () => CollabTransportHarness | Promise<CollabTransportHarness>, options?: ContractOptions): void {
  describe('CollabTransportPort contract', () => {
    const test = registrar(it, options, COLLAB_TRANSPORT_CASES);

    beforeEach(() => {
      vi.useFakeTimers({ now: 1_700_000_000_000 });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    async function joined(): Promise<{ h: CollabTransportHarness; r: Recorder; room: ReturnType<CollabTransportPort['join']> }> {
      const h = await factory();
      const r = recorder();
      const room = h.transport.join(ROOM, r);
      await h.accept(0);
      await h.accept(1);
      await settle();
      expect(states(room.status())).toEqual(['open', 'open']);
      return { h, r, room };
    }

    test(C.limits, async () => {
      const h = await factory();
      expect(h.transport.relayCount).toBeGreaterThanOrEqual(2);
      expect(h.transport.maxFrameBytes).toBeGreaterThan(200_000);
      expect(h.transport.maxFramesPerSecond).toBeGreaterThan(1);
    });

    test(C.opens, async () => {
      const h = await factory();
      const r = recorder();
      const room = h.transport.join(ROOM, r);
      const first = room.status();
      expect(first).toHaveLength(h.transport.relayCount);
      expect(new Set(first.map((s) => s.url)).size).toBe(first.length);
      for (const s of first) expect(s.url).not.toBe('');
      await settle();
      expect(states(room.status()).slice(0, 2)).toEqual(['connecting', 'connecting']);
      await h.accept(0);
      await settle();
      expect(states(room.status()).slice(0, 2)).toEqual(['open', 'connecting']);
      expect(r.statuses.at(-1)).toEqual(room.status());
      await h.accept(1);
      await settle();
      expect(states(room.status()).slice(0, 2)).toEqual(['open', 'open']);
      expect(r.statuses.at(-1)).toEqual(room.status());
      expect(room.status().map((s) => s.url)).toEqual(first.map((s) => s.url));
      room.leave();
    });

    test(C.sends, async () => {
      const h = await factory();
      const room = h.transport.join(ROOM, recorder());
      await h.accept(0);
      await settle();
      const f1 = Uint8Array.from({ length: 1000 }, (_, i) => i % 251);
      room.send(f1);
      await settle();
      expect(h.sent(0, ROOM)).toEqual([f1]);
      expect(h.sent(1, ROOM)).toEqual([]);
      await h.accept(1);
      await settle();
      const f2 = utf8('second');
      room.send(f2);
      await settle();
      expect(h.sent(0, ROOM)).toEqual([f1, f2]);
      expect(h.sent(1, ROOM)).toEqual([f2]);
      room.leave();
    });

    test(C.dropped, async () => {
      const h = await factory();
      const room = h.transport.join(ROOM, recorder());
      room.send(utf8('too early'));
      await settle();
      await h.accept(0);
      await h.accept(1);
      await settle(5_000);
      expect(h.sent(0, ROOM)).toEqual([]);
      expect(h.sent(1, ROOM)).toEqual([]);
      room.send(utf8('on time'));
      await settle();
      expect(h.sent(0, ROOM)).toEqual([utf8('on time')]);
      expect(h.sent(1, ROOM)).toEqual([utf8('on time')]);
      room.leave();
    });

    test(C.order, async () => {
      const { h, room } = await joined();
      const frames = Array.from({ length: 40 }, (_, i) => utf8(`frame ${i}`));
      for (const f of frames) room.send(f);
      await settle(100);
      expect(h.sent(0, ROOM)).toEqual(frames);
      expect(h.sent(1, ROOM)).toEqual(frames);
      room.leave();
    });

    test(C.receives, async () => {
      const { h, r, room } = await joined();
      const frame = Uint8Array.from({ length: 300 }, (_, i) => (i * 7) % 256);
      await h.deliver(0, ROOM, frame);
      await settle();
      expect(r.frames).toEqual([frame]);
      await h.deliver(1, ROOM, frame);
      await settle();
      expect(r.frames).toEqual([frame, frame]);
      room.leave();
    });

    test(C.noEcho, async () => {
      const { r, room } = await joined();
      room.send(utf8('mine'));
      await settle(1_000);
      expect(r.frames).toEqual([]);
      room.leave();
    });

    test(C.rooms, async () => {
      const h = await factory();
      const a = recorder();
      const b = recorder();
      const roomA = h.transport.join(ROOM, a);
      const roomB = h.transport.join(OTHER_ROOM, b);
      await h.accept(0);
      await h.accept(1);
      await settle();
      expect(states(roomA.status())).toEqual(['open', 'open']);
      expect(states(roomB.status())).toEqual(['open', 'open']);
      await h.deliver(0, ROOM, utf8('for A'));
      await settle();
      expect(a.frames).toEqual([utf8('for A')]);
      expect(b.frames).toEqual([]);
      roomB.send(utf8('from B'));
      await settle();
      expect(h.sent(0, OTHER_ROOM)).toEqual([utf8('from B')]);
      expect(h.sent(0, ROOM)).toEqual([]);
      roomA.leave();
      await h.deliver(0, OTHER_ROOM, utf8('still for B'));
      await settle();
      expect(b.frames).toEqual([utf8('still for B')]);
      roomB.leave();
    });

    test(C.refused, async () => {
      for (const code of [4001, 4004]) {
        const { h, r, room } = await joined();
        await h.close(0, code);
        await settle(100);
        expect(states(room.status()), String(code)).toEqual(['refused', 'open']);
        expect(r.statuses.at(-1)).toEqual(room.status());
        room.send(utf8('through the other'));
        await settle();
        expect(h.sent(1, ROOM)).toEqual([utf8('through the other')]);
        expect(h.sent(0, ROOM)).toEqual([]);
        room.leave();
      }
    });

    test(C.reconnects, async () => {
      for (const code of [1006, 4002, 4003]) {
        const { h, r, room } = await joined();
        await h.close(0, code);
        await settle(10);
        const state = room.status()[0]?.state;
        expect(state === 'waiting' || state === 'connecting', `${code}: ${String(state)}`).toBe(true);
        expect(r.statuses.at(-1)).toEqual(room.status());
        await settle(2_000);
        expect(states(room.status()), String(code)).toEqual(['open', 'open']);
        expect(r.statuses.at(-1)?.[0]?.state).toBe('open');
        room.send(utf8('again'));
        await settle();
        expect(h.sent(0, ROOM)).toEqual([utf8('again')]);
        room.leave();
      }
    });

    test(C.silent, async () => {
      const { h, r, room } = await joined();
      await h.silence(0);
      await settle(21_000);
      expect(room.status()[0]?.state).not.toBe('open');
      expect(room.status()[1]?.state).toBe('open');
      expect(r.statuses.at(-1)).toEqual(room.status());
      room.send(utf8('while 0 is silent'));
      await settle();
      expect(h.sent(1, ROOM)).toContainEqual(utf8('while 0 is silent'));
      expect(h.sent(0, ROOM)).not.toContainEqual(utf8('while 0 is silent'));
      await h.restore(0);
      await settle(40_000);
      expect(states(room.status())).toEqual(['open', 'open']);
      room.send(utf8('both again'));
      await settle();
      expect(h.sent(0, ROOM)).toContainEqual(utf8('both again'));
      room.leave();
    });

    test(C.quiet, async () => {
      const { r, room } = await joined();
      const before = r.statuses.length;
      await settle(60_000);
      expect(states(room.status())).toEqual(['open', 'open']);
      expect(r.statuses.length).toBe(before);
      room.leave();
    });

    test(C.leave, async () => {
      const { h, r, room } = await joined();
      expect(h.openSockets()).toBe(2);
      room.leave();
      await settle();
      expect(h.openSockets()).toBe(0);
      const frames = r.frames.length;
      const statuses = r.statuses.length;
      await h.deliver(0, ROOM, utf8('too late'));
      await h.close(1, 1006);
      await settle(60_000);
      expect(r.frames.length).toBe(frames);
      expect(r.statuses.length).toBe(statuses);
      expect(h.openSockets()).toBe(0);
      expect(() => room.send(utf8('after leave'))).not.toThrow();
      expect(() => room.leave()).not.toThrow();
    });
  });
}
