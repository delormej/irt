# irt-cli

Lightweight Python CLI for communicating with Inside Ride (IRT) rollers over ANT+ FE-C on Linux (Omarchy / Arch).

## 1. Linux USB Permissions (one-time setup)

Plug in your ANT+ USB stick (Dynastream/Garmin USB2 `0fcf:1008` or USB-m `0fcf:1009`) and add a udev rule so you don't need `sudo`:

```bash
sudo tee /etc/udev/rules.d/99-ant-usb.rules <<'EOF'
SUBSYSTEM=="usb", ATTR{idVendor}=="0fcf", ATTR{idProduct}=="1008", MODE="0666"
SUBSYSTEM=="usb", ATTR{idVendor}=="0fcf", ATTR{idProduct}=="1009", MODE="0666"
EOF
sudo udevadm control --reload-rules && sudo udevadm trigger
```

Unplug and replug the ANT+ stick (or verify with `lsusb | grep 0fcf`).

## 2. Usage

Run from `cli/`:

```bash
# Find nearby FE-C rollers and their device IDs
uv run irt scan

# Read current servo position once (page 0xF1)
uv run irt status

# Stream live servo position, power, and speed
uv run irt status --watch

# Move the servo to a target position (0..65535) and verify via page 0xF1
uv run irt servo 1200

# Target a specific roller by device ID
uv run irt servo 1200 --device-id 12345

# Blink the device LED (quick connectivity test)
uv run irt blink

# Standard FE-C & IRT commands
uv run irt resistance 25
uv run irt power 200
uv run irt sim --grade 3.0 --crr 0.004 --wind-speed 15 --drafting 0.65
uv run irt pause                 # Global pause (or --ble for BLE Admin; FW >= 2.9.0)
uv run irt resume                # Resume from global pause
uv run irt mag-cal
uv run irt sleep

# Flash firmware over BLE DFU (optionally rebooting into DFU over ANT+ first)
uv run irt dfu --reboot ../firmware/emotion/_build/IRT_V2_REV_A1_C_<X>_<Y>_<Z>.zip
```

## 3. Offline Physics Model & Calibration Analysis (Optional Extras)

Base installation stays lightweight (`openant`, `bleak`). Install optional extras for offline eddy-current / inertia / thermal modeling:

```bash
# Numerical modeling (numpy, scipy)
uv sync --extra analysis
uv run irt analyze --no-plots
uv run irt coastdown ../data/bench_2026/irt-cal-coastdown-2026-12-14_07-22-26.csv
uv run irt dashboard

# Full plotting support (+ matplotlib)
uv sync --extra plots
uv run irt analyze
```

## 4. Running Tests

```bash
# Base ANT+/BLE protocol tests (no numpy/scipy required)
uv sync && uv run pytest tests/test_protocol.py

# Full test suite including historical corpus ingestion tests
uv sync --extra analysis && uv run pytest
```
