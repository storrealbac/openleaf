# beamer-deck

## Source

The TeX Live 2026 tree this project uses (`infra/texlive/vendor/texmf-dist/`,
built from TeXlyre's `texlive-full` archive) has no `doc/`, `source/` or
`tlpkg/` folders, so beamer's samples (`doc/latex/beamer/solutions/
conference-talks/conference-ornate-20min.en.tex`,
`beamerexample-conference-talk.tex`) are not in it. `conference-talk.tex`
was written for this test following the structure of the conference-talk
solution template (title page with `\inst`, outline, sections, an overlay
with `\pause`, blocks, columns, an unnumbered summary section). A few frame
titles and bullet lines reuse the template's conventional placeholder
phrases ("Make Titles Informative", "first main message of your talk").

Pages: 8 (title, outline, 2 overlay pages for the `\pause` frame, overlays
frame, blocks, columns, summary). `minPages` is 7.

Files:

- `conference-talk.tex`: written for the test.

## License

- `conference-talk.tex`: CC0 1.0.
- Compiles against `tex/latex/beamer/beamer.cls` and the Madrid theme from the
  tree, not copied here. The class header says it may be distributed "under
  the LaTeX Project Public License and/or under the GNU Public License"
  (CTAN catalogue: LPPL 1.3c / GPL 2 or later). Beamer's solution templates
  themselves are dedicated to the public domain upstream.

## Changes

None to upstream files; nothing upstream is copied.
