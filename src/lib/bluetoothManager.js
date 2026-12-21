// SPDX-License-Identifier: GPL-2.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import GnomeBluetooth from 'gi://GnomeBluetooth?version=3.0';

import {
    BUS_BLUETOOTH,
    makeDeviceKey,
    matchBluetoothInput,
    normalizeDeviceName,
    normalizeMac,
} from './deviceMatcher.js';

const TEXT_DECODER = new TextDecoder('utf-8');

/**
 * Read a small single-line sysfs attribute file if it exists.
 *
 * @param {string} path
 * @returns {string|null}
 */
function readSysfsText(path) {
    if (!GLib.file_test(path, GLib.FileTest.EXISTS))
        return null;

    try {
        const [ok, bytes] = GLib.file_get_contents(path);
        if (!ok || !bytes)
            return null;
        const text = TEXT_DECODER.decode(bytes).trim();
        return text.length > 0 ? text : null;
    } catch {
        return null;
    }
}

/**
 * Resolve sysfs input metadata for a /dev/input/eventN device node without
 * requiring any optional third-party GIR typelibs.
 *
 * @param {string|null} deviceNode
 * @returns {{busType: number, udevBus: string|null, udevBluetoothParent: boolean, udevUniq: string|null, inhibitPath: string|null}}
 */
export function inspectSysfsInputNode(deviceNode) {
    const result = {
        busType: 0,
        udevBus: null,
        udevBluetoothParent: false,
        udevUniq: null,
        inhibitPath: null,
    };

    if (typeof deviceNode !== 'string')
        return result;

    const match = /^\/dev\/input\/(event\d+)$/.exec(deviceNode.trim());
    if (!match)
        return result;

    const eventSysfs = `/sys/class/input/${match[1]}/device`;
    if (!GLib.file_test(eventSysfs, GLib.FileTest.IS_DIR))
        return result;

    // Resolve canonical sysfs device path to inspect subsystem ancestry and
    // find the real /sys/.../inputN/inhibited attribute path.
    let realDevicePath = eventSysfs;
    try {
        const file = Gio.File.new_for_path(eventSysfs);
        const info = file.query_info(
            Gio.FILE_ATTRIBUTE_STANDARD_SYMLINK_TARGET,
            Gio.FileQueryInfoFlags.NONE,
            null
        );
        const target = info.get_symlink_target();
        if (target) {
            const parentDir = GLib.path_get_dirname(eventSysfs);
            realDevicePath = GLib.canonicalize_filename(target, parentDir);
        }
    } catch {
        realDevicePath = eventSysfs;
    }

    if (/\/bluetooth\//i.test(realDevicePath))
        result.udevBluetoothParent = true;

    const sysfsBus = readSysfsText(`${eventSysfs}/id/bustype`);
    if (sysfsBus) {
        const parsed = parseInt(sysfsBus, 16);
        if (!Number.isNaN(parsed))
            result.busType = parsed;
    }

    if (result.busType === BUS_BLUETOOTH)
        result.udevBus = 'bluetooth';

    const uniq = readSysfsText(`${eventSysfs}/uniq`);
    if (uniq)
        result.udevUniq = uniq;

    const inhibitCandidate = `${realDevicePath}/inhibited`;
    if (GLib.file_test(inhibitCandidate, GLib.FileTest.EXISTS))
        result.inhibitPath = inhibitCandidate;

    return result;
}

/**
 * Tracks connected Bluetooth devices (via GnomeBluetooth) and live
 * Clutter/sysfs input devices so the extension can display connected
 * devices in Quick Settings and correlate incoming Clutter events.
 */
export const BluetoothDeviceManager = GObject.registerClass({
    Signals: {
        'devices-changed': {},
    },
}, class BluetoothDeviceManager extends GObject.Object {
    _init() {
        super._init();

        this._client = new GnomeBluetooth.Client();
        this._seat = global.stage.context.get_backend().get_default_seat();

        this._deviceSignals = new Map();
        this._inputInfoCache = new Map();
        this._emitIdleId = 0;

        this._clientSignals = [
            this._client.connect('notify::default-adapter-powered', () => this._scheduleChanged()),
            this._client.connect('notify::default-adapter', () => {
                this._clearDeviceSignals();
                this._attachAllBluetoothDevices();
                this._scheduleChanged();
            }),
            this._client.connect('device-added', (_c, device) => {
                this._attachBluetoothDevice(device);
                this._scheduleChanged();
            }),
            this._client.connect('device-removed', (_c, path) => {
                this._detachBluetoothDeviceByPath(path);
                this._scheduleChanged();
            }),
        ];

        this._attachAllBluetoothDevices();

        this._seatSignals = [
            this._seat.connect('device-added', () => {
                this._inputInfoCache.clear();
                this._scheduleChanged();
            }),
            this._seat.connect('device-removed', () => {
                this._inputInfoCache.clear();
                this._scheduleChanged();
            }),
        ];
    }

    _attachAllBluetoothDevices() {
        const store = this._client.get_devices();
        for (let i = 0; i < store.get_n_items(); i++)
            this._attachBluetoothDevice(store.get_item(i));
    }

    _attachBluetoothDevice(device) {
        const path = device.get_object_path();
        if (this._deviceSignals.has(path))
            return;

        const ids = [
            device.connect('notify::connected', () => this._scheduleChanged()),
            device.connect('notify::alias', () => this._scheduleChanged()),
            device.connect('notify::name', () => this._scheduleChanged()),
        ];
        this._deviceSignals.set(path, {device, ids});
    }

    _detachBluetoothDeviceByPath(path) {
        const entry = this._deviceSignals.get(path);
        if (!entry)
            return;

        for (const id of entry.ids)
            entry.device.disconnect(id);
        this._deviceSignals.delete(path);
    }

    _clearDeviceSignals() {
        for (const {device, ids} of this._deviceSignals.values()) {
            for (const id of ids)
                device.disconnect(id);
        }
        this._deviceSignals.clear();
    }

    _scheduleChanged() {
        this._inputInfoCache.clear();
        if (this._emitIdleId !== 0)
            return;

        this._emitIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._emitIdleId = 0;
            this.emit('devices-changed');
            return GLib.SOURCE_REMOVE;
        });
    }

    /**
     * Inspect a Clutter.InputDevice and enrich it with sysfs metadata
     * (cached until the next seat/Bluetooth topology change).
     *
     * @param {object} clutterDevice
     * @returns {object|null}
     */
    inspectInputDevice(clutterDevice) {
        if (!clutterDevice)
            return null;

        const node = clutterDevice.get_device_node?.() ?? null;
        const name = clutterDevice.get_device_name?.() ?? '';
        let busType = 0;
        try {
            busType = clutterDevice.get_bus_type?.() ?? 0;
        } catch {
            busType = 0;
        }

        const cacheKey = node ?? `name:${name}:${busType}`;
        if (this._inputInfoCache.has(cacheKey))
            return this._inputInfoCache.get(cacheKey);

        const sysfs = inspectSysfsInputNode(node);
        const info = {
            name,
            busType: busType !== 0 ? busType : sysfs.busType,
            deviceNode: node,
            udevBus: sysfs.udevBus,
            udevBluetoothParent: sysfs.udevBluetoothParent,
            udevUniq: sysfs.udevUniq,
            inhibitPath: sysfs.inhibitPath,
        };

        this._inputInfoCache.set(cacheKey, info);
        return info;
    }

    /**
     * Return all currently connected Bluetooth devices from GnomeBluetooth.
     *
     * @returns {Array<{key: string, address: string|null, name: string, alias: string, icon: string, connected: boolean}>}
     */
    getConnectedBluetoothDevices() {
        const result = [];
        if (!this._client.default_adapter_powered)
            return result;

        const store = this._client.get_devices();
        for (let i = 0; i < store.get_n_items(); i++) {
            const dev = store.get_item(i);
            if (!dev.connected)
                continue;

            const address = normalizeMac(dev.address);
            const alias = dev.alias || dev.name || address || 'Bluetooth Device';
            const key = makeDeviceKey({address, name: alias});
            if (!key)
                continue;

            result.push({
                key,
                address,
                name: dev.name || alias,
                alias,
                icon: dev.icon || 'bluetooth-active-symbolic',
                connected: true,
            });
        }

        return result;
    }

    /**
     * Return all live Clutter input devices along with their enriched info.
     *
     * @returns {Array<{clutterDevice: object, info: object}>}
     */
    getLiveInputDevices() {
        const list = [];
        let devices = [];
        try {
            devices = this._seat.list_devices();
        } catch {
            return list;
        }

        for (const clutterDevice of devices) {
            const info = this.inspectInputDevice(clutterDevice);
            if (info)
                list.push({clutterDevice, info});
        }

        return list;
    }

    /**
     * Return a unified list of connected Bluetooth devices enriched with any
     * associated live input device nodes and sysfs inhibit paths.
     *
     * @returns {Array<{key: string, address: string|null, name: string, alias: string, icon: string, inputDevices: Array<object>}>}
     */
    getUnifiedConnectedDevices() {
        const btDevices = this.getConnectedBluetoothDevices();
        const byKey = new Map();

        for (const bt of btDevices) {
            byKey.set(bt.key, {
                ...bt,
                inputDevices: [],
            });
        }

        const liveInputs = this.getLiveInputDevices();
        for (const {info} of liveInputs) {
            const {isBluetooth, matchedDevice, candidateKeys} =
                matchBluetoothInput(info, btDevices);

            if (!isBluetooth)
                continue;

            if (matchedDevice && byKey.has(matchedDevice.key)) {
                byKey.get(matchedDevice.key).inputDevices.push(info);
                continue;
            }

            const fallbackKey = candidateKeys[0] ?? makeDeviceKey({
                address: info.udevUniq,
                name: info.name,
            });
            if (!fallbackKey)
                continue;

            if (!byKey.has(fallbackKey)) {
                const displayName = info.name?.trim() ||
                    normalizeDeviceName(info.name) ||
                    fallbackKey;
                byKey.set(fallbackKey, {
                    key: fallbackKey,
                    address: normalizeMac(info.udevUniq),
                    name: displayName,
                    alias: displayName,
                    icon: info.busType === BUS_BLUETOOTH
                        ? 'bluetooth-active-symbolic'
                        : 'input-keyboard-symbolic',
                    connected: true,
                    inputDevices: [],
                });
            }

            byKey.get(fallbackKey).inputDevices.push(info);
        }

        return Array.from(byKey.values()).sort((a, b) =>
            a.alias.localeCompare(b.alias)
        );
    }

    destroy() {
        if (this._emitIdleId !== 0) {
            GLib.Source.remove(this._emitIdleId);
            this._emitIdleId = 0;
        }

        for (const id of this._clientSignals)
            this._client.disconnect(id);
        this._clientSignals = [];

        for (const id of this._seatSignals)
            this._seat.disconnect(id);
        this._seatSignals = [];

        this._clearDeviceSignals();
        this._inputInfoCache.clear();
        this._client = null;
        this._seat = null;
    }
});
