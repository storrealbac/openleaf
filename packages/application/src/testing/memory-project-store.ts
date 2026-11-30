import type { ProjectMeta, ProjectStorePort, StoredProject } from '../ports/project-store';

const copyMap = (m: ReadonlyMap<string, Uint8Array>) => new Map([...m].map(([k, v]) => [k, v.slice()]));

function clone(p: StoredProject): StoredProject {
  return {
    meta: { ...p.meta },
    state: p.state.slice(),
    blobs: copyMap(p.blobs),
    aux: copyMap(p.aux),
    prefetch: [...p.prefetch],
    remote: p.remote ? { ...p.remote } : null,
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
    this.projects.set(project.meta.id, clone(project));
  }

  async remove(id: string): Promise<void> {
    this.projects.delete(id);
  }
}
