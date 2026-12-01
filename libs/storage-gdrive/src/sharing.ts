import {
  RemoteQuotaError,
  SharingDeniedError,
  SharingUnavailableError,
  RemoteAuthError,
  type AuthPort,
  type AuthState,
  type SharePerson,
  type ShareRole,
  type SharingPort,
} from '@core/application';
import { DRIVE_INSTALL_SCOPE, type GoogleAuth } from './auth';
import { GOOGLE_API_ORIGIN } from './drive';
import { DEFAULT_RETRY_DELAYS_MS, driveRequest, isRecord, operation, readJson, type DriveErrorInfo, type FetchLike, type HttpContext, type OperationContext } from './http';
import { loadGooglePicker, type GooglePickerApi, type PickerInstance, type PickerResponse } from './picker';

/*
 * SharingPort on Drive v3 permissions and Google Picker. Checked against Google's documentation on
 * 2026-11-30; the URL is beside each call. The spike that ran these against real Drive with two accounts
 * (spikes/drive-share/RESULT.md, run of 2026-11-29) used the same forms: permissions.create on a file
 * made under drive.file, Picker filtered with setFileIds, 404 before approval and 200 after.
 *
 * Roles: the port's editor is Drive's writer, viewer is reader; Drive's commenter is shown as viewer,
 * organizer and fileOrganizer (shared drives) as editor. The owner is never changed or removed: Drive
 * refuses it (403, SharingDeniedError here).
 *
 * Privacy: people() returns only what the file's own permission list holds, and nothing is cached
 * between calls. The API key goes only to the Picker, never to the REST API, a log or an error message;
 * the access token goes only into the Authorization header and setOAuthToken.
 */

/** An unanswered Picker that never said 'loaded' counts as unavailable after this long (see requestAccess). */
export const PICKER_TIMEOUT_MS = 60_000;
/**
 * A Picker that has not said 'loaded' after this long is blocked in this browser (see requestAccess).
 * Measured on the published site on 2026-11-30: a working Picker said it 0.64 s after it opened.
 */
const PICKER_READY_TIMEOUT_MS = 8_000;
/** Google's Picker script must load within this long. */
export const PICKER_LOAD_TIMEOUT_MS = 15_000;

const PERMISSION_FIELDS = 'id,type,emailAddress,displayName,role,domain';
const PERMISSION_PAGE_SIZE = 100;
const PERMISSION_PAGES_MAX = 100;

export interface DriveSharingOptions {
  /** The Google sign-in. With createGoogleAuth's, installOpenWith can ask for drive.install. */
  auth: AuthPort & Partial<Pick<GoogleAuth, 'grantScope'>>;
  /** The browser API key, for the Picker only (PickerBuilder.setDeveloperKey). Not a secret, never logged. */
  apiKey: string;
  /** The Cloud project number (PickerBuilder.setAppId), "required for the drive.file scope". */
  appId: string;
  /** Default: Google's (https://www.googleapis.com). Tests and end-to-end runs point it at the Drive simulator. */
  baseUrl?: string;
  /** Default: the global fetch. */
  fetch?: FetchLike;
  /** Loads `window.google.picker`. Called on each requestAccess, never earlier. Default: Google's script. */
  loadPicker?: () => Promise<GooglePickerApi>;
  /** Default PICKER_TIMEOUT_MS. */
  pickerTimeoutMs?: number;
  /** Default PICKER_LOAD_TIMEOUT_MS. */
  pickerLoadTimeoutMs?: number;
  /** Waits before each retry of a rate-limited answer, before jitter. Default [1000, 2000, 4000]. */
  retryDelaysMs?: readonly number[];
  /** Jitter source in [0, 1). Default Math.random. */
  random?: () => number;
}

export interface DriveSharing extends SharingPort {
  /**
   * Adds the app to the user's Google Drive "Open with" menu: one more Google consent, for the
   * drive.install scope ("Allow apps to appear as an option in the "Open with" or the "New" menu",
   * https://developers.google.com/workspace/drive/api/guides/api-specific-auth). Call it only from a
   * button press. Rejects with AuthCancelledError when the user declines, AuthOtherAccountError when
   * another account answers, RemoteAuthError when signed out, SharingUnavailableError when the auth
   * given cannot ask for another scope.
   */
  installOpenWith(): Promise<void>;
}

/** A permissions.list answer refused (403): the account may not see the permission list. */
class ListDenied extends Error {}

export function createDriveSharing(opts: DriveSharingOptions): DriveSharing {
  const base = (opts.baseUrl ?? GOOGLE_API_ORIGIN).replace(/\/+$/, '');
  const drive = `${base}/drive/v3`;
  const http: HttpContext = {
    auth: opts.auth,
    fetch: opts.fetch ?? ((input, init) => globalThis.fetch(input, init)),
    retryDelaysMs: opts.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS,
    random: opts.random ?? Math.random,
    // The key never goes to the REST API, but a message from a server is scrubbed of it all the same.
    secrets: [opts.apiKey],
  };
  const loadPicker = opts.loadPicker ?? (() => loadGooglePicker(opts.pickerLoadTimeoutMs ?? PICKER_LOAD_TIMEOUT_MS));
  const pickerTimeoutMs = opts.pickerTimeoutMs ?? PICKER_TIMEOUT_MS;
  const pickerLoadTimeoutMs = opts.pickerLoadTimeoutMs ?? PICKER_LOAD_TIMEOUT_MS;
  const permissionsUrl = (fileId: string, permissionId: string | null, params: Record<string, string>): string => {
    const path = `${drive}/files/${encodeURIComponent(fileId)}/permissions${permissionId === null ? '' : `/${encodeURIComponent(permissionId)}`}`;
    const query = new URLSearchParams(params).toString();
    return query === '' ? path : `${path}?${query}`;
  };

  /** A 403 on a permission change: this account may not change who the file is shared with. */
  const denyOn403 = (op: string) => (info: DriveErrorInfo): Error | null => {
    if (info.status !== 403) return null;
    // Google's sharing limit "is often linked with an email limit": a limit, not a refusal.
    if (info.reason === 'sharingRateLimitExceeded') return new RemoteQuotaError(`${op}: Google Drive's sharing limit was reached; try again later`);
    return new SharingDeniedError(`${op}: this Google account may not change who the file is shared with${info.reason ? ` (${info.reason})` : ''}`);
  };

  /**
   * permissions.list, every page. https://developers.google.com/workspace/drive/api/reference/rest/v3/permissions/list
   * Readers and commenters may not "access detailed file permissions"
   * (https://developers.google.com/workspace/drive/api/guides/ref-roles): a 403 here becomes ListDenied.
   */
  async function listPermissions(ctx: OperationContext, fileId: string): Promise<Record<string, unknown>[]> {
    const out: Record<string, unknown>[] = [];
    let pageToken: string | null = null;
    for (let page = 0; page < PERMISSION_PAGES_MAX; page++) {
      const params: Record<string, string> = { pageSize: String(PERMISSION_PAGE_SIZE), fields: `nextPageToken,permissions(${PERMISSION_FIELDS})` };
      if (pageToken !== null) params['pageToken'] = pageToken;
      const res = await driveRequest(ctx, {
        op: 'people',
        method: 'GET',
        url: permissionsUrl(fileId, null, params),
        retryRateLimit: true,
        retryServerErrors: true,
        mapError: (info) => (info.status === 403 && info.reason === 'insufficientFilePermissions' ? new ListDenied() : null),
      });
      const json = await readJson('people', res);
      const list = Array.isArray(json['permissions']) ? json['permissions'] : [];
      for (const p of list) if (isRecord(p)) out.push(p);
      pageToken = typeof json['nextPageToken'] === 'string' ? json['nextPageToken'] : null;
      if (pageToken === null) break;
    }
    return out;
  }

  /**
   * What a reader may see instead: the owner from files.get `owners`, and itself from about.get
   * (its `permissionId` is "the user's ID as visible in Permission resources") with its role from
   * capabilities.canEdit. https://developers.google.com/workspace/drive/api/reference/rest/v3/files
   * https://developers.google.com/workspace/drive/api/reference/rest/v3/User
   */
  async function ownerAndMe(ctx: OperationContext, fileId: string): Promise<SharePerson[]> {
    const fileRes = await driveRequest(ctx, {
      op: 'people',
      method: 'GET',
      url: `${drive}/files/${encodeURIComponent(fileId)}?${new URLSearchParams({ fields: 'owners(displayName,emailAddress,permissionId),capabilities(canEdit)' })}`,
      retryRateLimit: true,
      retryServerErrors: true,
    });
    const file = await readJson('people', fileRes);
    const aboutRes = await driveRequest(ctx, {
      op: 'people',
      method: 'GET',
      url: `${drive}/about?${new URLSearchParams({ fields: 'user(displayName,emailAddress,permissionId)' })}`,
      retryRateLimit: true,
      retryServerErrors: true,
    });
    const about = await readJson('people', aboutRes);
    const people: SharePerson[] = [];
    for (const o of Array.isArray(file['owners']) ? file['owners'] : []) {
      if (isRecord(o) && typeof o['permissionId'] === 'string') people.push(fromUser(o, 'owner'));
    }
    const me = isRecord(about['user']) ? about['user'] : null;
    const caps = isRecord(file['capabilities']) ? file['capabilities'] : null;
    if (me && typeof me['permissionId'] === 'string' && !people.some((p) => p.id === me['permissionId'])) {
      people.push(fromUser(me, caps?.['canEdit'] === true ? 'editor' : 'viewer'));
    }
    return people;
  }

  async function changePermission(ctx: OperationContext, op: 'invite' | 'setRole', method: 'POST' | 'PATCH', url: string, body: Record<string, string>): Promise<SharePerson> {
    const res = await driveRequest(ctx, {
      op,
      method,
      url,
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify(body),
      retryRateLimit: true,
      // A repeated create after a server error could send the invitation twice.
      retryServerErrors: method === 'PATCH',
      mapError: denyOn403(op),
    });
    return fromPermission(op, await readJson(op, res));
  }

  /**
   * Opens the Picker on one file and settles on the first answer, after a time limit while it has not said 'loaded', or
   * when `ended` aborts (endOfRequest). It is closed then, whatever settled it.
   */
  function pick(api: GooglePickerApi, token: string, fileId: string, ended: AbortSignal): Promise<'granted' | 'cancelled'> {
    return new Promise((resolve, reject) => {
      let picker: PickerInstance | null = null;
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let readyTimer: ReturnType<typeof setTimeout> | null = null;
      const finish = (outcome: 'granted' | 'cancelled' | Error) => {
        if (settled) return;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        if (readyTimer !== null) clearTimeout(readyTimer);
        try {
          picker?.setVisible(false);
          picker?.dispose();
        } catch {
          // Closing a picker that never started: nothing to clean up.
        }
        if (outcome instanceof Error) reject(outcome);
        else resolve(outcome);
      };
      const onAnswer = (data: PickerResponse) => {
        // Any answer, 'loaded' first, shows that Google's frame runs and can reach the page.
        if (readyTimer !== null) clearTimeout(readyTimer);
        readyTimer = null;
        const action = isRecord(data) ? data.action : undefined;
        if (action === (api.Action.LOADED ?? 'loaded')) {
          // It works here: from now on only the person decides when it closes.
          if (timer !== null) clearTimeout(timer);
          timer = null;
        } else if (action === api.Action.PICKED) {
          const ids = Array.isArray(data.docs) ? data.docs.map((d) => (isRecord(d) ? d['id'] : undefined)) : [];
          finish(ids.includes(fileId) ? 'granted' : 'cancelled');
        } else if (action === api.Action.CANCEL) {
          finish('cancelled');
        } else if (action === (api.Action.ERROR ?? 'error')) {
          finish(new SharingUnavailableError('requestAccess: Google Picker reported an error'));
        }
        // Anything else: Picker is still open.
      };
      try {
        // https://developers.google.com/workspace/drive/picker/reference/picker.docsview.setfileids
        const view = new api.DocsView(api.ViewId.DOCS).setFileIds(fileId);
        picker = new api.PickerBuilder()
          .setAppId(opts.appId)
          .setOAuthToken(token)
          .setDeveloperKey(opts.apiKey)
          .setMaxItems(1)
          .addView(view)
          .setCallback(onAnswer)
          .build();
        timer = setTimeout(() => {
          timer = null;
          finish(new SharingUnavailableError('requestAccess: Google Picker did not answer in time (it may be blocked here)'));
        }, pickerTimeoutMs);
        readyTimer = setTimeout(() => {
          readyTimer = null;
          finish(new SharingUnavailableError('requestAccess: Google Picker did not start (this browser blocks it here)'));
        }, PICKER_READY_TIMEOUT_MS);
        picker.setVisible(true);
      } catch {
        // The builder's own message may name the key: it is not passed on.
        finish(new SharingUnavailableError('requestAccess: Google Picker could not start here'));
      }
      ended.addEventListener('abort', () => finish(endOfRequest(ended)));
    });
  }

  return {
    people(remoteId) {
      return operation(http, async (ctx) => {
        try {
          return (await listPermissions(ctx, remoteId)).map((p) => fromPermission('people', p));
        } catch (error) {
          if (error instanceof ListDenied) return ownerAndMe(ctx, remoteId);
          throw error;
        }
      });
    },

    /**
     * permissions.create with sendNotificationEmail=true: Google sends its own email ("defaults to true
     * for users and groups"; set explicitly). https://developers.google.com/workspace/drive/api/reference/rest/v3/permissions/create
     */
    invite(remoteId, email, role) {
      const url = permissionsUrl(remoteId, null, { sendNotificationEmail: 'true', fields: PERMISSION_FIELDS });
      return operation(http, (ctx) => changePermission(ctx, 'invite', 'POST', url, { type: 'user', role: toDriveRole(role), emailAddress: email }));
    },

    /** permissions.update, patch semantics. https://developers.google.com/workspace/drive/api/reference/rest/v3/permissions/update */
    setRole(remoteId, personId, role) {
      const url = permissionsUrl(remoteId, personId, { fields: PERMISSION_FIELDS });
      return operation(http, (ctx) => changePermission(ctx, 'setRole', 'PATCH', url, { role: toDriveRole(role) }));
    },

    /** permissions.delete; the answer is empty. https://developers.google.com/workspace/drive/api/reference/rest/v3/permissions/delete */
    async remove(remoteId, personId) {
      await operation(http, (ctx) =>
        driveRequest(ctx, {
          op: 'remove',
          method: 'DELETE',
          url: permissionsUrl(remoteId, personId, {}),
          retryRateLimit: true,
          retryServerErrors: true,
          mapError: denyOn403('remove'),
        }),
      );
    },

    /**
     * Google Picker filtered to the one file: picking it grants the app drive.file access to it for this
     * account. The script loads here, never earlier. It is unavailable (SharingUnavailableError) when
     * the script does not load within pickerLoadTimeoutMs, the builder throws, Picker answers ERROR, it
     * does not say 'loaded' within PICKER_READY_TIMEOUT_MS, or it neither says 'loaded' nor answers within
     * pickerTimeoutMs. Once it has said 'loaded' it stays open for as long as the person takes; when
     * `signal` aborts (they leave it from the page) it is closed, or not built any more, and the answer is
     * 'cancelled': a frame that said 'loaded' may then show a page of Google's own that answers nothing.
     * The 'loaded' limit is for a browser that blocks Google's frame (a content blocker, blocked
     * third-party cookies): the frame then shows Google's own sign-in page and tells this page nothing,
     * and its "Sign in" button opens a second window whose Select does nothing (measured on 2026-11-30
     * in Brave with Shields on; first seen in spikes/drive-share/RESULT.md). Closing it early is what
     * lets the page say so. It rejects with RemoteAuthError at the moment the account that asked is no
     * longer the one signed in (a sign-out here or in another tab, an expired sign-in, another account):
     * no Picker is built any more, and one on screen is closed, because what is picked in it would be
     * granted to the account whose token it was built with.
     */
    async requestAccess(remoteId, signal) {
      const asker = accountOf(opts.auth.getState());
      if (opts.auth.token() === null || asker === null) throw chooserSignedOut();
      if (signal?.aborted) return 'cancelled';
      const ended = new AbortController();
      const off = opts.auth.onState((s) => {
        if (accountOf(s) !== asker) ended.abort(chooserSignedOut());
      });
      const giveUp = () => ended.abort('cancelled');
      signal?.addEventListener('abort', giveUp);
      try {
        let api: GooglePickerApi;
        try {
          api = await orAborted(withTimeout(loadPicker(), pickerLoadTimeoutMs), ended.signal);
        } catch {
          if (ended.signal.aborted) return settle(ended.signal);
          // The loader's message is not passed on: it might name the key or the token.
          throw new SharingUnavailableError('requestAccess: Google Picker could not load here');
        }
        // The first load of the page takes seconds, and the token may have been renewed meanwhile: read now.
        const token = opts.auth.token();
        if (ended.signal.aborted) return settle(ended.signal);
        if (token === null) throw chooserSignedOut();
        return await pick(api, token, remoteId, ended.signal);
      } finally {
        off();
        signal?.removeEventListener('abort', giveUp);
      }
    },

    async installOpenWith() {
      if (typeof opts.auth.grantScope !== 'function') {
        throw new SharingUnavailableError('installOpenWith: this sign-in cannot ask Google for another permission');
      }
      await opts.auth.grantScope(DRIVE_INSTALL_SCOPE);
    },
  };
}

/** requestAccess with nobody signed in, or no longer the account that asked. */
function chooserSignedOut(): RemoteAuthError {
  return new RemoteAuthError('requestAccess: not signed in to Google Drive, or the sign-in has expired');
}

/** A request that ended before any Picker was built, settled as endOfRequest says. */
function settle(ended: AbortSignal): 'cancelled' {
  const end = endOfRequest(ended);
  if (end instanceof Error) throw end;
  return end;
}

/** How an ended request settles: 'cancelled' when the person gave it up, else its error (the account is gone). */
function endOfRequest(ended: AbortSignal): 'cancelled' | Error {
  const reason: unknown = ended.reason;
  return reason instanceof Error ? reason : 'cancelled';
}

/** `p`, or a rejection as soon as `signal` aborts. */
function orAborted<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  return Promise.race([p, new Promise<never>((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))))]);
}

/** The signed-in account's address, lower case, or null. */
function accountOf(state: AuthState): string | null {
  return state.status === 'signed-in' ? state.account.email.toLowerCase() : null;
}

/** The port's role as Drive's. https://developers.google.com/workspace/drive/api/reference/rest/v3/permissions */
function toDriveRole(role: ShareRole): 'writer' | 'reader' {
  return role === 'editor' ? 'writer' : 'reader';
}

function fromDriveRole(op: string, role: unknown): SharePerson['role'] {
  if (role === 'owner') return 'owner';
  if (role === 'writer' || role === 'organizer' || role === 'fileOrganizer') return 'editor';
  if (role === 'reader' || role === 'commenter') return 'viewer';
  throw new Error(`${op}: Google Drive sent a permission with an unknown role`);
}

function fromPermission(op: string, p: Record<string, unknown>): SharePerson {
  const id = p['id'];
  if (typeof id !== 'string' || id === '') throw new Error(`${op}: Google Drive sent a permission without an id`);
  const email = typeof p['emailAddress'] === 'string' && p['emailAddress'] !== '' ? p['emailAddress'] : null;
  const name = typeof p['displayName'] === 'string' && p['displayName'] !== '' ? p['displayName'] : typeof p['domain'] === 'string' && p['domain'] !== '' ? p['domain'] : null;
  return { id, email, name, role: fromDriveRole(op, p['role']) };
}

function fromUser(u: Record<string, unknown>, role: SharePerson['role']): SharePerson {
  const email = typeof u['emailAddress'] === 'string' && u['emailAddress'] !== '' ? u['emailAddress'] : null;
  const name = typeof u['displayName'] === 'string' && u['displayName'] !== '' ? u['displayName'] : null;
  return { id: u['permissionId'] as string, email, name, role };
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out')), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e instanceof Error ? e : new Error('failed'));
      },
    );
  });
}
