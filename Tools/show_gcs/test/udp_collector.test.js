const test = require('node:test');
const assert = require('node:assert');
const { sysidOf } = require('../link/udp_collector.js');

test('mavlink2 frame sysid extraction', () => {
    // mavlink2 header: len, incompat, compat, seq, sysid(byte 5)
    const frame = Buffer.from([0xfd, 9, 0, 0, 0, 42, 1, 0, 0, 0, 0]);
    assert.strictEqual(sysidOf(frame), 42);
});

test('non-mavlink2 frame returns null', () => {
    assert.strictEqual(sysidOf(Buffer.from([0xfe, 1, 2, 3])), null);
    assert.strictEqual(sysidOf(Buffer.alloc(0)), null);
    assert.strictEqual(sysidOf(null), null);
});
