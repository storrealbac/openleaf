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
  signOut(): Promise<void>;
  /** A token valid for at least 60 more seconds, or null. Never opens a window. */
  token(): string | null;
}
