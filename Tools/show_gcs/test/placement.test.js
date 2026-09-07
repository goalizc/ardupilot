// placement - geometry-based assignment of show files to ground vehicles.
const test = require('node:test');
const assert = require('node:assert');
const { assign } = require('../fleet/placement.js');

test('assign matches each file to the nearest vehicle, min total dev', () => {
    const files = [{ name: 'a', designed: { x: 0, y: 0 } },
                   { name: 'b', designed: { x: 10, y: 0 } }];
    const vehicles = [{ sysid: 1, rx: 0.1, ry: 0.1 },
                      { sysid: 2, rx: 9.9, ry: 0.1 }];
    const plan = assign(files, vehicles, { devThreshold: 1 });
    assert.strictEqual(plan.match.length, 2);
    assert.strictEqual(plan.match[0].file, 'a');
    assert.strictEqual(plan.match[0].sysid, 1);
    assert.strictEqual(plan.match[1].file, 'b');
    assert.strictEqual(plan.match[1].sysid, 2);
    assert.deepStrictEqual(plan.conflicts, []);
    assert.deepStrictEqual(plan.missingFiles, []);
    assert.deepStrictEqual(plan.overDev, []);
});

test('assign flags a file with no vehicle as missing (R3)', () => {
    const files = [{ name: 'a', designed: { x: 0, y: 0 } },
                   { name: 'b', designed: { x: 99, y: 99 } }];
    const vehicles = [{ sysid: 1, rx: 0, ry: 0 }];
    const plan = assign(files, vehicles, { devThreshold: 1 });
    assert.deepStrictEqual(plan.missingFiles, ['b']);
});

test('assign lists an over-threshold vehicle in overDev (R4)', () => {
    const files = [{ name: 'a', designed: { x: 100, y: 0 } }];
    const vehicles = [{ sysid: 1, rx: 0, ry: 0 }];
    const plan = assign(files, vehicles, { devThreshold: 1 });
    assert.strictEqual(plan.overDev.length, 1);
    assert.strictEqual(plan.overDev[0].sysid, 1);
    assert.deepStrictEqual(plan.conflicts, []);
});

test('assign never lets one vehicle serve two files (R1)', () => {
    const files = [{ name: 'a', designed: { x: 0, y: 0 } },
                   { name: 'b', designed: { x: 0.1, y: 0.1 } }];
    const vehicles = [{ sysid: 1, rx: 0, ry: 0 }];   // only one vehicle
    const plan = assign(files, vehicles, { devThreshold: 1 });
    assert.strictEqual(plan.match.length, 1);   // one file gets the only vehicle
    assert.strictEqual(plan.missingFiles.length + plan.overDev.length, 1);
});
