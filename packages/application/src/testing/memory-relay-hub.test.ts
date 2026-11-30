// The knobs of MemoryRelayHub that the core's collaboration tests rely on,
// beyond the transport contract.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RelayStatus, Room, RoomHandlers } from '../ports/collab-transport';
import { MemoryRelayHub, type MemoryCollabTransport } from './memory-relay-hub';

const utf8 = (s: string) => new TextEncoder().encode(s);
const text = (b: Uint8Array) => new TextDecoder().decode(b);
const ROOM = 'room-1';

interface Peer { room: Room; frames: string[]; statuses: RelayStatus['state'][][] }

function peer(t: MemoryCollabTransport, roomId = ROOM): Peer {
  const frames: string[] = [];
  const statuses: RelayStatus['state'][][] = [];
  const handlers: RoomHandlers = {
    onFrame: (f) => frames.push(text(f)),
    onStatus: (relays) => statuses.push(relays.map((r) => r.state)),
  };
  return { room: t.join(roomId, handlers), frames, statuses };
}

const settle = async (ms = 0): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
};

describe('MemoryRelayHub', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 1_000_000 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Three browsers in one room, every relay open. */
  async function room(options: ConstructorParameters<typeof MemoryRelayHub>[0] = {}) {
    const hub = new MemoryRelayHub(options);
    const [ta, tb, tc] = [hub.transport('a'), hub.transport('b'), hub.transport('c')];
    const a = peer(ta);
    const b = peer(tb);
    const c = peer(tc);
    await settle();
    return { hub, ta, tb, tc, a, b, c };
  }

  it('delivers to every other member once per relay, never to the sender, never inside send()', async () => {
    const { hub, a, b, c } = await room();
    expect(a.room.status().map((s) => s.state)).toEqual(['open', 'open']);
    a.room.send(utf8('hello'));
    expect(b.frames).toEqual([]);
    await settle();
    expect(b.frames).toEqual(['hello', 'hello']);
    expect(c.frames).toEqual(['hello', 'hello']);
    expect(a.frames).toEqual([]);
    expect(hub.log.map((f) => [f.relay, f.from, f.outcome, [...f.to]])).toEqual([
      [0, 'a', 'delivered', ['b', 'c']],
      [1, 'a', 'delivered', ['b', 'c']],
    ]);
    expect(hub.log[0]?.seq).toBe(hub.log[1]?.seq);
    expect(hub.bytesReceived('b')).toBe(10);
    expect(hub.bytesReceived('b', { unique: true })).toBe(5);
  });

  it('keeps order per sender at each relay, also when the delay shrinks', async () => {
    const { hub, a, b } = await room({ relays: 1 });
    hub.setDelay(100);
    a.room.send(utf8('1'));
    hub.setDelay(0);
    a.room.send(utf8('2'));
    await settle(0);
    expect(b.frames).toEqual([]);
    await settle(100);
    expect(b.frames).toEqual(['1', '2']);
  });

  it('dropNext loses the next frame at every relay, or only for one receiver, or only at one relay', async () => {
    const { hub, a, b, c } = await room();
    hub.dropNext(1);
    a.room.send(utf8('lost'));
    a.room.send(utf8('kept'));
    await settle();
    expect(b.frames).toEqual(['kept', 'kept']);
    expect(hub.log.filter((f) => text(f.bytes) === 'lost').map((f) => f.outcome)).toEqual(['dropped', 'dropped']);

    hub.dropNext(1, { to: 'b' });
    a.room.send(utf8('not for b'));
    hub.dropNext(1, { relay: 0, from: 'c' });
    a.room.send(utf8('from a'));
    c.room.send(utf8('from c'));
    await settle();
    expect(b.frames.slice(2)).toEqual(['from a', 'from a', 'from c']);
    expect(c.frames.slice(2)).toEqual(['not for b', 'not for b', 'from a', 'from a']);
  });

  it('duplicateNext delivers a frame twice at each relay', async () => {
    const { hub, a, b } = await room({ relays: 1 });
    hub.duplicateNext(1, { to: 'b' });
    a.room.send(utf8('twice'));
    await settle();
    expect(b.frames).toEqual(['twice', 'twice']);
  });

  it('cut loses frames between two transports both ways, mend ends it', async () => {
    const { hub, a, b, c } = await room({ relays: 1 });
    hub.cut('a', 'b');
    a.room.send(utf8('a1'));
    b.room.send(utf8('b1'));
    await settle();
    expect(b.frames).toEqual([]);
    expect(a.frames).toEqual([]);
    expect(c.frames).toEqual(['a1', 'b1']);
    expect(a.room.status()[0]?.state).toBe('open');
    hub.mend('a', 'b');
    a.room.send(utf8('a2'));
    await settle();
    expect(b.frames).toEqual(['a2']);
  });

  it('disconnect and reconnect move a browser to waiting and back to open, telling onStatus', async () => {
    const { hub, ta, a, b } = await room();
    hub.disconnect(ta);
    expect(a.statuses.at(-1)).toEqual(['waiting', 'waiting']);
    a.room.send(utf8('offline'));
    await settle();
    expect(b.frames).toEqual([]);
    hub.reconnect(ta);
    await settle();
    expect(a.statuses.slice(-1)).toEqual([['open', 'open']]);
    expect(a.statuses).toContainEqual(['connecting', 'waiting']);
  });

  it('a relay taken down, frozen and brought back', async () => {
    const { hub, a, b } = await room();
    hub.relayDown(0);
    expect(a.room.status().map((s) => s.state)).toEqual(['waiting', 'open']);
    a.room.send(utf8('via 1'));
    await settle();
    expect(b.frames).toEqual(['via 1']);
    hub.relayUp(0);
    await settle();
    expect(a.room.status().map((s) => s.state)).toEqual(['open', 'open']);

    hub.freezeRelay(1);
    a.room.send(utf8('one copy'));
    await settle();
    expect(b.frames.slice(1)).toEqual(['one copy']);
    expect(hub.log.at(-1)?.outcome).toBe('frozen');
    await settle(19_999);
    expect(a.room.status()[1]?.state).toBe('open');
    await settle(1);
    expect(a.room.status()[1]?.state).toBe('waiting');
    hub.relayUp(1);
    await settle();
    expect(a.room.status()[1]?.state).toBe('open');
  });

  it('refuses a full room, and lets the refused socket in once the room has space', async () => {
    const hub = new MemoryRelayHub({ relays: 1 });
    hub.roomFull(ROOM);
    const a = peer(hub.transport());
    await settle();
    expect(a.room.status()[0]?.state).toBe('refused');
    hub.roomFull(ROOM, false);
    await settle();
    expect(a.room.status()[0]?.state).toBe('open');

    const small = new MemoryRelayHub({ relays: 1, maxPeersPerRoom: 1 });
    const first = peer(small.transport());
    const second = peer(small.transport());
    await settle();
    expect([first.room.status()[0]?.state, second.room.status()[0]?.state]).toEqual(['open', 'refused']);
  });

  it('closes a socket that sends a frame over the size limit or over the rate, and reconnects it', async () => {
    const { hub, a, b } = await room({ relays: 1, maxFrameBytes: 10, maxFramesPerSecond: 3 });
    a.room.send(new Uint8Array(11));
    expect(hub.log.at(-1)?.outcome).toBe('too-large');
    expect(a.room.status()[0]?.state).toBe('waiting');
    await settle(1_000);
    expect(a.room.status()[0]?.state).toBe('open');
    for (const s of ['1', '2', '3', '4']) a.room.send(utf8(s));
    expect(hub.log.at(-1)?.outcome).toBe('rate-limited');
    await settle();
    expect(b.frames).toEqual(['1', '2', '3']);
  });

  it('inject puts raw bytes into a room as from an unknown socket', async () => {
    const { hub, a, b } = await room();
    hub.inject(ROOM, utf8('raw'), { relay: 1 });
    await settle();
    expect(a.frames).toEqual(['raw']);
    expect(b.frames).toEqual(['raw']);
    expect(hub.log.at(-1)?.from).toBe('injected');
    expect(hub.received('a').map((d) => d.from)).toEqual(['injected']);
  });

  it('keeps rooms apart, and a transport with no relay opens nothing', async () => {
    const hub = new MemoryRelayHub();
    const a = peer(hub.transport(), 'room-x');
    const b = peer(hub.transport(), 'room-y');
    await settle();
    a.room.send(utf8('x only'));
    await settle();
    expect(b.frames).toEqual([]);
    expect(hub.members('room-x')).toEqual(['t1']);

    const none = new MemoryRelayHub({ relays: 0 });
    const t = none.transport();
    expect(t.relayCount).toBe(0);
    const p = peer(t);
    p.room.send(utf8('nowhere'));
    await settle();
    expect(p.room.status()).toEqual([]);
    expect(none.log).toEqual([]);
    expect(none.openSockets()).toBe(0);
  });

  it('leave clears every timer the hub holds for the room, and calls no handler afterwards', async () => {
    const { hub, ta, a, b, c } = await room({ delayMs: 500 });
    b.room.send(utf8('in flight'));
    hub.freezeRelay(0);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    a.room.leave();
    b.room.leave();
    // c still holds its own delivery and silence timers.
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    c.room.leave();
    expect(vi.getTimerCount()).toBe(0);
    await settle(60_000);
    expect(a.frames).toEqual([]);
    expect(ta.rooms()).toEqual([]);
    expect(ta.joins).toEqual([ROOM]);
  });
});
