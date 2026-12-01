export interface Account { email: string; name: string | null }
export type AuthState =
  | { status: 'signed-out' }
  | { status: 'signing-in' }
  | { status: 'signed-in'; account: Account; expiresAt: number }
  | { status: 'expired'; account: Account };
export class AuthCancelledError extends Error {}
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
  /** A token valid for at least 60 more seconds, or null. Never opens a window. */
  token(): string | null;
}
