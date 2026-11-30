# WRITTEN, NEVER BUILT OR RUN. See RUN-LOCAL.md for the exact commands (podman, with a memory
# and CPU limit) and README.md for the recipe.
#
# The container for building the TeX engine (BusyTeX, TeX Live 2026) to WebAssembly, without
# LuaTeX (patches/ are applied by build.sh). It reproduces upstream's environment:
#   - Emscripten 5.0.4, as pinned by texlyre-busytex-build's build-wasm.yml and
#     recorded in the release's versions.txt (upstream's README says "tot";
#     the scripts win).
#   - The host packages of build-wasm.yml's "Install Prerequisites" step.
# Upstream's own local script (scripts/build-wasm.sh) uses this same image.
#
# Build:  podman build -t openleaf-engine-build infra/engine-build
# Run:    see RUN-LOCAL.md (never without --memory, --memory-swap and --cpus on a shared machine)

# docker.io/emscripten/emsdk:5.0.4, linux/amd64, digest read from Docker Hub on 2026-11-30.
FROM docker.io/emscripten/emsdk:5.0.4@sha256:61aa4ca6e3dcdf0cfce9c3018767a0698bdc0f7ff72ca5982a0536c5caff93f7

# build-wasm.yml installs: gperf p7zip-full strace icu-devtools libarchive-tools
# libnsl-dev dos2unix bubblewrap texlive-binaries fonts-dejavu-core, then fonttools.
# The rest (make, cmake, perl, python3, curl, wget, xz, zstd, file) is listed by
# upstream's README prerequisites or used by build.sh; the emsdk image may already
# carry some of them. texlive-binaries gives mktexlsr, used by the postbuild step.
# Package versions are those of the image's Ubuntu release on the day of the
# build: not pinned (record them, build.sh does).
# Added for Openleaf: patch (build.sh applies patches/ with it; build-essential pulls it in
# through dpkg-dev already, named here so it never depends on that).
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      build-essential cmake make perl python3 python3-pip git curl wget ca-certificates \
      xz-utils zstd file coreutils patch \
      gperf p7zip-full strace icu-devtools libarchive-tools libnsl-dev dos2unix \
      bubblewrap texlive-binaries fonts-dejavu-core \
 && (python3 -m pip install --break-system-packages fonttools || python3 -m pip install fonttools) \
 && rm -rf /var/lib/apt/lists/*

# Ubuntu newer than 24.04 needs this for the bundled CMake projects (upstream README warning).
ENV CMAKE_POLICY_VERSION_MINIMUM=3.5
# Upstream's CI parallelism. RUN-LOCAL.md overrides it to match the container's memory limit.
ENV MAKEFLAGS=-j4

COPY build.sh /usr/local/bin/openleaf-engine-build
COPY patches/ /usr/local/share/openleaf-engine-build/patches/
COPY check-output.mjs /usr/local/share/openleaf-engine-build/check-output.mjs
RUN chmod +x /usr/local/bin/openleaf-engine-build

WORKDIR /work
ENTRYPOINT ["/usr/local/bin/openleaf-engine-build"]
