const test = require('node:test');
const assert = require('node:assert');
const settings = require('../settings.js');

test('defaults always contain groups 1..9', () => {
    const cfg = settings.load();
    for (let i = 1; i <= 9; i++) {
        assert.ok(cfg.groups[String(i)]);
        assert.ok(Array.isArray(cfg.groups[String(i)].sysids));
    }
});

test('save/load round-trips groups', () => {
    // point at a temp file instead of the real config
    const os = require('os');
    const path = require('path');
    const fs = require('fs');
    const tmp = path.join(os.tmpdir(), `showgcs-test-${process.pid}.json`);
    const cfg = settings.load(tmp);
    cfg.groups['1'].name = 'wave1';
    cfg.groups['1'].sysids = [1, 2, 3];
    assert.ok(settings.save(cfg, tmp));
    const back = settings.load(tmp);
    assert.strictEqual(back.groups['1'].name, 'wave1');
    assert.deepStrictEqual(back.groups['1'].sysids, [1, 2, 3]);
    fs.unlinkSync(tmp);
});
