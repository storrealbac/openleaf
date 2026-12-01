import { RemoteAuthError, RemoteNotFoundError, SharingUnavailableError, holdAccount, type AuthPort, type AuthState } from '@core/application';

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

export type JoinPhase = 'idle' | 'opening' | 'needs-sign-in' | 'needs-approval' | 'chooser-unavailable' | 'not-found' | 'failed' | 'opened';

export interface JoinFailure {
  phase: JoinPhase;
  startOver: boolean;
}

export function afterOpenFailure(error: unknown, o: { via: 'link' | 'open-with'; approved: boolean; token: () => string | null }): JoinFailure {
  if (error instanceof RemoteNotFoundError) {
    return { phase: o.via === 'link' && !o.approved ? 'needs-approval' : 'not-found', startOver: false };
  }
  if (error instanceof RemoteAuthError && o.token() === null) {
    return { phase: 'needs-sign-in', startOver: true };
  }
  return { phase: 'failed', startOver: false };
}

export function afterApproveFailure(error: unknown): JoinFailure {
  if (error instanceof SharingUnavailableError) return { phase: 'chooser-unavailable', startOver: false };
  if (error instanceof RemoteAuthError) return { phase: 'idle', startOver: true };
  return { phase: 'failed', startOver: false };
}

export function openLink(o: {
  auth: AuthPort;
  via: 'link' | 'open-with';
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

export type ChooserAnswer = { kind: 'granted' } | { kind: 'cancelled' } | { kind: 'failed'; next: JoinFailure } | { kind: 'dropped' };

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

export function signedInAs(auth: AuthState): string | null {
  return auth.status === 'signed-in' ? auth.account.email.toLowerCase() : null;
}

export function phaseAfterAuth(phase: JoinPhase): JoinPhase {
  return phase === 'opened' ? phase : 'idle';
}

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
