// views/plane2d - the 二维 (plane) viewMode: show-frame plane drawn on
// the shared canvas with pan/zoom/free-rotate and an auto-align-to-show
// action.  Vehicles come from snapshots that already carry show-frame
// x/y/heading (main process, fleet/geo.js).  Pure projection helpers
// are exported for unit tests; colours come from the theme tokens.
import { state, actions } from '../core/state.js';
import { getVar } from '../core/theme.js';
import { alertColor } from './points.js';

// --- viewport state ----------------------------------------------- //
const view = { s: 1, phi: 0, panx: 0, pany: 0 };   // scale, rot deg, pan px
let gesture = null;                                  // {sx,sy, pan, moved}
let suppressClick = false;

export function resetView() {
    view.s = 1; view.phi = 0; view.panx = 0; view.pany = 0;
    renderSoon();
}
export function alignShow() { view.phi = 0; renderSoon(); }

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
// arrowhead).  Forward is +x (the heading direction): a sharp 30° nose,
// two 30° wings, and a 270° reflex notch between the wings at the tail.
// Vertices are local to a north-up frame centred on the vehicle, scaled
// so the caller's `size` is one screen pixel of half-span.  The angles
// were solved exactly (nose 30° / wings 30° / tail reflex 270°, summing
// to 360°); forward +x, so the nose sits at +0.6597, the wings behind at
// -0.3062 (+/- 0.2588), the tail notch at -0.0473.
// Returns [ [x,y] x4 ] in traversal order (nose, wing+, tail, wing-).
export function dartPoints(size) {
    const s = size;
    return [
        [0.6597 * s, 0],             // nose (sharp 30°, points along heading)
        [-0.3062 * s, 0.2588 * s],   // upper wing (30°)
        [-0.0473 * s, 0],            // concave tail notch (270° reflex)
        [-0.3062 * s, -0.2588 * s],  // lower wing (30°)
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
export function fitViewport(w, h, pts, margin = 40) {
    if (!pts || pts.length === 0) return null;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of pts) {
        if (p.x === undefined || p.y === undefined) continue;
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
    }
    if (!Number.isFinite(minX)) return null;   // nothing usable
    const spanX = maxX - minX, spanY = maxY - minY;
    // a zero-span axis (single point or a straight line) cannot drive the
    // fit; substitute a nominal extent so the scale stays finite.
    const ex = spanX > 1e-9 ? spanX : 1;
    const ey = spanY > 1e-9 ? spanY : 1;
    const availW = Math.max(10, w - 2 * margin);
    const availH = Math.max(10, h - 2 * margin);
    const s = Math.min(availW / ey, availH / ex);
    // viewport (north-up) mapping: screen = centre + view + pan
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
    const panx = (w / 2) - cy * s - (w / 2);
    const pany = (h / 2) + cx * s - (h / 2);
    return { s, phi: 0, panx, pany };
}

function applyView(vp) {
    view.s = vp.s; view.phi = vp.phi; view.panx = vp.panx; view.pany = vp.pany;
    renderSoon();
}

let autoFitted = false;   // frame the fleet once on first entering 二维

// fitView - centre and zoom the current fleet into the stage.  Falls back
// to resetView when there is nothing (yet) to frame.
export function fitView() {
    const list = visible().filter((v) => v.x !== undefined);
    const w = cv().clientWidth || 300;
    const h = cv().clientHeight || 200;
    const fp = fitViewport(w, h, list, autoFitted ? 40 : 60);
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
export function viewScale() { return view.s; }

// projection (screen px, canvas centre cx/cy; north up at phi=0)
function project(w, h, wx, wy) {
    const cx = w / 2, cy = h / 2;
    const r = view.phi * Math.PI / 180;
    const dx = wx * Math.sin(r) + wy * Math.cos(r);
    const dy = -wx * Math.cos(r) + wy * Math.sin(r);
    return { x: cx + dx * view.s + view.panx,
             y: cy + dy * view.s + view.pany };
}
function unproject(w, h, px, py) {
    const cx = w / 2, cy = h / 2;
    const r = view.phi * Math.PI / 180;
    const ix = (px - cx - view.panx) / view.s;
    const iy = (py - cy - view.pany) / view.s;
    return { x: ix * Math.sin(r) - iy * Math.cos(r),
             y: ix * Math.cos(r) + iy * Math.sin(r) };
}
export { project as projectToScreen, unproject as unprojectFromScreen };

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

// grid step: nice world-m spacing targeting ~64 screen px
function gridStep(s) {
    const target = 64 / s;
    for (const m of [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000]) {
        if (m >= target) return m;
    }
    return 5000;
}

// --- draw --------------------------------------------------------- //
export function draw(ctx) {
    const cvEl = cv();
    const w = cvEl.clientWidth || 300;
    const h = cvEl.clientHeight || 200;
    ctx.clearRect(0, 0, w, h);
    const list = visible().filter((v) => v.x !== undefined);
    ctx.save();
    ctx.fillStyle = color('text-dim');
    ctx.font = `12px ${mono()}`;

    // grid (world-aligned, adapts to zoom)
    const gs = gridStep(view.s);
    const tl = unproject(w, h, 0, 0);
    const br = unproject(w, h, w, h);
    const minX = Math.min(tl.x, br.x), maxX = Math.max(tl.x, br.x);
    const minY = Math.min(tl.y, br.y), maxY = Math.max(tl.y, br.y);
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

    // origin marker: small cross + north tick, with the 「原点」 label set
    // away from any vehicle so it never sits on a symbol.
    const o = project(w, h, 0, 0);
    ctx.strokeStyle = color('text-faint');
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(o.x - 7, o.y); ctx.lineTo(o.x + 7, o.y);
    ctx.moveTo(o.x, o.y - 7); ctx.lineTo(o.x, o.y + 7);
    ctx.stroke();
    const ntip = project(w, h, 0, -24);
    drawArrow(ctx, o.x, o.y, ntip.x, ntip.y, color('accent'));
    // place the label to the right-top (away from a vehicle at origin),
    // shrinking the leader gap while the cross stays small.
    ctx.fillStyle = color('text-faint');
    ctx.font = `11px ${mono()}`;
    ctx.fillText('原点', o.x + 10, o.y + 14);

    // vehicles: dart symbol (nose = heading) + status dot + sysid
    for (const v of list) {
        const p = project(w, h, v.x, v.y);
        if (p.x < -30 || p.x > w + 30 || p.y < -30 || p.y > h + 30) continue;
        // symbol stays a constant screen size under zoom
        const size = 26;                       // dart half-wing px (screen)
        const col = alertColor(v.alert);
        const dir = (typeof v.heading === 'number')
            ? headingDir(v.heading, view.phi)
            : { x: 1, y: 0 };                  // no heading: nose points east
        const pts = rotatePoints(dartPoints(1), dir);
        ctx.globalAlpha = 0.96;
        ctx.fillStyle = col;
        ctx.beginPath();
        for (let i = 0; i < pts.length; i++) {
            const x = p.x + pts[i][0] * size;
            const y = p.y + pts[i][1] * size;
            if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.fill();
        // page-colour outline keeps the dart legible on any theme/grid
        ctx.strokeStyle = color('bg-page');
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.globalAlpha = 1;
        // status dot (north-up, top-right of the symbol): the shape is
        // now a uniform dart, so the alert level reads again via a small
        // marker in addition to the fill colour.
        const dotColor = alertColor(v.alert);
        ctx.fillStyle = dotColor;
        ctx.beginPath();
        ctx.arc(p.x + size * 0.9, p.y - size * 0.9, 2.6, 0, Math.PI * 2);
        ctx.fill();
        const selected = state.selectedSysids.has(v.sysid)
            || v.sysid === state.selected;
        if (selected) {
            ctx.strokeStyle = color('accent');
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.arc(p.x, p.y, size * 1.4, 0, Math.PI * 2);
            ctx.stroke();
        }
        ctx.fillStyle = color('text-dim');
        ctx.fillText(`sys${v.sysid}`, p.x + size + 3, p.y - size - 2);
    }

    // status text / empty states
    if (list.length === 0) {
        ctx.fillStyle = color('text-faint');
        ctx.font = `13px ${mono()}`;
        const msg = state.vehicles.length === 0
            ? '编队离线'
            : '未设置舞步原点或无 GPS——设置中配置原点后显示摆位';
        const tw = ctx.measureText(msg).width;
        ctx.fillText(msg, (w - tw) / 2, h / 2);
    } else {
        ctx.fillStyle = color('text-faint');
        ctx.font = `11px ${mono()}`;
        ctx.fillText(`1px ≈ ${(1 / view.s).toFixed(2)} m · 旋转 ${Math.round(view.phi)}°`,
            8, h - 8);
    }
    ctx.restore();
    return list.length;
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
export function hit(x, y) {
    const cvEl = cv();
    const w = cvEl.clientWidth || 300;
    const h = cvEl.clientHeight || 200;
    let best = null; let bestD = 12;
    for (const v of visible()) {
        if (v.x === undefined) continue;
        const p = project(w, h, v.x, v.y);
        const d = Math.hypot(p.x - x, p.y - y);
        if (d < bestD) { bestD = d; best = v.sysid; }
    }
    return best;
}

// --- interaction -------------------------------------------------- //
export function onDown(e) {
    const r = cv().getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    if (e.button !== 0) return;
    gesture = { sx: x, sy: y, pan0x: view.panx, pan0y: view.pany,
                moved: false };
    suppressClick = false;
}
export function onMove(e) {
    if (e.buttons === 0) {           // pointer not pressed: never pan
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
