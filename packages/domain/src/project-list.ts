// The project list's rules (M4g): the five lists Overleaf has, tags, search
// and sort, over one merged view of the device's projects and Drive's listing,
// and the pure edits of one person's arrangement (Organization).
//
// Every function here is pure and total: it never throws on a key, tag id or
// name it does not know, and an edit that changes nothing returns the very
// object it was given (so nothing is saved or announced). Names come from other
// people: they are compared as plain text, and no regular expression is ever
// built from one.

export interface ListedProject {
  key: string;                         // 'remote:<Drive file id>' when the project is in Drive, else 'local:<id>'. Tags and flags are kept by it
  localId: string | null;              // null: in Drive, not yet on this device
  remoteId: string | null;
  name: string;
  updatedAt: number;
  owner: { name: string; me: boolean } | null;   // null: only on this device, which makes it yours
  canEdit: boolean;
}
export interface Tag { id: string; name: string; color: string }     // name: 1 to 50 characters, unique without regard to case; color: one of TAG_COLORS
/** Nine preset colours, as Overleaf offers (no custom colour). */
export const TAG_COLORS: readonly string[] = Object.freeze(['#a0a0a0', '#e66b6b', '#f0a14a', '#e8c547', '#6fbf73', '#4fb3bf', '#5a8fe0', '#9b7fe0', '#e07fbf']);
export interface Organization {
  tags: readonly Tag[];
  tagged: Readonly<Record<string, readonly string[]>>;   // project key -> tag ids
  archived: readonly string[];                           // project keys
  trashed: readonly string[];
  /**
   * Keys of projects this person left (someone else's, still shared with them in Drive): hidden from every list and
   * tag, so the next Drive listing does not bring them back. `remote:` keys only. Opening the project again on purpose
   * (share link, "Open with", the picker) takes the key out (withProjectRejoined).
   */
  left: readonly string[];
}
export const EMPTY_ORGANIZATION: Organization = Object.freeze({ tags: Object.freeze([]), tagged: Object.freeze({}), archived: Object.freeze([]), trashed: Object.freeze([]), left: Object.freeze([]) });
export type ListFilter = { list: 'all' | 'owned' | 'shared' | 'archived' | 'trashed' } | { tag: string } | { tag: null };   // tag null: the projects with no tag
export type ListSort = { by: 'name' | 'owner' | 'updated'; descending: boolean };

/** A tag's name: 1 to this many characters (code points), after trimming. Overleaf's MAX_TAG_LENGTH. */
export const MAX_TAG_NAME_LENGTH = 50;
/** At most this many tags. An edit that would pass it changes nothing. */
export const MAX_TAGS = 200;
/** At most this many tags on one project. An edit that would pass it, for any project it names, changes nothing. */
export const MAX_TAGS_PER_PROJECT = 50;
/** At most this many keys in `tagged`, in `archived`, in `trashed` and in `left` each. An edit that would pass it changes nothing. */
export const MAX_KEYS_PER_LIST = 5_000;
/** A key or a tag id longer than this, or empty, is not one: edits ignore it and parseOrganization drops it. */
export const MAX_ID_LENGTH = 1_024;
/** A listed project's name and an owner's name are cut to this many UTF-16 code units (they come from other people). */
export const MAX_LISTED_NAME_LENGTH = 200;

/** The key of a project: its Drive file when it has one, else this device's id. */
export function projectKey(project: { localId: string | null; remoteId: string | null }): string {
  return project.remoteId !== null ? `remote:${project.remoteId}` : `local:${project.localId ?? ''}`;
}

/** Cut to `max` UTF-16 code units, never inside a surrogate pair. */
export function cutName(value: string, max = MAX_LISTED_NAME_LENGTH): string {
  if (value.length <= max) return value;
  const code = value.charCodeAt(max - 1);
  return value.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max);
}

// --- search ---

/**
 * Letters that Unicode decomposition does not take apart, folded to what a
 * person types for them. ß and ẞ become "ss" (so `strasse` and `straße` find
 * each other); œ "oe", æ "ae"; ø, ł, đ, ħ, ı (dotless i) their base letter;
 * the Greek final sigma the ordinary one. ñ and ç are taken apart by NFKD (n,
 * c plus a combining mark) like every other accented letter.
 */
const SPECIAL_FOLDS: Readonly<Record<string, string>> = Object.freeze({
  ß: 'ss', œ: 'oe', æ: 'ae', ø: 'o', ł: 'l', đ: 'd', ħ: 'h', ı: 'i', ς: 'σ', þ: 'th', ŀ: 'l',
});
const COMBINING_MARK = /\p{M}/gu;
const SPACES = /\s+/gu;
const SPECIAL = /[ßœæøłđħıςþŀ]/gu;

/**
 * A name as search and sort compare it: compatibility decomposition (NFKD, so
 * ligatures and full-width forms become plain letters), every combining mark
 * removed (accents, tildes, cedillas: é→e, ñ→n, ç→c), lower case, the letters
 * of SPECIAL_FOLDS replaced, white space runs made one space, trimmed. The
 * same everywhere: it uses no locale.
 */
export function foldName(value: string): string {
  return value.normalize('NFKD').replace(COMBINING_MARK, '').toLowerCase().replace(SPECIAL, (c) => SPECIAL_FOLDS[c] ?? c).replace(SPACES, ' ').trim();
}

/** Whether a name holds the query anywhere, without regard to case and accents. An empty (or blank) query matches every name. */
export function matchesQuery(name: string, query: string): boolean {
  const q = foldName(query);
  return q === '' || foldName(name).includes(q);
}

// --- order of names ---

/** A folded name split into runs of digits and runs of anything else. */
function nameParts(value: string): string[] {
  const parts: string[] = [];
  let start = 0;
  for (let i = 1; i <= value.length; i++) {
    const digit = (k: number) => {
      const c = value.charCodeAt(k);
      return c >= 48 && c <= 57;
    };
    if (i === value.length || digit(i) !== digit(i - 1)) {
      parts.push(value.slice(start, i));
      start = i;
    }
  }
  return parts;
}

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Two runs of ASCII digits by their value, however long (no number conversion): fewer significant digits first. */
function compareDigits(a: string, b: string): number {
  const x = a.replace(/^0+(?=\d)/u, '');
  const y = b.replace(/^0+(?=\d)/u, '');
  return x.length - y.length || byCodeUnit(x, y);
}

function compareFolded(a: string, b: string): number {
  const pa = nameParts(a);
  const pb = nameParts(b);
  const n = Math.min(pa.length, pb.length);
  for (let i = 0; i < n; i++) {
    const x = pa[i] ?? '';
    const y = pb[i] ?? '';
    const isDigit = (s: string) => s.charCodeAt(0) >= 48 && s.charCodeAt(0) <= 57;
    const c = isDigit(x) && isDigit(y) ? compareDigits(x, y) : byCodeUnit(x, y);
    if (c !== 0) return c;
  }
  return pa.length - pb.length;
}

/**
 * Names in the order a person expects, the same on every machine: by their
 * folded form (case and accents ignored, foldName), with runs of digits
 * compared as numbers ("Chapter 2" before "Chapter 10"), other runs by UTF-16
 * code unit; then, for names equal so, by the names as written (code unit), so
 * the order is total. Uses no locale and no Intl.
 */
export function compareNames(a: string, b: string): number {
  return compareFolded(foldName(a), foldName(b)) || byCodeUnit(a, b);
}

// --- lists ---

interface Flags { archived: ReadonlySet<string>; trashed: ReadonlySet<string>; left: ReadonlySet<string>; tagIds: ReadonlySet<string> }

function flagsOf(o: Organization): Flags {
  return { archived: new Set(o.archived), trashed: new Set(o.trashed), left: new Set(o.left), tagIds: new Set(o.tags.map((t) => t.id)) };
}

/** The tag ids on a key (own properties only: a key such as `__proto__` is just a key). */
function tagsOn(o: Organization, key: string): readonly string[] {
  return Object.hasOwn(o.tagged, key) ? (o.tagged[key] ?? []) : [];
}

const isMine = (p: ListedProject): boolean => p.owner === null || p.owner.me;

function inFilter(p: ListedProject, o: Organization, f: Flags, filter: ListFilter): boolean {
  const archived = f.archived.has(p.key);
  const trashed = f.trashed.has(p.key);
  if ('list' in filter) {
    switch (filter.list) {
      case 'trashed':
        return trashed;
      case 'archived':
        return archived && !trashed;
      case 'owned':
        return !archived && !trashed && isMine(p);
      case 'shared':
        return !archived && !trashed && !isMine(p);
      default:
        return !archived && !trashed;
    }
  }
  if (archived || trashed) return false;
  const known = tagsOn(o, p.key).filter((id) => f.tagIds.has(id));
  return filter.tag === null ? known.length === 0 : known.includes(filter.tag);
}

interface Decorated { p: ListedProject; name: string; owner: string; mine: boolean }

function sorter(sort: ListSort): (a: Decorated, b: Decorated) => number {
  const sign = sort.descending ? -1 : 1;
  const names = (a: Decorated, b: Decorated) => compareFolded(a.name, b.name) || byCodeUnit(a.p.name, b.p.name);
  const keys = (a: Decorated, b: Decorated) => byCodeUnit(a.p.key, b.p.key);
  switch (sort.by) {
    case 'name':
      return (a, b) => sign * names(a, b) || keys(a, b);
    case 'updated':
      return (a, b) => sign * (a.p.updatedAt - b.p.updatedAt) || names(a, b) || keys(a, b);
    default:
      // Mine first, then by the owner's name; ties by the last change, newest first; then name and key.
      return (a, b) => {
        const owner = a.mine !== b.mine ? (a.mine ? -1 : 1) : a.mine ? 0 : compareFolded(a.owner, b.owner) || byCodeUnit(a.p.owner?.name ?? '', b.p.owner?.name ?? '');
        return sign * owner || b.p.updatedAt - a.p.updatedAt || names(a, b) || keys(a, b);
      };
  }
}

/**
 * The projects of one list, matching the query, in the order asked. The lists
 * as Overleaf defines them: all (neither archived nor trashed); owned and
 * shared (the same, split by owner: null or me is yours); archived (archived,
 * not trashed); trashed; a tag's list and the untagged list (neither archived
 * nor trashed; a tag id the organization does not hold has no projects). The
 * sort is stable and total: ties go by name, then by key, the same way in both
 * directions.
 */
export function visibleProjects(projects: readonly ListedProject[], organization: Organization, view: { filter: ListFilter; sort: ListSort; query: string }): ListedProject[] {
  const f = flagsOf(organization);
  const q = foldName(view.query);
  const out: Decorated[] = [];
  for (const p of projects) {
    if (f.left.has(p.key) || !inFilter(p, organization, f, view.filter)) continue;
    const name = foldName(p.name);
    if (q !== '' && !name.includes(q)) continue;
    out.push({ p, name, owner: foldName(p.owner?.name ?? ''), mine: isMine(p) });
  }
  out.sort(sorter(view.sort));
  return out.map((d) => d.p);
}

/** How many projects each list and each tag (of the organization) holds, counted as visibleProjects lists them with no query (a left project in none). */
export function counts(projects: readonly ListedProject[], organization: Organization): { all: number; owned: number; shared: number; archived: number; trashed: number; byTag: Readonly<Record<string, number>>; untagged: number } {
  const f = flagsOf(organization);
  const byTag = new Map<string, number>(organization.tags.map((t) => [t.id, 0]));
  let all = 0, owned = 0, archived = 0, trashed = 0, untagged = 0;
  for (const p of projects) {
    if (f.left.has(p.key)) continue;
    if (f.trashed.has(p.key)) {
      trashed++;
      continue;
    }
    if (f.archived.has(p.key)) {
      archived++;
      continue;
    }
    all++;
    if (isMine(p)) owned++;
    const known = new Set(tagsOn(organization, p.key).filter((id) => f.tagIds.has(id)));
    if (known.size === 0) untagged++;
    for (const id of known) byTag.set(id, (byTag.get(id) ?? 0) + 1);
  }
  return { all, owned, shared: all - owned, archived, trashed, byTag: Object.fromEntries(byTag), untagged };
}

// --- edits ---

const isId = (v: unknown): v is string => typeof v === 'string' && v !== '' && v.length <= MAX_ID_LENGTH;
const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/u;

/** A tag name as stored: trimmed, 1 to MAX_TAG_NAME_LENGTH code points, no control character or line break; else null. */
export function tagName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  const length = [...name].length;
  if (length === 0 || length > MAX_TAG_NAME_LENGTH || CONTROL.test(name)) return null;
  return name;
}

/** Two tag names are one when they are equal without regard to case (full case folding: "STRASSE" and "straße" are one). */
const caseKey = (name: string): string => name.normalize('NFC').toUpperCase().toLowerCase();

const isColor = (v: unknown): v is string => typeof v === 'string' && TAG_COLORS.includes(v);

function uniqueIds(keys: readonly unknown[]): string[] {
  return [...new Set(keys.filter(isId))];
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** A new tag. Unchanged: a name that is not one (tagName), a name already there (any case), a colour not in TAG_COLORS, an id already used or not one, MAX_TAGS reached. */
export function withTag(o: Organization, tag: { name: string; color: string }, newId: string): Organization {
  const name = tagName(tag.name);
  if (name === null || !isColor(tag.color) || !isId(newId) || o.tags.length >= MAX_TAGS) return o;
  if (o.tags.some((t) => t.id === newId || caseKey(t.name) === caseKey(name))) return o;
  return { ...o, tags: [...o.tags, { id: newId, name, color: tag.color }] };
}

/** Renames or recolours a tag. Unchanged: an unknown id, a name that is not one or that another tag has (any case), a colour not in TAG_COLORS, a patch that changes nothing. */
export function withTagChanged(o: Organization, id: string, patch: Partial<Pick<Tag, 'name' | 'color'>>): Organization {
  const at = o.tags.findIndex((t) => t.id === id);
  const old = o.tags[at];
  if (!old) return o;
  const name = patch.name === undefined ? old.name : tagName(patch.name);
  const color = patch.color === undefined ? old.color : patch.color;
  if (name === null || !isColor(color)) return o;
  if (name === old.name && color === old.color) return o;
  if (o.tags.some((t) => t.id !== id && caseKey(t.name) === caseKey(name))) return o;
  const tags = [...o.tags];
  tags[at] = { id, name, color };
  return { ...o, tags };
}

/** Deletes a tag and takes it off every project (a key left with no tag leaves `tagged`). Unknown id: unchanged. */
export function withoutTag(o: Organization, id: string): Organization {
  if (!o.tags.some((t) => t.id === id)) return o;
  // Built through entries, never by assignment: a key such as `__proto__` stays an own key.
  const tagged = Object.entries(o.tagged)
    .map(([key, ids]) => [key, ids.filter((t) => t !== id)] as const)
    .filter(([, left]) => left.length > 0);
  return { ...o, tags: o.tags.filter((t) => t.id !== id), tagged: Object.fromEntries(tagged) };
}

/**
 * Puts a tag on (or takes it off) every key given. Unchanged: an unknown tag
 * id, no key that changes, or (on) a project that would pass
 * MAX_TAGS_PER_PROJECT or `tagged` passing MAX_KEYS_PER_LIST: then nothing at all.
 */
export function withProjectsTagged(o: Organization, keys: readonly string[], tagId: string, on: boolean): Organization {
  if (!o.tags.some((t) => t.id === tagId)) return o;
  const entries = new Map(Object.entries(o.tagged));
  let changed = false;
  for (const key of uniqueIds(keys)) {
    const ids = entries.get(key) ?? [];
    const has = ids.includes(tagId);
    if (has === on) continue;
    changed = true;
    if (on) {
      if (ids.length >= MAX_TAGS_PER_PROJECT) return o;
      entries.set(key, [...ids, tagId]);
    } else {
      const left = ids.filter((t) => t !== tagId);
      if (left.length > 0) entries.set(key, left);
      else entries.delete(key);
    }
  }
  if (!changed || entries.size > MAX_KEYS_PER_LIST) return o;
  return { ...o, tagged: Object.fromEntries(entries) };
}

/** Adds keys to (on) or removes them from one list; null when that would pass MAX_KEYS_PER_LIST. */
function flagged(list: readonly string[], keys: readonly string[], on: boolean): readonly string[] | null {
  if (on) {
    const have = new Set(list);
    const added = keys.filter((k) => !have.has(k));
    if (added.length === 0) return list;
    return list.length + added.length > MAX_KEYS_PER_LIST ? null : [...list, ...added];
  }
  const drop = new Set(keys);
  const left = list.filter((k) => !drop.has(k));
  return left.length === list.length ? list : left;
}

function withFlag(o: Organization, keys: readonly string[], on: boolean, which: 'archived' | 'trashed'): Organization {
  const ids = uniqueIds(keys);
  const other = which === 'archived' ? 'trashed' : 'archived';
  const list = flagged(o[which], ids, on);
  if (list === null) return o;
  // Setting one flag takes the key out of the other list.
  const rest = on ? (flagged(o[other], ids, false) ?? o[other]) : o[other];
  if (list === o[which] && rest === o[other]) return o;
  return { ...o, [which]: list, [other]: rest };
}

/** Archives (on) or unarchives keys. Archiving also takes them out of the trash. Unchanged when nothing changes, or archived would pass MAX_KEYS_PER_LIST. */
export function withProjectsArchived(o: Organization, keys: readonly string[], on: boolean): Organization {
  return withFlag(o, keys, on, 'archived');
}

/** Trashes (on) or restores keys. Trashing also takes them out of the archive. Unchanged when nothing changes, or trashed would pass MAX_KEYS_PER_LIST. */
export function withProjectsTrashed(o: Organization, keys: readonly string[], on: boolean): Organization {
  return withFlag(o, keys, on, 'trashed');
}

/** Forgets a key everywhere (after a device-only project is deleted, or a leave). */
export function withProjectForgotten(o: Organization, key: string): Organization {
  const inTagged = Object.hasOwn(o.tagged, key);
  if (!inTagged && !o.archived.includes(key) && !o.trashed.includes(key)) return o;
  const tagged = inTagged ? Object.fromEntries(Object.entries(o.tagged).filter(([k]) => k !== key)) : o.tagged;
  return { ...o, tagged, archived: o.archived.filter((k) => k !== key), trashed: o.trashed.filter((k) => k !== key) };
}

/**
 * This person left someone else's project: its key goes into `left` (so a later Drive listing that still holds the
 * file does not list it) and out of tags, archived and trashed. Only a `remote:` key (a device-only project is
 * deleted, not left); unchanged for any other key, a key already left, or `left` at MAX_KEYS_PER_LIST.
 */
export function withProjectLeft(o: Organization, key: string): Organization {
  const left = o.left;
  if (!isId(key) || !key.startsWith('remote:') || key === 'remote:' || left.includes(key) || left.length >= MAX_KEYS_PER_LIST) return o;
  return { ...withProjectForgotten(o, key), left: [...left, key] };
}

/** The project was opened again on purpose (share link, "Open with", the picker): it is listed again. Not left: unchanged. */
export function withProjectRejoined(o: Organization, key: string): Organization {
  const left = o.left;
  if (!left.includes(key)) return o;
  return { ...o, left: left.filter((k) => k !== key) };
}

/**
 * A device-only project was saved to Drive: what was kept under `from` is kept
 * under `to`. Tags join those `to` already has (another device may have tagged
 * it), at most MAX_TAGS_PER_PROJECT, in their order; when `from` is archived
 * or trashed, that flag is `to`'s, else `to` keeps its own. `from` is then
 * forgotten. Nothing under `from`, or from equal to: unchanged.
 */
export function withKeyMoved(o: Organization, from: string, to: string): Organization {
  if (from === to || !isId(to)) return o;
  const fromTags = tagsOn(o, from);
  const fromArchived = o.archived.includes(from);
  const fromTrashed = o.trashed.includes(from);
  if (fromTags.length === 0 && !fromArchived && !fromTrashed && !Object.hasOwn(o.tagged, from)) return o;
  const entries = new Map(Object.entries(o.tagged));
  entries.delete(from);
  const joined = [...new Set([...tagsOn(o, to), ...fromTags])].slice(0, MAX_TAGS_PER_PROJECT);
  if (joined.length > 0) entries.set(to, joined);
  let archived = o.archived.filter((k) => k !== from);
  let trashed = o.trashed.filter((k) => k !== from);
  if (fromArchived || fromTrashed) {
    archived = archived.filter((k) => k !== to);
    trashed = trashed.filter((k) => k !== to);
    if (fromTrashed) trashed.push(to);
    else archived.push(to);
  }
  return { tags: o.tags, tagged: Object.fromEntries(entries), archived, trashed, left: o.left };
}

/**
 * A project let go of its Drive file ("Keep on this device") or got another one ("Save as a new file"): its tags and its
 * place in the archive are kept under `to` too. Tags join those `to` already has, at most MAX_TAGS_PER_PROJECT, in
 * their order; a `to` in the trash stays there. `from` keeps everything: another computer may have the project under
 * it. Its place in the trash is not copied: the project was just kept on purpose. Unchanged: nothing to copy, from
 * equal to, or a list that would pass MAX_KEYS_PER_LIST.
 */
export function withKeyCopied(o: Organization, from: string, to: string): Organization {
  if (from === to || !isId(to)) return o;
  const had = tagsOn(o, to);
  const joined = [...new Set([...had, ...tagsOn(o, from)])].slice(0, MAX_TAGS_PER_PROJECT);
  let out = o;
  if (joined.length > had.length) {
    const entries = new Map(Object.entries(o.tagged));
    entries.set(to, joined);
    if (entries.size > MAX_KEYS_PER_LIST) return o;
    out = { ...o, tagged: Object.fromEntries(entries) };
  }
  return o.archived.includes(from) && !o.trashed.includes(to) ? withProjectsArchived(out, [to], true) : out;
}

/**
 * An organization read from storage or from another device: anything that is
 * not one becomes EMPTY_ORGANIZATION, and every part is checked. Tags with a
 * bad id or name, or an id or name (any case) already seen, are dropped (the
 * first wins); a colour not in TAG_COLORS becomes the first colour; at most
 * MAX_TAGS. `tagged` keeps known tag ids only, each once, at most
 * MAX_TAGS_PER_PROJECT per key and MAX_KEYS_PER_LIST keys; a key left with
 * none is dropped. `archived` and `trashed`: keys once each, at most
 * MAX_KEYS_PER_LIST; a key in both stays trashed only. `left`: `remote:` keys once
 * each, at most MAX_KEYS_PER_LIST (a record from before it existed: empty).
 */
export function parseOrganization(json: unknown): Organization {
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return EMPTY_ORGANIZATION;
  const v = json as Record<string, unknown>;
  const tags: Tag[] = [];
  const names = new Set<string>();
  for (const t of Array.isArray(v.tags) ? (v.tags as unknown[]) : []) {
    if (tags.length >= MAX_TAGS) break;
    if (typeof t !== 'object' || t === null) continue;
    const { id, name, color } = t as Record<string, unknown>;
    const tn = tagName(name);
    if (!isId(id) || tn === null || tags.some((x) => x.id === id) || names.has(caseKey(tn))) continue;
    names.add(caseKey(tn));
    tags.push({ id, name: tn, color: isColor(color) ? color : (TAG_COLORS[0] ?? '#a0a0a0') });
  }
  const ids = new Set(tags.map((t) => t.id));
  const tagged = new Map<string, string[]>();
  const rawTagged = v.tagged;
  if (typeof rawTagged === 'object' && rawTagged !== null && !Array.isArray(rawTagged)) {
    for (const [key, list] of Object.entries(rawTagged as Record<string, unknown>)) {
      if (tagged.size >= MAX_KEYS_PER_LIST) break;
      if (!isId(key) || !Array.isArray(list)) continue;
      const kept = uniqueIds(list as unknown[]).filter((id) => ids.has(id)).slice(0, MAX_TAGS_PER_PROJECT);
      if (kept.length > 0) tagged.set(key, kept);
    }
  }
  const keys = (x: unknown): string[] => (Array.isArray(x) ? uniqueIds(x as unknown[]).slice(0, MAX_KEYS_PER_LIST) : []);
  const trashed = keys(v.trashed);
  const inTrash = new Set(trashed);
  const archived = keys(v.archived).filter((k) => !inTrash.has(k));
  const left = keys(v.left).filter((k) => k.startsWith('remote:') && k !== 'remote:');
  return { tags, tagged: Object.fromEntries(tagged), archived, trashed, left };
}

/** True when two organizations say the same thing (for a store that skips a write that changes nothing). */
export function sameOrganization(a: Organization, b: Organization): boolean {
  if (a === b) return true;
  if (!sameList(a.archived, b.archived) || !sameList(a.trashed, b.trashed) || !sameList(a.left, b.left) || a.tags.length !== b.tags.length) return false;
  if (!a.tags.every((t, i) => { const u = b.tags[i]; return u !== undefined && u.id === t.id && u.name === t.name && u.color === t.color; })) return false;
  const ka = Object.keys(a.tagged);
  const kb = Object.keys(b.tagged);
  return ka.length === kb.length && ka.every((k) => Object.hasOwn(b.tagged, k) && sameList(a.tagged[k] ?? [], b.tagged[k] ?? []));
}
