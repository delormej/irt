# Historical Corpus Ingestion Summary

**Research directory:** `/home/delormej/dev/inside-ride/research`

## Corpus Totals

| Metric | Count |
|---|---:|
| Total e-Motion sessions ingested | **99** (83 CSV + 16 Excel) |
| GOLD sessions (speed + PM + multi-servo mag-on) | **50** |
| SILVER sessions (baseline / single-servo / coastdown) | **49** |
| Thermal-drift sessions (ΔT ≥ 2 °C) | **19** |
| Extracted steady-state windows | **42299** |
| Extracted coastdown segments | **137** |
| Direct drum/tire thermal points | **21** |
| Bench physics points (total) | **123** (Outrunner=11, Balance=9, Visual Big=62, Visual Small=41) |
| Kurt rig sessions (segregated) | 1 |
| Exact SHA-256 duplicates skipped | 6 |
| Truncated CSVs superseded by `.xlsx` | 3 |
| Rejected files | 14 |

## Direct Drum & Tire Thermal Recording

- Date: `2014-10-22` | Weight: `78.88 kg` | Ambient: `18.33 °C` | Points: `21` over `51 min`
- Drum: `21.22 → 25.67 °C` | Tire: `19.83 → 30.61 °C`

## Bench Physics & Geometry Constants (`Crr Calcs (v4.2).xlsx`)

- $J_m$ (measured): `0.015400` N·m·s² | $J_{m,\text{app}}$: `0.018547` N·m·s² | $M_{\text{eff}}$: `79.124` kg
- Drum circumference: `26.0` cm (radius `4.1380` cm) | Flywheel circumference: `40.0` cm | Wheel circumference: `210.7` cm

## Thermal-Drift Sessions (ΔT ≥ 2 °C)

| Session | Format | Tier | Servos | Temp °C (ΔT) | Windows | Coastdowns |
|---|---|---|---:|---|---:|---:|
| `180lb_large_mag_auto_tests.csv` | `IRT_V2_12COL` | GOLD | 40 | 23→34 (Δ11) | 189 | 1 |
| `log-20140812-140311-8.csv` | `IRT_V2_12COL` | GOLD | 65 | 26→36 (Δ10) | 1216 | 1 |
| `2014-07-03 Testing New Model - off by 30 watts.xlsx[log-20140703-210823-5]` | `XLSX_RIDE_LOG` | GOLD | 107 | 21→28 (Δ7) | 212 | 0 |
| `180lb_large_mag_range_adjust_speed.csv` | `IRT_V2_12COL` | GOLD | 19 | 31→37 (Δ6) | 1031 | 9 |
| `2014-07-01 Modeling Power Curve.xlsx[log-20140701-144957-2]` | `XLSX_RIDE_LOG` | GOLD | 7 | 25→31 (Δ6) | 995 | 5 |
| `log-20140722-140531-7.csv` | `IRT_V2_12COL` | GOLD | 96 | 27→33 (Δ6) | 479 | 1 |
| `irt_1.2.3_20141121-190605-8.csv` | `IRT_V2_12COL` | SILVER | 1 | 20→26 (Δ6) | 148 | 0 |
| `log-20140617-171213-4.csv` | `IRT_V1_10COL` | GOLD | 39 | 26→32 (Δ6) | 3 | 0 |
| `20140709-speed+steps1-6_servo.csv` | `IRT_V2_12COL` | GOLD | 8 | 23→28 (Δ5) | 1451 | 2 |
| `2014-07-09-Power Data.xlsx[raw]` | `XLSX_RIDE_LOG` | GOLD | 8 | 23→28 (Δ5) | 1451 | 2 |
| `log-20140707-205531-2.xlsx[log-20140707-205531-2]` | `XLSX_RIDE_LOG` | GOLD | 4 | 22→26 (Δ4) | 1073 | 3 |
| `180lb_small_mag_range_adjust_speed.csv` | `IRT_V2_12COL` | GOLD | 25 | 28→32 (Δ4) | 47 | 4 |
| `220lb_big_mag_speed_mag_off.csv` | `IRT_V2_12COL` | SILVER | 1 | 34→37 (Δ3) | 160 | 0 |
| `log-20140617-160715-9.csv` | `IRT_V1_10COL` | GOLD | 20 | 29→32 (Δ3) | 59 | 0 |
| `180lb_small_mag_zeroing_mag_range.csv` | `IRT_V2_12COL` | GOLD | 43 | 25→28 (Δ3) | 25 | 15 |
| `20140624-speed-mag-test.csv` | `IRT_V2_12COL_WITH_TITLE` | GOLD | 7 | 28→30 (Δ2) | 983 | 4 |
| `log-20140707-194705-6.xlsx[log-20140707-194705-6]` | `XLSX_RIDE_LOG` | GOLD | 2 | 24→26 (Δ2) | 267 | 0 |
| `2014-04-24-log.xlsx[log]` | `XLSX_RIDE_LOG` | GOLD | 113 | 22→24 (Δ2) | 199 | 2 |
| `log-20140617-154211-3.csv` | `IRT_V1_10COL` | GOLD | 25 | 27→29 (Δ2) | 39 | 1 |

## Top Sessions by Extracted Steady-State Windows

| Session | Format | Tier | Rider | Magnet | Servos | Windows | Coastdowns |
|---|---|---|---|---|---:|---:|---:|
| `activity_637810823.csv` | `IRT_V2_12COL` | SILVER | Tariq | unknown | 1 | 1722 | 0 |
| `activity_612633780.csv` | `IRT_V2_12COL` | SILVER | Tariq | unknown | 1 | 1664 | 4 |
| `irt_1.2.3_20141113-163058-8.csv` | `IRT_V2_12COL` | GOLD | Jason | unknown | 13 | 1504 | 3 |
| `paulmalan-2014-10-24-qs-10-23-14-1189957.csv` | `IRT_V2_12COL` | SILVER | Paul Malan | unknown | 1 | 1495 | 0 |
| `20140709-speed+steps1-6_servo.csv` | `IRT_V2_12COL` | GOLD | unknown | unknown | 8 | 1451 | 2 |
| `2014-07-09-Power Data.xlsx[raw]` | `XLSX_RIDE_LOG` | GOLD | unknown | unknown | 8 | 1451 | 2 |
| `irt_1.2.3_20141118-161457-7.csv` | `IRT_V2_12COL` | GOLD | Jason | unknown | 43 | 1436 | 3 |
| `irt_1.0.0_20141022-194415-2.csv` | `IRT_V2_12COL` | GOLD | Jason | unknown | 7 | 1376 | 3 |
| `20140106-ridelog.xlsx[20140106-ridelog]` | `XLSX_RIDE_LOG` | GOLD | unknown | unknown | 10 | 1281 | 1 |
| `activity_594722583.csv` | `IRT_V2_12COL` | SILVER | Tariq | unknown | 1 | 1234 | 0 |
| `log-20140812-140311-8.csv` | `IRT_V2_12COL` | GOLD | Payton | unknown | 65 | 1216 | 1 |
| `paulmalan-2014-11-12-tr-erg--1236021.csv` | `IRT_V2_12COL` | SILVER | Paul Malan | unknown | 1 | 1191 | 0 |
| `20140107-ridelog.xlsx[log]` | `XLSX_RIDE_LOG` | SILVER | unknown | unknown | 1 | 1179 | 3 |
| `activity_636570317.csv` | `IRT_V2_12COL` | SILVER | Tariq | unknown | 1 | 1159 | 1 |
| `20141008_will_wong_fixed.csv` | `IRT_TRUNCATED_8COL` | SILVER | Will | unknown | 1 | 1147 | 0 |
| `log-20140707-205531-2.xlsx[log-20140707-205531-2]` | `XLSX_RIDE_LOG` | GOLD | unknown | unknown | 4 | 1073 | 3 |
| `20140108-new-servo-123pos-ridelog.xlsx[20140108_log]` | `XLSX_RIDE_LOG` | GOLD | unknown | big | 4 | 1073 | 1 |
| `180lb_large_mag_range_adjust_speed.csv` | `IRT_V2_12COL` | GOLD | TR Testing | big | 19 | 1031 | 9 |
| `2014-07-01 Modeling Power Curve.xlsx[log-20140701-144957-2]` | `XLSX_RIDE_LOG` | GOLD | unknown | unknown | 7 | 995 | 5 |
| `20140624-speed-mag-test.csv` | `IRT_V2_12COL_WITH_TITLE` | GOLD | unknown | unknown | 7 | 983 | 4 |
| `irt_1.2.3_20141107-160628-9.csv` | `IRT_V2_12COL` | GOLD | Jason | unknown | 121 | 906 | 5 |
| `irt_1.2.2_20141112-162137-.csv` | `IRT_V2_12COL` | GOLD | Eric Saltzman/Jason (Son) | unknown | 6 | 880 | 1 |
| `irt_1.2.3_20141119-155821-4.csv` | `IRT_V2_12COL` | GOLD | Eric Saltzman/Jason (Son) | unknown | 3 | 875 | 5 |
| `irt_1.2.3_20141119_fixed.csv` | `IRT_V2_12COL` | GOLD | Eric Saltzman/Jason (Son) | unknown | 3 | 875 | 5 |
| `irt_1.2.1_20141102-110343-6.csv` | `IRT_V2_12COL` | GOLD | Jason | unknown | 483 | 761 | 0 |
