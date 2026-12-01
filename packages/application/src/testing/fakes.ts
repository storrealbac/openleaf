// @core/application/fakes: the fakes alone, with no Vitest import, so the app
// can plug them into a composition (the self-test page) without
// bundling the contract suites. Tests import them from @core/application/testing.
export { FakeCompiler, type FakeCompilerOptions } from '../features/compile/testing/fake-compiler';
export { MemoryProjectStore } from '../shared/testing/memory-project-store';
export {
  MemoryProjectDocumentPort,
  PRESENCE_CHECK_MS,
  PRESENCE_RENEW_MS,
  PRESENCE_TIMEOUT_MS,
  type MemoryPresence,
  type MemoryProjectDocument,
  type MemoryProjectDocumentPortOptions,
} from '../shared/testing/memory-project-document';
export { MemoryChatDocument, MemoryChatDocumentFactory } from '../features/chat/testing/memory-chat-document';
export { FakeArchive } from '../shared/testing/fake-archive';
export { FakeCrypto, sha256Hex, type FakeCryptoOptions } from '../shared/testing/fake-crypto';
export {
  FakeAuth,
  DEFAULT_ACCOUNT,
  DEFAULT_TOKEN_LIFETIME_MS,
  TOKEN_MARGIN_MS,
  type FakeAuthOptions,
  type SignInOutcome,
} from '../shared/testing/fake-auth';
export {
  MemoryRemoteStore,
  type MemoryRemoteFile,
  type MemoryRemoteStoreOptions,
  type RemoteCall,
  type RemoteFailure,
  type RemoteOp,
} from '../shared/testing/memory-remote-store';
export {
  MemoryCollabTransport,
  MemoryRelayHub,
  RELAY_CLOSE,
  RELAY_LIMITS,
  type DropFilter,
  type FrameOutcome,
  type HubDelivery,
  type HubFrame,
  type MemoryRelayHubOptions,
  type RelayMode,
  type TransportRef,
} from '../features/collab/testing/memory-relay-hub';
export {
  FakeSharing,
  type ChooserOutcome,
  type FakeSharingOptions,
  type ScriptedPerson,
  type SharingCall,
  type SharingFailure,
  type SharingOp,
} from '../features/collab/testing/fake-sharing';
export { FakeSpellCheck, UnavailableSpellCheck, type FakeSpellCheckOptions } from '../features/spelling/testing/fake-spell-check';
export { MemoryPersonalWords, MemoryPersonalWordsDevice } from '../features/spelling/testing/memory-personal-words';
export { MemoryOrganization, MemoryOrganizationDevice } from '../features/project-list/testing/memory-organization';
export { onePagePdf } from '../features/compile/testing/pdf';
export { readStoredZip, writeStoredZip, crc32 } from '../shared/testing/zip-format';
export { adler32, gunzipStored, gzipStored, unzlibStored, zlibStored } from '../shared/testing/gzip-format';
export {
  FAKE_REFERENCE_COLLECTIONS,
  FAKE_REFERENCE_KEYS,
  FAKE_REFERENCE_LIBRARIES,
  FakeReferenceDevice,
  FakeReferenceService,
  FakeReferenceSource,
  bibText,
  type FakeReferenceItem,
  type FakeReferenceSourceOptions,
  type FakeRequest,
} from '../features/references/testing/fake-reference-source';
export { FakePersonalCloud, FakePersonalRemote, type FakePersonalRemoteOptions, type PersonalRemoteOp } from '../features/personal-sync/testing/fake-personal-remote';
export { MemoryPersonalSyncStore } from '../features/personal-sync/testing/memory-personal-sync-store';
export { inMemoryPorts, type InMemoryPorts } from './in-memory-ports';
