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

export const PAGE_SIZE = 20;

export const DEFAULT_SORT: ListSort = { by: 'updated', descending: true };

export type ListName = 'all' | 'owned' | 'shared' | 'archived' | 'trashed';
export const LISTS: readonly ListName[] = ['all', 'owned', 'shared', 'archived', 'trashed'];
export const ALL: ListFilter = { list: 'all' };

export const COLOR_NAMES: readonly string[] = ['grey', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink'];

export function colorName(color: string): string {
  return COLOR_NAMES[TAG_COLORS.indexOf(color)] ?? COLOR_NAMES[0] ?? 'grey';
}

export function isMine(p: Pick<ListedProject, 'owner'>): boolean {
  return p.owner === null || p.owner.me;
}

export function sameFilter(a: ListFilter, b: ListFilter): boolean {
  if ('list' in a) return 'list' in b && a.list === b.list;
  return 'tag' in b && a.tag === b.tag;
}

export function listOf(filter: ListFilter): ListName {
  return 'list' in filter ? filter.list : 'all';
}

export function nextSort(current: ListSort, by: ListSort['by']): ListSort {
  if (current.by === by) return { by, descending: !current.descending };
  return { by, descending: by === 'updated' };
}

export function ariaSort(sort: ListSort, by: ListSort['by']): 'ascending' | 'descending' | 'none' {
  if (sort.by !== by) return 'none';
  return sort.descending ? 'descending' : 'ascending';
}

export type WhereSaved = 'local' | 'linked' | 'remote';
export function whereSaved(p: Pick<ListedProject, 'localId' | 'remoteId'>): WhereSaved {
  if (p.remoteId === null) return 'local';
  return p.localId === null ? 'remote' : 'linked';
}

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
    tags: list !== 'archived' && list !== 'trashed',
    deleteOrLeave: list === 'trashed',
  };
}

export interface RemovalKinds {
  deleteDrive: number;
  deleteLocal: number;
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

export function removalVerb(kinds: RemovalKinds): 'delete' | 'leave' | 'mixed' {
  const deletes = kinds.deleteDrive + kinds.deleteLocal;
  if (kinds.leave === 0) return 'delete';
  return deletes === 0 ? 'leave' : 'mixed';
}

export function linkFailureKey(error: unknown): 'drive.linkDeleted' | 'drive.linkFailed' {
  return error instanceof ProjectDeletedError ? 'drive.linkDeleted' : 'drive.linkFailed';
}

export type TagNameProblem = 'empty' | 'tooLong' | 'invalid' | 'taken';

const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/u;
const caseKey = (name: string): string => name.normalize('NFC').toUpperCase().toLowerCase();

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

export function tagsOf(organization: Organization, key: string): Tag[] {
  const ids = Object.hasOwn(organization.tagged, key) ? (organization.tagged[key] ?? []) : [];
  if (ids.length === 0) return [];
  const on = new Set(ids);
  return organization.tags.filter((t) => on.has(t.id));
}

export function countTagged(projects: readonly ListedProject[], organization: Organization, tagId: string): number {
  const listed = new Set(projects.map((p) => p.key));
  const trashed = new Set(organization.trashed);
  let n = 0;
  for (const [key, ids] of Object.entries(organization.tagged)) if (ids.includes(tagId) && (listed.has(key) || !trashed.has(key))) n++;
  return n;
}

export function tagCoverage(organization: Organization, keys: readonly string[], tagId: string): 'all' | 'some' | 'none' {
  let with_ = 0;
  for (const key of keys) {
    const ids = Object.hasOwn(organization.tagged, key) ? (organization.tagged[key] ?? []) : [];
    if (ids.includes(tagId)) with_++;
  }
  if (with_ === 0) return 'none';
  return with_ === keys.length ? 'all' : 'some';
}

export function wouldPassProjectLimit(organization: Organization, keys: readonly string[], tagId: string): boolean {
  return keys.some((key) => {
    const ids = Object.hasOwn(organization.tagged, key) ? (organization.tagged[key] ?? []) : [];
    return !ids.includes(tagId) && ids.length >= MAX_TAGS_PER_PROJECT;
  });
}

export function freshColor(organization: Organization): string {
  const used = new Map<string, number>(TAG_COLORS.map((c) => [c, 0]));
  for (const t of organization.tags) used.set(t.color, (used.get(t.color) ?? 0) + 1);
  let best = TAG_COLORS[0] ?? '#a0a0a0';
  for (const c of TAG_COLORS) if ((used.get(c) ?? 0) < (used.get(best) ?? 0)) best = c;
  return best;
}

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

export async function readAgain(app: App): Promise<{ organization: Organization; metas: readonly ProjectMeta[] | null }> {
  let organization = EMPTY_ORGANIZATION;
  await app.projects.organize((o) => {
    organization = o;
    return o;
  });
  const metas = await app.listProjects().catch(() => null);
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

export function downloadName(name: string, extension: string): string {
  const base = name.replace(/[\\/:*?"<>|\p{Cc}]+/gu, '-').trim().slice(0, 120) || 'project';
  return `${base}.${extension}`;
}
