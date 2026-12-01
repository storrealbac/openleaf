// The package's main entry (`@lib/i18n`) must not import a catalog statically:
// whatever imports it would then bundle every catalog of every language. Only
// `@lib/i18n/bundled` (tests, build-time prerendering) may.
// Follows the static `import ... from` / `export ... from` graph of src/ (type-only
// imports erase at build time and are skipped; `import()` is a separate chunk).
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { namespaces, supportedLanguages } from '../src/index';

const src = resolve(import.meta.dirname, '..', 'src');
const STATIC = /^\s*(?:import|export)\s+(?!type\b)(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]/gm;

function resolveLocal(from: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null;
  const base = resolve(dirname(from), spec);
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts')]) {
    try {
      readFileSync(candidate);
      return candidate;
    } catch {
      // try the next
    }
  }
  return null;
}

function staticGraph(entry: string): Set<string> {
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    if (file.endsWith('.json')) return;
    for (const match of readFileSync(file, 'utf8').matchAll(STATIC)) {
      const spec = match[1] ?? '';
      const target = resolveLocal(file, spec);
      if (target) visit(target);
    }
  };
  visit(entry);
  return seen;
}

const catalogsOf = (files: Set<string>) => [...files].filter((f) => f.endsWith('.json')).map((f) => f.slice(src.length - 3));

describe('entry points', () => {
  it('the main entry imports no catalog statically', () => {
    expect(catalogsOf(staticGraph(join(src, 'index.ts')))).toEqual([]);
  });

  it('the bundled entry imports every catalog', () => {
    expect(catalogsOf(staticGraph(join(src, 'bundled.ts')))).toHaveLength(supportedLanguages.length * namespaces.length);
  });
});
