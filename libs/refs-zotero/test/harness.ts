import { vi } from 'vitest';
import type { ReferenceSourcePort, ReferenceSourceRef } from '@core/application';
import { createZoteroSource } from '../src/index';
import { SIM_FIXTURE, ZoteroSimulator, seedFixture, type SimLibraryRef, type SimRequestRecord } from '../testing/simulator';
import { freshDbName } from './databases';

export interface ZoteroHarness {
  sim: ZoteroSimulator;
  dbName: string;
  source: ReferenceSourcePort;
  make(opts?: { maxWaitMs?: number; fetch?: typeof fetch }): ReferenceSourcePort;
  connected(key?: string, opts?: { remember: boolean }): Promise<ReferenceSourcePort>;
  keys: {
    good: string;
    wrong: string;
    noGroupAccess: string;
    someGroups: string;
    noLibraryAccess: string;
  };
  libraries: { user: string; engine: string; babbage: string; forbidden: string; missing: string };
  refs: {
    library(format?: 'bibtex' | 'biblatex'): ReferenceSourceRef;
    collection(format?: 'bibtex' | 'biblatex'): ReferenceSourceRef;
    nested(): ReferenceSourceRef;
    forbidden(): ReferenceSourceRef;
    missingGroup(): ReferenceSourceRef;
  };
  script: {
    libraryWithItems(n: number): void;
    changeLibrary(): void;
    deleteCollection(): void;
    changeDuringExport(pages: number): void;
    revokeGoodKey(): void;
    wait(status: 429 | 503, retryAfterSeconds: number | null, times?: number): void;
    backoff(seconds: number | null): void;
    fail(status: number, times?: number, body?: string): void;
    drop(times?: number): void;
    down(on: boolean): void;
    slow(ms: number): void;
  };
  requests(): readonly SimRequestRecord[];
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

function itemKeysOf(sim: ZoteroSimulator): string[] {
  return sim.itemKeys(USER_LIB);
}

const realSetTimeout = globalThis.setTimeout;

export async function settle(): Promise<void> {
  for (let i = 0; i < 3; i++) await new Promise((r) => realSetTimeout(r, 0));
}

export async function advance(ms: number, step = 250): Promise<void> {
  await settle();
  for (let left = ms; left > 0; left -= step) {
    await vi.advanceTimersByTimeAsync(Math.min(step, left));
    await settle();
  }
}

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

export function forgetTold(dbName: string): Promise<void> {
  const probe = new BroadcastChannel(`${dbName}:forget`);
  return new Promise((resolve) => {
    probe.onmessage = () => {
      probe.close();
      resolve(settle());
    };
  });
}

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
