#!/usr/bin/env electron
// ui_drive - hidden-window UI regression driver for the ShowGCS
// renderer (visual v2: point-field + modal windows).  Boots the real
// app with a synthetic 3-vehicle fleet and asserts UI behaviour end to
// end: readouts, canvas click -> vehicle modal (详情|调试 tabs),
// multi-select + groups, settings modal, preset/advanced filter,
// readiness modal with row drill-down, disabled states, event stream.
// Every UI change must keep this file green.
//
// Usage:  /usr/bin/electron tools/ui_drive.js --no-sandbox
// Settings are isolated through SHOW_GCS_CONFIG (never the real file).
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const userData = path.join(os.tmpdir(), `show-gcs-ui-drive-${process.pid}`);
app.setPath('userData', userData);
process.env.SHOW_GCS_CONFIG = path.join(userData, 'config.json');

const { ShowGcsApp, registerIpc } = require('../main.js');
const { actions: coreActions } = require('../fleet/gcs_core.js');
const settings = require('../settings.js');
// buildShow - the real SHOW-file generator (same one the CLI uses), so the
// 对位 assertion below feeds the placement engine a genuine show set instead
// of a hand-written stand-in.
const { buildShow } = require('./make_showset.js');

// ------------------------------------------------------------------ //
const results = [];
function check(name, pass, detail) {
    results.push({ name, pass });
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function js(win, code) {
    return win.webContents.executeJavaScript(code, true);
}
async function waitFor(win, code, timeoutMs = 5000, label = '') {
    const t0 = Date.now();
    for (;;) {
        const v = await js(win, code);
        if (v) return v;
        if (Date.now() - t0 > timeoutMs) {
            throw new Error(`timeout waiting for ${label || code}`);
        }
        await sleep(60);
    }
}
// clickGrid - click the idx-th visible vehicle.  Mirrors the view's
// top-left tiling layout (CELL_BASE 42, PAD 12).
async function clickGrid(win, n, idx, ctrl = false) {
    await js(win, `(() => {
        const cv = document.getElementById('points');
        const w = cv.clientWidth || 300, h = cv.clientHeight || 200;
        const PAD = 12, CELL = 42;
        const iw = Math.max(10, w - PAD * 2), ih = Math.max(10, h - PAD * 2);
        const cols = Math.max(1, Math.floor(iw / CELL));
        const rows = Math.max(1, Math.ceil(${n} / cols));
        let cell = Math.min(CELL, Math.floor(iw / cols));
        if (rows * cell > ih) cell = Math.max(6, Math.min(cell, Math.floor(ih / rows)));
        const r = cv.getBoundingClientRect();
        const x = PAD + (${idx} % cols) * cell + cell / 2;
        const y = PAD + Math.floor(${idx} / cols) * cell + cell / 2;
        const base = { bubbles: true, button: 0, ctrlKey: ${ctrl},
            metaKey: ${ctrl}, clientX: r.left + x, clientY: r.top + y };
        cv.dispatchEvent(new MouseEvent('mousedown', base));
        cv.dispatchEvent(new MouseEvent('mouseup', base));
        cv.dispatchEvent(new MouseEvent('click', base));
        return true;
    })()`);
}
// marquee - drag a selection box from vehicle fromIdx to toIdx.
async function marquee(win, fromIdx, toIdx, ctrl = false, shift = false) {
    await js(win, `(() => {
        const cv = document.getElementById('points');
        const r = cv.getBoundingClientRect();
        const w = cv.clientWidth, h = cv.clientHeight;
        const PAD = 12, CELL = 42, n = 3;
        const iw = Math.max(10, w - PAD * 2), ih = Math.max(10, h - PAD * 2);
        const cols = Math.max(1, Math.floor(iw / CELL));
        const rows = Math.max(1, Math.ceil(n / cols));
        let cell = Math.min(CELL, Math.floor(iw / cols));
        if (rows * cell > ih) cell = Math.max(3, Math.min(cell,
            Math.floor(ih / rows)));
        const pt = (i) => ({ x: PAD + (i % cols) * cell + cell / 2,
            y: PAD + Math.floor(i / cols) * cell + cell / 2 });
        const A = pt(${fromIdx});
        let B = pt(${toIdx});
        if (${fromIdx} === ${toIdx}) B = { x: A.x + 6, y: A.y };  // tiny drag
        const base = { bubbles: true, button: 0, ctrlKey: ${ctrl},
            metaKey: ${ctrl}, shiftKey: ${shift} };
        cv.dispatchEvent(new MouseEvent('mousedown',
            { ...base, clientX: r.left + A.x, clientY: r.top + A.y }));
        window.dispatchEvent(new MouseEvent('mousemove',
            { ...base, clientX: r.left + B.x, clientY: r.top + B.y }));
        window.dispatchEvent(new MouseEvent('mouseup',
            { ...base, clientX: r.left + B.x, clientY: r.top + B.y }));
        return true;
    })()`);
}

function keydown(win, key, ctrl = false) {
    return js(win, `(() => { document.dispatchEvent(new KeyboardEvent(
        'keydown', { key: ${JSON.stringify(key)}, ctrlKey: ${ctrl}, bubbles: true }));
        return true; })()`);
}
const textOf = (sel) => `(() => { const el = document.querySelector(${JSON.stringify(sel)});
    return el ? el.textContent : null; })()`;
const valueOf = (sel) => `(() => { const el = document.querySelector(${JSON.stringify(sel)});
    return el ? el.value : null; })()`;
const exists = (sel) => `!!document.querySelector(${JSON.stringify(sel)})`;
const modalOpen = `!!document.querySelector('#modal-root .modal-overlay')`;

function seedFleet(inst) {
    const now = Date.now();
    const M = inst.manager;
    M.addVehicle(1, 'Unit-1');
    M.onHeartbeat(1, true, 31, now);
    M.onStatus(1, { packetType: 7, flags: 7, loaded: true, startSet: true,
        authorized: true, stageNum: 4, stageName: 'performing',
        startTowSec: 1000, durationMs: 60000 }, now);
    M.onTelemetry(1, { battVolt: 4.0, battPct: 80, rssi: 90, gpsFix: 3,
        health: { ekf: true, gps: true, mag: true } }, now);
    M.vehicle(1).autopilot = { flightSw: (4 << 24) | (6 << 16) | 0 };

    M.addVehicle(2, 'Unit-2');
    M.onHeartbeat(2, false, 0, now - 4000);
    M.onStatus(2, { packetType: 7, flags: 0, loaded: false, startSet: false,
        authorized: false, stageNum: 2, stageName: 'waiting',
        startTowSec: 0, durationMs: 60000 }, now - 4000);
    M.onTelemetry(2, { battVolt: 3.55, battPct: 12, gpsFix: 0,
        health: { ekf: true, gps: false, mag: true } }, now - 4000);
    M.vehicle(2).autopilot = { flightSw: (4 << 24) | (6 << 16) | 0 };

    M.addVehicle(3, 'Unit-3');
    M.onHeartbeat(3, false, 31, now);
    M.onStatus(3, { packetType: 7, flags: 1, loaded: true, startSet: false,
        authorized: false, stageNum: 9, stageName: 'error',
        startTowSec: 0, durationMs: 0 }, now);
    M.onTelemetry(3, { battVolt: 3.9, rssi: 85, gpsFix: 3,
        health: { ekf: true, gps: true, mag: true } }, now);
    M.vehicle(3).autopilot = { flightSw: (4 << 24) | (4 << 16) | 0 };
}

function main() {
    app.whenReady().then(async () => {
        let exitCode = 0;
        const watchdog = setTimeout(() => {
            console.error('ui_drive watchdog: overall timeout');
            app.exit(1);
        }, 80000);

        const inst = new ShowGcsApp({ ports: [], tcpAddrs: [] });
        registerIpc(inst);
        inst.start();
        const win = new BrowserWindow({
            show: false, width: 1280, height: 800,
            webPreferences: {
                preload: path.join(__dirname, '..', 'preload.js'),
                contextIsolation: true, nodeIntegration: false, offscreen: true,
            },
        });
        await win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

        try {
            await waitFor(win, '!!document.getElementById("r-online")', 6000,
                'renderer boot');
            check('renderer boots with shell DOM hooks', await js(win, `(() => {
                const ids = ['r-online','r-alert','r-linkage','links',
                    'selcount','b-ready','b-auth','b-start','b-estop','b-settings',
                    'fpreset','query','points','emptystate','events','log-col',
                    'modal-root','toast'];
                return ids.every((id) => document.getElementById(id)
                    || id === 'toast');
            })()`), 'shell ids present');
            check('no timeline / placeholder view buttons remain',
                await js(win, `!document.querySelector('[data-vm]')
                    && !document.querySelector('#viewmode')`));
            check('dark console theme active by default',
                await js(win, `document.documentElement.dataset.theme
                    === 'night-cyan'`));
            check('action buttons disabled while offline',
                await js(win, `(() => ['b-ready','b-auth','b-start','b-estop']
                    .every((id) => document.getElementById(id).disabled))()`));

            // ---- 二维 (plane) viewMode switching ----
            // The shell ids above are static HTML and pass immediately; the
            // switcher is built by app.js only after its top-level awaits
            // (config load, dynamic vendor import).  Wait for the app to have
            // really booted before clicking it - clicking a null selector
            // throws "Script failed to execute", which aborts the round.
            await waitFor(win, `!!document.querySelector(
                '#filterbar [data-view="plane2d"]')`, 6000,
                'view switcher built by app.js');
            await js(win, `document.querySelector(
                '#filterbar [data-view="plane2d"]').click()`);
            await waitFor(win, `(() => { const b = document.querySelector(
                '#filterbar [data-view="plane2d"]');
                return b && b.classList.contains('active'); })()`, 3000,
                'plane view active');
            check('二维 view switcher appears and activates', true);
            check('plane viewbar controls exist',
                await js(win, `document.querySelectorAll('#stage .viewbar button')
                    .length >= 4`));

            // 舞步对位图层按钮：此前零点击覆盖。断言必须看**点击的可观测
            // 效果**，不能只看按钮还在不在——按钮是 app.js 建的静态 DOM、
            // 永不被移除，那样恒真=空转；而且 DOM 监听器抛错只进
            // window.onerror，click() 本身不会失败。
            // 这里用「图层开着 → 点击后必须被关掉」验证按钮的处理链：
            // viewbar click → closest('[data-act]') → togglePlacementLayer()
            // → plane2d.togglePlacementLayer(null) → state.showPlacementLayer
            // = null。点击处理器没跑，state 就还开着，断言即失败。
            // 顺带让 Task 6 的图例/空态绘制（空 plan）真跑一遍，画崩了这里会炸。
            await js(win, `(async () => {
                const { actions } = await import('./core/state.js');
                actions.setShowPlacementLayer({ on: true, plan: {
                    orientation: 0, match: [], overDev: [], missingFiles: [],
                    conflicts: [], devThreshold: 1 } });
                return true; })()`);
            const layerBefore = await js(win, `(async () => {
                const { state } = await import('./core/state.js');
                return !!(state.showPlacementLayer
                    && state.showPlacementLayer.on); })()`);
            await js(win, `document.querySelector(
                '#stage .viewbar button[data-act="placement"]').click()`);
            // 有界轮询；超时 = 下面断言失败（不静默通过）。
            const tLayer = Date.now();
            while (Date.now() - tLayer < 3000) {
                const on = await js(win, `(async () => {
                    const { state } = await import('./core/state.js');
                    return !!state.showPlacementLayer; })()`);
                if (!on) break;
                await sleep(50);
            }
            const layerAfter = await js(win, `(async () => {
                const { state } = await import('./core/state.js');
                return state.showPlacementLayer; })()`);
            check('placement layer click toggles the layer off (state effect)',
                layerBefore === true && layerAfter === null,
                `beforeOn=${layerBefore} after=` + JSON.stringify(layerAfter));

            // F1：Electron 桥必须同时暴露 9 个 showlib/placement 通道**并且**
            // 在 main.js 里注册了 handler。只断言 window.gcs 上有方法不够：
            // 转发器在、ipcMain.handle 缺失时调用只会 reject。之前 9 个全缺，
            // 于是「开启」分支的 ipc.showlibList() 被 .catch 吞掉 —— 点按钮
            // 毫无反应。现在开启分支必须真的到达服务端并给出反馈。
            // 诚实边界：9 个通道只逐个断言**存在**；真正调用验证 handler
            // 已注册的只有 showlibList（其余 8 个是存在性检查）。
            const bridge = await js(win, `(async () => {
                const names = ['screenToOrigin', 'showlibList',
                    'showlibLoadSet', 'showlibLoadZip', 'showlibRemove',
                    'placementCompute', 'autoAlign', 'placementLayerSet',
                    'showlibUpload'];
                const missing = names.filter(
                    (n) => typeof window.gcs[n] !== 'function');
                let rejected = null;
                try { await window.gcs.showlibList(); }
                catch (e) { rejected = String(e && e.message); }
                return { missing, rejected };
            })()`);
            check('Electron bridge exposes the showlib/placement channels and serves showlibList',
                bridge.missing.length === 0 && bridge.rejected === null,
                `missing=${JSON.stringify(bridge.missing)} rejected=${bridge.rejected}`);
            await js(win, `document.querySelector(
                '#stage .viewbar button[data-act="placement"]').click()`);
            await waitFor(win,
                `${textOf('#toast')}.includes('请先加载舞步集')`, 4000,
                'placement ON branch feedback');
            check('placement button ON branch reaches the server and reports', true);

            // 表盘回写：先给服务端一个舞步原点，否则 applyOrientation
            // 会被拒绝（toast「请先设置舞步原点」）。
            inst.planeOrigin = { lat: -35.353261, lng: 149.175230,
                                 orientation: 0 };
            inst._pushSnapshot();
            // 等快照抵达渲染层并写入 state.planeOrigin。这里轮询渲染层的
            // 真实 state（同一模块实例）而不是定长 sleep：没落地就一直等
            // 到超时，随后的回写断言会明确失败，而不是被时序掩盖。
            for (let i = 0; i < 60; i++) {
                if (await js(win, `(async () => {
                    const { state } = await import('./core/state.js');
                    return !!(state.planeOrigin
                        && state.planeOrigin.lat === -35.353261); })()`)) break;
                await sleep(50);
            }

            // 舞步旋转表盘 -> 必须回写服务端（预览 = 表演）
            await js(win, `(() => {
                const el = document.querySelector(
                    '#stage .viewbar [data-fielddeg]');
                el.value = '90';
                el.dispatchEvent(new Event('change'));
                return true; })()`);
            // 轮询服务端直到回写落地（change 提交会立即 flush，无需等
            // 300 ms 防抖；仍按最坏情况给 3 s）。超时 = 下面的断言失败。
            const tOri = Date.now();
            while (Date.now() - tOri < 3000) {
                if (inst.planeOrigin
                    && inst.planeOrigin.orientation === 90) break;
                await sleep(50);
            }
            check('dance dial writes the orientation back to the server',
                !!(inst.planeOrigin && inst.planeOrigin.orientation === 90),
                'orientation=' + (inst.planeOrigin
                    && inst.planeOrigin.orientation));

            // 视口旋转表盘只影响画面，绝不回写
            await js(win, `(() => {
                const el = document.querySelector(
                    '#stage .viewbar [data-viewdeg]');
                el.value = '45';
                el.dispatchEvent(new Event('change'));
                return true; })()`);
            // 定长等待在这里是对的语义：先给「任何可能发生的回写」足够
            // 时间落地，再断言服务端没被动过。
            await sleep(800);
            // 非空转证据：表盘 change 处理器确实改了渲染层的视口角。少了
            // 这一半，「服务端没变」可能只是事件根本没生效。
            const viewRot = await js(win, `(async () => {
                const m = await import('./views/plane2d.js');
                return m.viewRot(); })()`);
            check('view dial is display-only (orientation unchanged)',
                viewRot === 45
                    && !!(inst.planeOrigin
                        && inst.planeOrigin.orientation === 90),
                `viewrot=${viewRot} orientation=` + (inst.planeOrigin
                    && inst.planeOrigin.orientation));

            // ⑤ 角度输入框必须跟随真实状态：自动对齐（app.js 的
            // autoAlignPlacement）直接调 plane2d.setFieldOrientation 落 θ，
            // 不经过表盘的 change 事件，输入框会停在旧值上——用户报的正是
            // 「自动对齐改了角度但输入框没更新」。这里用同一机制驱动（直接
            // 改模块角度），并轮询渲染层真实状态位，而不是定长 sleep。
            await js(win, `(async () => {
                const m = await import('./views/plane2d.js');
                m.setFieldOrientation(33);
                m.setViewRotation(17);
                return true; })()`);
            const tDial = Date.now();
            let fieldBox = null; let viewBox = null; let localTheta = null;
            while (Date.now() - tDial < 3000) {
                fieldBox = await js(win,
                    valueOf('#stage .viewbar [data-fielddeg]'));
                viewBox = await js(win,
                    valueOf('#stage .viewbar [data-viewdeg]'));
                localTheta = await js(win, `(async () => {
                    const m = await import('./views/plane2d.js');
                    return m.getFieldOrientation(); })()`);
                if (fieldBox === '33' && viewBox === '17') break;
                await sleep(50);
            }
            check('a dance theta set outside the dial reaches its input box',
                localTheta === 33 && fieldBox === '33',
                `localTheta=${localTheta} box=${fieldBox}`);
            check('a view rotation set outside the dial reaches its input box',
                viewBox === '17', 'box=' + viewBox);

            // ② 比例尺只剩画布左下角一处（plane2d.scaleReadout）：viewbar 里
            // 曾经还有第二份「网格跨度」读数，已按用户要求合并删除，这里挡住
            // 它悄悄回来。
            check('the viewbar no longer carries a second scale readout',
                !(await js(win, exists('#stage .viewbar [data-scale]'))));

            // ③ 原点可拖动：在十字上按下-拖动-松手 → 服务端 origin 必须按拖动量
            // 改变，且方向正确（φ=0 时向右=正东）。拖动期间的画面平移与实时
            // 偏差由 node 侧绘制用例覆盖；这里覆盖「手势接线 + 一次落盘」。
            const oBefore = { lat: inst.planeOrigin.lat,
                              lng: inst.planeOrigin.lng };
            const dragInfo = await js(win, `(async () => {
                const p2d = await import('./views/plane2d.js');
                const cv = document.getElementById('points');
                const w = cv.clientWidth, h = cv.clientHeight;
                const o = p2d.originScreenPos(w, h);
                const r = cv.getBoundingClientRect();
                const at = (x, y) => ({ clientX: r.left + x, clientY: r.top + y,
                                        button: 0, bubbles: true });
                cv.dispatchEvent(new MouseEvent('mousedown', at(o.x, o.y)));
                window.dispatchEvent(new MouseEvent('mousemove',
                    at(o.x + 40, o.y)));
                window.dispatchEvent(new MouseEvent('mouseup',
                    at(o.x + 40, o.y)));
                // 视口可能被旋转（本测试台此前的用例把 view rotation 设成
                // 17°），所以 +40 px 的水平拖动在世界系里是 (东38.25, 北11.69)；
                // 用它作为「拖动产生的位移」的基准，而不是假设 φ=0。
                const w0 = p2d.screenToWorld(o.x, o.y);
                const w1 = p2d.screenToWorld(o.x + 40, o.y);
                return { s: p2d._view().s, dx: w1.x - w0.x, dy: w1.y - w0.y };
            })()`);
            let oMoved = null;
            const tDrag = Date.now();
            while (Date.now() - tDrag < 3000) {
                if (inst.planeOrigin
                    && (inst.planeOrigin.lng !== oBefore.lng
                        || inst.planeOrigin.lat !== oBefore.lat)) {
                    oMoved = { lat: inst.planeOrigin.lat,
                               lng: inst.planeOrigin.lng };
                    break;
                }
                await sleep(50);
            }
            const M_PER_DEG = 111320;
            const eastMoved = oMoved ? (oMoved.lng - oBefore.lng) * M_PER_DEG
                * Math.cos(oBefore.lat * Math.PI / 180) : null;
            const northMoved = oMoved
                ? (oMoved.lat - oBefore.lat) * M_PER_DEG : null;
            check('dragging the origin cross saves a new origin moved by the drag',
                !!oMoved && Math.hypot(eastMoved - dragInfo.dx,
                                       northMoved - dragInfo.dy) < 0.5,
                `saved Δ=(${eastMoved && eastMoved.toFixed(2)}, `
                + `${northMoved && northMoved.toFixed(2)}) m`
                + ` drag Δ=(${dragInfo.dx.toFixed(2)}, `
                + `${dragInfo.dy.toFixed(2)}) m (s=${dragInfo.s})`);

            await js(win, `document.querySelector(
                '#filterbar [data-view="points"]').click()`);
            await waitFor(win, `(() => { const b = document.querySelector(
                '#filterbar [data-view="points"]');
                return b && b.classList.contains('active'); })()`, 3000,
                'points active');
            check('switching back to 点阵 keeps it functional', true);

            // ---- inject fleet, readouts, buttons enable ----
            seedFleet(inst);
            await waitFor(win, `${textOf('#r-online')} === '3'`, 6000,
                'online readout');
            check('online readout counts 3', true);
            check('alert readout counts warn+error',
                await js(win, `${textOf('#r-alert')} === '2'`));
            check('link line shows state (no count duplication)',
                await js(win, `${textOf('#links')} === '链路在线'
                    && document.getElementById('links').classList
                        .contains('online')`));
            check('action buttons enabled when online',
                await js(win, `(() => ['b-ready','b-auth','b-start','b-estop']
                    .every((id) => !document.getElementById(id).disabled))()`));

            // ---- event stream (log column) ----
            inst.logEvent(1, 'error', 'ui-drive probe event');
            await waitFor(win, `${textOf('#events')}.includes('ui-drive probe event')`,
                4000, 'event stream');
            check('event stream receives main-process events', true);

            // ---- point click opens the vehicle modal, detail tab ----
            await clickGrid(win, 3, 0);
            await waitFor(win, modalOpen, 4000, 'vehicle modal opens');
            await waitFor(win, `${textOf('#v-detail')}.includes('Unit-1')`, 4000,
                'detail tab content');
            check('clicking a point opens the vehicle modal (详情)',
                await js(win, `${textOf('#modal-root')}.includes('Unit-1')
                    && ${textOf('#modal-root')}.includes('sys1')`));
            check('detail tab shows status and telemetry',
                await js(win, `${textOf('#v-detail')}.includes('performing')
                    && ${textOf('#v-detail')}.includes('4.00')`));
            check('detail tab shows the graded health dashboard',
                await js(win, `${textOf('#v-detail')}.includes('健康度')
                    && ${textOf('#v-detail')}.includes('健康良好')
                    && document.querySelectorAll('#v-detail .health-item')
                        .length >= 7`));
            await js(win, `document.querySelector('#modal-root [data-tab="debug"]').click()`);
            await waitFor(win, exists('#dbg-cal-gyro'), 5000, 'debug controls');
            check('debug tab carries the health summary head',
                await js(win, `(() => { const m = document.querySelector(
                    '#modal-root .modal'); return m && m.textContent
                        .includes('健康良好'); })()`));

            // ---- switch to 调试 tab ----
            await js(win, `document.querySelector(
                '#modal-root [data-tab="debug"]').click()`);
            await waitFor(win, exists('#dbg-cal-gyro'), 5000, 'debug controls');
            check('调试 tab exposes calibration/param/system controls',
                await js(win, `(() => ['dbg-cal-gyro','dbg-cal-accel',
                    'dbg-cal-baro','dbg-motor','dbg-throttle','dbg-pname',
                    'dbg-pread','dbg-arm','dbg-disarm','dbg-reboot','dbg-mode']
                    .every((id) => document.getElementById(id)))()`));
            await js(win, `document.getElementById('dbg-cal-gyro').click()`);
            await waitFor(win, `${textOf('#toast')}.includes('无链路')`, 4000,
                'no-link feedback');
            check('debug action without link reports clearly', true);

            // ---- Esc closes the vehicle modal and clears selection ----
            await keydown(win, 'Escape');
            await waitFor(win, `!(${modalOpen})`, 4000, 'modal closes');
            await waitFor(win, `${textOf('#selcount')} === ''`, 4000,
                'selection cleared');
            check('Esc closes the modal and clears the selection', true);

            // ---- marquee (box) selection + feedback ----
            await marquee(win, 0, 2);                 // box over all three
            await waitFor(win, `${textOf('#selcount')}.includes('已选 3')`, 4000,
                'marquee count');
            check('marquee over the fleet selects all points', true);
            await keydown(win, 'Escape');
            await waitFor(win, `${textOf('#selcount')} === ''`, 4000,
                'marquee cleared');
            await marquee(win, 0, 0);                 // one point
            await waitFor(win, `${textOf('#selcount')}.includes('已选 1')`, 4000,
                'marquee one');
            await marquee(win, 1, 1, true);           // Ctrl: append second
            await waitFor(win, `${textOf('#selcount')}.includes('已选 2')`, 4000,
                'marquee append');
            check('Ctrl+marquee appends to the selection', true);
            await marquee(win, 0, 0, false, true);   // Shift: subtract #1
            await waitFor(win, `${textOf('#selcount')}.includes('已选 1')`, 4000,
                'marquee subtract');
            check('Shift+marquee subtracts from the selection', true);
            await keydown(win, 'Escape');
            await waitFor(win, `${textOf('#selcount')} === ''`, 4000,
                'marquee cleared 2');

            // ---- ctrl multi-select + group save + switch ----
            await clickGrid(win, 3, 0, true);
            await clickGrid(win, 3, 1, true);
            await waitFor(win, `${textOf('#selcount')}.includes('已选 2')`, 4000,
                'multi-select count');
            check('Ctrl+click multi-select shows count', true);
            await keydown(win, '1', true);               // Ctrl+1 save
            await waitFor(win, `${textOf('#toast')}.includes('已存入组 1')`, 4000,
                'group save toast');
            check('Ctrl+1 saves the selection with toast', true);
            const saved = settings.load().groups['1'].sysids;
            check('group 1 persisted the two sysids',
                JSON.stringify(saved) === JSON.stringify([1, 2]),
                `sysids=${JSON.stringify(saved)}`);
            await keydown(win, '1');                     // view = group 1
            await waitFor(win, `${valueOf('#query')} === 'group:1'`, 4000,
                'group switch query');
            check('pressing 1 narrows the view to group 1', true);
            await keydown(win, '0');                     // back to all
            await waitFor(win, `${valueOf('#query')} === ''`, 4000, 'back to all');

            // ---- settings modal: theme + compact group picker ----
            await js(win, `document.getElementById('b-settings').click()`);
            await waitFor(win, modalOpen, 4000, 'settings modal opens');
            await waitFor(win,
                `document.querySelectorAll('#group-editor button[data-group]')
                    .length === 10`, 5000, 'group picker buttons');
            // 原点通过二维视图(右键/详情)设置, 不再在设置面板输入; 用 planeOriginSet
            // 直接落库以验证 "show origin saves and persists".
            await js(win, `(async () => {
                const ipc = await import('./core/ipc.js');
                await ipc.planeOriginSet({ lat: -35.363261, lng: 149.165230, orientation: 0 });
                return true; })()`);
            for (let i = 0; i < 40; i++) {
                const o = settings.load().display.planeOrigin;
                if (o && o.lat === -35.363261) break;
                await sleep(100);
            }
            check('show origin saves and persists',
                settings.load().display.planeOrigin
                    && settings.load().display.planeOrigin.lat === -35.363261);
            check('settings opens with theme swatches and group buttons',
                await js(win, `${textOf('#modal-root')}.includes('地面站设置')
                    && ${exists('.theme-swatches button[data-theme="amber"]')}
                    && !document.querySelector('#group-editor input')`));
            check('group buttons carry member counts',
                await js(win, `(() => { const c = document.querySelector(
                    '#group-editor button[data-group="1"] .cnt');
                    return c && c.textContent.includes('2 架'); })()`));
            // right-click renames the group
            await js(win, `(() => { const b = document.querySelector(
                '#group-editor button[data-group="1"]');
                b.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
                return true; })()`);
            await waitFor(win, exists('.pop input'), 4000, 'rename popover');
            check('right-click opens the rename popover', true);
            await js(win, `(() => { const i = document.querySelector('.pop input');
                i.value = 'waveB';
                i.dispatchEvent(new KeyboardEvent('keydown',
                    { key: 'Enter', bubbles: true }));
                return true; })()`);
            await waitFor(win,
                `${textOf('#group-editor button[data-group="1"]')}.includes('waveB')`,
                4000, 'renamed label');
            check('renamed group shows its name on the button',
                settings.load().groups['1'].name === 'waveB');
            // clear the custom name again (empty input restores 组 1)
            await js(win, `(() => { const b = document.querySelector(
                '#group-editor button[data-group="1"]');
                b.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
                return true; })()`);
            await waitFor(win, exists('.pop input'), 4000, 'rename popover 2');
            await js(win, `(() => { const i = document.querySelector('.pop input');
                i.value = '';
                i.dispatchEvent(new KeyboardEvent('keydown',
                    { key: 'Enter', bubbles: true }));
                return true; })()`);
            await waitFor(win,
                `${textOf('#group-editor button[data-group="1"]')}.includes('组 1')`,
                4000, 'name cleared');
            // theme switch from the settings modal: applies + persists
            await js(win, `document.querySelector(
                '.theme-swatches button[data-theme="amber"]').click()`);
            await waitFor(win,
                `document.documentElement.dataset.theme === 'amber'`, 3000,
                'theme amber');
            check('theme switch applies data-theme and accent',
                await js(win, `(() => {
                    const cs = getComputedStyle(document.documentElement);
                    const a = cs.getPropertyValue('--accent').trim();
                    const bg = cs.getPropertyValue('--bg-page').trim();
                    return a === '#FF9500' && bg === '#161109';
                })()`));
            check('theme choice persists to settings',
                (await new Promise((res) => setTimeout(res, 150)),
                    settings.load().display.theme === 'amber'));
            // light theme re-skins the page to a light surface
            await js(win, `document.querySelector(
                '.theme-swatches button[data-theme="light-day"]').click()`);
            await waitFor(win,
                `document.documentElement.dataset.theme === 'light-day'`,
                3000, 'light day');
            check('light theme swaps the surface palette',
                await js(win, `(() => {
                    const cs = getComputedStyle(document.documentElement);
                    return cs.getPropertyValue('--bg-page').trim() === '#F4F7FB'
                        && cs.colorScheme === 'light';
                })()`));
            await js(win, `document.querySelector(
                '.theme-swatches button[data-theme="night-cyan"]').click()`);
            await waitFor(win,
                `document.documentElement.dataset.theme === 'night-cyan'`,
                3000, 'theme back');
            // click a group button: switches the view and closes
            await js(win, `document.querySelector(
                '#group-editor button[data-group="1"]').click()`);
            await waitFor(win, `!(${modalOpen})`, 4000, 'settings closes');
            await waitFor(win, `${valueOf('#query')} === 'group:1'`, 4000,
                'pick group 1');
            check('clicking a group button selects that group', true);
            await keydown(win, '0');                     // whole fleet
            await waitFor(win, `${valueOf('#query')} === ''`, 4000,
                'back to all after pick');

            // ---- preset filter + single-hit drill-down ----
            await js(win, `(() => { const s = document.getElementById('fpreset');
                s.value = 'alert:error'; s.dispatchEvent(new Event('change'));
                return true; })()`);
            await waitFor(win, `${valueOf('#query')} === 'alert:error'`, 4000,
                'preset query');
            await clickGrid(win, 1, 0);
            await waitFor(win, `${textOf('#modal-root')}.includes('Unit-3')`, 4000,
                'filtered drill-down');
            check('preset filter narrows the fleet; click opens Unit-3', true);
            await keydown(win, 'Escape');
            await waitFor(win, `!(${modalOpen})`, 3000, 'close after filter');

            // ---- advanced query: no match -> empty state ----
            await js(win, `(() => { const q = document.getElementById('query');
                q.value = 'id:99';
                q.dispatchEvent(new KeyboardEvent('keydown',
                    { key: 'Enter', bubbles: true })); return true; })()`);
            await waitFor(win, `${textOf('#emptystate')}.includes('没有匹配')`, 4000,
                'empty state');
            check('advanced query with no match shows the empty state', true);
            await js(win, `(() => { const q = document.getElementById('query');
                q.dispatchEvent(new KeyboardEvent('keydown',
                    { key: 'Escape', bubbles: true })); return true; })()`);
            await waitFor(win, `getComputedStyle(document
                .getElementById('emptystate')).display === 'none'`, 4000,
                'filter clear');
            check('Esc clears the filter and restores the fleet', true);

            // ---- readiness modal: xl info table with sorting ----
            await js(win, `document.getElementById('b-ready').click()`);
            await waitFor(win,
                `${exists('#ready-table')} && document.querySelectorAll(
                    '#ready-table tbody tr').length === 3`, 6000,
                'readiness rows');
            check('readiness opens as the extra-large info table',
                await js(win, `!!document.querySelector('#modal-root .modal-xl')
                    && ${textOf('#ready-table')}.includes('Unit-1')
                    && ${textOf('#ready-table')}.includes('Unit-3')`));
            check('not-ready rows are marked',
                await js(win, `document.querySelectorAll(
                    '#ready-table .row-notready').length === 3`));
            check('sortable column headers exist',
                await js(win, `document.querySelectorAll(
                    '#ready-table th.sortable').length >= 10`));
            // default order is sysid asc -> first row sys1
            check('default order starts with sys1',
                await js(win, `(() => { const tr = document.querySelector(
                    '#ready-table tbody tr[data-sysid]');
                    return tr && tr.dataset.sysid === '1'; })()`));
            // sort by 电量 asc -> lowest (Unit-2 3.55V) first
            await js(win, `document.querySelector(
                '#ready-table th[data-key="volt"]').click()`);
            await waitFor(win, `(() => { const tr = document.querySelector(
                '#ready-table tbody tr[data-sysid]');
                return tr && tr.dataset.sysid === '2'; })()`, 4000,
                'sort volt asc');
            check('clicking 电量 sorts ascending (lowest first)', true);
            // again -> desc -> Unit-1 (4.0V) first
            await js(win, `document.querySelector(
                '#ready-table th[data-key="volt"]').click()`);
            await waitFor(win, `(() => { const tr = document.querySelector(
                '#ready-table tbody tr[data-sysid]');
                return tr && tr.dataset.sysid === '1'; })()`, 4000,
                'sort volt desc');
            check('clicking again flips to descending (highest first)', true);
            await js(win, `document.querySelector(
                '#ready-table tr[data-sysid="3"]').click()`);
            await waitFor(win, exists('#modal-root .tabbar'), 4000,
                'readiness row drill-down');
            check('readiness row click opens the vehicle modal', true);
            await keydown(win, 'Escape');
            await waitFor(win, `!(${exists('#modal-root .tabbar')})`, 4000,
                'vehicle closed');
            check('Esc closes the drilled vehicle window', true);
            await keydown(win, 'Escape');
            await waitFor(win, `!(${modalOpen})`, 3000, 'readiness closed');
            check('Esc closes the readiness modal', true);

            // ---- 三维 viewMode ---------------------------------- //
            // WebGL only exists here with --enable-unsafe-swiftshader; this
            // block asserts the wiring, never pixels or frame rate.
            const now3 = Date.now();
            const M3 = inst.manager;
            // three vehicles on a 600 m datum; #1 sits 5 m above it, so the
            // height comparison has something to compare.  ALL THREE report an
            // altitude: the 3D view is a height view, so a vehicle that has not
            // sent GLOBAL_POSITION_INT is deliberately not drawn there (see the
            // no-altitude assertion below, which strips one on purpose).  A
            // fixture that left two of them without `alt` was conflating "the
            // fleet" with "the drawable subset".
            M3.onTelemetry(1, { lat: -35.353261, lon: 149.175230, altM: 605.0 },
                now3);
            M3.onTelemetry(2, { lat: -35.353351, lon: 149.175230, altM: 600.0 },
                now3);
            M3.onTelemetry(3, { lat: -35.353261, lon: 149.175320, altM: 612.0 },
                now3);
            for (const s of [1, 2, 3]) {
                M3.onParamValue(s, 'SHOW_ORIGIN_AMSL', 600000, now3);
            }
            inst.planeOrigin = { lat: -35.353261, lng: 149.175230,
                orientation: 0 };
            // a show set in the store, so the design layer and the datum
            // degradation both have something to draw
            await js(win, `(async () => {
                const { actions } = await import('./core/state.js');
                actions.setShowlib({ name: 'ui-drive', files: [
                    { name: 'show-01.show', designed: { x: 0, y: 0, z: 5 } },
                    { name: 'show-02.show', designed: { x: 0, y: 10, z: 5 } },
                    { name: 'show-03.show', designed: { x: 10, y: 0, z: 10 } },
                ] });
                return true; })()`);
            await js(win, `document.querySelector(
                '#filterbar [data-view="three3d"]').click()`);
            await waitFor(win, `document.querySelector(
                '#filterbar [data-view="three3d"]')
                .classList.contains('active')`, 3000, '3D view active');
            check('三维 view switcher appears and activates', true);
            check('the 3D canvas replaces the point canvas',
                await js(win, `!document.getElementById('three').classList
                    .contains('hidden')
                    && document.getElementById('points').classList
                    .contains('hidden')`));
            // The 3D toolbar is appended to #stage like the 2D one.  Without an
            // explicit top it falls back to the stylesheet's --sp-3 and lands
            // ON the filter bar - the view switcher lives there, and a covering
            // toolbar makes it unclickable.  assertHitTest: ui_drive's other
            // clicks dispatch events by selector and bypass hit-testing, which
            // is exactly how that shipped.  Measured at 1280x800 before the fix:
            // elementFromPoint at the 三维 button's centre returned the toolbar's
            // <button data-cam="fit">.
            const switchHit = await js(win, `(() => {
                const b = document.querySelector(
                    '#filterbar [data-view="three3d"]');
                if (!b) return { ok: false, why: 'no switcher button' };
                const r = b.getBoundingClientRect();
                const el = document.elementFromPoint(r.left + r.width / 2,
                    r.top + r.height / 2);
                const bar = document.querySelector('.viewbar-3d');
                return { ok: el === b,
                    hit: el ? el.tagName + '['
                        + (el.dataset.cam || el.dataset.view || '')
                        + ']' : null,
                    barTop: bar ? getComputedStyle(bar).top : null,
                    barY: bar ? Math.round(bar.getBoundingClientRect().top) : null,
                    switchY: Math.round(r.top) }; })()`);
            check('while 3D is active the view switcher is hit-testable',
                switchHit.ok,
                `hit=${switchHit.hit} barTop=${switchHit.barTop} `
                + `barY=${switchHit.barY} switchY=${switchHit.switchY}`);
            check('the 3D view reports a usable WebGL context',
                await js(win, `document.getElementById('three')
                    .dataset.threeStatus === 'ok'`),
                await js(win, `document.getElementById('three')
                    .dataset.threeStatus`));
            // environment-agnostic: passes in the swiftshader run (nothing to
            // explain) AND in the no-WebGL run (the note must say why)
            check('the 3D view either renders or explains the missing WebGL',
                await js(win, `(() => {
                    const cv = document.getElementById('three');
                    const note = document.getElementById('three-note');
                    if (cv.dataset.threeStatus === 'ok') return true;
                    return !note.classList.contains('hidden')
                        && note.dataset.datum === 'unavailable'
                        && note.textContent.includes('WebGL'); })()`));
            check('the 3D scene holds the fleet and the design points',
                await js(win, `(async () => {
                    const m = await import('./views/three3d.js');
                    const d = m.debugState();
                    return d.counts.fleet === 3 && d.counts.design === 3
                        && d.datum === 'known';
                })()`), await js(win, `(async () => {
                    const m = await import('./views/three3d.js');
                    return JSON.stringify(m.debugState()); })()`));

            // camera preset actually moves the camera (read state, not pixels).
            // Without WebGL there is no viewbar to click and no camera to move:
            // the click is guarded rather than dereferenced so the run records
            // FAILs for the rest of the block instead of aborting the round.
            const before3d = await js(win, `(async () => {
                const m = await import('./views/three3d.js');
                return m.debugState().elDeg; })()`);
            await js(win, `(() => {
                const b = document.querySelector(
                    '.viewbar-3d [data-cam="top"]');
                if (b) b.click();
                return !!b; })()`);
            const after3d = await js(win, `(async () => {
                const m = await import('./views/three3d.js');
                return m.debugState().elDeg; })()`);
            check('a 3D camera preset moves the camera',
                Math.abs(after3d - before3d) > 20,
                `el ${before3d} -> ${after3d}`);

            // picking.  Three preconditions, each of which the first draft of
            // this block got wrong: the fleet must have REACHED the renderer
            // (a projection before that is null), the camera must be framing it
            // (onEnter ran before the data arrived), and a null projection is a
            // FAIL to record - never a dereference that aborts the round.
            await waitFor(win, `(async () => {
                const m = await import('./views/three3d.js');
                return m.debugState().counts.fleet === 3; })()`, 6000,
                '3D fleet count').catch(() => null);
            await js(win, `(() => {
                const b = document.querySelector(
                    '.viewbar-3d [data-cam="fit"]');
                if (b) b.click();
                return !!b; })()`);
            await sleep(250);

            // 地面栅格必须画在场景真正的地面平面上，而不是世界原点 z=0（相机
            // 现在已经框住机队，测的是用户报的那个视角）。 本 fixture 的地面是
            // 600 m：SHOW_ORIGIN_AMSL=600000（known），也正是机队高度
            // 605/600/612 的中位数。 栅格躺在 z=0 时，对着 605 m 机队平面的
            // 相机与栅格平面差了 640 多米，200 m 宽的栅格只剩中间一小块——
            // 同一条缺陷的第二面：抬高相机又能看到更多栅格，因为步进只随
            // "到机队的距离"变化。
            //
            // 量栅格要显式取 scene._grid：scene.children.find(o =>
            // o.isLineSegments) 会先命中 GridHelper，而 GridHelper 的 drawRange
            // 是 Infinity（本文件里已有的对位连线断言就为此加了排除）。 栅格
            // 自身的宽度取几何体包围盒：vendored three 的 GridHelper 没有
            // geometry.parameters（实测为 undefined），包围盒是本版本唯一可靠
            // 的尺寸来源。
            const gridProbe = await js(win, `(async () => {
                const THREE = await import('./vendor/three/three.module.js');
                const m = await import('./views/three3d.js');
                // 俯视：用户报的那个视角
                const b = document.querySelector(
                    '.viewbar-3d [data-cam="top"]');
                if (b) b.click();
                await new Promise((r) => setTimeout(r, 250));
                const d = m._debug();
                // 没有 WebGL 就没有场景：记 FAIL，别 dereference 中断整轮
                if (!d.scene) return { ok: false, why: 'no scene (no WebGL)' };
                const g = d.scene._grid;
                if (!g) return { ok: false, why: 'no grid layer' };
                g.geometry.computeBoundingBox();
                const bb = g.geometry.boundingBox;
                const span = bb.max.x - bb.min.x;
                const cam = d.camera;
                // 视线与栅格平面的交点处，屏幕纵向覆盖的地面宽度——与
                // three_math.pickRadiusWorld 同一套透视数学（2*tan(fov/2)*距离，
                // 距离取相机到"栅格自己所在平面"的距离）。
                const dir = new THREE.Vector3()
                    .subVectors(d.controls.target, cam.position).normalize();
                const t = (g.position.z - cam.position.z) / dir.z;
                return { ok: true, z: g.position.z, span,
                    footprint: 2 * Math.tan(cam.fov * Math.PI / 360)
                        * Math.abs(t),
                    elDeg: m.debugState().elDeg };
            })()`);
            check('the ground grid sits on the ground plane, not at z=0',
                !!(gridProbe && gridProbe.ok)
                    && Math.abs(gridProbe.z - 600) < 1 && gridProbe.z !== 0,
                JSON.stringify(gridProbe));
            check('the ground grid covers the ground the camera can see',
                !!(gridProbe && gridProbe.ok)
                    && gridProbe.span >= gridProbe.footprint,
                JSON.stringify(gridProbe));
            // 平面也是缓存键的一部分：换基准而相机不动（步进不变）时栅格必须
            // 跟着走。 只按 step 缓存的实现在这里原地不动，这条就会红。
            for (const s of [1, 2, 3]) {
                M3.onParamValue(s, 'SHOW_ORIGIN_AMSL', 300000, now3);
            }
            await sleep(500);
            const gridMoved = await js(win, `(async () => {
                const m = await import('./views/three3d.js');
                const d = m._debug();
                if (!d.scene || !d.scene._grid) {
                    return { ok: false, why: 'no scene (no WebGL)' };
                }
                return { ok: true, z: d.scene._grid.position.z,
                    datum: m.debugState().datum }; })()`);
            check('the ground grid follows a datum change with the camera still',
                !!(gridMoved && gridMoved.ok)
                    && Math.abs(gridMoved.z - 300) < 1,
                JSON.stringify(gridMoved));
            for (const s of [1, 2, 3]) {
                M3.onParamValue(s, 'SHOW_ORIGIN_AMSL', 600000, now3);
            }
            await sleep(300);

            const pickPoint = await js(win, `(async () => {
                const m = await import('./views/three3d.js');
                return m.screenPointForSysid(1) || null; })()`);
            check('the 3D view projects a vehicle to a screen point',
                !!pickPoint, JSON.stringify(pickPoint));
            const isModal = `!!document.querySelector('#modal-root .modal')`;
            if (pickPoint) {
                await js(win, `(() => {
                    const cv = document.getElementById('three');
                    const r = cv.getBoundingClientRect();
                    const base = { bubbles: true, button: 0,
                        clientX: r.left + ${pickPoint.x},
                        clientY: r.top + ${pickPoint.y} };
                    cv.dispatchEvent(new MouseEvent('mousedown', base));
                    cv.dispatchEvent(new MouseEvent('click', base));
                    return true; })()`);
                await waitFor(win, isModal, 4000, '3D pick opens the modal')
                    .catch(() => null);
            }
            check('clicking a 3D marker opens the vehicle modal',
                await js(win, `${textOf('#modal-root')}.includes('Unit-1')`));
            await js(win, `(async () => {
                const { actions } = await import('./core/state.js');
                actions.clearSelection(); return true; })()`);

            // datum degradation: 0 mm means "unset" and must not be drawn as
            // a sea-level origin
            for (const s of [1, 2, 3]) {
                M3.onParamValue(s, 'SHOW_ORIGIN_AMSL', 0, now3);
            }
            await sleep(400);
            check('an unset datum is reported, not silently treated as 0',
                await js(win, `(async () => {
                    const m = await import('./views/three3d.js');
                    return m.debugState().datum === 'unknown'; })()`));
            check('the degradation note is visible while the datum is unset',
                await js(win, `(() => {
                    const n = document.getElementById('three-note');
                    return !!n && !n.classList.contains('hidden')
                        && n.dataset.datum === 'unknown'
                        && n.textContent.includes('未比较高度'); })()`));
            for (const s of [1, 2, 3]) {
                M3.onParamValue(s, 'SHOW_ORIGIN_AMSL', 600000, now3);
            }
            await sleep(400);
            check('the degradation note clears once the fleet agrees on a datum',
                await js(win, `document.getElementById('three-note')
                    .classList.contains('hidden')`));
            M3.onParamValue(3, 'SHOW_ORIGIN_AMSL', 640000, now3);
            await sleep(400);
            check('a datum the fleet disagrees on is reported as inconsistent',
                await js(win, `(async () => {
                    const m = await import('./views/three3d.js');
                    return m.debugState().datum === 'inconsistent'; })()`));
            check('the note names the disagreement, not a generic failure',
                await js(win, `(() => {
                    const n = document.getElementById('three-note');
                    return !!n && !n.classList.contains('hidden')
                        && n.dataset.datum === 'inconsistent'; })()`));
            M3.onParamValue(3, 'SHOW_ORIGIN_AMSL', 600000, now3);
            await sleep(200);

            // Defect: zOf() returned 0 for a missing `alt`, so an aircraft that
            // had not yet reported GLOBAL_POSITION_INT was drawn on the ground
            // and its placement line spanned from there to the design height -
            // asserting "this aircraft is 600 m low".  "No altitude reported"
            // is not "altitude 0"; such an aircraft must be excluded from the
            // altitude-dependent drawing (and from its lines) and counted
            // separately so the UI can say so.  Driven through the real store +
            // draw path and stripped/restored inside ONE evaluation, so no
            // snapshot can interleave.
            const noAltProbe = await js(win, `(async () => {
                const { state, actions } = await import('./core/state.js');
                const m = await import('./views/three3d.js');
                const saved = state.vehicles;
                actions.setVehicles(saved.map((v) => v.sysid === 2
                    ? { ...v, alt: undefined } : v));
                m.draw();
                const d = m.debugState();
                actions.setShowPlacementLayer({ on: true, plan: {
                    orientation: 0, devThreshold: 1, missingFiles: [],
                    conflicts: [], overDev: [],
                    match: [{ file: 'show-01.show', sysid: 2, dev: 0.1,
                        siteEast: 0, siteNorth: 0 }] } });
                m.draw();
                const lines = m.debugState().counts.lines;
                actions.setShowPlacementLayer(null);
                actions.setVehicles(saved);
                m.draw();
                return { noAlt: d.noAlt, fleet: d.counts.fleet, lines }; })()`);
            check('a vehicle with no reported altitude is excluded, not drawn at z=0',
                !!noAltProbe && noAltProbe.noAlt === 1
                    && noAltProbe.fleet === 2 && noAltProbe.lines === 0,
                JSON.stringify(noAltProbe));

            // placement layer is the SAME toggle as the 2D view
            await js(win, `(async () => {
                const { actions } = await import('./core/state.js');
                actions.setShowPlacementLayer({ on: true, plan: {
                    orientation: 0, match: [{ file: 'show-01.show', sysid: 1,
                        dev: 0.4, siteEast: 0, siteNorth: 0 }],
                    overDev: [], missingFiles: [], conflicts: [],
                    devThreshold: 1 } });
                return true; })()`);
            await sleep(300);
            check('the placement layer drives 3D lines too',
                await js(win, `(async () => {
                    const m = await import('./views/three3d.js');
                    return m.debugState().counts.lines >= 1; })()`));
            // both deviations reported as separate numbers, never summed
            await js(win, `(async () => {
                const { actions } = await import('./core/state.js');
                actions.select(1); return true; })()`);
            await sleep(300);
            check('the HUD reports the horizontal and vertical deviations apart',
                await js(win, `(() => {
                    const t = document.getElementById('three-note').textContent;
                    return t.includes('平面偏差') && t.includes('高度偏差'); })()`),
                await js(win, `document.getElementById('three-note').textContent`));
            // The CSS2D host ships hidden and, before this fix, nothing un-hid
            // it: the label objects were in the scene while the whole layer
            // stayed display:none, so none of them ever appeared.  Asserted
            // while 3D is active, where the selected vehicle's label exists.
            check('the label layer is visible while the 3D view is active',
                await js(win, `!document.getElementById('three-labels')
                    .classList.contains('hidden')`));
            // 三维叠层的底片都必须取自主题 token，一条断言管三个元素：标签底片
            // `.lbl3d`、提示条 `#three-note`、比例尺 `#three-scale`。三者都曾写死
            // 同一个深色（rgba(8,11,15,.7/.85/.7)），而文字随主题——light-day 的
            // `--text-dim` 是 #5A6B7C、`--text` 是 #182230，深字压在那片深底上
            // （按两色算约 2:1），第⑥张证据图里的比例尺就是这种低对比。判据取
            // "随主题变"：同一个元素在 night-cyan 与 light-day 下读到不同的
            // background-color，字面量（与主题无关）必然相等而变红，token 化必然
            // 不等而变绿。断言绝不能因为"没有元素"静默通过：`#three-note` 与
            // `#three-scale` 是 index.html 的常驻元素，不依赖 WebGL；标签底片由
            // updateLabels() 建出（本段之前已 actions.select(1)），无 WebGL 时场景
            // 没建就照标签层的写法补一个同 class 的元素读 CSS，读完移除以不留痕迹。
            await waitFor(win, `${exists('#three-labels .lbl3d')}`, 1500,
                '3D label element').catch(() => null);
            const overlayColours = await js(win, `(() => {
                const host = document.getElementById('three-labels');
                let probe = null;
                if (!host.querySelector('.lbl3d')) {
                    probe = document.createElement('div');
                    probe.className = 'lbl3d';
                    probe.textContent = 'probe';
                    host.appendChild(probe);
                }
                const html = document.documentElement;
                const theme = html.dataset.theme;
                const read = (el) => {
                    const bg = () => getComputedStyle(el).backgroundColor;
                    html.dataset.theme = 'night-cyan';
                    const night = bg();
                    html.dataset.theme = 'light-day';
                    const light = bg();
                    html.dataset.theme = theme;
                    return { night, light };
                };
                const out = {
                    label: read(host.querySelector('.lbl3d')),
                    note: read(document.getElementById('three-note')),
                    scale: read(document.getElementById('three-scale')),
                    labelProbe: !!probe,
                };
                if (probe) probe.remove();
                return out; })()`);
            const flips = (c) => !!(c && c.night && c.light
                && c.night !== c.light);
            check('the 3D overlay backgrounds come from the theme tokens',
                flips(overlayColours.label) && flips(overlayColours.note)
                    && flips(overlayColours.scale),
                JSON.stringify(overlayColours));
            await js(win, `(async () => {
                const { actions } = await import('./core/state.js');
                actions.clearSelection(); return true; })()`);
            check('clearing the placement layer clears the 3D lines',
                await js(win, `(async () => {
                    const { actions } = await import('./core/state.js');
                    actions.setShowPlacementLayer(null);
                    await new Promise((r) => setTimeout(r, 250));
                    const m = await import('./views/three3d.js');
                    return m.debugState().counts.lines === 0; })()`));

            // The 3D bar's 对位 button must run the SAME toggle the 2D bar runs:
            // compute a plan from the loaded show set (and keep it fresh), not
            // just flip the store flag.  Before the fix the click set
            // {on:true, plan:null} and drew nothing, silently.  A real show set
            // is loaded through the real parser, then the button is clicked and
            // the resulting scene lines are read - the driver never calls the
            // toggle itself.
            const loaded = coreActions(inst).showlibLoadSet({ dir: 'ui-drive-3d',
                files: [
                    { name: 'show-01.show',
                        buf: buildShow(0, 0, 1, 30000, 8, { zM: 5 }) },
                    { name: 'show-02.show',
                        buf: buildShow(0, -10, 2, 30000, 8, { zM: 5 }) },
                    { name: 'show-03.show',
                        buf: buildShow(8.2, 0, 3, 30000, 8, { zM: 5 }) },
                ],
                initText: JSON.stringify({ origin_required: true, units: 'm',
                    entries: [
                        { file: 'show-01.show', x: 0, y: 0 },
                        { file: 'show-02.show', x: 0, y: -10 },
                        { file: 'show-03.show', x: 8.2, y: 0 },
                    ] }) });
            // Without WebGL there is no 3D toolbar and no scene to draw into:
            // the click is GUARDED so the rest of the block records FAILs for
            // the WebGL-dependent assertions instead of aborting the round on a
            // null dereference (same shape as the camera-preset click above).
            await js(win, `(() => {
                const b = document.querySelector(
                    '.viewbar-3d [data-cam="placement"]');
                if (b) b.click();
                return !!b; })()`);
            let pl = null;
            for (let i = 0; i < 60; i++) {
                pl = await js(win, `(async () => {
                    const { state } = await import('./core/state.js');
                    const m = await import('./views/three3d.js');
                    const d = m.debugState();
                    return { on: !!(state.showPlacementLayer
                            && state.showPlacementLayer.on),
                        lines: d.counts.lines }; })()`);
                if (pl && pl.on && pl.lines > 0) break;
                await sleep(50);
            }
            check('clicking 对位 computes a plan and draws 3D placement lines',
                !!(pl && pl.on && pl.lines > 0),
                `showlib=${loaded.ok} ${JSON.stringify(pl)}`);

            // 基准未设置但机队给出了可推算的地面高度：必须用推算值画，而不是
            // 让两端落在不同基准里（飞控默认 SHOW_ORIGIN_AMSL=0，曾经差 597 m）。
            //
            // 三点顺序/位置约束（都是实测出来的，不是推的）：
            // ① 既有那条 `an unset datum is reported...`（期望 unknown）跑在**注入
            //    relAlt 之前**——那时机队没有可推算样本，所以它仍然成立；本段才注入
            //    relAlt 让 derived 生效。
            // ② 样本必须走**真实数据通路**（管理器遥测 → 快照 → state.vehicles）：
            //    快照定时器每 200 ms 用快照对象整体替换 state.vehicles，直接往
            //    state.vehicles 上写 relAlt 的样本一个快照周期后就没了（照抄
            //    计划里的写法实测 FAIL：`debugState().datum` 仍为 unknown）。
            // ③ 几何断言量的是对位连线，所以放在对位层已经有真实 plan 的这一段
            //    之后：此前 plan 为 null、drawRange.count 为 0，循环 0 次会让
            //    "两端同框" 恒真（一条永远为绿的断言什么也证明不了）。
            for (const s of [1, 2, 3]) {
                M3.onParamValue(s, 'SHOW_ORIGIN_AMSL', 0, now3);
                M3.onTelemetry(s, { relAltM: 0 }, now3);
            }
            await sleep(400);
            check('an unset datum falls back to the fleet-derived one',
                await js(win, `(async () => {
                    const m = await import('./views/three3d.js');
                    return m.debugState().datum === 'derived'; })()`));
            const derivedFrame = await js(win, `(async () => {
                const m = await import('./views/three3d.js');
                const d = m._debug();
                // 没有 WebGL 就没有场景：记 FAIL，别 dereference 中断整轮
                if (!d.scene) return { ok: false, why: 'no scene (no WebGL)' };
                // 排除 GridHelper（它也是 LineSegments，且 drawRange 为 Infinity）
                const lines = d.scene.children.find((o) =>
                    o.isLineSegments && o !== d.scene._grid);
                if (!lines) return { ok: false, why: 'no line layer' };
                const span = lines.geometry.drawRange.count;
                // 没有线段可量 = 没有可比较的高度关系：记 FAIL，不让 0 次循环
                // 恒真（GridHelper 的 Infinity 也必须在这里被挡住）
                if (!Number.isFinite(span) || span < 2) {
                    return { ok: false, why: 'no line segment to measure',
                        span: String(span) };
                }
                const pos = lines.geometry.getAttribute('position');
                let worst = 0;
                for (let i = 0; i < span / 2; i++) {
                    worst = Math.max(worst,
                        Math.abs(pos.getZ(i * 2) - pos.getZ(i * 2 + 1)));
                }
                return { ok: worst < 50, worst, segs: span / 2 }; })()`);
            check('the derived datum keeps the two ends in one frame',
                !!(derivedFrame && derivedFrame.ok),
                JSON.stringify(derivedFrame));
            for (const s of [1, 2, 3]) {
                M3.onParamValue(s, 'SHOW_ORIGIN_AMSL', 600000, now3);
            }
            await sleep(300);

            // 连线颜色必须是主题 token，而不是散落的字面量。 三档（ok / warn /
            // danger）与二维层 colFor() 同一判据。 比较在渲染器的色彩空间里
            // 做：three 把 CSS 颜色换算成线性值再写进 color attribute
            // （new THREE.Color('#2FD98A') -> [0.0284, 0.6939, 0.2542]），所以
            // 期望值也用 THREE.Color 解析 token，不能拿 sRGB 分量直接比。
            // 只按当前主题比还不够：默认 night-cyan 的 --ok 与被替换掉的字面量
            // #2FD98A 恰好同值，浅色主题才把字面量暴露出来，所以同一次断言里
            // 再切到 light-day 读一遍——"取自 token" 就是"随主题变"。
            // 顺带用一份三档各一的合成计划验证档位语义（dev 0.5/1.5/3.0 对
            // thr=1 必须是 ok/warn/danger），跑完把对位层和主题都还原。
            const lineColour = await js(win, `(async () => {
                const THREE = await import('./vendor/three/three.module.js');
                const { getVar } = await import('./core/theme.js');
                const { state, actions } = await import('./core/state.js');
                const m = await import('./views/three3d.js');
                const d = m._debug();
                // no WebGL: record a FAIL, never a dereference that aborts
                if (!d.scene) return { ok: false, why: 'no scene (no WebGL)' };
                // GridHelper is a LineSegments too; the placement layer is the
                // other one
                const lines = d.scene.children.find((o) => o.isLineSegments
                    && o !== d.scene._grid);
                if (!lines) return { ok: false, why: 'no line layer' };
                const attr = lines.geometry.getAttribute('color');
                const read = () => {
                    const out = [];
                    for (let i = 0; i < lines.geometry.drawRange.count; i++) {
                        out.push([attr.getX(i), attr.getY(i), attr.getZ(i)]);
                    }
                    return out;
                };
                const isTok = (rgb, name) => {
                    const c = new THREE.Color(getVar(name));
                    return Math.abs(c.r - rgb[0]) < 0.02
                        && Math.abs(c.g - rgb[1]) < 0.02
                        && Math.abs(c.b - rgb[2]) < 0.02;
                };
                const allTok = (list) => list.length > 0
                    && list.every((rgb) => ['--ok', '--warn', '--danger']
                        .some((t) => isTok(rgb, t)));
                const html = document.documentElement;
                const theme = html.dataset.theme;
                const dark = allTok(read());
                html.dataset.theme = 'light-day';
                m.draw();
                const light = allTok(read());
                html.dataset.theme = theme;
                m.draw();
                const saved = state.showPlacementLayer;
                const vs = state.vehicles.filter((v) =>
                    typeof v.x === 'number' && typeof v.alt === 'number');
                let tiers = null;
                if (vs.length >= 3) {
                    const devs = [0.5, 1.5, 3.0];
                    const want = ['--ok', '--warn', '--danger'];
                    actions.setShowPlacementLayer({ on: true, plan: {
                        orientation: 0, devThreshold: 1, missingFiles: [],
                        conflicts: [], overDev: [],
                        match: vs.slice(0, 3).map((v, i) => ({
                            file: 'show-0' + (i + 1) + '.show',
                            sysid: v.sysid, dev: devs[i],
                            siteEast: v.x + devs[i], siteNorth: v.y })) } });
                    m.draw();
                    const got = read();
                    tiers = got.length === 6 && want.every((t, i) =>
                        isTok(got[i * 2], t) && isTok(got[i * 2 + 1], t));
                    actions.setShowPlacementLayer(saved);
                    m.draw();
                }
                return { ok: dark && light && tiers !== false, dark, light,
                    tiers, segs: read().length / 2 }; })()`);
            check('placement line colours come from the theme tokens',
                !!(lineColour && lineColour.ok), JSON.stringify(lineColour));

            // 深色 accent 主题必须有自己的场景结构色（不再只随 :root）
            check('the dark accent themes define their own scene colours',
                await js(win, `(async () => {
                    const { getVar } = await import('./core/theme.js');
                    const html = document.documentElement;
                    const before = getVar('--fade3d');
                    html.dataset.theme = 'amber';
                    const amber = getVar('--fade3d');
                    html.dataset.theme = 'magenta';
                    const magenta = getVar('--fade3d');
                    html.dataset.theme = 'night-cyan';
                    return !!before && !!amber && !!magenta
                        && (amber !== before || magenta !== before); })()`),
                await js(win, `(async () => {
                    const { getVar } = await import('./core/theme.js');
                    const html = document.documentElement;
                    const t = html.dataset.theme;
                    const base = getVar('--fade3d');
                    html.dataset.theme = 'amber';
                    const amber = getVar('--fade3d');
                    html.dataset.theme = 'magenta';
                    const magenta = getVar('--fade3d');
                    html.dataset.theme = t;
                    return JSON.stringify({ base, amber, magenta }); })()`));

            // Without WebGL there is no 3D toolbar and no scene to draw into:
            // the click is GUARDED so the rest of the block records FAILs for
            // the WebGL-dependent assertions instead of aborting the round on a
            // null dereference (same shape as the camera-preset click above).
            await js(win, `(() => {
                const b = document.querySelector(
                    '.viewbar-3d [data-cam="placement"]');
                if (b) b.click();
                return !!b; })()`);
            await waitFor(win, `(async () => {
                const { state } = await import('./core/state.js');
                return !state.showPlacementLayer; })()`, 3000,
                '对位 turns the layer back off').catch(() => null);

            // The three 3D scene tokens (--grid3d, --grid3d-major, --fade3d)
            // must be re-skinned by the light themes, and a live renderer must
            // re-read them: a theme switch with 3D active must not need a
            // reload.  debugState().theme reports what the renderer actually
            // applied, so this fails both when tokens.css has no light override
            // and when the scene baked the dark values at mount.
            const lightTheme = await js(win, `(async () => {
                const tm = await import('./widgets/theme_menu.js');
                await tm.switchTheme('light-day');
                const m = await import('./views/three3d.js');
                const cs = getComputedStyle(document.documentElement);
                const want = cs.getPropertyValue('--fade3d').trim();
                for (let i = 0; i < 40; i++) {
                    const d = m.debugState();
                    if (d.theme && d.theme.clear === want) break;
                    await new Promise((r) => setTimeout(r, 50));
                }
                const d = m.debugState();
                return { theme: document.documentElement.dataset.theme, want,
                    clear: d.theme && d.theme.clear,
                    grid: d.theme && d.theme.grid }; })()`);
            check('the light themes re-skin the live 3D scene without a reload',
                lightTheme.theme === 'light-day' && lightTheme.want !== '#0A0E13'
                    && lightTheme.clear === lightTheme.want
                    && lightTheme.grid !== '#1B2430',
                JSON.stringify(lightTheme));
            await js(win, `(async () => {
                const tm = await import('./widgets/theme_menu.js');
                await tm.switchTheme('night-cyan');
                return true; })()`);

            await js(win, `document.querySelector(
                '#filterbar [data-view="plane2d"]').click()`);
            await waitFor(win, `document.querySelector(
                '#filterbar [data-view="plane2d"]')
                .classList.contains('active')`, 3000, 'back to 2D');
            check('the 3D viewbar is removed once 3D is left',
                await js(win, `!document.querySelector('.viewbar-3d')`));
            // the DOM readouts live outside the canvas registry, so nothing but
            // onLeave() hides them; a stale one lands exactly on the 2D view's
            // own scale-readout corner (the project's one-readout rule)
            check('the 3D readouts are hidden once 3D is left', await js(win,
                `['three-note', 'three-scale', 'three-labels'].every((id) =>
                    document.getElementById(id).classList.contains('hidden'))`));
            // The registry declared unmount() and nothing called it, so
            // `mounted` stayed true after a view switch and a queued rAF could
            // still draw into the hidden 3D canvas.  `mounted` is what gates
            // that draw.
            check('leaving 3D unmounts the view',
                await js(win, `(async () => {
                    const m = await import('./views/three3d.js');
                    return m._debug().mounted === false; })()`));

            // ---- 基准面（Phase 1）：右键真机取地面高程 ---------------- //
            // 这一段跑在三维块之后（视图此时是二维，见上面的切回）。基准面是
            // GCS 本地设置：整个 Phase 1 不向任何飞机写参数。
            //
            // 机队取样（走真实通路：遥测 → 快照 → state.vehicles）：
            //   sys1 alt 620 relAlt 5  -> 地面 615，gpsFix 6（RTK 固定）
            //   sys2 alt 600 relAlt 0  -> 地面 600
            //   sys3 alt 612 relAlt 20 -> 地面 592
            //   推算基准 = median(615,600,592) = 600 ≠ 手动 615：两者可区分，
            //   否则「网格跟着手动值走」会被一个恰好相等的推算值假证。
            //   sys4 只有 alt：用来证明缺 relAlt 时该项置灰。
            //
            // 保险：上文若还残留过滤条件，plane2d 的 visible() 里就没有可右键
            // 的机（`matched === []` 会让整队不可见），本段会莫名其妙地全红。
            await js(win, `(async () => {
                const { actions } = await import('./core/state.js');
                actions.setMatched(null);
                return true; })()`);
            M3.onTelemetry(1, { altM: 620, relAltM: 5, gpsFix: 6 }, now3);
            M3.onTelemetry(2, { altM: 600, relAltM: 0 }, now3);
            M3.onTelemetry(3, { altM: 612, relAltM: 20 }, now3);
            M3.addVehicle(4, 'Unit-4');
            M3.onHeartbeat(4, false, 0, now3);
            M3.onTelemetry(4, { lat: -35.353261, lon: 149.175250, altM: 590,
                gpsFix: 5 }, now3);
            for (const s of [1, 2, 3, 4]) {
                M3.onParamValue(s, 'SHOW_ORIGIN_AMSL', 0, now3);
            }
            await sleep(400);

            const switchView = async (name) => {
                await js(win, `document.querySelector(
                    '#filterbar [data-view="${name}"]').click()`);
                await waitFor(win, `document.querySelector(
                    '#filterbar [data-view="${name}"]')
                    .classList.contains('active')`, 3000, `${name} active`);
            };
            const closePop = () => js(win, `(async () => {
                const p = await import('./components/popover.js');
                p.closePop(); return true; })()`);
            const menuItems = () => js(win, `[...document.querySelectorAll(
                '.pop button[data-datum-act]')].map((b) => {
                    const cs = getComputedStyle(b);
                    return {
                        act: b.dataset.datumAct, text: b.textContent,
                        disabled: !!b.disabled,
                        opacity: cs.opacity, cursor: cs.cursor };
                })`);
            // rightClick2d - 按视图自己的投影点，在二维画布上派发一次真正的
            // 右键（mousedown + contextmenu，与真实右键同序）：视图的 12 px
            // 命中半径一定满足，不用猜坐标。
            const rightClick2d = (sysid) => js(win, `(async () => {
                const p2d = await import('./views/plane2d.js');
                const { state } = await import('./core/state.js');
                const cv = document.getElementById('points');
                p2d.fitView();
                const v = state.vehicles.find((x) => x.sysid === ${sysid});
                if (!v || typeof v.x !== 'number') {
                    return { ok: false, why: 'no plane position' };
                }
                const s = p2d.projectToScreen(cv.clientWidth, cv.clientHeight,
                    v.y, v.x);
                const r = cv.getBoundingClientRect();
                const base = { bubbles: true, button: 2,
                    clientX: r.left + s.x, clientY: r.top + s.y };
                cv.dispatchEvent(new MouseEvent('mousedown', base));
                cv.dispatchEvent(new MouseEvent('contextmenu', base));
                return { ok: true, x: s.x, y: s.y }; })()`);
            // clickItem - 点菜单项，**没有这一项时返回 false 而不是抛异常**：
            // 实现前那次 RED 必须跑完并逐条记 FAIL，不能因为 .click() 落到
            // null 上让整轮 ERROR 中断（那样后面什么都没验到）。
            const clickItem = (act) => js(win, `(() => {
                const b = document.querySelector(
                    '.pop button[data-datum-act="${act}"]');
                if (!b) return false;
                b.click(); return true; })()`);

            // ① 缺 relAlt 的机：置灰并说明原因，不用 0 顶替
            const rc4 = await rightClick2d(4);
            const items4 = await menuItems();
            const setItem4 = items4.find((i) => i.act === 'set');
            check('the datum action is disabled when the aircraft reports no '
                + 'relative altitude',
                !!rc4.ok && !!setItem4 && setItem4.disabled === true
                    && setItem4.text.includes('未报相对高度'),
                JSON.stringify({ rc4, items4 }));
            // ①′ Item B —— 置灰必须是**看得见的**置灰（spec §3.2）。只设
            // disabled 属性而样式不上，操作员看到的禁用行会与可用行一样，
            // 鼠标划过时甚至更亮。同一张菜单里的可用项（二维视图总带
            // 「在此设置原点」）就是现成的对照：按计算样式比具体属性值，
            // 只看 CSS 与布局，不碰任何三维场景。
            const originItem4 = items4.find((i) => i.act === 'origin');
            check('the disabled datum action is visibly greyed out',
                !!setItem4 && setItem4.disabled === true
                    && !!originItem4 && originItem4.disabled === false
                    && setItem4.opacity === '0.5'
                    && setItem4.cursor === 'not-allowed'
                    && originItem4.opacity === '1'
                    && originItem4.cursor === 'pointer'
                    && setItem4.opacity !== originItem4.opacity,
                JSON.stringify({ disabled: setItem4, enabled: originItem4 }));
            await closePop();

            // ② 右键真机：给出该机三个数 + 定位类型；此时还没有基准面，
            //    所以菜单里不该有「清除基准面」
            const rc1 = await rightClick2d(1);
            const items1 = await menuItems();
            const setItem = items1.find((i) => i.act === 'set');
            check('right-clicking an aircraft offers the datum action',
                !!rc1.ok && !!setItem && setItem.disabled === false
                    && items1.some((i) => i.act === 'origin')
                    && !items1.some((i) => i.act === 'clear'),
                JSON.stringify({ rc1, items1 }));
            check('the datum action shows the aircraft numbers and fix type',
                !!setItem && setItem.text.includes('620.00')
                    && setItem.text.includes('5.00')
                    && setItem.text.includes('615.00')
                    && setItem.text.includes('RTK 固定'),
                setItem ? setItem.text : 'no item');

            // ③ 点击后落盘：amsl + 来源（sysid 与当时的原始读数）
            const setOK = await clickItem('set');
            for (let i = 0; i < 25; i++) {
                const o = settings.load().display.planeOrigin;
                if (o && o.amsl === 615) break;
                await sleep(100);
            }
            // 名字与上文第 522 行的 `const saved`（组 1 的 sysids）不同：整个
            // try 块是同一层作用域，重名会让整份驱动在解析期就 SyntaxError。
            const savedDatum = settings.load().display.planeOrigin;
            check('the datum action writes the ground elevation and its '
                + 'provenance to settings',
                setOK === true && !!savedDatum && savedDatum.amsl === 615
                    && !!savedDatum.amslFrom
                    && savedDatum.amslFrom.sysid === 1
                    && savedDatum.amslFrom.alt === 620
                    && savedDatum.amslFrom.relAlt === 5,
                JSON.stringify({ setOK, saved: savedDatum }));

            // ④ 有基准面时菜单出现「清除基准面」，点了就消失（水平原点不动）
            await rightClick2d(1);
            const itemsWithClear = await menuItems();
            check('a stored datum offers the clear action',
                itemsWithClear.some((i) => i.act === 'clear'),
                JSON.stringify(itemsWithClear));
            const clearOK = await clickItem('clear');
            for (let i = 0; i < 25; i++) {
                const o = settings.load().display.planeOrigin;
                if (o && o.amsl === undefined) break;
                await sleep(100);
            }
            const afterClear = settings.load().display.planeOrigin;
            check('clearing the datum removes it from the settings',
                clearOK === true && !!afterClear
                    && afterClear.amsl === undefined
                    && afterClear.lat === -35.353261,
                JSON.stringify({ clearOK, afterClear }));

            // ⑤ 三维里右键真机打开同一张菜单（无 WebGL 时记 FAIL，不中断）
            await switchView('three3d');
            // 第 4 架机是本段之前才交给 manager 的：进入三维后 draw() 还要按
            // 新机队跑过一帧，取景才落定。早于这一帧取样时，
            // screenPointForSysid 会把还没进新取景的标记判成「不在视锥内」
            // 返回空，而同一个调用 22 ms 之后就正常（实测 2/4 次因此假红）。
            // 所以先有界地等 debugState().counts.fleet 连续两遍不变、且投影
            // 可用，再在同一次调用里派发事件：投影与派发之间没有时间差，取景
            // 即便还在动，点到的也是此刻这个标记。机队本已就绪时只多一次
            // 采样。超时仍按原来的方式记 FAIL，不抛异常、不中断本轮。
            let pick3 = { ok: false, why: 'marker not in view' };
            let fleetSettled = null;
            const t3d = Date.now();
            for (;;) {
                pick3 = await js(win, `(async () => {
                    const m = await import('./views/three3d.js');
                    const d = m._debug();
                    if (!d.scene) {
                        return { ok: false, why: 'no scene (no WebGL)' };
                    }
                    const fleet = (m.debugState().counts || {}).fleet;
                    const p = m.screenPointForSysid(1);
                    if (!p) {
                        return { ok: false, why: 'marker not in view', fleet };
                    }
                    if (fleet !== ${JSON.stringify(fleetSettled)}) {
                        return { ok: false, why: 'scene not settled', fleet };
                    }
                    const cv = document.getElementById('three');
                    const r = cv.getBoundingClientRect();
                    const base = { bubbles: true, button: 2,
                        clientX: r.left + p.x, clientY: r.top + p.y };
                    cv.dispatchEvent(new MouseEvent('mousedown', base));
                    cv.dispatchEvent(new MouseEvent('contextmenu', base));
                    return { ok: true, p, fleet }; })()`);
                // 无 WebGL 时没有场景可等：立刻记 FAIL，不进重试
                if (pick3.ok || pick3.why === 'no scene (no WebGL)') break;
                fleetSettled = pick3.fleet;
                if (Date.now() - t3d > 2000) break;
                await sleep(40);
            }
            const items3d = await menuItems();
            check('a 3D right-click on an aircraft opens the same menu',
                !!pick3.ok && items3d.some((i) => i.act === 'set'),
                JSON.stringify({ pick3, items3d }));
            await closePop();
            await switchView('plane2d');

            // ---- 基准面五态：视图按解析结果画，并说明来源 ------------- //
            // 接在上一段之后：此时基准面已清除、固件值仍是 0（未设置），机队
            // 可推算 600 m。
            const datumStateNow = () => js(win, `(async () => {
                const m = await import('./views/three3d.js');
                return m.debugState().datum; })()`);

            // ① 操作员指定 615 m：必须报 manual（既不是固件的 known，也不是
            //    推算的 derived）。这一条不需要 WebGL。
            await rightClick2d(1);
            const setOK2 = await clickItem('set');
            await sleep(400);
            check('an operator datum is reported as manual',
                setOK2 === true && (await datumStateNow()) === 'manual',
                `${setOK2} ${await datumStateNow()}`);

            // ② 网格平面落在操作员指定的 615，而不是推算的 600（两者可区分，
            //    见上一段的取样注释）
            await switchView('three3d');
            await sleep(300);          // 等这次进入三维的 resize/栅格重建落地
            const gridManual = await js(win, `(async () => {
                const m = await import('./views/three3d.js');
                const d = m._debug();
                if (!d.scene || !d.scene._grid) {
                    return { ok: false, why: 'no scene (no WebGL)' };
                }
                return { ok: true, z: d.scene._grid.position.z }; })()`);
            check('the 3D grid sits on the operator datum',
                !!(gridManual && gridManual.ok)
                    && Math.abs(gridManual.z - 615) < 1,
                JSON.stringify(gridManual));

            // ③ 机上基准 608 与操作员的 615 差 7 m：飞机是按固件值飞的，必须
            //    持续提示（不是一次性 toast，也不阻断操作）
            for (const s of [1, 2, 3, 4]) {
                M3.onParamValue(s, 'SHOW_ORIGIN_AMSL', 608000, now3);
            }
            await sleep(500);
            check('a manual datum that disagrees with the fleet is called out',
                await js(win, `(() => {
                    const n = document.getElementById('three-note');
                    return !!n && !n.classList.contains('hidden')
                        && n.textContent.includes('不一致')
                        && n.textContent.includes('7.0')
                        && n.dataset.datumWarn === 'manual-differs'; })()`),
                await js(win, `document.getElementById('three-note')
                    .textContent`));

            // ④ 固件值回 0 + 清除手动值 -> 回到推算基准 600；网格必须跟着走
            //    （615 -> 600 两个值可区分，见上一段的取样注释）
            for (const s of [1, 2, 3, 4]) {
                M3.onParamValue(s, 'SHOW_ORIGIN_AMSL', 0, now3);
            }
            await switchView('plane2d');
            await rightClick2d(1);
            const clearOK2 = await clickItem('clear');
            await sleep(400);
            // setOK2/clearOK2 一起判：没有它们，RED 那轮（基准面从未设上）
            // 会因为"本来就是 derived"而假绿。
            check('clearing the operator datum falls back to the derived one',
                setOK2 === true && clearOK2 === true
                    && (await datumStateNow()) === 'derived',
                `${setOK2} ${clearOK2} ${await datumStateNow()}`);
            await switchView('three3d');
            await sleep(300);          // 同上：栅格重建落在这之后的帧里
            const gridDerived = await js(win, `(async () => {
                const m = await import('./views/three3d.js');
                const d = m._debug();
                if (!d.scene || !d.scene._grid) {
                    return { ok: false, why: 'no scene (no WebGL)' };
                }
                return { ok: true, z: d.scene._grid.position.z }; })()`);
            check('the grid follows the datum back to the derived one',
                setOK2 === true && clearOK2 === true
                    && !!(gridDerived && gridDerived.ok)
                    && Math.abs(gridDerived.z - 600) < 1,
                JSON.stringify(gridDerived));
            await switchView('plane2d');

            const failed = results.filter((r) => !r.pass);
            console.log(`\nui_drive: ${results.length - failed.length}/${results.length} passed`);
            if (failed.length) exitCode = 1;
        } catch (e) {
            console.error('ui_drive ERROR:', e && e.stack ? e.stack : e);
            exitCode = 1;
        } finally {
            clearTimeout(watchdog);
            try { fs.rmSync(userData, { recursive: true, force: true }); } catch (_) {}
            app.exit(exitCode);
        }
    });
}

const isDirectRun = require.main === module
    || (process.versions.electron && process.argv[1]
        && (path.resolve(process.argv[1]) === __filename
            || process.argv[1].endsWith('ui_drive.js')));
if (isDirectRun) {
    main();
}

module.exports = { main, results };
