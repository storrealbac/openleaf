// Zotero in the compositions (M4c): which reference source a page gets, and
// the end-to-end switch to the Zotero simulator.
//
// - A deployed build: the real adapter (@lib/refs-zotero) on https://api.zotero.org,
//   its only possible address. Nothing is requested until the user connects: the
//   adapter keeps no key until then, and restore() (run once when the page's
//   services are made) reads the device's remembered key and makes no request
//   when there is none.
// - An end-to-end run sets `window.__zoteroSimulator` (a loopback origin) before
//   the app loads (tests/e2e/zotero.ts): the same adapter then talks to the
//   simulator (libs/refs-zotero/testing/server.mjs) instead.
//
// Like the Drive simulator switch (drive.ts), the switch exists only in a build
// made with VITE_E2E_HOOKS=1, which is how `bun run selftest` builds the app for its
// end-to-end layers. A deployed build does not have it, so no page script can
// send a Zotero key anywhere but api.zotero.org.
import type { ReferenceSourcePort } from '@core/application';
import { createZoteroSource } from '@lib/refs-zotero';

declare global {
  interface Window {
    /** Origin of the Zotero simulator, set by end-to-end tests before the app loads. */
    __zoteroSimulator?: string;
  }
}

const LOOPBACK_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):\d{1,5}$/;

/** The Zotero simulator's origin when an end-to-end run asked for it, else null. */
export function zoteroSimulatorOrigin(): string | null {
  if (import.meta.env['VITE_E2E_HOOKS'] !== '1') return null;
  if (typeof window === 'undefined') return null;
  const origin = window.__zoteroSimulator;
  return typeof origin === 'string' && LOOPBACK_ORIGIN.test(origin) ? origin : null;
}

/** The page's reference source. Makes no request; call once per page. */
export function zoteroReferences(): ReferenceSourcePort {
  const simulator = zoteroSimulatorOrigin();
  return simulator ? createZoteroSource({ baseUrl: simulator }) : createZoteroSource();
}

/**
 * Brings back a key remembered on this device, once, when the page starts. One
 * request when there is one, none when there is not. A failure (offline, Zotero
 * down) leaves the page unconnected; the user can connect again.
 */
export function restoreOnce(references: ReferenceSourcePort): void {
  references.restore().catch(() => {});
}
