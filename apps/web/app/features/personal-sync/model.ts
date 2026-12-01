// What the switch "Keep my tags and my words in my Google Drive" shows: the
// core's PersonalSync state (@core/application, features/personal-sync/personal-sync.ts), the Google
// account's state and the screen's own "asking Google" (turnOn() still running here), folded
// into one thing to say. Pure, so it is tested on its own (apps/web/test/personal-sync.test.ts).
import type { PersonalSyncState } from '@core/application';

/**
 * - needs-sign-in: off, and nobody is signed in to Google: the switch is disabled and says signing in comes first
 *   (it never opens a window by itself). Declined, too, while a sign-in window is open: that window was opened without
 *   asking for the permission, so turning on now would end declined again with nothing asked.
 * - off: off, signed in: turning it on asks Google for the permission.
 * - turned-off: off, right after this person turned it off here: says that nothing was deleted anywhere.
 * - asking: Google's window, opened from the switch (this one, or one no longer on the screen), is open; or turnOn()
 *   runs here and the core has not moved yet. The switch is disabled and described by the text that says so.
 * - syncing, synced (with when), offline (signed out, or Drive unreachable: it syncs at the next chance).
 * - declined: the permission was not given; everything works on this device; "Try again".
 * - error: newer-app (Drive's file is from a newer app and was left alone), remote-full, other-account (another Google
 *   account answered in the window, so nothing was turned on), other.
 */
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
  /** The Google account is signed in now (not signed out, signing in or expired). */
  signedIn: boolean;
  /** The sign-in window is open. */
  signingIn?: boolean;
  /** turnOn() was called from this screen and has not settled. */
  asking: boolean;
  /** This person turned it off from this screen (cleared when it is turned on again). */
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

/** Whether the switch shows as on: this device syncs (or is about to). */
export function switchOn(shown: PersonalSyncShown): boolean {
  if (shown.kind === 'error') return shown.reason !== 'other-account';
  return shown.kind === 'asking' || shown.kind === 'syncing' || shown.kind === 'synced' || shown.kind === 'offline';
}

/** Whether the switch can be pressed: not while Google's window opened from it is open, and not to turn on while signed out or signing in. */
export function switchEnabled(shown: PersonalSyncShown): boolean {
  return shown.kind !== 'asking' && shown.kind !== 'needs-sign-in';
}

/** Whether "Try again" is offered: after a declined permission (signed in), and after an error. */
export function offersRetry(shown: PersonalSyncShown, signedIn: boolean): boolean {
  return signedIn && (shown.kind === 'declined' || shown.kind === 'error');
}

/** The keys under `projects:personalSync.status`. */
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

/** The key under `projects:personalSync.status` that says this state. */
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

/** When it last synced, in the reader's language and time zone (or `timeZone`, for tests). */
export function formatSyncedAt(at: number, language: string, timeZone?: string): string {
  return new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short', ...(timeZone ? { timeZone } : {}) }).format(at);
}
