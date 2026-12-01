export interface Account { email: string; name: string | null }
/**
 * expired: the token is in its last 60 seconds or past its end, so token() gives none; the account is kept for the
 * next sign-in. The state becomes `expired` at that moment, which is 60 seconds before `expiresAt`, the token's end.
 */
export type AuthState =
  | { status: 'signed-out' }
  | { status: 'signing-in' }
  | { status: 'signed-in'; account: Account; expiresAt: number }
  | { status: 'expired'; account: Account };
export class AuthCancelledError extends Error {}
/**
 * The request ended with nobody answering in the provider's window: a sign-out (here or on another page of this
 * browser), a later sign-in or a later window came first. Not the user's refusal, which is a plain AuthCancelledError.
 */
export class AuthSupersededError extends AuthCancelledError {
  override readonly name = 'AuthSupersededError';
}
/** The provider's window, opened for the signed-in account, was answered by another account. The session is as it was. */
export class AuthOtherAccountError extends Error {
  override readonly name = 'AuthOtherAccountError';
}
export interface AuthPort {
  getState(): AuthState;
  onState(listener: (s: AuthState) => void): () => void;
  /** Opens the provider's sign-in window. Call it only inside a user gesture. Rejects with AuthCancelledError when the user closes the window. */
  signIn(): Promise<void>;
  /**
   * May load whatever `signIn` needs, so that the window can open inside the click.
   * Called when the user shows intent (pointer over, or focus on, the sign-in control).
   * Opens no window, changes no state, never throws, safe to call many times.
   */
  prepare(): void;
  signOut(): Promise<void>;
  /** A token valid for at least 60 more seconds, or null (then the state is not `signed-in`). Never opens a window. */
  token(): string | null;
}
