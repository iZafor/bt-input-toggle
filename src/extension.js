// SPDX-License-Identifier: GPL-2.0-or-later

import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {BluetoothDeviceManager} from './lib/bluetoothManager.js';
import {BluetoothInputBlocker} from './lib/inputBlocker.js';
import {BtControlIndicator, showToggleOsd} from './lib/quickSettings.js';

const KEYBINDING_NAME = 'toggle-shortcut';

export default class BtInputToggleExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._btManager = new BluetoothDeviceManager();
        this._blocker = new BluetoothInputBlocker(this._settings, this._btManager);

        this._indicator = new BtControlIndicator(
            this,
            this._settings,
            this._btManager,
            enabled => this._maybeShowOsd(enabled)
        );
        Main.panel.statusArea.quickSettings.addExternalIndicator(this._indicator);

        Main.wm.addKeybinding(
            KEYBINDING_NAME,
            this._settings,
            Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW,
            () => {
                const next = !this._settings.get_boolean('global-controls-enabled');
                this._settings.set_boolean('global-controls-enabled', next);
                this._maybeShowOsd(next);
            }
        );
    }

    _maybeShowOsd(controlsEnabled) {
        if (this._settings?.get_boolean('show-osd'))
            showToggleOsd(controlsEnabled);
    }

    disable() {
        Main.wm.removeKeybinding(KEYBINDING_NAME);

        this._indicator?.destroy();
        this._indicator = null;

        this._blocker?.destroy();
        this._blocker = null;

        this._btManager?.destroy();
        this._btManager = null;

        this._settings = null;
    }
}
