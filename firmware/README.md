# Inside Ride e-Motion Firmware

Firmware for the Inside Ride e-Motion smart rollers (**nRF51422_xxAA** + **S310 v2.0.1** ANT+/BLE SoftDevice + **nRF51 SDK 7.2**).

## Quick Start (Docker)

Builds and host unit tests run inside a reproducible Docker container (`arm-none-eabi-gcc` 6.3.1 + native `gcc`) via `docker-build.sh`:

```bash
# Build release firmware and DFU package (outputs to emotion/_build/)
./docker-build.sh

# Build debug firmware (UART logging + debug asserts)
./docker-build.sh debug

# Build and run host unit tests (CuTest in emotion_test/)
./docker-build.sh test

# Build bootloader_v2
./docker-build.sh bootloader

# Open an interactive shell in the build container
./docker-build.sh shell
```

## Directory Structure

- `emotion/` — Main ANT+ FE-C / BLE Cycling Power application firmware.
- `emotion_test/` — Host-side CuTest unit test suite.
- `bootloader_v2/` — BLE DFU bootloader (see [BOOTLOADER_v1-3-1_UPDATE.md](BOOTLOADER_v1-3-1_UPDATE.md) for the OTA upgrade procedure).
- `nrf51sdk_7.2/` — Vendored Nordic nRF51 SDK 7.2 & S310 SoftDevice.
- `Dockerfile`, `docker-build.sh` — Containerized build & test harness.
