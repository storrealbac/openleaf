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
    ...inMemoryPorts(),
  });
  return { app, monitor, assetsBaseUrl: BUILD_CONFIG.assetsBaseUrl, drive: null, collab: null };
}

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
