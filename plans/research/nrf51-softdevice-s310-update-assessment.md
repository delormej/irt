# nRF51 SoftDevice (S310) Update Assessment

**Current Stack:** S310 v2.0.1 (FWID `0x005D`, paired with nRF51 SDK 7.2)  
**Target MCU:** `nRF51422_xxAA` (16 KB RAM)  
**Recommendation:** **Stay on S310 v2.0.1.**

---

## Short Answer

Only one minor generation newer exists for this processor: **S310 v3.0.0** (FWID `0x0065`, paired with nRF5 SDK v9.0.0–v10.0.0).

There are **no known critical fixes** that justify the upgrade risk for this product. Nordic retired the nRF51 / S310 line years ago, so there are no ongoing security patches — S310 v3.0.0 is effectively the end of the line (newer SoftDevices such as S332/S340 are nRF52-only).

---

## What S310 v3.0.0 Changes vs. v2.0.1

- **Stack generation alignment:** S310 v3.0.0 corresponds to the **S110 v8.0.0 (BLE) + S210 v5.0.0 (ANT)** generation (vs. v2.0.x = S110 v7.1.0 + S210 v4.0.1). Still Bluetooth 4.1, still no LE Secure Connections, no longer ATT MTU, and no 2M PHY.
- **Incremental improvements only:** Coexistence/timeslot arbitration tuning between concurrent ANT and BLE, minor SoftDevice bug fixes, and updated nRF51 silicon-revision workarounds. *(Check the archived S310 v3.0.0 release notes PDF inside Nordic's legacy SDK 9/10 bundle before relying on any specific bugfix or Flash/RAM offset.)*
- **Security advisories:** Nordic's proprietary S310 was not one of the SweynTooth stacks (Zephyr on nRF51/nRF52 was, CVE-2020-10069), and KNOB targets Bluetooth Classic (BR/EDR), not BLE. General nRF51 SoftDevice stacks are simply frozen/EOL — upgrading to v3.0.0 does not bring modern BLE security.

---

## Why Upgrading Is Very High Risk

1. **OTA risk is much higher than an app DFU:**
   - The single-bank bootloader erases the application (`0x1D000+`) to stage the new SoftDevice and swaps it via MBR. Unlike a normal app DFU, a SoftDevice + SDK migration has far more moving parts and requires matching firmware and bootloader headers/FWIDs.
2. **Forced SDK migration (breaking API changes):**
   - S310 v3.0.0 requires migrating from nRF51 SDK 7.2 → SDK 9.0/10.0, requiring updated SoftDevice headers, bootloader compatibility checks, linker layout verification, and full ANT+ / BLE / DFU / WDT regression testing.
3. **16 KB RAM & silicon-revision tightness:**
   - The `nRF51422_xxAA` only has 16 KB RAM (792 B free today), and older field units may be Rev 2 vs. Rev 3 silicon. S310 v3.0.0's exact RAM/Flash footprint and PAN matrix would have to be verified against every hardware revision in the field before attempting an upgrade.

---

## When to Reconsider

- **Stay on S310 v2.0.1** — it is proven stable on our hardware and supports everything needed for BLE FTMS (`0x1826`) as long as the GATT database fits inside S310 v2.0.1's fixed attribute table.
- **Only reconsider S310 v3.0.0** if we hit a concrete S310 v2.0.1 blocker — specifically running out of S310's fixed internal GATT attribute table when adding FTMS (and even then, trimming `ble_cps` / `p_user_desc` attributes is far safer than an OTA SoftDevice upgrade).
- **For modern BLE features or security**, plan a hardware move to nRF52 rather than an S310 bump.
