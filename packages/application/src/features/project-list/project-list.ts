import {
  MAX_LISTED_NAME_LENGTH,
  cutName,
  projectKey,
  withKeyCopied,
  withKeyMoved,
  withProjectForgotten,
  withProjectLeft,
  withProjectRejoined,
  type ListedProject,
  type Organization,
} from '@core/domain';
import type { FinalDriveSync, ProjectList, ProjectListPorts as Ports } from './api';
import type { ProjectDocument } from '../../shared/ports/project-document';
import type { ProjectMeta } from '../../shared/ports/project-store';
import { RemoteAuthError, RemoteNetworkError, RemoteNotFoundError, ownerOf, type RemoteOwner, type RemoteProjectMeta } from '../../shared/ports/remote-store';
import { copyProject } from './copy-project';
import { ReadOnlyProjectError } from '../../shared/errors';
import { MAX_SAVE_ROUNDS, exportEntries, importZip, storedProject } from '../../shared/project-storage/import-export';
import { PROJECT_FILE_EXTENSION, decodeProjectFile } from '../../shared/project-storage/project-file';

/** deleteOrLeave on a project that is not in the trash list: nothing is touched. Or one restored meanwhile: this device's copy stays. */
export class NotInTrashError extends Error {}
/** A project name that cannot be one (projectNameProblem). */
export class ProjectNameError extends Error {}
/** A key that names no project on this device or in the last listing. */
export class UnknownProjectError extends Error {}

/** A project's name: 1 to this many characters (code points), after trimming. Overleaf's limit. */
export const MAX_PROJECT_NAME_LENGTH = 150;

/** Why a name cannot be a project's name, or null when it can (after trimming: 1 to MAX_PROJECT_NAME_LENGTH characters, no control character or line break). */
export function projectNameProblem(name: unknown): string | null {
  if (typeof name !== 'string' || name.trim() === '') return 'a project name cannot be empty';
  if ([...name.trim()].length > MAX_PROJECT_NAME_LENGTH) return `a project name is at most ${MAX_PROJECT_NAME_LENGTH} characters`;
  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(name)) return 'a project name cannot hold control characters or line breaks';
  return null;
}

function cleanName(name: string): string {
  const problem = projectNameProblem(name);
  if (problem) throw new ProjectNameError(problem);
  return name.trim();
}

function mentions(o: Organization, key: string): boolean {
  return Object.hasOwn(o.tagged, key) || o.archived.includes(key) || o.trashed.includes(key);
}

/**
 * A device-only project was saved to Drive: its tags and flags move from its
 * device key to its Drive key. Never rejects (a failure is repaired by the
 * next load(), which moves what is left under a device key of a linked
 * project).
 */
export async function moveProjectKey(ports: Ports, localId: string, remoteId: string): Promise<void> {
  const from = `local:${localId}`;
  try {
    await ports.organization.update((o) => (mentions(o, from) ? withKeyMoved(o, from, `remote:${remoteId}`) : o));
  } catch {
    // Repaired by the next load().
  }
}

/**
 * A project let go of its Drive file, or got another one: its tags and its place in the archive are kept under its new
 * key too. Never rejects (a failure leaves them under the old key only).
 */
export async function copyProjectKey(ports: Ports, from: string, to: string): Promise<void> {
  try {
    await ports.organization.update((o) => withKeyCopied(o, from, to));
  } catch {
    // The project is listed without them; the old key keeps them.
  }
}

/**
 * A Drive project was opened on purpose (its share link, "Open with" from Drive, the picker): if this person had left
 * it, it is listed again. Never rejects (a failure leaves it hidden; opening it again tries again).
 */
export async function rejoinProject(ports: Ports, remoteId: string): Promise<void> {
  const key = `remote:${remoteId}`;
  try {
    await ports.organization.update((o) => withProjectRejoined(o, key));
  } catch {
    // Opening it again repairs it.
  }
}

// --- the merged list ---

/** The project's name in a Drive file's name: the name without the project file's extension. */
function nameOfFile(fileName: string): string {
  return fileName.endsWith(PROJECT_FILE_EXTENSION) ? fileName.slice(0, -PROJECT_FILE_EXTENSION.length) : fileName;
}

/**
 * Who owns a Drive project when neither the listing nor the stored link says
 * (a link stored before M4g, read offline; or an adapter that does not say
 * yet): this account when it may edit the file, someone else when it may only
 * read it (an owner can always edit), with no name. Decided from data the
 * device keeps, so it does not change between online and offline; the link
 * learns the real owner the next time a sync lists or downloads the file.
 */
function ownerOrGuess(known: RemoteOwner | null, canEdit: boolean): RemoteOwner {
  return known ?? { name: '', me: canEdit };
}

/** A stored project's meta as the list uses it, or null for a record too odd to list. */
function readMeta(meta: unknown): ProjectMeta | null {
  if (typeof meta !== 'object' || meta === null) return null;
  const m = meta as Record<string, unknown>;
  if (typeof m.id !== 'string' || m.id === '') return null;
  return {
    id: m.id,
    name: typeof m.name === 'string' ? m.name : '',
    updatedAt: typeof m.updatedAt === 'number' && Number.isFinite(m.updatedAt) ? m.updatedAt : 0,
    sizeBytes: typeof m.sizeBytes === 'number' ? m.sizeBytes : 0,
    remoteId: typeof m.remoteId === 'string' && m.remoteId !== '' ? m.remoteId : null,
    owner: ownerOf(m),
    canEdit: m.canEdit !== false,
  };
}

/** One entry per project: device projects (the newest copy when several are linked to one file), then Drive files not on the device. */
export function mergeProjects(local: readonly ProjectMeta[], remote: readonly RemoteProjectMeta[] | null): ListedProject[] {
  const listed = new Map<string, RemoteProjectMeta>();
  for (const r of remote ?? []) if (typeof r.remoteId === 'string' && r.remoteId !== '' && !listed.has(r.remoteId)) listed.set(r.remoteId, r);
  const linked = new Map<string, ProjectMeta>();
  const out: ListedProject[] = [];
  for (const m of local) {
    if (m.remoteId === null) {
      out.push({ key: projectKey({ localId: m.id, remoteId: null }), localId: m.id, remoteId: null, name: cutName(m.name, MAX_LISTED_NAME_LENGTH), updatedAt: m.updatedAt, owner: null, canEdit: true });
      continue;
    }
    const seen = linked.get(m.remoteId);
    if (!seen || m.updatedAt > seen.updatedAt) linked.set(m.remoteId, m);
  }
  for (const [remoteId, m] of linked) {
    const r = listed.get(remoteId);
    const canEdit = r ? r.canEdit !== false : m.canEdit !== false;
    out.push({
      key: projectKey({ localId: m.id, remoteId }),
      localId: m.id,
      remoteId,
      name: cutName(m.name, MAX_LISTED_NAME_LENGTH),
      updatedAt: Math.max(m.updatedAt, r && Number.isFinite(r.modifiedAt) ? r.modifiedAt : 0),
      owner: ownerOrGuess(ownerOf(r) ?? ownerOf(m), canEdit),
      canEdit,
    });
  }
  for (const [remoteId, r] of listed) {
    if (linked.has(remoteId)) continue;
    const canEdit = r.canEdit !== false;
    out.push({
      key: projectKey({ localId: null, remoteId }),
      localId: null,
      remoteId,
      name: cutName(nameOfFile(typeof r.name === 'string' ? r.name : ''), MAX_LISTED_NAME_LENGTH),
      updatedAt: Number.isFinite(r.modifiedAt) ? r.modifiedAt : 0,
      owner: ownerOrGuess(ownerOf(r), canEdit),
      canEdit,
    });
  }
  return out;
}

type RemoteStatus = 'ok' | 'signed-out' | 'offline' | 'error';

/**
 * App.projects (M4g). See the ProjectList interface in api.ts.
 *
 * load() is the device's list (no project is loaded) and, when signed in,
 * one Drive listing; it never fails for Drive's sake. The other members work
 * on the entry of the newest load() for a key (so "Delete" and "Leave" are what
 * the person saw), else on what the device alone knows.
 */
export class AppProjectList implements ProjectList {
  private last = new Map<string, ListedProject>();
  /** The loads started so far: only the newest one's entries become `last`, as it is the only one shown. */
  private loads = 0;
  /** The loads on their way: for each, the keys deleted or left since it began (Drive may have made its answer before). */
  private readonly running = new Set<Set<string>>();
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly ports: Ports,
    private readonly openRemote: (remoteId: string) => Promise<string>,
    private readonly runFinalSync: FinalDriveSync,
  ) {}

  async load(): Promise<{ projects: readonly ListedProject[]; organization: Organization; remote: RemoteStatus }> {
    const load = ++this.loads;
    const gone = new Set<string>();
    this.running.add(gone);
    try {
      const organizations = this.ports.organization;
      // A device that cannot be read is told at once. What the list shows of it is read again when Drive has answered
      // (seconds later): by then a project may have got its file, which Drive then lists too, or be gone.
      const [, listing] = await Promise.all([this.localMetas(), this.remoteListing()]);
      const local = await this.localMetas();
      let organization = await organizations.load();
      // A device key left behind by a project since saved to Drive (a move that did not finish): moved now.
      const moves = local.filter((m) => m.remoteId !== null && mentions(organization, `local:${m.id}`));
      if (moves.length > 0) {
        organization = await organizations.update((o) => moves.reduce((acc, m) => withKeyMoved(acc, `local:${m.id}`, `remote:${m.remoteId ?? ''}`), o));
      }
      const projects = mergeProjects(local, listing.metas).filter((p) => !gone.has(p.key));
      if (load === this.loads) this.last = new Map(projects.map((p) => [p.key, p]));
      return { projects, organization, remote: listing.status };
    } finally {
      this.running.delete(gone);
    }
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    const off = this.ports.organization.onChange(listener);
    return () => {
      this.listeners.delete(listener);
      off();
    };
  }

  async organize(change: (current: Organization) => Organization): Promise<void> {
    // The port fires onChange (in every tab) when something changed.
    await this.ports.organization.update(change);
  }

  async rename(key: string, name: string): Promise<void> {
    const clean = cleanName(name);
    const entry = await this.entry(key);
    if (!entry.canEdit) throw new ReadOnlyProjectError('only an editor may rename this project');
    // A project in Drive only is fetched first: renaming changes its document.
    const id = entry.localId ?? (await this.openRemote(entry.remoteId ?? ''));
    // Saved against the write counter it loaded, so a tab or another dashboard that saved in between (text, a Drive
    // link) is not reverted: the rename then runs again on what is stored now. A project deleted meanwhile stays deleted.
    for (let round = 1; ; round++) {
      const stored = await this.ports.store.load(id);
      if (!stored) throw new UnknownProjectError(`project not found: ${key}`);
      const doc = this.ports.documents.decode(stored.state);
      try {
        if (doc.getSettings().name === clean) return;
        doc.setSettings({ name: clean });
        const project = storedProject(this.ports, id, doc, stored.blobs, stored.aux, stored.prefetch, stored.remote, stored.access, stored.compile, stored.chat ?? null, stored.linkChosenAt);
        const result = await this.ports.store.save(project, { writes: stored.writes ?? 0 });
        if (result?.status === 'gone') throw new UnknownProjectError(`project not found: ${key}`);
        if (result?.status === 'changed') {
          if (round < MAX_SAVE_ROUNDS) continue;
          throw new Error(`the project kept changing in another tab during ${MAX_SAVE_ROUNDS} attempts to rename it`);
        }
        if (stored.remote) {
          // Drive's copy (its content and its file name) follows in the background, as after an editor closes; never rejects.
          const last = { id, state: doc.encode(), blobs: new Map(stored.blobs), link: stored.remote, access: stored.access, canEdit: stored.remote.canEdit, chat: stored.chat ?? null };
          void this.runFinalSync(last).then(
            () => this.emit(),
            () => this.emit(),
          );
        }
      } finally {
        doc.destroy();
      }
      break;
    }
    this.emit();
  }

  async copy(key: string, name: string): Promise<string> {
    const clean = cleanName(name);
    const entry = await this.entry(key);
    const id = await this.withSource(entry, (doc, blobs) => copyProject(this.ports, doc, blobs, clean));
    this.emit();
    return id;
  }

  async deleteOrLeave(key: string): Promise<'deleted' | 'left'> {
    const organizations = this.ports.organization;
    const local = await this.localMetas();
    // The key as the project has it now: one shown before its project was saved to Drive (in another tab, or in this one
    // after the list was read) still names it by its device id.
    const saved = local.find((m) => m.remoteId !== null && `local:${m.id}` === key);
    const at = saved ? projectKey({ localId: saved.id, remoteId: saved.remoteId }) : key;
    const onDevice = local.filter((m) => projectKey({ localId: m.id, remoteId: m.remoteId }) === at).map((m) => m.id);
    // A restore in another tab (or that the personal sync brings) wins until this device's copy is removed: asked now,
    // and again before each step that this cannot take back.
    const inTrash = () => this.assertInTrash([key, at], onDevice);
    await inTrash();
    const entry = this.last.get(at) ?? mergeProjects(local, null).find((p) => p.key === at);
    // "Deleted" is never said of what was not there to delete.
    if (!entry || (entry.remoteId === null && onDevice.length === 0)) throw new UnknownProjectError(`project not found: ${key}`);
    const mine = entry.owner === null || entry.owner.me;
    /** The Drive files that went to the trash. */
    const files: string[] = [];
    if (mine && entry.remoteId !== null) {
      await this.trashFile(entry.remoteId);
      files.push(entry.remoteId);
    }
    /** A Drive file of this project that is this account's, and not in the trash yet. */
    const another = (m: ProjectMeta | null): string | null => (mine && m !== null && m.remoteId !== null && !files.includes(m.remoteId) && (m.owner?.me ?? m.canEdit) ? m.remoteId : null);
    // Put in Drive since it was listed above ("Save to Google Drive" in another tab, or still running in this one): the
    // delete wins, and the new file goes to Drive's trash with it.
    for (const m of mine ? await this.localMetas() : []) {
      const file = onDevice.includes(m.id) ? another(m) : null;
      if (file === null) continue;
      await inTrash();
      await this.trashFile(file);
      files.push(file);
    }
    for (const id of onDevice) {
      await inTrash();
      // Put in Drive since that listing, in the moment before the removal: the record removed says so.
      const file = another(readMeta(await this.ports.store.remove(id)));
      if (file === null) continue;
      try {
        await this.trashFile(file);
      } catch (error) {
        // Not the error of a delete that removed nothing: the file is all that is left, and the trash list has it.
        throw new Error(`the project was saved to Google Drive while it was deleted, and its file could not be moved to the trash: ${key}`, { cause: error });
      }
      files.push(file);
    }
    // Only after the rest succeeded. A project left is remembered as left (it is still shared with this account in
    // Drive, so the next listing would bring it back); one of this device only is forgotten. One deleted in Drive keeps
    // its place in the trash list and its tags, under its Drive key: no list shows it here any more, and the personal
    // sync takes a key that left the trash for a restore, so it would become active on another computer that still has
    // a copy in its trash.
    const file = files.at(-1);
    const inDrive = file === undefined ? null : `remote:${file}`;
    if (!mine) await organizations.update((o) => withProjectLeft(key === at ? o : withProjectForgotten(o, key), at));
    else if (inDrive === null) await organizations.update((o) => withProjectForgotten(o, key));
    else if (key.startsWith('local:')) await organizations.update((o) => withKeyMoved(o, key, inDrive));
    for (const name of [key, at, ...(inDrive === null ? [] : [inDrive])]) {
      this.last.delete(name);
      for (const gone of this.running) gone.add(name);
    }
    this.emit();
    return mine ? 'deleted' : 'left';
  }

  /** Rejects unless the project is in the trash list under one of these keys, or under the Drive key its records (`ids`) have by now. */
  private async assertInTrash(keys: readonly string[], ids: readonly string[]): Promise<void> {
    const { trashed } = await this.ports.organization.load();
    if (keys.some((key) => trashed.includes(key))) return;
    // Read after the organization: a key moves to the Drive key only once the link it moves for is stored.
    const moved = (await this.localMetas()).some((m) => ids.includes(m.id) && m.remoteId !== null && trashed.includes(`remote:${m.remoteId}`));
    if (!moved) throw new NotInTrashError(`only a project in the trash list can be deleted or left: ${keys[0] ?? ''}`);
  }

  /** To Drive's trash, never a delete. Any failure but "not there any more" is passed on: the caller removes nothing then. */
  private async trashFile(remoteId: string): Promise<void> {
    try {
      await this.ports.remote.trash(remoteId);
    } catch (error) {
      if (!(error instanceof RemoteNotFoundError)) throw error;
    }
  }

  async exportZip(key: string): Promise<{ name: string; bytes: Uint8Array }> {
    const entry = await this.entry(key);
    return this.withSource(entry, async (doc, blobs) => ({ name: doc.getSettings().name, bytes: await this.ports.archive.zip(exportEntries(doc, blobs)) }));
  }

  async createFromTemplate(name: string, zip: Uint8Array): Promise<string> {
    const { id } = await importZip(this.ports, cleanName(name), zip);
    this.emit();
    return id;
  }

  /** Something in the list changed outside the organization (a project added, renamed, removed). */
  emit(): void {
    for (const l of [...this.listeners]) l();
  }

  // --- internals ---

  /** The device's projects; a record too odd to list is left out, never failing the list. */
  private async localMetas(): Promise<ProjectMeta[]> {
    const out: ProjectMeta[] = [];
    for (const meta of await this.ports.store.list()) {
      const m = readMeta(meta);
      if (m) out.push(m);
    }
    return out;
  }

  /** One Drive listing, when signed in. Never rejects. */
  private async remoteListing(): Promise<{ metas: readonly RemoteProjectMeta[] | null; status: RemoteStatus }> {
    if (this.ports.auth.token() === null) return { metas: null, status: 'signed-out' };
    try {
      const metas = await this.ports.remote.list();
      return { metas: Array.isArray(metas) ? metas.filter((m) => typeof m === 'object' && m !== null) : [], status: 'ok' };
    } catch (error) {
      if (error instanceof RemoteAuthError) return { metas: null, status: 'signed-out' };
      if (error instanceof RemoteNetworkError) return { metas: null, status: 'offline' };
      return { metas: null, status: 'error' };
    }
  }

  /** The entry for a key: from the last load(), else from the device alone. */
  private async entry(key: string): Promise<ListedProject> {
    const known = this.last.get(key) ?? mergeProjects(await this.localMetas(), null).find((p) => p.key === key);
    if (!known) throw new UnknownProjectError(`project not found: ${key}`);
    return known;
  }

  /** Runs `use` on the project's document and blobs, read from the device, or downloaded when the project is in Drive only (nothing stored). */
  private async withSource<T>(entry: ListedProject, use: (doc: ProjectDocument, blobs: ReadonlyMap<string, Uint8Array>) => Promise<T>): Promise<T> {
    let state: Uint8Array;
    let blobs: ReadonlyMap<string, Uint8Array>;
    if (entry.localId !== null) {
      const stored = await this.ports.store.load(entry.localId);
      if (!stored) throw new UnknownProjectError(`project not found: ${entry.key}`);
      ({ state, blobs } = stored);
    } else {
      const { bytes } = await this.ports.remote.download(entry.remoteId ?? '');
      ({ state, blobs } = await decodeProjectFile(this.ports, bytes));
    }
    const doc = this.ports.documents.decode(state);
    try {
      return await use(doc, blobs);
    } finally {
      doc.destroy();
    }
  }
}
