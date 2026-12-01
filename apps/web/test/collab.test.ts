import { createApp, encodeProjectFile, RemoteAuthError, RemoteNetworkError, RemoteNotFoundError, SharingUnavailableError, type Ports } from '@core/application';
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
import { afterOpenFailure, askForAccess, escapeCancels, joinStage, openLink, phaseAfterAuth, type ChooserAnswer } from '../app/features/collab/join';
import { remoteIdFromHash } from '../app/features/collab/links';
import { MAX_NAME_LENGTH, displayName, initials, safeColor } from '../app/features/collab/names';
import { shareStage } from '../app/features/collab/share-stage';
import { asksBeforeClose } from '../app/features/workspace/unsaved';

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

describe('the question before the tab closes (unsaved-guard)', () => {
  /** A project open in the editor, in Google Drive unless `local`. `asks`: whether closing the tab now asks. */
  async function open(options: { local?: boolean; driveOn?: boolean } = {}) {
    const store = new MemoryProjectStore();
    const remote = new MemoryRemoteStore();
    let n = 0;
    const ports: Ports = {
      ...inMemoryPorts(),
      compiler: new FakeCompiler({ delayMs: 1 }),
      store,
      documents: new MemoryProjectDocumentPort(),
      archive: new FakeArchive(),
      crypto: new FakeCrypto(),
      auth: new FakeAuth({ signedIn: true }),
      remote,
      transport: new MemoryRelayHub({ relays: 0 }).transport(),
      sharing: new FakeSharing(),
      references: new FakeReferenceSource(),
      newId: () => `p${++n}`,
      now: () => Date.now(),
    };
    const app = createApp(ports);
    const session = await app.openProject(await app.createProject('Paper'));
    session.setAutoCompile(false);
    if (!options.local) {
      await session.linkToRemote();
      await session.syncNow();
    }
    const asks = () => asksBeforeClose(session, options.driveOn ?? true);
    const states = () => [session.getSaveState().status, session.getSyncState().status];
    const edit = () => session.document.createText(`${++n}.tex`, 'A');
    return { app, session, store, remote, asks, states, edit };
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('WarnWhenNotInDrive (cx4): from an edit until Drive has it, also while it is being uploaded; not while the new link is stored here (cx5)', async () => {
    const h = await open();
    expect([h.states(), h.asks()]).toEqual([['saved', 'synced'], false]);
    h.edit();
    expect([h.states(), h.asks()]).toEqual([['unsaved', 'pending'], true]);
    await h.session.flush();
    expect([h.states(), h.asks()]).toEqual([['saved', 'pending'], true]);
    h.remote.pause();
    const run = h.session.syncNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.remote.inFlight).toBe(1);
    expect([h.states(), h.asks()]).toEqual([['saved', 'syncing'], true]);
    h.store.holdNextRead();
    h.remote.resume();
    await h.store.reading;
    expect([h.states(), h.asks()]).toEqual([['saving', 'syncing'], false]);
    h.store.releaseRead();
    await run;
    expect([h.states(), h.asks()]).toEqual([['saved', 'synced'], false]);
    await h.session.close();
  });

  const failures: ['network' | 'auth', string][] = [
    ['network', 'offline'],
    ['auth', 'needs-sign-in'],
  ];
  it.each(failures)('NeverWhenAllSaved (cx6, cx7): not after a check that failed (%s) with everything in Drive; after an edit, yes', async (failure, status) => {
    const h = await open();
    h.remote.failWith(failure);
    await h.session.syncNow();
    expect([h.states(), h.asks()]).toEqual([['saved', status], false]);
    h.edit();
    await h.session.flush();
    expect([h.states(), h.asks()]).toEqual([['saved', status], true]);
    await h.session.close();
  });

  it('while an upload that failed is still due', async () => {
    const h = await open();
    h.edit();
    await h.session.flush();
    h.remote.failWith('quota');
    await h.session.syncNow();
    expect([h.states(), h.asks()]).toEqual([['saved', 'error'], true]);
    await h.session.close();
  });

  it('while its first upload ("Save to Google Drive") is on its way', async () => {
    const h = await open({ local: true });
    h.remote.pause();
    const linking = h.session.linkToRemote();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.remote.inFlight).toBe(1);
    expect(h.asks()).toBe(true);
    h.remote.resume();
    await linking;
    expect([h.states(), h.asks()]).toEqual([['saved', 'synced'], false]);
    await h.session.close();
  });

  describe('a save this browser refused (cx8)', () => {
    /** The browser refuses every save from now on, until the returned function is called. */
    function storageFull(h: Awaited<ReturnType<typeof open>>): () => void {
      const save = h.store.save.bind(h.store);
      h.store.save = () => Promise.reject(Object.assign(new Error('full'), { name: 'QuotaExceededError' }));
      return () => {
        h.store.save = save;
      };
    }

    it('asks for a project only on this device, from the failure (not while unsaved) until a save is stored', async () => {
      const h = await open({ local: true });
      const free = storageFull(h);
      h.edit();
      expect([h.states(), h.asks()]).toEqual([['unsaved', 'local-only'], false]);
      await h.session.flush().catch(() => {});
      expect([h.states(), h.asks()]).toEqual([['error', 'local-only'], true]);
      free();
      await h.session.flush();
      expect([h.states(), h.asks()]).toEqual([['saved', 'local-only'], false]);
      await h.session.close();
    });

    it('LossAfterFailureAsked (cx11): asks also while the next save is on its way, of a tab switched away from or of the next edit, until one is stored', async () => {
      const h = await open({ local: true });
      const free = storageFull(h);
      h.edit();
      await h.session.flush().catch(() => {});
      let answer: (error: Error) => void = () => {};
      h.store.save = () =>
        new Promise((_resolve, reject) => {
          answer = reject;
        });
      // The tab is switched away from: the page saves again, and the browser has not answered yet.
      const hidden = h.session.flush().catch(() => {});
      expect([h.states(), h.asks()]).toEqual([['saving', 'local-only'], true]);
      answer(new Error('full'));
      await hidden;
      expect([h.states(), h.asks()]).toEqual([['error', 'local-only'], true]);
      // The next edit, and its autosave.
      h.edit();
      await vi.advanceTimersByTimeAsync(5_000);
      expect([h.states(), h.asks()]).toEqual([['saving', 'local-only'], true]);
      answer(new Error('full'));
      await vi.advanceTimersByTimeAsync(0);
      expect([h.states(), h.asks()]).toEqual([['error', 'local-only'], true]);
      free();
      await h.session.flush();
      expect([h.states(), h.asks()]).toEqual([['saved', 'local-only'], false]);
      // A save that was not refused before asks nothing.
      h.edit();
      void h.session.flush();
      expect([h.states(), h.asks()]).toEqual([['saving', 'local-only'], false]);
      await h.session.close();
    });

    it('asks in an app without Drive, for a project whose Drive file is gone, and for one whose changes reached Drive', async () => {
      const off = await open({ local: true, driveOn: false });
      const gone = await open();
      gone.remote.removeBehind(gone.remote.files()[0]?.meta.remoteId ?? '');
      await gone.session.syncNow();
      const inDrive = await open();
      for (const h of [off, gone, inDrive]) {
        storageFull(h);
        h.edit();
        await h.session.flush().catch(() => {});
        await h.session.syncNow();
        expect([h.session.getSaveState().status, h.asks()]).toEqual(['error', true]);
      }
      expect([off, gone, inDrive].map((h) => h.session.getSyncState().status)).toEqual(['local-only', 'error', 'synced']);
      for (const h of [off, gone, inDrive]) await h.session.close().catch(() => {});
    });
  });

  it('else never for a project only on this device, one whose Drive file is gone, one this account can only view, or an app without Drive', async () => {
    const local = await open({ local: true });
    local.edit();
    expect([local.states(), local.asks()]).toEqual([['unsaved', 'local-only'], false]);
    const gone = await open();
    gone.remote.removeBehind(gone.remote.files()[0]?.meta.remoteId ?? '');
    gone.edit();
    await gone.session.flush();
    await gone.session.syncNow();
    expect([gone.states(), gone.asks()]).toEqual([['saved', 'error'], false]);
    const viewer = await open();
    viewer.remote.setCanEdit(viewer.remote.files()[0]?.meta.remoteId ?? '', false);
    await viewer.session.syncNow();
    expect(viewer.session.getRole()).toBe('viewer');
    viewer.edit();
    expect(viewer.asks()).toBe(false);
    const off = await open({ driveOn: false });
    off.edit();
    expect(off.asks()).toBe(false);
    for (const h of [local, gone, viewer, off]) await h.session.close();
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
    const sharing = new FakeSharing();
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
      sharing,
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
    return { auth, remote, remoteId, sharing, app, told, open, answer };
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
      const google: { granted: () => void; fails: (e: Error) => void; signal: AbortSignal | null } = { granted: () => {}, fails: () => {}, signal: null };
      const told: string[] = [];
      const cancel = askForAccess({
        auth,
        ask: (signal) =>
          new Promise((resolve, reject) => {
            google.signal = signal;
            google.granted = () => resolve('granted');
            google.fails = reject;
          }),
        answered: (answer) => told.push(answer.kind),
      });
      return { google, told, cancel };
    }

    it('that Google never answers ends as cancelled the moment the person gives up, and its late answers are dropped', async () => {
      const auth = new FakeAuth({ signedIn: true });
      const { google, told, cancel } = held(auth);
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(told).toEqual([]);
      cancel();
      expect(told).toEqual(['cancelled']);
      // The chooser is told to close.
      expect(google.signal?.aborted).toBe(true);
      google.fails(new SharingUnavailableError('requestAccess: Google Picker did not start (this browser blocks it here)'));
      await vi.advanceTimersByTimeAsync(0);
      cancel();
      expect(told).toEqual(['cancelled']);
      expect(auth.listenerCount).toBe(0);
    });

    it('is not touched by giving up once it was answered, or once its account is gone', async () => {
      const auth = new FakeAuth({ signedIn: true });
      const answered = held(auth);
      answered.google.granted();
      await vi.advanceTimersByTimeAsync(0);
      answered.cancel();
      expect(answered.told).toEqual(['granted']);
      const gone = held(auth);
      await auth.signOut();
      gone.cancel();
      expect(gone.told).toEqual(['dropped']);
    });

    it('given up closes the chooser of the sharing port, and the page is where it was: the approval step, with nothing about the browser', async () => {
      const h = await heldApp();
      h.sharing.nextChooser('hold');
      const told: ChooserAnswer[] = [];
      const cancel = askForAccess({ auth: h.auth, ask: (signal) => h.app.requestRemoteAccess(h.remoteId, signal), answered: (answer) => told.push(answer) });
      await vi.advanceTimersByTimeAsync(0);
      expect(h.sharing.calls).toEqual([]);
      cancel();
      await vi.advanceTimersByTimeAsync(0);
      expect(h.sharing.calls.map((c) => [c.op, c.outcome])).toEqual([['requestAccess', 'cancelled']]);
      expect(told).toEqual([{ kind: 'cancelled' }]);
      expect(joinStage({ drive: true, remoteId: h.remoteId, phase: 'needs-approval', auth: h.auth.getState(), cancelled: true, busy: false })).toEqual({ status: 'needs-approval', cancelled: true, busy: false });
    });

    it('Escape gives it up, wherever the page has the focus, except in a menu of the page or while a text is being composed', () => {
      /** A key press as the page's window sees it, pressed inside an element that matches `inside`. */
      const press = (page: EventTarget, key: string, o: { inside?: string; composing?: boolean } = {}) => {
        const e = new Event('keydown');
        Object.assign(e, { key, isComposing: o.composing ?? false });
        Object.defineProperty(e, 'target', { value: { closest: (selector: string) => (o.inside !== undefined && selector.includes(o.inside) ? {} : null) } });
        page.dispatchEvent(e);
      };
      const page = new EventTarget();
      let cancels = 0;
      const off = escapeCancels(page, () => cancels++);
      press(page, 'Enter');
      press(page, 'Escape', { inside: '[role="menu"]' });
      press(page, 'Escape', { composing: true });
      expect(cancels).toBe(0);
      press(page, 'Escape');
      expect(cancels).toBe(1);
      off();
      press(page, 'Escape');
      expect(cancels).toBe(1);
    });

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
