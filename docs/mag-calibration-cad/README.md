# e-Motion Magnet Calibration Jig v2 (Power HD 1201MG)

Tabletop, zero-support, hands-free 3D-printable calibration stand replacing the wooden block in `../../data/photos/IMG_20150414_181524.jpg` and fixing the stability, parallax, legibility, and wall-obstruction issues seen in v1 (`jig-v1.jpg`, `small-magnet-*.jpg`). Designed in OpenSCAD (`2021.01+`).

## Files

| File | Purpose |
| :--- | :--- |
| `magnet_cal_jig.scad` | Fully parametric OpenSCAD source for the full stand (Customizer-ready). |
| `magnet_cal_jig_main.stl` | Single zero-support printable stand (flat base at `z = 0`). |
| `magnet_cal_reference_sheet.scad` | Fast `2.0 mm` flat test sheet + servo U-fork to verify angles and fit before printing the full stand. |
| `magnet_cal_reference_sheet.stl` | Printable reference sheet (flat at `z = 0`; optional color swap right above `z = 2.0 mm`). |

## What Changed in v2

- **Rock-solid full-body tabletop cradle:** Replaces the cantilevered v1 C-clip and slide-in cleat with a flat-bottomed stand that sits level on the workbench. All four lower servo body faces drop snugly into a vertical pocket (with a **full-height, open-top, open-bottom `13 mm` wire U-channel on the `+Y` / `800` side** matching the photos so the servo wire & strain-relief boot drop straight down with zero threading, plus `4.0 mm` bottom clearance under the servo body and M3 screw-tip notches on the closed `-Y` wall), the backing plate rests flat on a rear support shelf, and a full-height vertical wall backs flush against the exposed upper `-X` servo wall.
- **Zero-parallax deck snug under the magnet arm:** Raises the flat calibration surface to `0.6 mm` below the underside of the magnet arm (`z = 12.9 mm` top of features vs `arm_bottom_z = 13.5 mm`).
- **No circular wall or gussets:** Removes the outer bezel rim and gusset ribs that cast shadows, blocked labels, and gave no useful alignment mark against the smooth rounded arm tip. Sighting uses the arm's **straight leading edge**, just like the original wood block.
- **Bold, uncluttered scale & large unobstructed labels:** Replaces cramped `25 µs` grooves with wide `1.7 mm` full-length lines for `800 / 1000 / 1150 / 1300 µs`, medium `100 µs` outer lines, and crisp short `50 µs` outer ticks (switchable to `tick_step_us = 100`). Large `6.2 mm` bold numbers sit straight along each leading-edge ray **beyond** the arm tip so the arm never covers its own label.
- **Updated servo sweep from `small-magnet-800/1150/1300.jpg`:** Linear fit across the three reference photos gives `edge_angle_800 = 0.5°` and `deg_per_us = 0.0785 °/µs` (residuals within `±0.3°`, down from v1's `0.0928 °/µs` which was `~5°` off at `1150` and `~8°` off at `1300`).

## Print Settings

- **Material:** PLA or PETG (opaque dark color recommended for base contrast; avoid translucent filament).
- **Layer height:** `0.20 mm` (`0.4 mm` nozzle).
- **Perimeters / infill:** `3` walls, `10–15%` gyroid infill (pedestal flares at `≤ 45°` to keep material use reasonable while staying rigid).
- **Supports:** **None (zero supports).** Print flat on the base (`z = 0`).
- **High-contrast tip (recommended):** Keep default `label_style = "embossed"` and add a single **filament color change** right above `z = 43.6 mm` (the last 3 layers at `0.20 mm` — e.g. black base + white/yellow/orange lines and numbers). Alternatively switch `label_style = "debossed"` and wipe paint pen or Sharpie into the grooves.

## Key Parameters (Verify w/ Calipers if Needed)

| Parameter | Default (mm / deg) | What It Controls |
| :--- | :---: | :--- |
| `servo_w` × `servo_l` | `20.5` × `40.7` | Power HD 1201MG upper body width (X) × length (Y) |
| `servo_shaft_from_near` | `10.25` | Shaft center to near (`+Y`) short body wall |
| `servo_case_top_z` / `servo_total_h` | `12.2` / `39.5` | Servo top above backing plate & total body height |
| `plate_edge_overhang` / `plate_thickness` | `2.5` / `3.2` | Servo `-X` wall to backing plate edge & plate thickness |
| `arm_pivot_r` / `arm_mag_r` / `arm_center_dist` | `11.0` / `16.5` / `28.5` | From `servo-arm.jpg` sketch (`55 mm` long, `22 mm` pivot, `33 mm` magnet) |
| `arm_bottom_z` / `arm_deck_gap` | `13.5` / `0.6` | Magnet arm bottom above plate & clearance to top of features |
| `deg_per_us` / `edge_angle_800` | `0.0785` / `0.5` | Measured sweep slope & `800 µs` leading-edge angle |
| `wire_slot_side` / `wire_slot_w` | `"800"` / `13.0` | Open U-channel side (`"800"`, `"1400"`, `"both"`) & width |
| `servo_bottom_clear` | `4.0` | Clearance beneath nominal servo bottom for wire routing |
| `tick_step_us` | `50` | `50` (adds short outer half-ticks) or `100` (ultra-clean) |
| `label_style` | `"embossed"` | `"embossed"` (1-swap 2-color) or `"debossed"` (flat wipe-fill) |

To re-export after adjusting any parameter:

```bash
openscad -o docs/mag-calibration-cad/magnet_cal_jig_main.stl -D 'part="main"' docs/mag-calibration-cad/magnet_cal_jig.scad
```

## Calibration Workflow

1. Set the stand flat on your workbench.
2. Drop the Power HD 1201MG servo and backing plate straight down into the pocket with the servo strain-relief boot and wire dropping straight down the open `+Y` (`800` side) U-channel; the backing plate rests flat on the rear shelf and the servo backs snugly against the `-X` wall.
3. Command `800`, `1000`, `1150`, or `1300` from the app and micro-adjust until the arm's **straight leading edge** lays cleanly along the matching full-length line pointing straight at its label.
4. Compute `servo_offset = commanded_pos - target_ref_pos` (cross-check `800` vs `1300` to verify `deg_per_us` on your specific servo).
