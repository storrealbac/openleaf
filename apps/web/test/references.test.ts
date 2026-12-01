import {
  LinkTargetChangedError,
  NotLinkedError,
  ReadOnlyProjectError,
  ReferenceAuthError,
  ReferenceBusyError,
  ReferenceNetworkError,
  ReferenceNotFoundError,
  SIGNED_OUT_AUTHOR,
  createApp,
  type FileLink,
  type Ports,
  type ReferenceExport,
} from '@core/application';
import { FAKE_REFERENCE_COLLECTIONS, FAKE_REFERENCE_KEYS, FAKE_REFERENCE_LIBRARIES, FakeReferenceSource } from '@core/application/fakes';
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
  inMemoryPorts,
} from '@core/application/testing';
import { supportedLanguages } from '@lib/i18n';
import { initI18n } from '@lib/i18n/bundled';
import { describe, expect, it } from 'vitest';
import { zoteroSimulatorOrigin } from '../app/composition/references';
import { addFiles } from '../app/features/file-tree/FileTree';
import { checkBibPath, collectionTree, keyProblem, libraryLabel, referenceError, refreshedByLabel, whichIsGone } from '../app/features/references/model';

type Kind = { kind: 'text' | 'binary' };
const text: Kind = { kind: 'text' };
const binary: Kind = { kind: 'binary' };

describe('the pasted key', () => {
  it('is checked before anything is sent: empty, or not 16 to 64 letters and digits', () => {
    expect(keyProblem('')).toEqual({ kind: 'keyEmpty' });
    expect(keyProblem('   ')).toEqual({ kind: 'keyEmpty' });
    expect(keyProblem('abc')).toEqual({ kind: 'keyShape' });
    expect(keyProblem('Zotero key: abcdefghijklmnopqrstuvwx')).toEqual({ kind: 'keyShape' });
    expect(keyProblem('a'.repeat(65))).toEqual({ kind: 'keyShape' });
    expect(keyProblem(` ${FAKE_REFERENCE_KEYS.good}\n`)).toBeNull();
  });
});

describe('what a failure says', () => {
  it('tells a refused key from a key without access and from no key at all', () => {
    const auth = new ReferenceAuthError('refused');
    expect(referenceError(auth, { connect: true, connected: false }).kind).toBe('wrongKey');
    expect(referenceError(auth, { connected: true }).kind).toBe('noAccess');
    expect(referenceError(auth, { connected: false }).kind).toBe('noKey');
  });

  it('a connect ended by "Forget key" is not called a wrong key (zotero-account cx4)', async () => {
    const source = new FakeReferenceSource();
    const connecting = source.connect(FAKE_REFERENCE_KEYS.good, { remember: true }).then(
      () => null,
      (error: unknown) => error,
    );
    await source.forget();
    expect(referenceError(await connecting, { connect: true, connected: false })).toEqual({ kind: 'keyForgotten' });
  });

  it('says how long Zotero asked to wait, and which thing is gone', () => {
    expect(referenceError(new ReferenceBusyError('wait', 120_000), { connected: true })).toEqual({ kind: 'busy', retryAfterMs: 120_000 });
    expect(referenceError(new ReferenceNotFoundError('gone'), { connected: true, collection: 'Thesis' })).toEqual({ kind: 'collectionGone', collection: 'Thesis' });
    expect(referenceError(new ReferenceNotFoundError('gone'), { connected: true, collection: null })).toEqual({ kind: 'libraryGone' });
  });

  it('maps the other errors of the session and anything else', () => {
    expect(referenceError(new ReferenceNetworkError('down'), { connected: true }).kind).toBe('network');
    expect(referenceError(new ReadOnlyProjectError('viewer'), { connected: true }).kind).toBe('readOnly');
    expect(referenceError(new NotLinkedError('gone'), { connected: true }).kind).toBe('notLinked');
    expect(referenceError(new Error('?'), { connected: true }).kind).toBe('other');
  });

  it('says a file that took the path during the fetch was kept, in its own words', () => {
    expect(referenceError(new LinkTargetChangedError('taken'), { connected: true }).kind).toBe('linkTargetChanged');
  });

  it('of a target that changed during the fetch says what happened whatever the change was: it appeared, was linked elsewhere, or is gone', () => {
    const said = supportedLanguages.map((lang) => initI18n(lang).t('editor:references.errors.linkTargetChanged'));
    expect(Object.fromEntries(supportedLanguages.map((lang, i) => [lang, said[i]]))).toEqual({
      en: 'The file with this name changed while the references were being fetched. Nothing was written.',
      es: 'El archivo con este nombre cambió mientras se traían las referencias. No se escribió nada.',
      de: 'Die Datei mit diesem Namen hat sich geändert, während die Literatur abgerufen wurde. Es wurde nichts geschrieben.',
      fr: 'Le fichier portant ce nom a changé pendant la récupération des références. Rien n’a été écrit.',
    });
  });

  it('asks the libraries whether a collection or its whole library is gone', async () => {
    const source = new FakeReferenceSource();
    await source.connect(FAKE_REFERENCE_KEYS.good, { remember: false });
    expect(await whichIsGone(source, FAKE_REFERENCE_LIBRARIES.user, 'Thesis')).toEqual({ kind: 'collectionGone', collection: 'Thesis' });
    expect(await whichIsGone(source, FAKE_REFERENCE_LIBRARIES.missing, 'Thesis')).toEqual({ kind: 'libraryGone' });
    expect(await whichIsGone(source, FAKE_REFERENCE_LIBRARIES.user, null)).toEqual({ kind: 'libraryGone' });
    // No answer (no key here): the collection is named.
    await source.forget();
    expect(await whichIsGone(source, FAKE_REFERENCE_LIBRARIES.user, 'Thesis')).toEqual({ kind: 'collectionGone', collection: 'Thesis' });
  });
});

describe("a new linked file's name", () => {
  const files = new Map<string, Kind>([
    ['main.tex', text],
    ['refs/old.bib', text],
    ['figures/plot.bib', binary],
  ]);

  it('is a normalized path inside the project that ends in .bib', () => {
    expect(checkBibPath(' references.bib ', files)).toEqual({ path: 'references.bib' });
    expect(checkBibPath('refs/old.bib', files)).toEqual({ path: 'refs/old.bib' });
    expect(checkBibPath('refs/Library.BIB', files)).toEqual({ path: 'refs/Library.BIB' });
    expect(checkBibPath('references.txt', files)).toEqual({ problem: 'invalid' });
    expect(checkBibPath('.bib', files)).toEqual({ problem: 'invalid' });
    expect(checkBibPath('../outside.bib', files)).toEqual({ problem: 'invalid' });
    expect(checkBibPath('', files)).toEqual({ problem: 'invalid' });
  });

  it('is not a folder and not a binary file', () => {
    const withFolder = new Map<string, Kind>([...files, ['a.bib/inner.tex', text]]);
    expect(checkBibPath('a.bib', withFolder)).toEqual({ problem: 'folder', path: 'a.bib' });
    expect(checkBibPath('figures/plot.bib', files)).toEqual({ problem: 'binary', path: 'figures/plot.bib' });
  });
});

describe('collections', () => {
  it('are listed as a tree: each under its parent, names sorted, depth for the indent', () => {
    const rows = collectionTree([
      { id: 'READ', name: 'Reading list', parentId: null },
      { id: 'CHAP', name: 'Chapter 2', parentId: 'THES' },
      { id: 'THES', name: 'Thesis', parentId: null },
      { id: 'CH1', name: 'Chapter 1', parentId: 'THES' },
      { id: 'DEEP', name: 'Figures', parentId: 'CHAP' },
      { id: 'LOST', name: 'Orphan', parentId: 'GONE' },
    ]);
    expect(rows.map((r) => [r.collection.name, r.depth])).toEqual([
      ['Orphan', 0],
      ['Reading list', 0],
      ['Thesis', 0],
      ['Chapter 1', 1],
      ['Chapter 2', 1],
      ['Figures', 2],
    ]);
  });

  it('survive a cycle the service should never send', () => {
    const rows = collectionTree([
      { id: 'A', name: 'A', parentId: 'B' },
      { id: 'B', name: 'B', parentId: 'A' },
    ]);
    expect(rows.map((r) => r.collection.id).sort()).toEqual(['A', 'B']);
  });
});

describe('labels', () => {
  it('call the user library "My library" and a group by its name', () => {
    expect(libraryLabel({ id: 'user:1', kind: 'user', name: 'Ada Lovelace' }, 'My library')).toBe('My library');
    expect(libraryLabel({ id: 'group:2', kind: 'group', name: 'Engine' }, 'My library')).toBe('Engine');
  });

  it('say who refreshed, or a translated word for someone not signed in', () => {
    const link: FileLink = { provider: 'zotero', libraryId: 'user:1', libraryName: 'Ada', collectionId: null, collectionName: null, format: 'bibtex', version: '3', refreshedAt: 0, refreshedBy: 'Ada' };
    expect(refreshedByLabel(link, 'someone')).toBe('Ada');
    expect(refreshedByLabel({ ...link, refreshedBy: SIGNED_OUT_AUTHOR }, 'someone')).toBe('someone');
  });
});

describe('an upload onto a linked file (references-refresh cx7)', () => {
  const thesis = { libraryId: FAKE_REFERENCE_LIBRARIES.user, collectionId: FAKE_REFERENCE_COLLECTIONS.thesis, format: 'bibtex' as const };
  const NAMES = { library: 'Ada Lovelace', collection: 'Thesis' };
  const mine = '@book{mine, title={Uploaded by hand}}\n';

  async function linked() {
    const source = new FakeReferenceSource();
    let n = 0;
    const ports: Ports = {
      ...inMemoryPorts(),
      compiler: new FakeCompiler({ delayMs: 1 }),
      store: new MemoryProjectStore(),
      documents: new MemoryProjectDocumentPort(),
      archive: new FakeArchive(),
      crypto: new FakeCrypto(),
      auth: new FakeAuth({ signedIn: true, account: { email: 'ada@example.test', name: 'Ada Lovelace' } }),
      remote: new MemoryRemoteStore(),
      transport: new MemoryRelayHub({ relays: 0 }).transport(),
      sharing: new FakeSharing(),
      references: source,
      newId: () => `p${++n}`,
      now: () => 1_800_000_000_000,
    };
    const app = createApp(ports);
    await source.connect(FAKE_REFERENCE_KEYS.good, { remember: false });
    const session = await app.openProject(await app.createProject('Paper'));
    session.setAutoCompile(false);
    await session.references.link('bib/refs.bib', thesis, NAMES);
    return { source, session };
  }

  it('unlinks it: a refresh that was on its way, or a later one, does not replace the uploaded text', async () => {
    const { source, session } = await linked();
    source.service.changeLibrary();
    const real = source.export.bind(source);
    let answer = (): void => {};
    source.export = (src, opts) =>
      new Promise<ReferenceExport | null>((resolve, reject) => {
        answer = () => void real(src, opts).then(resolve, reject);
      });
    const refreshing = session.references.refresh('bib/refs.bib').then(
      (r) => r,
      (e: unknown) => e,
    );
    // Uploaded while the export is on its way (the file tree asked before it replaced the file).
    expect(await addFiles(session, 'bib', [new File([mine], 'refs.bib')])).toBe(1);
    answer();
    const ended = await refreshing;
    expect(session.document.readText('bib/refs.bib')).toBe(mine);
    expect(ended).toBeInstanceOf(NotLinkedError);
    expect(session.references.links().size).toBe(0);
    await expect(session.references.refresh('bib/refs.bib')).rejects.toBeInstanceOf(NotLinkedError);
    expect(session.document.readText('bib/refs.bib')).toBe(mine);
    await session.close();
  });

  it('leaves the link when the upload goes to another path', async () => {
    const { session } = await linked();
    const link = session.references.links().get('bib/refs.bib');
    await addFiles(session, '', [new File([mine], 'refs.bib'), new File(['x'], 'notes.txt')]);
    expect(session.references.links()).toEqual(new Map([['bib/refs.bib', link]]));
    expect(session.document.readText('refs.bib')).toBe(mine);
    await session.close();
  });
});

describe('the Zotero simulator switch', () => {
  it('is off outside a test build (no VITE_E2E_HOOKS here) and off without a window', () => {
    expect(zoteroSimulatorOrigin()).toBeNull();
  });
});
