#!/usr/bin/env bash
set -euo pipefail

RULE_FILE="/etc/udev/rules.d/99-ant-usb.rules"

echo "Installing ANT+ USB udev rules (permissions + WebUSB unbind) to ${RULE_FILE}..."
sudo tee "${RULE_FILE}" >/dev/null <<'EOF'
# Grant non-root access to Dynastream / Garmin ANT+ USB sticks
SUBSYSTEM=="usb", ATTR{idVendor}=="0fcf", ATTR{idProduct}=="1008", MODE="0666"
SUBSYSTEM=="usb", ATTR{idVendor}=="0fcf", ATTR{idProduct}=="1009", MODE="0666"

# Unbind Linux usb_serial_simple so Chrome WebUSB can claim interface 0
ACTION=="add|bind", SUBSYSTEM=="usb", DRIVER=="usb_serial_simple", ATTRS{idVendor}=="0fcf", ATTRS{idProduct}=="1008", RUN+="/bin/sh -c 'echo -n %k > /sys/bus/usb/drivers/usb_serial_simple/unbind'"
ACTION=="add|bind", SUBSYSTEM=="usb", DRIVER=="usb_serial_simple", ATTRS{idVendor}=="0fcf", ATTRS{idProduct}=="1009", RUN+="/bin/sh -c 'echo -n %k > /sys/bus/usb/drivers/usb_serial_simple/unbind'"
EOF

sudo udevadm control --reload-rules
sudo udevadm trigger --subsystem-match=usb --attr-match=idVendor=0fcf

# Immediately unbind any currently-attached ANT+ stick from usb_serial_simple
for iface in /sys/bus/usb/drivers/usb_serial_simple/*:*; do
  [ -e "${iface}" ] || continue
  dev_dir="$(dirname "$(readlink -f "${iface}")")"
  if [ -f "${dev_dir}/idVendor" ] && [ "$(cat "${dev_dir}/idVendor")" = "0fcf" ]; then
    iface_name="$(basename "${iface}")"
    echo "Unbinding ${iface_name} from usb_serial_simple..."
    echo -n "${iface_name}" | sudo tee /sys/bus/usb/drivers/usb_serial_simple/unbind >/dev/null
  fi
done

echo "Done! Current ANT+ USB driver status:"
lsusb -t | grep -B1 -A1 "12M" | grep -E "Driver=\[none\]|usb_serial_simple" || true
lsusb | grep -i 0fcf || true
