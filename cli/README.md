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

Run from `/home/delormej/dev/inside-ride/irt_cli`:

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

# Standard FE-C commands
uv run irt resistance 25
uv run irt power 200
```

## 3. Running Tests

```bash
uv run pytest
```
