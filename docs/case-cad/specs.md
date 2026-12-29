# Inside Ride e-Motion IRT Enclosure — Hardware & Mechanical Specs

Reference specification compiled from physical measurements, photos in [`docs/case-cad/`](.), the Rev B PCB manufacturing files (`MF-BIKE-v2-A_05-16A-14`), vendor datasheets, and the Inside Ride logo artwork.

> **Legend for confidence levels:**
> - **Measured (User)** — directly measured on the physical hardware by hand/calipers.
> - **Exact (CAD/Gerber)** — extracted from `MF-BIKE-v2-A_05-16A-14` Gerber, Excellon drill, IPC-D-356A, or vector PDF sources.
> - **Datasheet** — published manufacturer specification.
> - **Estimated (Photo)** — scaled from photographs against a known reference dimension (`±1–2 mm` unless noted); **verify with calipers before committing a final print**.

---

## 1. Reference Prototypes & Photos

| Image | Description |
| --- | --- |
| [`original-prototype-case.jpg`](original-prototype-case.jpg) | Small **white** prototype case mounted on the left side of the current metal backing plate. Leaves the Power HD servo body and `OPB741WZ` light sensor exposed on the right. DC barrel power jack enters from the **left** side wall; servo and optical sensor leads loop into the front. |
| [`big-case-mounted.jpg`](big-case-mounted.jpg) | Large **black** prototype case (`~148.5 × 109.6 mm`, **Estimated (Photo)**) mounted on the e-Motion roller frame next to the flywheel/eddy-current drum. Shows concave right wall hugging the drum, etched **`iR`** logo on the front face, two top LEDs (left bright green, right dimmer), and recessed physical button on the top-right front face. |
| [`big-case.jpg`](big-case.jpg) | Interior view of the large black prototype case (looking from the backing-plate side). Contains the Rev B PCB (top bay), `Tenergy 31004` battery pack (bottom bay, horizontal), panel-mount DC barrel socket (outer side wall), and concave bay encapsulating the servo body and sensor electronics (left in photo = right/flywheel side when mounted). |
| [`big-case-sideview.jpg`](big-case-sideview.jpg) | Angled close-up of the concave flywheel-facing cavity of `big-case` showing the drum-matching curved outer edge and stepped top/bottom clearance lip. |
| [`inside-board-profile-cutout.jpg`](inside-board-profile-cutout.jpg) | Interior floor of `big-case` PCB pocket (rotated 90° CCW relative to front view). Shows the **2 mm recessed** PCB contour pocket, corner/edge standoffs matching mounting holes, two LED light-exit holes on the top edge, and the molded button plunger slot. |
| [`inside-button.jpg`](inside-button.jpg) | Close-up of the molded slotted cylindrical button plunger sitting inside the front wall of `big-case` (aligned with `SW1`). |
| [`bolt-taper-profile.jpg`](bolt-taper-profile.jpg) | Macro view of the front corner mounting hole, etched `iR` logo corners, and button cap. Shows a **tapered conical countersink** (flat-head fastener, ~`82°` imperial / `90°` metric) rather than a flat socket-head counterbore. |
| [`case-inside-clearance.jpg`](case-inside-clearance.jpg) / [`case-inside-clearance-top.jpg`](case-inside-clearance-top.jpg) | Side and top-down views of `big-case` mounted on the e-Motion roller frame showing the **`27.5–30 mm` open gap** behind the anodized metal plate to the steel roller-frame side triangle. |
| [`spacers.jpg`](spacers.jpg) | The two **`27.5 mm`** black cylindrical spacers (and button-head bolt) mounting the metal plate to the roller-frame triangle. |
| [`small-plate-big-case.jpg`](small-plate-big-case.jpg) | Current `91.5 × 66/80 mm` metal backing plate overlaid inside `big-case` for layout reference. |
| [`servo-parked-calibration-jig.jpg`](servo-parked-calibration-jig.jpg) | Perpendicular shot of the servo + backing plate mounted on the `HD-1201MG` calibration jig showing the true parked (`2000`) arm position and full `700..1400` sweep range. |
| [`reference-plate.jpg`](reference-plate.jpg) | Printed `2 mm` template overlaid under the CNC reference metal plate — calibrated the exact concave flywheel edge (`fw_cx = 160.1`, `fw_cy = 55.0`, `concave_r = 66.5 mm`, `outer_waist_x = 93.6 mm`), eliminating the `3–4 mm` gap seen on the `R = 79.2 mm` draft. |
| [`plate-both-sides.jpg`](plate-both-sides.jpg) | Both faces of the current black anodized metal backing plate: **left** = case/viewer side with `OPB741WZ` sensor mounted on the flared top wing; **right** = flywheel side with `Power HD 1201MG` servo and eccentric magnet arm. |
| [`board-1.jpg`](board-1.jpg) | Back (user-facing) side of the Rev B PCB (`Eirena Controls MF-BIKE-V2 Option 1B Rev B 1215`, `SS14 REV-A1`, `MAF 2014`). Shows tactile switch `SW1` in the top-right corner and the 5 mounting holes. |
| [`board-2.jpg`](board-2.jpg) | Edge profile of the Rev B PCB showing low-profile SMD switch `SW1` protruding from the back face (`~1.5 mm` off PCB) and headers/connectors protruding from the component face. |
| [`board-3.jpg`](board-3.jpg) | Component side of the Rev B PCB (rotated 90° CCW relative to mounted upright). Shows Dynastream `N548M8CB` module (`U5`), inductors (`L1`, `L2`), battery connector (`J2`), power-in connector (`J1`), glowing `LED2` next to `LED1`, and servo/sensor wiring. |
| [`battery.jpg`](battery.jpg) | `Tenergy 31004` 2S1P 18650 Li-ion battery pack label and `22 AWG` leads. |

---

## 2. Current Metal Backing Plate ([`plate-both-sides.jpg`](plate-both-sides.jpg))

In **mounted orientation** (standing facing the unit on the e-Motion rollers, flywheel drum to the **right**):
- The **left** photo in [`plate-both-sides.jpg`](plate-both-sides.jpg) (viewer/case side) rotates **90° clockwise**.
- The **right** photo in [`plate-both-sides.jpg`](plate-both-sides.jpg) (flywheel/magnet-arm side) rotates **90° counter-clockwise**.

### Overall Dimensions

| Parameter | Value | Source |
| --- | --- | --- |
| Overall length (horizontal, left edge to flywheel edge) | **91.5 mm** | Measured (User) |
| Height at rectangular case end (left side) | **66.0 mm** | Measured (User) |
| Height at servo/sensor wing end (right side) | **80.0 mm** | Measured (User) |
| Wing taper start (`X` from left edge) | **`54.5 mm`** | Measured (`servo-parked-calibration-jig.jpg`, `0.03%` aspect match; `37.7°` ramp) |
| Wing taper end / top corner (`X` from left edge) | **`72.6 mm`** | Measured (`servo-parked-calibration-jig.jpg`) |
| Case threaded holes center-to-center pitch | **56.5 mm** (`~2.224 in`) | Measured (User) |

### Hole Pattern (Mounted Frame: `X=0` left edge → `91.5 mm` right edge; `Y=0` bottom edge → `66/80 mm` top edge)

Measured perpendicularly from [`servo-parked-calibration-jig.jpg`](servo-parked-calibration-jig.jpg) (`~5.92 px/mm`), confirming the 4 case holes form a true **`56.5 × 56.5 mm`** (`~2.225 in`) square:

| Feature | Measured `X` (mm) | Measured `Y` (mm) | Notes |
| --- | ---: | ---: | --- |
| Case hole — bottom-left (`Case_BL`) | `5.2` | `4.7` | Threaded hole (for case mounting). |
| Case hole — top-left (`Case_TL`) | `5.7` | `61.4` | Threaded hole (`~56.7 mm` above `Case_BL`). |
| Case hole — bottom-right (`Case_BR`) | `61.8` | `4.7` | Threaded hole (`~56.6 mm` from `Case_BL`). |
| Case hole — top-right (`Case_TR`) | `61.8` | `61.4` | Threaded hole (`~56.1 × 56.7 mm` square — earlier apparent shift in [`plate-both-sides.jpg`](plate-both-sides.jpg) was camera tilt). |
| Frame bolt hole — center (`Frame_Mid`) | `43.6` | `38.6` | Larger bolt for `27.5 mm` spacer ([`spacers.jpg`](spacers.jpg)) to roller frame. |
| Frame bolt hole — upper (`Frame_Top`) | `71.6` | **`59.7`** | Larger bolt for `26.5 mm` rear pod spacer to roller frame (was `61.3`; verified `1.6 mm` below `Case_TR` in both `servo-parked-calibration-jig.jpg` and `plate-both-sides.jpg`). |
| Servo U-notch cut-out | `70.2 → 91.5` | `7.2 → 47.4` | Open toward the flywheel on the right (`X=91.5`). |
| Servo flange screw holes (×4) | `~79.9`, `~87.6` | `~5.7`, `~55.2` | Mounts `Power HD 1201MG` servo body. |
| Optical sensor holes (×2, tiny) | `~85.1`, `~87.3` | `~67.1`, `~62.8` | Mounts `OPB741WZ` on top-right wing angled toward the drum rim (verify pitch/angle on part). |

> **Why `big-case` does not fit this plate directly:** `big-case` outer dimensions are `~148.5 × 109.6 mm` with corner mounting holes spaced `~100.5 × 93.2 mm` (**Estimated (Photo)** from [`big-case.jpg`](big-case.jpg)), designed for a larger backing plate.

---

## 3. Rev B PCB (`MF-BIKE-v2-A_05-16A-14`)

Source files:
- `~/dev/inside-ride/InsideRide/Tech/PCB/RevB/MF-BIKE-v2-A_05-16A-14-gerber/` (`MF-BIKE-TS.pho`, `MF-BIKE-BS.pho`, `MF-BIKE-DT.drl`, `MF-BIKE-DT.rep`, `MF-BIKE-v2-A_05-16A-14.IPC`)
- `~/dev/inside-ride/InsideRide/Tech/PCB/RevB/Bike Rev B1 BOM.xlsx` and `Bike Rev B BOM (jason).xlsx`
- `~/dev/inside-ride/InsideRide/Tech/PCB/IRT REV-B Board Requirements.docx`
- `~/dev/inside-ride/InsideRide/Tech/PCB/LED Position.gif`

### Board Outline & Mounting Holes

- **Exact PCB size:** **`59.944 × 41.910 mm`** (`2.360 × 1.650 in`, Gerber `X90000..326000`, `Y90000..255000`, `FSLAX35Y35`) — **Exact (CAD/Gerber)**.
- **Board thickness:** `~1.6 mm` (standard FR-4, 4-layer; matches [`board-2.jpg`](board-2.jpg)).
- **PCB mounting holes (`T4`):** **5× non-plated, `Ø 2.362 mm` (`0.093 in`)** — fits `#2` / `M2` screws (or self-tapping bosses / heat-set inserts).
- **Front-panel PCB air gap:** **`~2.0 mm` recessed central cavity *below* the raised `H1..H5` mounting lands/bosses** ([`inside-board-profile-cutout.jpg`](inside-board-profile-cutout.jpg), **Measured (User)**) — the PCB rests on the raised `H1..H5` standoffs so the ~13 through-hole solder pins on `J1`/`J2`/`J4`/`J5` ([`board-1.jpg`](board-1.jpg), [`board-2.jpg`](board-2.jpg)), the rev sticker, `SW1` (`1.5 mm`), and the button plunger flange ([`inside-button.jpg`](inside-button.jpg)) all sit cleanly inside that air gap without contacting the inner wall. Our `v2` design uses **`pcb_standoff_h = 2.6 mm`** raised bosses above a thin **`3.8 mm`** front wall.

### User-Facing Front-View Coordinates (Exact from Gerber + IPC-D-356A)

Origin `(0, 0)` = bottom-left corner of the PCB **when looking at the back side ([`board-1.jpg`](board-1.jpg))**, matching the mounted orientation in [`big-case-mounted.jpg`](big-case-mounted.jpg):
- `+X` = right (toward the flywheel drum), range `0 → 59.944 mm`
- `+Y` = up (toward the top LED edge), range `0 → 41.910 mm`
- Transform from component-side Gerber coordinates: `X_front = 59.944 - X_comp`, `Y_front = Y_comp`.

| Ref | Type / MPN | Side | `X_front` (mm) | `Y_front` (mm) | Distance from edges |
| --- | --- | --- | ---: | ---: | --- |
| `H1` | Mounting hole (`Ø 2.362 mm`) | Thru | `57.404` | `2.540` | `2.54` right, `2.54` bottom (matches 2014 Gerber) |
| `H2` | Mounting hole (`Ø 2.362 mm`) | Thru | **`19.160`** | **`2.720`** | Physical Rev B `1215` (`-1.90 mm` vs May 2014 Gerber `21.057`) |
| `H3` | Mounting hole (`Ø 2.362 mm`) | Thru | **`4.350`** | **`19.230`** | Physical Rev B `1215` (`-2.10 mm` vs May 2014 Gerber `6.452`) |
| `H4` | Mounting hole (`Ø 2.362 mm`) | Thru | `2.540` | `39.370` | `2.54` left, `2.54` top (matches 2014 Gerber) |
| `H5` | Mounting hole (`Ø 2.362 mm`) | Thru | **`55.400`** | **`38.900`** | Physical Rev B `1215` (`-2.00 mm` X, `-0.47 mm` Y vs May 2014 Gerber `57.404, 39.370`) |
| `SW1` | Tactile button — Panasonic `EVQ-PLHA15` (`1.5 mm` H, `1.2 mm` body) | Back (front-facing) | **`51.054`** | **`37.350`** | Plunger center (`8.89` right, `4.56` top — `2.3 mm` below IPC top solder pads `Y=39.665`) |
| `LED1` | Bi-color SMD LED — Kingbright `APHB1608SGEC` (1.6 × 0.8 mm) | Comp | **`32.258`** | **`38.729`** | `32.26` left, **`3.18` top** |
| `LED2` | Bi-color SMD LED — Kingbright `APHB1608SGEC` (1.6 × 0.8 mm) | Comp | **`37.465`** | **`38.729`** | `22.48` right, **`3.18` top** (`5.21 mm` pitch from `LED1`) |
| `J1` | 2-pin DC Power In (`VIN`/`GND`, barrel jack wired to header) | Comp | `3.175` | `4.064` | `3.18` left, `4.06` bottom |
| `J2` | 4-pin Battery header (`BATT`/`GND`/thermistor) | Comp | `20.955` | `25.273` | `20.96` left, `16.64` top |
| `J4` | 4-pin Optical Sensor header (`OPB741WZ`) | Comp | `38.862` | `8.636` | `21.08` right, `8.64` bottom |
| `J5` | 3-pin Servo header (`SERVO`/`SWPWR`/`GND`) | Comp | `44.450` | `36.322` | `15.49` right, `5.59` top |
| `U5` | Dynastream `N548M8CB` (nRF51422 + ANT/BLE, `14.0 × 9.8 × 2.0 mm`) | Comp | `50.566` | `11.664` | RF antenna keepout — avoid metal/thick conductive shielding directly over `U5`. |
| `L1` | 10 µH power inductor | Comp | `8.392` | `12.451` | Tallest SMT part on left |
| `L2` | 2.2 µH power inductor | Comp | `39.380` | `27.564` | Buck regulator inductor |

> **Comparison with hand measurement:** The user noted `SW1` is *"roughly 1 cm from the edge of the short side and ~0.5 cm from the top."* Exact Gerber center is **`8.89 mm` from the right short edge** and **`2.25 mm` from the top edge** (the button body itself is centered right next to `H5`).
>
> **Note on BOM discrepancy:** `Bike Rev B1 BOM.xlsx` lists `TL1105D-250` for `SW1` (a tall 13 mm switch), whereas `Bike Rev B BOM (jason).xlsx` lists Panasonic **`EVQ-PLHA15`** (`1.5 mm` height above PCB), which matches the actual low-profile white/metal SMD switch photographed in [`board-1.jpg`](board-1.jpg) and [`board-2.jpg`](board-2.jpg).

### Power Jack

- External panel-mount **DC barrel socket** (see [`big-case.jpg`](big-case.jpg) and [`original-prototype-case.jpg`](original-prototype-case.jpg)), wired via a 2-pin plug to `J1` for the **9 V** wall adapter (`BIKE REV B NO BATTERY 9 VOLT POWER.txt`).
- Typical threaded bushing cutout: **`Ø 8.0–8.5 mm`** (verify exact jack bushing OD; `barrel_jack_dia` is parametric in OpenSCAD, defaulting to `8.2 mm`).
- Internal clearance behind jack bushing + solder lugs/heat-shrink: `~16–18 mm`.

---

## 4. Battery Pack ([`battery.jpg`](battery.jpg))

| Parameter | Label / Measured | Official Datasheet (Tenergy 31004) |
| --- | --- | --- |
| Manufacturer / Part No. | **Tenergy — Item No. 31004** | P/N `31004` (2S1P 18650 pack w/ PCB) |
| Chemistry / Config | `Li-ion 18650`, 2S1P | Lithium-Ion, 2× cylindrical 18650 cells in series |
| Nominal Voltage | **`7.4 V`** | `7.4 V` (full charge `8.4 V`) |
| Capacity / Energy | **`2600 mAh` (`19.24 Wh`)** | `2600 mAh` / `19.24 Wh` |
| Max Discharge Current | **`5.9 A`** (printed on label) | Over-current cutoff `12.5 ± 2.5 A` |
| Continuous Discharge | **`≤ 2.6 A`** (printed on label) | `2.6 A` continuous |
| Charge Current | — | `0.5 A` standard / `1.2 A` rapid |
| Protection PCB | Built-in | Over-charge `4.25 ± 0.025 V/cell`, over-discharge `2.40 ± 0.06 V/cell`, over-current & polyswitch |
| Dimensions (`L × W × T`) | `~70 × 38 × 20 mm` (Measured) | **`72 × 38 × 19.5 mm`** (allow `74 × 40 × 21.5 mm` pocket for heat-shrink + tolerance) |
| Weight | — | **`~105 g`** |
| Operating Temp (Charge) | — | `0°C to 45°C` (`32°F to 113°F`) |
| Operating Temp (Discharge) | Max `70°C / 160°F` warning ([`big-case.jpg`](big-case.jpg)) | `-20°C to 60°C` (`-4°F to 140°F`) |
| Storage Temp | — | `0°C to 30°C` (`32°F to 86°F`) |
| Leads | `AWM E355578 STYLE 3135 22AWG` silicone (red/black, bare leads) | Bare leads (terminated in case to mate with `J2`) |

*Sources: [Tenergy 31004 product page](https://www.tenergy.com/), [`battery.jpg`](battery.jpg), [`big-case.jpg`](big-case.jpg).*

---

## 5. Servo, Optical Sensor & Flywheel Drum

### Servo — Power HD `1201MG` & Eccentric Magnet Arm ([`servo-parked-calibration-jig.jpg`](servo-parked-calibration-jig.jpg), [`plate-both-sides.jpg`](plate-both-sides.jpg))

- **Servo body (Datasheet):** `40.7 × 20.5 × 39.5 mm` (L × W × H).
- **Output shaft pivot (mounted frame):** **`[82.4, 40.3] mm`** (`~10 mm` from the upper end of the body).
- **Eccentric magnet arm (measured from jig photo):** `35.4 mm` center-to-center length, `Ø 27.7 mm` shaft hub, **`Ø 39.6 mm`** outer magnet disc.
- **Calibrated sweep angles (`0°` = `+X` toward drum, `-90°` = `-Y` down):**
  - `700` (max resistance): **`+9.9°`** → magnet center `[117.2, 46.4]`
  - `800`: **`+2.7°`** → `[117.7, 42.0]`
  - `1000`: **`-10.8°`** → `[117.1, 33.6]`
  - `1150` (calibration mag-on): **`-21.8°`** → `[115.2, 27.2]`
  - `1300`: **`-32.0°`** → `[112.4, 21.5]`
  - `1400`: **`-38.2°`** → `[110.2, 18.4]`
  - **`2000` (`MAGNET_POSITION_OFF`, parked):** **`-103.8°`** → `[73.9, 5.9]` (disc bounds `X = [54.2, 93.6]`, `Y = [-13.8, 25.6]`, **`~18.4 mm`** clear of `Frame_Mid`!).
- **Rev B schematic wiring (`IRT BIKE REV B.pdf`, May 2014):**
  - `J5-1` **Orange (`SERVO`, `TP10`):** Direct **`3.3 V`** CMOS output from `U5` (`N548M8CB`, `P0.01`) — no level shifter.
  - `J5-2` **Red (`POWER`, `TP12`):** **`SWPWR` = `5.8 V`** switched (from `U3` `TPS62130RG` via `Q3` `FDN302P`). Firmware Rev B cuts servo/sensor power via `EN_SERVO_PWR` → `SWPWR`.
  - `J5-3` **Brown (`GND`):** Ground.

### Optical Speed Sensor — TT Electronics / OPTEK `OPB741WZ` ([`plate-both-sides.jpg`](plate-both-sides.jpg))

- **Type:** Focused reflective object sensor (935 nm IR LED + NPN phototransistor, blue polysulfone dust windows).
- **Optimal sensing distance (Datasheet):** `0.150 in` (`3.81 mm`) from reflective white stripes on the flywheel rim (`OPB741-47181.pdf`).
- **Housing cross-section (Datasheet, Style B):** `17.78 × 5.08 × 15.24 mm` (plus wire exit & side mounting bracket/screws in the unit shown).
- **Wiring (`J4`, `DF3A-4P`, 26 AWG flying leads — verified in `IRT BIKE REV B.pdf`):**
  - `J4-1` **Blue (`EMITTER`):** `GND`.
  - `J4-2` **Green (`LED CATHODE`):** `GND`.
  - `J4-3` **Orange (`LED ANODE`):** `LEDPWR` = **`SWPWR` (`5.8 V`)** through **`R21 = 280 Ω`**.
  - `J4-4` **White (`COLLECTOR`, `TP9`):** `WHEEL` signal → **`U5` `P0.00`**, pulled up to **`VCC_33V` (`3.3 V`, `U1` `TPS76933DBV`)** via **`R20 = 10 kΩ`** (active-LOW on reflective stripe).

### Flywheel / Eddy-Current Drum ([`big-case-mounted.jpg`](big-case-mounted.jpg))

- **e-Motion roller drum OD (web spec):** `3.25 in` (`82.55 mm`).
- **Flywheel / eddy-current drum arc:** Fitted directly to the CNC concave edge in [`reference-plate.jpg`](reference-plate.jpg) (`~0.3 px` RMS across 16 sub-pixel edge samples) — **`concave_r = 66.5 mm`** (`flywheel_dia = 127.0 mm` / `5.0 in` + `3.0 mm` clearance), **`outer_waist_x = 93.6 mm`**, **`fw_cy = 55.0 mm`** (`fw_cx = 160.1 mm`) in [`irt-case-v2-behind-plate.scad`](irt-case-v2-behind-plate.scad).

---

## 6. Etched `iR` Logo Artwork

- Source vector file: `~/dev/inside-ride/InsideRide/Marketing/Logo/Final/IR 1 red_alter4.pdf`
- Extracted standalone icon-only vector SVG for OpenSCAD: **[`ir-logo-icon.svg`](ir-logo-icon.svg)** (`102.76 × 108.81` viewBox, aspect ratio `0.9444`, 3 pure paths: `i` dot, `i` stem, stylized `R`).
- Original raster/monochrome variants: `~/dev/inside-ride/InsideRide/Marketing/Logo/Final/IR 1 red_alter4ICON.png`, `inverted/IR_White.pdf`.
- In [`big-case-mounted.jpg`](big-case-mounted.jpg), the `iR` logo is etched (debossed) roughly `0.8–1.0 mm` deep centered on the front face. Our OpenSCAD design debosses it `0.9 mm` deep (parametric `logo_depth`) — cleanly printable face-down or vertically without supports, and can optionally be filled with red/white acrylic paint or printed as a multi-color layer inlay.

---

## 7. Materials & 3D Printing Notes

### Black PLA vs PETG / ASA + Clear PETG Light Pipes

| Part | User Idea | Recommendation |
| --- | --- | --- |
| **Main Enclosure & Lid** | Black PLA | **Black PLA works for prototyping & cool indoor rooms**, *however* note two real heat/mechanical factors inside this box:<br>1. The eddy-current flywheel and the `BQ24103A` Li-ion charger (`U2`)/buck inductors (`L1`, `L2`) warm up during hard rides, and PLA starts creeping/softening around `55–60°C` (HDT ~52–55°C), especially under sustained screw preload.<br>2. PLA is stiffer/more brittle for the **integrated compliant button flap/hinge**.<br>**Best choice:** **Black PETG** (HDT ~70–75°C, springier for the button flexure, better screw-boss toughness, and bonds/matches cleanly with clear PETG light pipes!) or matte **ASA/ABS** if riding in a hot garage. |
| **LED Light Pipes** | Clear PETG | **Yes — clear/transparent PETG** is ideal for short (3–6 mm) optical light pipes! Print with **100% infill / concentric walls** (or 0.12 mm layer height, hot & slow with minimal cooling fan) for best light transmission; polish or briefly heat-smooth the exposed top dome. For crisp separation between `LED1` and `LED2` (`5.21 mm` pitch), an opaque black septum wall divides the two clear pipes so they never bleed into each other. |

### Final Production v2 Design — Unified 2-Part Behind-Plate Box ([`irt-case-v2-behind-plate.scad`](irt-case-v2-behind-plate.scad))

All 6 STLs in `docs/case-cad/stl/v2/` are verified watertight 2-manifolds (`Simple: yes, Volumes: 2`, zero warnings/errors) and auto-oriented flat for support-free printing (`print_oriented = true`):

| STL File | Print Orientation & Notes |
| --- | --- |
| [`stl/v2/irt-case-v2-template.stl`](stl/v2/irt-case-v2-template.stl) | **`2 mm` test-fit template — print FIRST (~4 min).** Verifies `56.5 × 56.5 mm` plate holes, `Frame_Mid`/`Frame_Top` (`[71.6, 59.7]`), `37.7°` wing ramp, servo U-notch, straight servo wall + upper concave shelter arc, **all 5 Rev B `1215` PCB holes (`H1..H5`)**, `SW1` plunger center, and `LED1`/`LED2`. |
| [`stl/v2/irt-case-v2-front_shell.stl`](stl/v2/irt-case-v2-front_shell.stl) | **Logo-face down** (`Simple: yes, Volumes: 2`). `103 × 77/83.2 × 31.0 mm` (`23.0 mm` component headroom + **`2.6 mm` rear-PCB air gap** + thin **`3.8 mm`** front wall), concave `R = 66.5 mm` arc **above `Y = 66.5 mm` only** sheltering `OPB741WZ` transitioning to a **straight vertical wall** (`X_outer = 94.6`, thinned inner `2.0 mm` wall → `X_inner = 92.6`, clears plate & servo cleanly, zero flaring horn), compact **`13.0 × 6.0 mm` `OPB741WZ` opening**, solid `servo_div_x` divider (wires route above), `37.7°` parallel wing ramp, verified Rev B `1215` `H1..H5` standoffs (`H5` flat-trimmed to clear `SW1`), `4×` straight-through `82°` countersunk posts, left-wall DC jack, **`battery_door` deadbolt catch pocket (`Z = 0..1.8`, solid `1.3 mm` outer lip)**, and 4 inner alignment lip-tabs. |
| [`stl/v2/irt-case-v2-rear_pod.stl`](stl/v2/irt-case-v2-rear_pod.stl) | **Back-face down — `0.0 mm²` overhangs** (`Simple: yes, Volumes: 2`, **`Z = 29.5 mm`** total — `spacer_len = 26.5 mm`, `2.4 mm` floor, `24.1 mm` bay interior keeping `0.5 mm` clearance over `19.5 mm` battery + `4.1 mm` `#10 × 1-1/2"` bolt tips!). True `37.7°` CNC plate pocket (`[54.5, 66.0] → [72.6, 80.0]`, rounded corners, `+0.4 mm` clearance), trimmed clear of `OPB741WZ` (`X > 76.5, Y > 63`), `Frame_Top` corrected to `[71.6, 59.7]`, explicit upward-facing receiver slot for `front_shell` lip-tab #4 (`X = 35..45`), and **dual `1.3 mm` deep floor hinge-toe slots** for `battery_door`. |
| [`stl/v2/irt-case-v2-battery_door.stl`](stl/v2/irt-case-v2-battery_door.stl) | **Outer face down** (`Simple: yes, Volumes: 2`). Full-height (`26.65 mm`) curved flush door with **hinge-and-deadbolt click-latch**: 2 solid bottom toes drop into `rear_pod`'s `2.4 mm` floor slots, and a `22 mm` horizontal cantilevered PETG spring beam carries a `+Z` deadbolt barb locking behind `front_shell`'s solid `1.3 mm` outer lip (`~2.8 N` thumb-press release, `18 MPa` < 40% PETG yield). Upper wire-relief notch moved to `Y = 50..62` clear of the latch beam. |
| [`stl/v2/irt-case-v2-button.stl`](stl/v2/irt-case-v2-button.stl) | **Flange-down** (`Simple: yes, Volumes: 2, 0.0 mm²` overhangs). Captive `SW1` plunger (`Ø 6.0 mm` flange with anti-rotation `2.35 mm` D-flat facing trimmed `H5` boss, sits cleanly inside the `2.6 mm` rear-PCB air gap). |
| [`stl/v2/irt-case-v2-light_pipe.stl`](stl/v2/irt-case-v2-light_pipe.stl) | **Flat horizontal print** (`Simple: yes, Volumes: 2` — filament strands run *parallel* to the light beam, eliminating the ~148 vertical layer-line scattering boundaries!). **Best option:** cut two **`Ø 3.0 mm` clear cast acrylic (PMMA) rods** to `~18 mm` (or Bivar/VCC `3 mm` rigid light pipes) — they drop directly into the `Ø 3.2 mm` holes with >90% optical transmission. |

**2-Step Assembly Order:**
1. Seat the metal backing plate flush into `rear_pod`'s `3.0 mm` pocket and bolt **both** together onto the roller frame triangle via the 2 frame bolts (`Frame_Mid` and `Frame_Top`) — wide-open access before `front_shell` is installed.
2. Pre-load `front_shell` (`button`, `light_pipe`, Rev B PCB on the **5 raised `H1..H5` standoffs** with `5×` `~7 mm` screws, left-wall DC barrel jack, and wired `J1`/`J2`/`J4`/`J5` connectors), feed the battery extension lead around the left edge of the plate (behind `battery_door`'s solid `2.0 mm` wall), seat `front_shell`'s 4 inner alignment lip-tabs inside `rear_pod`'s solid top/bottom walls, and bolt straight through the 4 tapered corner posts into the plate (`~35 mm` bolts).
3. Connect the Tenergy `31004` to the extension lead, tuck wires in first, slide into `rear_pod`'s left opening (add a thin foam pad against the back of the metal plate to prevent rattle in the `25.5 mm` bay), and snap `battery_door` shut.

*(Legacy reference files: [`irt-case.scad`](irt-case.scad) and `stl/` retain the earlier single-shell draft; [`irt-case-v2-vertical-stack.scad`](irt-case-v2-vertical-stack.scad) retains the taller Option 2 exploration.)*

### Print Orientation & Tolerances (General Reference)

- **Main single-piece shell (`part = "shell"`):** Print **logo-face down** on a textured PEI sheet for a clean face, crisp **`44 mm` × `1.6 mm` deep etched `iR` logo** (bridges cleanly with zero supports), support-free `82°` tapered countersinks on all 4 straight-through mounting posts, crisp `SW1` button bore, and stepped `70 → 81.5 mm` profile.
- **Battery chute & PCB separator (`part = "battery_tray"`):** Drops straight in from the open back *after* mounting the PCB (clears `Frame_Mid` bolt head on `2 mm` rear feet and keeps the PCB electrically isolated from the battery). Print flat separator-side down with zero supports.
- **Battery access door (`part = "battery_door"`):** Snap-fits flush into the left ("front / power nipple") wall opening next to the DC barrel jack so you can connect an extension lead, tuck wires in first, slide the Tenergy `31004` straight in/out, and close the door. Print flat face-down.
- **LED light-pipe insert (`part = "light_pipe"`):** Dual `~15.3 mm` clear PETG optical rods guided inside the shell's septum-divided tower; print flat with 100% infill, `0.12 mm` layers, slow speed, and `0–20%` fan.
- **Button plunger (`part = "button"`):** Print flange-down in black PETG/PLA (or TPU); drops in from the inside front wall (matching [`inside-button.jpg`](inside-button.jpg)).
- **Template (`part = "template"`):** Print flat (`2 mm` thick) first (~4 min) to verify the 4 backing-plate screw holes (`Case_BL/TL/BR/TR`), `Frame_Top`/`Frame_Mid` clearances, servo U-notch, and flywheel concave arc radius **before** printing the full shell.
- **Fasteners:**
  - Case → metal backing plate (4× straight-through posts from logo face to plate): reuse existing **tapered flat-head** threaded bolts ([`bolt-taper-profile.jpg`](bolt-taper-profile.jpg), ~`37.5–38.1 mm` / `1-1/2 in` long, just under `5.0 mm` OD — `#10` `4.83 mm` or `M5` `5.0 mm`; `plate_screw_d = 5.3 mm` modeled for `~5.1 mm` actual printed bore, **`82°` conical countersink `Ø 10.2 mm`**; adjust `plate_csink_ang = 90` if metric `M5`).
  - PCB → logo face blind holes (`H1..H5`, Gerber `Ø 2.362 mm`): User's **~7 mm** fine-thread socket-head screws (`1.6 mm` PCB → `~5.4 mm` thread engagement into the `7.8 mm` front wall, leaving `>= 0.8 mm` solid margin even directly behind the `1.6 mm` deep etched logo). **Do not FDM-print fine threads (`0.40–0.45 mm` pitch).** Instead use either:
    - **`pcb_mount_mode = "pilot"`** (default): smooth undersized pilot hole (`pcb_pilot_d = 2.10 mm` modeled — accounts for `~0.20–0.25 mm` FDM vertical-hole shrinkage so it prints at **`~1.85–1.90 mm` actual**, ideal for `#2-56` / `2.18 mm` OD screws that fit the PCB's `Ø 2.362 mm` holes with `5/64"`/`~2 mm` hex key; bump to `2.35–2.40 mm` modeled if using `M2.5`, or `1.95 mm` for `M2`). Self-taps or hand-taps cleanly in PETG.
    - **`pcb_mount_mode = "insert"`**: short heat-set brass threaded inserts (`Ø 3.2 mm` default hole for `M2`/`#2-56` inserts — check your insert vendor spec) for maximum durability across repeated teardowns.
