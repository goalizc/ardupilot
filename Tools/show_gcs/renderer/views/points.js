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

// gridDims - square-ish grid covering the field; the layout that draw
// and hitTest share, so a click always lands where the point is drawn.
export function gridDims(cssW, cssH, n) {
    const w = cssW || 300;
    const h = cssH || 200;
    const cols = Math.max(1, Math.min(
        Math.ceil(Math.sqrt(n * (w / h))), n));
    const rows = Math.max(1, Math.ceil(n / cols));
    return { cols, rows, w, h };
}

// radiusOf - point size scales with the grid but never becomes a blob
// on a sparse field (cap at 7 css px, min 3).
export function radiusOf(cellW, cellH) {
    const r = Math.max(3, Math.min(cellW, cellH) * 0.28);
    return Math.min(r, 7);
}

// indexAt - which vehicle index owns the css-px position, or -1.
export function indexAt(cssW, cssH, n, x, y) {
    const { cols, rows } = gridDims(cssW, cssH, n);
    const cellW = cssW / cols;
    const cellH = cssH / rows;
    const col = Math.floor(x / cellW);
    const row = Math.floor(y / cellH);
    const idx = row * cols + col;
    return (idx >= 0 && idx < n) ? idx : -1;
}

// draw - render the point field onto ctx.canvas.  Returns the number
// of vehicles drawn (0 = caller shows the empty state).
export function draw(ctx) {
    const cv = ctx.canvas;
    const w = cv.clientWidth || 300;
    const h = cv.clientHeight || 200;
    ctx.clearRect(0, 0, w, h);
    const list = filteredVehicles();
    if (list.length === 0) return 0;

    const n = list.length;
    const { cols, rows } = gridDims(w, h, n);
    const cellW = w / cols;
    const cellH = h / rows;
    const r = radiusOf(cellW, cellH);
    list.forEach((v, i) => {
        const col = i % cols;
        const row = Math.floor(i / cols);
        const x = col * cellW + cellW / 2;
        const y = row * cellH + cellH / 2;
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
        if (v.sysid === state.selected) {
            ctx.strokeStyle = cssColor('accent');
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(x, y, r + 4, 0, Math.PI * 2);
            ctx.stroke();
        }
    });
    return n;
}

// hit - sysid of the vehicle at css-px (x, y), or null.
export function hit(x, y) {
    const cv = document.getElementById('points');
    const n = filteredVehicles().length;
    if (!n) return null;
    const idx = indexAt(cv.clientWidth || 300, cv.clientHeight || 200, n, x, y);
    return idx >= 0 ? filteredVehicles()[idx].sysid : null;
}
