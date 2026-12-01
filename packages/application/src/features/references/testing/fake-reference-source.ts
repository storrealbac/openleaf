import {
  ReferenceAuthError,
  ReferenceBusyError,
  ReferenceKeyRemovedError,
  ReferenceNetworkError,
  ReferenceNotFoundError,
  type BibFormat,
  type ReferenceAccount,
  type ReferenceCollection,
  type ReferenceExport,
  type ReferenceLibrary,
  type ReferenceSourcePort,
  type ReferenceSourceRef,
} from '../reference-source-port';

/*
 * ReferenceSourcePort in memory (M4c): a FakeReferenceService stands for
 * Zotero (keys, libraries, collections, items, versions, and a script that
 * makes it misbehave), a FakeReferenceDevice for what one browser remembers,
 * and FakeReferenceSource is the port on both. It passes
 * referenceSourceContract like the real adapter (libs/refs-zotero).
 *
 * Every call that would reach the service counts as one request
 * (`service.requests`); an export of n items is ceil(n / 100) requests, one
 * per page of 100, in order. Without `slow`, a request answers after a
 * microtask (so fake timers need no advancing); with it, after that many
 * milliseconds of setTimeout. No message names a key.
 */

/** The fixture's keys: 24 letters and digits, like Zotero's. */
export const FAKE_REFERENCE_KEYS = {
  good: 'FakeGoodKey0000000000001',
  wrong: 'FakeWrongKey000000000001',
  noGroups: 'FakeNoGroupsKey000000001',
  someGroups: 'FakeSomeGroupsKey0000001',
  groupsOnly: 'FakeGroupsOnlyKey0000001',
  /** Another person's key, with a library of their own and no group. */
  other: 'FakeOtherPersonKey000001',
} as const;

export const FAKE_REFERENCE_LIBRARIES = {
  user: 'user:1001',
  engine: 'group:12',
  babbage: 'group:13',
  /** A group the fixture's user is not in. */
  forbidden: 'group:14',
  missing: 'group:999999',
  /** The library of FAKE_REFERENCE_KEYS.other. */
  other: 'user:2002',
} as const;

export const FAKE_REFERENCE_COLLECTIONS = { thesis: 'THESIS23', chapter2: 'CHAPTER2', reading: 'READING7', plans: 'PLANS234' } as const;

export interface FakeReferenceItem {
  /** A stored citation key; without one the export makes up `name_word_year`. */
  citationKey?: string;
  type?: string;
  title: string;
  /** "Last, First" each. */
  authors: readonly string[];
  year: string;
  collections?: readonly string[];
}

interface KeyRecord { userId: string; name: string; libraryAccess: boolean; groups: 'all' | readonly string[] }
interface Library { id: string; kind: 'user' | 'group'; name: string; members: readonly string[]; version: number; items: FakeReferenceItem[]; collections: Map<string, { name: string; parentId: string | null }> }

export interface FakeRequest { op: 'keys' | 'libraries' | 'collections' | 'export'; key: string; ifNewerThan?: string }

const PAGE = 100;

export class FakeReferenceService {
  /** Every request received, in order (the key it carried included: a request does carry it). */
  readonly log: FakeRequest[] = [];
  private readonly keys = new Map<string, KeyRecord>();
  private readonly libs = new Map<string, Library>();
  private isDown = false;
  private delayMs = 0;
  private busyNext: number[] = [];
  private failures: Error[] = [];

  constructor(options: { userItems?: number } = {}) {
    const K = FAKE_REFERENCE_KEYS;
    const L = FAKE_REFERENCE_LIBRARIES;
    const C = FAKE_REFERENCE_COLLECTIONS;
    this.keys.set(K.good, { userId: '1001', name: 'Ada Lovelace', libraryAccess: true, groups: 'all' });
    this.keys.set(K.noGroups, { userId: '1001', name: 'Ada Lovelace', libraryAccess: true, groups: [] });
    this.keys.set(K.someGroups, { userId: '1001', name: 'Ada Lovelace', libraryAccess: true, groups: [L.engine] });
    this.keys.set(K.groupsOnly, { userId: '1001', name: 'Ada Lovelace', libraryAccess: false, groups: 'all' });
    this.keys.set(K.other, { userId: '2002', name: 'Charles Babbage', libraryAccess: true, groups: [] });
    const lib = (id: string, kind: 'user' | 'group', name: string, members: readonly string[]): Library => {
      const l: Library = { id, kind, name, members, version: 1, items: [], collections: new Map() };
      this.libs.set(id, l);
      return l;
    };
    const ada = lib(L.user, 'user', 'Ada Lovelace', ['1001']);
    ada.collections.set(C.thesis, { name: 'Thesis', parentId: null });
    ada.collections.set(C.chapter2, { name: 'Chapter 2', parentId: C.thesis });
    ada.collections.set(C.reading, { name: 'Reading list', parentId: null });
    ada.items = generated(options.userItems ?? 12).map((item, i) => ({
      ...item,
      collections: i < 4 ? [C.thesis] : i < 6 ? [C.chapter2] : i < 8 ? [C.reading] : [],
    }));
    const engine = lib(L.engine, 'group', 'Analytical Engine group', ['1001']);
    engine.collections.set(C.plans, { name: 'Plans', parentId: null });
    engine.items = generated(5, 'engine').map((item, i) => ({ ...item, collections: i < 2 ? [C.plans] : [] }));
    lib(L.babbage, 'group', 'Babbage papers', ['1001']).items = generated(3, 'babbage');
    lib(L.forbidden, 'group', 'Closed lab', ['3003']).items = generated(2, 'lab');
    lib(L.other, 'user', 'Charles Babbage', ['2002']).items = generated(4, 'charles');
  }

  get requests(): number {
    return this.log.length;
  }

  // --- the script ---

  /** Replaces the items of a library (default the fixture user's): their versions go up. */
  setItems(items: readonly FakeReferenceItem[], libraryId: string = FAKE_REFERENCE_LIBRARIES.user): void {
    const l = this.library(libraryId);
    l.items = items.map((i) => ({ ...i }));
    l.version++;
  }

  libraryWithItems(n: number, libraryId: string = FAKE_REFERENCE_LIBRARIES.user): void {
    this.setItems(generated(n), libraryId);
  }

  addItem(item: FakeReferenceItem, libraryId: string = FAKE_REFERENCE_LIBRARIES.user): void {
    const l = this.library(libraryId);
    l.items.push({ ...item });
    l.version++;
  }

  /** Adds one item to a library: something changed. */
  changeLibrary(libraryId: string = FAKE_REFERENCE_LIBRARIES.user): void {
    const l = this.library(libraryId);
    this.addItem({ citationKey: `added${l.version}`, title: 'Added on another device', authors: ['Somerville, Mary'], year: '1834', collections: [...l.collections.keys()].slice(0, 1) }, libraryId);
  }

  deleteCollection(id: string = FAKE_REFERENCE_COLLECTIONS.thesis, libraryId: string = FAKE_REFERENCE_LIBRARIES.user): void {
    const l = this.library(libraryId);
    l.collections.delete(id);
    for (const [cid, c] of [...l.collections]) if (c.parentId === id) l.collections.delete(cid);
    l.version++;
  }

  deleteLibrary(libraryId: string): void {
    this.libs.delete(libraryId);
  }

  revokeKey(key: string): void {
    this.keys.delete(key);
  }

  /** The next `times` requests answer "wait retryAfterMs". */
  busy(retryAfterMs = 61_000, times = 1): void {
    for (let i = 0; i < times; i++) this.busyNext.push(retryAfterMs);
  }

  /** The next requests reject with these errors, in order (after they count as requests). */
  failNext(...errors: Error[]): void {
    this.failures.push(...errors);
  }

  down(on: boolean): void {
    this.isDown = on;
  }

  slow(ms: number): void {
    this.delayMs = ms;
  }

  version(libraryId: string = FAKE_REFERENCE_LIBRARIES.user): string {
    return String(this.library(libraryId).version);
  }

  // --- what the source calls ---

  /** One request: counted, delayed, maybe failed. Resolves to the time the service asked to wait, or 0. */
  async request(req: FakeRequest, signal: AbortSignal | null): Promise<number> {
    if (this.isDown) throw new ReferenceNetworkError(`${req.op}: the reference service cannot be reached`);
    this.log.push(req);
    await sleep(this.delayMs, signal);
    if (this.isDown) throw new ReferenceNetworkError(`${req.op}: the connection to the reference service was lost`);
    const failure = this.failures.shift();
    if (failure) throw failure;
    return this.busyNext.shift() ?? 0;
  }

  account(key: string): ReferenceAccount {
    const k = this.keys.get(key);
    if (!k) throw new ReferenceAuthError('the reference service refused the key');
    const member = [...this.libs.values()].filter((l) => l.kind === 'group' && l.members.includes(k.userId));
    const readable = member.filter((l) => k.groups === 'all' || k.groups.includes(l.id));
    const groupAccess = k.groups === 'all' ? 'all' : readable.length > 0 ? 'some' : 'none';
    return { userId: k.userId, name: k.name, libraryAccess: k.libraryAccess, groupAccess };
  }

  librariesOf(key: string): ReferenceLibrary[] {
    const k = this.keys.get(key);
    if (!k) throw new ReferenceAuthError('libraries: the reference service refused the key');
    const own = k.libraryAccess ? [this.libs.get(`user:${k.userId}`)].filter((l): l is Library => l !== undefined) : [];
    const groups = [...this.libs.values()]
      .filter((l) => l.kind === 'group' && l.members.includes(k.userId) && (k.groups === 'all' || k.groups.includes(l.id)))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    return [...own, ...groups].map((l) => ({ id: l.id, kind: l.kind, name: l.kind === 'user' ? k.name : l.name }));
  }

  collectionsOf(key: string, libraryId: string): ReferenceCollection[] {
    const l = this.readable(key, libraryId, 'collections');
    return [...l.collections].map(([id, c]) => ({ id, name: c.name, parentId: c.parentId })).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  /** The items of a source, after checking the key may read them. */
  itemsOf(key: string, source: ReferenceSourceRef): { items: FakeReferenceItem[]; version: string } {
    const l = this.readable(key, source.libraryId, 'export');
    if (source.collectionId !== null && !l.collections.has(source.collectionId)) throw new ReferenceNotFoundError('export: the collection no longer exists');
    const items = source.collectionId === null ? l.items : l.items.filter((i) => i.collections?.includes(source.collectionId ?? ''));
    return { items, version: String(l.version) };
  }

  private readable(key: string, libraryId: string, op: string): Library {
    const k = this.keys.get(key);
    if (!k) throw new ReferenceAuthError(`${op}: the reference service refused the key`);
    const l = this.libs.get(libraryId);
    if (!l) throw new ReferenceNotFoundError(`${op}: the library no longer exists`);
    const ok = l.kind === 'user' ? k.libraryAccess && l.members.includes(k.userId) : l.members.includes(k.userId) && (k.groups === 'all' || k.groups.includes(l.id));
    if (!ok) throw new ReferenceAuthError(`${op}: the key cannot read this library`);
    return l;
  }

  private library(id: string): Library {
    const l = this.libs.get(id);
    if (!l) throw new Error(`no library ${id}`);
    return l;
  }
}

/** What one browser keeps: a remembered key, or none. */
export class FakeReferenceDevice {
  remembered: string | null = null;
  /** While on, the device does not let a remembered key go: forget() rejects. */
  refuses = false;
}

export interface FakeReferenceSourceOptions {
  service?: FakeReferenceService;
  device?: FakeReferenceDevice;
  /** The longest wait the source sits out; default 60,000 ms. */
  maxWaitMs?: number;
}

export class FakeReferenceSource implements ReferenceSourcePort {
  readonly provider = 'zotero' as const;
  readonly service: FakeReferenceService;
  readonly device: FakeReferenceDevice;
  private readonly maxWaitMs: number;
  private session: { key: string; account: ReferenceAccount; controller: AbortController } | null = null;
  private readonly listeners = new Set<(a: ReferenceAccount | null) => void>();
  private generation = 0;

  constructor(options: FakeReferenceSourceOptions = {}) {
    this.service = options.service ?? new FakeReferenceService();
    this.device = options.device ?? new FakeReferenceDevice();
    this.maxWaitMs = options.maxWaitMs ?? 60_000;
  }

  remembered(): Promise<boolean> {
    return Promise.resolve(this.device.remembered !== null);
  }

  account(): ReferenceAccount | null {
    return this.session ? { ...this.session.account } : null;
  }

  onAccount(listener: (a: ReferenceAccount | null) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async connect(rawKey: string, opts: { remember: boolean }): Promise<ReferenceAccount> {
    const key = rawKey.trim();
    if (!/^[A-Za-z0-9]{16,64}$/.test(key)) throw new ReferenceAuthError('connect: that is not an API key');
    const generation = ++this.generation;
    const controller = new AbortController();
    await this.call({ op: 'keys', key }, controller.signal);
    const account = this.service.account(key);
    if (generation !== this.generation) throw new ReferenceKeyRemovedError('connect: the key was removed while it was being checked');
    this.device.remembered = opts.remember ? key : null;
    this.install({ key, account, controller });
    return { ...account };
  }

  async restore(): Promise<ReferenceAccount | null> {
    if (this.session) return { ...this.session.account };
    const key = this.device.remembered;
    if (key === null) return null;
    const generation = ++this.generation;
    const controller = new AbortController();
    await this.call({ op: 'keys', key }, controller.signal);
    let account: ReferenceAccount;
    try {
      account = this.service.account(key);
    } catch (error) {
      if (error instanceof ReferenceAuthError) {
        if (this.device.remembered === key) this.device.remembered = null;
        return null;
      }
      throw error;
    }
    if (generation !== this.generation) return null;
    this.install({ key, account, controller });
    return { ...account };
  }

  async forget(): Promise<void> {
    this.generation++;
    if (this.session) {
      this.session.controller.abort(new ReferenceKeyRemovedError('the key was removed'));
      this.session = null;
      this.emit();
    }
    if (this.device.refuses) throw new Error('the device did not remove the key');
    this.device.remembered = null;
  }

  async libraries(): Promise<ReferenceLibrary[]> {
    const s = this.require('libraries');
    await this.call({ op: 'libraries', key: s.key }, s.controller.signal);
    return this.service.librariesOf(s.key);
  }

  async collections(libraryId: string): Promise<ReferenceCollection[]> {
    const s = this.require('collections');
    await this.call({ op: 'collections', key: s.key }, s.controller.signal);
    return this.service.collectionsOf(s.key, libraryId);
  }

  async export(source: ReferenceSourceRef, opts: { ifNewerThan?: string; signal?: AbortSignal; onProgress?(done: number, total: number | null): void } = {}): Promise<ReferenceExport | null> {
    if (opts.signal?.aborted) throw opts.signal.reason;
    const s = this.require('export');
    const signal = opts.signal ? AbortSignal.any([opts.signal, s.controller.signal]) : s.controller.signal;
    opts.onProgress?.(0, null);
    // The first page carries the "did anything change" question.
    await this.call({ op: 'export', key: s.key, ...(opts.ifNewerThan !== undefined ? { ifNewerThan: opts.ifNewerThan } : {}) }, signal);
    const first = this.service.itemsOf(s.key, source);
    if (opts.ifNewerThan !== undefined && opts.ifNewerThan === first.version) return null;
    const total = first.items.length;
    let done = Math.min(PAGE, total);
    opts.onProgress?.(done, total);
    for (let start = PAGE; start < total; start += PAGE) {
      await this.call({ op: 'export', key: s.key }, signal);
      const page = this.service.itemsOf(s.key, source);
      if (page.version !== first.version) throw new ReferenceBusyError('export: the library changed while it was read', 30_000);
      done = Math.min(start + PAGE, total);
      opts.onProgress?.(done, total);
    }
    if (total === 0) opts.onProgress?.(0, 0);
    return { text: bibText(first.items, source.format), entries: total, version: first.version };
  }

  /** One request: an abort rejects with its reason; a wait the service asks for is sat out up to maxWaitMs. */
  private async call(req: FakeRequest, signal: AbortSignal): Promise<void> {
    for (let waited = 0; ; ) {
      if (signal.aborted) throw signal.reason;
      const retryAfterMs = await this.service.request(req, signal);
      if (retryAfterMs === 0) return;
      if (waited + retryAfterMs > this.maxWaitMs) throw new ReferenceBusyError(`${req.op}: the reference service asked to wait`, retryAfterMs);
      waited += retryAfterMs;
      await sleep(retryAfterMs, signal);
    }
  }

  private require(op: string): { key: string; account: ReferenceAccount; controller: AbortController } {
    if (!this.session) throw new ReferenceAuthError(`${op}: not connected`);
    return this.session;
  }

  private install(next: { key: string; account: ReferenceAccount; controller: AbortController }): void {
    this.session?.controller.abort(new ReferenceKeyRemovedError('another key replaced this one'));
    this.session = next;
    this.emit();
  }

  private emit(): void {
    const a = this.account();
    for (const l of [...this.listeners]) l(a);
  }
}

function sleep(ms: number, signal: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = (): void => {
      if (timer !== null) clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = ms > 0 ? setTimeout(done, ms) : null;
    function done(): void {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    if (timer === null) queueMicrotask(done);
  });
}

const FIRST = ['Ada', 'Charles', 'Mary', 'Luigi', 'George', 'Augustus', 'Grace', 'Alan'];
const LAST = ['Lovelace', 'Babbage', 'Somerville', 'Menabrea', 'Boole', 'De Morgan', 'Hopper', 'Turing', 'Müller', 'Núñez'];
const WORDS = ['engines', 'numbers', 'cards', 'patterns', 'tables', 'machines', 'algebra', 'mills', 'stores', 'looms'];

/** `n` items: every third one with a stored key, the others generated by the export. */
function generated(n: number, prefix = ''): FakeReferenceItem[] {
  const out: FakeReferenceItem[] = [];
  for (let i = 0; i < n; i++) {
    const last = LAST[i % LAST.length] ?? 'Doe';
    const first = FIRST[i % FIRST.length] ?? 'Jane';
    const word = WORDS[(i * 7) % WORDS.length] ?? 'notes';
    const year = String(1800 + (i % 150));
    out.push({
      ...(i % 3 === 0 ? { citationKey: `${prefix}${last.replace(/[^A-Za-z]/g, '')}${year}n${i}` } : {}),
      type: i % 2 === 0 ? 'article' : 'book',
      title: `On ${word}, part ${i + 1}`,
      authors: [`${last}, ${first}`],
      year,
    });
  }
  return out;
}

/** BibTeX.js's made-up key: last name, first title word that is not a stop word, year, all lower case. */
function madeUpKey(item: FakeReferenceItem): string {
  const clean = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9_-]/g, '');
  const last = (item.authors[0] ?? '').split(',')[0]?.trim().replace(/ /g, '_') ?? '';
  const word = item.title.split(/\s+/).find((w) => !['a', 'an', 'the', 'on', 'of'].includes(w.toLowerCase())) ?? '';
  return `${clean(last) || 'noauthor'}_${clean(word) || 'notitle'}_${item.year || 'nodate'}`;
}

const escapeTeX = (v: string): string => v.replace(/[\\{}$%&#_^~]/g, (c) => (c === '\\' ? '\\textbackslash{}' : c === '^' ? '\\textasciicircum{}' : c === '~' ? '\\textasciitilde{}' : `\\${c}`));

/** The items as one `.bib` text, in the format asked for; made-up keys unique within it as the export makes them. */
export function bibText(items: readonly FakeReferenceItem[], format: BibFormat): string {
  const used = new Set<string>();
  let out = '';
  for (const item of items) {
    const base = item.citationKey ?? madeUpKey(item);
    let key = base;
    for (let n = 1; used.has(key); n++) key = `${base}-${n}`;
    used.add(key);
    const fields: [string, string][] = [['title', item.title]];
    if (item.authors.length > 0) fields.push(['author', item.authors.join(' and ')]);
    if (item.year) fields.push([format === 'bibtex' ? 'year' : 'date', item.year]);
    out += `\n@${item.type ?? 'article'}{${key},\n${fields.map(([k, v]) => `\t${k} = {${escapeTeX(v)}},\n`).join('')}}\n`;
  }
  return out;
}
