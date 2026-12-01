import { ReferenceAuthError, ReferenceBusyError, ReferenceKeyRemovedError, ReferenceNetworkError, ReferenceNotFoundError } from '@core/application';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export const MAX_IN_FLIGHT = 4;
const FIRST_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 60_000;
const MAX_WAIT_RETRIES = 10;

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

  url(path: string): string {
    return `${this.base}${path}`;
  }

  sameOrigin(url: string): boolean {
    try {
      return new URL(url).origin === this.origin;
    } catch {
      return false;
    }
  }

  pauseUntil(until: number): void {
    this.pausedUntil = Math.max(this.pausedUntil, until);
  }

  waitingUntil(): number {
    return this.pausedUntil;
  }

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

export interface Operation {
  name: string;
  key: string;
  signal: AbortSignal;
  userSignal: AbortSignal | null;
  sessionSignal: AbortSignal;
  maxWaitMs: number;
  waitedMs: number;
  coveredUntil: number;
}

export function abortError(op: Operation): unknown {
  if (op.userSignal?.aborted) return op.userSignal.reason;
  if (op.sessionSignal.aborted) return new ReferenceKeyRemovedError(`${op.name}: the Zotero key was removed`);
  return op.signal.reason;
}

function throwIfAborted(op: Operation): void {
  if (op.signal.aborted) throw abortError(op);
}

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
  ifModifiedSinceVersion?: string;
}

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

export function toPortError(name: string, status: number, text: string): Error {
  const what = `${name}: Zotero answered ${status}${text ? `: ${text}` : ''}`;
  if (status === 401 || status === 403) return new ReferenceAuthError(what);
  if (status === 404) return new ReferenceNotFoundError(what);
  if (status >= 500) return new ReferenceNetworkError(what);
  return new Error(what);
}

function seconds(value: string | null): number | null {
  if (value === null || !/^\s*\d+(\.\d+)?\s*$/.test(value)) return null;
  return Number(value);
}

async function readText(res: Response, key: string): Promise<string> {
  let text: string;
  try {
    text = await res.text();
  } catch {
    return '';
  }
  let line = '';
  for (const ch of scrub(text, key)) {
    const code = ch.codePointAt(0) ?? 0;
    line += code < 0x20 || code === 0x7f ? ' ' : ch;
  }
  return line.replace(/ {2,}/g, ' ').trim().slice(0, 200);
}

export function scrub(text: string, key: string): string {
  return key === '' ? text : text.split(key).join('[key]');
}

export async function bodyText(op: Operation, res: Response): Promise<string> {
  try {
    return await res.text();
  } catch {
    if (op.signal.aborted) throw abortError(op);
    throw new ReferenceNetworkError(`${op.name}: Zotero's answer was cut short`);
  }
}

export async function bodyJson(op: Operation, res: Response): Promise<unknown> {
  const text = await bodyText(op, res);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ReferenceNetworkError(`${op.name}: Zotero's answer was not JSON`);
  }
}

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
