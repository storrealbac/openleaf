// Google Drive in the compositions: which account and remote store a page gets,
// the end-to-end switch to the Drive simulator, and the test hooks that switch
// installs.
//
// Three cases, decided once per page:
// - The page was told to use the Drive simulator (an end-to-end run sets
//   `window.__driveSimulator` before the app loads, see tests/e2e/drive.ts):
//   FakeAuth signs in with no window, and the real Drive adapter talks to the
//   simulator. Test hooks are put on `window.__driveTest`. Two more globals
//   only count then: `window.__driveAccount` picks the context's fake account
//   (the simulator maps its token prefix to that account), and
//   `window.__collabRelays` lists the loopback relays its rooms use. Sharing
//   uses the real Drive adapter with a Picker stand-in that approves through
//   the simulator (`__driveTest.nextPicker` scripts it).
// - VITE_GOOGLE_CLIENT_ID is set: Google sign-in and the Drive adapter. Google's
//   script loads on the first press of Sign in, not before.
// - Neither: inert stand-ins, and `drive: null` hides every Drive control.
//
// The simulator switch works only in a build made with VITE_E2E_HOOKS=1, which is
// how `bun run selftest` builds the app for its end-to-end layers. A deployed build
// does not have it, so no page script can swap the account or the Drive address
// there. Within a test build it is read from a global and accepts only a loopback
// origin.
import type { Account, AuthState, ProjectStorePort } from '@core/application';
import type { FakeAuth } from '@core/application/fakes';
import type { PickerOutcome } from '@lib/storage-gdrive/testing/picker';
import type { DriveServices } from './services';

declare global {
  interface Window {
    /** Origin of the Drive simulator, set by end-to-end tests before the app loads. */
    __driveSimulator?: string;
    /** The fake account of this browser context, with the prefix of the tokens its FakeAuth issues. Only with `__driveSimulator`. */
    __driveAccount?: { email: string; name: string | null; tokenPrefix: string };
    /** ws:// loopback relays for this context's rooms. Only with `__driveSimulator`. */
    __collabRelays?: readonly string[];
    /** Installed only when `__driveSimulator` is set. */
    __driveTest?: DriveTestHooks;
  }
}

/** What an end-to-end test can do to the page's Google account and to the simulator. */
export interface DriveTestHooks {
  /** Signs in with no window, as if the user had just done it. */
  grant(): void;
  /** Ends the token now: the account shows as expired, and Drive calls fail for lack of a token. */
  expire(): void;
  /** Signed out, as if the user removed the app's access. */
  revoke(): void;
  /** The next sign-in window is closed by the user. */
  cancelNextSignIn(): void;
  /** The account's state, for assertions. */
  authState(): AuthState['status'];
  /** Sign-in windows opened so far: nothing but a press of a sign-in control may open one. */
  windowsOpened(): number;
  /** M4g Task 6: windows that asked for one more scope (the personal sync's drive.appdata) so far. */
  scopeWindowsOpened(): number;
  /** Takes the simulator down (every Drive connection drops) or brings it back. */
  simulatorDown(on: boolean): Promise<void>;
  /** What the next Google Picker does: grant (approve the file), cancel, or not load at all. */
  nextPicker(outcome: Extract<PickerOutcome, 'grant' | 'cancel' | 'unavailable' | 'error' | 'silent'>): void;
}

const LOOPBACK_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):\d{1,5}$/;
const LOOPBACK_RELAY = /^ws:\/\/(localhost|127\.0\.0\.1|\[::1\]):\d{1,5}$/;
const TOKEN_PREFIX = /^[a-z][a-z0-9]{0,15}-token-$/;
const EMAIL = /^[^\s@]{1,64}@[a-z0-9.-]{1,64}\.test$/;

/** The Drive simulator's origin when an end-to-end run asked for it, else null. */
export function driveSimulatorOrigin(): string | null {
  if (import.meta.env['VITE_E2E_HOOKS'] !== '1') return null;
  if (typeof window === 'undefined') return null;
  const origin = window.__driveSimulator;
  return typeof origin === 'string' && LOOPBACK_ORIGIN.test(origin) ? origin : null;
}

/**
 * The fake account an end-to-end context asked for, or null for FakeAuth's default
 * (ada@example.test with fake-token-N, as e2e 30 to 38 use). Only an `.test`
 * address and a short `<name>-token-` prefix are accepted.
 */
export function testAccount(): { account: Account; tokenPrefix: string } | null {
  if (driveSimulatorOrigin() === null) return null;
  const wanted = window.__driveAccount;
  if (!wanted || typeof wanted !== 'object') return null;
  const { email, name, tokenPrefix } = wanted;
  if (typeof email !== 'string' || !EMAIL.test(email) || typeof tokenPrefix !== 'string' || !TOKEN_PREFIX.test(tokenPrefix)) return null;
  return { account: { email, name: typeof name === 'string' && name !== '' ? name : null }, tokenPrefix };
}

/** The relays an end-to-end context asked for (ws:// on this machine only), or null. */
export function testRelays(): string[] | null {
  if (driveSimulatorOrigin() === null) return null;
  const wanted: unknown = window.__collabRelays;
  if (!Array.isArray(wanted)) return null;
  const relays = wanted.filter((r): r is string => typeof r === 'string' && LOOPBACK_RELAY.test(r));
  return relays.length > 0 && relays.length === wanted.length ? [...new Set(relays)] : null;
}

/** Puts the test hooks on `window.__driveTest`. */
export function installDriveTestHooks(
  auth: FakeAuth,
  simulatorOrigin: string,
  picker: { next(outcome: PickerOutcome): void },
  scopes: { windowsOpened(): number } = { windowsOpened: () => 0 },
): void {
  window.__driveTest = {
    grant: () => auth.grant(),
    expire: () => auth.expire(),
    revoke: () => auth.revoke(),
    cancelNextSignIn: () => {
      auth.cancelNextSignIn();
    },
    authState: () => auth.getState().status,
    windowsOpened: () => auth.windowsOpened,
    scopeWindowsOpened: () => scopes.windowsOpened(),
    async simulatorDown(on) {
      await fetch(`${simulatorOrigin}/__sim/down`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ on }) });
    },
    nextPicker: (outcome) => picker.next(outcome),
  };
}

/** The Drive services for an app whose projects live in `store`. */
export function driveServices(store: ProjectStorePort): DriveServices {
  return {
    // The listing says which projects are linked (ProjectMeta.remoteId): no project is loaded.
    async linkedProjects() {
      return new Set((await store.list()).filter((meta) => meta.remoteId !== null).map((meta) => meta.id));
    },
  };
}

/** A Drive file's name without the project-file extension, for display. */
export function remoteDisplayName(name: string): string {
  return name.replace(/\.texproj$/i, '') || name;
}
