// renderer_views - pure layout/hit math shared by the point-field and
// timeline views (draw and hit must agree on the geometry).
const test = require('node:test');
const assert = require('node:assert');

test('points gridDims lays a square-ish grid covering all vehicles', async () => {
    const { gridDims } = await import('../renderer/views/points.js');
    const { cols, rows } = gridDims(1000, 500, 3);
    assert.ok(cols * rows >= 3);
    assert.strictEqual(gridDims(2000, 2000, 1).cols, 1);
    assert.strictEqual(gridDims(2000, 2000, 1).rows, 1);
    const nine = gridDims(300, 300, 9);
    assert.deepStrictEqual([nine.cols, nine.rows], [3, 3]);
});

test('points radiusOf caps at 7px and never below 3px', async () => {
    const { radiusOf } = await import('../renderer/views/points.js');
    assert.strictEqual(radiusOf(200, 200), 7);        // cap
    assert.strictEqual(radiusOf(10, 10), 3);          // floor
    assert.strictEqual(radiusOf(40, 40), 7);          // 11.2 -> capped
    const mid = radiusOf(20, 20);                     // 5.6 -> in band
    assert.ok(mid > 3 && mid < 7);
});

test('points indexAt maps a click to the owning vehicle row-major', async () => {
    const { indexAt } = await import('../renderer/views/points.js');
    // 3x3 grid on 300x300
    assert.strictEqual(indexAt(300, 300, 9, 10, 10), 0);
    assert.strictEqual(indexAt(300, 300, 9, 250, 250), 8);
    assert.strictEqual(indexAt(300, 300, 9, 150, 150), 4);
    // sparse: n=3 on a wide field -> 3 columns, 1 row
    assert.strictEqual(indexAt(900, 300, 3, 80, 150), 0);
    assert.strictEqual(indexAt(900, 300, 3, 800, 150), 2);
    // outside the grid -> -1
    assert.strictEqual(indexAt(300, 300, 3, 299, 299), -1);
    assert.strictEqual(indexAt(300, 300, 0, 10, 10), -1);
});

test('timeline row metrics and hit agree with the drawn rows', async () => {
    const { rowMetrics, rowIndexAt } =
        await import('../renderer/views/timeline.js');
    const { rowH } = rowMetrics(500, 3);
    assert.strictEqual(rowH, 500 / 3);
    assert.strictEqual(rowIndexAt(500, 3, rowH * 1.1), 1);
    assert.strictEqual(rowIndexAt(500, 3, rowH * 3.5), -1);
    // rows never collapse below 22px
    assert.strictEqual(rowMetrics(40, 3).rowH, 22);
});

test('topbar summarize aggregates readouts from a snapshot', async () => {
    const { summarize } = await import('../renderer/widgets/topbar.js');
    const c = summarize([
        { alert: 'none', linkAgeMs: 100 },
        { alert: 'warn', linkAgeMs: 3200 },
        { alert: 'error', linkAgeMs: 80 },
    ]);
    assert.strictEqual(c.online, 1);
    assert.strictEqual(c.warn, 1);
    assert.strictEqual(c.error, 1);
    assert.strictEqual(c.total, 3);
    assert.strictEqual(c.maxAge, 3200);
});
