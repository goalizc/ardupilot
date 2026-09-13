// upload_bench - the measuring tool's pure parts.  The CLI itself needs a
// running SITL fleet and is exercised by the stage-0 evidence run, not here.
const test = require('node:test');
const assert = require('node:assert');
const { planUpload, runPool, summarise } =
    require('../tools/upload_bench.js');

test('planUpload counts chunks at the protocol limit and the round trips',
    () => {
        // 239 B per WRITE (MAVLink FTP size is a uint8)
        assert.deepStrictEqual(planUpload(600), { chunks: 3, roundTrips: 5 });
        // the two file sizes the spec compares, pinned so the spec's table
        // cannot silently drift from this tool
        assert.strictEqual(planUpload(439 * 1024).chunks, 1881);
        assert.strictEqual(planUpload(29 * 1024).chunks, 125);
        assert.deepStrictEqual(planUpload(0), { chunks: 0, roundTrips: 2 });
    });

test('runPool keeps at most `limit` jobs in flight and preserves order',
    async () => {
        let live = 0;
        let peak = 0;
        const out = await runPool([1, 2, 3, 4, 5], 2, async (n) => {
            live++;
            peak = Math.max(peak, live);
            await new Promise((r) => setTimeout(r, 5));
            live--;
            return n * 2;
        });
        assert.strictEqual(peak, 2);
        assert.deepStrictEqual(out, [2, 4, 6, 8, 10]);
    });

test('summarise aggregates the run records', () => {
    const runs = [
        { ok: true, ms: 100, bytes: 29696, chunks: 125 },
        { ok: false, ms: 300, bytes: 29696, chunks: 125, reason: 'timeout' },
        { ok: true, ms: 200, bytes: 29696, chunks: 125 },
    ];
    const s = summarise(runs);
    assert.strictEqual(s.drones, 3);
    assert.strictEqual(s.ok, 2);
    assert.strictEqual(s.failed, 1);
    assert.strictEqual(s.bytes, 3 * 29696);
    assert.strictEqual(s.chunks, 3 * 125);
    // roundTrips = chunks + 2 per drone (OPEN + TERMINATE)
    assert.strictEqual(s.roundTrips, 3 * 127);
    assert.strictEqual(s.wallMs, 300);          // slowest drone, not the sum
    assert.strictEqual(s.perDroneMs, 100);      // mean of the per-drone times
});
