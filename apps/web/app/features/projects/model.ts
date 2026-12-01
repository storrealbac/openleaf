// The dashboard's own rules, in plain TypeScript (unit tests: apps/web/test/projects.test.ts).
// The rules of the lists, search and sort are @core/domain's (visibleProjects, counts);
// what is here is only what the screen decides: which actions a list offers, what
// "delete" means for a selection, why a tag name is refused, the default direction of
// a sort, and the list drawn from the device alone while Drive answers.
import { ProjectDeletedError, type App, type ProjectMeta } from '@core/application';
import {
  EMPTY_ORGANIZATION,
  MAX_LISTED_NAME_LENGTH,
  MAX_TAGS,
  MAX_TAGS_PER_PROJECT,
  MAX_TAG_NAME_LENGTH,
  TAG_COLORS,
  cutName,
  projectKey,
  withKeyMoved,
  type ListFilter,
  type ListSort,
  type ListedProject,
  type Organization,
  type Tag,
} from '@core/domain';

/** Rows drawn at a time; "Show more" adds as many again (Overleaf's MAX_PROJECT_PER_PAGE). */
export const PAGE_SIZE = 20;

export const DEFAULT_SORT: ListSort = { by: 'updated', descending: true };

export type ListName = 'all' | 'owned' | 'shared' | 'archived' | 'trashed';
export const LISTS: readonly ListName[] = ['all', 'owned', 'shared', 'archived', 'trashed'];
export const ALL: ListFilter = { list: 'all' };

/** The colour names, in the order of TAG_COLORS (translation keys `projects:tags.colors.<name>`). */
export const COLOR_NAMES: readonly string[] = ['grey', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink'];

/** The translation key of a colour's name; a colour not in TAG_COLORS is the first one's. */
export function colorName(color: string): string {
  return COLOR_NAMES[TAG_COLORS.indexOf(color)] ?? COLOR_NAMES[0] ?? 'grey';
}

/** Yours: only on this device, or in Drive and owned by this account. Delete for yours, leave for the others. */
export function isMine(p: Pick<ListedProject, 'owner'>): boolean {
  return p.owner === null || p.owner.me;
}

export function sameFilter(a: ListFilter, b: ListFilter): boolean {
  if ('list' in a) return 'list' in b && a.list === b.list;
  return 'tag' in b && a.tag === b.tag;
}

/** The list a filter stands in: a tag's list and the untagged list behave as "all". */
export function listOf(filter: ListFilter): ListName {
  return 'list' in filter ? filter.list : 'all';
}

/** Pressing a column's sort: the same column flips its direction; another starts names and owners A to Z, last change newest first. */
export function nextSort(current: ListSort, by: ListSort['by']): ListSort {
  if (current.by === by) return { by, descending: !current.descending };
  return { by, descending: by === 'updated' };
}

/** The `aria-sort` of a column header. */
export function ariaSort(sort: ListSort, by: ListSort['by']): 'ascending' | 'descending' | 'none' {
  if (sort.by !== by) return 'none';
  return sort.descending ? 'descending' : 'ascending';
}

/** Where a project is kept: on this device only, on the device and in Drive, or in Drive only. */
export type WhereSaved = 'local' | 'linked' | 'remote';
export function whereSaved(p: Pick<ListedProject, 'localId' | 'remoteId'>): WhereSaved {
  if (p.remoteId === null) return 'local';
  return p.localId === null ? 'remote' : 'linked';
}

/** What the bar of a selection offers in a list (as Overleaf's project tools). */
export interface ListActions {
  download: boolean;
  archive: boolean;
  unarchive: boolean;
  trash: boolean;
  restore: boolean;
  tags: boolean;
  deleteOrLeave: boolean;
}

export function listActions(filter: ListFilter): ListActions {
  const list = listOf(filter);
  return {
    download: true,
    archive: list !== 'archived',
    unarchive: list === 'archived',
    trash: list !== 'trashed',
    restore: list === 'trashed',
    // Tags are hidden in the archive and the trash, as Overleaf does.
    tags: list !== 'archived' && list !== 'trashed',
    deleteOrLeave: list === 'trashed',
  };
}

/** What "delete or leave" does to each project of a selection. */
export interface RemovalKinds {
  /** Yours and in Drive: the Drive file goes to Drive's trash, and the copy on this device goes. */
  deleteDrive: number;
  /** Only on this device: removed for good. */
  deleteLocal: number;
  /** Someone else's: this device forgets it; nothing is sent to Drive. */
  leave: number;
}

export function removalKinds(projects: readonly ListedProject[]): RemovalKinds {
  const kinds: RemovalKinds = { deleteDrive: 0, deleteLocal: 0, leave: 0 };
  for (const p of projects) {
    if (!isMine(p)) kinds.leave++;
    else if (p.remoteId !== null) kinds.deleteDrive++;
    else kinds.deleteLocal++;
  }
  return kinds;
}

/** The word on the button and in the title: delete (all yours), leave (none yours) or both. */
export function removalVerb(kinds: RemovalKinds): 'delete' | 'leave' | 'mixed' {
  const deletes = kinds.deleteDrive + kinds.deleteLocal;
  if (kinds.leave === 0) return 'delete';
  return deletes === 0 ? 'leave' : 'mixed';
}

/** What the list says when "Save to Google Drive" on a project failed: the message's key. */
export function linkFailureKey(error: unknown): 'drive.linkDeleted' | 'drive.linkFailed' {
  return error instanceof ProjectDeletedError ? 'drive.linkDeleted' : 'drive.linkFailed';
}

// --- tags ---

export type TagNameProblem = 'empty' | 'tooLong' | 'invalid' | 'taken';

const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/u;
/** As the domain compares tag names: without regard to case, with full case folding. */
const caseKey = (name: string): string => name.normalize('NFC').toUpperCase().toLowerCase();

/**
 * Why a tag name is refused, or null: trimmed, 1 to MAX_TAG_NAME_LENGTH characters,
 * no line break or control character, and no other tag (but `exceptId`) of that
 * name without regard to case. The same rules as the domain's withTag, so a name
 * accepted here is never dropped silently there.
 */
export function tagNameProblem(raw: string, tags: readonly Tag[], exceptId: string | null = null): TagNameProblem | null {
  const name = raw.trim();
  if (name === '') return 'empty';
  if ([...name].length > MAX_TAG_NAME_LENGTH) return 'tooLong';
  if (CONTROL.test(name)) return 'invalid';
  const key = caseKey(name);
  if (tags.some((t) => t.id !== exceptId && caseKey(t.name) === key)) return 'taken';
  return null;
}

export function atTagLimit(organization: Organization): boolean {
  return organization.tags.length >= MAX_TAGS;
}

/** The known tags on a project, in the organization's order. */
export function tagsOf(organization: Organization, key: string): Tag[] {
  const ids = Object.hasOwn(organization.tagged, key) ? (organization.tagged[key] ?? []) : [];
  if (ids.length === 0) return [];
  const on = new Set(ids);
  return organization.tags.filter((t) => on.has(t.id));
}

/**
 * How many projects carry a tag, in every list (deleting the tag takes it off all of them). A project deleted from
 * Drive keeps its tags and its key in the trash for another computer that has a copy; with no project listed under
 * that key here, it is not one any more.
 */
export function countTagged(projects: readonly ListedProject[], organization: Organization, tagId: string): number {
  const listed = new Set(projects.map((p) => p.key));
  const trashed = new Set(organization.trashed);
  let n = 0;
  for (const [key, ids] of Object.entries(organization.tagged)) if (ids.includes(tagId) && (listed.has(key) || !trashed.has(key))) n++;
  return n;
}

/** Whether every, some or none of these projects carry the tag. */
export function tagCoverage(organization: Organization, keys: readonly string[], tagId: string): 'all' | 'some' | 'none' {
  let with_ = 0;
  for (const key of keys) {
    const ids = Object.hasOwn(organization.tagged, key) ? (organization.tagged[key] ?? []) : [];
    if (ids.includes(tagId)) with_++;
  }
  if (with_ === 0) return 'none';
  return with_ === keys.length ? 'all' : 'some';
}

/** Whether putting this tag on these projects would give one of them more than MAX_TAGS_PER_PROJECT (then the domain changes nothing). */
export function wouldPassProjectLimit(organization: Organization, keys: readonly string[], tagId: string): boolean {
  return keys.some((key) => {
    const ids = Object.hasOwn(organization.tagged, key) ? (organization.tagged[key] ?? []) : [];
    return !ids.includes(tagId) && ids.length >= MAX_TAGS_PER_PROJECT;
  });
}

/** A new tag's colour: the first of TAG_COLORS that the fewest tags use. */
export function freshColor(organization: Organization): string {
  const used = new Map<string, number>(TAG_COLORS.map((c) => [c, 0]));
  for (const t of organization.tags) used.set(t.color, (used.get(t.color) ?? 0) + 1);
  let best = TAG_COLORS[0] ?? '#a0a0a0';
  for (const c of TAG_COLORS) if ((used.get(c) ?? 0) < (used.get(best) ?? 0)) best = c;
  return best;
}

// --- the list before Drive answers ---

/**
 * The device's projects as the list shows them while Drive's listing is on its way:
 * the same keys, names and owners as App.projects.load() gives for them (a linked
 * project's owner as last known, else guessed from canEdit), one entry per Drive
 * file (the newest copy). Drawn from the device's listing only: no content is read.
 */
export function deviceView(metas: readonly ProjectMeta[]): ListedProject[] {
  const out: ListedProject[] = [];
  const linked = new Map<string, ProjectMeta>();
  for (const m of metas) {
    if (m.remoteId === null) {
      out.push({ key: projectKey({ localId: m.id, remoteId: null }), localId: m.id, remoteId: null, name: cutName(m.name, MAX_LISTED_NAME_LENGTH), updatedAt: m.updatedAt, owner: null, canEdit: true });
      continue;
    }
    const seen = linked.get(m.remoteId);
    if (!seen || m.updatedAt > seen.updatedAt) linked.set(m.remoteId, m);
  }
  for (const [remoteId, m] of linked) {
    const canEdit = m.canEdit !== false;
    out.push({
      key: projectKey({ localId: m.id, remoteId }),
      localId: m.id,
      remoteId,
      name: cutName(m.name, MAX_LISTED_NAME_LENGTH),
      updatedAt: m.updatedAt,
      owner: m.owner ?? { name: '', me: canEdit },
      canEdit,
    });
  }
  return out;
}

/**
 * What the list reads again without asking Drive: the organization, and the device's projects (null when the rows must
 * keep their keys: the projects cannot be read, or what is kept under an old key cannot be moved).
 */
export async function readAgain(app: App): Promise<{ organization: Organization; metas: readonly ProjectMeta[] | null }> {
  // ProjectList has no read of the organization alone, and load() lists Drive: an edit that
  // changes nothing reads it (the port neither writes nor announces an unchanged organization).
  let organization = EMPTY_ORGANIZATION;
  await app.projects.organize((o) => {
    organization = o;
    return o;
  });
  // The device's projects after it: a key moves only once the link it moves for is stored.
  const metas = await app.listProjects().catch(() => null);
  // A tag or a flag put on a row that still had the key from before its project was saved to Drive: it moves to the key
  // the row gets now (as load() moves it), or the project would show without it.
  const moved = (o: Organization): Organization =>
    (metas ?? []).reduce((acc, m) => (m.remoteId === null ? acc : withKeyMoved(acc, projectKey({ localId: m.id, remoteId: null }), projectKey({ localId: m.id, remoteId: m.remoteId }))), o);
  if (moved(organization) === organization) return { organization, metas };
  let stored = organization;
  try {
    await app.projects.organize((o) => {
      stored = moved(o);
      return stored;
    });
  } catch {
    return { organization, metas: null };
  }
  return { organization: stored, metas };
}

/**
 * The rows shown, with the keys the device's projects have now: a project saved to Drive (or let go of its file) since
 * the list was read, here or in another tab, changed its key, and its tags and flags are kept under the new one. One
 * row per key: a Drive file that was listed on its own and is now known as a project of this device stays as Drive said
 * it, and opens from here. A row of this device whose project is gone from it goes too, when it was only here, or is in
 * the trash list of `organization` (read before `metas`): it was deleted, from an older row of it or in another tab, and
 * a project deleted in Drive keeps its place there. Nothing to change: the very rows given.
 */
export function rekeyed(rows: readonly ListedProject[], metas: readonly ProjectMeta[], organization: Organization): readonly ListedProject[] {
  const stored = new Map(metas.map((m) => [m.id, m]));
  const kept: ListedProject[] = [];
  const moved: ListedProject[] = [];
  for (const row of rows) {
    const meta = row.localId === null ? undefined : stored.get(row.localId);
    if (meta && meta.remoteId !== row.remoteId) moved.push(...deviceView([meta]));
    else if (meta || row.localId === null || (row.remoteId !== null && !organization.trashed.includes(row.key))) kept.push(row);
  }
  if (kept.length === rows.length) return rows;
  const out = new Map(kept.map((p) => [p.key, p]));
  for (const p of moved) {
    const listed = out.get(p.key);
    if (!listed) out.set(p.key, p);
    else if (listed.localId === null) out.set(p.key, { ...listed, localId: p.localId });
  }
  return [...out.values()];
}

/** A safe file name for a download, from the project's name (other people's text). */
export function downloadName(name: string, extension: string): string {
  const base = name.replace(/[\\/:*?"<>|\p{Cc}]+/gu, '-').trim().slice(0, 120) || 'project';
  return `${base}.${extension}`;
}
