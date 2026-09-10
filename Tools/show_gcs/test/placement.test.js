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

// θ 契约：机位摆在正确的场地位点上就必须命中，而不是被判 overDev。
// 这条用例在修复前会失败（现状忽略 θ，dev=141.4 m）。
test('assign applies the dance orientation before matching (theta=90)', () => {
    // 设计点正东 100 m；θ=90° 后应在场地 north=-100 / east=0
    const files = [{ name: 'a', designed: { x: 100, y: 0 } }];
    const vehicles = [{ sysid: 1, rx: 0, ry: -100 }];
    const plan = assign(files, vehicles, { devThreshold: 1, orientation: 90 });
    assert.strictEqual(plan.match.length, 1, JSON.stringify(plan));
    assert.strictEqual(plan.match[0].sysid, 1);
    assert.ok(plan.match[0].dev < 1e-6, 'dev ' + plan.match[0].dev);
    assert.deepStrictEqual(plan.overDev, []);
    // 场地位点固定，供渲染层直接绘制
    assert.ok(Math.abs(plan.match[0].siteEast) < 1e-9,
        'siteEast ' + plan.match[0].siteEast);
    assert.ok(Math.abs(plan.match[0].siteNorth + 100) < 1e-9,
        'siteNorth ' + plan.match[0].siteNorth);
    assert.strictEqual(plan.orientation, 90);
});

test('assign without orientation keeps the unrotated design point', () => {
    const files = [{ name: 'a', designed: { x: 100, y: 0 } }];
    const plan = assign(files, [{ sysid: 1, rx: 100, ry: 0 }],
        { devThreshold: 1 });
    assert.strictEqual(plan.match.length, 1);
    assert.strictEqual(plan.orientation, 0);
    assert.ok(Math.abs(plan.match[0].siteEast - 100) < 1e-9);
});

test('assign returns a self-describing plan', () => {
    const plan = assign([], [], { devThreshold: 2.5, orientation: 30 });
    assert.strictEqual(plan.devThreshold, 2.5);
    assert.strictEqual(plan.orientation, 30);
});
