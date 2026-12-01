FROM docker.io/emscripten/emsdk:5.0.4@sha256:61aa4ca6e3dcdf0cfce9c3018767a0698bdc0f7ff72ca5982a0536c5caff93f7

RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      build-essential cmake make perl python3 python3-pip git curl wget ca-certificates \
      xz-utils zstd file coreutils \
      gperf p7zip-full strace icu-devtools libarchive-tools libnsl-dev dos2unix \
      bubblewrap texlive-binaries fonts-dejavu-core \
 && (python3 -m pip install --break-system-packages fonttools || python3 -m pip install fonttools) \
 && rm -rf /var/lib/apt/lists/*

ENV CMAKE_POLICY_VERSION_MINIMUM=3.5
ENV MAKEFLAGS=-j4

COPY build.sh /usr/local/bin/openleaf-engine-build
RUN chmod +x /usr/local/bin/openleaf-engine-build

WORKDIR /work
ENTRYPOINT ["/usr/local/bin/openleaf-engine-build"]
