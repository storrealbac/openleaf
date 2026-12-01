// The dashboard's own rules (app/features/projects/model.ts) and the gallery's
// catalog parsing (app/features/templates/catalog.ts). The lists, search and sort
// are @core/domain's and tested there; the screens are tested end to end
// (tests/e2e/120 to 128).
import { ProjectDeletedError, createApp, type Ports, type ProjectMeta } from '@core/application';
import {
  FakeArchive,
  FakeAuth,
  FakeCompiler,
  FakeCrypto,
  FakeReferenceSource,
  FakeSharing,
  MemoryOrganizationDevice,
  MemoryProjectDocumentPort,
  MemoryProjectStore,
  MemoryRelayHub,
  MemoryRemoteStore,
  inMemoryPorts,
} from '@core/application/testing';
import { EMPTY_ORGANIZATION, MAX_TAGS, MAX_TAGS_PER_PROJECT, TAG_COLORS, counts, visibleProjects, withProjectsArchived, withProjectsTagged, withProjectsTrashed, withTag, type ListedProject, type Organization } from '@core/domain';
import { describe, expect, it } from 'vitest';
import {
  COLOR_NAMES,
  DEFAULT_SORT,
  ariaSort,
  atTagLimit,
  colorName,
  countTagged,
  deviceView,
  downloadName,
  freshColor,
  linkFailureKey,
  listActions,
  nextSort,
  readAgain,
  rekeyed,
  removalKinds,
  removalVerb,
  sameFilter,
  tagCoverage,
  tagNameProblem,
  tagsOf,
  whereSaved,
  wouldPassProjectLimit,
} from '../app/features/projects/model';
import { editorLinkFailure } from '../app/features/workspace/link-failure';
import { CATEGORIES, parseCatalog } from '../app/features/templates/catalog';
import { TEMPLATE_CATEGORIES, readTemplates } from '../scripts/templates';

const project = (over: Partial<ListedProject> & { key: string }): ListedProject => ({ localId: null, remoteId: null, name: over.key, updatedAt: 0, owner: null, canEdit: true, ...over });

const local = project({ key: 'local:a', localId: 'a' });
const mineInDrive = project({ key: 'remote:b', localId: 'b', remoteId: 'b', owner: { name: 'Ada', me: true } });
const theirs = project({ key: 'remote:c', remoteId: 'c', owner: { name: 'Bob', me: false }, canEdit: false });

describe('sorting', () => {
  it('flips the direction of the same column and starts another in its natural direction', () => {
    expect(nextSort(DEFAULT_SORT, 'updated')).toEqual({ by: 'updated', descending: false });
    expect(nextSort(DEFAULT_SORT, 'name')).toEqual({ by: 'name', descending: false });
    expect(nextSort({ by: 'name', descending: false }, 'name')).toEqual({ by: 'name', descending: true });
    expect(nextSort({ by: 'name', descending: true }, 'owner')).toEqual({ by: 'owner', descending: false });
    expect(nextSort({ by: 'owner', descending: false }, 'updated')).toEqual({ by: 'updated', descending: true });
  });

  it('says the sort state of each column for aria-sort', () => {
    expect(ariaSort({ by: 'name', descending: false }, 'name')).toBe('ascending');
    expect(ariaSort({ by: 'name', descending: true }, 'name')).toBe('descending');
    expect(ariaSort({ by: 'name', descending: true }, 'owner')).toBe('none');
  });
});

describe('lists and actions', () => {
  it('compares filters by list or tag', () => {
    expect(sameFilter({ list: 'all' }, { list: 'all' })).toBe(true);
    expect(sameFilter({ list: 'all' }, { list: 'owned' })).toBe(false);
    expect(sameFilter({ tag: 'x' }, { tag: 'x' })).toBe(true);
    expect(sameFilter({ tag: null }, { tag: 'x' })).toBe(false);
    expect(sameFilter({ tag: null }, { list: 'all' })).toBe(false);
  });

  it('offers what Overleaf offers in each list', () => {
    expect(listActions({ list: 'all' })).toEqual({ download: true, archive: true, unarchive: false, trash: true, restore: false, tags: true, deleteOrLeave: false });
    expect(listActions({ tag: 'x' })).toEqual(listActions({ list: 'all' }));
    expect(listActions({ list: 'archived' })).toEqual({ download: true, archive: false, unarchive: true, trash: true, restore: false, tags: false, deleteOrLeave: false });
    expect(listActions({ list: 'trashed' })).toEqual({ download: true, archive: true, unarchive: false, trash: false, restore: true, tags: false, deleteOrLeave: true });
  });

  it('says where a project is kept', () => {
    expect(whereSaved(local)).toBe('local');
    expect(whereSaved(mineInDrive)).toBe('linked');
    expect(whereSaved(theirs)).toBe('remote');
  });

  it('counts what delete or leave does to each project, and picks the word', () => {
    expect(removalKinds([local, mineInDrive, theirs])).toEqual({ deleteDrive: 1, deleteLocal: 1, leave: 1 });
    expect(removalVerb(removalKinds([local, mineInDrive]))).toBe('delete');
    expect(removalVerb(removalKinds([theirs]))).toBe('leave');
    expect(removalVerb(removalKinds([local, theirs]))).toBe('mixed');
    // An owner the listing did not name, guessed as someone else's: leave, never a request to Drive.
    expect(removalKinds([project({ key: 'remote:d', remoteId: 'd', owner: { name: '', me: false } })])).toEqual({ deleteDrive: 0, deleteLocal: 0, leave: 1 });
  });
});

describe('tags', () => {
  const org = withTag(withTag(EMPTY_ORGANIZATION, { name: 'Thesis', color: TAG_COLORS[1] ?? '' }, 't1'), { name: 'Straße', color: TAG_COLORS[2] ?? '' }, 't2');

  it('says why a name is refused, as the domain would refuse it', () => {
    expect(tagNameProblem('  ', org.tags)).toBe('empty');
    expect(tagNameProblem('x'.repeat(51), org.tags)).toBe('tooLong');
    expect(tagNameProblem('😀'.repeat(50), org.tags)).toBeNull();
    expect(tagNameProblem('a\nb', org.tags)).toBe('invalid');
    expect(tagNameProblem(' thesis ', org.tags)).toBe('taken');
    expect(tagNameProblem('STRASSE', org.tags)).toBe('taken');
    expect(tagNameProblem('Thesis', org.tags, 't1')).toBeNull();
    expect(tagNameProblem('Notes', org.tags)).toBeNull();
    // Every name accepted here is one the domain accepts.
    for (const name of ['Notes', ' Paper 2 ', '😀'.repeat(50)]) expect(withTag(org, { name, color: TAG_COLORS[0] ?? '' }, 'n').tags.length).toBe(3);
  });

  it('names every colour, and a colour is never only a colour', () => {
    expect(COLOR_NAMES.length).toBe(TAG_COLORS.length);
    expect(TAG_COLORS.map(colorName)).toEqual(COLOR_NAMES);
    expect(colorName('#000000')).toBe(COLOR_NAMES[0]);
  });

  it('gives a new tag the least used colour', () => {
    expect(freshColor(EMPTY_ORGANIZATION)).toBe(TAG_COLORS[0]);
    expect(freshColor(withTag(EMPTY_ORGANIZATION, { name: 'a', color: TAG_COLORS[0] ?? '' }, 'a'))).toBe(TAG_COLORS[1]);
  });

  it('tells which tags a project has and how many of a selection carry one', () => {
    const tagged = withProjectsTagged(org, ['k1', 'k2'], 't2', true);
    expect(tagsOf(tagged, 'k1').map((t) => t.id)).toEqual(['t2']);
    expect(tagsOf(tagged, '__proto__')).toEqual([]);
    expect(tagCoverage(tagged, ['k1', 'k2'], 't2')).toBe('all');
    expect(tagCoverage(tagged, ['k1', 'k3'], 't2')).toBe('some');
    expect(tagCoverage(tagged, ['k3'], 't2')).toBe('none');
  });

  it('counts the projects that carry a tag in every list, the one deleted from Drive not among them', () => {
    const tagged = withProjectsTagged(org, [local.key, mineInDrive.key, theirs.key, 'remote:deleted'], 't2', true);
    const trashed = withProjectsTrashed(tagged, [mineInDrive.key, 'remote:deleted'], true);
    // Signed out, a project in Drive only is not listed; it still carries the tag.
    expect(countTagged([local, mineInDrive], trashed, 't2')).toBe(3);
    expect(countTagged([local, mineInDrive, theirs], trashed, 't2')).toBe(3);
    expect(countTagged([], trashed, 't1')).toBe(0);
  });

  it('knows the limits before the domain silently refuses', () => {
    let full: Organization = EMPTY_ORGANIZATION;
    for (let i = 0; i < MAX_TAGS; i++) full = withTag(full, { name: `t${i}`, color: TAG_COLORS[0] ?? '' }, `id${i}`);
    expect(atTagLimit(full)).toBe(true);
    expect(atTagLimit(org)).toBe(false);
    let crowded = full;
    for (let i = 0; i < MAX_TAGS_PER_PROJECT; i++) crowded = withProjectsTagged(crowded, ['k'], `id${i}`, true);
    expect(wouldPassProjectLimit(crowded, ['k', 'other'], `id${MAX_TAGS_PER_PROJECT}`)).toBe(true);
    expect(wouldPassProjectLimit(crowded, ['k'], 'id0')).toBe(false);
    expect(wouldPassProjectLimit(crowded, ['other'], `id${MAX_TAGS_PER_PROJECT}`)).toBe(false);
  });
});

describe('the list before Drive answers', () => {
  it('has the keys, names and owners load() gives, one entry per Drive file', () => {
    const metas: ProjectMeta[] = [
      { id: 'a', name: 'Only here', updatedAt: 5, sizeBytes: 1, remoteId: null },
      { id: 'b', name: 'Mine', updatedAt: 6, sizeBytes: 1, remoteId: 'rb', owner: { name: 'Ada', me: true }, canEdit: true },
      { id: 'b2', name: 'Mine (older copy)', updatedAt: 1, sizeBytes: 1, remoteId: 'rb' },
      { id: 'c', name: 'Old link', updatedAt: 7, sizeBytes: 1, remoteId: 'rc', owner: null, canEdit: false },
    ];
    expect(deviceView(metas)).toEqual([
      { key: 'local:a', localId: 'a', remoteId: null, name: 'Only here', updatedAt: 5, owner: null, canEdit: true },
      { key: 'remote:rb', localId: 'b', remoteId: 'rb', name: 'Mine', updatedAt: 6, owner: { name: 'Ada', me: true }, canEdit: true },
      { key: 'remote:rc', localId: 'c', remoteId: 'rc', name: 'Old link', updatedAt: 7, owner: { name: '', me: false }, canEdit: false },
    ]);
  });
});

describe('rekeyed: the rows shown, after the device was read again', () => {
  const meta = (id: string, remoteId: string | null): ProjectMeta => ({ id, name: id, updatedAt: 9, sizeBytes: 1, remoteId, owner: remoteId === null ? null : { name: 'Ada', me: true }, canEdit: true });

  it('a project saved to Drive since gets its Drive key and file', () => {
    expect(rekeyed([local, theirs], [meta('a', 'fa')], EMPTY_ORGANIZATION)).toEqual([theirs, { key: 'remote:fa', localId: 'a', remoteId: 'fa', name: 'a', updatedAt: 9, owner: { name: 'Ada', me: true }, canEdit: true }]);
  });

  it('is one row when Drive listed its file as another one: what Drive said of it, opened from this device', () => {
    const asListed = project({ key: 'remote:fa', remoteId: 'fa', name: 'A in Drive', updatedAt: 20, owner: { name: 'Ada', me: true } });
    for (const rows of [[local, asListed], [asListed, local]]) expect(rekeyed(rows, [meta('a', 'fa')], EMPTY_ORGANIZATION)).toEqual([{ ...asListed, localId: 'a' }]);
  });

  it('a project let go of its Drive file, or saved to a new one, gets that key', () => {
    expect(rekeyed([mineInDrive], [meta('b', null)], EMPTY_ORGANIZATION).map((p) => [p.key, p.remoteId, p.owner])).toEqual([['local:b', null, null]]);
    expect(rekeyed([mineInDrive], [meta('b', 'b2')], EMPTY_ORGANIZATION).map((p) => [p.key, p.localId])).toEqual([['remote:b2', 'b']]);
  });

  it('a row only on this device whose project is gone from it leaves the list', () => {
    expect(rekeyed([local, mineInDrive], [], EMPTY_ORGANIZATION)).toEqual([mineInDrive]);
  });

  it('a row of a Drive file that is in the trash list, whose project is gone from this device, leaves the list: it was deleted', () => {
    expect(rekeyed([mineInDrive, theirs], [], withProjectsTrashed(EMPTY_ORGANIZATION, [mineInDrive.key], true))).toEqual([theirs]);
    // Not on this device before either: nothing says it was deleted.
    expect(rekeyed([theirs], [], withProjectsTrashed(EMPTY_ORGANIZATION, [theirs.key], true))).toEqual([theirs]);
  });

  it('nothing to change: the very rows given', () => {
    const rows = [local, mineInDrive, theirs];
    expect(rekeyed(rows, [meta('a', null), meta('b', 'b'), meta('new', null)], EMPTY_ORGANIZATION)).toBe(rows);
  });
});

describe('two dashboards and "Save to Google Drive" (project-list-actions)', () => {
  /** A project only on this device, listed by a dashboard here; `saveElsewhere` is "Save to Google Drive" on it in another tab. */
  async function dashboard() {
    const store = new MemoryProjectStore();
    const remote = new MemoryRemoteStore();
    const organization = new MemoryOrganizationDevice();
    const tab = () => {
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
        organization: organization.tab(),
        newId: () => 'a',
        now: () => Date.now(),
      };
      return createApp(ports);
    };
    const here = tab();
    const id = await here.createProject('A');
    let rows = (await here.projects.load()).projects;
    let shown = EMPTY_ORGANIZATION;
    const saveElsewhere = async () => {
      const other = await tab().openProject(id);
      await other.linkToRemote();
      await other.close();
      remote.calls.length = 0;
      return `remote:${remote.files()[0]?.meta.remoteId ?? ''}`;
    };
    /** The screen's refresh: what it reads again, and the rows it shows then. */
    const refresh = async () => {
      const again = await readAgain(here);
      rows = again.metas ? rekeyed(rows, again.metas, again.organization) : rows;
      shown = again.organization;
    };
    /** The screen's forget: the rows it knows by these keys go. */
    const forget = (keys: readonly string[]) => {
      rows = rows.filter((p) => !keys.includes(p.key));
    };
    const lists = () => (['all', 'archived', 'trashed'] as const).map((list) => visibleProjects(rows, shown, { filter: { list }, sort: DEFAULT_SORT, query: '' }).map((p) => p.key));
    return { here, remote, organization, key: `local:${id}`, saveElsewhere, refresh, forget, lists };
  }

  it('TrashedShownTrashed (cx10): a project trashed here and saved to Drive in another tab stays in the trash list, with no request to Drive', async () => {
    const d = await dashboard();
    await d.here.projects.organize((o) => withProjectsTrashed(o, [d.key], true));
    const told = new Promise<void>((resolve) => d.here.projects.onChange(resolve));
    const inDrive = await d.saveElsewhere();
    await told;
    await d.refresh();
    expect(d.lists()).toEqual([[], [], [inDrive]]);
    expect(d.remote.calls).toEqual([]);
  });

  it('TrashedShownTrashed (cx13): saved to Drive in another tab, which told nothing, then trashed here from its old row, it goes to the trash list and stays', async () => {
    const d = await dashboard();
    const inDrive = await d.saveElsewhere();
    await d.here.projects.organize((o) => withProjectsTrashed(o, [d.key], true));
    await d.refresh();
    expect(d.lists()).toEqual([[], [], [inDrive]]);
    // For every tab and the next visit: its place in the trash is under its Drive key.
    expect(d.organization.read().trashed).toEqual([inDrive]);
    const writes = d.organization.writes;
    await d.refresh();
    expect(d.lists()).toEqual([[], [], [inDrive]]);
    expect(d.organization.writes).toBe(writes);
    expect(d.remote.calls).toEqual([]);
  });

  it('TagsKept (cx13): the same for the archive and a tag', async () => {
    const d = await dashboard();
    const inDrive = await d.saveElsewhere();
    await d.here.projects.organize((o) => withProjectsArchived(withProjectsTagged(withTag(o, { name: 'T', color: TAG_COLORS[0] ?? '' }, 't'), [d.key], 't', true), [d.key], true));
    await d.refresh();
    expect(d.lists()).toEqual([[], [inDrive], []]);
    expect(d.organization.read().tagged).toEqual({ [inDrive]: ['t'] });
  });

  it('(cx13) a move that cannot be stored leaves the row and its place as they are', async () => {
    const d = await dashboard();
    await d.saveElsewhere();
    await d.here.projects.organize((o) => withProjectsTrashed(o, [d.key], true));
    const organize = d.here.projects.organize.bind(d.here.projects);
    let edits = 0;
    d.here.projects.organize = (change) => (++edits > 1 ? Promise.reject(new Error('full')) : organize(change));
    await d.refresh();
    expect(d.lists()).toEqual([[], [], [d.key]]);
  });

  it('GoneNotShown (cx14): deleted from its old row while the row got its Drive key, a project does not stay in the trash list', async () => {
    const d = await dashboard();
    await d.here.projects.organize((o) => withProjectsTrashed(o, [d.key], true));
    const inDrive = await d.saveElsewhere();
    // The confirmation is open on the old row; the list is read again behind it.
    await d.refresh();
    expect(d.lists()).toEqual([[], [], [inDrive]]);
    expect(await d.here.projects.deleteOrLeave(d.key)).toBe('deleted');
    d.forget([d.key]);
    await d.refresh();
    expect(d.lists()).toEqual([[], [], []]);
  });
});

describe('editorLinkFailure: what a failed "Save to Google Drive" or "Save as a new file" says in the editor', () => {
  it('says the project was deleted meanwhile, and otherwise that it could not be saved', () => {
    expect(editorLinkFailure(new ProjectDeletedError('gone'), 'drive.saveFailed')).toBe('drive.deleted');
    expect(editorLinkFailure(new Error('offline'), 'drive.saveFailed')).toBe('drive.saveFailed');
    expect(editorLinkFailure(null, 'drive.saveAsNewFailed')).toBe('drive.saveAsNewFailed');
  });
});

describe('linkFailureKey: what a failed "Save to Google Drive" says', () => {
  it('says the project was deleted meanwhile, and otherwise that it could not be saved', () => {
    expect(linkFailureKey(new ProjectDeletedError('gone'))).toBe('drive.linkDeleted');
    expect(linkFailureKey(new Error('offline'))).toBe('drive.linkFailed');
    expect(linkFailureKey(null)).toBe('drive.linkFailed');
  });
});

describe('downloads', () => {
  it('makes a safe file name from another person’s project name', () => {
    expect(downloadName('Thesis: draft/2', 'zip')).toBe('Thesis- draft-2.zip');
    expect(downloadName('  ', 'zip')).toBe('project.zip');
    expect(downloadName('a\u0000b', 'zip')).toBe('a-b.zip');
    expect(downloadName('x'.repeat(300), 'zip').length).toBe(124);
  });
});

describe('500 projects', () => {
  it('derives a list and its counts in a few milliseconds, with no content read', () => {
    const projects = Array.from({ length: 500 }, (_, i) =>
      project({ key: `local:${i}`, localId: String(i), name: `Projekt ${i} Tésis`, updatedAt: i, owner: i % 3 === 0 ? { name: 'Bob', me: false } : null }),
    );
    const org = withProjectsTagged(withTag(EMPTY_ORGANIZATION, { name: 'x', color: TAG_COLORS[0] ?? '' }, 'x'), projects.slice(0, 200).map((p) => p.key), 'x', true);
    const start = performance.now();
    for (let i = 0; i < 10; i++) {
      visibleProjects(projects, org, { filter: { list: 'all' }, sort: { by: 'name', descending: false }, query: 'tesis' });
      counts(projects, org);
    }
    expect((performance.now() - start) / 10).toBeLessThan(50);
  });
});

describe('the gallery catalog', () => {
  it('knows the build script’s categories in its order', () => {
    expect(CATEGORIES).toEqual(TEMPLATE_CATEGORIES);
  });

  it('reads the records the build writes', () => {
    const records = readTemplates().map((t) => t.record);
    expect(parseCatalog(JSON.parse(JSON.stringify(records)))).toEqual(records);
  });

  it('leaves out what is not a record, never failing on one', () => {
    const good = { id: 'article', category: 'article', engine: 'pdflatex', mainFile: 'main.tex', pages: 2, uses: ['article', 3] };
    expect(parseCatalog(null)).toEqual([]);
    expect(parseCatalog({})).toEqual([]);
    expect(parseCatalog([good, good, { ...good, id: '../x' }, { ...good, id: 'b', category: 'book' }, { ...good, id: 'c', engine: 'tex' }, 7])).toEqual([{ ...good, uses: ['article'] }]);
  });
});
