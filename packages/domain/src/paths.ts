/** Thrown by normalizePath for empty, absolute or parent-escaping paths. */
export class InvalidPathError extends Error {
  override name = 'InvalidPathError';
}

/** Project-relative, forward slashes, no `.` segments. Throws InvalidPathError. */
export function normalizePath(raw: string): string {
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f]/.test(raw)) throw new InvalidPathError(`control character in path: ${JSON.stringify(raw)}`);
  const slashed = raw.replace(/\\/g, '/');
  if (slashed.startsWith('/')) throw new InvalidPathError(`absolute path: ${raw}`);
  if (/^[A-Za-z]:/.test(slashed)) throw new InvalidPathError(`drive path: ${raw}`);
  const out: string[] = [];
  for (const segment of slashed.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (out.length === 0) throw new InvalidPathError(`path escapes the project: ${raw}`);
      out.pop();
      continue;
    }
    out.push(segment);
  }
  if (out.length === 0) throw new InvalidPathError(`empty path: ${JSON.stringify(raw)}`);
  return out.join('/');
}

/** Extensions whose files are edited as text (when their bytes are valid UTF-8). */
const TEXT_EXTENSIONS = new Set([
  'tex', 'ltx', 'latex', 'sty', 'cls', 'clo', 'def', 'cfg', 'fd', 'dtx', 'ins',
  'bib', 'bst', 'bbx', 'cbx', 'lbx', 'dbx', 'bbl', 'ist', 'xdy',
  'txt', 'md', 'markdown', 'csv', 'tsv', 'dat', 'json', 'xml', 'yaml', 'yml', 'toml',
  'lua', 'py', 'r', 'rnw', 'jl', 'sh', 'pl', 'm',
  'tikz', 'pgf', 'asy', 'gnuplot', 'gp', 'mp',
  'el',
]);

/** Extensionless file names that are text. */
const TEXT_NAMES = new Set(['latexmkrc', '.latexmkrc', 'makefile', 'readme', 'license', 'copying']);

export function isTextPath(path: string): boolean {
  const name = (path.split('/').pop() ?? '').toLowerCase();
  if (TEXT_NAMES.has(name)) return true;
  const dot = name.lastIndexOf('.');
  if (dot < 0 || dot === name.length - 1) return false;
  return TEXT_EXTENSIONS.has(name.slice(dot + 1));
}
