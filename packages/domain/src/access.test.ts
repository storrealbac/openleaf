import { describe, expect, it } from 'vitest';
import { PRESENCE_COLORS, mergeAccess, parseAccess, presenceColor, type EditorKey, type ProjectAccess, type RemovedKey } from './access';

/** A valid base64url encoding of 32 bytes (43 characters, last one with its two spare bits zero). */
const key = (c: string): string => `${c.repeat(42)}A`;
const room = (c: string): string => c.repeat(32);

const K1 = key('a');
const K2 = key('b');
const K3 = key('c');
const K4 = key('d');
const K5 = key('e');
const ROOM_A = room('A');
const ROOM_B = room('B');
const ROOM_C = room('C');

function access(overrides: Partial<ProjectAccess> = {}): ProjectAccess {
  return { roomId: ROOM_A, roomKey: key('k'), epoch: 1, editors: [], removed: [], ...overrides };
}

/** Deterministic integers in [0, n), so a failing input reproduces. */
function generator(seed: number): (n: number) => number {
  let x = seed >>> 0 || 1;
  return (n) => {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    return x % n;
  };
}

/**
 * An access list in the form mergeAccess returns: each key at most once per
 * list, an editor listed only when added after its latest removal, both lists
 * sorted by key. Small pools, so inputs share keys, rooms and times often.
 */
function arbitraryAccess(rand: (n: number) => number): ProjectAccess {
  const editors: EditorKey[] = [];
  const removed: RemovedKey[] = [];
  for (const publicKey of [K1, K2, K3, K4, K5]) {
    const added = rand(3) > 0 ? rand(8) : null;
    const at = rand(2) === 0 ? rand(8) : null;
    if (added !== null && (at === null || added > at)) editors.push({ publicKey, email: rand(2) === 0 ? 'x@example.test' : 'y@example.test', addedAt: added });
    if (at !== null) removed.push({ publicKey, at });
  }
  return {
    roomId: [ROOM_A, ROOM_B, ROOM_C][rand(3)] ?? ROOM_A,
    roomKey: [key('k'), key('m')][rand(2)] ?? key('k'),
    epoch: 1 + rand(3),
    editors,
    removed,
  };
}

const listed = (a: ProjectAccess): string[] => a.editors.map((e) => e.publicKey);

describe('mergeAccess: laws on generated inputs (seed 20261130)', () => {
  const rand = generator(20_261_130);
  const triples = Array.from({ length: 400 }, () => [arbitraryAccess(rand), arbitraryAccess(rand), arbitraryAccess(rand)] as const);

  it('is commutative', () => {
    for (const [a, b] of triples) expect(mergeAccess(a, b)).toEqual(mergeAccess(b, a));
  });

  it('is associative', () => {
    for (const [a, b, c] of triples) expect(mergeAccess(mergeAccess(a, b), c)).toEqual(mergeAccess(a, mergeAccess(b, c)));
  });

  it('is idempotent', () => {
    for (const [a, b] of triples) {
      expect(mergeAccess(a, a)).toEqual(a);
      const m = mergeAccess(a, b);
      expect(mergeAccess(m, m)).toEqual(m);
      expect(mergeAccess(m, a)).toEqual(m);
    }
  });

  it('the generated inputs cover the interesting cases', () => {
    // Guards the generator: equal epochs with different rooms, re-added keys, keys listed on one side only.
    let equalEpochOtherRoom = 0;
    let reAdded = 0;
    for (const [a, b] of triples) {
      if (a.epoch === b.epoch && a.roomId !== b.roomId) equalEpochOtherRoom++;
      if (a.editors.some((e) => a.removed.some((r) => r.publicKey === e.publicKey))) reAdded++;
    }
    expect(equalEpochOtherRoom).toBeGreaterThan(20);
    expect(reAdded).toBeGreaterThan(20);
  });
});

describe('mergeAccess: named cases', () => {
  it('takes the room of the higher epoch, whatever the order', () => {
    const old = access({ roomId: ROOM_C, roomKey: key('k'), epoch: 1 });
    const rotated = access({ roomId: ROOM_A, roomKey: key('m'), epoch: 2 });
    for (const m of [mergeAccess(old, rotated), mergeAccess(rotated, old)]) {
      expect({ roomId: m.roomId, roomKey: m.roomKey, epoch: m.epoch }).toEqual({ roomId: ROOM_A, roomKey: key('m'), epoch: 2 });
    }
  });

  it('keeps out a removed key that a stale copy still lists', () => {
    const stale = access({ editors: [{ publicKey: K1, email: 'ada@example.test', addedAt: 1 }, { publicKey: K2, email: 'bob@example.test', addedAt: 2 }] });
    const current = access({
      roomId: ROOM_B,
      roomKey: key('m'),
      epoch: 2,
      editors: [{ publicKey: K1, email: 'ada@example.test', addedAt: 1 }],
      removed: [{ publicKey: K2, at: 5 }],
    });
    for (const m of [mergeAccess(stale, current), mergeAccess(current, stale)]) {
      expect(listed(m)).toEqual([K1]);
      expect(m.removed).toEqual([{ publicKey: K2, at: 5 }]);
      expect(m.roomId).toBe(ROOM_B);
      expect(m.epoch).toBe(2);
    }
  });

  it('brings back a key added again after its removal, also against a copy that still has the removal', () => {
    const removedCopy = access({ epoch: 2, removed: [{ publicKey: K2, at: 5 }] });
    const reAdded = access({ epoch: 2, editors: [{ publicKey: K2, email: 'bob@example.test', addedAt: 9 }], removed: [{ publicKey: K2, at: 5 }] });
    const staleListing = access({ editors: [{ publicKey: K2, email: 'bob@example.test', addedAt: 1 }] });
    for (const m of [mergeAccess(removedCopy, reAdded), mergeAccess(reAdded, removedCopy), mergeAccess(mergeAccess(staleListing, removedCopy), reAdded)]) {
      expect(m.editors).toEqual([{ publicKey: K2, email: 'bob@example.test', addedAt: 9 }]);
      expect(m.removed).toEqual([{ publicKey: K2, at: 5 }]);
    }
  });

  it('keeps a key out when it was added and removed at the same time', () => {
    const a = access({ editors: [{ publicKey: K1, email: 'ada@example.test', addedAt: 7 }] });
    const b = access({ removed: [{ publicKey: K1, at: 7 }] });
    expect(listed(mergeAccess(a, b))).toEqual([]);
    expect(listed(mergeAccess(b, a))).toEqual([]);
  });

  it('two rotations at the same epoch pick the same room on both sides', () => {
    // Two editors each removed someone from epoch 1 at the same time, without seeing each other's rotation.
    const base = access({ editors: [{ publicKey: K1, email: 'ada@example.test', addedAt: 1 }, { publicKey: K2, email: 'bob@example.test', addedAt: 1 }, { publicKey: K3, email: 'cy@example.test', addedAt: 1 }] });
    const byAda = mergeAccess(base, access({ roomId: ROOM_B, roomKey: key('m'), epoch: 2, removed: [{ publicKey: K3, at: 4 }] }));
    const byBob = mergeAccess(base, access({ roomId: ROOM_C, roomKey: key('n'), epoch: 2, removed: [{ publicKey: K2, at: 4 }] }));
    const onAda = mergeAccess(byAda, byBob);
    const onBob = mergeAccess(byBob, byAda);
    expect(onAda).toEqual(onBob);
    expect({ roomId: onAda.roomId, roomKey: onAda.roomKey, epoch: onAda.epoch }).toEqual({ roomId: ROOM_C, roomKey: key('n'), epoch: 2 });
    // Both removals hold.
    expect(listed(onAda)).toEqual([K1]);
  });

  it('keeps the latest addition of a key, and on equal times the greater email', () => {
    const a = access({ editors: [{ publicKey: K1, email: 'old@example.test', addedAt: 1 }] });
    const b = access({ editors: [{ publicKey: K1, email: 'new@example.test', addedAt: 3 }] });
    expect(mergeAccess(a, b).editors).toEqual([{ publicKey: K1, email: 'new@example.test', addedAt: 3 }]);
    const c = access({ editors: [{ publicKey: K1, email: 'b@example.test', addedAt: 3 }] });
    expect(mergeAccess(b, c).editors).toEqual(mergeAccess(c, b).editors);
  });

  it('does not change its inputs and returns lists sorted by key', () => {
    const a = access({ editors: [{ publicKey: K3, email: 'c@example.test', addedAt: 1 }, { publicKey: K1, email: 'a@example.test', addedAt: 1 }] });
    const b = access({ removed: [{ publicKey: K5, at: 2 }, { publicKey: K4, at: 2 }] });
    const before = JSON.stringify([a, b]);
    const m = mergeAccess(a, b);
    expect(JSON.stringify([a, b])).toBe(before);
    expect(listed(m)).toEqual([K1, K3]);
    expect(m.removed.map((r) => r.publicKey)).toEqual([K4, K5]);
  });
});

describe('parseAccess', () => {
  const valid: ProjectAccess = {
    roomId: 'abcdefghijklmnopqrstuvwxyz012-_9',
    roomKey: key('Q'),
    epoch: 3,
    editors: [{ publicKey: K1, email: 'ada@example.test', addedAt: 1_700_000_000_000 }],
    removed: [{ publicKey: K2, at: 1_700_000_100_000 }],
  };
  const withField = (field: string, value: unknown): unknown => ({ ...valid, [field]: value });

  it('reads a valid list, through JSON, as a copy', () => {
    const input: unknown = JSON.parse(JSON.stringify(valid));
    const parsed = parseAccess(input);
    expect(parsed).toEqual(valid);
    (input as { editors: EditorKey[] }).editors[0]!.email = 'changed@example.test';
    expect(parsed?.editors[0]?.email).toBe('ada@example.test');
  });

  it('reads empty lists', () => {
    expect(parseAccess({ ...valid, editors: [], removed: [] })).toEqual({ ...valid, editors: [], removed: [] });
  });

  it('refuses what is not an object', () => {
    for (const v of [null, undefined, 1, 'x', [], [valid], true]) expect(parseAccess(v)).toBeNull();
  });

  it('refuses a missing or an extra field', () => {
    for (const field of ['roomId', 'roomKey', 'epoch', 'editors', 'removed']) {
      const copy: Record<string, unknown> = { ...valid };
      delete copy[field];
      expect(parseAccess(copy), field).toBeNull();
    }
    expect(parseAccess(withField('owner', 'x'))).toBeNull();
    expect(parseAccess({ ...valid, editors: [{ ...valid.editors[0], name: 'Ada' }] })).toBeNull();
    expect(parseAccess({ ...valid, removed: [{ ...valid.removed[0], email: 'x@example.test' }] })).toBeNull();
  });

  it('refuses a bad room id', () => {
    for (const v of [room('A').slice(1), `${room('A')}A`, `${'A'.repeat(31)}=`, `${'A'.repeat(31)}+`, `${'A'.repeat(31)}/`, 42]) {
      expect(parseAccess(withField('roomId', v)), String(v)).toBeNull();
    }
  });

  it('refuses a key that is not 32 bytes of base64url', () => {
    const bad = [`${'A'.repeat(42)}B`, 'A'.repeat(42), 'A'.repeat(44), `${'A'.repeat(42)}=`, `${'+'.repeat(42)}A`, ''];
    for (const v of bad) {
      expect(parseAccess(withField('roomKey', v)), `roomKey ${v}`).toBeNull();
      expect(parseAccess({ ...valid, editors: [{ ...valid.editors[0], publicKey: v }] }), `editor ${v}`).toBeNull();
      expect(parseAccess({ ...valid, removed: [{ ...valid.removed[0], publicKey: v }] }), `removed ${v}`).toBeNull();
    }
  });

  it('refuses a bad epoch, time or email', () => {
    for (const v of [0, -1, 1.5, Number.NaN, Infinity, '2', null]) expect(parseAccess(withField('epoch', v)), String(v)).toBeNull();
    for (const v of [-1, 0.5, Number.NaN, '1', null]) {
      expect(parseAccess({ ...valid, editors: [{ ...valid.editors[0], addedAt: v }] }), String(v)).toBeNull();
      expect(parseAccess({ ...valid, removed: [{ ...valid.removed[0], at: v }] }), String(v)).toBeNull();
    }
    for (const v of ['', 3, null]) expect(parseAccess({ ...valid, editors: [{ ...valid.editors[0], email: v }] }), String(v)).toBeNull();
  });

  it('refuses a key listed twice in one list, and lists that are not arrays', () => {
    expect(parseAccess({ ...valid, editors: [valid.editors[0], { ...valid.editors[0], addedAt: 5 }] })).toBeNull();
    expect(parseAccess({ ...valid, removed: [valid.removed[0], valid.removed[0]] })).toBeNull();
    expect(parseAccess(withField('editors', {}))).toBeNull();
    expect(parseAccess(withField('removed', null))).toBeNull();
    expect(parseAccess({ ...valid, editors: [null] })).toBeNull();
  });

  it('accepts a key that is both listed and removed (it was added again)', () => {
    const v = { ...valid, removed: [{ publicKey: K1, at: 1 }] };
    expect(parseAccess(v)).toEqual(v);
  });
});

describe('presenceColor', () => {
  it('gives one of the 8 fixed colors, the same for the same seed', () => {
    expect(PRESENCE_COLORS).toHaveLength(8);
    expect(new Set(PRESENCE_COLORS).size).toBe(8);
    for (const c of PRESENCE_COLORS) expect(c).toMatch(/^#[0-9a-f]{6}$/);
    for (const seed of ['', 'ada@example.test', 'presence-1', '你好']) {
      expect(PRESENCE_COLORS).toContain(presenceColor(seed));
      expect(presenceColor(seed)).toBe(presenceColor(seed));
    }
  });

  it('uses every color across many seeds', () => {
    const seen = new Set(Array.from({ length: 200 }, (_, i) => presenceColor(`peer-${i}`)));
    expect(seen.size).toBe(8);
  });

  it('keeps every color readable on white and on #1a1a1a (contrast at least 3:1)', () => {
    const luminance = (hex: string): number => {
      const [r, g, b] = [1, 3, 5].map((i) => {
        const v = parseInt(hex.slice(i, i + 2), 16) / 255;
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
    };
    const contrast = (a: number, b: number): number => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    for (const c of PRESENCE_COLORS) {
      expect(contrast(luminance(c), 1), c).toBeGreaterThanOrEqual(3);
      expect(contrast(luminance(c), luminance('#1a1a1a')), c).toBeGreaterThanOrEqual(3);
    }
  });
});
