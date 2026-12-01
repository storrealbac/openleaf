import type { CompileState, PdfBox, ProjectLocate, ProjectSession } from '@core/application';

export type ToPdf = { kind: 'found'; box: PdfBox } | { kind: 'not-ready' } | { kind: 'nothing' };
export type ToSource = { kind: 'found'; path: string; line: number; column: number | null } | { kind: 'not-ready' } | { kind: 'nothing' };

function lineCount(text: string): number {
  let n = 1;
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) n++;
  return n;
}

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

export class LocateModel {
  private reading: Map<string, string> | null = null;
  private before: Uint8Array | null = null;
  private shown: Map<string, string> | null = null;

  constructor(private readonly session: Session) {}

  start(): () => void {
    return this.session.onCompileState((s) => this.follow(s));
  }

  private follow(s: CompileState): void {
    if (s.status === 'loading-engine' || (s.status === 'compiling' && s.pass === 1)) {
      if (this.reading) return;
      this.reading = this.texts();
      this.before = s.pdf;
    } else if (s.status === 'done' || s.status === 'stopped') {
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
      } catch {}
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
        if (text.split('\n')[line - 1] !== then.split('\n')[at - 1]) col = undefined;
      }
      const box = col === undefined ? locate.toPdf(path, at) : locate.toPdf(path, at, col);
      return box ? { kind: 'found', box } : { kind: 'nothing' };
    } catch {
      return { kind: 'nothing' };
    }
  }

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
