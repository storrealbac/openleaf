// The engine and the dictionaries as static files of the build.
//
// Each import below gives only a URL: Vite copies the file into the build under a content-hashed
// name (`?url`; `no-inline` so the 3 KB English `.aff` files are files too, never inlined in the
// bundle) and, in the dev server and in vitest's browser mode, serves it from where it lies. Nothing
// is downloaded until a worker fetches the URLs of the one language it opens. The URLs honour Vite's
// `base`, so a build served from a sub-path finds them.
//
// The `dictionary-*` packages export only their `index.js`, which reads the files with Node's `fs`;
// their `exports` map hides `index.aff` and `index.dic` from a bare specifier. So the files are
// imported by a path relative to this file through this package's own `node_modules` (where Bun's
// isolated install links every dependency), which Vite resolves on the file system without the `exports` check. The
// same files are what the npm package ships, pinned in package.json and the lockfile; no copy is
// committed to git.
import wasm from 'hunspell-wasm/wasm/hunspell.wasm?url&no-inline';
import deAff from '../node_modules/dictionary-de/index.aff?url&no-inline';
import deDic from '../node_modules/dictionary-de/index.dic?url&no-inline';
import enGbAff from '../node_modules/dictionary-en-gb/index.aff?url&no-inline';
import enGbDic from '../node_modules/dictionary-en-gb/index.dic?url&no-inline';
import enUsAff from '../node_modules/dictionary-en/index.aff?url&no-inline';
import enUsDic from '../node_modules/dictionary-en/index.dic?url&no-inline';
import esAff from '../node_modules/dictionary-es/index.aff?url&no-inline';
import esDic from '../node_modules/dictionary-es/index.dic?url&no-inline';
import frAff from '../node_modules/dictionary-fr/index.aff?url&no-inline';
import frDic from '../node_modules/dictionary-fr/index.dic?url&no-inline';
import type { SpellLanguage } from '@core/application';

export interface SpellAssets {
  /** The engine's WebAssembly module. */
  wasm: string;
  aff: string;
  dic: string;
}

const DICTIONARIES: Readonly<Record<SpellLanguage, { aff: string; dic: string }>> = {
  'en-US': { aff: enUsAff, dic: enUsDic },
  'en-GB': { aff: enGbAff, dic: enGbDic },
  es: { aff: esAff, dic: esDic },
  de: { aff: deAff, dic: deDic },
  fr: { aff: frAff, dic: frDic },
};

/** Absolute URLs (on the page's own origin) of the files one language needs. */
export function assetsFor(language: SpellLanguage, base: string = globalThis.location.href): SpellAssets {
  const d = DICTIONARIES[language];
  return { wasm: new URL(wasm, base).href, aff: new URL(d.aff, base).href, dic: new URL(d.dic, base).href };
}
