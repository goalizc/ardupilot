// snapshot_plane - snapshot attaches plane x/y/heading when a show
// origin is configured and the vehicle reports GPS.
const test = require('node:test');
const assert = require('node:assert');
const { FleetManager } = require('../fleet/manager.js');
const { snapshot } = require('../main_snapshot.js');

const ORIGIN = { lat: 0, lng: 0, orientation: 0 };

test('snapshot attaches plane x/y/heading with an origin', () => {
    const fm = new FleetManager();
    fm.addVehicle(1, 's1');
    fm.onTelemetry(1, { lat: 0, lon: 0.0008983, yawDeg: 90 }, 1000);
    const v = snapshot(fm, ORIGIN).vehicles[0];
    // C_g: x=east, y=north.  100m east -> x=+100, y≈0.
    assert.ok(Math.abs(v.x - 100) < 0.5, `x=${v.x}`);
    assert.ok(Math.abs(v.y) < 0.5, `y=${v.y}`);
    assert.strictEqual(v.heading, 90);
});

test('no origin falls back to the min-GPS corner (auto origin)', () => {
    const fm = new FleetManager();
    fm.addVehicle(1, 's1');
    fm.addVehicle(2, 's2');
    fm.onTelemetry(1, { lat: 10, lon: 20 }, 1000);
    fm.onTelemetry(2, { lat: 8, lon: 15 }, 1000);   // min lat/lng = 8,15
    const v = snapshot(fm, null).vehicles[0];
    // auto origin = (8,15) -> s1 (10,20) is north+east of it
    assert.ok(typeof v.x === 'number' && typeof v.y === 'number',
        'auto origin yields x/y: ' + JSON.stringify({x:v.x,y:v.y}));
});

test('no gps still leaves the plane fields out', () => {
    const fm = new FleetManager();
    fm.addVehicle(1, 's1');
    fm.onTelemetry(1, { battVolt: 4.0 }, 1000);
    assert.strictEqual(snapshot(fm, ORIGIN).vehicles[0].x, undefined);
    assert.strictEqual(snapshot(fm, null).vehicles[0].x, undefined);
});

test('snapshot carries the planeOrigin so the renderer can seed theta', () => {
    const fm = new FleetManager();
    fm.addVehicle(1, 's1');
    fm.onTelemetry(1, { lat: 0, lon: 0.0008983 }, 1000);
    const snap = snapshot(fm, { lat: 0, lng: 0, orientation: 45 });
    assert.deepStrictEqual(snap.planeOrigin,
        { lat: 0, lng: 0, orientation: 45 });
});

test('snapshot falls back to the auto origin with orientation 0', () => {
    const fm = new FleetManager();
    fm.addVehicle(1, 's1');
    fm.onTelemetry(1, { lat: 10, lon: 20 }, 1000);
    const snap = snapshot(fm, null);
    assert.ok(snap.planeOrigin, 'auto origin present');
    assert.strictEqual(snap.planeOrigin.orientation, 0);
});

test('snapshot planeOrigin is null with no origin and no GPS', () => {
    const fm = new FleetManager();
    fm.addVehicle(1, 's1');
    const snap = snapshot(fm, null);
    assert.strictEqual(snap.planeOrigin, null);
});
