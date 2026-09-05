#!/usr/bin/env electron
// shots - capture the v2 UI at representative states for the visual
// walkthrough: points view, vehicle modal (详情/调试 tabs), settings
// modal, readiness modal, plus amber/magenta theme variants.
//   electron tools/shots.js --no-sandbox ... (out via UI_SHOTS_DIR)
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const outDir = process.env.UI_SHOTS_DIR || path.join(os.tmpdir(), 'gcs-shots');
const { ShowGcsApp, registerIpc } = require('../main.js');
const settings = require('../settings.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function js(win, code) { return win.webContents.executeJavaScript(code, true); }
async function waitFor(win, code, ms = 8000) {
    const t0 = Date.now();
    for (;;) {
        if (await js(win, code)) return true;
        if (Date.now() - t0 > ms) throw new Error('timeout ' + code);
        await sleep(120);
    }
}
async function shot(win, f) {
    const img = await win.webContents.capturePage();
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, f), img.toPNG());
    console.log('shot ' + f);
}

function seedFleet(inst) {
    const now = Date.now();
    const M = inst.manager;
    M.addVehicle(1, 'Unit-1');
    M.onHeartbeat(1, false, 31, now);
    M.onStatus(1, { packetType: 7, flags: 7, loaded: true, startSet: true,
        authorized: true, stageNum: 4, stageName: 'performing',
        startTowSec: 1000, durationMs: 60000 }, now);
    M.onTelemetry(1, { roll: 0.02, pitch: -0.01, battVolt: 4.05, battPct: 88,
        rssi: 87, gpsFix: 3, health: { ekf: true, gps: true, mag: true } }, now);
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

app.whenReady().then(async () => {
    const userData = path.join(os.tmpdir(), 'gcs-shots-' + process.pid);
    app.setPath('userData', userData);
    process.env.SHOW_GCS_CONFIG = path.join(userData, 'cfg.json');
    const inst = new ShowGcsApp({ ports: [], tcpAddrs: [] });
    registerIpc(inst);
    inst.start();
    const win = new BrowserWindow({ show: false, width: 1280, height: 800,
        webPreferences: {
            preload: path.join(__dirname, '..', 'preload.js'),
            contextIsolation: true, nodeIntegration: false, offscreen: true } });
    await win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
    await waitFor(win, '!!document.getElementById("r-online")');
    seedFleet(inst);
    inst.logEvent(1, 'error', 'SHOW 模式进入 performing（测试事件）');
    inst.logEvent(2, 'warn', 'Unit-2 心跳超时 4s');
    await waitFor(win, `document.getElementById('r-online').textContent === '3'`);
    await sleep(1500);

    await shot(win, '1-points-console.png');

    // marquee select all three (selection feedback)
    await js(win, `(() => { const cv = document.getElementById('points');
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
        const A = pt(0), B = pt(2);
        cv.dispatchEvent(new MouseEvent('mousedown',
            { bubbles: true, button: 0, clientX: r.left + A.x,
              clientY: r.top + A.y }));
        window.dispatchEvent(new MouseEvent('mousemove',
            { bubbles: true, clientX: r.left + B.x, clientY: r.top + B.y }));
        window.dispatchEvent(new MouseEvent('mouseup',
            { bubbles: true, clientX: r.left + B.x, clientY: r.top + B.y }));
        return true; })()`);
    await new Promise((r) => setTimeout(r, 400));
    await shot(win, '9-marquee-selected.png');
    await js(win, `document.dispatchEvent(new KeyboardEvent('keydown',
        { key: 'Escape', bubbles: true }))`);
    await new Promise((r) => setTimeout(r, 300));

    // vehicle modal: detail tab
    await js(win, `(() => { const cv = document.getElementById('points');
        const r = cv.getBoundingClientRect();
        const w = cv.clientWidth, h = cv.clientHeight;
        const PAD = 12, CELL = 42, n = 3;
        const iw = Math.max(10, w - PAD * 2), ih = Math.max(10, h - PAD * 2);
        const cols = Math.max(1, Math.floor(iw / CELL));
        const rows = Math.max(1, Math.ceil(n / cols));
        let cell = Math.min(CELL, Math.floor(iw / cols));
        if (rows * cell > ih) cell = Math.max(3, Math.min(cell,
            Math.floor(ih / rows)));
        const base = { bubbles: true, button: 0,
            clientX: r.left + PAD + cell / 2,
            clientY: r.top + PAD + cell / 2 };
        cv.dispatchEvent(new MouseEvent('mousedown', base));
        cv.dispatchEvent(new MouseEvent('mouseup', base));
        cv.dispatchEvent(new MouseEvent('click', base)); return true; })()`);
    await waitFor(win, `!!document.querySelector('#modal-root .tabbar')`);
    await waitFor(win, `!!document.querySelector('#v-detail')`);
    await shot(win, '2-vehicle-detail.png');
    // debug tab
    await js(win, `document.querySelector('#modal-root [data-tab="debug"]').click()`);
    await waitFor(win, '!!document.getElementById("dbg-cal-gyro")');
    await shot(win, '3-vehicle-debug.png');
    await js(win, `document.querySelector('#modal-root .head-actions .btn').click()`);
    await waitFor(win, `!document.querySelector('#modal-root .modal-overlay')`);

    // settings modal
    await js(win, `document.getElementById('b-settings').click()`);
    await waitFor(win, `document.querySelectorAll('#group-editor button[data-group]').length === 10`);
    await shot(win, '4-settings.png');
    // right-click rename popover
    await js(win, `(() => { const b = document.querySelector(
        '#group-editor button[data-group="1"]');
        b.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
        return true; })()`);
    await waitFor(win, '!!document.querySelector(".pop input")');
    await shot(win, '4b-rename-popover.png');
    await js(win, `document.querySelector('.pop input').value = 'waveA';
        document.querySelector('.pop input').dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
    await new Promise((r) => setTimeout(r, 300));
    await shot(win, '4c-group-named.png');
    await js(win, `document.querySelector('#modal-root .head-actions .btn').click()`);
    await waitFor(win, `!document.querySelector('#modal-root .modal-overlay')`);

    // readiness modal
    await js(win, `document.getElementById('b-ready').click()`);
    await waitFor(win,
        `document.querySelectorAll('#ready-table tbody tr').length === 3`);
    await shot(win, '5-readiness.png');
    // sorted by 电量 desc
    await js(win, `document.querySelector(
        '#ready-table th[data-key="volt"]').click()`);
    await js(win, `document.querySelector(
        '#ready-table th[data-key="volt"]').click()`);
    await new Promise((r) => setTimeout(r, 400));
    await shot(win, '5b-readiness-sorted.png');
    await js(win, `document.querySelector('#modal-root .head-actions .btn').click()`);
    await waitFor(win, `!document.querySelector('#modal-root .modal-overlay')`);

    // theme variants (points + log)
    for (const [name, file] of [['amber', '6-theme-amber.png'],
        ['magenta', '7-theme-magenta.png'],
        ['light-day', '10-theme-light-day.png'],
        ['light-paper', '11-theme-light-paper.png'],
        ['light-frost', '12-theme-light-frost.png']]) {
        await js(win, `(() => { const d = document.documentElement;
            d.dataset.theme = '${name}'; return true; })()`);
        await sleep(300);
        await shot(win, file);
    }
    console.log('shots dir: ' + outDir);
    app.exit(0);
}).catch((e) => { console.error('ERR', e && e.stack || e); app.exit(1); });
