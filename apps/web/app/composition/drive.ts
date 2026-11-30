// Google Drive in the compositions: which account and remote store a page gets,
// the end-to-end switch to the Drive simulator, and the test hooks that switch
// installs.
//
// Three cases, decided once per page:
// - The page was told to use the Drive simulator (an end-to-end run sets
//   `window.__driveSimulator` before the app loads, see tests/e2e/drive.ts):
//   FakeAuth signs in with no window, and the real Drive adapter talks to the
//   simulator. Test hooks are put on `window.__driveTest`.
// - VITE_GOOGLE_CLIENT_ID is set: Google sign-in and the Drive adapter. Google's
//   script loads on the first press of Sign in, not before.
// - Neither: inert stand-ins, and `drive: null` hides every Drive control.
//
// The simulator switch works only in a build made with VITE_E2E_HOOKS=1, which is
// how `pnpm selftest` builds the app for its end-to-end layers. A deployed build
// does not have it, so no page script can swap the account or the Drive address
// there. Within a test build it is read from a global and accepts only a loopback
// origin.
import type { AuthState, ProjectStorePort } from '@core/application';
import type { FakeAuth } from '@core/application/fakes';
import type { DriveServices } from './services';

declare global {
  interface Window {
    /** Origin of the Drive simulator, set by end-to-end tests before the app loads. */
    __driveSimulator?: string;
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
  /** Takes the simulator down (every Drive connection drops) or brings it back. */
  simulatorDown(on: boolean): Promise<void>;
}

const LOOPBACK_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):\d{1,5}$/;

/** The Drive simulator's origin when an end-to-end run asked for it, else null. */
export function driveSimulatorOrigin(): string | null {
  if (import.meta.env['VITE_E2E_HOOKS'] !== '1') return null;
  if (typeof window === 'undefined') return null;
  const origin = window.__driveSimulator;
  return typeof origin === 'string' && LOOPBACK_ORIGIN.test(origin) ? origin : null;
}

/** Puts the test hooks on `window.__driveTest`. */
export function installDriveTestHooks(auth: FakeAuth, simulatorOrigin: string): void {
  window.__driveTest = {
    grant: () => auth.grant(),
    expire: () => auth.expire(),
    revoke: () => auth.revoke(),
    cancelNextSignIn: () => {
      auth.cancelNextSignIn();
    },
    authState: () => auth.getState().status,
    windowsOpened: () => auth.windowsOpened,
    async simulatorDown(on) {
      await fetch(`${simulatorOrigin}/__sim/down`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ on }) });
    },
  };
}

/** The Drive services for an app whose projects live in `store`. */
export function driveServices(store: ProjectStorePort): DriveServices {
  return {
    async linkedProjects() {
      const linked = new Set<string>();
      for (const meta of await store.list()) {
        const stored = await store.load(meta.id);
        if (stored?.remote) linked.add(meta.id);
      }
      return linked;
    },
  };
}

/** A Drive file's name without the project-file extension, for display. */
export function remoteDisplayName(name: string): string {
  return name.replace(/\.texproj$/i, '') || name;
}
