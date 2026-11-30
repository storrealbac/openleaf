import type { Diagnostic } from './types';

/** TeX wraps log lines at this many columns (texmf.cnf max_print_line). */
const WRAP_COLUMNS = 79;
/** How far past a `!` line to look for its `l.<n>` context line. */
const ERROR_LOOKAHEAD = 20;
/** How many lines of box content may follow an Overfull/Underfull line. */
const BOX_LOOKAHEAD = 10;

const ERROR_LINE = /^! (.*)$/;
const FILE_LINE_ERROR = /^((?:\.{1,2}\/|\/)?[^\s:()][^:()]*\.[A-Za-z][A-Za-z0-9]*):(\d+): (.*)$/;
const CONTEXT_LINE = /^l\.(\d+)(?:\s|$)/;
const WARNING = /^(?:LaTeX|Package (\S+)|Class (\S+)) Warning: (.*)$/;
const FONT_WARNING = /^LaTeX Font Warning: (.*)$/;
const BOX = /^(?:Overfull|Underfull) \\[hv]box\b/;
const BOX_LINES = /at lines? (\d+)/;
const INPUT_LINE = /on input line (\d+)/;
const FOLLOW_ON_ERRORS = ['Emergency stop.', '==> Fatal error occurred, no output PDF file produced!'];

interface Frame { file: string | null }

/**
 * Turns a TeX engine log into diagnostics. Tracks the file stack through the
 * `(file` / `)` pairs TeX prints, so each message is attributed to the file
 * that was being read. Paths under the project root come back project-relative;
 * TeX Live paths come back as printed.
 */
export function parseLatexLog(log: string, mainFile: string): Diagnostic[] {
  const lines = unwrap(log.replace(/\r\n?/g, '\n').split('\n'));
  const out: Diagnostic[] = [];
  const stack: Frame[] = [];
  const paths = new PathMapper(mainFile);
  const current = (): string | null => {
    for (let i = stack.length - 1; i >= 0; i--) {
      const file = stack[i]?.file;
      if (file) return file;
    }
    return null;
  };
  const hasError = () => out.some((d) => d.severity === 'error');

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';

    const fileLine = FILE_LINE_ERROR.exec(line);
    const bang = fileLine ? null : ERROR_LINE.exec(line);
    if (fileLine || bang) {
      const message = (fileLine ? fileLine[3] : bang?.[1]) ?? '';
      const ctx = findContextLine(lines, i);
      if (!(FOLLOW_ON_ERRORS.includes(message.trim()) && hasError())) {
        out.push({
          severity: 'error',
          file: fileLine ? paths.map(fileLine[1] ?? '') : current(),
          line: fileLine ? Number(fileLine[2]) : ctx?.line ?? null,
          message: message.trim(),
        });
      }
      if (ctx) i = ctx.end;
      continue;
    }

    const font = FONT_WARNING.exec(line);
    const warning = font ? null : WARNING.exec(line);
    if (font || warning) {
      const parts = [(font ? font[1] : warning?.[3]) ?? ''];
      while (i + 1 < lines.length && (lines[i + 1] ?? '').trim() !== '') {
        parts.push((lines[i + 1] ?? '').replace(/^\([^)\s]*\)\s*/, '').trim());
        i++;
      }
      const message = parts.join(' ').replace(/\s+/g, ' ').trim();
      const at = INPUT_LINE.exec(message);
      out.push({ severity: font ? 'info' : 'warning', file: current(), line: at ? Number(at[1]) : null, message });
      continue;
    }

    if (BOX.test(line)) {
      const at = BOX_LINES.exec(line);
      out.push({ severity: 'info', file: current(), line: at ? Number(at[1]) : null, message: line.trim() });
      // The box's content follows, up to a blank line; it may hold unbalanced parentheses.
      for (let k = 0; k < BOX_LOOKAHEAD && i + 1 < lines.length && (lines[i + 1] ?? '').trim() !== ''; k++) i++;
      continue;
    }

    scanFiles(line, stack, paths);
  }
  return out;
}

/** Rejoins lines TeX broke at exactly WRAP_COLUMNS characters. */
function unwrap(lines: readonly string[]): string[] {
  const out: string[] = [];
  let pending = '';
  for (const line of lines) {
    pending += line;
    if (line.length === WRAP_COLUMNS) continue;
    out.push(pending);
    pending = '';
  }
  if (pending) out.push(pending);
  return out;
}

/** The `l.<n>` line after an error at `start`, and the last line of its context. */
function findContextLine(lines: readonly string[], start: number): { line: number; end: number } | null {
  for (let j = start + 1; j < lines.length && j <= start + ERROR_LOOKAHEAD; j++) {
    const text = lines[j] ?? '';
    const ctx = CONTEXT_LINE.exec(text);
    if (ctx) {
      // TeX prints the rest of the source line below, indented.
      const next = lines[j + 1] ?? '';
      const end = /^\s/.test(next) ? j + 1 : j;
      return { line: Number(ctx[1]), end };
    }
    // A missing file (`Enter file name:` in nonstop mode) ends in "! Emergency stop." and the
    // `l.<n>` follows that: it is still this error's line. Any other error starts its own.
    const bang = ERROR_LINE.exec(text);
    if (bang && FOLLOW_ON_ERRORS.includes((bang[1] ?? '').trim())) continue;
    if (bang || FILE_LINE_ERROR.test(text)) return null;
  }
  return null;
}

/** Pushes a frame for every `(`, pops one for every `)`. */
function scanFiles(line: string, stack: Frame[], paths: PathMapper): void {
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === ')') {
      stack.pop();
    } else if (c === '(') {
      let token: string;
      if (line[i + 1] === '"') {
        const close = line.indexOf('"', i + 2);
        token = close < 0 ? line.slice(i + 2) : line.slice(i + 2, close);
        i = close < 0 ? line.length : close;
      } else {
        const m = /^[^\s()[\]{}<>"]*/.exec(line.slice(i + 1));
        token = m?.[0] ?? '';
        i += token.length;
      }
      stack.push({ file: looksLikeFile(token) ? paths.map(token) : null });
    }
  }
}

function looksLikeFile(token: string): boolean {
  if (token === '') return false;
  if (token.startsWith('./') || token.startsWith('../') || token.startsWith('/')) return true;
  return /\.[A-Za-z][A-Za-z0-9]{0,7}$/.test(token) && !token.includes(',');
}

/** Maps log paths to project-relative ones, learning the project root from the main file. */
class PathMapper {
  private root: string | null = null;

  constructor(private readonly mainFile: string) {}

  map(raw: string): string {
    let path = raw;
    while (path.startsWith('./')) path = path.slice(2);
    path = path.replace(/\/\.\//g, '/');
    if (this.root === null && this.mainFile) {
      if (path === this.mainFile) this.root = '';
      else if (path.startsWith('/') && path.endsWith(`/${this.mainFile}`)) {
        this.root = path.slice(0, path.length - this.mainFile.length);
      }
    }
    if (this.root && path.startsWith(this.root)) return path.slice(this.root.length);
    return path;
  }
}
