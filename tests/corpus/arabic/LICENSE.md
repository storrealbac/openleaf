# arabic

## Source

Written for this test. The TeX Live 2026 tree this project uses
(`infra/texlive/vendor/texmf-dist/`, built from TeXlyre's `texlive-full`
archive) has no `doc/` folder, so the arabxetex, polyglossia and bidi
samples are not in it.

The document uses `polyglossia` (`tex/latex/polyglossia/`, v2.9,
2025/12/01) with English as main language and Arabic as other language
(`gloss-arabic.ldf`), which loads `bidi` (`tex/latex/bidi/`) under XeTeX.
The Arabic font is Amiri, loaded by family name (`\newfontfamily
\arabicfont[Script=Arabic]{Amiri}`) and resolved from
`fonts/truetype/public/amiri/Amiri-Regular.ttf` in the tree through
`busytex-fontindex.txt`. No system fonts.

`mustContain` uses only Latin strings, since pdftotext may reorder Arabic.
The Arabic word العربية appears in the body if a stricter check is wanted.

Files:

- `main.tex`: written for the test.

## License

- `main.tex`: CC0 1.0.
- Amiri (not copied): "This Font Software is licensed under the SIL Open
  Font License, Version 1.1" (font name table).
- polyglossia (not copied): MIT per the CTAN catalogue (the `.sty` header
  carries no license line).
- bidi (not copied): LPPL 1.3c per the CTAN catalogue.

## Changes

None to upstream files; nothing upstream is copied.
