// Plugs the real adapters into the core's ports. Created once per page, in the
// browser only (prerendering never calls it): the engine worker is large (about
// 1.2 GB once loaded), so every project opened on the page shares one compiler.
// Google Drive: see drive.ts for the three cases (simulator, client id, none).
// Collaboration: see collab.ts (relays, Picker settings).
// Zotero: see references.ts (api.zotero.org, or the simulator in a test build).
// Personal data in Drive (M4g Task 6): createDrivePersonalRemote on the same Google sign-in;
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
import { inertSharing, inertTransport } from './collab-inert';
import { restoreOnce, zoteroReferences } from './references';
import { RELAY_URLS, collabServices, googleSharing, relayTransport } from './collab';
import { driveServices, driveSimulatorOrigin, installDriveTestHooks, testAccount, testRelays } from './drive';
import { monitorCompiler } from './instrumented';
import { simulatorScopes } from './personal-remote';
import type { Services } from './services';
import { spellingPorts } from './spelling';

/**
 * Where manifest.json and the TeX Live tree are served. Only the development server has a
 * default (the local server of infra/texlive): a build must be told, so that no build carries
 * a localhost address (infra/release/checks.mjs refuses one). Without it a build asks its own
 * origin, finds no manifest, and the compile status says so.
 */
export const ASSETS_BASE_URL: string = import.meta.env['VITE_ASSETS_BASE_URL'] ?? (import.meta.env.DEV ? 'http://localhost:5190/' : '');

/** IndexedDB database holding the projects. Neutral: no product name in storage identifiers. */
export const PROJECTS_DB_NAME = 'latex-projects';

/** The OAuth client id of the Google Cloud project, from apps/web/.env.local (gitignored). Unset: no Drive. */
export const GOOGLE_CLIENT_ID: string | null = clientIdFrom(import.meta.env['VITE_GOOGLE_CLIENT_ID']);

function clientIdFrom(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/** This browser's localStorage, or null where it is missing or blocked (some browsers throw on access). */
function deviceStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

let compiler: CompilerPort | null = null;

/** The page's one engine. */
export function sharedCompiler(): CompilerPort {
  compiler ??= createBusytexCompiler({ assetsBaseUrl: ASSETS_BASE_URL });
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
  /** M4g Task 6: the personal data's file in the app's hidden Drive folder; null without Drive (the sync then stays off). */
  personalRemote: PersonalRemotePort | null;
  enabled: boolean;
}

/** The page's account, remote store, sharing and relays, and whether Drive is offered at all. */
function remotePorts(): RemotePorts {
  const simulator = driveSimulatorOrigin();
  if (simulator) {
    // End-to-end run: the context's fake account, the simulator, a Picker stand-in that
    // approves through it, and the relays the test started (none unless it asked).
    const chosen = testAccount();
    const auth = new FakeAuth(chosen ? { account: chosen.account, tokenPrefix: chosen.tokenPrefix } : {});
    const picker = httpPickerStandIn(simulator);
    // drive.appdata granted or declined by the simulator's consent (personal-remote.ts).
    const scopes = simulatorScopes(auth, simulator);
    installDriveTestHooks(auth, simulator, picker, scopes);
    return {
      auth,
      remote: createDriveStore({ auth, baseUrl: simulator }),
      sharing: createDriveSharing({ auth, apiKey: 'e2e-api-key', appId: 'e2e-app-id', baseUrl: simulator, loadPicker: () => picker.load() }),
      transport: relayTransport(testRelays() ?? RELAY_URLS),
      personalRemote: createDrivePersonalRemote({ auth: scopes.auth, baseUrl: simulator, fetch: scopes.fetch }),
      enabled: true,
    };
  }
  if (GOOGLE_CLIENT_ID) {
    // Nothing is fetched here: Google's script loads on the first signIn() (or when the
    // pointer reaches a sign-in control), the store makes no call without a token, the
    // Picker loads only when the user asks to approve a file, and a socket opens only
    // for a shared project.
    // The sign-in is kept in this browser's localStorage, so that a page reload does not end it: the token
    // until its hour is up, then only the account (auth.ts). Reading it back sends nothing to Google.
    const auth = createGoogleAuth({ clientId: GOOGLE_CLIENT_ID, storage: deviceStorage() });
    // The personal data's adapter asks for drive.appdata through this same sign-in (grantScope, askAtSignIn).
    return {
      auth,
      remote: createDriveStore({ auth }),
      sharing: googleSharing(auth),
      transport: relayTransport(RELAY_URLS),
      personalRemote: createDrivePersonalRemote({ auth }),
      enabled: true,
    };
  }
  // No client id: an account that stays signed out and a remote that refuses every
  // call for lack of a token. No request leaves the page, and no relay is used.
  return { ...inertRemote(), sharing: inertSharing, transport: inertTransport, personalRemote: null, enabled: false };
}

export function productionServices(): Services {
  if (services) return services;
  const { compiler: monitored, monitor } = monitorCompiler(sharedCompiler());
  const store = createIndexedDbStore(PROJECTS_DB_NAME);
  const { auth, remote, sharing, transport, personalRemote, enabled } = remotePorts();
  const references = zoteroReferences();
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
    // M4g Task 6: tags, archive, trash, left projects and personal words in the user's Drive, when they turn it on.
    ...(personalRemote ? { personalRemote } : {}),
    personalSyncStore: createIndexedDbPersonalSyncStore(),
  });
  restoreOnce(references);
  services = { app, monitor, assetsBaseUrl: ASSETS_BASE_URL, drive: enabled ? driveServices(store) : null, collab: collabServices(enabled, transport) };
  return services;
}
