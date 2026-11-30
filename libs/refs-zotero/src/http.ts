import { ReferenceAuthError, ReferenceBusyError, ReferenceNetworkError, ReferenceNotFoundError } from '@core/application';

/*
 * One request to the Zotero Web API, with Zotero's waits obeyed and its errors mapped to the port's.
 *
 * Read 2026-11-30:
 * - https://www.zotero.org/support/dev/web_api/v3/basics (last updated 2026-07-29)
 *   - "Use of the Zotero-API-Version header is recommended": every request sends `Zotero-API-Version: 3`.
 *   - The key: "As an HTTP header in the form Zotero-API-Key: ..." (also Bearer or `key=`, which we
 *     never use; the page itself calls the URL form "not recommended").
 *   - Rate limiting: "the API may include a Backoff: <seconds> HTTP header in responses" (the client
 *     pauses); "429 Too Many Requests, potentially with a Retry-After: <seconds> header"; "Retry-After
 *     can also be included with 503 Service Unavailable"; without Retry-After, exponential backoff;
 *     "no more than 4 concurrent requests".
 *   - "Authentication ... will return a 403 Forbidden."
 * - https://github.com/zotero/dataserver/blob/master/controllers/ApiController.php (at f1df956,
 *   2026-11-27): an unknown key answers `403 Invalid key`; five failed keys from one address in
 *   five minutes answer `429 Too many authentication failures` (treated as a wait); a group that
 *   does not exist answers 404; error bodies are short plain text.
 * - controllers/ItemsController.php and CollectionsController.php: a library the key cannot read
 *   answers 403; a collection that is not there answers `404 Collection not found`.
 *
 * The key goes only into the Zotero-API-Key header of requests to the base URL's origin. It is
 * never put in an error message: messages are built from the call's name, the status and Zotero's
 * short text answer, from which the key is scrubbed in case a server ever echoes it (Zotero's own
 * `/keys/<key>` 404 does). fetch runs with credentials omitted, no cache, no referrer and redirects
 * refused, since a followed redirect would carry the key header to wherever it points.
 */

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export const MAX_IN_FLIGHT = 4;
/** Waits for a 429 or 503 without Retry-After: 1 s, 2 s, 4 s, ..., at most 60 s each. */
const FIRST_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 60_000;
/** A request is retried at most this many times for waits, whatever the wait budget says. */
const MAX_WAIT_RETRIES = 10;

/** Shared by every call of one source: Zotero's waits and its limit of 4 requests at once. */
export class ZoteroClient {
  readonly origin: string;
  readonly base: string;
  private readonly fetchImpl: FetchLike;
  private pausedUntil = 0;
  private inFlight = 0;
  private readonly queue: (() => void)[] = [];

  constructor(baseUrl: string, fetchImpl: FetchLike) {
    const url = new URL(baseUrl);
    this.origin = url.origin;
    this.base = `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
    this.fetchImpl = fetchImpl;
  }

  /** A URL on the base, from a path the adapter built. */
  url(path: string): string {
    return `${this.base}${path}`;
  }

  /** True when `url` may be sent the key: same origin as the base URL. */
  sameOrigin(url: string): boolean {
    try {
      return new URL(url).origin === this.origin;
    } catch {
      return false;
    }
  }

  /** Pauses every later request until `until` (ms since epoch), as Backoff and Retry-After ask. */
  pauseUntil(until: number): void {
    this.pausedUntil = Math.max(this.pausedUntil, until);
  }

  waitingUntil(): number {
    return this.pausedUntil;
  }

  /** Takes one of the 4 request slots; resolves to a release function. Rejects if `signal` aborts first. */
  acquire(signal: AbortSignal): Promise<() => void> {
    const release = (): void => {
      this.inFlight--;
      this.queue.shift()?.();
    };
    if (this.inFlight < MAX_IN_FLIGHT) {
      this.inFlight++;
      return Promise.resolve(release);
    }
    return new Promise((resolve, reject) => {
      const go = (): void => {
        signal.removeEventListener('abort', onAbort);
        this.inFlight++;
        resolve(release);
      };
      const onAbort = (): void => {
        const i = this.queue.indexOf(go);
        if (i >= 0) this.queue.splice(i, 1);
        reject(signal.reason);
      };
      this.queue.push(go);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  doFetch(url: string, init: RequestInit): Promise<Response> {
    return this.fetchImpl(url, init);
  }
}

/** Why an operation's signal fired. */
export const FORGOTTEN = Symbol('forgotten');
export const SUPERSEDED = Symbol('superseded');

/** One port call: its name, its signals and its share of the wait budget. */
export interface Operation {
  name: string;
  key: string;
  /** Fires on the caller's abort, on forget(), or when the operation gives up on its own requests. */
  signal: AbortSignal;
  /** The caller's signal: its reason is what a cancelled call rejects with. */
  userSignal: AbortSignal | null;
  /** Fires on forget() or a new connect(). */
  sessionSignal: AbortSignal;
  maxWaitMs: number;
  /** Time waited so far (overlapping waits of parallel requests counted once). */
  waitedMs: number;
  coveredUntil: number;
}

/** The error an aborted operation rejects with: the caller's reason, or ReferenceAuthError after forget(). */
export function abortError(op: Operation): unknown {
  if (op.userSignal?.aborted) return op.userSignal.reason;
  if (op.sessionSignal.aborted) return new ReferenceAuthError(`${op.name}: the Zotero key was removed`);
  return op.signal.reason;
}

function throwIfAborted(op: Operation): void {
  if (op.signal.aborted) throw abortError(op);
}

/** Sleeps `ms` on setTimeout (so tests can fake it), rejecting at once if the operation aborts. */
export function sleep(ms: number, op: Operation): Promise<void> {
  return new Promise((resolve, reject) => {
    if (op.signal.aborted) {
      reject(abortError(op));
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortError(op));
    };
    const timer = setTimeout(() => {
      op.signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    op.signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Sits out the wait until `until`, if the operation's budget allows it; otherwise ReferenceBusyError
 * with the time still asked for. Waits of parallel requests that overlap are counted once.
 */
export async function waitUntil(op: Operation, until: number): Promise<void> {
  const now = Date.now();
  const ms = until - now;
  if (ms <= 0) return;
  const added = Math.max(0, until - Math.max(now, op.coveredUntil));
  if (op.waitedMs + added > op.maxWaitMs) {
    throw new ReferenceBusyError(`${op.name}: Zotero asked to wait ${Math.ceil(ms / 1000)} s, longer than this app waits`, ms);
  }
  op.waitedMs += added;
  op.coveredUntil = Math.max(op.coveredUntil, until);
  await sleep(ms, op);
}

export interface GetOptions {
  /** `If-Modified-Since-Version`: a 304 answer is then returned rather than an error. */
  ifModifiedSinceVersion?: string;
}

/**
 * GET `url` (which must be on the base URL's origin) with the key, obeying Backoff and Retry-After.
 * Resolves with a 200 answer, or a 304 when `ifModifiedSinceVersion` was given; rejects with the
 * port's errors otherwise.
 */
export async function zoteroGet(client: ZoteroClient, op: Operation, url: string, opts: GetOptions = {}): Promise<Response> {
  if (!client.sameOrigin(url)) throw new ReferenceNetworkError(`${op.name}: refused to send the key to another server than the configured Zotero API`);
  let backoffMs = FIRST_BACKOFF_MS;
  for (let retries = 0; ; retries++) {
    throwIfAborted(op);
    await waitUntil(op, client.waitingUntil());
    const release = await client.acquire(op.signal).catch(() => {
      throw abortError(op);
    });
    let res: Response;
    try {
      const headers: Record<string, string> = { 'Zotero-API-Version': '3', 'Zotero-API-Key': op.key };
      if (opts.ifModifiedSinceVersion !== undefined) headers['If-Modified-Since-Version'] = opts.ifModifiedSinceVersion;
      res = await client.doFetch(url, {
        method: 'GET',
        headers,
        signal: op.signal,
        mode: 'cors',
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
      });
    } catch {
      // The browser's TypeError says nothing useful and must not be passed on as a cause.
      if (op.signal.aborted) throw abortError(op);
      throw new ReferenceNetworkError(`${op.name}: the request to Zotero did not get through`);
    } finally {
      release();
    }
    const backoff = seconds(res.headers.get('Backoff'));
    if (backoff !== null) client.pauseUntil(Date.now() + backoff * 1000);
    if (res.status === 200 || (res.status === 304 && opts.ifModifiedSinceVersion !== undefined)) return res;
    const text = await readText(res, op.key);
    if (res.status === 429 || res.status === 503) {
      const asked = seconds(res.headers.get('Retry-After'));
      let ms: number;
      if (asked !== null) ms = asked * 1000;
      else {
        ms = backoffMs;
        backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
      }
      client.pauseUntil(Date.now() + ms);
      if (retries >= MAX_WAIT_RETRIES) throw new ReferenceBusyError(`${op.name}: Zotero is still busy after ${retries} waits`, ms);
      continue;
    }
    throw toPortError(op.name, res.status, text);
  }
}

/** Maps a Zotero error answer to the port's errors. `text` is Zotero's short answer, already scrubbed. */
export function toPortError(name: string, status: number, text: string): Error {
  const what = `${name}: Zotero answered ${status}${text ? `: ${text}` : ''}`;
  if (status === 401 || status === 403) return new ReferenceAuthError(what);
  if (status === 404) return new ReferenceNotFoundError(what);
  if (status >= 500) return new ReferenceNetworkError(what);
  return new Error(what);
}

/** A whole number of seconds from a header, or null. Zotero sends seconds, not dates. */
function seconds(value: string | null): number | null {
  if (value === null || !/^\s*\d+(\.\d+)?\s*$/.test(value)) return null;
  return Number(value);
}

/** The first 200 characters of an error body, the key removed, one line. */
async function readText(res: Response, key: string): Promise<string> {
  let text: string;
  try {
    text = await res.text();
  } catch {
    return '';
  }
  // Control characters become spaces, so the text stays one line.
  let line = '';
  for (const ch of scrub(text, key)) {
    const code = ch.codePointAt(0) ?? 0;
    line += code < 0x20 || code === 0x7f ? ' ' : ch;
  }
  return line.replace(/ {2,}/g, ' ').trim().slice(0, 200);
}

/** Removes the key from text that came from a server. */
export function scrub(text: string, key: string): string {
  return key === '' ? text : text.split(key).join('[key]');
}

/** The body of a 200 answer as text; a connection cut mid-body is a network error. */
export async function bodyText(op: Operation, res: Response): Promise<string> {
  try {
    return await res.text();
  } catch {
    if (op.signal.aborted) throw abortError(op);
    throw new ReferenceNetworkError(`${op.name}: Zotero's answer was cut short`);
  }
}

/** The body of a 200 answer as JSON. */
export async function bodyJson(op: Operation, res: Response): Promise<unknown> {
  const text = await bodyText(op, res);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ReferenceNetworkError(`${op.name}: Zotero's answer was not JSON`);
  }
}

/** The `rel="next"` URL of a Link header (model/API.inc.php buildLinkHeader), or null. */
export function nextLink(res: Response): string | null {
  const header = res.headers.get('Link');
  if (!header) return null;
  for (const part of header.split(',')) {
    const m = /^\s*<([^>]*)>\s*;\s*rel="?([^";]+)"?\s*$/.exec(part);
    if (m && m[2] === 'next') return m[1] ?? null;
  }
  return null;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
