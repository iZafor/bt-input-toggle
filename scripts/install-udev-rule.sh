#!/usr/bin/env bash
set -euo pipefail

# Installs an optional udev rule granting the target user write access to
# /sys/class/input/input*/inhibited strictly for Bluetooth input devices
# (BUS_BLUETOOTH = 0x05), enabling Kernel-Level Full Input Inhibit in Preferences.

TARGET_USER="${SUDO_USER:-$USER}"
RULE_DEST="/etc/udev/rules.d/99-bt-input-toggle.rules"

if [[ $EUID -ne 0 ]]; then
    echo "Re-running with sudo..."
    exec sudo -- "$0" "$@"
fi

if [[ "${1:-}" == "--uninstall" ]]; then
    rm -f "$RULE_DEST"
    udevadm control --reload-rules
    udevadm trigger --subsystem-match=input
    echo "Removed $RULE_DEST and reloaded udev rules."
    exit 0
fi

if command -v setfacl >/dev/null 2>&1; then
    cat > "$RULE_DEST" <<EOF
# Optional udev rule for Bluetooth Control Input Toggle GNOME Shell extension.
# Grants user '$TARGET_USER' write access to /sys/class/input/input*/inhibited
# strictly for Bluetooth input devices (BUS_BLUETOOTH = 0x05).
SUBSYSTEM=="input", KERNEL=="input[0-9]*", ATTR{id/bustype}=="0005", RUN+="$(command -v setfacl) -m u:${TARGET_USER}:rw /sys%p/inhibited"
EOF
else
    cat > "$RULE_DEST" <<EOF
# Optional udev rule for Bluetooth Control Input Toggle GNOME Shell extension.
# Grants 'input' group write access to /sys/class/input/input*/inhibited
# strictly for Bluetooth input devices (BUS_BLUETOOTH = 0x05).
SUBSYSTEM=="input", KERNEL=="input[0-9]*", ATTR{id/bustype}=="0005", RUN+="/bin/chgrp input /sys%p/inhibited", RUN+="/bin/chmod 0664 /sys%p/inhibited"
EOF
    usermod -aG input "$TARGET_USER"
    echo "Added $TARGET_USER to the 'input' group (re-login required for group membership)."
fi

udevadm control --reload-rules
udevadm trigger --subsystem-match=input

echo "Installed $RULE_DEST and triggered input udev rules."
echo "You can now enable 'Kernel-Level Full Input Inhibit' in extension Preferences."
