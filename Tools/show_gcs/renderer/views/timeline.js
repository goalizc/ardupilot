// views/timeline - timeline view: one horizontal bar per vehicle
// (label gutter + stage bar scaled to the longest show).  Row hit is
// by vertical position only; draws and hits must share rowMetrics.
import { state } from '../core/state.js';

function T() { return window.gcsTokens; }

// rowMetrics - shared row geometry (list = vehicles in snapshot order).
export function rowMetrics(cssH, n) {
    return { rowH: Math.max(22, (cssH || 200) / n), n };
}

// rowIndexAt - which row owns css-px y, or -1.
export function rowIndexAt(cssH, n, y) {
    const { rowH } = rowMetrics(cssH, n);
    const idx = Math.floor(y / rowH);
    return (idx >= 0 && idx < n) ? idx : -1;
}

export function draw(ctx) {
    const cv = ctx.canvas;
    const w = cv.clientWidth || 300;
    const h = cv.clientHeight || 200;
    ctx.clearRect(0, 0, w, h);
    const list = state.vehicles;
    if (list.length === 0) return 0;
    const { rowH } = rowMetrics(h, list.length);
    const maxDur = Math.max(1000, ...list.map((v) => (v.durationMs || 60000)));
    const x0 = 90;                       // label gutter
    const barW = w - x0 - 10;
    ctx.font = `11px ${T().FONT_MONO}`;
    list.forEach((v, i) => {
        const y = i * rowH + rowH / 2;
        ctx.fillStyle = T().COLORS.textDim;
        ctx.fillText(v.label, 4, y + 4);
        const st = T().ALERT[v.alert] || T().ALERT.offline;
        ctx.fillStyle = st.color;
        const dur = v.durationMs || 60000;
        const bw = Math.max(4, barW * (dur / maxDur));
        ctx.fillRect(x0, y - 6, bw, 12);
        ctx.fillStyle = T().COLORS.text;
        ctx.font = `11px ${T().FONT_MONO}`;
        ctx.fillText(v.stage, x0 + bw + 6, y + 4);
    });
    return list.length;
}

// hit - sysid of the row at css-px y.  Row geometry matches draw when
// no filter is active (the timeline draws the full fleet); with an
// active filter the legacy geometry used the matched count for rows.
export function hit(y) {
    const cv = document.getElementById('points');
    const list = state.vehicles;
    if (!list.length) return null;
    const n = state.matched ? state.matched.length : list.length;
    const idx = rowIndexAt(cv.clientHeight || 200, n, y);
    return (idx >= 0 && idx < list.length) ? list[idx].sysid : null;
}
