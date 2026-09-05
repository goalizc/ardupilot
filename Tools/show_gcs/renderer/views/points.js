// views/points - point-field view: square-ish grid, one point per
// vehicle, colour + shape double-encoded by alert level, selected ring.
// Pure layout/hit helpers are exported for unit tests; draw(ctx) reads
// the shared store (core/state) and tokens (window.gcsTokens) only.
import { state } from '../core/state.js';
import { getVar } from '../core/theme.js';

function T() { return window.gcsTokens; }

// cssColor - live token colour from the active theme (falls back to
// the static tokens.js defaults before any CSS paints).
function cssColor(name) {
    return getVar('--' + name) || T().COLORS[name];
}

// alertColor - live status colour for an alert level (shape double
// coding lives in tokens.js ALERT).
export function alertColor(alert) {
    switch (alert) {
    case 'warn': return cssColor('warn');
    case 'error': return cssColor('danger');
    case 'offline': return cssColor('off');
    default: return cssColor('ok');
    }
}
export function alertStyle(alert) {
    return T().ALERT[alert] || T().ALERT.offline;
}

// filteredVehicles - vehicles in snapshot order after the active filter.
export function filteredVehicles() {
    return state.matched
        ? state.vehicles.filter((v) => state.matched.includes(v.sysid))
        : state.vehicles;
}

// Ground-plane tiling (visual v2, user decision): vehicles tile from
// the top-left towards bottom-right at a nominal cell size instead of
// being stretched/centred across the field, so sparse fleets sit in
// the corner at their "real" relative size.
export const CELL_BASE = 42;        // nominal cell (css px)
export const PAD = 12;              // field margin
const MIN_CELL = 3;                 // never go below readable pitch

// layoutFor - shared geometry for draw/hit: fixed pitch from the
// top-left, shrunk only as far as needed so every point stays in the
// field (a sparse fleet keeps its nominal size in the corner).
export function layoutFor(cssW, cssH, n) {
    const w = cssW || 300;
    const h = cssH || 200;
    const innerW = Math.max(10, w - PAD * 2);
    const innerH = Math.max(10, h - PAD * 2);
    let cell = Math.min(CELL_BASE, innerW);
    let cols = Math.max(1, Math.floor(innerW / cell));
    let rows = Math.max(1, Math.ceil(n / cols));
    while (cell > MIN_CELL && rows * cell > innerH) {
        cell -= 1;
        cols = Math.max(1, Math.floor(innerW / cell));
        rows = Math.max(1, Math.ceil(n / cols));
    }
    cols = Math.max(1, Math.floor(innerW / cell));
    rows = Math.max(1, Math.ceil(n / cols));
    return { cell, cols, rows, w, h, m: PAD };
}

// cellCenter - css-px centre of vehicle i under layoutFor.
export function cellCenter(cssW, cssH, n, i) {
    const L = layoutFor(cssW, cssH, n);
    return {
        x: L.m + (i % L.cols) * L.cell + L.cell / 2,
        y: L.m + Math.floor(i / L.cols) * L.cell + L.cell / 2,
    };
}

// radiusOf - point size tied to the cell, capped so sparse fleets do
// not become blobs.
export function radiusOf(cell) {
    const r = cell * 0.21;
    return Math.max(3, Math.min(r, 8));
}

// indexAt - which vehicle index owns the css-px position, or -1.
export function indexAt(cssW, cssH, n, x, y) {
    if (n <= 0) return -1;
    const L = layoutFor(cssW, cssH, n);
    const col = Math.floor((x - L.m) / L.cell);
    const row = Math.floor((y - L.m) / L.cell);
    if (col < 0 || row < 0) return -1;
    const idx = row * L.cols + col;
    return (idx >= 0 && idx < n) ? idx : -1;
}

// vehiclesInRect - the visible vehicles whose point (radius included)
// intersects the css-px rectangle; marquee selection shares this with
// the draw geometry so what you box is what you get.
export function vehiclesInRect(cssW, cssH, list, x0, y0, x1, y1) {
    const n = list.length;
    if (n === 0) return [];
    const L = layoutFor(cssW, cssH, n);
    const r = radiusOf(L.cell);
    const left = Math.min(x0, x1);
    const right = Math.max(x0, x1);
    const top = Math.min(y0, y1);
    const bottom = Math.max(y0, y1);
    const hit = [];
    list.forEach((v, i) => {
        const { x, y } = cellCenter(cssW, cssH, n, i);
        const cx = Math.max(left, Math.min(x, right));
        const cy = Math.max(top, Math.min(y, bottom));
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy <= r * r) hit.push(v.sysid);
    });
    return hit;
}

// draw(ctx, live) - render the point field.  live (array of sysids or
// null) is the in-drag selection preview: while set, only those points
// are highlighted and members of the old selection that would be
// dropped get a dimmed ring, so the box gives instant feedback.
export function draw(ctx, live) {
    const cv = ctx.canvas;
    const w = cv.clientWidth || 300;
    const h = cv.clientHeight || 200;
    ctx.clearRect(0, 0, w, h);
    const list = filteredVehicles();
    if (list.length === 0) return 0;

    const liveSet = live ? new Set(live) : null;
    const oldSet = state.selectedSysids;

    const n = list.length;
    const r = radiusOf(layoutFor(w, h, n).cell);
    list.forEach((v, i) => {
        const { x, y } = cellCenter(w, h, n, i);
        const st = alertStyle(v.alert);
        ctx.fillStyle = alertColor(v.alert);
        ctx.globalAlpha = 0.9;
        ctx.beginPath();
        if (st.shape === 'diamond') {
            ctx.moveTo(x, y - r * 1.4);
            ctx.lineTo(x + r * 1.4, y);
            ctx.lineTo(x, y + r * 1.4);
            ctx.lineTo(x - r * 1.4, y);
            ctx.closePath();
        } else if (st.shape === 'square') {
            ctx.rect(x - r, y - r, r * 2, r * 2);
        } else {
            ctx.arc(x, y, r, 0, Math.PI * 2);
        }
        ctx.fill();
        ctx.globalAlpha = 1;
        // highlight logic
        if (liveSet) {
            if (liveSet.has(v.sysid)) {
                ring(ctx, x, y, r, cssColor('accent'), 1.5, 0.95);
                ctx.fillStyle = cssColor('accent');
                ctx.globalAlpha = 0.35;
                ctx.beginPath();
                ctx.arc(x, y, Math.max(2, r * 0.45), 0, Math.PI * 2);
                ctx.fill();
                ctx.globalAlpha = 1;
            } else if (oldSet.has(v.sysid)) {
                // old member about to be dropped -> dimmed
                ring(ctx, x, y, r, cssColor('off'), 1, 0.45);
            }
        } else if (v.sysid === state.selected || oldSet.has(v.sysid)) {
            const inMulti = oldSet.has(v.sysid);
            ring(ctx, x, y, r, cssColor('accent'),
                inMulti ? 1.5 : 2, inMulti ? 0.9 : 1);
        }
    });
    return n;
}

// ring - helper: stroke a ring around a point.
function ring(ctx, x, y, r, color, width, alpha) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    ctx.arc(x, y, r + 4, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1;
}

// hit - sysid of the vehicle at css-px (x, y), or null.
export function hit(x, y) {
    const cv = document.getElementById('points');
    const n = filteredVehicles().length;
    if (!n) return null;
    const idx = indexAt(cv.clientWidth || 300, cv.clientHeight || 200, n, x, y);
    return idx >= 0 ? filteredVehicles()[idx].sysid : null;
}
