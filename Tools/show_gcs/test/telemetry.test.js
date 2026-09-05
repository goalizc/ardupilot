// telemetry - pure translation from decoded MAVLink telemetry
// messages to the per-vehicle telemetry cache fields (spec 4.2).
// The link layer feeds message objects here; the field names below are
// the single place that maps streams to the telemetry shape, mirrored
// by filters.js TELEMETRY_ALIAS.
const test = require('node:test');
const assert = require('node:assert');
const { fromMessage, ekfHealthy } = require('../link/telemetry.js');

test('ATTITUDE maps roll/pitch', () => {
    assert.deepStrictEqual(fromMessage({ name: 'ATTITUDE', roll: 0.2, pitch: -0.4 }),
        { roll: 0.2, pitch: -0.4 });
});

test('BATTERY_STATUS maps first cell voltage and remaining pct', () => {
    assert.deepStrictEqual(fromMessage({
        name: 'BATTERY_STATUS',
        voltages: [4.05, 3.98], battery_remaining: 80,
    }), { battVolt: 4.05, battPct: 80 });
    assert.deepStrictEqual(fromMessage({
        name: 'BATTERY_STATUS', voltages: [], battery_remaining: -1,
    }), {});
});

test('GPS_RAW_INT maps fix type and RTK state', () => {
    assert.deepStrictEqual(fromMessage({ name: 'GPS_RAW_INT', fix_type: 3,
        satellites_visible: 14 }), { gpsFix: 3, rtkFix: null, satellites: 14 });
    assert.deepStrictEqual(fromMessage({ name: 'GPS_RAW_INT', fix_type: 6,
        satellites_visible: 20 }), { gpsFix: 6, rtkFix: 6, satellites: 20 });
});

test('RADIO_STATUS maps rssi', () => {
    assert.deepStrictEqual(fromMessage({ name: 'RADIO_STATUS', rssi: 88 }),
        { rssi: 88 });
});

test('SYS_STATUS maps sensor health bits', () => {
    const t = fromMessage({
        name: 'SYS_STATUS',
        onboard_control_sensors_present: 0xFFFF,
        onboard_control_sensors_health: 0xFFFF,
    });
    assert.strictEqual(t.health.gps, true);
    assert.strictEqual(t.health.mag, true);
    const bad = fromMessage({
        name: 'SYS_STATUS',
        onboard_control_sensors_present: 0xFFFF,
        onboard_control_sensors_health: 0xFFFF & ~32,     // GPS unhealthy
    });
    assert.strictEqual(bad.health.gps, false);
});

test('EKF_STATUS_REPORT healthy when core estimates valid', () => {
    assert.strictEqual(ekfHealthy(0x1F), true);    // all five core flags
    assert.strictEqual(ekfHealthy(0x03), false);   // attitude + velh only
    assert.strictEqual(ekfHealthy(0), false);
});

test('unknown messages translate to null', () => {
    assert.strictEqual(fromMessage({ name: 'HEARTBEAT' }), null);
});
