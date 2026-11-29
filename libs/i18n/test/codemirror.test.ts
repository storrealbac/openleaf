// The phrases map must cover every English phrase the installed CodeMirror
// packages look up, because CodeMirror finds translations by that string.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { initI18n } from '../src/bundled';
import { codemirrorPhraseKeys, codemirrorPhrases, supportedLanguages } from '../src/index';

const require = createRequire(import.meta.url);
const PACKAGES = ['search', 'lint', 'autocomplete', 'language', 'view', 'commands'];

/** Every string literal passed to `phrase(...)` / `state.phrase(...)` in a package's build. */
function phrasesIn(pkg: string): string[] {
  const entry = require.resolve(`@codemirror/${pkg}`);
  const source = readFileSync(join(dirname(entry), 'index.js'), 'utf8');
  const found = new Set<string>();
  for (const call of source.matchAll(/\bphrase\(([^()]*)\)/g)) {
    for (const literal of (call[1] ?? '').matchAll(/"((?:[^"\\]|\\.)*)"/g)) found.add(JSON.parse(`"${literal[1]}"`));
  }
  return [...found];
}

describe('CodeMirror phrases', () => {
  it('finds phrases in the installed packages (sanity check of the scan)', () => {
    expect(phrasesIn('search')).toContain('Find');
    expect(phrasesIn('lint')).toContain('No diagnostics');
  });

  for (const pkg of PACKAGES) {
    it(`covers every phrase of @codemirror/${pkg}`, () => {
      const missing = phrasesIn(pkg).filter((p) => !(p in codemirrorPhraseKeys));
      expect(missing).toEqual([]);
    });
  }

  it('maps each English phrase to its translation', () => {
    const es = codemirrorPhrases(initI18n('es').getFixedT(null, 'editor'));
    expect(es['Find']).toBe('Buscar');
    expect(es['replaced $ matches']).toContain('$');
    const en = codemirrorPhrases(initI18n('en').getFixedT(null, 'editor'));
    for (const [phrase, translated] of Object.entries(en)) expect(translated).toBe(phrase);
  });

  it('translates every phrase in every language', () => {
    for (const lng of supportedLanguages) {
      const map = codemirrorPhrases(initI18n(lng).getFixedT(null, 'editor'));
      expect(Object.keys(map).sort()).toEqual(Object.keys(codemirrorPhraseKeys).sort());
      for (const value of Object.values(map)) expect(value).not.toMatch(/^codemirror\./);
    }
  });
});
