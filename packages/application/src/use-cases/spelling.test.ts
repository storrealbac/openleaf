// ProjectSession.spelling (M4f): SessionSpelling on its own (a memory document,
// FakeSpellCheck, MemoryPersonalWords), then on a session made by createApp.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Ports, ProjectRole, SpellingState } from '../index';
import { ReadOnlyProjectError } from '../index';
import { PersonalWordError } from '../features/spelling/personal-words-port';
import type { SpellCheckPort, SpellChecker, SpellLanguage } from '../features/spelling/spell-check-port';
import {
  FakeArchive,
  FakeAuth,
  FakeCompiler,
  FakeCrypto,
  FakeReferenceSource,
  FakeSharing,
  FakeSpellCheck,
  MemoryPersonalWordsDevice,
  MemoryProjectDocumentPort,
  MemoryProjectStore,
  MemoryRelayHub,
  MemoryRemoteStore,
  type MemoryProjectDocument,
} from '../testing/index';
import { createApp } from './create-app';
import { AUTOSAVE_DEBOUNCE_MS, COMPILE_DEBOUNCE_MS } from './project-session';
import { SPELL_CACHE_SIZE, SessionSpelling } from '../features/spelling/spelling';
import { inMemoryPorts } from '../testing/in-memory-ports';

const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
});
afterEach(() => {
  vi.useRealTimers();
});

const SETTINGS = { name: 'P', mainFile: 'main.tex', engine: 'pdflatex' } as const;

function harness(options: { delayMs?: number; language?: SpellLanguage | null; role?: ProjectRole; port?: SpellCheckPort } = {}) {
  const doc = new MemoryProjectDocumentPort().create({ ...SETTINGS, ...(options.language !== undefined ? { spellLanguage: options.language } : {}) });
  doc.createText('main.tex', 'x');
  const engine = new FakeSpellCheck({ delayMs: options.delayMs ?? 0, words: { 'en-US': ['Kubernetes'] } });
  const device = new MemoryPersonalWordsDevice();
  const words = device.tab();
  let role: ProjectRole = options.role ?? 'editor';
  let open = true;
  const spelling = new SessionSpelling({
    document: doc,
    spellCheck: options.port ?? engine,
    personalWords: words,
    defaultLanguage: 'en-US',
    role: () => role,
    assertOpen: () => {
      if (!open) throw new Error('closed');
    },
  });
  let heard = 0;
  spelling.onChange(() => heard++);
  const states: SpellingState[] = [];
  spelling.onChange(() => states.push(spelling.state()));
  return {
    doc,
    engine,
    device,
    words,
    spelling,
    heard: () => heard,
    states,
    setRole: (r: ProjectRole) => {
      role = r;
    },
    shut: () => {
      open = false;
    },
  };
}

/** A port whose checker answers check() only when the test releases it. */
function gatedPort() {
  const pending: { words: readonly string[]; resolve: (a: readonly boolean[]) => void }[] = [];
  let checks = 0;
  const checker: SpellChecker = {
    language: 'en-US',
    check: (words) =>
      new Promise((resolve) => {
        checks++;
        pending.push({ words, resolve });
      }),
    suggest: () => Promise.resolve([]),
    close: () => {},
  };
  const port: SpellCheckPort = { open: () => Promise.resolve(checker) };
  return { port, pending, checks: () => checks };
}

describe('SessionSpelling: the checker', () => {
  it('opens nothing while off; check answers all right; state is off, in the default language, the same object', async () => {
    const h = harness();
    expect(h.spelling.state()).toEqual({ status: 'off', language: 'en-US', progress: null });
    expect(h.spelling.state()).toBe(h.spelling.state());
    expect(await h.spelling.check(['teh', 'houze'])).toEqual([true, true]);
    expect(await h.spelling.suggest('teh')).toEqual([]);
    await tick(1000);
    expect(h.engine.opens).toEqual([]);
    expect(h.engine.checked).toEqual([]);
  });

  it('switching on opens the checker of the language once, with progress; a check while it loads opens no second one and answers right', async () => {
    const h = harness({ delayMs: 100 });
    h.spelling.setEnabled(true);
    h.spelling.setEnabled(true);
    expect(h.spelling.state().status).toBe('loading');
    expect(await h.spelling.check(['teh'])).toEqual([true]);
    expect(h.spelling.state().progress).toEqual({ loaded: 0, total: 1000 });
    await tick(100);
    expect(h.spelling.state()).toEqual({ status: 'ready', language: 'en-US', progress: null });
    expect(h.engine.opens).toEqual(['en-US']);
    expect(h.engine.openCheckers()).toHaveLength(1);
    // Each notice is a real change: loading, its progress (0, then all), ready.
    expect(h.states.map((s) => [s.status, s.progress?.loaded ?? null])).toEqual([['loading', null], ['loading', 0], ['loading', 1000], ['ready', null]]);
    expect(await h.spelling.check(['the', 'teh', 'Kubernetes'])).toEqual([true, false, true]);
  });

  it('switching off closes the checker; switching off during a load closes what arrives after, never keeping it', async () => {
    const h = harness({ delayMs: 100 });
    h.spelling.setEnabled(true);
    await tick(100);
    h.spelling.setEnabled(false);
    expect(h.engine.openCheckers()).toEqual([]);
    expect(h.spelling.state().status).toBe('off');
    h.spelling.setEnabled(true);
    await tick(50);
    h.spelling.setEnabled(false);
    await tick(200);
    expect(h.engine.openCheckers()).toEqual([]);
    expect(h.spelling.state().status).toBe('off');
    expect(await h.spelling.check(['teh'])).toEqual([true]);
  });

  it('a load the port finishes after it was abandoned is closed, not kept', async () => {
    let release: (c: SpellChecker) => void = () => {};
    let closed = 0;
    const port: SpellCheckPort = {
      open: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    };
    const h = harness({ port });
    h.spelling.setEnabled(true);
    h.spelling.setEnabled(false);
    release({ language: 'en-US', check: () => Promise.resolve([]), suggest: () => Promise.resolve([]), close: () => closed++ });
    await tick(0);
    expect(closed).toBe(1);
    expect(h.spelling.state().status).toBe('off');
  });

  it('a failed load is unavailable; switching off and on tries again', async () => {
    const h = harness();
    h.engine.failNext();
    h.spelling.setEnabled(true);
    await tick(0);
    expect(h.spelling.state().status).toBe('unavailable');
    expect(await h.spelling.check(['teh'])).toEqual([true]);
    h.spelling.setEnabled(false);
    h.spelling.setEnabled(true);
    await tick(0);
    expect(h.spelling.state().status).toBe('ready');
    expect(h.engine.opens).toEqual(['en-US', 'en-US']);
  });

  it('a language change closes the checker and opens the new one, also during a load; onChange fires for the change, then for progress', async () => {
    const h = harness({ delayMs: 100 });
    h.spelling.setEnabled(true);
    await tick(100);
    const before = h.heard();
    h.spelling.setLanguage('de');
    // The new language as loading, then the fake's first progress report.
    expect(h.states.slice(before).map((s) => [s.language, s.status, s.progress?.loaded ?? null])).toEqual([['de', 'loading', null], ['de', 'loading', 0]]);
    expect(h.spelling.state()).toEqual({ status: 'loading', language: 'de', progress: { loaded: 0, total: 1000 } });
    expect(h.engine.openCheckers()).toEqual([]);
    h.spelling.setLanguage('fr');
    await tick(100);
    expect(h.engine.opens).toEqual(['en-US', 'de', 'fr']);
    expect(h.engine.openCheckers().map((c) => c.language)).toEqual(['fr']);
    expect(h.spelling.state()).toEqual({ status: 'ready', language: 'fr', progress: null });
    expect(await h.spelling.check(['maison', 'maisonn'])).toEqual([true, false]);
  });

  it('while off, a language change only changes the language: nothing is opened', async () => {
    const h = harness();
    h.spelling.setLanguage('es');
    expect(h.spelling.state()).toEqual({ status: 'off', language: 'es', progress: null });
    expect(h.heard()).toBe(1);
    await tick(0);
    expect(h.engine.opens).toEqual([]);
  });
});

describe('SessionSpelling: the language', () => {
  it("is the project's, else the default; a value that is no language reads as the default", () => {
    expect(harness({ language: 'de' }).spelling.state().language).toBe('de');
    expect(harness({ language: null }).spelling.state().language).toBe('en-US');
    expect(harness({ language: 'klingon' as SpellLanguage }).spelling.state().language).toBe('en-US');
  });

  it('setLanguage writes the project settings, once; the same language writes nothing', () => {
    const h = harness();
    const sent: Uint8Array[] = [];
    h.doc.onLocalUpdate((u) => sent.push(u));
    h.spelling.setLanguage('en-GB');
    expect(h.doc.getSettings().spellLanguage).toBe('en-GB');
    h.spelling.setLanguage('en-GB');
    expect(sent).toHaveLength(1);
    expect(() => h.spelling.setLanguage('xx' as SpellLanguage)).toThrow(TypeError);
  });

  it('a viewer gets ReadOnlyProjectError and nothing is written; a closed session throws as the others do', () => {
    const h = harness({ role: 'viewer' });
    const sent: Uint8Array[] = [];
    h.doc.onLocalUpdate((u) => sent.push(u));
    expect(() => h.spelling.setLanguage('de')).toThrow(ReadOnlyProjectError);
    expect(sent).toEqual([]);
    expect(h.doc.getSettings().spellLanguage ?? null).toBeNull();
    h.setRole('editor');
    h.shut();
    expect(() => h.spelling.setLanguage('de')).toThrow('closed');
  });

  it("a collaborator's change arrives through the document's change notice and opens the new language", async () => {
    const h = harness();
    const peer = new MemoryProjectDocumentPort().decode(h.doc.encode());
    const updates: Uint8Array[] = [];
    peer.onLocalUpdate((u) => updates.push(u));
    h.spelling.setEnabled(true);
    await tick(0);
    peer.setSettings({ spellLanguage: 'es' });
    for (const u of updates) h.doc.applyUpdate(u);
    expect(h.spelling.state().language).toBe('es');
    await tick(0);
    expect(h.engine.openCheckers().map((c) => c.language)).toEqual(['es']);
    // A settings change that leaves the language alone changes nothing here.
    const heard = h.heard();
    h.doc.setSettings({ engine: 'xelatex' });
    expect(h.heard()).toBe(heard);
  });
});

describe('SessionSpelling: words', () => {
  it('the built-in words are right, with a capital first letter and with a possessive', async () => {
    const h = harness();
    h.spelling.setEnabled(true);
    await tick(0);
    expect(await h.spelling.check(['LaTeX', "LaTeX's", 'BibTeX', 'Overleaf', 'biblatex', 'Biblatex', 'latex'])).toEqual([true, true, true, true, true, true, false]);
    expect(h.engine.checked).toEqual(['latex']);
  });

  it('a personal word matches as written and with a capital first letter, not the other way round', async () => {
    const h = harness();
    h.spelling.setEnabled(true);
    await tick(0);
    await h.spelling.learn('kubectl');
    await h.spelling.learn('Grafana');
    expect(await h.spelling.check(['kubectl', 'Kubectl', 'KUBECTL', 'Grafana', 'grafana'])).toEqual([true, true, false, true, false]);
  });

  it('answers are cached per language and word; the same words are not sent again, another language sends them', async () => {
    const h = harness();
    h.spelling.setEnabled(true);
    await tick(0);
    expect(await h.spelling.check(['teh', 'the', 'teh'])).toEqual([false, true, false]);
    expect(h.engine.checked).toEqual(['teh', 'the']);
    expect(await h.spelling.check(['the', 'teh'])).toEqual([true, false]);
    expect(h.engine.checked).toEqual(['teh', 'the']);
    h.spelling.setLanguage('en-GB');
    await tick(0);
    await h.spelling.check(['the']);
    expect(h.engine.checked).toEqual(['teh', 'the', 'the']);
  });

  it('learning or unlearning a word empties the cache', async () => {
    const h = harness();
    h.spelling.setEnabled(true);
    await tick(0);
    await h.spelling.check(['houze']);
    await h.spelling.learn('other');
    await h.spelling.check(['houze']);
    expect(h.engine.checked).toEqual(['houze', 'houze']);
    await h.spelling.unlearn('other');
    await h.spelling.check(['houze']);
    expect(h.engine.checked).toEqual(['houze', 'houze', 'houze']);
  });

  it('a check under way when a word is learned: its caller gets the word right, and its answer is not cached', async () => {
    const g = gatedPort();
    const h = harness({ port: g.port });
    h.spelling.setEnabled(true);
    await tick(0);
    const first = h.spelling.check(['zork', 'teh']);
    await tick(0);
    await h.spelling.learn('teh');
    g.pending.shift()?.resolve([false, false]);
    expect(await first).toEqual([false, true]);
    const second = h.spelling.check(['zork']);
    await tick(0);
    expect(g.checks()).toBe(2);
    g.pending.shift()?.resolve([true]);
    expect(await second).toEqual([true]);
    // Now cached: nothing sent.
    expect(await h.spelling.check(['zork'])).toEqual([true]);
    expect(g.checks()).toBe(2);
  });

  it('a check under way when the language changes is not cached for the old checker', async () => {
    const g = gatedPort();
    const h = harness({ port: g.port });
    h.spelling.setEnabled(true);
    await tick(0);
    const first = h.spelling.check(['zork']);
    await tick(0);
    h.spelling.setEnabled(false);
    h.spelling.setEnabled(true);
    await tick(0);
    g.pending.shift()?.resolve([false]);
    expect(await first).toEqual([false]);
    void h.spelling.check(['zork']);
    await tick(0);
    expect(g.checks()).toBe(2);
  });

  it('the cache is emptied when full', async () => {
    const h = harness();
    h.spelling.setEnabled(true);
    await tick(0);
    const many = Array.from({ length: SPELL_CACHE_SIZE }, (_, k) => `w${k.toString(36)}x`);
    await h.spelling.check(many);
    await h.spelling.check(['teh']);
    await h.spelling.check([many[0] ?? '']);
    expect(h.engine.checked.at(-1)).toBe(many[0]);
  });

  it('learned() is sorted and the same array while unchanged; onChange fires once per learn, also when another tab learns', async () => {
    const h = harness();
    await tick(0);
    expect(h.spelling.learned()).toEqual([]);
    await h.spelling.learn('zeta');
    await h.spelling.learn('Alpha');
    await tick(0);
    expect(h.spelling.learned()).toEqual(['Alpha', 'zeta']);
    expect(h.spelling.learned()).toBe(h.spelling.learned());
    expect(h.heard()).toBe(2);
    await h.spelling.learn('zeta');
    await tick(0);
    expect(h.heard()).toBe(2);
    await h.device.tab().add('beta');
    await tick(0);
    expect(h.spelling.learned()).toEqual(['Alpha', 'beta', 'zeta']);
    expect(h.heard()).toBe(3);
    await h.spelling.unlearn('Alpha');
    await tick(0);
    expect(h.spelling.learned()).toEqual(['beta', 'zeta']);
    expect(h.heard()).toBe(4);
  });

  it('learn refuses what cannot be a word, storing nothing', async () => {
    const h = harness();
    for (const w of ['', 'two words', 'x'.repeat(101), 'a\u0000']) await expect(h.spelling.learn(w)).rejects.toBeInstanceOf(PersonalWordError);
    expect(await h.words.words()).toEqual([]);
  });

  it('untrusted words: a word of 100,000 letters is answered right and not sent; words are read in NFC', async () => {
    const h = harness();
    h.spelling.setEnabled(true);
    await tick(0);
    h.engine.addWords('en-US', ['café']);
    expect(await h.spelling.check(['a'.repeat(100_000), 'café', 7 as unknown as string])).toEqual([true, true, true]);
    expect(h.engine.checked).toEqual(['café']);
    expect(await h.spelling.suggest('b'.repeat(100_000))).toEqual([]);
  });

  it('suggestions: plain strings, no duplicates, none too long, at most 8', async () => {
    const junk: unknown[] = ['one', 'one', 7, null, '', 'x'.repeat(500), 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
    const port: SpellCheckPort = {
      open: () => Promise.resolve({ language: 'en-US', check: (w) => Promise.resolve(w.map(() => false)), suggest: () => Promise.resolve(junk as string[]), close: () => {} }),
    };
    const h = harness({ port });
    h.spelling.setEnabled(true);
    await tick(0);
    expect(await h.spelling.suggest('onee')).toEqual(['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight']);
    const real = harness();
    real.spelling.setEnabled(true);
    await tick(0);
    expect((await real.spelling.suggest('teh'))[0]).toBe('the');
  });

  it('a checker that fails a check: every word right, nothing cached', async () => {
    let calls = 0;
    const port: SpellCheckPort = {
      open: () => Promise.resolve({ language: 'en-US', check: () => (calls++, Promise.reject(new Error('worker died'))), suggest: () => Promise.reject(new Error('x')), close: () => {} }),
    };
    const h = harness({ port });
    h.spelling.setEnabled(true);
    await tick(0);
    expect(await h.spelling.check(['teh'])).toEqual([true]);
    expect(await h.spelling.check(['teh'])).toEqual([true]);
    expect(calls).toBe(2);
    expect(await h.spelling.suggest('teh')).toEqual([]);
  });
});

describe('SessionSpelling: close', () => {
  it('closes the checker, also one still loading; no listener, no timer; checks answer right after', async () => {
    const h = harness({ delayMs: 100 });
    h.spelling.setEnabled(true);
    await tick(100);
    h.spelling.close();
    expect(h.engine.openCheckers()).toEqual([]);
    const loading = harness({ delayMs: 100 });
    loading.spelling.setEnabled(true);
    loading.spelling.close();
    await tick(200);
    expect(loading.engine.openCheckers()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    const heard = h.heard();
    h.doc.setSettings({ spellLanguage: 'de' });
    await h.device.tab().add('word');
    await tick(0);
    expect(h.heard()).toBe(heard);
    expect(h.engine.opens).toEqual(['en-US']);
    expect(await h.spelling.check(['teh'])).toEqual([true]);
    expect(await h.spelling.suggest('teh')).toEqual([]);
    expect(h.spelling.learned()).toEqual([]);
    h.spelling.setEnabled(true);
    expect(h.engine.opens).toEqual(['en-US']);
  });
});

describe('SessionSpelling: listeners', () => {
  it('listens to the document and the personal words while open, and to nothing after close', () => {
    const doc = new MemoryProjectDocumentPort().create({ ...SETTINGS });
    const tab = new MemoryPersonalWordsDevice().tab();
    let live = 0;
    const counted = <T extends unknown[]>(on: (l: (...a: T) => void) => () => void) => (l: (...a: T) => void) => {
      live++;
      const off = on(l);
      let done = false;
      return () => {
        if (!done) live--;
        done = true;
        off();
      };
    };
    const document = Object.assign(Object.create(doc) as MemoryProjectDocument, { onChange: counted(doc.onChange.bind(doc)) });
    const personalWords = { words: () => tab.words(), add: (w: string) => tab.add(w), remove: (w: string) => tab.remove(w), onChange: counted(tab.onChange.bind(tab)) };
    const spelling = new SessionSpelling({ document, spellCheck: new FakeSpellCheck(), personalWords, defaultLanguage: 'en-US', role: () => 'editor', assertOpen: () => {} });
    expect(live).toBe(2);
    spelling.close();
    expect(live).toBe(0);
  });
});

describe('ProjectSession.spelling', () => {
  /** With `remote`, a device signed in to that Drive as `account` (Ada by default). */
  function app(spell: { spellCheck?: FakeSpellCheck; personalWords?: MemoryPersonalWordsDevice; spellLanguage?: SpellLanguage; remote?: MemoryRemoteStore; account?: { email: string; name: string } } = {}) {
    const compiler = new FakeCompiler({ delayMs: 10 });
    const store = new MemoryProjectStore();
    let n = 0;
    const ports: Ports = {
      ...inMemoryPorts(),
      compiler,
      store,
      documents: new MemoryProjectDocumentPort(),
      archive: new FakeArchive(),
      crypto: new FakeCrypto(),
      auth: spell.remote ? new FakeAuth({ signedIn: true, account: spell.account ?? { email: 'ada@example.test', name: 'Ada Lovelace' } }) : new FakeAuth(),
      remote: spell.remote ?? new MemoryRemoteStore(),
      transport: new MemoryRelayHub({ relays: 0 }).transport(),
      sharing: new FakeSharing(),
      references: new FakeReferenceSource(),
      newId: () => `p${++n}`,
      now: () => Date.now(),
      ...(spell.spellCheck ? { spellCheck: spell.spellCheck } : {}),
      ...(spell.personalWords ? { personalWords: spell.personalWords.tab() } : {}),
      ...(spell.spellLanguage ? { spellLanguage: spell.spellLanguage } : {}),
    };
    return { compiler, store, app: createApp(ports) };
  }

  it('a session has one, in the language the app was opened in; setting the language saves the project and compiles nothing', async () => {
    const engine = new FakeSpellCheck();
    const { app: a, compiler } = app({ spellCheck: engine, personalWords: new MemoryPersonalWordsDevice(), spellLanguage: 'fr' });
    const s = await a.openProject(await a.createProject('Paper'));
    await tick(COMPILE_DEBOUNCE_MS + 1000);
    const runs = compiler.runs.length;
    expect(s.spelling.state()).toEqual({ status: 'off', language: 'fr', progress: null });
    s.spelling.setEnabled(true);
    await tick(0);
    expect(engine.opens).toEqual(['fr']);
    s.spelling.setLanguage('de');
    expect(s.getSaveState().status).not.toBe('saved');
    await tick(COMPILE_DEBOUNCE_MS + 5000);
    expect(compiler.runs.length).toBe(runs);
    expect(s.getSaveState().status).toBe('saved');
    (s.document as MemoryProjectDocument).setSettings({ engine: 'xelatex' });
    await tick(COMPILE_DEBOUNCE_MS + 5000);
    expect(compiler.runs.length).toBeGreaterThan(runs);
    await s.close();
    expect(engine.openCheckers()).toEqual([]);
  });

  it('a viewer gets ReadOnlyProjectError from setLanguage, and nothing is saved', async () => {
    const remote = new MemoryRemoteStore();
    const { app: owner } = app({ remote });
    const o = await owner.openProject(await owner.createProject('Paper'));
    o.setAutoCompile(false);
    await o.linkToRemote();
    await o.close();
    const remoteId = remote.files()[0]?.meta.remoteId ?? '';
    remote.setCanEdit(remoteId, false);
    const { app: a, store } = app({ spellCheck: new FakeSpellCheck(), remote, account: { email: 'vera@example.test', name: 'Vera' } });
    const s = await a.openProject(await a.openRemoteProject(remoteId));
    s.setAutoCompile(false);
    await tick(0);
    expect(s.getRole()).toBe('viewer');
    await tick(AUTOSAVE_DEBOUNCE_MS);
    const saves = store.saves;
    expect(() => s.spelling.setLanguage('de')).toThrow(ReadOnlyProjectError);
    expect(s.document.getSettings().spellLanguage ?? null).toBeNull();
    await tick(AUTOSAVE_DEBOUNCE_MS + 1_000);
    expect(store.saves).toBe(saves);
    await s.close();
  });

  it('with the in-memory spell check ports of the self-test page: unavailable when switched on, words learned last for the app, English by default', async () => {
    const { app: a } = app();
    const s = await a.openProject(await a.createProject('Paper'));
    s.setAutoCompile(false);
    expect(s.spelling.state().language).toBe('en-US');
    s.spelling.setEnabled(true);
    await tick(0);
    expect(s.spelling.state().status).toBe('unavailable');
    await s.spelling.learn('Lovelace');
    await s.close();
    const again = await a.openProject(await a.createProject('Other'));
    again.setAutoCompile(false);
    await tick(0);
    expect(again.spelling.learned()).toEqual(['Lovelace']);
    await again.close();
  });
});
