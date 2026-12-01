import {
  ReferenceAuthError,
  ReferenceBusyError,
  ReferenceKeyRemovedError,
  ReferenceNetworkError,
  ReferenceNotFoundError,
  type ReferenceAccount,
  type ReferenceCollection,
  type ReferenceExport,
  type ReferenceLibrary,
  type ReferenceSourcePort,
  type ReferenceSourceRef,
} from '@core/application';
import { abortError, bodyJson, bodyText, isRecord, nextLink, waitUntil, zoteroGet, ZoteroClient, type FetchLike, type Operation } from './http';
import { createKeyStore, KEY_DB, type KeyStore } from './key-store';

/*
 * ReferenceSourcePort on the Zotero Web API v3, called from the browser with a key the user pasted.
 * Plan: docs/superpowers/plans/2026-11-30-m4c-zotero.md. Facts: docs/superpowers/research/
 * 2026-11-30-reference-managers.md (Z1 to Z6). The calls, each checked on 2026-11-30 against:
 *
 * - GET /keys/current: the key's user and access. Not in the basics page (which documents
 *   /keys/<key>, with the key in the URL); the dataserver routes `/keys/:objectName` to
 *   KeysController, which reads `current` as the request's own key
 *   (https://github.com/zotero/dataserver/blob/master/controllers/KeysController.php), and
 *   model/Key.inc.php `toJSON` gives key, userID, username, displayName, access.user.library and
 *   access.groups.<id|all>.library. tests/remote/tests/3/keys.test.js uses it.
 * - GET /users/<userID>/groups?limit=100: "The set of groups the current API key has access to"
 *   (https://www.zotero.org/support/dev/web_api/v3/basics, "User and Group Library URLs").
 *   Groups JSON: model/Group.inc.php toResponseJSON, `data.name`.
 * - GET <prefix>/collections?limit=100: every collection of a library, with `data.parentCollection`
 *   (false at the top) per model/Collection.inc.php. Same page.
 * - GET <prefix>/items?format=<bibtex|biblatex>&limit=100&sort=dateAdded&direction=asc
 *   &itemType=-attachment || note, and <prefix>/collections/<key>/items?... for one collection:
 *   "limit ... Required for export formats", max 100 (model/API.inc.php getLimitMax), the export
 *   formats `bibtex` and `biblatex` (basics page, "Export Formats"). `itemType=-a || b` is NOT IN
 *   (model/API.inc.php getSearchParamValues, model/Items.inc.php), so Total-Results counts exactly
 *   the items the translator exports (it skips notes and attachments, translators/BibTeX.js).
 *   Sorting by date added, oldest first, keeps pages stable while items are edited.
 * - Paging: `Total-Results` and `Link` rel="next" (basics page, "Sorting and Pagination"); Link
 *   URLs are absolute on the API base (model/API.inc.php buildLinks). Only a next link on the base
 *   URL's origin is followed.
 * - "Did anything change": the first export page carries `If-Modified-Since-Version: <v>`; "If the
 *   library has not been modified since the specified version, the API will return 304 Not
 *   Modified" (basics page, "Caching"); the check is library-wide even for one collection
 *   (ApiController::checkLibraryIfModifiedSinceVersion). On a change that one request is page 1.
 * - Consistency: every page must carry the first page's `Last-Modified-Version`; if it differs the
 *   export starts again, as https://www.zotero.org/support/dev/web_api/v3/syncing says for a sync
 *   ("restart the process"; "wait longer between each restart").
 */

export interface ZoteroSourceOptions {
  /** Default https://api.zotero.org. The key is sent to this origin only. */
  baseUrl?: string;
  fetch?: typeof fetch;
  /** This package's own IndexedDB database for a remembered key. Default 'zotero-key'. */
  databaseName?: string;
  /** The longest the adapter sits out Zotero's waits in one call, in total. Default 60,000. */
  maxWaitMs?: number;
}

export const ZOTERO_API = 'https://api.zotero.org';
export const DEFAULT_MAX_WAIT_MS = 60_000;
export const PAGE_SIZE = 100;
/** An export starts at most this many times when the library keeps changing under it. */
export const MAX_EXPORT_ATTEMPTS = 3;
/** What ReferenceBusyError says to wait when the library never stood still for a whole export. */
export const UNSETTLED_RETRY_MS = 30_000;
/** Names of libraries and collections come from other people's accounts: cut to this length. */
export const MAX_NAME_LENGTH = 200;
/** A guard against a Link header that never ends (100,000 entries). */
const MAX_PAGES = 1000;
/** Zotero keys are 24 random letters and digits (dataserver model/Keys.inc.php generate); allow some slack. */
const KEY_SHAPE = /^[A-Za-z0-9]{16,64}$/;
/** Object keys: 8 characters of 23456789ABCDEFGHIJKLMNPQRSTUVWXYZ (dataserver model/ID.inc.php). */
const OBJECT_KEY = /^[23456789ABCDEFGHIJKLMNPQRSTUVWXYZ]{8}$/;
const LIBRARY_ID = /^(user|group):([1-9]\d{0,15})$/;
const EXPORT_FILTER = '-attachment || note';

interface Session {
  key: string;
  account: ReferenceAccount;
  controller: AbortController;
}

export function createZoteroSource(opts: ZoteroSourceOptions = {}): ReferenceSourcePort {
  return new ZoteroSource(opts);
}

class ZoteroSource implements ReferenceSourcePort {
  readonly provider = 'zotero' as const;
  private readonly client: ZoteroClient;
  private readonly store: KeyStore;
  private readonly maxWaitMs: number;
  private readonly channel: BroadcastChannel | null;
  private session: Session | null = null;
  /** Controllers of connect() and restore() calls still running: a forget, here or in another tab, aborts them too. */
  private readonly pending = new Set<AbortController>();
  /** Raised by every connect, restore and forget (another tab's too): a call that sees it changed does not install its result. */
  private generation = 0;
  private readonly listeners = new Set<(a: ReferenceAccount | null) => void>();

  constructor(opts: ZoteroSourceOptions) {
    const fetchImpl: FetchLike = opts.fetch ? (input, init) => (opts.fetch as typeof fetch)(input, init) : (input, init) => globalThis.fetch(input, init);
    this.client = new ZoteroClient(opts.baseUrl ?? ZOTERO_API, fetchImpl);
    const dbName = opts.databaseName ?? KEY_DB.name;
    this.store = createKeyStore(dbName);
    this.maxWaitMs = opts.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
    // Another tab of this device forgot the key: forget it here too, with what is in flight. The message carries no key.
    // The record is not deleted again: a frozen tab hears this late, and would delete a key remembered since.
    this.channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(`${dbName}:forget`);
    if (this.channel) this.channel.onmessage = () => this.dropKey();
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
    if (!KEY_SHAPE.test(key)) throw new ReferenceAuthError('connect: that is not a Zotero API key (24 letters and digits)');
    const generation = ++this.generation;
    const controller = new AbortController();
    this.pending.add(controller);
    try {
      const account = await this.checkKey('connect', key, controller);
      if (generation !== this.generation) throw new ReferenceKeyRemovedError('connect: the key was removed while it was being checked');
      let saved: string | null = null;
      if (opts.remember) saved = await this.store.save(key);
      else await this.store.clear();
      if (generation !== this.generation) {
        // A forget (here or in another tab) while the key was being written: make sure it is not left behind. Only this
        // save's record: the same key may have been remembered again since, by a connect made after the forget.
        if (saved !== null) await this.store.clearSaved(saved);
        throw new ReferenceKeyRemovedError('connect: the key was removed while it was being saved');
      }
      this.install({ key, account, controller });
      return { ...account };
    } finally {
      this.pending.delete(controller);
    }
  }

  async restore(): Promise<ReferenceAccount | null> {
    if (this.session) return { ...this.session.account };
    const generation = ++this.generation;
    const key = await this.store.load();
    if (key === null || generation !== this.generation) return null;
    if (!KEY_SHAPE.test(key)) {
      await this.store.clearIf(key);
      return null;
    }
    const controller = new AbortController();
    this.pending.add(controller);
    try {
      let account: ReferenceAccount;
      try {
        account = await this.checkKey('restore', key, controller);
      } catch (error) {
        // A remembered key the service now refuses is forgotten; the page loads unconnected.
        if (error instanceof ReferenceAuthError) {
          if (generation === this.generation) await this.store.clearIf(key);
          return null;
        }
        throw error;
      }
      if (generation !== this.generation) return null;
      this.install({ key, account, controller });
      return { ...account };
    } finally {
      this.pending.delete(controller);
    }
  }

  async forget(): Promise<void> {
    this.dropKey();
    try {
      await this.store.clear();
    } finally {
      // Also when the device refuses: the person wanted the key gone, so no tab goes on with it.
      this.channel?.postMessage('forgotten');
    }
  }

  async remembered(): Promise<boolean> {
    return (await this.store.load()) !== null;
  }

  async libraries(): Promise<ReferenceLibrary[]> {
    const s = this.requireSession('libraries');
    const op = this.operation('libraries', s, null);
    const groups: ReferenceLibrary[] = [];
    for (const g of await this.listAll(op, `/users/${s.account.userId}/groups?limit=${PAGE_SIZE}`)) {
      const data = isRecord(g) && isRecord(g['data']) ? g['data'] : null;
      const id = isRecord(g) ? g['id'] : undefined;
      if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) continue;
      groups.push({ id: `group:${id}`, kind: 'group', name: name(data?.['name']) });
    }
    groups.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    const own: ReferenceLibrary[] = s.account.libraryAccess ? [{ id: `user:${s.account.userId}`, kind: 'user', name: s.account.name }] : [];
    return [...own, ...groups];
  }

  async collections(libraryId: string): Promise<ReferenceCollection[]> {
    const s = this.requireSession('collections');
    const prefix = libraryPath('collections', libraryId);
    const op = this.operation('collections', s, null);
    const list: ReferenceCollection[] = [];
    for (const c of await this.listAll(op, `${prefix}/collections?limit=${PAGE_SIZE}`)) {
      const data = isRecord(c) && isRecord(c['data']) ? c['data'] : null;
      const key = data?.['key'];
      if (typeof key !== 'string' || !OBJECT_KEY.test(key)) continue;
      const parent = data?.['parentCollection'];
      list.push({ id: key, name: name(data?.['name']), parentId: typeof parent === 'string' && OBJECT_KEY.test(parent) ? parent : null });
    }
    return list.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  async export(source: ReferenceSourceRef, opts: { ifNewerThan?: string; signal?: AbortSignal; onProgress?(done: number, total: number | null): void } = {}): Promise<ReferenceExport | null> {
    if (opts.signal?.aborted) throw opts.signal.reason;
    const s = this.requireSession('export');
    let path = libraryPath('export', source.libraryId);
    if (source.collectionId !== null) {
      if (!OBJECT_KEY.test(source.collectionId)) throw new ReferenceNotFoundError('export: that is not a Zotero collection');
      path += `/collections/${source.collectionId}`;
    }
    if (source.format !== 'bibtex' && source.format !== 'biblatex') throw new Error('export: the format must be bibtex or biblatex');
    const query = new URLSearchParams({ format: source.format, limit: String(PAGE_SIZE), sort: 'dateAdded', direction: 'asc', itemType: EXPORT_FILTER });
    const firstUrl = this.client.url(`${path}/items?${query.toString().replace(/\+/g, '%20')}`);
    // ifNewerThan comes from a document collaborators share: only a version number goes in a header.
    const since = opts.ifNewerThan !== undefined && /^\d{1,15}$/.test(opts.ifNewerThan) ? opts.ifNewerThan : undefined;
    const op = this.operation('export', s, opts.signal ?? null);
    for (let attempt = 0; attempt < MAX_EXPORT_ATTEMPTS; attempt++) {
      if (attempt > 0) await waitUntil(op, Date.now() + 1000 * attempt);
      const outcome = await this.exportOnce(op, firstUrl, attempt === 0 ? since : undefined, opts.onProgress);
      if (outcome === 'unchanged') return null;
      if (outcome !== 'changed') return outcome;
    }
    throw new ReferenceBusyError(`export: the library changed during each of ${MAX_EXPORT_ATTEMPTS} attempts to read it whole`, UNSETTLED_RETRY_MS);
  }

  // ---------------------------------------------------------------- internals

  /** One pass over every page: the whole export, 'unchanged' on a 304, or 'changed' if the version moved. */
  private async exportOnce(parent: Operation, firstUrl: string, since: string | undefined, onProgress?: (done: number, total: number | null) => void): Promise<ReferenceExport | 'unchanged' | 'changed'> {
    // The pages of this pass share an abort: one failure, or a changed version, stops the others.
    const pass = new AbortController();
    const op: Operation = { ...parent, signal: AbortSignal.any([parent.signal, pass.signal]) };
    const sync = (): void => {
      parent.waitedMs = Math.max(parent.waitedMs, op.waitedMs);
      parent.coveredUntil = Math.max(parent.coveredUntil, op.coveredUntil);
    };
    try {
      onProgress?.(0, null);
      const first = await zoteroGet(this.client, op, firstUrl, since !== undefined ? { ifModifiedSinceVersion: since } : {});
      if (first.status === 304) return 'unchanged';
      const version = libraryVersion(first);
      const total = count(first.headers.get('Total-Results'));
      const pages: string[] = [await bodyText(op, first)];
      // Progress counts entries: Total-Results says how many each page holds. Without it, pages of 100.
      let done = total === null ? PAGE_SIZE : Math.min(PAGE_SIZE, total);
      onProgress?.(done, total);
      const next = nextLink(first);
      if (next !== null) {
        if (!this.client.sameOrigin(next)) throw refusedLink();
        const urls = total !== null ? pageUrls(next, total) : null;
        if (urls && total !== null) {
          // Every page at once, the client keeping at most 4 in flight; joined in page order.
          let changed = false;
          // The first failure is the one reported: the others are mostly the abort it caused.
          let firstError: { error: unknown } | null = null;
          await Promise.allSettled(
            urls.map(async (url, i) => {
              try {
                const res = await zoteroGet(this.client, op, url);
                if (libraryVersion(res) !== version) {
                  changed = true;
                  pass.abort(new Error('the library changed'));
                  return;
                }
                pages[i + 1] = await bodyText(op, res);
                done += Math.min(PAGE_SIZE, total - PAGE_SIZE * (i + 1));
                onProgress?.(done, total);
              } catch (error) {
                firstError ??= { error };
                pass.abort(new Error('another page failed'));
              }
            }),
          );
          if (parent.signal.aborted) throw abortError(parent);
          if (changed) return 'changed';
          if (firstError !== null) throw (firstError as { error: unknown }).error;
        } else {
          // No Total-Results: follow rel="next" one page at a time.
          for (let url: string | null = next; url !== null; ) {
            if (pages.length >= MAX_PAGES) throw new Error('export: Zotero kept sending more pages');
            if (!this.client.sameOrigin(url)) throw refusedLink();
            const res = await zoteroGet(this.client, op, url);
            if (libraryVersion(res) !== version) return 'changed';
            pages.push(await bodyText(op, res));
            done += PAGE_SIZE;
            onProgress?.(done, null);
            url = nextLink(res);
          }
        }
      }
      const text = join(pages);
      const entries = total ?? countEntries(text);
      if (total !== null && done !== total) onProgress?.(total, total);
      return { text, entries, version };
    } finally {
      sync();
      pass.abort(new Error('the export pass is over'));
    }
  }

  /** Every object of a JSON list, following rel="next" (same origin only). */
  private async listAll(op: Operation, path: string): Promise<unknown[]> {
    const all: unknown[] = [];
    for (let url: string | null = this.client.url(path), pages = 0; url !== null; pages++) {
      if (pages >= MAX_PAGES) throw new Error(`${op.name}: Zotero kept sending more pages`);
      if (!this.client.sameOrigin(url)) throw refusedLink();
      const res = await zoteroGet(this.client, op, url);
      const body = await bodyJson(op, res);
      if (!Array.isArray(body)) throw new Error(`${op.name}: Zotero's answer was not a list`);
      all.push(...(body as unknown[]));
      url = nextLink(res);
    }
    return all;
  }

  private async checkKey(name: string, key: string, controller: AbortController): Promise<ReferenceAccount> {
    const op: Operation = { name, key, signal: controller.signal, userSignal: null, sessionSignal: controller.signal, maxWaitMs: this.maxWaitMs, waitedMs: 0, coveredUntil: 0 };
    const res = await zoteroGet(this.client, op, this.client.url('/keys/current'));
    return toAccount(name, await bodyJson(op, res));
  }

  private operation(name: string, s: Session, userSignal: AbortSignal | null): Operation {
    const signal = userSignal ? AbortSignal.any([userSignal, s.controller.signal]) : s.controller.signal;
    return { name, key: s.key, signal, userSignal, sessionSignal: s.controller.signal, maxWaitMs: this.maxWaitMs, waitedMs: 0, coveredUntil: 0 };
  }

  private requireSession(name: string): Session {
    if (!this.session) throw new ReferenceAuthError(`${name}: not connected to Zotero`);
    return this.session;
  }

  private install(next: Session): void {
    this.session?.controller.abort();
    this.session = next;
    this.emit();
  }

  /** What a forget does in every tab: the key in use goes, and no connect or restore still running brings one back. */
  private dropKey(): void {
    this.generation++;
    for (const c of this.pending) c.abort();
    this.pending.clear();
    if (!this.session) return;
    this.session.controller.abort();
    this.session = null;
    this.emit();
  }

  private emit(): void {
    const a = this.account();
    for (const l of [...this.listeners]) l(a);
  }
}

/** `user:<id>` or `group:<id>` to the API path; anything else (it may come from a shared document) is not found. */
function libraryPath(name: string, libraryId: string): string {
  const m = LIBRARY_ID.exec(libraryId);
  if (!m) throw new ReferenceNotFoundError(`${name}: that is not a Zotero library`);
  return `/${m[1] === 'user' ? 'users' : 'groups'}/${m[2]}`;
}

function toAccount(name: string, body: unknown): ReferenceAccount {
  if (!isRecord(body)) throw new Error(`${name}: Zotero's key answer was not an object`);
  const userId = body['userID'];
  if (typeof userId !== 'number' || !Number.isSafeInteger(userId) || userId <= 0) throw new Error(`${name}: Zotero's key answer had no user id`);
  const access = isRecord(body['access']) ? body['access'] : {};
  const user = isRecord(access['user']) ? access['user'] : {};
  const groups = isRecord(access['groups']) ? access['groups'] : {};
  const readable = (g: unknown): boolean => isRecord(g) && g['library'] === true;
  const groupAccess = readable(groups['all']) ? 'all' : Object.values(groups).some(readable) ? 'some' : 'none';
  const display = typeof body['displayName'] === 'string' ? body['displayName'].trim() : '';
  const username = typeof body['username'] === 'string' ? body['username'] : '';
  // Only these fields are kept: the answer's own `key` field is dropped here.
  return { userId: String(userId), name: name_(display || username), libraryAccess: user['library'] === true, groupAccess };
}

function name_(value: string): string {
  return value.slice(0, MAX_NAME_LENGTH);
}

function name(value: unknown): string {
  return typeof value === 'string' ? name_(value) : '';
}

function libraryVersion(res: Response): string {
  const v = res.headers.get('Last-Modified-Version');
  if (v === null || !/^\d+$/.test(v.trim())) throw new Error("export: Zotero's answer had no Last-Modified-Version");
  return v.trim();
}

function count(value: string | null): number | null {
  return value !== null && /^\d+$/.test(value.trim()) ? Number(value.trim()) : null;
}

/** The URLs of pages 2 to n, from the first page's next link (which must be start=100, limit=100); null if it is not. */
function pageUrls(next: string, total: number): string[] | null {
  const url = new URL(next);
  if (url.searchParams.get('start') !== String(PAGE_SIZE) || url.searchParams.get('limit') !== String(PAGE_SIZE)) return null;
  const pages = Math.ceil(total / PAGE_SIZE);
  if (pages > MAX_PAGES) throw new Error('export: the library is larger than this app reads (100,000 entries)');
  const urls: string[] = [];
  for (let p = 1; p < pages; p++) {
    const u = new URL(next);
    u.searchParams.set('start', String(p * PAGE_SIZE));
    urls.push(u.toString().replace(/\+/g, '%20'));
  }
  return urls;
}

/** The pages in order, each ending in a line break before the next. */
function join(pages: readonly string[]): string {
  let text = '';
  for (const page of pages) {
    if (text !== '' && !text.endsWith('\n') && page !== '') text += '\n';
    text += page;
  }
  return text;
}

/** Only when Zotero sent no Total-Results: entry starts, `@comment`, `@string` and `@preamble` aside. */
function countEntries(text: string): number {
  return (text.match(/^@(?!(?:comment|string|preamble)\b)[A-Za-z]+\s*[{(]/gim) ?? []).length;
}

function refusedLink(): Error {
  return new ReferenceNetworkError("Zotero's next page is on another server than the configured Zotero API; not followed, so the key is not sent there");
}
