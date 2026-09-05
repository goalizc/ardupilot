const test = require('node:test');
const assert = require('node:assert');
const { FleetManager } = require('../fleet/manager.js');

test('heartbeat updates armed and freshness', () => {
    const fm = new FleetManager();
    fm.addVehicle(1, 'a1');
    fm.onHeartbeat(1, true, 31, 1000);
    fm.refreshDerived(4000);
    const v = fm.vehicle(1);
    assert.strictEqual(v.armed, true);
    assert.strictEqual(v.mode, 31);
    assert.strictEqual(v.alert, 'warn');       // 3s without heartbeat
    fm.onHeartbeat(1, true, 31, 4100);
    fm.refreshDerived(4500);
    assert.strictEqual(fm.vehicle(1).alert, 'none');
});

test('status error stage raises alert', () => {
    const fm = new FleetManager();
    fm.addVehicle(1, 'a1');
    fm.onHeartbeat(1, true, 31, 1000);
    fm.onStatus(1, { stageName: 'error', authorized: true, loaded: true,
                     startSet: true, flags: 0x07 }, 1000);
    fm.refreshDerived(1000);
    assert.strictEqual(fm.vehicle(1).alert, 'error');
});

test('dirty tracks changes since last call', () => {
    const fm = new FleetManager();
    fm.addVehicle(1, 'a1');
    fm.addVehicle(2, 'a2');
    fm.onHeartbeat(1, false, 0, 1000);
    assert.deepStrictEqual([...fm.refreshDerived(1000)].sort(), [1, 2]);
    assert.deepStrictEqual(fm.refreshDerived(1000), []);
    fm.onHeartbeat(1, true, 0, 1500);
    assert.deepStrictEqual(fm.refreshDerived(1500), [1]);
});

test('telemetry stored per vehicle', () => {
    const fm = new FleetManager();
    fm.addVehicle(1, 'a1');
    fm.onTelemetry(1, { battVolt: 3.5, health: { gps: false } }, 1000);
    const v = fm.vehicle(1);
    assert.strictEqual(v.telemetry.battVolt, 3.5);
    assert.strictEqual(v.telemetry.health.gps, false);
});

test('statustext keywords raise warn', () => {
    const fm = new FleetManager();
    fm.addVehicle(1, 'a1');
    fm.onHeartbeat(1, true, 31, 1000);
    fm.onText(1, 'EKF variance high', 1000);
    fm.refreshDerived(1000);
    assert.strictEqual(fm.vehicle(1).alert, 'warn');
});
