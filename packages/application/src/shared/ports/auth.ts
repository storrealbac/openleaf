export interface Account { email: string; name: string | null }
export type AuthState =
  | { status: 'signed-out' }
  | { status: 'signing-in' }
  | { status: 'signed-in'; account: Account; expiresAt: number }
  | { status: 'expired'; account: Account };
export class AuthCancelledError extends Error {}
export class AuthSupersededError extends AuthCancelledError {
  override readonly name = 'AuthSupersededError';
}
export class AuthOtherAccountError extends Error {
  override readonly name = 'AuthOtherAccountError';
}
export interface AuthPort {
  getState(): AuthState;
  onState(listener: (s: AuthState) => void): () => void;
  signIn(): Promise<void>;
  prepare(): void;
  signOut(): Promise<void>;
  token(): string | null;
}
