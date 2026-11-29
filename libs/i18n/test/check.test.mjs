// Runs scripts/check.mjs on small catalogs written to a temporary folder.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const checker = resolve(here, '../scripts/check.mjs');
const made = [];

/**
 * Writes catalogs and runs the checker on them.
 * @param {Record<string, Record<string, unknown>>} catalogs `{ en: { common: {...} }, es: {...} }`
 * @param {unknown} [allowlist] contents of same-as-english.json, if any
 */
function check(catalogs, allowlist) {
  const dir = mkdtempSync(join(tmpdir(), 'i18n-check-'));
  made.push(dir);
  for (const [lang, namespaces] of Object.entries(catalogs)) {
    mkdirSync(join(dir, lang));
    for (const [ns, body] of Object.entries(namespaces)) {
      writeFileSync(join(dir, lang, `${ns}.json`), JSON.stringify(body));
    }
  }
  if (allowlist !== undefined) writeFileSync(join(dir, 'same-as-english.json'), JSON.stringify(allowlist));
  const run = spawnSync(process.execPath, [checker, dir], { encoding: 'utf8' });
  return { code: run.status, out: `${run.stdout}${run.stderr}` };
}

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const enCommon = { appName: 'Acme', save: 'Save the project now', engine: 'pdfLaTeX' };
const esCommon = { appName: 'Acme', save: 'Guardar el proyecto ahora', engine: 'pdfLaTeX' };
const allow = { '*': ['common:appName', 'common:engine'] };

describe('check.mjs', () => {
  it('passes complete catalogs and reports the key count', () => {
    const r = check({ en: { common: enCommon }, es: { common: esCommon } }, allow);
    expect(r.out).toContain('2 languages, 3 keys');
    expect(r.code).toBe(0);
  });

  it('fails when a language lacks a key that en has', () => {
    const r = check({ en: { common: enCommon }, es: { common: { appName: 'Acme', engine: 'pdfLaTeX' } } }, allow);
    expect(r.code).toBe(1);
    expect(r.out).toContain('es: missing common:save');
  });

  it('fails when a language lacks a whole namespace', () => {
    const r = check({ en: { common: enCommon, pdf: { zoomIn: 'Zoom in' } }, es: { common: esCommon } }, allow);
    expect(r.code).toBe(1);
    expect(r.out).toContain('es: missing pdf:zoomIn');
  });

  it('fails when a language has a key en lacks', () => {
    const r = check({ en: { common: enCommon }, es: { common: { ...esCommon, extra: 'Algo' } } }, allow);
    expect(r.code).toBe(1);
    expect(r.out).toContain('es: extra common:extra');
  });

  it('fails when a string longer than three words is still English', () => {
    const r = check({ en: { common: enCommon }, es: { common: { ...esCommon, save: 'Save the project now' } } }, allow);
    expect(r.code).toBe(1);
    expect(r.out).toContain('es: common:save is the same as English');
  });

  it('fails on a short string identical to English unless it is allowlisted', () => {
    const catalogs = { en: { common: enCommon }, es: { common: esCommon } };
    const r = check(catalogs, { '*': ['common:appName'] });
    expect(r.code).toBe(1);
    expect(r.out).toContain('es: common:engine is the same as English');
    expect(check(catalogs, { '*': ['common:appName'], es: ['common:engine'] }).code).toBe(0);
  });

  it('fails on an allowlist entry for a key that does not exist', () => {
    const r = check({ en: { common: enCommon }, es: { common: esCommon } }, { '*': [...allow['*'], 'common:gone'] });
    expect(r.code).toBe(1);
    expect(r.out).toContain('allowlist: common:gone is not a key in en');
  });

  it('requires exactly the plural forms each language uses', () => {
    const en = { common: { ...enCommon, files_one: '{{count}} file', files_other: '{{count}} files' } };
    const esOk = { common: { ...esCommon, files_one: '{{count}} archivo', files_many: '{{count}} de archivos', files_other: '{{count}} archivos' } };
    expect(check({ en, es: esOk }, allow).code).toBe(0);

    const esNoMany = { common: { ...esCommon, files_one: '{{count}} archivo', files_other: '{{count}} archivos' } };
    const r1 = check({ en, es: esNoMany }, allow);
    expect(r1.code).toBe(1);
    expect(r1.out).toContain('es: missing common:files_many');

    const deExtra = { common: { ...esCommon, files_one: '{{count}} Datei', files_many: '{{count}} Dateien', files_other: '{{count}} Dateien' } };
    const r2 = check({ en, de: deExtra }, allow);
    expect(r2.code).toBe(1);
    expect(r2.out).toContain('de: extra common:files_many');
  });

  it('fails when en itself lacks a plural form', () => {
    const r = check({ en: { common: { ...enCommon, files_other: '{{count}} files' } } }, allow);
    expect(r.code).toBe(1);
    expect(r.out).toContain('en: missing common:files_one');
  });

  it('fails when a translation drops or invents an interpolation variable', () => {
    const en = { common: { ...enCommon, page: 'Page {{page}} of {{total}}' } };
    const r = check({ en, es: { common: { ...esCommon, page: 'Página {{pagina}} de {{total}}' } } }, allow);
    expect(r.code).toBe(1);
    expect(r.out).toContain('es: common:page has variables {{pagina}} {{total}}, en has {{page}} {{total}}');
  });

  it("keeps CodeMirror's $ placeholder", () => {
    const en = { editor: { replaced: 'replaced $ matches' } };
    const ok = check({ en, es: { editor: { replaced: 'se reemplazaron $ coincidencias' } } });
    expect(ok.code).toBe(0);
    const bad = check({ en, es: { editor: { replaced: 'se reemplazaron las coincidencias' } } });
    expect(bad.code).toBe(1);
    expect(bad.out).toContain('es: editor:replaced');
  });

  it('fails when the product name is written outside common:appName', () => {
    const en = { common: enCommon, landing: { title: 'Welcome to Acme' } };
    const es = { common: esCommon, landing: { title: 'Bienvenido a Acme' } };
    const r = check({ en, es }, allow);
    expect(r.code).toBe(1);
    expect(r.out).toContain('en: landing:title names the product; use $t(common:appName)');
    const nested = check(
      { en: { ...en, landing: { title: 'Welcome to $t(common:appName)' } }, es: { ...es, landing: { title: 'Bienvenido a $t(common:appName)' } } },
      allow,
    );
    expect(nested.code).toBe(0);
  });

  it('fails on empty and non-string values', () => {
    const r = check({ en: { common: { ...enCommon, empty: '', num: 3 } } }, allow);
    expect(r.code).toBe(1);
    expect(r.out).toContain('en: common:empty is empty');
    expect(r.out).toContain('en: common:num is not a string');
  });
});
