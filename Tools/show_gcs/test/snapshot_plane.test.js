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

test('snapshot carries the measured altitude and the show datum', () => {
    const M = new FleetManager();
    M.addVehicle(1, 'U1');
    M.onHeartbeat(1, false, 0, Date.now());
    M.onTelemetry(1, { lat: -35.353, lon: 149.175, altM: 610.5 }, Date.now());
    M.onParamValue(1, 'SHOW_ORIGIN_AMSL', 600000, Date.now());   // mm
    const snap = snapshot(M, { lat: -35.353261, lng: 149.175230, orientation: 0 });
    assert.strictEqual(snap.vehicles[0].alt, 610.5);
    assert.strictEqual(snap.originAmsl, 600);       // mm -> m
    assert.strictEqual(snap.originAmslConsistent, true);
});

test('originAmsl is null while no vehicle reported the parameter', () => {
    const M = new FleetManager();
    M.addVehicle(1, 'U1');
    M.onHeartbeat(1, false, 0, Date.now());
    const snap = snapshot(M, { lat: -35.35, lng: 149.17, orientation: 0 });
    assert.strictEqual(snap.originAmsl, null);
    assert.strictEqual(snap.originAmslConsistent, false);
});

test('originAmsl treats the firmware default 0 as no datum', () => {
    // SHOW_ORIGIN_AMSL defaults to 0 = unset; reporting it as a sea-level datum
    // would make every height comparison nonsense
    const M = new FleetManager();
    M.addVehicle(1, 'U1');
    M.onHeartbeat(1, false, 0, Date.now());
    M.onParamValue(1, 'SHOW_ORIGIN_AMSL', 0, Date.now());
    const snap = snapshot(M, { lat: -35.35, lng: 149.17, orientation: 0 });
    assert.strictEqual(snap.originAmsl, null);
    assert.strictEqual(snap.originAmslConsistent, false);
});

test('the snapshot carries the relative altitude too', () => {
    const M = new FleetManager();
    M.addVehicle(1, 'U1');
    M.onHeartbeat(1, false, 0, Date.now());
    M.onTelemetry(1, { lat: -35.353, lon: 149.175, altM: 610.5, relAltM: 10.5 },
        Date.now());
    const snap = snapshot(M, { lat: -35.353261, lng: 149.175230, orientation: 0 });
    assert.strictEqual(snap.vehicles[0].alt, 610.5);
    assert.strictEqual(snap.vehicles[0].relAlt, 10.5);
});

test('originAmslConsistent is false when the fleet disagrees', () => {
    const M = new FleetManager();
    for (const s of [1, 2]) {
        M.addVehicle(s, `U${s}`);
        M.onHeartbeat(s, false, 0, Date.now());
    }
    M.onParamValue(1, 'SHOW_ORIGIN_AMSL', 600000, Date.now());
    M.onParamValue(2, 'SHOW_ORIGIN_AMSL', 640000, Date.now());   // 40 m apart
    const snap = snapshot(M, { lat: -35.35, lng: 149.17, orientation: 0 });
    assert.strictEqual(snap.originAmsl, 600);
    assert.strictEqual(snap.originAmslConsistent, false);
});

test('the snapshot carries the vehicle gps fix type', () => {
    const fm = new FleetManager();
    fm.addVehicle(1, 's1');
    fm.onTelemetry(1, { lat: 0, lon: 0.0008983, gpsFix: 6 }, 1000);
    assert.strictEqual(snapshot(fm, ORIGIN).vehicles[0].fix, 6);
    // 没报定位类型的机不带这个键（快照只带 UI 真要用的字段）
    const fm2 = new FleetManager();
    fm2.addVehicle(1, 's1');
    fm2.onTelemetry(1, { lat: 0, lon: 0 }, 1000);
    assert.strictEqual(snapshot(fm2, ORIGIN).vehicles[0].fix, undefined);
});

test('the snapshot carries the operator datum on the origin', () => {
    const fm = new FleetManager();
    fm.addVehicle(1, 's1');
    fm.onTelemetry(1, { lat: 0, lon: 0 }, 1000);
    const snap = snapshot(fm, { ...ORIGIN, amsl: 615,
        amslFrom: { sysid: 1, at: 1, alt: 620, relAlt: 5 } });
    assert.strictEqual(snap.planeOrigin.amsl, 615);
    assert.strictEqual(snap.planeOrigin.amslFrom.sysid, 1);
});
