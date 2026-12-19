# e-Motion Magnet Calibration Jig (Power HD 1201MG)

Hands-free 3D-printable replacement for the wooden calibration block in `../../docs/hardware-photos/magnet-calibration-3.jpg`. Designed in OpenSCAD (`2021.01+`).

## Files

| File | Purpose |
| :--- | :--- |
| `magnet_cal_jig.scad` | Fully parametric OpenSCAD source (Customizer-ready). |
| `magnet_cal_jig_both.stl` | Single-plate print layout: main jig + slide-in backing-plate cleat (`z = 0`). |
| `magnet_cal_jig_main.stl` | Main gauge + C-clip harness only. |
| `magnet_cal_jig_cleat.stl` | Backing-plate registration cleat only (zero supports). |

## Design Highlights

- **Side-loading C-clip harness:** Slides horizontally onto the exposed upper body of the Power HD 1201MG **without removing the magnet arm**. Wrap-around arms sit at `z = 5.6–9.8 mm` to clear mounting-tab button-head screws below (`≤ 5.0 mm`) and the underside of the teardrop arm above (`≥ 13.5 mm`).
- **Slide-in plate-edge cleat:** Flat-backed half-dovetail cleat prints flat with zero supports and slides into the underside channel from the open top (`+Y`) edge down to a built-in stop, hugging the vertical `-X` edge of the black backing plate to prevent yaw/twist.
- **Dual zero-parallax reference (`700–1400 µs`):**
  1. **Lower flat deck (`z = 3.6 mm`):** Debossed (or switch `label_style = "embossed"`) radial tangent lines aligned to the **straight top/leading edge** of the teardrop arm — full-length lines for `800`, `1000`, `1150`, `1300`, medium ticks at `50 µs`, short ticks at `25 µs`.
  2. **Raised outer bezel rim (`z = 24.5 mm`):** Sits `0.8 mm` outside the sweeping arm nose tip (`59.0 mm` sweep radius) with deep V-notches at `800 / 1000 / 1150 / 1300` and `25 µs` top/inner micro-ticks (`2.42 mm` arc pitch — crisp on a `0.4 mm` nozzle).

## Print Settings

- **Material:** PETG recommended (for springy C-clip snap-fit fatigue life); PLA works well too.
- **Layer height:** `0.20 mm` (`0.4 mm` nozzle).
- **Perimeters / infill:** `3–4` walls, `20%` gyroid infill.
- **Supports:** **Build plate only** (normal/snug or tree) — supports only the two short `5.6 mm`-tall C-clip wrap-around arms on the main body. The cleat requires **zero supports**.
- **Contrast tip:** For `label_style = "debossed"`, wipe a white/silver paint pen (on dark filament) or black Sharpie (on light filament) over the grooves and wipe the flat top clean. Alternatively switch `label_style = "embossed"` in OpenSCAD and add a filament color change at `z = 3.6 mm`.

## Test-Print Caliper Checklist

Default values come from the Power HD 1201MG datasheet and photo measurements (`../../docs/hardware-photos/magnet-calibration-1.jpg`, `magnet-calibration-2.jpg`, `magnet-calibration-3.jpg`, `IMG_20150414_181524.jpg`). Confirm these with calipers if the first test print needs tuning:

| Parameter | Default (mm / deg) | What to Measure |
| :--- | :---: | :--- |
| `servo_w` × `servo_l` | `20.5` × `40.7` | Upper servo body width (X) × length (Y) |
| `servo_shaft_from_near` | `10.25` | Shaft center to near (`+Y`) short body wall |
| `servo_screw_top_z` | `5.0` | Backing plate top to top of mounting screw head |
| `servo_case_top_z` | `12.2` | Backing plate top to top rim of servo case |
| `plate_edge_overhang` | `2.5` | Servo `-X` wall to vertical `-X` edge of backing plate |
| `plate_thickness` | `3.2` | Backing plate thickness (cleat drop depth) |
| `arm_center_dist` | `36.2` | Shaft center to magnet disc center |
| `arm_pivot_r` / `arm_mag_r` | `14.5` / `22.8` | Teardrop arm outer radii at pivot and magnet ends |
| `arm_bottom_z` / `arm_top_z` | `13.5` / `24.5` | Backing plate top to bottom / top faces of arm |
| `deg_per_us` | `0.0928` | Servo travel slope (`~92.8° / 1000 µs` from wood block) |
| `edge_angle_800` | `1.0` | Wood-block straight leading-edge angle at `800 µs` |

If `edge_angle_800` or `deg_per_us` differs slightly from your physical wood block (e.g. compare the `800` and `1300` marks side by side once clipped on), update those two numbers and re-export:

```bash
openscad -o cad/magnet-cal-jig/magnet_cal_jig_both.stl -D 'part="both"' cad/magnet-cal-jig/magnet_cal_jig.scad
```

## Calibration Workflow

1. Slide the flat cleat into the underside channel from the open `+Y` edge until it stops.
2. Snap the C-clip harness from left (`-X`) onto the upper Power HD 1201MG housing until both rear hooks click around the `+X` corners and the cleat hugs the `-X` backing plate edge.
3. Optional: add a small paint/pencil dot on the outer tip centerline of the black magnet arm for faster rim sighting.
4. Command `1150` (or `1000` / `800`) from the app, then micro-adjust in small steps until the arm's **straight top edge** matches the deck tangent line **and** the **arm nose tip** centers on the raised bezel V-notch.
5. Each rim tick is `25 µs`; compute `servo_offset = commanded_pos - target_ref_pos` (and cross-check `800` vs `1300` to confirm travel slope).
