# upstream-moderncv

moderncv's own `template.tex`, with the photo, signature and `.bib` it uses.

## Source

- CTAN path: `macros/latex/contrib/moderncv/` (`template.tex`, `picture.jpg`,
  `signature.png`, `publications.bib`)
- Package: moderncv v2.6.1, 2026-06-24 (`moderncv.cls` on CTAN). The app's
  tree has v2.5.1, 2026-01-31.
- Fetched 2026-11-29 from a CTAN mirror.

Files:

- `template.tex`, `picture.jpg`, `signature.png`, `publications.bib`: copied unchanged.

## License

LaTeX Project Public License 1.3c. From `template.tex`:

> Copyright 2006-2015 Xavier Danaux (xdanaux@gmail.com), 2020-2026 moderncv
> maintainers (github.com/moderncv).
>
> This work may be distributed and/or modified under the conditions of the
> LaTeX Project Public License version 1.3c

The package ships the license as `LICENSE.txt` (LPPL 1.3c); the CTAN
catalogue lists LPPL 1.3c.

## Engine

pdfLaTeX: the template branches on `\ifxetexorluatex` and works with all three;
the README builds it with `latexmk -pdf`.

## Changes

None.
