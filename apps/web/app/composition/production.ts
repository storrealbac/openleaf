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

export const PROJECTS_DB_NAME = 'latex-projects';

function deviceStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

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

export function sharedCompiler(): CompilerPort {
  compiler ??= compilerFor(BUILD_CONFIG.assetsBaseUrl);
  return compiler;
}

let services: Services | null = null;

export function inertRemote(): { auth: FakeAuth; remote: MemoryRemoteStore } {
  const auth = new FakeAuth();
  return { auth, remote: new MemoryRemoteStore({ auth }) };
}

interface RemotePorts {
  auth: AuthPort;
  remote: RemoteProjectStorePort;
  sharing: SharingPort;
  transport: CollabTransportPort;
  personalRemote: PersonalRemotePort | null;
  enabled: boolean;
}

function withoutDrive(): RemotePorts {
  return { ...inertRemote(), sharing: inertSharing, transport: inertTransport, personalRemote: null, enabled: false };
}

export function pageRelaySetting(config: BuildConfig, hooks: PageHooks | null): RelaySetting {
  return pageRelays({ simulator: hooks?.driveSimulator !== undefined, collabRelays: hooks?.collabRelays, build: config.relays });
}

export function remotePorts(config: BuildConfig, hooks: PageHooks | null, choice: RelayTransportChoice = {}): RemotePorts {
  const simulator = loopbackOrigin(hooks?.driveSimulator, '__driveSimulator');
  if (simulator !== null) {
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
    const auth = createGoogleAuth({ clientId: config.googleClientId, storage: deviceStorage() });
    return {
      auth,
      remote: createDriveStore({ auth }),
      sharing: googleSharing(auth, { apiKey: config.googleApiKey, appId: config.googleAppId }),
      transport: relayTransport(config.relays, choice),
      personalRemote: createDrivePersonalRemote({ auth }),
      enabled: true,
    };
  }
  return withoutDrive();
}

export function productionServices(language: string): Services {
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
    ...spellingPorts(language),
    organization: createIndexedDbOrganization(),
    chats: createYjsChats(),
    personalRemote,
    personalSyncStore: createIndexedDbPersonalSyncStore(),
  });
  restoreOnce(references);
  services = { app, monitor, assetsBaseUrl: BUILD_CONFIG.assetsBaseUrl, drive: enabled ? driveServices(store) : null, collab: collabServices(enabled, transport) };
  return services;
}
