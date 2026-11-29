// Each fake passes its own contract suite.
import {
  FakeArchive,
  FakeCompiler,
  FakeCrypto,
  MemoryProjectDocumentPort,
  MemoryProjectStore,
  archiveContract,
  compilerContract,
  cryptoContract,
  projectDocumentContract,
  projectStoreContract,
} from './index';

compilerContract(() => new FakeCompiler());
projectStoreContract(() => new MemoryProjectStore());
projectDocumentContract(() => new MemoryProjectDocumentPort());
// The fake reads stored entries only; the real adapter must also read deflated ones.
archiveContract(() => new FakeArchive(), { deflate: false });
cryptoContract(() => new FakeCrypto());
