import type { AuthPort, AuthState } from './ports/auth';

export interface AccountHold {
  readonly ended: boolean;
  stop(): void;
}

export function holdAccount(auth: Pick<AuthPort, 'getState' | 'onState'>): AccountHold {
  const account = addressOf(auth.getState());
  let ended = false;
  const off = auth.onState((s) => {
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

function addressOf(s: AuthState): string | null {
  return 'account' in s ? s.account.email.toLowerCase() : null;
}
