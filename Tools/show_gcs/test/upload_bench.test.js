// upload_bench - the measuring tool's pure parts.  The CLI itself needs a
// running SITL fleet and is exercised by the stage-0 evidence run, not here.
const test = require('node:test');
const assert = require('node:assert');
const { planUpload, runPool, summarise, makeBenchBuffer } =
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

test('makeBenchBuffer is the deterministic payload the evidence quotes',
    () => {
        // The baseline evidence verified the uploaded files on disk against
        // this payload, so the pattern is pinned here rather than assumed.
        const big = makeBenchBuffer(439 * 1024);
        assert.strictEqual(big.length, 439 * 1024);   // the requested size
        // i & 0xff, so it wraps at 256 instead of growing: index 255 is 255
        // and index 256 starts over at 0
        assert.deepStrictEqual(
            [0, 255, 256, big.length - 1].map((i) => big[i]),
            [0, 255, 0, (big.length - 1) & 0xff]);
        assert.ok(makeBenchBuffer(439 * 1024).equals(big),
            'the same size yields identical bytes');
        // and the pattern is positional, so a different size differs only in
        // its tail: 29 KB is not the 439 KB payload, it is its prefix
        const small = makeBenchBuffer(29 * 1024);
        assert.ok(!small.equals(big));
        assert.ok(small.equals(big.subarray(0, small.length)));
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

test('runPool falls back to a limit of 1 for a non-finite limit',
    async () => {
        // --concurrency x parses to NaN; Math.min(NaN, n) is NaN, so a naive
        // pool would spawn zero workers and resolve holes without ever
        // calling fn
        const items = [1, 2, 3];
        const seen = [];
        let live = 0;
        let peak = 0;
        const out = await runPool(items, NaN, async (n) => {
            live++;
            peak = Math.max(peak, live);
            await new Promise((r) => setTimeout(r, 1));
            seen.push(n);
            live--;
            return n * 2;
        });
        assert.strictEqual(peak, 1);            // serial, not zero workers
        assert.deepStrictEqual(seen, [1, 2, 3]); // every item ran exactly once
        assert.deepStrictEqual(out, [2, 4, 6]);  // and no undefined holes
        // an empty pool stays empty rather than throwing
        assert.deepStrictEqual(await runPool([], NaN, async () => {
            throw new Error('must not run');
        }), []);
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
    // mean of the SUCCESSFUL transfers only: (100 + 200) / 2.  The failed
    // run's 300 ms is a timeout, not a transfer time, so it is excluded --
    // averaging all attempts would give 200 and scoring the failure as 0
    // would give 100.
    assert.strictEqual(s.perDroneMs, 150);
    assert.notStrictEqual(s.perDroneMs, 200);   // not the mean of all attempts
    assert.notStrictEqual(s.perDroneMs, 100);   // not failures counted as 0
});

test('summarise defines perDroneMs over successes only, never over failures',
    () => {
        // one success and one timeout: the success alone gives 100, all
        // attempts would give 200, and scoring the timeout as 0 would give 50
        const mixed = summarise([
            { ok: true, ms: 100 }, { ok: false, ms: 300 }]);
        assert.strictEqual(mixed.perDroneMs, 100);
        assert.notStrictEqual(mixed.perDroneMs, 200);
        assert.notStrictEqual(mixed.perDroneMs, 50);
        // a timeout still delays the fleet, so it sets the wall time
        assert.strictEqual(mixed.wallMs, 300);
        assert.strictEqual(mixed.failed, 1);

        // no successes at all: there is no transfer time to average
        const none = summarise([{ ok: false, ms: 300 }]);
        assert.strictEqual(none.perDroneMs, 0);
        assert.strictEqual(none.wallMs, 300);
        assert.strictEqual(none.ok, 0);

        const empty = summarise([]);
        assert.strictEqual(empty.perDroneMs, 0);
        assert.strictEqual(empty.wallMs, 0);
    });
