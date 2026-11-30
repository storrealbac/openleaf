import { describe, expect, it } from 'vitest';
import {
  EMPTY_ORGANIZATION,
  MAX_TAGS,
  MAX_TAGS_PER_PROJECT,
  TAG_COLORS,
  parseOrganization,
  withProjectsArchived,
  withProjectsTagged,
  withProjectsTrashed,
  withTag,
  withTagChanged,
  withoutTag,
  withProjectLeft,
  withProjectRejoined,
  type Organization,
} from './project-list';
import {
  EMPTY_PERSONAL_DATA,
  MAX_SYNCED_WORDS,
  PERSONAL_DATA_FORMAT,
  isPersonalWord,
  mergePersonalData,
  parsePersonalData,
  personalDataDocument,
  personalDataFormat,
  samePersonalData,
  shareablePersonalData,
  type PersonalData,
} from './personal-data';

const GREY = TAG_COLORS[0] ?? '';
const RED = TAG_COLORS[1] ?? '';
const ORANGE = TAG_COLORS[2] ?? '';
const BLUE = TAG_COLORS[6] ?? '';

const pd = (organization: Organization, words: readonly string[] = []): PersonalData => ({ organization, words });

/** The base of most cases: one tag "Thesis" (t1, red) on remote:A; remote:Z archived; the word "alpha". */
function baseOrg(): Organization {
  let o = withTag(EMPTY_ORGANIZATION, { name: 'Thesis', color: RED }, 't1');
  o = withProjectsTagged(o, ['remote:A'], 't1', true);
  return withProjectsArchived(o, ['remote:Z'], true);
}
const BASE = pd(baseOrg(), ['alpha']);

/** Applies an edit to the base's organization. */
const edit = (change: (o: Organization) => Organization, words: readonly string[] = BASE.words): PersonalData => pd(change(BASE.organization), words);

describe('mergePersonalData: tags', () => {
  it('a tag added on one side is kept; added on both sides (other names) both are, Drive\'s first', () => {
    const device = edit((o) => withTag(o, { name: 'Device', color: BLUE }, 'td'));
    const drive = edit((o) => withTag(o, { name: 'Drive', color: ORANGE }, 'tr'));
    expect(mergePersonalData(BASE, device, BASE).organization.tags.map((t) => t.id)).toEqual(['t1', 'td']);
    expect(mergePersonalData(BASE, BASE, drive).organization.tags.map((t) => t.id)).toEqual(['t1', 'tr']);
    expect(mergePersonalData(BASE, device, drive).organization.tags.map((t) => t.id)).toEqual(['t1', 'tr', 'td']);
  });

  it('a rename on one side wins; renamed on both sides, Drive\'s name', () => {
    const device = edit((o) => withTagChanged(o, 't1', { name: 'PhD' }));
    const drive = edit((o) => withTagChanged(o, 't1', { name: 'Doctorate' }));
    expect(mergePersonalData(BASE, device, BASE).organization.tags).toEqual([{ id: 't1', name: 'PhD', color: RED }]);
    expect(mergePersonalData(BASE, BASE, drive).organization.tags).toEqual([{ id: 't1', name: 'Doctorate', color: RED }]);
    expect(mergePersonalData(BASE, device, drive).organization.tags).toEqual([{ id: 't1', name: 'Doctorate', color: RED }]);
  });

  it('a recolour on one side wins; on both, Drive\'s colour; a rename here and a recolour there are both kept', () => {
    const device = edit((o) => withTagChanged(o, 't1', { color: BLUE }));
    const drive = edit((o) => withTagChanged(o, 't1', { color: ORANGE }));
    expect(mergePersonalData(BASE, device, BASE).organization.tags[0]?.color).toBe(BLUE);
    expect(mergePersonalData(BASE, BASE, drive).organization.tags[0]?.color).toBe(ORANGE);
    expect(mergePersonalData(BASE, device, drive).organization.tags[0]?.color).toBe(ORANGE);
    const renamed = edit((o) => withTagChanged(o, 't1', { name: 'PhD' }));
    expect(mergePersonalData(BASE, renamed, drive).organization.tags).toEqual([{ id: 't1', name: 'PhD', color: ORANGE }]);
  });

  it('a tag deleted on one side and unchanged on the other is deleted, with its projects; deleted on both, too', () => {
    const deleted = edit((o) => withoutTag(o, 't1'));
    for (const result of [mergePersonalData(BASE, deleted, BASE), mergePersonalData(BASE, BASE, deleted), mergePersonalData(BASE, deleted, deleted)]) {
      expect(result.organization.tags).toEqual([]);
      expect(result.organization.tagged).toEqual({});
    }
  });

  it('a tag renamed here and deleted there stays, renamed, on its projects (either way round)', () => {
    const renamed = edit((o) => withTagChanged(o, 't1', { name: 'PhD' }));
    const deleted = edit((o) => withoutTag(o, 't1'));
    for (const result of [mergePersonalData(BASE, renamed, deleted), mergePersonalData(BASE, deleted, renamed)]) {
      expect(result.organization.tags).toEqual([{ id: 't1', name: 'PhD', color: RED }]);
      expect(result.organization.tagged).toEqual({ 'remote:A': ['t1'] });
    }
  });

  it('a tag recoloured here and deleted there stays, recoloured', () => {
    const recoloured = edit((o) => withTagChanged(o, 't1', { color: BLUE }));
    const deleted = edit((o) => withoutTag(o, 't1'));
    expect(mergePersonalData(BASE, deleted, recoloured).organization.tags).toEqual([{ id: 't1', name: 'Thesis', color: BLUE }]);
  });

  it('a tag put on a new project here and deleted there stays, on the old and the new project', () => {
    const tagged = edit((o) => withProjectsTagged(o, ['remote:B'], 't1', true));
    const deleted = edit((o) => withoutTag(o, 't1'));
    const result = mergePersonalData(BASE, tagged, deleted);
    expect(result.organization.tags.map((t) => t.id)).toEqual(['t1']);
    expect(result.organization.tagged).toEqual({ 'remote:A': ['t1'], 'remote:B': ['t1'] });
  });

  it('two tags made on two devices with one name (any case) become one, Drive\'s, and the projects of both carry it', () => {
    const device = edit((o) => withProjectsTagged(withTag(o, { name: 'draft', color: BLUE }, 'dev-1'), ['remote:B'], 'dev-1', true));
    const drive = edit((o) => withProjectsTagged(withTag(o, { name: 'Draft', color: ORANGE }, 'drv-1'), ['remote:C'], 'drv-1', true));
    const result = mergePersonalData(BASE, device, drive);
    expect(result.organization.tags).toEqual([
      { id: 't1', name: 'Thesis', color: RED },
      { id: 'drv-1', name: 'Draft', color: ORANGE },
    ]);
    expect(result.organization.tagged).toEqual({ 'remote:A': ['t1'], 'remote:C': ['drv-1'], 'remote:B': ['drv-1'] });
  });

  it('a project carrying both tags that become one carries it once', () => {
    const device = edit((o) => withProjectsTagged(withTag(o, { name: 'Draft', color: BLUE }, 'dev-1'), ['remote:A'], 'dev-1', true));
    const drive = edit((o) => withProjectsTagged(withTag(o, { name: 'DRAFT', color: ORANGE }, 'drv-1'), ['remote:A'], 'drv-1', true));
    expect(mergePersonalData(BASE, device, drive).organization.tagged).toEqual({ 'remote:A': ['t1', 'drv-1'] });
  });

  it('at MAX_TAGS, Drive\'s tags are kept and the device\'s newest are left out', () => {
    let full = EMPTY_ORGANIZATION;
    for (let i = 0; i < MAX_TAGS; i++) full = withTag(full, { name: `Tag ${i}`, color: GREY }, `r${i}`);
    const drive = pd(full);
    const device = pd(withTag(EMPTY_ORGANIZATION, { name: 'One more', color: GREY }, 'extra'));
    const result = mergePersonalData(EMPTY_PERSONAL_DATA, device, drive);
    expect(result.organization.tags).toHaveLength(MAX_TAGS);
    expect(result.organization.tags.some((t) => t.id === 'extra')).toBe(false);
  });
});

describe('mergePersonalData: projects', () => {
  it('a project tagged on one side is tagged; on both, once', () => {
    const tagged = edit((o) => withProjectsTagged(o, ['remote:B'], 't1', true));
    expect(mergePersonalData(BASE, tagged, BASE).organization.tagged['remote:B']).toEqual(['t1']);
    expect(mergePersonalData(BASE, BASE, tagged).organization.tagged['remote:B']).toEqual(['t1']);
    expect(mergePersonalData(BASE, tagged, tagged).organization.tagged['remote:B']).toEqual(['t1']);
  });

  it('a project untagged on one side (the other unchanged) is untagged; on both, too', () => {
    const untagged = edit((o) => withProjectsTagged(o, ['remote:A'], 't1', false));
    for (const result of [mergePersonalData(BASE, untagged, BASE), mergePersonalData(BASE, BASE, untagged), mergePersonalData(BASE, untagged, untagged)]) {
      expect(result.organization.tagged).toEqual({});
    }
  });

  it('untagged here and given another tag there: only the other tag', () => {
    const untagged = edit((o) => withProjectsTagged(o, ['remote:A'], 't1', false));
    const other = edit((o) => withProjectsTagged(withTag(o, { name: 'Other', color: BLUE }, 't2'), ['remote:A'], 't2', true));
    expect(mergePersonalData(BASE, untagged, other).organization.tagged).toEqual({ 'remote:A': ['t2'] });
  });

  it('archived on one side is archived; on both, once; unarchived on one side (the other unchanged) is not', () => {
    const archived = edit((o) => withProjectsArchived(o, ['remote:B'], true));
    expect(mergePersonalData(BASE, archived, BASE).organization.archived).toEqual(['remote:Z', 'remote:B']);
    expect(mergePersonalData(BASE, BASE, archived).organization.archived).toEqual(['remote:Z', 'remote:B']);
    expect(mergePersonalData(BASE, archived, archived).organization.archived).toEqual(['remote:Z', 'remote:B']);
    const unarchived = edit((o) => withProjectsArchived(o, ['remote:Z'], false));
    expect(mergePersonalData(BASE, unarchived, BASE).organization.archived).toEqual([]);
    expect(mergePersonalData(BASE, BASE, unarchived).organization.archived).toEqual([]);
  });

  it('trashed on one side is trashed (and leaves the archive); restored on one side (the other unchanged) is restored', () => {
    const trashed = edit((o) => withProjectsTrashed(o, ['remote:Z', 'remote:B'], true));
    const t1 = mergePersonalData(BASE, trashed, BASE).organization;
    expect([t1.archived, t1.trashed]).toEqual([[], ['remote:Z', 'remote:B']]);
    const t2 = mergePersonalData(BASE, BASE, trashed).organization;
    expect([t2.archived, t2.trashed]).toEqual([[], ['remote:Z', 'remote:B']]);
    const base2 = pd(trashed.organization);
    const restored = pd(withProjectsTrashed(trashed.organization, ['remote:B'], false));
    expect(mergePersonalData(base2, restored, base2).organization.trashed).toEqual(['remote:Z']);
    expect(mergePersonalData(base2, base2, restored).organization.trashed).toEqual(['remote:Z']);
  });

  it('trashed here and archived there (both changed): Drive\'s', () => {
    const trashed = edit((o) => withProjectsTrashed(o, ['remote:B'], true));
    const archived = edit((o) => withProjectsArchived(o, ['remote:B'], true));
    const result = mergePersonalData(BASE, trashed, archived).organization;
    expect(result.archived).toContain('remote:B');
    expect(result.trashed).not.toContain('remote:B');
  });

  it('at MAX_TAGS_PER_PROJECT, the tags Drive has are kept first', () => {
    let o = EMPTY_ORGANIZATION;
    for (let i = 0; i <= MAX_TAGS_PER_PROJECT; i++) o = withTag(o, { name: `T${i}`, color: GREY }, `t${i}`);
    let drive = o;
    for (let i = 0; i < MAX_TAGS_PER_PROJECT; i++) drive = withProjectsTagged(drive, ['remote:A'], `t${i}`, true);
    const device = withProjectsTagged(o, ['remote:A'], `t${MAX_TAGS_PER_PROJECT}`, true);
    const result = mergePersonalData(pd(o), pd(device), pd(drive));
    expect(result.organization.tagged['remote:A']).toHaveLength(MAX_TAGS_PER_PROJECT);
    expect(result.organization.tagged['remote:A']).not.toContain(`t${MAX_TAGS_PER_PROJECT}`);
  });
});

describe('mergePersonalData: left projects', () => {
  it('left on one side is left after the merge (and out of tags and archive); on both, once', () => {
    const left = edit((o) => withProjectLeft(o, 'remote:A'));
    for (const result of [mergePersonalData(BASE, left, BASE), mergePersonalData(BASE, BASE, left), mergePersonalData(BASE, left, left)]) {
      expect(result.organization.left).toEqual(['remote:A']);
      expect(result.organization.tagged).toEqual({});
    }
    const leftArchived = edit((o) => withProjectLeft(o, 'remote:Z'));
    expect(mergePersonalData(BASE, leftArchived, BASE).organization.archived).toEqual([]);
  });

  it('left here while tagged there: left wins, the tag stays but not on that project', () => {
    const left = edit((o) => withProjectLeft(o, 'remote:B'));
    const tagged = edit((o) => withProjectsTagged(o, ['remote:B'], 't1', true));
    const result = mergePersonalData(BASE, left, tagged).organization;
    expect(result.left).toEqual(['remote:B']);
    expect(result.tagged).toEqual({ 'remote:A': ['t1'] });
  });

  it('rejoined on one side wins over unchanged on the other; rejoined on both, too', () => {
    const base = edit((o) => withProjectLeft(o, 'remote:Q'));
    const rejoined = pd(withProjectRejoined(base.organization, 'remote:Q'), base.words);
    expect(mergePersonalData(base, rejoined, base).organization.left).toEqual([]);
    expect(mergePersonalData(base, base, rejoined).organization.left).toEqual([]);
    expect(mergePersonalData(base, rejoined, rejoined).organization.left).toEqual([]);
    expect(mergePersonalData(base, base, base).organization.left).toEqual(['remote:Q']);
  });

  it('an old base or document without left reads as none left', () => {
    const old = { organization: { tags: [], tagged: {}, archived: [], trashed: [] }, words: [] };
    expect(parsePersonalData(old).organization.left).toEqual([]);
    const left = edit((o) => withProjectLeft(o, 'remote:B'));
    expect(mergePersonalData(old as unknown as PersonalData, left, old as unknown as PersonalData).organization.left).toEqual(['remote:B']);
  });
});

describe('mergePersonalData: words', () => {
  it('a word added on one side is kept; on both, once; sorted by code unit', () => {
    expect(mergePersonalData(BASE, pd(BASE.organization, ['alpha', 'zeta']), BASE).words).toEqual(['alpha', 'zeta']);
    expect(mergePersonalData(BASE, BASE, pd(BASE.organization, ['Beta', 'alpha'])).words).toEqual(['Beta', 'alpha']);
    expect(mergePersonalData(BASE, pd(BASE.organization, ['alpha', 'b']), pd(BASE.organization, ['alpha', 'b', 'a']))).toEqual(pd(BASE.organization, ['a', 'alpha', 'b']));
  });

  it('a word removed on one side (the other unchanged) is removed; on both, too', () => {
    const none = pd(BASE.organization, []);
    expect(mergePersonalData(BASE, none, BASE).words).toEqual([]);
    expect(mergePersonalData(BASE, BASE, none).words).toEqual([]);
    expect(mergePersonalData(BASE, none, none).words).toEqual([]);
  });

  it('removed here while another word was added there: the removal and the addition both hold', () => {
    expect(mergePersonalData(BASE, pd(BASE.organization, []), pd(BASE.organization, ['alpha', 'new'])).words).toEqual(['new']);
  });

  it('at MAX_SYNCED_WORDS, Drive\'s words are kept and the device\'s additions left out', () => {
    const many = Array.from({ length: MAX_SYNCED_WORDS }, (_, i) => `w${String(i).padStart(5, '0')}`);
    const result = mergePersonalData(EMPTY_PERSONAL_DATA, pd(EMPTY_ORGANIZATION, ['a-device-word']), pd(EMPTY_ORGANIZATION, many));
    expect(result.words).toHaveLength(MAX_SYNCED_WORDS);
    expect(result.words).not.toContain('a-device-word');
  });
});

describe('mergePersonalData: whole values', () => {
  it('merge(b, x, x) is x and merge(x, x, y) is y (for data as a store reads it)', () => {
    const x = edit((o) => withProjectsTrashed(withTag(o, { name: 'X', color: BLUE }, 'tx'), ['remote:Q'], true), ['alpha', 'x']);
    const y = edit((o) => withProjectsTagged(withTagChanged(o, 't1', { name: 'Y' }), ['remote:C'], 't1', true), ['y']);
    expect(mergePersonalData(BASE, x, x)).toEqual(x);
    expect(mergePersonalData(x, x, y)).toEqual(y);
  });

  it('an empty base is a union: nothing on either side is lost', () => {
    const a = pd(withProjectsTagged(withTag(EMPTY_ORGANIZATION, { name: 'A', color: RED }, 'a'), ['remote:1'], 'a', true), ['one']);
    const b = pd(withProjectsArchived(withTag(EMPTY_ORGANIZATION, { name: 'B', color: RED }, 'b'), ['remote:2'], true), ['two']);
    const result = mergePersonalData(EMPTY_PERSONAL_DATA, a, b);
    expect(result.organization.tags.map((t) => t.id)).toEqual(['b', 'a']);
    expect(result.organization.tagged).toEqual({ 'remote:1': ['a'] });
    expect(result.organization.archived).toEqual(['remote:2']);
    expect(result.words).toEqual(['one', 'two']);
  });

  it('a device\'s local: keys stay in the result (added on that device), and shareablePersonalData leaves them out', () => {
    const device = edit((o) => withProjectsArchived(withProjectsTagged(o, ['local:p1'], 't1', true), ['local:p2'], true));
    const result = mergePersonalData(BASE, device, BASE);
    expect(result.organization.tagged).toEqual({ 'remote:A': ['t1'], 'local:p1': ['t1'] });
    expect(result.organization.archived).toEqual(['remote:Z', 'local:p2']);
    const shared = shareablePersonalData(result);
    expect(shared.organization.tagged).toEqual({ 'remote:A': ['t1'] });
    expect(shared.organization.archived).toEqual(['remote:Z']);
    expect(shared.organization.tags).toEqual(result.organization.tags);
    expect(shared.words).toEqual(result.words);
    // Nothing to leave out: the same object.
    expect(shareablePersonalData(BASE)).toBe(BASE);
  });

  it('never throws on data it does not know, and the result keeps the limits', () => {
    const junk = [null, 7, 'x', [], { organization: 'no', words: 'no' }, { organization: { tags: [{ id: 5 }], tagged: { a: 'b' } }, words: [1, 'ok', 'two words'] }] as unknown as PersonalData[];
    for (const a of junk) {
      for (const b of junk) {
        expect(() => mergePersonalData(a, b, BASE)).not.toThrow();
        const result = mergePersonalData(BASE, a, b);
        expect(parsePersonalData(result)).toEqual(result);
      }
    }
  });
});

describe('parsePersonalData and the document', () => {
  it('anything that is not an object is empty; unknown fields are dropped; parseOrganization reads the organization', () => {
    for (const junk of [null, undefined, 3, 'text', [1, 2], true]) expect(parsePersonalData(junk)).toEqual(EMPTY_PERSONAL_DATA);
    const parsed = parsePersonalData({ format: 1, email: 'ada@example.test', names: { 'remote:A': 'Secret thesis' }, organization: { tags: [{ id: 't1', name: 'Kept', color: RED }, { id: 't1', name: 'Again', color: RED }], tagged: { 'remote:A': ['t1', 'nope'] }, archived: [], trashed: [] }, words: [] });
    expect(parsed).toEqual({ organization: { tags: [{ id: 't1', name: 'Kept', color: RED }], tagged: { 'remote:A': ['t1'] }, archived: [], trashed: [], left: [] }, words: [] });
    expect(Object.keys(parsed).sort()).toEqual(['organization', 'words']);
  });

  it('words: real words only, each once, sorted, at most MAX_SYNCED_WORDS', () => {
    const tooLong = 'x'.repeat(101);
    expect(parsePersonalData({ words: ['b', 'a', 'b', '', 'two words', tooLong, 5, null, 'tab\there'] }).words).toEqual(['a', 'b']);
    const many = Array.from({ length: MAX_SYNCED_WORDS + 5 }, (_, i) => `w${i}`);
    expect(parsePersonalData({ words: many }).words).toHaveLength(MAX_SYNCED_WORDS);
    expect(isPersonalWord('Kubernetes')).toBe(true);
    expect(isPersonalWord('a b')).toBe(false);
    expect(isPersonalWord(String.fromCharCode(0x202e) + 'abc')).toBe(false);
  });

  it('personalDataFormat: a positive integer, else 0', () => {
    expect(personalDataFormat({ format: PERSONAL_DATA_FORMAT })).toBe(PERSONAL_DATA_FORMAT);
    expect(personalDataFormat({ format: 7 })).toBe(7);
    for (const junk of [null, [], {}, { format: '2' }, { format: 1.5 }, { format: -1 }]) expect(personalDataFormat(junk)).toBe(0);
  });

  it('personalDataDocument writes the format, the organization and the words, and reads back the same', () => {
    const doc = personalDataDocument(BASE);
    expect(doc.format).toBe(PERSONAL_DATA_FORMAT);
    expect(Object.keys(doc).sort()).toEqual(['format', 'organization', 'words']);
    const back = parsePersonalData(JSON.parse(JSON.stringify(doc)));
    expect(samePersonalData(back, BASE)).toBe(true);
  });

  it('samePersonalData compares content', () => {
    expect(samePersonalData(BASE, pd(parseOrganization(JSON.parse(JSON.stringify(BASE.organization))), ['alpha']))).toBe(true);
    expect(samePersonalData(BASE, pd(BASE.organization, ['alpha', 'b']))).toBe(false);
    expect(samePersonalData(BASE, edit((o) => withTagChanged(o, 't1', { name: 'Other' })))).toBe(false);
  });
});

// --- the randomized test ---

/** xorshift32 in [0, 1), so a failure reproduces from its seed. */
function random(seed: number): () => number {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    return x / 0x1_0000_0000;
  };
}

const KEYS = ['remote:A', 'remote:B', 'remote:C', 'remote:D', 'remote:E', 'remote:F'];
const NAMES = ['Thesis', 'thesis', 'Teaching', 'Draft', 'Review', 'Old'];
const WORDS = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'Eta'];

interface Device { name: string; data: PersonalData; base: PersonalData }

const caseKey = (name: string): string => name.normalize('NFC').toUpperCase().toLowerCase();
const flagOf = (o: Organization, key: string): string => (o.trashed.includes(key) ? 'trashed' : o.archived.includes(key) ? 'archived' : 'none');

function randomEdit(d: Device, rand: () => number, counter: { n: number }): void {
  const any = <T,>(list: readonly T[]): T => list[Math.floor(rand() * list.length)] as T;
  const o = d.data.organization;
  const tagId = o.tags.length > 0 ? any(o.tags).id : null;
  const words = new Set(d.data.words);
  switch (Math.floor(rand() * 11)) {
    case 10:
      d.data = pd(rand() < 0.6 ? withProjectLeft(o, any(KEYS)) : withProjectRejoined(o, any(KEYS)), d.data.words);
      break;
    case 0:
      d.data = pd(withTag(o, { name: any(NAMES), color: any(TAG_COLORS) }, `${d.name}-${++counter.n}`), d.data.words);
      break;
    case 1:
      if (tagId) d.data = pd(withTagChanged(o, tagId, { name: any(NAMES) }), d.data.words);
      break;
    case 2:
      if (tagId) d.data = pd(withTagChanged(o, tagId, { color: any(TAG_COLORS) }), d.data.words);
      break;
    case 3:
      if (tagId && rand() < 0.5) d.data = pd(withoutTag(o, tagId), d.data.words);
      break;
    case 4:
      if (tagId) d.data = pd(withProjectsTagged(o, [any(KEYS)], tagId, rand() < 0.7), d.data.words);
      break;
    case 5:
      d.data = pd(withProjectsArchived(o, [any(KEYS)], rand() < 0.6), d.data.words);
      break;
    case 6:
      d.data = pd(withProjectsTrashed(o, [any(KEYS)], rand() < 0.6), d.data.words);
      break;
    case 7:
    case 8:
      words.add(any(WORDS));
      d.data = pd(o, [...words].sort());
      break;
    default:
      words.delete(any(WORDS));
      d.data = pd(o, [...words].sort());
  }
}

/** One sync of a device against Drive's document, checking that nothing the device added since its base is lost. */
function sync(d: Device, drive: { data: PersonalData }): void {
  const base = d.base;
  const dev = d.data;
  const merged = mergePersonalData(base, dev, drive.data);
  const msg = `${d.name}: base ${JSON.stringify(base)} device ${JSON.stringify(dev)} drive ${JSON.stringify(drive.data)} merged ${JSON.stringify(merged)}`;
  // Words added on the device since the base.
  for (const w of dev.words) if (!base.words.includes(w)) expect(merged.words, msg).toContain(w);
  // Tags created on the device since the base: by id, or by name when they became one with another.
  const names = new Map(merged.organization.tags.map((t) => [caseKey(t.name), t.id]));
  const idOf = (id: string): string | undefined => {
    if (merged.organization.tags.some((t) => t.id === id)) return id;
    const tag = dev.organization.tags.find((t) => t.id === id);
    return tag ? names.get(caseKey(tag.name)) : undefined;
  };
  for (const t of dev.organization.tags) {
    if (!base.organization.tags.some((b) => b.id === t.id)) expect(idOf(t.id), msg).toBeDefined();
  }
  // Projects left on the device since the base.
  const left = new Set(merged.organization.left);
  for (const key of dev.organization.left) if (!base.organization.left.includes(key)) expect(left.has(key), msg).toBe(true);
  // Projects tagged on the device since the base (unless left: a left project leaves its tags).
  for (const [key, ids] of Object.entries(dev.organization.tagged)) {
    if (left.has(key)) continue;
    for (const id of ids) {
      if ((base.organization.tagged[key] ?? []).includes(id)) continue;
      const to = idOf(id);
      expect(to, msg).toBeDefined();
      expect(merged.organization.tagged[key] ?? [], msg).toContain(to);
    }
  }
  // Archive and trash changed on the device, where Drive left them as in the base.
  for (const key of KEYS) {
    if (left.has(key)) continue;
    const was = flagOf(base.organization, key);
    const mine = flagOf(dev.organization, key);
    if (mine !== was && flagOf(drive.data.organization, key) === was) expect(flagOf(merged.organization, key), msg).toBe(mine);
  }
  expect(parsePersonalData(merged), msg).toEqual(merged);
  drive.data = merged;
  d.data = merged;
  d.base = merged;
}

describe('mergePersonalData: two devices, random changes offline, random syncs', () => {
  it('nothing either added is lost, and both end equal', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const rand = random(seed);
      const counter = { n: 0 };
      const start = pd(withProjectsTagged(withTag(EMPTY_ORGANIZATION, { name: 'Start', color: RED }, 's'), ['remote:A'], 's', true), ['alpha']);
      const drive = { data: start };
      const a: Device = { name: 'a', data: start, base: start };
      const b: Device = { name: 'b', data: start, base: start };
      const rounds = 1 + Math.floor(rand() * 4);
      for (let round = 0; round < rounds; round++) {
        for (let k = Math.floor(rand() * 8); k > 0; k--) randomEdit(a, rand, counter);
        for (let k = Math.floor(rand() * 8); k > 0; k--) randomEdit(b, rand, counter);
        // Syncs in a random order, some devices more than once, some not at all this round.
        for (let k = Math.floor(rand() * 4); k > 0; k--) sync(rand() < 0.5 ? a : b, drive);
      }
      // Then each syncs: a, b, a. Both must end equal to Drive's document.
      sync(a, drive);
      sync(b, drive);
      sync(a, drive);
      expect(samePersonalData(a.data, b.data), `seed ${seed}`).toBe(true);
      expect(samePersonalData(a.data, drive.data), `seed ${seed}`).toBe(true);
    }
  });
});
