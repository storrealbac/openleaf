import { RemoteAuthError, RemoteNetworkError, RemoteNotFoundError, RemoteQuotaError, ownerOf, type AuthPort, type RemoteOwner, type RemoteProjectMeta, type RemoteProjectStorePort } from '@core/application';
import { DEFAULT_RETRY_DELAYS_MS, RateLimitedError, backoff, driveRequest, isRecord, operation, readJson, type DriveRequest, type FetchLike, type HttpContext, type OperationContext } from './http';

/*
 * RemoteProjectStorePort on the Drive v3 REST API over fetch. Every call below was checked against
 * Google's documentation on 2026-11-29; the URL is beside each one. The calls the M0 spike made against
 * real Drive (spikes/drive-share/web/main.js, RESULT.md) are the same forms: multipart create, media
 * update, headRevisionId compared before a write.
 *
 * The file in Drive: name `<project name>.texproj`, MIME type application/vnd.texproj+zip,
 * appProperties { kind: 'texproj', format: '1' }.
 */

export const GOOGLE_API_ORIGIN = 'https://www.googleapis.com';
export const PROJECT_MIME_TYPE = 'application/vnd.texproj+zip';
export const PROJECT_EXTENSION = '.texproj';
export const PROJECT_APP_PROPERTIES: Readonly<Record<string, string>> = { kind: 'texproj', format: '1' };
/**
 * Largest file sent by multipart or media upload. Google: "a small file (5 MB or less)"; larger files
 * go through the resumable method. https://developers.google.com/workspace/drive/api/guides/manage-uploads
 */
export const SIMPLE_UPLOAD_MAX_BYTES = 5 * 1024 * 1024;

/**
 * The File fields every call asks for. https://developers.google.com/workspace/drive/api/guides/fields-parameter
 * capabilities.canEdit: "Whether the current user can edit this file" (false for a reader or a commenter).
 * https://developers.google.com/workspace/drive/api/reference/rest/v3/files
 */
/*
 * M4g, read 2026-11-30. The owner, for the project list ("Yours" / "Shared with you" and the owner's name):
 *   owners: "The owner of this file." ownedByMe: "Whether the user owns the file." Neither "is populated for
 *   items in shared drives" (there the owner is null). https://developers.google.com/workspace/drive/api/reference/rest/v3/files
 *   User.displayName: "A plain text displayable name for this user"; User.me: "Whether this user is the
 *   requesting user". https://developers.google.com/workspace/drive/api/reference/rest/v3/User
 * No emailAddress is asked for: the app shows a name only.
 * files.list https://developers.google.com/workspace/drive/api/reference/rest/v3/files/list
 * files.get https://developers.google.com/workspace/drive/api/reference/rest/v3/files/get
 * files.update https://developers.google.com/workspace/drive/api/reference/rest/v3/files/update
 * files.generateIds https://developers.google.com/workspace/drive/api/reference/rest/v3/files/generateIds
 */
const FILE_FIELDS = 'id,name,modifiedTime,headRevisionId,size,trashed,capabilities(canEdit),owners(displayName,me),ownedByMe';
/** How often download re-reads when the file changes between its metadata and its content. */
const DOWNLOAD_ATTEMPTS = 3;
/** Resumable PUT rounds (each a send, or a status query after a failure) before giving up. */
const UPLOAD_ROUNDS = 6;
const LIST_PAGES_MAX = 100;

/** Drive answered 409 to a create with an id: a file with it exists. */
class FileIdInUseError extends Error {}
/** Drive answered 400 to a create with an id: the request was refused, and nothing was made. */
class FileIdRefusedError extends Error {}

export interface DriveStoreOptions {
  auth: AuthPort;
  /** Default: Google's (https://www.googleapis.com). Tests and end-to-end runs point it at the Drive simulator. */
  baseUrl?: string;
  /** Default: the global fetch. Browser tests pass the simulator's. */
  fetch?: FetchLike;
  /** Waits before each retry of a rate-limited answer, before jitter. Default [1000, 2000, 4000]. */
  retryDelaysMs?: readonly number[];
  /** Jitter source in [0, 1). Default Math.random. */
  random?: () => number;
}

export function createDriveStore(opts: DriveStoreOptions): RemoteProjectStorePort {
  const base = (opts.baseUrl ?? GOOGLE_API_ORIGIN).replace(/\/+$/, '');
  const ctx: HttpContext = {
    auth: opts.auth,
    fetch: opts.fetch ?? ((input, init) => globalThis.fetch(input, init)),
    retryDelaysMs: opts.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS,
    random: opts.random ?? Math.random,
  };
  /** Each call is one operation, tied to the account signed in when it starts. */
  const asOperation = <T>(call: (store: Required<RemoteProjectStorePort>) => Promise<T>): Promise<T> => operation(ctx, (bound) => call(storeCalls(bound, base)));
  return {
    list: () => asOperation((store) => store.list()),
    download: (remoteId) => asOperation((store) => store.download(remoteId)),
    newFileId: () => asOperation((store) => store.newFileId()),
    create: (name, bytes, id) => asOperation((store) => store.create(name, bytes, id)),
    update: (remoteId, bytes, expectedRevision) => asOperation((store) => store.update(remoteId, bytes, expectedRevision)),
    rename: (remoteId, name) => asOperation((store) => store.rename(remoteId, name)),
    trash: (remoteId) => asOperation((store) => store.trash(remoteId)),
  };
}

/** The store's calls, on the context of one operation. */
function storeCalls(ctx: OperationContext, base: string): Required<RemoteProjectStorePort> {
  const drive = `${base}/drive/v3`;
  const upload = `${base}/upload/drive/v3`;
  const uploadOrigin = new URL(upload).origin;
  const fileUrl = (id: string, params: Record<string, string>): string => `${drive}/files/${encodeURIComponent(id)}?${new URLSearchParams(params)}`;

  /** files.get, metadata. https://developers.google.com/workspace/drive/api/reference/rest/v3/files/get */
  async function getMeta(op: string, id: string): Promise<RemoteProjectMeta> {
    const res = await driveRequest(ctx, { op, method: 'GET', url: fileUrl(id, { fields: FILE_FIELDS }), retryRateLimit: true, retryServerErrors: true });
    const json = await readJson(op, res);
    // A trashed file is still returned by files.get, with trashed: true.
    // https://developers.google.com/workspace/drive/api/guides/delete
    if (json['trashed'] === true) throw new RemoteNotFoundError(`${op}: the file is in the Google Drive trash`);
    return toMeta(op, json);
  }

  /**
   * Resumable session start: POST (create) or PATCH (update) with uploadType=resumable; the session
   * URI comes back in Location. https://developers.google.com/workspace/drive/api/guides/manage-uploads
   */
  async function startSession(op: string, method: 'POST' | 'PATCH', url: string, size: number, metadata: Record<string, unknown> | null, mapError?: DriveRequest['mapError']): Promise<string> {
    const headers: Record<string, string> = { 'X-Upload-Content-Type': PROJECT_MIME_TYPE, 'X-Upload-Content-Length': String(size) };
    if (metadata) headers['Content-Type'] = 'application/json; charset=UTF-8';
    const res = await driveRequest(ctx, {
      op,
      method,
      url,
      headers,
      ...(metadata ? { body: JSON.stringify(metadata) } : {}),
      retryRateLimit: true,
      retryServerErrors: true,
      ...(mapError ? { mapError } : {}),
    });
    const location = res.headers.get('Location');
    if (!location) throw new Error(`${op}: Google Drive started an upload without a session address`);
    // The token is only ever sent to the Drive origin.
    if (new URL(location, upload).origin !== uploadOrigin) throw new Error(`${op}: Google Drive gave an upload address on another origin`);
    return new URL(location, upload).toString();
  }

  /**
   * Sends the bytes to a resumable session: one PUT of the whole file; on 308 (stored only in part)
   * the rest from the byte after `Range`, with Content-Range; on a 5xx, an empty PUT with
   * `Content-Range: bytes STAR/total` (STAR being *) to learn where to go on.
   * https://developers.google.com/workspace/drive/api/guides/manage-uploads
   */
  async function sendToSession(op: string, location: string, bytes: Uint8Array<ArrayBuffer>, mapError?: DriveRequest['mapError']): Promise<Record<string, unknown>> {
    const total = bytes.length;
    const pass = [308, 500, 502, 503, 504] as const;
    let offset = 0;
    for (let round = 0; round < UPLOAD_ROUNDS; round++) {
      const res = await driveRequest(ctx, {
        op,
        method: 'PUT',
        url: location,
        headers: offset === 0 ? {} : { 'Content-Range': `bytes ${offset}-${total - 1}/${total}` },
        body: new Blob([bytes.subarray(offset)]),
        retryRateLimit: true,
        retryServerErrors: false,
        pass,
        ...(mapError ? { mapError } : {}),
      });
      if (res.ok) return readJson(op, res);
      if (res.status === 308) {
        offset = nextOffset(res);
        continue;
      }
      await backoff(ctx, round);
      const status = await driveRequest(ctx, {
        op,
        method: 'PUT',
        url: location,
        headers: { 'Content-Range': `bytes */${total}` },
        retryRateLimit: true,
        retryServerErrors: false,
        pass,
        ...(mapError ? { mapError } : {}),
      });
      if (status.ok) return readJson(op, status);
      if (status.status === 308) {
        offset = nextOffset(status);
        continue;
      }
      throw new RemoteNetworkError(`${op}: Google Drive kept failing during the upload (${status.status})`);
    }
    throw new RemoteNetworkError(`${op}: the upload to Google Drive did not complete`);
  }

  /** files.create. `repeatable`: its metadata names an id, so a repeated request makes no second file (409 instead). */
  async function makeFile(bytes: Uint8Array<ArrayBuffer>, metadata: Record<string, unknown>, repeatable: boolean): Promise<RemoteProjectMeta> {
    const inUse: DriveRequest['mapError'] = (info) => {
      if (repeatable && info.status === 409) return new FileIdInUseError('create: a file with this id exists');
      if (repeatable && info.status === 400) return new FileIdRefusedError('create: Google Drive refused the request with an id');
      return null;
    };
    const params = new URLSearchParams({ fields: FILE_FIELDS });
    if (bytes.length > SIMPLE_UPLOAD_MAX_BYTES) {
      params.set('uploadType', 'resumable');
      const location = await startSession('create', 'POST', `${upload}/files?${params}`, bytes.length, metadata, inUse);
      return metaFrom('create', await sendToSession('create', location, bytes, inUse));
    }
    params.set('uploadType', 'multipart');
    const boundary = newBoundary();
    const body = new Blob([
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n`,
      `--${boundary}\r\nContent-Type: ${PROJECT_MIME_TYPE}\r\n\r\n`,
      bytes,
      `\r\n--${boundary}--`,
    ]);
    const res = await driveRequest(ctx, {
      op: 'create',
      method: 'POST',
      url: `${upload}/files?${params}`,
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body,
      retryRateLimit: true,
      // Without an id, a repeated create after a server error could leave two files.
      retryServerErrors: repeatable,
      mapError: inUse,
    });
    return metaFrom('create', await readJson('create', res));
  }

  /** A full File answer, or one more files.get when an upload answer lacks fields. */
  async function metaFrom(op: string, json: Record<string, unknown>): Promise<RemoteProjectMeta> {
    try {
      return toMeta(op, json);
    } catch (error) {
      if (typeof json['id'] !== 'string') throw error;
      return getMeta(op, json['id']);
    }
  }

  return {
    /**
     * files.list with q `appProperties has { key='kind' and value='texproj' } and mimeType = '…' and
     * trashed = false`, orderBy `modifiedTime desc`, pageSize 1000, following nextPageToken.
     * https://developers.google.com/workspace/drive/api/reference/rest/v3/files/list
     * https://developers.google.com/workspace/drive/api/guides/search-files
     */
    async list() {
      const q = [
        `appProperties has { key='kind' and value='${quote(PROJECT_APP_PROPERTIES['kind'] as string)}' }`,
        `mimeType = '${quote(PROJECT_MIME_TYPE)}'`,
        'trashed = false',
      ].join(' and ');
      const out: RemoteProjectMeta[] = [];
      let pageToken: string | null = null;
      for (let page = 0; page < LIST_PAGES_MAX; page++) {
        const params = new URLSearchParams({ q, orderBy: 'modifiedTime desc', pageSize: '1000', spaces: 'drive', fields: `nextPageToken,files(${FILE_FIELDS})` });
        if (pageToken !== null) params.set('pageToken', pageToken);
        const res = await driveRequest(ctx, { op: 'list', method: 'GET', url: `${drive}/files?${params}`, retryRateLimit: true, retryServerErrors: true });
        const json = await readJson('list', res);
        const files = Array.isArray(json['files']) ? json['files'] : [];
        for (const f of files) {
          if (typeof f === 'object' && f !== null && (f as Record<string, unknown>)['trashed'] !== true) out.push(toMeta('list', f as Record<string, unknown>));
        }
        pageToken = typeof json['nextPageToken'] === 'string' ? json['nextPageToken'] : null;
        if (pageToken === null) break;
      }
      // Drive already sorts; a stable sort keeps its order for equal times and guards the port's promise.
      return out.sort((a, b) => b.modifiedAt - a.modifiedAt);
    },

    /**
     * files.get for the metadata, files.get with alt=media for the content, files.get again: the
     * content belongs to that revision only if the revision did not move in between.
     * https://developers.google.com/workspace/drive/api/reference/rest/v3/files/get
     */
    async download(remoteId) {
      for (let attempt = 0; attempt < DOWNLOAD_ATTEMPTS; attempt++) {
        const before = await getMeta('download', remoteId);
        const res = await driveRequest(ctx, { op: 'download', method: 'GET', url: fileUrl(remoteId, { alt: 'media' }), retryRateLimit: true, retryServerErrors: true });
        let bytes: Uint8Array;
        try {
          bytes = new Uint8Array(await res.arrayBuffer());
        } catch {
          throw new RemoteNetworkError('download: the connection to Google Drive broke during the download');
        }
        const after = await getMeta('download', remoteId);
        if (after.revision === before.revision && bytes.length === after.sizeBytes) return { meta: after, bytes };
      }
      throw new RemoteNetworkError('download: the file kept changing in Google Drive while it downloaded');
    },

    /**
     * files.generateIds, one id (read 2026-12-01: "The IDs generated for the requesting user in the specified space";
     * authorised by drive.file). https://developers.google.com/workspace/drive/api/reference/rest/v3/files/generateIds
     */
    async newFileId() {
      const params = new URLSearchParams({ count: '1', space: 'drive', type: 'files', fields: 'ids' });
      const res = await driveRequest(ctx, { op: 'create', method: 'GET', url: `${drive}/files/generateIds?${params}`, retryRateLimit: true, retryServerErrors: true });
      const ids = (await readJson('create', res))['ids'];
      const id: unknown = Array.isArray(ids) ? ids[0] : undefined;
      if (typeof id !== 'string' || id === '') throw new Error('create: Google Drive gave no file id');
      return id;
    },

    /**
     * files.create: multipart (JSON metadata part, then the media part) up to 5 MB, resumable above.
     * https://developers.google.com/workspace/drive/api/reference/rest/v3/files/create
     * https://developers.google.com/workspace/drive/api/guides/manage-uploads
     * With an id (read 2026-12-01): "You can safely retry uploads with pre-generated IDs if there's an indeterminate
     * server error or timeout. If the file action is successful, subsequent retries return a 409 Conflict HTTP status
     * code response and duplicate files aren't created." The 409 is taken by its status alone (no page names its
     * reason), and the file it speaks of is read with files.get. A 400 says that nothing was made: the file is created
     * without the id, as before ids. Not run against real Drive yet.
     */
    async create(name, bytes, id) {
      const copy = bytes.slice();
      const metadata = { ...(id === undefined ? {} : { id }), name: fileName(name), mimeType: PROJECT_MIME_TYPE, appProperties: { ...PROJECT_APP_PROPERTIES } };
      if (id === undefined) return makeFile(copy, metadata, false);
      try {
        return await makeFile(copy, metadata, true);
      } catch (error) {
        if (error instanceof FileIdRefusedError) return makeFile(copy, { ...metadata, id: undefined }, false);
        if (!(error instanceof FileIdInUseError)) throw error;
        return { ...(await getMeta('create', id)), existed: true };
      }
    },

    /**
     * Drive has no conditional write, so: read headRevisionId (files.get), compare, then write the
     * content (files.update, PATCH /upload/drive/v3/files/{id}, uploadType=media up to 5 MB, resumable
     * above, where the session is opened before the check so the check sits right before the bytes).
     * A rate-limited write is re-checked before it is tried again.
     * https://developers.google.com/workspace/drive/api/reference/rest/v3/files/update
     */
    async update(remoteId, bytes, expectedRevision) {
      const copy = bytes.slice();
      const params = new URLSearchParams({ fields: FILE_FIELDS });
      for (let attempt = 0; ; attempt++) {
        try {
          if (copy.length > SIMPLE_UPLOAD_MAX_BYTES) {
            params.set('uploadType', 'resumable');
            const location = await startSession('update', 'PATCH', `${upload}/files/${encodeURIComponent(remoteId)}?${params}`, copy.length, null);
            const current = await getMeta('update', remoteId);
            // An abandoned session holds nothing and expires by itself after a week.
            if (current.revision !== expectedRevision) return { saved: false, meta: current };
            return { saved: true, meta: await metaFrom('update', await sendToSession('update', location, copy)) };
          }
          params.set('uploadType', 'media');
          const current = await getMeta('update', remoteId);
          if (current.revision !== expectedRevision) return { saved: false, meta: current };
          const res = await driveRequest(ctx, {
            op: 'update',
            method: 'PATCH',
            url: `${upload}/files/${encodeURIComponent(remoteId)}?${params}`,
            headers: { 'Content-Type': PROJECT_MIME_TYPE },
            body: new Blob([copy]),
            // Retrying here would widen the gap between the check and the write; the loop re-checks instead.
            retryRateLimit: false,
            retryServerErrors: false,
          });
          return { saved: true, meta: await metaFrom('update', await readJson('update', res)) };
        } catch (error) {
          if (!(error instanceof RateLimitedError)) throw error;
          if (attempt >= ctx.retryDelaysMs.length) throw new RemoteQuotaError(`update: Google Drive is still rate-limiting after ${attempt} retries`);
          await backoff(ctx, attempt);
        }
      }
    },

    /**
     * files.update, metadata only: PATCH /drive/v3/files/{id} with { name }. Does not touch the content,
     * so headRevisionId stays. https://developers.google.com/workspace/drive/api/reference/rest/v3/files/update
     */
    async rename(remoteId, name) {
      await getMeta('rename', remoteId);
      const res = await driveRequest(ctx, {
        op: 'rename',
        method: 'PATCH',
        url: fileUrl(remoteId, { fields: FILE_FIELDS }),
        headers: { 'Content-Type': 'application/json; charset=UTF-8' },
        body: JSON.stringify({ name: fileName(name) }),
        retryRateLimit: true,
        retryServerErrors: true,
      });
      return metaFrom('rename', await readJson('rename', res));
    },

    /**
     * files.update (PATCH /drive/v3/files/{id}) with { trashed: true }: the file goes to its owner's trash, from
     * which Drive removes it after 30 days. Never files.delete, which "permanently deletes a file owned by the
     * user without moving it to the trash".
     * https://developers.google.com/workspace/drive/api/guides/delete (read 2026-11-30):
     *   "Only the file owner can trash a file"; "If you attempt to trash a file you don't own, you receive an
     *   insufficientFilePermissions error" (403, https://developers.google.com/workspace/drive/api/guides/handle-errors),
     *   mapped here to RemoteAuthError (elsewhere that reason means "no write access any more": not found);
     *   collaborators "can still access the file in the owner's trash".
     * Already gone: files.get answers 404 notFound ("the user doesn't have read access to a file, or the file
     * doesn't exist"), RemoteNotFoundError. Already trashed: files.get still returns it, with trashed: true
     * (the guide above), and getMeta answers RemoteNotFoundError before any write is sent. Neither page says
     * what files.update answers for a file already trashed; the check before it means the adapter never asks.
     * https://developers.google.com/workspace/drive/api/reference/rest/v3/files/delete (not called)
     */
    async trash(remoteId) {
      await getMeta('trash', remoteId);
      await driveRequest(ctx, {
        op: 'trash',
        method: 'PATCH',
        url: fileUrl(remoteId, { fields: 'id' }),
        headers: { 'Content-Type': 'application/json; charset=UTF-8' },
        body: JSON.stringify({ trashed: true }),
        retryRateLimit: true,
        retryServerErrors: true,
        mapError: (info) =>
          info.status === 403 && info.reason === 'insufficientFilePermissions'
            ? new RemoteAuthError(`trash: only the owner may move this file to the Google Drive trash (${info.status} ${info.reason})`)
            : null,
      });
    },
  };
}

/** `<project name>.texproj`: the extension is added when the caller did not give it. */
export function fileName(name: string): string {
  return name.endsWith(PROJECT_EXTENSION) ? name : `${name}${PROJECT_EXTENSION}`;
}

/** Escapes a value for a single-quoted string in a Drive query. https://developers.google.com/workspace/drive/api/guides/search-files */
function quote(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function toMeta(op: string, json: Record<string, unknown>): RemoteProjectMeta {
  const { id, name, modifiedTime, headRevisionId, size } = json;
  if (typeof id !== 'string' || typeof name !== 'string' || typeof modifiedTime !== 'string' || typeof headRevisionId !== 'string' || typeof size !== 'string') {
    throw new Error(`${op}: Google Drive's answer lacks a file field (id, name, modifiedTime, headRevisionId or size)`);
  }
  const modifiedAt = Date.parse(modifiedTime);
  const sizeBytes = Number(size);
  if (!Number.isFinite(modifiedAt) || !Number.isSafeInteger(sizeBytes)) throw new Error(`${op}: Google Drive's answer has an unreadable time or size`);
  const capabilities = json['capabilities'];
  const canEdit = typeof capabilities === 'object' && capabilities !== null ? (capabilities as Record<string, unknown>)['canEdit'] : undefined;
  // Never guessed: a file taken as editable that is not would have its saves refused.
  if (typeof canEdit !== 'boolean') throw new Error(`${op}: Google Drive's answer lacks capabilities.canEdit`);
  return { remoteId: id, name, modifiedAt, revision: headRevisionId, sizeBytes, canEdit, owner: ownerFrom(json) };
}

/**
 * The owner Drive names: `owners[0].displayName`, with `me` from `ownedByMe` (or that user's `me` when
 * `ownedByMe` is absent). Null when Drive does not say (a shared drive, an answer without the fields, a
 * user without a display name). The name is another person's text: cut as ownerOf cuts it.
 */
function ownerFrom(json: Record<string, unknown>): RemoteOwner | null {
  const owners = json['owners'];
  const first: unknown = Array.isArray(owners) ? owners[0] : undefined;
  if (!isRecord(first)) return null;
  const name = first['displayName'];
  const me = typeof json['ownedByMe'] === 'boolean' ? json['ownedByMe'] : first['me'];
  if (typeof name !== 'string' || name.trim() === '' || typeof me !== 'boolean') return null;
  return ownerOf({ owner: { name, me } });
}

/** The byte after the `Range: bytes=0-n` of a 308, or 0 when Drive has stored nothing. */
function nextOffset(res: Response): number {
  const m = /^bytes=0-(\d+)$/.exec(res.headers.get('Range') ?? '');
  return m ? Number(m[1]) + 1 : 0;
}

function newBoundary(): string {
  const random = crypto.getRandomValues(new Uint8Array(16));
  return `texproj${Array.from(random, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}
