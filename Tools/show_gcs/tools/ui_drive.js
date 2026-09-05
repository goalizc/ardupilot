#!/usr/bin/env electron
// ui_drive - hidden-window UI regression driver for the ShowGCS
// renderer.  Boots the real app (ShowGCSApp + registerIpc + renderer),
// injects a synthetic 3-vehicle fleet straight into the FleetManager,
// and asserts UI behaviour end to end (top-bar readouts, canvas
// click-to-detail, view switching, filter presets/advanced query,
// Ctrl+group save/switch, settings rename, event stream, disabled
// states).  Every UI change must keep this file green; add an
// assertion here before touching the UI for a new interaction.
//
// Usage:  /usr/bin/electron tools/ui_drive.js --no-sandbox
//   (add UI_DRIVE_SHOT=/path/out.png to also capture a screenshot)
//
// The driver writes settings through SHOW_GCS_CONFIG to an isolated
// per-run config file, never the operator's real one.
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const userData = path.join(os.tmpdir(), `show-gcs-ui-drive-${process.pid}`);
app.setPath('userData', userData);
process.env.SHOW_GCS_CONFIG = path.join(userData, 'config.json');

const { ShowGcsApp, registerIpc } = require('../main.js');
const settings = require('../settings.js');

// ------------------------------------------------------------------ //
// tiny assertion harness
const results = [];
function check(name, pass, detail) {
    results.push({ name, pass, detail });
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function js(win, code) {
    const v = await win.webContents.executeJavaScript(code, true);
    return v;
}

// waitFor - poll a JS expression until truthy or timeout (ms).
async function waitFor(win, code, timeoutMs = 4000, label = '') {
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

// clickGrid - dispatch a real click (optionally ctrl) at the canvas
// cell of the idx-th visible vehicle in a grid of n vehicles.  The
// layout math mirrors renderer views/points (gridDims + centering),
// so the click lands on the vehicle regardless of implementation.
async function clickGrid(win, n, idx, ctrl = false) {
    await js(win, `(() => {
        const cv = document.getElementById('points');
        const w = cv.clientWidth || 300, h = cv.clientHeight || 200;
        const cols = Math.max(1, Math.min(Math.ceil(Math.sqrt(${n} * (w / h))), ${n}));
        const rows = Math.max(1, Math.ceil(${n} / cols));
        const r = cv.getBoundingClientRect();
        const col = ${idx} % cols, row = Math.floor(${idx} / cols);
        const x = (col + 0.5) * (w / cols);
        const y = (row + 0.5) * (h / rows);
        cv.dispatchEvent(new MouseEvent('click', {
            clientX: r.left + x, clientY: r.top + y,
            bubbles: true, ctrlKey: ${ctrl}, metaKey: ${ctrl},
        }));
        return true;
    })()`);
}

// clickCell - single/fleet click with the default full-fleet count.
async function clickCell(win, idx, { ctrl = false, n = 3 } = {}) {
    await clickGrid(win, n, idx, ctrl);
}

// centerClick - click the middle of the canvas (single visible vehicle).
async function centerClick(win) {
    await js(win, `(() => {
        const cv = document.getElementById('points');
        const r = cv.getBoundingClientRect();
        cv.dispatchEvent(new MouseEvent('click', {
            clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
            bubbles: true,
        }));
        return true;
    })()`);
}

async function clickRow(win, idx) {
    await js(win, `(() => {
        const cv = document.getElementById('points');
        const h = cv.clientHeight || 200;
        const rowH = Math.max(22, h / 3);
        const r = cv.getBoundingClientRect();
        const y = (${idx} + 0.5) * rowH;
        cv.dispatchEvent(new MouseEvent('click', {
            clientX: r.left + 100, clientY: r.top + y, bubbles: true,
        }));
        return true;
    })()`);
}

function keydown(win, key, ctrl = false) {
    return js(win, `(() => { document.dispatchEvent(new KeyboardEvent(
        'keydown', { key: ${JSON.stringify(key)}, ctrlKey: ${ctrl}, bubbles: true }));
        return true; })()`);
}

// read helpers ------------------------------------------------------ //
function shown(sel) {
    return `(() => { const el = document.querySelector(${JSON.stringify(sel)});
        return !!el && getComputedStyle(el).display !== 'none'; })()`;
}
function textOf(sel) {
    return `(() => { const el = document.querySelector(${JSON.stringify(sel)});
        return el ? el.textContent : null; })()`;
}
function valueOf(sel) {
    return `(() => { const el = document.querySelector(${JSON.stringify(sel)});
        return el ? el.value : null; })()`;
}
function disabledOf(sel) {
    return `(() => { const el = document.querySelector(${JSON.stringify(sel)});
        return !!el && el.disabled; })()`;
}
function hasClass(sel, cls) {
    return `(() => { const el = document.querySelector(${JSON.stringify(sel)});
        return !!el && el.classList.contains(${JSON.stringify(cls)}); })()`;
}

// ------------------------------------------------------------------ //
// synthetic fleet: 3 vehicles with distinct derived states
function seedFleet(inst) {
    const now = Date.now();
    const M = inst.manager;
    M.addVehicle(1, 'Unit-1');
    M.onHeartbeat(1, true, 31, now);
    M.onStatus(1, {
        packetType: 7, flags: 7, loaded: true, startSet: true,
        authorized: true, stageNum: 4, stageName: 'performing',
        startTowSec: 1000, durationMs: 60000,
    }, now);
    M.onTelemetry(1, {
        battVolt: 4.0, battPct: 80, rssi: 90, gpsFix: 3,
        health: { ekf: true, gps: true, mag: true },
    }, now);

    M.addVehicle(2, 'Unit-2');
    M.onHeartbeat(2, false, 0, now - 4000);            // stale -> warn
    M.onStatus(2, {
        packetType: 7, flags: 0, loaded: false, startSet: false,
        authorized: false, stageNum: 2, stageName: 'waiting',
        startTowSec: 0, durationMs: 60000,
    }, now - 4000);
    M.onTelemetry(2, {
        battVolt: 3.55, battPct: 12, rssi: 30, gpsFix: 0,
        health: { ekf: true, gps: false, mag: true },
    }, now - 4000);

    M.addVehicle(3, 'Unit-3');
    M.onHeartbeat(3, false, 31, now);
    M.onStatus(3, {
        packetType: 7, flags: 1, loaded: true, startSet: false,
        authorized: false, stageNum: 9, stageName: 'error',
        startTowSec: 0, durationMs: 0,
    }, now);
    M.onTelemetry(3, { battVolt: 3.9, rssi: 85, health: {} }, now);
}

async function resetGroups() {
    // deterministic starting point: defaults in the isolated file
    const groups = {};
    for (let i = 1; i <= 9; i++) groups[String(i)] = { name: `组 ${i}`, sysids: [] };
    settings.save({ groups, display: {} });
}

function main() {
    app.whenReady().then(async () => {
        let exitCode = 0;
        const watchdog = setTimeout(() => {
            console.error('ui_drive watchdog: overall timeout');
            app.exit(1);
        }, 45000);

        const inst = new ShowGcsApp({ ports: [], tcpAddrs: [] });
        registerIpc(inst);
        inst.start();
        const win = new BrowserWindow({
            show: false, width: 1280, height: 800,
            webPreferences: {
                preload: path.join(__dirname, '..', 'preload.js'),
                contextIsolation: true,
                nodeIntegration: false,
                offscreen: true,
            },
        });
        await win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

        try {
            // ---- boot + disabled states (no fleet yet) ----
            await waitFor(win, '!!document.getElementById("r-online")', 6000,
                'renderer boot');
            check('renderer boots with all DOM hooks', await js(win, `(() => {
                const ids = ['r-online','r-alert','r-linkage','links','selcount',
                    'b-ready','b-auth','b-start','b-estop','b-settings',
                    'fpreset','query','viewmode','points','detail','events',
                    'settings','group-editor','emptystate',
                    'debug','b-debug','b-debug-close','debug-body',
                    'readiness','b-ready-close','b-ready-refresh','b-ready-sub',
                    'ready-table','ready-summary'];
                return ids.every((id) => document.getElementById(id));
            })()`), 'core ids present');
            check('action buttons disabled while offline',
                await js(win, `(() => ['b-ready','b-auth','b-start','b-estop']
                    .every((id) => document.getElementById(id).disabled))()`));

            // ---- inject fleet, readouts, buttons enable ----
            seedFleet(inst);
            resetGroups();
            await waitFor(win, `${textOf('#r-online')} === '3'`, 6000,
                'online readout');
            check('online readout counts 3', true, 'r-online=3');
            check('alert readout counts warn+error',
                await js(win, `${textOf('#r-alert')} === '2'`),
                `r-alert=${await js(win, textOf('#r-alert'))}`);
            check('linkage readout shows an age',
                await js(win, `${textOf('#r-linkage')} !== '-'`),
                await js(win, textOf('#r-linkage')));
            check('status line shows fleet online',
                await js(win, `${textOf('#links')}.includes('编队在线 3')`));
            check('action buttons enabled when online',
                await js(win, `(() => ['b-ready','b-auth','b-start','b-estop']
                    .every((id) => !document.getElementById(id).disabled))()`));

            // ---- event stream ----
            inst.logEvent(1, 'error', 'ui-drive probe event');
            await waitFor(win, `${textOf('#events')}.includes('ui-drive probe event')`,
                4000, 'event stream');
            check('event stream receives main-process events', true);

            // ---- points click opens the detail card ----
            await clickCell(win, 0);
            await waitFor(win, shown('#detail'), 4000, 'detail opens');
            check('clicking a point opens the detail card', true);
            check('detail shows the picked vehicle',
                await js(win, `${textOf('#detail')}.includes('Unit-1')
                    && ${textOf('#detail')}.includes('sys1')`));
            // detail shows real status/telemetry data
            check('detail shows stage + telemetry',
                await js(win, `${textOf('#detail')}.includes('performing')
                    && ${textOf('#detail')}.includes('4.00')`));

            // ---- ✕ / Esc close ----
            await js(win, `document.getElementById('b-detail-close').click()`);
            await waitFor(win, `!(${shown('#detail')})`, 4000, 'detail closes');
            check('✕ closes the detail card', true);

            // ---- timeline view + row select ----
            await js(win, `document.querySelector('#viewmode [data-vm="timeline"]').click()`);
            await waitFor(win, hasClass('#viewmode [data-vm="timeline"]', 'active'),
                3000, 'timeline active');
            check('view switch to timeline highlights the button', true);
            await clickRow(win, 1);
            await waitFor(win, shown('#detail'), 4000, 'timeline detail');
            check('timeline row click opens the detail card',
                await js(win, `${textOf('#detail')}.includes('Unit-2')`));
            await keydown(win, 'Escape');
            await waitFor(win, `!(${shown('#detail')})`, 4000, 'esc closes');
            check('Esc closes the detail card', true);

            // ---- back to points: ctrl multi-select + group save ----
            await js(win, `document.querySelector('#viewmode [data-vm="points"]').click()`);
            await waitFor(win, hasClass('#viewmode [data-vm="points"]', 'active'),
                3000, 'points active');
            await clickCell(win, 0, { ctrl: true });
            await clickCell(win, 1, { ctrl: true });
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

            // ---- digit switches the view to that group ----
            await keydown(win, '1');
            await waitFor(win, `${valueOf('#query')} === 'group:1'`, 4000,
                'group switch query');
            check('pressing 1 switches the view to group 1', true);
            await clickCell(win, 0);
            await waitFor(win, shown('#detail'), 4000, 'grouped detail');
            check('grouped view click opens a member detail',
                await js(win, `${textOf('#detail')}.includes('Unit-1')`));
            await keydown(win, 'Escape');
            await keydown(win, '0');                     // back to all
            await waitFor(win, `${valueOf('#query')} === ''`, 4000, 'back to all');

            // ---- settings: rename group 1 ----
            await js(win, `document.getElementById('b-settings').click()`);
            await waitFor(win, shown('#settings'), 3000, 'settings opens');
            check('settings opens as a visible card', true);
            await waitFor(win,
                `!!document.querySelector('#group-editor input[data-g="1"]')`,
                4000, 'group editor rows');
            await js(win, `(() => {
                const inp = document.querySelector('#group-editor input[data-g="1"]');
                inp.value = 'waveA';
                inp.dispatchEvent(new Event('change', { bubbles: true }));
                return true; })()`);
            await waitFor(win, `true`, 50);   // let IPC settle
            await waitFor(win, `(() => { const i = document
                .querySelector('#group-editor input[data-g="1"]');
                return i && i.value === 'waveA'; })()`, 3000, 'renamed locally');
            // wait for persistence
            for (let i = 0; i < 40; i++) {
                if (settings.load().groups['1'].name === 'waveA') break;
                await sleep(100);
            }
            check('settings rename persists to config',
                settings.load().groups['1'].name === 'waveA');
            await js(win, `document.getElementById('b-settings-close').click()`);
            await waitFor(win, `!(${shown('#settings')})`, 3000, 'settings closes');
            check('settings closes', true);

            // ---- preset filter dropdown ----
            await js(win, `(() => { const s = document.getElementById('fpreset');
                s.value = 'alert:error'; s.dispatchEvent(new Event('change'));
                return true; })()`);
            await waitFor(win, `${valueOf('#query')} === 'alert:error'`, 4000,
                'preset query');
            check('preset dropdown fills the advanced query', true);
            // matched view = only Unit-3; clicking cell 0 opens it
            await clickCell(win, 0);
            await waitFor(win, shown('#detail'), 4000, 'filtered detail');
            check('preset filter narrows the fleet (error only)',
                await js(win, `${textOf('#detail')}.includes('Unit-3')`));
            await keydown(win, 'Escape');

            // ---- advanced query: no match -> empty state ----
            await js(win, `(() => { const q = document.getElementById('query');
                q.value = 'id:99'; q.dispatchEvent(new KeyboardEvent('keydown',
                    { key: 'Enter', bubbles: true })); return true; })()`);
            await waitFor(win, shown('#emptystate'), 4000, 'empty state');
            check('advanced query with no match shows the empty state', true);
            // Esc in the query clears the filter
            await js(win, `(() => { const q = document.getElementById('query');
                q.dispatchEvent(new KeyboardEvent('keydown',
                    { key: 'Escape', bubbles: true })); return true; })()`);
            await waitFor(win, `!(${shown('#emptystate')})`, 4000, 'filter clear');
            check('Esc clears the filter and restores the fleet', true);

            // ---- readiness report modal (S4) ----
            await js(win, `document.getElementById('b-ready').click()`);
            await waitFor(win, shown('#readiness'), 4000, 'readiness opens');
            check('就绪报告 opens as an overlay', true);
            await waitFor(win, `document.querySelectorAll('#ready-table tbody tr')
                .length === 3`, 4000, 'readiness rows');
            check('readiness lists every vehicle',
                await js(win, `${textOf('#ready-table')}.includes('Unit-1')
                    && ${textOf('#ready-table')}.includes('Unit-3')`));
            check('readiness summary counts ready/total',
                await js(win, `${textOf('#ready-summary')}.includes('0/3')`));
            check('not-ready vehicles are marked',
                await js(win, `document.querySelectorAll(
                    '#ready-table .row-notready').length === 3`));
            await js(win, `document.getElementById('b-ready-close').click()`);
            await waitFor(win, `!(${shown('#readiness')})`, 3000, 'ready closes');
            check('✕ closes the readiness report', true);

            // ---- per-vehicle debug card (S4) ----
            await clickGrid(win, 3, 0);
            await waitFor(win, shown('#detail'), 4000, 'detail for debug');
            await js(win, `document.getElementById('b-debug').click()`);
            await waitFor(win, shown('#debug'), 3000, 'debug card opens');
            await waitFor(win,
                `!!document.getElementById('dbg-cal-gyro')`, 4000,
                'debug body rendered');
            check('调试 opens the per-vehicle debug card', true);
            check('debug card targets the selected vehicle',
                await js(win, `${textOf('#debug-target')}.includes('sys1')`));
            check('debug card has calibration/param/system controls',
                await js(win, `(() => ['dbg-cal-gyro','dbg-cal-accel',
                    'dbg-cal-baro','dbg-motor','dbg-throttle','dbg-pname',
                    'dbg-pread','dbg-arm','dbg-disarm','dbg-reboot','dbg-mode']
                    .every((id) => document.getElementById(id)))()`));
            // a debug action with no link surfaces a clear toast
            await js(win, `document.getElementById('dbg-cal-gyro').click()`);
            await waitFor(win, `${textOf('#toast')}.includes('无链路')`, 4000,
                'no-link feedback');
            check('debug action without link reports clearly', true);
            await js(win, `document.getElementById('b-debug-close').click()`);
            await waitFor(win, `!(${shown('#debug')})`, 3000, 'debug closes');
            check('✕ closes the debug card', true);
            // Esc now also closes the remaining detail card
            await keydown(win, 'Escape');
            await waitFor(win, `!(${shown('#detail')})`, 3000, 'esc detail');
            check('Esc closes the detail card after debug', true);

            // ---- screenshot (optional) ----
            const shot = process.env.UI_DRIVE_SHOT;
            if (shot) {
                const img = await win.webContents.capturePage();
                fs.mkdirSync(path.dirname(shot), { recursive: true });
                fs.writeFileSync(shot, img.toPNG());
                console.log(`shot -> ${shot}`);
            }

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

// Direct-run detection: `electron .` (package.json) runs main.js where
// require.main works, but `electron tools/ui_drive.js` loads this file
// through Electron's default app where require.main is Electron's own
// entry, so also match the script path in argv.
const isDirectRun = require.main === module
    || (process.versions.electron && process.argv[1]
        && (path.resolve(process.argv[1]) === __filename
            || process.argv[1].endsWith('ui_drive.js')));
if (isDirectRun) {
    main();
}

module.exports = { main, results };
