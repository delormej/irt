# Local Datasets & Media (`data/`)

Raw ride/calibration logs, the 2014 historical bench corpus, and full-resolution hardware photos are stored locally in this directory and gitignored to keep repository history compact (back up externally when archiving).

## Layout

| Subdirectory | Contents | Notes |
| :--- | :--- | :--- |
| `data/bench_2026/` | 10 ride & calibration logs (`.csv`, `.jsonl`, ~20.3 MB) | Used by `irt analyze`, `irt coastdown`, `irt dashboard`, and `cli/scripts/`. |
| `data/research/` | 2014 Excel/CSV dyno & roller corpus (~34 MB) | Used by `cli/scripts/historical/` and `cli/tests/test_historical_ingest.py` (tests skip cleanly when absent; override path via `IRT_RESEARCH_DIR`). |
| `data/photos/` | 10 full-resolution hardware & calibration-jig `.jpg` photos (~20.6 MB) | Referenced by `docs/mag-calibration-cad/README.md` and `plans/research/magnet-servo-model-explorer.md`. |

## 2026 Bench & On-Bike Dataset Inventory (`data/bench_2026/`)

| File | Size | Date | Firmware | Protocol / Role |
| :--- | ---: | :--- | :--- | :--- |
| `irt-cal-coastdown-2026-12-14_07-22-26.csv` | 41 KB | 2026-12-14 | `v1.15.x` | Phase 2 coastdown calibration (3× Mag-OFF `2000`, 2× Mag-ON `1100`); fits `M_eff` and base drag/RR. |
| `irt-ant-log-2026-12-15_06-51-24.jsonl` | 2.9 MB | 2026-12-15 | `v1.15.x` | Phase 2 cold-to-hot virtual drum thermal soak (`servo=1150`); fits `C_drum`, `h0`, `h1`. |
| `irt-ant-log-2026-12-15_07-17-19.jsonl` | 1.9 MB | 2026-12-15 | `v1.15.x` | Phase 2 multi-servo speed sweep (`servo=2000..900`); fits 33-point `MAG_LUT_A10` and `v_pk0`. |
| `irt-ant-log-2026-12-15_07-34-17.jsonl` | 942 KB | 2026-12-15 | `v1.15.x` | Phase 2 steady Mag-OFF baseline (`servo=2000`); fits `K_drag` and `F_rr`. |
| `irt-cal-verification_ride-2026-12-17_17-38-42.csv` | 1.1 MB | 2026-12-17 | `v2.0.1` | Phase 5 Run 1: 40-min PM-paired verification ride (`plans/research/v2-0-2-verification-ride-report.md`). |
| `irt-cal-v2_0_2_quick_verify-2026-12-18_10-13-08.csv` | 394 KB | 2026-12-18 | `v2.0.2` | Phase 5 Run 2: 15-min standalone verification ride (`+1.41%` bias, `5.03 W` 5 s RMSE). |
| `irt-ant-log-2026-12-18_09-57-51.jsonl` | 1.9 MB | 2026-12-18 | `v2.0.2` | Phase 5 Run 2 raw ANT+ packet capture (6,801 packets, 16 markers; `irt coastdown` compatible). |
| `irt-ant-log-2026-12-22_08-26-07.jsonl` | 9.7 MB | 2026-12-22 | `v2.4.0` | Phase 13B pre-sweep small-magnet (17×10 mm) 84-min ERG ride + 3× Mag-OFF / 3× Mag-ON spin-downs (`plans/research/phase-13b-small-mag-ride-analysis.md`). |
| `irt-ble-log-2026-12-22_19-13-44.jsonl` | 1.3 MB | 2026-12-22 | `v2.6.0` | Phase 13B small-magnet (17×10 mm) BLE GATT sweep log (26.35 min, 5,603 frames: pre-sweep `v2.6.0` spin-downs + Run 1 & Run 2 `900..1600`, `10–30 mph`; `plans/research/phase-13b-small-mag-sweep-analysis.md`). |
| `irt-cal-small_mag_sweep-2026-12-22_19-40-00.csv` | 359 KB | 2026-12-22 | `v2.6.0` | Phase 13B small-magnet Calibration Lab 4 Hz CSV paired with `irt-ble-log-2026-12-22_19-13-44.jsonl` (Run 2, 14.13 min, 3,393 rows). |

## Hardware Photos (`data/photos/`)

- **Servo / Magnet Position Views (2026):** `800-side.jpg`, `1100-side.jpg`, `1100-top.jpg`, `2000-front.jpg`, `2000-side.jpg`
- **Historical Assembly Views (2015):** `IMG_20150414_181524.jpg`, `IMG_20150601_150426.jpg`
- **Magnet Calibration Jig Geometry (2026):** `magnet-calibration-1.jpg`, `magnet-calibration-2.jpg`, `magnet-calibration-3.jpg`
