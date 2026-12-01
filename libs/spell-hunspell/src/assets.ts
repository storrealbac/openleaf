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

export function assetsFor(language: SpellLanguage, base: string = globalThis.location.href): SpellAssets {
  const d = DICTIONARIES[language];
  return { wasm: new URL(wasm, base).href, aff: new URL(d.aff, base).href, dic: new URL(d.dic, base).href };
}
