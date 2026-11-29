# cjk-xecjk

## Source

Written for this test. The TeX Live 2026 tree this project uses
(`infra/texlive/vendor/texmf-dist/`, built from TeXlyre's `texlive-full`
archive) has no `doc/` folder, so xeCJK's samples (`doc/xelatex/xecjk/`) are
not in it.

The document loads `xeCJK` (`tex/xelatex/xecjk/xeCJK.sty`) and sets the CJK
fonts by file name to the Fandol fonts in the tree
(`fonts/opentype/public/fandol/FandolSong-Regular.otf`, `-Bold.otf`,
`FandolHei-Regular.otf`, `-Bold.otf`, `FandolFang-Regular.otf`), the same
files ctex's `fandol` font set uses. No system fonts. The Latin text uses
the kernel default (Latin Modern) through fontspec.

The second paragraph quotes Li Bai's "静夜思" (Tang dynasty, public domain).

Files:

- `main.tex`: written for the test.

## License

- `main.tex`: CC0 1.0.
- `xeCJK.sty` (not copied): "LaTeX Project Public License, either version
  1.3c of this license or (at your option) any later version" (file header).
- Fandol fonts (not copied): the font's name table says "Copyright (c)
  2012-2013, Clerk Ma, Jie Su. Released with GPL + GPL font exception."

## Changes

None to upstream files; nothing upstream is copied.
