import type { TextEncoding } from '@core/domain';
import type {
  DocEntry,
  ProjectDocument,
  ProjectDocumentPort,
  ProjectSettings,
} from '../ports/project-document';

/** `encoding` is absent in states encoded before encodings existed: UTF-8. */
type Stored = { kind: 'text'; text: string; encoding?: TextEncoding } | { kind: 'binary'; hash: string; size: number };
type Listener = (e: { paths: ReadonlySet<string>; settings: boolean }) => void;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Files equal to `prefix` or under the folder `prefix/`. */
function matching(files: ReadonlyMap<string, Stored>, prefix: string): string[] {
  return [...files.keys()].filter((p) => p === prefix || p.startsWith(`${prefix}/`));
}

class MemoryProjectDocument implements ProjectDocument {
  private readonly listeners = new Set<Listener>();
  private destroyed = false;

  constructor(
    private settings: ProjectSettings,
    private readonly files: Map<string, Stored>,
  ) {}

  listFiles(): ReadonlyMap<string, DocEntry> {
    return new Map(
      [...this.files].map(([path, f]): [string, DocEntry] => [
        path,
        f.kind === 'text' ? { kind: 'text', encoding: f.encoding ?? 'utf-8' } : { kind: 'binary', hash: f.hash, size: f.size },
      ]),
    );
  }

  readText(path: string): string {
    const f = this.files.get(path);
    if (!f || f.kind !== 'text') throw new Error(`no text file at ${path}`);
    return f.text;
  }

  createText(path: string, text: string, encoding: TextEncoding = 'utf-8'): void {
    this.files.set(path, { kind: 'text', text, encoding });
    this.emit([path], false);
  }

  /** Test helper standing in for an editor: replace a text file's content. */
  setText(path: string, text: string): void {
    const f = this.files.get(path);
    if (!f || f.kind !== 'text') throw new Error(`no text file at ${path}`);
    this.files.set(path, { ...f, text });
    this.emit([path], false);
  }

  setBinary(path: string, hash: string, size: number): void {
    this.files.set(path, { kind: 'binary', hash, size });
    this.emit([path], false);
  }

  rename(from: string, to: string): void {
    const moved = matching(this.files, from);
    if (moved.length === 0) throw new Error(`nothing to rename at ${from}`);
    const touched: string[] = [];
    const entries = moved.map((p) => [p, this.files.get(p)] as const);
    for (const [p] of entries) this.files.delete(p);
    for (const [p, f] of entries) {
      const next = to + p.slice(from.length);
      if (f) this.files.set(next, f);
      touched.push(p, next);
    }
    this.emit(touched, false);
  }

  remove(path: string): void {
    const removed = matching(this.files, path);
    if (removed.length === 0) return;
    for (const p of removed) this.files.delete(p);
    this.emit(removed, false);
  }

  getSettings(): ProjectSettings {
    return { ...this.settings };
  }

  setSettings(patch: Partial<ProjectSettings>): void {
    this.settings = { ...this.settings, ...patch };
    this.emit([], true);
  }

  onChange(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  encode(): Uint8Array {
    return encoder.encode(JSON.stringify({ v: 1, settings: this.settings, files: [...this.files] }));
  }

  destroy(): void {
    this.destroyed = true;
    this.listeners.clear();
  }

  private emit(paths: readonly string[], settings: boolean): void {
    if (this.destroyed) return;
    const event = { paths: new Set(paths), settings };
    for (const listener of [...this.listeners]) listener(event);
  }
}

/** ProjectDocumentPort in memory; encode() is JSON. The real adapter is libs/collab-yjs. */
export class MemoryProjectDocumentPort implements ProjectDocumentPort {
  create(settings: ProjectSettings): MemoryProjectDocument {
    return new MemoryProjectDocument({ ...settings }, new Map());
  }

  decode(state: Uint8Array): MemoryProjectDocument {
    const parsed: unknown = JSON.parse(decoder.decode(state));
    if (!isEncoded(parsed)) throw new Error('not a MemoryProjectDocument state');
    return new MemoryProjectDocument({ ...parsed.settings }, new Map(parsed.files));
  }
}

export type { MemoryProjectDocument };

function isEncoded(x: unknown): x is { v: 1; settings: ProjectSettings; files: [string, Stored][] } {
  return (
    typeof x === 'object' &&
    x !== null &&
    'v' in x &&
    x.v === 1 &&
    'settings' in x &&
    'files' in x &&
    Array.isArray(x.files)
  );
}
