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

// design<->NED: GCS internal design frame is x=east, y=north, z=up
// (right-handed); firmware is NED (x=north, y=east, z=down).  The mapping
// is a pure axis rename + z flip (rotation, det=+1), so no mirroring.
test('designToNed maps design east/north/up to firmware NED', () => {
    const { designToNed } = require('../fleet/geo.js');
    // design (east=10, north=5, up=3) -> ned (north=5, east=10, down=-3)
    const r = designToNed(10, 5, 3);
    assert.deepStrictEqual(r, { x: 5, y: 10, z: -3 });
});

test('nedToDesign inverts designToNed', () => {
    const { designToNed, nedToDesign } = require('../fleet/geo.js');
    const r = nedToDesign(5, 10, -3);
    assert.deepStrictEqual(r, { x: 10, y: 5, z: 3 });
    const ned = designToNed(10, 5, 3);
    assert.deepStrictEqual(nedToDesign(ned.x, ned.y, ned.z),
        { x: 10, y: 5, z: 3 });
});

test('designToNed basis is a pure rotation (det=+1, no mirror)', () => {
    const { designToNed } = require('../fleet/geo.js');
    const e = designToNed(1, 0, 0), n = designToNed(0, 1, 0),
        u = designToNed(0, 0, 1);
    const det = e.x * (n.y * u.z - n.z * u.y)
             - e.y * (n.x * u.z - n.z * u.x)
             + e.z * (n.x * u.y - n.y * u.x);
    assert.ok(Math.abs(det - 1) < 1e-9, 'det=' + det);
    // east -> ned y=+1 ; north -> ned x=+1 ; up -> ned z=-1 (z may be -0)
    assert.ok(Math.abs(e.x) < 1e-9 && Math.abs(e.y - 1) < 1e-9
        && Math.abs(e.z) < 1e-9, 'east ' + JSON.stringify(e));
    assert.ok(Math.abs(n.x - 1) < 1e-9 && Math.abs(n.y) < 1e-9
        && Math.abs(n.z) < 1e-9, 'north ' + JSON.stringify(n));
    assert.ok(Math.abs(u.x) < 1e-9 && Math.abs(u.y) < 1e-9
        && Math.abs(u.z + 1) < 1e-9, 'up ' + JSON.stringify(u));
});

// GPS<->design: C_g is x=east, y=north (no orientation rotation; the
// frame is north-at-origin).  gpsToDesign/designToGps roundtrip.
test('gpsToDesign maps GPS to design east/north (x=east, y=north)', () => {
    const { gpsToDesign } = require('../fleet/geo.js');
    const o = { lat: 0, lng: 0, orientation: 0 };
    // 100m east -> x=+100, y=0 ; 100m north -> x=0, y=+100
    const e = gpsToDesign(0, 0.0008983, o);
    assert.ok(Math.abs(e.x - 100) < 0.5 && Math.abs(e.y) < 0.5, JSON.stringify(e));
    const n = gpsToDesign(0.0008983, 0, o);
    assert.ok(Math.abs(n.y - 100) < 0.5 && Math.abs(n.x) < 0.5, JSON.stringify(n));
});

test('designToGps inverts gpsToDesign', () => {
    const { gpsToDesign, designToGps } = require('../fleet/geo.js');
    const o = { lat: -35.363261, lng: 149.165230, orientation: 0 };
    const p = gpsToDesign(-35.353261, 149.175230, o);
    const back = designToGps(p.x, p.y, o);
    assert.ok(Math.abs(back.lat - (-35.353261)) < 1e-6, 'lat ' + back.lat);
    assert.ok(Math.abs(back.lng - 149.175230) < 1e-6, 'lng ' + back.lng);
});
