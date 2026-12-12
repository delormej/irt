FROM debian:bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        bzip2 \
        ca-certificates \
        curl \
        gcc \
        libc6-dev \
        make \
        python3 \
    && rm -rf /var/lib/apt/lists/*

# Install GNU Tools for ARM Embedded Processors 6-2017-q1-update (GCC 6.3.1)
# Matches the toolchain used to build 1.15.4 (see firmware/emotion/.vscode/c_cpp_properties.json)
ARG ARM_GCC_URL=https://developer.arm.com/-/media/Files/downloads/gnu-rm/6_1-2017q1/gcc-arm-none-eabi-6-2017-q1-update-linux.tar.bz2
ARG ARM_GCC_DIR=/opt/gcc-arm-none-eabi-6-2017-q1-update

RUN mkdir -p /opt \
    && curl -fsSL "${ARM_GCC_URL}" | tar -xj -C /opt \
    && test -x "${ARM_GCC_DIR}/bin/arm-none-eabi-gcc"

ENV PATH="${ARM_GCC_DIR}/bin:${PATH}"

# Sanity-check the toolchain at image build time
RUN arm-none-eabi-gcc --version

WORKDIR /workspace/firmware/emotion
