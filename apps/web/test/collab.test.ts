import { createApp, encodeProjectFile, RemoteAuthError, RemoteNetworkError, RemoteNotFoundError, SharingUnavailableError, type Ports, type SaveState, type SyncState } from '@core/application';
import {
  FakeArchive,
  FakeAuth,
  FakeCompiler,
  FakeCrypto,
  FakeReferenceSource,
  FakeSharing,
  MemoryProjectDocumentPort,
  MemoryProjectStore,
  MemoryRelayHub,
  MemoryRemoteStore,
  inMemoryPorts,
} from '@core/application/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseRelayUrls } from '../app/config';
import { collabServices, shareLink } from '../app/composition/collab';
import { inertTransport } from '../app/composition/collab-inert';
import { MemoryStore } from '../app/composition/fakes';
import { driveServices } from '../app/composition/drive';
import { afterOpenFailure, askForAccess, joinStage, openLink, phaseAfterAuth } from '../app/features/collab/join';
import { remoteIdFromHash } from '../app/features/collab/links';
import { MAX_NAME_LENGTH, displayName, initials, safeColor } from '../app/features/collab/names';
import { shareStage } from '../app/features/collab/share-stage';
import { hasChangesNotInDrive } from '../app/features/workspace/unsaved';

describe('relay configuration', () => {
  it('takes ws:// and wss:// base URLs from a comma-separated list, without trailing slashes', () => {
    expect(parseRelayUrls(' wss://a.example.test/ , ws://127.0.0.1:8788', { insecureAllowed: true })).toEqual({ kind: 'relays', urls: ['wss://a.example.test', 'ws://127.0.0.1:8788'] });
  });

  it('stops at the first entry that is not a relay URL, instead of leaving it out', () => {
    expect(parseRelayUrls('https://a.example.test, not a url, ,ftp://x', { insecureAllowed: true })).toMatchObject({ name: 'ConfigError', variable: 'VITE_RELAY_URLS', index: 1, reason: 'scheme' });
    expect(parseRelayUrls('wss://a.example.test,wss://a.example.test', { insecureAllowed: true })).toMatchObject({ name: 'ConfigError', index: 2, reason: 'duplicate' });
    expect(parseRelayUrls(undefined, { insecureAllowed: true })).toEqual({ kind: 'absent' });
    expect(parseRelayUrls('', { insecureAllowed: true })).toEqual({ kind: 'absent' });
  });

  it('offers collaboration only with Drive and at least one relay', () => {
    expect(collabServices(true, inertTransport)).toBeNull();
    const withRelay = { ...inertTransport, relayCount: 2 };
    expect(collabServices(false, withRelay)).toBeNull();
    expect(collabServices(true, withRelay)?.relayCount).toBe(2);
  });
});

describe('share links', () => {
  it('put the file id in the fragment', () => {
    expect(shareLink('https://site.example', '1AbC_d-9')).toBe('https://site.example/join#1AbC_d-9');
  });

  it('read back only a Drive file id', () => {
    expect(remoteIdFromHash('#1AbC_d-9')).toBe('1AbC_d-9');
    expect(remoteIdFromHash('1AbC_d-9')).toBe('1AbC_d-9');
    expect(remoteIdFromHash('')).toBeNull();
    expect(remoteIdFromHash('#a/b')).toBeNull();
    expect(remoteIdFromHash('#<script>')).toBeNull();
  });
});

describe('what the Share dialog shows', () => {
  it('asks to save to Drive until the project has a file there, whatever else is true', () => {
    // During the first upload the account is signed in and online, and there is no file to ask about yet.
    expect(shareStage({ linked: false, signedIn: true, online: true })).toBe('not-in-drive');
    expect(shareStage({ linked: false, signedIn: false, online: false })).toBe('not-in-drive');
  });

  it('then asks for the account, then for a connection, and only then lists the people', () => {
    expect(shareStage({ linked: true, signedIn: false, online: true })).toBe('signed-out');
    expect(shareStage({ linked: true, signedIn: true, online: false })).toBe('offline');
    expect(shareStage({ linked: true, signedIn: true, online: true })).toBe('ready');
  });
});

describe('names from other browsers', () => {
  it('drop hidden and direction-changing characters and cut long names', () => {
    expect(displayName('‮Gil‬ Ortega\u0007', '?')).toBe('Gil Ortega');
    expect(Array.from(displayName('x'.repeat(100), '?'))).toHaveLength(MAX_NAME_LENGTH);
    expect(displayName('  ‎ ', 'Someone')).toBe('Someone');
    expect(displayName(null, 'Someone')).toBe('Someone');
  });

  it('give initials, and only plain hex colors', () => {
    expect(initials('Bob Babbage')).toBe('BB');
    expect(initials('cy.young@example.test')).toBe('CY');
    expect(initials('ñandú')).toBe('Ñ');
    expect(safeColor('#1c7ed6')).toBe('#1c7ed6');
    expect(safeColor('red; background: url(x)')).toBe('#868e96');
  });
});

describe('the warning before the tab closes', () => {
  const saved: SaveState = { status: 'saved' };
  const unsaved: SaveState = { status: 'unsaved' };
  const cases: [SaveState, SyncState, boolean][] = [
    [unsaved, { status: 'local-only' }, false],
    [saved, { status: 'local-only' }, false],
    [saved, { status: 'synced', at: 1 }, false],
    [unsaved, { status: 'synced', at: 1 }, true],
    [saved, { status: 'syncing' }, false],
    [saved, { status: 'pending' }, true],
    [saved, { status: 'offline' }, true],
    [saved, { status: 'needs-sign-in' }, true],
    [saved, { status: 'error', reason: 'remote-full', message: '' }, true],
    [saved, { status: 'error', reason: 'remote-gone', message: '' }, false],
  ];
  it.each(cases)('save %o, sync %o: %s', (save, sync, warn) => {
    expect(hasChangesNotInDrive(save, sync)).toBe(warn);
  });
});

describe('which projects are in Drive', () => {
  it('comes from the listing: the store derives remoteId from the link on every save', async () => {
    const store = new MemoryStore();
    const base = { state: new Uint8Array([1]), blobs: new Map(), aux: new Map(), prefetch: [], access: null, compile: { stopOnFirstError: false, draft: false } };
    await store.save({ ...base, meta: { id: 'a', name: 'A', updatedAt: 2, sizeBytes: 1, remoteId: 'stale' }, remote: null });
    await store.save({ ...base, meta: { id: 'b', name: 'B', updatedAt: 1, sizeBytes: 1, remoteId: null }, remote: { remoteId: 'file-b', revision: 'r1', syncedAt: 1, syncedFingerprint: 'f', canEdit: true } });
    expect((await store.list()).map((m) => [m.id, m.remoteId])).toEqual([
      ['a', null],
      ['b', 'file-b'],
    ]);
    // No project is loaded to find out.
    store.load = () => Promise.reject(new Error('loaded'));
    expect([...(await driveServices(store).linkedProjects())]).toEqual(['b']);
  });
});

/** Drive, with downloads that wait until the test answers them: with the file, or with an error. */
class HeldDownloads extends MemoryRemoteStore {
  readonly waiting: ((answer: 'file' | Error) => void)[] = [];
  override download(remoteId: string): ReturnType<MemoryRemoteStore['download']> {
    return new Promise((resolve, reject) => {
      this.waiting.push((answer) => (answer === 'file' ? resolve(super.download(remoteId)) : reject(answer)));
    });
  }
}

describe('the join screen', () => {
  const BOB = { email: 'bob@example.test', name: 'Bob Babbage' };

  /** The app with a file in Drive whose downloads the test answers, signed in as FakeAuth's account. */
  async function heldApp() {
    const auth = new FakeAuth({ signedIn: true });
    const remote = new HeldDownloads();
    let n = 0;
    const ports: Ports = {
      ...inMemoryPorts(),
      compiler: new FakeCompiler({ delayMs: 1 }),
      store: new MemoryProjectStore(),
      documents: new MemoryProjectDocumentPort(),
      archive: new FakeArchive(),
      crypto: new FakeCrypto(),
      auth,
      remote,
      transport: new MemoryRelayHub({ relays: 0 }).transport(),
      sharing: new FakeSharing(),
      references: new FakeReferenceSource(),
      newId: () => `p${++n}`,
      now: () => Date.now(),
    };
    const doc = ports.documents.create({ name: 'Shared', mainFile: 'main.tex', engine: 'pdflatex' });
    const bytes = await encodeProjectFile(ports, { state: doc.encode(), blobs: new Map(), access: null, chat: null }, 0);
    doc.destroy();
    const { remoteId } = remote.seed('Shared.texproj', bytes);
    const app = createApp(ports);
    /** What the screen was told, in order: 'opened', or the phase of a failure. */
    const told: string[] = [];
    /** The screen's open of the link, as far as Drive. */
    const open = async (via: 'link' | 'open-with') => {
      openLink({ auth, via, approved: () => false, open: () => app.openRemoteProject(remoteId), opened: () => told.push('opened'), failed: (next) => told.push(next.phase) });
      await vi.advanceTimersByTimeAsync(0);
    };
    const answer = async (i: number, what: 'file' | Error) => {
      remote.waiting[i]?.(what);
      await vi.advanceTimersByTimeAsync(0);
    };
    return { auth, remote, app, told, open, answer };
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const answers: ['file' | '404' | 'failure', () => 'file' | Error][] = [
    ['file', () => 'file'],
    ['404', () => new RemoteNotFoundError('not shared with this account')],
    ['failure', () => new RemoteNetworkError('offline')],
  ];
  for (const via of ['link', 'open-with'] as const) {
    it.each(answers)(`${via}: the %s of one account's open is dropped once another account is signed in, whose own open answers`, async (_name, what) => {
      const h = await heldApp();
      await h.open(via);
      await h.auth.signOut();
      h.auth.grant(BOB);
      await h.answer(0, what());
      expect(h.told).toEqual([]);
      expect(await h.app.listProjects()).toEqual([]);
      await h.open(via);
      expect(h.remote.waiting).toHaveLength(2);
      await h.answer(1, 'file');
      expect(h.told).toEqual(['opened']);
      expect(await h.app.listProjects()).toHaveLength(1);
      expect(h.auth.listenerCount).toBe(0);
    });

    it.each(answers)(`${via}: the %s that arrives after a sign-out, with nobody signed in, is dropped`, async (_name, what) => {
      const h = await heldApp();
      await h.open(via);
      await h.auth.signOut();
      await h.answer(0, what());
      expect(h.told).toEqual([]);
      expect(await h.app.listProjects()).toEqual([]);
    });
  }

  it('an answer that arrives while the sign-in is expired belongs to that account, and is told', async () => {
    const h = await heldApp();
    await h.open('link');
    h.auth.expire();
    await h.answer(0, 'file');
    expect(h.told).toEqual(['opened']);
  });

  describe('a request for Google\'s chooser', () => {
    /** A request that Google answers only when the test says so; `told` is what the screen hears, in order. */
    function held(auth: FakeAuth) {
      const google: { granted: () => void; fails: (e: Error) => void } = { granted: () => {}, fails: () => {} };
      const told: string[] = [];
      askForAccess({
        auth,
        ask: () =>
          new Promise((resolve, reject) => {
            google.granted = () => resolve('granted');
            google.fails = reject;
          }),
        answered: (answer) => told.push(answer.kind),
      });
      return { google, told };
    }

    const endings: [string, (auth: FakeAuth) => void | Promise<void>][] = [
      ['signs out', (auth) => auth.signOut()],
      ['gives way to another account', (auth) => auth.grant(BOB)],
      ['has an expired sign-in', (auth) => auth.expire()],
    ];
    it.each(endings)('is over for the screen the moment its account %s, before any later open can fail, and its late answer is dropped', async (_name, end) => {
      const auth = new FakeAuth({ signedIn: true });
      const { google, told } = held(auth);
      await end(auth);
      expect(told).toEqual(['dropped']);
      auth.grant(BOB);
      google.granted();
      await vi.advanceTimersByTimeAsync(0);
      expect(told).toEqual(['dropped']);
      expect(auth.listenerCount).toBe(0);
    });

    it('whose chooser fails after the account changed moves the screen nowhere', async () => {
      const auth = new FakeAuth({ signedIn: true });
      const { google, told } = held(auth);
      await auth.signOut();
      auth.grant(BOB);
      google.fails(new SharingUnavailableError('requestAccess: Google Picker could not load here'));
      await vi.advanceTimersByTimeAsync(0);
      expect(told).toEqual(['dropped']);
    });

    it('goes on through a new token of the same account, and is told once', async () => {
      const auth = new FakeAuth({ signedIn: true });
      const { google, told } = held(auth);
      auth.grant();
      google.granted();
      await vi.advanceTimersByTimeAsync(0);
      await auth.signOut();
      expect(told).toEqual(['granted']);
      expect(auth.listenerCount).toBe(0);
    });
  });

  it('a sign-in starts over from the answer an earlier sign-in left, and never from an open project', () => {
    for (const phase of ['idle', 'opening', 'needs-sign-in', 'needs-approval', 'chooser-unavailable', 'not-found', 'failed'] as const) {
      expect(phaseAfterAuth(phase), phase).toBe('idle');
    }
    expect(phaseAfterAuth('opened')).toBe('opened');
  });

  it('offers the sign-in when the open is refused for a token in its last minute, instead of a spinner with no control', async () => {
    // Signed in less than an hour ago: 30 s are left, so token() gives nothing and the state says expired.
    const auth = new FakeAuth({ signedIn: true, lifetimeMs: 30_000 });
    let n = 0;
    const ports: Ports = {
      ...inMemoryPorts(),
      compiler: new FakeCompiler({ delayMs: 1 }),
      store: new MemoryProjectStore(),
      documents: new MemoryProjectDocumentPort(),
      archive: new FakeArchive(),
      crypto: new FakeCrypto(),
      auth,
      remote: new MemoryRemoteStore({ auth }),
      transport: new MemoryRelayHub({ relays: 0 }).transport(),
      sharing: new FakeSharing(),
      references: new FakeReferenceSource(),
      newId: () => `p${++n}`,
      now: () => Date.now(),
    };
    const app = createApp(ports);
    // The link is opened in that minute: the screen's automatic open runs and is refused.
    const error = await app.openRemoteProject('file-1').then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(RemoteAuthError);
    expect(auth.getState().status).toBe('expired');
    const next = afterOpenFailure(error, { via: 'link', approved: false, token: () => auth.token() });
    expect(joinStage({ drive: true, remoteId: 'file-1', phase: next.phase, auth: auth.getState(), cancelled: false, busy: false })).toEqual({ status: 'signed-out', signingIn: false });
  });
});
