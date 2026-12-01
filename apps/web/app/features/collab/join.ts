import { RemoteAuthError, RemoteNotFoundError, SharingUnavailableError, holdAccount, type AuthPort, type AuthState } from '@core/application';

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
 * 'needs-sign-in': the open was refused for want of a token (signed out, expired, or a sign-in window open meanwhile).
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
    // No token: the account is signed out, expired (from the token's last minute on) or signing in. The sign-in
    // button is shown, and signing in tries again.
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

/**
 * Opens the link's project for the account signed in now and tells the screen what came of it. An answer that arrives
 * after that account signed out, or after another one signed in, is dropped: the newest account's view wins, and it
 * starts its own open.
 */
export function openLink(o: {
  auth: AuthPort;
  via: 'link' | 'open-with';
  /** Google's chooser has granted the file. Read when the answer comes. */
  approved: () => boolean;
  open: () => Promise<string>;
  opened: (localId: string) => void;
  failed: (next: JoinFailure) => void;
}): void {
  const asker = holdAccount(o.auth);
  const told = (tell: () => void) => {
    asker.stop();
    if (!asker.ended) tell();
  };
  o.open().then(
    (localId) => told(() => o.opened(localId)),
    (error: unknown) => told(() => o.failed(afterOpenFailure(error, { via: o.via, approved: o.approved(), token: () => o.auth.token() }))),
  );
}

/** How a request for Google's chooser ended. 'dropped': the account that asked is no longer signed in. */
export type ChooserAnswer = { kind: 'granted' } | { kind: 'cancelled' } | { kind: 'failed'; next: JoinFailure } | { kind: 'dropped' };

/**
 * Asks Google to approve the file for the account signed in now. `ask` is called at once: Google's chooser may open
 * only inside the click. The request is over ('dropped') the moment that account is no longer signed in (signed out,
 * expired, another account), so no open of a later sign-in runs, or fails, with a request still pending; what Google
 * answers after that is not told. The function it returns gives the request up for the person: the chooser closes
 * (the signal aborts) and the screen is told 'cancelled' at once, whether Google answers or not.
 */
export function askForAccess(o: { auth: AuthPort; ask: (signal: AbortSignal) => Promise<'granted' | 'cancelled'>; answered: (answer: ChooserAnswer) => void }): () => void {
  const closing = new AbortController();
  const asker = signedInAs(o.auth.getState());
  let over = false;
  const settle = (answer: ChooserAnswer) => {
    if (over) return;
    over = true;
    off();
    o.answered(answer);
  };
  const off = o.auth.onState((s) => {
    if (signedInAs(s) !== asker) settle({ kind: 'dropped' });
  });
  o.ask(closing.signal).then(
    (outcome) => settle({ kind: outcome }),
    (error: unknown) => settle({ kind: 'failed', next: afterApproveFailure(error) }),
  );
  return () => {
    closing.abort();
    settle({ kind: 'cancelled' });
  };
}

/**
 * Escape calls `cancel` while a chooser is loading or open, wherever this page has the focus (a press inside Google's
 * frame never reaches it). Before any other listener: Google's dialog keeps some presses for itself. A press that closes
 * a menu of the page, or ends a composition (an input method), is not for the chooser. Returns the function that stops it.
 */
export function escapeCancels(page: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>, cancel: () => void): () => void {
  const onKey = (event: Event) => {
    const { key, isComposing, target } = event as KeyboardEvent;
    if (key !== 'Escape' || isComposing) return;
    if ((target as Partial<Element> | null)?.closest?.('[role="menu"], [role="listbox"]')) return;
    cancel();
  };
  page.addEventListener('keydown', onKey, { capture: true });
  return () => page.removeEventListener('keydown', onKey, { capture: true });
}

/** The signed-in account's address, whatever its case; null with none (signed out, expired, signing in). */
export function signedInAs(auth: AuthState): string | null {
  return auth.status === 'signed-in' ? auth.account.email.toLowerCase() : null;
}

/**
 * The phase after the signed-in account changed: signed in, signed out, or another one. The answer the last one got
 * (not found, failed, approval, a cancelled chooser) is dropped, also when it arrived between the two: the next
 * sign-in, maybe with the account the file was shared with, starts over.
 */
export function phaseAfterAuth(phase: JoinPhase): JoinPhase {
  return phase === 'opened' ? phase : 'idle';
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
