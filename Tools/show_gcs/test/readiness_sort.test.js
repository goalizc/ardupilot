// readiness_sort - column sorting of the readiness table: numeric
// columns compare numerically, nulls go last, direction flips, and
// ties break by sysid.
const test = require('node:test');
const assert = require('node:assert');

const mk = (sysid, patch = {}) => Object.assign({
    sysid, label: `U${sysid}`, ready: true, reasons: [],
    stage: 'waiting',
    parts: { loaded: true, authorized: true, startSet: true, gpsFix: 3,
        rtkFix: null, battVolt: 4.0, fwVersion: '4.6.0', clockDiffMs: null },
}, patch);

test('compareRows sorts numbers numerically and flips with dir', async () => {
    const { compareRows } = await import('../renderer/widgets/readiness.js');
    const rows = [
        mk(1, { parts: { battVolt: 4.0 } }),
        mk(2, { parts: { battVolt: 3.55 } }),
        mk(3, { parts: { battVolt: 3.9 } }),
    ];
    const asc = compareRows(rows, 'volt', 'asc');
    assert.deepStrictEqual(asc.map((r) => r.sysid), [2, 3, 1]);
    const desc = compareRows(rows, 'volt', 'desc');
    assert.deepStrictEqual(desc.map((r) => r.sysid), [1, 3, 2]);
});

test('compareRows keeps missing values last and breaks ties by sysid',
    async () => {
        const { compareRows } = await import('../renderer/widgets/readiness.js');
        const rows = [
            mk(1, { parts: { battVolt: null } }),
            mk(2, { parts: { battVolt: 3.9 } }),
            mk(3, { parts: { battVolt: 3.9 } }),
        ];
        const asc = compareRows(rows, 'volt', 'asc');
        assert.deepStrictEqual(asc.map((r) => r.sysid), [2, 3, 1]);
        const bySys = compareRows(rows, 'sysid', 'desc');
        assert.deepStrictEqual(bySys.map((r) => r.sysid), [3, 2, 1]);
    });
