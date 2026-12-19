# Phase 6 — Product Owner Clarification Questions

Before locking `plans/active/phase-6-spindown/spec.md`, please confirm these 3 scope/behavior choices (reply with e.g. `defaults` or `1A, 2A, 3A`):

---

## Q1 — On-Device Calibration Modes (`F_rr` vs. `k_gap`)
- **Category:** `User Intent / Scope`
- **Question:** Standard ANT+ FE-C Page `0x01` (`Byte 1 = 0x80`) exposes only one spin-down request bit. Which calibration mode(s) should Phase 6 (`v2.1.0`) support on-device?
- **Options:**
  - **A (Recommended):** **Mag-OFF `F_rr` on standard FE-C Page `0x01` (`0x80`) + explicit Mag-ON `k_gap` mode.** Any standard FE-C controller (Zwift, Garmin, `irt_pwa`) triggers a Mag-OFF (`servo = 2000`) spin-down to fit and persist `ca_rr` (`F_rr`). An explicit IRT vendor trigger (Page `0xF0` command) runs a Mag-ON (`servo = 1100`, thermally compensated with live `m_drum_delta_t`) spin-down through the same energy-balance engine to fit and persist `ca_mag_factors.gap_offset` (`k_gap`).
  - **B (Alternative):** **Mag-OFF `F_rr` only.** Standard FE-C `0x01` (`0x80`) fits and persists `ca_rr` (`F_rr`) only; defer on-device `k_gap` spin-down (since `k_gap` is a one-time per-unit constant that assumes zeroed `servo_offset` and is already writable via `irt_pwa` Page `0xF0` subpage `32`).

---

## Q2 — `irt_pwa` Client Support in Phase 6
- **Category:** `User Intent / Scope`
- **Question:** `irt_pwa` currently has no ANT+ FE-C Page `0x01`/`0x02` codec or spin-down UI. Should Phase 6 include `irt_pwa` support alongside `v2.1.0` firmware?
- **Options:**
  - **A (Recommended):** **Firmware (`v2.1.0`) + minimal `irt_pwa` Spin-Down UI.** Add FE-C Page `0x01`/`0x02` codec, a guided Spin-Down Calibration card (trigger, live speed/conditions/result readout, and `k_gap` trigger if Q1=A), and Vitest tests in `irt_pwa` for immediate end-to-end verification alongside Zwift/Garmin.
  - **B (Alternative):** **Firmware-only (`v2.1.0` + CuTest host suite).** Verify end-to-end using external FE-C controllers (Zwift / Garmin) and defer `irt_pwa` Page `0x01`/`0x02` UI to a follow-up.

---

## Q3 — Tire Warmup & FE-C Page `0x02` `Temperature Condition`
- **Category:** `Technical / Domain Trade-off`
- **Question:** The NCT75 PCB sensor stays flat near ambient (`~20 °C`) during rides, while tire rolling resistance drops `4–13%` over the first ~5 min (`τ ≈ 1.7 min`). How should firmware handle warmup and FE-C Page `0x02` `Temperature Condition`?
- **Options:**
  - **A (Recommended):** **Always report `Temperature OK (0b10)` (non-blocking, rider-managed warmup).** Firmware never delays or blocks spin-down (ensuring smooth Zwift/Garmin compatibility and quick testing); `irt_pwa` shows a 5–10 min tire warmup reminder before starting.
  - **B (Alternative):** **Advisory 5-minute moving-time indicator (non-blocking).** Track cumulative moving time (`v > 2 m/s`) since boot; report `Too Low (0b01)` until `300 s`, then `OK (0b10)`, while still permitting coastdown capture if the rider reaches target speed early.
  - **C (Alternative):** **Strict 5-minute warmup gate.** Hold `Too Low (0b01)` and refuse coastdown capture until `300 s` of cumulative moving time since boot has elapsed.
