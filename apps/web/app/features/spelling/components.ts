/*
 * What the site ships or serves that is not an npm package of the build: the app itself, the TeX
 * engine and what is compiled into it, the TeX Live files, and the templates. Read by
 * licenses.ts for the Licenses page. Each `notices` item names where the text is:
 *
 * - `repo`: a file in this repository. Under infra/release/licenses/ are texts copied from this
 *   machine's /usr/share/licenses (Fedora 43 packages, named in each entry's note), because no
 *   npm package ships them and nothing was fetched from the network. They are the texts of the
 *   licences, from a version of the library that may differ from the one in the engine, so
 *   their copyright lines may differ too; each note says so.
 * - `npm`: a licence file of an npm package of the build, by package and file name, read from
 *   node_modules at build time (third-party.generated.json says where).
 *
 * `notices: null` means the text was not found on this machine: it is listed at the top of the
 * page as missing and must be added before the site is published. `notices: []` means the
 * entry has no text of its own on the page and points to `links` instead (TeX Live, whose
 * ~4,000 packages each have their own licence).
 *
 * Which libraries are linked into the engine comes from the build's versions.txt (TeX Live
 * 2026.0 source, expat 2.5.0, fontconfig 2.13.96, Emscripten 5.0.4) and from what the programs
 * need when TeX Live builds them (XeTeX needs ICU, HarfBuzz, graphite2, FreeType, libpng,
 * zlib, TECkit; LuaHBTeX needs Lua, HarfBuzz, pplib, zziplib, and MPFR and GMP for MetaPost).
 * That list is not confirmed against the build's Makefile (TeXlyre/texlyre-busytex-build);
 * infra/release/notices.md says what to check.
 */

export type NoticeRef = { from: 'repo'; path: string } | { from: 'npm'; package: string; file: string };

export interface ComponentNotice {
  id: string;
  group: 'app' | 'tex' | 'other';
  name: string;
  version: string;
  /** English, like the spell check's entries; null: the page's own translated words (textKey). */
  what: string | null;
  license: string;
  copyright: string;
  source: readonly string[];
  note: string | null;
  notices: readonly NoticeRef[] | null;
  /** Licence documentation to link to when the entry has no text of its own. */
  links?: readonly string[];
  textKey?: 'app' | 'texlive' | 'templates';
}

const FEDORA = (pkg: string) => `The licence text is the one Fedora's ${pkg} package installs (copied from /usr/share/licenses); the copyright lines of the version compiled into the engine may differ.`;
const IN_ENGINE = 'Compiled into the TeX engine (busytex.wasm), as TeX Live builds it; not confirmed against the engine build’s Makefile.';
const BUILD = 'build_wasm_46ebb6216a5c1fe63dd1dc885831d1a8cef2dc86_31802832436_1';

export const COMPONENTS: readonly ComponentNotice[] = Object.freeze([
  {
    id: 'openleaf',
    group: 'app',
    name: 'Openleaf',
    version: '',
    what: null,
    license: 'AGPL-3.0-only',
    copyright: 'The Openleaf contributors.',
    source: [],
    note: null,
    notices: [{ from: 'repo', path: 'LICENSE' }],
    textKey: 'app',
  },
  {
    id: 'busytex-texlyre',
    group: 'tex',
    name: 'BusyTeX, TeXlyre build',
    version: `texlyre-busytex-build release ${BUILD} (the build behind texlyre-busytex 1.4.1), TeX Live 2026.0`,
    what: 'The TeX engine: pdfTeX, XeTeX, LuaHBTeX, BibTeX, Biber and their libraries compiled to WebAssembly (busytex.wasm, busytex.js, busytex_pipeline.js, busytex_worker.js, busytex_biber.js, biber.wasm, biber.js, biber.data) and the core bundle made from its texlive-basic data. Served from the TeX files’ host, not from this site.',
    license: 'AGPL-3.0-or-later',
    copyright: 'Fares Abawi (TeXlyre), as the texlyre-busytex package names its author; BusyTeX, from which it is derived, by its own authors.',
    source: ['https://github.com/TeXlyre/texlyre-busytex-build', 'https://github.com/TeXlyre/texlyre-busytex', 'https://github.com/busytex/busytex'],
    note: 'The app changes busytex.js and the size of the engine’s memory as they load; those changes are in this app’s own source (libs/compiler-busytex/src/engine-patch.ts). The release name carries the build repository’s commit 46ebb6216a5c1fe63dd1dc885831d1a8cef2dc86.',
    notices: [{ from: 'npm', package: 'texlyre-busytex', file: 'LICENSE' }],
  },
  {
    id: 'busytex',
    group: 'tex',
    name: 'BusyTeX',
    version: 'the version TeXlyre’s build derives from',
    what: 'The original build of TeX Live programs as one WebAssembly binary, from which TeXlyre’s build is derived',
    license: 'MIT',
    copyright: 'Not recorded yet: the line is in BusyTeX’s LICENSE file, which was not found on this machine.',
    source: ['https://github.com/busytex/busytex'],
    note: 'texlyre-busytex’s README says: “This project incorporates TeXlyre-BusyTeX WASM (AGPL-3.0), itself derived from BusyTeX WASM (MIT).”',
    notices: null,
  },
  {
    id: 'texlive-programs',
    group: 'tex',
    name: 'TeX Live 2026 programs',
    version: 'TeX Live 2026.0 source (texlive-source, tag texlive-2026.0)',
    what: 'pdfTeX, LuaHBTeX, dvipdfmx and xdvipdfmx (GPL-2.0-or-later), and the kpathsea path-searching library (LGPL-2.1-or-later), compiled into the engine',
    license: 'GPL-2.0-or-later AND LGPL-2.1-or-later',
    copyright: 'Their authors, as listed in each program’s source in TeX Live.',
    source: ['https://github.com/TeX-Live/texlive-source/tree/texlive-2026.0', 'https://tug.org/texlive/svn/'],
    note: `${IN_ENGINE} ${FEDORA('freetype 2.13.3 (GPLv2.TXT) and cairo 1.18.6 (COPYING-LGPL-2.1)')} BibTeX, makeindex and Knuth’s TeX carry their own short permissive notices in the TeX Live source; see TeX Live’s licence page.`,
    notices: [
      { from: 'repo', path: 'infra/release/licenses/gpl-2.0/GPLv2.TXT' },
      { from: 'repo', path: 'infra/release/licenses/lgpl-2.1/COPYING-LGPL-2.1' },
    ],
    links: ['https://tug.org/texlive/copying.html', 'https://tug.org/texlive/LICENSE.TL'],
  },
  {
    id: 'xetex',
    group: 'tex',
    name: 'XeTeX',
    version: 'TeX Live 2026.0',
    what: 'The XeLaTeX engine, compiled into the engine',
    license: 'MIT (X11 style)',
    copyright: 'Not recorded yet: SIL International and Jonathan Kew, per XeTeX’s source; the exact lines are in its COPYING file, not found on this machine.',
    source: ['https://github.com/TeX-Live/xetex', 'https://github.com/TeX-Live/texlive-source/tree/texlive-2026.0/texk/web2c/xetexdir'],
    note: IN_ENGINE,
    notices: null,
  },
  {
    id: 'teckit',
    group: 'tex',
    name: 'TECkit',
    version: 'the copy in TeX Live 2026.0',
    what: 'Text encoding conversion for XeTeX',
    license: 'LGPL-2.1-or-later OR CPL-1.0',
    copyright: 'Not recorded yet: SIL International, per TECkit’s source.',
    source: ['https://github.com/silnrsi/teckit'],
    note: IN_ENGINE,
    notices: null,
  },
  {
    id: 'freetype',
    group: 'tex',
    name: 'FreeType',
    version: 'the copy in TeX Live 2026.0',
    what: 'Font rendering library',
    license: 'FTL OR GPL-2.0-or-later',
    copyright: 'The FreeType Project is copyright (C) 1996-2000 by David Turner, Robert Wilhelm, and Werner Lemberg (as the FTL text gives it; later years are in the FreeType source).',
    source: ['https://freetype.org/'],
    note: `${IN_ENGINE} ${FEDORA('freetype 2.13.3')}`,
    notices: [{ from: 'repo', path: 'infra/release/licenses/freetype/FTL.TXT' }],
  },
  {
    id: 'harfbuzz',
    group: 'tex',
    name: 'HarfBuzz',
    version: 'the copy in TeX Live 2026.0',
    what: 'Text shaping library',
    license: 'MIT-Modern-Variant ("Old MIT")',
    copyright: 'Copyright © 2010-2022 Google, Inc.; Ebrahim Byagowi; Facebook, Inc.; Mozilla Foundation; Red Hat, Inc.; Behdad Esfahbod; and the others the notice lists (Fedora’s text).',
    source: ['https://github.com/harfbuzz/harfbuzz'],
    note: `${IN_ENGINE} ${FEDORA('harfbuzz 11.5.1')}`,
    notices: [{ from: 'repo', path: 'infra/release/licenses/harfbuzz/COPYING' }],
  },
  {
    id: 'icu',
    group: 'tex',
    name: 'ICU',
    version: 'the copy in TeX Live 2026.0 and its data file icudt78l.dat (in the core bundle)',
    what: 'Unicode library used by XeTeX, and its data',
    license: 'Unicode-3.0',
    copyright: 'Copyright © 2016-2025 Unicode, Inc. (Fedora’s text; the year in the engine’s copy may differ). Copyright (c) 1995-2016 International Business Machines Corporation and others.',
    source: ['https://github.com/unicode-org/icu'],
    note: `${IN_ENGINE} ${FEDORA('libicu 77.1')}`,
    notices: [{ from: 'repo', path: 'infra/release/licenses/icu/LICENSE' }],
  },
  {
    id: 'graphite2',
    group: 'tex',
    name: 'Graphite2',
    version: 'the copy in TeX Live 2026.0',
    what: 'Smart font rendering for complex scripts, used by XeTeX',
    license: 'LGPL-2.1-or-later OR MPL-1.1 OR GPL-2.0-or-later',
    copyright: 'Copyright 2010, SIL International.',
    source: ['https://github.com/silnrsi/graphite'],
    note: `${IN_ENGINE} ${FEDORA('graphite2 1.3.14')} Taken under the LGPL 2.1 or later.`,
    notices: [
      { from: 'repo', path: 'infra/release/licenses/graphite2/COPYING' },
      { from: 'repo', path: 'infra/release/licenses/lgpl-2.1/COPYING-LGPL-2.1' },
    ],
  },
  {
    id: 'libpng',
    group: 'tex',
    name: 'libpng',
    version: 'the copy in TeX Live 2026.0',
    what: 'PNG image library',
    license: 'libpng-2.0',
    copyright: 'Copyright (c) 1995-2026 The PNG Reference Library Authors; Cosmin Truta; Glenn Randers-Pehrson; Andreas Dilger; and the earlier holders the notice lists (Fedora’s text).',
    source: ['http://www.libpng.org/pub/png/libpng.html'],
    note: `${IN_ENGINE} ${FEDORA('libpng 1.6.59')}`,
    notices: [{ from: 'repo', path: 'infra/release/licenses/libpng/LICENSE' }],
  },
  {
    id: 'zlib',
    group: 'tex',
    name: 'zlib',
    version: 'the copy in TeX Live 2026.0',
    what: 'Compression library',
    license: 'Zlib',
    copyright: 'Not recorded yet: Copyright (C) Jean-loup Gailly and Mark Adler, per zlib’s README; its text was not found on this machine (only zlib-ng’s, which is another project).',
    source: ['https://zlib.net/'],
    note: IN_ENGINE,
    notices: null,
  },
  {
    id: 'expat',
    group: 'tex',
    name: 'Expat',
    version: '2.5.0 (versions.txt of the engine build)',
    what: 'XML parser, used by fontconfig',
    license: 'MIT',
    copyright: 'Copyright (c) 1998-2000 Thai Open Source Software Center Ltd and Clark Cooper; Copyright (c) 2001-2025 Expat maintainers.',
    source: ['https://github.com/libexpat/libexpat'],
    note: `Named by the engine build’s versions.txt. ${FEDORA('expat 2.9.0')}`,
    notices: [{ from: 'repo', path: 'infra/release/licenses/expat/COPYING' }],
  },
  {
    id: 'fontconfig',
    group: 'tex',
    name: 'Fontconfig',
    version: '2.13.96 (versions.txt of the engine build)',
    what: 'Font configuration library, used by XeTeX to find fonts by name',
    license: 'MIT-like (HPND-sell-variant and others, as its COPYING lists)',
    copyright: 'Copyright © 2000-2007 Keith Packard; 2005 Patrick Lam; 2008-2020 Red Hat, Inc.; and the others the notice lists (Fedora’s text).',
    source: ['https://gitlab.freedesktop.org/fontconfig/fontconfig'],
    note: `Named by the engine build’s versions.txt. ${FEDORA('fontconfig 2.17.0')}`,
    notices: [{ from: 'repo', path: 'infra/release/licenses/fontconfig/COPYING' }],
  },
  {
    id: 'lua',
    group: 'tex',
    name: 'Lua',
    version: 'the copy in LuaHBTeX, TeX Live 2026.0',
    what: 'The Lua interpreter inside LuaHBTeX',
    license: 'MIT',
    copyright: 'Copyright (c) 1994-2013 Lua.org, PUC-Rio (as Fedora’s text gives it).',
    source: ['https://www.lua.org/'],
    note: `${IN_ENGINE} ${FEDORA('lua-libs 5.4.8')}`,
    notices: [{ from: 'repo', path: 'infra/release/licenses/lua/mit.txt' }],
  },
  {
    id: 'pplib-zziplib',
    group: 'tex',
    name: 'pplib and zziplib',
    version: 'the copies in TeX Live 2026.0',
    what: 'PDF reading library and zip library used by LuaHBTeX',
    license: 'MIT (pplib); LGPL-2.0-or-later OR MPL-1.1 (zziplib)',
    copyright: 'Not recorded yet.',
    source: ['https://github.com/TeX-Live/texlive-source/tree/texlive-2026.0/libs'],
    note: IN_ENGINE,
    notices: null,
  },
  {
    id: 'gmp-mpfr',
    group: 'tex',
    name: 'GMP and MPFR',
    version: 'the copies in TeX Live 2026.0',
    what: 'Arbitrary-precision arithmetic, used by MetaPost inside LuaHBTeX',
    license: 'LGPL-3.0-or-later',
    copyright: 'Free Software Foundation, Inc., and the MPFR authors (INRIA and others).',
    source: ['https://gmplib.org/', 'https://www.mpfr.org/'],
    note: `${IN_ENGINE} ${FEDORA('gmp 6.3.0 (COPYING.LESSERv3)')} The LGPL 3 builds on the GPL 3, whose text is the spell check’s.`,
    notices: [
      { from: 'repo', path: 'infra/release/licenses/lgpl-3.0/COPYING.LESSERv3' },
      { from: 'repo', path: 'libs/spell-hunspell/licenses/GPL-3.0.txt' },
    ],
  },
  {
    id: 'emscripten-engine',
    group: 'tex',
    name: 'Emscripten (in the TeX engine)',
    version: '5.0.4 (versions.txt of the engine build)',
    what: 'The compiler toolchain’s JavaScript glue and runtime library in busytex.js and busytex.wasm',
    license: 'MIT',
    copyright: 'Copyright (c) 2010-2014 Emscripten authors, see AUTHORS file.',
    source: ['https://github.com/emscripten-core/emscripten'],
    note: 'The same text as the spell check’s Emscripten entry.',
    notices: [{ from: 'repo', path: 'libs/spell-hunspell/licenses/emscripten/LICENSE' }],
  },
  {
    id: 'musl-engine',
    group: 'tex',
    name: 'musl libc (in the TeX engine)',
    version: 'the copy in Emscripten 5.0.4',
    what: 'The C standard library',
    license: 'MIT',
    copyright: 'Not recorded yet: the line is in musl’s COPYRIGHT file, which was not found on this machine.',
    source: ['https://musl.libc.org/'],
    note: 'Missing for the same reason as the spell check’s musl entry.',
    notices: null,
  },
  {
    id: 'libcxx-engine',
    group: 'tex',
    name: 'libc++ and libc++abi (in the TeX engine)',
    version: 'the copies in Emscripten 5.0.4',
    what: 'The C++ standard library',
    license: 'Apache-2.0 WITH LLVM-exception',
    copyright: 'The LLVM project contributors.',
    source: ['https://github.com/llvm/llvm-project'],
    note: 'The same text as the spell check’s libc++ entry.',
    notices: [{ from: 'repo', path: 'libs/spell-hunspell/licenses/llvm/LICENSE.TXT' }],
  },
  {
    id: 'biber',
    group: 'tex',
    name: 'Biber',
    version: 'the copy in the engine build (biber.wasm, biber.data)',
    what: 'The bibliography processor for biblatex, a Perl program, with the Perl modules it uses',
    license: 'Artistic-2.0',
    copyright: 'Not recorded yet: Philip Kime and François Charette, per Biber’s documentation.',
    source: ['https://github.com/plk/biber'],
    note: 'The Artistic License 2.0 text was not found on this machine. The CPAN modules packed into biber.data each have their own licence (mostly the Perl licence); they are not listed one by one yet.',
    notices: null,
  },
  {
    id: 'perl',
    group: 'tex',
    name: 'Perl',
    version: 'the interpreter in the engine build’s biber.wasm',
    what: 'The Perl interpreter that runs Biber',
    license: 'Artistic-1.0-Perl OR GPL-1.0-or-later',
    copyright: 'Not recorded yet: Larry Wall and others, per Perl’s README; neither Fedora text names the holders.',
    source: ['https://www.perl.org/', 'https://github.com/Perl/perl5'],
    note: FEDORA('perl-libs 5.42.3'),
    notices: [
      { from: 'repo', path: 'infra/release/licenses/perl/Artistic' },
      { from: 'repo', path: 'infra/release/licenses/perl/Copying' },
    ],
  },
  {
    id: 'texlive',
    group: 'tex',
    name: 'TeX Live 2026',
    version: 'texlive-full 2026.1.0 (TeXlyre’s texmf-dist archive), pruned to 155,957 files',
    what: null,
    license: 'Each package under its own free licence',
    copyright: 'The authors of each package.',
    source: ['https://tug.org/texlive/', 'https://ctan.org/'],
    note: null,
    notices: [],
    links: ['https://tug.org/texlive/copying.html', 'https://tug.org/texlive/LICENSE.TL', 'https://tug.org/texlive/LICENSE.CTAN', 'https://ctan.org/license'],
    textKey: 'texlive',
  },
  {
    id: 'templates',
    group: 'other',
    name: 'Openleaf templates',
    version: '',
    what: null,
    license: 'CC0-1.0',
    copyright: 'Written for the Openleaf template gallery and dedicated to the public domain.',
    source: [],
    note: null,
    notices: [],
    links: ['https://creativecommons.org/publicdomain/zero/1.0/legalcode'],
    textKey: 'templates',
  },
]);
