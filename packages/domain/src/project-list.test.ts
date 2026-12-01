import { describe, expect, it } from 'vitest';
import {
  EMPTY_ORGANIZATION,
  MAX_KEYS_PER_LIST,
  MAX_TAGS,
  MAX_TAGS_PER_PROJECT,
  TAG_COLORS,
  compareNames,
  counts,
  foldName,
  matchesQuery,
  parseOrganization,
  projectKey,
  sameOrganization,
  visibleProjects,
  withKeyCopied,
  withKeyMoved,
  withProjectForgotten,
  withProjectsArchived,
  withProjectsTagged,
  withProjectsTrashed,
  withTag,
  withTagChanged,
  withoutTag,
  withProjectLeft,
  withProjectRejoined,
  type ListFilter,
  type ListSort,
  type ListedProject,
  type Organization,
} from './project-list';

const RED = TAG_COLORS[1] ?? '';
const BLUE = TAG_COLORS[6] ?? '';
const ME = { name: 'Ada', me: true };
const BOB = { name: 'Bob', me: false };
const CLARA = { name: 'Clara', me: false };

function project(key: string, name: string, updatedAt: number, owner: ListedProject['owner'] = null): ListedProject {
  const remote = key.startsWith('remote:') ? key.slice(7) : null;
  return { key, localId: remote ? null : key.slice(6), remoteId: remote, name, updatedAt, owner, canEdit: true };
}

const BY_NAME: ListSort = { by: 'name', descending: false };
const keysOf = (ps: readonly ListedProject[]) => ps.map((p) => p.key);
const view = (filter: ListFilter, query = '', sort: ListSort = BY_NAME) => ({ filter, sort, query });

/** Five projects, two tags, one archived, one trashed. */
function fixture() {
  const projects = [
    project('local:a', 'Alpha', 50),                 // device only: mine
    project('remote:b', 'Beta', 40, ME),
    project('remote:c', 'Gamma', 30, BOB),
    project('remote:d', 'Delta', 20, CLARA),
    project('local:e', 'Epsilon', 10),
  ];
  let o = withTag(EMPTY_ORGANIZATION, { name: 'Thesis', color: RED }, 't1');
  o = withTag(o, { name: 'Teaching', color: BLUE }, 't2');
  o = withProjectsTagged(o, ['local:a', 'remote:c'], 't1', true);
  o = withProjectsTagged(o, ['remote:c', 'remote:d'], 't2', true);
  o = withProjectsArchived(o, ['remote:d'], true);
  o = withProjectsTrashed(o, ['local:e'], true);
  return { projects, o };
}

describe('the key', () => {
  it('is the Drive file when there is one, else the device id', () => {
    expect(projectKey({ localId: 'x1', remoteId: 'F9' })).toBe('remote:F9');
    expect(projectKey({ localId: null, remoteId: 'F9' })).toBe('remote:F9');
    expect(projectKey({ localId: 'x1', remoteId: null })).toBe('local:x1');
  });
});

describe('the lists, as Overleaf defines them', () => {
  it('all: neither archived nor trashed', () => {
    const { projects, o } = fixture();
    expect(keysOf(visibleProjects(projects, o, view({ list: 'all' })))).toEqual(['local:a', 'remote:b', 'remote:c']);
  });

  it('owned and shared: split by owner (null or me is mine), neither archived nor trashed', () => {
    const { projects, o } = fixture();
    expect(keysOf(visibleProjects(projects, o, view({ list: 'owned' })))).toEqual(['local:a', 'remote:b']);
    expect(keysOf(visibleProjects(projects, o, view({ list: 'shared' })))).toEqual(['remote:c']);
  });

  it('archived: archived and not trashed; trashed: trashed', () => {
    const { projects, o } = fixture();
    expect(keysOf(visibleProjects(projects, o, view({ list: 'archived' })))).toEqual(['remote:d']);
    expect(keysOf(visibleProjects(projects, o, view({ list: 'trashed' })))).toEqual(['local:e']);
    // A key in both lists (data from elsewhere): trashed only.
    const both: Organization = { ...o, archived: ['local:a'], trashed: ['local:a'] };
    expect(keysOf(visibleProjects(projects, both, view({ list: 'archived' })))).toEqual([]);
    expect(keysOf(visibleProjects(projects, both, view({ list: 'trashed' })))).toEqual(['local:a']);
  });

  it("a tag's list and the untagged list: neither archived nor trashed", () => {
    const { projects, o } = fixture();
    expect(keysOf(visibleProjects(projects, o, view({ tag: 't1' })))).toEqual(['local:a', 'remote:c']);
    // remote:d has t2 but is archived.
    expect(keysOf(visibleProjects(projects, o, view({ tag: 't2' })))).toEqual(['remote:c']);
    expect(keysOf(visibleProjects(projects, o, view({ tag: null })))).toEqual(['remote:b']);
    expect(visibleProjects(projects, o, view({ tag: 'no-such-tag' }))).toEqual([]);
  });

  it('a tag id the organization does not hold counts as no tag', () => {
    const { projects } = fixture();
    const odd: Organization = { ...EMPTY_ORGANIZATION, tagged: { 'remote:b': ['ghost'] } };
    expect(keysOf(visibleProjects(projects, odd, view({ tag: null })))).toContain('remote:b');
    expect(visibleProjects(projects, odd, view({ tag: 'ghost' }))).toEqual([]);
  });

  it('a key such as __proto__ is only a key', () => {
    const projects = [project('local:__proto__', 'Odd', 1), project('local:constructor', 'Odder', 2)];
    let o = withTag(EMPTY_ORGANIZATION, { name: 'X', color: RED }, 'tx');
    o = withProjectsTagged(o, ['local:__proto__', '__proto__', 'constructor'], 'tx', true);
    expect(Object.getPrototypeOf(o.tagged)).toBe(Object.prototype);
    expect(keysOf(visibleProjects(projects, o, view({ tag: null })))).toEqual(['local:constructor']);
    expect(keysOf(visibleProjects(projects, o, view({ tag: 'tx' })))).toEqual(['local:__proto__']);
    expect(counts(projects, o).untagged).toBe(1);
    const gone = withoutTag(o, 'tx');
    expect(gone.tagged).toEqual({});
    expect(Object.getPrototypeOf(gone.tagged)).toBe(Object.prototype);
  });
});

describe('search', () => {
  const names = ['Tésis final', 'Hipótesis', 'TESIS', 'Thesis', 'Straße 5', 'Strasse 6', 'Año nuevo', 'Garçon', 'Œuvre complète', 'Ｆｕｌｌ ｗｉｄｔｈ', 'ﬁnal report'];
  const projects = names.map((n, i) => project(`local:${i}`, n, i));
  const found = (q: string) => visibleProjects(projects, EMPTY_ORGANIZATION, view({ list: 'all' }, q)).map((p) => p.name).sort();

  it('Review Focus 5: tesis finds Tésis final and Hipótesis (any part of the name, case and accents ignored)', () => {
    expect(found('tesis')).toEqual(['Hipótesis', 'TESIS', 'Tésis final'].sort());
    expect(found('TÉSIS')).toEqual(found('tesis'));
  });

  it('ß and ss find each other; ñ, ç, œ fold to n, c, oe; full-width letters and ligatures to plain ones', () => {
    expect(found('strasse')).toEqual(['Strasse 6', 'Straße 5']);
    expect(found('straße')).toEqual(['Strasse 6', 'Straße 5']);
    expect(found('STRASSE')).toEqual(['Strasse 6', 'Straße 5']);
    expect(found('ano')).toEqual(['Año nuevo']);
    expect(found('año')).toEqual(['Año nuevo']);
    expect(found('garcon')).toEqual(['Garçon']);
    expect(found('oeuvre')).toEqual(['Œuvre complète']);
    expect(found('full width')).toEqual(['Ｆｕｌｌ ｗｉｄｔｈ']);
    expect(found('final')).toEqual(['Tésis final', 'ﬁnal report'].sort());
  });

  it('combining marks typed apart (NFD) match precomposed letters, both ways', () => {
    expect(found('tésis final')).toEqual(['Tésis final']);
    const nfd = [project('local:x', 'Hipótesis', 1)];
    expect(visibleProjects(nfd, EMPTY_ORGANIZATION, view({ list: 'all' }, 'hipótesis'))).toHaveLength(1);
  });

  it('the query is trimmed and white space runs count as one; an empty query filters nothing', () => {
    expect(found('  tésis   final ')).toEqual(['Tésis final']);
    expect(found('')).toHaveLength(names.length);
    expect(found('   ')).toHaveLength(names.length);
    expect(matchesQuery('Anything', '\t')).toBe(true);
  });

  it('characters that mean something in a regular expression are only characters', () => {
    const odd = [project('local:1', 'a.b (draft) [v2]*', 1), project('local:2', 'axb', 2)];
    const q = (s: string) => visibleProjects(odd, EMPTY_ORGANIZATION, view({ list: 'all' }, s)).map((p) => p.key);
    expect(q('a.b')).toEqual(['local:1']);
    expect(q('(draft)')).toEqual(['local:1']);
    expect(q('[v2]*')).toEqual(['local:1']);
    expect(q('.*')).toEqual([]);
  });

  it('search applies within the list chosen', () => {
    const { projects: ps, o } = fixture();
    expect(keysOf(visibleProjects(ps, o, view({ list: 'all' }, 'eps')))).toEqual([]);
    expect(keysOf(visibleProjects(ps, o, view({ list: 'trashed' }, 'eps')))).toEqual(['local:e']);
  });

  it('foldName uses no locale: Turkish İ folds to i', () => {
    expect(foldName('İSTANBUL')).toBe('istanbul');
    expect(foldName('ΟΔΟΣ')).toBe(foldName('οδος'));
  });
});

describe('order of names', () => {
  it('numbers in names in number order, case and accents ignored first', () => {
    const names = ['Chapter 10', 'chapter 2', 'Chapter 1', 'Éclair', 'eclair', 'apple', 'Banana', 'chapter 02', 'Chapter 9999999999999999999999'];
    expect([...names].sort(compareNames)).toEqual(['apple', 'Banana', 'Chapter 1', 'chapter 02', 'chapter 2', 'Chapter 10', 'Chapter 9999999999999999999999', 'eclair', 'Éclair']);
  });

  it('is a total order: antisymmetric, and 0 only for equal names', () => {
    const names = ['a', 'A', 'á', 'Á', 'a1', 'a01', 'a 1', ''];
    for (const x of names) for (const y of names) {
      expect(Math.sign(compareNames(x, y)) + Math.sign(compareNames(y, x))).toBe(0);
      if (x !== y) expect(compareNames(x, y)).not.toBe(0);
    }
  });
});

describe('sorts', () => {
  const projects = [
    project('local:1', 'Chapter 10', 300),
    project('remote:2', 'chapter 2', 100, BOB),
    project('remote:3', 'Notes', 200, CLARA),
    project('remote:4', 'Notes', 200, ME),
    project('local:5', 'Notes', 200),
    project('remote:6', 'Apéndice', 100, { name: 'bob', me: false }),
  ];
  const sorted = (sort: ListSort) => keysOf(visibleProjects(projects, EMPTY_ORGANIZATION, view({ list: 'all' }, '', sort)));

  it('by name both ways; ties by key, the same way in both directions', () => {
    expect(sorted({ by: 'name', descending: false })).toEqual(['remote:6', 'remote:2', 'local:1', 'local:5', 'remote:3', 'remote:4']);
    expect(sorted({ by: 'name', descending: true })).toEqual(['local:5', 'remote:3', 'remote:4', 'local:1', 'remote:2', 'remote:6']);
  });

  it('by last change both ways; ties by name, then key', () => {
    expect(sorted({ by: 'updated', descending: true })).toEqual(['local:1', 'local:5', 'remote:3', 'remote:4', 'remote:6', 'remote:2']);
    expect(sorted({ by: 'updated', descending: false })).toEqual(['remote:6', 'remote:2', 'local:5', 'remote:3', 'remote:4', 'local:1']);
  });

  it("by owner: mine first, then by owner's name; ties by last change (newest first), then name, then key", () => {
    // Mine: local:1 (300), local:5 and remote:4 (200, Notes, by key). Then Bob (remote:2), bob (remote:6), Clara.
    expect(sorted({ by: 'owner', descending: false })).toEqual(['local:1', 'local:5', 'remote:4', 'remote:2', 'remote:6', 'remote:3']);
    expect(sorted({ by: 'owner', descending: true })).toEqual(['remote:3', 'remote:6', 'remote:2', 'local:1', 'local:5', 'remote:4']);
  });

  it('is stable whatever the input order', () => {
    for (const sort of [{ by: 'name', descending: false }, { by: 'owner', descending: true }, { by: 'updated', descending: true }] as const) {
      const once = sorted(sort);
      const reversed = keysOf(visibleProjects([...projects].reverse(), EMPTY_ORGANIZATION, view({ list: 'all' }, '', sort)));
      expect(reversed).toEqual(once);
    }
  });
});

describe('counts', () => {
  it('counts each list and tag as visibleProjects lists them', () => {
    const { projects, o } = fixture();
    const c = counts(projects, o);
    expect(c).toEqual({ all: 3, owned: 2, shared: 1, archived: 1, trashed: 1, byTag: { t1: 2, t2: 1 }, untagged: 1 });
    for (const [filter, n] of [[{ list: 'all' }, c.all], [{ list: 'owned' }, c.owned], [{ list: 'shared' }, c.shared], [{ list: 'archived' }, c.archived], [{ list: 'trashed' }, c.trashed], [{ tag: 't1' }, c.byTag.t1], [{ tag: 't2' }, c.byTag.t2], [{ tag: null }, c.untagged]] as const) {
      expect(visibleProjects(projects, o, view(filter))).toHaveLength(n ?? -1);
    }
  });

  it('ignores keys of projects not in the list, and a tag with none counts 0', () => {
    let o = withTag(EMPTY_ORGANIZATION, { name: 'Empty', color: RED }, 'e');
    o = withProjectsTrashed(o, ['remote:gone'], true);
    expect(counts([project('local:a', 'A', 1)], o)).toEqual({ all: 1, owned: 1, shared: 0, archived: 0, trashed: 0, byTag: { e: 0 }, untagged: 1 });
  });
});

describe('tag edits', () => {
  it('withTag: trims; 1 to 50 characters; unique without regard to case; a known colour; a new id', () => {
    const o = withTag(EMPTY_ORGANIZATION, { name: '  Thesis  ', color: RED }, 't1');
    expect(o.tags).toEqual([{ id: 't1', name: 'Thesis', color: RED }]);
    expect(withTag(o, { name: 'THESIS', color: BLUE }, 't2')).toBe(o);
    expect(withTag(o, { name: 'Other', color: BLUE }, 't1')).toBe(o);
    expect(withTag(o, { name: '   ', color: BLUE }, 't2')).toBe(o);
    expect(withTag(o, { name: 'x'.repeat(51), color: BLUE }, 't2')).toBe(o);
    expect(withTag(o, { name: 'x'.repeat(50), color: BLUE }, 't2').tags).toHaveLength(2);
    // 50 characters are code points: 50 emoji fit.
    expect(withTag(o, { name: '😀'.repeat(50), color: BLUE }, 't2').tags).toHaveLength(2);
    expect(withTag(o, { name: 'line\nbreak', color: BLUE }, 't2')).toBe(o);
    expect(withTag(o, { name: 'Pink', color: '#ff00ff' }, 't2')).toBe(o);
    expect(withTag(o, { name: 'Pink', color: BLUE }, '')).toBe(o);
    // ß and SS are one name without regard to case.
    const s = withTag(EMPTY_ORGANIZATION, { name: 'Straße', color: RED }, 's');
    expect(withTag(s, { name: 'STRASSE', color: RED }, 's2')).toBe(s);
  });

  it(`withTag: at ${MAX_TAGS} tags, changes nothing`, () => {
    let o = EMPTY_ORGANIZATION;
    for (let i = 0; i < MAX_TAGS; i++) o = withTag(o, { name: `T${i}`, color: RED }, `t${i}`);
    expect(o.tags).toHaveLength(MAX_TAGS);
    expect(withTag(o, { name: 'One more', color: RED }, 'more')).toBe(o);
  });

  it('withTagChanged: renames and recolours; refuses a taken name, a bad name or colour; unknown id or no change: the same object', () => {
    let o = withTag(EMPTY_ORGANIZATION, { name: 'Thesis', color: RED }, 't1');
    o = withTag(o, { name: 'Teaching', color: RED }, 't2');
    const renamed = withTagChanged(o, 't1', { name: ' Dissertation ' });
    expect(renamed.tags[0]).toEqual({ id: 't1', name: 'Dissertation', color: RED });
    expect(withTagChanged(o, 't1', { name: 'THESIS' }).tags[0]?.name).toBe('THESIS');   // its own name in another case
    expect(withTagChanged(o, 't1', { name: 'teaching' })).toBe(o);
    expect(withTagChanged(o, 't1', { name: '' })).toBe(o);
    expect(withTagChanged(o, 't1', { color: 'red' })).toBe(o);
    expect(withTagChanged(o, 't1', { color: BLUE }).tags[0]?.color).toBe(BLUE);
    expect(withTagChanged(o, 't1', { name: 'Thesis', color: RED })).toBe(o);
    expect(withTagChanged(o, 't1', {})).toBe(o);
    expect(withTagChanged(o, 'nope', { name: 'X' })).toBe(o);
  });

  it('withoutTag: the tag leaves no trace in tagged', () => {
    const { o } = fixture();
    const gone = withoutTag(o, 't1');
    expect(gone.tags.map((t) => t.id)).toEqual(['t2']);
    expect(gone.tagged).toEqual({ 'remote:c': ['t2'], 'remote:d': ['t2'] });
    expect(JSON.stringify(gone)).not.toContain('t1');
    expect(withoutTag(o, 'nope')).toBe(o);
  });

  it('withProjectsTagged: on and off for several keys; unknown tag, unknown key or no change: tolerated', () => {
    const { o } = fixture();
    const on = withProjectsTagged(o, ['remote:b', 'local:a', 'remote:b'], 't1', true);
    expect(on.tagged['remote:b']).toEqual(['t1']);
    expect(on.tagged['local:a']).toEqual(['t1']);
    expect(withProjectsTagged(o, ['local:a'], 't1', true)).toBe(o);
    expect(withProjectsTagged(o, ['local:a'], 'nope', true)).toBe(o);
    expect(withProjectsTagged(o, [], 't1', true)).toBe(o);
    const off = withProjectsTagged(o, ['local:a', 'remote:c', 'remote:zzz'], 't1', false);
    expect(Object.hasOwn(off.tagged, 'local:a')).toBe(false);
    expect(off.tagged['remote:c']).toEqual(['t2']);
    expect(withProjectsTagged(o, ['remote:zzz'], 't1', false)).toBe(o);
  });

  it(`withProjectsTagged: a project at ${MAX_TAGS_PER_PROJECT} tags, or tagged at ${MAX_KEYS_PER_LIST} keys: nothing at all changes`, () => {
    let o = EMPTY_ORGANIZATION;
    for (let i = 0; i <= MAX_TAGS_PER_PROJECT; i++) o = withTag(o, { name: `T${i}`, color: RED }, `t${i}`);
    for (let i = 0; i < MAX_TAGS_PER_PROJECT; i++) o = withProjectsTagged(o, ['local:full'], `t${i}`, true);
    expect(o.tagged['local:full']).toHaveLength(MAX_TAGS_PER_PROJECT);
    expect(withProjectsTagged(o, ['local:other', 'local:full'], `t${MAX_TAGS_PER_PROJECT}`, true)).toBe(o);
    const many = Array.from({ length: MAX_KEYS_PER_LIST }, (_, i) => `local:${i}`);
    const filled = withProjectsTagged(withTag(EMPTY_ORGANIZATION, { name: 'A', color: RED }, 'a'), many, 'a', true);
    expect(Object.keys(filled.tagged)).toHaveLength(MAX_KEYS_PER_LIST);
    expect(withProjectsTagged(filled, ['local:one-more'], 'a', true)).toBe(filled);
  });
});

describe('archive and trash', () => {
  it('archiving takes out of the trash, and trashing out of the archive', () => {
    const { o } = fixture();
    const archived = withProjectsArchived(o, ['local:e'], true);
    expect(archived.archived).toEqual(['remote:d', 'local:e']);
    expect(archived.trashed).toEqual([]);
    const trashed = withProjectsTrashed(archived, ['remote:d'], true);
    expect(trashed.trashed).toEqual(['remote:d']);
    expect(trashed.archived).toEqual(['local:e']);
  });

  it('restoring takes out of one list only; an edit that changes nothing is the same object; tags stay', () => {
    const { o } = fixture();
    expect(withProjectsArchived(o, ['remote:d'], true)).toBe(o);
    expect(withProjectsArchived(o, ['local:zzz'], false)).toBe(o);
    expect(withProjectsTrashed(o, ['local:a'], false)).toBe(o);
    const back = withProjectsArchived(o, ['remote:d'], false);
    expect(back.archived).toEqual([]);
    expect(back.tagged).toBe(o.tagged);
    expect(withProjectsTrashed(o, ['local:e'], false).trashed).toEqual([]);
  });

  it(`at ${MAX_KEYS_PER_LIST} keys in a list, adding more changes nothing`, () => {
    const many = Array.from({ length: MAX_KEYS_PER_LIST }, (_, i) => `local:${i}`);
    const full = withProjectsTrashed(EMPTY_ORGANIZATION, many, true);
    expect(full.trashed).toHaveLength(MAX_KEYS_PER_LIST);
    expect(withProjectsTrashed(full, ['local:x'], true)).toBe(full);
    expect(withProjectsTrashed(EMPTY_ORGANIZATION, [...many, 'local:x'], true)).toBe(EMPTY_ORGANIZATION);
  });

  it('never throws on odd input, and keeps the original untouched', () => {
    const { o } = fixture();
    const snapshot = JSON.stringify(o);
    const odd = ['', 42, null, 'x'.repeat(5000)] as unknown as string[];
    expect(withProjectsArchived(o, odd, true)).toBe(o);
    expect(withProjectsTrashed(o, odd, false)).toBe(o);
    expect(withProjectsTagged(o, odd, 't1', true)).toBe(o);
    expect(withProjectForgotten(o, 'nope')).toBe(o);
    expect(withKeyMoved(o, 'nope', 'remote:x')).toBe(o);
    expect(JSON.stringify(o)).toBe(snapshot);
  });
});

describe('forget and move', () => {
  it('withProjectForgotten: the key leaves tagged, archived and trashed', () => {
    const { o } = fixture();
    const c = withProjectForgotten(o, 'remote:c');
    expect(Object.hasOwn(c.tagged, 'remote:c')).toBe(false);
    const d = withProjectForgotten(o, 'remote:d');
    expect(d.archived).toEqual([]);
    expect(Object.hasOwn(d.tagged, 'remote:d')).toBe(false);
    expect(withProjectForgotten(o, 'local:e').trashed).toEqual([]);
    expect(d.tags).toBe(o.tags);
  });

  it('withKeyMoved: tags and flags follow the project to its Drive key, joining what is there', () => {
    let o = withTag(EMPTY_ORGANIZATION, { name: 'A', color: RED }, 'a');
    o = withTag(o, { name: 'B', color: RED }, 'b');
    o = withProjectsTagged(o, ['local:x'], 'a', true);
    o = withProjectsTagged(o, ['local:x', 'remote:X'], 'b', true);
    o = withProjectsArchived(o, ['local:x'], true);
    const moved = withKeyMoved(o, 'local:x', 'remote:X');
    expect(moved.tagged).toEqual({ 'remote:X': ['b', 'a'] });
    expect(moved.archived).toEqual(['remote:X']);
    expect(withKeyMoved(o, 'local:x', 'local:x')).toBe(o);
    // Trashed on the device, archived under the Drive key: the device's flag wins, once.
    const both = withKeyMoved(withProjectsArchived(withProjectsTrashed(o, ['local:x'], true), ['remote:X'], true), 'local:x', 'remote:X');
    expect(both.trashed).toEqual(['remote:X']);
    expect(both.archived).toEqual([]);
  });
});

describe('withKeyCopied', () => {
  it("joins the tags and copies the place in the archive; the first key keeps everything, and the trash does not follow", () => {
    let o = withTag(EMPTY_ORGANIZATION, { name: 'A', color: RED }, 'a');
    o = withTag(o, { name: 'B', color: RED }, 'b');
    o = withProjectsTagged(o, ['remote:X'], 'a', true);
    o = withProjectsTagged(o, ['remote:X', 'local:x'], 'b', true);
    const archived = withKeyCopied(withProjectsArchived(o, ['remote:X'], true), 'remote:X', 'local:x');
    expect(archived.tagged).toEqual({ 'remote:X': ['a', 'b'], 'local:x': ['b', 'a'] });
    expect(archived.archived).toEqual(['remote:X', 'local:x']);
    const trashed = withKeyCopied(withProjectsTrashed(o, ['remote:X'], true), 'remote:X', 'local:x');
    expect([trashed.trashed, trashed.archived]).toEqual([['remote:X'], []]);
    // A key that is in the trash stays there.
    const there = withKeyCopied(withProjectsTrashed(withProjectsArchived(o, ['remote:X'], true), ['local:x'], true), 'remote:X', 'local:x');
    expect([there.trashed, there.archived]).toEqual([['local:x'], ['remote:X']]);
  });

  it('changes nothing with nothing to copy, the same key, an odd key, or a list that would pass its limit', () => {
    const o = withProjectsTagged(withTag(EMPTY_ORGANIZATION, { name: 'A', color: RED }, 'a'), ['remote:X'], 'a', true);
    expect(withKeyCopied(o, 'remote:none', 'local:x')).toBe(o);
    expect(withKeyCopied(o, 'remote:X', 'remote:X')).toBe(o);
    expect(withKeyCopied(o, 'remote:X', '')).toBe(o);
    const twice = withKeyCopied(o, 'remote:X', 'local:x');
    expect(withKeyCopied(twice, 'remote:X', 'local:x')).toBe(twice);
    const full: Organization = { ...o, tagged: Object.fromEntries(Array.from({ length: MAX_KEYS_PER_LIST }, (_, i) => [i === 0 ? 'remote:X' : `remote:${i}`, ['a']])) };
    expect(withKeyCopied(full, 'remote:X', 'local:x')).toBe(full);
  });
});

describe('parseOrganization', () => {
  it('reads back what the edits make, and anything that is not one as empty', () => {
    const { o } = fixture();
    expect(parseOrganization(JSON.parse(JSON.stringify(o)))).toEqual(o);
    for (const junk of [null, 42, 'x', [], { tags: 'no' }, undefined]) expect(parseOrganization(junk)).toEqual(EMPTY_ORGANIZATION);
  });

  it('drops what is not right and applies the limits', () => {
    const parsed = parseOrganization({
      tags: [
        { id: 't1', name: 'Thesis', color: RED },
        { id: 't1', name: 'Again', color: RED },
        { id: 't2', name: 'thesis', color: RED },
        { id: 't3', name: '', color: RED },
        { id: 't4', name: 'Odd colour', color: 'chartreuse' },
        'nonsense',
      ],
      tagged: { 'local:a': ['t1', 't1', 'ghost', 7], 'local:b': ['ghost'], 'local:c': 'no', __proto__: ['t1'] },
      archived: ['local:a', 'local:a', 3, 'local:b'],
      trashed: ['local:b'],
    });
    expect(parsed.tags).toEqual([{ id: 't1', name: 'Thesis', color: RED }, { id: 't4', name: 'Odd colour', color: TAG_COLORS[0] }]);
    expect(parsed.tagged).toEqual({ 'local:a': ['t1'] });
    expect(parsed.archived).toEqual(['local:a']);
    expect(parsed.trashed).toEqual(['local:b']);
    const many = parseOrganization({ tags: Array.from({ length: MAX_TAGS + 5 }, (_, i) => ({ id: `t${i}`, name: `T${i}`, color: RED })), trashed: Array.from({ length: MAX_KEYS_PER_LIST + 5 }, (_, i) => `local:${i}`) });
    expect(many.tags).toHaveLength(MAX_TAGS);
    expect(many.trashed).toHaveLength(MAX_KEYS_PER_LIST);
  });

  it('sameOrganization tells equal content', () => {
    const { o } = fixture();
    expect(sameOrganization(o, parseOrganization(JSON.parse(JSON.stringify(o))))).toBe(true);
    expect(sameOrganization(o, withProjectsArchived(o, ['local:a'], true))).toBe(false);
    expect(sameOrganization(o, withTagChanged(o, 't1', { color: BLUE }))).toBe(false);
  });
});

describe('500 projects and 20 tags (Review Focus 4)', () => {
  it('visibleProjects and counts stay well under a frame', () => {
    const owners = [null, ME, BOB, CLARA];
    const projects = Array.from({ length: 500 }, (_, i) => project(i % 2 ? `remote:${i}` : `local:${i}`, `Projekt Nummer ${i} Übersicht Ärger`, 1_000 + ((i * 7919) % 500), i % 2 ? (owners[i % 4] ?? null) : null));
    let o = EMPTY_ORGANIZATION;
    for (let t = 0; t < 20; t++) o = withTag(o, { name: `Tag ${t}`, color: RED }, `t${t}`);
    for (let t = 0; t < 20; t++) o = withProjectsTagged(o, projects.filter((_, i) => i % 20 === t || i % 7 === t).map((p) => p.key), `t${t}`, true);
    o = withProjectsArchived(o, projects.filter((_, i) => i % 10 === 0).map((p) => p.key), true);
    o = withProjectsTrashed(o, projects.filter((_, i) => i % 15 === 0).map((p) => p.key), true);
    const time = (f: () => unknown) => {
      f();
      const runs = 20;
      const start = performance.now();
      for (let i = 0; i < runs; i++) f();
      return (performance.now() - start) / runs;
    };
    const results: Record<string, number> = {
      'visible all by name': time(() => visibleProjects(projects, o, view({ list: 'all' }))),
      'visible all by owner': time(() => visibleProjects(projects, o, view({ list: 'all' }, '', { by: 'owner', descending: false }))),
      'visible all by updated, query "ubersicht"': time(() => visibleProjects(projects, o, view({ list: 'all' }, 'ubersicht', { by: 'updated', descending: true }))),
      'visible tag t3': time(() => visibleProjects(projects, o, view({ tag: 't3' }))),
      counts: time(() => counts(projects, o)),
    };
    console.log('500 projects, 20 tags, ms per call:', JSON.stringify(results));
    for (const ms of Object.values(results)) expect(ms).toBeLessThan(50);
  });
});

describe('left projects (someone else\'s project this person left)', () => {
  it('withProjectLeft: the key goes into left and out of tags, archived and trashed; only remote: keys; once', () => {
    const { o } = fixture();
    const left = withProjectLeft(o, 'remote:c');
    expect(left.left).toEqual(['remote:c']);
    expect(Object.hasOwn(left.tagged, 'remote:c')).toBe(false);
    const archivedLeft = withProjectLeft(o, 'remote:d');
    expect(archivedLeft.archived).toEqual([]);
    expect(archivedLeft.left).toEqual(['remote:d']);
    expect(withProjectLeft(left, 'remote:c')).toBe(left);
    expect(withProjectLeft(o, 'local:a')).toBe(o);
    expect(withProjectLeft(o, 'remote:')).toBe(o);
  });

  it('a left project is in no list and under no tag, even when a new Drive listing still holds it', () => {
    const { projects, o } = fixture();
    const left = withProjectLeft(o, 'remote:c');
    for (const filter of [{ list: 'all' }, { list: 'owned' }, { list: 'shared' }, { list: 'archived' }, { list: 'trashed' }, { tag: 't1' }, { tag: 't2' }, { tag: null }] as ListFilter[]) {
      expect(keysOf(visibleProjects(projects, left, view(filter))), JSON.stringify(filter)).not.toContain('remote:c');
    }
    const c = counts(projects, left);
    expect(c.shared).toBe(0);
    expect(c.all).toBe(2);
    expect(c.byTag['t2']).toBe(0);
  });

  it('withProjectRejoined: opened again on purpose, it is listed again; not left: unchanged', () => {
    const { projects, o } = fixture();
    const back = withProjectRejoined(withProjectLeft(o, 'remote:c'), 'remote:c');
    expect(back.left).toEqual([]);
    expect(keysOf(visibleProjects(projects, back, view({ list: 'shared' })))).toEqual(['remote:c']);
    expect(withProjectRejoined(o, 'remote:c')).toBe(o);
  });

  it('an old record without left loads with an empty list; parseOrganization keeps remote: keys only, once', () => {
    expect(parseOrganization({ tags: [], tagged: {}, archived: ['remote:x'], trashed: [] }).left).toEqual([]);
    expect(parseOrganization({ left: ['remote:x', 'remote:x', 'local:y', 'remote:', 7] }).left).toEqual(['remote:x']);
    expect(sameOrganization(EMPTY_ORGANIZATION, { ...EMPTY_ORGANIZATION, left: ['remote:x'] })).toBe(false);
  });
});
