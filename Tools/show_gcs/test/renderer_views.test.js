// renderer_views - pure layout/hit math of the point-field view and
// readout aggregation (visual v2: ground-plane tiling from top-left).
const test = require('node:test');
const assert = require('node:assert');

test('points tile from the top-left at nominal cell pitch', async () => {
    const { layoutFor, cellCenter, CELL_BASE, PAD } =
        await import('../renderer/views/points.js');
    const L = layoutFor(1000, 600, 3);
    assert.strictEqual(L.cell, CELL_BASE);         // sparse: full pitch
    assert.ok(L.cols >= 10);
    const p0 = cellCenter(1000, 600, 3, 0);
    assert.ok(p0.x < CELL_BASE + PAD && p0.y < CELL_BASE + PAD,
        'first point sits in the top-left corner');
    const p1 = cellCenter(1000, 600, 3, 1);
    assert.ok(p1.x > p0.x && p1.y === p0.y, 'second point rows right');
    // not centred: a lone vehicle stays at the corner
    assert.ok(cellCenter(1000, 600, 1, 0).x < CELL_BASE + PAD);
});

test('points shrink pitch only when the fleet overflows', async () => {
    const { layoutFor } = await import('../renderer/views/points.js');
    const big = layoutFor(400, 200, 2000);          // 2000 points, small field
    assert.ok(big.cell < 30);
    const rows = Math.ceil(2000 / big.cols);
    assert.ok(big.m + rows * big.cell <= 200, 'all rows stay in the field');
});

test('points indexAt maps a click to the owning vehicle row-major', async () => {
    const { indexAt, cellCenter, layoutFor, PAD } =
        await import('../renderer/views/points.js');
    const p0 = cellCenter(1000, 600, 9, 0);
    assert.strictEqual(indexAt(1000, 600, 9, p0.x, p0.y), 0);
    const p8 = cellCenter(1000, 600, 9, 8);
    assert.strictEqual(indexAt(1000, 600, 9, p8.x, p8.y), 8);
    // left of the margin, or one cell past the last point, misses
    assert.strictEqual(indexAt(1000, 600, 9, PAD - 2, p0.y), -1);
    assert.strictEqual(indexAt(1000, 600, 9, p8.x + layoutFor(1000, 600, 9)
        .cell + 1, p8.y), -1);
    assert.strictEqual(indexAt(1000, 600, 0, 10, 10), -1);
});

test('points radiusOf caps and floors', async () => {
    const { radiusOf } = await import('../renderer/views/points.js');
    assert.strictEqual(radiusOf(42), 8);            // cap
    assert.strictEqual(radiusOf(12), 3);            // floor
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
