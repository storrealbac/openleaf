import { detectMainFile, encodeText, type CompilePlan, type Diagnostic, type TextEncoding } from '@core/domain';
import type { CompileChoices, CompileState } from './api';
import { abortable } from './abortable';
import { CompilerNetworkError, type CompilerPort } from './compiler-port';
import { runCompile } from './compile-loop';
import type { ProjectDocument } from '../../shared/ports/project-document';

export const COMPILE_DEBOUNCE_MS = 500;

type Timer = ReturnType<typeof setTimeout>;

export function mainFileOf(configured: string, texts: ReadonlyMap<string, string>): string | null {
  const text = texts.get(configured);
  return text !== undefined && detectMainFile(new Map([[configured, text]])) !== null ? configured : detectMainFile(texts);
}

export function unencodableMessage(count: number, encoding: TextEncoding): string {
  return `${count} character${count === 1 ? '' : 's'} cannot be written in ${encoding}, the encoding of this file, and ${count === 1 ? 'was' : 'were'} replaced with "?"`;
}

const UNENCODABLE = /^(\d+) characters? cannot be written in (utf-8|windows-1252), the encoding of this file, and (?:was|were) replaced with "\?"$/;

export function readUnencodable(message: string): { count: number; encoding: TextEncoding } | null {
  const m = UNENCODABLE.exec(message);
  return m ? { count: Number(m[1]), encoding: m[2] as TextEncoding } : null;
}

function unencodableWarning(path: string, text: string, encoding: TextEncoding, count: number): Diagnostic {
  const lines = text.split('\n');
  const index = lines.findIndex((line) => encodeText(line, encoding).unencodable > 0);
  return { severity: 'warning', file: path, line: index >= 0 ? index + 1 : null, message: unencodableMessage(count, encoding) };
}

function compileSettingsKey(document: ProjectDocument): string {
  const { name, mainFile, engine } = document.getSettings();
  return JSON.stringify([name, mainFile, engine]);
}

export interface CompileHost {
  readonly document: ProjectDocument;
  readonly compiler: CompilerPort;
  blob(hash: string): Uint8Array | undefined;
  shown(pdf: Uint8Array | null, synctex: Uint8Array | null, mainFile: string): void;
  outputsChanged(): void;
  choicesChanged(): void;
  closed(): boolean;
  assertOpen(): void;
}

export interface CompileStored {
  aux?: ReadonlyMap<string, Uint8Array>;
  prefetch?: readonly string[];
  compile?: Partial<CompileChoices>;
}

export class SessionCompile {
  private aux: ReadonlyMap<string, Uint8Array>;
  private prefetch: readonly string[];
  private plan: CompilePlan | undefined;
  private pdf: Uint8Array | null = null;
  private synctex: Uint8Array | null = null;
  private choices: CompileChoices;
  private state: CompileState = { status: 'idle' };
  private readonly listeners = new Set<(s: CompileState) => void>();
  private autoCompile = true;
  private compileTimer: Timer | null = null;
  private running: Promise<void> | null = null;
  private cancel: AbortController | null = null;
  private rerun = false;
  private engineReady = false;
  private compiledSettings: string;

  constructor(
    private readonly host: CompileHost,
    stored: CompileStored,
  ) {
    this.aux = new Map(stored.aux);
    this.prefetch = [...(stored.prefetch ?? [])];
    this.choices = { stopOnFirstError: stored.compile?.stopOnFirstError === true, draft: stored.compile?.draft === true };
    this.compiledSettings = compileSettingsKey(host.document);
  }

  stored(): { aux: ReadonlyMap<string, Uint8Array>; prefetch: readonly string[]; choices: CompileChoices } {
    return { aux: this.aux, prefetch: this.prefetch, choices: this.choices };
  }

  documentChanged(paths: number): void {
    const settings = compileSettingsKey(this.host.document);
    const compiles = paths > 0 || settings !== this.compiledSettings;
    this.compiledSettings = settings;
    if (this.autoCompile && compiles) this.scheduleCompile();
  }

  blobArrived(): void {
    if (this.autoCompile) this.scheduleCompile();
  }

  getState(): CompileState {
    return this.state;
  }

  onState(listener: (s: CompileState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getChoices(): CompileChoices {
    return { ...this.choices };
  }

  setChoices(patch: Partial<CompileChoices>): void {
    this.host.assertOpen();
    const next: CompileChoices = {
      stopOnFirstError: patch.stopOnFirstError ?? this.choices.stopOnFirstError,
      draft: patch.draft ?? this.choices.draft,
    };
    if (next.stopOnFirstError === this.choices.stopOnFirstError && next.draft === this.choices.draft) return;
    this.choices = next;
    this.host.choicesChanged();
    this.compileNow();
  }

  setAutoCompile(on: boolean): void {
    this.autoCompile = on;
    if (!on && this.compileTimer !== null) {
      clearTimeout(this.compileTimer);
      this.compileTimer = null;
    }
  }

  compileNow(): void {
    if (this.host.closed()) return;
    if (this.compileTimer !== null) {
      clearTimeout(this.compileTimer);
      this.compileTimer = null;
    }
    this.requestCompile();
  }

  stop(): void {
    if (this.host.closed() || !this.cancel) return;
    if (this.compileTimer !== null) clearTimeout(this.compileTimer);
    this.compileTimer = null;
    this.rerun = false;
    this.cancel.abort();
  }

  clearListeners(): void {
    this.listeners.clear();
  }

  close(): void {
    if (this.compileTimer !== null) clearTimeout(this.compileTimer);
    this.compileTimer = null;
    this.rerun = false;
    this.cancel?.abort();
  }

  private scheduleCompile(): void {
    if (this.compileTimer !== null) clearTimeout(this.compileTimer);
    this.compileTimer = setTimeout(() => {
      this.compileTimer = null;
      this.requestCompile();
    }, COMPILE_DEBOUNCE_MS);
  }

  private requestCompile(): void {
    if (this.host.closed()) return;
    if (this.running) {
      this.rerun = true;
      return;
    }
    const cancel = new AbortController();
    this.cancel = cancel;
    this.running = this.compileOnce(cancel.signal)
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        this.emit(this.doneState('latex-error', message, [{ severity: 'error', file: null, line: null, message }]));
      })
      .finally(() => {
        this.running = null;
        this.cancel = null;
        const again = this.rerun;
        this.rerun = false;
        if (again && !this.host.closed() && this.compileTimer === null) this.requestCompile();
      });
  }

  private async compileOnce(signal: AbortSignal): Promise<void> {
    const settings = this.host.document.getSettings();
    const files = this.host.document.listFiles();
    const texts = new Map<string, string>();
    const sources = new Map<string, Uint8Array>();
    const warnings: Diagnostic[] = [];
    for (const [path, entry] of files) {
      if (entry.kind === 'text') {
        const text = this.host.document.readText(path);
        texts.set(path, text);
        const { bytes, unencodable } = encodeText(text, entry.encoding);
        sources.set(path, bytes);
        if (unencodable > 0) warnings.push(unencodableWarning(path, text, entry.encoding, unencodable));
      } else {
        const bytes = this.host.blob(entry.hash);
        if (bytes) sources.set(path, bytes);
      }
    }

    const mainFile = mainFileOf(settings.mainFile, texts);
    if (mainFile === null) {
      this.emit(this.doneState('no-main-file', ''));
      return;
    }

    if (!this.engineReady) {
      try {
        this.emit({ status: 'loading-engine', loadedBytes: 0, totalBytes: null, pdf: this.pdf });
        await abortable(
          this.host.compiler.warmUp((p) => {
            if (!signal.aborted) this.emit({ status: 'loading-engine', loadedBytes: p.loadedBytes, totalBytes: p.totalBytes, pdf: this.pdf });
          }),
          signal,
        );
        this.engineReady = true;
      } catch (error) {
        if (signal.aborted) {
          this.compileStopped(this.pdf, this.synctex, mainFile);
          return;
        }
        const message = error instanceof Error ? error.message : String(error);
        const network = error instanceof CompilerNetworkError;
        const state = this.doneState(network ? 'network-error' : 'latex-error', message, network ? [] : [{ severity: 'error', file: null, line: null, message }]);
        this.emit(network && error.appPartMissing ? { ...state, appPartMissing: true } : state);
        return;
      }
    }

    let shown = { pdf: this.pdf, synctex: this.synctex };
    const out = await runCompile({
      compiler: this.host.compiler,
      engine: settings.engine,
      mainFile,
      sources,
      aux: this.aux,
      prefetch: this.prefetch,
      plan: this.plan,
      previousPdf: this.pdf,
      previousSynctex: this.synctex,
      options: { haltOnError: this.choices.stopOnFirstError, draft: this.choices.draft },
      onPass: (pass, pdf, synctex) => {
        shown = { pdf, synctex };
        this.emit({ status: 'compiling', pass, pdf });
        if (pdf !== this.pdf) this.host.shown(pdf, null, mainFile);
      },
      signal,
    });
    if (!out || signal.aborted) {
      this.compileStopped(shown.pdf, shown.synctex, mainFile);
      return;
    }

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
    this.host.shown(out.state.pdf, out.state.synctex, mainFile);
    if (auxChanged || prefetchChanged) this.host.outputsChanged();
  }

  private compileStopped(pdf: Uint8Array | null, synctex: Uint8Array | null, mainFile: string): void {
    if (this.host.closed()) return;
    const pdfFresh = pdf !== this.pdf;
    this.pdf = pdf;
    this.synctex = synctex;
    this.engineReady = false;
    this.emit({ status: 'stopped', pdf, pdfFresh });
    this.host.shown(pdf, synctex, mainFile);
  }

  private doneState(
    outcome: 'latex-error' | 'no-main-file' | 'network-error',
    log: string,
    diagnostics: Extract<CompileState, { status: 'done' }>['diagnostics'] = [],
  ): Extract<CompileState, { status: 'done' }> {
    return { status: 'done', outcome, pdf: this.pdf, pdfFresh: false, synctex: this.synctex, diagnostics, log, passes: 0, ms: 0 };
  }

  private emit(state: CompileState): void {
    if (this.host.closed()) return;
    this.state = state;
    for (const listener of [...this.listeners]) listener(state);
  }
}
