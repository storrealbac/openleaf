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

export const PERSONAL_DATA_FORMAT = 1;
export const MAX_SYNCED_WORDS = 10_000;
export const MAX_SYNCED_WORD_LENGTH = 100;
export const SHARED_KEY_PREFIX = 'remote:';

// eslint-disable-next-line no-control-regex
const UNFIT_WORD = /[\s\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;

export function isPersonalWord(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_SYNCED_WORD_LENGTH && !UNFIT_WORD.test(value);
}

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function cleanWords(list: readonly unknown[]): string[] {
  return [...new Set(list.filter(isPersonalWord))].sort(byCodeUnit).slice(0, MAX_SYNCED_WORDS);
}

export function personalDataFormat(json: unknown): number {
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return 0;
  const f = (json as Record<string, unknown>).format;
  return typeof f === 'number' && Number.isSafeInteger(f) && f > 0 ? f : 0;
}

export function parsePersonalData(json: unknown): PersonalData {
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return EMPTY_PERSONAL_DATA;
  const v = json as Record<string, unknown>;
  return { organization: parseOrganization(v.organization), words: Array.isArray(v.words) ? cleanWords(v.words as unknown[]) : [] };
}

export function personalDataDocument(data: PersonalData): { format: number; organization: Organization; words: readonly string[] } {
  const o = data.organization;
  return { format: PERSONAL_DATA_FORMAT, organization: { tags: o.tags.map((t) => ({ ...t })), tagged: Object.fromEntries(Object.entries(o.tagged).map(([k, ids]) => [k, [...ids]])), archived: [...o.archived], trashed: [...o.trashed], left: [...o.left] }, words: [...data.words] };
}

const isShared = (key: string): boolean => key.startsWith(SHARED_KEY_PREFIX) && key.length > SHARED_KEY_PREFIX.length;

export function shareablePersonalData(data: PersonalData): PersonalData {
  const o = data.organization;
  const tagged = Object.entries(o.tagged).filter(([k]) => isShared(k));
  if (tagged.length === Object.keys(o.tagged).length && o.archived.every(isShared) && o.trashed.every(isShared) && o.left.every(isShared)) return data;
  return { organization: { tags: o.tags, tagged: Object.fromEntries(tagged), archived: o.archived.filter(isShared), trashed: o.trashed.filter(isShared), left: o.left.filter(isShared) }, words: data.words };
}

export function samePersonalData(a: PersonalData, b: PersonalData): boolean {
  return a === b || (sameOrganization(a.organization, b.organization) && a.words.length === b.words.length && a.words.every((w, i) => w === b.words[i]));
}

const caseKey = (name: string): string => name.normalize('NFC').toUpperCase().toLowerCase();

function tagsOn(o: Organization, key: string): readonly string[] {
  return Object.hasOwn(o.tagged, key) ? (o.tagged[key] ?? []) : [];
}

function pick<T>(base: T | undefined, device: T, drive: T): T {
  if (device === drive) return drive;
  if (device === base) return drive;
  if (drive === base) return device;
  return drive;
}

function union<T>(first: Iterable<T>, second: Iterable<T>): T[] {
  return [...new Set([...first, ...second])];
}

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

export function mergePersonalData(base: PersonalData, device: PersonalData, drive: PersonalData): PersonalData {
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

  const taggedMore = (pairs: Pairs, id: string): boolean => [...(pairs.get(id) ?? [])].some((key) => !hasPair(bPairs, key, id));
  const changed = (t: Tag, was: Tag, pairs: Pairs): boolean => t.name !== was.name || t.color !== was.color || taggedMore(pairs, t.id);

  const tags: Tag[] = [];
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
  const ordered = (list: string[], driveList: readonly string[], deviceList: readonly string[]): string[] => {
    const set = new Set(list);
    return union(driveList, deviceList).filter((k) => set.has(k)).slice(0, MAX_KEYS_PER_LIST);
  };

  const bl = new Set(base.left);
  const dl = new Set(device.left);
  const rl = new Set(drive.left);
  const left = union(drive.left, device.left).filter((k) => (bl.has(k) ? dl.has(k) && rl.has(k) : dl.has(k) || rl.has(k)));
  const gone = new Set(left);

  return parseOrganization({
    tags: finalTags,
    tagged: Object.fromEntries(taggedEntries.filter(([k]) => !gone.has(k))),
    archived: ordered(archived, drive.archived, device.archived).filter((k) => !gone.has(k)),
    trashed: ordered(trashed, drive.trashed, device.trashed).filter((k) => !gone.has(k)),
    left: left.slice(0, MAX_KEYS_PER_LIST),
  });
}
