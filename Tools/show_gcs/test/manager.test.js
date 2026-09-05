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

test('telemetry fields merge across message types', () => {
    const fm = new FleetManager();
    fm.addVehicle(1, 'a1');
    fm.onTelemetry(1, { roll: 0.1, pitch: -0.2 }, 1000);
    fm.onTelemetry(1, { battVolt: 4.1, battPct: 90 }, 1001);
    const t = fm.vehicle(1).telemetry;
    assert.strictEqual(t.roll, 0.1);               // first fields kept
    assert.strictEqual(t.battVolt, 4.1);           // second fields added
});

test('telemetry health merges per sensor, not wholesale', () => {
    const fm = new FleetManager();
    fm.addVehicle(1, 'a1');
    fm.onTelemetry(1, { health: { gps: true, mag: false } }, 1000);
    fm.onTelemetry(1, { health: { gps: false } }, 1001);
    const h = fm.vehicle(1).telemetry.health;
    assert.strictEqual(h.gps, false);
    assert.strictEqual(h.mag, false);              // mag from first kept
});

test('param value cached and exposed as lastParam', () => {
    const fm = new FleetManager();
    fm.addVehicle(1, 'a1');
    fm.onParamValue(1, 'SHOW_STATUS_HZ', 1.0, 1000);
    const v = fm.vehicle(1);
    assert.strictEqual(v.params.SHOW_STATUS_HZ, 1.0);
    assert.deepStrictEqual(v.lastParam, { name: 'SHOW_STATUS_HZ', value: 1.0 });
});

test('autopilot version stored per vehicle', () => {
    const fm = new FleetManager();
    fm.addVehicle(1, 'a1');
    fm.onAutopilotVersion(1, { flightSw: 0x06020000, board: 0 }, 1000);
    assert.strictEqual(fm.vehicle(1).autopilot.flightSw, 0x06020000);
});

test('statustext keywords raise warn', () => {
    const fm = new FleetManager();
    fm.addVehicle(1, 'a1');
    fm.onHeartbeat(1, true, 31, 1000);
    fm.onText(1, 'EKF variance high', 1000);
    fm.refreshDerived(1000);
    assert.strictEqual(fm.vehicle(1).alert, 'warn');
});

test('setVehicleLink records transport info and touches the vehicle', () => {
    const fm = new FleetManager();
    fm.addVehicle(1, 'a1');
    fm.setVehicleLink(1, { type: 'udp', address: '127.0.0.1', port: 48196 });
    assert.deepStrictEqual(fm.vehicle(1).link,
        { type: 'udp', address: '127.0.0.1', port: 48196 });
    assert.deepStrictEqual([...fm.refreshDerived(1000)], [1]);
});

test('setVehicleLink is a no-op for an unknown sysid', () => {
    const fm = new FleetManager();
    fm.setVehicleLink(99, { type: 'tcp', address: 'x', port: 1 });
    assert.strictEqual(fm.vehicle(99), undefined);
});
