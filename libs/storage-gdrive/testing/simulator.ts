/*
 * Drive simulator: Google Drive v3's rules for exactly the calls the adapter in
 * src/ makes, in memory. No test contacts Google; every adapter and end-to-end
 * test runs against this.
 *
 * Two ways to use it:
 * - In a browser test: `const sim = new DriveSimulator(); createDriveStore({ auth, baseUrl: sim.origin, fetch: sim.fetch })`.
 * - As an HTTP server for end-to-end tests: `node testing/server.mjs 5206` (see server.mjs).
 *
 * This file must stay one self-contained module with erasable TypeScript only
 * (no enums, no parameter properties, no relative imports): server.mjs loads it
 * with Node's built-in type stripping, and other packages typecheck it through
 * `@lib/storage-gdrive/testing` with their own compiler options.
 *
 * Rules implemented, and the Google documentation each one follows (read 2026-11-29):
 * - Uploads: multipart (metadata part first, JSON; then the media part; 5 MB or less), media, and
 *   resumable (session start answers 200 with an empty body and the session URI in `Location`; PUT the
 *   bytes, whole or in chunks with `Content-Range: bytes a-b/total`, chunks other than the last a
 *   multiple of 256 KiB; 308 with `Range: bytes=0-n` while incomplete; an empty PUT with
 *   `Content-Range: bytes STAR/total` (STAR being `*`) asks for the status; a session expires after one
 *   week, then 404).
 *   https://developers.google.com/workspace/drive/api/guides/manage-uploads
 * - files.create: POST /upload/drive/v3/files, uploadType media | multipart | resumable.
 *   https://developers.google.com/workspace/drive/api/reference/rest/v3/files/create
 * - files.update: PATCH /drive/v3/files/{id} (metadata) and PATCH /upload/drive/v3/files/{id} (content).
 *   https://developers.google.com/workspace/drive/api/reference/rest/v3/files/update
 * - files.get, alt=media for content: https://developers.google.com/workspace/drive/api/reference/rest/v3/files/get
 * - files.list, q, orderBy, pageSize (max 1000), pageToken, nextPageToken:
 *   https://developers.google.com/workspace/drive/api/reference/rest/v3/files/list
 * - q syntax (`appProperties has { key='k' and value='v' }`, `trashed = false`, `\'` and `\\` escapes):
 *   https://developers.google.com/workspace/drive/api/guides/search-files
 * - fields: comma list, `files(id,name)` sub-selection, `a/b` paths; default list fields are
 *   kind, id, name, mimeType; an unknown field is 400 "Invalid field selection".
 *   https://developers.google.com/workspace/drive/api/guides/fields-parameter
 * - File resource: size and version are strings, modifiedTime RFC 3339, headRevisionId for binary files.
 *   https://developers.google.com/workspace/drive/api/reference/rest/v3/files
 * - Trash is files.update with `trashed: true`; a trashed file is still returned by files.get, with
 *   `trashed: true`. https://developers.google.com/workspace/drive/api/guides/delete
 * - about.get: `fields` must be set. https://developers.google.com/workspace/drive/api/reference/rest/v3/about/get
 * - Error bodies and reasons (401 authError, 403 storageQuotaExceeded, 403 userRateLimitExceeded and
 *   rateLimitExceeded in domain usageLimits, 403 insufficientFilePermissions, 404 notFound "File not
 *   found: {id}.", 429 rateLimitExceeded): https://developers.google.com/workspace/drive/api/guides/handle-errors
 * - Measured against real Drive on 2026-11-29 (spikes/drive-share/RESULT.md): a file the app has no grant
 *   for answers 404; a reader writing answers 403; each content write changes headRevisionId and raises version.
 */

export interface SimAccount {
  email: string;
  name: string | null;
}

export type SimRole = 'owner' | 'writer' | 'reader';

/** One request as the simulator answered it. */
export interface SimRequestRecord {
  method: string;
  path: string;
  /** The `uploadType` query parameter, or null. */
  uploadType: string | null;
  /** True for a PUT to a resumable session URI. */
  session: boolean;
  /** The `Content-Range` header, or null. */
  contentRange: string | null;
  /** Bytes in the request body. */
  bodyBytes: number;
  /** Whether an Authorization header was present. */
  authorized: boolean;
  status: number;
  /** performance.now() when it was answered. */
  at: number;
}

/** A file as the simulator stores it, copied out. */
export interface SimFileSnapshot {
  id: string;
  name: string;
  mimeType: string;
  appProperties: Record<string, string>;
  trashed: boolean;
  createdTime: number;
  modifiedTime: number;
  headRevisionId: string;
  version: number;
  size: number;
  owner: string;
  appGranted: boolean;
  bytes: Uint8Array;
}

/** An injected error answer, for rate limits, server errors or any other status. */
export interface SimFailure {
  status: number;
  reason: string;
  message?: string;
  domain?: string;
  /** Which requests it applies to. Default 'any'. 'upload-session' is a PUT to a resumable session URI. */
  on?: 'any' | 'read' | 'write' | 'upload-session';
}

export interface SimHttpRequest {
  method: string;
  /** Absolute URL. Its origin is used for the `Location` of resumable sessions. */
  url: string;
  /** Header names in lower case. */
  headers: Readonly<Record<string, string>>;
  body: Uint8Array;
}

export interface SimHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array<ArrayBuffer>;
}

export interface DriveSimulatorOptions {
  /** Origin used by `fetch` and `baseUrl`. Default 'https://drive.simulator.test'. */
  origin?: string;
  /** Clock in milliseconds. Default Date.now (so Vitest fake timers control it). */
  now?: () => number;
  /** The account of tokens matched by `acceptTokenPattern` and of `issueToken()` without an account. */
  defaultAccount?: SimAccount;
  /** Tokens matching this pattern are accepted as `defaultAccount`, never expiring. Others must be issued or added. */
  acceptTokenPattern?: RegExp;
  /** Storage of each account in bytes. Default unlimited. */
  storageLimitBytes?: number;
  /** Largest media part of a multipart or media upload. Default 5 MiB, Google's documented limit. */
  simpleUploadLimitBytes?: number;
}

export const SIM_DEFAULT_ORIGIN = 'https://drive.simulator.test';
export const SIM_DEFAULT_ACCOUNT: SimAccount = { email: 'ada@example.test', name: 'Ada Lovelace' };
const SIMPLE_UPLOAD_LIMIT = 5 * 1024 * 1024;
const CHUNK_GRANULARITY = 256 * 1024;
const SESSION_LIFETIME_MS = 7 * 24 * 3_600_000;
const DEFAULT_PAGE_SIZE = 100;
const MAX_PAGE_SIZE = 1000;

interface FileRecord {
  id: string;
  name: string;
  mimeType: string;
  appProperties: Record<string, string>;
  trashed: boolean;
  createdTime: number;
  modifiedTime: number;
  headRevisionId: string;
  version: number;
  bytes: Uint8Array;
  owner: string;
  access: Map<string, SimRole>;
  appGranted: boolean;
  /** Creation order, the last tiebreak when sorting. */
  seq: number;
}

interface TokenRecord {
  email: string;
  expiresAt: number | null;
}

interface UploadSession {
  id: string;
  kind: 'create' | 'update';
  fileId: string | null;
  email: string;
  metadata: Record<string, unknown> | null;
  mediaType: string | null;
  declaredLength: number | null;
  chunks: Uint8Array[];
  received: number;
  fields: string | null;
  createdAt: number;
  done: FileRecord | null;
}

class HttpError extends Error {
  readonly status: number;
  readonly reason: string;
  readonly domain: string;
  readonly location: string | undefined;
  readonly locationType: string | undefined;
  constructor(status: number, reason: string, message: string, extra: { domain?: string; location?: string; locationType?: string } = {}) {
    super(message);
    this.status = status;
    this.reason = reason;
    this.domain = extra.domain ?? 'global';
    this.location = extra.location;
    this.locationType = extra.locationType;
  }
}

const badRequest = (message: string, location?: string): HttpError =>
  new HttpError(400, location ? 'invalidParameter' : 'badRequest', message, location ? { location, locationType: 'parameter' } : {});
const notFound = (id: string): HttpError => new HttpError(404, 'notFound', `File not found: ${id}.`, { location: 'fileId', locationType: 'parameter' });

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// ------------------------------------------------------------------ fields selection

type Schema = { kind: 'leaf' } | { kind: 'object'; keys: Record<string, Schema> } | { kind: 'list'; item: Schema };
const LEAF: Schema = { kind: 'leaf' };
const FILE_SCHEMA: Schema = {
  kind: 'object',
  keys: {
    kind: LEAF,
    id: LEAF,
    name: LEAF,
    mimeType: LEAF,
    appProperties: LEAF,
    trashed: LEAF,
    explicitlyTrashed: LEAF,
    createdTime: LEAF,
    modifiedTime: LEAF,
    size: LEAF,
    headRevisionId: LEAF,
    version: LEAF,
  },
};
const LIST_SCHEMA: Schema = {
  kind: 'object',
  keys: { kind: LEAF, nextPageToken: LEAF, incompleteSearch: LEAF, files: { kind: 'list', item: FILE_SCHEMA } },
};
const ABOUT_SCHEMA: Schema = {
  kind: 'object',
  keys: {
    kind: LEAF,
    user: { kind: 'object', keys: { kind: LEAF, displayName: LEAF, emailAddress: LEAF, me: LEAF, permissionId: LEAF } },
  },
};
const DEFAULT_FILE_FIELDS = 'kind,id,name,mimeType';
const DEFAULT_LIST_FIELDS = 'kind,incompleteSearch,nextPageToken,files(kind,id,name,mimeType)';

/** null: the whole value. */
type Selection = Map<string, Selection | null>;

function parseFields(text: string): Selection {
  let i = 0;
  const fail = (): never => {
    throw badRequest(`Invalid field selection ${text}`, 'fields');
  };
  const skip = (): void => {
    while (text[i] === ' ') i++;
  };
  const name = (): string => {
    skip();
    const m = /^(\*|[A-Za-z_][A-Za-z0-9_]*)/.exec(text.slice(i));
    if (!m) return fail();
    i += m[0].length;
    return m[0];
  };
  const list = (): Selection => {
    const sel: Selection = new Map();
    for (;;) {
      const path = [name()];
      while (text[i] === '/') {
        i++;
        path.push(name());
      }
      skip();
      let sub: Selection | null = null;
      if (text[i] === '(') {
        i++;
        sub = list();
        skip();
        if (text[i] !== ')') fail();
        i++;
      }
      let at = sel;
      for (let k = 0; k < path.length - 1; k++) {
        const key = path[k] as string;
        const existing = at.get(key);
        const next: Selection = existing ?? new Map();
        at.set(key, next);
        at = next;
      }
      at.set(path[path.length - 1] as string, sub);
      skip();
      if (text[i] !== ',') return sel;
      i++;
    }
  };
  const sel = list();
  skip();
  if (i !== text.length) fail();
  return sel;
}

function validateSelection(sel: Selection, schema: Schema): void {
  const target = schema.kind === 'list' ? schema.item : schema;
  if (target.kind !== 'object') throw badRequest('Invalid field selection', 'fields');
  for (const [key, sub] of sel) {
    if (key === '*') {
      if (sub !== null) throw badRequest('Invalid field selection *', 'fields');
      continue;
    }
    const child = target.keys[key];
    if (!child) throw badRequest(`Invalid field selection ${key}`, 'fields');
    if (sub !== null) {
      if (child.kind === 'leaf') throw badRequest(`Invalid field selection ${key}`, 'fields');
      validateSelection(sub, child);
    }
  }
}

function project(value: unknown, sel: Selection, schema: Schema): unknown {
  if (schema.kind === 'list') return Array.isArray(value) ? value.map((v) => project(v, sel, schema.item)) : value;
  if (schema.kind !== 'object' || typeof value !== 'object' || value === null) return value;
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, sub] of sel) {
    if (key === '*') {
      for (const k of Object.keys(schema.keys)) if (source[k] !== undefined) out[k] = source[k];
      continue;
    }
    const child = schema.keys[key];
    if (!child || source[key] === undefined) continue;
    out[key] = sub === null ? source[key] : project(source[key], sub, child);
  }
  return out;
}

function select(value: unknown, fields: string | null, fallback: string, schema: Schema): unknown {
  const sel = parseFields(fields ?? fallback);
  validateSelection(sel, schema);
  return project(value, sel, schema);
}

// ------------------------------------------------------------------ q

type Token = { t: 'word'; v: string } | { t: 'str'; v: string } | { t: 'op'; v: '=' | '!=' } | { t: 'punct'; v: '{' | '}' };

function invalidQuery(): HttpError {
  return new HttpError(400, 'invalid', 'Invalid Value', { location: 'q', locationType: 'parameter' });
}

function tokenize(q: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < q.length) {
    const c = q[i] as string;
    if (c === ' ' || c === '\t' || c === '\n') {
      i++;
    } else if (c === "'") {
      let v = '';
      i++;
      for (;;) {
        if (i >= q.length) throw invalidQuery();
        const d = q[i] as string;
        if (d === '\\') {
          const e = q[i + 1];
          if (e !== "'" && e !== '\\') throw invalidQuery();
          v += e;
          i += 2;
        } else if (d === "'") {
          i++;
          break;
        } else {
          v += d;
          i++;
        }
      }
      out.push({ t: 'str', v });
    } else if (c === '=') {
      out.push({ t: 'op', v: '=' });
      i++;
    } else if (c === '!' && q[i + 1] === '=') {
      out.push({ t: 'op', v: '!=' });
      i += 2;
    } else if (c === '{' || c === '}') {
      out.push({ t: 'punct', v: c });
      i++;
    } else {
      const m = /^[A-Za-z]+/.exec(q.slice(i));
      if (!m) throw invalidQuery();
      out.push({ t: 'word', v: m[0] });
      i += m[0].length;
    }
  }
  return out;
}

/**
 * The subset of Drive's query language the adapter uses: terms joined by `and`, each one of
 * `trashed = true|false`, `mimeType = '…'`, `name = '…'`, `name contains '…'` (also with `!=`),
 * `appProperties has { key='…' and value='…' }`. Anything else is 400, as an unsupported query is.
 */
function parseQuery(q: string): (f: FileRecord) => boolean {
  const toks = tokenize(q);
  let i = 0;
  const peek = (): Token | undefined => toks[i];
  const next = (): Token => {
    const t = toks[i++];
    if (!t) throw invalidQuery();
    return t;
  };
  const word = (v?: string): string => {
    const t = next();
    if (t.t !== 'word' || (v !== undefined && t.v !== v)) throw invalidQuery();
    return t.v;
  };
  const str = (): string => {
    const t = next();
    if (t.t !== 'str') throw invalidQuery();
    return t.v;
  };
  const op = (): '=' | '!=' => {
    const t = next();
    if (t.t !== 'op') throw invalidQuery();
    return t.v;
  };
  const punct = (v: '{' | '}'): void => {
    const t = next();
    if (t.t !== 'punct' || t.v !== v) throw invalidQuery();
  };
  const negate = (o: '=' | '!=', p: (f: FileRecord) => boolean) => (o === '=' ? p : (f: FileRecord) => !p(f));
  const term = (): ((f: FileRecord) => boolean) => {
    const field = word();
    if (field === 'trashed') {
      const o = op();
      const v = word();
      if (v !== 'true' && v !== 'false') throw invalidQuery();
      return negate(o, (f) => f.trashed === (v === 'true'));
    }
    if (field === 'mimeType') {
      const o = op();
      const v = str();
      return negate(o, (f) => f.mimeType === v);
    }
    if (field === 'name') {
      const t = peek();
      if (t?.t === 'word' && t.v === 'contains') {
        i++;
        const v = str();
        return (f) => f.name.includes(v);
      }
      const o = op();
      const v = str();
      return negate(o, (f) => f.name === v);
    }
    if (field === 'appProperties') {
      word('has');
      punct('{');
      word('key');
      if (op() !== '=') throw invalidQuery();
      const key = str();
      word('and');
      word('value');
      if (op() !== '=') throw invalidQuery();
      const value = str();
      punct('}');
      return (f) => f.appProperties[key] === value;
    }
    throw invalidQuery();
  };
  const terms = [term()];
  while (i < toks.length) {
    word('and');
    terms.push(term());
  }
  return (f) => terms.every((t) => t(f));
}

function parseOrderBy(orderBy: string): (a: FileRecord, b: FileRecord) => number {
  const keys = orderBy.split(',').map((part) => {
    const m = /^\s*(modifiedTime|createdTime|name)(?:\s+(asc|desc))?\s*$/.exec(part);
    if (!m) throw badRequest(`Invalid Value`, 'orderBy');
    return { key: m[1] as 'modifiedTime' | 'createdTime' | 'name', desc: m[2] === 'desc' };
  });
  return (a, b) => {
    for (const { key, desc } of keys) {
      const c = key === 'name' ? (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) : Math.sign(a[key] - b[key]);
      if (c !== 0) return desc ? -c : c;
    }
    return a.seq - b.seq;
  };
}

// ------------------------------------------------------------------ bytes

function indexOfBytes(hay: Uint8Array, needle: Uint8Array, from: number): number {
  const first = needle[0];
  const last = hay.length - needle.length;
  outer: for (let i = from; i <= last; i++) {
    if (hay[i] !== first) continue;
    for (let k = 1; k < needle.length; k++) if (hay[i + k] !== needle[k]) continue outer;
    return i;
  }
  return -1;
}

function concat(chunks: readonly Uint8Array[]): Uint8Array {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

function parseHeaders(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\r\n')) {
    const colon = line.indexOf(':');
    if (colon <= 0) throw badRequest('Malformed multipart body: bad part header.');
    out[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
  }
  return out;
}

/** Parses a multipart/related body of exactly two parts: JSON metadata, then media. Throws 400 on anything else. */
function parseMultipart(body: Uint8Array, contentType: string | undefined): { metadata: Record<string, unknown>; mediaType: string; media: Uint8Array } {
  const malformed = (why: string): HttpError => badRequest(`Malformed multipart body: ${why}.`);
  if (!contentType || !/^multipart\/related\s*(;|$)/i.test(contentType)) throw malformed('Content-Type must be multipart/related');
  const bm = /;\s*boundary=(?:"([^"]+)"|([^\s;]+))/i.exec(contentType);
  const boundary = bm?.[1] ?? bm?.[2];
  if (!boundary) throw malformed('missing boundary');
  const dash = encoder.encode(`--${boundary}`);
  const delimiter = encoder.encode(`\r\n--${boundary}`);
  if (indexOfBytes(body.subarray(0, dash.length), dash, 0) !== 0) throw malformed('does not start with the boundary');
  const parts: Uint8Array[] = [];
  let pos = dash.length;
  let closed = false;
  while (pos + 1 < body.length) {
    if (body[pos] === 45 && body[pos + 1] === 45) {
      closed = true;
      pos += 2;
      break;
    }
    if (body[pos] !== 13 || body[pos + 1] !== 10) throw malformed('boundary not followed by CRLF');
    pos += 2;
    const end = indexOfBytes(body, delimiter, pos);
    if (end < 0) throw malformed('no closing boundary');
    parts.push(body.subarray(pos, end));
    pos = end + delimiter.length;
  }
  if (!closed) throw malformed('no closing boundary');
  const rest = decoder.decode(body.subarray(pos));
  if (rest.trim() !== '') throw malformed('data after the closing boundary');
  if (parts.length !== 2) throw malformed(`expected 2 parts, got ${parts.length}`);
  const split = (part: Uint8Array): { headers: Record<string, string>; content: Uint8Array } => {
    const sep = indexOfBytes(part, encoder.encode('\r\n\r\n'), 0);
    if (sep < 0) throw malformed('part without headers');
    return { headers: parseHeaders(decoder.decode(part.subarray(0, sep))), content: part.subarray(sep + 4) };
  };
  const [meta, media] = parts.map(split) as [ReturnType<typeof split>, ReturnType<typeof split>];
  if (!/^application\/json\s*(;|$)/i.test(meta.headers['content-type'] ?? '')) throw malformed('the first part must be application/json');
  const metadata = parseJsonObject(meta.content);
  const mediaType = media.headers['content-type'];
  if (!mediaType) throw malformed('the media part has no Content-Type');
  return { metadata, mediaType, media: media.content };
}

function parseJsonObject(bytes: Uint8Array): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(decoder.decode(bytes));
  } catch {
    throw new HttpError(400, 'parseError', 'Parse Error');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new HttpError(400, 'parseError', 'Parse Error');
  return value as Record<string, unknown>;
}

// ------------------------------------------------------------------ the simulator

/** Google Drive v3, in memory, for exactly the calls the adapter makes. */
export class DriveSimulator {
  readonly origin: string;
  /** Every request answered (not those dropped while down), oldest first. */
  readonly requests: SimRequestRecord[] = [];

  private readonly now: () => number;
  private readonly defaultAccount: SimAccount;
  private readonly acceptTokenPattern: RegExp | null;
  private readonly storageLimitBytes: number;
  private readonly simpleUploadLimit: number;
  private readonly files = new Map<string, FileRecord>();
  private readonly tokens = new Map<string, TokenRecord>();
  private readonly accounts = new Map<string, SimAccount>();
  private readonly sessions = new Map<string, UploadSession>();
  private failures: (SimFailure & { remaining: number })[] = [];
  private counter = 0;
  private down = false;
  private tokensRejected = false;
  private storageFull = false;
  private interruptAfter: number | null = null;

  constructor(options: DriveSimulatorOptions = {}) {
    this.origin = (options.origin ?? SIM_DEFAULT_ORIGIN).replace(/\/+$/, '');
    this.now = options.now ?? (() => Date.now());
    this.defaultAccount = { ...(options.defaultAccount ?? SIM_DEFAULT_ACCOUNT) };
    this.acceptTokenPattern = options.acceptTokenPattern ?? null;
    this.storageLimitBytes = options.storageLimitBytes ?? Number.POSITIVE_INFINITY;
    this.simpleUploadLimit = options.simpleUploadLimitBytes ?? SIMPLE_UPLOAD_LIMIT;
    this.accounts.set(this.defaultAccount.email, this.defaultAccount);
  }

  // ---------------------------------------------------------------- transports

  /**
   * A `fetch` that answers from this simulator and never touches the network. While `setDown(true)`
   * it rejects with a TypeError, as a browser's fetch does when the request does not get through.
   */
  readonly fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    if (this.down) throw new TypeError('Failed to fetch');
    const body = new Uint8Array(await request.arrayBuffer());
    if (this.down) throw new TypeError('Failed to fetch');
    const headers: Record<string, string> = {};
    request.headers.forEach((value, key) => {
      headers[key] = value;
    });
    const res = this.handle({ method: request.method, url: request.url, headers, body });
    const nullBody = res.body.length === 0 || res.status === 204 || res.status === 304;
    return new Response(nullBody ? null : res.body, { status: res.status, headers: res.headers });
  };

  /** True while `setDown(true)`: transports must drop requests without an answer. */
  isDown(): boolean {
    return this.down;
  }

  /** Answers one HTTP request. Synchronous, so fake timers never stall it. */
  handle(req: SimHttpRequest): SimHttpResponse {
    const url = new URL(req.url);
    let res: SimHttpResponse;
    try {
      res = this.route(req, url);
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      res = errorResponse(error);
    }
    this.requests.push({
      method: req.method,
      path: url.pathname,
      uploadType: url.searchParams.get('uploadType'),
      session: req.method === 'PUT' && url.searchParams.has('upload_id'),
      contentRange: req.headers['content-range'] ?? null,
      bodyBytes: req.body.length,
      authorized: req.headers['authorization'] !== undefined,
      status: res.status,
      at: typeof performance !== 'undefined' ? performance.now() : this.now(),
    });
    return res;
  }

  // ---------------------------------------------------------------- tokens and accounts

  /** A new token for `account`, valid `lifetimeMs` (default 3,600,000, as Google's). */
  issueToken(account: SimAccount = this.defaultAccount, lifetimeMs = 3_600_000): string {
    const token = `sim-token-${++this.counter}-${Math.random().toString(36).slice(2, 12)}`;
    this.addToken(token, account, lifetimeMs);
    return token;
  }

  /** Accepts `token` for `account` from now on; `lifetimeMs` null means it never expires. */
  addToken(token: string, account: SimAccount = this.defaultAccount, lifetimeMs: number | null = null): void {
    this.accounts.set(account.email, { ...account });
    this.tokens.set(token, { email: account.email, expiresAt: lifetimeMs === null ? null : this.now() + lifetimeMs });
  }

  revokeToken(token: string): void {
    this.tokens.delete(token);
  }

  /** While on, every token is answered 401, as when the provider rejects it. */
  rejectTokens(on: boolean): void {
    this.tokensRejected = on;
  }

  // ---------------------------------------------------------------- failures

  /** While on, `fetch` rejects as a network failure and the server drops connections. */
  setDown(on: boolean): void {
    this.down = on;
  }

  /** While on, every content write answers 403 storageQuotaExceeded. */
  setStorageFull(on: boolean): void {
    this.storageFull = on;
  }

  /** The next `times` matching requests answer with this error. */
  failNext(failure: SimFailure, times = 1): void {
    this.failures.push({ ...failure, remaining: times });
  }

  /** The next rate-limit answers: 429 rateLimitExceeded, or 403 userRateLimitExceeded / rateLimitExceeded. */
  rateLimitNext(times = 1, kind: '429' | '403-user' | '403-project' = '429'): void {
    const failure: SimFailure =
      kind === '429'
        ? { status: 429, reason: 'rateLimitExceeded', message: 'Rate Limit Exceeded', domain: 'usageLimits' }
        : kind === '403-user'
          ? { status: 403, reason: 'userRateLimitExceeded', message: 'User Rate Limit Exceeded', domain: 'usageLimits' }
          : { status: 403, reason: 'rateLimitExceeded', message: 'Rate Limit Exceeded', domain: 'usageLimits' };
    this.failNext(failure, times);
  }

  /** The next resumable PUT carrying data stores only its first `bytes` bytes and answers 308, as an interrupted upload. */
  interruptNextUpload(bytes: number): void {
    this.interruptAfter = bytes;
  }

  /** Clears failures, flags, files, sessions, tokens and the request log. */
  reset(): void {
    this.files.clear();
    this.sessions.clear();
    this.tokens.clear();
    this.accounts.clear();
    this.accounts.set(this.defaultAccount.email, this.defaultAccount);
    this.failures = [];
    this.down = false;
    this.tokensRejected = false;
    this.storageFull = false;
    this.interruptAfter = null;
    this.requests.length = 0;
  }

  // ---------------------------------------------------------------- changes behind the app's back

  /** A file created by another device of the app (granted), or by another app (`appGranted: false`). */
  seedFile(spec: {
    name: string;
    bytes: Uint8Array;
    mimeType?: string;
    appProperties?: Record<string, string>;
    owner?: string;
    appGranted?: boolean;
  }): SimFileSnapshot {
    const f = this.newFile(spec.owner ?? this.defaultAccount.email, {
      name: spec.name,
      mimeType: spec.mimeType ?? 'application/octet-stream',
      appProperties: { ...(spec.appProperties ?? {}) },
    }, spec.bytes.slice());
    f.appGranted = spec.appGranted ?? true;
    return snapshot(f);
  }

  /** Another device writes new content: new headRevisionId, version up. */
  writeBehind(id: string, bytes: Uint8Array): SimFileSnapshot {
    const f = this.mustExist(id);
    this.writeContent(f, bytes.slice());
    return snapshot(f);
  }

  /** The user renames the file in Drive. */
  renameBehind(id: string, name: string): SimFileSnapshot {
    const f = this.mustExist(id);
    f.name = name;
    this.touchMetadata(f, true);
    return snapshot(f);
  }

  /** The user trashes the file in Drive. */
  trashBehind(id: string): SimFileSnapshot {
    const f = this.mustExist(id);
    f.trashed = true;
    this.touchMetadata(f, false);
    return snapshot(f);
  }

  /** The file is deleted for good: every call answers 404. */
  deleteBehind(id: string): void {
    this.mustExist(id);
    this.files.delete(id);
  }

  /** The user removed the app's access to the file: it answers 404 to the app. */
  revokeAppGrant(id: string): void {
    this.mustExist(id).appGranted = false;
  }

  /** Shares the file with `email` as `role`, or removes access with null. */
  setRole(id: string, email: string, role: SimRole | null): void {
    const f = this.mustExist(id);
    if (role === null) f.access.delete(email);
    else f.access.set(email, role);
  }

  /** One stored file (trashed included), or null. */
  file(id: string): SimFileSnapshot | null {
    const f = this.files.get(id);
    return f ? snapshot(f) : null;
  }

  /** Every stored file, trashed ones included, in creation order. */
  allFiles(): SimFileSnapshot[] {
    return [...this.files.values()].sort((a, b) => a.seq - b.seq).map(snapshot);
  }

  // ---------------------------------------------------------------- routing

  private route(req: SimHttpRequest, url: URL): SimHttpResponse {
    const path = url.pathname;
    const q = url.searchParams;
    const isSession = req.method === 'PUT' && q.has('upload_id') && /^\/upload\/drive\/v3\/files(\/[^/]+)?$/.test(path);
    this.injectedFailure(isSession ? 'upload-session' : req.method === 'GET' ? 'read' : 'write');
    // A resumable session URI identifies the upload by itself; Google does not need the token again.
    if (isSession) return this.sessionPut(req, url);
    const email = this.authenticate(req);

    if (path === '/drive/v3/about') {
      if (req.method !== 'GET') throw methodNotAllowed();
      return this.about(email, q);
    }
    if (path === '/drive/v3/files') {
      if (req.method === 'GET') return this.list(email, q);
      if (req.method === 'POST') throw notSimulated('metadata-only files.create');
      throw methodNotAllowed();
    }
    const one = /^\/drive\/v3\/files\/([^/]+)$/.exec(path);
    if (one) {
      const id = decodeURIComponent(one[1] as string);
      if (req.method === 'GET') return this.get(email, id, q);
      if (req.method === 'PATCH') return this.patchMetadata(email, id, req, q);
      if (req.method === 'DELETE') throw notSimulated('files.delete');
      throw methodNotAllowed();
    }
    if (path === '/upload/drive/v3/files') {
      if (req.method !== 'POST') throw methodNotAllowed();
      return this.uploadCreate(email, req, url);
    }
    const upload = /^\/upload\/drive\/v3\/files\/([^/]+)$/.exec(path);
    if (upload) {
      if (req.method !== 'PATCH') throw methodNotAllowed();
      return this.uploadUpdate(email, decodeURIComponent(upload[1] as string), req, url);
    }
    throw new HttpError(404, 'notFound', 'Not Found');
  }

  private injectedFailure(kind: 'read' | 'write' | 'upload-session'): void {
    const index = this.failures.findIndex((f) => (f.on ?? 'any') === 'any' || f.on === kind);
    if (index < 0) return;
    const f = this.failures[index] as SimFailure & { remaining: number };
    f.remaining--;
    if (f.remaining <= 0) this.failures.splice(index, 1);
    throw new HttpError(f.status, f.reason, f.message ?? f.reason, { domain: f.domain ?? 'global' });
  }

  private authenticate(req: SimHttpRequest): string {
    const header = req.headers['authorization'];
    const invalid = (): HttpError => new HttpError(401, 'authError', 'Invalid Credentials', { location: 'Authorization', locationType: 'header' });
    const m = header ? /^Bearer (\S+)$/.exec(header) : null;
    if (!m) throw invalid();
    const token = m[1] as string;
    if (this.tokensRejected) throw invalid();
    const record = this.tokens.get(token);
    if (record) {
      if (record.expiresAt !== null && this.now() >= record.expiresAt) throw invalid();
      return record.email;
    }
    if (this.acceptTokenPattern && this.acceptTokenPattern.test(token)) return this.defaultAccount.email;
    throw invalid();
  }

  // ---------------------------------------------------------------- reads

  private about(email: string, q: URLSearchParams): SimHttpResponse {
    const fields = q.get('fields');
    if (!fields) throw new HttpError(400, 'required', "The 'fields' parameter is required for this method.", { location: 'fields', locationType: 'parameter' });
    const account = this.accounts.get(email) ?? { email, name: null };
    const user: Record<string, unknown> = { kind: 'drive#user', emailAddress: account.email, me: true, permissionId: `perm-${account.email}` };
    if (account.name !== null) user['displayName'] = account.name;
    return json(200, select({ kind: 'drive#about', user }, fields, fields, ABOUT_SCHEMA));
  }

  private list(email: string, q: URLSearchParams): SimHttpResponse {
    const fields = q.get('fields');
    // Validate fields before anything else, so a bad selection fails on an empty Drive too.
    validateSelection(parseFields(fields ?? DEFAULT_LIST_FIELDS), LIST_SCHEMA);
    const query = q.get('q');
    const predicate = query === null || query.trim() === '' ? () => true : parseQuery(query);
    const orderBy = q.get('orderBy');
    const compare = orderBy ? parseOrderBy(orderBy) : (a: FileRecord, b: FileRecord) => a.seq - b.seq;
    const pageSizeText = q.get('pageSize');
    const pageSize = pageSizeText === null ? DEFAULT_PAGE_SIZE : Number(pageSizeText);
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE) throw badRequest('Invalid Value', 'pageSize');
    const token = q.get('pageToken');
    let offset = 0;
    if (token !== null) {
      const m = /^o(\d+)$/.exec(token);
      if (!m) throw badRequest('Invalid Value', 'pageToken');
      offset = Number(m[1]);
    }
    const spaces = q.get('spaces');
    if (spaces !== null && spaces !== 'drive') throw badRequest('Invalid Value', 'spaces');
    const matching = [...this.files.values()].filter((f) => this.visible(f, email) && predicate(f)).sort(compare);
    const page = matching.slice(offset, offset + pageSize);
    const body: Record<string, unknown> = { kind: 'drive#fileList', incompleteSearch: false, files: page.map(resource) };
    if (offset + pageSize < matching.length) body['nextPageToken'] = `o${offset + pageSize}`;
    return json(200, select(body, fields, DEFAULT_LIST_FIELDS, LIST_SCHEMA));
  }

  private get(email: string, id: string, q: URLSearchParams): SimHttpResponse {
    const f = this.visibleFile(email, id);
    const alt = q.get('alt');
    if (alt === 'media') {
      return { status: 200, headers: { 'content-type': f.mimeType, 'content-length': String(f.bytes.length) }, body: copyOut(f.bytes) };
    }
    if (alt !== null && alt !== 'json') throw badRequest('Invalid Value', 'alt');
    return json(200, select(resource(f), q.get('fields'), DEFAULT_FILE_FIELDS, FILE_SCHEMA));
  }

  // ---------------------------------------------------------------- writes

  private patchMetadata(email: string, id: string, req: SimHttpRequest, q: URLSearchParams): SimHttpResponse {
    const f = this.visibleFile(email, id);
    if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) {
      throw badRequest('Metadata updates need a JSON body with Content-Type application/json.');
    }
    const patch = parseJsonObject(req.body);
    const fields = q.get('fields');
    validateSelection(parseFields(fields ?? DEFAULT_FILE_FIELDS), FILE_SCHEMA);
    const changes = checkWritable(patch);
    const role = f.access.get(email);
    if (role === 'reader') throw insufficientPermissions(id);
    if (changes.trashed !== undefined && role !== 'owner') throw insufficientPermissions(id);
    this.applyMetadata(f, changes);
    return json(200, select(resource(f), fields, DEFAULT_FILE_FIELDS, FILE_SCHEMA));
  }

  private uploadCreate(email: string, req: SimHttpRequest, url: URL): SimHttpResponse {
    const q = url.searchParams;
    const fields = q.get('fields');
    validateSelection(parseFields(fields ?? DEFAULT_FILE_FIELDS), FILE_SCHEMA);
    const uploadType = q.get('uploadType');
    if (uploadType === 'multipart') {
      const { metadata, mediaType, media } = parseMultipart(req.body, req.headers['content-type']);
      this.checkSimpleSize(media.length);
      const changes = checkWritable(metadata);
      this.checkQuota(email, media.length, 0);
      const f = this.newFile(email, {
        name: changes.name ?? 'Untitled',
        mimeType: changes.mimeType ?? mediaType,
        appProperties: mergeProperties({}, changes.appProperties),
      }, media.slice());
      if (changes.trashed) f.trashed = true;
      return json(200, select(resource(f), fields, DEFAULT_FILE_FIELDS, FILE_SCHEMA));
    }
    if (uploadType === 'media') {
      this.checkSimpleSize(req.body.length);
      this.checkQuota(email, req.body.length, 0);
      const f = this.newFile(email, { name: 'Untitled', mimeType: req.headers['content-type'] ?? 'application/octet-stream', appProperties: {} }, req.body.slice());
      return json(200, select(resource(f), fields, DEFAULT_FILE_FIELDS, FILE_SCHEMA));
    }
    if (uploadType === 'resumable') return this.startSession(email, null, req, url);
    throw badRequest(uploadType === null ? 'uploadType is required for upload requests.' : 'Invalid Value', 'uploadType');
  }

  private uploadUpdate(email: string, id: string, req: SimHttpRequest, url: URL): SimHttpResponse {
    const q = url.searchParams;
    const fields = q.get('fields');
    validateSelection(parseFields(fields ?? DEFAULT_FILE_FIELDS), FILE_SCHEMA);
    const uploadType = q.get('uploadType');
    if (uploadType !== 'media' && uploadType !== 'multipart' && uploadType !== 'resumable') {
      throw badRequest(uploadType === null ? 'uploadType is required for upload requests.' : 'Invalid Value', 'uploadType');
    }
    const f = this.writableFile(email, id);
    if (uploadType === 'resumable') return this.startSession(email, f, req, url);
    let media: Uint8Array;
    let changes: Changes = {};
    if (uploadType === 'multipart') {
      const parsed = parseMultipart(req.body, req.headers['content-type']);
      changes = checkWritable(parsed.metadata);
      media = parsed.media;
    } else {
      media = req.body;
    }
    this.checkSimpleSize(media.length);
    this.checkQuota(email, media.length, f.bytes.length);
    this.applyMetadata(f, changes, false);
    this.writeContent(f, media.slice());
    return json(200, select(resource(f), fields, DEFAULT_FILE_FIELDS, FILE_SCHEMA));
  }

  private startSession(email: string, f: FileRecord | null, req: SimHttpRequest, url: URL): SimHttpResponse {
    let metadata: Record<string, unknown> | null = null;
    if (req.body.length > 0) {
      if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) {
        throw badRequest('A resumable session with metadata needs Content-Type application/json.');
      }
      metadata = parseJsonObject(req.body);
      checkWritable(metadata);
    }
    const lengthHeader = req.headers['x-upload-content-length'];
    let declaredLength: number | null = null;
    if (lengthHeader !== undefined) {
      if (!/^\d+$/.test(lengthHeader)) throw badRequest('Invalid X-Upload-Content-Length.');
      declaredLength = Number(lengthHeader);
      this.checkQuota(email, declaredLength, f ? f.bytes.length : 0);
    }
    const id = `upload-${++this.counter}-${Math.random().toString(36).slice(2, 10)}`;
    this.sessions.set(id, {
      id,
      kind: f ? 'update' : 'create',
      fileId: f ? f.id : null,
      email,
      metadata,
      mediaType: req.headers['x-upload-content-type'] ?? null,
      declaredLength,
      chunks: [],
      received: 0,
      fields: url.searchParams.get('fields'),
      createdAt: this.now(),
      done: null,
    });
    const location = `${url.origin}${url.pathname}?uploadType=resumable&upload_id=${id}`;
    return { status: 200, headers: { location, 'content-length': '0' }, body: new Uint8Array(0) };
  }

  private sessionPut(req: SimHttpRequest, url: URL): SimHttpResponse {
    const s = this.sessions.get(url.searchParams.get('upload_id') ?? '');
    const gone = (): HttpError => new HttpError(404, 'notFound', 'The upload session does not exist or has expired.');
    if (!s) throw gone();
    if (this.now() - s.createdAt > SESSION_LIFETIME_MS) {
      this.sessions.delete(s.id);
      throw gone();
    }
    const range = req.headers['content-range'];
    const status = range !== undefined ? /^bytes \*\/(\d+|\*)$/.exec(range) : null;
    if (status) {
      if (req.body.length !== 0) throw badRequest('A status request has no body.');
      if (s.done) return this.sessionResult(s);
      return incomplete(s.received);
    }
    if (s.done) throw badRequest('This upload session is already complete.');
    let start = 0;
    let total: number | null;
    if (range === undefined) {
      if (s.received !== 0) throw badRequest('Content-Range is required to resume an upload.');
      total = req.body.length;
    } else {
      const m = /^bytes (\d+)-(\d+)\/(\d+|\*)$/.exec(range);
      if (!m) throw badRequest('Invalid Content-Range.');
      start = Number(m[1]);
      const end = Number(m[2]);
      total = m[3] === '*' ? null : Number(m[3]);
      if (end < start || end - start + 1 !== req.body.length) throw badRequest('Content-Range does not match the body length.');
      if (start !== s.received) throw badRequest(`Content-Range starts at ${start}; the next byte expected is ${s.received}.`);
      if (total !== null && end >= total) throw badRequest('Content-Range end is past the total length.');
    }
    if (total !== null && s.declaredLength !== null && total !== s.declaredLength) {
      throw badRequest('The total length does not match X-Upload-Content-Length.');
    }
    let data = req.body;
    if (this.interruptAfter !== null && data.length > 0) {
      data = data.subarray(0, Math.min(this.interruptAfter, data.length - 1));
      this.interruptAfter = null;
      s.chunks.push(data.slice());
      s.received += data.length;
      return incomplete(s.received);
    }
    const final = total !== null && start + data.length === total;
    if (!final && data.length % CHUNK_GRANULARITY !== 0) throw badRequest('A chunk other than the last must be a multiple of 256 KiB.');
    s.chunks.push(data.slice());
    s.received += data.length;
    if (!final) return incomplete(s.received);
    const bytes = concat(s.chunks);
    s.chunks = [];
    return this.completeSession(s, bytes);
  }

  private completeSession(s: UploadSession, bytes: Uint8Array): SimHttpResponse {
    const changes = s.metadata ? checkWritable(s.metadata) : {};
    if (s.kind === 'create') {
      this.checkQuota(s.email, bytes.length, 0);
      s.done = this.newFile(s.email, {
        name: changes.name ?? 'Untitled',
        mimeType: changes.mimeType ?? s.mediaType ?? 'application/octet-stream',
        appProperties: mergeProperties({}, changes.appProperties),
      }, bytes);
    } else {
      const f = this.writableFile(s.email, s.fileId as string);
      this.checkQuota(s.email, bytes.length, f.bytes.length);
      this.applyMetadata(f, changes, false);
      this.writeContent(f, bytes);
      s.done = f;
    }
    return this.sessionResult(s);
  }

  private sessionResult(s: UploadSession): SimHttpResponse {
    const f = s.done as FileRecord;
    return json(200, select(resource(f), s.fields, DEFAULT_FILE_FIELDS, FILE_SCHEMA));
  }

  // ---------------------------------------------------------------- file rules

  private visible(f: FileRecord, email: string): boolean {
    return f.appGranted && f.access.has(email);
  }

  private visibleFile(email: string, id: string): FileRecord {
    const f = this.files.get(id);
    if (!f || !this.visible(f, email)) throw notFound(id);
    return f;
  }

  private writableFile(email: string, id: string): FileRecord {
    const f = this.visibleFile(email, id);
    if (f.access.get(email) === 'reader') throw insufficientPermissions(id);
    return f;
  }

  private mustExist(id: string): FileRecord {
    const f = this.files.get(id);
    if (!f) throw new Error(`DriveSimulator: no file ${id}`);
    return f;
  }

  private checkSimpleSize(bytes: number): void {
    if (bytes > this.simpleUploadLimit) {
      throw new HttpError(400, 'badRequest', `Media of ${bytes} bytes is over the ${this.simpleUploadLimit} byte limit of this upload type; use uploadType=resumable.`);
    }
  }

  private checkQuota(email: string, adding: number, replacing: number): void {
    const used = [...this.files.values()].filter((f) => f.owner === email).reduce((n, f) => n + f.bytes.length, 0);
    if (this.storageFull || used - replacing + adding > this.storageLimitBytes) {
      throw new HttpError(403, 'storageQuotaExceeded', "The user's Drive storage quota has been exceeded.");
    }
  }

  private newFile(owner: string, meta: { name: string; mimeType: string; appProperties: Record<string, string> }, bytes: Uint8Array): FileRecord {
    const now = this.now();
    const seq = ++this.counter;
    const f: FileRecord = {
      id: `sim${seq.toString(36).padStart(6, '0')}${Math.random().toString(36).slice(2, 10)}`,
      name: meta.name,
      mimeType: meta.mimeType,
      appProperties: meta.appProperties,
      trashed: false,
      createdTime: now,
      modifiedTime: now,
      headRevisionId: this.nextRevision(),
      version: 1,
      bytes,
      owner,
      access: new Map([[owner, 'owner']]),
      appGranted: true,
      seq,
    };
    this.files.set(f.id, f);
    return f;
  }

  private writeContent(f: FileRecord, bytes: Uint8Array): void {
    f.bytes = bytes;
    f.headRevisionId = this.nextRevision();
    f.version++;
    f.modifiedTime = this.now();
  }

  private touchMetadata(f: FileRecord, modified: boolean): void {
    f.version++;
    if (modified) f.modifiedTime = this.now();
  }

  private applyMetadata(f: FileRecord, changes: Changes, countVersion = true): void {
    if (Object.keys(changes).length === 0) return;
    if (changes.name !== undefined) f.name = changes.name;
    if (changes.mimeType !== undefined) f.mimeType = changes.mimeType;
    if (changes.appProperties !== undefined) f.appProperties = mergeProperties(f.appProperties, changes.appProperties);
    if (changes.trashed !== undefined) f.trashed = changes.trashed;
    if (countVersion) this.touchMetadata(f, changes.name !== undefined || changes.mimeType !== undefined || changes.appProperties !== undefined);
  }

  private nextRevision(): string {
    return `0Brev${(++this.counter).toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  }
}

// ------------------------------------------------------------------ helpers

interface Changes {
  name?: string;
  mimeType?: string;
  appProperties?: Record<string, string | null>;
  trashed?: boolean;
}

const READ_ONLY_FIELDS = new Set(['kind', 'id', 'size', 'headRevisionId', 'version', 'createdTime', 'md5Checksum', 'explicitlyTrashed']);

/** The writable metadata the adapter uses. A read-only field is 403 fieldNotWritable; anything else unknown is 400. */
function checkWritable(meta: Record<string, unknown>): Changes {
  const out: Changes = {};
  for (const [key, value] of Object.entries(meta)) {
    if (READ_ONLY_FIELDS.has(key)) throw new HttpError(403, 'fieldNotWritable', `The resource body includes fields which are not directly writable: ${key}.`);
    if (key === 'name' || key === 'mimeType') {
      if (typeof value !== 'string') throw badRequest(`Invalid value for ${key}.`);
      out[key] = value;
    } else if (key === 'trashed') {
      if (typeof value !== 'boolean') throw badRequest('Invalid value for trashed.');
      out.trashed = value;
    } else if (key === 'appProperties') {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) throw badRequest('Invalid value for appProperties.');
      const props: Record<string, string | null> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (v !== null && typeof v !== 'string') throw badRequest('appProperties values must be strings.');
        if (encoder.encode(k + (v ?? '')).length > 124) throw badRequest('An appProperties key and value may hold at most 124 bytes together.');
        props[k] = v;
      }
      out.appProperties = props;
    } else {
      throw badRequest(`The simulator does not accept the field ${key}.`);
    }
  }
  return out;
}

function mergeProperties(base: Record<string, string>, changes: Record<string, string | null> | undefined): Record<string, string> {
  const out = { ...base };
  for (const [k, v] of Object.entries(changes ?? {})) {
    if (v === null) delete out[k];
    else out[k] = v;
  }
  return out;
}

function resource(f: FileRecord): Record<string, unknown> {
  const out: Record<string, unknown> = {
    kind: 'drive#file',
    id: f.id,
    name: f.name,
    mimeType: f.mimeType,
    trashed: f.trashed,
    explicitlyTrashed: f.trashed,
    createdTime: new Date(f.createdTime).toISOString(),
    modifiedTime: new Date(f.modifiedTime).toISOString(),
    size: String(f.bytes.length),
    headRevisionId: f.headRevisionId,
    version: String(f.version),
  };
  if (Object.keys(f.appProperties).length > 0) out['appProperties'] = { ...f.appProperties };
  return out;
}

function snapshot(f: FileRecord): SimFileSnapshot {
  return {
    id: f.id,
    name: f.name,
    mimeType: f.mimeType,
    appProperties: { ...f.appProperties },
    trashed: f.trashed,
    createdTime: f.createdTime,
    modifiedTime: f.modifiedTime,
    headRevisionId: f.headRevisionId,
    version: f.version,
    size: f.bytes.length,
    owner: f.owner,
    appGranted: f.appGranted,
    bytes: f.bytes.slice(),
  };
}

function copyOut(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(bytes.length);
  out.set(bytes);
  return out;
}

function json(status: number, value: unknown): SimHttpResponse {
  const body = copyOut(encoder.encode(JSON.stringify(value)));
  return { status, headers: { 'content-type': 'application/json; charset=UTF-8', 'content-length': String(body.length) }, body };
}

function incomplete(received: number): SimHttpResponse {
  const headers: Record<string, string> = { 'content-length': '0' };
  if (received > 0) headers['range'] = `bytes=0-${received - 1}`;
  return { status: 308, headers, body: new Uint8Array(0) };
}

function errorResponse(e: HttpError): SimHttpResponse {
  const item: Record<string, unknown> = { message: e.message, domain: e.domain, reason: e.reason };
  if (e.location !== undefined) item['location'] = e.location;
  if (e.locationType !== undefined) item['locationType'] = e.locationType;
  return json(e.status, { error: { code: e.status, message: e.message, errors: [item] } });
}

function insufficientPermissions(id: string): HttpError {
  return new HttpError(403, 'insufficientFilePermissions', `The user does not have sufficient permissions for file ${id}.`);
}

function methodNotAllowed(): HttpError {
  return new HttpError(405, 'methodNotAllowed', 'Method Not Allowed');
}

function notSimulated(what: string): HttpError {
  return new HttpError(501, 'notImplemented', `The Drive simulator does not implement ${what}; the adapter does not use it.`);
}
