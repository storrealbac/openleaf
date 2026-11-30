// One person's own data that follows them between computers (M4g, Task 6):
// their arrangement of the project list (Organization: tags, archived,
// trashed) and the spell check's personal words. Kept on each device and, when
// the person turns it on, in one small document in the app's own hidden folder
// in their Google Drive. This module is the pure part: reading that document,
// what of the device's data may go into it, and the three-way merge.
//
// The document holds tag names and colours, project keys (`remote:<Drive file
// id>`) and words: nothing else (no project name, no email). A `local:` key
// names a project on one device only, so it never goes into the document
// (shareablePersonalData); it stays on its device through the merge, where it
// counts as something that device added.
//
// Every function here is pure and total: it never throws, whatever it is given.
import {
  EMPTY_ORGANIZATION,
  MAX_KEYS_PER_LIST,
  MAX_TAGS,
  MAX_TAGS_PER_PROJECT,
  parseOrganization,
  sameOrganization,
  type Organization,
  type Tag,
} from './project-list';

export interface PersonalData { organization: Organization; words: readonly string[] }
export const EMPTY_PERSONAL_DATA: PersonalData = Object.freeze({ organization: EMPTY_ORGANIZATION, words: Object.freeze([]) as readonly string[] });

/** The document's format. A document with a higher number was written by a newer app: it is read for nothing and never overwritten. */
export const PERSONAL_DATA_FORMAT = 1;
/** The same limits as the device's personal words (@core/application ports/personal-words; a test there checks they agree). */
export const MAX_SYNCED_WORDS = 10_000;
export const MAX_SYNCED_WORD_LENGTH = 100;
/** The key prefix of a project in Drive: the only keys that go into the document. */
export const SHARED_KEY_PREFIX = 'remote:';

// eslint-disable-next-line no-control-regex
const UNFIT_WORD = /[\s\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;

/** A personal word as the device's port accepts it: 1 to MAX_SYNCED_WORD_LENGTH UTF-16 units, no white space, control or bidi character. */
export function isPersonalWord(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_SYNCED_WORD_LENGTH && !UNFIT_WORD.test(value);
}

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Words as kept: each once, only real words, sorted by code unit, at most MAX_SYNCED_WORDS (the first in that order). */
function cleanWords(list: readonly unknown[]): string[] {
  return [...new Set(list.filter(isPersonalWord))].sort(byCodeUnit).slice(0, MAX_SYNCED_WORDS);
}

/**
 * The format number a document says it has: a positive integer, else 0 (not
 * one of ours, or unreadable). Callers compare it with PERSONAL_DATA_FORMAT.
 */
export function personalDataFormat(json: unknown): number {
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return 0;
  const f = (json as Record<string, unknown>).format;
  return typeof f === 'number' && Number.isSafeInteger(f) && f > 0 ? f : 0;
}

/**
 * A document (or a stored base) read without trust: anything that is not an
 * object is EMPTY_PERSONAL_DATA; `organization` goes through
 * parseOrganization (its limits, its rules for duplicates); `words` keeps real
 * words only (isPersonalWord), each once, sorted, at most MAX_SYNCED_WORDS.
 * Every other field is dropped. The format number is not checked here
 * (personalDataFormat).
 */
export function parsePersonalData(json: unknown): PersonalData {
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return EMPTY_PERSONAL_DATA;
  const v = json as Record<string, unknown>;
  return { organization: parseOrganization(v.organization), words: Array.isArray(v.words) ? cleanWords(v.words as unknown[]) : [] };
}

/** The document for `data`: plain JSON-ready data, with the format number. Call it on shareable data. */
export function personalDataDocument(data: PersonalData): { format: number; organization: Organization; words: readonly string[] } {
  const o = data.organization;
  return { format: PERSONAL_DATA_FORMAT, organization: { tags: o.tags.map((t) => ({ ...t })), tagged: Object.fromEntries(Object.entries(o.tagged).map(([k, ids]) => [k, [...ids]])), archived: [...o.archived], trashed: [...o.trashed], left: [...o.left] }, words: [...data.words] };
}

const isShared = (key: string): boolean => key.startsWith(SHARED_KEY_PREFIX) && key.length > SHARED_KEY_PREFIX.length;

/** What of the data may go into the document: only `remote:` keys (a `local:` key, or anything else, stays on its device). Tags and words are all kept. */
export function shareablePersonalData(data: PersonalData): PersonalData {
  const o = data.organization;
  const tagged = Object.entries(o.tagged).filter(([k]) => isShared(k));
  if (tagged.length === Object.keys(o.tagged).length && o.archived.every(isShared) && o.trashed.every(isShared) && o.left.every(isShared)) return data;
  return { organization: { tags: o.tags, tagged: Object.fromEntries(tagged), archived: o.archived.filter(isShared), trashed: o.trashed.filter(isShared), left: o.left.filter(isShared) }, words: data.words };
}

/** True when two values say the same thing. */
export function samePersonalData(a: PersonalData, b: PersonalData): boolean {
  return a === b || (sameOrganization(a.organization, b.organization) && a.words.length === b.words.length && a.words.every((w, i) => w === b.words[i]));
}

// --- the merge ---

/** Two tag names are one without regard to case (as project-list's caseKey: full case folding). */
const caseKey = (name: string): string => name.normalize('NFC').toUpperCase().toLowerCase();

/** The tag ids on a key (own properties only). */
function tagsOn(o: Organization, key: string): readonly string[] {
  return Object.hasOwn(o.tagged, key) ? (o.tagged[key] ?? []) : [];
}

/** A value merged three ways: equal sides agree; else the side that changed it since the base; both changed: Drive's. */
function pick<T>(base: T | undefined, device: T, drive: T): T {
  if (device === drive) return drive;
  if (device === base) return drive;
  if (drive === base) return device;
  return drive;
}

/** Keys in order: first those of `first`, then those of `second` not in it. */
function union<T>(first: Iterable<T>, second: Iterable<T>): T[] {
  return [...new Set([...first, ...second])];
}

/** The (key, tag id) pairs of an organization: tag id to the keys that carry it. */
type Pairs = ReadonlyMap<string, ReadonlySet<string>>;
function pairsOf(o: Organization): Pairs {
  const out = new Map<string, Set<string>>();
  for (const [key, ids] of Object.entries(o.tagged)) {
    for (const id of ids) {
      let keys = out.get(id);
      if (!keys) out.set(id, (keys = new Set()));
      keys.add(key);
    }
  }
  return out;
}
const hasPair = (pairs: Pairs, key: string, id: string): boolean => pairs.get(id)?.has(key) === true;

type Flag = 'none' | 'archived' | 'trashed';
function flagOf(o: { archived: ReadonlySet<string>; trashed: ReadonlySet<string> }, key: string): Flag {
  return o.trashed.has(key) ? 'trashed' : o.archived.has(key) ? 'archived' : 'none';
}

/**
 * The three-way merge of one person's data, by content, against `base` (what
 * the last sync wrote to both sides; EMPTY_PERSONAL_DATA for the first sync,
 * which makes it the union). `drive` is the document's data, `device` this
 * device's. The rules, part by part:
 *
 * Tags (by id). On both sides: each of name and colour is merged on its own:
 * the side that changed it since the base wins; changed on both sides, Drive's
 * value. On one side only: added since the base (not in it) is kept; deleted
 * on the other side is removed, unless the side that kept it changed it since
 * the base (its name, its colour, or put it on a project it was not on): then
 * it stays, as that side has it, with the projects the base gave it (the
 * deleting side's taking it off every project is undone with it). Order:
 * Drive's tags in Drive's order, then the device's other tags in its order.
 * Then tags with one name (any case; two devices created "Thesis") become one:
 * the first in that order stays (Drive's when one is Drive's), with its id and
 * colour, and every project that carried another carries it. At most MAX_TAGS:
 * the first in that order.
 *
 * Tagged projects (by key and tag id). A pair in the base stays only if both
 * sides still have it (a removal on either side wins); a pair not in the base
 * is in the result if either side added it. A tag that is gone takes its pairs
 * with it. Each key's tags: Drive's order, then the device's other ones; at
 * most MAX_TAGS_PER_PROJECT, the first in that order. Keys: Drive's order then
 * the device's; at most MAX_KEYS_PER_LIST, the first in that order.
 *
 * Archived and trashed (one state per key: none, archived or trashed). The
 * side that changed the state since the base wins; both changed it to
 * different states: Drive's. Order: Drive's then the device's; at most
 * MAX_KEYS_PER_LIST each, the first in that order.
 *
 * Left (projects this person left). A set merged as the words are: a key in
 * the base stays left only if both sides still have it (rejoined on one side
 * wins over unchanged on the other); a key not in it is left if either side
 * left it. A key left in the result is taken out of tagged, archived and
 * trashed (as withProjectLeft does). Order: Drive's then the device's.
 *
 * Words. A word in the base stays only if both sides still have it; a word not
 * in it is in the result if either side added it. Sorted by code unit; at most
 * MAX_SYNCED_WORDS: Drive's words first, then the device's added ones in code
 * unit order.
 *
 * Whatever the inputs, the result is what parsePersonalData would read back,
 * so every limit holds. It never throws on data it does not know.
 */
export function mergePersonalData(base: PersonalData, device: PersonalData, drive: PersonalData): PersonalData {
  // Each side cleaned first, so the rules below run on data that keeps the limits.
  const b = parsePersonalData(base);
  const d = parsePersonalData(device);
  const r = parsePersonalData(drive);
  return { organization: mergeOrganization(b.organization, d.organization, r.organization), words: mergeWords(b.words, d.words, r.words) };
}

function mergeWords(base: readonly string[], device: readonly string[], drive: readonly string[]): string[] {
  const b = new Set(base);
  const d = new Set(device);
  const r = new Set(drive);
  const keep = (w: string): boolean => (b.has(w) ? d.has(w) && r.has(w) : d.has(w) || r.has(w));
  const fromDrive = drive.filter(keep);
  const added = device.filter((w) => !r.has(w) && keep(w)).sort(byCodeUnit);
  return [...fromDrive, ...added].slice(0, MAX_SYNCED_WORDS).sort(byCodeUnit);
}

function mergeOrganization(base: Organization, device: Organization, drive: Organization): Organization {
  const bTags = new Map(base.tags.map((t) => [t.id, t]));
  const dTags = new Map(device.tags.map((t) => [t.id, t]));
  const rTags = new Map(drive.tags.map((t) => [t.id, t]));
  const bPairs = pairsOf(base);
  const dPairs = pairsOf(device);
  const rPairs = pairsOf(drive);

  /** Whether a side put the tag on a project the base did not have it on. */
  const taggedMore = (pairs: Pairs, id: string): boolean => [...(pairs.get(id) ?? [])].some((key) => !hasPair(bPairs, key, id));
  const changed = (t: Tag, was: Tag, pairs: Pairs): boolean => t.name !== was.name || t.color !== was.color || taggedMore(pairs, t.id);

  // 1. Tags by id, in Drive's order then the device's.
  const tags: Tag[] = [];
  /** Tags kept by one side against the other's deletion: the deleting side's pairs for it are taken from the base. */
  const revived = new Map<string, 'device' | 'drive'>();
  for (const id of union(rTags.keys(), dTags.keys())) {
    const was = bTags.get(id);
    const dt = dTags.get(id);
    const rt = rTags.get(id);
    if (dt && rt) {
      tags.push({ id, name: pick(was?.name, dt.name, rt.name), color: pick(was?.color, dt.color, rt.color) });
    } else if (dt) {
      if (!was) tags.push(dt);
      else if (changed(dt, was, dPairs)) {
        tags.push(dt);
        revived.set(id, 'drive');
      }
    } else if (rt) {
      if (!was) tags.push(rt);
      else if (changed(rt, was, rPairs)) {
        tags.push(rt);
        revived.set(id, 'device');
      }
    }
  }

  // 2. Tags with one name become one: the first keeps its id; the others map to it.
  const alias = new Map<string, string>();
  const byName = new Map<string, string>();
  const kept: Tag[] = [];
  for (const t of tags) {
    const k = caseKey(t.name);
    const first = byName.get(k);
    if (first !== undefined) {
      alias.set(t.id, first);
      continue;
    }
    byName.set(k, t.id);
    kept.push(t);
  }
  const finalTags = kept.slice(0, MAX_TAGS);
  const known = new Set(finalTags.map((t) => t.id));

  // 3. Pairs. A revived tag's pairs on the side that deleted it are the base's.
  const has = (pairs: Pairs, side: 'device' | 'drive', key: string, id: string): boolean => hasPair(revived.get(id) === side ? bPairs : pairs, key, id);
  const keepPair = (key: string, id: string): boolean => {
    const inD = has(dPairs, 'device', key, id);
    const inR = has(rPairs, 'drive', key, id);
    return hasPair(bPairs, key, id) ? inD && inR : inD || inR;
  };
  const tagged = new Map<string, string[]>();
  const keys = union(Object.keys(drive.tagged), union(Object.keys(device.tagged), Object.keys(base.tagged)));
  for (const key of keys) {
    const candidates = union(tagsOn(drive, key), union(tagsOn(device, key), tagsOn(base, key)));
    const ids: string[] = [];
    for (const id of candidates) {
      if (!keepPair(key, id)) continue;
      const to = alias.get(id) ?? id;
      if (known.has(to) && !ids.includes(to)) ids.push(to);
    }
    if (ids.length > 0) tagged.set(key, ids.slice(0, MAX_TAGS_PER_PROJECT));
  }
  const taggedEntries = [...tagged.entries()].slice(0, MAX_KEYS_PER_LIST);

  // 4. Archived and trashed.
  const sets = (o: Organization) => ({ archived: new Set(o.archived), trashed: new Set(o.trashed) });
  const bf = sets(base);
  const df = sets(device);
  const rf = sets(drive);
  const archived: string[] = [];
  const trashed: string[] = [];
  for (const key of union([...drive.trashed, ...drive.archived], [...device.trashed, ...device.archived])) {
    const state = pick<Flag>(flagOf(bf, key), flagOf(df, key), flagOf(rf, key));
    if (state === 'archived') archived.push(key);
    else if (state === 'trashed') trashed.push(key);
  }
  // Drive's order within each list, then the device's.
  const ordered = (list: string[], driveList: readonly string[], deviceList: readonly string[]): string[] => {
    const set = new Set(list);
    return union(driveList, deviceList).filter((k) => set.has(k)).slice(0, MAX_KEYS_PER_LIST);
  };

  // 5. Left: a set, three ways; a left key leaves every other part.
  const bl = new Set(base.left);
  const dl = new Set(device.left);
  const rl = new Set(drive.left);
  const left = union(drive.left, device.left).filter((k) => (bl.has(k) ? dl.has(k) && rl.has(k) : dl.has(k) || rl.has(k)));
  const gone = new Set(left);

  // Through parseOrganization: the result is exactly what a store would read back.
  return parseOrganization({
    tags: finalTags,
    tagged: Object.fromEntries(taggedEntries.filter(([k]) => !gone.has(k))),
    archived: ordered(archived, drive.archived, device.archived).filter((k) => !gone.has(k)),
    trashed: ordered(trashed, drive.trashed, device.trashed).filter((k) => !gone.has(k)),
    left: left.slice(0, MAX_KEYS_PER_LIST),
  });
}
