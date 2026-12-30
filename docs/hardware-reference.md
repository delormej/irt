# Inside Ride e-Motion Hardware Reference

Physical dimensions, drivetrain ratios, eddy-current drum thermal parameters, servo details, and magnet carrier specifications for the Inside Ride e-Motion smart rollers.

Values are labeled as **Measured** (direct ruler/caliper or user measurement), **Firmware/CAD** (encoded in this repository), **Derived** (computed from measured/firmware values), or **TBD** (needs caliper verification).

![Inside Ride e-Motion flywheel, drive, and magnet assembly diagram](assets/flywheel-assembly-diagram.svg)

---

## 1. Flywheel

The machined aluminum flywheel provides rotational inertia and acts as the rotating conductor for the eddy-current brake.

| Parameter | Value | Status / Source |
| :--- | :--- | :--- |
| Outer circumference | `40 cm` (`400 mm`) | Firmware comment ([`speed.c`](../firmware/emotion/libraries/speed.c#L33)) |
| Outer diameter (OD) | `12.73 cm` (`127.3 mm`) | Derived (`40 / π`) |
| Outer radius (R) | `6.37 cm` (`63.7 mm`) | Derived |
| Total width (thickness) | `4.0 cm` (`40 mm`) | Measured (Dec 2026) |
| Outer mass ring radial thickness | `2.5 cm` (`25 mm`) | Measured (Dec 2026) |
| Outer mass ring inner diameter (ID) | `7.73 cm` (`77.3 mm`, `r = 38.7 mm`) | Derived (`127.3 − 2 × 25`) |
| Ring / cavity axial depth | `3.3 cm` (`33 mm`) | Measured (Dec 2026) |
| Back web thickness | `0.7 cm` (`7 mm`) | Derived (`4.0 − 3.3`) |
| Center axle holder (hub boss) OD | `3.0 cm` (`30 mm`) | Measured (Dec 2026) |
| Axle holder axial projection | Flush with outer flywheel face (`4.0 cm` total) | Measured (Dec 2026) |
| Optical speed sensor ticks | `2` ticks / flywheel revolution | Firmware ([`speed.c`](../firmware/emotion/libraries/speed.c#L42)) |
| Effective rotational mass (`M_eff`) | `11.2 kg` (drums + flywheel + wheels) | Firmware ([`irt_common.h`](../firmware/emotion/libraries/irt_common.h#L235)) |
| Material / alloy | Aluminum (6061-assumed; `α_Al = 0.0040 /°C`) | Firmware ([`magnet.c`](../firmware/emotion/libraries/magnet.c#L29)) |
| Flywheel mass (standalone) | TBD | Not yet weighed |

---

## 2. Drums, Pulley & Belt Drive

The flywheel is driven from the roller drum via an inner drive pulley (mounted on the frame side of the flywheel, closest to the roller frame, alongside the sweeping magnet carrier), a ribbed belt, and a spring-tensioned idler pulley (visible in the photos below).

| Parameter | Value | Status / Source |
| :--- | :--- | :--- |
| Flywheel drive pulley circumference | `10 cm` (`100 mm`) | Firmware comment ([`speed.c`](../firmware/emotion/libraries/speed.c#L34)) |
| Flywheel drive pulley diameter | `~3.18 cm` (`31.8 mm`) | Derived (`10 / π`) |
| Drum belt slot circumference | `22.5 cm` (`225 mm`) | Firmware comment ([`speed.c`](../firmware/emotion/libraries/speed.c#L34)) |
| Drum belt slot diameter | `~7.16 cm` (`71.6 mm`) | Derived (`22.5 / π`) |
| Drive ratio (drum : flywheel) | `1 : 2.25` (`22.5 / 10`) | Firmware comment ([`speed.c`](../firmware/emotion/libraries/speed.c#L37)) |
| Virtual road distance per flywheel rev | `11.5 cm` (`0.115 m`) | Firmware ([`speed.c`](../firmware/emotion/libraries/speed.c#L43)) |
| Virtual road distance per drum rev | `25.875 cm` (`~8.24 cm` / `3.24 in` OD) | Derived (`11.5 × 2.25`) |
| Optical ticks per meter of road | `17.3913 ticks/m` | Firmware ([`speed.c`](../firmware/emotion/libraries/speed.c#L40), [`calibration.h`](../firmware/emotion/libraries/calibration.h#L16)) |
| Belt type / pitch / length | Ribbed belt w/ spring-tensioned idler | Observed in photo; part # / length TBD |

### Virtual Drum Thermal Model (Firmware ODE)

These lumped thermal parameters are fitted to the aluminum resistance assembly in [`power.c`](../firmware/emotion/libraries/power.c#L30-L33) and mirrored in [`magnetServoModel.ts`](../pwa/src/model/magnetServoModel.ts#L28-L32):

| Constant | Value | Meaning |
| :--- | :--- | :--- |
| `THERMAL_C_DRUM` | `2383.0 J/K` | Effective thermal heat capacity |
| `THERMAL_H0` | `1.14 W/K` | Zero-speed natural convective cooling |
| `THERMAL_H1` | `0.504 W/(K · m/s)` | Speed-dependent forced convective cooling |
| `THERMAL_MAX_DELTA_T` | `120.0 °C` | Firmware safety upper bound |
| `MAG_ALPHA_AL` | `0.0040 /°C` | Aluminum resistivity temperature coefficient |

---

## 3. Servo & Resistance Unit

| Parameter | Value | Status / Source |
| :--- | :--- | :--- |
| Servo model | **Power HD 1201MG** | CAD / docs ([`magnet_cal_jig.scad`](mag-calibration-cad/magnet_cal_jig.scad#L48-L62)) |
| Servo body size (W × L × H) | `20.5 × 40.7 × ~39.5 mm` | Datasheet / CAD |
| Servo shaft offset from near wall | `10.25 mm` | Datasheet / CAD |
| Backing plate thickness | `3.2 mm` | CAD ([`magnet_cal_jig.scad`](mag-calibration-cad/magnet_cal_jig.scad#L70)) |
| Active PWM / user position range | `800` (max resistance) – `1600` (0% overlap) | Firmware ([`magnet.h`](../firmware/emotion/libraries/magnet.h#L25-L27)) |
| Parked / OFF position | `2000` (clear of flywheel rim) | Firmware ([`magnet.h`](../firmware/emotion/libraries/magnet.h#L25)) |
| Physical PWM safety bounds | `699 µs` floor – `2107 µs` ceiling | Firmware / PWA ([`magnetServoModel.ts`](../pwa/src/model/magnetServoModel.ts#L18-L19)) |
| Travel slope | `~0.0928 °/µs` (`~92.8° / 1000 µs`) | Wood-block calibration ([`magnet_cal_jig.scad`](mag-calibration-cad/magnet_cal_jig.scad#L90)) |
| Optional legacy feature flag | `FEATURE_74_SERVO` (`32UL`, commented out) | Firmware ([`irt_common.h`](../firmware/emotion/libraries/irt_common.h#L47)) |

---

## 4. Magnet Options & Specs

The firmware historically defined a UICR manufacturing feature flag in [`irt_common.h`](../firmware/emotion/libraries/irt_common.h#L46):

```c
//#define FEATURE_BIG_MAG  2UL  // Small magnet is installed vs. Big magnet
```

Both the **Big Magnet (`30 mm`)** and the **Small Magnet (`17×10 mm`, `v2.9.2+`)** are supported by dedicated 33-point Eddy v2 firmware LUTs and the PWA Model Explorer (selected via `magnet_type` on Page `0xF5` byte 7). For both variants, `v_pk0` is a **compile-time firmware ROM constant** coupled to its LUT — it is not stored in flash or sent on Page `0xF5` in `v2.9.4+` (see [`firmware/README.md`](../firmware/README.md#magnet-calibration--v_pk0-architecture)).

| Specification | Big Magnet (`30 mm`, supported) | Small Magnet (`17×10 mm`, supported) |
| :--- | :--- | :--- |
| Firmware support | **Yes** — 33-pt Eddy v2 LUT (`MAG_LUT_A10[33]`) | **Yes** (`v2.9.2+`) — 33-pt Eddy v2 LUT (`MAG_LUT_SMALL_A10[33]`) |
| Carrier shape | Teardrop arm (4-bolt servo horn) | Tapered teardrop arm (hand sketch below) |
| Overall length | `46.5 mm` *(measured tip-to-tip, Dec 2026)* | `55 mm` (hand sketch, Dec 2026) |
| Pivot-to-magnet center distance | `~17.25 mm` *(derived: `46.5 − 12.5 − 16.75`; larger if pivot back is shorter than `12.5 mm` — verify c-to-c)* | TBD (modeled `28.5 mm` in jig `.scad`) |
| Magnet-end outer width | `33.5 mm` (`r = 16.75 mm`, measured across magnet center) | `33 mm` (`r ≈ 16.5 mm`, hand sketch) |
| Mid-section width | Tapered tangent between `Ø25` and `Ø33.5` | `22 mm` (hand sketch) |
| Pivot-end outer width | `25.0 mm` (`r = 12.5 mm`, measured across pivot screw) | `10 mm`* *(sketch looks like `10cm`; verify w/ calipers)* |
| Sweeping tip radius | `~34.0 mm` *(derived: `46.5 − 12.5`; verify pivot back edge)* | TBD |
| Arm Z-range above backing plate | `13.5 – 24.5 mm` (`11.0 mm` thick) | TBD |
| Magnet disc diameter | `25.4 mm` (`1.00 in`) neodymium disc *(confirmed ~25 mm ruler/caliper check)* | TBD |
| Magnet disc thickness & grade | `12.7 mm` (`0.50 in`); grade TBD *(confirmed ~12.5 mm check; placeholder `1.6 mm` in `.scad`)* | TBD |
| Peak LUT amplitude `A(800)` | `599.7 W` (`MAG_LUT_A10[0] = 5997`) | `524.5 W` (`MAG_LUT_SMALL_A10[0] = 5245`) |
| Cold peak-force speed `v_pk0` | `7.195 m/s` (`16.09 mph`) — ROM constant (`MAG_V_PK0_MPS`) | `9.790 m/s` (`21.90 mph`, `v2.9.2+`) — ROM constant (`MAG_SMALL_V_PK0_MPS`) |
| Air gap (magnet face to flywheel) | Fixed, tuned via `gap_offset` (`k_gap` 0.25–2.50) | Fixed, tuned via `gap_offset` (`k_gap` 0.25–2.50) |

> **Caliper checklist (to finish documenting both magnets):**
> 1. **Big magnet:** disc size recorded as `1.00 in × 0.50 in` (`25.4 × 12.7 mm`); still confirm grade (e.g., N42/N52) and arm thickness / pivot-to-center distance.
> 2. **Small magnet:** re-verify the narrow pivot-end measurement (`10 mm` vs. handwritten `"10cm"`), plus disc diameter, disc thickness, and pivot-to-magnet center distance.
> 3. **Flywheel & belt:** record standalone flywheel mass and ribbed belt specification (rib count / pitch / length).

---

## 5. Reference Photos

### Top-Down View (Enclosure, Flywheel, Pulley & Belt)

![Top-down view showing the black iR enclosure with green LEDs, standoffs, flywheel rim, inner drive pulley, and ribbed belt](assets/flywheel-top-view.jpg)

### Side View (Flywheel Face, Recessed Cavity & Idler Pulley)

![Side view showing the iR enclosure, flywheel outer ring and flush axle holder, and belt routed through the spring-tensioned idler pulley](assets/flywheel-side-view.jpg)

### Small Magnet Carrier Hand Sketch

![Hand-drawn sketch of the small magnet carrier showing 55 mm overall length, 33 mm wide end, 22 mm taper width, and pivot tip marked 10cm/10mm](assets/small-magnet-sketch.jpg)

---

## 6. Related Files

- [`pwa/src/components/ServoModelExplorerView.tsx`](../pwa/src/components/ServoModelExplorerView.tsx) — Interactive `MagnetDrumSchematic` SVG in the PWA Model Explorer
- [`docs/mag-calibration-cad/README.md`](mag-calibration-cad/README.md) & [`magnet_cal_jig.scad`](mag-calibration-cad/magnet_cal_jig.scad) — 3D-printable Power HD 1201MG calibration jig
- [`firmware/emotion/libraries/speed.c`](../firmware/emotion/libraries/speed.c) — Flywheel circumference, belt ratio, and optical tick math
- [`firmware/emotion/libraries/magnet.h`](../firmware/emotion/libraries/magnet.h) & [`magnet.c`](../firmware/emotion/libraries/magnet.c) — Eddy v2 33-point LUT and thermal speed factor
- [`firmware/emotion/libraries/power.c`](../firmware/emotion/libraries/power.c) — Virtual drum thermal ODE and inertial power calculation
