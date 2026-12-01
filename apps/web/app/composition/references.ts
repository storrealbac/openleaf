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
// Like the Drive simulator switch, the switch exists only in a build made with
// VITE_E2E_HOOKS=1 (page-hooks.ts). A deployed build does not have it, so no page
// script can send a Zotero key anywhere but api.zotero.org. In a test build, a
// `__zoteroSimulator` that is not a loopback origin is a ConfigError: the page then
// has no Zotero at all, never api.zotero.org.
import type { ReferenceSourcePort } from '@core/application';
import { createZoteroSource } from '@lib/refs-zotero';
import { BUILD_CONFIG, ConfigError, reportConfigError } from '../config';
import { loopbackOrigin, pageHooks, type PageHooks } from './page-hooks';
import { inertReferences } from './references-inert';

/** The Zotero simulator's origin when an end-to-end run asked for it; null when not; a ConfigError for anything else. */
export function zoteroSimulatorOrigin(hooks: PageHooks | null = pageHooks(BUILD_CONFIG.e2eHooks)): string | null | ConfigError {
  return hooks ? loopbackOrigin(hooks.zoteroSimulator, '__zoteroSimulator') : null;
}

/** The page's reference source. Makes no request; call once per page. */
export function zoteroReferences(hooks: PageHooks | null): ReferenceSourcePort {
  const simulator = zoteroSimulatorOrigin(hooks);
  if (simulator instanceof ConfigError) {
    reportConfigError(simulator);
    return inertReferences;
  }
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
