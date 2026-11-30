import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { planImport } from '@core/domain';
import { createZipArchive } from '@lib/archive-zip';
import { buildTemplates, MAX_ZIP_BYTES, parseRecord, readTemplates, TEMPLATE_CATEGORIES, zipFiles } from '../scripts/templates';

const templates = readTemplates();
const text = new TextDecoder();
const CC0_DEED = 'https://creativecommons.org/publicdomain/zero/1.0/';

describe('gallery templates', () => {
  it('has ten to twelve templates with valid, unique records, in gallery order', () => {
    expect(templates.length).toBeGreaterThanOrEqual(10);
    expect(templates.length).toBeLessThanOrEqual(12);
    const ids = templates.map((t) => t.record.id);
    expect(new Set(ids).size).toBe(ids.length);
    const ranks = templates.map((t) => TEMPLATE_CATEGORIES.indexOf(t.record.category));
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    for (const t of templates) expect(t.record.mainFile).toBe('main.tex');
  });

  it('rejects a record that does not match the contract', () => {
    const good = { id: 'x', category: 'article', engine: 'pdflatex', mainFile: 'main.tex', pages: 1, uses: ['article'] };
    expect(parseRecord('x', good)).toEqual(good);
    expect(() => parseRecord('y', good)).toThrow(/folder's name/);
    expect(() => parseRecord('x', { ...good, category: 'book' })).toThrow(/category/);
    expect(() => parseRecord('x', { ...good, pages: 0 })).toThrow(/pages/);
    expect(() => parseRecord('x', { ...good, extra: true })).toThrow(/exactly/);
  });

  it('dedicates every text file to the public domain in its first lines', () => {
    for (const { record, files } of templates) {
      for (const file of files.filter((f) => /\.(tex|bib)$/.test(f.path))) {
        const head = text.decode(file.bytes).split('\n').slice(0, 12).join('\n');
        expect(head, `${record.id}/${file.path}`).toContain('CC0 1.0');
        expect(head, `${record.id}/${file.path}`).toContain(CC0_DEED);
      }
    }
  });

  it('uses nothing that needs shell escape, fontspec under pdfLaTeX, or filler text', () => {
    for (const { record, files } of templates) {
      for (const file of files.filter((f) => f.path.endsWith('.tex'))) {
        const source = text.decode(file.bytes);
        expect(source, `${record.id}/${file.path}`).not.toMatch(/\\usepackage(\[[^\]]*\])?\{[^}]*\b(minted|pythontex|svg|shellesc)\b|\\write18|lorem ipsum|\\lipsum|\\blindtext/i);
        if (record.engine === 'pdflatex') expect(source, `${record.id}/${file.path}`).not.toMatch(/\{fontspec\}|\{polyglossia\}/);
      }
    }
  });

  it('zips each template under the size limit, the same bytes every time', () => {
    for (const { record, files } of templates) {
      const zip = zipFiles(files);
      expect(zip.length, record.id).toBeLessThan(MAX_ZIP_BYTES);
      expect(zipFiles(files)).toEqual(zip);
    }
  });

  it('builds the same files twice, with the records in templates.json', () => {
    const a = mkdtempSync(join(tmpdir(), 'templates-a-'));
    const b = mkdtempSync(join(tmpdir(), 'templates-b-'));
    buildTemplates(undefined, a);
    buildTemplates(undefined, b);
    const names = readdirSync(a).sort();
    expect(readdirSync(b).sort()).toEqual(names);
    for (const id of templates.map((t) => t.record.id)) expect(names).toContain(`${id}.zip`);
    for (const name of names) expect(readFileSync(join(b, name)), name).toEqual(readFileSync(join(a, name)));
    expect(JSON.parse(readFileSync(join(a, 'templates.json'), 'utf8'))).toEqual(templates.map((t) => t.record));
  });

  it('imports as the record says: every file kept, main.tex as main file, the right engine', async () => {
    const archive = createZipArchive();
    for (const { record, files } of templates) {
      const entries = await archive.unzip(zipFiles(files));
      expect(entries.map((e) => e.path).sort(), record.id).toEqual(files.map((f) => f.path));
      const plan = planImport(entries);
      expect(plan.skipped, record.id).toEqual([]);
      expect(plan.mainFile, record.id).toBe(record.mainFile);
      expect(plan.engine, record.id).toBe(record.engine);
    }
  });

  it('has a name and a description in every language, and a name for every category', () => {
    const locales = resolve(import.meta.dirname, '..', '..', '..', 'libs', 'i18n', 'locales');
    for (const language of ['en', 'es', 'de', 'fr']) {
      const catalog = JSON.parse(readFileSync(join(locales, language, 'projects.json'), 'utf8')) as {
        templates?: { categories?: Record<string, string>; items?: Record<string, { name?: string; description?: string }> };
      };
      for (const category of TEMPLATE_CATEGORIES) expect(catalog.templates?.categories?.[category], `${language} ${category}`).toBeTruthy();
      for (const { record } of templates) {
        expect(catalog.templates?.items?.[record.id]?.name, `${language} ${record.id}`).toBeTruthy();
        expect(catalog.templates?.items?.[record.id]?.description, `${language} ${record.id}`).toBeTruthy();
      }
    }
  });

  it('is listed in the corpus, with the text its PDF must contain', () => {
    const corpus = JSON.parse(readFileSync(resolve(import.meta.dirname, '..', '..', '..', 'tests', 'corpus', 'templates.json'), 'utf8')) as Record<string, { mustContain: string[] }>;
    expect(Object.keys(corpus).sort()).toEqual(templates.map((t) => t.record.id).sort());
  });
});
