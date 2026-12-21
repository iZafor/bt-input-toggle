// SPDX-License-Identifier: GPL-2.0-or-later

import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const INDICATOR_MODES = ['when-blocked', 'always', 'never'];

export default class BtInputTogglePreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();

        const page = new Adw.PreferencesPage({
            title: _('Bluetooth Controls'),
            icon_name: 'bluetooth-active-symbolic',
        });
        window.add(page);

        // --- General group ---
        const generalGroup = new Adw.PreferencesGroup({
            title: _('General'),
            description: _('Control how Bluetooth device inputs and indicators behave.'),
        });
        page.add(generalGroup);

        const globalSwitch = new Adw.SwitchRow({
            title: _('Enable Bluetooth Control Inputs'),
            subtitle: _('Turn off to block media, AVRCP, and control inputs from all connected Bluetooth devices'),
        });
        settings.bind(
            'global-controls-enabled',
            globalSwitch,
            'active',
            Gio.SettingsBindFlags.DEFAULT
        );
        generalGroup.add(globalSwitch);

        const indicatorModel = new Gtk.StringList({
            strings: [
                _('When blocking is active'),
                _('Always'),
                _('Never'),
            ],
        });
        const indicatorRow = new Adw.ComboRow({
            title: _('Top Bar Indicator'),
            subtitle: _('Show a status icon in the top panel'),
            model: indicatorModel,
        });
        const syncIndicatorFromSettings = () => {
            const current = settings.get_string('indicator-mode');
            const idx = INDICATOR_MODES.indexOf(current);
            indicatorRow.selected = idx >= 0 ? idx : 0;
        };
        syncIndicatorFromSettings();
        indicatorRow.connect('notify::selected', () => {
            const mode = INDICATOR_MODES[indicatorRow.selected] ?? 'when-blocked';
            if (settings.get_string('indicator-mode') !== mode)
                settings.set_string('indicator-mode', mode);
        });
        const indicatorChangedId = settings.connect(
            'changed::indicator-mode',
            syncIndicatorFromSettings
        );
        generalGroup.add(indicatorRow);

        const osdSwitch = new Adw.SwitchRow({
            title: _('Show On-Screen Notification'),
            subtitle: _('Display a brief OSD banner when toggling global Bluetooth controls'),
        });
        settings.bind(
            'show-osd',
            osdSwitch,
            'active',
            Gio.SettingsBindFlags.DEFAULT
        );
        generalGroup.add(osdSwitch);

        // Keyboard shortcut row
        const shortcutRow = new Adw.ActionRow({
            title: _('Toggle Shortcut'),
            subtitle: _('Global keyboard shortcut to toggle all Bluetooth control inputs'),
        });

        const shortcutBox = new Gtk.Box({
            spacing: 8,
            valign: Gtk.Align.CENTER,
        });

        const shortcutLabel = new Gtk.Label({
            valign: Gtk.Align.CENTER,
            css_classes: ['dim-label'],
        });
        const syncShortcutLabel = () => {
            const accels = settings.get_strv('toggle-shortcut');
            const raw = accels[0] ?? '';
            if (!raw) {
                shortcutLabel.label = _('Disabled');
                return;
            }
            const [ok, keyval, mods] = Gtk.accelerator_parse(raw);
            shortcutLabel.label = ok
                ? Gtk.accelerator_get_label(keyval, mods)
                : raw;
        };
        syncShortcutLabel();
        const shortcutChangedId = settings.connect(
            'changed::toggle-shortcut',
            syncShortcutLabel
        );

        const setShortcutBtn = new Gtk.Button({
            label: _('Set…'),
            valign: Gtk.Align.CENTER,
        });
        setShortcutBtn.connect('clicked', () => {
            this._openShortcutDialog(window, settings);
        });

        const clearShortcutBtn = new Gtk.Button({
            icon_name: 'edit-clear-symbolic',
            tooltip_text: _('Clear shortcut'),
            valign: Gtk.Align.CENTER,
        });
        clearShortcutBtn.connect('clicked', () => {
            settings.set_strv('toggle-shortcut', []);
        });

        shortcutBox.append(shortcutLabel);
        shortcutBox.append(setShortcutBtn);
        shortcutBox.append(clearShortcutBtn);
        shortcutRow.add_suffix(shortcutBox);
        generalGroup.add(shortcutRow);

        // --- Remembered Blocked Devices group ---
        const blockedGroup = new Adw.PreferencesGroup({
            title: _('Blocked Devices'),
            description: _('Specific Bluetooth devices whose control inputs are currently blocked.'),
        });
        page.add(blockedGroup);

        let blockedRows = [];
        const rebuildBlockedList = () => {
            for (const row of blockedRows)
                blockedGroup.remove(row);
            blockedRows = [];

            const blocked = settings.get_strv('blocked-devices');
            const labels = settings.get_value('blocked-device-labels').deepUnpack();

            if (blocked.length === 0) {
                const emptyRow = new Adw.ActionRow({
                    title: _('No individually blocked devices'),
                    subtitle: _('Use the Quick Settings submenu to toggle individual connected devices.'),
                    sensitive: false,
                });
                blockedGroup.add(emptyRow);
                blockedRows.push(emptyRow);
                return;
            }

            for (const key of blocked) {
                const label = labels[key] || key;
                const row = new Adw.ActionRow({
                    title: label,
                    subtitle: label !== key ? key : '',
                });

                const removeBtn = new Gtk.Button({
                    icon_name: 'user-trash-symbolic',
                    tooltip_text: _('Allow inputs from this device'),
                    valign: Gtk.Align.CENTER,
                    css_classes: ['flat'],
                });
                removeBtn.connect('clicked', () => {
                    const nextBlocked = settings.get_strv('blocked-devices').filter(k => k !== key);
                    const nextLabels = settings.get_value('blocked-device-labels').deepUnpack();
                    delete nextLabels[key];
                    settings.set_strv('blocked-devices', nextBlocked);
                    settings.set_value(
                        'blocked-device-labels',
                        new GLib.Variant('a{ss}', nextLabels)
                    );
                });
                row.add_suffix(removeBtn);
                blockedGroup.add(row);
                blockedRows.push(row);
            }
        };
        rebuildBlockedList();
        const blockedChangedId = settings.connect(
            'changed::blocked-devices',
            rebuildBlockedList
        );

        // --- Advanced group ---
        const advancedGroup = new Adw.PreferencesGroup({
            title: _('Advanced'),
        });
        page.add(advancedGroup);

        const kernelInhibitSwitch = new Adw.SwitchRow({
            title: _('Kernel-Level Full Input Inhibit'),
            subtitle: _(
                'Also inhibit /sys/class/input/input*/inhibited to block all raw HID events ' +
                '(mice, keyboards, and ungrabbed keys) across Wayland apps. Requires the included optional udev rule.'
            ),
        });
        settings.bind(
            'kernel-inhibit-enabled',
            kernelInhibitSwitch,
            'active',
            Gio.SettingsBindFlags.DEFAULT
        );
        advancedGroup.add(kernelInhibitSwitch);

        const debugSwitch = new Adw.SwitchRow({
            title: _('Verbose Debug Logging'),
            subtitle: _('Log detected Bluetooth input devices and blocked events to the GNOME Shell journal'),
        });
        settings.bind(
            'debug-logging',
            debugSwitch,
            'active',
            Gio.SettingsBindFlags.DEFAULT
        );
        advancedGroup.add(debugSwitch);

        window.connect('close-request', () => {
            settings.disconnect(indicatorChangedId);
            settings.disconnect(shortcutChangedId);
            settings.disconnect(blockedChangedId);
            return false;
        });
    }

    _openShortcutDialog(parent, settings) {
        const dialog = new Gtk.Window({
            title: _('Set Shortcut'),
            transient_for: parent,
            destroy_with_parent: true,
            modal: true,
            resizable: false,
            default_width: 360,
            default_height: 160,
        });

        const box = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 12,
            margin_top: 24,
            margin_bottom: 24,
            margin_start: 24,
            margin_end: 24,
            valign: Gtk.Align.CENTER,
        });

        const prompt = new Gtk.Label({
            label: _('Press a new key combination, or Escape to cancel.'),
            wrap: true,
            justify: Gtk.Justification.CENTER,
        });
        box.append(prompt);

        const hint = new Gtk.Label({
            label: _('Backspace clears the shortcut.'),
            css_classes: ['dim-label'],
        });
        box.append(hint);

        dialog.set_child(box);

        const controller = new Gtk.EventControllerKey();
        controller.connect('key-pressed', (_ctrl, keyval, _keycode, state) => {
            const mask = state & Gtk.accelerator_get_default_mod_mask();

            if (keyval === Gdk.KEY_Escape && mask === 0) {
                dialog.close();
                return true;
            }

            if (keyval === Gdk.KEY_BackSpace && mask === 0) {
                settings.set_strv('toggle-shortcut', []);
                dialog.close();
                return true;
            }

            // Ignore bare modifier presses
            if (this._isModifierKey(keyval))
                return false;

            if (!Gtk.accelerator_valid(keyval, mask))
                return true;

            const accel = Gtk.accelerator_name(keyval, mask);
            if (accel) {
                settings.set_strv('toggle-shortcut', [accel]);
                dialog.close();
            }
            return true;
        });
        dialog.add_controller(controller);
        dialog.present();
    }

    _isModifierKey(keyval) {
        return [
            Gdk.KEY_Shift_L, Gdk.KEY_Shift_R,
            Gdk.KEY_Control_L, Gdk.KEY_Control_R,
            Gdk.KEY_Alt_L, Gdk.KEY_Alt_R,
            Gdk.KEY_Super_L, Gdk.KEY_Super_R,
            Gdk.KEY_Meta_L, Gdk.KEY_Meta_R,
            Gdk.KEY_Hyper_L, Gdk.KEY_Hyper_R,
            Gdk.KEY_ISO_Level3_Shift,
        ].includes(keyval);
    }
}
