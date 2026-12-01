import { RemoteAuthError, RemoteNotFoundError, SharingUnavailableError, type AuthState } from '@core/application';

/*
 * The join screen's model (`/join#<file id>` and `/open?state=…`): what an answer moves the page to, and
 * which body it shows. The screen (JoinScreen.tsx) holds the state and calls these; Node tests reach them.
 */

export type JoinStage =
  | { status: 'invalid' }
  | { status: 'unavailable' }
  | { status: 'signed-out'; signingIn: boolean }
  | { status: 'opening' }
  | { status: 'needs-approval'; cancelled: boolean; busy: boolean }
  | { status: 'chooser-unavailable'; busy: boolean }
  | { status: 'not-found'; email: string | null }
  | { status: 'failed' }
  | { status: 'opened' };

/**
 * 'needs-sign-in': the open was refused for want of a token while the account still reads as signed in,
 * which is the token's last minute (AuthPort.token() gives nothing then, and no state change says so).
 */
export type JoinPhase = 'idle' | 'opening' | 'needs-sign-in' | 'needs-approval' | 'chooser-unavailable' | 'not-found' | 'failed' | 'opened';

/** Where the page goes after a step failed; `startOver`: the automatic open may run again. */
export interface JoinFailure {
  phase: JoinPhase;
  startOver: boolean;
}

/** After the open failed. `token` reads the sign-in's token (AuthPort.token()), only for an auth error. */
export function afterOpenFailure(error: unknown, o: { via: 'link' | 'open-with'; approved: boolean; token: () => string | null }): JoinFailure {
  if (error instanceof RemoteNotFoundError) {
    // A link to a file shared with this account: Google must first approve it for this app.
    return { phase: o.via === 'link' && !o.approved ? 'needs-approval' : 'not-found', startOver: false };
  }
  if (error instanceof RemoteAuthError && o.token() === null) {
    // Signed out meanwhile, or the token is in its last minute: the sign-in button is shown, and signing
    // in tries again. 'idle' would show "opening" with no control until the token's time is up.
    return { phase: 'needs-sign-in', startOver: true };
  }
  return { phase: 'failed', startOver: false };
}

/** After Google's chooser failed to give an answer. */
export function afterApproveFailure(error: unknown): JoinFailure {
  if (error instanceof SharingUnavailableError) return { phase: 'chooser-unavailable', startOver: false };
  if (error instanceof RemoteAuthError) return { phase: 'idle', startOver: true };
  return { phase: 'failed', startOver: false };
}

/** The body the page shows. */
export function joinStage(o: { drive: boolean; remoteId: string | null; phase: JoinPhase; auth: AuthState; cancelled: boolean; busy: boolean }): JoinStage {
  const { phase, auth } = o;
  if (!o.drive) return { status: 'unavailable' };
  if (o.remoteId === null) return { status: 'invalid' };
  if (phase === 'opened') return { status: 'opened' };
  if (auth.status !== 'signed-in') return { status: 'signed-out', signingIn: auth.status === 'signing-in' };
  if (phase === 'needs-sign-in') return { status: 'signed-out', signingIn: false };
  if (phase === 'idle' || phase === 'opening') return { status: 'opening' };
  if (phase === 'needs-approval') return { status: 'needs-approval', cancelled: o.cancelled, busy: o.busy };
  if (phase === 'not-found') return { status: 'not-found', email: auth.account.email };
  if (phase === 'chooser-unavailable') return { status: 'chooser-unavailable', busy: o.busy };
  return { status: phase };
}
