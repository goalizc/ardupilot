// renderer - renderer entry: subscribes to snapshots/events, keeps the
// top-bar readings, the point-field canvas and the event log, and wires
// the filter query + buttons.  No Node/Electron APIs (window.gcs only).
/* global gcs */
// tokens for canvas come from tokens.js (UMD, loaded as a plain script)
const T = window.gcsTokens;

const state = {
    vehicles: [],          // latest snapshot vehicles
    matched: null,         // [sysid] from the main-process filter, or null
    selected: null,        // sysid shown in the detail panel
    view: 'points',        // 'points' | 'timeline' (viewMode registry)
};

// viewMode registry (spec 5.1): add card/GPS/3D renderers here later.
const viewModes = {
    points: { label: '点阵', draw: drawPoints },
    timeline: { label: '时间线', draw: drawTimeline },
};

const canvas = document.getElementById('points');
const ctx = canvas.getContext('2d');
const queryEl = document.getElementById('query');
const detailEl = document.getElementById('detail');

function resize() {
    const r = canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(10, r.width * dpr);
    canvas.height = Math.max(10, r.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    canvas.style.width = `${r.width}px`;
    canvas.style.height = `${r.height}px`;
}
window.addEventListener('resize', resize);

// ---- point field -------------------------------------------------
function alertStyle(alert) {
    const a = T.ALERT[alert] || T.ALERT.offline;
    return a;
}

function drawTimeline() {
    const w = canvas.clientWidth || 300;
    const h = canvas.clientHeight || 200;
    ctx.clearRect(0, 0, w, h);
    const list = state.vehicles;
    if (list.length === 0) {
        document.getElementById('emptystate').classList.remove('hidden');
        return;
    }
    document.getElementById('emptystate').classList.add('hidden');
    const rowH = Math.max(22, h / list.length);
    const maxDur = Math.max(1000, ...list.map((v) =>
        (v.durationMs || 60000)));
    const x0 = 90;                       // label gutter
    const barW = w - x0 - 10;
    ctx.font = '11px monospace';
    list.forEach((v, i) => {
        const y = i * rowH + rowH / 2;
        ctx.fillStyle = T.COLORS.textDim;
        ctx.fillText(v.label, 4, y + 4);
        const st = alertStyle(v.alert);
        ctx.fillStyle = st.color;
        const dur = v.durationMs || 60000;
        const bw = Math.max(4, barW * (dur / maxDur));
        ctx.fillRect(x0, y - 6, bw, 12);
        ctx.fillStyle = T.COLORS.text;
        ctx.font = '11px ' + T.FONT_MONO;
        ctx.fillText(v.stage, x0 + bw + 6, y + 4);
    });
}

function drawPoints() {
    const w = canvas.clientWidth || 300;
    const h = canvas.clientHeight || 200;
    ctx.clearRect(0, 0, w, h);
    const list = state.matched ? state.vehicles.filter((v) =>
        state.matched.includes(v.sysid)) : state.vehicles;
    if (list.length === 0) {
        document.getElementById('emptystate').classList.remove('hidden');
        return;
    }
    document.getElementById('emptystate').classList.add('hidden');
    // grid layout: square-ish field, one point per vehicle
    const n = list.length;
    const cols = Math.ceil(Math.sqrt(n * (w / h)));
    const rows = Math.ceil(n / cols);
    const cellW = w / cols;
    const cellH = h / rows;
    // point size scales with the grid but never becomes a blob on a
    // sparse field (cap at 7 css px, min 3)
    const r = Math.max(3, Math.min(cellW, cellH) * 0.28, 0) < 7
        ? Math.max(3, Math.min(cellW, cellH) * 0.28) : 7;
    list.forEach((v, i) => {
        const col = i % cols;
        const row = Math.floor(i / cols);
        const x = col * cellW + cellW / 2;
        const y = row * cellH + cellH / 2;
        const st = alertStyle(v.alert);
        ctx.fillStyle = st.color;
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
            ctx.strokeStyle = T.COLORS.accent;
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(x, y, r + 4, 0, Math.PI * 2);
            ctx.stroke();
        }
    });
}

// ---- top bar ------------------------------------------------------
// top-level redraw dispatcher for the active viewMode
function redraw() {
    if (viewModes[state.view]) viewModes[state.view].draw();
}

function updateReadouts(snap) {
    const counts = { online: 0, warn: 0, error: 0 };
    let maxAge = 0;
    for (const v of snap.vehicles) {
        if (v.alert === 'error') counts.error++;
        else if (v.alert === 'warn') counts.warn++;
        else counts.online++;
        if (v.linkAgeMs > maxAge) maxAge = v.linkAgeMs;
    }
    const online = snap.vehicles.length;
    document.getElementById('r-online').textContent = online;
    document.getElementById('r-alert').textContent = counts.warn + counts.error;
    document.getElementById('r-linkage').textContent =
        online ? `${(maxAge / 1000).toFixed(1)}s` : '-';
    document.getElementById('links').textContent =
        online ? `编队在线 ${online}` : '未连接';
    const any = online > 0;
    for (const id of ['b-ready', 'b-auth', 'b-start', 'b-estop']) {
        document.getElementById(id).disabled = !any;
    }
}

// ---- events -------------------------------------------------------
function pushEvent(ev) {
    const box = document.getElementById('events');
    const div = document.createElement('div');
    div.className = 'ev';
    const t = new Date(ev.ts);
    const cls = ev.level === 'error' ? 'lv-err'
        : (ev.level === 'warn' ? 'lv-warn' : '');
    div.innerHTML =
        `<span class="t">${String(t.getHours()).padStart(2, '0')}:` +
        `${String(t.getMinutes()).padStart(2, '0')}:` +
        `${String(t.getSeconds()).padStart(2, '0')}</span>` +
        `<span>sys${ev.sysid}</span><span class="${cls}"></span>` +
        `<span>${ev.text || ''}</span>`;
    box.prepend(div);
    while (box.children.length > 200) box.lastChild.remove();
}

// ---- wiring -------------------------------------------------------
gcs.onSnapshot((snap) => {
    state.vehicles = snap.vehicles;
    updateReadouts(snap);
    redraw();
});

gcs.onEvent(pushEvent);

queryEl.addEventListener('input', () => queryEl.classList.remove('bad'));
function applyQuery(text) {
    gcs.applyFilter(text).then((ids) => {
        state.matched = ids;              // null = no filter
        redraw();
    }).catch(() => queryEl.classList.add('bad'));
}

queryEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') applyQuery(queryEl.value);
    if (e.key === 'Escape') {
        queryEl.value = ''; state.matched = null; redraw();
    }
});

// preset dropdown: one-click common filters; typing stays available as
// the advanced form (query keeps showing the active token text)
const presetEl = document.getElementById('fpreset');
presetEl.addEventListener('change', () => {
    if (presetEl.value) {
        queryEl.value = presetEl.value;
        applyQuery(queryEl.value);
    } else {
        queryEl.value = '';
        state.matched = null;
        redraw();
    }
});

canvas.addEventListener('click', (e) => {
    // hit-test the nearest point (grid layout is deterministic)
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const n = state.matched ? state.matched.length
        : state.vehicles.length;
    if (!n) return;
    const cols = Math.ceil(Math.sqrt(n * (w / h)));
    const rows = Math.ceil(n / cols);
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const cellW = w / cols;
    const cellH = h / rows;
    const col = Math.floor(mx / cellW);
    const row = Math.floor(my / cellH);
    const idx = row * cols + col;
    const list = state.matched ? state.vehicles.filter((v) =>
        state.matched.includes(v.sysid)) : state.vehicles;
    if (idx >= 0 && idx < list.length) {
        selectVehicle(list[idx].sysid);
    }
});

async function selectVehicle(sysid) {
    state.selected = sysid;
    const d = await gcs.detail(sysid);
    if (d) {
        detailEl.classList.remove('hidden');
        detailEl.innerHTML =
            `<h3>${d.label} <span class="mono">sys${d.sysid}</span></h3>` +
            `<p>stage: <b>${d.status ? d.status.stageName : '-'}</b> · ` +
            `armed: ${d.armed} · alert: ${d.alert}</p>` +
            (d.status
                ? `<p class="mono">loaded ${d.status.loaded} · ` +
                  `授权 ${d.status.authorized} · 起播已设 ${d.status.startSet}` +
                  ` · duration ${(d.status.durationMs / 1000).toFixed(0)}s</p>` : '') +
            `<p class="mono">心跳龄 ${(d.linkAgeMs / 1000).toFixed(1)}s</p>` +
            (d.telemetry
                ? `<p class="mono">batt ${d.telemetry.battVolt !== undefined
                    ? d.telemetry.battVolt.toFixed(2) + 'V' : '-'} · ` +
                  `rssi ${d.telemetry.rssi ?? '-'}` +
                  (d.telemetry.health
                    ? ` · health ${Object.entries(d.telemetry.health)
                        .filter(([, ok]) => !ok).map(([k]) => k).join(',')
                        || 'ok'}` : '') + `</p>` : '') +
            (d.lastStatustext
                ? `<p class="mono">${d.lastStatustext}</p>` : '') +
            (d.clock
                ? `<p class="mono">CLOCK gps=${d.clock.gpsEpochUs} ` +
                  `int=${d.clock.internalUs}</p>` : '');
    }
    drawPoints();
}

document.addEventListener('keydown', (e) => {
    if (e.key === '/') { e.preventDefault(); queryEl.focus(); }
    if (e.key === 'Escape') {
        state.selected = null;
        detailEl.classList.add('hidden');
        drawPoints();
    }
});

// ---- actions (wired to the command bus; disabled until connected) --
document.getElementById('b-estop').addEventListener('click', () => {
    // TODO(interaction): danger confirm dialog with escape (B8b)
    const sysids = state.vehicles.map((v) => v.sysid);
    gcs.runCommand({ targets: sysids, kind: 'estop', args: { modeNum: 9 } });
});

// viewMode switching
document.querySelectorAll('#viewmode button').forEach((btn) => {
    btn.addEventListener('click', () => {
        const name = btn.dataset.vm;
        if (!viewModes[name] || btn.disabled) return;
        state.view = name;
        document.querySelectorAll('#viewmode button')
            .forEach((b) => b.classList.toggle('active', b === btn));
        redraw();
    });
});

resize();
