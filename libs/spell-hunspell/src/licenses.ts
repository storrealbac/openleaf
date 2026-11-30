// The engine and the dictionaries this package puts in the build, and what else is compiled into the
// engine's .wasm, with the licence each is taken under, for the app's "Licenses" page. Every
// `notices` path is relative to this package's root and is a file in licenses/. For an npm package
// it is copied byte for byte from the package (test/licenses.test.ts checks that against
// node_modules). The others were found on the machine that wrote this, never fetched:
// - licenses/GPL-3.0.txt: no package ships the GPL-3.0 text, which GPL-3.0 §4 asks to give with
//   German and Spanish; the FSF's text (sha256 8ceb4b9e…b903) from Fedora's /usr/share/licenses.
// - licenses/emscripten/LICENSE: Emscripten's LICENSE as reproduced in playwright-core 1.65.1's
//   lib/webp_codec.LICENSE (from its line "Emscripten is available under 2 licenses" to the end).
// - licenses/llvm/LICENSE.TXT: the LLVM project's licence (Apache-2.0 with LLVM Exceptions, and
//   the legacy University of Illinois/NCSA licence), as Fedora's llvm 21.1.8 package installs it in
//   /usr/share/licenses/llvm; libc++ and libc++abi are LLVM projects under that licence.
// - licenses/musl/COPYRIGHT: downloaded on 2026-11-30 (the owner's decision of that day allows
//   licence texts from each project's own repository) from musl's repository at the release
//   Emscripten's copy is taken from, v1.2.5:
//   https://git.musl-libc.org/cgit/musl/plain/COPYRIGHT?h=v1.2.5
//   (sha256 f9bc4423732350eb0b3f7ed7e91d530298476f8fec0c6c427a1c04ade22655af; the copy in
//   Emscripten 5.0.4, system/lib/libc/musl/COPYRIGHT, has the same hash).
// A component whose text was not found has `notices: null`: it must be added before the site is
// published (MISSING_NOTICES lists them).

export interface SpellLicense {
  /** `package`: an npm dependency of this package; `built-in`: compiled into hunspell-wasm's .wasm or glue. */
  kind: 'package' | 'built-in';
  /** The npm package, or the component's name. */
  package: string;
  /** Pinned exactly in package.json, or for a built-in part, which build carries it. */
  version: string;
  /** What it is, in a few words. */
  what: string;
  /** The SPDX expression the package.json (or the component's own licence) states. */
  declared: string;
  /** The licence chosen among those offered (SPDX). */
  chosen: string;
  /** The copyright line, as the shipped notice gives it. */
  copyright: string;
  /** Where the source (the preferred form for modification) is. */
  source: string[];
  /** The notices to show, relative to the package root; null: the text is still missing. */
  notices: string[] | null;
  /** Anything a reader of the page should know. */
  note?: string;
}

export const SPELL_LICENSES: readonly SpellLicense[] = Object.freeze([
  {
    kind: 'package',
    package: 'hunspell-wasm',
    version: '0.3.0',
    what: 'Hunspell, the spell checking engine, compiled to WebAssembly (wasm/hunspell.wasm and its Emscripten glue wasm/hunspell.js)',
    declared: '(LGPL-2.0 OR GPL-2.0 OR MPL-1.1)',
    chosen: 'LGPL-2.1-or-later',
    copyright:
      'Copyright (C) 2002-2022 Németh László. Hunspell is based on MySpell which is Copyright (C) 2002 Kevin Hendricks. WebAssembly build: the hunspell-wasm package by Rotem Dan.',
    source: ['https://github.com/rotemdan/hunspell-wasm', 'https://github.com/hunspell/hunspell'],
    notices: ['licenses/hunspell-wasm/COPYING.LESSER', 'licenses/hunspell-wasm/COPYING', 'licenses/hunspell-wasm/COPYING.MPL'],
    note: 'The npm package ships the three licence texts and no copyright line; the copyright line above is taken from license.hunspell of github.com/hunspell/hunspell, as read on 2026-11-30 (it goes on to list the contributors). Hunspell is offered under MPL 1.1, GPL 2.0 or later, or LGPL 2.1 or later; the package.json says LGPL-2.0, GPL-2.0 and MPL-1.1, and its COPYING.LESSER is the LGPL 2.1.',
  },
  {
    kind: 'package',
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
    kind: 'package',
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
    kind: 'package',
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
    kind: 'package',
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
    kind: 'package',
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
  {
    kind: 'built-in',
    package: 'Emscripten',
    version: 'the runtime and glue of hunspell-wasm 0.3.0 (wasm/hunspell.js, and the runtime linked into wasm/hunspell.wasm)',
    what: 'The compiler toolchain\'s JavaScript glue and runtime library',
    declared: 'MIT OR NCSA',
    chosen: 'MIT',
    copyright: 'Copyright (c) 2010-2014 Emscripten authors, see AUTHORS file.',
    source: ['https://github.com/emscripten-core/emscripten'],
    notices: ['licenses/emscripten/LICENSE'],
    note: 'Text copied from playwright-core 1.65.1 (lib/webp_codec.LICENSE), which reproduces Emscripten\'s LICENSE; not compared with the upstream file.',
  },
  {
    kind: 'built-in',
    package: 'musl libc',
    version: 'the copy in Emscripten, linked into hunspell-wasm 0.3.0\'s wasm/hunspell.wasm',
    what: 'The C standard library',
    declared: 'MIT',
    chosen: 'MIT',
    copyright: 'Copyright © 2005-2020 Rich Felker, et al. (musl\'s COPYRIGHT file, which names the other authors and contributors).',
    source: ['https://musl.libc.org/', 'https://git.musl-libc.org/cgit/musl', 'https://github.com/emscripten-core/emscripten/tree/main/system/lib/libc/musl'],
    notices: ['licenses/musl/COPYRIGHT'],
    note: 'Emscripten carries musl 1.2.5 with its own changes. The COPYRIGHT text was downloaded on 2026-11-30 from https://git.musl-libc.org/cgit/musl/plain/COPYRIGHT?h=v1.2.5 (sha256 f9bc4423732350eb0b3f7ed7e91d530298476f8fec0c6c427a1c04ade22655af), the same bytes as Emscripten 5.0.4\'s copy.',
  },
  {
    kind: 'built-in',
    package: 'libc++ and libc++abi',
    version: 'the copies in Emscripten, linked into hunspell-wasm 0.3.0\'s wasm/hunspell.wasm',
    what: 'The C++ standard library (Hunspell is written in C++)',
    declared: 'Apache-2.0 WITH LLVM-exception',
    chosen: 'Apache-2.0 WITH LLVM-exception',
    copyright: 'The LLVM project contributors.',
    source: ['https://github.com/llvm/llvm-project/tree/main/libcxx', 'https://github.com/llvm/llvm-project/tree/main/libcxxabi'],
    notices: ['licenses/llvm/LICENSE.TXT'],
    note: 'The LLVM project\'s licence text, from Fedora\'s llvm 21.1.8 package; libc++ and libc++abi are under the same licence.',
  },
]);

/** The components whose notice text is still missing: to add before the site is published. */
export const MISSING_NOTICES: readonly string[] = Object.freeze(SPELL_LICENSES.filter((l) => l.notices === null).map((l) => l.package));
