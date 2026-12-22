# Answers: Phase 15 — Battery Low-LED Latch Fix, Servo-Aware Sampling & Page `0x52` Sync

Recorded by Supervisor from user responses (`questions.md`).

---

### Q1 — Recovery Hysteresis Threshold
* **Answer:** **Small hysteresis (`≥ 7350 mV`, `ADC ≥ 209` = `7372 mV`).**
* **Settled by:** User
* **Effect:** Warning turns on at `≤ 7300 mV` (`ADC ≤ 206` = `7267 mV`) and clears back to healthy/green only at `≥ 7350 mV` (`ADC ≥ 209` = `7372 mV`), suppressing 1–2 count ADC jitter right at `7.30 V` while still clearing `#5680`'s `7.37 V` reading.

### Q2 — Hysteresis Scope (LED-Only vs `battery_status()` / Page `0x52`)
* **Answer:** **Apply inside `battery_status()` via an explicit prior-warning parameter.**
* **Settled by:** User
* **Effect:** Keeps `battery_status()` pure and unit-testable, and keeps the front LED and Page `0x52` (ANT+ and BLE Admin) status label strictly aligned 1:1 during recovery.

### Q3 — Optional Protocol Cleanup (`slice-02`)
* **Answer:** **Include ANT+ on-demand Page `0x52` sync in `slice-02`; keep `battery.c` `* 255` unchanged.**
* **Settled by:** Supervisor (delegated by user: "use your best judgement, if that's #1, fine")
* **Rationale:** Closing the 2-part ANT+ gap (`fec_req_queue.c` allowlist + `ant_fec.c` `dequeue_request()`) removes the up-to-15 s wait on ANT+ connect and matches existing BLE Admin parity. Leaving `* 255` untouched avoids modifying shared wire-encoding math for a cosmetic ~4.8 mV rounding difference (smaller than 1 ADC step of ~30–38 mV).

### Q4 — `BAT_CRITICAL` (`< 6 V`) Shutdown Confirmation
* **Answer:** **Do not add 2-sample confirmation in Phase 15; keep existing single-sample `< 6 V` shutdown.**
* **Settled by:** User

### Q5 — Firmware Version Bump & Release Scope
* **Answer:** **Full `2.5.1` release.**
* **Settled by:** User
* **Effect:** After both slices are implemented and verified, bump `firmware/emotion/Makefile` to `2.5.1` (`SW_REVISION_MAJ=2`, `SW_REVISION_MIN=5`, `SW_REVISION_BLD=1`), run the full `irt-firmware-release` checklist (CuTest, clean release build, debug build + restore release, `.Map`/RAM/DFU checks, hardware smoke test if `#5680` is available, `firmware/CHANGELOG.txt`, update `plans/master_plan.md` & `plans/phases/phase-15-battery-led-and-page52-sync.md`, commit & push `master`, tag `2.5.1`, publish GitHub Release with `IRT_V2_REV_A1_C_2_5_1.zip`, and verify PWA/GitHub Pages sync).
