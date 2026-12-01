import { AuthCancelledError, AuthSupersededError, PersonalAccessError, PersonalDataNewerError, RemoteNetworkError, type PersonalRemotePort } from '@core/application';
import { EMPTY_PERSONAL_DATA, PERSONAL_DATA_FORMAT, parsePersonalData, personalDataDocument, personalDataFormat, type PersonalData } from '@core/domain';
import type { GoogleAuth } from './auth';
import { SIMPLE_UPLOAD_MAX_BYTES } from './drive';
import { DEFAULT_RETRY_DELAYS_MS, driveRequest, isRecord, operation, readJson, type DriveErrorInfo, type FetchLike, type HttpContext, type OperationContext } from './http';

export const DRIVE_APPDATA_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
export const PERSONAL_FILE_NAME = 'openleaf-personal.json';
const PERSONAL_MIME_TYPE = 'application/json';
const FIELDS = 'id,createdTime,headRevisionId,size';
const READ_ATTEMPTS = 3;

export type PersonalRemoteAuth = Pick<GoogleAuth, 'getState' | 'onState' | 'signIn' | 'prepare' | 'signOut' | 'token' | 'grantScope' | 'hasScope' | 'askAtSignIn'>;

export interface DrivePersonalRemoteOptions {
  auth: PersonalRemoteAuth;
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

  const mapError = (info: DriveErrorInfo): Error | null =>
    info.status === 403 && (info.reason === 'insufficientPermissions' || info.reason === 'insufficientScopes' || info.reason === 'ACCESS_TOKEN_SCOPE_INSUFFICIENT')
      ? new PersonalAccessError(`Google Drive refused the app's hidden folder (${info.status} ${info.reason}): the permission is missing`)
      : null;

  function mustBeGranted(op: string): void {
    if (!auth.hasScope(DRIVE_APPDATA_SCOPE)) throw new PersonalAccessError(`${op}: the permission for the app's hidden folder in Google Drive was not given`);
  }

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
      } catch {}
      if (personalDataFormat(json) > PERSONAL_DATA_FORMAT) throw new PersonalDataNewerError('read: the document in Google Drive was written by a newer version of the app');
      return { data: json === null ? EMPTY_PERSONAL_DATA : parsePersonalData(json), revision: `${found.id}@${after.revision}` };
    }
    throw new RemoteNetworkError('read: the document kept changing in Google Drive while it was read');
  }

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
        retryServerErrors: false,
        mapError,
      });
      const json = await readJson('write', res);
      const created = info(json) ?? (await meta(ctx, 'write', String(json['id'])));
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
        if (error instanceof AuthSupersededError) return 'ended';
        if (error instanceof AuthCancelledError) return 'declined';
        throw error;
      }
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
