// fleet/geo - plane-frame geometry for the 二维 view and show upload
// placement (spec view2d §2, upload spec §2).  Pure functions used by
// the main process (snapshot x/y/heading) and tests.  Convention
// (coordinate-xeyn-rework §2): both the design frame C_g and the site
// frame C_g are x=东/east, y=北/north, z=up, right-handed; they differ
// only by the dance rotation θ, applied once by designToSite() below.
// The GCS origin is the single show-space origin the whole fleet shares.
// (The pre-rework "x=north, y=east" convention is gone: gpsToPlane /
// gpsToDesign return x=east, y=north and the rotation is clockwise
// positive, matching firmware SHOW_ORIENTATION.)
const EARTH_M_PER_DEG = 111320;

function toRad(deg) { return deg * Math.PI / 180; }

// northEast - true north/east offsets (m) of (lat,lng) from the origin
// (short-range WGS84 approximation, fine for show sites < ~2 km).
function northEast(lat, lng, origin) {
    const dLat = lat - origin.lat;
    const dLng = lng - origin.lng;
    return {
        n: dLat * EARTH_M_PER_DEG,
        e: dLng * EARTH_M_PER_DEG * Math.cos(toRad(origin.lat)),
    };
}

// gpsToPlane - vehicle GPS to design-frame coordinates {x=east, y=north}
// in metres (no orientation rotation; C_g is north-at-origin).
function gpsToPlane(lat, lng, origin) {
    const { n, e } = northEast(lat, lng, origin);
    return { x: e, y: n };
}

// planeHeading - vehicle true yaw (deg) as the design-frame heading
// (0 = north = design +y, clockwise).  C_g is north-at-origin so no
// orientation offset is applied here.
function planeHeading(yawDeg) {
    const h = yawDeg % 360;
    return h < 0 ? h + 360 : h;
}

// planeToGPS - inverse of gpsToPlane (design east/north -> lat/lng).
function planeToGPS(x, y, origin) {
    const lat = origin.lat + y / EARTH_M_PER_DEG;
    const lng = origin.lng
        + x / (EARTH_M_PER_DEG * Math.cos(toRad(origin.lat)));
    return { lat, lng };
}

// designToNed - design frame C_g (x=east, y=north, z=up, right-handed)
// to firmware NED (x=north, y=east, z=down).  Pure axis rename + z flip;
// a rotation (det=+1), so no mirroring.
function designToNed(xg, yg, zg) {
    return { x: yg, y: xg, z: -zg };
}

// nedToDesign - inverse of designToNed.
function nedToDesign(x, y, z) {
    return { x: y, y: x, z: -z };
}

// gpsToDesign - vehicle GPS to design frame C_g (x=east, y=north) metres,
// relative to the show origin.  Orientation is NOT applied here: C_g is
// the "north at the origin" frame; the场地 rotation is done by the
// firmware / view layer (see spec §3.2).
function gpsToDesign(lat, lng, origin) {
    const { n, e } = northEast(lat, lng, origin);
    return { x: e, y: n };
}

// designToGps - inverse of gpsToDesign (design east/north -> lat/lng).
function designToGps(x, y, origin) {
    const lat = origin.lat + y / EARTH_M_PER_DEG;
    const lng = origin.lng
        + x / (EARTH_M_PER_DEG * Math.cos(toRad(origin.lat)));
    return { lat, lng };
}

// designToSite - 设计帧 C_g (x=东,y=北) 绕原点旋转 θ 到场地帧 C_g
// (x=东,y=北)。θ 顺时针为正（北→东），等于固件 SHOW_ORIENTATION。
// 公式与固件 AC_ShowManager::rotate_show_NE_mm 逐字一致（spec §2.2）：
//   north = cosθ·yn − sinθ·xe ; east = sinθ·yn + cosθ·xe
// 这是服务端唯一的旋转转换点；渲染层 projectDance 是独立实现，
// 由 test/renderer_plane.test.js 的跨层一致性用例锁定二者同值（经验库 E3）。
function designToSite(xe, yn, orientationDeg) {
    const r = orientationDeg * Math.PI / 180;
    const c = Math.cos(r), s = Math.sin(r);
    return { east: s * yn + c * xe, north: c * yn - s * xe };
}

module.exports = { northEast, gpsToPlane, planeToGPS, planeHeading,
    designToNed, nedToDesign, gpsToDesign, designToGps, designToSite,
    EARTH_M_PER_DEG };
