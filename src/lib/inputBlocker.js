// SPDX-License-Identifier: GPL-2.0-or-later

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';

import {evaluateBlockPolicy} from './deviceMatcher.js';

const BLOCKABLE_STAGE_EVENT_TYPES = new Set([
    Clutter.EventType.KEY_PRESS,
    Clutter.EventType.KEY_RELEASE,
    Clutter.EventType.BUTTON_PRESS,
    Clutter.EventType.BUTTON_RELEASE,
    Clutter.EventType.SCROLL,
    Clutter.EventType.MOTION,
    Clutter.EventType.TOUCH_BEGIN,
    Clutter.EventType.TOUCH_UPDATE,
    Clutter.EventType.TOUCH_END,
    Clutter.EventType.PAD_BUTTON_PRESS,
    Clutter.EventType.PAD_BUTTON_RELEASE,
    Clutter.EventType.PAD_STRIP,
    Clutter.EventType.PAD_RING,
    Clutter.EventType.PAD_DIAL,
]);

/**
 * Intercepts and toggles control inputs from connected Bluetooth devices.
 *
 * Layer 1 (always active, zero privileges):
 *   - Wraps Main.shellDBusService._emitAcceleratorSignal via InjectionManager so
 *     media/AVRCP/volume/system control keys (XF86AudioPlay, Pause, Next, Prev,
 *     Stop, VolumeUp/Down, Mute, MicMute, etc.) from blocked Bluetooth devices
 *     are dropped before reaching gsd-media-keys.
 *   - Connects to global.stage 'captured-event' to drop input events from
 *     blocked Bluetooth devices inside GNOME Shell UI (overview, panel, dialogs).
 *
 * Layer 2 (optional, when kernel-inhibit-enabled is true and udev rule grants
 * write access to /sys/class/input/inputN/inhibited):
 *   - Inhibits matching Bluetooth input devices directly at the Linux kernel
 *     input layer, blocking all HID + AVRCP events across Wayland apps as well.
 *   - Always restores all inhibited devices to '0' on disable/destroy.
 */
export class BluetoothInputBlocker {
    /**
     * @param {Gio.Settings} settings
     * @param {import('./bluetoothManager.js').BluetoothDeviceManager} btManager
     */
    constructor(settings, btManager) {
        this._settings = settings;
        this._btManager = btManager;
        this._injectionManager = new InjectionManager();

        this._globalControlsEnabled = true;
        this._blockedDeviceKeys = new Set();
        this._kernelInhibitEnabled = false;
        this._debugLogging = false;
        this._inhibitedPaths = new Set();

        this._stageCapturedId = 0;
        this._settingsSignalIds = [];
        this._btChangedId = 0;

        this._syncFromSettings();
        this._installInterceptors();
        this._connectSignals();
        this._syncKernelInhibit();
    }

    _syncFromSettings() {
        this._globalControlsEnabled = this._settings.get_boolean('global-controls-enabled');
        this._blockedDeviceKeys = new Set(this._settings.get_strv('blocked-devices'));
        this._kernelInhibitEnabled = this._settings.get_boolean('kernel-inhibit-enabled');
        this._debugLogging = this._settings.get_boolean('debug-logging');
    }

    _connectSignals() {
        const onPolicyChanged = () => {
            this._syncFromSettings();
            this._syncKernelInhibit();
        };

        this._settingsSignalIds = [
            this._settings.connect('changed::global-controls-enabled', onPolicyChanged),
            this._settings.connect('changed::blocked-devices', onPolicyChanged),
            this._settings.connect('changed::kernel-inhibit-enabled', onPolicyChanged),
            this._settings.connect('changed::debug-logging', () => {
                this._debugLogging = this._settings.get_boolean('debug-logging');
            }),
        ];

        this._btChangedId = this._btManager.connect('devices-changed', () => {
            this._syncKernelInhibit();
        });
    }

    _installInterceptors() {
        // 1. Intercept GNOME Shell grabbed accelerators (all media/AVRCP/volume keys
        //    forwarded to gsd-media-keys and portals) with exact source device info.
        if (Main.shellDBusService) {
            const proto = Object.getPrototypeOf(Main.shellDBusService);
            if (typeof proto?._emitAcceleratorSignal === 'function') {
                const blocker = this;

                this._injectionManager.overrideMethod(
                    proto,
                    '_emitAcceleratorSignal',
                    originalMethod => function (signal, action, device, timestamp) {
                        if (device && blocker.shouldBlockClutterDevice(device)) {
                            blocker._logDebug(
                                `Blocked ${signal} (action=${action}) from Bluetooth device "${device.get_device_name?.() ?? 'unknown'}"`
                            );
                            return;
                        }
                        return originalMethod.call(this, signal, action, device, timestamp);
                    }
                );
            }
        }

        // 2. Intercept GNOME Shell stage UI events from blocked Bluetooth devices.
        this._stageCapturedId = global.stage.connect('captured-event', (_actor, event) => {
            if (!BLOCKABLE_STAGE_EVENT_TYPES.has(event.type()))
                return Clutter.EVENT_PROPAGATE;

            const device = event.get_source_device?.();
            if (!device)
                return Clutter.EVENT_PROPAGATE;

            if (this.shouldBlockClutterDevice(device)) {
                this._logDebug(
                    `Blocked stage event (type=${event.type()}) from Bluetooth device "${device.get_device_name?.() ?? 'unknown'}"`
                );
                return Clutter.EVENT_STOP;
            }

            return Clutter.EVENT_PROPAGATE;
        });
    }

    /**
     * Evaluate whether events from a given Clutter.InputDevice should be blocked.
     *
     * @param {Clutter.InputDevice} clutterDevice
     * @returns {boolean}
     */
    shouldBlockClutterDevice(clutterDevice) {
        // Fast path: nothing is blocked globally or per-device.
        if (this._globalControlsEnabled && this._blockedDeviceKeys.size === 0)
            return false;

        const inputInfo = this._btManager.inspectInputDevice(clutterDevice);
        if (!inputInfo)
            return false;

        const connectedBtDevices = this._btManager.getConnectedBluetoothDevices();
        const decision = evaluateBlockPolicy({
            inputInfo,
            connectedBtDevices,
            globalControlsEnabled: this._globalControlsEnabled,
            blockedDeviceKeys: this._blockedDeviceKeys,
        });

        return decision.blocked;
    }

    /**
     * Synchronize optional kernel-level /sys/class/input/inputN/inhibited files
     * to match the current blocking state.
     */
    _syncKernelInhibit() {
        const desiredInhibited = new Set();

        if (this._kernelInhibitEnabled &&
            (!this._globalControlsEnabled || this._blockedDeviceKeys.size > 0)) {
            const connectedBtDevices = this._btManager.getConnectedBluetoothDevices();
            const liveInputs = this._btManager.getLiveInputDevices();

            for (const {info} of liveInputs) {
                if (!info.inhibitPath)
                    continue;

                const decision = evaluateBlockPolicy({
                    inputInfo: info,
                    connectedBtDevices,
                    globalControlsEnabled: this._globalControlsEnabled,
                    blockedDeviceKeys: this._blockedDeviceKeys,
                });

                if (decision.blocked)
                    desiredInhibited.add(info.inhibitPath);
            }
        }

        // Uninhibit any paths that are no longer supposed to be blocked.
        for (const path of Array.from(this._inhibitedPaths)) {
            if (!desiredInhibited.has(path)) {
                this._writeSysfsInhibit(path, false);
                this._inhibitedPaths.delete(path);
            }
        }

        // Inhibit newly-blocked paths.
        for (const path of desiredInhibited) {
            if (!this._inhibitedPaths.has(path)) {
                if (this._writeSysfsInhibit(path, true))
                    this._inhibitedPaths.add(path);
            }
        }
    }

    /**
     * Write '1' or '0' to a sysfs input inhibited file if writable.
     *
     * @param {string} path
     * @param {boolean} inhibited
     * @returns {boolean}
     */
    _writeSysfsInhibit(path, inhibited) {
        if (!GLib.file_test(path, GLib.FileTest.EXISTS))
            return false;

        // Sysfs 'inhibited' is a 2-byte in-memory kernel attribute; direct
        // read-write avoids temp-file renames (unsupported on sysfs) and keeps
        // disable() restoration synchronous before Shell teardown.
        try {
            const file = Gio.File.new_for_path(path);
            const ioStream = file.open_readwrite(null);
            const outStream = ioStream.get_output_stream();
            const value = inhibited ? '1\n' : '0\n';
            outStream.write_all(new TextEncoder().encode(value), null);
            ioStream.close(null);
            this._logDebug(`Set kernel inhibit=${inhibited ? '1' : '0'} on ${path}`);
            return true;
        } catch (e) {
            this._logDebug(`Kernel inhibit unavailable for ${path}: ${e.message}`);
            return false;
        }
    }

    _logDebug(message) {
        if (this._debugLogging)
            console.debug(`[bt-input-toggle] ${message}`);
    }

    destroy() {
        for (const id of this._settingsSignalIds)
            this._settings.disconnect(id);
        this._settingsSignalIds = [];

        if (this._btChangedId !== 0) {
            this._btManager.disconnect(this._btChangedId);
            this._btChangedId = 0;
        }

        if (this._stageCapturedId !== 0) {
            global.stage.disconnect(this._stageCapturedId);
            this._stageCapturedId = 0;
        }

        this._injectionManager.clear();

        // Always restore any kernel-inhibited devices so disabling the extension
        // never leaves hardware stuck inhibited.
        for (const path of Array.from(this._inhibitedPaths))
            this._writeSysfsInhibit(path, false);
        this._inhibitedPaths.clear();
        this._blockedDeviceKeys.clear();

        this._settings = null;
        this._btManager = null;
    }
}
