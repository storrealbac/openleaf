import { describe, expect, it } from 'vitest';
import {
  CLOSE,
  HEARTBEAT,
  LIMITS,
  isAllowedOrigin,
  onBinary,
  onJoin,
  onText,
  parseRoomPath,
  type Peer,
} from './index';

const id = (n: number) => 'a'.repeat(n);

describe('the fixed contract', () => {
  it('has the limits, close codes and heartbeat the plan fixes', () => {
    expect(LIMITS).toEqual({ maxPeersPerRoom: 32, maxMessageBytes: 262_144, maxMessagesPerSecond: 50, maxPeersPerAddress: 8 });
    expect(CLOSE).toEqual({ roomFull: 4001, messageTooLarge: 4002, rateLimited: 4003, tooManyFromAddress: 4004, unsupportedData: 1003 });
    expect(HEARTBEAT).toEqual({ request: 'ping', response: 'pong' });
  });
});

describe('parseRoomPath', () => {
  it.each([22, 64])('accepts a %i-character id', (n) => {
    expect(parseRoomPath(`/r/${id(n)}`)).toEqual({ roomId: id(n) });
  });

  it('accepts every allowed character', () => {
    const roomId = 'AZaz09-_AZaz09-_AZaz09-_';
    expect(parseRoomPath(`/r/${roomId}`)).toEqual({ roomId });
  });

  it.each([
    ['21 characters', `/r/${id(21)}`],
    ['65 characters', `/r/${id(65)}`],
    ['a slash', `/r/${id(11)}/${id(11)}`],
    ['a dot', `/r/${id(11)}.${id(11)}`],
    ['an empty id', '/r/'],
    ['a trailing segment', `/r/${id(22)}/x`],
    ['a trailing slash', `/r/${id(22)}/`],
    ['another prefix', `/room/${id(22)}`],
    ['no leading slash', `r/${id(22)}`],
    ['a percent-encoded character', `/r/${id(20)}%41`],
    ['a space', `/r/${id(11)} ${id(11)}`],
  ])('refuses %s', (_, path) => {
    expect(parseRoomPath(path)).toBeNull();
  });
});

describe('isAllowedOrigin', () => {
  const allowed = ['http://localhost:5200', 'https://openleaf.example'];

  it('accepts an exact match', () => {
    expect(isAllowedOrigin('http://localhost:5200', allowed)).toBe(true);
    expect(isAllowedOrigin('https://openleaf.example', allowed)).toBe(true);
  });

  it.each(['http://localhost:5201', 'https://openleaf.example.evil', 'https://evil.example', 'HTTP://LOCALHOST:5200', 'http://localhost:5200/', ''])(
    'refuses %j',
    (origin) => {
      expect(isAllowedOrigin(origin, allowed)).toBe(false);
    },
  );

  it('refuses a missing origin unless "*" is listed', () => {
    expect(isAllowedOrigin(null, allowed)).toBe(false);
    expect(isAllowedOrigin(null, ['*'])).toBe(true);
  });

  it('allows any origin when "*" is listed', () => {
    expect(isAllowedOrigin('https://anything.example', ['*'])).toBe(true);
    expect(isAllowedOrigin('https://anything.example', [...allowed, '*'])).toBe(true);
  });

  it('refuses everything when the list is empty', () => {
    expect(isAllowedOrigin('http://localhost:5200', [])).toBe(false);
  });
});

function peers(count: number, address: (i: number) => string = (i) => `10.0.0.${i}`): Peer[] {
  return Array.from({ length: count }, (_, i) => ({ id: `p${i}`, address: address(i), recent: [] }));
}

describe('onJoin', () => {
  it('accepts the 32nd peer and rejects the 33rd with 4001', () => {
    expect(onJoin(peers(31), { id: 'new', address: '10.0.1.1' })).toEqual({ type: 'accept' });
    expect(onJoin(peers(32), { id: 'new', address: '10.0.1.1' })).toEqual({ type: 'reject', code: 4001 });
  });

  it('accepts the 8th socket from one address and rejects the 9th with 4004, while another address still joins', () => {
    const sameAddress = peers(7, () => '10.0.0.9');
    expect(onJoin(sameAddress, { id: 'new', address: '10.0.0.9' })).toEqual({ type: 'accept' });
    const full = peers(8, () => '10.0.0.9');
    expect(onJoin(full, { id: 'new', address: '10.0.0.9' })).toEqual({ type: 'reject', code: 4004 });
    expect(onJoin(full, { id: 'other', address: '10.0.0.10' })).toEqual({ type: 'accept' });
  });

  it('reports a full room before a busy address', () => {
    const room = [...peers(24), ...peers(8, () => '10.0.0.9').map((p) => ({ ...p, id: `q${p.id}` }))];
    expect(room).toHaveLength(32);
    expect(onJoin(room, { id: 'new', address: '10.0.0.9' })).toEqual({ type: 'reject', code: 4001 });
  });

  it('accepts the first peer of an empty room', () => {
    expect(onJoin([], { id: 'first', address: '10.0.0.1' })).toEqual({ type: 'accept' });
  });
});

describe('onBinary', () => {
  const room = peers(4);

  it('forwards a frame to every peer except the sender', () => {
    const { action, recent } = onBinary(room, 'p1', 10, 1_000);
    expect(action).toEqual({ type: 'forward', to: ['p0', 'p2', 'p3'] });
    expect(recent).toEqual([1_000]);
  });

  it('forwards to nobody when the sender is alone', () => {
    expect(onBinary(peers(1), 'p0', 10, 1_000).action).toEqual({ type: 'forward', to: [] });
  });

  it('forwards 262,144 bytes and closes the sender with 4002 at 262,145', () => {
    expect(onBinary(room, 'p0', 262_144, 1_000).action).toEqual({ type: 'forward', to: ['p1', 'p2', 'p3'] });
    expect(onBinary(room, 'p0', 262_145, 1_000).action).toEqual({ type: 'close', socket: 'p0', code: 4002 });
  });

  it('forwards an empty frame', () => {
    expect(onBinary(room, 'p0', 0, 1_000).action.type).toBe('forward');
  });

  it('forwards the 50th message inside one second, closes the sender with 4003 at the 51st, and lets it send again after the window', () => {
    let state: Peer[] = peers(2);
    const send = (now: number) => {
      const result = onBinary(state, 'p0', 1, now);
      state = state.map((p) => (p.id === 'p0' ? { ...p, recent: result.recent } : p));
      return result.action;
    };
    for (let i = 0; i < 49; i++) expect(send(10_000 + i * 10).type).toBe('forward');
    expect(send(10_900)).toEqual({ type: 'forward', to: ['p1'] });
    expect(send(10_950)).toEqual({ type: 'close', socket: 'p0', code: 4003 });
    // The first message was at 10,000; one second later it has left the window.
    expect(send(11_000)).toEqual({ type: 'forward', to: ['p1'] });
  });

  it('keeps only the message times inside the last second', () => {
    const sender: Peer = { id: 'p0', address: 'a', recent: [100, 500, 1_200, 1_900] };
    const { recent } = onBinary([sender, { id: 'p1', address: 'b', recent: [] }], 'p0', 1, 2_100);
    expect(recent).toEqual([1_200, 1_900, 2_100]);
  });

  it('does not count a refused message toward the rate', () => {
    const sender: Peer = { id: 'p0', address: 'a', recent: [1, 2] };
    const { action, recent } = onBinary([sender], 'p0', 262_145, 3);
    expect(action.type).toBe('close');
    expect(recent).toEqual([1, 2]);
  });

  it('rates each sender separately', () => {
    const busy: Peer = { id: 'p0', address: 'a', recent: Array.from({ length: 50 }, (_, i) => 1_000 + i) };
    const quiet: Peer = { id: 'p1', address: 'a', recent: [] };
    expect(onBinary([busy, quiet], 'p0', 1, 1_100).action).toEqual({ type: 'close', socket: 'p0', code: 4003 });
    expect(onBinary([busy, quiet], 'p1', 1, 1_100).action).toEqual({ type: 'forward', to: ['p0'] });
  });
});

describe('onText', () => {
  it('answers the heartbeat ping with pong', () => {
    expect(onText('ping')).toEqual({ type: 'reply', text: 'pong' });
  });

  it.each(['pong', 'PING', 'ping ', '', 'hello'])('closes the sender with 1003 for %j', (text) => {
    expect(onText(text)).toEqual({ type: 'close', socket: '', code: 1003 });
  });
});
