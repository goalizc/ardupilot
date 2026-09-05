// settings_fallback - when the primary config path is not writable
// (read-only HOME, sandboxed tool), save/load must transparently fall
// back to the tool directory so groups/theme persist anyway.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');
const fs = require('fs');
process.env.SHOW_GCS_CONFIG = '/proc/showgcs-unwritable.json';  // always fails
const settings = require('../settings.js');

test('save falls back to the tool dir when the primary path is unwritable', () => {
    const cfg = settings.load();
    cfg.groups['4'].name = 'fb-wave';
    cfg.groups['4'].sysids = [5, 6];
    assert.ok(settings.save(cfg), 'save succeeds via fallback');
    assert.notStrictEqual(settings.FILE, settings.fallbackFile);
    assert.ok(fs.existsSync(settings.fallbackFile));
    const back = settings.load();
    assert.strictEqual(back.groups['4'].name, 'fb-wave');
    assert.deepStrictEqual(back.groups['4'].sysids, [5, 6]);
});

test.after(() => {
    try { fs.unlinkSync(settings.fallbackFile); } catch (_) {}
});
