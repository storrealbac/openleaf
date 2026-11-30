import { detectMainFile, encodeText, normalizePath, type CompilePlan, type Diagnostic, type TextEncoding } from '@core/domain';
import type { CollabState, CompileState, Ports, ProjectRole, ProjectSession, SaveState, SyncState } from '../index';
import { CompilerNetworkError } from '../ports/compiler';
import type { SharePerson, ShareRole } from '../ports/sharing';
import type { ProjectDocument, VersionInfo } from '../ports/project-document';
import type { StoredProject } from '../ports/project-store';
import { runCompile } from './compile-loop';
import { exportEntries, storedProject } from './import-export';
import { RemoteSync, type RemoteLink } from './sync';

/** The plan's timing constants. */
export const COMPILE_DEBOUNCE_MS = 500;
export const AUTOSAVE_DEBOUNCE_MS = 1000;
/** An automatic version at most this often, and only when something changed. */
export const AUTO_VERSION_MS = 600_000;

type Timer = ReturnType<typeof setTimeout>;

const COLLAB_OFF: CollabState = { status: 'off' };
const notYet = (): Error => new Error('not implemented (M3b Task 2)');

/**
 * The message of the warning a compile gives for a text file holding characters
 * its encoding cannot represent (written as "?"). English, like LaTeX's own
 * messages; the UI recognises it with readUnencodable() and shows it translated.
 */
export function unencodableMessage(count: number, encoding: TextEncoding): string {
  return `${count} character${count === 1 ? '' : 's'} cannot be written in ${encoding}, the encoding of this file, and ${count === 1 ? 'was' : 'were'} replaced with "?"`;
}

const UNENCODABLE = /^(\d+) characters? cannot be written in (utf-8|windows-1252), the encoding of this file, and (?:was|were) replaced with "\?"$/;

/** The count and encoding of an unencodableMessage(), or null for any other message. */
export function readUnencodable(message: string): { count: number; encoding: TextEncoding } | null {
  const m = UNENCODABLE.exec(message);
  return m ? { count: Number(m[1]), encoding: m[2] as TextEncoding } : null;
}

/** A warning for a file whose encoding cannot hold some of its characters, at the first such line. */
function unencodableWarning(path: string, text: string, encoding: TextEncoding, count: number): Diagnostic {
  const lines = text.split('\n');
  const index = lines.findIndex((line) => encodeText(line, encoding).unencodable > 0);
  return { severity: 'warning', file: path, line: index >= 0 ? index + 1 : null, message: unencodableMessage(count, encoding) };
}

export async function openSession(ports: Ports, id: string): Promise<ProjectSession> {
  const stored = await ports.store.load(id);
  if (!stored) throw new Error(`project not found: ${id}`);
  const session = new Session(ports, id, ports.documents.decode(stored.state), stored);
  session.startSync();
  return session;
}

/**
 * A project open in the editor. Owns the compile scheduling (debounce, one
 * compile at a time, one follow-up compile for edits made during a compile),
 * autosave (debounced; flushed on close), automatic versions, and the remote
 * sync (sync.ts), which never holds up any of the others.
 */
class Session implements ProjectSession {
  private readonly blobs: Map<string, Uint8Array>;
  private aux: ReadonlyMap<string, Uint8Array>;
  private prefetch: readonly string[];
  /** The remote link every local save writes; the sync service changes it through storeLink. */
  private remote: StoredProject['remote'];
  private readonly sync: RemoteSync;
  private versionTimer: Timer | null = null;
  private changedSinceVersion = false;
  private plan: CompilePlan | undefined;
  private pdf: Uint8Array | null = null;
  private synctex: Uint8Array | null = null;

  private state: CompileState = { status: 'idle' };
  private readonly listeners = new Set<(s: CompileState) => void>();
  private autoCompile = true;
  private compileTimer: Timer | null = null;
  private running: Promise<void> | null = null;
  private rerun = false;
  private engineReady = false;

  private saveTimer: Timer | null = null;
  private dirty = false;
  /** Settles when every save started so far has settled; never rejects. */
  private saving: Promise<void> = Promise.resolve();
  private saveSeq = 0;
  private saveState: SaveState = { status: 'saved' };
  private readonly saveListeners = new Set<(s: SaveState) => void>();

  private closed = false;
  private closing: Promise<void> | null = null;
  private readonly unsubscribe: () => void;

  constructor(
    private readonly ports: Ports,
    readonly id: string,
    readonly document: ProjectDocument,
    stored: StoredProject,
  ) {
    this.blobs = new Map(stored.blobs);
    this.aux = new Map(stored.aux);
    this.prefetch = [...stored.prefetch];
    this.remote = stored.remote ? { ...stored.remote } : null;
    this.sync = new RemoteSync(
      ports,
      {
        document,
        blobs: this.blobs,
        addBlobs: (blobs) => {
          for (const [hash, bytes] of blobs) if (!this.blobs.has(hash)) this.blobs.set(hash, bytes.slice());
        },
        storeLink: (link) => this.storeLink(link),
      },
      this.remote,
    );
    this.unsubscribe = document.onChange((e) => {
      if (e.paths.size === 0 && !e.settings) return;
      this.markDirty();
      this.sync.noteChange();
      this.noteVersionChange();
      if (this.autoCompile) this.scheduleCompile();
    });
  }

  /** Starts the remote sync of a linked project; called once the session is built. */
  startSync(): void {
    this.sync.start();
  }

  getCompileState(): CompileState {
    return this.state;
  }

  onCompileState(listener: (s: CompileState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSaveState(): SaveState {
    return this.saveState;
  }

  onSaveState(listener: (s: SaveState) => void): () => void {
    this.saveListeners.add(listener);
    return () => {
      this.saveListeners.delete(listener);
    };
  }

  // --- remote sync and versions ---

  getSyncState(): SyncState {
    return this.sync.getState();
  }

  onSyncState(listener: (s: SyncState) => void): () => void {
    return this.sync.onState(listener);
  }

  linkToRemote(): Promise<void> {
    return this.sync.linkToRemote();
  }

  unlinkFromRemote(): Promise<void> {
    return this.sync.unlinkFromRemote();
  }

  syncNow(): Promise<void> {
    return this.sync.syncNow();
  }

  createVersion(label?: string): VersionInfo {
    this.assertOpen();
    return this.recordVersion(label);
  }

  // --- collaboration: stubs until M3b Task 2 ---

  getRole(): ProjectRole {
    return 'editor';
  }

  getCollabState(): CollabState {
    return COLLAB_OFF;
  }

  onCollabState(_listener: (s: CollabState) => void): () => void {
    return () => {};
  }

  isShared(): boolean {
    return false;
  }

  enableSharing(): Promise<void> {
    return Promise.reject(notYet());
  }

  people(): Promise<SharePerson[]> {
    return Promise.reject(notYet());
  }

  invite(_email: string, _role: ShareRole): Promise<SharePerson> {
    return Promise.reject(notYet());
  }

  setPersonRole(_personId: string, _role: ShareRole): Promise<SharePerson> {
    return Promise.reject(notYet());
  }

  removePerson(_personId: string): Promise<void> {
    return Promise.reject(notYet());
  }

  async addBinary(path: string, bytes: Uint8Array): Promise<void> {
    this.assertOpen();
    const normalized = normalizePath(path);
    const copy = bytes.slice();
    const hash = await this.ports.crypto.sha256Hex(copy);
    this.assertOpen();
    this.blobs.set(hash, copy);
    this.document.setBinary(normalized, hash, copy.length);
  }

  readBinary(path: string): Uint8Array {
    const entry = this.document.listFiles().get(path);
    if (!entry || entry.kind !== 'binary') throw new Error(`no binary file at ${path}`);
    const bytes = this.blobs.get(entry.hash);
    if (!bytes) throw new Error(`missing content for ${path} (${entry.hash})`);
    return bytes.slice();
  }

  async exportZip(): Promise<Uint8Array> {
    this.assertOpen();
    return this.ports.archive.zip(exportEntries(this.document, this.blobs));
  }

  setAutoCompile(on: boolean): void {
    this.autoCompile = on;
    if (!on && this.compileTimer !== null) {
      clearTimeout(this.compileTimer);
      this.compileTimer = null;
    }
  }

  compileNow(): void {
    if (this.closed) return;
    if (this.compileTimer !== null) {
      clearTimeout(this.compileTimer);
      this.compileTimer = null;
    }
    this.requestCompile();
  }

  async flush(): Promise<void> {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    // save() reaches the store before the first await below: see save().
    if (this.dirty) await this.save();
    await this.saving;
  }

  close(): Promise<void> {
    if (!this.closing) this.closing = this.doClose();
    return this.closing;
  }

  private async doClose(): Promise<void> {
    this.closed = true;
    // The remote never delays close: the sync stops its timers and listeners and drops a run in flight.
    this.sync.close();
    this.listeners.clear();
    this.saveListeners.clear();
    this.unsubscribe();
    if (this.compileTimer !== null) clearTimeout(this.compileTimer);
    this.compileTimer = null;
    this.rerun = false;
    // A version of the changes since the last one; the flush below saves it. A
    // document that cannot record one must not stop close() from saving the changes.
    try {
      if (this.changedSinceVersion) this.recordVersion();
    } catch {
      // The changes are still saved below; only the version is missing.
    }
    if (this.versionTimer !== null) clearTimeout(this.versionTimer);
    this.versionTimer = null;
    try {
      await this.running;
      await this.flush();
    } finally {
      this.document.destroy();
    }
  }

  // --- compile scheduling ---

  private scheduleCompile(): void {
    if (this.compileTimer !== null) clearTimeout(this.compileTimer);
    this.compileTimer = setTimeout(() => {
      this.compileTimer = null;
      this.requestCompile();
    }, COMPILE_DEBOUNCE_MS);
  }

  private requestCompile(): void {
    if (this.closed) return;
    if (this.running) {
      this.rerun = true;
      return;
    }
    this.running = this.compileOnce()
      .catch((error: unknown) => {
        // runCompile never throws; this catches failures reading the project itself.
        const message = error instanceof Error ? error.message : String(error);
        this.emit(this.doneState('latex-error', message, [{ severity: 'error', file: null, line: null, message }]));
      })
      .finally(() => {
        this.running = null;
        const again = this.rerun;
        this.rerun = false;
        // A pending debounce timer will start the next compile itself.
        if (again && !this.closed && this.compileTimer === null) this.requestCompile();
      });
  }

  private async compileOnce(): Promise<void> {
    const settings = this.document.getSettings();
    const files = this.document.listFiles();
    const texts = new Map<string, string>();
    const sources = new Map<string, Uint8Array>();
    // Each text file goes to the engine in its own encoding; characters it cannot hold become "?".
    const warnings: Diagnostic[] = [];
    for (const [path, entry] of files) {
      if (entry.kind === 'text') {
        const text = this.document.readText(path);
        texts.set(path, text);
        const { bytes, unencodable } = encodeText(text, entry.encoding);
        sources.set(path, bytes);
        if (unencodable > 0) warnings.push(unencodableWarning(path, text, entry.encoding, unencodable));
      } else {
        const bytes = this.blobs.get(entry.hash);
        if (bytes) sources.set(path, bytes);
      }
    }

    const configured = texts.get(settings.mainFile);
    const mainFile =
      configured !== undefined && detectMainFile(new Map([[settings.mainFile, configured]])) !== null
        ? settings.mainFile
        : detectMainFile(texts);
    if (mainFile === null) {
      this.emit(this.doneState('no-main-file', ''));
      return;
    }

    if (!this.engineReady) {
      try {
        this.emit({ status: 'loading-engine', loadedBytes: 0, totalBytes: null });
        await this.ports.compiler.warmUp((p) => {
          if (!this.closed) this.emit({ status: 'loading-engine', loadedBytes: p.loadedBytes, totalBytes: p.totalBytes });
        });
        if (this.closed) return;
        this.engineReady = true;
      } catch (error) {
        if (this.closed) return;
        const message = error instanceof Error ? error.message : String(error);
        const network = error instanceof CompilerNetworkError;
        this.emit(
          this.doneState(network ? 'network-error' : 'latex-error', message, network ? [] : [{ severity: 'error', file: null, line: null, message }]),
        );
        return;
      }
    }

    const out = await runCompile({
      compiler: this.ports.compiler,
      engine: settings.engine,
      mainFile,
      sources,
      aux: this.aux,
      prefetch: this.prefetch,
      plan: this.plan,
      previousPdf: this.pdf,
      previousSynctex: this.synctex,
      onPass: (pass, pdf) => this.emit({ status: 'compiling', pass, pdf }),
      isCancelled: () => this.closed,
    });
    if (!out || this.closed) return;

    const auxChanged = out.aux !== this.aux;
    const prefetchChanged = out.prefetch.length !== this.prefetch.length;
    this.aux = out.aux;
    this.plan = out.plan;
    this.prefetch = out.prefetch;
    this.pdf = out.state.pdf;
    this.synctex = out.state.synctex;
    this.emit(
      warnings.length > 0 && out.state.status === 'done'
        ? { ...out.state, diagnostics: [...out.state.diagnostics, ...warnings] }
        : out.state,
    );
    if (auxChanged || prefetchChanged) this.markDirty();
  }

  private doneState(
    outcome: 'latex-error' | 'no-main-file' | 'network-error',
    log: string,
    diagnostics: Extract<CompileState, { status: 'done' }>['diagnostics'] = [],
  ): CompileState {
    return { status: 'done', outcome, pdf: this.pdf, synctex: this.synctex, diagnostics, log, passes: 0, ms: 0 };
  }

  private emit(state: CompileState): void {
    if (this.closed) return;
    this.state = state;
    for (const listener of [...this.listeners]) listener(state);
  }

  // --- versions ---

  private noteVersionChange(): void {
    this.changedSinceVersion = true;
    if (this.versionTimer !== null || this.closed) return;
    this.versionTimer = setTimeout(() => {
      this.versionTimer = null;
      if (this.changedSinceVersion && !this.closed) this.recordVersion();
    }, AUTO_VERSION_MS);
  }

  /** Records a version now; a new one is saved locally and uploaded like any change. */
  private recordVersion(label?: string): VersionInfo {
    const last = this.document.listVersions().at(-1)?.id;
    const version = this.document.createVersion(this.ports.now(), label);
    this.changedSinceVersion = false;
    if (this.versionTimer !== null) clearTimeout(this.versionTimer);
    this.versionTimer = null;
    if (version.id !== last) {
      this.markDirty();
      this.sync.noteChange();
    }
    return version;
  }

  // --- remote link ---

  /** Stores the project with this link at once. Never rejects: a failed local save shows in the save state. */
  private storeLink(link: RemoteLink | null): Promise<void> {
    this.remote = link ? { ...link } : null;
    if (this.closed) return Promise.resolve();
    this.dirty = true;
    return this.save().catch(() => {});
  }

  // --- autosave ---

  private markDirty(): void {
    this.dirty = true;
    if (this.closed) return;
    // An error stays visible until a save succeeds; 'saving' turns into 'unsaved' when it ends.
    if (this.saveState.status === 'saved') this.emitSave({ status: 'unsaved' });
    if (this.saveTimer !== null) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      // A failed autosave keeps the project dirty; the next change or flush() retries.
      this.save().catch(() => {});
    }, AUTOSAVE_DEBOUNCE_MS);
  }

  /**
   * Hands the store a snapshot of the project before returning, even while an
   * earlier save is still running: at page hide no later task may run, so the
   * save must not wait for anything. The store applies overlapping saves in call
   * order, and each snapshot holds every change so far, so only the latest save
   * decides the save state.
   */
  private save(): Promise<void> {
    if (!this.dirty) return this.saving;
    this.dirty = false;
    const seq = ++this.saveSeq;
    this.emitSave({ status: 'saving' });
    let stored: Promise<void>;
    try {
      stored = this.ports.store.save(storedProject(this.ports, this.id, this.document, this.blobs, this.aux, this.prefetch, this.remote));
    } catch (error) {
      stored = Promise.reject(error);
    }
    const done = stored.then(
      () => {
        if (seq === this.saveSeq) this.emitSave(this.dirty ? { status: 'unsaved' } : { status: 'saved' });
        this.sync.noteSaved();
      },
      (error: unknown) => {
        if (seq === this.saveSeq) {
          this.dirty = true;
          this.emitSave(saveError(error));
        }
        // A full local store does not hold up the remote copy.
        this.sync.noteSaved();
        throw error;
      },
    );
    this.saving = Promise.all([this.saving, done.catch(() => {})]).then(() => {});
    return done;
  }

  private emitSave(state: SaveState): void {
    this.saveState = state;
    if (this.closed) return;
    for (const listener of [...this.saveListeners]) listener(state);
  }

  private assertOpen(): void {
    if (this.closed) throw new Error('project session is closed');
  }
}

/** A store rejection named QuotaExceededError (IndexedDB, Cache API, localStorage) means the browser's storage is full. */
function saveError(error: unknown): SaveState {
  const name = typeof error === 'object' && error !== null && 'name' in error ? error.name : null;
  const message = error instanceof Error ? error.message : String(error);
  return { status: 'error', reason: name === 'QuotaExceededError' ? 'storage-full' : 'other', message };
}
