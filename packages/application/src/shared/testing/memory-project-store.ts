import type { ProjectAccess } from '@core/domain';
import { supersededAnswer, uncountedWrites, type ProjectMeta, type ProjectStorePort, type SaveCheck, type SaveResult, type StoredProject } from '../ports/project-store';
import { ownerOf } from '../ports/remote-store';

const copyMap = (m: ReadonlyMap<string, Uint8Array>) => new Map([...m].map(([k, v]) => [k, v.slice()]));

const copyAccess = (a: ProjectAccess): ProjectAccess => ({
  ...a,
  editors: a.editors.map((e) => ({ ...e })),
  removed: a.removed.map((r) => ({ ...r })),
});

const writesOf = (p: StoredProject): number => p.writes ?? uncountedWrites(p.meta.updatedAt);

function clone(p: StoredProject): StoredProject {
  return {
    meta: { ...p.meta, remoteId: p.meta.remoteId ?? null, ...(p.meta.owner ? { owner: { ...p.meta.owner } } : {}) },
    state: p.state.slice(),
    blobs: copyMap(p.blobs),
    aux: copyMap(p.aux),
    prefetch: [...p.prefetch],
    remote: p.remote ? { ...p.remote, canEdit: p.remote.canEdit ?? true, owner: ownerOf(p.remote) } : null,
    access: p.access ? copyAccess(p.access) : null,
    compile: { stopOnFirstError: p.compile?.stopOnFirstError === true, draft: p.compile?.draft === true },
    chat: p.chat ? p.chat.slice() : null,
    ...(p.linkChosenAt ? { linkChosenAt: p.linkChosenAt } : {}),
    writes: writesOf(p),
  };
}

export class MemoryProjectStore implements ProjectStorePort {
  private readonly projects = new Map<string, StoredProject>();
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

  private waiting: { project: StoredProject; check: SaveCheck; answer: (result: SaveResult) => void }[] = [];
  private readsHeld = 0;
  reading: Promise<void> = Promise.resolve();
  private onReading: () => void = () => {};

  holdNextRead(): void {
    this.readsHeld++;
    this.reading = new Promise<void>((resolve) => {
      this.onReading = resolve;
    });
  }

  releaseRead(): void {
    for (const { project, check, answer } of this.waiting.splice(0)) answer(this.take(project, check));
  }

  async save(project: StoredProject, check?: SaveCheck): Promise<SaveResult> {
    this.saves++;
    if (check && !check.urgent && this.readsHeld > 0) {
      this.readsHeld--;
      this.onReading();
      return new Promise((answer) => {
        this.waiting.push({ project: clone(project), check, answer });
      });
    }
    return this.take(project, check);
  }

  private take(project: StoredProject, check?: SaveCheck): SaveResult {
    const stored = this.projects.get(project.meta.id);
    if (check && !check.urgent) {
      if (!stored) return { status: 'gone' };
      if (writesOf(stored) !== check.writes) return { status: 'changed', writes: writesOf(stored) };
    }
    const copy = clone(project);
    copy.meta = { ...copy.meta, remoteId: copy.remote?.remoteId ?? null, owner: copy.remote?.owner ?? null, canEdit: copy.remote?.canEdit ?? true };
    this.counter = Math.max(this.counter, stored?.writes ?? 0) + 1;
    copy.writes = this.counter;
    if (check?.urgent) this.supersede(project.meta.id, check, stored ? writesOf(stored) : null, copy.writes);
    if (!check?.urgent || (stored && writesOf(stored) === check.writes)) {
      this.projects.set(project.meta.id, copy);
      return { status: 'saved', writes: copy.writes };
    }
    if (stored) copy.blobs = new Map([...copyMap(stored.blobs), ...copy.blobs]);
    this.projects.set(project.meta.id, copy);
    return { status: 'saved', writes: copy.writes, overwritten: stored ? { ...clone(stored), blobs: new Map() } : null };
  }

  private supersede(id: string, urgent: SaveCheck, replaced: number | null, writes: number): void {
    const same = this.waiting.filter((w) => w.project.meta.id === id && urgent.writer !== undefined && w.check.writer === urgent.writer);
    this.waiting = this.waiting.filter((w) => !same.includes(w));
    for (const { check, answer } of same) answer(supersededAnswer(check.writes, replaced, writes));
  }

  async addLinked(project: StoredProject): Promise<string> {
    const others = [...this.projects.values()].filter((p) => p.meta.id !== project.meta.id && project.remote && p.remote?.remoteId === project.remote.remoteId);
    const holder = others.sort((a, b) => b.meta.updatedAt - a.meta.updatedAt)[0];
    if (holder) return holder.meta.id;
    await this.save(project);
    return project.meta.id;
  }

  saveBeforeCounters(project: StoredProject): void {
    const copy = clone(project);
    delete copy.writes;
    delete copy.linkChosenAt;
    copy.meta = { ...copy.meta, remoteId: copy.remote?.remoteId ?? null, owner: copy.remote?.owner ?? null, canEdit: copy.remote?.canEdit ?? true };
    this.projects.set(project.meta.id, copy);
  }

  private counter = 0;

  async remove(id: string): Promise<ProjectMeta | void> {
    const removed = this.projects.get(id);
    this.projects.delete(id);
    this.marks.delete(id);
    if (removed) return clone(removed).meta;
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
