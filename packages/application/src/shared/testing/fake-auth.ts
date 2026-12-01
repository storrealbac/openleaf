import { AuthCancelledError, type Account, type AuthPort, type AuthState } from '../ports/auth';

/** How long before expiry token() stops handing out the token (the port promises 60 more seconds). */
export const TOKEN_MARGIN_MS = 60_000;

export const DEFAULT_ACCOUNT: Account = { email: 'ada@example.test', name: 'Ada Lovelace' };
export const DEFAULT_TOKEN_LIFETIME_MS = 3_600_000;

export interface FakeAuthOptions {
  /** The account a sign-in grants unless the outcome names another. Default DEFAULT_ACCOUNT. */
  account?: Account;
  /** How long a granted token lives. Default one hour, as Google's. */
  lifetimeMs?: number;
  /** Start signed in (no window counted). Default false. */
  signedIn?: boolean;
  /** Clock. Default Date.now, so Vitest fake timers control it. */
  now?: () => number;
  /**
   * What tokens start with; a counter follows. Default 'fake-token-'. Two accounts
   * that talk to one remote stand-in need different prefixes, or it cannot tell them apart.
   */
  tokenPrefix?: string;
}

/** What the next sign-in window does. */
export type SignInOutcome =
  | { kind: 'grant'; account?: Account; lifetimeMs?: number }
  | { kind: 'cancel' }
  | { kind: 'fail'; error: Error }
  /** The window stays open until the test calls `pendingSignIn.grant()` or `.cancel()`. */
  | { kind: 'hold' };

/**
 * AuthPort for tests, with a token that really expires.
 *
 * - `signIn()` "opens a window" (counted in `windowsOpened`), goes to
 *   `signing-in` before it returns, and settles on a microtask with the next
 *   scripted outcome (default: grant). Set outcomes with `nextSignIn()`,
 *   `cancelNextSignIn()`, `failNextSignIn()` or `holdNextSignIn()`.
 * - The token expires at `expiresAt`: a timer (setTimeout, so fake timers drive
 *   it) moves the state to `expired`, and `token()` returns null from 60 s
 *   before. Nothing ever opens a window by itself.
 * - `grant()` signs in with no window (a test hook standing in for a user who
 *   signed in), `expire()` ends the token now, `revoke()` signs out as if the
 *   user removed the app's access.
 */
export class FakeAuth implements AuthPort {
  /** Sign-in windows opened so far (signIn() calls that were not joined to an open one). */
  windowsOpened = 0;
  /** Tokens handed out so far; each grant issues a new one. */
  tokensIssued = 0;
  /** prepare() calls so far. */
  prepared = 0;

  private state: AuthState = { status: 'signed-out' };
  private currentToken: string | null = null;
  private readonly listeners = new Set<(s: AuthState) => void>();
  private readonly outcomes: SignInOutcome[] = [];
  private expiryTimer: ReturnType<typeof setTimeout> | null = null;
  private pending: Promise<void> | null = null;
  private held: { grant: (account?: Account, lifetimeMs?: number) => void; cancel: () => void } | null = null;
  private readonly account: Account;
  private readonly lifetimeMs: number;
  private readonly now: () => number;
  private readonly tokenPrefix: string;

  constructor(options: FakeAuthOptions = {}) {
    this.account = options.account ?? DEFAULT_ACCOUNT;
    this.lifetimeMs = options.lifetimeMs ?? DEFAULT_TOKEN_LIFETIME_MS;
    this.now = options.now ?? (() => Date.now());
    this.tokenPrefix = options.tokenPrefix ?? 'fake-token-';
    if (options.signedIn) this.issue(this.account, this.lifetimeMs, false);
  }

  // --- AuthPort ---

  getState(): AuthState {
    this.checkExpiry();
    return copyState(this.state);
  }

  onState(listener: (s: AuthState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  signIn(): Promise<void> {
    // A second call while the window is open joins it rather than opening another.
    if (this.pending) return this.pending;
    this.checkExpiry();
    this.windowsOpened++;
    const before = this.state;
    const outcome = this.outcomes.shift() ?? { kind: 'grant' };
    this.set({ status: 'signing-in' });
    const settle = (result: SignInOutcome): void => {
      this.pending = null;
      this.held = null;
      if (result.kind === 'grant') {
        this.issue(result.account ?? this.account, result.lifetimeMs ?? this.lifetimeMs, true);
        return;
      }
      this.set(before.status === 'signing-in' ? { status: 'signed-out' } : before);
      this.checkExpiry();
      if (result.kind === 'fail') throw result.error;
      throw new AuthCancelledError('the sign-in window was closed');
    };
    const run = async (): Promise<void> => {
      if (outcome.kind === 'hold') {
        const result = await new Promise<SignInOutcome>((resolve) => {
          this.held = {
            grant: (account, lifetimeMs) => resolve({ kind: 'grant', ...(account ? { account } : {}), ...(lifetimeMs !== undefined ? { lifetimeMs } : {}) }),
            cancel: () => resolve({ kind: 'cancel' }),
          };
        });
        settle(result);
        return;
      }
      await Promise.resolve();
      settle(outcome);
    };
    this.pending = run();
    return this.pending;
  }

  /** Counts the call (`prepared`); loads nothing, opens nothing, changes no state. */
  prepare(): void {
    this.prepared++;
  }

  async signOut(): Promise<void> {
    this.clearToken();
    if (this.state.status !== 'signed-out') this.set({ status: 'signed-out' });
  }

  token(): string | null {
    this.checkExpiry();
    if (this.state.status !== 'signed-in' || this.currentToken === null) return null;
    return this.now() < this.state.expiresAt - TOKEN_MARGIN_MS ? this.currentToken : null;
  }

  // --- scripting ---

  /** Queue what the next sign-in windows do, in order. Unscripted windows grant. */
  nextSignIn(...outcomes: SignInOutcome[]): this {
    this.outcomes.push(...outcomes);
    return this;
  }

  /** The user closes the next sign-in window: signIn() rejects with AuthCancelledError. */
  cancelNextSignIn(): this {
    return this.nextSignIn({ kind: 'cancel' });
  }

  /** The next sign-in fails with `error` (a blocked popup, a provider error). */
  failNextSignIn(error: Error = new Error('the sign-in window could not open')): this {
    return this.nextSignIn({ kind: 'fail', error });
  }

  /** The next sign-in window stays open until `pendingSignIn` is granted or cancelled. */
  holdNextSignIn(): this {
    return this.nextSignIn({ kind: 'hold' });
  }

  /** The open held window, or null. */
  get pendingSignIn(): { grant: (account?: Account, lifetimeMs?: number) => void; cancel: () => void } | null {
    return this.held;
  }

  /** Signs in with no window, as if the user had just done it. Counts no window. */
  grant(account: Account = this.account, lifetimeMs: number = this.lifetimeMs): void {
    this.issue(account, lifetimeMs, true);
  }

  /** Ends the token now: the state becomes `expired` (when signed in) and token() returns null. */
  expire(): void {
    if (this.state.status !== 'signed-in') return;
    const { account } = this.state;
    this.clearToken();
    this.set({ status: 'expired', account });
  }

  /** The user removed the app's access: signed out, no token. */
  revoke(): void {
    this.clearToken();
    if (this.state.status !== 'signed-out') this.set({ status: 'signed-out' });
  }

  /** Listeners currently subscribed, so a test can check nothing leaks after close(). */
  get listenerCount(): number {
    return this.listeners.size;
  }

  // --- internals ---

  private issue(account: Account, lifetimeMs: number, notify: boolean): void {
    this.clearToken();
    this.tokensIssued++;
    this.currentToken = `${this.tokenPrefix}${this.tokensIssued}`;
    const expiresAt = this.now() + lifetimeMs;
    const state: AuthState = { status: 'signed-in', account: { ...account }, expiresAt };
    if (notify) this.set(state);
    else this.state = state;
    this.expiryTimer = setTimeout(() => {
      this.expiryTimer = null;
      this.checkExpiry();
    }, Math.max(0, lifetimeMs));
  }

  /** Moves a signed-in state past its expiresAt to `expired`. */
  private checkExpiry(): void {
    if (this.state.status === 'signed-in' && this.now() >= this.state.expiresAt) this.expire();
  }

  private clearToken(): void {
    if (this.expiryTimer !== null) clearTimeout(this.expiryTimer);
    this.expiryTimer = null;
    this.currentToken = null;
  }

  private set(state: AuthState): void {
    this.state = state;
    for (const listener of [...this.listeners]) listener(copyState(state));
  }
}

function copyState(s: AuthState): AuthState {
  return 'account' in s ? { ...s, account: { ...s.account } } : { ...s };
}
