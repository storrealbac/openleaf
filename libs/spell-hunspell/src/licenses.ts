// The engine and the dictionaries this package puts in the build, with the licence each is taken
// under, for the app's "Licenses" page. Every `notices` path is relative to this package's root and
// is a file in licenses/ copied byte for byte from the npm package (test/licenses.test.ts checks
// that against node_modules), except licenses/GPL-3.0.txt: no package ships the GPL-3.0 text, which
// GPL-3.0 §4 asks to give with German and Spanish; it is the FSF's text (sha256 8ceb4b9e…b903).

export interface SpellLicense {
  /** The npm package. */
  package: string;
  /** Pinned exactly in package.json. */
  version: string;
  /** What it is, in a few words. */
  what: string;
  /** The SPDX expression the package.json states. */
  declared: string;
  /** The licence chosen among those offered (SPDX). */
  chosen: string;
  /** The copyright line, as the shipped notice gives it. */
  copyright: string;
  /** Where the source (the preferred form for modification) is. */
  source: string[];
  /** The notices to show, relative to the package root. */
  notices: string[];
  /** Anything a reader of the page should know. */
  note?: string;
}

export const SPELL_LICENSES: readonly SpellLicense[] = Object.freeze([
  {
    package: 'hunspell-wasm',
    version: '0.3.0',
    what: 'Hunspell, the spell checking engine, compiled to WebAssembly (wasm/hunspell.wasm and its Emscripten glue wasm/hunspell.js)',
    declared: '(LGPL-2.0 OR GPL-2.0 OR MPL-1.1)',
    chosen: 'LGPL-2.1-or-later',
    copyright:
      'Hunspell: Copyright (C) 2002-2005 Kevin Hendricks (MySpell) and Németh László (Hunspell), and the Hunspell contributors. WebAssembly port: Rotem Dan.',
    source: ['https://github.com/rotemdan/hunspell-wasm', 'https://github.com/hunspell/hunspell'],
    notices: ['licenses/hunspell-wasm/COPYING.LESSER', 'licenses/hunspell-wasm/COPYING', 'licenses/hunspell-wasm/COPYING.MPL'],
    note: 'The package ships the three licence texts and no copyright line; the line above is from Hunspell\'s own licence header. Hunspell is offered under MPL 1.1, GPL 2.0 or later, or LGPL 2.1 or later; the package.json says LGPL-2.0, GPL-2.0 and MPL-1.1, and its COPYING.LESSER is the LGPL 2.1.',
  },
  {
    package: 'dictionary-en',
    version: '4.0.0',
    what: 'English (United States) dictionary: SCOWL en_US, size 60, version 2020.12.07',
    declared: '(MIT AND BSD)',
    chosen: 'SCOWL (Kevin Atkinson\'s permissive notice) and the Ispell BSD-style notice of the affix file',
    copyright: 'Copyright 2000-2018 by Kevin Atkinson, and the copyrights listed in the notice (Geoff Kuenning for the affix file, among others).',
    source: ['http://wordlist.aspell.net/', 'https://github.com/en-wl/wordlist', 'https://github.com/wooorm/dictionaries/tree/main/dictionaries/en'],
    notices: ['licenses/dictionary-en/license'],
  },
  {
    package: 'dictionary-en-gb',
    version: '3.0.0',
    what: 'English (United Kingdom, -ise) dictionary: SCOWL en_GB-ise, size 60, version 2020.12.07',
    declared: '(MIT AND BSD)',
    chosen: 'SCOWL (Kevin Atkinson\'s permissive notice) and the Ispell BSD-style notice of the affix file',
    copyright: 'Copyright 2000-2018 by Kevin Atkinson, and the copyrights listed in the notice (Geoff Kuenning for the affix file, among others).',
    source: ['http://wordlist.aspell.net/', 'https://github.com/en-wl/wordlist', 'https://github.com/wooorm/dictionaries/tree/main/dictionaries/en-GB'],
    notices: ['licenses/dictionary-en-gb/license'],
  },
  {
    package: 'dictionary-es',
    version: '4.0.0',
    what: 'Spanish (Spain) dictionary: RLA-ES es_ES, version 2.8',
    declared: '(GPL-3.0 OR LGPL-3.0 OR MPL-1.1)',
    chosen: 'GPL-3.0-or-later',
    copyright: 'Santiago Bosio and the contributors named in the notice.',
    source: ['https://github.com/sbosio/rla-es', 'https://github.com/wooorm/dictionaries/tree/main/dictionaries/es'],
    notices: ['licenses/dictionary-es/license', 'licenses/GPL-3.0.txt'],
    note: 'The notice grants GPL 3 or later, LGPL 3 or later, or MPL 1.1 or later; the package.json omits "or later".',
  },
  {
    package: 'dictionary-de',
    version: '3.0.0',
    what: 'German (Germany) dictionary: igerman98',
    declared: '(GPL-2.0 OR GPL-3.0)',
    chosen: 'GPL-3.0-only',
    copyright: 'Copyright (C) 1999-2016 Björn Jacke <bjoern@j3e.de>.',
    source: ['https://www.j3e.de/ispell/igerman98/', 'https://github.com/wooorm/dictionaries/tree/main/dictionaries/de'],
    notices: ['licenses/dictionary-de/license', 'licenses/GPL-3.0.txt'],
    note: 'The .aff and .dic are generated from igerman98\'s own word lists, which are its source; they are at the first address above.',
  },
  {
    package: 'dictionary-fr',
    version: '3.0.0',
    what: 'French dictionary: Grammalecte "Dictionnaires orthographiques français", version 7.5',
    declared: 'MPL-2.0',
    chosen: 'MPL-2.0',
    copyright: 'Olivier R. and the contributors named in the notice (Grammalecte, Dicollecte).',
    source: ['https://grammalecte.net/', 'https://github.com/wooorm/dictionaries/tree/main/dictionaries/fr'],
    notices: ['licenses/dictionary-fr/license'],
    note: 'The MPL 2.0 text is at https://www.mozilla.org/MPL/2.0/, as the notice says.',
  },
]);
