# WRITTEN, NEVER BUILT OR RUN. Draft for a build machine (see README.md).
# Do not build this on the development computer.
#
# The container for building the TeX engine (BusyTeX, TeX Live 2026) to
# WebAssembly. It reproduces upstream's environment:
#   - Emscripten 5.0.4, as pinned by texlyre-busytex-build's build-wasm.yml and
#     recorded in the release's versions.txt (upstream's README says "tot";
#     the scripts win).
#   - The host packages of build-wasm.yml's "Install Prerequisites" step.
# Upstream's own local script (scripts/build-wasm.sh) uses this same image.
#
# Build:  docker build -t openleaf-engine-build infra/engine-build
# Run:    docker run --rm -v "$PWD/engine-work:/work" openleaf-engine-build
#         (build.sh writes everything under /work; give it 60 GB, see README.md)

# docker.io/emscripten/emsdk:5.0.4, linux/amd64, digest read from Docker Hub on 2026-11-30.
FROM docker.io/emscripten/emsdk:5.0.4@sha256:61aa4ca6e3dcdf0cfce9c3018767a0698bdc0f7ff72ca5982a0536c5caff93f7

# build-wasm.yml installs: gperf p7zip-full strace icu-devtools libarchive-tools
# libnsl-dev dos2unix bubblewrap texlive-binaries fonts-dejavu-core, then fonttools.
# The rest (make, cmake, perl, python3, curl, wget, xz, zstd, file) is listed by
# upstream's README prerequisites or used by build.sh; the emsdk image may already
# carry some of them. texlive-binaries gives mktexlsr, used by the postbuild step.
# Package versions are those of the image's Ubuntu release on the day of the
# build: not pinned (record them, build.sh does).
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      build-essential cmake make perl python3 python3-pip git curl wget ca-certificates \
      xz-utils zstd file coreutils \
      gperf p7zip-full strace icu-devtools libarchive-tools libnsl-dev dos2unix \
      bubblewrap texlive-binaries fonts-dejavu-core \
 && (python3 -m pip install --break-system-packages fonttools || python3 -m pip install fonttools) \
 && rm -rf /var/lib/apt/lists/*

# Ubuntu newer than 24.04 needs this for the bundled CMake projects (upstream README warning).
ENV CMAKE_POLICY_VERSION_MINIMUM=3.5
# Upstream's CI parallelism. Lower to -j2 on a machine with 8 GB of RAM.
ENV MAKEFLAGS=-j4

COPY build.sh /usr/local/bin/openleaf-engine-build
RUN chmod +x /usr/local/bin/openleaf-engine-build

WORKDIR /work
ENTRYPOINT ["/usr/local/bin/openleaf-engine-build"]
