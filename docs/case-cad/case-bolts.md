# Case & PCB Fastener Reference

Reference guide for ordering replacement stainless steel fasteners matching the existing Inside Ride e-Motion anodized backing plate and `irt-case-v2-behind-plate.scad` (`stl/v2/`).

---

## 1. Case-to-Backing-Plate Bolts (Qty 4)

Reference photos: [`case-bolt-profile.jpg`](case-bolt-profile.jpg), [`case-bolt-profile-flush.jpg`](case-bolt-profile-flush.jpg), [`bolt-taper-profile.jpg`](bolt-taper-profile.jpg).

- **Style:** **Flat-Head (Countersunk) Socket Cap Screw** (hex socket drive).
- **Material:** **18-8 (304) stainless steel** or **316 stainless steel** — replaces the original black-oxide alloy steel bolts, which rust quickly from indoor roller sweat (see [`case-bolt-profile-flush.jpg`](case-bolt-profile-flush.jpg)). **Black-oxide 18-8 stainless** (e.g., McMaster-Carr) keeps the black look without rusting.
- **Measured dimensions:** `~37.5 mm` overall length, just under `5.0 mm` thread OD, tapered flat head seated inside our `Ø 10.2 mm` / `82°` countersink (`plate_screw_d = 5.3 mm` modeled → `~5.1 mm` actual printed bore).

### Candidate Threads (Verify Against Plate Before Ordering)

| Candidate | Thread OD | Head Angle & OD | Hex Key | Length to Order | Protrusion Past `3 mm` Plate |
| --- | ---: | --- | --- | --- | --- |
| **`#10-24`** (UNC coarse) | `4.83 mm` (`0.190"`) | `82°`, `9.78 mm` (`0.385"`) | **`1/8"`** | **`1-1/2"`** (`38.1 mm`) | `~4.1 mm` (clears battery by `~1.9 mm`) |
| **`#10-32`** (UNF fine) | `4.83 mm` (`0.190"`) | `82°`, `9.78 mm` (`0.385"`) | **`1/8"`** | **`1-1/2"`** (`38.1 mm`) | `~4.1 mm` (clears battery by `~1.9 mm`) |
| **`M5 × 0.8`** (metric) | `5.00 mm` | `90°`, `10.0 mm` (ISO 10642) | **`3 mm`** | **`35 mm`** (ideal) or `40 mm` | `~1.0 mm` at `35 mm` |

### 10-Second Verification Check
1. **Imperial vs. metric:** Try a **`3 mm`** vs. **`1/8"` (`3.18 mm`)** Allen key in the head:
   - `3 mm` tight → **`M5 × 0.8`** (set `plate_csink_ang = 90` if re-exporting `front_shell.stl`).
   - `1/8"` snug → **`#10`** (matches the default `82°` countersink).
2. **Thread pitch (if `#10`):** Test the original bolt in a known `#10-24` vs. `#10-32` nut at a hardware store, or count threads across `1/2 in`: `12` threads = **`-24`**, `16` threads = **`-32`**. Never force the wrong pitch into the anodized aluminum plate threads.

---

## 2. PCB Mounting Screws (Qty 5, Optional Spares)

Reference photo: [`screw-on-printed-holes.jpg`](screw-on-printed-holes.jpg) (photo-calibrated at `71.77 px/mm` against `H2–H3 = 22.043 mm`).

- **Confirmed fastener:** **`#2-56 × 3/16"` Socket-Head Cap Screw (SHCS)** (18-8 stainless).
  - Thread major OD: `2.18 mm` (`0.086"`, photo `~2.16 mm`) — fits the PCB's `Ø 2.362 mm` `T4` holes.
  - Pitch: `56 TPI` (`0.454 mm`, photo `~0.446 mm`).
  - Head OD: `3.56 mm` (`0.140"`, photo `~3.58 mm`).
  - Total length incl. head: `6.94 mm` (`4.76 mm` shaft + `2.18 mm` head, photo `~7.0–7.3 mm`).
  - Hex key: `5/64"` (`1.98 mm` ≈ `2 mm`).
- **Printed boss fit:** `front_shell` uses `pcb_pilot_d = 2.10 mm` modeled (`~1.91 mm` actual after `~0.19 mm` FDM shrinkage) inside `Ø 5.6 mm` raised standoffs (`5.6 mm` blind depth — also clears `#2-56 × 1/4"` screws). Self-tap slowly in PETG (half-turn in, quarter-turn back if it binds).
