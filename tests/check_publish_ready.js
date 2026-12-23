// SPDX-License-Identifier: GPL-2.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const DECODER = new TextDecoder('utf-8');

let passed = 0;
let failed = 0;

function check(condition, message) {
    if (condition) {
        passed++;
    } else {
        failed++;
        console.error(`FAIL: ${message}`);
    }
}

function readText(path) {
    const [ok, bytes] = GLib.file_get_contents(path);
    if (!ok)
        throw new Error(`Unable to read ${path}`);
    return DECODER.decode(bytes);
}

// 1. Validate metadata.json
const metadata = JSON.parse(readText('src/metadata.json'));
check(typeof metadata.uuid === 'string' && metadata.uuid.length > 0, 'metadata.uuid is present');
check(
    /^[a-zA-Z0-9._-]+@[a-zA-Z0-9._-]+\.[a-zA-Z0-9._-]+$/.test(metadata.uuid),
    `metadata.uuid uses valid domain/account namespace (${metadata.uuid})`
);
check(!metadata.uuid.endsWith('@gnome.org'), 'metadata.uuid does not use gnome.org namespace');
check(!('version' in metadata), 'metadata.json omits deprecated version key');
check(!('session-modes' in metadata), 'metadata.json omits session-modes for user-only extension');
check(typeof metadata.name === 'string' && metadata.name.length > 0, 'metadata.name is present');
check(typeof metadata.description === 'string' && metadata.description.length > 20, 'metadata.description is descriptive');
check(typeof metadata.url === 'string' && metadata.url.startsWith('https://'), 'metadata.url is an https URL');
check(Array.isArray(metadata['shell-version']) && metadata['shell-version'].length > 0, 'metadata.shell-version is non-empty array');
check(
    typeof metadata['settings-schema'] === 'string' &&
    metadata['settings-schema'].startsWith('org.gnome.shell.extensions.'),
    'metadata.settings-schema uses org.gnome.shell.extensions base ID'
);

// 2. Validate GSettings schema XML & compiled binary
const schemaId = metadata['settings-schema'];
const schemaXmlPath = `src/schemas/${schemaId}.gschema.xml`;
check(GLib.file_test(schemaXmlPath, GLib.FileTest.EXISTS), `Schema XML exists at ${schemaXmlPath}`);
const schemaXml = readText(schemaXmlPath);
check(schemaXml.includes(`id="${schemaId}"`), 'Schema XML id matches metadata.settings-schema');
check(
    schemaXml.includes('path="/org/gnome/shell/extensions/'),
    'Schema XML path uses /org/gnome/shell/extensions/ base path'
);

const schemaSource = Gio.SettingsSchemaSource.new_from_directory(
    'build/schemas',
    Gio.SettingsSchemaSource.get_default(),
    false
);
const compiledSchema = schemaSource.lookup(schemaId, false);
check(compiledSchema !== null, 'Compiled GSettings schema loads cleanly');

// 3. Validate EGO static rules across runtime JS files
const shellFiles = [
    'src/extension.js',
    'src/lib/bluetoothManager.js',
    'src/lib/deviceMatcher.js',
    'src/lib/inputBlocker.js',
    'src/lib/quickSettings.js',
];
const prefsFiles = ['src/prefs.js'];
const allRuntimeFiles = [...shellFiles, ...prefsFiles];

for (const file of allRuntimeFiles) {
    const content = readText(file);
    check(content.includes('SPDX-License-Identifier: GPL-2.0-or-later'), `${file} has GPL-2.0-or-later SPDX header`);
    check(!/imports\.(ui|misc|gi)\b/.test(content), `${file} uses ESM imports (no legacy imports.*)`);
    check(!/\b(ByteArray|Mainloop|Lang)\b/.test(content), `${file} does not use deprecated ByteArray/Mainloop/Lang`);
    check(!/\bconsole\.log\s*\(/.test(content), `${file} avoids console.log()`);
    check(!/\.run_dispose\s*\(/.test(content), `${file} does not call run_dispose()`);
    check(!/\bGLib\.source_remove\s*\(/.test(content), `${file} uses GLib.Source.remove()`);
    check(!/\bGtk\.ShortcutLabel\b/.test(content), `${file} does not use deprecated Gtk.ShortcutLabel`);
    check(!/gi:\/\/GUdev/.test(content), `${file} has no optional GUdev typelib dependency`);
    check(!/\bGLib\.file_get_contents\s*\(/.test(content), `${file} avoids synchronous GLib.file_get_contents()`);
}

for (const file of shellFiles) {
    const content = readText(file);
    check(!/gi:\/\/(Gtk|Gdk|Adw)\b/.test(content), `${file} does not import GTK/Gdk/Adw in GNOME Shell`);
}

for (const file of prefsFiles) {
    const content = readText(file);
    check(!/gi:\/\/(Clutter|Meta|St|Shell)\b/.test(content), `${file} does not import Clutter/Meta/St/Shell in prefs`);
}

// 4. Validate LICENSE exists in repo
check(GLib.file_test('LICENSE', GLib.FileTest.EXISTS), 'LICENSE file exists');

// 5. Validate EGO bundle archive contents
const bundlePath = `dist/${metadata.uuid}.shell-extension.zip`;
check(GLib.file_test(bundlePath, GLib.FileTest.EXISTS), `Bundle exists at ${bundlePath}`);

const proc = Gio.Subprocess.new(
    ['unzip', '-Z1', bundlePath],
    Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE
);
const [ok, stdout] = proc.communicate_utf8(null, null);
check(ok && proc.get_successful(), 'unzip listed bundle contents');

const entries = (stdout ?? '').trim().split('\n').filter(Boolean);
const requiredEntries = [
    'metadata.json',
    'extension.js',
    'prefs.js',
    'stylesheet.css',
    'lib/bluetoothManager.js',
    'lib/deviceMatcher.js',
    'lib/inputBlocker.js',
    'lib/quickSettings.js',
    `schemas/${schemaId}.gschema.xml`,
];

for (const req of requiredEntries)
    check(entries.includes(req), `Bundle contains ${req}`);

const forbiddenPatterns = [
    /^Makefile$/,
    /^README/i,
    /^scripts\//,
    /^tests\//,
    /\.sh$/,
    /\.rules$/,
    /\.po$/,
    /\.pot$/,
    /^\.git/,
    /gschemas\.compiled$/,
];
for (const entry of entries) {
    for (const pat of forbiddenPatterns)
        check(!pat.test(entry), `Bundle excludes unnecessary file: ${entry}`);
}

console.log(`EGO publish-readiness checks: ${passed} passed, ${failed} failed`);
if (failed > 0)
    throw new Error(`${failed} publish-readiness check(s) failed`);
