import type { ProjectAccess } from '@core/domain';
import type { ProjectMeta, ProjectStorePort, StoredProject } from '../ports/project-store';

const copyMap = (m: ReadonlyMap<string, Uint8Array>) => new Map([...m].map(([k, v]) => [k, v.slice()]));

const copyAccess = (a: ProjectAccess): ProjectAccess => ({
  ...a,
  editors: a.editors.map((e) => ({ ...e })),
  removed: a.removed.map((r) => ({ ...r })),
});

function clone(p: StoredProject): StoredProject {
  return {
    // A record saved before remoteId existed lists null.
    meta: { ...p.meta, remoteId: p.meta.remoteId ?? null },
    state: p.state.slice(),
    blobs: copyMap(p.blobs),
    aux: copyMap(p.aux),
    prefetch: [...p.prefetch],
    // A link saved before canEdit existed loads with canEdit true.
    remote: p.remote ? { ...p.remote, canEdit: p.remote.canEdit ?? true } : null,
    // A record saved before M3b has no access field: it loads as null.
    access: p.access ? copyAccess(p.access) : null,
    // A record saved before M4d has no compile field: both choices false.
    compile: { stopOnFirstError: p.compile?.stopOnFirstError === true, draft: p.compile?.draft === true },
  };
}

/** ProjectStorePort in memory. Copies on the way in and out, like a real store would. */
export class MemoryProjectStore implements ProjectStorePort {
  private readonly projects = new Map<string, StoredProject>();
  /** Number of save() calls, for tests of autosave timing. */
  saves = 0;

  async list(): Promise<ProjectMeta[]> {
    return [...this.projects.values()]
      .map((p) => ({ ...p.meta }))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async load(id: string): Promise<StoredProject | null> {
    const p = this.projects.get(id);
    return p ? clone(p) : null;
  }

  async save(project: StoredProject): Promise<void> {
    this.saves++;
    const copy = clone(project);
    // The store derives remoteId from remote; a caller's meta.remoteId is ignored.
    copy.meta = { ...copy.meta, remoteId: project.remote?.remoteId ?? null };
    this.projects.set(project.meta.id, copy);
  }

  async remove(id: string): Promise<void> {
    this.projects.delete(id);
  }
}
