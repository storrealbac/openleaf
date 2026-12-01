// Same wiring as production.ts, except where a test needs a fake:
// - selftestServices(): the in-app /selftest page. The real engine (shared with
//   the rest of the page), but projects live in memory, so the check never
//   touches the visitor's saved projects.
// - selftestChecks(): the checks that page runs, with this build's configuration
//   (BUILD_CONFIG): the TeX files' address, and the same relays the page's rooms
//   would use (production.ts, pageRelaySetting). A ConfigError fails its row with
//   the error, and nothing is contacted for it.
// The end-to-end runs use production.ts itself, pointed at the Drive simulator
// (see drive.ts), so that they test the real IndexedDB store and Drive adapter.
import { createApp } from '@core/application';
import { inMemoryPorts } from '@core/application/fakes';
import { createZipArchive } from '@lib/archive-zip';
import { createYjsDocuments } from '@lib/collab-yjs';
import { createWebCrypto } from '@lib/crypto-web';
import { BUILD_CONFIG } from '../config';
import { browserChecks, type Check } from '../features/selftest/checks';
import { inertCollab } from './collab-inert';
import { MemoryStore } from './fakes';
import { monitorCompiler } from './instrumented';
import { pageHooks } from './page-hooks';
import { inertRemote, pageRelaySetting, sharedCompiler } from './production';
import { inertReferences } from './references-inert';
import type { Services } from './services';

let counter = 0;
const newId = () => `selftest-${Date.now().toString(36)}-${(counter++).toString(36)}`;

export function selftestServices(): Services {
  const { compiler, monitor } = monitorCompiler(sharedCompiler());
  const app = createApp({
    compiler,
    store: new MemoryStore(),
    documents: createYjsDocuments(),
    archive: createZipArchive(),
    crypto: createWebCrypto(),
    ...inertRemote(),
    ...inertCollab(),
    references: inertReferences,
    newId,
    now: () => Date.now(),
    // No spell check engine ('unavailable' when switched on), the chat, tags, archive, trash, personal words and the
    // personal sync's choice in memory, and no Google Drive for the personal sync: the check leaves the visitor's
    // data alone. createApp requires these ports (MissingPortError), so the page names them here.
    ...inMemoryPorts(),
  });
  return { app, monitor, assetsBaseUrl: BUILD_CONFIG.assetsBaseUrl, drive: null, collab: null };
}

/** The checks of the /selftest page, for this build and page. */
export function selftestChecks(): Check[] {
  const services = selftestServices();
  const config = BUILD_CONFIG;
  return browserChecks({
    app: services.app,
    compiler: sharedCompiler(),
    assetsBaseUrl: services.assetsBaseUrl,
    config: {
      relays: pageRelaySetting(config, pageHooks(config.e2eHooks)),
      google: { clientId: config.googleClientId !== null, apiKey: config.googleApiKey !== null, appId: config.googleAppId !== null },
    },
  });
}
