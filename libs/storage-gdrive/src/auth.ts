import { AuthCancelledError, AuthOtherAccountError, AuthSupersededError, RemoteAuthError, type Account, type AuthPort, type AuthState } from '@core/application';
import { isRecord, type FetchLike } from './http';

/*
 * AuthPort on Google Identity Services' token model.
 * https://developers.google.com/identity/oauth2/web/reference/js-reference (read 2026-11-29):
 * - google.accounts.oauth2.initTokenClient({ client_id, scope, include_granted_scopes, callback, error_callback })
 * - TokenClient.requestAccessToken({ prompt, login_hint }) opens the window
 * - TokenResponse: access_token, expires_in (seconds), scope, error, error_description
 * - error_callback receives { type: 'popup_failed_to_open' | 'popup_closed' | 'unknown' }
 * The only scope is drive.file. It gives no email, so the account comes from Drive's about.get
 * (fields user(emailAddress,displayName); drive.file is one of its scopes; `fields` must be set):
 * https://developers.google.com/workspace/drive/api/reference/rest/v3/about/get
 *
 * Measured on 2026-11-29 (spikes/drive-share/RESULT.md): expires_in was 3599; there is no refresh
 * token, and only a person's own click opens the window. So nothing here ever opens a window by
 * itself: from 60 s before the token's end, when token() stops giving it out, the state is `expired`
 * and waits for signIn() from a click.
 *
 * The token lives in this closure, and never in a log or an error message. With `storage` (the page
 * passes localStorage) the session is also kept there, so that a page reload does not end it: the
 * token until the state is `expired`, then only the account, so that the next sign-in skips the account
 * chooser. signOut() empties it. Without `storage` nothing is kept and a reload starts signed out.
 */

export const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
/**
 * "Allow apps to appear as an option in the "Open with" or the "New" menu." Non-sensitive.
 * https://developers.google.com/workspace/drive/api/guides/api-specific-auth
 * Asked for only through grantScope, from the button that adds the app to Google Drive.
 */
export const DRIVE_INSTALL_SCOPE = 'https://www.googleapis.com/auth/drive.install';
const GSI_SCRIPT_URL = 'https://accounts.google.com/gsi/client';
/**
 * A session ends this long before its token does: token() promises at least 60 more seconds, and the
 * state is `expired` from the moment it gives none, so that what shows the account and what needs the
 * token agree.
 */
const TOKEN_MARGIN_MS = 60_000;
/** The storage key of the session kept past a reload. Neutral: no product name in storage identifiers. */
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

/** OverridableTokenClientConfig: what requestAccessToken accepts. https://developers.google.com/identity/oauth2/web/reference/js-reference */
export interface GoogleTokenRequestOverrides {
  scope?: string;
  include_granted_scopes?: boolean;
  prompt?: string;
  login_hint?: string;
}

/** The part of Google's script (`window.google`) the adapter uses. Tests pass a stand-in through `loadScript`. */
export interface GoogleIdentity {
  accounts: {
    oauth2: {
      initTokenClient(config: GoogleTokenClientConfig): { requestAccessToken(overrides?: GoogleTokenRequestOverrides): void };
    };
  };
}

export interface GoogleAuthOptions {
  clientId: string;
  /** Loads Google's script on the first signIn(). Default: inserts accounts.google.com/gsi/client. */
  loadScript?: () => Promise<GoogleIdentity>;
  /** Where about.get is asked for the account. Default Google's; tests point it at the Drive simulator. */
  baseUrl?: string;
  /** Default: the global fetch. */
  fetch?: FetchLike;
  /**
   * Where the session is kept, under GOOGLE_SESSION_KEY, so that a page reload does not end it: the
   * page passes localStorage. Default null: memory only, and a reload starts signed out.
   */
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
}

/** The Google sign-in: the AuthPort, and one more consent for an extra scope. */
export interface GoogleAuth extends AuthPort {
  /**
   * Opens Google's window once more, for the signed-in account, asking for drive.file plus `scope`
   * (e.g. DRIVE_INSTALL_SCOPE). Only inside a user gesture. On success the new token, which carries
   * both, replaces the old one. Rejects with RemoteAuthError when nobody is signed in, with
   * AuthCancelledError when the window is closed or `scope` is not granted, and with
   * AuthOtherAccountError when the window is answered by another account (login_hint is only a hint);
   * the session is then left as it was. A sign-out, here or on another page of this browser, a later sign-in
   * or a later window ends it (AuthSupersededError, whatever else it would have rejected with), and it
   * stores nothing.
   */
  grantScope(scope: string): Promise<void>;
  /**
   * M4g Task 6. Whether the current token carries `scope` (as Google's answer listed it; an answer without `scope`
   * counts as carrying what was asked for). False when signed out or expired.
   */
  hasScope(scope: string): boolean;
  /**
   * M4g Task 6. On: every later signIn() asks for `scope` too, in the same window, as an optional extra (a user who
   * unticks it is still signed in, without it), and grantScope keeps it in the token it asks for. Off: stops. Opens
   * nothing by itself. Google's token lasts an hour and a sign-in asks only for what it names
   * (include_granted_scopes false), so without this an extra scope would last one token.
   */
  askAtSignIn(scope: string, on: boolean): void;
}

interface Session {
  token: string;
  account: Account;
  expiresAt: number;
  /** The scopes this token carries. */
  scopes: ReadonlySet<string>;
  /** It is in the storage, as far as this page knows: read from there or written there without a refusal. */
  stored: boolean;
  /** Its token came from grantScope: from a permission asked for the account already signed in, not from a sign-in. */
  fromGrant: boolean;
}

/** What is kept under GOOGLE_SESSION_KEY: the account, and the token with its end and scopes while it is live. */
type StoredSession = { account: Account; live: { token: string; expiresAt: number; scopes: string[] } | null };

/** Reads a stored value. Null for anything this version did not write. */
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
  /** Settles the window that is open now. Replaced when a new window opens. */
  let settleWindow: ((outcome: WindowOutcome) => void) | null = null;
  /** Bumped by a sign-out here, by one on another page while no sign-in window is open, and by each signIn(), so an older window's answer is dropped. */
  let generation = 0;
  /** Extra scopes asked for with every sign-in (askAtSignIn). */
  const kept = new Set<string>();

  /**
   * The stored session, or null. A value this version cannot read counts as none and is left as it is (another
   * version of the app, open on another page, may have written it); the next sign-in or sign-out replaces it.
   * A storage that throws counts as empty.
   */
  function readStored(): StoredSession | null {
    if (!storage) return null;
    try {
      const text = storage.getItem(GOOGLE_SESSION_KEY);
      return text === null ? null : parseStored(text);
    } catch {
      return null;
    }
  }

  /**
   * Stores the session, or with null removes it; whether it was. A storage that refuses (full, blocked) leaves the
   * session in memory only.
   */
  function writeStored(stored: StoredSession | null): boolean {
    if (!storage) return false;
    try {
      if (!stored) storage.removeItem(GOOGLE_SESSION_KEY);
      else storage.setItem(GOOGLE_SESSION_KEY, JSON.stringify({ v: 1, account: stored.account, ...stored.live }));
      return true;
    } catch {
      // Not stored: this page keeps working, and a reload starts signed out.
      return false;
    }
  }

  /** Whether another page removed a session this page had in the storage. A storage that cannot be read says nothing. */
  function removedFromStorage(was: Session): boolean {
    if (!storage || !was.stored) return false;
    try {
      return storage.getItem(GOOGLE_SESSION_KEY) === null;
    } catch {
      return false;
    }
  }

  /** Takes a token whose time is up out of the storage, leaving the account. A newer token another page stored is left alone. */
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

  /** Ends a session whose time is up (TOKEN_MARGIN_MS before its token's end): the token is dropped, the account kept for `expired`. */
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
      // A window left open by an earlier signIn() or grantScope() is superseded.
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

  /** about.get: the signed-in account's address and name. */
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

  /** Opens the window and checks its answer: a token that carries every scope in `required`. */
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
    // With granular consent the user can untick a scope. drive.file is needed for everything; an extra
    // scope is needed for what grantScope was asked for. An answer without `scope` is taken as granted.
    const granted = typeof r.scope === 'string' ? r.scope.split(/\s+/) : null;
    for (const scope of required) {
      if (granted && !granted.includes(scope)) {
        throw new AuthCancelledError(scope === DRIVE_FILE_SCOPE ? `${op}: access to the app's Google Drive files was not granted` : `${op}: the extra permission was not granted`);
      }
    }
    // What the token carries: as Google listed it (google.accounts.oauth2.hasGrantedAllScopes reads the same field,
    // https://developers.google.com/identity/oauth2/web/reference/js-reference), else what was asked for.
    const scopes = new Set(granted ?? (overrides.scope ?? DRIVE_FILE_SCOPE).split(/\s+/));
    return { token, expiresIn, receivedAt, scopes };
  }

  async function run(gen: number, hint: Account | null): Promise<void> {
    const google = await loadOnce();
    if (gen !== generation) throw new AuthSupersededError('signIn: replaced by a later sign-in or a sign-out');
    // An account already known: skip the account chooser, and let Google skip consent it already has.
    // Kept extra scopes (askAtSignIn) are asked for in the same window, but only drive.file is required.
    const extra = kept.size > 0 ? { scope: [DRIVE_FILE_SCOPE, ...kept].join(' '), include_granted_scopes: false } : {};
    const { token, expiresIn, receivedAt, scopes } = await askForToken('signIn', google, hint ? { ...extra, prompt: '', login_hint: hint.email } : { ...extra, prompt: 'select_account' }, [DRIVE_FILE_SCOPE]);
    const account = await fetchAccount(token);
    if (gen !== generation) throw new AuthSupersededError('signIn: replaced by a later sign-in or a sign-out');
    startSession({ token, account, expiresAt: receivedAt + expiresIn * 1000, scopes, fromGrant: false });
  }

  /** grantScope for the session `current` of generation `gen`; a failure once the generation has moved says nothing more. */
  async function grant(scope: string, current: Session, gen: number): Promise<void> {
    const google = await loadOnce();
    if (gen !== generation) throw new AuthSupersededError('grantScope: replaced by a sign-in or a sign-out');
    // include_granted_scopes false, as at sign-in: the token carries exactly drive.file, the kept extra scopes
    // (askAtSignIn, so that adding one scope does not drop another) and this one. Required: drive.file and this one.
    const scopes = [...new Set([DRIVE_FILE_SCOPE, ...kept, scope])];
    const answer = await askForToken('grantScope', google, { scope: scopes.join(' '), include_granted_scopes: false, prompt: '', login_hint: current.account.email }, [DRIVE_FILE_SCOPE, scope]);
    const account = await fetchAccount(answer.token);
    if (gen !== generation) throw new AuthSupersededError('grantScope: replaced by a sign-in or a sign-out');
    // A permission asked for one account never becomes a sign-in as another one.
    if (!sameAddress(account, current.account)) throw new AuthOtherAccountError('grantScope: another Google account answered than the one signed in');
    // The `storage` event of another page's sign-out may still be on its way here.
    if (removedFromStorage(current)) {
      signedOutElsewhere();
      throw new AuthSupersededError('grantScope: signed out on another page of this browser');
    }
    startSession({ token: answer.token, account, expiresAt: answer.receivedAt + answer.expiresIn * 1000, scopes: answer.scopes, fromGrant: true });
    publish();
  }

  /** Holds a session in memory and sets the timer of its end. */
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

  /**
   * Another page of this browser signed out: this page is signed out too. A grantScope in flight here is cancelled: it
   * asks for the account that has just signed out. A sign-in window open here is left to finish.
   */
  function signedOutElsewhere(): void {
    if (!signingIn) {
      generation++;
      settleWindow?.({ kind: 'superseded' });
    }
    // Written here by a grantScope before this page could see the sign-out: the sign-out came first, and wins.
    if (session?.fromGrant && readStored()?.live?.token === session.token) writeStored(null);
    clearExpiryTimer();
    session = null;
    expiredAccount = null;
    publish();
  }

  // What the page before this one left (a reload, or the last visit): a live token is a session again,
  // with no window and no request; one in its last TOKEN_MARGIN_MS or past its end leaves only its account, as `expired`.
  const left = readStored();
  if (left?.live && Date.now() < left.live.expiresAt - TOKEN_MARGIN_MS) {
    hold({ token: left.live.token, account: left.account, expiresAt: left.live.expiresAt, scopes: new Set(left.live.scopes), stored: true, fromGrant: false });
  } else if (left) {
    expiredAccount = left.account;
    if (left.live) writeStored({ account: left.account, live: null });
  }
  last = current();

  // Another page of this browser removed the stored session (it signed out, or the storage was cleared, which
  // the event reports with a null key): signedOutElsewhere. A session another page stored is not taken over:
  // this page keeps its own until a reload.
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
      // Loads the script ahead of the click, so that signIn() reaches requestAccessToken while the
      // browser still counts the click as the user's (a popup opened later is blocked). Nothing else.
      try {
        loadOnce().catch(() => {
          // loadOnce forgets a failed load; the next signIn tries again and reports it.
        });
      } catch {
        // A loadScript that throws synchronously: signIn will report it.
      }
    },

    async grantScope(scope) {
      checkExpiry();
      const current = session;
      if (!current || signingIn) throw new RemoteAuthError('grantScope: not signed in to Google');
      const gen = generation;
      await grant(scope, current, gen).catch((error: unknown) => {
        // Whatever it failed with: what it was asked for has ended.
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
      // Only forgotten: revoking would also take back the app's access to the files it was granted.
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

/** The same Google account: its address, whatever its case. */
function sameAddress(a: Account, b: Account): boolean {
  return a.email.toLowerCase() === b.email.toLowerCase();
}

function sameAccount(a: Account, b: Account): boolean {
  return a.email === b.email && a.name === b.name;
}

function copy(s: AuthState): AuthState {
  return 'account' in s ? { ...s, account: { ...s.account } } : { ...s };
}

/** Inserts Google's script once and resolves with `window.google`. */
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
