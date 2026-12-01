// The M3b cases of the ProjectDocumentPort contract: incremental updates and
// presence, what a live room is built on. Registered by projectDocumentContract.
//
// Like the merge cases, these hold for any document that converges, including
// the in-memory fake (whole files, later write wins). That a deletion is part
// of the state vector is not required: a Yjs state vector does not carry
// deletions, and the session repairs a lost deletion through its sequence
// numbers instead.
import { expect, vi } from 'vitest';
import type { PresencePeer, PresenceUser, ProjectDocument, ProjectDocumentPort, ProjectSettings } from '../../ports/project-document';
import { utf8 } from './helpers';

const SETTINGS: ProjectSettings = { name: 'Thesis', mainFile: 'main.tex', engine: 'pdflatex' };
const HASH_A = 'a'.repeat(64);
const ADA: PresenceUser = { name: 'Ada', color: '#d9480f' };
const BOB: PresenceUser = { name: 'Bob', color: '#1c7ed6' };

const L = {
  local: 'updates: every local change fires onLocalUpdate, and the updates rebuild the changes on another copy',
  anyOrder: 'updates: applied in any order and twice, they give the same result',
  applyFires: 'updates: applyUpdate fires onChange before it returns, and throws on bytes that are not an update',
  silent: 'updates: onLocalUpdate is silent for applyUpdate and merge',
  lacks: 'updates: lacks and updateSince agree, both ways',
  upToDate: 'updates: a copy that holds everything lacks nothing, and what it is sent changes nothing',
  reaches: 'presence: a user set on one copy reaches the other copy; null hides it',
  snapshot: 'presence: snapshot is null with no user and brings a newcomer up to date',
  ids: 'presence: each copy has its own id and is never among its own peers',
  malformed: 'presence: malformed bytes are ignored',
  timeout: 'presence: a peer that sends nothing for 30 s is gone, and onPeers says so',
  destroy: 'presence: destroy leaves no timer, and no listener is called afterwards',
} as const;

/** The names of the M3b cases, for `expectedFailures`. */
export const PROJECT_DOCUMENT_LIVE_CASES: readonly string[] = Object.values(L);

type ChangeEvent = { paths: ReadonlySet<string>; settings: boolean };

function record(doc: ProjectDocument): ChangeEvent[] {
  const events: ChangeEvent[] = [];
  doc.onChange((e) => events.push({ paths: new Set(e.paths), settings: e.settings }));
  return events;
}

/** Settings, file list, texts and versions, comparable with toEqual. */
function snapshot(doc: ProjectDocument) {
  const files = [...doc.listFiles()].sort(([a], [b]) => a.localeCompare(b));
  return {
    settings: doc.getSettings(),
    files,
    texts: files.filter(([, e]) => e.kind === 'text').map(([p]) => [p, doc.readText(p)]),
    versions: doc.listVersions(),
  };
}

/** Every update this copy makes, from now on. */
function collect(doc: ProjectDocument): Uint8Array[] {
  const updates: Uint8Array[] = [];
  doc.onLocalUpdate((u) => updates.push(u.slice()));
  return updates;
}

function collectPresence(doc: ProjectDocument): Uint8Array[] {
  const updates: Uint8Array[] = [];
  doc.presence.onLocalUpdate((u) => updates.push(u.slice()));
  return updates;
}

/** Applies and empties a list of presence updates. */
function forward(updates: Uint8Array[], to: ProjectDocument): void {
  for (const u of updates.splice(0)) to.presence.applyRemote(u);
}

type Factory = () => ProjectDocumentPort | Promise<ProjectDocumentPort>;

/** Two copies of one project: the second decoded from the first, in another port instance. */
async function twoCopies(factory: Factory): Promise<[ProjectDocument, ProjectDocument]> {
  const a = (await factory()).create(SETTINGS);
  a.createText('main.tex', 'base');
  const b = (await factory()).decode(a.encode());
  return [a, b];
}

export function liveCases(test: (name: string, fn: () => Promise<void>) => void, factory: Factory): void {
  test(L.local, async () => {
    const [a, b] = await twoCopies(factory);
    const updates = collect(a);
    const steps: [string, () => void][] = [
      ['createText', () => a.createText('ch/one.tex', 'one')],
      ['createText on an existing path', () => a.createText('main.tex', 'hello')],
      ['setBinary', () => a.setBinary('fig.png', HASH_A, 10)],
      ['rename', () => a.rename('ch', 'chapters')],
      ['remove', () => a.remove('fig.png')],
      ['setSettings', () => a.setSettings({ name: 'Renamed' })],
      ['createVersion', () => a.createVersion(1000, 'draft')],
      ['labelVersion', () => a.labelVersion(a.listVersions()[0]?.id ?? '', 'draft 2')],
      ['createText after the version', () => a.createText('main.tex', 'after')],
      ['restoreVersion', () => a.restoreVersion(a.listVersions()[0]?.id ?? '')],
    ];
    for (const [name, step] of steps) {
      const before = updates.length;
      step();
      expect(updates.length, name).toBeGreaterThan(before);
    }
    for (const u of updates) b.applyUpdate(u);
    expect(snapshot(b)).toEqual(snapshot(a));
    expect(b.readText('main.tex')).toBe('hello');
    expect(b.listVersions()).toEqual([{ id: expect.any(String), at: 1000, label: 'draft 2', author: null }]);
  });

  test(L.anyOrder, async () => {
    const port = await factory();
    const a = port.create(SETTINGS);
    a.createText('main.tex', 'base');
    a.createText('old.tex', 'old');
    const state = a.encode();
    const b = (await factory()).decode(state);
    const c = (await factory()).decode(state);
    const d = (await factory()).decode(state);
    const updates = collect(a);
    a.createText('main.tex', 'one');
    a.createText('b.tex', 'b');
    a.remove('old.tex');
    a.setSettings({ mainFile: 'b.tex' });
    a.createText('b.tex', 'b, edited');
    const [u1, u2, u3, u4, u5] = updates as [Uint8Array, Uint8Array, Uint8Array, Uint8Array, Uint8Array];
    expect(updates).toHaveLength(5);
    for (const u of [u5, u3, u1, u4, u2, u1, u3, u5]) b.applyUpdate(u);
    for (const u of [u1, u2, u3, u4, u5]) c.applyUpdate(u);
    for (const u of [...updates, ...updates].reverse()) d.applyUpdate(u);
    expect(snapshot(b)).toEqual(snapshot(a));
    expect(snapshot(c)).toEqual(snapshot(a));
    expect(snapshot(d)).toEqual(snapshot(a));
    expect(snapshot(a).texts).toEqual([
      ['b.tex', 'b, edited'],
      ['main.tex', 'one'],
    ]);
  });

  test(L.applyFires, async () => {
    const [a, b] = await twoCopies(factory);
    const updates = collect(a);
    a.createText('x.tex', 'x');
    const events = record(b);
    for (const u of updates) b.applyUpdate(u);
    expect(events.length).toBeGreaterThan(0);
    expect(events.some((e) => e.paths.has('x.tex'))).toBe(true);
    const before = snapshot(b);
    expect(() => b.applyUpdate(utf8('not an update'))).toThrow();
    expect(() => b.applyUpdate(Uint8Array.from([0xff, 0xff, 0xff, 0xff, 0x13, 0x37]))).toThrow();
    expect(snapshot(b)).toEqual(before);
  });

  test(L.silent, async () => {
    const [a, b] = await twoCopies(factory);
    const updates = collect(a);
    a.createText('x.tex', 'x');
    const fired = collect(b);
    const events = record(b);
    for (const u of updates) b.applyUpdate(u);
    a.createText('y.tex', 'y');
    b.merge(a.encode());
    expect(b.readText('x.tex')).toBe('x');
    expect(b.readText('y.tex')).toBe('y');
    expect(events.length).toBeGreaterThan(0);
    expect(fired).toEqual([]);
    // A local change on b still fires.
    b.createText('z.tex', 'z');
    expect(fired.length).toBeGreaterThan(0);
  });

  test(L.lacks, async () => {
    const [a, b] = await twoCopies(factory);
    expect(a.lacks(b.stateVector())).toBe(false);
    expect(b.lacks(a.stateVector())).toBe(false);
    a.createText('a.tex', 'from a');
    b.createText('b.tex', 'from b');
    expect(a.lacks(b.stateVector())).toBe(true);
    expect(b.lacks(a.stateVector())).toBe(true);

    a.applyUpdate(b.updateSince(a.stateVector()));
    expect(a.lacks(b.stateVector())).toBe(false);
    expect(b.lacks(a.stateVector())).toBe(true);
    expect(a.readText('b.tex')).toBe('from b');

    b.applyUpdate(a.updateSince(b.stateVector()));
    expect(a.lacks(b.stateVector())).toBe(false);
    expect(b.lacks(a.stateVector())).toBe(false);
    expect(snapshot(b)).toEqual(snapshot(a));
  });

  test(L.upToDate, async () => {
    const [a, b] = await twoCopies(factory);
    a.createText('a.tex', 'a');
    b.applyUpdate(a.updateSince(b.stateVector()));
    expect(a.lacks(a.stateVector())).toBe(false);
    expect(b.lacks(a.stateVector())).toBe(false);
    expect(a.lacks(b.stateVector())).toBe(false);
    const events = record(b);
    b.applyUpdate(a.updateSince(b.stateVector()));
    b.applyUpdate(a.updateSince(b.stateVector()));
    expect(events).toEqual([]);
    expect(snapshot(b)).toEqual(snapshot(a));
  });

  test(L.reaches, async () => {
    const [a, b] = await twoCopies(factory);
    try {
      const fromA = collectPresence(a);
      const seen: PresencePeer[][] = [];
      b.presence.onPeers((peers) => seen.push([...peers]));
      a.presence.setUser(ADA);
      expect(fromA.length).toBeGreaterThan(0);
      forward(fromA, b);
      expect(b.presence.peers()).toEqual([{ id: a.presence.id, user: ADA, path: null }]);
      expect(seen.at(-1)).toEqual([{ id: a.presence.id, user: ADA, path: null }]);

      a.presence.setUser(BOB);
      forward(fromA, b);
      expect(b.presence.peers()).toEqual([{ id: a.presence.id, user: BOB, path: null }]);

      a.presence.setUser(null);
      forward(fromA, b);
      expect(b.presence.peers()).toEqual([]);
      expect(seen.at(-1)).toEqual([]);
      // a learned nothing about itself.
      expect(a.presence.peers()).toEqual([]);
    } finally {
      a.destroy();
      b.destroy();
    }
  });

  test(L.snapshot, async () => {
    const [a, b] = await twoCopies(factory);
    const c = (await factory()).decode(a.encode());
    try {
      expect(a.presence.snapshot()).toBeNull();
      a.presence.setUser(ADA);
      b.presence.setUser(BOB);
      const fromA = a.presence.snapshot();
      const fromB = b.presence.snapshot();
      expect(fromA).not.toBeNull();
      if (fromA) c.presence.applyRemote(fromA);
      if (fromB) c.presence.applyRemote(fromB);
      const peers = [...c.presence.peers()].sort((x, y) => x.user.name.localeCompare(y.user.name));
      expect(peers).toEqual([
        { id: a.presence.id, user: ADA, path: null },
        { id: b.presence.id, user: BOB, path: null },
      ]);
      a.presence.setUser(null);
      expect(a.presence.snapshot()).toBeNull();
    } finally {
      a.destroy();
      b.destroy();
      c.destroy();
    }
  });

  test(L.ids, async () => {
    const [a, b] = await twoCopies(factory);
    try {
      expect(typeof a.presence.id).toBe('string');
      expect(a.presence.id).not.toBe('');
      expect(a.presence.id).not.toBe(b.presence.id);
      const own = collectPresence(a);
      a.presence.setUser(ADA);
      forward([...own], a);
      expect(a.presence.peers()).toEqual([]);
      forward(own, b);
      expect(b.presence.peers().map((p) => p.id)).toEqual([a.presence.id]);
    } finally {
      a.destroy();
      b.destroy();
    }
  });

  test(L.malformed, async () => {
    const [a, b] = await twoCopies(factory);
    try {
      const fromA = collectPresence(a);
      a.presence.setUser(ADA);
      forward(fromA, b);
      const before = b.presence.peers();
      for (const bytes of [new Uint8Array(0), Uint8Array.from([1, 2, 3]), utf8('{"not":"presence"'), utf8('null'), Uint8Array.from([0xff, 0xff, 0xff, 0xff, 0xff])]) {
        expect(() => b.presence.applyRemote(bytes)).not.toThrow();
      }
      expect(b.presence.peers()).toEqual(before);
    } finally {
      a.destroy();
      b.destroy();
    }
  });

  test(L.timeout, async () => {
    vi.useFakeTimers({ now: 1_700_000_000_000 });
    let docs: ProjectDocument[] = [];
    try {
      const [a, b] = await twoCopies(factory);
      docs = [a, b];
      const fromA = collectPresence(a);
      const seen: PresencePeer[][] = [];
      b.presence.onPeers((peers) => seen.push([...peers]));
      a.presence.setUser(ADA);
      // Delivered once; a's later renewals are not passed on.
      forward(fromA, b);
      expect(b.presence.peers()).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(29_000);
      expect(b.presence.peers()).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(b.presence.peers()).toEqual([]);
      expect(seen.at(-1)).toEqual([]);
      // a kept itself alive: it renewed its presence on its own while it had a user.
      expect(fromA.length).toBeGreaterThan(0);
    } finally {
      for (const d of docs) d.destroy();
      vi.useRealTimers();
    }
  });

  test(L.destroy, async () => {
    vi.useFakeTimers({ now: 1_700_000_000_000 });
    try {
      const [a, b] = await twoCopies(factory);
      const fromA = collectPresence(a);
      a.presence.setUser(ADA);
      b.presence.setUser(BOB);
      forward(fromA, b);
      let calls = 0;
      a.onLocalUpdate(() => calls++);
      a.presence.onLocalUpdate(() => calls++);
      b.presence.onPeers(() => calls++);
      a.destroy();
      b.destroy();
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(calls).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
}
