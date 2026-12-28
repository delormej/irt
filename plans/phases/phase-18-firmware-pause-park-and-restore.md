# Phase 18 — Global Firmware Pause/Resume Lockout, Remote Pause/Reset & Mode-Aware Arrows

**Status:** 🧪 Implemented & Audited `PASS` *(target `v2.9.0`; pending hardware smoke test & release bump)*  
**Target Firmware:** `firmware/emotion/` (nRF51, S310 v2.0.1)  
**Companion Work:** Native firmware pause (`>= 2.9.0`) + legacy park-and-restore fallback (`< 2.9.0`) implemented in `pwa/src/hooks/useTrainerDevice.ts`, plus `irt pause` / `irt resume` in `cli/`.

---

## 1. Problem Statement

Auditing the live `v2.6.x` pause/resume and remote-control paths revealed six gaps:

1. **BLE FTMS Pause (`0x2AD9` Op `0x08`, param `0x02` Pause) does not park the servo to `2000` (`MAGNET_POSITION_OFF`) immediately:**
   - `on_ftms_command()` (`firmware/emotion/main.c:1072-1080`) sets `m_forced_pause = true`, `m_ble_forced_pause = true`, and `fe_state = FE_FINISHED_PAUSED`, but neither stops `m_adjust_timer_id` nor calls `resistance_position_set(MAGNET_POSITION_OFF, 0)`.
   - The servo remains engaged until the next `resistance_adjust()` tick fires — **only if `speed_mps < 1.0f`** — and even then only moves to **`MAGNET_POSITION_MIN_RESISTANCE` (`1600`)**, not **`2000`** (`firmware/emotion/libraries/resistance.c:622-636`).
2. **Standard & Basic (`RESISTANCE_SET_PERCENT`) modes never pause or resume:**
   - `m_adjust_timer_id` is stopped in Standard/Percent modes, so FTMS Pause leaves the magnet engaged.
   - `resistance_resume()` (`resistance.c:773-780`) only handles `RESISTANCE_SET_ERG` and `RESISTANCE_SET_SIM`.
   - `m_resistance_state` does not retain the exact pre-pause servo position for Standard or Percent modes.
3. **Physical ANT+ remote middle button (`toggle_resistance_mode()`, `main.c:354-391`) mixes mode toggling with pause and has no Reset:**
   - Short-press Middle switches `STANDARD` → `ERG`, and from other modes calls `on_resistance_off()` (overwriting mode to Standard `0`) and pauses; pressing again unconditionally forces `ERG`.
   - Because the hardware remote only has a single Middle button event (`ANT_CTRL_BUTTON_MIDDLE`, no separate Resume button), pressing it a **2nd time while paused** should perform a clean **Reset** (returning to `Ready` / level `0` / `2000`, unlocked), while explicit Resume lives on surfaces that have a Resume command (3P BLE app, PWA BLE, PWA ANT+).
4. **Pause is NOT a global lockout (comment vs. behavior mismatch on `m_forced_pause`):**
   - `main.c:385` states *"Put device into PAUSED mode, where no other resistance commands will be accepted until unpaused"*, but neither `on_set_resistance()` (`main.c:932-1007`) nor `on_ftms_command()` (`main.c:1009-1101`) checks `m_forced_pause`.
   - Basic / Standard / Servo position commands immediately move the servo while paused; ERG / SIM commands overwrite the stored target/mode while paused.
5. **Remote Long-Hold Middle & Up/Down arrows don't cover Basic (`%`) or SIM modes:**
   - `ANT_CTRL_BUTTON_LONG_MIDDLE` (`main.c:784-791`) currently launches Mag-OFF spin-down calibration instead of switching to Basic resistance mode.
   - `resistance_step()` (`resistance.c:787-871`) only implements `STANDARD` and `ERG` — `RESISTANCE_SET_PERCENT` (Basic) and `RESISTANCE_SET_SIM` (grade) fall through to `default: break;`.
   - `resistance_step()`'s `ERG` branch also has an existing overflow/typo bug (`resistance.c:833` uses `int8_t step` already summed against `UINT8_MAX`, and `resistance.c:855` assigns local `step` instead of `m_resistance_state.adjust_pct`).
6. **PWA Pause button never triggers firmware Pause on either transport:**
   - `useTrainerDevice.ts:600-618` only sets local React state `pwaPaused = true` and sends `setBasicResistance(0)`. It never invokes `ble.pauseTrainer()` (`0x08:0x02`), and ANT+ has no pause subpage yet.

---

## 2. Design Goals & Unified Control Model

### 2.1 Controls by Surface

| Surface | Pause | Resume | Reset |
| :--- | :--- | :--- | :--- |
| **3P BLE FTMS App** (Zwift, TR, etc.) | FTMS `0x2AD9` Op `0x08:0x02` | FTMS `0x2AD9` Op `0x07` | FTMS `0x2AD9` Op `0x01` |
| **PWA — BLE Mode** | FTMS `0x2AD9` Op `0x08:0x02` | FTMS `0x2AD9` Op `0x07` | FTMS `0x2AD9` Op `0x01` |
| **PWA — ANT+ Mode** | `0xF0:0x67:0x24` value `0x01` | `0xF0:0x67:0x24` value `0x00` | *(Stop / Resume+0%; no FE-C Reset opcode)* |
| **ANT+ Remote Control** | Short-press **Middle** *(when active)* | *(no Resume button on remote)* | Short-press **Middle** *(2nd press, when paused)* |

*(Explicit `0x01`/`0x00` values are used on `0xF0:0x67:0x24` instead of a toggle opcode so ANT+ acknowledged retries cannot accidentally double-toggle pause state.)*

### 2.2 ANT+ Remote Button Mapping (Revised)

| Button | Active *(Not Paused)* | Paused |
| :--- | :--- | :--- |
| **Middle (short)** | **Pause** — immediate park to `2000`, stop adjust timer, global lockout (`m_forced_pause = true`). Saves current mode/target so an app/PWA Resume can still restore it if used. | **Reset** — clears pause lockout & snapshot, `fe_state = FE_READY`, Standard level `0` (`2000`). Emits FTMS `Reset` (`0x01`). Subsequent ANT+/BLE commands work normally. |
| **Middle (long hold)** | Switch to **Basic resistance** mode (`RESISTANCE_SET_PERCENT`). *(No special remote lock: any later ANT+/BLE command takes over normally. Spin-down calibration remains available in PWA & CLI.)* | Ignored *(or confirm if long-hold should exit pause into Basic)*. |
| **Up / Down (short & long)** | Adjust active mode:<br>• **Basic (`%`):** Basic resistance % up/down *(new)*<br>• **Standard:** level up/down *(existing: `±1` / max or `0`)*<br>• **ERG:** ERG target adjustment up/down *(existing: `±1%` / `±10%` of target)*<br>• **SIM:** SIM grade % up/down *(new)* | **Ignored** (strict pause lockout). |

*(No special "remote ownership" mode: outside of Pause, pressing any hardware remote button simply mutates the current resistance state/mode — any subsequent ANT+ or BLE command works as it normally would and overrides it.)*

### 2.3 Core Guarantees
- **Immediate, unconditional park to `2000` (`MAGNET_POSITION_OFF`)** on Pause from any surface, regardless of wheel speed. Adjust timer stops immediately.
- **Strict global lockout while paused (`m_forced_pause == true`):**
  - **All** incoming resistance/mode/servo commands are **ignored** (neither moving the servo nor overwriting the saved mode/target):
    - ANT+ FE-C / Admin: Basic (`0x30`), Target Power (`0x31`), Wind (`0x32`), Track (`0x33`), Servo Position (`0xF0:0x61`).
    - BLE FTMS: Target Resistance (`0x04`), Target Power (`0x05`), Indoor Bike Sim (`0x11`).
    - ANT+ Remote: Up / Down / Long-Up / Long-Down buttons.
  - Pedaling (`speed_mps > 1.0f`) does **not** auto-unpause and does **not** pull the servo back in.
  - Dropping below `1.0f m/s` does **not** move the servo from `2000` to `1600`.
- **Resume (app/PWA surfaces):** FTMS `0x07` or ANT+/Admin `0xF0:0x67:0x24:0x00` unpauses regardless of which surface initiated the pause and restores the **exact** pre-pause mode & target (`ERG`, `SIM`, `PERCENT`, or `STANDARD`).
- **Idempotent Pause (app/PWA surfaces):** Sending Pause (`0x08:0x02` or `0xF0:0x67:0x24:0x01`) while already paused is a no-op and never overwrites `saved_servo_pos` with `2000`.
- **Stop & Reset act normally (clear pause lockout):**
  - **Reset** (FTMS `0x01`, or 2nd short-press of remote **Middle** while paused): clears `m_forced_pause`, `m_ble_forced_pause`, and pause snapshot; sets `fe_state = FE_READY`; calls `resistance_level_set(0)` (`2000`, Standard `0`); notifies FTMS `Reset` (`0x01`). Subsequent ANT+/BLE commands work normally.
  - **Stop** (FTMS `0x08:0x01`): clears `m_forced_pause`, `m_ble_forced_pause`, and pause snapshot; sets `fe_state = FE_FINISHED_PAUSED`; calls `resistance_level_set(0)` (`2000`, Standard `0`); notifies FTMS `Stopped` (`0x02:0x01`). Subsequent Resume does not restore old target, and new ANT+/BLE commands work normally.
- **Spin-down calibration stays allowed while paused:** Starting Mag-OFF/Mag-ON spin-down via app/PWA (`0x13` or `0xF0:0x68`) clears pause flags/snapshot and takes ownership of the servo as usual, exiting cleanly to `Ready`, Standard `0`, `2000`.
- **BLE disconnect safety:** `on_ble_disconnected()` releases pause **only** if `m_ble_forced_pause == true` (resuming if paused over BLE so an app crash cannot leave the roller stranded locked out), while leaving an ANT+ remote / ANT+ PWA pause untouched.
- **Cross-surface status notifications:**
  - Entering pause from **any** surface emits `ble_ant_ftms_notify_stop_pause(BLE_FTMS_STOP_PAUSE_PAUSE)`.
  - Resuming from **any** surface emits `ble_ant_ftms_notify_start_resume()` + `notify_ftms_resistance_state()`.
  - Remote 2nd-press Reset (or FTMS Reset) emits `BLE_FTMS_STATUS_RESET` (`0x01`).
  - ANT+ FE-C Page `0x10` reports `fe_state == FE_FINISHED_PAUSED` (`4`) immediately when paused (even while `speed_mps > 1.0f`).
- **Zero ABI / flash layout changes:** RAM-only pause state inside `resistance.c`; 108 B `user_profile_t` untouched.

---

## 3. State Transition Table

| Current State | Event / Input | Next State | Servo & Mode Behavior |
| :--- | :--- | :--- | :--- |
| **Active** *(ERG / SIM / Basic `%` / Standard)* | **Pause** — app/PWA (`0x08:0x02` or `0xF0:0x67:0x24:0x01`) or remote **Middle (short)** | **Paused** | Save `saved_servo_pos` (mode + ERG/SIM params remain untouched); stop adjust timer; park immediately to **`2000`**; set `m_forced_pause = true` (`m_ble_forced_pause = true` only if BLE); `fe_state = FE_FINISHED_PAUSED`; notify FTMS `Paused` |
| **Active** *(not paused)* | Remote **Middle (long hold)** | **Active** *(Basic `%`)* | Switch to `RESISTANCE_SET_PERCENT` (starting value TBD — see Open Confirmations); stop adjust timer. No special lockout: any later ANT+/BLE command takes over normally |
| **Active** *(not paused)* | Remote **Up / Down** *(short or long)* | **Active** | Step current mode: Basic `%` *(new)*, Standard level, ERG target, or SIM grade *(new)*; notify FTMS resistance state. No special lockout: any later ANT+/BLE command takes over normally |
| **Active** *(not paused)* | Any ANT+/BLE resistance cmd | **Active** | Normal behavior (overrides any prior remote button press or mode switch) |
| **Paused** | **Pause** again — app/PWA (`0x08:0x02` or `0xF0:0x67:0x24:0x01`) | **Paused** | No-op (idempotent; keep original saved mode/position) |
| **Paused** | **Middle (short)** — 2nd press on ANT+ remote | **Ready** *(unlocked, level `0`)* | **Reset:** clear `m_forced_pause`, `m_ble_forced_pause`, `m_pause_state.active`; `fe_state = FE_READY`; `resistance_level_set(0)` (parks at `2000`, Standard `0`); notify FTMS `Reset` (`0x01`). Any later ANT+/BLE command works normally |
| **Paused** | **Resume** — app/PWA (`0x07` or `0xF0:0x67:0x24:0x00`) | **Active** *(or `Ready` if stopped)* | Clear pause flags & snapshot; `fe_state = (speed > 1.0 ? FE_IN_USE : FE_READY)`; restore exact saved mode/target (`ERG`/`SIM`/`PERCENT`/`STANDARD`); restart adjust timer for ERG/SIM; notify FTMS `Started/Resumed` + resistance state |
| **Paused** | Any resistance cmd *(ANT+ `0x30/0x31/0x32/0x33/0xF0:0x61`, FTMS `0x04/0x05/0x11`, remote Up/Down)* | **Paused** | **Ignored.** Servo stays at `2000`; saved mode/target untouched |
| **Paused** | Speed changes *(`< 1.0` or `> 1.0 m/s`)* | **Paused** | Ignored. Servo stays at `2000` (does **not** move to `1600`, does **not** auto-resume) |
| **Paused** *(BLE-origin)* | BLE disconnect | **Active** *(or `Ready` if stopped)* | Clear `m_ble_forced_pause` & `m_forced_pause`; call `resistance_resume()` so ANT+ isn't stranded locked out |
| **Paused** *(ANT+/remote-origin)* | BLE disconnect | **Paused** | No change (`m_ble_forced_pause == false`). Remains paused until Reset/Resume |
| **Active** or **Paused** | **Stop** (`0x08:0x01`) | **Stopped** *(unlocked, level `0`)* | Clear `m_forced_pause`, `m_ble_forced_pause`, `m_pause_state.active`; `resistance_level_set(0)` (parks at `2000`, Standard `0`); `fe_state = FE_FINISHED_PAUSED`; notify FTMS `Stopped`. Subsequent Resume won't restore old target; new ANT+/BLE commands work normally |
| **Active** or **Paused** | **Reset** (`0x01`) | **Ready** *(unlocked, level `0`)* | Clear `m_forced_pause`, `m_ble_forced_pause`, `m_pause_state.active`; `resistance_level_set(0)` (parks at `2000`, Standard `0`); `fe_state = FE_READY`; notify FTMS `Reset`. New ANT+/BLE commands work normally |
| **Active** or **Paused** | **Spin-down Start** (`0x13`, `0xF0:0x68`) | **Calibrating** | Clear pause flags/snapshot; run normal spin-down calibration (exits to `Ready`, Standard `0`, `2000`) |

### Open Confirmations Before Implementing
1. **Remote Long-Hold Middle initial Basic `%` value:** When switching into `RESISTANCE_SET_PERCENT` from ERG/SIM/Standard, start at **`0%`** (parked, safe default) or preserve the **current servo position's equivalent `%`** (`resistance_pct_get(target_pos)`)?
2. **Remote Long-Hold Middle while Paused:** Stay **ignored** while paused (strict lockout until 2nd short press / Resume / Reset), or allow it to exit pause straight into Basic `%`?
3. **Arrow step sizes for the two new modes:**
   - **Basic `%`:** propose `±5%` short press, `±20%` (or jump `100%`/`0%`) long press.
   - **SIM grade:** propose `±0.5%` short press, `±2.0%` long press (clamped to valid range).
   - **ERG:** keep existing `±1%` / `±10%` of target watts (or prefer fixed watts like `±5 W` / `±25 W`?).
4. **BLE FTMS response code when rejecting a command while paused:** `0x01` (Success, silently dropped to avoid error popups/disconnects in Zwift/TR) vs. `0x04` (Operation Failed). *(Recommend testing against your 3P app.)*
5. **Confirm removing the remote spin-down shortcut:** `ANT_CTRL_BUTTON_LONG_MIDDLE` previously triggered Mag-OFF spin-down (`README.md:43`). Confirm you're okay with spin-down being PWA/CLI-only going forward.

---

## 4. Implementation Plan

### 4.1 `firmware/emotion/libraries/irt_common.h` & `services/ble_irt_admin_codec.{h,c}`
- Add `IRT_MSG_SUBPAGE_PAUSE` (`36u` / `0x24u`) with `0x00` = resume, `0x01` = pause.
- Add matching `BLE_IRT_ADMIN_SUBPAGE_PAUSE` (`0x24u`) + `BLE_IRT_ADMIN_ACTION_SET_PARAM_PAUSE` with `STATIC_ASSERT` in `ble_irt_admin.c` so both ANT+ FE-C and BLE Admin accept the same Page `0xF0:0x67:0x24` command.

### 4.2 `firmware/emotion/libraries/resistance.h` & `resistance.c`
1. Add RAM-only pause state:
   ```c
   static struct {
       bool     active;
       uint16_t saved_servo_pos;
   } m_pause_state;
   ```
2. Add `void resistance_pause(void)`:
   - If `!m_pause_state.active`, save `m_pause_state.saved_servo_pos = resistance_target_position()` and set `m_pause_state.active = true`.
   - Stop `m_adjust_timer_id` immediately (if running).
   - Call `resistance_position_set(MAGNET_POSITION_OFF, 0)` (unconditionally parks to `2000`).
3. Update `void resistance_resume(void)`:
   - Clear `m_pause_state.active = false`.
   - If `mode == RESISTANCE_SET_ERG || mode == RESISTANCE_SET_SIM`: call `resistance_adjust(false)` (restarts adjust timer).
   - Else (`RESISTANCE_SET_PERCENT` or `RESISTANCE_SET_STANDARD`): call `resistance_position_set(m_pause_state.saved_servo_pos, 0)`.
4. Clear `m_pause_state.active = false` in `resistance_level_set()` and `resistance_calibration_hold()` so **Stop**, **Reset**, and **Calibration** never leave stale pause state behind.
5. In `resistance_adjust_internal()` (`resistance.c:622-636`):
   - When `m_pause_state.active` is true, stop the timer and return immediately — **never** move the servo to `MAGNET_POSITION_MIN_RESISTANCE` (`1600`).
   - Keep the existing `speed_mps < 1.0f` → `1600` drop only for non-forced auto-pause (`FE_FINISHED_PAUSED` when `!m_pause_state.active`).
6. Extend `resistance_step()` (`resistance.c:787-871`):
   - Add `RESISTANCE_SET_PERCENT` case (step current Basic `%`, call `resistance_pct_set()`).
   - Add `RESISTANCE_SET_SIM` case (step `m_resistance_state.grade`, clamp to valid range, call `resistance_adjust_internal(false, false)`).
   - Fix existing `RESISTANCE_SET_ERG` `int8_t` overflow at line `833` and `step = ERG_ADJUST_MAJOR` typo at line `855`.

### 4.3 `firmware/emotion/main.c` & `ble_ant.{h,c}`
Add helpers `enter_forced_pause(bool from_ble)`, `exit_forced_pause(void)`, and `reset_to_ready(bool notify_ftms_reset)`:
- `enter_forced_pause(bool from_ble)`:
  - If already `m_forced_pause`: return (idempotent).
  - `m_forced_pause = true; m_ble_forced_pause = from_ble; m_current_state.fe_state = FE_FINISHED_PAUSED;`
  - `resistance_pause();`
  - `ble_ant_ftms_notify_stop_pause(BLE_FTMS_STOP_PAUSE_PAUSE);`
- `exit_forced_pause(void)`:
  - If `!m_forced_pause`: return.
  - `m_forced_pause = false; m_ble_forced_pause = false;`
  - `m_current_state.fe_state = (m_current_state.instant_speed_mps > 1.0f) ? FE_IN_USE : FE_READY;`
  - `resistance_resume();`
  - `ble_ant_ftms_notify_start_resume();`
  - `notify_ftms_resistance_state();`
- `reset_to_ready(bool notify_ftms_reset)`:
  - `m_forced_pause = false; m_ble_forced_pause = false;`
  - `m_current_state.fe_state = FE_READY;`
  - `resistance_level_set(0);` (clears `m_pause_state.active`, parks at `2000`, Standard `0`).
  - If `notify_ftms_reset`: emit `BLE_FTMS_STATUS_RESET` (`0x01`) via new `ble_ant_ftms_notify_reset()` helper.
- **Gate incoming resistance commands when `m_forced_pause == true`:**
  - `on_set_resistance()`: early-return if `calibration_is_active() || m_forced_pause`.
  - `on_ftms_command()`: ignore `SET_TARGET_RESISTANCE` (`0x04`), `SET_TARGET_POWER` (`0x05`), `SET_INDOOR_BIKE_SIM` (`0x11`) when `m_forced_pause`.
  - `on_button_up()` / `on_button_down()` / `on_button_long_up()` / `on_button_long_down()`: ignore when `m_forced_pause` (also call `notify_ftms_resistance_state()` on success for `on_button_up`/`down`/`long_up`/`long_down`).
- **Update remote button handlers:**
  - `on_button_menu()` (`ANT_CTRL_BUTTON_MIDDLE`): if `m_forced_pause` → `reset_to_ready(true)`; else → `enter_forced_pause(false)`.
  - `on_button_long_menu()` (`ANT_CTRL_BUTTON_LONG_MIDDLE`): if `!m_forced_pause` → enter `RESISTANCE_SET_PERCENT` via `resistance_pct_set(...)` and call `notify_ftms_resistance_state()`.
- **Wire FTMS / ANT+ / Disconnect:**
  - `BLE_FTMS_OP_STOP_OR_PAUSE`: `PAUSE` → `enter_forced_pause(true)`; `STOP` → clear flags, `fe_state = FE_FINISHED_PAUSED`, `resistance_level_set(0)`.
  - `BLE_FTMS_OP_START_OR_RESUME`: `exit_forced_pause()` (or transition auto-paused `FE_FINISHED_PAUSED` → `FE_READY` + `resistance_resume()`).
  - `BLE_FTMS_OP_RESET`: `reset_to_ready(false)` *(FTMS control-point write already emits `BLE_FTMS_STATUS_RESET` automatically in `ble_ftms.c:313-321`)*.
  - `on_request_calibration()` (start): clear `m_forced_pause = false; m_ble_forced_pause = false;`.
  - `on_set_parameter()` case `IRT_MSG_SUBPAGE_PAUSE`: `0x01` → `enter_forced_pause(false)`, `0x00` → `exit_forced_pause()`.
  - `on_ble_disconnected()`: if `m_ble_forced_pause` → `exit_forced_pause()`.
- *(Minor cleanup: clear `p_ftms->has_control = false` in `ble_ftms.c` on `BLE_FTMS_OP_RESET` to match `useBleFtmsDevice.ts:1484`.)*
- *(Docs update on implementation: update the ANT+ Remote button table in `README.md:32-43` and PWA LED & Button Guide to match the new Pause/Reset & Long-Hold Basic mapping.)*

### 4.4 PWA Alignment (`pwa/src/`)
- Add `encodePauseControl(paused: boolean)` (`0xF0:0x67:0x24`) in `pwa/src/ant/irtProtocol.ts` + version gate helper (for Phase 18+ firmware).
- **On Phase 18+ firmware:**
  - BLE mode: `trainer.pauseTrainer()` sends `0x08:0x02`, `trainer.startOrResume()` sends `0x07`.
  - ANT+ mode: `trainer.pauseTrainer()` sends `0xF0:0x67:0x24:0x01`, `trainer.startOrResume()` sends `0xF0:0x67:0x24:0x00`.
  - Stop in ANT+ mode clears firmware pause (`0xF0:0x67:0x24:0x00`) then sends `setBasicResistance(0)`.
  - While paused, local PWA resistance controls require clicking Resume (instead of silently clearing `pwaPaused`).
- **On legacy firmware (`< Phase 18`):** keep existing PWA-side park-and-restore fallback (`setBasicResistance(0)` + snapshot restore).

---

## 5. Verification Plan

1. **Host-side CuTest (`firmware/emotion_test/`):**
   - Pause in `ERG`, `SIM`, `PERCENT`, and `STANDARD` while `speed = 9.0 m/s` → servo parks immediately to `2000`, timer stopped; explicit Resume (`0x07` / `0xF0:0x67:0x24:0x00`) restores exact mode/target.
   - Remote 2-press flow: 1st `ANT_CTRL_BUTTON_MIDDLE` → Paused (`2000`, locked out); 2nd `ANT_CTRL_BUTTON_MIDDLE` → Reset (`FE_READY`, Standard `0`, `2000`, unlocked, FTMS `Reset` notified, subsequent resistance cmd succeeds immediately).
   - Remote `ANT_CTRL_BUTTON_LONG_MIDDLE` → switches to `RESISTANCE_SET_PERCENT`; subsequent ANT+/BLE command overrides normally with no lockout.
   - Remote Up/Down & Long-Up/Long-Down in `PERCENT`, `STANDARD`, `ERG` (incl. `adjust_pct` > 127 overflow and floor clamp), and `SIM` (grade step & clamp); all ignored while paused.
   - Lockout tests: while paused, ANT+ `0x30/0x31/0x32/0x33/0xF0:0x61` and BLE FTMS `0x04/0x05/0x11` are ignored (servo stays `2000`, saved mode/target unchanged).
   - Speed drop `< 1.0 m/s` while paused keeps servo at `2000` (not `1600`); speed rise `> 1.0 m/s` while paused does **not** auto-resume.
   - Double-Pause from app/PWA (`0x08:0x02` or `0xF0:0x67:0x24:0x01`) is idempotent.
   - `STOP` (`0x08:0x01`) and `RESET` (`0x01`) while paused clear pause lockout and snapshot, park at `2000` (Standard `0`), and allow subsequent resistance commands.
   - Spin-down start while paused runs calibration and clears pause state on exit.
   - BLE disconnect releases BLE-initiated pause (`m_ble_forced_pause == true`), but does **not** release ANT+/remote-initiated pause.
2. **Build gates:**
   - `./firmware/docker-build.sh test`, clean release & debug builds, zero `__aeabi_d*` symbols, `.bin` well under `121,856 B`, RAM headroom `<= 8 B` delta.
   - `cd pwa && npm test && npm run build`.
3. **Hardware smoke test:**
   - Test Pause + lockout + app Resume from 3P BLE app, PWA BLE, and PWA ANT+ at `15 mph` across `ERG`, `SIM`, `Basic %`, and `Standard`.
   - Test remote Middle (Pause) → incoming cmd ignored → Middle (Reset) → incoming cmd accepted.
   - Test remote Long-Hold Middle → Basic `%` → Up/Down steps resistance; switch to `SIM` / `ERG` → Up/Down steps grade / target; send ANT+/BLE cmd → overrides cleanly.
