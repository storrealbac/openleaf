// What this package puts in the build, with the licence each part is taken under, for the app's
// "Licenses" page (same shape as @lib/spell-hunspell's SPELL_LICENSES). Every `notices` path is
// relative to this package's root and is a file in licenses/, copied byte for byte from the npm
// package (test/licenses.test.ts checks that against node_modules).
//
// Only @mathjax/src ships a licence file. @mathjax/mathjax-newcm-font 4.1.3 declares Apache-2.0 in
// its package.json and ships no licence or notice file; its glyphs come from the New Computer
// Modern fonts (its def/mathjax-newcm.ts loads NewCMMath-Book.otf, NewCM10-Regular.otf and others),
// whose licence text is not in any installed package: `notices: null`, to add before the site is
// published (MISSING_MATH_NOTICES lists it).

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
    copyright: 'The MathJax Consortium (the package names no copyright line).',
    source: ['https://github.com/mathjax/MathJax-fonts'],
    notices: ['licenses/mathjax-src/LICENSE'],
    note: 'The package ships no licence file; its package.json declares Apache-2.0, whose text is the one @mathjax/src ships.',
  },
  {
    kind: 'built-in',
    package: 'New Computer Modern',
    version: 'the glyphs in @mathjax/mathjax-newcm-font 4.1.3\'s WOFF2 files',
    what: 'The typefaces the WOFF2 faces are made from (NewCMMath, NewCM10, NewCMSans10 and others)',
    declared: 'GUST Font License (inference: the New Computer Modern distribution\'s licence; not stated in the npm package)',
    chosen: 'GUST Font License',
    copyright: 'Antonis Tsolomitis (New Computer Modern), from Computer Modern by Donald E. Knuth and Latin Modern by the GUST e-foundry (inference; to confirm from the font files\' own notice).',
    source: ['https://ctan.org/pkg/newcomputermodern'],
    notices: null,
    note: 'Its licence text was not found in any installed package; it must be added before the site is published, after reading the copyright and licence entries inside the font files.',
  },
]);

/** The parts whose notice text is still missing: to add before the site is published. */
export const MISSING_MATH_NOTICES: readonly string[] = Object.freeze(MATH_LICENSES.filter((l) => l.notices === null).map((l) => l.package));
