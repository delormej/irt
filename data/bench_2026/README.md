# 2026 Bench & On-Bike Calibration Datasets

Local-only ride and bench calibration datasets (`.csv` and `.jsonl` files are gitignored to keep repository history compact; back up externally when archiving).

## Dataset Inventory

| File | Size | Date | Firmware | Protocol / Role |
| :--- | ---: | :--- | :--- | :--- |
| `irt-cal-coastdown-2026-12-14_07-22-26.csv` | 41 KB | 2026-12-14 | `v1.15.x` | Phase 2 coastdown calibration (3× Mag-OFF `2000`, 2× Mag-ON `1100`); fits `M_eff` and base drag/RR (`irt analyze`, `irt dashboard`). |
| `irt-ant-log-2026-12-15_06-51-24.jsonl` | 2.9 MB | 2026-12-15 | `v1.15.x` | Phase 2 cold-to-hot virtual drum thermal soak (`servo=1150`); fits `C_drum`, `h0`, `h1` (`irt analyze`, `irt dashboard`). |
| `irt-ant-log-2026-12-15_07-17-19.jsonl` | 1.9 MB | 2026-12-15 | `v1.15.x` | Phase 2 multi-servo speed sweep (`servo=2000..900`); fits 33-point `MAG_LUT_A10` and `v_pk0` (`irt analyze`, `irt dashboard`). |
| `irt-ant-log-2026-12-15_07-34-17.jsonl` | 942 KB | 2026-12-15 | `v1.15.x` | Phase 2 steady Mag-OFF baseline (`servo=2000`); fits `K_drag` and `F_rr` (`irt analyze`, `irt dashboard`). |
| `irt-cal-verification_ride-2026-12-17_17-38-42.csv` | 1.1 MB | 2026-12-17 | `v2.0.1` | Phase 5 Run 1: 40-min PM-paired verification ride (`plans/research/v2-0-2-verification-ride-report.md`). |
| `irt-cal-v2_0_2_quick_verify-2026-12-18_10-13-08.csv` | 394 KB | 2026-12-18 | `v2.0.2` | Phase 5 Run 2: 15-min standalone verification ride (`+1.41%` bias, `5.03 W` 5 s RMSE). |
| `irt-ant-log-2026-12-18_09-57-51.jsonl` | 1.9 MB | 2026-12-18 | `v2.0.2` | Phase 5 Run 2 raw ANT+ packet capture (6,801 packets, 16 markers; `irt coastdown` compatible). |

## Running Analysis

```bash
cd cli
uv sync --extra analysis
uv run irt analyze --no-plots
uv run irt coastdown ../data/bench_2026/irt-cal-coastdown-2026-12-14_07-22-26.csv
uv run irt dashboard
```
