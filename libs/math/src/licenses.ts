// What this package puts in the build, with the licence each part is taken under, for the app's
// "Licenses" page (same shape as @lib/spell-hunspell's SPELL_LICENSES). Every `notices` path is
// relative to this package's root and is a file in licenses/, copied byte for byte from the npm
// package (test/licenses.test.ts checks that against node_modules), except as said below.
//
// Only @mathjax/src ships a licence file. @mathjax/mathjax-newcm-font 4.1.3 declares Apache-2.0 in
// its package.json and ships no licence or notice file. Its glyphs come from the New Computer
// Modern fonts (its def/mathjax-newcm.ts loads NewCMMath-Book.otf, NewCM10-Regular.otf and others),
// and every one of its 105 WOFF2 files says so in its own name table (name ID 0, read on
// 2026-11-30 by decoding the files as installed):
//   "Copyright (c) 2024 MathJax, Inc. (www.mathjax.org) / Original copyright: (C) 2019-2021 Antonis
//   Tsolomitis. This work is released under the GUST Font License -- see
//   http://tug.org/fonts/licenses/GUST-FONT-LICENSE.txt for details."
// No package and nothing on this machine carries that text, so it was downloaded on 2026-11-30:
// - licenses/new-computer-modern/GUST-FONT-LICENSE.txt from the URL the fonts name (version 1.0,
//   22 June 2009; sha256 49ea6cb9…8050);
// - licenses/new-computer-modern/lppl-1-3c.txt, the LaTeX Project Public License 1.3c that the GUST
//   Font License grants under, from https://www.latex-project.org/lppl/lppl-1-3c.txt
//   (sha256 c1ae6e17…e163).

export interface MathLicense {
  /** `package`: an npm dependency of this package; `built-in`: a work carried inside one. */
  kind: 'package' | 'built-in';
  /** The npm package, or the work's name. */
  package: string;
  /** Pinned exactly in package.json, or for a built-in part, which package carries it. */
  version: string;
  /** What it is, in a few words. */
  what: string;
  /** The SPDX expression the package.json (or the work's own licence) states. */
  declared: string;
  /** The licence chosen among those offered (SPDX, or the licence's name). */
  chosen: string;
  /** The copyright line. */
  copyright: string;
  /** Where the source (the preferred form for modification) is. */
  source: string[];
  /** The notices to show, relative to the package root; null: the text is still missing. */
  notices: string[] | null;
  /** Anything a reader of the page should know. */
  note?: string;
}

export const MATH_LICENSES: readonly MathLicense[] = Object.freeze([
  {
    kind: 'package',
    package: '@mathjax/src',
    version: '4.1.3',
    what: 'MathJax, the TeX typesetting engine: its TeX input (base, ams, newcommand, mathtools, boldsymbol, configmacros), CommonHTML output, browser adaptor, assistive MathML and safe filter',
    declared: 'Apache-2.0',
    chosen: 'Apache-2.0',
    copyright: 'Copyright (c) 2009-2026 The MathJax Consortium (the source files say "Copyright (c) 2017-2026 The MathJax Consortium" or earlier years).',
    source: ['https://github.com/mathjax/MathJax-src'],
    notices: ['licenses/mathjax-src/LICENSE'],
    note: 'The package ships no NOTICE file. Of its dependencies (speech-rule-engine, mj-context-menu, mhchemparser) none is imported, so none is in the build.',
  },
  {
    kind: 'package',
    package: '@mathjax/mathjax-newcm-font',
    version: '4.1.3',
    what: 'MathJax\'s New Computer Modern font for CommonHTML output: the font data modules and the WOFF2 faces',
    declared: 'Apache-2.0',
    chosen: 'Apache-2.0',
    copyright: 'Copyright (c) 2024 MathJax, Inc. (www.mathjax.org), as each WOFF2 file\'s name table says.',
    source: ['https://github.com/mathjax/MathJax-fonts'],
    notices: ['licenses/mathjax-src/LICENSE'],
    note: 'The package ships no licence file; its package.json declares Apache-2.0 (for the font data modules), whose text is the one @mathjax/src ships. The glyphs in its WOFF2 files are under the GUST Font License: see New Computer Modern.',
  },
  {
    kind: 'built-in',
    package: 'New Computer Modern',
    version: 'the glyphs in @mathjax/mathjax-newcm-font 4.1.3\'s WOFF2 files',
    what: 'The typefaces the WOFF2 faces are made from (NewCMMath, NewCM10, NewCMSans10 and others)',
    declared: 'GUST Font License (stated in the name table of each of the 105 WOFF2 files)',
    chosen: 'GUST Font License 1.0 (LPPL-1.3c or later, with its request about renamed derived works)',
    copyright: '(C) 2019-2021 Antonis Tsolomitis (original copyright, as each WOFF2 file says); the WOFF2 subsets Copyright (c) 2024 MathJax, Inc.',
    source: ['https://ctan.org/pkg/newcomputermodern'],
    notices: ['licenses/new-computer-modern/GUST-FONT-LICENSE.txt', 'licenses/new-computer-modern/lppl-1-3c.txt'],
    note: 'No package ships these texts: they were downloaded on 2026-11-30 from the address the fonts name (tug.org/fonts/licenses/GUST-FONT-LICENSE.txt) and from latex-project.org (LPPL 1.3c, which the GUST Font License grants under). MathJax already renamed the fonts (mjx-ncm-*), as the licence requests of derived works.',
  },
]);

/** The parts whose notice text is still missing: to add before the site is published. */
export const MISSING_MATH_NOTICES: readonly string[] = Object.freeze(MATH_LICENSES.filter((l) => l.notices === null).map((l) => l.package));
