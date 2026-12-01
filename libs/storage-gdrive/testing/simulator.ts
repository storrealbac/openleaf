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
 *
 * - files.generateIds (read 2026-12-01): count (default 10, at most 1,000), space drive | appDataFolder, type files |
 *   shortcuts; "The IDs generated for the requesting user in the specified space". An id goes into a create's
 *   metadata; "If the file is successfully created or copied, subsequent retries return a 409 Conflict HTTP status
 *   code". https://developers.google.com/workspace/drive/api/reference/rest/v3/files/generateIds
 *   https://developers.google.com/workspace/drive/api/guides/create-file
 *   Not documented, chosen here: the 409's reason (fileIdInUse), that a resumable session with a used id is refused
 *   when it starts and when it ends, that an id stays used after its file is deleted, and 400 for an id Drive did not
 *   give this account.
 *
 * Sharing (M3b), read 2026-11-30:
 * - drive.file is granted per account and per file: "Create new Drive files, or modify existing files, that
 *   you open with an app or that the user shares with an app while using the Google Picker API or the
 *   app's file picker". https://developers.google.com/workspace/drive/api/guides/api-specific-auth
 *   So a file created through the app is granted to its creator; a file shared with another account
 *   answers 404 to that account's app until the account approves it (Picker, or Drive's "Open with"),
 *   then 200, as measured on 2026-11-29. The grant is the account's: it outlives a removed permission.
 * - permissions.list GET /drive/v3/files/{id}/permissions, pageSize at most 100 (larger values coerced),
 *   pageToken / nextPageToken. https://developers.google.com/workspace/drive/api/reference/rest/v3/permissions/list
 * - permissions.create POST, body a Permission (`type`, `role`, `emailAddress`); `sendNotificationEmail`
 *   "defaults to true for users and groups"; `transferOwnership` must be true to make an owner.
 *   https://developers.google.com/workspace/drive/api/reference/rest/v3/permissions/create
 * - permissions.update PATCH .../permissions/{permissionId}, patch semantics, answers the Permission.
 *   https://developers.google.com/workspace/drive/api/reference/rest/v3/permissions/update
 * - permissions.delete DELETE .../permissions/{permissionId}, empty body, empty answer (204 here, as Drive
 *   answers in practice; the page says "an empty JSON object").
 *   https://developers.google.com/workspace/drive/api/reference/rest/v3/permissions/delete
 * - Permission resource: id (also the User's permissionId), type user|group|domain|anyone, emailAddress,
 *   displayName, role owner|organizer|fileOrganizer|writer|commenter|reader.
 *   https://developers.google.com/workspace/drive/api/reference/rest/v3/permissions
 *   https://developers.google.com/workspace/drive/api/reference/rest/v3/User
 * - Who may do what: owners and writers share items in My Drive; commenters and readers cannot, and
 *   "Can access detailed file permissions" is No for them (so permissions.list answers them 403 here).
 *   https://developers.google.com/workspace/drive/api/guides/ref-roles
 *   A writer may change permissions unless `writersCanShare` is false ("Requires owner if
 *   writersCanShare=false"), https://developers.google.com/workspace/drive/api/guides/manage-sharing ;
 *   it is on by default: "Editors can also change permissions and share items with others by default",
 *   https://support.google.com/drive/answer/2494893
 * - File fields capabilities (canEdit, canShare, canModifyContent, canComment, canReadRevisions), owners,
 *   ownedByMe, shared, writersCanShare. https://developers.google.com/workspace/drive/api/reference/rest/v3/files
 * - Error reasons: 400 invalidSharingRequest, 403 insufficientFilePermissions, 403 emailMessage.
 *   https://developers.google.com/workspace/drive/api/guides/handle-errors
 *   Not documented, chosen here: changing or removing the owner's permission is 403
 *   insufficientFilePermissions; permissions.list for a reader is 403 insufficientFilePermissions.
 *
 * The application data folder, read 2026-11-30:
 * - "Store application-specific data", https://developers.google.com/workspace/drive/api/guides/appdata :
 *   the scope `https://www.googleapis.com/auth/drive.appdata`; create with `appDataFolder` in `parents`; list with
 *   `spaces=appDataFolder`; its files are hidden from the user and from other apps; they cannot be shared, trashed or
 *   moved to another space, each failing with reason `notSupportedForAppDataFolderFiles` ("Method not supported for
 *   files within the Application Data folder." / "Files within the Application Data folder cannot be trashed.").
 * - files.list `spaces`: "drive" and "appDataFolder", comma-separated.
 *   https://developers.google.com/workspace/drive/api/reference/rest/v3/files/list
 * - Without the scope: the guide does not say. Google APIs answer a token that lacks a needed scope with 403
 *   "Request had insufficient authentication scopes." (reason insufficientPermissions); the simulator does that for
 *   every request that touches the folder (listing it, or any call on one of its files), so a test sees a request
 *   sent too early.
 * Here each file is in one space, 'drive' or 'appDataFolder'. An appDataFolder file belongs to its creator's
 * account and this app only (no drive.file grant, no permissions); `spaces=drive` (the default) never lists it.
 * A token carries drive.file, plus the scopes it was issued with (issueToken, addToken) or given by `consent`;
 * an account may decline a scope (`declineScope`), and then `consent` refuses it, as a user who unticks it does.
 */

export interface SimAccount {
  email: string;
  name: string | null;
}

export type SimRole = 'owner' | 'writer' | 'commenter' | 'reader';

/** One permission of a file, as `permissionsOf` copies it out. */
export interface SimPermission {
  id: string;
  email: string;
  role: SimRole;
}

/** An email Google would have sent for a new permission (sendNotificationEmail not false). */
export interface SimNotification {
  fileId: string;
  from: string;
  to: string;
  role: SimRole;
}

/** Tokens that belong to one account: those starting with `prefix`, or matching `pattern`. */
export interface SimTokenAccount {
  prefix?: string;
  pattern?: RegExp;
  account: SimAccount;
}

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
  /** The `spaces` query parameter, or null (M4g: a test checks no request reached appDataFolder too early). */
  spaces: string | null;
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
  /** Whether the app holds a grant for this file for its owner. */
  appGranted: boolean;
  /** The accounts (lower case) for which the app holds a grant for this file. */
  grantedTo: string[];
  writersCanShare: boolean;
  /** 'appDataFolder' for a file in the app's hidden folder (M4g). */
  space: SimSpace;
  bytes: Uint8Array;
}

/** Where a file lives: the user's Drive, or the app's hidden application data folder. */
export type SimSpace = 'drive' | 'appDataFolder';
/** The scope of the application data folder. https://developers.google.com/workspace/drive/api/guides/appdata */
export const SIM_APPDATA_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const SIM_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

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
  /**
   * Tokens that belong to other accounts, by prefix or pattern: e.g. `{ prefix: 'bob-token-', account: BOB }`
   * for a browser context whose fake sign-in issues bob-token-1, bob-token-2, … Survives `reset()`.
   */
  tokenAccounts?: readonly SimTokenAccount[];
  /** Storage of each account in bytes. Default unlimited. */
  storageLimitBytes?: number;
  /** Largest media part of a multipart or media upload. Default 5 MiB, Google's documented limit. */
  simpleUploadLimitBytes?: number;
  /** Accounts that decline the drive.appdata scope whenever asked (M4g). Survives `reset()`. */
  decliningAccounts?: readonly string[];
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
  /** As given; `access` and `grants` are keyed by the lower-case address. */
  owner: string;
  /** Lower-case address to role, in the order the permissions were made. */
  access: Map<string, SimRole>;
  /** Lower-case addresses of the accounts for which the app may see this file (drive.file). */
  grants: Set<string>;
  writersCanShare: boolean;
  space: SimSpace;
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
const USER_SCHEMA: Schema = { kind: 'object', keys: { kind: LEAF, displayName: LEAF, emailAddress: LEAF, me: LEAF, permissionId: LEAF, photoLink: LEAF } };
const CAPABILITIES_SCHEMA: Schema = {
  kind: 'object',
  keys: { canEdit: LEAF, canShare: LEAF, canModifyContent: LEAF, canComment: LEAF, canReadRevisions: LEAF },
};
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
    capabilities: CAPABILITIES_SCHEMA,
    owners: { kind: 'list', item: USER_SCHEMA },
    ownedByMe: LEAF,
    shared: LEAF,
    writersCanShare: LEAF,
  },
};
const LIST_SCHEMA: Schema = {
  kind: 'object',
  keys: { kind: LEAF, nextPageToken: LEAF, incompleteSearch: LEAF, files: { kind: 'list', item: FILE_SCHEMA } },
};
const GENERATED_IDS_SCHEMA: Schema = { kind: 'object', keys: { kind: LEAF, space: LEAF, ids: LEAF } };
const ABOUT_SCHEMA: Schema = {
  kind: 'object',
  keys: { kind: LEAF, user: USER_SCHEMA },
};
const PERMISSION_SCHEMA: Schema = {
  kind: 'object',
  keys: { kind: LEAF, id: LEAF, type: LEAF, emailAddress: LEAF, displayName: LEAF, role: LEAF, deleted: LEAF, pendingOwner: LEAF, domain: LEAF, photoLink: LEAF },
};
const PERMISSION_LIST_SCHEMA: Schema = {
  kind: 'object',
  keys: { kind: LEAF, nextPageToken: LEAF, permissions: { kind: 'list', item: PERMISSION_SCHEMA } },
};
const DEFAULT_FILE_FIELDS = 'kind,id,name,mimeType';
const DEFAULT_LIST_FIELDS = 'kind,incompleteSearch,nextPageToken,files(kind,id,name,mimeType)';
const DEFAULT_PERMISSION_FIELDS = 'kind,id,type,role';
const DEFAULT_PERMISSION_LIST_FIELDS = 'kind,nextPageToken,permissions(kind,id,type,role)';
const PERMISSION_PAGE_MAX = 100;
const ROLES: readonly string[] = ['owner', 'writer', 'commenter', 'reader'];
/** Query parameters each permission call takes (Google's system parameters included). */
const SYSTEM_PARAMS = ['alt', 'prettyPrint', 'quotaUser', 'key'];
const ALL_DRIVES_PARAMS = ['supportsAllDrives', 'supportsTeamDrives', 'useDomainAdminAccess', 'enforceExpansiveAccess'];
const PERMISSION_PARAMS = {
  list: ['fields', 'pageSize', 'pageToken', 'includePermissionsForView', ...ALL_DRIVES_PARAMS, ...SYSTEM_PARAMS],
  create: ['fields', 'sendNotificationEmail', 'emailMessage', 'transferOwnership', 'moveToNewOwnersRoot', 'enforceSingleParent', ...ALL_DRIVES_PARAMS, ...SYSTEM_PARAMS],
  update: ['fields', 'removeExpiration', 'transferOwnership', ...ALL_DRIVES_PARAMS, ...SYSTEM_PARAMS],
  delete: [...ALL_DRIVES_PARAMS, ...SYSTEM_PARAMS],
} as const;
/** Permission fields Drive computes; a body that sets one is 403 fieldNotWritable. */
const PERMISSION_READ_ONLY = new Set(['kind', 'id', 'displayName', 'photoLink', 'permissionDetails', 'teamDrivePermissionDetails', 'deleted', 'pendingOwner']);
/** What an address must look like. Drive's own check is not documented; this refuses what plainly is not one. */
const EMAIL = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;

const lower = (email: string): string => email.toLowerCase();

/** A stable, opaque, numeric permission id per account (FNV-1a over the lower-case address, twice). */
export function simPermissionId(email: string): string {
  const s = lower(email);
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 16777619) >>> 0;
    b = Math.imul(b ^ c, 2246822507) >>> 0;
  }
  return `${a.toString().padStart(10, '0')}${b.toString().padStart(10, '0')}`;
}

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
  /** Every email Google would have sent for a new permission, oldest first. */
  readonly notifications: SimNotification[] = [];

  private readonly now: () => number;
  private readonly defaultAccount: SimAccount;
  private readonly acceptTokenPattern: RegExp | null;
  private readonly baseTokenAccounts: readonly SimTokenAccount[];
  private tokenAccounts: SimTokenAccount[] = [];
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
  /** Scopes beyond drive.file each token carries (M4g). */
  private readonly tokenScopes = new Map<string, Set<string>>();
  /** Ids given by files.generateIds, with the account they are for; and those a file was made with. */
  private readonly generatedIds = new Map<string, string>();
  private readonly usedIds = new Set<string>();
  /** `email<newline>scope` pairs an account declines; those from the options survive reset(). */
  private readonly baseDeclines: ReadonlySet<string>;
  private declines = new Set<string>();
  /** The token of the request being answered (handle is synchronous). */
  private requestToken = '';

  constructor(options: DriveSimulatorOptions = {}) {
    this.origin = (options.origin ?? SIM_DEFAULT_ORIGIN).replace(/\/+$/, '');
    this.now = options.now ?? (() => Date.now());
    this.defaultAccount = { ...(options.defaultAccount ?? SIM_DEFAULT_ACCOUNT) };
    this.acceptTokenPattern = options.acceptTokenPattern ?? null;
    this.storageLimitBytes = options.storageLimitBytes ?? Number.POSITIVE_INFINITY;
    this.simpleUploadLimit = options.simpleUploadLimitBytes ?? SIMPLE_UPLOAD_LIMIT;
    this.baseTokenAccounts = (options.tokenAccounts ?? []).map(checkTokenAccount);
    this.baseDeclines = new Set((options.decliningAccounts ?? []).map((email) => declineKey(email, SIM_APPDATA_SCOPE)));
    this.declines = new Set(this.baseDeclines);
    this.resetAccounts();
  }

  private resetAccounts(): void {
    this.accounts.clear();
    this.accounts.set(lower(this.defaultAccount.email), this.defaultAccount);
    for (const t of this.baseTokenAccounts) this.accounts.set(lower(t.account.email), { ...t.account });
    this.tokenAccounts = [...this.baseTokenAccounts];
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
      spaces: url.searchParams.get('spaces'),
      status: res.status,
      at: typeof performance !== 'undefined' ? performance.now() : this.now(),
    });
    return res;
  }

  // ---------------------------------------------------------------- tokens and accounts

  /** A new token for `account`, valid `lifetimeMs` (default 3,600,000, as Google's), carrying drive.file and `scopes`. */
  issueToken(account: SimAccount = this.defaultAccount, lifetimeMs = 3_600_000, scopes: readonly string[] = []): string {
    const token = `sim-token-${++this.counter}-${Math.random().toString(36).slice(2, 12)}`;
    this.addToken(token, account, lifetimeMs, scopes);
    return token;
  }

  /** Accepts `token` for `account` from now on; `lifetimeMs` null means it never expires. It carries drive.file and `scopes`. */
  addToken(token: string, account: SimAccount = this.defaultAccount, lifetimeMs: number | null = null, scopes: readonly string[] = []): void {
    this.addAccount(account);
    this.tokens.set(token, { email: account.email, expiresAt: lifetimeMs === null ? null : this.now() + lifetimeMs });
    this.setTokenScopes(token, scopes);
  }

  /** The scopes `token` carries beyond drive.file become exactly `scopes` (prefix and pattern tokens too). */
  setTokenScopes(token: string, scopes: readonly string[]): void {
    const extra = new Set(scopes.filter((scope) => scope !== SIM_FILE_SCOPE && scope !== ''));
    if (extra.size > 0) this.tokenScopes.set(token, extra);
    else this.tokenScopes.delete(token);
  }

  /** Whether `token` is accepted and carries `scope` (drive.file: every accepted token). */
  tokenHasScope(token: string, scope: string): boolean {
    if (this.accountOfToken(token) === null) return false;
    return scope === SIM_FILE_SCOPE || this.tokenScopes.get(token)?.has(scope) === true;
  }

  /** The account declines `scope` (default drive.appdata) whenever asked from now on (on), or no longer (off). Until `reset()`. */
  declineScope(email: string, on = true, scope: string = SIM_APPDATA_SCOPE): void {
    if (on) this.declines.add(declineKey(email, scope));
    else this.declines.delete(declineKey(email, scope));
  }

  /** Whether the account declines `scope`. */
  declinesScope(email: string, scope: string = SIM_APPDATA_SCOPE): boolean {
    return this.declines.has(declineKey(email, scope));
  }

  /**
   * The user of `token`'s account answers a consent window for `scope`: unless the account declines it, the token
   * carries it from now on. What a Google Identity Services stand-in calls before it answers the page.
   */
  consent(token: string, scope: string = SIM_APPDATA_SCOPE): 'granted' | 'declined' | 'bad-token' {
    const email = this.accountOfToken(token);
    if (email === null) return 'bad-token';
    if (this.declinesScope(email, scope)) return 'declined';
    this.setTokenScopes(token, [...(this.tokenScopes.get(token) ?? []), scope]);
    return 'granted';
  }

  /** The files in the application data folder of `email`, oldest first (M4g). */
  appDataFiles(email: string): SimFileSnapshot[] {
    return [...this.files.values()].filter((f) => f.space === 'appDataFolder' && lower(f.owner) === lower(email)).sort((a, b) => a.seq - b.seq).map(snapshot);
  }

  /** Makes an account known (its display name shows in permissions and owners). */
  addAccount(account: SimAccount): void {
    this.accounts.set(lower(account.email), { ...account });
  }

  /** Every token starting with `prefix` belongs to `account`, never expiring, until `reset()`. */
  addTokenPrefix(prefix: string, account: SimAccount): void {
    this.addTokenAccount({ prefix, account });
  }

  /** Every token matching `pattern` belongs to `account`, never expiring, until `reset()`. */
  addTokenPattern(pattern: RegExp, account: SimAccount): void {
    this.addTokenAccount({ pattern, account });
  }

  private addTokenAccount(t: SimTokenAccount): void {
    const checked = checkTokenAccount(t);
    this.addAccount(checked.account);
    this.tokenAccounts.push(checked);
  }

  /** The account a token belongs to, or null (unknown, expired, revoked, or every token rejected). */
  accountOfToken(token: string): string | null {
    if (this.tokensRejected) return null;
    const record = this.tokens.get(token);
    if (record) return record.expiresAt !== null && this.now() >= record.expiresAt ? null : record.email;
    for (const t of this.tokenAccounts) {
      if (t.prefix !== undefined ? token.startsWith(t.prefix) && token.length > t.prefix.length : t.pattern?.test(token) === true) return t.account.email;
    }
    if (this.acceptTokenPattern && this.acceptTokenPattern.test(token)) return this.defaultAccount.email;
    return null;
  }

  /** The permission id Drive shows for this account, in every file and in about.get. */
  permissionIdFor(email: string): string {
    return simPermissionId(email);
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
    this.resetAccounts();
    this.notifications.length = 0;
    this.failures = [];
    this.down = false;
    this.tokensRejected = false;
    this.storageFull = false;
    this.interruptAfter = null;
    this.requests.length = 0;
    this.tokenScopes.clear();
    this.generatedIds.clear();
    this.usedIds.clear();
    this.declines = new Set(this.baseDeclines);
  }

  // ---------------------------------------------------------------- changes behind the app's back

  /** A file created by another device of the app (granted), or by another app (`appGranted: false`). */
  seedFile(spec: {
    name: string;
    bytes: Uint8Array;
    mimeType?: string;
    appProperties?: Record<string, string>;
    owner?: string;
    /** Whether the app holds a grant for the owner. Default true. */
    appGranted?: boolean;
    /** Further accounts the app holds a grant for (they still need a permission to see the file). */
    grantedTo?: readonly string[];
    /** 'appDataFolder': a file another device of the app put in the owner's hidden folder (M4g). */
    space?: SimSpace;
  }): SimFileSnapshot {
    const f = this.newFile(spec.owner ?? this.defaultAccount.email, {
      name: spec.name,
      mimeType: spec.mimeType ?? 'application/octet-stream',
      appProperties: { ...(spec.appProperties ?? {}) },
    }, spec.bytes.slice());
    if (spec.space === 'appDataFolder') f.space = 'appDataFolder';
    if (spec.appGranted === false) f.grants.clear();
    for (const email of spec.grantedTo ?? []) f.grants.add(lower(email));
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

  /**
   * The user removed the app's access to the file (for `email`, or for every account): it answers 404
   * to the app.
   */
  revokeAppGrant(id: string, email?: string): void {
    const f = this.mustExist(id);
    if (email === undefined) f.grants.clear();
    else f.grants.delete(lower(email));
  }

  /**
   * Shares the file with `email` as `role` in Drive, outside the app, or removes access with null.
   * Grants the app nothing: the account must still approve the file (`approve`). Use `setOwner` for owners.
   */
  setRole(id: string, email: string, role: Exclude<SimRole, 'owner'> | null): void {
    const f = this.mustExist(id);
    const key = lower(email);
    if (f.access.get(key) === 'owner') throw new Error('DriveSimulator: the owner\'s permission cannot be changed; use setOwner');
    if (role === null) f.access.delete(key);
    else f.access.set(key, role);
  }

  /** Ownership moves to `email` as in Drive: the old owner keeps the file as a writer. */
  setOwner(id: string, email: string): void {
    const f = this.mustExist(id);
    f.access.set(lower(f.owner), 'writer');
    f.access.set(lower(email), 'owner');
    f.owner = email;
  }

  /** The file's "Allow editors to change permissions and share" setting. Drive's default: on. */
  setWritersCanShare(id: string, on: boolean): void {
    this.mustExist(id).writersCanShare = on;
  }

  /**
   * The account approves the app for the file, as a pick in Google Picker does. Like Picker, it works
   * only for a file the account can access (Picker leaves others out of its view): false otherwise.
   */
  approve(id: string, email: string): boolean {
    const f = this.files.get(id);
    const key = lower(email);
    if (!f || !f.access.has(key)) return false;
    f.grants.add(key);
    return true;
  }

  /** The account opens the file with the app from Drive's "Open with" menu: grants it as `approve` does. */
  openWith(id: string, email: string): boolean {
    return this.approve(id, email);
  }

  /** `approve` for the account a token belongs to: what a Picker stand-in holding the page's token does. */
  approveWithToken(token: string, id: string): 'granted' | 'no-access' | 'bad-token' {
    const email = this.accountOfToken(token);
    if (email === null) return 'bad-token';
    return this.approve(id, email) ? 'granted' : 'no-access';
  }

  /** The permissions of a file, owner first, in the order they were made. */
  permissionsOf(id: string): SimPermission[] {
    const f = this.mustExist(id);
    return this.orderedAccess(f).map(([email, role]) => ({ id: simPermissionId(email), email, role }));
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
    if (path === '/drive/v3/files/generateIds') {
      if (req.method !== 'GET') throw methodNotAllowed();
      return this.generateIds(email, q);
    }
    const perms = /^\/drive\/v3\/files\/([^/]+)\/permissions(?:\/([^/]+))?$/.exec(path);
    if (perms) {
      const id = decodeURIComponent(perms[1] as string);
      const pid = perms[2] === undefined ? null : decodeURIComponent(perms[2]);
      // Files in the application data folder cannot be shared (M4g).
      if (this.files.get(id)?.space === 'appDataFolder' && this.visible(this.files.get(id) as FileRecord, email)) {
        throw new HttpError(403, 'notSupportedForAppDataFolderFiles', 'Method not supported for files within the Application Data folder.');
      }
      if (pid === null) {
        if (req.method === 'GET') return this.permissionsList(email, id, q);
        if (req.method === 'POST') return this.permissionsCreate(email, id, req, q);
        throw methodNotAllowed();
      }
      if (req.method === 'PATCH') return this.permissionsUpdate(email, id, pid, req, q);
      if (req.method === 'DELETE') return this.permissionsDelete(email, id, pid, req, q);
      if (req.method === 'GET') throw notSimulated('permissions.get');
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
    const email = this.accountOfToken(m[1] as string);
    if (email === null) throw invalid();
    this.requestToken = m[1] as string;
    return email;
  }

  // ---------------------------------------------------------------- reads

  private about(email: string, q: URLSearchParams): SimHttpResponse {
    const fields = q.get('fields');
    if (!fields) throw new HttpError(400, 'required', "The 'fields' parameter is required for this method.", { location: 'fields', locationType: 'parameter' });
    const account = this.accounts.get(lower(email)) ?? { email, name: null };
    const user: Record<string, unknown> = { kind: 'drive#user', emailAddress: account.email, me: true, permissionId: simPermissionId(account.email) };
    if (account.name !== null) user['displayName'] = account.name;
    return json(200, select({ kind: 'drive#about', user }, fields, fields, ABOUT_SCHEMA));
  }

  private generateIds(email: string, q: URLSearchParams): SimHttpResponse {
    checkParams(q, ['count', 'space', 'type', 'fields', ...SYSTEM_PARAMS]);
    const count = Number(q.get('count') ?? 10);
    if (!Number.isInteger(count) || count < 1 || count > 1000) throw badRequest('Invalid Value', 'count');
    const space = q.get('space') ?? 'drive';
    if (space !== 'drive' && space !== 'appDataFolder') throw badRequest('Invalid Value', 'space');
    const type = q.get('type') ?? 'files';
    if (type !== 'files' && type !== 'shortcuts') throw badRequest('Invalid Value', 'type');
    const ids = Array.from({ length: count }, () => this.newId(++this.counter));
    for (const id of ids) this.generatedIds.set(id, lower(email));
    return json(200, select({ kind: 'drive#generatedIds', space, ids }, q.get('fields'), 'kind,space,ids', GENERATED_IDS_SCHEMA));
  }

  /** The id a create asks for: 409 once used, 400 when Drive did not give it to this account. */
  private checkId(email: string, changes: Changes): string | undefined {
    const { id } = changes;
    if (id === undefined) return undefined;
    if (this.usedIds.has(id) || this.files.has(id)) throw new HttpError(409, 'fileIdInUse', 'A file already exists with the provided ID.');
    if (this.generatedIds.get(id) !== lower(email)) throw badRequest('The provided file ID is not usable.');
    return id;
  }

  private newId(seq: number): string {
    return `sim${seq.toString(36).padStart(6, '0')}${Math.random().toString(36).slice(2, 10)}`;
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
    const spaces = new Set((q.get('spaces') ?? 'drive').split(',').map((x) => x.trim()));
    for (const space of spaces) if (space !== 'drive' && space !== 'appDataFolder') throw badRequest('Invalid Value', 'spaces');
    if (spaces.has('appDataFolder')) this.requireAppData();
    const matching = [...this.files.values()].filter((f) => spaces.has(f.space) && this.visible(f, email) && predicate(f)).sort(compare);
    const page = matching.slice(offset, offset + pageSize);
    const body: Record<string, unknown> = { kind: 'drive#fileList', incompleteSearch: false, files: page.map((f) => this.resource(f, email)) };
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
    return json(200, select(this.resource(f, email), q.get('fields'), DEFAULT_FILE_FIELDS, FILE_SCHEMA));
  }

  // ---------------------------------------------------------------- permissions

  private permissionsList(email: string, id: string, q: URLSearchParams): SimHttpResponse {
    checkParams(q, PERMISSION_PARAMS.list);
    const fields = q.get('fields');
    validateSelection(parseFields(fields ?? DEFAULT_PERMISSION_LIST_FIELDS), PERMISSION_LIST_SCHEMA);
    const f = this.visibleFile(email, id);
    const role = f.access.get(lower(email));
    // "Can access detailed file permissions": owners and writers only.
    if (role !== 'owner' && role !== 'writer') throw insufficientPermissions(id);
    const sizeText = q.get('pageSize');
    const size = sizeText === null ? PERMISSION_PAGE_MAX : Number(sizeText);
    if (!Number.isInteger(size) || size < 1) throw badRequest('Invalid Value', 'pageSize');
    const pageSize = Math.min(size, PERMISSION_PAGE_MAX);
    let offset = 0;
    const token = q.get('pageToken');
    if (token !== null) {
      const m = /^p(\d+)$/.exec(token);
      if (!m) throw badRequest('Invalid Value', 'pageToken');
      offset = Number(m[1]);
    }
    const all = this.orderedAccess(f);
    const page = all.slice(offset, offset + pageSize).map(([e, r]) => this.permissionResource(e, r));
    const body: Record<string, unknown> = { kind: 'drive#permissionList', permissions: page };
    if (offset + pageSize < all.length) body['nextPageToken'] = `p${offset + pageSize}`;
    return json(200, select(body, fields, DEFAULT_PERMISSION_LIST_FIELDS, PERMISSION_LIST_SCHEMA));
  }

  private permissionsCreate(email: string, id: string, req: SimHttpRequest, q: URLSearchParams): SimHttpResponse {
    checkParams(q, PERMISSION_PARAMS.create);
    const fields = q.get('fields');
    validateSelection(parseFields(fields ?? DEFAULT_PERMISSION_FIELDS), PERMISSION_SCHEMA);
    const notifyText = q.get('sendNotificationEmail');
    if (notifyText !== null && notifyText !== 'true' && notifyText !== 'false') throw badRequest('Invalid Value', 'sendNotificationEmail');
    const notify = notifyText !== 'false';
    if (!notify && q.has('emailMessage')) {
      throw new HttpError(403, 'emailMessage', 'A custom message cannot be sent when email notifications are disabled.');
    }
    const body = parseJsonBody(req);
    const f = this.visibleFile(email, id);
    let type: unknown;
    let role: SimRole | null = null;
    let target: string | null = null;
    for (const [key, value] of Object.entries(body)) {
      if (PERMISSION_READ_ONLY.has(key)) throw fieldNotWritable(key);
      if (key === 'type') type = value;
      else if (key === 'role') role = checkRole(value, q);
      else if (key === 'emailAddress') {
        if (typeof value !== 'string' || !EMAIL.test(value)) throw new HttpError(400, 'invalidSharingRequest', 'Bad Request. User message: "The email address is not valid."');
        target = value;
      } else throw badRequest(`The simulator does not accept the permission field ${key}.`);
    }
    if (type === 'group' || type === 'domain' || type === 'anyone') throw notSimulated(`permissions of type ${type}`);
    if (type !== 'user') throw badRequest(type === undefined ? 'The permission type field is required.' : 'Invalid permission type.');
    if (role === null) throw badRequest('The permission role field is required.');
    if (target === null) throw new HttpError(400, 'invalidSharingRequest', 'Bad Request. User message: "An email address is required for a user permission."');
    if (!this.canShare(f, email)) throw insufficientPermissions(id);
    const key = lower(target);
    const existing = f.access.get(key);
    if (existing === 'owner') throw insufficientPermissions(id, "The owner's permission cannot be changed.");
    f.access.set(key, role);
    if (existing === undefined && notify) this.notifications.push({ fileId: id, from: lower(email), to: key, role });
    return json(200, select(this.permissionResource(key, role), fields, DEFAULT_PERMISSION_FIELDS, PERMISSION_SCHEMA));
  }

  private permissionsUpdate(email: string, id: string, pid: string, req: SimHttpRequest, q: URLSearchParams): SimHttpResponse {
    checkParams(q, PERMISSION_PARAMS.update);
    const fields = q.get('fields');
    validateSelection(parseFields(fields ?? DEFAULT_PERMISSION_FIELDS), PERMISSION_SCHEMA);
    const body = parseJsonBody(req);
    const f = this.visibleFile(email, id);
    let role: SimRole | null = null;
    for (const [key, value] of Object.entries(body)) {
      if (PERMISSION_READ_ONLY.has(key) || key === 'type' || key === 'emailAddress') throw fieldNotWritable(key);
      if (key === 'role') role = checkRole(value, q);
      else throw badRequest(`The simulator does not accept the permission field ${key}.`);
    }
    const target = this.permissionTarget(f, pid);
    if (!this.canShare(f, email)) throw insufficientPermissions(id);
    if (f.access.get(target) === 'owner' && role !== null) throw insufficientPermissions(id, "The owner's permission cannot be changed.");
    if (role !== null) f.access.set(target, role);
    return json(200, select(this.permissionResource(target, f.access.get(target) as SimRole), fields, DEFAULT_PERMISSION_FIELDS, PERMISSION_SCHEMA));
  }

  private permissionsDelete(email: string, id: string, pid: string, req: SimHttpRequest, q: URLSearchParams): SimHttpResponse {
    checkParams(q, PERMISSION_PARAMS.delete);
    if (req.body.length > 0) throw badRequest('The request body must be empty.');
    const f = this.visibleFile(email, id);
    const target = this.permissionTarget(f, pid);
    if (!this.canShare(f, email)) throw insufficientPermissions(id);
    if (f.access.get(target) === 'owner') throw insufficientPermissions(id, 'The owner of a file cannot be removed.');
    f.access.delete(target);
    return { status: 204, headers: {}, body: new Uint8Array(0) };
  }

  /** The lower-case address whose permission id is `pid` on this file, or 404. */
  private permissionTarget(f: FileRecord, pid: string): string {
    for (const email of f.access.keys()) if (simPermissionId(email) === pid) return email;
    throw new HttpError(404, 'notFound', `Permission not found: ${pid}.`, { location: 'permissionId', locationType: 'parameter' });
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
    if (f.space === 'appDataFolder' && changes.trashed !== undefined) throw new HttpError(403, 'notSupportedForAppDataFolderFiles', 'Files within the Application Data folder cannot be trashed.');
    if (changes.parents !== undefined) throw notSupportedInAppData(f.space, 'moving a file');
    const role = f.access.get(lower(email));
    if (role !== 'owner' && role !== 'writer') throw insufficientPermissions(id);
    if (changes.trashed !== undefined && role !== 'owner') throw insufficientPermissions(id);
    this.applyMetadata(f, changes);
    return json(200, select(this.resource(f, email), fields, DEFAULT_FILE_FIELDS, FILE_SCHEMA));
  }

  private uploadCreate(email: string, req: SimHttpRequest, url: URL): SimHttpResponse {
    const q = url.searchParams;
    const fields = q.get('fields');
    validateSelection(parseFields(fields ?? DEFAULT_FILE_FIELDS), FILE_SCHEMA);
    const uploadType = q.get('uploadType');
    if (uploadType === 'multipart') {
      const { metadata, mediaType, media } = parseMultipart(req.body, req.headers['content-type']);
      this.checkSimpleSize(media.length);
      const changes = checkWritable(metadata, true);
      const space = spaceOf(changes);
      if (space === 'appDataFolder') this.requireAppData();
      const id = this.checkId(email, changes);
      this.checkQuota(email, media.length, 0);
      const f = this.newFile(email, {
        name: changes.name ?? 'Untitled',
        mimeType: changes.mimeType ?? mediaType,
        appProperties: mergeProperties({}, changes.appProperties),
      }, media.slice(), id);
      f.space = space;
      if (changes.trashed) f.trashed = true;
      return json(200, select(this.resource(f, email), fields, DEFAULT_FILE_FIELDS, FILE_SCHEMA));
    }
    if (uploadType === 'media') {
      this.checkSimpleSize(req.body.length);
      this.checkQuota(email, req.body.length, 0);
      const f = this.newFile(email, { name: 'Untitled', mimeType: req.headers['content-type'] ?? 'application/octet-stream', appProperties: {} }, req.body.slice());
      return json(200, select(this.resource(f, email), fields, DEFAULT_FILE_FIELDS, FILE_SCHEMA));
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
      if (changes.parents !== undefined) throw notSupportedInAppData(f.space, 'moving a file');
      media = parsed.media;
    } else {
      media = req.body;
    }
    this.checkSimpleSize(media.length);
    this.checkQuota(email, media.length, f.bytes.length);
    this.applyMetadata(f, changes, false);
    this.writeContent(f, media.slice());
    return json(200, select(this.resource(f, email), fields, DEFAULT_FILE_FIELDS, FILE_SCHEMA));
  }

  private startSession(email: string, f: FileRecord | null, req: SimHttpRequest, url: URL): SimHttpResponse {
    let metadata: Record<string, unknown> | null = null;
    if (req.body.length > 0) {
      if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) {
        throw badRequest('A resumable session with metadata needs Content-Type application/json.');
      }
      metadata = parseJsonObject(req.body);
      const changes = checkWritable(metadata, !f);
      if (f && changes.parents !== undefined) throw notSupportedInAppData(f.space, 'moving a file');
      if (!f && spaceOf(changes) === 'appDataFolder') this.requireAppData();
      if (!f) this.checkId(email, changes);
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
    const changes = s.metadata ? checkWritable(s.metadata, s.kind === 'create') : {};
    if (s.kind === 'create') {
      const id = this.checkId(s.email, changes);
      this.checkQuota(s.email, bytes.length, 0);
      s.done = this.newFile(s.email, {
        name: changes.name ?? 'Untitled',
        mimeType: changes.mimeType ?? s.mediaType ?? 'application/octet-stream',
        appProperties: mergeProperties({}, changes.appProperties),
      }, bytes, id);
      s.done.space = spaceOf(changes);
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
    return json(200, select(this.resource(f, s.email), s.fields, DEFAULT_FILE_FIELDS, FILE_SCHEMA));
  }

  // ---------------------------------------------------------------- file rules

  private visible(f: FileRecord, email: string): boolean {
    const key = lower(email);
    // The hidden folder is its owner's and this app's: no drive.file grant, no sharing.
    if (f.space === 'appDataFolder') return lower(f.owner) === key;
    return f.grants.has(key) && f.access.has(key);
  }

  private visibleFile(email: string, id: string): FileRecord {
    const f = this.files.get(id);
    if (!f || !this.visible(f, email)) throw notFound(id);
    if (f.space === 'appDataFolder') this.requireAppData();
    return f;
  }

  /** The request's token must carry drive.appdata, else 403 as Google answers a token without a needed scope. */
  private requireAppData(): void {
    if (!this.tokenHasScope(this.requestToken, SIM_APPDATA_SCOPE)) {
      throw new HttpError(403, 'insufficientPermissions', 'Request had insufficient authentication scopes.');
    }
  }

  private writableFile(email: string, id: string): FileRecord {
    const f = this.visibleFile(email, id);
    const role = f.access.get(lower(email));
    if (role !== 'owner' && role !== 'writer') throw insufficientPermissions(id);
    return f;
  }

  /** Whether this account may change who the file is shared with: its owner, or a writer while writersCanShare. */
  private canShare(f: FileRecord, email: string): boolean {
    const role = f.access.get(lower(email));
    return role === 'owner' || (role === 'writer' && f.writersCanShare);
  }

  /** The file's permissions, owner first, then in the order they were made. */
  private orderedAccess(f: FileRecord): [string, SimRole][] {
    const all = [...f.access.entries()];
    return [...all.filter(([, r]) => r === 'owner'), ...all.filter(([, r]) => r !== 'owner')];
  }

  /** The File resource as `email` sees it: capabilities and owners depend on who asks. */
  private resource(f: FileRecord, email: string): Record<string, unknown> {
    const role = f.access.get(lower(email));
    const edit = role === 'owner' || role === 'writer';
    const out = baseResource(f);
    out['capabilities'] = {
      canEdit: edit,
      canModifyContent: edit,
      canShare: this.canShare(f, email),
      canComment: edit || role === 'commenter',
      canReadRevisions: edit,
    };
    const ownerAccount = this.accounts.get(lower(f.owner));
    const ownerUser: Record<string, unknown> = { kind: 'drive#user', emailAddress: f.owner, permissionId: simPermissionId(f.owner), me: lower(f.owner) === lower(email) };
    if (ownerAccount?.name) ownerUser['displayName'] = ownerAccount.name;
    out['owners'] = [ownerUser];
    out['ownedByMe'] = role === 'owner';
    out['shared'] = f.access.size > 1;
    out['writersCanShare'] = f.writersCanShare;
    return out;
  }

  /** One permission as the Permission resource. */
  private permissionResource(email: string, role: SimRole): Record<string, unknown> {
    const account = this.accounts.get(email);
    const out: Record<string, unknown> = { kind: 'drive#permission', id: simPermissionId(email), type: 'user', emailAddress: email, role, deleted: false };
    if (account?.name) out['displayName'] = account.name;
    return out;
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

  private newFile(owner: string, meta: { name: string; mimeType: string; appProperties: Record<string, string> }, bytes: Uint8Array, id?: string): FileRecord {
    const now = this.now();
    const seq = ++this.counter;
    const f: FileRecord = {
      id: id ?? this.newId(seq),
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
      access: new Map([[lower(owner), 'owner']]),
      grants: new Set([lower(owner)]),
      writersCanShare: true,
      space: 'drive',
      seq,
    };
    this.files.set(f.id, f);
    this.usedIds.add(f.id);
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
  /** Create only: an id from files.generateIds. */
  id?: string;
  name?: string;
  mimeType?: string;
  appProperties?: Record<string, string | null>;
  trashed?: boolean;
  /** Only ['appDataFolder'] is simulated (M4g). */
  parents?: string[];
}

const READ_ONLY_FIELDS = new Set(['kind', 'id', 'size', 'headRevisionId', 'version', 'createdTime', 'md5Checksum', 'explicitlyTrashed']);

/** The writable metadata the adapter uses. A read-only field is 403 fieldNotWritable; anything else unknown is 400. `id` is writable in a create. */
function checkWritable(meta: Record<string, unknown>, create = false): Changes {
  const out: Changes = {};
  for (const [key, value] of Object.entries(meta)) {
    if (create && key === 'id') {
      if (typeof value !== 'string' || value === '') throw badRequest('Invalid value for id.');
      out.id = value;
      continue;
    }
    if (READ_ONLY_FIELDS.has(key)) throw new HttpError(403, 'fieldNotWritable', `The resource body includes fields which are not directly writable: ${key}.`);
    if (key === 'name' || key === 'mimeType') {
      if (typeof value !== 'string') throw badRequest(`Invalid value for ${key}.`);
      out[key] = value;
    } else if (key === 'trashed') {
      if (typeof value !== 'boolean') throw badRequest('Invalid value for trashed.');
      out.trashed = value;
    } else if (key === 'parents') {
      if (!Array.isArray(value) || !value.every((x) => typeof x === 'string')) throw badRequest('Invalid value for parents.');
      if (value.length !== 1 || value[0] !== 'appDataFolder') throw notSimulated('parents other than [appDataFolder]');
      out.parents = value as string[];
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

function baseResource(f: FileRecord): Record<string, unknown> {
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
    appGranted: f.grants.has(lower(f.owner)),
    grantedTo: [...f.grants],
    writersCanShare: f.writersCanShare,
    space: f.space,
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

/** The space a created file goes to, from its `parents`. */
function spaceOf(changes: Changes): SimSpace {
  return changes.parents?.[0] === 'appDataFolder' ? 'appDataFolder' : 'drive';
}

/** A call the application data folder refuses (moving one of its files); elsewhere not simulated. */
function notSupportedInAppData(space: SimSpace, what: string): HttpError {
  return space === 'appDataFolder' ? new HttpError(403, 'notSupportedForAppDataFolderFiles', 'Method not supported for files within the Application Data folder.') : notSimulated(what);
}

function declineKey(email: string, scope: string): string {
  return `${lower(email)} ${scope}`;
}

function insufficientPermissions(id: string, message = `The user does not have sufficient permissions for file ${id}.`): HttpError {
  return new HttpError(403, 'insufficientFilePermissions', message);
}

function checkParams(q: URLSearchParams, allowed: readonly string[]): void {
  for (const key of q.keys()) if (!allowed.includes(key)) throw badRequest(`Unknown parameter ${key}.`, key);
}

function parseJsonBody(req: SimHttpRequest): Record<string, unknown> {
  if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) throw badRequest('The request needs a JSON body with Content-Type application/json.');
  return parseJsonObject(req.body);
}

/** A role a permission may be given here: reader, commenter, writer; owner only with transferOwnership. */
function checkRole(value: unknown, q: URLSearchParams): SimRole {
  if (value === 'owner') {
    if (q.get('transferOwnership') !== 'true') {
      throw new HttpError(403, 'forbidden', 'The transferOwnership parameter must be enabled when the permission role is owner.');
    }
    throw notSimulated('ownership transfer');
  }
  if (value === 'organizer' || value === 'fileOrganizer') throw new HttpError(400, 'invalidSharingRequest', `The role ${value} exists only in shared drives.`);
  if (typeof value !== 'string' || !ROLES.includes(value)) throw badRequest('Invalid permission role.');
  return value as SimRole;
}

function fieldNotWritable(key: string): HttpError {
  return new HttpError(403, 'fieldNotWritable', `The resource body includes fields which are not directly writable: ${key}.`);
}

function checkTokenAccount(t: SimTokenAccount): SimTokenAccount {
  if ((t.prefix === undefined) === (t.pattern === undefined)) throw new Error('DriveSimulator: a token account needs exactly one of prefix and pattern');
  if (t.prefix === '') throw new Error('DriveSimulator: an empty token prefix would accept every token');
  return { ...t, account: { ...t.account } };
}

function methodNotAllowed(): HttpError {
  return new HttpError(405, 'methodNotAllowed', 'Method Not Allowed');
}

function notSimulated(what: string): HttpError {
  return new HttpError(501, 'notImplemented', `The Drive simulator does not implement ${what}; the adapter does not use it.`);
}
