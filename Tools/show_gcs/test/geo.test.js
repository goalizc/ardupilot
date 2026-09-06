// geo - plane-frame conversion for the 二维 view and placement
// (spec view2d §2): vehicle GPS -> show-space coordinates relative to
// the single GCS show origin.  Pure, unit-tested.
const test = require('node:test');
const assert = require('node:assert');
const { gpsToPlane, planeToGPS, planeHeading, northEast } = require('../fleet/geo.js');

const ORIGIN = { lat: 0, lng: 0, orientation: 0 };

test('north-east offsets from the origin in metres', () => {
    const ne = northEast(0, 0.0008983, ORIGIN);
    assert.ok(Math.abs(ne.e - 100) < 0.5, `e=${ne.e}`);
    const nn = northEast(0.0008983, 0, ORIGIN);
    assert.ok(Math.abs(nn.n - 100) < 0.5, `n=${nn.n}`);
});

test('gpsToPlane with orientation 0 keeps x=north, y=east', () => {
    const a = gpsToPlane(0.0008983, 0, ORIGIN);       // 100m north
    assert.ok(Math.abs(a.x - 100) < 0.5 && Math.abs(a.y) < 0.5,
        JSON.stringify(a));
    const b = gpsToPlane(0, 0.0008983, ORIGIN);       // 100m east
    assert.ok(Math.abs(b.y - 100) < 0.5 && Math.abs(b.x) < 0.5,
        JSON.stringify(b));
});

test('gpsToPlane rotates with the origin orientation (90 deg)', () => {
    const o90 = { lat: 0, lng: 0, orientation: 90 };  // show north = real east
    const east = gpsToPlane(0, 0.0008983, o90);       // real east 100m
    assert.ok(Math.abs(east.x - 100) < 0.5, `x=${east.x}`);   // = show north
    assert.ok(Math.abs(east.y) < 0.5, `y=${east.y}`);
    const north = gpsToPlane(0.0008983, 0, o90);      // real north 100m
    assert.ok(Math.abs(north.y + 100) < 0.5,
        `real north maps to show -y: ${north.y}`);
});

test('planeHeading rotates vehicle yaw into the show frame', () => {
    assert.strictEqual(planeHeading(90, 0), 90);
    assert.strictEqual(planeHeading(90, 90), 0);
    assert.strictEqual(planeHeading(350, 0), 350);
    assert.strictEqual(planeHeading(350, 90), 260);
    assert.strictEqual(planeHeading(0, 0), 0);
});

test('planeToGPS inverts gpsToPlane (roundtrip) at orientation 0 and 45', () => {
    for (const orientation of [0, 45, 90]) {
        const o = { lat: -35.363261, lng: 149.165230, orientation };
        const p = gpsToPlane(-35.353261, 149.175230, o);   // some offset
        const back = planeToGPS(p.x, p.y, o);
        assert.ok(Math.abs(back.lat - (-35.353261)) < 1e-6,
            `lat ${back.lat} at ori ${orientation}`);
        assert.ok(Math.abs(back.lng - 149.175230) < 1e-6,
            `lng ${back.lng} at ori ${orientation}`);
    }
});
