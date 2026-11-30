# Building the engine without LuaTeX on this computer

> **Written, never run.** Nobody has run these commands. Times marked **[CI]** are upstream's
> CI run `31802832436` (GitHub `ubuntu-24.04`, 4 vCPU, 16 GB, `-j4`, engine *with* LuaTeX);
> **[estimate]** is the writer's guess for this machine (16 cores, 15 GB RAM, Fedora 43, rootless Podman).

What you get: `~/engine-work/out/` with `busytex.wasm` holding pdfTeX, XeTeX, xdvipdfmx,
bibtex8, makeindex and kpsewhich/kpsestat/kpseaccess/kpsereadlink, no LuaHBTeX; the data package
`texlive-basic.{js,data}` with `pdflatex.fmt` and `xelatex.fmt`; Biber unchanged (the pinned release).
Then `install-output.sh` puts it where `infra/texlive` reads it (README.md, "After the build").

**Read first: pplib is still in this engine.** XeTeX links pplib to read PDF images
(`texk/web2c/xetexdir/am/xetex.am:33,42,54`, `xetexdir/pdfimage.cpp`). Removing LuaTeX removes
Lua, MPlib, zziplib, luaharfbuzz, libff and the other Lua modules, but not pplib. See `licences.md`,
"pplib", for the owner's options. The build below is still worth running: it is the engine without
LuaTeX either way.

## 0. Before you start (one minute)

Run these on the host. Do not start the build while another heavy job is running, unless the
4 GB setting below fits in what `free` reports as available with 2 GB to spare.

```sh
free -g                                   # "available" must exceed the --memory you choose + 2 GB
df -h ~                                   # needs 60 GB free (783 GB here)
podman info --format '{{.Host.CgroupsVersion}} {{.Host.CgroupControllers}}'
#   must print: v2 [... cpu ... memory ... pids ...]
#   If "memory" or "cpu" is missing, rootless podman IGNORES --memory/--cpus (it prints a warning):
#   stop here; the limit would not exist.
```

## 1. The image (3–6 min [estimate]; 0.85 GB pull + about 1 GB of packages)

```sh
cd ~/Desktop/openleaf                     # the repository (any checkout with this folder)
mkdir -p ~/engine-work
podman build --memory=2g --memory-swap=2g --cpuset-cpus=0-1 \
  -t localhost/openleaf-engine-build:noluatex \
  -f infra/engine-build/Dockerfile infra/engine-build 2>&1 | tee ~/engine-work/image-build.log
```

The base image is pinned by digest (`emscripten/emsdk:5.0.4@sha256:61aa4ca6…`); `podman build`
pulls it once. Re-run `podman build` after changing anything in `infra/engine-build/` (the image
carries `build.sh`, `patches/` and `check-output.mjs`).

## 2. The engine build, with a hard memory and CPU limit

### Setting A: 6 GB, `-j4` (recommended when nothing else heavy runs)

```sh
podman run -d --name openleaf-engine-build \
  --memory=6g --memory-swap=6g --cpus=4 --pids-limit=4096 --oom-score-adj=1000 \
  -e MAKEFLAGS=-j4 -e TREES="basic recommended" \
  -v ~/engine-work:/work:Z \
  localhost/openleaf-engine-build:noluatex
podman logs -f openleaf-engine-build 2>&1 | tee -a ~/engine-work/run.log   # Ctrl-C stops watching, not the build
podman wait openleaf-engine-build                                            # prints the exit code; 0 = done
```

### Setting B: 4 GB, `-j2` (while something else needs the memory)

The same, with `--memory=4g --memory-swap=4g --cpus=2` and `-e MAKEFLAGS=-j2`.

What each flag does:

| Flag | Why |
|---|---|
| `--memory=6g` | hard cap of the container's cgroup (`memory.max`): its processes together can never hold more than 6 GiB |
| `--memory-swap=6g` | equal to `--memory`: no swap for the container (a swapping build would slow the whole machine instead of failing) |
| `--cpus=4` | at most 4 cores' worth of time; 12 of the 16 stay free |
| `-e MAKEFLAGS=-j4` | 4 compile jobs. The heaviest single compiles (HarfBuzz, ICU, the generated `xetex0.c`/`pdftex0.c`) are 0.5–1.5 GB each [estimate], so 4 fit in 6 GB with room for make, Python and the page cache; 2 fit in 4 GB. The final link (`em++ … -o build/wasm/busytex.js`) runs alone and needs 1–3 GB [estimate] |
| `--pids-limit=4096` | a runaway make cannot fork-bomb the host |
| `--oom-score-adj=1000` | if the *host* ever runs short anyway, the kernel kills the build before anything else (rootless Podman may only raise this value; if it refuses the flag, drop it) |
| `-v ~/engine-work:/work:Z` | everything on the host disk; `:Z` relabels it for SELinux (Fedora), without it the container cannot write there |
| `-d --name …` | runs detached, survives closing the terminal; kept after it stops so you can inspect it |

`podman stats --no-stream openleaf-engine-build` shows the use against the limit
(`MEM USAGE / LIMIT` must read `… / 6GiB`; if it reads the host's total, the limit is not in force:
`podman stop openleaf-engine-build` at once).

### When the limit is hit

The kernel's OOM killer kills **one process inside the container** (the largest: usually a `clang`
from `emcc`, the `wasm-ld` link, or `node` building the formats). The host, the desktop and the
test run are not touched. The build then stops with an error. To see that memory was the cause:

1. The end of `~/engine-work/build-info.txt` (also on the console) says
   `build.sh: FAILED in step "8. Engine …"` and a line `memory: … oom_kill N`. **`oom_kill` above 0
   means the limit killed something.** `build.sh` reads it from the container's own
   `/sys/fs/cgroup/memory.events`, and prints `memory.peak` after every step.
2. The make log of that step (`~/engine-work/logs/08-wasm.log`, …) ends with one of
   `Killed`, `clang: error: unable to execute command: Killed`, `Error 137` (128 + signal 9).
3. On the host: `journalctl -k --since -2h | grep -i 'out of memory'` shows
   `Memory cgroup out of memory: Killed process … (clang…)`. A *cgroup* OOM names the container's
   process; a *global* OOM ("Out of memory: Killed process") would mean the host itself ran out.
4. Fedora's `systemd-oomd` can also kill a whole scope under sustained memory pressure:
   `journalctl --since -2h | grep -i oomd`. If it names the container's `libpod-…scope`, use setting B.
5. `podman inspect openleaf-engine-build --format '{{.State.ExitCode}} {{.State.OOMKilled}}'`:
   `OOMKilled` is true only when the container's first process was killed, so `false` does not
   rule memory out (look at 1–3).

Then lower the setting (A → B), and resume (next section).

## 3. Resuming after a failed step

Each step is safe to rerun; `FROM_STEP` skips the ones before. Steps: 2 recipe and patches,
3 native tools, 4 sources, 5 ISO, 6 TeX Live trees, 7 font assets (then the ISO is deleted),
8 `make wasm`, 9 data packages and formats, 10 Biber, 11 smoke test, 12 collect and check.

```sh
podman rm openleaf-engine-build
podman run -d --name openleaf-engine-build \
  --memory=6g --memory-swap=6g --cpus=4 --pids-limit=4096 --oom-score-adj=1000 \
  -e MAKEFLAGS=-j4 -e TREES="basic recommended" -e FROM_STEP=8 \
  -v ~/engine-work:/work:Z \
  localhost/openleaf-engine-build:noluatex
podman logs -f openleaf-engine-build 2>&1 | tee -a ~/engine-work/run.log
```

Inside step 8, `make` itself resumes where it stopped (finished objects are kept). One caution: a
process killed while writing can leave a truncated file that make takes as done; if the resumed
link fails with "file too small", "truncated" or "not an object file", delete that file (its path
is in the error) and resume again. Steps 5–7 never download the ISO twice: once
`src/source/texmfrepo.txt` exists, step 5 is skipped (do not run steps 5–6 again after step 7 has
deleted the ISO unless you delete `src/source/texmfrepo.txt` and `src/build/texlive-*.txt` first).

To start over completely: `podman unshare rm -rf ~/engine-work/src` (keeps `downloads/`).

## 4. Time and disk

| Step | Upstream CI | This machine, setting A [estimate] | Setting B [estimate] |
|---|---|---|---|
| 1. image | (apt 24 s, emsdk 40 s) | 3–6 min | same |
| 3. native tools | 5 s | < 1 min | same |
| 4. sources (texlive-source archive, about 0.4 GB) | 17 s | 1–3 min | same |
| 5. ISO (6+ GB download, extract) | 1 min 54 s | 10–20 min at 50–100 Mbit/s | same |
| 6. trees (CI: basic, recommended, extra) | 4 min 1 s | 2–3 min (basic, recommended) | same |
| 8. `make wasm` | **40 min 38 s** with LuaTeX at `-j4` | 30–40 min (LuaTeX's sources are no longer compiled) | 55–75 min |
| 9. packages and formats | 9 s + 1 min 51 s | 2–3 min (one relink, two trees) | 3–5 min |
| 11. smoke test | 31 s | 1 min | 1 min |
| 12. collect, check (Brotli q11 of 30 MB) | — | 2–3 min | same |
| **Total** | 55 min (job) | **about 1 h to 1 h 15** | **about 1 h 30 to 2 h** |

Disk [estimate]: peak about **30 GB** during steps 5–6 (ISO 6+ GB, its extracted copy as much
again, texlive-source, trees); step 7 frees 12–14 GB; the wasm build tree adds 10–15 GB. Keep 60 GB
free. After a successful build `~/engine-work` holds about 20 GB; the image about 2 GB under
`~/.local/share/containers`.

## 5. Where the outputs land

`~/engine-work/out/` (list and destinations: README.md, "After the build"):
`busytex.wasm`, `busytex.js`, `busytex_pipeline.js`, `busytex_worker.js`, `busytex_biber.js`,
`biber.{js,wasm,data}`, `texlive-basic.{js,data}`, `formats/pdflatex.fmt`, `formats/xelatex.fmt`,
`versions.txt`, `build-info.txt`, `SHA256SUMS`, `check-output.txt`.
Make logs: `~/engine-work/logs/`. Step 12 already ran `check-output.mjs`; to run it again on the
host (Node, no browser, compares with today's engine in `~/.cache/texwasm-spikes/` if present):

```sh
node infra/engine-build/check-output.mjs ~/engine-work/out
infra/engine-build/install-output.sh ~/engine-work/out          # --dry-run first if you like
```

## 6. Cleaning up

```sh
podman rm openleaf-engine-build
podman unshare rm -rf ~/engine-work        # files written by the container map to you; unshare covers any that do not
podman rmi localhost/openleaf-engine-build:noluatex docker.io/emscripten/emsdk:5.0.4
podman image prune -f
```

Keep `~/engine-work/out/` (or the installed copy in `~/.cache/texwasm-spikes/<tag>/`) and
`build-info.txt` before deleting: they are the record of what was built.

## Docker instead of Podman

The same flags work with `docker run` (`--memory`, `--memory-swap`, `--cpus`, `--pids-limit`,
`--oom-score-adj`); drop `:Z` if SELinux is off, and expect files in `~/engine-work` owned by root
(rootful Docker): clean with `sudo rm -rf ~/engine-work`.
