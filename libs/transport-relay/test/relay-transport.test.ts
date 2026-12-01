import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RelayStatus, RoomHandlers } from '@core/application';
import { CLOSE, HEARTBEAT, LIMITS } from '@core/relay-core';
import { createRelayTransport, RELAY_TIMING, type RelayTransportOptions } from '../src/index';
import { ScriptedRelays, type ScriptedSocket } from './scripted-relays';

const A = 'wss://relay-a.test';
const B = 'ws://relay-b.test:8789';
const ROOM = 'Zk3vQ9mN2pL7xR4tW8yB1cD6fH0jK5sA';
const OTHER = 'Qw3vQ9mN2pL7xR4tW8yB1cD6fH0jK5sB';
const START = 1_700_000_000_000;
/** How long a new socket must stay open, when its relay says nothing, to count as open. */
const SETTLE_MS = 50;

const bytes = (...values: number[]): Uint8Array => Uint8Array.from(values);

interface Recorder extends RoomHandlers {
  frames: Uint8Array[];
  statuses: RelayStatus['state'][][];
}

function recorder(): Recorder {
  const frames: Uint8Array[] = [];
  const statuses: RelayStatus['state'][][] = [];
  return {
    frames,
    statuses,
    onFrame: (frame) => frames.push(frame.slice()),
    onStatus: (relays) => statuses.push(relays.map((r) => r.state)),
  };
}

function setup(options: Partial<RelayTransportOptions> = {}, urls: readonly string[] = [A, B]) {
  const relays = new ScriptedRelays(urls);
  const transport = createRelayTransport({ relays: urls, webSocket: relays.WebSocket, ...options });
  return { relays, transport };
}

const states = (status: readonly RelayStatus[]): RelayStatus['state'][] => status.map((s) => s.state);
const settle = async (ms = 0): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
};

/** Joins and opens both relays. */
async function joined(options: Partial<RelayTransportOptions> = {}) {
  const { relays, transport } = setup(options);
  const r = recorder();
  const room = transport.join(ROOM, r);
  relays.accept(0);
  relays.accept(1);
  await settle(SETTLE_MS);
  expect(states(room.status())).toEqual(['open', 'open']);
  return { relays, transport, r, room };
}

beforeEach(() => {
  vi.useFakeTimers({ now: START });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('createRelayTransport: configuration', () => {
  it('takes its limits from the relay rules', () => {
    const { transport } = setup();
    expect(transport.relayCount).toBe(2);
    expect(transport.maxFrameBytes).toBe(LIMITS.maxMessageBytes);
    expect(transport.maxFramesPerSecond).toBe(LIMITS.maxMessagesPerSecond);
  });

  it('opens <relay>/r/<roomId>, without a doubled slash, and reports the relay base URLs', () => {
    const { relays, transport } = setup({}, ['wss://relay-a.test/', 'ws://relay-b.test:8789/base']);
    const room = transport.join(ROOM, recorder());
    expect(relays.sockets.map((s) => s.url)).toEqual([`wss://relay-a.test/r/${ROOM}`, `ws://relay-b.test:8789/base/r/${ROOM}`]);
    expect(room.status().map((s) => s.url)).toEqual(['wss://relay-a.test', 'ws://relay-b.test:8789/base']);
    room.leave();
  });

  it('refuses a relay that is not a ws:// or wss:// URL, or that repeats another', () => {
    expect(() => createRelayTransport({ relays: ['https://relay.test'] })).toThrow(/ws/);
    expect(() => createRelayTransport({ relays: ['not a url'] })).toThrow();
    expect(() => createRelayTransport({ relays: [A, `${A}/`] })).toThrow(/twice/);
  });

  it('sets binaryType to arraybuffer on every socket before anything else', async () => {
    const { relays, transport } = setup();
    const room = transport.join(ROOM, recorder());
    for (const s of relays.sockets) expect(s.binaryType).toBe('arraybuffer');
    relays.accept(0);
    relays.accept(1);
    await settle();
    relays.close(0, 1006);
    await settle(2_000);
    expect(relays.sockets).toHaveLength(3);
    for (const s of relays.sockets) expect(s.binaryTypeAtFirstUse ?? s.binaryType).toBe('arraybuffer');
    room.leave();
  });
});

describe('createRelayTransport: no relay configured', () => {
  it('has relayCount 0, a room that does nothing, and never constructs a socket', async () => {
    const construct = vi.fn();
    class NoSocket {
      constructor() {
        construct();
        throw new Error('no socket may be made');
      }
    }
    const transport = createRelayTransport({ relays: [], webSocket: NoSocket as unknown as RelayTransportOptions['webSocket'] });
    expect(transport.relayCount).toBe(0);
    const r = recorder();
    const room = transport.join(ROOM, r);
    expect(room.status()).toEqual([]);
    expect(() => room.send(bytes(1, 2, 3))).not.toThrow();
    window.dispatchEvent(new Event('online'));
    await settle(120_000);
    room.leave();
    expect(construct).not.toHaveBeenCalled();
    expect(r.frames).toEqual([]);
    expect(r.statuses).toEqual([]);
  });
});

describe('createRelayTransport: frames', () => {
  it('passes each binary frame to onFrame inside its message event, in order, from both relays', async () => {
    const { relays, r, room } = await joined();
    relays.deliver(0, ROOM, bytes(1));
    relays.deliver(1, ROOM, bytes(1));
    relays.deliver(0, ROOM, bytes(2));
    // No await: delivery is synchronous, so nothing can reorder it.
    expect(r.frames).toEqual([bytes(1), bytes(1), bytes(2)]);
    room.leave();
  });

  it('ignores text other than the heartbeat answer, and never passes text to onFrame', async () => {
    const { relays, r, room } = await joined();
    relays.deliverText(0, ROOM, HEARTBEAT.response);
    relays.deliverText(0, ROOM, 'hello');
    await settle();
    expect(r.frames).toEqual([]);
    expect(states(room.status())).toEqual(['open', 'open']);
    room.leave();
  });

  it('ignores a Blob, which a socket would deliver only if binaryType were not arraybuffer', async () => {
    const { relays, r, room } = await joined();
    const socket = relays.latest(0, ROOM) as ScriptedSocket;
    socket.onmessage?.(new MessageEvent('message', { data: new Blob([Uint8Array.of(9)]) }));
    expect(r.frames).toEqual([]);
    room.leave();
  });

  it('drops a frame larger than the relay limit instead of getting the socket closed', async () => {
    const { relays, room } = await joined();
    room.send(new Uint8Array(LIMITS.maxMessageBytes + 1));
    room.send(new Uint8Array(LIMITS.maxMessageBytes));
    await settle();
    expect(relays.sent(0, ROOM).map((f) => f.length)).toEqual([LIMITS.maxMessageBytes]);
    expect(states(room.status())).toEqual(['open', 'open']);
    room.leave();
  });

  it('sends only the bytes of a view', async () => {
    const { relays, room } = await joined();
    const backing = bytes(9, 9, 1, 2, 3, 9);
    room.send(backing.subarray(2, 5));
    expect(relays.sent(0, ROOM)).toEqual([bytes(1, 2, 3)]);
    room.leave();
  });
});

describe('createRelayTransport: failures', () => {
  it('one relay dies and the other carries frames both ways', async () => {
    const { relays, r, room } = await joined();
    relays.hold(0);
    relays.close(0, 1006);
    await settle(10);
    expect(states(room.status())).toEqual(['waiting', 'open']);
    room.send(bytes(5));
    relays.deliver(1, ROOM, bytes(6));
    await settle(60_000);
    expect(room.status()[1]?.state).toBe('open');
    expect(relays.sent(1, ROOM)).toEqual([bytes(5)]);
    expect(relays.sent(0, ROOM)).toEqual([]);
    expect(r.frames).toEqual([bytes(6)]);
    // Relay 0 kept trying in the meantime.
    expect(relays.created(0)).toBeGreaterThan(2);
    room.leave();
  });

  it('a relay that stops answering is pinged after 15 s, dropped after 5 s more, and replaced', async () => {
    const { relays, r, room } = await joined();
    const first = relays.latest(0, ROOM) as ScriptedSocket;
    relays.silence(0);
    await settle(RELAY_TIMING.heartbeatAfterMs - 100);
    expect(relays.pings(0, ROOM)).toBe(0);
    await settle(200);
    expect(relays.pings(0, ROOM)).toBe(1);
    expect(relays.pings(1, ROOM)).toBe(1);
    await settle(RELAY_TIMING.answerWithinMs - 300);
    expect(room.status()[0]?.state).toBe('open');
    await settle(200);
    expect(states(room.status())).toEqual(['waiting', 'open']);
    expect(first.closedByClient).not.toBeNull();
    expect(r.statuses.at(-1)).toEqual(['waiting', 'open']);
    relays.restore(0);
    await settle(RELAY_TIMING.reconnectDelaysMs[0] * 1.2 + SETTLE_MS + 10);
    expect(states(room.status())).toEqual(['open', 'open']);
    expect(relays.latest(0, ROOM)).not.toBe(first);
    room.leave();
  });

  it('a connection attempt left unanswered is abandoned after the connect wait and tried again', async () => {
    const { relays, transport } = setup({ random: () => 0 });
    const room = transport.join(ROOM, recorder());
    relays.accept(1);
    await settle(RELAY_TIMING.connectWithinMs - 10);
    expect(room.status()[0]?.state).toBe('connecting');
    expect(relays.created(0)).toBe(1);
    await settle(20);
    expect(room.status()[0]?.state).toBe('waiting');
    expect(relays.sockets[0]?.closedByClient).not.toBeNull();
    await settle(RELAY_TIMING.reconnectDelaysMs[0]);
    expect(relays.created(0)).toBe(2);
    relays.accept(0);
    await settle(SETTLE_MS);
    expect(states(room.status())).toEqual(['open', 'open']);
    room.leave();
  });

  for (const code of [CLOSE.roomFull, CLOSE.tooManyFromAddress]) {
    it(`close ${code} makes the relay refused, and it tries again only after a minute`, async () => {
      const { relays, r, room } = await joined({ random: () => 0 });
      relays.close(0, code);
      await settle(10);
      expect(states(room.status())).toEqual(['refused', 'open']);
      expect(r.statuses.at(-1)).toEqual(['refused', 'open']);
      const made = relays.created(0);
      await settle(RELAY_TIMING.refusedRetryMs - 100);
      expect(relays.created(0)).toBe(made);
      expect(room.status()[0]?.state).toBe('refused');
      await settle(200);
      expect(relays.created(0)).toBe(made + 1);
      await settle();
      expect(states(room.status())).toEqual(['open', 'open']);
      room.leave();
    });
  }

  it('the refused retry waits a minute plus at most 20%', async () => {
    const { relays, room } = await joined({ random: () => 0.999999 });
    relays.close(0, CLOSE.roomFull);
    await settle(10);
    const made = relays.created(0);
    await settle(RELAY_TIMING.refusedRetryMs * 1.19);
    expect(relays.created(0)).toBe(made);
    await settle(RELAY_TIMING.refusedRetryMs * 0.01 + 10);
    expect(relays.created(0)).toBe(made + 1);
    room.leave();
  });

  it('a retry that the relay still refuses never reports open between the two refusals', async () => {
    // Both relays refuse by completing the upgrade and closing at once with the code, so the
    // browser fires "open" and then "close". The session treats a relay that opens as the cue to
    // resync, so an "open" here would send a sync request every minute while the room is full.
    const { relays, transport } = setup({ random: () => 0 });
    const r = recorder();
    const room = transport.join(ROOM, r);
    relays.accept(1);
    await settle(SETTLE_MS);
    relays.latest(0, ROOM)!.open();
    relays.close(0, CLOSE.roomFull);
    await settle(10);
    expect(states(room.status())).toEqual(['refused', 'open']);
    const before = r.statuses.length;
    await settle(RELAY_TIMING.refusedRetryMs + 10);
    expect(relays.created(0)).toBe(2);
    relays.latest(0, ROOM)!.open();
    relays.close(0, CLOSE.roomFull);
    await settle(10);
    expect(r.statuses.slice(before)).toEqual([]);
    expect(states(room.status())).toEqual(['refused', 'open']);
    room.leave();
  });

  for (const code of [CLOSE.roomFull, CLOSE.tooManyFromAddress]) {
    it(`a relay that refuses the first connection at once (${code}) never reports open`, async () => {
      // As above, but with no refusal before it: "open" and the close follow each other.
      const { relays, transport } = setup({ random: () => 0 });
      const r = recorder();
      const room = transport.join(ROOM, r);
      relays.latest(0, ROOM)!.open();
      relays.close(0, code);
      await settle(1_000);
      expect(r.statuses.map(([relay0]) => relay0)).not.toContain('open');
      expect(room.status()[0]?.state).toBe('refused');
      room.leave();
    });
  }

  it('a refusal whose close event comes late, when the closing handshake ends, never reports open either', async () => {
    const { relays, transport } = setup({ random: () => 0 });
    const r = recorder();
    const room = transport.join(ROOM, r);
    const socket = relays.latest(0, ROOM)!;
    socket.open();
    // The browser has the relay's close frame: the socket is CLOSING, and "close" fires a round trip later.
    socket.readyState = 2;
    await settle(1_000);
    expect(r.statuses.map(([relay0]) => relay0)).not.toContain('open');
    socket.serverClose(CLOSE.roomFull);
    await settle();
    expect(r.statuses.map(([relay0]) => relay0)).toEqual(['refused']);
    room.leave();
  });

  it('a socket that stays in its closing handshake is given up on after the connect wait', async () => {
    const { relays, transport } = setup({ random: () => 0 });
    const room = transport.join(ROOM, recorder());
    const socket = relays.latest(0, ROOM)!;
    socket.open();
    socket.readyState = 2;
    await settle(RELAY_TIMING.connectWithinMs + 10);
    expect(room.status()[0]?.state).toBe('waiting');
    room.leave();
  });

  it('a relay that takes the socket is open after 50 ms, or with its first message when that comes sooner', async () => {
    const { relays, transport } = setup();
    const r = recorder();
    const room = transport.join(ROOM, r);
    relays.latest(0, ROOM)!.open();
    relays.latest(1, ROOM)!.open();
    await settle(10);
    expect(states(room.status())).toEqual(['connecting', 'connecting']);
    relays.latest(1, ROOM)!.message(bytes(7));
    expect(states(room.status())).toEqual(['connecting', 'open']);
    expect(r.frames).toEqual([bytes(7)]);
    await settle(SETTLE_MS - 11);
    expect(states(room.status())).toEqual(['connecting', 'open']);
    await settle(1);
    expect(states(room.status())).toEqual(['open', 'open']);
    room.send(bytes(8));
    expect(relays.sent(0, ROOM)).toEqual([bytes(8)]);
    room.leave();
  });

  for (const code of [CLOSE.messageTooLarge, CLOSE.rateLimited, CLOSE.unsupportedData]) {
    it(`close ${code} is reported, retried at once the first time, then after 30 s`, async () => {
      const onRelayError = vi.fn();
      const { relays, r, room } = await joined({ random: () => 0, onRelayError });
      relays.close(0, code);
      await settle(10);
      expect(states(room.status())).toEqual(['waiting', 'open']);
      expect(r.statuses.at(-1)).toEqual(['waiting', 'open']);
      expect(onRelayError).toHaveBeenCalledWith({ url: A, code });
      await settle(RELAY_TIMING.reconnectDelaysMs[0] + SETTLE_MS);
      expect(states(room.status())).toEqual(['open', 'open']);
      // A second time within five minutes is a bug that repeats: back off.
      relays.close(0, code);
      await settle(10);
      const made = relays.created(0);
      await settle(RELAY_TIMING.faultRetryMs - 100);
      expect(relays.created(0)).toBe(made);
      await settle(200);
      expect(relays.created(0)).toBe(made + 1);
      expect(onRelayError).toHaveBeenCalledTimes(2);
      room.leave();
    });
  }

  it('waits 1, 2, 5, 15, then 30 s between attempts, with no extra when random gives 0', async () => {
    await expectDelays(() => 0, (d) => [d, d]);
  });

  it('adds at most 20% to every delay', async () => {
    await expectDelays(() => 0.999999, (d) => [d * 1.19, d * 1.2]);
  });

  it('adds the share of 20% that random gives', async () => {
    const values = [0.5, 0.25, 0.75, 0.1, 0.9, 0.5, 0.5];
    let i = 0;
    await expectDelays(
      () => values[i++] ?? 0.5,
      (d, n) => {
        const extra = d * 0.2 * (values[n] ?? 0.5);
        return [d + extra, d + extra];
      },
    );
  });

  it('starts the delays over once a socket opened and heard from its relay', async () => {
    const { relays, room } = await joined({ random: () => 0 });
    // Fail three attempts: 1, 2, 5 s.
    relays.hold(0);
    relays.close(0, 1006);
    for (const ms of [1_000, 2_000]) {
      await settle(ms + 10);
      relays.close(0, 1006);
    }
    await settle(10);
    // Now the relay answers again: the next attempt comes after 5 s and opens.
    relays.accept(0);
    await settle(5_000 + SETTLE_MS);
    expect(room.status()[0]?.state).toBe('open');
    relays.deliver(0, ROOM, bytes(1));
    relays.close(0, 1006);
    await settle(10);
    const made = relays.created(0);
    await settle(1_000 + 10);
    expect(relays.created(0)).toBe(made + 1);
    room.leave();
  });

  it('a socket that opens and closes without hearing anything does not start the delays over', async () => {
    const { relays, room } = await joined({ random: () => 0 });
    relays.close(0, 1006);
    await settle(1_000 + SETTLE_MS + 10);
    expect(room.status()[0]?.state).toBe('open');
    relays.close(0, 1006);
    await settle(10);
    const made = relays.created(0);
    await settle(1_000 + 10);
    expect(relays.created(0)).toBe(made);
    await settle(1_000);
    expect(relays.created(0)).toBe(made + 1);
    room.leave();
  });
});

/**
 * Makes relay 0 fail every attempt at once (closed with 1006 before it opens) and
 * checks the time between attempts against `bounds(delay, attempt)`.
 */
async function expectDelays(random: () => number, bounds: (delay: number, attempt: number) => [number, number]): Promise<void> {
  const { relays, transport } = setup({ random });
  relays.fail(0);
  // Relay 1 opens, so it draws no random number of its own.
  relays.accept(1);
  const room = transport.join(ROOM, recorder());
  const expected = [1_000, 2_000, 5_000, 15_000, 30_000, 30_000, 30_000];
  await settle(expected.reduce((sum, d) => sum + d * 1.2, 0) + 100);
  const times = relays.at(0).map((s) => s.createdAt);
  const gaps = times.slice(1).map((t, i) => t - (times[i] ?? 0));
  expect(gaps.length).toBeGreaterThanOrEqual(expected.length);
  expected.forEach((d, n) => {
    const [low, high] = bounds(d, n);
    const gap = gaps[n] ?? -1;
    // Fake timers run at whole milliseconds.
    expect(gap, `attempt ${n + 2}`).toBeGreaterThanOrEqual(Math.floor(low));
    expect(gap, `attempt ${n + 2}`).toBeLessThanOrEqual(Math.ceil(high));
  });
  room.leave();
}

describe('createRelayTransport: leave', () => {
  it('during connecting: nothing opens, no handler runs, no socket is made later', async () => {
    const { relays, transport } = setup();
    const r = recorder();
    const room = transport.join(ROOM, r);
    room.leave();
    relays.accept(0);
    relays.accept(1);
    await settle(120_000);
    expect(r.statuses).toEqual([]);
    expect(relays.created()).toBe(2);
    expect(relays.openSockets()).toBe(0);
    expect(relays.sockets.every((s) => s.closedByClient !== null)).toBe(true);
  });

  it('between "open" and counting as open: nothing is reported, no timer stays', async () => {
    const { relays, transport } = setup();
    const r = recorder();
    const room = transport.join(ROOM, r);
    relays.latest(0, ROOM)!.open();
    await settle(SETTLE_MS - 10);
    room.leave();
    expect(vi.getTimerCount()).toBe(0);
    await settle(120_000);
    expect(r.statuses).toEqual([]);
    expect(relays.openSockets()).toBe(0);
  });

  it('during open: sockets close, a late frame or close reaches no handler', async () => {
    const { relays, r, room } = await joined();
    const sockets = [...relays.sockets];
    const statuses = r.statuses.length;
    room.leave();
    // Even a frame that the socket had already queued before close() took effect.
    sockets[0]?.onmessage?.(new MessageEvent('message', { data: bytes(1).buffer }));
    sockets[1]?.onclose?.(new CloseEvent('close', { code: 1006 }));
    await settle(120_000);
    expect(r.frames).toEqual([]);
    expect(r.statuses.length).toBe(statuses);
    expect(relays.openSockets()).toBe(0);
    expect(relays.created()).toBe(2);
  });

  it('during waiting: the retry is cancelled', async () => {
    const { relays, r, room } = await joined();
    relays.close(0, 1006);
    await settle(10);
    expect(room.status()[0]?.state).toBe('waiting');
    const statuses = r.statuses.length;
    room.leave();
    window.dispatchEvent(new Event('online'));
    await settle(120_000);
    expect(relays.created()).toBe(2);
    expect(r.statuses.length).toBe(statuses);
  });

  it('a socket that opens after leave() is closed and calls nothing', async () => {
    const { relays, transport } = setup();
    const r = recorder();
    const room = transport.join(ROOM, r);
    const sockets = [...relays.sockets];
    room.leave();
    for (const s of sockets) s.onopen?.(new Event('open'));
    await settle(30_000);
    expect(r.statuses).toEqual([]);
  });

  it('leaves one room and keeps the other', async () => {
    const { relays, transport } = setup();
    const a = recorder();
    const b = recorder();
    const roomA = transport.join(ROOM, a);
    const roomB = transport.join(OTHER, b);
    relays.accept(0);
    relays.accept(1);
    await settle();
    roomA.leave();
    await settle(60_000);
    expect(relays.openSockets()).toBe(2);
    expect(states(roomB.status())).toEqual(['open', 'open']);
    roomB.leave();
  });
});

describe('createRelayTransport: the page', () => {
  it('tries at once when the page comes back online, instead of waiting out the delay', async () => {
    const { relays, room } = await joined({ random: () => 0 });
    relays.hold(0);
    relays.close(0, 1006);
    for (const ms of [1_000, 2_000, 5_000, 15_000]) {
      await settle(ms + 10);
      relays.close(0, 1006);
    }
    await settle(10);
    expect(room.status()[0]?.state).toBe('waiting');
    const made = relays.created(0);
    relays.accept(0);
    window.dispatchEvent(new Event('online'));
    await settle(SETTLE_MS);
    expect(relays.created(0)).toBe(made + 1);
    expect(states(room.status())).toEqual(['open', 'open']);
    room.leave();
  });

  it('checks an open socket at once when the page comes back online', async () => {
    const { relays, room } = await joined();
    await settle(1_000);
    window.dispatchEvent(new Event('online'));
    expect(relays.pings(0, ROOM)).toBe(1);
    expect(relays.pings(1, ROOM)).toBe(1);
    await settle(10);
    expect(states(room.status())).toEqual(['open', 'open']);
    room.leave();
  });

  it('a heartbeat wait that a throttled timer ended late does not count: it pings again', async () => {
    const { relays, room } = await joined();
    relays.silence(0);
    await settle(RELAY_TIMING.heartbeatAfterMs + 10);
    expect(relays.pings(0, ROOM)).toBe(1);
    // A hidden page: the clock moves on 50 s while no timer runs.
    vi.setSystemTime(Date.now() + 50_000);
    await settle(RELAY_TIMING.answerWithinMs);
    expect(room.status()[0]?.state).toBe('open');
    expect(relays.pings(0, ROOM)).toBe(2);
    // The relay answers this time.
    relays.restore(0);
    (relays.latest(0, ROOM) as ScriptedSocket).message(HEARTBEAT.response);
    await settle(RELAY_TIMING.answerWithinMs + 10);
    expect(states(room.status())).toEqual(['open', 'open']);
    room.leave();
  });

  it('a heartbeat wait that ran on time ends the socket', async () => {
    const { relays, room } = await joined();
    relays.silence(0);
    await settle(RELAY_TIMING.heartbeatAfterMs + RELAY_TIMING.answerWithinMs + 10);
    expect(room.status()[0]?.state).toBe('waiting');
    room.leave();
  });
});
