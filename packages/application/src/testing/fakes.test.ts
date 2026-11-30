// Each fake passes its own contract suite.
import {
  FakeArchive,
  FakeAuth,
  FakeCompiler,
  FakeCrypto,
  MemoryProjectDocumentPort,
  MemoryProjectStore,
  MemoryRemoteStore,
  archiveContract,
  authContract,
  compilerContract,
  cryptoContract,
  projectDocumentContract,
  projectStoreContract,
  remoteProjectStoreContract,
} from './index';

authContract(() => {
  const auth = new FakeAuth();
  return {
    auth,
    grantNext: (account, lifetimeMs) => auth.nextSignIn({ kind: 'grant', account, lifetimeMs }),
    cancelNext: () => auth.cancelNextSignIn(),
    windowsOpened: () => auth.windowsOpened,
  };
});
remoteProjectStoreContract(() => {
  const store = new MemoryRemoteStore();
  return {
    store,
    failWith: (failure) => {
      store.failWith(failure);
    },
    writeBehind: (id, bytes) => {
      store.writeBehind(id, bytes);
    },
    removeBehind: (id) => store.removeBehind(id),
  };
});
compilerContract(() => new FakeCompiler());
projectStoreContract(() => new MemoryProjectStore());
projectDocumentContract(() => new MemoryProjectDocumentPort());
// The fake reads stored entries only; the real adapter must also read deflated ones.
archiveContract(() => new FakeArchive(), { deflate: false });
cryptoContract(() => new FakeCrypto());
