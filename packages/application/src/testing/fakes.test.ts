// Each fake passes its own contract suite.
import {
  FakeArchive,
  FakeAuth,
  FakeCompiler,
  FakeCrypto,
  FakeSharing,
  MemoryProjectDocumentPort,
  MemoryProjectStore,
  MemoryRelayHub,
  MemoryRemoteStore,
  type MemoryProjectDocument,
  archiveContract,
  authContract,
  collabTransportContract,
  compilerContract,
  cryptoContract,
  projectDocumentContract,
  projectStoreContract,
  projectStoreChatContract,
  remoteProjectStoreContract,
  sharingContract,
  fakeReferenceHarness,
  referenceSourceContract,
} from './index';

referenceSourceContract(() => fakeReferenceHarness());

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
    makeReadOnly: (id) => {
      store.setCanEdit(id, false);
    },
    shareFromOther: (name, bytes, ownerName) => store.seed(name, bytes, { owner: ownerName }),
  };
});
compilerContract(() => new FakeCompiler());
projectStoreContract(() => new MemoryProjectStore());
projectStoreChatContract(() => new MemoryProjectStore());
projectDocumentContract(() => new MemoryProjectDocumentPort(), {
  editText: (doc, path, from, removedLength, inserted) => (doc as MemoryProjectDocument).editText(path, from, removedLength, inserted),
});
// The fake reads stored entries only; the real adapter must also read deflated ones.
archiveContract(() => new FakeArchive(), { deflate: false });
cryptoContract(() => new FakeCrypto());
collabTransportContract(() => {
  const hub = new MemoryRelayHub({ relays: 2, autoAccept: false });
  const transport = hub.transport('under-test');
  return {
    transport,
    accept: (relay) => hub.relayUp(relay),
    deliver: (relay, roomId, frame) => hub.inject(roomId, frame, { relay }),
    sent: (relay, roomId) => hub.log.filter((f) => f.from === transport.id && f.relay === relay && f.roomId === roomId).map((f) => f.bytes),
    silence: (relay) => hub.freezeRelay(relay),
    close: (relay, code) => hub.closeRelay(relay, code),
    restore: (relay) => hub.relayUp(relay),
    openSockets: (relay) => hub.openSockets(transport, relay),
  };
});
let sharedFiles = 0;
sharingContract(() => {
  const sharing = new FakeSharing({ autoOwn: false });
  const email = 'ada@example.test';
  return {
    sharing,
    email,
    ownedFile: () => {
      const id = `owned-${++sharedFiles}`;
      sharing.addFile(id);
      return id;
    },
    sharedWithMe: (role) => {
      const id = `shared-${++sharedFiles}`;
      sharing.addFile(id, { owner: { email: 'owner@example.test', name: 'Owner' }, people: [{ email, role }] });
      return id;
    },
    missingFile: () => 'no-such-file',
    nextChooser: (outcome) => {
      sharing.nextChooser(outcome);
    },
    failWith: (failure) => {
      sharing.failWith(failure);
    },
  };
});
