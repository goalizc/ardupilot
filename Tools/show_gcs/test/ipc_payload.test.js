const test = require('node:test');
const assert = require('node:assert');
const { FleetManager } = require('../fleet/manager.js');
const { snapshot } = require('../main_snapshot.js');

test('snapshot keeps only UI fields', () => {
    const fm = new FleetManager();
    fm.addVehicle(1, 'wave1-01');
    fm.onHeartbeat(1, true, 31, 1000);
    fm.onStatus(1, { stageName: 'performing', authorized: true,
                     loaded: true, startSet: true }, 1000);
    fm.refreshDerived(1000);
    const s = snapshot(fm);
    assert.strictEqual(s.vehicles.length, 1);
    const v = s.vehicles[0];
    assert.deepStrictEqual(
        Object.keys(v).sort(),
        ['alert', 'armed', 'durationMs', 'label', 'linkAgeMs', 'mode', 'stage', 'sysid']);
    assert.strictEqual(v.stage, 'performing');
    assert.strictEqual(v.armed, true);
});

test('snapshot stays small under load', () => {
    const fm = new FleetManager();
    for (let i = 1; i <= 1000; i++) {
        fm.addVehicle(i, `u${i}`);
    }
    fm.refreshDerived(1000);
    const s = snapshot(fm);
    assert.strictEqual(s.vehicles.length, 1000);
    // rough size guard: 1000 minimal records should stay far under 1MB
    assert.ok(JSON.stringify(s).length < 1_000_000);
});
