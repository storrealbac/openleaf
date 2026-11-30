// Plugs the real adapters into the core's ports. Created once per page, in the
// browser only (prerendering never calls it): the engine worker is large (about
// 1.2 GB once loaded), so every project opened on the page shares one compiler.
import { createApp, type CompilerPort } from '@core/application';
import { FakeAuth, MemoryRemoteStore } from '@core/application/fakes';
import { createZipArchive } from '@lib/archive-zip';
import { createYjsDocuments } from '@lib/collab-yjs';
import { createBusytexCompiler } from '@lib/compiler-busytex';
import { createWebCrypto } from '@lib/crypto-web';
import { createIndexedDbStore } from '@lib/storage-local';
import { inertCollab } from './collab-inert';
import { monitorCompiler } from './instrumented';
import type { Services } from './services';

/** Where manifest.json and the TeX Live tree are served. */
export const ASSETS_BASE_URL: string = import.meta.env['VITE_ASSETS_BASE_URL'] ?? 'http://localhost:5190/';

/** IndexedDB database holding the projects. Neutral: no product name in storage identifiers. */
export const PROJECTS_DB_NAME = 'latex-projects';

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

export function productionServices(): Services {
  if (services) return services;
  const { compiler: monitored, monitor } = monitorCompiler(sharedCompiler());
  const app = createApp({
    compiler: monitored,
    store: createIndexedDbStore(PROJECTS_DB_NAME),
    documents: createYjsDocuments(),
    archive: createZipArchive(),
    crypto: createWebCrypto(),
    // Until M2 Task 5 plugs in Google Drive: an account that stays signed out and
    // a remote that refuses every call for lack of a token. No request leaves the page.
    ...inertRemote(),
    ...inertCollab(),
    newId: () => crypto.randomUUID(),
    now: () => Date.now(),
  });
  services = { app, monitor, assetsBaseUrl: ASSETS_BASE_URL };
  return services;
}
