# Open Questions: Phase 15 — Battery Low-LED Latch Fix, Servo-Aware Sampling & Page `0x52` Sync

Please answer before `slice-01` spec authoring begins. Each item reflects a genuine scope or domain trade-off not locked by [phase-15-battery-led-and-page52-sync.md](../../phases/phase-15-battery-led-and-page52-sync.md) or the current `v2.5.0` codebase.

---

### Q1 — Recovery Hysteresis Threshold
* **Category:** Technical / Domain Trade-off
* **Question:** Once `LED_BATT_LOW` (triggered at `≤ 7300 mV`, `ADC ≤ 206` = `7267 mV`) or `LED_BATT_WARN` is active, what minimum battery voltage should clear the warning back to solid green?
* **Options:**
  * **(Recommended) Small hysteresis (`≥ 7350 mV`, `ADC ≥ 209` = `7372 mV`):** Suppresses 1–2 count ADC jitter right at `7.30 V` while still clearing `#5680`'s `7.37 V` reading back to solid green.
  * **Alternative 1 — No hysteresis (`> 7300 mV`, `ADC ≥ 207` = `7305 mV`):** Simplest threshold; clears immediately at `7.305 V` (at the ~129 s sample interval, occasional flips near `7.30 V` are rare).
  * **Alternative 2 — Wide hysteresis (`≥ 7450 mV`, `ADC ≥ 212` = `7477 mV`):** Strongest anti-flicker, but keeps packs between `7.31–7.44 V` (including `#5680` at `7.37 V`) blinking red until recharged.

---

### Q2 — Hysteresis Scope (LED-Only vs `battery_status()` / Page `0x52`)
* **Category:** Technical / Domain Trade-off
* **Question:** If hysteresis is enabled (Q1), should it apply **only** to the front LED transition, or also to the reported `BAT_OK` / `BAT_LOW` status code inside `battery_status()` (transmitted on ANT+ and BLE Admin Page `0x52`)?
* **Options:**
  * **(Recommended) Apply inside `battery_status()` via an explicit prior-warning parameter (keeping the helper pure and unit-testable):** Keeps the front LED and the PWA/app Page `0x52` status label strictly aligned 1:1 during recovery, avoiding the green-vs-`Low` / red-vs-`OK` mismatch that prompted Phase 15.
  * **Alternative 1 — LED-only hysteresis:** Leaves `battery_status()` unchanged and stateless; during the deadband (`7.31–7.34 V` for small hysteresis), the app will report `OK` while the front LED remains blinking red.

---

### Q3 — Optional Protocol Cleanup (`slice-02`: ANT+ On-Demand Page `0x52` & Fractional-Volt Scaling)
* **Category:** User Intent / Scope
* **Question:** BLE IRT Admin already serves Page `0x52` on demand, whereas ANT+ FE-C drops `Req 0x52` in both `fec_req_queue.c` (`fec_req_page_is_supported()` omits `82u`) and `ant_fec.c` (`dequeue_request()` lacks `case ANT_PAGE_BATTERY_STATUS:`). Additionally, `battery.c:129` scales `fractional_volt` by `* 255` while the PWA decodes `/ 256` (~4.8 mV difference, cosmetic). What should `slice-02` include?
* **Options:**
  * **(Recommended) Include ANT+ on-demand Page `0x52` sync in `slice-02`; keep `battery.c` `* 255` unchanged:** Closes the real ANT+/BLE parity gap with minimal delta (and avoids altering shared wire-encoding math for a cosmetic ~4.8 mV rounding difference).
  * **Alternative 1 — Include both ANT+ `0x52` sync and `* 255` → `* 256` (clamped `0..255` to prevent `uint8_t` wrap) alignment in `slice-02`:** Exact scale match with ANT+ spec and PWA decoder (affects both ANT+ and BLE Admin Page `0x52`).
  * **Alternative 2 — Defer both (`slice-01` only):** Ship only the LED recovery latch fix and servo-aware sampling; ANT+ continues relying on passive `count % 61 == 0` broadcasts (up to ~15 s wait on connect).

---

### Q4 — `BAT_CRITICAL` (`< 6 V`) Shutdown Confirmation
* **Category:** Technical / Domain Trade-off
* **Question:** Should `on_battery_result()` require a second confirming `< 6 V` sample before calling `on_power_down(false)` to protect against a single spurious voltage sag?
* **Options:**
  * **(Recommended) Do not add in Phase 15 (keep existing single-sample `< 6 V` shutdown):** Servo-aware boot and runtime sampling already eliminate the primary sag trigger, and a 2-sample wait adds either ~129 s delay at a genuine `< 6 V` deep discharge or extra retry-scheduling state.
  * **Alternative 1 — Add 2-sample confirmation with a short idle retry:** Re-sample on the next idle 4 Hz tick (bounded) before powering down on a second `< 6 V` reading.
  * **Alternative 2 — Add 2-sample confirmation across consecutive periodic reads (~129 s):** Minimal state (1 flag), but delays shutdown by ~2 minutes on a genuinely depleted pack.

---

### Q5 — Firmware Version Bump & Release Scope
* **Category:** User Intent / Scope
* **Question:** Should this goal leave `firmware/emotion/Makefile` at `2.5.0` (per `firmware/AGENTS.md` default), or bump to `2.5.1` and prepare/publish a release?
* **Options:**
  * **(Recommended) Keep `Makefile` at `2.5.0` during implementation:** Implement, CuTest, and verify clean release/debug builds + `.Map` headroom without bumping version numbers, updating `CHANGELOG.txt`, tagging, or publishing.
  * **Alternative 1 — Bump `SW_REVISION_BLD` to `1` (`2.5.1`) locally only:** Build `IRT_V2_REV_A1_C_2_5_1.zip` for hardware testing without updating `CHANGELOG.txt`, tagging, or publishing.
  * **Alternative 2 — Full `2.5.1` release:** Bump to `2.5.1`, update `CHANGELOG.txt`, run `#5680` hardware smoke test, tag `2.5.1`, and publish GitHub Release.
