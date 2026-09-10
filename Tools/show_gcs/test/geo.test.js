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

test('gpsToPlane (new) maps to design east/north, no orientation', () => {
    const { gpsToPlane } = require('../fleet/geo.js');
    const o = { lat: 0, lng: 0, orientation: 0 };
    const east = gpsToPlane(0, 0.0008983, o);    // 100m east -> x=+100
    assert.ok(Math.abs(east.x - 100) < 0.5 && Math.abs(east.y) < 0.5,
        JSON.stringify(east));
    const north = gpsToPlane(0.0008983, 0, o);   // 100m north -> y=+100
    assert.ok(Math.abs(north.y - 100) < 0.5 && Math.abs(north.x) < 0.5,
        JSON.stringify(north));
});

test('gpsToPlane (new) ignores orientation in C_g', () => {
    const { gpsToPlane } = require('../fleet/geo.js');
    const o = { lat: 0, lng: 0, orientation: 90 };
    const east = gpsToPlane(0, 0.0008983, o);
    // orientation does not rotate C_g coordinates (frame is north-at-origin)
    assert.ok(Math.abs(east.x - 100) < 0.5, 'x=' + east.x);
});

test('planeHeading (new) is true yaw in the design frame', () => {
    const { planeHeading } = require('../fleet/geo.js');
    assert.strictEqual(planeHeading(90, 0), 90);
    assert.strictEqual(planeHeading(90, 90), 90);   // ignores orientation now
    assert.strictEqual(planeHeading(350, 0), 350);
    assert.strictEqual(planeHeading(-10, 0), 350);  // normalized
});

test('planeToGPS (new) inverts gpsToPlane', () => {
    const { gpsToPlane, planeToGPS } = require('../fleet/geo.js');
    const o = { lat: -35.363261, lng: 149.165230, orientation: 0 };
    const p = gpsToPlane(-35.353261, 149.175230, o);
    const back = planeToGPS(p.x, p.y, o);
    assert.ok(Math.abs(back.lat - (-35.353261)) < 1e-6, 'lat ' + back.lat);
    assert.ok(Math.abs(back.lng - 149.175230) < 1e-6, 'lng ' + back.lng);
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

// designToSite - 设计帧 C_g (x=东,y=北) 绕原点旋转 θ 到场地帧 C_g。
// 公式必须与固件 rotate_show_NE_mm 一致（spec §2.2）。
test('designToSite rotates the design frame to the site frame', () => {
    const { designToSite } = require('../fleet/geo.js');
    // 设计正东 100 m
    const e0 = designToSite(100, 0, 0);        // θ=0 恒等
    assert.ok(Math.abs(e0.east - 100) < 1e-9 && Math.abs(e0.north) < 1e-9,
        JSON.stringify(e0));
    const e90 = designToSite(100, 0, 90);      // 顺时针 90° -> 正南
    assert.ok(Math.abs(e90.east) < 1e-9 && Math.abs(e90.north + 100) < 1e-9,
        JSON.stringify(e90));
    const e180 = designToSite(100, 0, 180);    // -> 正西
    assert.ok(Math.abs(e180.east + 100) < 1e-9 && Math.abs(e180.north) < 1e-9,
        JSON.stringify(e180));
    const e270 = designToSite(100, 0, 270);    // -> 正北
    assert.ok(Math.abs(e270.east) < 1e-9 && Math.abs(e270.north - 100) < 1e-9,
        JSON.stringify(e270));
    // 设计正北 100 m 在 θ=90° 应落到场地正东
    const n90 = designToSite(0, 100, 90);
    assert.ok(Math.abs(n90.east - 100) < 1e-9 && Math.abs(n90.north) < 1e-9,
        JSON.stringify(n90));
    // 负角与 360-θ 等价
    const neg = designToSite(30, 55, -90);
    const pos = designToSite(30, 55, 270);
    assert.ok(Math.abs(neg.east - pos.east) < 1e-9
        && Math.abs(neg.north - pos.north) < 1e-9, JSON.stringify({ neg, pos }));
});
