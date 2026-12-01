import { AuthCancelledError, type Account, type AuthPort, type AuthState } from '../ports/auth';

export const TOKEN_MARGIN_MS = 60_000;

export const DEFAULT_ACCOUNT: Account = { email: 'ada@example.test', name: 'Ada Lovelace' };
export const DEFAULT_TOKEN_LIFETIME_MS = 3_600_000;

export interface FakeAuthOptions {
  account?: Account;
  lifetimeMs?: number;
  signedIn?: boolean;
  now?: () => number;
  tokenPrefix?: string;
}

export type SignInOutcome =
  | { kind: 'grant'; account?: Account; lifetimeMs?: number }
  | { kind: 'cancel' }
  | { kind: 'fail'; error: Error }
  | { kind: 'hold' };

export class FakeAuth implements AuthPort {
  windowsOpened = 0;
  tokensIssued = 0;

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

  prepare(): void {}

  async signOut(): Promise<void> {
    this.clearToken();
    if (this.state.status !== 'signed-out') this.set({ status: 'signed-out' });
  }

  token(): string | null {
    this.checkExpiry();
    return this.state.status === 'signed-in' ? this.currentToken : null;
  }

  nextSignIn(...outcomes: SignInOutcome[]): this {
    this.outcomes.push(...outcomes);
    return this;
  }

  cancelNextSignIn(): this {
    return this.nextSignIn({ kind: 'cancel' });
  }

  failNextSignIn(error: Error = new Error('the sign-in window could not open')): this {
    return this.nextSignIn({ kind: 'fail', error });
  }

  holdNextSignIn(): this {
    return this.nextSignIn({ kind: 'hold' });
  }

  get pendingSignIn(): { grant: (account?: Account, lifetimeMs?: number) => void; cancel: () => void } | null {
    return this.held;
  }

  grant(account: Account = this.account, lifetimeMs: number = this.lifetimeMs): void {
    this.issue(account, lifetimeMs, true);
  }

  expire(): void {
    if (this.state.status !== 'signed-in') return;
    const { account } = this.state;
    this.clearToken();
    this.set({ status: 'expired', account });
  }

  revoke(): void {
    this.clearToken();
    if (this.state.status !== 'signed-out') this.set({ status: 'signed-out' });
  }

  get listenerCount(): number {
    return this.listeners.size;
  }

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
    }, Math.max(0, lifetimeMs - TOKEN_MARGIN_MS));
  }

  private checkExpiry(): void {
    if (this.state.status === 'signed-in' && this.now() >= this.state.expiresAt - TOKEN_MARGIN_MS) this.expire();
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
