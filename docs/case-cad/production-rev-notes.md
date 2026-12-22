# Case CAD — Production Revision Notes

Both major structural upgrades below (**4 inner `45°`-gusseted alignment lip-tabs** and **thin `3.8 mm` front wall + 5 raised `H1..H5` standoffs creating a `2.6 mm` rear-PCB air gap**) are now **applied** in [`irt-case-v2-behind-plate.scad`](irt-case-v2-behind-plate.scad) and `stl/v2/`. Remaining items below are physical fit-test checks once printed in black PETG.

---

## 1. Applied: 4 Inner Alignment Lip-Tabs (Replaced 6 Male Tabs)

- `front_shell` now has 4 `1.2 mm` × `2.6 mm` inner alignment lip-tabs (`45°` transition gussets, zero flat step) nesting inside `rear_pod`'s solid uninterrupted `2.0 mm` walls.
- `rear_pod` has zero rim notches (`0.0 mm²` overhangs), and `battery_door` has a solid full-height top edge (tool-free removable while `front_shell` remains bolted).

---

## 2. Applied: Thin `3.8 mm` Front Wall + 5 Raised `H1..H5` Standoffs (`2.6 mm` Air Gap)

- Fixed the inverted PCB pocket to match [`inside-board-profile-cutout.jpg`](inside-board-profile-cutout.jpg), [`board-1.jpg`](board-1.jpg), and [`board-2.jpg`](board-2.jpg): the 5 `Ø 5.6 mm` mounting bosses (`H1..H5`, `pcb_pilot_d = 2.10 mm` modeled for FDM shrinkage, with `H2`/`H3` slim peninsula ribs anchored to outer walls) rise `pcb_standoff_h = 2.6 mm` above the recessed `3.8 mm` front wall (`6.4 mm` total at bosses — verified **none** of the 5 bosses overlap the `44 mm` `iR` logo ink).
- Creates a `2.6 mm` air gap behind the PCB for the ~13 `J1`/`J2`/`J4`/`J5` solder pins, rev sticker, `SW1` (`1.5 mm`), and the `Ø 6.4 mm` button flange (`0.7 mm`, clearing `H5` by `0.36 mm` and leaving `0.35 mm` free travel with no counterbore needed).
- `case_z_end = 31.0 mm` (down from `32.4 mm`), `front_wall_pcb = 3.8 mm` (`2.2 mm` solid backing behind the `1.6 mm` etched `iR` logo), LED guide tower anchored straight down to `z_front_inner` (`Z = 27.2`).
- `irt-case-v2-button.stl` updated to match (`stem_h = 6.35 mm`, `btn_flange_d = 6.4 mm`).

---

## 3. Check / Record Prototype Fit-Test Items Before Final Production Run

Things to verify on the first full print and dial in if needed:
- **Battery bay Z play & rattle:** Open-top bay is `25.5 mm` deep (`Z = -28.5..-3.0`) for the `~19.5 mm` Tenergy `31004`. Confirm whether a `3–5 mm` closed-cell foam pad against the back of the metal plate feels right, or add shallow printed anti-rattle ribs on `rear_pod`'s floor.
- **PCB mounting screw OD (`pcb_mount_mode`):** Confirm actual screw OD with calipers (`M2.5` SHCS uses a `2.0 mm` hex key → `pcb_pilot_d = 2.15`; `#2-56` → `1.85`; `M2` → `1.75`) or switch to `pcb_mount_mode = "insert"` (`Ø 3.2 mm` short heat-set brass inserts) for repeated teardowns.
- **Rounded corner seam on `battery_door`:** Check the `door_tol = 0.25 mm` slip-fit gap along the `R = 7.0 mm` bottom-left curve and `6.5 mm` top-left chamfer once printed in PETG (tighten to `0.15–0.20 mm` if loose, or open to `0.30 mm` if snug), plus verify the bottom snap-detent feel and fingernail pull notch depth.
- **Wire pass-through room:** Verify the `22 AWG` battery extension lead folds smoothly through the `wire_ch_y0..y1` (`21..33 mm`) plug notch between `battery_door`'s `2.0 mm` outer wall and the left edge of the metal plate (`X = -5.0..0.0`).
- **Optical sensor & servo clearance:** Double-check `OPB741WZ` reflective alignment (`3.81 mm` optimal gap) and full servo sweep (`700` → `2000`) with the `rear_pod` diagonal (`X = 45.5` → `Y = 67.5`) mounted on the actual roller frame.
- **Countersink angle:** Confirm whether the 4 tapered case bolts are `82°` imperial (`plate_csink_ang = 82`, current default) or `90°` metric (`M4` → set `90`).
- **Minor `front_shell` print-time polish (optional):** Add `45°` teardrop tops to the `8.2 mm` barrel jack hole and `3.2 mm` LED holes if any slight bridging droop shows up; currently both bridge cleanly in PETG.

---

## 4. Keep Unchanged (Already Verified)

- Exact `reference-plate.jpg` concave flywheel arc: `concave_r = 66.5 mm`, `outer_waist_x = 93.6 mm`, `fw_cy = 55.0 mm`, `fw_cx = 160.1 mm`.
- Unified `rear_pod_body_2d()` vertical silhouette (`Z = -30.5..0.0`, trimmed flush at `X = 45.5`, no bottom-right rim arm, open-top battery bay, rear pockets clipped inside `Y = 0..66.0`).
- Exact `servo-parked-calibration-jig.jpg` hole coordinates (`56.5 × 56.5 mm` square, `Frame_Mid`, `Frame_Top`) and magnet arm sweep angles.
- `pcb_comp_clear = 23.0 mm`, `front_wall_pcb = 7.8 mm`, `logo_target_h = 44.0 mm`, `logo_depth = 1.6 mm`.
