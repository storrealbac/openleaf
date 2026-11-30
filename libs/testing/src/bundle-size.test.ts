import { describe, expect, it } from 'vitest';
import { formatFigures, htmlAssets, measure, overBudget, parseRouterManifest, staticClosure, staticImportsOf } from './bundle-size';

describe('staticImportsOf', () => {
  it('finds minified static imports and re-exports, not import()', () => {
    const code = 'import{a as b,c}from"./chunk-A.js";import"./side.js";export*from"./re.js";import x from\'./d.js\';const l=()=>import("./lazy.js");x.import("./no.js")';
    expect(staticImportsOf(code)).toEqual(['./chunk-A.js', './side.js', './re.js', './d.js']);
  });
});

describe('staticClosure', () => {
  it('follows static imports between files of the build only', () => {
    const files: Record<string, string> = {
      '/assets/a.js': 'import"./b.js";import("./lazy.js")',
      '/assets/b.js': 'import{x}from"/assets/c.js";import"./missing.js"',
      '/assets/c.js': '',
      '/assets/lazy.js': '',
    };
    const read = (p: string) => files[p] ?? null;
    expect(staticClosure(['/assets/a.js'], read).sort()).toEqual(['/assets/a.js', '/assets/b.js', '/assets/c.js']);
  });
});

describe('htmlAssets', () => {
  it('reads module scripts, modulepreload links, inline imports and stylesheets', () => {
    const html =
      '<link rel="modulepreload" href="/assets/entry.js"/><link rel="stylesheet" href="/assets/root.css"/><script type="module">import "/assets/manifest-1.js"; import * as r from "/assets/root.js"; import("/assets/landing.js")</script><script>var x=1</script>';
    expect(htmlAssets(html)).toEqual({
      scripts: ['/assets/entry.js', '/assets/manifest-1.js', '/assets/root.js', '/assets/landing.js'],
      styles: ['/assets/root.css'],
    });
  });
});

describe('measure', () => {
  const manifest = {
    entry: { module: '/assets/entry.js', imports: ['/assets/react.js'], css: [] },
    routes: {
      root: { id: 'root', module: '/assets/root.js', imports: [], css: ['/assets/root.css'] },
      'routes/app-layout': { id: 'routes/app-layout', module: '/assets/app-layout.js', clientLoaderModule: '/assets/app-layout-loader.js' },
      'routes/projects': { id: 'routes/projects', module: '/assets/projects.js' },
      'routes/project': { id: 'routes/project', module: '/assets/project.js' },
    },
  };
  const files: Record<string, string> = {
    '/index.html': '<script type="module" src="/assets/entry.js"></script><link rel="stylesheet" href="/assets/root.css">',
    '/assets/manifest-abc.js': `window.__reactRouterManifest=${JSON.stringify(manifest)};`,
    '/assets/entry.js': 'import"./react.js"',
    '/assets/react.js': 'r'.repeat(100),
    '/assets/root.js': '',
    '/assets/root.css': 'body{}',
    '/assets/app-layout.js': '',
    '/assets/app-layout-loader.js': '',
    '/assets/projects.js': '',
    '/assets/project.js': 'import"./editor.js";import("./pdf-viewer.client-x1.js")',
    '/assets/editor.js': 'e'.repeat(1000),
    '/assets/pdf-viewer.client-x1.js': 'import"./pdfjs.js"',
    '/assets/pdfjs.js': 'p'.repeat(500),
    '/assets/pdf.worker-y2.js': 'w'.repeat(500),
  };
  const build = { read: (p: string) => files[p] ?? null, assets: Object.keys(files).filter((p) => p.startsWith('/assets/')) };
  const bytes = (p: string) => (files[p] === undefined ? null : new TextEncoder().encode(files[p]));

  it('counts each page from the HTML, the router manifest and the PDF viewer chunk', () => {
    const figures = measure(build, bytes);
    const byPage = Object.fromEntries(figures.map((f) => [f.page, f.files]));
    expect(byPage['landing']).toEqual(['/assets/entry.js', '/assets/react.js', '/assets/root.css']);
    expect(byPage['projects']).toContain('/assets/app-layout-loader.js');
    expect(byPage['editor']).toContain('/assets/editor.js');
    expect(byPage['editor']).not.toContain('/assets/pdfjs.js');
    expect(byPage['editorWithPdf']).toEqual(expect.arrayContaining(['/assets/editor.js', '/assets/pdfjs.js', '/assets/pdf.worker-y2.js']));
    for (const f of figures) expect(f.gzipBytes).toBeGreaterThan(0);
  });

  it('fails only the pages over their budget, and prints them', () => {
    const figures = measure(build, bytes);
    const budgets = { landing: { max: 1, source: 'plan' as const }, editor: { max: 1_000_000, source: 'guess' as const } };
    expect(overBudget(figures, budgets).map((f) => f.page)).toEqual(['landing']);
    expect(formatFigures(figures, budgets)).toMatch(/landing .* OVER/);
  });

  it('says what is missing when the PDF viewer is no longer a chunk of its own', () => {
    const without = { ...build, assets: build.assets.filter((a) => !a.includes('pdf-viewer')) };
    expect(() => measure(without, bytes)).toThrow(/PDF viewer chunk/);
  });
});

describe('parseRouterManifest', () => {
  it('reads the object of the manifest script', () => {
    expect(parseRouterManifest('window.__reactRouterManifest={"entry":{"module":"/e.js"},"routes":{}};').entry.module).toBe('/e.js');
  });
});
