// detail_health - health/status derivation for the vehicle window
// (visual v2): per-item graded health (ok/warn/danger/off/unk) plus a
// summary grade.  Pure helpers from panels/detail.js.
const test = require('node:test');
const assert = require('node:assert');

async function load() {
    const m = await import('../renderer/panels/detail.js');
    return m;
}

function base() {
    return {
        sysid: 1, label: 'Unit-1', armed: false, mode: 31, connected: true,
        linkAgeMs: 200, alert: 'none',
        status: { stageName: 'waiting', loaded: true, authorized: true,
                  startSet: true, durationMs: 60000 },
        telemetry: { battVolt: 4.0, battPct: 80, rssi: 90, gpsFix: 3,
                     rtkFix: null,
                     health: { ekf: true, gps: true, mag: true } },
    };
}

test('healthy vehicle grades every item ok', async () => {
    const { healthItems, healthSummary } = await load();
    const items = healthItems(base());
    const by = Object.fromEntries(items.map((i) => [i.key, i.state]));
    assert.strictEqual(by.link, 'ok');
    assert.strictEqual(by.gps, 'ok');
    assert.strictEqual(by.ekf, 'ok');
    assert.strictEqual(by.mag, 'ok');
    assert.strictEqual(by.batt, 'ok');
    assert.strictEqual(by.sub, 'ok');
    assert.strictEqual(healthSummary(items), 'ok');
});

test('stale link, bad sensor and low battery escalate correctly', async () => {
    const { healthItems, healthSummary } = await load();
    const d = base();
    d.linkAgeMs = 5000;
    d.telemetry.battVolt = 3.3;
    d.telemetry.health.gps = false;
    d.telemetry.gpsFix = 0;
    const items = healthItems(d);
    const by = Object.fromEntries(items.map((i) => [i.key, i.state]));
    assert.strictEqual(by.link, 'warn');
    assert.strictEqual(by.batt, 'danger');
    assert.strictEqual(by.gps, 'danger');
    assert.strictEqual(by.ekf, 'ok');
    assert.strictEqual(healthSummary(items), 'danger');
});

test('missing telemetry yields unknown subscription and sensors', async () => {
    const { healthItems, healthSummary } = await load();
    const d = base();
    d.telemetry = null;
    const items = healthItems(d);
    const by = Object.fromEntries(items.map((i) => [i.key, i.state]));
    assert.strictEqual(by.sub, 'off');
    assert.strictEqual(by.gps, 'unk');
    assert.strictEqual(by.ekf, 'unk');
    assert.strictEqual(healthSummary(items), 'off');
});

test('fmtVersion decodes the packed flight stack version', async () => {
    const { fmtVersion } = await load();
    // 0x06020000 -> 6.2.0
    assert.strictEqual(fmtVersion(0x06020000), '6.2.0');
    assert.strictEqual(fmtVersion(0x04090000), '4.9.0');
    assert.strictEqual(fmtVersion(null), '-');
    assert.strictEqual(fmtVersion(undefined), '-');
});

test('originFromVehicle keeps the current orientation', async () => {
    const { originFromVehicle } = await load();
    // keeps a numeric orientation from the current origin
    assert.deepStrictEqual(
        originFromVehicle(-35.36, 149.16, { orientation: 5 }),
        { lat: -35.36, lng: 149.16, orientation: 5 });
    // default orientation 0 when there is no current origin
    assert.deepStrictEqual(
        originFromVehicle(-35.36, 149.16, null),
        { lat: -35.36, lng: 149.16, orientation: 0 });
    // drops a non-numeric orientation
    assert.deepStrictEqual(
        originFromVehicle(-35.36, 149.16, { orientation: 'x' }),
        { lat: -35.36, lng: 149.16, orientation: 0 });
});
