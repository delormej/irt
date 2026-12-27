# Zwift Pairing Guide & Gotchas

How to pair Inside Ride e-Motion smart rollers with Zwift, including using a separate crank or pedal power meter while keeping the rollers as your resistance/controllable trainer.

## Quick Summary

If e-Motion only appears under **Power Source** at first and the **Resistance / Controllable** tile looks empty or locked, **this is normal Zwift behavior — nothing is wrong with your rollers.** Zwift requires a Power Source to be paired before it exposes trainer resistance control, even though e-Motion broadcasts standard BLE FTMS (`0x1826`) and ANT+ FE-C.

## Standard Pairing (e-Motion for Power & Resistance)

1. Wake the e-Motion rollers by spinning them briefly.
2. Open Zwift's **Paired Devices** screen.
3. Click **Power Source** and select your **e-Motion** rollers.
4. Click **Resistance** (or **Controllable**) — your **e-Motion** rollers will now appear. Select them.
5. *(Optional)* Pair your heart rate monitor and cadence sensor.

## Pairing With a Separate Power Meter

If you want Zwift to read power from a dedicated crank or pedal power meter while the e-Motion rollers control gradient/ERG resistance, use Zwift's standard workaround sequence:

1. Wake the **e-Motion rollers** and your **separate power meter**.
2. Open Zwift's **Paired Devices** screen.
3. Click **Power Source** and pair the **e-Motion rollers** first.
4. Click **Resistance** (or **Controllable**) — the **e-Motion rollers** will now appear. Select them.
5. Click back on **Power Source**, **unpair the e-Motion rollers**, and select your **separate power meter** instead.
6. *(Optional)* Select your power meter (or preferred sensor) under **Cadence**.
7. Verify that the **e-Motion rollers** remain selected under **Resistance / Controllable**.

Once connected, Zwift reads watts from your power meter while continuing to send gradient and ERG commands to the e-Motion rollers.

## Why This Happens

Zwift treats the **Power Source** tile as the primary anchor before unlocking **Resistance / Controllable**. Other smart trainers (Wahoo Kickr, Tacx, etc.) hit the same quirk over BLE FTMS and ANT+ FE-C.

On the firmware side, e-Motion advertises standard protocols in [`firmware/emotion/ble_ant.c`](../firmware/emotion/ble_ant.c):
- **BLE FTMS (`0x1826`)** — primary fitness machine service for power, speed, and resistance/ERG control.
- **BLE CPS (`0x1818`)** — optional Cycling Power Service, controlled by the persisted BLE CPS setting.
- **ANT+ FE-C** — standard trainer control and telemetry channel.

## Gotchas & Troubleshooting

- **Resistance tile stays empty for a few seconds:** Wait 15–30 seconds after selecting **Power Source** while Zwift queries the trainer's control service.
- **Another app holds the connection:** Close any other app connected to the rollers (e.g., the IRT PWA, Zwift Companion, Garmin, or manufacturer apps) before pairing in Zwift. BLE peripherals only expose their control connection to one central at a time.
- **BLE connection limits / dropouts:** Computers, phones, and tablets limit concurrent BLE connections. If pairing multiple sensors (separate power meter, rollers, HRM, cadence) causes dropouts, bridge sensors through the **Zwift Companion** app or use an **ANT+ USB dongle**.
- **Avoid mixing protocols for the same device:** When doing the separate-power-meter swap, keep the e-Motion rollers paired over the same protocol (either BLE or ANT+) rather than mixing them.
- **Power meter vs. roller power drift:** If you notice a persistent offset between your power meter and the rollers' reported watts, perform a spin-down calibration on both devices (after warm-up for the rollers).
- **Still not showing up?** Power-cycle the e-Motion rollers and restart Zwift to reset the BLE/ANT+ handshake.
