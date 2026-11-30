// @core/application/fakes: the fakes alone, with no Vitest import, so the app
// can plug them into a composition (the self-test page, stories) without
// bundling the contract suites. Tests import them from @core/application/testing.
export { FakeCompiler, type FakeCompilerOptions } from './fake-compiler';
export { MemoryProjectStore } from './memory-project-store';
export { MemoryProjectDocumentPort, type MemoryProjectDocument } from './memory-project-document';
export { FakeArchive } from './fake-archive';
export { FakeCrypto, sha256Hex } from './fake-crypto';
export {
  FakeAuth,
  DEFAULT_ACCOUNT,
  DEFAULT_TOKEN_LIFETIME_MS,
  TOKEN_MARGIN_MS,
  type FakeAuthOptions,
  type SignInOutcome,
} from './fake-auth';
export {
  MemoryRemoteStore,
  type MemoryRemoteFile,
  type MemoryRemoteStoreOptions,
  type RemoteCall,
  type RemoteFailure,
  type RemoteOp,
} from './memory-remote-store';
export { onePagePdf } from './pdf';
export { readStoredZip, writeStoredZip, crc32 } from './zip-format';
