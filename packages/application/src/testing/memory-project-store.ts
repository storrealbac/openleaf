import type { ProjectAccess } from '@core/domain';
import type { ProjectMeta, ProjectStorePort, StoredProject } from '../ports/project-store';
import { ownerOf } from '../ports/remote-store';

const copyMap = (m: ReadonlyMap<string, Uint8Array>) => new Map([...m].map(([k, v]) => [k, v.slice()]));

const copyAccess = (a: ProjectAccess): ProjectAccess => ({
  ...a,
  editors: a.editors.map((e) => ({ ...e })),
  removed: a.removed.map((r) => ({ ...r })),
});

function clone(p: StoredProject): StoredProject {
  return {
    // A record saved before remoteId existed lists null.
    meta: { ...p.meta, remoteId: p.meta.remoteId ?? null, ...(p.meta.owner ? { owner: { ...p.meta.owner } } : {}) },
    state: p.state.slice(),
    blobs: copyMap(p.blobs),
    aux: copyMap(p.aux),
    prefetch: [...p.prefetch],
    // A link saved before canEdit existed loads with canEdit true; one saved before M4g with owner null.
    remote: p.remote ? { ...p.remote, canEdit: p.remote.canEdit ?? true, owner: ownerOf(p.remote) } : null,
    // A record saved before M3b has no access field: it loads as null.
    access: p.access ? copyAccess(p.access) : null,
    // A record saved before M4d has no compile field: both choices false.
    compile: { stopOnFirstError: p.compile?.stopOnFirstError === true, draft: p.compile?.draft === true },
    // A record saved before M4i has no chat field: it loads as null.
    chat: p.chat ? p.chat.slice() : null,
  };
}

/** ProjectStorePort in memory. Copies on the way in and out, like a real store would. */
export class MemoryProjectStore implements ProjectStorePort {
  private readonly projects = new Map<string, StoredProject>();
  /** Number of save() calls, for tests of autosave timing. */
  saves = 0;

  async list(): Promise<ProjectMeta[]> {
    return [...this.projects.values()]
      .map((p) => ({ ...p.meta, owner: p.meta.owner ? { ...p.meta.owner } : null }))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async load(id: string): Promise<StoredProject | null> {
    const p = this.projects.get(id);
    return p ? clone(p) : null;
  }

  async save(project: StoredProject): Promise<void> {
    this.saves++;
    const copy = clone(project);
    // The store derives remoteId, owner and canEdit from remote; the caller's are ignored.
    copy.meta = { ...copy.meta, remoteId: copy.remote?.remoteId ?? null, owner: copy.remote?.owner ?? null, canEdit: copy.remote?.canEdit ?? true };
    this.projects.set(project.meta.id, copy);
  }

  async remove(id: string): Promise<void> {
    this.projects.delete(id);
    this.marks.delete(id);
  }

  private readonly marks = new Map<string, { id: string; at: number }>();

  async readMark(id: string): Promise<{ id: string; at: number } | null> {
    const mark = this.marks.get(id);
    return mark ? { ...mark } : null;
  }

  async setReadMark(id: string, mark: { id: string; at: number }): Promise<void> {
    this.marks.set(id, { id: mark.id, at: mark.at });
  }
}
