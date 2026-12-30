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

# Build bootloader
./docker-build.sh bootloader

# Open an interactive shell in the build container
./docker-build.sh shell
```

## Directory Structure

- `emotion/` — Main ANT+ FE-C / BLE Cycling Power application firmware.
- `emotion_test/` — Host-side CuTest unit test suite.
- `bootloader/` — BLE DFU bootloader (see [docs/bootloader-ota-update.md](../docs/bootloader-ota-update.md) for the OTA upgrade procedure).
- `nrf51sdk_7.2/` — Vendored Nordic nRF51 SDK 7.2 & S310 SoftDevice.
- `deploy/` — DFU `.zip` packaging script (`deploy.py`, `application.dat`, `manifest.json`) invoked by `emotion/Makefile`.
- `Dockerfile`, `docker-build.sh` — Containerized build & test harness.

## Magnet Calibration & `v_pk0` Architecture

### What `v_pk0` Is

`v_pk0` is the cold eddy-current **rollover (peak-force) speed** of the aluminum drum + magnet pair, defined strictly as a **compile-time ROM constant**:

- **Large magnet (`30×10 mm`):** `MAG_V_PK0_MPS = 7.195f` (`7.195 m/s` / `16.09 mph`) — coupled to `MAG_LUT_A10[33]`
- **Small magnet (`17×10 mm`):** `MAG_SMALL_V_PK0_MPS = 9.790f` (`9.790 m/s` / `21.90 mph`, `v2.9.2+`) — coupled to `MAG_LUT_SMALL_A10[33]`

In the Smythe eddy-current curve, `v_pk0` is **mathematically coupled** to the compiled 33-point lookup table `A(x)`. It is a **hardware-variant physics constant**, not a per-roller field-calibrated parameter. (Field spin-down calibration only fits `F_rr` and `k_gap`.)

### Why It Was Previously in Flash (and Why That Caused a Bug)

In Phase 3 (`v2.0.0`), `mag_calibration_factors_t` kept the legacy **40-byte flash ABI** and stored `v_pk0` alongside `gap_offset` (`k_gap`), `version`, and later `magnet_type` — anticipating possible future per-unit `v_pk0` tuning and exposing it on ANT+ / BLE Admin **Page `0xF5`**.

In practice, neither the firmware nor any calibration routine ever fits `v_pk0`. Storing a coupled constant in flash created a **split-brain bug** on rollers upgraded from `v2.4.0`/`v2.5.x` through `v2.6.0`–`v2.9.1`:

1. `user_profile.c` only reset `ca_mag_factors` when `version != MAG_CAL_VERSION` (which stayed `2u`).
2. Pre-`v2.9.2` `magnet.c` (`eddy_speed_factor()`) let the stored flash `v_pk0` override the compiled `spec->v_pk0`.
3. `calibration.c` wrote `gap_offset` on Mag-ON spin-down without syncing `v_pk0`.

So small-magnet rollers kept the old provisional `8.458 m/s` in flash alongside the newer `9.377 m/s` LUT — inflating `s_fac(6 m/s)` by `+15.3%`, forcing `k_gap = 0.804` instead of `~0.93–0.98`, and introducing an `-11.31 W` bias (`12.94 W` RMSE) on unpaired Zwift SIM rides. `v2.9.2` fixed physics to read `spec->v_pk0` directly and added a temporary boot/spin-down flash rewrite as an ABI bridge.

### Final Design (`v2.9.4+`): ROM-Only Constant

- **Physics (`emotion/libraries/magnet.c`):** `eddy_speed_factor()` always uses the compiled `spec->v_pk0` (`MAG_V_PK0_MPS` / `MAG_SMALL_V_PK0_MPS`), coupled directly to the 33-point LUTs. Physics calculations can never diverge from the compiled LUT.
- **Flash ABI (`mag_calibration_factors_t`, 40 bytes):** `v_pk0` is removed from flash and replaced with `reserved_legacy_vpk0[4]` at offset `4`, keeping the 40-byte ABI intact without bumping `PROFILE_VERSION`/`MAG_CAL_VERSION` or wiping saved `gap_offset` or `magnet_type`.
- **Wire encoding (Page `0xF5`):** `v_pk0` is removed from Page `0xF5` wire encoding; bytes `4–5` are always `0xFF, 0xFF`.
- **Deleted bridge code (`v2.9.4`):** The `v2.9.2` boot-time flash rewrite (`user_profile.c`), spin-down write-back (`calibration.c`), and `magnet_default_v_pk0()` are all deleted in `v2.9.4`.

### Why `magnet_fill_page_f5()` Exists

Page `0xF5` carries the per-roller / runtime values that callers (PWA Bench & Spin-Down UI, `irt mag-cal`, and JSONL logs) cannot know without querying the roller:

| Byte(s) | Field | Source | Consumer |
| :--- | :--- | :--- | :--- |
| `1–2` | `gap_offset` (`k_gap`) | Per-roller **flash** | PWA Bench & Spin-Down delta, backup/restore, `irt mag-cal`, logs |
| `3` | `version` (`2` = Eddy v2) | Schema marker | PWA / CLI decoder validation |
| `4–5` | `Reserved (0xFFFF)` | Wire constant (`0xFF, 0xFF`) | Formerly `v_pk0` in `v2.1.4–v2.9.3`; ROM-only constant in `v2.9.4+` |
| `6` | `drum_delta_t` (`ΔT`, 0.5 °C) | Live **RAM** thermal ODE | PWA Bench readout, `irt mag-cal`, JSONL logs |
| `7` | `magnet_type` (`0` large / `1` small) | Per-roller **flash** | PWA Model Explorer, Spin-Down target selection, backup/restore, CLI |
