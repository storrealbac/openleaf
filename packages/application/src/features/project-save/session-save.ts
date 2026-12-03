import { mergeAccess, type ProjectAccess } from '@core/domain';
import type { SaveState } from './api';
import type { RemoteLink } from '../drive-sync/api';
import { ProjectDeletedError } from '../../shared/errors';
import type { ProjectStorePort, StoredProject } from '../../shared/ports/project-store';
import { MAX_SAVE_ROUNDS } from '../../shared/project-storage/import-export';

export const AUTOSAVE_DEBOUNCE_MS = 1000;

type Timer = ReturnType<typeof setTimeout>;

export interface SaveHost {
  readonly id: string;
  readonly store: ProjectStorePort;
  now(): number;
  stored(remote: RemoteLink | null, linkChosenAt: number): StoredProject;
  access(): ProjectAccess | null;
  link(): RemoteLink | null;
  absorbed(stored: StoredProject, kept: RemoteLink | null, moved: boolean): void;
  saved(): void;
  keyMoved(from: RemoteLink | null, to: RemoteLink | null): Promise<void>;
  closed(): boolean;
}

export class SessionSave {
  private remote: StoredProject['remote'];
  private linkChosenAt: number;
  private linkBeganAt = 0;
  private saveTimer: Timer | null = null;
  private dirty = false;
  private saving: Promise<void> = Promise.resolve();
  private saveSeq = 0;
  private writes: number;
  private wrote: number | null = null;
  private writing: Promise<void> = Promise.resolve();
  private erased: LinkChoice | null = null;
  private urgentAnswers: Promise<void> = Promise.resolve();
  private nextSave: Promise<void> | null = null;
  private snapshots = 0;
  private unanswered: number | null = null;
  private readonly writer = Symbol('project session');
  private saveState: SaveState = { status: 'saved' };
  private refusedSave = false;
  private readonly saveListeners = new Set<(s: SaveState) => void>();

  constructor(
    private readonly host: SaveHost,
    stored: StoredProject,
  ) {
    this.remote = stored.remote ? { ...stored.remote } : null;
    this.linkChosenAt = stored.linkChosenAt ?? 0;
    this.writes = stored.writes ?? 0;
  }

  getState(): SaveState {
    return this.saveState;
  }

  hasRefused(): boolean {
    return this.refusedSave;
  }

  onState(listener: (s: SaveState) => void): () => void {
    this.saveListeners.add(listener);
    return () => {
      this.saveListeners.delete(listener);
    };
  }

  clearListeners(): void {
    this.saveListeners.clear();
  }

  storedRemote(): StoredProject['remote'] {
    return this.remote;
  }

  isDirty(): boolean {
    return this.dirty;
  }

  saveChanged(): Promise<void> {
    this.dirty = true;
    return this.save();
  }

  storeAccess(): Promise<void> {
    const run = this.writing.then(async () => {
      for (let round = 1; round <= MAX_SAVE_ROUNDS; round++) {
        const access = this.host.access();
        const stored = await this.host.store.load(this.host.id);
        if (!access || !stored || stored.remote?.remoteId !== this.host.link()?.remoteId) return;
        const result = await this.host.store.save({ ...stored, access: stored.access ? mergeAccess(stored.access, access) : access }, { writes: stored.writes ?? 0 });
        if (result?.status === 'saved' && (stored.writes ?? 0) === this.writes) this.writes = this.wrote = result.writes;
        if (result?.status !== 'changed') return;
      }
      throw new Error('the project kept changing in another tab');
    });
    this.writing = run.catch(() => {
      if (!this.host.closed()) this.markDirty();
    });
    return this.writing;
  }

  async flush(): Promise<void> {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (this.dirty || this.unanswered === this.snapshots) await this.saveUrgent();
    await this.saving;
  }

  storeLink(link: RemoteLink | null): Promise<void> {
    const before = this.remote;
    this.remote = link ? { ...link } : null;
    if (!link) this.linkChosenAt = laterChoice(this.host.now(), this.linkChosenAt);
    const keyFollows = () => this.host.keyMoved(before, link);
    if (this.host.closed()) return keyFollows();
    this.dirty = true;
    return this.save().catch(() => {}).then(keyFollows);
  }

  async storedLink(): Promise<RemoteLink | null> {
    this.linkBeganAt = this.linkChosenAt;
    let stored: StoredProject | null;
    try {
      stored = await this.host.store.load(this.host.id);
    } catch {
      return null;
    }
    if (!stored) throw projectDeleted(this.host.id);
    const { remote, at } = choiceOf(stored);
    this.linkBeganAt = Math.max(this.linkChosenAt, at);
    if (!remote || at < this.linkChosenAt) return null;
    if (remote.remoteId !== this.remote?.remoteId) {
      this.remote = { ...remote };
      this.linkChosenAt = at;
    }
    return remote;
  }

  async claimLink(link: RemoteLink, known: string | null): Promise<RemoteLink | null> {
    const start: { remote: RemoteLink | null } = { remote: this.remote };
    const run = this.writing.then(() => this.claimStored(link, known, start));
    this.writing = run.then(
      () => {},
      () => {},
    );
    const stored = run.then(
      () => {},
      (error: unknown) => {
        if (!(error instanceof ProjectDeletedError)) throw error;
      },
    );
    if (this.host.closed()) stored.catch(() => {});
    else this.track(stored).catch(() => {});
    let failure: unknown = null;
    const claim = await run.catch((error: unknown) => {
      failure = error;
      return null;
    });
    if (claim) return claim.kept;
    if (this.remote?.remoteId === link.remoteId) this.remote = start.remote ? { ...start.remote } : null;
    const record = await this.host.store.load(this.host.id).catch(() => null);
    if (record?.remote?.remoteId !== link.remoteId) throw failure ?? new Error('the Drive link could not be stored on this device');
    this.remote = { ...record.remote };
    if (!this.host.closed()) {
      this.linkChosenAt = laterChoice(this.host.now(), this.linkChosenAt, record.linkChosenAt ?? 0);
      this.dirty = true;
      this.save().catch(() => {});
    }
    await this.host.keyMoved(start.remote, link);
    return link;
  }

  private async claimStored(link: RemoteLink, known: string | null, start: { remote: RemoteLink | null }): Promise<{ kept: RemoteLink | null } | null> {
    start.remote = this.remote;
    for (let round = 1; round <= MAX_SAVE_ROUNDS; round++) {
      const stored = await this.host.store.load(this.host.id);
      await this.urgentAnswers;
      if (!stored) throw projectDeleted(this.host.id);
      const theirs = choiceOf(stored);
      const last = this.erased && this.erased.at > theirs.at ? this.erased : theirs;
      const stays = last.remote
        ? last.remote.remoteId !== link.remoteId && last.remote.remoteId !== known && last.at >= this.linkBeganAt
        : last.at > this.linkBeganAt;
      if (stays && last === theirs) {
        this.remote = theirs.remote;
        this.linkChosenAt = theirs.at;
        return { kept: theirs.remote && { ...theirs.remote } };
      }
      const target: LinkChoice = stays ? last : { remote: link, at: laterChoice(this.host.now(), this.linkChosenAt, last.at) };
      let result: Awaited<ReturnType<typeof this.host.store.save>>;
      this.remote = target.remote && { ...target.remote };
      if (this.host.closed()) {
        const access = stays && target.remote ? stored.access : null;
        result = await this.host.store.save({ ...stored, remote: target.remote && { ...target.remote }, access, linkChosenAt: target.at }, { writes: stored.writes ?? 0, writer: this.writer });
        if (result?.status === 'saved' && (stored.writes ?? 0) === this.writes) this.writes = this.wrote = result.writes;
      } else {
        result = await this.saveWithLink(stored, target);
      }
      if (result?.status === 'changed') continue;
      if (result?.status === 'gone') throw projectDeleted(this.host.id);
      this.linkChosenAt = target.at;
      if (target.remote) await this.host.keyMoved(start.remote, target.remote);
      return { kept: target.remote && { ...target.remote } };
    }
    return null;
  }

  private async saveWithLink(stored: StoredProject, link: LinkChoice): Promise<Awaited<ReturnType<typeof this.host.store.save>>> {
    const wasDirty = this.dirty;
    if ((stored.writes ?? 0) !== this.writes) {
      this.absorb({ ...stored, access: null });
      this.writes = stored.writes ?? 0;
    }
    this.remote = link.remote && { ...link.remote };
    this.dirty = false;
    const taken = this.snapshots + 1;
    let result: Awaited<ReturnType<typeof this.host.store.save>>;
    try {
      const issued = this.host.store.save(this.snapshot(link.at), { writes: this.writes, writer: this.writer });
      if (wasDirty) this.unanswered = taken;
      result = await issued;
    } catch (error) {
      if (taken === this.snapshots && wasDirty) this.dirty = true;
      throw error;
    } finally {
      this.unanswered = null;
    }
    if (result?.status === 'saved') this.writes = this.wrote = result.writes;
    else if (result && wasDirty) this.dirty = true;
    return result;
  }

  markDirty(): void {
    this.dirty = true;
    if (this.host.closed()) return;
    if (this.saveState.status === 'saved') this.emitSave({ status: 'unsaved' });
    if (this.saveTimer !== null) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.save().catch(() => {});
    }, AUTOSAVE_DEBOUNCE_MS);
  }

  save(): Promise<void> {
    if (!this.dirty) return this.saving;
    if (this.nextSave) return this.nextSave;
    const run = this.writing.then(() => {
      this.nextSave = null;
      return this.saveChecked();
    });
    this.writing = run.catch(() => {});
    this.nextSave = this.track(run);
    return this.nextSave;
  }

  private saveUrgent(): Promise<void> {
    this.dirty = false;
    const taken = this.snapshots + 1;
    const chosenAt = this.linkChosenAt;
    let issued: ReturnType<typeof this.host.store.save>;
    try {
      issued = this.host.store.save(this.snapshot(), { writes: this.writes, urgent: true, writer: this.writer });
    } catch (error) {
      issued = Promise.reject(error);
    }
    let erased: LinkChoice | null = null;
    const answered = issued.then(
      (result) => {
        if (result?.status !== 'saved') return;
        const replaced = result.overwritten;
        if (!replaced || (replaced.linkChosenAt ?? 0) <= this.linkChosenAt) return;
        erased = this.erased = choiceOf(replaced);
      },
      () => {},
    );
    this.urgentAnswers = Promise.all([this.urgentAnswers, answered]).then(() => {});
    const run = this.writing.then(
      () => issued,
      () => issued,
    ).then(
      async (result) => {
        if (erased && this.erased === erased) this.erased = null;
        if (!result || result.status !== 'saved') return;
        const own = this.wrote;
        this.writes = this.wrote = result.writes;
        if (!result.overwritten || result.overwritten.writes === own) {
          if (this.linkChosenAt <= chosenAt) return;
          this.dirty = true;
          await this.saveChecked();
          return;
        }
        this.absorb(result.overwritten);
        await this.mergeStored();
        this.dirty = true;
        await this.saveChecked();
      },
      (error: unknown) => {
        if (taken === this.snapshots) this.dirty = true;
        throw error;
      },
    );
    this.writing = run.catch(() => {});
    return this.track(run);
  }

  private async saveChecked(): Promise<void> {
    for (let round = 1; this.dirty; round++) {
      this.dirty = false;
      const taken = this.snapshots + 1;
      let result: Awaited<ReturnType<typeof this.host.store.save>>;
      try {
        const issued = this.host.store.save(this.snapshot(), { writes: this.writes, writer: this.writer });
        this.unanswered = taken;
        result = await issued;
      } catch (error) {
        if (taken === this.snapshots) this.dirty = true;
        throw error;
      } finally {
        this.unanswered = null;
      }
      if (!result) return;
      if (result.status === 'saved') {
        this.writes = this.wrote = result.writes;
        return;
      }
      this.dirty = true;
      if (result.status === 'gone' || !(await this.mergeStored())) {
        await this.putBack();
        return;
      }
      if (round >= MAX_SAVE_ROUNDS) throw new Error(`the project kept changing in another tab during ${MAX_SAVE_ROUNDS} saves; the next change saves it again`);
    }
  }

  private async mergeStored(): Promise<boolean> {
    const stored = await this.host.store.load(this.host.id);
    if (!stored) return false;
    this.absorb(stored);
    this.writes = stored.writes ?? 0;
    return true;
  }

  private absorb(stored: StoredProject): void {
    const kept = keptLink({ remote: this.remote, at: this.linkChosenAt }, choiceOf(stored));
    const moved = kept.remote?.remoteId !== this.remote?.remoteId;
    this.remote = kept.remote;
    this.linkChosenAt = kept.at;
    this.host.absorbed(stored, kept.remote, moved);
  }

  private async putBack(): Promise<void> {
    this.dirty = false;
    const taken = this.snapshots + 1;
    try {
      const result = await this.host.store.save(this.snapshot());
      if (result?.status === 'saved') this.writes = this.wrote = result.writes;
    } catch (error) {
      if (taken === this.snapshots) this.dirty = true;
      throw error;
    }
  }

  private snapshot(linkChosenAt = this.linkChosenAt): StoredProject {
    this.snapshots++;
    return this.host.stored(this.remote, linkChosenAt);
  }

  private track(run: Promise<void>): Promise<void> {
    const seq = ++this.saveSeq;
    this.emitSave({ status: 'saving' });
    const done = run.then(
      () => {
        if (!this.dirty) this.refusedSave = false;
        if (seq === this.saveSeq) this.emitSave(this.dirty ? { status: 'unsaved' } : { status: 'saved' });
        this.host.saved();
      },
      (error: unknown) => {
        this.refusedSave = true;
        if (seq === this.saveSeq) this.emitSave(saveError(error));
        this.host.saved();
        throw error;
      },
    );
    this.saving = Promise.all([this.saving, done.catch(() => {})]).then(() => {});
    return done;
  }

  private emitSave(state: SaveState): void {
    this.saveState = state;
    if (this.host.closed()) return;
    for (const listener of [...this.saveListeners]) listener(state);
  }
}

interface LinkChoice {
  remote: RemoteLink | null;
  at: number;
}

function projectDeleted(id: string): ProjectDeletedError {
  return new ProjectDeletedError(`the project was deleted from this device: ${id}`);
}

function choiceOf(stored: StoredProject): LinkChoice {
  return { remote: stored.remote ? { ...stored.remote } : null, at: stored.linkChosenAt ?? 0 };
}

function laterChoice(now: number, ...known: readonly number[]): number {
  return Math.max(now, ...known.map((at) => at + 1));
}

function keptLink(mine: LinkChoice, theirs: LinkChoice): LinkChoice {
  const at = Math.max(mine.at, theirs.at);
  if (mine.remote && theirs.remote?.remoteId === mine.remote.remoteId) {
    return { remote: theirs.remote.syncedAt > mine.remote.syncedAt ? theirs.remote : mine.remote, at };
  }
  if (mine.at !== theirs.at) return mine.at > theirs.at ? mine : theirs;
  return mine.remote || !theirs.remote ? mine : theirs;
}

function saveError(error: unknown): SaveState {
  const name = typeof error === 'object' && error !== null && 'name' in error ? error.name : null;
  const message = error instanceof Error ? error.message : String(error);
  return { status: 'error', reason: name === 'QuotaExceededError' ? 'storage-full' : 'other', message };
}
