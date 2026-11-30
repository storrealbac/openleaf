// Same wiring as production.ts, except where a test needs a fake:
// - selftestServices(): the in-app /selftest page. The real engine (shared with
//   the rest of the page), but projects live in memory, so the check never
//   touches the visitor's saved projects.
// - fakeServices(): stories. A scripted compiler stands in for the engine, so each
//   compile state can be shown in a few milliseconds without downloads.
import { createApp } from '@core/application';
import { createZipArchive } from '@lib/archive-zip';
import { createYjsDocuments } from '@lib/collab-yjs';
import { createWebCrypto } from '@lib/crypto-web';
import { inertCollab } from './collab-inert';
import { MemoryStore, ScriptedCompiler, type ScriptedCompilerOptions } from './fakes';
import { monitorCompiler } from './instrumented';
import { ASSETS_BASE_URL, inertRemote, sharedCompiler } from './production';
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
    newId,
    now: () => Date.now(),
  });
  return { app, monitor, assetsBaseUrl: ASSETS_BASE_URL };
}

export function fakeServices(script: ScriptedCompilerOptions, now: () => number = () => Date.now()): Services {
  const { compiler, monitor } = monitorCompiler(new ScriptedCompiler(script));
  const app = createApp({
    compiler,
    store: new MemoryStore(),
    documents: createYjsDocuments(),
    archive: createZipArchive(),
    crypto: createWebCrypto(),
    ...inertRemote(),
    ...inertCollab(),
    newId,
    now,
  });
  return { app, monitor, assetsBaseUrl: 'http://assets.invalid/' };
}
