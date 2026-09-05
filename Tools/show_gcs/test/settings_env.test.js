// settings_env - the config file path must be overridable through the
// SHOW_GCS_CONFIG env var so automated drivers (tools/ui_drive.js) can
// run against a throwaway config instead of the operator's real one.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');
const fs = require('fs');
process.env.SHOW_GCS_CONFIG =
    path.join(os.tmpdir(), `showgcs-env-${process.pid}.json`);
const settings = require('../settings.js');

test('SHOW_GCS_CONFIG env selects the config file path', () => {
    assert.strictEqual(settings.FILE, process.env.SHOW_GCS_CONFIG);
});

test('save/load through the env-selected path round-trips groups', () => {
    const cfg = settings.load();
    cfg.groups['3'].name = 'env-wave';
    cfg.groups['3'].sysids = [7, 8];
    assert.ok(settings.save(cfg));
    const back = settings.load();
    assert.strictEqual(back.groups['3'].name, 'env-wave');
    assert.deepStrictEqual(back.groups['3'].sysids, [7, 8]);
    fs.unlinkSync(settings.FILE);
});
