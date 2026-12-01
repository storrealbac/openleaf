// Fakes the app plugs in where a real adapter does not fit: the in-app self-test
// (a store that leaves the visitor's projects alone).
// The core's own fakes (@core/application/testing) also export Vitest contract
// suites, so the app does not bundle them.
import type { ProjectMeta, ProjectStorePort, StoredProject } from '@core/application';
import { chatOrder } from '@core/domain';

const copyMap = (m: ReadonlyMap<string, Uint8Array>) => new Map([...m].map(([k, v]) => [k, v.slice()]));

function clone(p: StoredProject): StoredProject {
  return {
    meta: { ...p.meta },
    state: p.state.slice(),
    blobs: copyMap(p.blobs),
    aux: copyMap(p.aux),
    prefetch: [...p.prefetch],
    remote: p.remote ? { ...p.remote } : null,
    access: p.access ?? null,
    compile: { stopOnFirstError: p.compile?.stopOnFirstError === true, draft: p.compile?.draft === true },
    chat: p.chat ? p.chat.slice() : null,
  };
}

/**
 * ProjectStorePort in memory. Copies on the way in and out, like a real store,
 * and like one derives `meta.remoteId` from `remote` on every save. Keeps the
 * chat part with the project and the read marks beside it (M4i), as
 * @lib/storage-local does: a mark moves only forward and outlives the project.
 */
export class MemoryStore implements ProjectStorePort {
  private readonly projects = new Map<string, StoredProject>();
  private readonly marks = new Map<string, { id: string; at: number }>();

  async list(): Promise<ProjectMeta[]> {
    return [...this.projects.values()].map((p) => ({ ...p.meta })).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async load(id: string): Promise<StoredProject | null> {
    const p = this.projects.get(id);
    return p ? clone(p) : null;
  }

  async save(project: StoredProject): Promise<void> {
    const copy = clone(project);
    copy.meta.remoteId = project.remote?.remoteId ?? null;
    this.projects.set(project.meta.id, copy);
  }

  async remove(id: string): Promise<void> {
    this.projects.delete(id);
  }

  async readMark(id: string): Promise<{ id: string; at: number } | null> {
    const mark = this.marks.get(id);
    return mark ? { ...mark } : null;
  }

  async setReadMark(id: string, mark: { id: string; at: number }): Promise<void> {
    const stored = this.marks.get(id);
    if (stored && chatOrder(mark, stored) <= 0) return;
    this.marks.set(id, { id: mark.id, at: mark.at });
  }
}
