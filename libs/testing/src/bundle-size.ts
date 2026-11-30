// The size check of the static layer (bin/bundle-size.mjs): the compressed JavaScript and CSS
// that each page needs before it is usable, read from a build of apps/web, against the budgets
// in ../bundle-budgets.json. Pure functions over the build's files (given as a reader), so they
// are unit-tested; Node strips the types when the script loads this file.
//
// What a page needs, and where it is read:
// - landing: what build/client/index.html (the prerendered `/`) loads: its module scripts, its
//   modulepreload links, the modules its inline scripts import, its stylesheets, and everything
//   those modules import statically.
// - projects, editor: React Router's browser manifest (assets/manifest-*.js) gives each route's
//   module and CSS; the page needs the client entry, the root, the app layout and the route,
//   and what they import statically. Not what they import later (`import()`).
// - editorWithPdf: the editor plus the PDF viewer's chunk (pdf-viewer.client-*.js, loaded when a
//   PDF is to be shown) and PDF.js's worker (pdf.worker-*.js), with what they import statically.
import { posix } from 'node:path';
import { gzipSync } from 'node:zlib';

export type PageName = 'landing' | 'projects' | 'editor' | 'editorWithPdf';

export const PAGE_NAMES: readonly PageName[] = ['landing', 'projects', 'editor', 'editorWithPdf'];

/** Reads a file of build/client by its URL path (`/assets/x.js`); null when it does not exist. */
export type ReadFile = (urlPath: string) => string | null;

export interface Budget {
  /** Bytes, gzip. */
  max: number;
  /** `plan`: from the M5 plan's "Budgets" table. `guess`: set before any build was measured; correct it from the first run. */
  source: 'plan' | 'guess' | 'measured';
}

export interface PageFigure {
  page: PageName;
  /** URL paths of the JavaScript and CSS files counted, sorted. */
  files: readonly string[];
  gzipBytes: number;
  rawBytes: number;
}

/**
 * The specifiers of a module's static imports and re-exports (`import x from "./a.js"`,
 * `import "./b.js"`, `export { y } from "./c.js"`), as a bundler writes them. Not `import()`.
 */
export function staticImportsOf(code: string): string[] {
  const found: string[] = [];
  // A string right after `import` (a bare import) or right after `from` (the end of an import or
  // re-export clause), the keyword not preceded by an identifier character or a dot (`x.import`).
  // The clause itself is not matched: a pattern that walked it took minutes on a real chunk of a
  // few megabytes of minified code, and this one reads the code once.
  const re = /(?<![\w$.])(?:import|from)\s*(["'])([^"'\n]+)\1/g;
  for (const m of code.matchAll(re)) {
    const spec = m[2];
    if (spec !== undefined) found.push(spec);
  }
  return found;
}

/** Resolves an import specifier of the module at `fromPath` to a URL path; null for a bare package name (none in a build). */
export function resolveSpecifier(spec: string, fromPath: string): string | null {
  if (spec.startsWith('/')) return posix.normalize(spec.split(/[?#]/)[0] ?? spec);
  if (spec.startsWith('./') || spec.startsWith('../')) return posix.normalize(posix.join(posix.dirname(fromPath), spec.split(/[?#]/)[0] ?? spec));
  return null;
}

/** The given modules and every module they import statically, as URL paths. A starting file that cannot be read is kept (it counts 0) and not followed. */
export function staticClosure(start: readonly string[], read: ReadFile): string[] {
  const seen = new Set<string>();
  const queue = [...start];
  while (queue.length > 0) {
    const path = queue.shift();
    if (path === undefined || seen.has(path)) continue;
    seen.add(path);
    if (!path.endsWith('.js')) continue;
    const code = read(path);
    if (code === null) continue;
    for (const spec of staticImportsOf(code)) {
      const next = resolveSpecifier(spec, path);
      // Only files of the build: a string that merely looks like an import is not followed.
      if (next !== null && !seen.has(next) && read(next) !== null) queue.push(next);
    }
  }
  return [...seen];
}

/** What an HTML page loads at once: module scripts, modulepreload links, imports of inline module scripts, stylesheets. */
export function htmlAssets(html: string, htmlPath = '/index.html'): { scripts: string[]; styles: string[] } {
  const scripts = new Set<string>();
  const styles = new Set<string>();
  const attr = (tag: string, name: string): string | null => {
    const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
    return m ? (m[1] ?? m[2] ?? m[3] ?? null) : null;
  };
  const add = (set: Set<string>, href: string | null) => {
    if (href === null || /^[a-z]+:/i.test(href) || href.startsWith('//')) return;
    const path = resolveSpecifier(href.startsWith('/') || href.startsWith('.') ? href : `./${href}`, htmlPath);
    if (path !== null) set.add(path);
  };
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    const rel = (attr(m[0], 'rel') ?? '').toLowerCase().split(/\s+/);
    if (rel.includes('modulepreload')) add(scripts, attr(m[0], 'href'));
    else if (rel.includes('stylesheet')) add(styles, attr(m[0], 'href'));
  }
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const tag = `<script${m[1] ?? ''}>`;
    if ((attr(tag, 'type') ?? '').toLowerCase() !== 'module') continue;
    const src = attr(tag, 'src');
    if (src !== null) add(scripts, src);
    else for (const spec of staticImportsOf(m[2] ?? '')) add(scripts, spec);
    // React Router's inline script also imports the route modules with import(): they are needed for hydration.
    for (const d of (m[2] ?? '').matchAll(/import\(\s*(["'])([^"']+)\1\s*\)/g)) add(scripts, d[2] ?? null);
  }
  return { scripts: [...scripts], styles: [...styles] };
}

export interface RouterManifestEntry {
  module: string;
  imports?: readonly string[];
  css?: readonly string[];
  [key: string]: unknown;
}

export interface RouterManifest {
  entry: RouterManifestEntry;
  routes: Readonly<Record<string, RouterManifestEntry>>;
}

/** React Router's browser manifest: `window.__reactRouterManifest={...};` in assets/manifest-*.js. */
export function parseRouterManifest(code: string): RouterManifest {
  const start = code.indexOf('{');
  const end = code.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('no object in the React Router manifest');
  const value = JSON.parse(code.slice(start, end + 1)) as Partial<RouterManifest>;
  if (!value.entry || !value.routes) throw new Error('the React Router manifest has no entry or no routes');
  return { entry: value.entry, routes: value.routes };
}

/** Every module and stylesheet a route lists: `module`, the split exports' modules (`clientLoaderModule`, ...), `imports`, `css`. */
export function routeAssets(entry: RouterManifestEntry): { scripts: string[]; styles: string[] } {
  const scripts: string[] = [];
  for (const [key, value] of Object.entries(entry)) {
    if ((key === 'module' || key.endsWith('Module')) && typeof value === 'string') scripts.push(value);
  }
  scripts.push(...(entry.imports ?? []));
  return { scripts, styles: [...(entry.css ?? [])] };
}

export interface BuildFiles {
  read: ReadFile;
  /** URL paths of every file under build/client/assets. */
  assets: readonly string[];
}

/** The app's route ids (apps/web/app/routes.ts: ids are the file paths without extension, unless given). */
const ROUTES: Readonly<Record<'projects' | 'editor', readonly string[]>> = {
  projects: ['root', 'routes/app-layout', 'routes/projects'],
  editor: ['root', 'routes/app-layout', 'routes/project'],
};

function named(assets: readonly string[], pattern: RegExp): string[] {
  return assets.filter((a) => pattern.test(posix.basename(a)));
}

/** The files each page needs. Throws when the build does not have what the check reads. */
export function pageFiles(build: BuildFiles): Record<PageName, string[]> {
  const html = build.read('/index.html');
  if (html === null) throw new Error('build/client/index.html (the prerendered landing page) is missing');
  const landing = htmlAssets(html);
  const manifestPath = named(build.assets, /^manifest-[\w-]+\.js$/)[0];
  if (manifestPath === undefined) throw new Error('no React Router manifest (assets/manifest-*.js) in the build');
  const manifestCode = build.read(manifestPath);
  if (manifestCode === null) throw new Error(`${manifestPath} cannot be read`);
  const manifest = parseRouterManifest(manifestCode);
  const forRoutes = (ids: readonly string[]): string[] => {
    const scripts = [manifestPath, ...routeAssets(manifest.entry).scripts];
    const styles = [...routeAssets(manifest.entry).styles];
    for (const id of ids) {
      const route = manifest.routes[id];
      if (!route) throw new Error(`route "${id}" is not in the React Router manifest`);
      const a = routeAssets(route);
      scripts.push(...a.scripts);
      styles.push(...a.styles);
    }
    return [...new Set([...staticClosure(scripts, build.read), ...styles])].sort();
  };
  const editor = forRoutes(ROUTES.editor);
  const viewer = named(build.assets, /^pdf-viewer\.client-[\w-]+\.js$/);
  if (viewer.length === 0) throw new Error('no PDF viewer chunk (assets/pdf-viewer.client-*.js): is the PDF viewer still loaded on demand (apps/web/app/lazy/pdf-viewer.tsx)?');
  const worker = named(build.assets, /^pdf\.worker[\w.-]*\.m?js$/);
  const pdfCss = named(build.assets, /^pdf-viewer\.client-[\w-]+\.css$/);
  return {
    landing: [...new Set([...staticClosure(landing.scripts, build.read), ...landing.styles])].sort(),
    projects: forRoutes(ROUTES.projects),
    editor,
    editorWithPdf: [...new Set([...editor, ...staticClosure([...viewer, ...worker], build.read), ...pdfCss])].sort(),
  };
}

/** Gzip (level 9) and raw sizes of each page's files. Files that cannot be read count 0. */
export function measure(build: BuildFiles, readBytes: (urlPath: string) => Uint8Array | null): PageFigure[] {
  const files = pageFiles(build);
  const cache = new Map<string, { gzip: number; raw: number }>();
  const sizeOf = (path: string) => {
    let size = cache.get(path);
    if (!size) {
      const bytes = readBytes(path);
      size = bytes === null ? { gzip: 0, raw: 0 } : { gzip: gzipSync(bytes, { level: 9 }).length, raw: bytes.length };
      cache.set(path, size);
    }
    return size;
  };
  return PAGE_NAMES.map((page) => {
    const list = files[page];
    return {
      page,
      files: list,
      gzipBytes: list.reduce((n, f) => n + sizeOf(f).gzip, 0),
      rawBytes: list.reduce((n, f) => n + sizeOf(f).raw, 0),
    };
  });
}

/** The pages over their budget. A page without a budget is never over. */
export function overBudget(figures: readonly PageFigure[], budgets: Readonly<Partial<Record<PageName, Budget>>>): PageFigure[] {
  return figures.filter((f) => {
    const budget = budgets[f.page];
    return budget !== undefined && f.gzipBytes > budget.max;
  });
}

const kb = (bytes: number) => `${(bytes / 1000).toFixed(1)} KB`;

/** One row per page: compressed and raw size, budget, and whether it is over. */
export function formatFigures(figures: readonly PageFigure[], budgets: Readonly<Partial<Record<PageName, Budget>>>): string {
  const rows = figures.map((f) => {
    const budget = budgets[f.page];
    const verdict = budget === undefined ? 'no budget' : f.gzipBytes > budget.max ? 'OVER' : 'ok';
    return [f.page, kb(f.gzipBytes), kb(f.rawBytes), String(f.files.length), budget ? `${kb(budget.max)}${budget.source === 'guess' ? ' (guess)' : ''}` : '-', verdict];
  });
  const header = ['page', 'gzip', 'raw', 'files', 'budget', ''];
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)));
  const line = (cells: readonly string[]) => cells.map((c, i) => c.padEnd(widths[i] ?? 0)).join('  ').trimEnd();
  return [line(header), line(widths.map((w) => '-'.repeat(w))), ...rows.map(line)].join('\n');
}
