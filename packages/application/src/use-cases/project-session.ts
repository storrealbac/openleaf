import { detectMainFile, normalizePath, type CompilePlan } from '@core/domain';
import type { CompileState, Ports, ProjectSession, SaveState } from '../index';
import { CompilerNetworkError } from '../ports/compiler';
import type { ProjectDocument } from '../ports/project-document';
import type { StoredProject } from '../ports/project-store';
import { runCompile } from './compile-loop';
import { exportEntries, storedProject } from './import-export';

/** The plan's timing constants. */
export const COMPILE_DEBOUNCE_MS = 500;
export const AUTOSAVE_DEBOUNCE_MS = 1000;

const encoder = new TextEncoder();
type Timer = ReturnType<typeof setTimeout>;

export async function openSession(ports: Ports, id: string): Promise<ProjectSession> {
  const stored = await ports.store.load(id);
  if (!stored) throw new Error(`project not found: ${id}`);
  return new Session(ports, id, ports.documents.decode(stored.state), stored);
}

/**
 * A project open in the editor. Owns the compile scheduling (debounce, one
 * compile at a time, one follow-up compile for edits made during a compile)
 * and autosave (debounced; flushed on close).
 */
class Session implements ProjectSession {
  private readonly blobs: Map<string, Uint8Array>;
  private aux: ReadonlyMap<string, Uint8Array>;
  private prefetch: readonly string[];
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
  private saving: Promise<void> = Promise.resolve();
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
    this.unsubscribe = document.onChange((e) => {
      if (e.paths.size === 0 && !e.settings) return;
      this.markDirty();
      if (this.autoCompile) this.scheduleCompile();
    });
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
    if (this.dirty) await this.save();
    else await this.saving;
  }

  close(): Promise<void> {
    if (!this.closing) this.closing = this.doClose();
    return this.closing;
  }

  private async doClose(): Promise<void> {
    this.closed = true;
    this.listeners.clear();
    this.saveListeners.clear();
    this.unsubscribe();
    if (this.compileTimer !== null) clearTimeout(this.compileTimer);
    this.compileTimer = null;
    this.rerun = false;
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
    for (const [path, entry] of files) {
      if (entry.kind === 'text') {
        const text = this.document.readText(path);
        texts.set(path, text);
        sources.set(path, encoder.encode(text));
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
    this.emit(out.state);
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

  private save(): Promise<void> {
    const run = async () => {
      if (!this.dirty) return;
      this.dirty = false;
      this.emitSave({ status: 'saving' });
      const project = storedProject(this.ports, this.id, this.document, this.blobs, this.aux, this.prefetch);
      try {
        await this.ports.store.save(project);
      } catch (error) {
        this.dirty = true;
        this.emitSave(saveError(error));
        throw error;
      }
      this.emitSave(this.dirty ? { status: 'unsaved' } : { status: 'saved' });
    };
    const next = this.saving.then(run, run);
    this.saving = next.catch(() => {});
    return next;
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
