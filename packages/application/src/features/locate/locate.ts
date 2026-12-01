// The session's locate (M4d): source to PDF and back, from the SyncTeX data of
// the compile whose PDF is shown.
//
// Off the compile's critical path: the session shows a compile's result first
// and only then calls shown(). The data is read in tasks of their own, each
// queued with `schedule` (a 0 ms timer in the session): one ungzips and
// decodes it, one reads the page heights from the PDF, then the parse runs
// LOCATE_SLICE_LINES lines per task, so the page can paint and take input in
// between (the core has no worker). A newer shown() makes every task of an
// older one stop at its next start; close() stops them all.
//
// Paths: the engine names its inputs its own way, e.g. a working directory
// prefix (/home/web_user/project_dir/./chapters/one.tex), "./", doubled
// slashes. The project's root is what is left of the main file's name once
// its project path is taken off the end; a name under that root maps to the
// rest of it, a name relative to the engine's working directory (the main
// file's folder) maps from there, and anything else (a class, a package)
// maps to nothing.
import { pdfPageHeights, pdfToSource, sourceToPdf, startSynctexParse, type PdfBox, type SynctexIndex, type SynctexParse } from '@core/domain';
import type { ProjectLocate } from './api';
import type { ArchivePort } from '../../shared/ports/archive';

/** Lines of SyncTeX data read per task: about 5 ms on a laptop (a 300-page thesis has some 300 000). */
export const LOCATE_SLICE_LINES = 20_000;

export interface LocateDeps {
  archive: Pick<ArchivePort, 'gunzip' | 'inflate'>;
  /** Whether the project has this text file now. */
  hasText(path: string): boolean;
  /** Runs a task later, after the page could paint. */
  schedule(task: () => void): void;
}

/** A path with "." and empty segments dropped and ".." resolved; a leading "/" kept. */
function normalize(path: string): string {
  const out: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return `${path.startsWith('/') ? '/' : ''}${out.join('/')}`;
}

/** Engine name to project path (or null) for every input of the index. */
export function projectPaths(files: readonly string[], mainFile: string): Map<string, string | null> {
  const main = normalize(mainFile);
  const slash = main.lastIndexOf('/');
  const mainDir = slash >= 0 ? main.slice(0, slash) : '';
  let root: string | null = null;
  for (const name of files) {
    if (!name.startsWith('/')) continue;
    const n = normalize(name);
    if (n.endsWith(`/${main}`)) {
      root = n.slice(0, n.length - main.length);
      break;
    }
  }
  const out = new Map<string, string | null>();
  for (const name of files) {
    if (name.startsWith('/')) {
      const n = normalize(name);
      out.set(name, root !== null && n.startsWith(root) && n.length > root.length ? n.slice(root.length) : null);
    } else {
      const n = normalize(mainDir ? `${mainDir}/${name}` : name);
      out.set(name, n.startsWith('/') || n === '' ? null : n);
    }
  }
  return out;
}

export class SessionLocate implements ProjectLocate {
  private index: SynctexIndex | null = null;
  private toProject = new Map<string, string | null>();
  private fromProject = new Map<string, string[]>();
  /** The SyncTeX bytes last shown, read or being read. */
  private source: Uint8Array | null = null;
  private generation = 0;
  private closed = false;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly deps: LocateDeps) {}

  available(): boolean {
    return this.index !== null;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  toPdf(path: string, line: number, column?: number): PdfBox | null {
    const index = this.index;
    if (!index) return null;
    for (const name of this.fromProject.get(path) ?? []) {
      const box = sourceToPdf(index, name, line, column)[0];
      if (box) return box;
    }
    return null;
  }

  toSource(page: number, x: number, y: number): { path: string; line: number; column: number | null } | null {
    const index = this.index;
    if (!index) return null;
    const place = pdfToSource(index, page, x, y);
    if (!place) return null;
    const path = this.toProject.get(place.file) ?? null;
    if (path === null || !this.deps.hasText(path)) return null;
    return { path, line: place.line, column: place.column };
  }

  /**
   * A compile's result was shown, with this PDF and this SyncTeX data (gzip),
   * compiled from this main file. The same data as before (a failed compile
   * keeps the last good result) changes nothing. The session passes null data
   * for a pass's PDF shown while its compile runs: no jump until it ends.
   */
  shown(pdf: Uint8Array | null, synctex: Uint8Array | null, mainFile: string): void {
    if (this.closed || synctex === this.source) return;
    this.source = synctex;
    const generation = ++this.generation;
    if (this.index) {
      this.index = null;
      this.toProject = new Map();
      this.fromProject = new Map();
      this.notify();
    }
    if (!pdf || !synctex) return;
    const live = (): boolean => !this.closed && generation === this.generation;
    this.deps.schedule(() => {
      if (!live()) return;
      let text: string;
      try {
        text = new TextDecoder().decode(this.deps.archive.gunzip(synctex));
      } catch {
        return;
      }
      this.deps.schedule(() => {
        if (!live()) return;
        let heights: number[] | null;
        try {
          heights = pdfPageHeights(pdf, (bytes) => this.deps.archive.inflate(bytes));
        } catch {
          heights = null;
        }
        // Without the page heights a box would land in the wrong place: no locate rather than a wrong one.
        if (!heights) return;
        let parse: SynctexParse;
        try {
          parse = startSynctexParse(text, { pageHeights: heights });
        } catch {
          return;
        }
        this.deps.schedule(() => this.step(parse, mainFile, live));
      });
    });
  }

  private step(parse: SynctexParse, mainFile: string, live: () => boolean): void {
    if (!live()) return;
    let index: SynctexIndex | null;
    try {
      index = parse.step(LOCATE_SLICE_LINES);
    } catch {
      return;
    }
    if (!index) {
      this.deps.schedule(() => this.step(parse, mainFile, live));
      return;
    }
    this.toProject = projectPaths(index.files, mainFile);
    this.fromProject = new Map();
    for (const [name, path] of this.toProject) {
      if (path === null) continue;
      const names = this.fromProject.get(path);
      if (names) names.push(name);
      else this.fromProject.set(path, [name]);
    }
    this.index = index;
    this.notify();
  }

  close(): void {
    this.closed = true;
    this.generation++;
    this.listeners.clear();
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener();
  }
}

