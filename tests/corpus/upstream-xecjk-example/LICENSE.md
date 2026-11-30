# upstream-xecjk-example

An official xeCJK example. Of the thirteen examples `xeCJK.dtx` generates, this
is the only one that names fonts TeX Live ships (Fandol); the others ask for
Windows or Adobe fonts (SimSun, KaiTi, Meiryo, Adobe Song Std, ...).

## Source

- CTAN path: `macros/xetex/latex/xecjk/xeCJK.dtx`
- Package: xeCJK 3.10.6 (`xeCJK.dtx`, CTAN catalogue). The app's tree has
  xeCJK 3.9.1.
- Fetched 2026-11-29 from a CTAN mirror.

CTAN ships the examples only inside `xeCJK.dtx`, whose install section
generates `xeCJK-example-boundary-register.tex` from the `ex-boundary-register`
guard with `\usepreamble\emptypreamble` and `\usepostamble\emptypostamble`.
Generated here with `tests/tools/docstrip.mjs` (a reimplementation of
docstrip's default behaviour):

    node tests/tools/docstrip.mjs xeCJK.dtx ex-boundary-register xeCJK-example-boundary-register.tex --bare

Files:

- `xeCJK.dtx`: copied unchanged (the source of the generated file).
- `xeCJK-example-boundary-register.tex`: generated as above, not edited.

## License

LaTeX Project Public License 1.3c or later. From `xeCJK.dtx`:

> Copyright (C) 2007--2010 by Wenchang Sun, (C) 2009--2022 by Leo Liu,
> (C) 2012--2022 by Qing Lee, (C) 2026 by Liam Huang
>
> This work may be distributed and/or modified under the conditions of the
> LaTeX Project Public License, either version 1.3c of this license or (at
> your option) any later version.

## Changes

None to upstream files.
