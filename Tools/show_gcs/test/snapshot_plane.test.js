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

test('no origin or no gps leaves the plane fields out', () => {
    const fm = new FleetManager();
    fm.addVehicle(1, 's1');
    fm.onTelemetry(1, { lat: 0, lon: 0 }, 1000);
    const noOrigin = snapshot(fm, null).vehicles[0];
    assert.strictEqual(noOrigin.x, undefined);
    const noGps = snapshot(fm, ORIGIN).vehicles[0];   // lat/lon 0 valid? use none
    assert.ok(noGps.x !== undefined);                 // origin + 0/0 -> (0,0)
    const fm2 = new FleetManager();
    fm2.addVehicle(1, 's1');
    fm2.onTelemetry(1, { battVolt: 4.0 }, 1000);
    assert.strictEqual(snapshot(fm2, ORIGIN).vehicles[0].x, undefined);
});
