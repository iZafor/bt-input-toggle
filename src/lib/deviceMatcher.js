// SPDX-License-Identifier: GPL-2.0-or-later

/**
 * Linux input bus type constant for Bluetooth (from <linux/input.h>).
 */
export const BUS_BLUETOOTH = 0x05;

const MAC_REGEX = /^[0-9A-Fa-f]{2}([:-][0-9A-Fa-f]{2}){5}$/;

const INPUT_NAME_SUFFIXES = [
    /\s*\(avrcp\)\s*$/i,
    /\s+avrcp\s*$/i,
    /\s+consumer\s+control\s*$/i,
    /\s+system\s+control\s*$/i,
    /\s+keyboard\s*$/i,
    /\s+mouse\s*$/i,
    /\s+touchpad\s*$/i,
    /\s+pointer\s*$/i,
    /\s+hid\s*$/i,
    /\s+media(\s+keys)?\s*$/i,
];

/**
 * Normalize a Bluetooth MAC address to uppercase colon-separated form.
 * Returns null if the string is not a valid 6-octet MAC address.
 *
 * @param {string|null|undefined} raw
 * @returns {string|null}
 */
export function normalizeMac(raw) {
    if (typeof raw !== 'string')
        return null;

    const trimmed = raw.trim();
    if (!MAC_REGEX.test(trimmed))
        return null;

    return trimmed.replace(/-/g, ':').toUpperCase();
}

/**
 * Normalize a device name by stripping common BlueZ/HID interface suffixes
 * and collapsing whitespace so input devices can be correlated with
 * GnomeBluetooth device names/aliases.
 *
 * @param {string|null|undefined} name
 * @returns {string}
 */
export function normalizeDeviceName(name) {
    if (typeof name !== 'string')
        return '';

    let cleaned = name.trim();
    let changed = true;
    while (changed) {
        changed = false;
        for (const pattern of INPUT_NAME_SUFFIXES) {
            const next = cleaned.replace(pattern, '').trim();
            if (next !== cleaned && next.length > 0) {
                cleaned = next;
                changed = true;
            }
        }
    }

    return cleaned.replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Check whether an input device name strongly indicates a BlueZ AVRCP device.
 *
 * @param {string|null|undefined} name
 * @returns {boolean}
 */
export function isBluetoothNameHint(name) {
    if (typeof name !== 'string')
        return false;

    return /\(avrcp\)\s*$/i.test(name.trim());
}

/**
 * Build a stable storage key for a Bluetooth device.
 * Prefers normalized MAC address when available, falling back to normalized name.
 *
 * @param {{address?: string|null, name?: string|null}} info
 * @returns {string|null}
 */
export function makeDeviceKey({address, name}) {
    const mac = normalizeMac(address);
    if (mac)
        return mac;

    const normalized = normalizeDeviceName(name);
    if (normalized.length > 0)
        return `name:${normalized}`;

    return null;
}

/**
 * Match a Clutter/udev input device descriptor against connected Bluetooth devices.
 *
 * @param {object} inputInfo
 * @param {string|null} [inputInfo.name]
 * @param {number|null} [inputInfo.busType]
 * @param {string|null} [inputInfo.udevBus]
 * @param {boolean} [inputInfo.udevBluetoothParent]
 * @param {string|null} [inputInfo.udevUniq]
 * @param {Array<{key: string, address?: string|null, name?: string|null, alias?: string|null}>} connectedBtDevices
 * @returns {{isBluetooth: boolean, matchedDevice: object|null, candidateKeys: string[]}}
 */
export function matchBluetoothInput(inputInfo, connectedBtDevices = []) {
    const uniqMac = normalizeMac(inputInfo?.udevUniq);
    const inputNormName = normalizeDeviceName(inputInfo?.name);

    let matchedDevice = null;

    if (uniqMac) {
        matchedDevice = connectedBtDevices.find(
            bt => normalizeMac(bt.address) === uniqMac
        ) ?? null;
    }

    if (!matchedDevice && inputNormName.length > 0) {
        matchedDevice = connectedBtDevices.find(bt => {
            const aliasNorm = normalizeDeviceName(bt.alias);
            const nameNorm = normalizeDeviceName(bt.name);
            return (aliasNorm && aliasNorm === inputNormName) ||
                   (nameNorm && nameNorm === inputNormName);
        }) ?? null;
    }

    const busIsBluetooth =
        inputInfo?.busType === BUS_BLUETOOTH ||
        inputInfo?.udevBus === 'bluetooth' ||
        inputInfo?.udevBluetoothParent === true;

    const isBluetooth = Boolean(
        busIsBluetooth ||
        isBluetoothNameHint(inputInfo?.name) ||
        (matchedDevice !== null && (busIsBluetooth || uniqMac !== null || isBluetoothNameHint(inputInfo?.name)))
    );

    const candidateKeys = [];
    const addKey = key => {
        if (key && !candidateKeys.includes(key))
            candidateKeys.push(key);
    };

    if (matchedDevice?.key)
        addKey(matchedDevice.key);
    if (uniqMac)
        addKey(uniqMac);
    if (matchedDevice?.address)
        addKey(normalizeMac(matchedDevice.address));
    if (inputNormName.length > 0)
        addKey(`name:${inputNormName}`);

    return {isBluetooth, matchedDevice, candidateKeys};
}

/**
 * Evaluate whether an input device should be blocked under the current settings.
 *
 * @param {object} params
 * @param {object} params.inputInfo
 * @param {Array<object>} params.connectedBtDevices
 * @param {boolean} params.globalControlsEnabled
 * @param {Set<string>} params.blockedDeviceKeys
 * @returns {{isBluetooth: boolean, blocked: boolean, reason: string, matchedKey: string|null, matchedLabel: string|null}}
 */
export function evaluateBlockPolicy({
    inputInfo,
    connectedBtDevices,
    globalControlsEnabled,
    blockedDeviceKeys,
}) {
    const {isBluetooth, matchedDevice, candidateKeys} =
        matchBluetoothInput(inputInfo, connectedBtDevices);

    if (!isBluetooth) {
        return {
            isBluetooth: false,
            blocked: false,
            reason: 'not-bluetooth',
            matchedKey: null,
            matchedLabel: null,
        };
    }

    const matchedKey = candidateKeys[0] ?? null;
    const matchedLabel = matchedDevice?.alias ?? matchedDevice?.name ?? inputInfo?.name ?? matchedKey;

    if (!globalControlsEnabled) {
        return {
            isBluetooth: true,
            blocked: true,
            reason: 'global',
            matchedKey,
            matchedLabel,
        };
    }

    const blockedByKey = candidateKeys.find(key => blockedDeviceKeys.has(key)) ?? null;
    if (blockedByKey) {
        return {
            isBluetooth: true,
            blocked: true,
            reason: 'device',
            matchedKey: blockedByKey,
            matchedLabel,
        };
    }

    return {
        isBluetooth: true,
        blocked: false,
        reason: 'allowed',
        matchedKey,
        matchedLabel,
    };
}
