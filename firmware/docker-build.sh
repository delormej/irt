#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
IMAGE_NAME="${IMAGE_NAME:-irt-firmware-builder}"
DOCKER="${DOCKER_CMD:-docker}"

usage() {
    cat <<EOF
Usage: $(basename "$0") [options] [command | make-args...]

Builds the Inside Ride e-Motion firmware inside Docker with the repo mounted
at /workspace so build outputs (.elf, .hex, .bin, .zip) are written directly
to your local machine (e.g. firmware/emotion/_build/).

Commands:
  (no args)        Build emotion firmware and DFU .zip (make package)
  emotion [args]   Run make in firmware/emotion (default target: package)
  bootloader [args] Run make in firmware/bootloader (default target: all)
  test             Build and run host unit tests in firmware/emotion_test
  shell            Open an interactive bash shell in the build container
  <make-args...>   Passed directly to make in firmware/emotion (e.g. debug, clean, rebuild)

Options:
  --rebuild-image  Force rebuilding the Docker image before running
  -h, --help       Show this help message

Environment:
  DOCKER_CMD       Override docker command (e.g. DOCKER_CMD="sudo docker")
  IMAGE_NAME       Override Docker image name (default: irt-firmware-builder)
EOF
}

REBUILD_IMAGE=0
while [[ $# -gt 0 ]]; do
    case "$1" in
        --rebuild-image)
            REBUILD_IMAGE=1
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            break
            ;;
    esac
done

# Check docker access early with a clear message
if ! ${DOCKER} info >/dev/null 2>&1; then
    echo "Error: cannot connect to the Docker daemon using '${DOCKER}'." >&2
    echo "Either add your user to the docker group (sudo usermod -aG docker \$USER && newgrp docker)" >&2
    echo "or run with: DOCKER_CMD='sudo docker' $0 $*" >&2
    exit 1
fi

# Build the toolchain image if missing or requested
if [[ ${REBUILD_IMAGE} -eq 1 ]] || ! ${DOCKER} image inspect "${IMAGE_NAME}" >/dev/null 2>&1; then
    echo "Building Docker image '${IMAGE_NAME}'..."
    ${DOCKER} build -t "${IMAGE_NAME}" -f "${SCRIPT_DIR}/Dockerfile" "${SCRIPT_DIR}"
fi

WORKDIR_IN_CONTAINER="/workspace/firmware/emotion"
CMD_ARGS=()
INTERACTIVE_FLAGS=()

case "${1:-}" in
    "")
        CMD_ARGS=(make package)
        ;;
    emotion)
        shift
        if [[ $# -eq 0 ]]; then
            CMD_ARGS=(make package)
        else
            CMD_ARGS=(make "$@")
        fi
        ;;
    bootloader)
        shift
        WORKDIR_IN_CONTAINER="/workspace/firmware/bootloader"
        if [[ $# -eq 0 ]]; then
            CMD_ARGS=(make all)
        else
            CMD_ARGS=(make "$@")
        fi
        ;;
    test)
        WORKDIR_IN_CONTAINER="/workspace/firmware/emotion_test"
        CMD_ARGS=(bash -c "make && ./test.exe && ./test_power_speed.exe && ./test_ant_bp.exe && ./test_calibration.exe && ./test_ant_fec.exe && ./test_ctf_offset.exe && ./test_ctf_offset.exe overflow && ./test_pwm.exe && ./test_accelerometer.exe")
        ;;
    shell)
        INTERACTIVE_FLAGS=(-it)
        CMD_ARGS=(bash)
        ;;
    *)
        CMD_ARGS=(make "$@")
        ;;
esac

exec ${DOCKER} run --rm \
    ${INTERACTIVE_FLAGS[@]+"${INTERACTIVE_FLAGS[@]}"} \
    --user "$(id -u):$(id -g)" \
    -v "${REPO_ROOT}:/workspace" \
    -w "${WORKDIR_IN_CONTAINER}" \
    "${IMAGE_NAME}" \
    "${CMD_ARGS[@]}"
