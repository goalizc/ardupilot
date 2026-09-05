// bench_assert - the thousand-vehicle benchmark must run and process
// the expected volume without throwing (spec 7.3 / plan B9).
const test = require('node:test');
const assert = require('node:assert');
const { runBench } = require('../tools/bench.js');

test('bench runs 1000 vehicles without throwing', async () => {
    const stats = await runBench({ count: 1000, seconds: 2, hz: 5 });
    assert.ok(stats.msgCount >= 1000 * 2 * 5);
    assert.ok(stats.elapsedMs > 0);
    assert.ok(stats.snapshots >= 2);
});
