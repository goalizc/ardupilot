// fleet/geo - plane-frame geometry for the 二维 view and show upload
// placement (spec view2d §2, upload spec §2).  Pure functions used by
// the main process (snapshot x/y/heading) and tests.  Convention:
// show frame x = north within the show, y = east; the GCS origin is
// the single show-space origin the whole fleet shares.
//
// Conversion with a rotated show axis (orientation = clockwise degrees
// of the show's north axis from true north, as in SHOW_ORIENTATION):
//   sx = relN * cosθ + relE * sinθ
//   sy = −relN * sinθ + relE * cosθ
const EARTH_M_PER_DEG = 111320;

function toRad(deg) { return deg * Math.PI / 180; }
function toDeg(rad) { return rad * 180 / Math.PI; }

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

// gpsToPlane - vehicle GPS -> show-space coordinates {x, y} in metres.
function gpsToPlane(lat, lng, origin) {
    const { n, e } = northEast(lat, lng, origin);
    const t = toRad(origin.orientation || 0);
    return {
        x: n * Math.cos(t) + e * Math.sin(t),
        y: -n * Math.sin(t) + e * Math.cos(t),
    };
}

// planeHeading - vehicle heading (true yaw, deg) expressed in the show
// frame (deg clockwise from the show's north axis), normalized 0..360.
function planeHeading(yawDeg, orientation) {
    const h = (yawDeg - (orientation || 0)) % 360;
    return h < 0 ? h + 360 : h;
}

// planeToGPS - inverse of gpsToPlane: show-frame metres (x, y) back to a
// WGS84 latitude/longitude for the given origin.  This is what lets a
// screen point (via unproject) become a lat/lng to set a new origin.
function planeToGPS(x, y, origin) {
    const t = toRad(origin.orientation || 0);
    // invert the rotation in gpsToPlane (R^T): n/e from x/y
    const n = x * Math.cos(t) - y * Math.sin(t);
    const e = x * Math.sin(t) + y * Math.cos(t);
    const lat = origin.lat + n / EARTH_M_PER_DEG;
    const lng = origin.lng
        + e / (EARTH_M_PER_DEG * Math.cos(toRad(origin.lat)));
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

module.exports = { northEast, gpsToPlane, planeToGPS, planeHeading,
    designToNed, nedToDesign, gpsToDesign, designToGps, EARTH_M_PER_DEG };
