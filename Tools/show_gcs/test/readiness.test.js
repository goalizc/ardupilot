// readiness - near-field fleet readiness evaluation (spec 5.0a).
// Pure: given the manager's vehicle states it produces one row per
// vehicle with the STATUS bits, GPS/RTK, firmware and battery gates,
// plus a fleet-level summary.  RTK and clock are shown as info (the
// SITL demo has no RTK); gating gates: loaded, authorized, startSet,
// stage=waiting, GPS 3D fix, firmware present, battery above threshold.
const test = require('node:test');
const assert = require('node:assert');
const { vehicleReady, fleetReadiness } = require('../fleet/readiness.js');

function state(sysid, extra = {}) {
    const v = {
        sysid, label: `U${sysid}`, armed: false, mode: 0,
        linkAgeMs: 0, alert: 'none',
        status: { stageName: 'waiting', loaded: true, authorized: true,
                  startSet: true },
        telemetry: { gpsFix: 3, battVolt: 4.0 },
        autopilot: { version: '4.6.0' },
        clock: null,
    };
    return Object.assign(v, extra);
}

test('a fully ready vehicle passes every gate', () => {
    const r = vehicleReady(state(1));
    assert.strictEqual(r.ready, true);
    assert.deepStrictEqual(r.reasons, []);
});

test('status gates mark a vehicle not ready with reasons', () => {
    const r = vehicleReady(state(1, {
        status: { stageName: 'performing', loaded: true,
                  authorized: false, startSet: true },
    }));
    assert.strictEqual(r.ready, false);
    assert.ok(r.reasons.some((x) => x.includes('未授权')));
    assert.ok(r.reasons.some((x) => x.includes('阶段')));
});

test('telemetry gates: gps below 3D fix blocks readiness', () => {
    const r = vehicleReady(state(1, { telemetry: { gpsFix: 1, battVolt: 4.0 } }));
    assert.strictEqual(r.ready, false);
    assert.ok(r.reasons.some((x) => x.includes('GPS')));
});

test('missing telemetry subscription is reported', () => {
    const r = vehicleReady(state(1, { telemetry: null }));
    assert.strictEqual(r.ready, false);
    assert.ok(r.reasons.some((x) => x.includes('遥测')));
});

test('low battery blocks readiness', () => {
    const r = vehicleReady(state(1, { telemetry: { gpsFix: 3, battVolt: 3.2 } }));
    assert.strictEqual(r.ready, false);
    assert.ok(r.reasons.some((x) => x.includes('电量')));
});

test('error-stage and offline vehicles are not ready', () => {
    assert.strictEqual(vehicleReady(state(1, { status: { stageName: 'error' } }))
        .ready, false);
    const offline = state(2, { status: null, telemetry: null, autopilot: null });
    assert.strictEqual(vehicleReady(offline).ready, false);
});

test('fleetReadiness aggregates rows and version consistency', () => {
    const vehicles = new Map();
    vehicles.set(1, state(1));
    vehicles.set(2, state(2));
    vehicles.set(3, state(3, { status: { stageName: 'waiting', loaded: true,
        authorized: true, startSet: true }, telemetry: { gpsFix: 1 } }));
    const r = fleetReadiness(vehicles);
    assert.strictEqual(r.rows.length, 3);
    assert.strictEqual(r.readyCount, 2);
    assert.strictEqual(r.versionConsistent, true);
    assert.strictEqual(r.rows.find((x) => x.sysid === 3).ready, false);
});
