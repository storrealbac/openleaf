export interface MathLicense {
  kind: 'package' | 'built-in';
  package: string;
  version: string;
  what: string;
  declared: string;
  chosen: string;
  copyright: string;
  source: string[];
  notices: string[] | null;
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

export const MISSING_MATH_NOTICES: readonly string[] = Object.freeze(MATH_LICENSES.filter((l) => l.notices === null).map((l) => l.package));
