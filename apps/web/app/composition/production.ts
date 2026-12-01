// Plugs the real adapters into the core's ports. Created once per page, in the
// browser only (prerendering never calls it): the engine worker is large (about
// 1.2 GB once loaded), so every project opened on the page shares one compiler.
// Configuration: app/config.ts reads the build's values once (BUILD_CONFIG); this
// file passes them down. A value that does not parse turns its service off on the
// page and is written once to the console; nothing falls back to another address.
// - TeX files: VITE_ASSETS_BASE_URL. No default in the code (the development server
//   has one in apps/web/.env.development). Without a valid one the engine is never
//   created, so nothing asks the page's own origin: warming up and every compile
//   reject with the ConfigError, which the compile status shows.
// Google Drive: see drive.ts for the three cases (simulator, client id, none).
// Collaboration: see collab.ts (relays, Picker settings).
// Zotero: see references.ts (api.zotero.org, or the simulator in a test build).
// End-to-end globals: page-hooks.ts.
// Personal data in Drive: createDrivePersonalRemote on the same Google sign-in;
// against the simulator, personal-remote.ts stands in for Google's consent to drive.appdata.
import { createApp, type AuthPort, type CollabTransportPort, type CompilerPort, type PersonalRemotePort, type RemoteProjectStorePort, type SharingPort } from '@core/application';
import { FakeAuth, MemoryRemoteStore } from '@core/application/fakes';
import { createZipArchive } from '@lib/archive-zip';
import { createYjsChats, createYjsDocuments } from '@lib/collab-yjs';
import { createBusytexCompiler } from '@lib/compiler-busytex';
import { createWebCrypto } from '@lib/crypto-web';
import { createDrivePersonalRemote, createDriveSharing, createDriveStore, createGoogleAuth } from '@lib/storage-gdrive';
import { httpPickerStandIn } from '@lib/storage-gdrive/testing/picker';
import { createIndexedDbOrganization, createIndexedDbPersonalSyncStore, createIndexedDbStore } from '@lib/storage-local';
import { BUILD_CONFIG, ConfigError, reportConfigError, type BuildConfig, type RelaySetting } from '../config';
import { inertSharing, inertTransport } from './collab-inert';
import { restoreOnce, zoteroReferences } from './references';
import { collabServices, googleSharing, pageRelays, relayTransport, type RelayTransportChoice } from './collab';
import { driveServices, installDriveTestHooks, testAccount } from './drive';
import { monitorCompiler } from './instrumented';
import { loopbackOrigin, pageHooks, type PageHooks } from './page-hooks';
import { simulatorScopes } from './personal-remote';
import type { Services } from './services';
import { spellingPorts } from './spelling';

/** IndexedDB database holding the projects. Neutral: no product name in storage identifiers. */
export const PROJECTS_DB_NAME = 'latex-projects';

/** This browser's localStorage, or null where it is missing or blocked (some browsers throw on access). */
function deviceStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/**
 * An engine for the TeX files at this address. Without a valid address, a stand-in whose
 * warm-up and runs reject with the ConfigError (written once): the core shows a rejected
 * warm-up as the compile's error, and nothing is fetched from anywhere.
 */
export function compilerFor(assetsBaseUrl: string | ConfigError): CompilerPort {
  if (!(assetsBaseUrl instanceof ConfigError)) return createBusytexCompiler({ assetsBaseUrl });
  reportConfigError(assetsBaseUrl);
  return {
    warmUp: () => Promise.reject(assetsBaseUrl),
    run: () => Promise.reject(assetsBaseUrl),
    dispose() {},
  };
}

let compiler: CompilerPort | null = null;

/** The page's one engine. */
export function sharedCompiler(): CompilerPort {
  compiler ??= compilerFor(BUILD_CONFIG.assetsBaseUrl);
  return compiler;
}

let services: Services | null = null;

/** Drive stand-ins that do nothing: signed out, and every remote call rejected. */
export function inertRemote(): { auth: FakeAuth; remote: MemoryRemoteStore } {
  const auth = new FakeAuth();
  return { auth, remote: new MemoryRemoteStore({ auth }) };
}

interface RemotePorts {
  auth: AuthPort;
  remote: RemoteProjectStorePort;
  sharing: SharingPort;
  transport: CollabTransportPort;
  /** The personal data's file in the app's hidden Drive folder; null without Drive (the sync then stays off). */
  personalRemote: PersonalRemotePort | null;
  enabled: boolean;
}

/** No Drive and no relay: an account that stays signed out and a remote that refuses every call for lack of a token. */
function withoutDrive(): RemotePorts {
  return { ...inertRemote(), sharing: inertSharing, transport: inertTransport, personalRemote: null, enabled: false };
}

/** The relays this page's rooms use: in an end-to-end run with the Drive simulator, the page's own; else the build's. */
export function pageRelaySetting(config: BuildConfig, hooks: PageHooks | null): RelaySetting {
  return pageRelays({ simulator: hooks?.driveSimulator !== undefined, collabRelays: hooks?.collabRelays, build: config.relays });
}

/**
 * The page's account, remote store, sharing and relays, and whether Drive is offered at all,
 * for this configuration and these end-to-end globals (null outside a test build).
 */
export function remotePorts(config: BuildConfig, hooks: PageHooks | null, choice: RelayTransportChoice = {}): RemotePorts {
  const simulator = loopbackOrigin(hooks?.driveSimulator, '__driveSimulator');
  if (simulator !== null) {
    // End-to-end run: the context's fake account, the simulator, a Picker stand-in that
    // approves through it, and the relays the test started (none unless it asked).
    // A global that does not parse leaves the page without Drive: never Google's, never the build's relays.
    if (simulator instanceof ConfigError) {
      reportConfigError(simulator);
      return withoutDrive();
    }
    const chosen = testAccount(hooks?.driveAccount);
    if (chosen instanceof ConfigError) {
      reportConfigError(chosen);
      return withoutDrive();
    }
    const auth = new FakeAuth(chosen ? { account: chosen.account, tokenPrefix: chosen.tokenPrefix } : {});
    const picker = httpPickerStandIn(simulator);
    // drive.appdata granted or declined by the simulator's consent (personal-remote.ts).
    const scopes = simulatorScopes(auth, simulator);
    installDriveTestHooks(auth, simulator, picker, scopes);
    return {
      auth,
      remote: createDriveStore({ auth, baseUrl: simulator }),
      sharing: createDriveSharing({ auth, apiKey: 'e2e-api-key', appId: 'e2e-app-id', baseUrl: simulator, loadPicker: () => picker.load() }),
      transport: relayTransport(pageRelaySetting(config, hooks), choice),
      personalRemote: createDrivePersonalRemote({ auth: scopes.auth, baseUrl: simulator, fetch: scopes.fetch }),
      enabled: true,
    };
  }
  if (config.googleClientId) {
    // Nothing is fetched here: Google's script loads on the first signIn() (or when the
    // pointer reaches a sign-in control), the store makes no call without a token, the
    // Picker loads only when the user asks to approve a file, and a socket opens only
    // for a shared project.
    // The sign-in is kept in this browser's localStorage, so that a page reload does not end it: the token
    // until its hour is up, then only the account (auth.ts). Reading it back sends nothing to Google.
    const auth = createGoogleAuth({ clientId: config.googleClientId, storage: deviceStorage() });
    // The personal data's adapter asks for drive.appdata through this same sign-in (grantScope, askAtSignIn).
    return {
      auth,
      remote: createDriveStore({ auth }),
      sharing: googleSharing(auth, { apiKey: config.googleApiKey, appId: config.googleAppId }),
      transport: relayTransport(config.relays, choice),
      personalRemote: createDrivePersonalRemote({ auth }),
      enabled: true,
    };
  }
  // No client id: no request leaves the page, and no relay is used (documented in collab.ts and
  // apps/web/README.md: collaboration needs Drive).
  return withoutDrive();
}

export function productionServices(): Services {
  if (services) return services;
  const { compiler: monitored, monitor } = monitorCompiler(sharedCompiler());
  const store = createIndexedDbStore(PROJECTS_DB_NAME);
  const hooks = pageHooks(BUILD_CONFIG.e2eHooks);
  const { auth, remote, sharing, transport, personalRemote, enabled } = remotePorts(BUILD_CONFIG, hooks);
  const references = zoteroReferences(hooks);
  const app = createApp({
    compiler: monitored,
    store,
    documents: createYjsDocuments(),
    archive: createZipArchive(),
    crypto: createWebCrypto(),
    auth,
    remote,
    transport,
    sharing,
    references,
    newId: () => crypto.randomUUID(),
    now: () => Date.now(),
    // The app's language: the i18n setup has put it on <html lang> before the app renders.
    ...spellingPorts(document.documentElement.lang),
    organization: createIndexedDbOrganization(),
    chats: createYjsChats(),
    // Tags, archive, trash, left projects and personal words in the user's Drive, when they turn it on; null without
    // Drive, which createApp takes as "the personal sync stays off".
    personalRemote,
    personalSyncStore: createIndexedDbPersonalSyncStore(),
  });
  restoreOnce(references);
  services = { app, monitor, assetsBaseUrl: BUILD_CONFIG.assetsBaseUrl, drive: enabled ? driveServices(store) : null, collab: collabServices(enabled, transport) };
  return services;
}
