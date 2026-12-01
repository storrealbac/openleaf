import { AuthCancelledError, AuthOtherAccountError, AuthSupersededError, RemoteAuthError, type Account, type AuthPort, type AuthState } from '@core/application';
import { isRecord, type FetchLike } from './http';

export const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const DRIVE_INSTALL_SCOPE = 'https://www.googleapis.com/auth/drive.install';
const GSI_SCRIPT_URL = 'https://accounts.google.com/gsi/client';
const TOKEN_MARGIN_MS = 60_000;
export const GOOGLE_SESSION_KEY = 'google-session';

export interface GoogleTokenResponse {
  access_token?: string;
  expires_in?: number | string;
  scope?: string;
  token_type?: string;
  error?: string;
  error_description?: string;
}

export interface GoogleTokenClientConfig {
  client_id: string;
  scope: string;
  include_granted_scopes?: boolean;
  callback: (response: GoogleTokenResponse) => void;
  error_callback?: (error: { type: string; message?: string }) => void;
}

export interface GoogleTokenRequestOverrides {
  scope?: string;
  include_granted_scopes?: boolean;
  prompt?: string;
  login_hint?: string;
}

export interface GoogleIdentity {
  accounts: {
    oauth2: {
      initTokenClient(config: GoogleTokenClientConfig): { requestAccessToken(overrides?: GoogleTokenRequestOverrides): void };
    };
  };
}

export interface GoogleAuthOptions {
  clientId: string;
  loadScript?: () => Promise<GoogleIdentity>;
  baseUrl?: string;
  fetch?: FetchLike;
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
}

export interface GoogleAuth extends AuthPort {
  grantScope(scope: string): Promise<void>;
  hasScope(scope: string): boolean;
  askAtSignIn(scope: string, on: boolean): void;
}

interface Session {
  token: string;
  account: Account;
  expiresAt: number;
  scopes: ReadonlySet<string>;
  stored: boolean;
  fromGrant: boolean;
}

type StoredSession = { account: Account; live: { token: string; expiresAt: number; scopes: string[] } | null };

function parseStored(text: string): StoredSession | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(value) || value['v'] !== 1) return null;
  const account = value['account'];
  if (!isRecord(account)) return null;
  const email = account['email'];
  const name = account['name'];
  if (typeof email !== 'string' || email === '' || (name !== null && typeof name !== 'string')) return null;
  const known: Account = { email, name };
  const token = value['token'];
  if (token === undefined) return { account: known, live: null };
  const expiresAt = value['expiresAt'];
  const scopes = value['scopes'];
  if (typeof token !== 'string' || token === '' || typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) return null;
  if (!Array.isArray(scopes) || !scopes.every((scope): scope is string => typeof scope === 'string')) return null;
  return { account: known, live: { token, expiresAt, scopes } };
}

export function createGoogleAuth(opts: GoogleAuthOptions): GoogleAuth {
  const loadScript = opts.loadScript ?? loadGoogleScript;
  const storage = opts.storage ?? null;
  const base = (opts.baseUrl ?? 'https://www.googleapis.com').replace(/\/+$/, '');
  const fetchImpl: FetchLike = opts.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const listeners = new Set<(s: AuthState) => void>();

  let session: Session | null = null;
  let expiredAccount: Account | null = null;
  let signingIn = false;
  let expiryTimer: ReturnType<typeof setTimeout> | null = null;
  let last: AuthState = { status: 'signed-out' };
  let scriptPromise: Promise<GoogleIdentity> | null = null;
  let client: { requestAccessToken(overrides?: GoogleTokenRequestOverrides): void } | null = null;
  let settleWindow: ((outcome: WindowOutcome) => void) | null = null;
  let generation = 0;
  const kept = new Set<string>();

  function readStored(): StoredSession | null {
    if (!storage) return null;
    try {
      const text = storage.getItem(GOOGLE_SESSION_KEY);
      return text === null ? null : parseStored(text);
    } catch {
      return null;
    }
  }

  function writeStored(stored: StoredSession | null): boolean {
    if (!storage) return false;
    try {
      if (!stored) storage.removeItem(GOOGLE_SESSION_KEY);
      else storage.setItem(GOOGLE_SESSION_KEY, JSON.stringify({ v: 1, account: stored.account, ...stored.live }));
      return true;
    } catch {
      return false;
    }
  }

  function removedFromStorage(was: Session): boolean {
    if (!storage || !was.stored) return false;
    try {
      return storage.getItem(GOOGLE_SESSION_KEY) === null;
    } catch {
      return false;
    }
  }

  function forgetStoredToken(token: string, account: Account): void {
    if (readStored()?.live?.token === token) writeStored({ account, live: null });
  }

  function current(): AuthState {
    if (signingIn) return { status: 'signing-in' };
    if (session) return { status: 'signed-in', account: { ...session.account }, expiresAt: session.expiresAt };
    if (expiredAccount) return { status: 'expired', account: { ...expiredAccount } };
    return { status: 'signed-out' };
  }

  function publish(): void {
    const next = current();
    if (sameState(next, last)) return;
    last = next;
    for (const listener of [...listeners]) listener(copy(next));
  }

  function checkExpiry(): void {
    if (session && Date.now() >= session.expiresAt - TOKEN_MARGIN_MS) {
      forgetStoredToken(session.token, session.account);
      expiredAccount = session.account;
      session = null;
      clearExpiryTimer();
      publish();
    }
  }

  function clearExpiryTimer(): void {
    if (expiryTimer !== null) clearTimeout(expiryTimer);
    expiryTimer = null;
  }

  function loadOnce(): Promise<GoogleIdentity> {
    if (!scriptPromise) {
      scriptPromise = loadScript().catch((error: unknown) => {
        scriptPromise = null;
        throw error;
      });
    }
    return scriptPromise;
  }

  function openWindow(google: GoogleIdentity, overrides: GoogleTokenRequestOverrides): Promise<WindowOutcome> {
    client ??= google.accounts.oauth2.initTokenClient({
      client_id: opts.clientId,
      scope: DRIVE_FILE_SCOPE,
      include_granted_scopes: false,
      callback: (response) => settleWindow?.({ kind: 'response', response }),
      error_callback: (error) => settleWindow?.({ kind: 'window-error', type: error.type }),
    });
    return new Promise<WindowOutcome>((resolve) => {
      settleWindow?.({ kind: 'superseded' });
      settleWindow = (outcome) => {
        settleWindow = null;
        resolve(outcome);
      };
      try {
        client?.requestAccessToken(overrides);
      } catch {
        settleWindow?.({ kind: 'window-error', type: 'popup_failed_to_open' });
      }
    });
  }

  async function fetchAccount(token: string): Promise<Account> {
    const url = `${base}/drive/v3/about?${new URLSearchParams({ fields: 'user(emailAddress,displayName)' })}`;
    let res: Response;
    try {
      res = await fetchImpl(url, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', credentials: 'omit' });
    } catch {
      throw new Error('signIn: could not reach Google Drive to read the signed-in account');
    }
    if (!res.ok) throw new Error(`signIn: Google Drive answered ${res.status} when asked for the signed-in account`);
    let body: unknown;
    try {
      body = JSON.parse(await res.text());
    } catch {
      throw new Error('signIn: Google Drive sent an unreadable account');
    }
    const user = isRecord(body) && isRecord(body['user']) ? body['user'] : null;
    const email = user?.['emailAddress'];
    if (typeof email !== 'string' || email === '') throw new Error('signIn: Google Drive sent no account address');
    const name = user?.['displayName'];
    return { email, name: typeof name === 'string' && name !== '' ? name : null };
  }

  async function askForToken(op: string, google: GoogleIdentity, overrides: GoogleTokenRequestOverrides, required: readonly string[]): Promise<{ token: string; expiresIn: number; receivedAt: number; scopes: ReadonlySet<string> }> {
    const outcome = await openWindow(google, overrides);
    const receivedAt = Date.now();
    if (outcome.kind === 'superseded') throw new AuthSupersededError(`${op}: replaced by a later window or a sign-out`);
    if (outcome.kind === 'window-error') {
      if (outcome.type === 'popup_closed') throw new AuthCancelledError(`${op}: the sign-in window was closed`);
      if (outcome.type === 'popup_failed_to_open') throw new Error(`${op}: the sign-in window could not open (was it blocked?)`);
      throw new Error(`${op}: the sign-in window failed (${outcome.type})`);
    }
    const r = outcome.response;
    if (r.error) {
      if (r.error === 'access_denied') throw new AuthCancelledError(`${op}: access was not granted`);
      throw new Error(`${op}: Google answered ${r.error}`);
    }
    const token = r.access_token;
    const expiresIn = Number(r.expires_in);
    if (typeof token !== 'string' || token === '' || !Number.isFinite(expiresIn) || expiresIn <= 0) {
      throw new Error(`${op}: Google answered without a usable token`);
    }
    const granted = typeof r.scope === 'string' ? r.scope.split(/\s+/) : null;
    for (const scope of required) {
      if (granted && !granted.includes(scope)) {
        throw new AuthCancelledError(scope === DRIVE_FILE_SCOPE ? `${op}: access to the app's Google Drive files was not granted` : `${op}: the extra permission was not granted`);
      }
    }
    const scopes = new Set(granted ?? (overrides.scope ?? DRIVE_FILE_SCOPE).split(/\s+/));
    return { token, expiresIn, receivedAt, scopes };
  }

  async function run(gen: number, hint: Account | null): Promise<void> {
    const google = await loadOnce();
    if (gen !== generation) throw new AuthSupersededError('signIn: replaced by a later sign-in or a sign-out');
    const extra = kept.size > 0 ? { scope: [DRIVE_FILE_SCOPE, ...kept].join(' '), include_granted_scopes: false } : {};
    const { token, expiresIn, receivedAt, scopes } = await askForToken('signIn', google, hint ? { ...extra, prompt: '', login_hint: hint.email } : { ...extra, prompt: 'select_account' }, [DRIVE_FILE_SCOPE]);
    const account = await fetchAccount(token);
    if (gen !== generation) throw new AuthSupersededError('signIn: replaced by a later sign-in or a sign-out');
    startSession({ token, account, expiresAt: receivedAt + expiresIn * 1000, scopes, fromGrant: false });
  }

  async function grant(scope: string, current: Session, gen: number): Promise<void> {
    const google = await loadOnce();
    if (gen !== generation) throw new AuthSupersededError('grantScope: replaced by a sign-in or a sign-out');
    const scopes = [...new Set([DRIVE_FILE_SCOPE, ...kept, scope])];
    const answer = await askForToken('grantScope', google, { scope: scopes.join(' '), include_granted_scopes: false, prompt: '', login_hint: current.account.email }, [DRIVE_FILE_SCOPE, scope]);
    const account = await fetchAccount(answer.token);
    if (gen !== generation) throw new AuthSupersededError('grantScope: replaced by a sign-in or a sign-out');
    if (!sameAddress(account, current.account)) throw new AuthOtherAccountError('grantScope: another Google account answered than the one signed in');
    if (removedFromStorage(current)) {
      signedOutElsewhere();
      throw new AuthSupersededError('grantScope: signed out on another page of this browser');
    }
    startSession({ token: answer.token, account, expiresAt: answer.receivedAt + answer.expiresIn * 1000, scopes: answer.scopes, fromGrant: true });
    publish();
  }

  function hold(next: Session): void {
    clearExpiryTimer();
    session = next;
    expiredAccount = null;
    expiryTimer = setTimeout(() => {
      expiryTimer = null;
      checkExpiry();
    }, Math.max(0, next.expiresAt - TOKEN_MARGIN_MS - Date.now()));
  }

  function startSession(next: Omit<Session, 'stored'>): void {
    const { token, account, expiresAt, scopes } = next;
    hold({ ...next, stored: writeStored({ account, live: { token, expiresAt, scopes: [...scopes] } }) });
  }

  function signedOutElsewhere(): void {
    if (!signingIn) {
      generation++;
      settleWindow?.({ kind: 'superseded' });
    }
    if (session?.fromGrant && readStored()?.live?.token === session.token) writeStored(null);
    clearExpiryTimer();
    session = null;
    expiredAccount = null;
    publish();
  }

  const left = readStored();
  if (left?.live && Date.now() < left.live.expiresAt - TOKEN_MARGIN_MS) {
    hold({ token: left.live.token, account: left.account, expiresAt: left.live.expiresAt, scopes: new Set(left.live.scopes), stored: true, fromGrant: false });
  } else if (left) {
    expiredAccount = left.account;
    if (left.live) writeStored({ account: left.account, live: null });
  }
  last = current();

  if (storage && typeof globalThis.addEventListener === 'function') {
    globalThis.addEventListener('storage', (event) => {
      if (event.storageArea !== storage) return;
      const removed = event.key === null || (event.key === GOOGLE_SESSION_KEY && event.newValue === null);
      if (removed) signedOutElsewhere();
    });
  }

  return {
    getState() {
      checkExpiry();
      return copy(current());
    },

    onState(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    signIn() {
      checkExpiry();
      const gen = ++generation;
      const hint = session?.account ?? expiredAccount;
      signingIn = true;
      publish();
      return run(gen, hint).finally(() => {
        if (gen === generation) {
          signingIn = false;
          checkExpiry();
          publish();
        }
      });
    },

    prepare() {
      try {
        loadOnce().catch(() => {});
      } catch {}
    },

    async grantScope(scope) {
      checkExpiry();
      const current = session;
      if (!current || signingIn) throw new RemoteAuthError('grantScope: not signed in to Google');
      const gen = generation;
      await grant(scope, current, gen).catch((error: unknown) => {
        throw gen === generation ? error : new AuthSupersededError('grantScope: replaced by a sign-in or a sign-out');
      });
    },

    hasScope(scope) {
      checkExpiry();
      return !signingIn && session !== null && session.scopes.has(scope);
    },

    askAtSignIn(scope, on) {
      if (scope === DRIVE_FILE_SCOPE) return;
      if (on) kept.add(scope);
      else kept.delete(scope);
    },

    async signOut() {
      generation++;
      settleWindow?.({ kind: 'superseded' });
      signingIn = false;
      clearExpiryTimer();
      session = null;
      expiredAccount = null;
      writeStored(null);
      publish();
    },

    token() {
      checkExpiry();
      return signingIn || !session ? null : session.token;
    },
  };
}

type WindowOutcome = { kind: 'response'; response: GoogleTokenResponse } | { kind: 'window-error'; type: string } | { kind: 'superseded' };

function sameState(a: AuthState, b: AuthState): boolean {
  if (a.status !== b.status) return false;
  if (a.status === 'signed-in' && b.status === 'signed-in') return a.expiresAt === b.expiresAt && sameAccount(a.account, b.account);
  if (a.status === 'expired' && b.status === 'expired') return sameAccount(a.account, b.account);
  return true;
}

function sameAddress(a: Account, b: Account): boolean {
  return a.email.toLowerCase() === b.email.toLowerCase();
}

function sameAccount(a: Account, b: Account): boolean {
  return a.email === b.email && a.name === b.name;
}

function copy(s: AuthState): AuthState {
  return 'account' in s ? { ...s, account: { ...s.account } } : { ...s };
}

function loadGoogleScript(): Promise<GoogleIdentity> {
  const existing = (globalThis as { google?: GoogleIdentity }).google;
  if (existing?.accounts?.oauth2) return Promise.resolve(existing);
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = GSI_SCRIPT_URL;
    script.async = true;
    script.onload = () => {
      const google = (globalThis as { google?: GoogleIdentity }).google;
      if (google?.accounts?.oauth2) resolve(google);
      else reject(new Error('signIn: Google\'s sign-in script loaded without its API'));
    };
    script.onerror = () => {
      script.remove();
      reject(new Error('signIn: could not load Google\'s sign-in script'));
    };
    document.head.append(script);
  });
}
