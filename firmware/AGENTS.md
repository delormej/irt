# AGENTS.md — Inside Ride e-Motion Firmware

## Overview

Embedded C firmware for the Inside Ride e-Motion smart rollers targeting the **Nordic nRF51422_xxAA** (ARM Cortex-M0, 256 KB Flash, 16 KB RAM) running the **S310 v2.0.1** ANT+ / BLE SoftDevice and **nRF51 SDK 7.2**.

## Repository Layout

- `emotion/` — Primary application firmware (`Makefile`, `main.c`, `ble_ant.c/.h`, `irt_peripheral.c/.h`, `libraries/`, `services/`, `boards/`).
- `emotion_test/` — Host-side C unit tests using **CuTest** (`cutest/CuTest.c`), compiled with native `gcc`.
- `bootloader/` — BLE DFU bootloader (`Makefile`, `main.c`).
- `nrf51sdk_7.2/` — Vendored Nordic nRF51 SDK 7.2 and S310 v2.0.1 SoftDevice headers/hex. **Do not modify files under `nrf51sdk_7.2/`.**
- `deploy/` — DFU `.zip` packaging script (`deploy.py`, `application.dat`, `manifest.json`) invoked by `emotion/Makefile` (`make package`).
- `Dockerfile` & `docker-build.sh` — Reproducible build/test container with `arm-none-eabi-gcc` 6.3.1 (6-2017-q1-update) and native `gcc`.

## Canonical Build & Test Commands

All builds and host unit tests MUST be run through `./docker-build.sh` from `firmware/`:

| Task | Command |
|---|---|
| Run host unit tests (CuTest) | `./docker-build.sh test` |
| Build release firmware + DFU `.zip` | `./docker-build.sh` (runs `make package` in `emotion/`) |
| Build debug firmware (`ENABLE_DEBUG_LOG`, `ENABLE_DEBUG_ASSERT`) | `./docker-build.sh debug` |
| Clean emotion build artifacts | `./docker-build.sh clean` |
| Build bootloader | `./docker-build.sh bootloader` |

If Docker requires sudo on the host, prefix with `DOCKER_CMD="sudo docker"`.

## Hardware & Firmware Constraints

- **Tight RAM budget:** S310 reserves `0x20000000..0x200023FF`. Application RAM is `0x20002400`, length `0x1B80` (7,040 B), with 512 B heap and 2,048 B stack. Always check `emotion/_build/*.Map` (`__StackLimit - __HeapLimit`) after RAM changes.
- **LTO enabled:** `Makefile.common` compiles with `-Os -flto`. Shared ISR/main-loop flags must be `volatile` with explicit compiler barriers (`__asm__ volatile("" ::: "memory")`) where ordering matters.
- **Error handling:** `APP_ERROR_CHECK()` enters `app_error_handler()` (reboots after 1 s in release; halts waiting for button press in debug). Never call `APP_ERROR_CHECK()` on transient ANT/BLE TX errors or full client-facing request queues.
- **Watchdog:** Hardware WDT (`NRF_WDT`) is configured for 5 minutes and puts the device into `SYSTEMOFF` on WDT reset.
- **Versioning:** Firmware version is set in `emotion/Makefile` (`SW_REVISION_MAJ`, `SW_REVISION_MIN`, `SW_REVISION_BLD`). Do not bump version numbers unless explicitly requested for a release.
