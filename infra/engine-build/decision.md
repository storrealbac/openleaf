# Build our own engine, or keep the stock one?

> For the owner. Written, never run: no build has been attempted. Figures marked
> [read] come from the files named in `README.md` and `options.md`; [estimate]
> is the writer's.

> **Update 2026-11-30.** The owner decided: no LuaTeX, so the engine is now built here
> (`build.sh` with `patches/`, run per `RUN-LOCAL.md`). Finding while preparing it: **pplib is also
> linked into XeTeX** (PDF images), so dropping LuaTeX does not remove pplib; the options are in
> `licences.md`, first section.

## The question

Today the app runs TeXlyre's prebuilt BusyTeX engine (release
`build_wasm_46ebb62…_31802832436_1`, TeX Live 2026, Emscripten 5.0.4), downloaded
as is and patched in three places as it loads. Building it ourselves from the
same scripts would let us change how it is built. Is that worth it?

## Cost of each

| | Keep the stock engine | Build our own |
|---|---|---|
| Machine time per build | 0 | about 55 min on a 4-core, 16 GB hosted runner, plus 14 min if Biber is rebuilt [read: upstream CI runs `31802832436`, `31801675700`]; free on GitHub's public-repository runners |
| Disk and network per build | 0 | about 60 GB of disk, about 7 GB downloaded [estimate] |
| First working build | 0 | 1–3 days of someone's time to get `build.sh` through once and match the stock engine on the corpus [estimate: first builds of large Emscripten projects rarely pass first time] |
| Upkeep | follow TeXlyre's releases; our load-time patches break (by design) when their engine changes | the same, plus: rebuild on each TeX Live year (formats must match the served tree), keep our patches applying on their scripts, keep the ISO (it leaves CTAN mirrors when TeX Live 2027 ships) |
| Licence work | notices for what TeXlyre ships (needed anyway) | the same notices, plus the corresponding source for our changes: their build scripts are AGPL-3.0, so our modified scripts must be published, which the app's own AGPL already implies (`licences.md`) |
| Size on a first pdfLaTeX visit | 25.4 MB Brotli of TeX assets [read: `SIZES.md`]; 3.7 MB of that is avoidable without a build (core split, option 2c) | about 5 MB with options 2a, 2b and 2c [estimate] |
| Recompile time | 0.33 s (article) [read] | perhaps 10–25 % less with `-O2` (option 5) [estimate] |
| Preamble cache (Task 2) | possible: the stock engine dumps and loads formats (option 3) | the same |
| Risk | upstream stops or changes direction; we stay on the last good release, which we already pin and keep | a build that differs subtly from the stock one (fonts, hyphenation, ICU data); the corpus is the guard |

## Recommendation

**Build our own, but not yet, and not for the preamble cache.**

1. The preamble cache does not need it: the stock engine already runs `-ini` and
   `\dump` (upstream builds its shipped formats that way), so Task 2 goes ahead on
   the stock engine.
2. The largest gain in the plan's budget table is first-visit bytes (27.7 MB
   against 20 MB), and a third of it (core split by engine) needs no engine
   build. Do that first in M5 Task 3; it alone brings a pdfLaTeX first visit to
   about 15 MB [estimate: 27.7 − 12.7].
3. The rest of the gain is in the engine: the ICU data that is shipped twice
   (about 7 MB Brotli in the engine that no pdfLaTeX document needs) and a
   pdfTeX-only module. Those need our own build, and they are worth it when the
   owner wants first visits well under the budget, or phones (risk 7) back on
   the table. Speed from `-O2` is a smaller, secondary gain.
4. A first build has value even with no change: it proves we can rebuild the
   engine we depend on if TeXlyre's releases stop. That is the reason to run it
   once soon, on a hosted runner, and keep its output as an artifact.

## If yes: the first step

Copy `infra/engine-build/workflow.yml` into the repository's workflows folder on
a branch, run it once by hand (`workflow_dispatch`) on GitHub's runner with the
defaults, and record from its artifact: the recipe archive's SHA-256 (then pin
it), `build-info.txt`, and whether `busytex.wasm` is identical to the stock one
or only equivalent. Then, on a machine where running the engine is safe and
nothing else runs, do the checks of `README.md`, "Checking the result against
the engine in use", steps 4 to 6. Change nothing in the build until an unchanged
build has passed the corpus; then try option 2a first.
