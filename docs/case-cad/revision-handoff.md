# Case CAD v3 Revision Handoff (Compact State)

Updated: `2026-12-21 16:04`
Active source: [`irt-case-v2-behind-plate.scad`](irt-case-v2-behind-plate.scad) · Exports: `stl/v2/`
Supporting refs: [`specs.md`](specs.md) · [`case-bolts.md`](case-bolts.md) · [`ir-logo-icon.svg`](ir-logo-icon.svg)
Preserve untouched: `irt-case.scad`, `stl/*.stl`, `irt-case-v2-vertical-stack.scad`.
Tools: `openscad` (`2021.01`), `magick`, `python3` + `numpy` (no `PIL`/`cv2`).

> **State — SCAD Ready, `stl/v2/` Pending Re-Export:**
> - **All 9 fit-test photos are present** in `docs/case-cad/` and analyzed (verified facts below).
> - **[`irt-case-v2-behind-plate.scad`](irt-case-v2-behind-plate.scad)** is in a good spot with the **approved** floor-backed `rear_pod` (`bat_floor_t = 1.6 mm`), solid curved `battery_door` (dual concealed `±Y` snap-arms + twin hold-down tabs; `battery_tray` kept as an alias), synced upper wing rim (`Y = 71.5..83.2`), and the smoothed C¹ tangent concave flywheel arc (`servo_arc_r = 65.5 mm`).
> - **`stl/v2/` (`Dec 21 08:39–12:17`)** predates both the approved battery-door/wing revision and the concave-arc fix, and should be re-exported before printing.

---

## 1. Verified Ground-Truth Facts (Do Not Re-Derive or Regress)

### Backing Plate (`91.5 × 66.0 / 80.0 × 3.0 mm`)
Verified via 4-corner homography on [`servo-parked-calibration-jig.jpg`](servo-parked-calibration-jig.jpg) (**`0.03%` aspect match**, `1.3860` vs `1.3864`) and cross-checked on [`plate-both-sides.jpg`](plate-both-sides.jpg):
- **True CNC ramp:** **`[54.5, 66.0] → [72.6, 80.0]` (`37.7°`)** with `R ≈ 3.0 mm` rounded outer corners — **NOT** `[56.5, 66.0] → [70.5, 80.0]` (`45°`, which was `2.0–2.1 mm` off and caused both the `rear_pod` pocket miss and the `front_shell` ramp gap!).
- **Case holes (`56.5 × 56.5 mm` square):** `Case_BL [5.2, 4.7]`, `Case_TL [5.7, 61.4]`, `Case_BR [61.8, 4.7]`, `Case_TR [61.8, 61.4]`.
- **Frame bolt holes (`26.5 mm` spacers — reduced `1.0 mm` from `27.5`!):**
  - `Frame_Mid`: **`[43.6, 38.6]`** (`OD 13 mm` → `X = 37.1..50.1, Y = 32.1..45.1`).
  - `Frame_Top`: **`[71.6, 59.7]`** (`OD 13 mm` → `X = 65.1..78.1, Y = 53.2..66.2`) — **was `61.3`, physically `1.6 mm` lower than `Case_TR`!** (Confirmed on both `servo-parked-calibration-jig.jpg` and `plate-both-sides.jpg`.)
- **Servo U-notch:** `X = 70.2..91.5`, `Y = 7.2..47.4`. Pivot `[82.4, 40.3]`, arm `35.4 mm`, hub `27.7 mm`, disc `39.6 mm`, `700 = +9.9°`, `1150 = -21.8°`, parked `2000 = -103.8°`.
- **OPB741WZ mounting screws (backside protrusion hazard!):** `~[85.1, 67.1]` and `~[87.3, 62.8]` (`X >= 85.1`, well right of `Frame_Top` OD `X = 78.1`).

### Physical PCB (`MF-BIKE-V2 Option 1B Rev B 1215`, silkscreen `BIKE v2 REV-A1`, `59.944 × 41.910 mm`)
**Critical discovery:** The May 2014 Gerbers (`MF-BIKE-v2-A_05-16A-14`) match `H1`, `H4`, `LED1`, `LED2`, `J1/J2/J4/J5`, and the board outline, **but do NOT match `H2`, `H3`, `H5`, or `SW1` actuator center on the physical Rev B `1215` board!**
- Verified identically via 4-corner homography on BOTH [`board-1.jpg`](board-1.jpg) (back) AND [`board-3.jpg`](board-3.jpg) (component side), explaining [`2-pcb-screw-holes-led-alignment.jpg`](2-pcb-screw-holes-led-alignment.jpg) (2 diagonal holes `H1`+`H4` aligned, LEDs centered) vs [`3-pcb-screw-holes-led-alignment.jpg`](3-pcb-screw-holes-led-alignment.jpg) (`H2`+`H3`+`H5` aligned, entire PCB shifted `-2.0 mm` left moving LEDs off-center):
  - `H1`: `(57.404, 2.540)` *(matches 2014 Gerber)*
  - `H2`: **`(19.160, 2.720)`** *(`-1.90 mm` X vs Gerber `21.057`)*
  - `H3`: **`(4.350, 19.230)`** *(`-2.10 mm` X vs Gerber `6.452`)*
  - `H4`: `(2.540, 39.370)` *(matches 2014 Gerber)*
  - `H5`: **`(55.400, 38.900)`** *(`-2.00 mm` X, `-0.47 mm` Y vs Gerber `57.404, 39.370`)*
- **`SW1` (Panasonic `EVQ-PLHA15`, `1.5 mm` H, `4.9 × 4.9 mm` body):** IPC-D-356A only lists its **top solder pads** (`Y = 39.665`). Actual round silver plunger center is **`(51.054, 37.350)`** (`2.3 mm` lower, confirmed on `board-1.jpg`).
  - `dist(SW1, H5) = 4.614 mm` — **requires trimmed `H5` boss (`h5_flat_r = 2.05`, `1.00 mm` wall to `Ø 2.10` pilot) + D-flat on `Ø 6.0 mm` button flange (`btn_flat_r = 2.35`)** (`1.16 mm` wall between `Ø 4.8` button bore and `Ø 2.10` pilot bore, `0.21 mm` flange clearance).
- **LED1/LED2:** `LED1 (32.258, 38.729)`, `LED2 (37.465, 38.729)` (front view, `5.21 mm` pitch, side-emitting clear domes pointing `+Y` out top edge). Verified **all 5 updated `H1..H5`, `SW1`, and 4 case posts clear the `44 mm` `iR` logo ink**.
- **Light pipe optical loss root cause:** In `2-pcb-screw-holes-led-alignment.jpg`, both LEDs glow brightly right at the tower base — failure was printing `light_pipe_part()` **vertically** (`~148` horizontal layer lines perpendicular to the beam scattering light). Fixed by rotating `light_pipe_part()` **flat/horizontal** (`Z_bed` parallel to beam, `0.0 mm²` flat ceilings) and lowering `z_led_center` to `21.9 mm` (`z_pcb_comp - 1.1`). **Best upgrade:** two cut **`Ø 3.0 mm` clear cast acrylic (PMMA) rods** (`~18 mm`) or Bivar/VCC `3 mm` rigid light pipes in the existing `Ø 3.2 mm` holes.

### Flywheel Arc, Servo Wall & Sensor Opening (`front_shell`)
- **Flywheel drum:** `flywheel_dia = 127.0`, `fw_cy = 55.0`, `fw_cx = 160.1` (`concave_r = 66.5` from [`reference-plate.jpg`](reference-plate.jpg); closest drum surface `X = 96.60 mm` at `Y = 55.0`).
- **Why servo kissed the concave wall:** At `Y = 55.0`, `X_outer = 93.60` minus `wall = 2.6` put `X_inner = 91.00` (`0.5 mm` *left* of `plate_len = 91.5` and `0.0 mm` off servo `91.0`).
- **Fixed in `case_outer_2d()` / `front_shell`:** Replaced `y_arc_join` with `servo_arc_r = fw_cx - servo_wall_xo` (`65.5 mm`, uniform `2.0 mm` concentric radial gap to the drum) clipped strictly to `y >= fw_cy` (`55.0 mm`), joining the straight vertical outer wall at `servo_wall_xo = 94.6 mm` with exact C¹ tangency at `(94.6, 55.0)`. Running the base polygon straight up to `case_y1_wing` before the corner/fillet offsets (unioning the upper wing block above `fw_cy` afterward) eliminated the protruding `(94.6, 68.19)` bump and the unclipped arc scoop below `Y = 66.49`. The rounded top-right wing tip sits ~`1.06 mm` further out (`X ≈ 98.95` peak). Inside `front_shell`, the `servo_wall_t = 2.0` thinning cutout ends at `fw_cy = 55.0` (`X_inner = 92.6`, `+1.1 mm` clear of plate, `+1.6 mm` clear of servo) and steps `0.6 mm` to `wall = 2.6` above `Y = 55.0` (`X_inner = 92.0`, `+0.5 mm` clear of plate).
- **`OPB741WZ` opening:** Shrunk to **`13.0 mm` wide (`Y = 64.0..77.0`) × `6.0 mm` deep (`Z = 0..6.0`)**; removed `Z = 0..5.0` servo side cutout to encase servo cleanly.
- **Divider wall (`servo_div_x = 68.2`):** Wire-pass window removed (solid `1.8 mm` wall; wires route above through `Y = 71.2..80.6`).
- **PCB screws:** `#2-56 × 3/16"` SHCS (`pcb_pilot_d = 2.10` modeled → `~1.91 mm` actual). Front wall `3.8 mm` + `2.6 mm` raised standoffs = `case_z_end = 31.0 mm`.
- **Case bolts & Li-ion safety hazard:** `Case_BL [5.2, 4.7]` and `Case_TL [5.7, 61.4]` sit **directly over the first 18650 cell** of the Tenergy `31004` (`72 × 38 × 19.5 mm`, `X = -4.8..33.2, Y = -2.0..70.0`).
  - Original **`#10 × 1-1/2"` (`38.1 mm`)** bolts protrude **`~4.1 mm`** past `3 mm` plate (`Z = -7.1..-3.0`), leaving **`19.5 + 4.1 = 23.6 mm`** needed inside the `26.5 mm` gap (`2.9 mm` left for floor + shield + clearance).
  - Shorter **`M5 × 35 mm`** bolts (if metric confirmed) protrude **`~1.0 mm`** (`Z = -4.0..-3.0`), freeing **`3.1 mm`**.
- **Lip-tab bug found & fixed:** Old `#2` collided with `bat_div_x = 33.5` and `#4` slammed into solid `rear_pod` rim (`Y = 66..72.5`). Moved `#2` to `X = 23..32`, `#4` to `X = 35..45` with an explicit upward-facing receiver slot in `rear_pod` (`0.0 mm²` overhangs).
- **Tight `Y` margin around battery:** Current main height is `77.0 mm` (`Y = -4.5..72.5`, `2.0 mm` walls → `73.0 mm` inner, only **`0.5 mm` per end** around `72.0 mm` datasheet pack length; hand-measured `~70 mm`).

---

## 2. Approved Design & Next Steps

- **Battery bay, door & wing (approved):** Floor-backed `rear_pod` (`bat_floor_t = 1.6 mm`, `spacer_len = 26.5 mm`, giving `5.4 mm` headroom between a `19.5 mm` pack and plate) with a solid curved `battery_door` using dual concealed `±Y` snap-arms (into inner side-wall detent pockets, zero outer slots) and twin hold-down finger tabs (`Y = 14..22` & `Y = 42..50`, between `Case_BL`/`Case_TL`), plus a synced upper wing rim (`Y = 71.5..83.2`) clear of the `OPB741WZ` backside screws. `battery_tray` remains an alias for `battery_door`.
- **Re-export `stl/v2/`:** Export updated STLs from [`irt-case-v2-behind-plate.scad`](irt-case-v2-behind-plate.scad) so `stl/v2/` includes the approved battery-door/wing revision and the smooth C¹ concave-arc fix.
- **Verify `template.stl` first:** `irt-case-v2-template.stl` includes `H1..H5` (`Ø 2.4 mm`), `SW1`, `LED1`/`LED2`, `Frame_Mid`/`Frame_Top` (`[71.6, 59.7]`), `37.7°` wing ramp, straight servo wall, and smooth concave arc — print it (~4 min) to confirm all holes and contours physically before printing `front_shell`.

---

## 3. Current Files Snapshot (`Dec 21 16:04`)

- **`stl/v2/` (`Dec 21 08:39–12:17`, stale — pending re-export):**
  - `irt-case-v2-front_shell.stl` (`2.0M`, `Dec 21 12:17`, `Simple: yes, Volumes: 2`)
  - `irt-case-v2-rear_pod.stl` (`386K`, `Dec 21 12:17`, `Simple: yes, Volumes: 2`, `0.0 mm²` overhangs, `Z = 29.5 mm`, trimmed at `X = 80.5`)
  - `irt-case-v2-battery_door.stl` (`70K`, `Dec 21 12:17`, `Simple: yes, Volumes: 2`, previous hinge-and-deadbolt door)
  - `irt-case-v2-button.stl` (`98K`, `Dec 21 08:39`, `Simple: yes, Volumes: 2`, `0.0 mm²` overhangs, D-flat flange)
  - `irt-case-v2-light_pipe.stl` (`300K`, `Dec 21 08:39`, `Simple: yes, Volumes: 2`, horizontal print)
  - `irt-case-v2-template.stl` (`745K`, `Dec 21 08:39`, `0.0 mm²` overhangs, includes `H1..H5`)
- **`irt-case-v2-behind-plate.scad` (latest, ready to export):** Includes all verified `plate_2d`, `pcb_mount_holes`, `sw1_xy`, `servo_wall_xo`, `sensor_open_*`, `lip_defs`, `spacer_len = 26.5`, `frame_top_hole = [71.6, 59.7]`, horizontal `light_pipe_part()`, approved floor-backed `rear_pod` + concealed-snap `battery_door` + synced upper wing rim, and the C¹ tangent `servo_arc_r = 65.5 mm` concave arc fix. Scratch export checks after the arc fix passed cleanly (`front_shell`: `Simple: yes, Volumes: 2, Facets: 2847`; `rear_pod`: `Simple: yes, Volumes: 2`; `template`: exit `0`).
