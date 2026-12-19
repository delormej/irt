# Phase 11 — Negative `servo_offset` Support *(Bundled into Phase 9 / `v2.1.5`)*

**Status:** ✅ Complete — Bundled into [Phase 9](phase-9-remaining-fec-controls-and-simulation-ui.md) (`v2.1.5`, Audited `PASS`: [Phase 9 Audit Report](../audits/phase-9-audit.md))  
**Master Plan:** [master_plan.md](../master_plan.md)  
**Target Firmware Version:** `v2.1.5` (`MIN_NEG_SERVO_OFFSET_FW = '2.1.5'`; legacy firmware threshold is `<= v2.1.4`)  
**In Scope:**
- `firmware/emotion/` & `firmware/emotion_test/`
- `pwa/` (web app, model, validation, backup/restore, Vitest suite)
- `cli/` (`irt_cli` Python package & pytest suite)

**Strictly Out of Scope:**
- `irt_client/` (legacy Electron app)
- `irt/ant/ANT_IRT_GUI/` (legacy Windows C# GUI using commented-out `SubPages.ServoOffset = 23`)
- `irt/ant/DEMO_NET/` (legacy .NET demo)
- Commented-out legacy `IRT_MSG_SUBPAGE_SERVO_OFFSET` handler in `emotion/main.c:837-838` (covered by Phase 7 cleanup)

---

## 11.1 Problem Summary

The firmware already stores `user_profile_t.servo_offset` as a signed `int16_t` (`user_profile.h:64`, offset `16` in the `108`-byte struct) and formats it with `%i` (`user_profile.c:51`), **but negative offsets fail across the stack today**:

1. **Firmware RX decode (`ant_fec.c:713-725`):** `HandleIRTSettingsPage()` uses bit 15 of `ServoOffsetMSB` (`0x80`) as the `persist` flag and masks it off without sign-extending bit 14, turning any negative value (e.g., `-150` → `[0x6A, 0xFF]`) into a huge positive integer (`+32618`).
2. **Firmware PWM lower-bound fault (`resistance.c:197-226`, `nrf_pwm.c:38-39, 203-210`):** `resistance_position_set()` clamps `servo_pos` to `MAGNET_POSITION_MAX_RESISTANCE` (`800u`) *before* adding `servo_offset`, with no lower-bound clamp against `PWM_PULSE_MIN` (`699`). Any `servo_offset < -101` sends `< 699 µs` to `pwm_set_servo()`, returning `NRF_ERROR_INVALID_PARAM` into `APP_ERROR_CHECK()` (reboot loop). Values `< -800` underflow `uint16_t`.
3. **Firmware parked-position shift (`resistance.c:197-214`):** For `servo_pos == MAGNET_POSITION_OFF` (`2000`) and `servo_offset < 0`, `2000 + servo_offset < 2000`, so startup (`resistance_init() → resistance_level_set(0)`), `resistance_pct_set(0)`, and calibration park shift away from physical `2000` (breaking symmetry with `resistance_servo_position()`, which treats raw `2000` as parked unconditionally).
4. **PWA decode (`irt_pwa/src/ant/irtProtocol.ts:300-307`):** `decodeFecIrtSettings()` uses `readU16LE(data, 5) & 0x7fff`, decoding device TX `-150` (`0xFF6A`) as `+32618`.
5. **PWA validation & UI (`settingsValidation.ts:53-63`, `App.tsx:1885-1938`):** `SERVO_OFFSET_MIN_FEC` is `0`, `pattern="[0-9]*"` and `.replace(/\D+/g, '')` strip `-`, and `encodeFecWriteIrtSettings()` does not reject the `-1` sentinel (`0x7FFF` / `0xFFFF`).
6. **PWA model parity (`magnetServoModel.ts:216-226`):** `actualServoPosition()` neither keeps `2000` pinned at park for negative offsets nor clamps to `PWM_PULSE_MIN` (`699`).
7. **Python CLIs (`irt_pwa/cli/src/irt_cli/protocol.py:175`, `irt_cli/src/irt_cli/protocol.py:175`):** `decode_irt_settings()` reads unsigned `data[5] | (data[6] << 8)` instead of sign-extending bit 14.

## 11.2 Wire Contract (Page `0xF2`, `FEC_IRTSettingsPage`)

- **No `PROFILE_VERSION` bump and no flash ABI change:** `user_profile_t` stays `108` bytes with `servo_offset` (`int16_t`) at offset `16`.
- **RX (client → firmware, bytes 5–6):** Bit 15 (`ServoOffsetMSB & 0x80`) stays the `persist` flag; bits `14..0` carry a **15-bit signed two's-complement** value (`-16384..+16383`), sign-extended from bit 14 → bit 15.
  - Example: `-150` encodes to `0x7F6A` (`persist=0`: `[0x6A, 0x7F]`) or `0xFF6A` (`persist=1`: `[0x6A, 0xFF]`).
- **TX (firmware → client, bytes 5–6):** `IRTSettingsPage_Send()` (`ant_fec.c:404-421`) already sends raw 16-bit signed `int16_t` two's complement (no TX wire change required). For every valid value in `[-16384, +16383]`, bit 15 equals bit 14, so the same 15-bit sign-extending decoder handles both device TX and client write buffers regardless of `persist`.
- **Reserved sentinel `-1` (`0x7FFF` / `0xFFFF`):** Both `0x7FFF` (`persist=0`) and `0xFFFF` (`persist=1`) are reserved as "omit / invalid / do not update" on the wire (`ant_fec.c:719-725`), and `0xFFFF` (`-1`) is also the erased-flash sentinel in `user_profile.c:173-177`. **Keep the `user_profile.c` guard intact and disallow `-1` across firmware and clients.**

> **Critical Rollout Hazard (`<= v2.1.1`):** Firmware `<= v2.1.1` masks bit 15 without sign-extending bit 14. Writing `-150` (`[0x6A, 0xFF]`) to an un-upgraded roller silently stores **`+32618`** in flash, and any offset `< -101` risks `APP_ERROR_CHECK` faults at max resistance. All PWA write paths must gate negative offsets on connected firmware version (see §11.5).

## 11.3 Decisions to Lock Before Coding

1. **Lower offset bound (`SERVO_OFFSET_MIN_FEC`):** Recommend **`-200`** (matches `ServoModelExplorerView.tsx:2301` and covers historical `-150` tests in `20141022_Level1-6.xlsx`) with a non-blocking UI clipping warning below `-101` (`MAGNET_POSITION_MAX_RESISTANCE 800 - PWM_PULSE_MIN 699 = 101`). Alternative: strict `-101` for zero max-resistance clipping. Firmware bounds: `[-500, 500]` (excluding `-1`) or matching `[-200, 500]`.
2. **Parked position `MAGNET_POSITION_OFF` (`2000`) when `servo_offset < 0`:**
   - **Option A (Recommended):** Keep `2000` fixed as physical park regardless of `servo_offset` (preserves startup, `resistance_pct_set(0)`, calibration park, and `resistance_servo_position()` symmetry with max clearance).
   - **Option B:** Allow `2000` to shift to `2000 + servo_offset` (only if a servo's mechanical open stop sits below `2000` and stalls there).

## 11.4 Firmware Implementation Plan (`irt/firmware/emotion/` & `emotion_test/`)

1. **Expose PWM limits (`nrf_pwm.h` / `nrf_pwm.c`):** Move `PWM_PULSE_MIN` (`699u`) and `PWM_PULSE_MAX` (`2107u`) from `nrf_pwm.c:38-39` into `nrf_pwm.h` as the single source of truth.
2. **Add host-testable decode helper (`emotion/libraries/irt_settings_codec.h`):** Pure header (`<stdbool.h>`, `<stdint.h>`) with no SoftDevice dependency (auto-included by `emotion_test/makefile` with zero Makefile changes):
   - Define `IRT_SERVO_OFFSET_MIN` (`-500` or `-200`) and `IRT_SERVO_OFFSET_MAX` (`500`).
   - `static inline bool irt_settings_decode_servo_offset(uint8_t lsb, uint8_t msb, bool *p_persist, int16_t *p_offset)`:
     - Always writes `*p_persist = (msb & 0x80u) != 0u;` first (so `drag`/`rr`-only writes still honor `persist`).
     - Extracts `uint16_t raw = (uint16_t)(((uint16_t)(msb & 0x7Fu) << 8) | (uint16_t)lsb);`.
     - Returns `false` if `raw == 0x7FFFu` (omitted/invalid sentinel, including `-1`).
     - Sign-extends bit 14: `int16_t val = (int16_t)((raw & 0x4000u) ? (raw | 0x8000u) : raw);`.
     - Returns `false` if `val < IRT_SERVO_OFFSET_MIN || val > IRT_SERVO_OFFSET_MAX`.
     - Writes `*p_offset = val;` and returns `true`.
3. **Wire helper into `HandleIRTSettingsPage()` (`ant_fec.c:713-725`):** Replace the inline bit-masking block with `irt_settings_decode_servo_offset(...)`; only set `mp_user_profile->servo_offset` and `dirty = true` when it returns `true` and the value changed.
4. **Harden `resistance_position_set()` (`resistance.c:174-235`):**
   - Compute `int32_t actual = (int32_t)servo_pos + (int32_t)mp_user_profile->servo_offset;` to prevent `uint16_t` wraparound.
   - Under Option A: if `servo_pos == MAGNET_POSITION_OFF`, set `actual_servo_pos = MAGNET_POSITION_OFF;` directly.
   - Preserve existing upper-bound guard: else if `servo_pos != MAGNET_POSITION_MIN_RESISTANCE && actual > (int32_t)MAGNET_POSITION_OFF`, set both `servo_pos` and `actual_servo_pos` to `MAGNET_POSITION_OFF`.
   - Else clamp `servo_pos` up to `MAGNET_POSITION_MAX_RESISTANCE` (`800u`), recompute `actual`, and if `actual < (int32_t)PWM_PULSE_MIN`:
     - Clamp `actual = (int32_t)PWM_PULSE_MIN;`.
     - **Back-calculate logical `servo_pos = (uint16_t)(actual - (int32_t)mp_user_profile->servo_offset)`** (clamped `<= MAGNET_POSITION_OFF`). Without this, `servo_offset = -150` + request `800` commands `699`, `resistance_servo_position()` reads back `849`, and repeated calls see `|800 - 849| = 49 > MIN_THRESHOLD_MOVE (2)`—re-issuing PWM writes and resetting `m_servo_ramping` / the PM averaging window every cycle.
   - Clamp `actual` defensively to `<= (int32_t)PWM_PULSE_MAX` before casting to `uint16_t actual_servo_pos`.
5. **Harden `resistance_servo_position()` (`resistance.c:152-159`):** Compute `int32_t user_pos = (int32_t)raw_servo_position - (int32_t)mp_user_profile->servo_offset;` and clamp to `[0, MAGNET_POSITION_OFF]` before casting to `uint16_t` (prevents `> 2000` on negative offsets and underflow on large positive offsets).
6. **Keep untouched:** `user_profile.c:173-177` (`-1` → `0` erased-flash guard), `calibration.c` (`hold_servo(MAGNET_POSITION_OFF)` parks at `2000` automatically under Option A), and `main.c:837-838`.
7. **Host unit tests (`emotion_test/`):**
   - `services/test_ant_fec.c`: test `irt_settings_decode_servo_offset()` across `0`, `+120`, `+500`, `-2`, `-101`, `-150`, `-200` (with `persist=0` and `persist=1`), sentinel rejection (`0x7FFF` / `0xFFFF` preserving `p_persist`), and out-of-range rejection (`-16384`, `< min`, `> max`).
   - `libraries/test_resistance.c`: enforce `[PWM_PULSE_MIN, PWM_PULSE_MAX]` in the `pwm_set_servo()` stub (return `NRF_ERROR_INVALID_PARAM` and fail test if `app_error_handler()` fires). Add tests for:
     - `servo_offset = -50`: startup parks at `2000`, `1600 → 1550`, `1100 → 1050`, `800 → 750`, round-trip readback.
     - `servo_offset = -150`: startup parks at `2000`, `1100 → 950`, `800 → 699` (clamped, no fault), `resistance_servo_position()` returns `849`, repeated `resistance_position_set(800, 0)` does **not** increment `s_pwm_set_count`.
     - `servo_offset = -150`: ERG smoothing bypass (easier move sets `smooth_steps = 0`, harder keeps smoothing).
     - Extreme negative offset (`-900`): no `uint16_t` wraparound or error handler invocation.
     - `resistance_servo_position()` clamps `raw=1950, offset=-100 → 2000` and `raw=700, offset=+800 → 0`.

## 11.5 PWA Implementation Plan & Edge Scenarios (`irt_pwa/`)

1. **Protocol codec (`src/ant/irtProtocol.ts`):**
   - Add `PWM_PULSE_MIN: 699` and `PWM_PULSE_MAX: 2107` to `SERVO_LIMITS` (`lines 82-86`).
   - Add `readS15LE(b, offset)` (`const raw = readU16LE(b, offset) & 0x7fff; return raw & 0x4000 ? raw - 0x8000 : raw;`) and use it in `decodeFecIrtSettings()` (`lines 300-307`).
   - In `encodeFecWriteIrtSettings()` (`lines 733-768`): throw `RangeError` when `opts.servoOffset !== undefined` and the value is non-finite, non-integer, `=== -1` (reserved sentinel), or outside allowed signed bounds. Keep `(o & 0x7fff)` + byte 6 `0x80` persist bit packing.
   - Add a semver helper `supportsNegativeServoOffset(swRevision?: string): boolean` comparing connected firmware `swRevision` against `MIN_NEG_SERVO_OFFSET_FW` (handle both 2-part `"major.minor"` from `supplemental === 0xff` and 3-part `"major.minor.patch"` per `decodeProductInfo()` at `irtProtocol.ts:271`; treat missing/malformed strings as `false`).
2. **Validation (`src/ant/settingsValidation.ts:53-63`):**
   - Change `SERVO_OFFSET_MIN_FEC` from `0` to `-200` (or `-101` per §11.3).
   - Reject `-1` explicitly with `'-1 is reserved; use -2 or 0'`.
   - Keep `allowEmpty = true` on `0xF2` writes so leaving the field blank sends `0xFFFF`/`0x7FFF` (preserving existing on-device `servo_offset`).
3. **UI input & slider (`src/App.tsx:1885-1938`):**
   - Replace `pattern="[0-9]*"` and `e.target.value.replace(/\D+/g, '')` (which strips `-`) with either `type="number" min={SERVO_OFFSET_MIN_FEC} max={SERVO_OFFSET_MAX} step={1}` (matching `gapOffset` at `App.tsx:2153-2164`) or `type="text"` with `pattern="-?[0-9]*"` and leading-minus sanitizer `e.target.value.replace(/[^0-9-]/g, '').replace(/(?!^)-/g, '')`.
   - Slider `onChange`: skip `-1` when dragging (if `next === -1`, snap to `0` when moving up from `< -1`, or `-2` when moving down from `>= 0`).
   - Show a non-blocking warning when valid `servoOffset < -101` indicating max resistance clips at `699 µs` (`min user pos ≈ ${699 - Number(servoOffset)}`).
   - Verify `App.tsx:1931` (`servoOffset.trim() ? Number(servoOffset) : undefined`) handles `"-150"`, `"0"`, and `""` cleanly, and `clampSliderValue()` (`App.tsx:209-215`) handles negative `min`.
4. **PWA Edge Scenarios to Handle Explicitly:**
   - **Connected firmware `<= v2.1.1` (fail-closed gate across ALL write paths):**
     - `App.tsx` `Write 0xF2`: when `servoOffset` parses to `< 0` and `!supportsNegativeServoOffset(ant.productInfo?.swRevision)`, show inline error (e.g., `"Firmware <= 2.1.1 does not support negative servo offsets; update firmware or enter >= 0"`) and disable `Write 0xF2`.
     - `useAntDevice.ts` `writeFecSettings()` (`lines 1416-1441`): enforce the same version check inside the action so programmatic callers cannot bypass the UI.
     - `useAntDevice.ts` `restoreSettingsBackup()` (`lines 1494-1526`): validate `backup.fec.irtSettings.servoOffset` **before sending step 1** so a backup with a negative offset (or `-1` / out-of-range) aborts cleanly without partially restoring `0x37` / `0xF3` or writing `+32618` to a `<= v2.1.1` roller. (Enforce against the **connected target device's** `swRevision`, not the backup file's `firmware` metadata.)
     - `drag`/`rr`-only writes (`servoOffset === undefined` → `0xFFFF`/`0x7FFF`) must **remain allowed** on `<= v2.1.1` rollers.
   - **Page `0x51` / `0xF2` arrival race & reconnect across devices:**
     - If `ant.fecSettings` (Page `0xF2`) arrives before `ant.productInfo` (Page `0x51`), fail closed for negative writes (`"Waiting for firmware version (Page 0x51)..."`) while still allowing `>= 0` and blank/omit writes.
     - Re-evaluate the gate live against the currently connected roller so disconnecting a newer roller and connecting a `<= v2.1.1` roller immediately re-blocks negative writes.
   - **Corrupted / previously miswritten `<= v2.1.1` value (`+32618`):**
     - If a device already stored `+32618` from an older client/firmware bug, `validateServoOffset('32618')` marks it invalid so `Write 0xF2` won't echo garbage back; users can either clear the field to update `drag`/`rr` only, or enter `0` (or a valid offset) to repair it.
     - In `ServoModelExplorerView.tsx:1690` (`handleLoadConnectedSettings`), clamp or warn if `fecSettings.servoOffset` is outside `[-200, 450]` so extreme/corrupt values don't skew the explorer readout.
   - **Sentinel & partial input edge cases:**
     - Mid-edit `"-"` fails `Number.isFinite` and disables `Write 0xF2`.
     - Decimal `"-12.5"` fails `integer: true`.
     - If `decodeFecIrtSettings()` ever receives raw sentinel `0xFFFF` / `0x7FFF`, it decodes to `-1`, which `validateServoOffset()` immediately flags as reserved (`-1 is reserved; use -2 or 0`) rather than silently echoing it back.
     - Backup JSON containing `servoOffset: -1` fails loudly via `encodeFecWriteIrtSettings()` / pre-flight check.
5. **Model parity & reference docs:**
   - `src/model/magnetServoModel.ts:20, 216-226`: add `PWM_PULSE_MIN: SERVO_LIMITS.PWM_PULSE_MIN` to `MODEL_CONSTANTS`; update `actualServoPosition()` to keep `SERVO_PARKED_OFF` (`2000`) fixed at `2000` (Option A) and clamp the lower bound to `PWM_PULSE_MIN` (`699`).
   - `src/components/ServoModelExplorerView.tsx`: sign formatting already works for negative values; add an optional clipping note when `settings.servoOffset < -101` (offline explorer stays unlocked regardless of connected firmware version).
   - `src/components/SettingsReferenceCard.tsx:43`: update `defaultUnit` to `'-200–500 (whole number, -1 reserved, default 0)'`.
6. **PWA Vitest coverage:**
   - `src/ant/protocol.test.ts`: round-trip `-2`, `-101`, `-150`, `-200` with `persist=true`/`false`; decode raw device TX bytes `[0x6A, 0xFF]` → `-150` (not `32618`); assert `encodeFecWriteIrtSettings({ servoOffset: -1, persist: true })` throws `RangeError`; test `supportsNegativeServoOffset()` on `undefined`, `"1.15.7"`, `"2.0"`, `"2.1.1"`, `"2.1.2"`, `"2.2"`, `"invalid"`.
   - `src/ant/settingsValidation.test.ts`: verify `-2`, `-101`, `-150`, `-200` pass; `-1`, `-201`, `'-'`, `'-12.5'` fail.
   - `src/model/magnetServoModel.test.ts`: verify `actualServoPosition(2000, -150) === 2000`, `actualServoPosition(1100, -150) === 950`, `actualServoPosition(800, -150) === 699`.
   - `useAntDevice` / backup tests: verify negative `servoOffset` round-trips through `buildSettingsBackup` / `parseSettingsBackup` / `formatBackupSummary`; verify `writeFecSettings` and `restoreSettingsBackup` reject negative `servoOffset` on `<= 2.1.1` and `null` `swRevision` without sending step 1, while allowing `servoOffset: undefined` (`drag`/`rr`-only) writes.

## 11.6 Python CLI Implementation Plan (`irt_pwa/cli/` & `irt_cli/`)

Both Python CLI packages share the same unsigned decode bug and are **in scope**:
- Update `decode_irt_settings()` in both `irt_pwa/cli/src/irt_cli/protocol.py:169-177` and `irt_cli/src/irt_cli/protocol.py:169-177` to mask `0x7FFF` and sign-extend bit 14:
  ```python
  raw_offset = (data[5] | (data[6] << 8)) & 0x7FFF
  servo_offset = raw_offset - 0x8000 if (raw_offset & 0x4000) else raw_offset
  ```
- Add negative-offset test cases (`-2`, `-150`, `-200`, plus `persist`-bit-set payload check) in both `irt_pwa/cli/tests/test_protocol.py` and `irt_cli/tests/test_protocol.py`.

## 11.7 Verification & Rollout Sequence

1. **Firmware:** From `irt/firmware/`, run `./docker-build.sh test` and `./docker-build.sh`; confirm RAM headroom (`__StackLimit - __HeapLimit`) in `emotion/_build/*.Map`.
2. **PWA:** From `irt_pwa/`, run `npm test` and `npm run build`.
3. **Python CLIs:** Run `uv run pytest` (or `pytest`) in both `irt_pwa/cli/` and `irt_cli/`.
4. **Bench verification (after flashing upgraded firmware):**
   - Confirm startup parks at physical `2000` with persisted `-50` and `-150`.
   - Write `-150` with `persist=true`; verify `0xF2` readback reports `-150` before and after power cycle.
   - Write a `drag`/`rr`-only update (omitting `servoOffset` → `0xFFFF`/`0x7FFF`) and verify `-150` is preserved.
   - Command `servo = 800` at `servo_offset = -150`; verify zero resets (`Page 0xF4` `bootCount` / `lastErrorCode` unchanged) and `Page 0xF1` settles steadily at `849` without oscillating.
   - Connect a roller running `<= v2.1.1` (and test pre-`0x51` arrival state) to confirm `irt_pwa` blocks negative writes in both `Write 0xF2` and backup restore, while still allowing `drag`/`rr`-only writes.
