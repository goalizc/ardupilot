// app - renderer entry (visual v2): assembles the modules around the
// shared canvas and the viewMode registry (currently the point-field
// is the only registered view; registering another view re-enables the
// toolbar switcher).  Global shortcuts orchestrate module APIs; each
// module owns its own DOM region.
import * as ipc from './core/ipc.js';
import { state, actions, subscribe } from './core/state.js';
import * as theme from './core/theme.js';
import * as three3d from './views/three3d.js';
import * as pointsView from './views/points.js';
import * as plane2d from './views/plane2d.js';
import * as vehicle from './panels/vehicle.js';
import * as origin from './core/origin.js';
import * as config from './core/config.js';
import * as modal from './components/modal.js';
import * as topbar from './widgets/topbar.js';
import * as filterbar from './widgets/filterbar.js';
import * as events from './widgets/events.js';
import * as toast from './widgets/toast.js';
import * as themeMenu from './widgets/theme_menu.js';
import * as popover from './components/popover.js';

const canvas = document.getElementById('points');
const threeCanvas = document.getElementById('three');
const activeCaps = () => (viewModes[state.view] || {}).caps || {};
const ctx = canvas.getContext('2d');
const emptyState = document.getElementById('emptystate');

// viewMode registry.  A view is {label, caps, draw, hit} plus optional
// mount/unmount/onEnter/onLeave/resize.  `caps` is the ONE place that says
// which interaction channels a view wants: app.js's canvas handlers consult
// it instead of naming views, so registering a view does not mean editing
// eight if-statements.
//   marquee     - drag box selection on the shared #points canvas
//   pan         - middle-button pan delegated to the view
//   wheel       - mouse wheel delegated to the view
//   contextmenu - view wants the contextmenu event
//   originDrag  - left-drag on the origin cross moves the show origin
//   viewbar     - the 2D viewbar is shown for this view
//   ownsPointer - the view installs its own pointer handling on its own
//                 canvas; app.js must ignore events while it is active
const viewModes = {
    points: {
        label: '点阵',
        canvas,
        caps: { marquee: true, pan: false, wheel: false, contextmenu: false,
                originDrag: false, viewbar: false, ownsPointer: false },
        draw: (live) => pointsView.draw(ctx, live),
        hit: (x, y) => pointsView.hit(x, y),
    },
    plane2d: {
        label: '二维',
        canvas,
        caps: { marquee: true, pan: true, wheel: true, contextmenu: true,
                originDrag: true, viewbar: true, ownsPointer: false },
        draw: (live) => plane2d.draw(ctx, live),
        hit: (x, y) => plane2d.hit(x, y),
    },
    three3d: {
        label: '三维',
        canvas: threeCanvas,
        caps: { marquee: false, pan: false, wheel: false, contextmenu: false,
                originDrag: false, viewbar: false, ownsPointer: true },
        mount: () => three3d.mount(),
        unmount: () => three3d.unmount(),
        resize: () => three3d.resize(),
        onEnter: () => three3d.onEnter(),
        onLeave: () => three3d.onLeave(),
        draw: (live) => three3d.draw(live),
        hit: (x, y) => three3d.hit(x, y),
    },
};
const registeredViews = () => Object.keys(viewModes);

function fitCanvas() {
    // Sizes the drawing buffer from each CANVAS's own laid-out box.  Using the
    // parent's rect made the canvas claim the whole stage (the filterbar's
    // height too), so the bottom of the drawing - the placement legend - was
    // clipped away by #stage's overflow:hidden.  The 3D view sizes its own
    // canvas the same way, through the registry's optional resize().
    const vm = viewModes[state.view];
    if (vm && vm.resize) vm.resize();
    // Size the point-field buffer ONLY when the active view draws on it.  While
    // the 3D view is active #points is display:none, so measuring it would set a
    // 300x200 backing store whose drawing space no longer matches the full-size
    // hit-testing space - returning to the 2D/point view then clipped the
    // drawing and selected the wrong vehicles until the next resize.
    if (vm && vm.canvas !== canvas) return;
    const w = canvas.clientWidth || 300;
    const h = canvas.clientHeight || 200;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(10, Math.round(w * dpr));
    canvas.height = Math.max(10, Math.round(h * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
window.addEventListener('resize', fitCanvas);

// ---- canvas interaction ------------------------------------------ //
// marquee selection semantics (live preview while dragging):
//   plain drag = replace selection with the boxed points
//   Ctrl/⌘ drag = add boxed points to the selection
//   Shift drag  = subtract boxed points from the selection
let gesture = null;            // {x0,y0,active,live,x1,y1}
let suppressClick = false;
let rafPending = false;

function canvasPos(e) {
    const rect = canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
}

// computePreview - the would-be selection for the current box,
// following the modifier semantics above.
function computePreview(g, x, y, ctrl, shift) {
    const hits = pointsView.vehiclesInRect(
        canvas.clientWidth || 300, canvas.clientHeight || 200,
        pointsView.filteredVehicles(), g.x0, g.y0, x, y);
    const sel = [...state.selectedSysids];
    if (shift) return sel.filter((id) => !hits.includes(id));
    if (ctrl) return [...new Set([...sel, ...hits])];
    return hits;
}

// planePreview - same modifier semantics for the 二维 box select (uses
// the projected world positions via the plane view's boxSelect).
function planePreview(g, x, y, ctrl, shift) {
    const hits = plane2d.boxSelect(g.x0, g.y0, x, y);
    const sel = [...state.selectedSysids];
    if (shift) return sel.filter((id) => !hits.includes(id));
    if (ctrl) return [...new Set([...sel, ...hits])];
    return hits;
}

function hexRgba(hex, a) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return `rgba(53,196,240,${a})`;
    const n = parseInt(m[1], 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

function drawMarquee(g) {
    const left = Math.min(g.x0, g.x1);
    const top = Math.min(g.y0, g.y1);
    const w = Math.abs(g.x1 - g.x0);
    const h = Math.abs(g.y1 - g.y0);
    const accent = theme.getVar('--accent')
        || (window.gcsTokens && window.gcsTokens.COLORS.accent)
        || '#35C4F0';
    const mono = (window.gcsTokens && window.gcsTokens.FONT_MONO)
        || 'monospace';
    const count = g.live ? g.live.length : 0;
    ctx.save();
    ctx.fillStyle = hexRgba(accent, 0.10);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1;
    ctx.fillRect(left, top, w, h);
    ctx.strokeRect(left + 0.5, top + 0.5, w - 1, h - 1);
    if (count) {
        ctx.font = `11px ${mono}`;
        const label = `已选 ${count}`;
        const tw = ctx.measureText(label).width;
        const lx = left + w + 6;
        const ly = top - 6;
        ctx.fillStyle = 'rgba(8,11,15,0.85)';
        ctx.fillRect(lx - 4, ly - 10, tw + 8, 16);
        ctx.fillStyle = accent;
        ctx.fillText(label, lx, ly);
    }
    ctx.restore();
}

function renderFrame() {
    const vm = viewModes[state.view];
    const live = (gesture && gesture.active && gesture.live) ? gesture.live
        : null;
    const n = vm && vm.draw ? vm.draw(live) : 0;
    emptyState.classList.toggle('hidden', n > 0);
    if (gesture && gesture.active) drawMarquee(gesture);
}

function queueFrame() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => { rafPending = false; renderFrame(); });
}

// 比例尺只有一处：画布左下角（plane2d.scaleReadout，随 draw() 每帧重画）。
// viewbar 里曾经还有一份「网格跨度」读数，已按用户要求合并删除。

// ③ 原点拖动：二维视图里的「原点」十字可以拖。拖动期间只移动画面（十字、
// 舞步设计位点与对位图层随指针平移，机队按真实 GPS 不动），**不发 IPC**；
// 松手时把累计位移换算成新的 lat/lng 并**一次**落盘。
// ponytail: 松手时立刻清掉临时偏移，靠现有的 pinFleet/resolvePin 在下一帧
// 快照落地时补偿 pan。二者之间最多有一帧画面回落（本机 IPC 实测 1 帧量级）；
// 若服务端很慢则更明显。升级路径：把临时偏移保留到「质心确实移动」的那一帧
// 再清（与 resolvePin 同一判据），代价是写盘失败时必须额外清一次，否则画面
// 会永久偏移。
let originDrag = null;                    // {start:{x,y}} 世界坐标起点

async function finishOriginDrag() {
    const d = plane2d.endOriginDrag();
    originDrag = null;
    if (!d) return;
    if (Math.hypot(d.east, d.north) < 0.5) return;   // 视为点击，不落盘
    const conv = await ipc.screenToOrigin({ x: d.east, y: d.north })
        .catch(() => null);
    if (!conv || !conv.ok || !conv.origin) {
        toast.show((conv && conv.reason) || '原点换算失败');
        return;
    }
    // 复用「在此设置原点」的同一条路径：pinFleet + 一次写盘 + 反馈
    await origin.applyOrigin(conv.origin);
}

canvas.addEventListener('mousedown', (e) => {
    const caps = activeCaps();
    if (caps.ownsPointer) return;            // the 3D view handles its own
    if (caps.pan) {
        // 二维: middle-button drags to pan; left-button runs the same
        // marquee/select as the point-field view.
        if (e.button === 1) { plane2d.onDown(e); return; }
        if (e.button !== 0) return;
        const p = canvasPos(e);
        if (caps.originDrag
            && plane2d.originHitTest(p.x, p.y, canvas.clientWidth,
                                     canvas.clientHeight)) {
            originDrag = { start: plane2d.screenToWorld(p.x, p.y) };
            plane2d.beginOriginDrag();
            suppressClick = true;
            return;
        }
        gesture = { x0: p.x, y0: p.y, active: false, live: null };
        suppressClick = false;
        return;
    }
    // The marquee channel is DECLARED, not implied: without this gate a view
    // with {marquee:false, pan:false, ownsPointer:false} would still get box
    // selection, which is exactly the "caps is the one place" contract broken.
    if (!caps.marquee) return;
    if (e.button !== 0) return;
    const p = canvasPos(e);
    gesture = { x0: p.x, y0: p.y, active: false, live: null };
    suppressClick = false;
});

window.addEventListener('mousemove', (e) => {
    const caps = activeCaps();
    if (caps.ownsPointer) return;
    if (originDrag) {
        const p = canvasPos(e);
        const w = plane2d.screenToWorld(p.x, p.y);
        plane2d.moveOriginDrag(w.x - originDrag.start.x,
                               w.y - originDrag.start.y);
        return;
    }
    const preview = caps.pan ? planePreview : computePreview;
    if (caps.pan && e.buttons === 4) { plane2d.onMove(e); return; }
    if (!gesture) return;
    const p = canvasPos(e);
    if (!gesture.active
        && (Math.abs(p.x - gesture.x0) > 4 || Math.abs(p.y - gesture.y0) > 4)) {
        gesture.active = true;      // a drag, not a click
        suppressClick = true;
    }
    if (gesture.active) {
        gesture.x1 = p.x; gesture.y1 = p.y;
        gesture.live = preview(gesture, p.x, p.y,
            e.ctrlKey || e.metaKey, e.shiftKey);
        queueFrame();
    }
});

window.addEventListener('mouseup', (e) => {
    const caps = activeCaps();
    if (caps.ownsPointer) return;
    if (originDrag) { void finishOriginDrag(); return; }
    if (caps.pan && e.button === 1) { plane2d.onUp(); return; }
    const g = gesture;
    if (!g) return;
    gesture = null;
    if (!g.active) return;          // a plain click; click handler runs
    suppressClick = true;           // drag release must not re-click
    const p = canvasPos(e);
    const preview = caps.pan ? planePreview : computePreview;
    actions.setMultiSelect(preview(g, p.x, p.y, e.ctrlKey || e.metaKey,
        e.shiftKey));
    renderFrame();
});

canvas.addEventListener('click', (e) => {
    const caps = activeCaps();
    if (caps.ownsPointer) return;
    if (caps.pan && plane2d.consumedClick()) {
        plane2d.clearClick();
        return;
    }
    if (suppressClick) { suppressClick = false; return; }
    const p = canvasPos(e);
    const sysid = viewModes[state.view].hit(p.x, p.y);
    if (sysid === null) { actions.clearSelection(); return; }
    if (e.ctrlKey || e.metaKey) {
        actions.toggleMulti(sysid);
    } else {
        actions.select(sysid);
        vehicle.open(sysid);
    }
});

// ---- plane view wheel (zoom / shift+rotate) ----------------------- //
canvas.addEventListener('mouseleave', () => {
    if (activeCaps().pan) plane2d.onLeave();
});
canvas.addEventListener('wheel', (e) => {
    if (!activeCaps().wheel) return;
    e.preventDefault();
    plane2d.onWheel(e);
}, { passive: false });

// ---- right-click menu: set a vehicle as the show origin ----------- //
canvas.addEventListener('contextmenu', (e) => {
    if (!activeCaps().contextmenu) return;   // the origin menu is 二维 only
    e.preventDefault();
    const p = canvasPos(e);
    const menu = document.createElement('div');
    const b = document.createElement('button');
    b.className = 'item';
    b.textContent = '在此设置原点';
    menu.appendChild(b);
    const pl = popover.openPop({ anchor: canvas, content: menu,
                                 ignoreAnchor: true });
    // place the menu at the cursor instead of under the canvas anchor
    if (pl && pl.el) {
        pl.el.style.top = `${e.clientY + 6}px`;
        pl.el.style.left = `${e.clientX}px`;
        pl.el.style.right = 'auto';
    }
    b.addEventListener('click', () => {
        if (pl) pl.close();                 // close the menu on choice
        setOriginAtScreen(p.x, p.y);
    });
});

// setOriginAtScreen - set the show origin to the world position under a
// canvas point.  The renderer unprojects the point to show-frame metres,
// and the server converts that to a lat/lng via the current origin (the
// geo conversion lives server side; the renderer cannot import fleet/).
// loadShowlibToState - load the most recent show set into state so the
// 2D view draws the dance design positions (show-init.json x/y).
function loadShowlibToState() {
    ipc.showlibList().then((r) => {
        const libs = (r && r.showlibs) || [];
        const last = libs[libs.length - 1];
        if (last) actions.setShowlib(last);
    }).catch(() => {});
}

// togglePlacementLayer - compute a placement plan from the last loaded
// showset + current vehicle site positions, then flip the overlay.  A
// cached plan is only reused while the dance rotation, the show origin and
// the vehicle positions it was computed from are unchanged; a stale plan
// would silently show the wrong match lines - and, worse, the wrong
// deviation colour, since match/overDev membership is decided at compute
// time from the vehicle positions.
let _placementLayer = null;
let _placementKey = null;
let _placementTimer = null;

// computePlacement - ask the server for a plan for the current state.
// Resolves to {plan, key} (key captured with the REQUEST, so a fleet that
// moved during the round trip leaves the cache stale and triggers another
// pass) or null.  Never rejects: a transport error must not become an
// unhandled rejection.
function computePlacement() {
    const key = plane2d.placementKey(state.planeOrigin, state.vehicles);
    return ipc.showlibList()
        .then((libRes) => {
            const showlibs = (libRes && libRes.showlibs) || [];
            const showset = showlibs[showlibs.length - 1];
            if (!showset) { toast.show('请先加载舞步集'); return null; }
            const veh = state.vehicles.filter((v) => typeof v.x === 'number')
                .map((v) => ({ sysid: v.sysid, rx: v.x, ry: v.y }));
            return ipc.placementCompute({ showset, vehicles: veh });
        })
        .then((r) => {
            if (r && r.ok) return { plan: r.plan, key };
            if (r && r.reason) toast.show(r.reason);
            return null;
        })
        .catch(() => null);
}

function togglePlacementLayer() {
    const cur = state.showPlacementLayer;
    if (cur && cur.on) {
        plane2d.togglePlacementLayer(null);
        _placementKey = null;
        return;
    }
    const key = plane2d.placementKey(state.planeOrigin, state.vehicles);
    if (_placementLayer && _placementLayer.plan && _placementKey === key) {
        plane2d.togglePlacementLayer(_placementLayer);
        return;
    }
    computePlacement().then((out) => {
        if (!out) return;
        _placementLayer = { on: true, plan: out.plan };
        _placementKey = out.key;
        plane2d.togglePlacementLayer(_placementLayer);
    });
}

// schedulePlacementRefresh - while the layer is OPEN it must never keep a
// stale classification on screen: a frozen plan colours the line green from
// match/overDev membership decided at compute time while the vehicle
// endpoint is live, so a fleet that drifted past the threshold still shows
// green.  Recompute whenever the key changes.  Debounced because the key
// carries raw vehicle x/y (jitter at the snapshot rate) and every recompute
// is a server round trip.  Chosen over hiding the overlay until it is fresh:
// hiding would blank the layer on every jitter, making it useless exactly
// while the operator is positioning the fleet.
const PLACEMENT_REFRESH_MS = 200;
function schedulePlacementRefresh() {
    const cur = state.showPlacementLayer;
    if (!cur || !cur.on) return;
    if (_placementKey
        === plane2d.placementKey(state.planeOrigin, state.vehicles)) return;
    if (_placementTimer) clearTimeout(_placementTimer);
    _placementTimer = setTimeout(() => {
        _placementTimer = null;
        const live = state.showPlacementLayer;
        if (!live || !live.on) return;
        computePlacement().then((out) => {
            // failed/refused refresh: hide the stale plan rather than leave
            // its previous deviation colours on screen
            if (!out) { plane2d.togglePlacementLayer(null); return; }
            _placementLayer = { on: true, plan: out.plan };
            _placementKey = out.key;
            actions.setShowPlacementLayer(_placementLayer);
        });
    }, PLACEMENT_REFRESH_MS);
}

// autoAlignPlacement - smart placement: fit the show template onto the
// current vehicle positions (optimal origin + dance rotation), then apply
// it to the GCS and show the placement layer.
async function autoAlignPlacement() {
    const veh = state.vehicles.filter((v) => typeof v.lat === 'number'
        && typeof v.lng === 'number')
        .map((v) => ({ lat: v.lat, lng: v.lng }));
    if (!veh.length) { toast.show('自动对齐需要机位 GPS'); return; }
    const libRes = await ipc.showlibList();
    const showlibs = (libRes && libRes.showlibs) || [];
    const showset = showlibs[showlibs.length - 1];
    if (!showset) { toast.show('请先加载舞步集'); return; }
    const r = await ipc.autoAlign({ positions: veh, showset });
    if (!r || !r.ok) { toast.show((r && r.reason) || '自动对齐失败'); return; }
    // Sanity bound: align() is single-step and mis-fits past small rotations
    // (a 30-point template already fails at 20°); totalDev separates a good
    // fit (≈0) from a bad one (≥18 m measured).  Applying a bad fit would
    // overwrite a good origin and push a wrong SHOW_ORIENTATION, so refuse
    // and say what to do instead of leaving a toast number as the only signal.
    if (!plane2d.fitWithinSingleStep(r.totalDev)) {
        toast.show('自动对齐结果超出单步算法的可信范围（偏离 ' +
            `${Number(r.totalDev).toFixed(1)} m），未应用；` +
            '请手动设置舞步原点，或用表盘微调');
        return;
    }
    // apply the computed origin + dance rotation to the GCS
    const setRes = await ipc.planeOriginSet({
        lat: r.origin.lat, lng: r.origin.lng,
        orientation: Math.round(r.rotationDeg) }).catch(() => null);
    // A failed save must be visible.  Applying the local θ and toasting
    // 自动对齐完成 while the write did not land would claim a rotation the
    // server has not persisted (the dial would show a value that is not on
    // disk), so report the failure and apply nothing.
    if (!setRes || !setRes.ok) {
        toast.show('原点保存失败，自动对齐未应用；请重试或手动设置原点');
        return;
    }
    // 立刻把服务端返回的 origin 落到本地 state（同快照处理）。否则下一次
    // 表盘写入会带旧 lat/lng 回写，把刚自动对齐的原点又转回去——快照 5 Hz，
    // 可能还没到。
    if (setRes.planeOrigin) state.planeOrigin = setRes.planeOrigin;
    plane2d.setFieldOrientation(r.rotationDeg);
    // 不等下一次快照：自动对齐刚改了舞步角，输入框要立刻显示它。
    refreshDials();
    toast.show(`自动对齐完成：偏离 ${r.totalDev.toFixed(2)} m，` +
        `${r.matched.length} 架匹配`);
    plane2d.togglePlacementLayer(null);   // clear any old layer
    _placementLayer = null; _placementKey = null;
    togglePlacementLayer();
}

function setOriginAtScreen(px, py) {
    const world = plane2d.screenToWorld(px, py);
    // convert the screen point to a lat/lng (server, via current origin),
    // then save through the shared applyOrigin path so anchoring + feedback
    // are the same as the detail page.
    origin.screenToOrigin(world.x, world.y).then((r) => {
        if (r && r.ok) origin.applyOrigin(r.origin);
        else if (r && r.reason) toast.show(r.reason);
        else toast.show('原点设置失败');
    }).catch(() => toast.show('原点设置失败'));
}

// Feather-style inline icons for the plane view bar (stroke inherits the
// button colour via currentColor).
const VICON = (d, w = 16, h = 16) =>
    `<svg width="${w}" height="${h}" viewBox="0 0 24 24" fill="none" `
    + `stroke="currentColor" stroke-width="2" stroke-linecap="round" `
    + `stroke-linejoin="round">${d}</svg>`;
const VIS = {
    zoomOut: VICON('<line x1="5" y1="12" x2="19" y2="12"/>'),
    zoomIn: VICON('<circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="16"/>'
        + '<line x1="8" y1="12" x2="16" y2="12"/>'),
    fit: VICON('<path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/>'
        + '<path d="M16 21h3a2 2 0 0 0 2-2v-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/>'),
    reset: VICON('<polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/>'),
    align: VICON('<polygon points="3 11 22 2 13 21 11 13 3 11"/>'),
    map: VICON('<polygon points="1 6 1 22 8 18 16 22 23 18 23 2 16 6 8 2"/><polyline points="8 2 8 18"/><polyline points="16 6 16 22"/>'),
};

function buildViewBar() {
    const bar = document.createElement('div');
    bar.className = 'viewbar';
    bar.innerHTML =
        `<button data-zb="-1" title="缩小">${VIS.zoomOut}</button>
         <button data-zb="1" title="放大">${VIS.zoomIn}</button>
         <span class="vsep"></span>
         <button data-act="fit" title="框住全部机位与舞步位点">${VIS.fit}</button>
         <button data-act="reset" title="回到原点并复位">${VIS.reset}</button>
         <button data-act="align" title="自动对齐（贴合机位）">${VIS.align}</button>
         <button data-act="placement" title="显示/隐藏 舞步对位图层">${VIS.map}</button>
         <span class="vsep"></span>
         <span class="fieldctl" title="拖动调节视口旋转(北向)">
           <span class="field-dial" data-viewdial><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="12" cy="12" r="9"/><line x1="12" y1="12" x2="12" y2="4"/></svg></span>
           <input class="field-deg" data-viewdeg value="0" type="text" inputmode="numeric" autocomplete="off" title="视口旋转角(°)" /><span class="deg-unit">°</span>
         </span>
         <span class="fieldctl" title="拖动调节舞步绕原点旋转">
           <span class="field-dial" data-dial><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="12" cy="12" r="9"/><line x1="12" y1="12" x2="12" y2="4"/></svg></span>
           <input class="field-deg" data-fielddeg value="0" type="text" inputmode="numeric" autocomplete="off" title="舞步绕原点旋转角(°)" /><span class="deg-unit">°</span>
         </span>
         <span class="vsep"></span>`;
    bar.addEventListener('click', (e) => {
        // clicks on the SVG icon bubble to the button; resolve the
        // nearest control so icon-area clicks work too.
        const btn = e.target.closest('button[data-zb], button[data-act]');
        if (!btn) return;
        const zb = btn.dataset.zb;
        if (zb) { plane2d.zoomBy(zb === '1' ? 1.25 : 0.8); return; }
        const act = btn.dataset.act;
        if (act === 'fit') plane2d.fitView();
        else if (act === 'reset') plane2d.resetView();
        else if (act === 'align') autoAlignPlacement();
        else if (act === 'placement') togglePlacementLayer();
    });

    // ---- rotation dials: 视口旋转(view.phi) + 舞步绕原点旋转(fieldOrientation) -------- //
    const fielddegInput = bar.querySelector('[data-fielddeg]');
    const viewdegInput = bar.querySelector('[data-viewdeg]');
    const fieldDial = bar.querySelector('[data-dial]');
    const viewDial = bar.querySelector('[data-viewdial]');
    const bindAngleInput = (input, set, flush) => {
        if (!input) return;
        const commit = () => {
            const deg = Number(input.value);
            if (Number.isFinite(deg)) {
                // clamp to a sane range so odd input cannot spin the view
                // off into a confusing rotation or throw off the projection.
                const d = ((deg % 360) + 360) % 360;
                set(d);
                input.value = `${Math.round(d)}`;
            } else {
                input.value = '0';
                set(0);
            }
            // the dance dial must land on the server as soon as the edit
            // commits (change / Enter / blur), not only after the drag
            // debounce; the view dial passes no flush.
            if (flush) flush();
            input.blur();
        };
        input.addEventListener('change', commit);
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') { e.preventDefault(); commit(); }
        });
        input.addEventListener('blur', commit);
        // 聚焦时全选 (defer so the click's caret placement doesn't fight it).
        input.addEventListener('focus', () => setTimeout(() => input.select(), 0));
    };
    // 舞步旋转（= 固件 ORIENTATION，影响实际表演）：本地即时预览，
    // 服务端防抖落盘——拖动 mousemove 是高频的，不能每次 settings.save。
    const FIELD_WRITE_MS = 300;
    let fieldWriteTimer = null;
    // 落盘是 fire-and-forget（防抖 tick 与 commit 都不等结果）：失败要在同一处
    // 提示，并且不能把 rejection 丢给 renderer 变成 unhandled rejection。
    const writeFieldRotation = () => {
        origin.applyOrientation(plane2d.getFieldOrientation())
            .catch(() => origin.warnOrientationWriteFailed());
    };
    const setFieldRotation = (deg) => {
        plane2d.setFieldOrientation(deg);          // 本地即时预览
        if (fieldWriteTimer) clearTimeout(fieldWriteTimer);
        fieldWriteTimer = setTimeout(() => {
            fieldWriteTimer = null;
            writeFieldRotation();
        }, FIELD_WRITE_MS);
    };
    const flushFieldRotation = () => {
        if (fieldWriteTimer) clearTimeout(fieldWriteTimer);
        fieldWriteTimer = null;
        writeFieldRotation();
    };
    refreshDials = () => {
        if (viewdegInput) viewdegInput.value = `${Math.round(plane2d.viewRot())}`;
        if (fielddegInput) fielddegInput.value = `${Math.round(plane2d.getFieldOrientation())}`;
    };
    bindAngleInput(viewdegInput, plane2d.setViewRotation);
    bindAngleInput(fielddegInput, setFieldRotation, flushFieldRotation);
    refreshDials();
    // shared pointer-drag helper: x-delta maps to degrees (10 px = 1 deg).
    const makeDrag = (get, set, input) => {
        let drag = null;
        const onMove = (e) => {
            if (!drag) return;
            set(drag.deg0 + (e.clientX - drag.x0) / 10);
            if (input) input.value = `${Math.round(get())}`;
        };
        const attach = (el) => {
            if (!el) return;
            el.addEventListener('mousedown', (e) => {
                drag = { x0: e.clientX, deg0: get() };
                e.preventDefault();
            });
            document.addEventListener('mousemove', onMove);
            document.addEventListener('mouseup', () => { drag = null; });
        };
        return attach;
    };
    (makeDrag(() => plane2d.viewRot(), plane2d.setViewRotation, viewdegInput))(viewDial);
    // 舞步表盘：本地即时预览 + 防抖落盘（视口表盘只改 view.phi，绝不回写服务端）
    (makeDrag(() => plane2d.getFieldOrientation(), setFieldRotation,
        fielddegInput))(fieldDial);

    const stage = document.getElementById('stage');
    stage.appendChild(bar);
    // sit below the toolbar row, above the canvas.  Use the same -sp-3
    // (12px) gap as the right edge so the bar does not drift: the filter
    // bar's own bottom padding sets the offset, plus one sp-3.
    const place = () => {
        const fb = document.getElementById('filterbar');
        bar.style.top = `${(fb ? fb.offsetHeight : 52) + 12}px`;
    };
    place();
    window.addEventListener('resize', place);
    // the plane controls only apply to the 二维 view: hidden elsewhere.
    const sync = () => {
        bar.style.display = activeCaps().viewbar ? 'flex' : 'none';
    };
    sync();
    return { bar, sync };
}

// ---- global shortcuts -------------------------------------------- //
document.addEventListener('keydown', (e) => {
    // ignore keystrokes typed into form fields (angle boxes, search box,
    // etc.) — they must not trigger the view/group shortcuts below.
    const t = e.target;
    if (t && /^(input|textarea|select)$/i.test(t.tagName)) return;
    if (e.key === '/') { e.preventDefault(); filterbar.focusQuery(); return; }
    if (e.key === 'Escape') {
        if (modal.isOpen()) modal.closeTop();
        else actions.clearSelection();
        return;
    }
    // 视口旋转用旋钮拖动细调(不再用 Q/E 15° 步进)。
    if (!e.ctrlKey && /^[0-9]$/.test(e.key)) {
        filterbar.selectGroup(Number(e.key));
        return;
    }
    if (e.ctrlKey && /^[1-9]$/.test(e.key)) {
        e.preventDefault();
        const n = Number(e.key);
        const sysids = [...state.selectedSysids];
        ipc.groupsUpdate(n, { sysids }).then((r) => {
            toast.show(r && r.ok
                ? `已存入组 ${n}：${sysids.length} 架`
                : `组 ${n} 保存失败：配置目录不可写`);
        });
        return;
    }
});

// ---- stream in ---------------------------------------------------- //
let _thetaSeeded = false;               // 只从服务端快照播种一次 θ
let refreshDials = () => {};            // buildViewBar() 装配后覆盖
ipc.onSnapshot((snap) => {
    actions.setVehicles(snap.vehicles);
    actions.setShowDatum(snap.originAmsl
        ? { amsl: snap.originAmsl,
            consistent: snap.originAmslConsistent !== false }
        : null);
    // 快照带来服务端权威 origin：据此初始化舞步旋转角，避免表盘显示 0
    // 而服务端是 30 的不一致。
    if (snap.planeOrigin) {
        state.planeOrigin = snap.planeOrigin;
        if (!_thetaSeeded) {
            _thetaSeeded = true;
            plane2d.setFieldOrientation(snap.planeOrigin.orientation || 0);
        }
    }
    // 两个角度输入框必须跟随真实状态：自动对齐等路径直接改 plane2d 的 θ，
    // 不经过表盘的 change 事件，输入框会停在旧值上（用户报「自动对齐改了
    // 角度但输入框没更新」）。快照是这类改动落地的时刻，这里统一刷新一次；
    // 首次播种也走这一条，所以上面不再单独调 refreshDials()。
    refreshDials();
    // 图层开着时，机位/θ/原点任一变化都必须让冻结的 plan 失效（见
    // schedulePlacementRefresh）。
    schedulePlacementRefresh();
});

// ---- assembly ------------------------------------------------------ //
// Load the persisted config BEFORE the app initialises so the theme and
// view mode are applied once, on first paint, instead of dropping to the
// default theme and then switching (which flashes).
await config.loadConfig();
{
    const c = config.getConfig();
    theme.applyTheme(theme.resolveThemeName(c));
    // A persisted 三维 selection must not strand the operator on a view this
    // machine cannot render (no GPU: WebGL needs --enable-unsafe-swiftshader).
    // mount() is what actually probes for WebGL2 - the initial status is
    // deliberately optimistic - so probe before trusting the saved view.
    if (c.view === 'three3d' && three3d.mount() !== 'ok') {
        actions.setView('plane2d');
    } else if (c.view && viewModes[c.view]) {
        actions.setView(c.view);
    }
}
loadShowlibToState();          // draw dance design positions on the 2D view
void registeredViews;                              // registry count hook
filterbar.init();
events.init();
themeMenu.init();
topbar.init();
subscribe(renderFrame);          // canvas follows store + marquee
plane2d.setRedraw(renderFrame);
let viewBar = null;
// syncViewChrome - exactly one canvas visible at a time, plus the 2D viewbar
// only where it applies.  Called from the view-change handler and once at boot.
//
// Keyed off the active view's canvas ELEMENT, never off the registry entry
// name: `points` and `plane2d` share #points, so a name-based toggle let the
// later entry re-hide the canvas the active view was drawing into
// (`utilities.css` `.hidden` is `display:none !important`, so the point field
// went blank and the marquee box degenerated to nothing).
function syncViewChrome() {
    const activeCanvas = (viewModes[state.view] || {}).canvas;
    for (const vm of Object.values(viewModes)) {
        if (!vm.canvas) continue;
        vm.canvas.classList.toggle('hidden', vm.canvas !== activeCanvas);
    }
    if (viewBar) viewBar.sync();
}
// view switching: mount/unmount the 3D view and run each view's onEnter.
//
// ORDER MATTERS: syncViewChrome() must un-hide the target canvas BEFORE
// onEnter() runs.  three3d.resize() skips a hidden canvas on purpose (three's
// setSize writes inline width/height that would then override the stylesheet
// and lock a 0x0 box), so entering while still hidden would leave the 3D canvas
// at zero size until the next window resize.
let lastView = state.view;
subscribe(() => {
    if (state.view !== lastView) {
        const prev = viewModes[lastView];
        if (prev && prev.onLeave) prev.onLeave();
        const next = viewModes[state.view];
        if (next && next.mount) next.mount();
        lastView = state.view;
        syncViewChrome();                       // un-hide first
        if (next && next.onEnter) next.onEnter();   // then measure + fit
        fitCanvas();                            // and size the now-visible canvas
        return;
    }
    syncViewChrome();
});
filterbar.addViewSwitcher(Object.entries(viewModes)
    .map(([name, v]) => ({ name, label: v.label })));
// the 二维 view is the default; fit the fleet once on startup.
plane2d.onEnter();
viewBar = buildViewBar();
// A restored 三维 view was seeded into lastView above, so the change handler
// will NOT fire for it: mount, un-hide and enter it explicitly, in that order
// (same hidden-canvas rule as above).
const bootView = viewModes[state.view];
if (bootView && bootView.mount) bootView.mount();
syncViewChrome();
if (bootView && bootView.onEnter) bootView.onEnter();
fitCanvas();
