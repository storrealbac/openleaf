import { AuthCancelledError, AuthSupersededError, PersonalAccessError, PersonalDataNewerError, RemoteNetworkError, type PersonalRemotePort } from '@core/application';
import { EMPTY_PERSONAL_DATA, PERSONAL_DATA_FORMAT, parsePersonalData, personalDataDocument, personalDataFormat, type PersonalData } from '@core/domain';
import type { GoogleAuth } from './auth';
import { SIMPLE_UPLOAD_MAX_BYTES } from './drive';
import { DEFAULT_RETRY_DELAYS_MS, driveRequest, isRecord, operation, readJson, type DriveErrorInfo, type FetchLike, type HttpContext, type OperationContext } from './http';

/*
 * PersonalRemotePort on Drive's application data folder: one person's own data (tags, archived,
 * trashed, left projects, personal words) in one small JSON file that only this app sees.
 *
 * Google's documentation, read 2026-11-30:
 * - Store application-specific data, https://developers.google.com/workspace/drive/api/guides/appdata :
 *   scope `https://www.googleapis.com/auth/drive.appdata` ("non-sensitive"); create with
 *   `parents: ['appDataFolder']`; list with `spaces=appDataFolder`; the folder is hidden from the user and other apps;
 *   its files cannot be shared, trashed or moved to another space (`notSupportedForAppDataFolderFiles`), so this
 *   adapter never tries: nothing is ever trashed or deleted here.
 * - files.list (q, spaces, orderBy, fields): https://developers.google.com/workspace/drive/api/reference/rest/v3/files/list
 * - files.create (uploadType=multipart): https://developers.google.com/workspace/drive/api/reference/rest/v3/files/create
 * - files.update (PATCH /upload/drive/v3/files/{id}?uploadType=media):
 *   https://developers.google.com/workspace/drive/api/reference/rest/v3/files/update
 * - files.get (metadata, and `alt=media` for the content): https://developers.google.com/workspace/drive/api/reference/rest/v3/files/get
 * - File resource (headRevisionId, version, createdTime): https://developers.google.com/workspace/drive/api/reference/rest/v3/files
 * - Use the token model, https://developers.google.com/identity/oauth2/web/guides/use-token-model : more scopes later
 *   through `requestAccessToken` with a `scope` override; "check that the user has approved the requested scopes
 *   using hasGrantedAllScopes() or hasGrantedAnyScope()" (users may refuse single scopes: granular consent). The
 *   adapter asks through GoogleAuth.grantScope (drive.file + the kept scopes + drive.appdata,
 *   include_granted_scopes false, like the sign-in) and reads the answer's `scope`, the field hasGrantedAllScopes
 *   reads. Closing the window (popup_closed) or unticking the scope rejects grantScope with AuthCancelledError:
 *   request() answers 'declined'. A sign-out, another sign-in or a later window rejects it with AuthSupersededError:
 *   'ended', since nobody answered.
 *
 * The revision check: Drive has no conditional write, so write() reads the file's `headRevisionId` and compares it with
 * the one the caller read, right before the upload, as the project file does (drive.ts update). headRevisionId, not
 * `version`: version "increases every time any change is made to the file" (metadata too), and headRevisionId changes
 * only with the content, which is what the caller merged; and the simulator models it as the project file uses it.
 * Not an ETag: Drive v3 documents no If-Match on files.update. The gap between the check and the write is a few
 * milliseconds (two devices of one person writing within it is the only loss, and the same window exists for the
 * project file). The revision handed out is `<file id>@<headRevisionId>`, so the file read is the file written.
 *
 * One file, found by name: `openleaf-personal.json`, listed with `spaces=appDataFolder`, `trashed = false`, ordered
 * by createdTime. Two devices that both found none may both create one: the oldest (createdTime, then id) is THE
 * file, the same on every device, and nothing is ever removed. A write that created a file which is not the oldest
 * answers saved false, so the caller reads the oldest and merges again; the other file stays, unused.
 *
 * No request to the folder is sent before the token carries drive.appdata (granted()); read and write reject with
 * PersonalAccessError instead. A 403 for a missing scope (the user took it back) is PersonalAccessError too.
 */

export const DRIVE_APPDATA_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
export const PERSONAL_FILE_NAME = 'openleaf-personal.json';
const PERSONAL_MIME_TYPE = 'application/json';
const FIELDS = 'id,createdTime,headRevisionId,size';
/** How often a read starts again when the file changes between its metadata and its content. */
const READ_ATTEMPTS = 3;

/** The part of GoogleAuth this adapter uses. */
export type PersonalRemoteAuth = Pick<GoogleAuth, 'getState' | 'onState' | 'signIn' | 'prepare' | 'signOut' | 'token' | 'grantScope' | 'hasScope' | 'askAtSignIn'>;

export interface DrivePersonalRemoteOptions {
  auth: PersonalRemoteAuth;
  /** Default Google's (https://www.googleapis.com). Tests point it at the Drive simulator. */
  baseUrl?: string;
  fetch?: FetchLike;
  retryDelaysMs?: readonly number[];
  random?: () => number;
}

interface FileInfo { id: string; createdAt: number; revision: string }

export function createDrivePersonalRemote(opts: DrivePersonalRemoteOptions): PersonalRemotePort {
  const base = (opts.baseUrl ?? 'https://www.googleapis.com').replace(/\/+$/, '');
  const drive = `${base}/drive/v3`;
  const upload = `${base}/upload/drive/v3`;
  const http: HttpContext = {
    auth: opts.auth,
    fetch: opts.fetch ?? ((input, init) => globalThis.fetch(input, init)),
    retryDelaysMs: opts.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS,
    random: opts.random ?? Math.random,
  };
  const auth = opts.auth;

  /** A missing scope (403 insufficientPermissions / insufficientScopes) is the port's PersonalAccessError. */
  const mapError = (info: DriveErrorInfo): Error | null =>
    info.status === 403 && (info.reason === 'insufficientPermissions' || info.reason === 'insufficientScopes' || info.reason === 'ACCESS_TOKEN_SCOPE_INSUFFICIENT')
      ? new PersonalAccessError(`Google Drive refused the app's hidden folder (${info.status} ${info.reason}): the permission is missing`)
      : null;

  function mustBeGranted(op: string): void {
    // Never a request to the folder before the permission: the simulator would see it, and Google would refuse it.
    if (!auth.hasScope(DRIVE_APPDATA_SCOPE)) throw new PersonalAccessError(`${op}: the permission for the app's hidden folder in Google Drive was not given`);
  }

  /** files.list in the folder: every file of that name, oldest first (createdTime, then id). */
  async function files(ctx: OperationContext, op: string): Promise<FileInfo[]> {
    const params = new URLSearchParams({
      spaces: 'appDataFolder',
      q: `name = '${PERSONAL_FILE_NAME}' and trashed = false`,
      orderBy: 'createdTime',
      pageSize: '10',
      fields: `files(${FIELDS})`,
    });
    const res = await driveRequest(ctx, { op, method: 'GET', url: `${drive}/files?${params}`, retryRateLimit: true, retryServerErrors: true, mapError });
    const json = await readJson(op, res);
    const list = Array.isArray(json['files']) ? (json['files'] as unknown[]) : [];
    return list
      .map((f) => (isRecord(f) ? info(f) : null))
      .filter((f): f is FileInfo => f !== null)
      .sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  async function meta(ctx: OperationContext, op: string, id: string): Promise<FileInfo> {
    const res = await driveRequest(ctx, { op, method: 'GET', url: `${drive}/files/${encodeURIComponent(id)}?${new URLSearchParams({ fields: FIELDS })}`, retryRateLimit: true, retryServerErrors: true, mapError });
    const f = info(await readJson(op, res));
    if (!f) throw new Error(`${op}: Google Drive's answer lacks a file field (id, createdTime or headRevisionId)`);
    return f;
  }

  function body(data: PersonalData): string {
    const text = JSON.stringify(personalDataDocument(parsePersonalData(data)));
    if (new TextEncoder().encode(text).length > SIMPLE_UPLOAD_MAX_BYTES) throw new Error('write: the personal data is larger than one simple upload');
    return text;
  }

  /** PersonalRemotePort.read, in one operation. */
  async function read(ctx: OperationContext): ReturnType<PersonalRemotePort['read']> {
    mustBeGranted('read');
    const found = (await files(ctx, 'read'))[0];
    if (!found) return null;
    for (let attempt = 0; attempt < READ_ATTEMPTS; attempt++) {
      const before = attempt === 0 ? found : await meta(ctx, 'read', found.id);
      const res = await driveRequest(ctx, { op: 'read', method: 'GET', url: `${drive}/files/${encodeURIComponent(found.id)}?alt=media`, retryRateLimit: true, retryServerErrors: true, mapError });
      let text: string;
      try {
        text = await res.text();
      } catch {
        throw new RemoteNetworkError('read: the connection to Google Drive broke during the read');
      }
      const after = await meta(ctx, 'read', found.id);
      if (after.revision !== before.revision) continue;
      let json: unknown = null;
      try {
        json = JSON.parse(text);
      } catch {
        // Not JSON (cut short, or written by something else): read as empty; the next write replaces it.
      }
      if (personalDataFormat(json) > PERSONAL_DATA_FORMAT) throw new PersonalDataNewerError('read: the document in Google Drive was written by a newer version of the app');
      return { data: json === null ? EMPTY_PERSONAL_DATA : parsePersonalData(json), revision: `${found.id}@${after.revision}` };
    }
    throw new RemoteNetworkError('read: the document kept changing in Google Drive while it was read');
  }

  /** PersonalRemotePort.write, in one operation. */
  async function write(ctx: OperationContext, data: PersonalData, expectedRevision: string | null): ReturnType<PersonalRemotePort['write']> {
    mustBeGranted('write');
    const text = body(data);
    const all = await files(ctx, 'write');
    const oldest = all[0];
    if (expectedRevision === null) {
      if (oldest) return { saved: false, revision: `${oldest.id}@${oldest.revision}` };
      const boundary = `personal${Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('')}`;
      const metadata = { name: PERSONAL_FILE_NAME, mimeType: PERSONAL_MIME_TYPE, parents: ['appDataFolder'] };
      const res = await driveRequest(ctx, {
        op: 'write',
        method: 'POST',
        url: `${upload}/files?${new URLSearchParams({ uploadType: 'multipart', fields: FIELDS })}`,
        headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
        body: `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${PERSONAL_MIME_TYPE}\r\n\r\n${text}\r\n--${boundary}--`,
        retryRateLimit: true,
        // A repeated create after a server error could leave two files.
        retryServerErrors: false,
        mapError,
      });
      const json = await readJson('write', res);
      const created = info(json) ?? (await meta(ctx, 'write', String(json['id'])));
      // Another device created one at the same moment: the oldest is the file; ours stays unused, and the caller reads again.
      const first = (await files(ctx, 'write'))[0];
      if (first && first.id !== created.id) return { saved: false, revision: `${first.id}@${first.revision}` };
      return { saved: true, revision: `${created.id}@${created.revision}` };
    }
    const at = expectedRevision.indexOf('@');
    const id = at > 0 ? expectedRevision.slice(0, at) : '';
    if (!oldest || oldest.id !== id) return { saved: false, revision: oldest ? `${oldest.id}@${oldest.revision}` : '' };
    const current = await meta(ctx, 'write', oldest.id);
    if (`${current.id}@${current.revision}` !== expectedRevision) return { saved: false, revision: `${current.id}@${current.revision}` };
    const res = await driveRequest(ctx, {
      op: 'write',
      method: 'PATCH',
      url: `${upload}/files/${encodeURIComponent(oldest.id)}?${new URLSearchParams({ uploadType: 'media', fields: FIELDS })}`,
      headers: { 'Content-Type': PERSONAL_MIME_TYPE },
      body: text,
      // Retrying would widen the gap between the check and the write: the caller syncs again instead.
      retryRateLimit: false,
      retryServerErrors: false,
      mapError,
    });
    const written = info(await readJson('write', res)) ?? (await meta(ctx, 'write', oldest.id));
    return { saved: true, revision: `${written.id}@${written.revision}` };
  }

  return {
    granted: () => auth.hasScope(DRIVE_APPDATA_SCOPE),

    async request() {
      if (auth.hasScope(DRIVE_APPDATA_SCOPE)) return 'granted';
      try {
        await auth.grantScope(DRIVE_APPDATA_SCOPE);
      } catch (error) {
        // Ended by something else than an answer, a kind of AuthCancelledError, so first.
        if (error instanceof AuthSupersededError) return 'ended';
        // The window closed, access_denied, or the scope unticked: declined. Other failures (not signed in,
        // the window could not open, another account answered in it) are passed on.
        if (error instanceof AuthCancelledError) return 'declined';
        throw error;
      }
      // grantScope gave it: a session without it by now is another one, or none.
      return auth.hasScope(DRIVE_APPDATA_SCOPE) ? 'granted' : 'ended';
    },

    read: () => operation(http, read),

    write: (data, expectedRevision) => operation(http, (ctx) => write(ctx, data, expectedRevision)),

    askAtSignIn(on) {
      auth.askAtSignIn(DRIVE_APPDATA_SCOPE, on);
    },
  };
}

function info(f: Record<string, unknown>): FileInfo | null {
  const { id, createdTime, headRevisionId } = f;
  if (typeof id !== 'string' || typeof headRevisionId !== 'string') return null;
  const createdAt = typeof createdTime === 'string' ? Date.parse(createdTime) : Number.NaN;
  return { id, createdAt: Number.isFinite(createdAt) ? createdAt : 0, revision: headRevisionId };
}
