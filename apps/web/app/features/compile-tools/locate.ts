// Source to PDF and back, for the workspace (M4d). Plain TypeScript, tested in
// test/compile-tools.test.ts; the screens are in Workspace.tsx and PdfPane.tsx.
//
// Stale data. session.locate answers from the SyncTeX data of the compile whose
// PDF is shown, which describes the text that compile read. After an edit, and
// until the next compile's PDF is shown, lines may have moved. A jump then uses
// that data (the PDF on screen is that compile's too, so the PDF side is always
// right; while a compile shows a pass's PDF before it ends there is no data, and
// a jump answers not-ready) and adjusts the line: this keeps the text every
// compile read (a copy of every text file, taken when the compile starts), and
// maps a line between
// that text and the text now. Lines before and after the changed stretch keep
// their place, shifted by the lines added or removed; a line inside it goes to
// the start of the stretch. A file added since has no data (nothing found); a
// file renamed or removed since is never opened (the session answers null for a
// path that is not a text file now).
import type { CompileState, PdfBox, ProjectLocate, ProjectSession } from '@core/application';

export type ToPdf = { kind: 'found'; box: PdfBox } | { kind: 'not-ready' } | { kind: 'nothing' };
export type ToSource = { kind: 'found'; path: string; line: number; column: number | null } | { kind: 'not-ready' } | { kind: 'nothing' };

function lineCount(text: string): number {
  let n = 1;
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) n++;
  return n;
}

/**
 * `line` (1-based) of `from`, as a line of `to`: unchanged before the first line
 * that differs, shifted by the lines added or removed after the last one that
 * differs, the first changed line of `to` in between. Clamped to `to`.
 */
export function mapLine(from: string, to: string, line: number): number {
  if (from === to) return Math.min(Math.max(line, 1), lineCount(to));
  const a = from.split('\n');
  const b = to.split('\n');
  const most = Math.min(a.length, b.length);
  let prefix = 0;
  while (prefix < most && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < most - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++;
  const clamp = (n: number) => Math.min(Math.max(n, 1), b.length);
  if (line <= prefix) return clamp(line);
  if (line > a.length - suffix) return clamp(line + b.length - a.length);
  return clamp(prefix + 1);
}

type Session = Pick<ProjectSession, 'document' | 'getCompileState' | 'onCompileState'> & { readonly locate: ProjectLocate };

/**
 * Jumps for one session. `start()` follows the compiles (call its result to
 * stop). Never throws: a failure is "nothing found".
 */
export class LocateModel {
  /** The text files as the running compile read them. */
  private reading: Map<string, string> | null = null;
  /** The PDF that was shown when the running compile started: one it ends on that is another is its own. */
  private before: Uint8Array | null = null;
  /** The text files as the compile whose PDF is shown read them; null before the first compile seen here. */
  private shown: Map<string, string> | null = null;

  constructor(private readonly session: Session) {}

  start(): () => void {
    return this.session.onCompileState((s) => this.follow(s));
  }

  private follow(s: CompileState): void {
    if (s.status === 'loading-engine' || (s.status === 'compiling' && s.pass === 1)) {
      // The compile read its text at its first state: what is typed while the engine loads is the next one's.
      if (this.reading) return;
      this.reading = this.texts();
      this.before = s.pdf;
    } else if (s.status === 'done' || s.status === 'stopped') {
      // Not pdfFresh: a compile whose later pass fails, or that is stopped, ends on an earlier pass's PDF, made from the same text.
      if (this.reading && s.pdf !== this.before) this.shown = this.reading;
      this.reading = null;
    }
  }

  private texts(): Map<string, string> {
    const out = new Map<string, string>();
    const document = this.session.document;
    for (const [path, entry] of document.listFiles()) {
      if (entry.kind !== 'text') continue;
      try {
        out.set(path, document.readText(path));
      } catch {
        // Removed between the listing and the read.
      }
    }
    return out;
  }

  private now(path: string): string | null {
    try {
      return this.session.document.readText(path);
    } catch {
      return null;
    }
  }

  /** Where `line` (1-based) and `column` (0-based) of `path`, as it is now, are in the PDF shown. */
  toPdf(path: string, line: number, column?: number): ToPdf {
    const locate = this.session.locate;
    if (!locate.available()) return { kind: 'not-ready' };
    try {
      const then = this.shown?.get(path);
      const text = this.now(path);
      let at = line;
      let col = column;
      if (this.shown && then === undefined) return { kind: 'nothing' };
      if (then !== undefined && text !== null && then !== text) {
        at = mapLine(text, then, line);
        // A moved line keeps its column only when the line itself is the same.
        if (text.split('\n')[line - 1] !== then.split('\n')[at - 1]) col = undefined;
      }
      const box = col === undefined ? locate.toPdf(path, at) : locate.toPdf(path, at, col);
      return box ? { kind: 'found', box } : { kind: 'nothing' };
    } catch {
      return { kind: 'nothing' };
    }
  }

  /** Which file and line, as they are now, made this place of the PDF shown. */
  toSource(page: number, x: number, y: number): ToSource {
    const locate = this.session.locate;
    if (!locate.available()) return { kind: 'not-ready' };
    try {
      const place = locate.toSource(page, x, y);
      if (!place) return { kind: 'nothing' };
      const text = this.now(place.path);
      if (text === null) return { kind: 'nothing' };
      const then = this.shown?.get(place.path);
      if (then === undefined || then === text) return { kind: 'found', path: place.path, line: mapLine(text, text, place.line), column: place.column };
      const line = mapLine(then, text, place.line);
      const same = then.split('\n')[place.line - 1] === text.split('\n')[line - 1];
      return { kind: 'found', path: place.path, line, column: same ? place.column : null };
    } catch {
      return { kind: 'nothing' };
    }
  }
}
