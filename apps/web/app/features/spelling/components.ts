/*
 * What the site ships or serves that is not an npm package of the build: the app itself, the TeX
 * engine and what is compiled into it, the TeX Live files, and the templates. Read by
 * licenses.ts for the Licenses page. Each `notices` item names where the text is:
 *
 * - `repo`: a file in this repository. Under infra/release/licenses/ are two kinds of text, and
 *   each entry's note says which it has:
 *   - texts copied from this machine's /usr/share/licenses (Fedora 43 packages, named in the
 *     note): the texts of the licences, from a version of the library that may differ from the
 *     one in the engine, so their copyright lines may differ too;
 *   - texts downloaded on 2026-11-30 from each project's own repository (the owner's decision of
 *     that day: text files only, each recorded with its URL and SHA-256 in the note). The TeX
 *     Live ones come from TeX Live's source at the release the engine was built from
 *     (TEXLIVE_SOURCE below).
 * - `npm`: a licence file of an npm package of the build, by package and file name, read from
 *   node_modules at build time (third-party.generated.json says where).
 *
 * `notices: null` means no text was found, on this machine or in the project's own repository:
 * it is listed at the top of the page as missing and must be added before the site is published
 * (the note says why it is missing). `notices: []` means the entry has no text of its own on the
 * page and points to `links` instead (TeX Live, whose ~4,000 packages each have their own
 * licence; BusyTeX, whose repository has no licence file, only a line in its README).
 *
 * Which libraries are linked into the engine comes from the build's versions.txt (TeX Live
 * 2026.0 source, expat 2.5.0, fontconfig 2.13.96, Emscripten 5.0.4) and from what the programs
 * need when TeX Live builds them (XeTeX needs ICU, HarfBuzz, graphite2, FreeType, libpng,
 * zlib, TECkit and pplib; pdfTeX needs xpdf; xdvipdfmx needs libpaper; LuaHBTeX needs Lua,
 * HarfBuzz, pplib, zziplib, and MPFR and GMP for MetaPost). pplib, xpdf and libpaper were read
 * in TeX Live's own link lists on 2026-11-30 (xetexdir/am/xetex.am, pdftexdir/am/pdftex.am,
 * texk/dvipdfm-x/Makefile.am at the commit of TEXLIVE_SOURCE below).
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
/** TeX Live's source on GitHub (TeX-Live/texlive-source, the TeX Live team's mirror of its Subversion repository), branch tags/texlive-2026.0, commit f26cc5e. */
const TEXLIVE_SOURCE = 'https://raw.githubusercontent.com/TeX-Live/texlive-source/f26cc5ed05a1f784d1e694fe5b9cfc3ce992c03d';
const DOWNLOADED = (url: string, sha256: string) => `Text downloaded on 2026-11-30 from ${url} (sha256 ${sha256}).`;

export const COMPONENTS: readonly ComponentNotice[] = Object.freeze([
  {
    id: 'openleaf',
    group: 'app',
    name: 'Openleaf',
    version: '',
    what: null,
    license: 'AGPL-3.0-only',
    copyright: 'Copyright (C) 2026 Sebastián Torrealba and the Openleaf contributors',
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
    note: `The app changes busytex.js and the size of the engine’s memory as they load; those changes are in this app’s own source (libs/compiler-busytex/src/engine-patch.ts). The release name carries the build repository’s commit 46ebb6216a5c1fe63dd1dc885831d1a8cef2dc86. Its NOTICE: ${DOWNLOADED('https://raw.githubusercontent.com/TeXlyre/texlyre-busytex-build/46ebb6216a5c1fe63dd1dc885831d1a8cef2dc86/NOTICE', '984c51c84d462e27d93386f65a07c4e7177f18a1b2f9c8d8c4b2f343e89f0c56')} The build repository’s LICENSE at that commit (sha256 8486a10c4393cee1c25392769ddd3b2d6c242d6ec7928e1414efff7dfb2f07ef) is byte for byte the LICENSE of the texlyre-busytex package shown here.`,
    notices: [
      { from: 'npm', package: 'texlyre-busytex', file: 'LICENSE' },
      { from: 'repo', path: 'infra/release/licenses/texlyre-busytex-build/NOTICE' },
    ],
  },
  {
    id: 'busytex',
    group: 'tex',
    name: 'BusyTeX',
    version: 'the version TeXlyre’s build derives from',
    what: 'The original build of TeX Live programs as one WebAssembly binary, from which TeXlyre’s build is derived',
    license: 'MIT',
    copyright: 'Not stated: BusyTeX’s repository has no licence file and names no copyright holder.',
    source: ['https://github.com/busytex/busytex'],
    note: 'BusyTeX’s repository (read on 2026-11-30) ships no LICENSE file; the “License” section of its README is the whole grant: “MIT - applies only to the code and scripts in the repo, not to the published binaries (on the releases page). The binaries include linked TexLive code, so the respective TexLived/dependencies licenses apply.” The TeXlyre build’s NOTICE (shown with the entry above) says the same: “Original BusyTeX work is MIT licensed.”',
    notices: [],
    links: ['https://github.com/busytex/busytex#license'],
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
    copyright: 'Copyright (c) 1994-2008 by SIL International; 2009-2012 by Jonathan Kew; 2010-2012 by Han The Thanh; 2012-2015 by Khaled Hosny; 2012-2013 by Jiang Jiang (its COPYING file).',
    source: ['https://github.com/TeX-Live/xetex', 'https://github.com/TeX-Live/texlive-source/tree/tags/texlive-2026.0/texk/web2c/xetexdir'],
    note: `${IN_ENGINE} ${DOWNLOADED(`${TEXLIVE_SOURCE}/texk/web2c/xetexdir/COPYING`, '5bf166af469a06c013cb1c5613cdb54007eecb37c145b3ea71bb08bf34b474ff')}`,
    notices: [{ from: 'repo', path: 'infra/release/licenses/xetex/COPYING' }],
  },
  {
    id: 'teckit',
    group: 'tex',
    name: 'TECkit',
    version: 'the copy in TeX Live 2026.0',
    what: 'Text encoding conversion for XeTeX',
    license: 'LGPL-2.1-or-later OR CPL-0.5-or-later',
    copyright: 'Copyright 2002-2025, SIL Global. SFconv/UtfCodec.*: Copyright 2010-2011 SIL Global. Packaging files: Copyright 2015 Daniel Glassey (its LICENSING.txt).',
    source: ['https://github.com/silnrsi/teckit', 'https://github.com/TeX-Live/texlive-source/tree/tags/texlive-2026.0/libs/teckit'],
    note: `${IN_ENGINE} Taken under the LGPL 2.1 or later; its LICENSING.txt offers the Common Public License 0.5 or later instead. ${DOWNLOADED(`${TEXLIVE_SOURCE}/libs/teckit/TECkit-src/license/LICENSING.txt`, 'a152c5165bcd7ef08f4a5911517de106cbc7b2a3fb448d07923dc84ca1711bf8')} The LGPL 2.1 text is the one other entries share (Fedora’s copy).`,
    notices: [
      { from: 'repo', path: 'infra/release/licenses/teckit/LICENSING.txt' },
      { from: 'repo', path: 'infra/release/licenses/lgpl-2.1/COPYING-LGPL-2.1' },
    ],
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
    copyright: '(C) 1995-2026 Jean-loup Gailly and Mark Adler (its LICENSE file).',
    source: ['https://zlib.net/', 'https://github.com/TeX-Live/texlive-source/tree/tags/texlive-2026.0/libs/zlib'],
    note: `${IN_ENGINE} ${DOWNLOADED(`${TEXLIVE_SOURCE}/libs/zlib/zlib-src/LICENSE`, 'e32ff4e00d9d94930537635291da39e7e612703334bf6fde8c7f1686fe8a45a2')}`,
    notices: [{ from: 'repo', path: 'infra/release/licenses/zlib/LICENSE' }],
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
    id: 'pplib',
    group: 'tex',
    name: 'pplib',
    version: 'v2.2, the copy in TeX Live 2026.0',
    what: 'PDF reading library used by LuaHBTeX, and by XeTeX to read PDF images',
    license: 'GPL-2.0-or-later (as Debian records it)',
    copyright: 'Copyright (C) 2019-2023 Paweł Jackowski (the line Debian’s copyright file for texlive-bin gives).',
    source: [
      'https://github.com/contextgarden/pplib',
      'https://github.com/TeX-Live/texlive-source/tree/tags/texlive-2026.0/libs/pplib',
      'https://metadata.ftp-master.debian.org/changelogs/main/t/texlive-bin/unstable_copyright',
    ],
    note: `${IN_ENGINE} Its author’s repository and TeX Live’s copy (libs/pplib/pplib-src) carry no licence file and no licence statement (both read on 2026-11-30). Debian’s copyright file for its texlive-bin package, which records TeX Live’s sources part by part, gives libs/pplib as GPL-2+ with this copyright line (read on 2026-11-30): that record is the basis of this entry. XeTeX has read PDF images with pplib since TeX Live 2021 (texk/web2c/xetexdir/pdfimage.cpp). ${FEDORA('freetype 2.13.3 (GPLv2.TXT)')}`,
    notices: [{ from: 'repo', path: 'infra/release/licenses/gpl-2.0/GPLv2.TXT' }],
  },
  {
    id: 'xpdf',
    group: 'tex',
    name: 'xpdf',
    version: 'the copy in TeX Live 2026.0 (libs/xpdf)',
    what: 'PDF reading code that pdfTeX uses to include PDF images',
    license: 'GPL-2.0-only OR GPL-3.0-only',
    copyright: 'Copyright (C) 1996-2022 Glyph & Cog, LLC (the line Debian’s copyright file for texlive-bin gives).',
    source: ['https://www.xpdfreader.com/', 'https://github.com/TeX-Live/texlive-source/tree/tags/texlive-2026.0/libs/xpdf'],
    note: `${IN_ENGINE} pdfTeX links it (texk/web2c/pdftexdir/am/pdftex.am). Its README offers version 2 or version 3 of the GPL, and no later version; both texts are shown. ${DOWNLOADED(`${TEXLIVE_SOURCE}/libs/xpdf/xpdf-src/COPYING`, '91df39d1816bfb17a4dda2d3d2c83b1f6f2d38d53e53e41e8f97ad5ac46a0cad')} ${DOWNLOADED(`${TEXLIVE_SOURCE}/libs/xpdf/xpdf-src/COPYING3`, '8ceb4b9ee5adedde47b31e975c1d90c73ad27b6b165a1dcd80c7c545eb65b903')}`,
    notices: [
      { from: 'repo', path: 'infra/release/licenses/xpdf/COPYING' },
      { from: 'repo', path: 'infra/release/licenses/xpdf/COPYING3' },
    ],
  },
  {
    id: 'libpaper',
    group: 'tex',
    name: 'libpaper',
    version: 'the copy in TeX Live 2026.0 (libs/libpaper)',
    what: 'Paper size library used by xdvipdfmx',
    license: 'GPL-2.0-only',
    copyright: 'Copyright (C) Yves Arrouye, 1996.',
    source: ['https://github.com/TeX-Live/texlive-source/tree/tags/texlive-2026.0/libs/libpaper'],
    note: `${IN_ENGINE} xdvipdfmx links it (texk/dvipdfm-x/Makefile.am). Its source says “Use under the GPL version 2”. ${DOWNLOADED(`${TEXLIVE_SOURCE}/libs/libpaper/libpaper-src/COPYING`, 'beddd5511eb0f5855091b8387d5d9e5ab29bcbd96c0345f8010d6c05ab341407')}`,
    notices: [{ from: 'repo', path: 'infra/release/licenses/libpaper/COPYING' }],
  },
  {
    id: 'zziplib',
    group: 'tex',
    name: 'zziplib',
    version: 'the copy in TeX Live 2026.0',
    what: 'Zip library used by LuaHBTeX',
    license: 'LGPL-2.0-or-later OR MPL-1.1',
    copyright: 'Guido Draheim holds the full copyright to the zziplib sources (its README).',
    source: ['https://github.com/gdraheim/zziplib', 'https://github.com/TeX-Live/texlive-source/tree/tags/texlive-2026.0/libs/zziplib'],
    note: `${IN_ENGINE} Offered under the LGPL 2 or later, or the MPL 1.1; both texts are shown. ${DOWNLOADED(`${TEXLIVE_SOURCE}/libs/zziplib/zziplib-src/docs/COPYING.LIB`, '94b03f1a60a7fd5007149530626a895a6ef5a8b9342abfd56860c5f3956f5d23')} ${DOWNLOADED(`${TEXLIVE_SOURCE}/libs/zziplib/zziplib-src/docs/COPYING.MPL`, 'c2aa7d58cebd24cb877bbf11d6b13a4bb7cd08b9d7db5d3037ca06c46bf4cfd8')}`,
    notices: [
      { from: 'repo', path: 'infra/release/licenses/zziplib/COPYING.LIB' },
      { from: 'repo', path: 'infra/release/licenses/zziplib/COPYING.MPL' },
    ],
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
    copyright: 'Copyright © 2005-2020 Rich Felker, et al. (musl’s COPYRIGHT file, which names the other authors and contributors).',
    source: ['https://musl.libc.org/', 'https://github.com/emscripten-core/emscripten/tree/5.0.4/system/lib/libc/musl'],
    note: `The same text as the spell check’s musl entry (musl 1.2.5, as Emscripten carries it). ${DOWNLOADED('https://git.musl-libc.org/cgit/musl/plain/COPYRIGHT?h=v1.2.5', 'f9bc4423732350eb0b3f7ed7e91d530298476f8fec0c6c427a1c04ade22655af')} Emscripten 5.0.4’s copy, system/lib/libc/musl/COPYRIGHT, has the same hash.`,
    notices: [{ from: 'repo', path: 'libs/spell-hunspell/licenses/musl/COPYRIGHT' }],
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
    copyright: 'Copyright (c) 2009-2024, François Charette and Philip Kime (its LICENSE file).',
    source: ['https://github.com/plk/biber'],
    note: `${DOWNLOADED('https://raw.githubusercontent.com/plk/biber/v2.23/LICENSE', '1da8132a33ae111b58f18063fa00c3c6fa5abb2ad46a39970a10446edd8c790e')} The file has not changed since 2024-01-01 (commit 7d55cb0), so it is the text of every Biber since 2.20; which Biber the engine build carries is not recorded. The CPAN modules packed into biber.data each have their own licence (mostly the Perl licence); they are not listed one by one yet.`,
    notices: [{ from: 'repo', path: 'infra/release/licenses/biber/LICENSE' }],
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
