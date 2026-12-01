import type { PersonalSyncState } from '@core/application';

export type PersonalSyncShown =
  | { kind: 'needs-sign-in' }
  | { kind: 'off' }
  | { kind: 'turned-off' }
  | { kind: 'asking' }
  | { kind: 'syncing' }
  | { kind: 'synced'; at: number | null }
  | { kind: 'offline' }
  | { kind: 'declined' }
  | { kind: 'error'; reason: 'newer-app' | 'remote-full' | 'other-account' | 'other' };

export type PersonalSyncKind = PersonalSyncShown['kind'];

export interface ShownInput {
  state: PersonalSyncState;
  signedIn: boolean;
  signingIn?: boolean;
  asking: boolean;
  turnedOff: boolean;
}

export function shownOf({ state, signedIn, signingIn = false, asking, turnedOff }: ShownInput): PersonalSyncShown {
  const status = state.status;
  if (state.asking || (asking && (status === 'off' || status === 'declined' || status === 'error'))) return { kind: 'asking' };
  switch (status) {
    case 'off':
      if (!signedIn) return { kind: 'needs-sign-in' };
      return turnedOff ? { kind: 'turned-off' } : { kind: 'off' };
    case 'declined':
      return { kind: signingIn ? 'needs-sign-in' : 'declined' };
    case 'syncing':
      return { kind: 'syncing' };
    case 'synced':
      return { kind: 'synced', at: state.syncedAt };
    case 'offline':
      return { kind: 'offline' };
    case 'error':
      return { kind: 'error', reason: state.reason ?? 'other' };
  }
}

export function switchOn(shown: PersonalSyncShown): boolean {
  if (shown.kind === 'error') return shown.reason !== 'other-account';
  return shown.kind === 'asking' || shown.kind === 'syncing' || shown.kind === 'synced' || shown.kind === 'offline';
}

export function switchEnabled(shown: PersonalSyncShown): boolean {
  return shown.kind !== 'asking' && shown.kind !== 'needs-sign-in';
}

export function offersRetry(shown: PersonalSyncShown, signedIn: boolean): boolean {
  return signedIn && (shown.kind === 'declined' || shown.kind === 'error');
}

export type PersonalSyncStatusKey =
  | 'needsSignIn'
  | 'off'
  | 'turnedOff'
  | 'asking'
  | 'syncing'
  | 'synced'
  | 'syncedNoTime'
  | 'offline'
  | 'declined'
  | 'newerApp'
  | 'remoteFull'
  | 'otherAccount'
  | 'other';

const ERROR_KEYS = { 'newer-app': 'newerApp', 'remote-full': 'remoteFull', 'other-account': 'otherAccount', other: 'other' } as const satisfies Record<
  Extract<PersonalSyncShown, { kind: 'error' }>['reason'],
  PersonalSyncStatusKey
>;

export function statusKey(shown: PersonalSyncShown): PersonalSyncStatusKey {
  switch (shown.kind) {
    case 'needs-sign-in':
      return 'needsSignIn';
    case 'turned-off':
      return 'turnedOff';
    case 'synced':
      return shown.at === null ? 'syncedNoTime' : 'synced';
    case 'error':
      return ERROR_KEYS[shown.reason];
    case 'off':
    case 'asking':
    case 'syncing':
    case 'offline':
    case 'declined':
      return shown.kind;
  }
}

export function formatSyncedAt(at: number, language: string, timeZone?: string): string {
  return new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short', ...(timeZone ? { timeZone } : {}) }).format(at);
}
