// Same wiring as production.ts, except where a test needs a fake:
// - selftestServices(): the in-app /selftest page. The real engine (shared with
//   the rest of the page), but projects live in memory, so the check never
//   touches the visitor's saved projects.
// - selftestChecks(): the checks that page runs, with this build's configuration
//   (BUILD_CONFIG): the TeX files' address, and the same relays the page's rooms
//   would use (production.ts, pageRelaySetting). A ConfigError fails its row with
//   the error, and nothing is contacted for it.
// - fakeServices(): stories. A scripted compiler stands in for the engine, so each
//   compile state can be shown in a few milliseconds without downloads. With
//   `drive`, the story's FakeAuth and MemoryRemoteStore stand in for Google, and
//   the Drive controls are shown. With `personal`, the story's personal sync ports (M4g
//   Task 6: FakePersonalRemote and MemoryPersonalSyncStore), so each state of the switch
//   "Keep my tags and my words in my Google Drive" can be shown; without, it stays off.
// The end-to-end runs use production.ts itself, pointed at the Drive simulator
// (see drive.ts), so that they test the real IndexedDB store and Drive adapter.
import { createApp, type AuthPort, type Ports, type ReferenceSourcePort, type RemoteProjectStorePort } from '@core/application';
import { FakeReferenceSource } from '@core/application/fakes';
import { createZipArchive } from '@lib/archive-zip';
import { createYjsDocuments } from '@lib/collab-yjs';
import { createWebCrypto } from '@lib/crypto-web';
import { BUILD_CONFIG } from '../config';
import { browserChecks, type Check } from '../features/selftest/checks';
import { inertCollab } from './collab-inert';
import { driveServices } from './drive';
import { MemoryStore, ScriptedCompiler, type ScriptedCompilerOptions } from './fakes';
import { monitorCompiler } from './instrumented';
import { pageHooks } from './page-hooks';
import { inertRemote, pageRelaySetting, sharedCompiler } from './production';
import { inertReferences } from './references-inert';
import type { Services } from './services';
import { acceptingSpellCheck } from '../features/spelling/fakes';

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

/** A Google account and Drive for a story: usually FakeAuth and MemoryRemoteStore from @core/application/fakes. */
export interface StoryDrive {
  auth: AuthPort;
  remote: RemoteProjectStorePort;
}

/**
 * With `references`, the story's reference source (a FakeReferenceSource it scripts); else a fresh one.
 * With `spelling`, the story's spell check ports; else an engine that finds every word right.
 * With `personal`, the story's personal sync ports; else none (the sync is always off).
 */
export function fakeServices(
  script: ScriptedCompilerOptions,
  now: () => number = () => Date.now(),
  drive?: StoryDrive,
  references?: ReferenceSourcePort,
  spelling?: Pick<Ports, 'spellCheck' | 'personalWords' | 'spellLanguage'>,
  personal?: Pick<Ports, 'personalRemote' | 'personalSyncStore'>,
): Services {
  const { compiler, monitor } = monitorCompiler(new ScriptedCompiler(script));
  const store = new MemoryStore();
  const app = createApp({
    compiler,
    store,
    documents: createYjsDocuments(),
    archive: createZipArchive(),
    crypto: createWebCrypto(),
    ...(drive ?? inertRemote()),
    ...inertCollab(),
    references: references ?? new FakeReferenceSource(),
    newId,
    now,
    ...(spelling ?? { spellCheck: acceptingSpellCheck }),
    ...personal,
  });
  return { app, monitor, assetsBaseUrl: 'http://assets.invalid/', drive: drive ? driveServices(store) : null, collab: null };
}
