// The globals an end-to-end run sets on window before the app loads (tests/e2e/drive.ts,
// collab.ts, zotero.ts). They are read once per page, and only in a build made with
// VITE_E2E_HOOKS=1, which is how `bun run selftest` builds the app for its end-to-end
// layers: a deployed build never reads them, so no page script can swap the account or
// an address there.
//
// A global that is set but does not parse is a ConfigError: the service that depends on it
// is unavailable on that page and the error is written once. It never falls back to the
// real service (Google, api.zotero.org) or to the build's own values.
import { ConfigError } from '../config';

declare global {
  interface Window {
    /** Origin of the Drive simulator, set by end-to-end tests before the app loads. */
    __driveSimulator?: string;
    /** The fake account of this browser context, with the prefix of the tokens its FakeAuth issues. Only with `__driveSimulator`. */
    __driveAccount?: { email: string; name: string | null; tokenPrefix: string };
    /** ws:// loopback relays for this context's rooms. Only with `__driveSimulator`. */
    __collabRelays?: readonly string[];
    /** Origin of the Zotero simulator, set by end-to-end tests before the app loads. */
    __zoteroSimulator?: string;
  }
}

/** The globals as the page found them; `unknown`, because a test can set anything. */
export interface PageHooks {
  driveSimulator?: unknown;
  driveAccount?: unknown;
  collabRelays?: unknown;
  zoteroSimulator?: unknown;
}

/** This page's globals in a build with the test hooks; null in any other build, and outside a browser. */
export function pageHooks(e2eHooks: boolean): PageHooks | null {
  if (!e2eHooks || typeof window === 'undefined') return null;
  return {
    driveSimulator: window.__driveSimulator,
    driveAccount: window.__driveAccount,
    collabRelays: window.__collabRelays,
    zoteroSimulator: window.__zoteroSimulator,
  };
}

const LOOPBACK_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):\d{1,5}$/;

/** A simulator's origin: null when the page set none, the origin when it is on this machine, else a ConfigError. */
export function loopbackOrigin(value: unknown, variable: '__driveSimulator' | '__zoteroSimulator'): string | null | ConfigError {
  if (value === undefined) return null;
  if (typeof value === 'string' && LOOPBACK_ORIGIN.test(value)) return value;
  return new ConfigError(variable, 'not-loopback', `${JSON.stringify(value)} is not an http origin on this machine (localhost, 127.0.0.1 or [::1], with a port)`);
}
