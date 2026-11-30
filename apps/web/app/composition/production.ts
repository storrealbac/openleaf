// Plugs the real adapters into the core's ports. Created once per page, in the
// browser only (prerendering never calls it): the engine worker is large (about
// 1.2 GB once loaded), so every project opened on the page shares one compiler.
// Google Drive: see drive.ts for the three cases (simulator, client id, none).
import { createApp, type AuthPort, type CompilerPort, type RemoteProjectStorePort } from '@core/application';
import { FakeAuth, MemoryRemoteStore } from '@core/application/fakes';
import { createZipArchive } from '@lib/archive-zip';
import { createYjsDocuments } from '@lib/collab-yjs';
import { createBusytexCompiler } from '@lib/compiler-busytex';
import { createWebCrypto } from '@lib/crypto-web';
import { createDriveStore, createGoogleAuth } from '@lib/storage-gdrive';
import { createIndexedDbStore } from '@lib/storage-local';
import { inertCollab } from './collab-inert';
import { driveServices, driveSimulatorOrigin, installDriveTestHooks } from './drive';
import { monitorCompiler } from './instrumented';
import type { Services } from './services';

/** Where manifest.json and the TeX Live tree are served. */
export const ASSETS_BASE_URL: string = import.meta.env['VITE_ASSETS_BASE_URL'] ?? 'http://localhost:5190/';

/** IndexedDB database holding the projects. Neutral: no product name in storage identifiers. */
export const PROJECTS_DB_NAME = 'latex-projects';

/** The OAuth client id of the Google Cloud project, from apps/web/.env.local (gitignored). Unset: no Drive. */
export const GOOGLE_CLIENT_ID: string | null = clientIdFrom(import.meta.env['VITE_GOOGLE_CLIENT_ID']);

function clientIdFrom(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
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

/** The page's account and remote store, and whether Drive is offered at all. */
function remotePorts(): { auth: AuthPort; remote: RemoteProjectStorePort; enabled: boolean } {
  const simulator = driveSimulatorOrigin();
  if (simulator) {
    const auth = new FakeAuth();
    installDriveTestHooks(auth, simulator);
    return { auth, remote: createDriveStore({ auth, baseUrl: simulator }), enabled: true };
  }
  if (GOOGLE_CLIENT_ID) {
    // Nothing is fetched here: Google's script loads on the first signIn(), and the
    // store makes no call without a token.
    const auth = createGoogleAuth({ clientId: GOOGLE_CLIENT_ID });
    return { auth, remote: createDriveStore({ auth }), enabled: true };
  }
  // No client id: an account that stays signed out and a remote that refuses every
  // call for lack of a token. No request leaves the page.
  return { ...inertRemote(), enabled: false };
}

export function productionServices(): Services {
  if (services) return services;
  const { compiler: monitored, monitor } = monitorCompiler(sharedCompiler());
  const store = createIndexedDbStore(PROJECTS_DB_NAME);
  const { auth, remote, enabled } = remotePorts();
  const app = createApp({
    compiler: monitored,
    store,
    documents: createYjsDocuments(),
    archive: createZipArchive(),
    crypto: createWebCrypto(),
    auth,
    remote,
    // Live collaboration is not wired yet (M3b Task 6): no relay, and sharing refuses every call.
    ...inertCollab(),
    newId: () => crypto.randomUUID(),
    now: () => Date.now(),
  });
  services = { app, monitor, assetsBaseUrl: ASSETS_BASE_URL, drive: enabled ? driveServices(store) : null };
  return services;
}
