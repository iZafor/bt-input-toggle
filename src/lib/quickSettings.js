// SPDX-License-Identifier: GPL-2.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {QuickMenuToggle, SystemIndicator} from 'resource:///org/gnome/shell/ui/quickSettings.js';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

const ICON_ENABLED = 'bluetooth-active-symbolic';
const ICON_BLOCKED = 'bluetooth-disabled-symbolic';

const BtControlQuickToggle = GObject.registerClass(
class BtControlQuickToggle extends QuickMenuToggle {
    _init(extension, settings, btManager, onGlobalToggled) {
        super._init({
            title: _('BT Controls'),
            iconName: ICON_ENABLED,
            toggleMode: true,
            menuButtonAccessibleName: _('Open Bluetooth Control Inputs menu'),
        });

        this._extension = extension;
        this._settings = settings;
        this._btManager = btManager;
        this._onGlobalToggled = onGlobalToggled;
        this._updatingToggle = false;

        this.menu.setHeader(ICON_ENABLED, _('Bluetooth Control Inputs'));

        this._deviceSection = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._deviceSection);

        this._placeholderItem = new PopupMenu.PopupMenuItem(
            _('No Bluetooth devices connected'),
            {
                style_class: 'bt-input-placeholder',
                reactive: false,
                can_focus: false,
            }
        );
        this.menu.addMenuItem(this._placeholderItem);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._blockAllItem = new PopupMenu.PopupSwitchMenuItem(
            _('Block All Bluetooth Controls'),
            !this._settings.get_boolean('global-controls-enabled')
        );
        this._blockAllItem.connect('toggled', (_item, state) => {
            if (this._updatingToggle)
                return;
            const globalEnabled = !state;
            this._settings.set_boolean('global-controls-enabled', globalEnabled);
            this._onGlobalToggled?.(globalEnabled);
        });
        this.menu.addMenuItem(this._blockAllItem);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._prefsItem = this.menu.addAction(_('Preferences'), () => {
            this._extension.openPreferences();
        });

        this._clickedId = this.connect('clicked', () => {
            if (this._updatingToggle)
                return;
            const globalEnabled = this.checked;
            this._settings.set_boolean('global-controls-enabled', globalEnabled);
            this._onGlobalToggled?.(globalEnabled);
        });

        this._settingsSignalIds = [
            this._settings.connect('changed::global-controls-enabled', () => this.refresh()),
            this._settings.connect('changed::blocked-devices', () => this.refresh()),
            this._settings.connect('changed::kernel-inhibit-enabled', () => this.refresh()),
        ];

        this._btChangedId = this._btManager.connect('devices-changed', () => this.refresh());

        this.refresh();
    }

    _toggleDeviceBlocked(device, controlsEnabled) {
        const blocked = new Set(this._settings.get_strv('blocked-devices'));
        const labelsVariant = this._settings.get_value('blocked-device-labels');
        const labels = labelsVariant.deepUnpack();

        if (controlsEnabled) {
            blocked.delete(device.key);
            delete labels[device.key];
        } else {
            blocked.add(device.key);
            labels[device.key] = device.alias;
        }

        this._settings.set_strv('blocked-devices', Array.from(blocked));
        this._settings.set_value(
            'blocked-device-labels',
            new GLib.Variant('a{ss}', labels)
        );
    }

    refresh() {
        const globalEnabled = this._settings.get_boolean('global-controls-enabled');
        const blockedSet = new Set(this._settings.get_strv('blocked-devices'));
        const devices = this._btManager.getUnifiedConnectedDevices();

        this._updatingToggle = true;
        try {
            this.checked = globalEnabled;
            this.iconName = globalEnabled ? ICON_ENABLED : ICON_BLOCKED;
            this._blockAllItem.setToggleState(!globalEnabled);
        } finally {
            this._updatingToggle = false;
        }

        const blockedConnectedCount = globalEnabled
            ? devices.filter(d => blockedSet.has(d.key)).length
            : devices.length;

        if (!globalEnabled) {
            this.subtitle = _('All blocked');
            this.menu.setHeader(ICON_BLOCKED, _('Bluetooth Control Inputs'), _('All inputs blocked'));
        } else if (devices.length === 0) {
            this.subtitle = _('No devices');
            this.menu.setHeader(ICON_ENABLED, _('Bluetooth Control Inputs'));
        } else if (blockedConnectedCount > 0) {
            this.subtitle = blockedConnectedCount === 1
                ? _('1 blocked')
                : _('%d blocked').format(blockedConnectedCount);
            this.menu.setHeader(
                ICON_ENABLED,
                _('Bluetooth Control Inputs'),
                this.subtitle
            );
        } else {
            this.subtitle = devices.length === 1
                ? devices[0].alias
                : _('%d connected').format(devices.length);
            this.menu.setHeader(ICON_ENABLED, _('Bluetooth Control Inputs'));
        }

        // Rebuild connected devices list
        this._deviceSection.removeAll();
        this._placeholderItem.visible = devices.length === 0;

        for (const device of devices) {
            const deviceEnabled = globalEnabled && !blockedSet.has(device.key);
            const item = new PopupMenu.PopupSwitchMenuItem(device.alias, deviceEnabled);

            const icon = new St.Icon({
                icon_name: device.icon || ICON_ENABLED,
                style_class: 'popup-menu-icon',
            });
            item.insert_child_at_index(icon, 1);

            if (!globalEnabled) {
                item.setSensitive(false);
            } else {
                item.connect('toggled', (_switchItem, state) => {
                    this._toggleDeviceBlocked(device, state);
                });
            }

            this._deviceSection.addMenuItem(item);
        }
    }

    destroy() {
        if (this._clickedId) {
            this.disconnect(this._clickedId);
            this._clickedId = 0;
        }

        for (const id of this._settingsSignalIds)
            this._settings.disconnect(id);
        this._settingsSignalIds = [];

        if (this._btChangedId) {
            this._btManager.disconnect(this._btChangedId);
            this._btChangedId = 0;
        }

        this._deviceSection?.destroy();
        this._deviceSection = null;

        this._placeholderItem?.destroy();
        this._placeholderItem = null;

        this._blockAllItem?.destroy();
        this._blockAllItem = null;

        this._prefsItem?.destroy();
        this._prefsItem = null;

        this._extension = null;
        this._settings = null;
        this._btManager = null;
        this._onGlobalToggled = null;

        super.destroy();
    }
});

export const BtControlIndicator = GObject.registerClass(
class BtControlIndicator extends SystemIndicator {
    _init(extension, settings, btManager, onGlobalToggled) {
        super._init();

        this._settings = settings;
        this._btManager = btManager;

        this._indicator = this._addIndicator();
        this._indicator.icon_name = ICON_BLOCKED;

        this._toggle = new BtControlQuickToggle(
            extension,
            settings,
            btManager,
            onGlobalToggled
        );
        this.quickSettingsItems.push(this._toggle);

        this._settingsSignalIds = [
            this._settings.connect('changed::global-controls-enabled', () => this._updateIndicator()),
            this._settings.connect('changed::blocked-devices', () => this._updateIndicator()),
            this._settings.connect('changed::indicator-mode', () => this._updateIndicator()),
        ];

        this._btChangedId = this._btManager.connect('devices-changed', () => this._updateIndicator());

        this._updateIndicator();
    }

    _updateIndicator() {
        const mode = this._settings.get_string('indicator-mode');
        const globalEnabled = this._settings.get_boolean('global-controls-enabled');
        const blockedSet = new Set(this._settings.get_strv('blocked-devices'));
        const devices = this._btManager.getUnifiedConnectedDevices();

        const hasBlockedDevice = !globalEnabled ||
            devices.some(d => blockedSet.has(d.key));

        if (mode === 'never') {
            this._indicator.visible = false;
            return;
        }

        if (mode === 'always') {
            this._indicator.visible = true;
        } else {
            // 'when-blocked'
            this._indicator.visible = hasBlockedDevice;
        }

        this._indicator.icon_name = hasBlockedDevice ? ICON_BLOCKED : ICON_ENABLED;
        if (hasBlockedDevice)
            this._indicator.add_style_class_name('bt-input-indicator-blocked');
        else
            this._indicator.remove_style_class_name('bt-input-indicator-blocked');
    }

    destroy() {
        for (const id of this._settingsSignalIds)
            this._settings.disconnect(id);
        this._settingsSignalIds = [];

        if (this._btChangedId) {
            this._btManager.disconnect(this._btChangedId);
            this._btChangedId = 0;
        }

        this.quickSettingsItems.forEach(item => item.destroy());
        this.quickSettingsItems = [];

        this._toggle = null;
        this._indicator = null;
        this._settings = null;
        this._btManager = null;

        super.destroy();
    }
});

/**
 * Show a brief GNOME Shell OSD notification across GNOME 46–50.
 *
 * @param {boolean} controlsEnabled
 */
export function showToggleOsd(controlsEnabled) {
    const iconName = controlsEnabled ? ICON_ENABLED : ICON_BLOCKED;
    const icon = Gio.ThemedIcon.new(iconName);
    const label = controlsEnabled
        ? _('Bluetooth Controls Enabled')
        : _('Bluetooth Controls Blocked');

    if (typeof Main.osdWindowManager.showAll === 'function')
        Main.osdWindowManager.showAll(icon, label);
    else
        Main.osdWindowManager.show(-1, icon, label);
}
