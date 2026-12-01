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

export const PICKER_TIMEOUT_MS = 60_000;
const PICKER_READY_TIMEOUT_MS = 8_000;
export const PICKER_LOAD_TIMEOUT_MS = 15_000;

const PERMISSION_FIELDS = 'id,type,emailAddress,displayName,role,domain';
const PERMISSION_PAGE_SIZE = 100;
const PERMISSION_PAGES_MAX = 100;

export interface DriveSharingOptions {
  auth: AuthPort & Partial<Pick<GoogleAuth, 'grantScope'>>;
  apiKey: string;
  appId: string;
  baseUrl?: string;
  fetch?: FetchLike;
  loadPicker?: () => Promise<GooglePickerApi>;
  pickerTimeoutMs?: number;
  pickerLoadTimeoutMs?: number;
  retryDelaysMs?: readonly number[];
  random?: () => number;
}

export interface DriveSharing extends SharingPort {
  installOpenWith(): Promise<void>;
}

class ListDenied extends Error {}

export function createDriveSharing(opts: DriveSharingOptions): DriveSharing {
  const base = (opts.baseUrl ?? GOOGLE_API_ORIGIN).replace(/\/+$/, '');
  const drive = `${base}/drive/v3`;
  const http: HttpContext = {
    auth: opts.auth,
    fetch: opts.fetch ?? ((input, init) => globalThis.fetch(input, init)),
    retryDelaysMs: opts.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS,
    random: opts.random ?? Math.random,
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

  const denyOn403 = (op: string) => (info: DriveErrorInfo): Error | null => {
    if (info.status !== 403) return null;
    if (info.reason === 'sharingRateLimitExceeded') return new RemoteQuotaError(`${op}: Google Drive's sharing limit was reached; try again later`);
    return new SharingDeniedError(`${op}: this Google account may not change who the file is shared with${info.reason ? ` (${info.reason})` : ''}`);
  };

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
      retryServerErrors: method === 'PATCH',
      mapError: denyOn403(op),
    });
    return fromPermission(op, await readJson(op, res));
  }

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
        } catch {}
        if (outcome instanceof Error) reject(outcome);
        else resolve(outcome);
      };
      const onAnswer = (data: PickerResponse) => {
        if (readyTimer !== null) clearTimeout(readyTimer);
        readyTimer = null;
        const action = isRecord(data) ? data.action : undefined;
        if (action === (api.Action.LOADED ?? 'loaded')) {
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
      };
      try {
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

    invite(remoteId, email, role) {
      const url = permissionsUrl(remoteId, null, { sendNotificationEmail: 'true', fields: PERMISSION_FIELDS });
      return operation(http, (ctx) => changePermission(ctx, 'invite', 'POST', url, { type: 'user', role: toDriveRole(role), emailAddress: email }));
    },

    setRole(remoteId, personId, role) {
      const url = permissionsUrl(remoteId, personId, { fields: PERMISSION_FIELDS });
      return operation(http, (ctx) => changePermission(ctx, 'setRole', 'PATCH', url, { role: toDriveRole(role) }));
    },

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
          throw new SharingUnavailableError('requestAccess: Google Picker could not load here');
        }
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

function chooserSignedOut(): RemoteAuthError {
  return new RemoteAuthError('requestAccess: not signed in to Google Drive, or the sign-in has expired');
}

function settle(ended: AbortSignal): 'cancelled' {
  const end = endOfRequest(ended);
  if (end instanceof Error) throw end;
  return end;
}

function endOfRequest(ended: AbortSignal): 'cancelled' | Error {
  const reason: unknown = ended.reason;
  return reason instanceof Error ? reason : 'cancelled';
}

function orAborted<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  return Promise.race([p, new Promise<never>((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))))]);
}

function accountOf(state: AuthState): string | null {
  return state.status === 'signed-in' ? state.account.email.toLowerCase() : null;
}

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
