// shots - capture the current UI at a few representative states for
// the visual walkthrough: fleet points view, detail + debug cards,
// readiness report modal.  Synthetic fleet mirrors tools/ui_drive.js.
//   electron tools/shots.js --no-sandbox ... (out dir via UI_SHOTS_DIR)
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const outDir = process.env.UI_SHOTS_DIR
    || path.join(os.tmpdir(), 'showgcs-shots');
const { ShowGcsApp, registerIpc } = require('../main.js');
const settings = require('../settings.js');

function seedFleet(inst) {
    const now = Date.now();
    const M = inst.manager;
    const st = (s) => ({
        packetType: 7, flags: s.flags ?? 7, loaded: s.loaded ?? true,
        startSet: s.startSet ?? true, authorized: s.authorized ?? true,
        stageNum: s.stage, stageName: s.stageName, startTowSec: 1000,
        durationMs: 60000,
    });
    M.addVehicle(1, 'Unit-1');
    M.onHeartbeat(1, false, 31, now);
    M.onStatus(1, st({ stageName: 'performing', stage: 4 }), now);
    M.onTelemetry(1, { roll: 0.02, pitch: -0.01, battVolt: 4.05, battPct: 88,
        rssi: 87, gpsFix: 3, health: { ekf: true, gps: true, mag: true } }, now);
    M.vehicle(1).autopilot = { flightSw: (4 << 24) | (6 << 16) | 0 };

    M.addVehicle(2, 'Unit-2');
    M.onHeartbeat(2, false, 0, now - 4000);
    M.onStatus(2, st({ stageName: 'waiting', stage: 2, flags: 0,
        loaded: false, authorized: false, startSet: false }), now - 4000);
    M.onTelemetry(2, { battVolt: 3.55, battPct: 12, gpsFix: 0,
        health: { ekf: true, gps: false, mag: true } }, now - 4000);
    M.vehicle(2).autopilot = { flightSw: (4 << 24) | (6 << 16) | 0 };

    M.addVehicle(3, 'Unit-3');
    M.onHeartbeat(3, false, 31, now);
    M.onStatus(3, st({ stageName: 'error', stage: 9, flags: 1 }), now);
    M.onTelemetry(3, { battVolt: 3.9, rssi: 85, gpsFix: 3,
        health: { ekf: true, gps: true, mag: true } }, now);
    M.vehicle(3).autopilot = { flightSw: (4 << 24) | (4 << 16) | 0 };
}

async function shoot(win, file) {
    const img = await win.webContents.capturePage();
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, file), img.toPNG());
    console.log('shot -> ' + file);
}
function shown(sel) {
    return `(() => { const el = document.querySelector(${JSON.stringify(sel)});
        return !!el && getComputedStyle(el).display !== 'none'; })()`;
}
async function waitFor(win, code, timeoutMs = 5000) {
    const t0 = Date.now();
    for (;;) {
        const v = await win.webContents.executeJavaScript(code, true);
        if (v) return;
        if (Date.now() - t0 > timeoutMs) throw new Error('timeout ' + code);
        await new Promise((r) => setTimeout(r, 80));
    }
}
async function js(win, code) {
    return win.webContents.executeJavaScript(code, true);
}

app.whenReady().then(async () => {
    const userData = path.join(os.tmpdir(), `showgcs-shots-${process.pid}`);
    app.setPath('userData', userData);
    process.env.SHOW_GCS_CONFIG = path.join(userData, 'cfg.json');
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
    await waitFor(win, '!!document.getElementById("r-online")');

    seedFleet(inst);
    await waitFor(win, `document.getElementById('r-online').textContent === '3'`);

    await shoot(win, '1-points.png');

    // open detail (click cell 0) + debug card
    await js(win, `(() => { const cv = document.getElementById('points');
        const r = cv.getBoundingClientRect();
        const w = cv.clientWidth, h = cv.clientHeight;
        cv.dispatchEvent(new MouseEvent('click', {
            clientX: r.left + w / 6, clientY: r.top + h / 2, bubbles: true }));
        return true; })()`);
    await waitFor(win, shown('#detail'));
    await js(win, `document.getElementById('b-debug').click()`);
    await waitFor(win, '!!document.getElementById("dbg-cal-gyro")');
    await shoot(win, '2-detail-debug.png');

    // close debug + detail, open readiness report
    await js(win, `document.getElementById('b-debug-close').click()`);
    await js(win, `document.getElementById('b-detail-close').click()`);
    await js(win, `document.getElementById('b-ready').click()`);
    await waitFor(win, shown('#readiness'));
    await waitFor(win,
        `document.querySelectorAll('#ready-table tbody tr').length === 3`);
    await shoot(win, '3-readiness.png');

    console.log('shots dir: ' + outDir);
    app.exit(0);
}).catch((e) => { console.error(e); app.exit(1); });
