// views/plane2d - the 二维 (plane) viewMode: show-frame plane drawn on
// the shared canvas with pan/zoom/free-rotate and an auto-align-to-show
// action.  Vehicles come from snapshots that already carry show-frame
// x/y/heading (main process, fleet/geo.js).  Pure projection helpers
// are exported for unit tests; colours come from the theme tokens.
import { state, actions } from '../core/state.js';import { getVar } from '../core/theme.js';
import { alertColor } from './points.js';

// --- viewport state ----------------------------------------------- //
const view = { s: 1, phi: 0, panx: 0, pany: 0 };   // scale, rot deg, pan px
const LABEL_GAP = 5;           // px gap between a marker's right edge and its name
// deg, CW rotation of the design (dance) frame = firmware SHOW_ORIENTATION.
// This is the ONE θ every overlay draws with: the dance diamonds, the
// placement markers and the match lines all read it.  It is deliberately NOT
// taken from the plan the layer was computed with - that plan carries the θ
// the SERVER had one round trip ago (300 ms dial debounce + <=200 ms snapshot
// + 200 ms refresh debounce), and drawing with it made a dial move look like
// nothing had happened ("open the placement layer, rotate the dance angle,
// nothing redraws").  The dial is seeded from the server origin on the first
// snapshot and moved by the dial / auto-align, so it is the freshest θ we
// have; the plan's own θ still decides whether its site points are stale
// (see matchSitePoint).
let fieldOrientation = 0;

export function resetView() {
    view.s = 1; view.phi = 0; view.panx = 0; view.pany = 0;
    renderSoon();
}
export function alignShow() { view.phi = 0; renderSoon(); }

// dance-rotation accessors for the 二维 toolbar
export function getFieldOrientation() { return fieldOrientation; }
export function setFieldOrientation(deg) {
    fieldOrientation = ((deg % 360) + 360) % 360;
    renderSoon();
}

// togglePlacementLayer - flip the placement overlay on/off.
export function togglePlacementLayer(layer) {
    if (!layer) { actions.setShowPlacementLayer(null); return; }
    const cur = state.showPlacementLayer;
    const on = !(cur && cur.on);
    actions.setShowPlacementLayer({ on, plan: layer.plan || cur.plan });
}

// placementKey - the identity of the inputs a placement plan is computed
// from: the show origin, the vehicles' site positions, and the SERVER's
// dance θ (the plan carries it as `orientation`, and the server computes it
// from the stored origin).  A cached plan is stale as soon as this changes.
// Deliberately NOT the local dial value: the plan is computed server-side
// from the stored orientation, so keying on the dial would cache a plan
// under a θ the server never used and the refresh could never settle.
export function placementKey(origin, vehicles) {
    const o = origin || {};
    const theta = Number(o.orientation) || 0;
    // Vehicle positions are quantised to 1 m.  The classification is computed
    // at draw time from the live positions, so all a recompute still adds is
    // the ASSIGNMENT - and sub-metre GPS jitter cannot change which aircraft is
    // nearest a show file.  Keying on raw x/y made every jittering snapshot
    // invalidate the plan (roughly every 200 ms), which the operator saw as the
    // placement re-shuffling by itself while nothing had actually moved.
    const vs = (vehicles || [])
        .filter((v) => typeof v.x === 'number')
        .map((v) => `${v.sysid}:${Math.round(v.x)},${Math.round(v.y)}`).join(';');
    return `${theta}|${o.lat}|${o.lng}|${vs}`;
}

// MAX_SINGLE_STEP_DEV_M / fitWithinSingleStep - sanity bound on the auto-align
// result before app.js applies it.  align() is SINGLE-STEP: the assignment is
// done at θ=0, so a large rotation mis-pairs and the fitted angle (and
// totalDev) go wrong.  Measured with error-free synthetic layouts: a 30-point
// grid is exact up to 10° and jumps to 51.7 m at 20°; a 5-point set is exact
// up to 40° and jumps to 18.81 m at 50°.  A good fit is ≈ 0, so 5 m leaves a
// large margin both ways.  A caller must NOT apply an out-of-range fit: it
// would overwrite a good origin and push a wrong SHOW_ORIENTATION.
// ponytail: one fixed bound, not normalised per point.  totalDev is the
// 2-norm of the match residuals, so it grows as √n and a very large fleet
// with noisy GPS could false-reject - the safe direction, since the operator
// is then told to set the origin manually.  Upgrade path: compare
// totalDev / Math.sqrt(matched.length) against a per-point bound.
export const MAX_SINGLE_STEP_DEV_M = 5.0;
export function fitWithinSingleStep(totalDev) {
    return Number(totalDev) <= MAX_SINGLE_STEP_DEV_M;
}

let gesture = null;                                  // {sx,sy, pan, moved}
let suppressClick = false;

// fieldRotate - rotate a design-frame point (C_g: x=east, y=north)
// clockwise about the origin by `deg` degrees, for the 场地 view mode.
// The fleet keeps its relative spacing while its overall heading turns.
//   x' = x·cosθ + y·sinθ ; y' = −x·sinθ + y·cosθ   (north -> east at +90)
export function fieldRotate(x, y, deg) {
    const r = deg * Math.PI / 180;
    const c = Math.cos(r), s = Math.sin(r);
    return { x: x * c + y * s, y: -x * s + y * c };
}

// headingDir - screen-space unit direction the vehicle nose points,
// after the view rotation is applied.  World frame is x=north, y=east
// (match project()); a compass heading h (0=north) is the world vector
// (cos h, sin h) in (north, east).  project() rotates world offsets by
// phi, so the nose direction must go through the SAME rotation -- using
// the heading directly as a screen angle is wrong once the view turns
// (the arrow would no longer follow the vehicle).
export function headingDir(headingDeg, phiDeg) {
    const r = phiDeg * Math.PI / 180;
    const h = headingDeg * Math.PI / 180;
    const nx = Math.cos(h), ny = Math.sin(h);          // world nose (north, east)
    const sx = nx * Math.sin(r) + ny * Math.cos(r);    // project().dx
    const sy = -nx * Math.cos(r) + ny * Math.sin(r);   // project().dy
    const m = Math.hypot(sx, sy) || 1;
    return { x: sx / m, y: sy / m };
}

// dartPoints - the vehicle symbol: a symmetric concave dart (an
// arrowhead).  Forward is +x (the heading direction): a sharp 45° nose,
// two 27° wings, and a 261° reflex notch between the wings at the tail.
// Vertices are local to a north-up frame centred on the vehicle, scaled
// so the caller's `size` is one screen pixel of half-span.  The angles
// were solved exactly (nose 45° / wings 27° / tail reflex 261°, summing
// to 360°); forward +x, so the nose sits at +0.6111, the wings behind at
// -0.3128 (+/- 0.3827), the tail notch at +0.0146.
// Returns [ [x,y] x4 ] in traversal order (nose, wing+, tail, wing-).
export function dartPoints(size) {
    const s = size;
    return [
        [0.6111 * s, 0],             // nose (sharp 45°, points along heading)
        [-0.3128 * s, 0.3827 * s],   // upper wing (27°)
        [0.0146 * s, 0],             // concave tail notch (261° reflex)
        [-0.3128 * s, -0.3827 * s],  // lower wing (27°)
    ];
}

// rotatePoints - spin local dart vertices so the nose follows a screen
// direction (dx, dy).  Returns a new array of [x, y]; pts untouched.
export function rotatePoints(pts, dir) {
    const c = dir.x, s = dir.y;
    return pts.map(([x, y]) => [x * c - y * s, x * s + y * c]);
}

// fitViewport - given fleet world points (show-frame m) and a canvas of
// w x h, return a north-up viewport that frames the bbox with `margin`
// pixels on every edge, or null when there is nothing to frame.  Pure
// projection math (unit-tested); the bbox centre maps to the canvas
// centre so a tight formation fills the stage instead of clustering at
// 1px/m where symbols and heading arrows overlap.
export function fitViewport(w, h, pts, margin = 40, phi = 0) {
    if (!pts || pts.length === 0) return null;
    // pts are C_g {x=east, y=north}; the projector takes (north, east).
    // Compute the bbox in SCREEN space (after applying the view rotation phi)
    // so a rotated scene's footprint is contained and centred correctly.
    const r = phi * Math.PI / 180;
    let minSx = Infinity, maxSx = -Infinity, minSy = Infinity, maxSy = -Infinity;
    for (const p of pts) {
        if (p.x === undefined || p.y === undefined) continue;
        const north = p.y, east = p.x;
        const sx = north * Math.sin(r) + east * Math.cos(r);   // screen x (east)
        const sy = -north * Math.cos(r) + east * Math.sin(r);  // screen y (-north)
        if (sx < minSx) minSx = sx;
        if (sx > maxSx) maxSx = sx;
        if (sy < minSy) minSy = sy;
        if (sy > maxSy) maxSy = sy;
    }
    if (!Number.isFinite(minSx)) return null;   // nothing usable
    const spanSx = maxSx - minSx, spanSy = maxSy - minSy;
    // a zero-span axis (single point or a straight line) cannot drive the
    // fit; substitute a nominal extent so the scale stays finite.
    const ex = spanSx > 1e-9 ? spanSx : 1;
    const ey = spanSy > 1e-9 ? spanSy : 1;
    const availW = Math.max(10, w - 2 * margin);
    const availH = Math.max(10, h - 2 * margin);
    // contain fit: content spans the full available extent of the binding
    // axis; the other axis keeps the extra slack (centred).
    const s = Math.min(availW / ex, availH / ey);
    // centre the screen-space bbox on the canvas centre.
    const sx_c = (minSx + maxSx) / 2, sy_c = (minSy + maxSy) / 2;
    const panx = -sx_c * s;
    const pany = -sy_c * s;
    return { s, phi, panx, pany };
}

function applyView(vp) {
    view.s = vp.s; view.phi = vp.phi; view.panx = vp.panx; view.pany = vp.pany;
    renderSoon();
}

let autoFitted = false;   // frame the fleet once on first entering 二维

// fitView - centre and zoom the whole scene (vehicles + dance design
// positions) into the stage, sizing it to ~80% of the drawing area so the
// bbox and every element sit inside the viewport with margin.  Falls back
// to resetView when there is nothing (yet) to frame.
export function fitView() {
    // everything drawn on the 2D view: vehicles + dance design positions,
    // the latter rotated to match projectDance (same single helper).
    const pts = visible().filter((v) => v.x !== undefined)
        .map((v) => ({ x: v.x, y: v.y }));
    const lib = state.showlib;
    if (lib && lib.files) {
        for (const f of lib.files) {
            const dp = (f.designed && f.designed.x !== undefined) ? f.designed : null;
            if (dp) {
                const r = fieldRotate(dp.x, dp.y, fieldOrientation);
                const d = dragOrigin || { east: 0, north: 0 };
                pts.push({ x: r.x + d.east, y: r.y + d.north });   // C_g east/north
            }
        }
    }
    const w = cv().clientWidth || 300;
    const h = cv().clientHeight || 200;
    // 10% of each dimension = content spans 80% of the stage.
    const margin = Math.round(Math.min(w, h) * 0.10);
    // preserve the user's view rotation while re-framing.
    const fp = fitViewport(w, h, pts, margin, view.phi);
    if (fp) applyView(fp);
    else resetView();
    autoFitted = true;
}
// onEnter - called when the viewMode becomes 二维; auto-frame the fleet
// only the first time (subsequent entries keep the user's own pan/zoom).
export function onEnter() {
    if (autoFitted) return;
    fitView();
}
export function zoomBy(f) { zoomAt(undefined, undefined, f); }
export function rotBy(deg) { view.phi = (view.phi + deg) % 360; renderSoon(); }
export function viewRot() { return view.phi; }
export function setViewRotation(deg) {
    view.phi = ((deg % 360) + 360) % 360;
    renderSoon();
}
export function viewScale() { return view.s; }

// projection (screen px, canvas centre cx/cy; north up at phi=0)
// project - world (north, east) -> screen, applying only the view rotation
// (view.phi) which turns the whole scene (vehicles/grid/origin/compass).
// The dance (fieldOrientation) rotation is NOT applied here; it only affects
// the dance design positions, via projectDance below.
function project(w, h, wx, wy) {
    const cx = w / 2, cy = h / 2;
    const r = view.phi * Math.PI / 180;
    const dx = wx * Math.sin(r) + wy * Math.cos(r);
    const dy = -wx * Math.cos(r) + wy * Math.sin(r);
    return { x: cx + dx * view.s + view.panx,
             y: cy + dy * view.s + view.pany };
}
// projectDance - a dance design position (C_g x=east, y=north) to screen.
// The dance is rotated about the origin by fieldOrientation (the firmware
// ORIENTATION), then the view rotation (view.phi) is applied like the scene.
// The rotation math lives in exactly one place: fieldRotate.
function projectDance(w, h, xe, yn) {
    const r = fieldRotate(xe, yn, fieldOrientation);
    const d = dragOrigin || { east: 0, north: 0 };
    return project(w, h, r.y + d.north, r.x + d.east);
}
function unproject(w, h, px, py) {
    const cx = w / 2, cy = h / 2;
    const r = view.phi * Math.PI / 180;
    const ix = (px - cx - view.panx) / view.s;
    const iy = (py - cy - view.pany) / view.s;
    return { x: ix * Math.sin(r) - iy * Math.cos(r),
             y: ix * Math.cos(r) + iy * Math.sin(r) };
}
export { project as projectToScreen, unproject as unprojectFromScreen,
         projectDance };

// screenToWorld - a canvas point (px, py) to design-frame metres (x=east,
// y=north), so a right click anywhere can be turned into a lat/lng via geo.
export function screenToWorld(px, py) {
    const cvEl = cv();
    const w = cvEl.clientWidth || 300;
    const h = cvEl.clientHeight || 200;
    const ne = unproject(w, h, px, py);   // {x: north, y: east}
    return { x: ne.y, y: ne.x };          // C_g: x=east, y=north
}

// --- origin drag ---------------------------------------------------- //
// Dragging the 「原点」 cross moves the SHOW frame across the field: the cross,
// the dance design positions and the placement markers all follow the pointer
// while the fleet keeps its ground position.  The fleet's site coordinates
// belong to the OLD origin, so the same picture is produced by offsetting the
// show content by the accumulated world delta - no per-frame IPC, no local
// copy of the GPS->plane convention (the mapping stays server-side).  On
// release the caller converts the delta to a lat/lng (screenToOrigin) and
// saves once; the fleet's coordinates then change by -delta on the next
// snapshot and the existing pinFleet/resolvePin path compensates the pan, so
// the picture does not jump.
let dragOrigin = null;                    // {east, north} world metres
const ORIGIN_HIT_R = 12;                  // grab radius, screen px

export function originDragDelta() { return dragOrigin; }
export function beginOriginDrag() {
    dragOrigin = { east: 0, north: 0 };
    return dragOrigin;
}
export function moveOriginDrag(east, north) {
    if (!dragOrigin) return null;
    dragOrigin = { east: Number(east) || 0, north: Number(north) || 0 };
    renderSoon();
    return dragOrigin;
}
export function endOriginDrag() {
    const d = dragOrigin;
    dragOrigin = null;
    renderSoon();
    return d;
}
// originScreenPos - where the cross is drawn: the frame origin, moved by the
// drag in progress.
export function originScreenPos(w, h) {
    const d = dragOrigin || { east: 0, north: 0 };
    return project(w, h, d.north, d.east);
}
// originHitTest - is a canvas point on the cross (so a drag may start)?
export function originHitTest(px, py, w, h) {
    const o = originScreenPos(w, h);
    return Math.hypot(px - o.x, py - o.y) <= ORIGIN_HIT_R;
}

function zoomAt(mx, my, f) {
    const w = cv().clientWidth || 300;
    const h = cv().clientHeight || 200;
    const cx = w / 2, cy = h / 2;
    const ax = (mx === undefined) ? cx : mx;
    const ay = (my === undefined) ? cy : my;
    // keep the world point under the cursor fixed:
    // pan' = pan*f + (anchor - centre) * (1 - f)
    view.panx = view.panx * f + (ax - cx) * (1 - f);
    view.pany = view.pany * f + (ay - cy) * (1 - f);
    view.s = view.s * f;
    renderSoon();
}

function cv() { return document.getElementById('points'); }

let raf = null;
function renderSoon() {
    if (raf) return;
    if (typeof requestAnimationFrame !== 'function') {
        // pure/probe contexts (unit tests) have no rAF; redraw synchronously
        raf = true; try { appRedraw(); } finally { raf = null; }
        return;
    }
    raf = requestAnimationFrame(() => { raf = null; appRedraw(); });
}
let appRedraw = () => {};
export function setRedraw(fn) { appRedraw = fn; }

// --- helpers ------------------------------------------------------ //
function mono() { return 'monospace'; }
function color(name) {
    return getVar('--' + name)
        || (window.gcsTokens && window.gcsTokens.COLORS[name])
        || '#35C4F0';
}
function visible() {
    return state.matched
        ? state.vehicles.filter((v) => state.matched.includes(v.sysid))
        : state.vehicles;
}

// fleetCentroid - mean show-frame (x, y) of the visible aircraft, or null
// when none have a position.  Used to anchor the view across an origin
// change.
function fleetCentroid() {
    const list = visible().filter((v) => v.x !== undefined);
    if (!list.length) return null;
    let sx = 0, sy = 0;
    for (const v of list) { sx += v.x; sy += v.y; }
    return { x: sx / list.length, y: sy / list.length };
}

// pinFleet - remember the current fleet centroid so the frame that first
// carries the post-origin coordinates can compensate the viewport pan by
// the same amount the origin change moved the fleet.  Keeping the pin
// until the centroid has actually moved (rather than a fixed delay) means
// the compensation happens on that very frame, so the aircraft are drawn
// at their corrected position once - no click then jump then snap-back.
let _pin = null;
export function pinFleet() {
    const c = fleetCentroid();
    if (c) _pin = { cx: c.x, cy: c.y };
}
function resolvePin() {
    if (!_pin) return;
    const c = fleetCentroid();
    if (!c || !state.vehicles.some((v) => v.x !== undefined)) return;
    const dx = c.x - _pin.cx, dy = c.y - _pin.cy;
    // a telemetry frame with pre-origin coords has an unchanged centroid
    // (~0 delta); keep the pin until the origin move actually lands.
    if (Math.hypot(dx, dy) < 0.5) return;
    _pin = null;
    // screen-space delta for a world delta under the current rotation.
    // The centroid delta (dx, dy) is (east, north); project() expects
    // (north, east), so feed dy (north) into the north-slot and dx (east)
    // into the east-slot.
    const r = view.phi * Math.PI / 180;
    const sdx = (dy * Math.sin(r) + dx * Math.cos(r)) * view.s;
    const sdy = (-dy * Math.cos(r) + dx * Math.sin(r)) * view.s;
    view.panx -= sdx;
    view.pany -= sdy;
}

// grid step: nice world-m spacing targeting ~64 screen px
export function gridStep(s) {
    const target = 64 / s;
    for (const m of [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000]) {
        if (m >= target) return m;
    }
    return 5000;
}

// scaleReadout - the ONE scale readout, drawn bottom-left on the canvas.
// It merges the two readouts that used to exist (the viewbar's "how many
// metres one grid cell spans" and the canvas's "how many metres one pixel
// is") into a single line in a single unit style.  The view rotation is NOT
// repeated here: the viewbar's own rotation input already shows it.
export function scaleReadout() {
    return `1 像素 ≈ ${(1 / view.s).toFixed(2)} m`
        + ` · 网格 ≈ ${gridStep(view.s)} m`;
}

// matchSitePoint - the designed (site-frame) point a match must be drawn at.
// The plan normally carries it as siteEast/siteNorth (the server rotated the
// design point into the site frame), so the marker is FIXED and does not
// follow the aircraft.  A browser-mode gcs_server started before 2026-09-10
// 20:16 (8363a09594) returns entries with only dx/dy, and Canvas silently
// drops non-finite path coordinates: the circle and the match line then draw
// NOTHING while the legend still draws and the empty-state hint stays hidden
// because match is non-empty (the reported "no visible difference").  Fall
// back to the local show set's design position, rotated by the same θ the
// plan/dial uses (fieldRotate - the one rotation implementation, whose
// equivalence with the server's designToSite is pinned by a test); null when
// neither is available, so the caller reports it instead of drawing nothing.
let _warnedNoSite = false;
// localSitePoint - the design point re-derived from the loaded show set with
// the θ we are drawing with, or null when the show set cannot resolve it.
function localSitePoint(file, theta) {
    const lib = state.showlib;
    const f = lib && lib.files
        && lib.files.find((x) => x.name === file);
    const d = f && f.designed;
    if (!d || !Number.isFinite(d.x) || !Number.isFinite(d.y)) return null;
    const r = fieldRotate(d.x, d.y, theta);
    return { east: r.x, north: r.y };
}

// diamondPath - the one diamond shape used by every "design position" symbol:
// the show library's own positions (stroked) and the placement layer's matched
// positions and legend swatch (filled).  Outline = a designed position, filled
// = a designed position the placement layer has matched to an aircraft.
function diamondPath(ctx, x, y, r) {
    ctx.beginPath();
    ctx.moveTo(x, y - r);
    ctx.lineTo(x + r, y);
    ctx.lineTo(x, y + r);
    ctx.lineTo(x - r, y);
    ctx.closePath();
}

// matchSitePoint - the designed (site-frame) point a match is drawn at.
// `theta` is the θ we draw with, `planTheta` the θ the plan's siteEast/
// siteNorth were computed with.  While the two differ the plan's points belong
// to a rotation we are no longer showing, so they must be re-derived from the
// loaded show set with the CURRENT θ - otherwise a dial move rotates the
// diamonds while the markers and lines stay behind.  The plan's own point is
// the fallback when the show set cannot resolve the file (a browser-mode
// server started before 2026-09-10 20:16 never carried siteEast/siteNorth, and
// a show set swapped after the plan was computed has no matching file name):
// Canvas silently drops non-finite path coordinates, so a marker that cannot
// be placed has to be reported rather than drawn as nothing - hence the null
// return and the caller's unplotted counter.
function matchSitePoint(m, theta, planTheta) {
    const planIsFresh = Number.isFinite(planTheta) && planTheta === theta;
    if (planIsFresh && Number.isFinite(m.siteEast)
        && Number.isFinite(m.siteNorth)) {
        return { east: m.siteEast, north: m.siteNorth };
    }
    const local = localSitePoint(m.file, theta);
    if (local) {
        if (!Number.isFinite(m.siteEast) && !_warnedNoSite) {
            _warnedNoSite = true;
            console.warn('placement: plan has no siteEast/siteNorth (stale '
                + 'gcs_server?) - falling back to the local show set\'s design '
                + 'positions');
        }
        return local;
    }
    if (Number.isFinite(m.siteEast) && Number.isFinite(m.siteNorth)) {
        return { east: m.siteEast, north: m.siteNorth };
    }
    return null;
}

// drawPlacementLayer - overlay the placement plan on the 2D view: each
// match draws the designed (site) position as a FILLED diamond, the
// vehicle's actual position, and a match line coloured by deviation.
export function drawPlacementLayer(ctx, w, h, layer) {
    if (!layer || !layer.on || !layer.plan) return;
    const plan = layer.plan;
    const thr = plan.devThreshold || 1.0;
    const veh = new Map();
    for (const v of state.vehicles) if (typeof v.x === 'number') veh.set(v.sysid, v);
    ctx.globalAlpha = 1;
    ctx.lineWidth = 1.5;
    const colFor = (dev) => (dev > 2 * thr ? 'danger'
        : (dev > thr ? 'warn' : 'ok'));
    // draw with the SAME θ the diamonds use (fieldOrientation, the freshest
    // one), and tell matchSitePoint which θ the plan's site points belong to
    // so it can re-derive them while the plan still lags a dial move.
    const theta = fieldOrientation;
    const planTheta = (typeof plan.orientation === 'number')
        ? plan.orientation : null;
    // The plan supplies the ASSIGNMENT (which aircraft pairs with which show
    // file).  The deviation is recomputed here whenever the plan is not
    // current: after a dial move the plan's own `dev` still describes the θ it
    // was computed at, and reusing it would leave the colours and the counts
    // frozen until the debounced server round trip landed (measured ~0.2–2.5 s
    // away) even though the geometry had already rotated with the dial.
    // A drag in progress moves the whole show frame across the field while the
    // fleet's site coordinates still belong to the old origin, so the plan is
    // not current either: its deviations describe the pre-drag origin.
    const d = dragOrigin || { east: 0, north: 0 };
    const planIsCurrent = Number.isFinite(planTheta) && planTheta === theta
        && !dragOrigin;
    const devOf = (m, site, v) => (planIsCurrent && Number.isFinite(m.dev)
        ? Number(m.dev)
        : (site ? Math.hypot(v.x - (site.east + d.east),
                             v.y - (site.north + d.north))
                : Number(m.dev)));
    // matched entries: fixed designed point <-> vehicle, coloured by dev
    let unplotted = 0;
    const stats = { matched: 0, over: 0, worst: 0,
                    missing: (plan.missingFiles || []).length };
    const count = (dev) => {
        if (!Number.isFinite(dev)) return;
        if (dev > thr) {
            stats.over++;
            stats.worst = Math.max(stats.worst, dev);
        } else {
            stats.matched++;
        }
    };
    // Every pair the server assigned, drawn according to the deviation computed
    // for the theta/drag being drawn - NOT according to which bucket the plan
    // put it in.  The ink used to follow the plan's match/overDev split, so as
    // soon as a refresh moved a pair into overDev its line and marker vanished
    // and only the warning ring was left: reported as "the pairing just
    // disappeared by itself", and the reason the layer looked frozen even after
    // the colours had been made live.
    for (const m of [...(plan.match || []), ...(plan.overDev || [])]) {
        const v = veh.get(m.sysid);
        if (!v) { count(Number(m.dev)); continue; }
        const site = matchSitePoint(m, theta, planTheta);
        if (!site) {
            // no designed reference for this entry (stale browser-mode server
            // plus a show set that cannot resolve the file): keep the aircraft
            // marked with its ring, and report the missing point
            unplotted++;
            const known = Number(m.dev);
            count(known);
            const pv = project(w, h, v.y, v.x);
            ctx.strokeStyle = color(Number.isFinite(known)
                ? colFor(known) : 'warn');
            ctx.lineWidth = 1.5;
            ctx.beginPath(); ctx.arc(pv.x, pv.y, 9, 0, Math.PI * 2); ctx.stroke();
            continue;
        }
        const dev = devOf(m, site, v);
        count(dev);
        // project takes (north, east); C_g is (east, north).
        const pd = project(w, h, site.north + d.north, site.east + d.east);
        const pv = project(w, h, v.y, v.x);
        ctx.strokeStyle = color(colFor(dev));
        ctx.globalAlpha = 0.85;
        ctx.beginPath();
        ctx.moveTo(pd.x, pd.y); ctx.lineTo(pv.x, pv.y); ctx.stroke();
        // the designed marker: a FILLED diamond in the ACCENT colour the
        // legend's own swatch uses.  It used to be a hollow circle inscribed
        // in the hollow diamond the show library draws at the same point, so a
        // well-placed fleet showed only a slightly thicker diamond; filling the
        // same outline makes "matched to an aircraft" readable.  Colouring it
        // by deviation was also invisible - the fill of a well-placed aircraft
        // (#2FD98A) is the 'ok' colour, so a green ring over a green dart
        // disappears.
        ctx.fillStyle = color('accent');
        diamondPath(ctx, pd.x, pd.y, 7);
        ctx.fill();
        // over-dev aircraft get the warning ring on top of the reference line
        if (dev > thr) {
            ctx.globalAlpha = 1;
            ctx.strokeStyle = color(colFor(dev));
            ctx.lineWidth = 1.5;
            ctx.beginPath(); ctx.arc(pv.x, pv.y, 9, 0, Math.PI * 2); ctx.stroke();
        }
    }
    ctx.globalAlpha = 1;
    drawPlacementLegend(ctx, w, h, stats, unplotted);
}

// drawPlacementLegend - the layer's legend in the bottom-right corner
// (the top-right holds the viewbar, the top-left the compass, the
// bottom-left the scale readout) plus the line above it that has to answer
// "why don't I see the circles?": the §5b empty-state hint when nothing
// matched, otherwise the match/over-dev/missing counts, and - when a match
// has no resolvable designed point - the reason it cannot be drawn.
// `stats` is computed by the caller from the deviations it actually drew
// (see drawPlacementLayer), so the numbers follow a live theta change instead
// of the plan the server computed earlier.
function drawPlacementLegend(ctx, w, h, stats, unplotted = 0) {
    const rows = [['marker', '舞步设计位点'], ['ok', '偏差 ≤ 阈值'],
                  ['warn', '≤ 2× 阈值'], ['danger', '> 2× 阈值']];
    const pad = 8, lh = 14, boxW = 128;
    const boxH = rows.length * lh + pad * 2;
    const x = w - boxW - 12, y = h - boxH - 12;
    // the legend changes the text state (font/baseline) and the caller keeps
    // drawing text in the same frame; save/restore so it cannot leak out
    // (textBaseline='middle' used to shift every later label by half a line).
    ctx.save();
    ctx.globalAlpha = 0.9;
    ctx.fillStyle = color('bg-panel');
    ctx.fillRect(x, y, boxW, boxH);
    ctx.strokeStyle = color('line-strong');
    ctx.lineWidth = 1;
    ctx.strokeRect(x, y, boxW, boxH);
    ctx.globalAlpha = 1;
    ctx.font = `10px ${mono()}`;
    ctx.textBaseline = 'middle';
    rows.forEach(([kind, label], i) => {
        const cy = y + pad + lh * i + lh / 2;
        const cx = x + pad + 5;
        if (kind === 'marker') {
            ctx.fillStyle = color('accent');
            diamondPath(ctx, cx, cy, 4);
            ctx.fill();
        } else {
            ctx.strokeStyle = color(kind);
            ctx.beginPath();
            ctx.moveTo(cx - 5, cy); ctx.lineTo(cx + 5, cy); ctx.stroke();
        }
        ctx.fillStyle = color('text-dim');
        ctx.fillText(label, cx + 12, cy);
    });
    if (!stats.matched && !stats.over) {
        ctx.fillStyle = color('text-faint');
        ctx.font = `11px ${mono()}`;
        ctx.textBaseline = 'alphabetic';
        ctx.fillText('无可用机位可对位', x, y - 8);
    } else {
        // counts: "0 match / 3 over-dev" is half the answer to "why are
        // there only red rings and no circles?"; the second line carries the
        // actionable fact - the worst deviation (how far the show origin is
        // off) or the reason a match cannot be plotted at all.
        const nm = stats.matched;
        const nv = stats.over;
        const nf = stats.missing;
        ctx.fillStyle = color('text-faint');
        ctx.font = `11px ${mono()}`;
        ctx.textBaseline = 'alphabetic';
        // right-aligned at the box edge: these lines are longer than the box
        // and would be clipped by the canvas edge if they grew rightwards
        ctx.textAlign = 'right';
        ctx.fillText(`匹配 ${nm} · 超差 ${nv} · 缺失 ${nf}`,
            x + boxW, y - 8);
        if (unplotted) {
            ctx.fillText(`设计位点缺失 ${unplotted} 条：请重启 GCS 服务`,
                x + boxW, y - 22);
        } else if (nv) {
            ctx.fillText(`最大超差 ${stats.worst.toFixed(1)} m`,
                x + boxW, y - 22);
        }
    }
    ctx.restore();
}

// drawDanceDesignPositions - show-library design positions (each show
// file's designed x/y from show-init.json, C_g x=东/y=北) drawn alongside
// the fleet, so the operator sees the intended dance layout over the real
// vehicle positions.  Loaded show sets only.
function drawDanceDesignPositions(ctx, w, h) {
    const lib = state.showlib;
    if (!lib || !lib.files || !lib.files.length) return;
    ctx.globalAlpha = 1;
    const col = color('accent');
    ctx.lineWidth = 1.2;
    for (const f of lib.files) {
        const dp = (f.designed && f.designed.x !== undefined) ? f.designed : null;
        if (!dp) continue;
        const p = projectDance(w, h, dp.x, dp.y);   // C_g (east,north) + dance rot
        if (p.x < -30 || p.x > w + 30 || p.y < -30 || p.y > h + 30) continue;
        // hollow diamond marker for a dance design position
        ctx.strokeStyle = col;
        diamondPath(ctx, p.x, p.y, 7);
        ctx.stroke();
        // file name label (小字): diamond right edge at p.x+7, +LABEL_GAP.
        ctx.fillStyle = color('text-dim');
        ctx.font = `10px ${mono()}`;
        ctx.fillText(String(f.name || ''), p.x + 7 + LABEL_GAP, p.y + 4);
    }
}

// --- draw --------------------------------------------------------- //
export function draw(ctx, live) {
    const cvEl = cv();
    const w = cvEl.clientWidth || 300;
    const h = cvEl.clientHeight || 200;
    resolvePin();          // compensate the pan for a pending origin move
    ctx.clearRect(0, 0, w, h);
    const list = visible().filter((v) => v.x !== undefined);
    const liveSet = live ? new Set(live) : null;
    ctx.save();
    ctx.fillStyle = color('text-dim');
    ctx.font = `12px ${mono()}`;

    // grid (world-aligned, adapts to zoom)
    const gs = gridStep(view.s);
    // the view can be rotated: a screen corner maps to a rotated world
    // point, so the visible world area is the bbox of ALL four screen
    // corners.  Using just the two diagonal corners (0,0)-(w,h) silently
    // drops the other two and leaves large empty bands once phi != 0.
    const ts = [unproject(w, h, 0, 0), unproject(w, h, w, 0),
                unproject(w, h, 0, h), unproject(w, h, w, h)];
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of ts) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
    }
    ctx.strokeStyle = color('line');
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let gx = Math.floor(minX / gs) * gs; gx <= maxX; gx += gs) {
        const a = project(w, h, gx, minY);
        const b = project(w, h, gx, maxY);
        ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
    }
    for (let gy = Math.floor(minY / gs) * gs; gy <= maxY; gy += gs) {
        const a = project(w, h, minX, gy);
        const b = project(w, h, maxX, gy);
        ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
    }
    ctx.stroke();

    // brighter axes through the origin (world x=0 and y=0) so the show
    // frame's reference lines stand out from the regular grid.  Drawn over
    // the grid so they read even where they coincide with a grid line.
    ctx.strokeStyle = color('accent');
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    if (minX <= 0 && maxX >= 0) {
        const a = project(w, h, 0, minY);
        const b = project(w, h, 0, maxY);
        ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);   // north-south axis (y)
    }
    if (minY <= 0 && maxY >= 0) {
        const a = project(w, h, minX, 0);
        const b = project(w, h, maxX, 0);
        ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);   // east-west axis (x)
    }
    ctx.stroke();
    ctx.globalAlpha = 1;

    // origin marker: a small cross with the 「原点」 label set away from
    // any vehicle so it never sits on a symbol.  (The north direction is
    // shown by the fixed compass in the corner, not here.)
    const o = originScreenPos(w, h);
    ctx.strokeStyle = color('text-faint');
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(o.x - 7, o.y); ctx.lineTo(o.x + 7, o.y);
    ctx.moveTo(o.x, o.y - 7); ctx.lineTo(o.x, o.y + 7);
    ctx.stroke();
    ctx.fillStyle = color('text-faint');
    ctx.font = `11px ${mono()}`;
    ctx.fillText('原点', o.x + 10, o.y + 14);

    // placement layer: designed positions, vehicle positions and match
    // lines.  Drawn AFTER the vehicles on purpose: the designed marker is a
    // 5 px circle and the dart is a filled 26 px symbol, so wherever the
    // fleet is well placed (dev well under threshold - the layer's whole
    // point) a marker drawn underneath is completely hidden and the operator
    // sees no hollow circles at all.  Toggled via the toolbar.

    // dance design positions (show-init.json x/y) drawn with the fleet.
    drawDanceDesignPositions(ctx, w, h);

    // vehicles: dart symbol (nose = heading) + status dot + sysid
    for (const v of list) {
        const p = project(w, h, v.y, v.x);   // C_g (east,north) -> project(north,east)
        if (p.x < -30 || p.x > w + 30 || p.y < -30 || p.y > h + 30) continue;
        // symbol stays a constant screen size under zoom
        const size = 26;                       // dart half-wing px (screen)
        const col = alertColor(v.alert);
        const dir = (typeof v.heading === 'number')
            ? headingDir(v.heading, view.phi)
            : { x: 1, y: 0 };                  // no heading: nose points east
        const pts = rotatePoints(dartPoints(1), dir);
        const selected = state.selectedSysids.has(v.sysid)
            || v.sysid === state.selected;
        // helper: draw the dart path at a given scale around the vehicle.
        const path = (scale) => {
            ctx.beginPath();
            for (let i = 0; i < pts.length; i++) {
                const x = p.x + pts[i][0] * scale;
                const y = p.y + pts[i][1] * scale;
                if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
            }
            ctx.closePath();
        };
        // the dart itself (fills the subject), same on both branches.
        ctx.fillStyle = col;
        ctx.globalAlpha = 0.96;
        path(size);
        ctx.fill();
        ctx.strokeStyle = color('bg-page');
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.globalAlpha = 1;
        // selection marker: a small dot just outside the dart tail (same
        // colour as the icon), so a selected vehicle reads as its own
        // dart plus a nudge behind it rather than a wrapped ring.  The
        // dot sits along the heading-reverse direction, clear of the
        // silhouette (the tail edge is ~0.31*size behind centre).
        const gap = size * 0.4;               // behind the tail, outside
        const tailX = p.x - dir.x * gap;
        const tailY = p.y - dir.y * gap;
        if (selected || (liveSet && liveSet.has(v.sysid))) {
            ctx.fillStyle = col;               // same colour as the icon
            ctx.beginPath();
            ctx.arc(tailX, tailY, 3, 0, Math.PI * 2);   // 6px diameter
            ctx.fill();
        } else if (liveSet && state.selectedSysids.has(v.sysid)) {
            // old member about to be dropped by the marquee -> dimmed
            ctx.fillStyle = color('off');
            ctx.beginPath();
            ctx.arc(tailX, tailY, 3, 0, Math.PI * 2);
            ctx.fill();
        }
        // name to the right of the icon, same gap-from-edge as the dance
        // positions (LABEL_GAP) so the two label styles line up.
        ctx.fillStyle = color('text-dim');
        ctx.font = `11px ${mono()}`;
        const label = `sys${v.sysid}`;
        // the dart's max radius is the nose (0.6111*size); clear it + LABEL_GAP.
        ctx.textAlign = 'left';
        ctx.fillText(label, p.x + size * 0.6111 + LABEL_GAP, p.y + 4);
        ctx.textAlign = 'left';
    }

    // placement layer: designed positions, vehicle positions and match
    // lines, drawn AFTER the vehicles so a marker that coincides with its
    // aircraft is still visible (see the note higher up).  Toggled via the
    // toolbar.
    drawPlacementLayer(ctx, w, h, state.showPlacementLayer);

    // status text / empty states
    if (list.length === 0) {
        ctx.fillStyle = color('text-faint');
        ctx.font = `13px ${mono()}`;
        const msg = state.vehicles.length === 0
            ? '编队离线'
            : '未设置舞步原点或无 GPS——可在二维视图右键或详情页设置原点';
        const tw = ctx.measureText(msg).width;
        ctx.fillText(msg, (w - tw) / 2, h / 2);
    } else {
        ctx.fillStyle = color('text-faint');
        ctx.font = `11px ${mono()}`;
        ctx.fillText(scaleReadout(), 8, h - 8);
    }
    // fixed compass in the top-left corner: always true north, so the
    // show-frame orientation stays readable when the user spins the view
    // (the needle follows headingDir(0, view.phi)).
    drawCompass(ctx, 28, 30, view.phi);
    ctx.restore();
    return list.length;
}

// compassNeedle - 罗盘北针的屏幕方向单位向量(随视口旋转 phi)。
export function compassNeedle(phi) {
    return headingDir(0, phi);   // headingDir(0,phi): world-north 经 view 旋转的屏幕方向
}

// drawCompass - a small fixed compass rose in a corner.  The needle
// always points world north on screen: at phi=0 north is up, and rotating
// the view by phi turns the needle the same way.  A refined dial: a
// double ring, a cardinal dot for south, and an "N" needle (accent) so it
// reads as a bearing indicator rather than a plain circle.
function drawCompass(ctx, x, y, phi) {
    const nd = compassNeedle(phi);          // screen dir of world north
    const r = 17;
    // outer ring + thin inner ring (a bezel look)
    ctx.strokeStyle = color('line-strong');
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = color('line');
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.arc(x, y, r - 4, 0, Math.PI * 2);
    ctx.stroke();
    // cardinal tick marks (N/E/S/W) around the ring
    ctx.fillStyle = color('text-faint');
    ctx.font = `9px ${mono()}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const tick = (deg, ch) => {
        const a = headingDir(deg, phi);   // cardinal deg -> screen, rotated
        const tx = x + a.x * (r + 6);
        const ty = y + a.y * (r + 6);
        ctx.fillText(ch, tx, ty);
    };
    tick(0, 'N'); tick(90, 'E'); tick(180, 'S'); tick(270, 'W');
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    // north needle (accent arrow) pointing along nd
    const tip = { x: x + nd.x * (r - 2), y: y + nd.y * (r - 2) };
    const base = { x: x - nd.x * (r - 2), y: y - nd.y * (r - 2) };
    drawArrow(ctx, base.x, base.y, tip.x, tip.y, color('accent'));
}

function drawArrow(ctx, x0, y0, x1, y1, fill) {
    const ang = Math.atan2(y1 - y0, x1 - x0);
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x1 - 8 * Math.cos(ang - 0.4), y1 - 8 * Math.sin(ang - 0.4));
    ctx.lineTo(x1 - 8 * Math.cos(ang + 0.4), y1 - 8 * Math.sin(ang + 0.4));
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = fill;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x0, y0); ctx.lineTo(x1, y1);
    ctx.stroke();
}

// hit - vehicle within ~12 px of the pointer.
export function hit(x, y) { return hitNear(x, y, 12); }
// hitNear - nearest vehicle within `radius` px of the pointer.  The right
// click menu uses a wider radius than the point-select hit, so a user can
// right-click near a sparse formation's dart without pixel-perfect aim.
export function hitNear(x, y, radius = 12) {
    const cvEl = cv();
    const w = cvEl.clientWidth || 300;
    const h = cvEl.clientHeight || 200;
    let best = null; let bestD = radius;
    for (const v of visible()) {
        if (v.x === undefined) continue;
        const p = project(w, h, v.y, v.x);   // C_g (east,north) -> project(north,east)
        const d = Math.hypot(p.x - x, p.y - y);
        if (d < bestD) { bestD = d; best = v.sysid; }
    }
    return best;
}

// boxSelect - the sysids whose projected position lies inside the screen
// rect (x0,y0)-(x1,y1) in canvas coordinates.  Used by the left-button
// marquee in the 二维 view (mirrors the point-field box select).
export function boxSelect(x0, y0, x1, y1) {
    const cvEl = cv();
    const w = cvEl.clientWidth || 300;
    const h = cvEl.clientHeight || 200;
    const left = Math.min(x0, x1), right = Math.max(x0, x1);
    const top = Math.min(y0, y1), bottom = Math.max(y0, y1);
    const hitIds = [];
    for (const v of visible()) {
        if (v.x === undefined) continue;
        const p = project(w, h, v.y, v.x);   // C_g (east,north) -> project(north,east)
        if (p.x >= left && p.x <= right && p.y >= top && p.y <= bottom) {
            hitIds.push(v.sysid);
        }
    }
    return hitIds;
}

// --- interaction -------------------------------------------------- //
export function onDown(e) {
    const r = cv().getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    if (e.button !== 1) return;       // middle-button drag pans the view
    gesture = { sx: x, sy: y, pan0x: view.panx, pan0y: view.pany,
                moved: false };
    suppressClick = false;
}
export function onMove(e) {
    if (e.buttons !== 4) {           // middle button not held: no pan
        if (gesture && !gesture.moved) gesture = null;
        return;
    }
    if (!gesture) return;
    const r = cv().getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    if (!gesture.moved && Math.hypot(x - gesture.sx, y - gesture.sy) > 6) {
        gesture.moved = true;
        suppressClick = true;
    }
    if (gesture.moved) {
        view.panx = gesture.pan0x + (x - gesture.sx);
        view.pany = gesture.pan0y + (y - gesture.sy);
        renderSoon();
    }
}
export function onUp() {
    const g = gesture;
    gesture = null;
    if (g && g.moved) suppressClick = true;   // pan release: no click
}
// pointerleave - release pan intent if the cursor escapes the canvas
export function onLeave() {
    if (gesture && !gesture.moved) gesture = null;
}

export function onWheel(e) {
    const r = cv().getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    if (e.shiftKey) {
        view.phi = (view.phi + (e.deltaY > 0 ? 15 : -15) + 360) % 360;
        renderSoon();
    } else {
        const f = e.deltaY < 0 ? 1.2 : 1 / 1.2;
        zoomAt(x, y, f);
    }
    return suppressClick;
}
export function consumedClick() { return suppressClick; }
export function clearClick() { suppressClick = false; }
export function pan(x, y) { view.panx = x; view.pany = y; }

// _view - test hook (unit tests set s/phi/pan directly).
export function _view() { return view; }
