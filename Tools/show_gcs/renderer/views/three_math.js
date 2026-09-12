// views/three_math - pure math behind the 三维 view.  Deliberately imports
// neither three.js nor any DOM-touching module so `node --test` can exercise
// the datum, deviation and camera maths directly (three_3d.js is the thin
// layer that feeds these numbers into three objects).
//
// Frame: design C_g everywhere - x = east, y = north, z = up, metres.  The
// scene keeps this frame and switches three's up vector to +z instead of
// swapping axes (one frame in the whole project, see fleet/geo.js).

// designToScene - place a design-frame point in the scene.  When the show
// datum (SHOW_ORIGIN_AMSL) is unknown the point keeps its OWN relative
// height: drawing it at sea level would be a fabricated altitude.
export function designToScene(designed, originAmslM) {
    const p = designed || {};
    const x = Number(p.x) || 0;
    const y = Number(p.y) || 0;
    const z = Number(p.z) || 0;
    return { x, y, z: originAmslKnown(originAmslM) ? originAmslM + z : z };
}

// originAmslKnown - the firmware ships 0 for "unset" (ORIGIN_AMSL default 0),
// so 0 must not be mistaken for a sea-level site.
export function originAmslKnown(amslM) {
    return typeof amslM === 'number' && Number.isFinite(amslM) && amslM !== 0;
}

// vehicleAltM - a vehicle's reported AMSL altitude in metres, or null when it
// has not reported one.  null (not 0) is the contract: an aircraft that has not
// sent GLOBAL_POSITION_INT must not be placed at sea level (designToScene's
// rule), because a 0 both fabricates a height and turns the 3D gap to its
// design point into a fake "hundreds of metres low".
export function vehicleAltM(v) {
    const a = v && v.alt;
    return typeof a === 'number' && Number.isFinite(a) ? a : null;
}

// verticalDeviationM - commanded altitude minus measured (spec 3.7).  POSITIVE
// therefore means the commanded point is ABOVE the aircraft, i.e. the aircraft
// is low.  null (not 0) when either side is unknown, so callers cannot colour a
// missing datum as "ok".
export function verticalDeviationM(designed, amslM, altM) {
    if (!originAmslKnown(amslM)) return null;
    if (typeof altM !== 'number' || !Number.isFinite(altM)) return null;
    const z = Number((designed || {}).z) || 0;
    return (amslM + z) - altM;
}

export function horizontalDeviationM(a, b) {
    const p = a || {};
    const q = b || {};
    return Math.hypot((p.x || 0) - (q.x || 0), (p.y || 0) - (q.y || 0));
}

// cameraPresets - azimuth/elevation/distance for the viewbar buttons.  The
// top preset stops just short of 90 deg so the up vector stays well defined.
export function cameraPresets(radiusM) {
    const r = Number(radiusM) > 0 ? Number(radiusM) : 50;
    return {
        top:   { azDeg: 0,   elDeg: 89.9, distM: r * 2.6 },
        side:  { azDeg: 0,   elDeg: 8,    distM: r * 3.2 },
        north: { azDeg: 0,   elDeg: 45,   distM: r * 3.0 },
        iso45: { azDeg: -45, elDeg: 45,   distM: r * 3.0 },
    };
}

// sphericalToPosition - target-relative camera position.  Azimuth 0 looks from
// the south (so the default view has north up-screen), positive azimuth turns
// towards east, elevation is degrees above the horizon.
export function sphericalToPosition(center, azDeg, elDeg, distM) {
    const az = azDeg * Math.PI / 180;
    const el = elDeg * Math.PI / 180;
    const horiz = distM * Math.cos(el);
    return {
        x: center.x + horiz * Math.sin(az),
        y: center.y - horiz * Math.cos(az),
        z: center.z + distM * Math.sin(el),
    };
}

// fitBounds - centre + radius that contains every point, padded so markers are
// not clipped at the screen edge.
export function fitBounds(points) {
    const pts = (points || []).filter((p) => p
        && Number.isFinite(p.x) && Number.isFinite(p.y));
    if (!pts.length) return null;
    let minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity;
    let minz = Infinity, maxz = -Infinity;
    for (const p of pts) {
        minx = Math.min(minx, p.x); maxx = Math.max(maxx, p.x);
        miny = Math.min(miny, p.y); maxy = Math.max(maxy, p.y);
        const z = Number.isFinite(p.z) ? p.z : 0;
        minz = Math.min(minz, z); maxz = Math.max(maxz, z);
    }
    const center = {
        x: (minx + maxx) / 2, y: (miny + maxy) / 2, z: (minz + maxz) / 2,
    };
    let radius = 1;
    for (const p of pts) {
        const z = Number.isFinite(p.z) ? p.z : 0;
        radius = Math.max(radius, Math.hypot(p.x - center.x, p.y - center.y,
            z - center.z));
    }
    return { center, radiusM: radius * 1.25 };
}

// impliedSiteAmsl - the ground height under the fleet, derived from what the
// aircraft themselves report: each one's AMSL altitude minus its height above
// its own home gives the elevation of the ground it launched from, and the
// median of those is the site's implied AMSL.  Used only when the firmware's
// SHOW_ORIGIN_AMSL is unset, and only for display - nothing is written to the
// aircraft, so a wrong derivation can never become a trusted flight datum.
// The median (not the mean) keeps one odd aircraft from dragging the site.
// Fewer than two usable samples returns null: better to draw no height at all
// than to invent a datum from a single aircraft.
export function impliedSiteAmsl(samples) {
    const vals = (samples || [])
        .filter((s) => s && Number.isFinite(s.alt) && Number.isFinite(s.relAlt))
        .map((s) => s.alt - s.relAlt);
    if (vals.length < 2) return null;
    vals.sort((a, b) => a - b);
    const mid = vals.length >> 1;
    const amsl = vals.length % 2 ? vals[mid]
        : (vals[mid - 1] + vals[mid]) / 2;
    return { amsl, count: vals.length };
}

// gridStepM - the 2D ladder (plane2d.gridStep), expressed in metres per
// screen pixel.  test/renderer_three.test.js locks the two together.
const LADDER = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];
export function gridStepM(metresPerPixel) {
    const mpp = Number(metresPerPixel) > 0 ? Number(metresPerPixel) : 1;
    const target = 64 * mpp;
    for (const m of LADDER) if (m >= target) return m;
    return 5000;
}

export function ndcToScreen(ndc, cssW, cssH) {
    return { x: (ndc.x + 1) / 2 * cssW, y: (1 - ndc.y) / 2 * cssH };
}

// pickRadiusWorld - the world-space radius that a pxRadius hit circle covers
// at the given camera distance (perspective, vertical fov).
export function pickRadiusWorld(pxRadius, viewportHpx, fovDeg, distM) {
    const h = viewportHpx > 0 ? viewportHpx : 800;
    const worldPerPx = (2 * Math.tan(fovDeg * Math.PI / 360) * distM) / h;
    return Math.max(worldPerPx * pxRadius, 0.05);
}

export function altScaleText(stepM) {
    return stepM >= 1000 ? `${(stepM / 1000).toFixed(1)} km`
        : `${Math.round(stepM)} m`;
}
