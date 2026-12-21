// SPDX-License-Identifier: GPL-2.0-or-later

import {
    BUS_BLUETOOTH,
    evaluateBlockPolicy,
    isBluetoothNameHint,
    makeDeviceKey,
    matchBluetoothInput,
    normalizeDeviceName,
    normalizeMac,
} from '../src/lib/deviceMatcher.js';

let passed = 0;
let failed = 0;

function assertEqual(actual, expected, label) {
    if (actual === expected) {
        passed++;
    } else {
        failed++;
        console.error(`FAIL [${label}]: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
}

// --- normalizeMac ---
assertEqual(normalizeMac('aa:bb:cc:dd:ee:ff'), 'AA:BB:CC:DD:EE:FF', 'normalizeMac lowercase colons');
assertEqual(normalizeMac('aa-bb-cc-dd-ee-ff'), 'AA:BB:CC:DD:EE:FF', 'normalizeMac dashes');
assertEqual(normalizeMac('  12:34:56:78:9a:bc  '), '12:34:56:78:9A:BC', 'normalizeMac trims spaces');
assertEqual(normalizeMac('not-a-mac'), null, 'normalizeMac rejects invalid');
assertEqual(normalizeMac(null), null, 'normalizeMac rejects null');

// --- normalizeDeviceName ---
assertEqual(normalizeDeviceName('Sony WH-1000XM5 (AVRCP)'), 'sony wh-1000xm5', 'strips (AVRCP)');
assertEqual(normalizeDeviceName('MX Master 3 Mouse'), 'mx master 3', 'strips Mouse suffix');
assertEqual(normalizeDeviceName('Keychron K2 Consumer Control'), 'keychron k2', 'strips Consumer Control');
assertEqual(normalizeDeviceName('  AirPods   Pro (AVRCP) '), 'airpods pro', 'collapses spaces and strips AVRCP');
assertEqual(normalizeDeviceName('AVRCP'), 'avrcp', 'never strips entire name');

// --- isBluetoothNameHint ---
assertEqual(isBluetoothNameHint('Pixel Buds Pro (AVRCP)'), true, 'detects (AVRCP) hint');
assertEqual(isBluetoothNameHint('AT Translated Set 2 keyboard'), false, 'ignores laptop keyboard');

// --- makeDeviceKey ---
assertEqual(makeDeviceKey({address: 'aa:bb:cc:dd:ee:ff', name: 'Earbuds'}), 'AA:BB:CC:DD:EE:FF', 'prefers MAC');
assertEqual(makeDeviceKey({address: null, name: 'Earbuds (AVRCP)'}), 'name:earbuds', 'falls back to normalized name');

// --- matchBluetoothInput & evaluateBlockPolicy ---
const connectedDevices = [
    {
        key: 'AA:BB:CC:DD:EE:01',
        address: 'AA:BB:CC:DD:EE:01',
        name: 'WH-1000XM5',
        alias: 'Sony Headphones',
    },
    {
        key: 'AA:BB:CC:DD:EE:02',
        address: 'AA:BB:CC:DD:EE:02',
        name: 'Keychron K2',
        alias: 'Keychron K2',
    },
];

// 1. Laptop / USB keyboard must NEVER be blocked even when global controls are disabled
{
    const laptopKeyboard = {
        name: 'AT Translated Set 2 keyboard',
        busType: 0x11, // BUS_I8042
        udevBus: null,
        udevBluetoothParent: false,
        udevUniq: null,
    };
    const res = evaluateBlockPolicy({
        inputInfo: laptopKeyboard,
        connectedBtDevices: connectedDevices,
        globalControlsEnabled: false,
        blockedDeviceKeys: new Set(['AA:BB:CC:DD:EE:01']),
    });
    assertEqual(res.isBluetooth, false, 'laptop keyboard not bluetooth');
    assertEqual(res.blocked, false, 'laptop keyboard never blocked');
}

// 2. USB headset with media keys must NEVER be blocked
{
    const usbHeadset = {
        name: 'Logitech USB Headset Consumer Control',
        busType: 0x03, // BUS_USB
        udevBus: 'usb',
        udevBluetoothParent: false,
        udevUniq: null,
    };
    const res = evaluateBlockPolicy({
        inputInfo: usbHeadset,
        connectedBtDevices: connectedDevices,
        globalControlsEnabled: false,
        blockedDeviceKeys: new Set(),
    });
    assertEqual(res.isBluetooth, false, 'USB headset not bluetooth');
    assertEqual(res.blocked, false, 'USB headset never blocked');
}

// 3. Bluetooth AVRCP headset matched by MAC address in udevUniq
{
    const avrcpHeadset = {
        name: 'WH-1000XM5 (AVRCP)',
        busType: BUS_BLUETOOTH,
        udevBus: 'bluetooth',
        udevBluetoothParent: true,
        udevUniq: 'aa:bb:cc:dd:ee:01',
    };
    const blockedRes = evaluateBlockPolicy({
        inputInfo: avrcpHeadset,
        connectedBtDevices: connectedDevices,
        globalControlsEnabled: true,
        blockedDeviceKeys: new Set(['AA:BB:CC:DD:EE:01']),
    });
    assertEqual(blockedRes.isBluetooth, true, 'AVRCP headset identified as BT');
    assertEqual(blockedRes.blocked, true, 'AVRCP headset blocked by per-device MAC');
    assertEqual(blockedRes.reason, 'device', 'reason is device');

    const allowedRes = evaluateBlockPolicy({
        inputInfo: avrcpHeadset,
        connectedBtDevices: connectedDevices,
        globalControlsEnabled: true,
        blockedDeviceKeys: new Set(['AA:BB:CC:DD:EE:02']),
    });
    assertEqual(allowedRes.blocked, false, 'unblocked headset allowed when other device blocked');
}

// 4. Bluetooth AVRCP headset without MAC in udevUniq matched via alias/name
{
    const avrcpNoUniq = {
        name: 'Sony Headphones (AVRCP)',
        busType: BUS_BLUETOOTH,
        udevBus: null,
        udevBluetoothParent: false,
        udevUniq: null,
    };
    const match = matchBluetoothInput(avrcpNoUniq, connectedDevices);
    assertEqual(match.isBluetooth, true, 'AVRCP no-uniq identified as BT');
    assertEqual(match.matchedDevice?.key, 'AA:BB:CC:DD:EE:01', 'AVRCP matched to GnomeBluetooth device by alias');

    const blockedRes = evaluateBlockPolicy({
        inputInfo: avrcpNoUniq,
        connectedBtDevices: connectedDevices,
        globalControlsEnabled: true,
        blockedDeviceKeys: new Set(['AA:BB:CC:DD:EE:01']),
    });
    assertEqual(blockedRes.blocked, true, 'AVRCP no-uniq blocked via matched device key');
}

// 5. Global toggle blocks ALL Bluetooth devices regardless of per-device list
{
    const btKeyboard = {
        name: 'Keychron K2 Keyboard',
        busType: BUS_BLUETOOTH,
        udevBus: 'bluetooth',
        udevBluetoothParent: true,
        udevUniq: 'AA:BB:CC:DD:EE:02',
    };
    const res = evaluateBlockPolicy({
        inputInfo: btKeyboard,
        connectedBtDevices: connectedDevices,
        globalControlsEnabled: false,
        blockedDeviceKeys: new Set(),
    });
    assertEqual(res.isBluetooth, true, 'BT keyboard detected');
    assertEqual(res.blocked, true, 'BT keyboard blocked globally');
    assertEqual(res.reason, 'global', 'reason is global');
}

// 6. Unknown Bluetooth device (not in GnomeBluetooth list) still blocked globally
{
    const unknownBt = {
        name: 'Mystery BT Remote',
        busType: BUS_BLUETOOTH,
        udevBus: 'bluetooth',
        udevBluetoothParent: true,
        udevUniq: '11:22:33:44:55:66',
    };
    const res = evaluateBlockPolicy({
        inputInfo: unknownBt,
        connectedBtDevices: [],
        globalControlsEnabled: false,
        blockedDeviceKeys: new Set(),
    });
    assertEqual(res.isBluetooth, true, 'unknown BT device detected by busType');
    assertEqual(res.blocked, true, 'unknown BT device blocked globally');
    assertEqual(res.matchedKey, '11:22:33:44:55:66', 'unknown BT key uses uniq MAC');
}

console.log(`deviceMatcher tests: ${passed} passed, ${failed} failed`);
if (failed > 0)
    throw new Error(`${failed} test(s) failed`);
