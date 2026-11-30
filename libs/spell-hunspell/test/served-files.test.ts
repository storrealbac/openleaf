// A file that is gone after a deploy is answered by the single-page host with index.html and status
// 200. Such a page never reaches Hunspell: open rejects with SpellUnavailableError.
import { afterEach, describe, expect, it } from 'vitest';
import { SPELL_LANGUAGES, SpellUnavailableError, type SpellChecker } from '@core/application';
import { assetsFor, createHunspellSpellCheck, type SpellAssets } from '../src/index';
import { isAff, isDic, isWasm } from '../src/validate';

const PAGE = '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>Openleaf</title></head><body><div id="root"></div></body></html>\n';
const urls: string[] = [];
/** A URL that answers `text` with status 200, as the host answers an unknown path. */
function served(text: string, type = 'text/html'): string {
  const url = URL.createObjectURL(new Blob([text], { type }));
  urls.push(url);
  return url;
}
const open: SpellChecker[] = [];
afterEach(() => {
  for (const u of urls.splice(0)) URL.revokeObjectURL(u);
  for (const c of open.splice(0)) c.close();
});

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

const bytes = (s: string): Uint8Array => new TextEncoder().encode(s);
const withBom = (s: string): Uint8Array => new Uint8Array([0xef, 0xbb, 0xbf, ...bytes(s)]);
const fetched = async (url: string): Promise<Uint8Array> => new Uint8Array(await (await fetch(url)).arrayBuffer());

describe('files answered with a page', () => {
  for (const file of ['wasm', 'aff', 'dic'] as const) {
    it(`the ${file} answered with an HTML page and status 200 gives SpellUnavailableError; a later open with good files works`, async () => {
      let swap = true;
      const port = createHunspellSpellCheck({
        assets: (language): SpellAssets => {
          const good = assetsFor(language);
          if (!swap) return good;
          swap = false;
          return { ...good, [file]: served(PAGE) };
        },
      });
      const page = await fetch(served(PAGE));
      expect(page.status).toBe(200);
      expect(await rejection(port.open('de'))).toBeInstanceOf(SpellUnavailableError);
      const de = await port.open('de');
      open.push(de);
      expect(await de.check(['Lebenslauf', 'Lebenslaauf'])).toEqual([true, false]);
    });
  }

  it('the checks accept the five real dictionaries and the real engine', async () => {
    const wasm = await fetched(assetsFor('de').wasm);
    expect(isWasm(wasm)).toBe(true);
    for (const language of SPELL_LANGUAGES) {
      const a = assetsFor(language);
      expect(isAff(await fetched(a.aff)), language).toBe(true);
      expect(isDic(await fetched(a.dic)), language).toBe(true);
    }
  });

  it('the five real dictionaries still open', { timeout: 60_000 }, async () => {
    const port = createHunspellSpellCheck();
    for (const language of SPELL_LANGUAGES) {
      const c = await port.open(language);
      expect(await c.check(['xx'])).toHaveLength(1);
      c.close();
    }
  });

  it('refuses <!doctype html> in any letter case, with or without a byte order mark or leading blank lines', () => {
    const pages = ['<!doctype html><html></html>', '<!DOCTYPE HTML>\n<html>', '<!DocType Html>', '\n\n  \r\n<!doctype html>', '<html><body></body></html>', '<?xml version="1.0"?><html/>'];
    for (const p of pages) {
      for (const b of [bytes(p), withBom(p)]) {
        expect(isAff(b), JSON.stringify(p)).toBe(false);
        expect(isDic(b), JSON.stringify(p)).toBe(false);
        expect(isWasm(b), JSON.stringify(p)).toBe(false);
      }
    }
    expect(isAff(bytes(''))).toBe(false);
    expect(isAff(withBom('SET UTF-8\n'))).toBe(true);
    expect(isAff(bytes('\n# comment\nSET UTF-8\n'))).toBe(true);
    expect(isDic(withBom('12\nword\n'))).toBe(true);
    expect(isDic(bytes('12 words\n'))).toBe(false);
    expect(isDic(bytes('12\r\nword\r\n'))).toBe(true);
  });
});
