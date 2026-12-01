import { vi } from 'vitest';
import type { ReferenceSourcePort, ReferenceSourceRef } from '@core/application';
import { createZoteroSource } from '../src/index';
import { SIM_FIXTURE, ZoteroSimulator, seedFixture, type SimLibraryRef, type SimRequestRecord } from '../testing/simulator';
import { freshDbName } from './databases';

/*
 * The harness every test of this package uses, shaped so that the core's `referenceSourceContract`
 * suite can take it as its subject later: it gives a source, the keys to connect it with, the
 * sources to export, and the knobs that script the service. Nothing in it is specific to a test.
 */

export interface ZoteroHarness {
  sim: ZoteroSimulator;
  /** The device's database: a second `make()` on it is the same device after a reload, or another tab. */
  dbName: string;
  /** A source not yet connected. */
  source: ReferenceSourcePort;
  /** Another source on the same simulator and device. */
  make(opts?: { maxWaitMs?: number; fetch?: typeof fetch }): ReferenceSourcePort;
  /** Connects `source` (default the good key, not remembered). */
  connected(key?: string, opts?: { remember: boolean }): Promise<ReferenceSourcePort>;
  keys: {
    good: string;
    wrong: string;
    /** Reads the user's library, no group. */
    noGroupAccess: string;
    /** Reads one group of two. */
    someGroups: string;
    /** Reads every group but not the user's own library. */
    noLibraryAccess: string;
  };
  libraries: { user: string; engine: string; babbage: string; forbidden: string; missing: string };
  /** Sources to export, as the port names them. */
  refs: {
    library(format?: 'bibtex' | 'biblatex'): ReferenceSourceRef;
    collection(format?: 'bibtex' | 'biblatex'): ReferenceSourceRef;
    nested(): ReferenceSourceRef;
    forbidden(): ReferenceSourceRef;
    missingGroup(): ReferenceSourceRef;
  };
  script: {
    /** Gives the user's library exactly `n` items (none in collections). */
    libraryWithItems(n: number): void;
    /** Adds an item to the user's library (its version goes up). */
    changeLibrary(): void;
    deleteCollection(): void;
    /** The library changes after `pages` more export pages. */
    changeDuringExport(pages: number): void;
    revokeGoodKey(): void;
    wait(status: 429 | 503, retryAfterSeconds: number | null, times?: number): void;
    backoff(seconds: number | null): void;
    fail(status: number, times?: number, body?: string): void;
    drop(times?: number): void;
    down(on: boolean): void;
    slow(ms: number): void;
  };
  /** Requests the service received (dropped ones too). */
  requests(): readonly SimRequestRecord[];
  /** The user library's version, as the service has it now. */
  version(): string;
}

const ADA = SIM_FIXTURE.users.ada.userId;
const USER_LIB: SimLibraryRef = `users/${ADA}`;

export function createZoteroHarness(opts: { userItems?: number; maxWaitMs?: number; dbName?: string } = {}): ZoteroHarness {
  const sim = new ZoteroSimulator();
  seedFixture(sim, { userItems: opts.userItems ?? 12 });
  const dbName = opts.dbName ?? freshDbName();
  const make = (o: { maxWaitMs?: number; fetch?: typeof fetch } = {}): ReferenceSourcePort =>
    createZoteroSource({ baseUrl: sim.origin, fetch: o.fetch ?? sim.fetch, databaseName: dbName, ...(o.maxWaitMs ?? opts.maxWaitMs ? { maxWaitMs: o.maxWaitMs ?? opts.maxWaitMs } : {}) });
  const source = make();
  const libraries = {
    user: `user:${ADA}`,
    engine: `group:${SIM_FIXTURE.groups.engine.id}`,
    babbage: `group:${SIM_FIXTURE.groups.babbage.id}`,
    forbidden: `group:${SIM_FIXTURE.groups.lab.id}`,
    missing: 'group:999999',
  };
  return {
    sim,
    dbName,
    source,
    make,
    async connected(key = SIM_FIXTURE.keys.good, o = { remember: false }) {
      await source.connect(key, o);
      return source;
    },
    keys: {
      good: SIM_FIXTURE.keys.good,
      wrong: SIM_FIXTURE.keys.wrong,
      noGroupAccess: SIM_FIXTURE.keys.noGroups,
      someGroups: SIM_FIXTURE.keys.someGroups,
      noLibraryAccess: SIM_FIXTURE.keys.groupsOnly,
    },
    libraries,
    refs: {
      library: (format = 'bibtex') => ({ libraryId: libraries.user, collectionId: null, format }),
      collection: (format = 'bibtex') => ({ libraryId: libraries.user, collectionId: SIM_FIXTURE.collections.thesis, format }),
      nested: () => ({ libraryId: libraries.user, collectionId: SIM_FIXTURE.collections.chapter2, format: 'bibtex' }),
      forbidden: () => ({ libraryId: libraries.forbidden, collectionId: null, format: 'bibtex' }),
      missingGroup: () => ({ libraryId: libraries.missing, collectionId: null, format: 'bibtex' }),
    },
    script: {
      libraryWithItems(n) {
        // The fixture's own items are removed so the library has exactly n.
        const keys = itemKeysOf(sim);
        for (const k of keys) sim.deleteItem(USER_LIB, k);
        sim.generateItems(USER_LIB, n);
      },
      changeLibrary: () => void sim.addItem(USER_LIB, { title: 'Added on another device', creators: [{ lastName: 'Somerville' }], date: '1834', citationKey: `added${sim.version(USER_LIB)}` }),
      deleteCollection: () => sim.deleteCollection(USER_LIB, SIM_FIXTURE.collections.thesis),
      changeDuringExport: (pages) => sim.changeAfterPages(USER_LIB, pages),
      revokeGoodKey: () => sim.revokeKey(SIM_FIXTURE.keys.good),
      wait: (status, retryAfterSeconds, times = 1) => sim.waitNext({ status, retryAfterSeconds, times }),
      backoff: (seconds) => sim.setBackoff(seconds),
      fail: (status, times = 1, body) => sim.failNext({ status, times, ...(body !== undefined ? { body } : {}) }),
      drop: (times = 1) => sim.dropNext(times),
      down: (on) => sim.setDown(on),
      slow: (ms) => sim.setDelay(ms),
    },
    requests: () => sim.requests,
    version: () => String(sim.version(USER_LIB)),
  };
}

/** The item keys of the user's library, read through the simulator's own export of item keys. */
function itemKeysOf(sim: ZoteroSimulator): string[] {
  return sim.itemKeys(USER_LIB);
}

// Captured before any test fakes timers. Reading a Response body takes a real task, not a
// microtask, so fake time must be advanced in steps with real tasks run between them, or a timer
// the adapter sets after reading a body would be skipped over.
const realSetTimeout = globalThis.setTimeout;

/** Lets real tasks (Response bodies, IndexedDB) run. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 3; i++) await new Promise((r) => realSetTimeout(r, 0));
}

/** Advances fake time by `ms` in steps, letting real tasks run between steps. */
export async function advance(ms: number, step = 250): Promise<void> {
  await settle();
  for (let left = ms; left > 0; left -= step) {
    await vi.advanceTimersByTimeAsync(Math.min(step, left));
    await settle();
  }
}

/** Wraps a fetch to count how many requests are in flight at once. */
export function countingFetch(inner: typeof fetch): { fetch: typeof fetch; max: () => number; urls: string[] } {
  let now = 0;
  let max = 0;
  const urls: string[] = [];
  const wrapped: typeof fetch = async (input, init) => {
    urls.push(String(input instanceof Request ? input.url : input));
    now++;
    max = Math.max(max, now);
    try {
      return await inner(input, init);
    } finally {
      now--;
    }
  };
  return { fetch: wrapped, max: () => max, urls };
}

/** Wraps a fetch to hold every request until `open()`; `reached` resolves when the first one is made. */
export function heldFetch(inner: typeof fetch): { fetch: typeof fetch; reached: Promise<void>; open(): void; count(): number } {
  let calls = 0;
  let reach = (): void => {};
  let open = (): void => {};
  const reached = new Promise<void>((resolve) => (reach = resolve));
  const opened = new Promise<void>((resolve) => (open = resolve));
  const wrapped: typeof fetch = async (input, init) => {
    calls++;
    reach();
    await opened;
    return inner(input, init);
  };
  return { fetch: wrapped, reached, open, count: () => calls };
}

/**
 * Resolves once every source made so far on this device has been told of the next forget(): a channel
 * hears a message after the channels made before it. Call it before the forget().
 */
export function forgetTold(dbName: string): Promise<void> {
  const probe = new BroadcastChannel(`${dbName}:forget`);
  return new Promise((resolve) => {
    probe.onmessage = () => {
      probe.close();
      resolve(settle());
    };
  });
}

/**
 * Holds the next IndexedDB handler set as `name` (one event of one operation) until `release()`: a tab too busy, or
 * frozen, to handle it, while the database has long done the work. `reached` resolves when the event is there.
 */
export function holdNextEvent(proto: IDBTransaction | IDBRequest, name: 'oncomplete' | 'onsuccess'): { reached: Promise<void>; release(): void } {
  const own = Object.getOwnPropertyDescriptor(proto, name);
  const set = own?.set;
  if (!own || !set) throw new Error(`${name} is not a settable property here`);
  let reach = (): void => {};
  let run = (): void => {
    throw new Error(`${name} was not reached`);
  };
  const reached = new Promise<void>((resolve) => (reach = resolve));
  Object.defineProperty(proto, name, {
    ...own,
    set(this: EventTarget, handler: (event: Event) => void) {
      Object.defineProperty(proto, name, own);
      set.call(this, (event: Event) => {
        run = () => handler.call(this, event);
        reach();
      });
    },
  });
  return { reached, release: () => run() };
}
