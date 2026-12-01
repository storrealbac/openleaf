import type { AuthPort, AuthState } from './ports/auth';

/** Work tied to the account signed in when it started (holdAccount). */
export interface AccountHold {
  /** That account has signed out, or another one has signed in, since the work started. */
  readonly ended: boolean;
  /** Stops watching the account. Call it when the work is over. */
  stop(): void;
}

/**
 * Ties work that takes more than one step to the account signed in now. The hold ends with a sign-out (also when the
 * same account signs in again afterwards: a sign-out means "stop") and with another account's sign-in. It goes on
 * through an expired sign-in, an open sign-in window and a new token of the same account.
 */
export function holdAccount(auth: Pick<AuthPort, 'getState' | 'onState'>): AccountHold {
  const account = addressOf(auth.getState());
  let ended = false;
  const off = auth.onState((s) => {
    // While the window is open nothing is decided: the account may come back with a new token.
    if (s.status === 'signing-in' || addressOf(s) === account) return;
    ended = true;
    off();
  });
  return {
    get ended() {
      return ended;
    },
    stop: off,
  };
}

/** The account's address, whatever its case; null when there is none. */
function addressOf(s: AuthState): string | null {
  return 'account' in s ? s.account.email.toLowerCase() : null;
}
