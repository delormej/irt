# Phase 7 — Codebase Cleanup, Dead Math Removal, Repo Pruning & Mono-Repo Consolidation

**Status:** ✅ Complete *(local commits on `delormej/irt`; ready to push, enable GitHub Pages, and archive legacy repos)*  
**Master Plan:** [master_plan.md](../master_plan.md)  
**Target Components:** `firmware/emotion/`, `firmware/bootloader/`, `pwa/`, `cli/`, `cad/`, `plans/`, `docs/`, `data/`

---

**Goal:** Remove legacy dead code left over from the pre-`v2.0.0` cubic/Cardano model, reclaim the last double-precision soft-float footprint, align client tooling with `v2.0.0` wire encodings, prune ~365+ MB of unused legacy directories/files, rename `firmware/bootloader_v2/` → `firmware/bootloader/` once the obsolete 2014 v1 bootloader is removed, fold `python/model_v2/` into `irt_cli` (as its ship vehicle with optional `analysis` extras), and consolidate all active software (`emotion` + `bootloader` firmware, PWA, CLI + analysis engine, deploy helper, and 3D-printable calibration CAD) into a single mono-repo.

## Step 7.1 — Remove Unused Custom Math Library & Dead Legacy `ca_slope` / `ca_intercept` Code
- Remove unused custom math sources (`acosf.c`, `cosf.c`, `sinf.c`, `sqrtf.c`, `rem_pio2f.c`, `fabsf.c`, `std_dev.c` in `irt/firmware/emotion/libraries/math/`) — already dead-stripped to `0 B` by LTO in `v2.0.0` — and remove `./libraries/math/` from `irt/firmware/emotion/Makefile` and `irt/firmware/emotion_test/makefile` (also eliminating the `rem_pio2f.c` unused-variable compiler warning).
- Remove dead legacy linear-Crr code: `crr_adjust()` and its `calibration_in_progress` button hooks in `main.c` (`lines 919–934, 995, 1009`), commented-out `IRT_MSG_SUBPAGE_CRR` (`main.c:815–818`), and `IRT_MSG_SUBPAGE_CRR` (`irt_common.h:86`). In `user_profile.h:60–61`, replace `uint16_t ca_slope; uint16_t ca_intercept;` with `uint8_t reserved_ca[4];` so the `108`-byte `user_profile_t` flash ABI and all subsequent field offsets (`servo_offset`, `ca_drag`, `ca_rr`, `ca_mag_factors`) remain completely intact.
- Convert the last remaining double-precision soft-float calculation in `battery.c` (`battery_result_handler()`) to single-precision `float` / integer math to drop all remaining `__aeabi_d*` `libgcc` routines from the release ELF.
- Address minor Phase 3 audit polish items: tighten `v_pk0` flash validation with `isfinite()` in `magnet.c` and add `+ 0.5f` rounding to `adjust_pct` in `resistance.c`.

## Step 7.2 — Remove Dead ANT+ Bike Power TX Remnants & Unused `SETTING_*` Flags (`emotion` Firmware)
- Remove dead pre-2017 ANT+ Bike Power (`0x0B`) TX remnants left over after commit `ad4c1195` converted `ant_bike_power.c` to RX-only (external power meter listener):
  - In `main.c`: delete dead/commented `on_get_parameter()` (`lines 801–867`), `send_temperature()` (`lines 872–883`), `servo_pos_to_response()` (`lines 702–732`), `settings_update()` (`lines 890–914`), `on_request_data()` (`lines 1437–1471`), `on_set_servo_positions()` (`lines 1526–1549`), `on_set_mag_calibration()` (`lines 1646–1655`), and the commented-out `ANT_BP_TX_CHANNEL` / `ANT_PAGE_REQUEST_DATA` branches in `dequeue_ant_response()` (`lines 261–288`). Keep `bp_response_queue` (or streamline it) strictly for BLE CPS `ble_ant_resistance_ack()`, and keep `ant_bike_power.c` RX-only for external PM pairing.
  - In `ble_ant.h`: remove dead `on_request_data`, `on_set_servo_positions`, and `on_set_mag_calibration` callbacks from `ant_ble_evt_handlers_t` (`lines 112, 114, 116`).
  - In `irt_common.h`: prune unused `IRT_MSG_SUBPAGE_*` defines except the 3 still dispatched by FE-C `0xF0 0x67` (`SET_PARAMETER_COMMAND`): `IRT_MSG_SUBPAGE_CHARGER` (`21`), `IRT_MSG_SUBPAGE_SLEEP` (`27`), and `IRT_MSG_SUBPAGE_GAP_OFFSET` (`32`).
- Retire unused `SETTING_*` broadcast/feature flag defines in `user_profile.h:22–29` (`SETTING_ACL_SLEEP_ON`, `SETTING_BTLE_ENABLED`, `SETTING_ANT_CTRL_ENABLED`, `SETTING_ANT_BP_ENABLED`, `SETTING_ANT_FEC_ENABLED`, `SETTING_ANT_EXTRA_INFO_ENABLED`, `SETTING_ANT_BIKE_SPEED_ENABLED` — none of which are checked in `v1.15.x`–`v2.0.1`), keeping the `uint16_t settings;` slot in `user_profile_t` intact to preserve the `108`-byte flash ABI.
- Fix or remove the buggy `mp_user_profile->settings |= page.Settings;` bitwise-OR write in `ant_fec.c:709–714` (either ignore byte 7 on write if flags are retired, or switch to masked assignment with a `0xFF` sentinel check).
- *(Optional follow-up)* Expose `ca_mag_factors.gap_offset` readback over FE-C so `irt_pwa` can display the currently stored Magnet Gap Offset in addition to writing it via `0xF0 0x67 0x20`.

## Step 7.3 — `irt_pwa` & `irt_cli` Alignment (✅ Completed Ahead of Firmware Cleanup)
- `irt_pwa` and `irt_cli` have been updated to target FE-C (`0x11`) rollers (`>1.15.x` / `2.0.1+`), removing legacy Bike Power (`0x0B`) roller mode and the unused `Device Feature Flags` UI while keeping `0x0B` strictly for external Power Meter RX, adding FE-C Page `0x37` Wheel Size read/write, and wiring Magnet Gap Offset writes over FE-C `0xF0 0x67` subpage `32` in `v2.0.0`'s `0.1%` signed `int16_t` units.

## Step 7.4 — Mass Pruning of Unused Directories & Files

A read-only workspace audit (~680 MB across 4 Git repos: `irt`, `irt_pwa`, `irt_cli`, `irt_client`) identified **~365+ MB** of unreferenced 2013–2018 legacy directories, duplicate tooling, and stale artifacts that can be safely pruned.

### 1. KEEP (Active Core & Verified Build Dependencies)

| Path | Size | Role & Verified Dependencies |
| :--- | ---: | :--- |
| `irt/firmware/emotion/` | 2.6 MB | Active `v2.0.1` nRF51422 application firmware. Depends on `../nrf51sdk_7.2/` and `../../python/deploy/deploy.py`. |
| `irt/firmware/emotion_test/` | 556 KB | Active host-side CuTest C unit test suite (`test.exe`, `test_power_speed.exe`). Depends on `../emotion/` and `../nrf51sdk_7.2/`. |
| `irt/firmware/bootloader_v2/` → `firmware/bootloader/` | 824 KB | Active `v1.3.1` BLE DFU bootloader (custom Web Bluetooth UUID). Originally suffixed `_v2` for SoftDevice S310 v2.0.1 while the 2014 S310 v1.0 `bootloader/` still existed; rename via `git mv` to `firmware/bootloader/` after pruning the legacy directory. Built via `docker-build.sh bootloader`; consumed by `flash_bootloader_ota.py`. |
| `irt/firmware/nrf51sdk_7.2/` | 9.3 MB | Vendored Nordic nRF51 SDK 7.2 + `s310_nrf51422_2.0.1_softdevice.hex`. Required by `emotion`, `emotion_test`, and `bootloader` via `Makefile.common`. **Keep unmodified** per `firmware/AGENTS.md` (avoids breaking `Makefile.common` wildcard resolution). |
| `irt/firmware/{Dockerfile,docker-build.sh,AGENTS.md,README.md}` | 16 KB | Reproducible Docker build/test harness (`arm-none-eabi-gcc` 6.3.1 + native `gcc`) and firmware docs. |
| `irt/python/deploy/` | 12 KB | **Critical build dependency:** invoked by `emotion/Makefile` (`make package`) to produce DFU `.zip` (`deploy.py`, `application.dat`, `manifest.json`). **Do not delete.** |
| `irt/python/model_v2/` → `cli/src/irt_cli/model/` (+ `cli/scripts/historical/`) | 2.3 MB | Active eddy-current / inertia / thermal analysis, historical validation, dashboard generator, and pytest suite. **Integrate into `irt_cli` as its ship vehicle:** core reusable modules (`models.py`, `ingest.py`, `analyze.py`, `analyze_coastdown.py`, `build_dashboard.py`) move into `cli/src/irt_cli/model/` behind optional extras (`analysis` / `plots`) and lazy CLI subcommands (`irt analyze`, `irt coastdown`, `irt dashboard`); 2014 corpus scripts (`find_historical_data.py`, `historical_ingest.py`, `validate_historical_*.py`, `test_historical_ingest.py`) move to `cli/scripts/historical/` (outside the wheel). Drop `__pycache__/`. |
| `irt_pwa/` (excl. `cli/`, `node_modules/`, `dist/`, `public/firmware/`) | ~1.0 MB src | Active React 19 + Vite + TypeScript WebUSB ANT+ & Web Bluetooth DFU PWA (`src/`, `public/`, `scripts/fetch-github-releases.mjs`, `.github/workflows/deploy-pages.yml`). |
| `irt_pwa/cli/` *(canonical CLI)* | ~180 KB src | Active Python ANT+ FE-C & BLE DFU CLI (`irt_cli` package). **Strictly newer superset** of standalone `irt_cli/` — identical `ant_transport.py`, `protocol.py`, `test_protocol.py`, plus `--reboot` in `cli.py` and the Inside Ride v1.3+ custom DFU UUID (`00001530-6972-4d30-a1b2-496e73696465`) in `dfu.py`. |
| `.agents/skills/irt-bootloader-ota/` | 20 KB | Active OTA bootloader flashing skill (`SKILL.md` + `scripts/flash_bootloader_ota.py`). |
| `cad/` → `cad/magnet-cal-jig/` | 10.6 MB | Active OpenSCAD magnet calibration jig (`magnet_cal_jig.scad` 31 KB, `README.md` 4.8 KB, plus exported `magnet_cal_jig_{both,main,cleat}.stl` ~10.4 MB). Keep `.scad` + `README.md` in Git; track `*.stl` via Git/LFS or regenerate with `openscad`. |
| `plans/` | 176 KB | Active engineering specs, audits, and research reports. |

### 2. PRUNE / DELETE (Verified Unreferenced)

- **Inside `irt/` (non-firmware) — ~300 MB:**
  - `irt/ant/` (`157 MB`, last commit 2015) — legacy Windows/.NET ANT SDK, DLLs, VS `.sln`, `ANT_IRT_GUI`, USB2 drivers.
  - `irt/wahoo/` (`81 MB`, 2013) — legacy Wahoo Fitness `wf_api (beta)` SDK dump.
  - `irt/pololu/` (`37 MB`, 2013) — legacy Pololu Maestro USB servo controller SDK/PDFs (pre-nRF51 prototype).
  - `irt/BikeSignalProcessing/` (`19 MB`, 2016) — legacy C# Visual Studio signal-processing project & NuGet packages.
  - `irt/pyusb/` (`324 KB`, 2013), `irt/libfitbit-master/` (`100 KB`, 2013), `irt/quarq/` (`8 KB`, 2013), `irt/tcx-to-csv.xslt` (`4 KB`).
- **Inside `irt/firmware/` — ~500 KB:**
  - `irt/firmware/blinky/` (`56 KB`, 2014) — Nordic LED blinky bring-up example + Eclipse files.
  - `irt/firmware/bootloader/` (`156 KB`, 2014) — legacy v1 bootloader (S310 v1.0), replaced by `bootloader_v2/` (which will then be renamed to `firmware/bootloader/` via `git mv` in a separate commit). *(Also update or remove the dead `flash-all` target in `emotion/Makefile:150` that still references `../bootloader/gcc/_build/bootloader.hex`.)*
  - `irt/firmware/s310_nrf51422_1.0.0_softdevice.hex` (`284 KB`, 2014) — obsolete S310 v1.0.0 SoftDevice (both `emotion` and `bootloader` use `nrf51sdk_7.2/s310_nrf51422_2.0.1_softdevice.hex`).
  - `irt/firmware/emotion/{.project,.cproject,.settings/,pgm.bat}` (~30 KB) — legacy Windows Eclipse CDT project files and batch script.
  - `irt/firmware/emotion_test/services/test_ant_bg_scanner._c` (`~4 KB`) — disabled legacy test file (not matched by `*.c`).
- **Inside `irt/python/` (keep `deploy/` in place; relocate `model_v2/` into `cli/` in Step 7.5) — ~970 KB:**
  - `irt/python/libusbx-1.0.16.tar.bz2` (`480 KB`), `irt/python/magnet/` (`332 KB`, Python 2/Windows `.pyd`), `irt/python/estimator/` (`76 KB`), `irt/python/antprotocol/` (`48 KB`), and root-level prototype scripts (`eMotionANT.py`, `maestro.py`, `mygpio.py`, `speed.py`, `power.py`, `torque.py`, `resistance.py`, `profile.py`, `eMotion.py`, `ant_define.py`).
- **Top-level duplicates & stale artifacts — ~64 MB:**
  - `irt_cli/` (`16 MB`, incl. `15 MB` `.venv`) — **duplicate** of `irt_pwa/cli/` (missing `--reboot` and v1.3+ DFU UUIDs); retire once `irt_pwa/cli/` is promoted to mono-repo `cli/`.
  - `irt_client/` (`47 MB`, last commit 2018) — legacy Electron/Node desktop client superseded by `irt_pwa` + `irt_cli`. Archive on GitHub and remove from workspace.
  - `drive-download-20261215T141145Z-1-001.zip` (`480 KB`) — verified duplicate zip of the 3 already-extracted `irt-ant-log-2026-12-15_*.jsonl` files (safe to delete **only after** verifying those 3 `.jsonl` files are preserved in `data/bench_2026/`).
  - `phase3_prompt.md` (`8 KB`, one-off prompt for completed Phase 3) and top-level `.pytest_cache/` (`20 KB`).

### 3. ARCHIVE / DECISION NEEDED

| Path | Size | Context & Recommendation |
| :--- | ---: | :--- |
| `research/` (2014 Excel/CSV corpus) | 34 MB | Read by `model_v2/{historical_ingest,validate_historical_eddy,validate_historical_thermal,test_historical_ingest}.py` (tests skip gracefully if absent). **Recommendation:** Preserve as research data (move to gitignored `data/research/` or external archive/LFS). |
| **Loose 2026 ride & calibration logs (7 files so far, ~8.9 MB — preserve all!)** | ~8.9 MB | **Do NOT delete during cleanup.** Move all root-level `irt-cal-*.csv` and `irt-ant-log-*.jsonl` files (plus any new ride logs captured before Phase 7 runs, e.g., Phase 5 follow-ups or Phase 6 spin-down rides) into `data/bench_2026/` (with a short `README.md` inventory). See detailed inventory below. **Recommendation:** Track `data/bench_2026/` in Git or Git LFS so training/validation data is never lost (if keeping out of Git, back up externally before pruning). |
| 10 hardware photos (`800-side.jpg`, `1100-{side,top}.jpg`, `2000-{front,side}.jpg`, `IMG_2015*.jpg`, `magnet-calibration-{1,2,3}.jpg`) | ~20.5 MB | `IMG_2015*.jpg` referenced in `plans/research/magnet-servo-model-explorer.md`; `magnet-calibration-{1,2,3}.jpg` (~6.8 MB) referenced by `cad/magnet-cal-jig/README.md` and used to measure servo/arm/wood-block geometry. **Recommendation:** Move all 10 to `docs/hardware-photos/` (optionally downscaled to ~200 KB web copies if committed, archiving full-res externally). |
| `irt/calibration/` | 2.1 MB | 2015 C# coastdown/magnet-gap calibration app (`Coastdown.cs`, `DecelerationFit.cs`, `mpfit`). **Recommendation:** `git rm -r` from HEAD (recoverable from `delormej/irt` Git history). |
| `irt/firmware/plans/` | 36 KB | Untracked `active_milestones/robust_fec_queue/` & `audit/` notes. **Recommendation:** Merge into top-level `plans/archive/` (or `plans/robust-fec-queue/`) and remove `irt/firmware/plans/`. |

#### Loose Ride & Calibration Data Preservation Inventory (`→ data/bench_2026/`)

Before running any cleanup/pruning step, sweep the workspace root (and any stray drop locations) for `*.jsonl` and `*.csv` ride/calibration logs, verify non-empty integrity, and move them into `data/bench_2026/` (never delete):

| File | Size | Role & Current References |
| :--- | ---: | :--- |
| `irt-cal-coastdown-2026-12-14_07-22-26.csv` | 41 KB | Phase 2 coastdown calibration (3× mag-OFF `2000`, 2× mag-ON `1100`); loaded by `model_v2/analyze.py` & `build_dashboard.py`. |
| `irt-ant-log-2026-12-15_06-51-24.jsonl` | 2.8 MB | Phase 2 cold-to-hot thermal soak (`servo=1150`); loaded by `model_v2/analyze.py` & `build_dashboard.py`. |
| `irt-ant-log-2026-12-15_07-17-19.jsonl` | 1.9 MB | Phase 2 speed sweep (`servo=2000..900`); loaded by `model_v2/analyze.py` & `build_dashboard.py`. |
| `irt-ant-log-2026-12-15_07-34-17.jsonl` | 920 KB | Phase 2 steady mag-OFF baseline (`servo=2000`); loaded by `model_v2/analyze.py` & `build_dashboard.py`. |
| `irt-cal-verification_ride-2026-12-17_17-38-42.csv` | 1.1 MB | Phase 5 Run 1 (`v2.0.1`, 40-min PM-paired ride); referenced in `plans/research/v2-0-2-verification-ride-report.md` & `phase-5-ota-and-verification-ride.md`. |
| `irt-cal-v2_0_2_quick_verify-2026-12-18_10-13-08.csv` | 385 KB | Phase 5 Run 2 (`v2.0.2`, 15-min standalone quick verify); referenced in `plans/research/v2-0-2-verification-ride-report.md` & `phase-5-ota-and-verification-ride.md`. |
| `irt-ant-log-2026-12-18_09-57-51.jsonl` | 1.8 MB | Phase 5 Run 2 (`v2.0.2`, 6,801 ANT+ packets / 16 markers); referenced in `plans/research/v2-0-2-verification-ride-report.md` & `phase-5-ota-and-verification-ride.md`. |
| *(Any future `*.jsonl` / `*.csv` ride files)* | TBD | Sweep and relocate into `data/bench_2026/` as well (e.g., Phase 5 optional PM-paired ERG / temp-rise checks, Phase 6 spin-down rides); log each in `data/bench_2026/README.md`. |

## Step 7.5 — Single Mono-Repo Consolidation Proposal (`delormej/irt` as Root)

**Root Repository & History Policy:**
- **`github.com/delormej/irt` is the root mono-repo.** Its `.git` directory stays at the root so the **entire `firmware/emotion` git history** (2,059+ commits, all release tags `1.15.x` / `2.0.0` / `2.0.1`, and GitHub Releases URLs) is retained intact.
- **Strict `git mv` rule for all `emotion` / firmware files:** `firmware/emotion/`, `firmware/emotion_test/`, `firmware/bootloader/` (renamed from `firmware/bootloader_v2/` via `git mv` in a separate commit after deleting the 2014 `firmware/bootloader/`), `firmware/nrf51sdk_7.2/`, and `python/deploy/` remain tracked directly in `delormej/irt` with unbroken history. Any relocation or reorganization of files inside `firmware/emotion/` (or elsewhere in `firmware/`) **must use `git mv`** (never copy + delete) so `git log --follow` and `git blame` remain unbroken.
- **No history import needed for other repos:** `irt_pwa` (and its embedded `cli/`) are imported as clean file snapshots (excluding `.git/`, `node_modules/`, `dist/`, `.venv/`, `public/firmware/`), keeping the mono-repo commit graph linear with zero `git subtree` / unrelated-histories merge noise.
- Pruning legacy directories via `git rm -r` keeps historical code recoverable in Git history without invalidating release tags.

### Proposed Target Treeview (Root = `delormej/irt`)

```text
irt/                                  # Root mono-repo (remote: github.com/delormej/irt)
├── .git/                             # Full 2,059+ commit firmware/emotion history
├── .agents/
│   └── skills/
│       └── irt-bootloader-ota/       # OTA bootloader skill (updated paths -> firmware/, cli/)
│           ├── SKILL.md
│           └── scripts/flash_bootloader_ota.py
├── .github/
│   └── workflows/
│       ├── deploy-pages.yml          # Builds pwa/ (working-directory: pwa), mirrors releases from this repo
│       └── ci.yml                    # Optional: firmware Docker tests + pwa vitest + cli pytest
├── .gitignore                        # Unified C/ARM + Node/Vite + Python/uv + local data ignores
├── README.md                         # Top-level mono-repo guide
├── firmware/                         # Existing tracked tree (use `git mv` for any relocations)
│   ├── AGENTS.md
│   ├── README.md
│   ├── Dockerfile
│   ├── docker-build.sh               # Mounts REPO_ROOT -> /workspace (update bootloader workdir -> firmware/bootloader)
│   ├── emotion/                      # Application firmware (history preserved in-place / via `git mv`)
│   │   ├── Makefile                  # DEPLOY_SCRIPT = ../../python/deploy/deploy.py (unchanged)
│   │   ├── main.c
│   │   ├── irt_common.h
│   │   ├── gcc_nrf51_s310_xxaa.ld
│   │   ├── ble/
│   │   ├── libraries/                # magnet.c, power.c, speed.c, resistance.c, boot_diag.c, etc.
│   │   └── services/                 # ant_fec.c, ant_bike_power.c, fec_req_queue.c, etc.
│   ├── emotion_test/                 # Host-side CuTest C unit test suite
│   │   ├── makefile
│   │   ├── libraries/
│   │   └── services/
│   ├── bootloader/                   # Active BLE DFU bootloader v1.3.1 (renamed from bootloader_v2/ via git mv)
│   │   ├── Makefile
│   │   └── ...
│   └── nrf51sdk_7.2/                 # Vendored Nordic SDK 7.2 + S310 v2.0.1 (kept unmodified)
├── pwa/                              # Clean snapshot from irt_pwa/ (excl. cli/, .git/, node_modules/, dist/)
│   ├── package.json
│   ├── package-lock.json
│   ├── vite.config.ts
│   ├── index.html
│   ├── public/
│   ├── scripts/fetch-github-releases.mjs
│   └── src/
├── cli/                              # Canonical Python package & ship vehicle (from irt_pwa/cli/, retiring irt_cli/)
│   ├── pyproject.toml                # Base deps (openant, bleak) + optional [analysis] (numpy, scipy) & [plots] (matplotlib)
│   ├── uv.lock
│   ├── setup-udev.sh
│   ├── README.md
│   ├── src/irt_cli/
│   │   ├── cli.py                    # ANT+/BLE commands + lazy `analyze`, `coastdown`, `dashboard` subcommands
│   │   ├── ant_transport.py
│   │   ├── protocol.py
│   │   ├── dfu.py
│   │   └── model/                    # Core model_v2 modules (models, ingest, analyze, analyze_coastdown, build_dashboard)
│   ├── scripts/
│   │   └── historical/               # 2014 corpus validation scripts (outside wheel: find_historical_data, historical_ingest, validate_historical_*)
│   └── tests/                        # protocol tests + model_v2 / historical_ingest tests
├── python/
│   └── deploy/                       # Existing tracked dir (required by firmware/emotion/Makefile)
│       ├── deploy.py
│       ├── application.dat
│       └── manifest.json
├── cad/                              # 3D-printable hardware jigs & fixtures (OpenSCAD source + STLs)
│   └── magnet-cal-jig/               # Power HD 1201MG magnet calibration jig (replaces wood block)
│       ├── magnet_cal_jig.scad       # Parametric OpenSCAD source (always tracked in Git)
│       ├── README.md                 # Print settings, caliper checklist & calibration workflow
│       ├── magnet_cal_jig_both.stl   # Combined single-plate STL (Git LFS or regenerate via openscad)
│       ├── magnet_cal_jig_main.stl   # Main gauge + C-clip harness STL
│       └── magnet_cal_jig_cleat.stl  # Backing-plate edge cleat STL (zero supports)
├── plans/                            # master_plan.md + phases/ + audits/ + research/ (+ merged firmware/plans/)
├── docs/
│   ├── hardware-photos/              # Reference servo/hardware & calibration-jig photos (all 10 JPGs)
│   └── model-v2/                     # Preserved model_v2/output/ reference artifacts (fitted_params.json, plots, dashboard, validation summaries)
└── data/                             # Preserved research & training ride datasets
    ├── bench_2026/                   # All 2026 ride/calibration .jsonl & .csv logs + README.md (track in Git or LFS)
    └── research/                     # 2014 Excel/CSV corpus (gitignored locally or LFS)
```

### Migration Sequence
1. **Verify all in-flight local work & loose research data are captured** before touching anything:
   - **Ride & calibration data (`.jsonl`, `.csv`):** Sweep the repo root for all `irt-ant-log-*.jsonl`, `irt-cal-*.csv`, and any other loose ride/training files (currently 7 files, ~8.9 MB — plus any added during Phase 5 follow-ups or Phase 6). Move them intact into `data/bench_2026/` (verify file count & byte sizes / checksums before deleting any duplicate archive such as `drive-download-20261215T141145Z-1-001.zip`), and add a brief `data/bench_2026/README.md` cataloging date, firmware version, protocol, and purpose.
   - `irt_pwa`: ensure the 4 modified files (`src/App.tsx`, `src/ant/irtProtocol.ts`, `src/ant/protocol.test.ts`, `src/components/RideView.tsx`) are included in the snapshot copied into `pwa/`.
   - `cad/`: ensure `magnet_cal_jig.scad`, `README.md`, and `magnet_cal_jig_{both,main,cleat}.stl` (plus the 3 root-level `magnet-calibration-{1,2,3}.jpg` photos) are captured and intact before reorganizing.
   - **`irt`: stage/keep untracked `python/model_v2/` (to be promoted into `cli/` in step 6 below)** and merge `firmware/plans/` into `plans/`.
   - `irt_cli`: already verified that `irt_pwa/cli/` is a strict superset (no unique changes in standalone `irt_cli/`).
2. **Create a safety tag** on `delormej/irt` (`git tag pre-monorepo-cleanup`).
3. **Prune legacy directories in `delormej/irt`** via `git rm -r` (per Step 7.4 §2 & `calibration/`, including the obsolete 2014 `firmware/bootloader/`) and commit the pruning first so Git does not conflate the deleted v1 files with the rename that follows.
4. **Rename `firmware/bootloader_v2/` → `firmware/bootloader/`** in its own clean commit via `git mv firmware/bootloader_v2 firmware/bootloader` (preserving `git log --follow` history; internal relative paths in `Makefile` such as `../nrf51sdk_7.2/` and `../emotion` remain identical).
5. **Snapshot-import PWA & CLI into `delormej/irt`** (no history import needed):
   - Copy `irt_pwa/` → `pwa/` (excluding `.git/`, `cli/`, `node_modules/`, `dist/`, `public/firmware/`, `.github/`).
   - Copy `irt_pwa/cli/` → `cli/` (excluding `.git/`, `.venv/`, `__pycache__/`, `.pytest_cache/`).
   - Copy `irt_pwa/.github/` → `.github/`.
   - Commit cleanly as a single consolidation commit (e.g., `chore: import pwa and cli into mono-repo`).
6. **Integrate `python/model_v2/` into `cli/` (`irt-cli` as ship vehicle)**:
   - Move core reusable modules (`models.py`, `ingest.py`, `analyze.py`, `analyze_coastdown.py`, `build_dashboard.py`) into `cli/src/irt_cli/model/` with `__init__.py` and switch intra-package imports from `from model_v2.*` / bare `from ingest`/`from models` to relative imports (`from .models import ...`, `from .ingest import ...`).
   - Move the one-off 2014 historical corpus scripts (`find_historical_data.py`, `historical_ingest.py`, `validate_historical_eddy.py`, `validate_historical_thermal.py`) to `cli/scripts/historical/` (kept outside the built wheel), and move `test_historical_ingest.py` into `cli/tests/` (skipping cleanly when `data/research/` is absent). Drop `__pycache__/`; move `model_v2/output/` reference artifacts (`fitted_params.json`, plots, `dashboard.html`, validation summaries) into `docs/model-v2/`.
   - Add optional dependency groups in `cli/pyproject.toml` so base ANT+/BLE users stay lightweight:
     - `analysis = ["numpy>=1.26", "scipy>=1.12"]`
     - `plots = ["irt-cli[analysis]", "matplotlib>=3.8"]`
   - Expose thin CLI subcommands in `cli/src/irt_cli/cli.py` using **lazy imports** (printing a clear hint to install `irt-cli[analysis]` / `irt-cli[plots]` if missing):
     - `irt analyze` → `irt_cli.model.analyze` (full speed-sweep + thermal + coastdown fit)
     - `irt coastdown` → `irt_cli.model.analyze_coastdown` (standalone coastdown `F_rr` / inertia fit)
     - `irt dashboard` → `irt_cli.model.build_dashboard` (static HTML report generator)
   - Keep `cli/src/irt_cli/model/` cleanly importable as a library so Phase 12 (Hosted Calibration API) can simply install `irt-cli[analysis]` inside a container instead of copying loose scripts.
7. **Add `cad/magnet-cal-jig/` (copied from `cad/*`), `plans/` (including merged `firmware/plans/`), `docs/hardware-photos/` (all 10 JPGs incl. `magnet-calibration-{1,2,3}.jpg`), `docs/model-v2/`, `data/bench_2026/` (or LFS-track it), and `.agents/`**, and install a unified top-level `.gitignore` (covering `_build/`, `*.o`, `*.d`, `test*.exe`, `pwa/node_modules/`, `pwa/dist/`, `pwa/public/firmware/`, `.venv/`, `__pycache__/`, `.pytest_cache/`, `data/research/`). Do **not** gitignore `data/bench_2026/` unless it is explicitly backed up externally or tracked with Git LFS. For `cad/magnet-cal-jig/`, always commit `magnet_cal_jig.scad` and `README.md`; either track `*.stl` with Git LFS (or directly) or ignore generated `*.stl` files if everyone regenerates them via `openscad`.
8. **Update path & CI references**:
   - **`.github/workflows/deploy-pages.yml`**: set `working-directory: pwa` for `npm ci` / `npm test` / `fetch-github-releases.mjs` / `npm run build`, update `cache-dependency-path: pwa/package-lock.json` and artifact `path: pwa/dist`, and trigger on `push` + `release: [published]` (eliminating cross-repo dispatch).
   - **`firmware/emotion/Makefile`**: `DEPLOY_SCRIPT = ../../python/deploy/deploy.py` stays **unchanged**; update or remove obsolete `flash-all` (line 150).
   - **`firmware/docker-build.sh` & firmware docs**: update `WORKDIR_IN_CONTAINER` (line 84) and usage text (line 20) in `docker-build.sh` from `firmware/bootloader_v2` → `firmware/bootloader` (`Dockerfile` needs zero changes), and update path mentions in `firmware/README.md`, `firmware/AGENTS.md`, `firmware/BOOTLOADER_v1-3-1_UPDATE.md`, and the comment in `pwa/src/dfu/nordicLegacyDfu.ts`.
   - **`.agents/skills/irt-bootloader-ota/{SKILL.md,scripts/flash_bootloader_ota.py}`**: update paths from `irt/firmware/bootloader_v2/...`, `irt_cli/.venv/bin/python`, and `irt_pwa/cli` → `<repo>/firmware/bootloader/...` and `<repo>/cli/...` (preferring dynamic repo-root resolution).
   - **`cli/src/irt_cli/model/*.py` & `cli/scripts/historical/*.py`**: normalize `analyze.py`, `build_dashboard.py`, `historical_ingest.py`, `validate_historical_eddy.py`, `validate_historical_thermal.py`, and `cli/tests/test_historical_ingest.py` to resolve `<repo>/data/bench_2026` and `<repo>/data/research` (with optional `IRT_RESEARCH_DIR` override and explicit CLI path flags).
   - **`plans/research/v2-0-2-verification-ride-report.md`**: update the 3 relative raw-dataset links from `../../irt-*.{csv,jsonl}` → `../../data/bench_2026/irt-*.{csv,jsonl}` so links remain valid after relocation.
   - **`cad/magnet-cal-jig/README.md`**: update photo mentions (`magnet-calibration-{1,2,3}.jpg`, `IMG_20150414_181524.jpg`) to reference `../../docs/hardware-photos/...`, and update the `openscad` export command path from `cad/magnet_cal_jig.scad` → `cad/magnet-cal-jig/magnet_cal_jig.scad`.
   - **`pwa/vite.config.ts`** *(optional)*: scope `__APP_VERSION__` commit count to `git rev-list --count HEAD -- pwa` so the PWA patch counter doesn't jump from ~39 to ~2,200+.
   - **`pwa/src/App.tsx` & root `README.md`** *(optional polish)*: add URL hash deep-linking (`#model` → Model Explorer tab, `#settings` → Settings Reference modal) so `README.md` and `plans/master_plan.md` can link straight into the live interactive guides on `https://delormej.github.io/irt/` with zero duplicated prose.
9. **Archive legacy GitHub repos** (`delormej/irt-pwa`, `delormej/irt_cli`, `delormej/irt_client`) as read-only archives, and enable GitHub Pages on `delormej/irt` (note: PWA URL shifts from `delormej.github.io/irt-pwa/` → `delormej.github.io/irt/`; `vite.config.ts` already uses `base: './'`).

### Optional Post-Consolidation Follow-Up — Single-Source JSON Reference Docs
Once `firmware/`, `pwa/`, `cli/`, and `python/` share a single mono-repo, eliminate doc/UI drift by storing structured reference metadata in shared JSON under `docs/reference/`:
- **`docs/reference/settings.json`**: Canonical schema for trainer settings (`name`, `field_name`, `fec_page`, `default`, `unit`, `range`, `description`, `when_to_adjust`).
  - Imported natively by `pwa/src/components/SettingsReferenceCard.tsx` via Vite (full TypeScript inference, zero extra deps).
  - Rendered into a readable GitHub table (`docs/settings-reference.md`) via a lightweight generator script (`scripts/gen-docs.mjs`) so GitHub readers get clean Markdown while `settings.json` remains the single source of truth.
  - Optionally cross-checked by `cli` / `model_v2` tests to catch default/range drift against firmware.
- **`docs/reference/model_params.json`** *(and optional `model_steps.json`)*: Shared numeric model constants (`K_drag`, `F_rr`, `M_eff`, `v_pk0`, `MAG_LUT_A10`, thermal ODE constants — synced with `irt_cli.model` / `docs/model-v2/fitted_params.json`) and optional structured 4-step explainer cards (`{ step, title, formula, explanation }`) consumed by `pwa/src/model/magnetServoModel.ts` and `ServoModelExplorerView.tsx`. *(Keep any longer narrative/LaTeX prose in plain Markdown rather than JSON strings.)*

## Step 7.6 — Build & Regression Verification
- **Firmware (dead-code, math & post-consolidation):** Run `./firmware/docker-build.sh test`, `./firmware/docker-build.sh`, `./firmware/docker-build.sh debug`, and `./firmware/docker-build.sh size`; confirm 100% passing CuTest suites (`test.exe`, `test_power_speed.exe`), zero `__aeabi_d*` symbols in the `.Map` file, and valid `IRT_V2_REV_A1_C_*.zip` output from `python/deploy/deploy.py`.
- **Bootloader & OTA skill:** Run `./firmware/docker-build.sh bootloader` and `./cli/.venv/bin/python .agents/skills/irt-bootloader-ota/scripts/flash_bootloader_ota.py --dry-run`.
- **PWA:** Run `cd pwa && npm ci && npm test && npm run build`.
- **CLI & integrated `model_v2`:**
  - Base install: `cd cli && uv sync && uv run pytest tests/test_protocol.py` (confirm `irt --help` works cleanly with zero `numpy`/`scipy` requirement).
  - Analysis extra: `cd cli && uv sync --extra analysis && uv run pytest` (covers `test_protocol.py` + `test_historical_ingest.py`), plus `uv run irt analyze --help`, `uv run irt coastdown --help`, `uv run irt dashboard --help`, and a smoke run of `uv run irt analyze` against `data/bench_2026/`.
  - Wheel check: confirm `cli/scripts/historical/` is excluded from the built wheel (`uv build`).
- **CAD (`cad/magnet-cal-jig/`):** Verify `magnet_cal_jig.scad`, `README.md`, and the 3 exported `*.stl` files exist in `cad/magnet-cal-jig/` (and re-run `openscad -o cad/magnet-cal-jig/magnet_cal_jig_both.stl -D 'part="both"' cad/magnet-cal-jig/magnet_cal_jig.scad` if regenerating), plus confirm all 10 hardware photos (incl. `magnet-calibration-{1,2,3}.jpg`) exist in `docs/hardware-photos/`.
- **Research data integrity:** Confirm zero loose `*.jsonl` / `*.csv` ride files remain at the repo root, all expected files (7+ known logs plus any newly captured rides) exist intact in `data/bench_2026/` with `README.md` inventory, and relative links in `plans/research/v2-0-2-verification-ride-report.md` resolve.
