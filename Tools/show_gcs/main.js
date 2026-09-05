// main - ShowGCS main process.  Owns the message pipeline (UDP
// collector / TCP sources -> FleetManager -> snapshots) and the command
// bus, and serves the renderer over IPC.  Run with a system Electron:
//   electron . --ports 14650 [--tcp 127.0.0.1:5760]
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const { FleetManager } = require('./fleet/manager.js');
const { CommandBus } = require('./fleet/commands.js');
const { UdpCollector } = require('./link/udp_collector.js');
const { TcpSource } = require('./link/tcp_source.js');
const { makeHandler } = require('./link/fleet_link.js');
const { snapshot, vehicleDetail } = require('./main_snapshot.js');

const SNAPSHOT_MS = 200;

function parseArgs(argv) {
    const ports = [];
    const tcpAddrs = [];
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--ports' && argv[i + 1]) {
            for (const p of argv[i + 1].split(',')) ports.push(Number(p));
        } else if (argv[i] === '--tcp' && argv[i + 1]) {
            tcpAddrs.push(argv[i + 1]);
        }
    }
    return { ports, tcpAddrs };
}

// sendForSysid - route one command message to a vehicle.  UDP vehicles
// register a per-sysid handler in the collector on first frame; TCP
// vehicles are TcpSource objects keyed by sysid.
function resolveTarget(collector, tcpBySysid, sysid) {
    const udp = collector.source(sysid);
    return (udp && udp.handler) ? udp.handler : tcpBySysid.get(sysid);
}

function makeSendForSysid(collector, tcpBySysid) {
    return (sysid, msg) => {
        const target = resolveTarget(collector, tcpBySysid, sysid);
        if (!target) return;
        if (msg.user1) target.sendUser1(...msg.user1);
        if (msg.setMode) target.sendSetMode(msg.setMode);
    };
}

class ShowGcsApp {
    constructor({ ports, tcpAddrs }) {
        this.manager = new FleetManager();
        this._events = [];
        this.tcpBySysid = new Map();

        // command bus first; its send fn resolves targets lazily
        this.bus = null;
        const sendForSysid = () => {
            // lazily resolve to avoid init-order issues
        };
        void sendForSysid;

        // collector
        const onAck = (sysid, result) => {
            if (this.bus) this.bus.ack(sysid);
            this.logEvent(sysid, result === 0 ? 'none' : 'warn',
                `命令回执 sys${sysid} result=${result}`);
        };
        this.collector = new UdpCollector(this.manager,
            (mgr, send, sysid) =>
                makeHandler(mgr, send, { onAck, sysid }));
        for (const p of ports) this.collector.attach(p);

        // TCP sources (SITL local validation, sysid 1)
        this.tcpSources = [];
        for (const addr of tcpAddrs) {
            const [host, port] = addr.split(':');
            const src = new TcpSource(host, Number(port), this.manager, addr);
            src.connect();
            this.tcpSources.push(src);
            this.tcpBySysid.set(1, src);
        }

        this.bus = new CommandBus(this.manager,
            makeSendForSysid(this.collector, this.tcpBySysid));
        this._snapshotTimer = null;
    }

    start() {
        this._snapshotTimer = setInterval(() => this._pushSnapshot(),
                                          SNAPSHOT_MS);
        // alert derivation ticks on wall time
        setInterval(() => {
            const dirty = this.manager.refreshDerived(Date.now());
            if (dirty.length) this._pushSnapshot();
        }, 1000);
        // ground heartbeat to every UDP source: SITL udpclient links
        // only start streaming while a GCS is talking to them
        setInterval(() => {
            for (const src of this.collector.all().values()) {
                if (src.handler) src.handler.sendHeartbeat();
            }
        }, 1000);
    }

    _pushSnapshot() {
        this.manager.refreshDerived(Date.now());
        const snap = snapshot(this.manager);
        for (const win of BrowserWindow.getAllWindows()) {
            win.webContents.send('fleet:snapshot', snap);
        }
    }

    logEvent(sysid, level, text) {
        this._events.unshift({ ts: Date.now(), sysid, level, text });
        if (this._events.length > 200) this._events.pop();
        for (const win of BrowserWindow.getAllWindows()) {
            win.webContents.send('fleet:event', this._events[0]);
        }
    }
}

let appInst = null;

function createWindow() {
    const win = new BrowserWindow({
        width: 1280,
        height: 800,
        backgroundColor: '#F2F5F9',
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
        },
    });
    win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
    return win;
}

// registerIpc - wire renderer-facing IPC handlers to an app instance.
// Separated from app startup so automated harnesses can drive a
// ShowGcsApp with the same handlers (no hidden duplication).
function registerIpc(inst) {
ipcMain.handle('cmd:run', (e, op) => {
    if (inst.bus) inst.bus.run(op);
    return { ok: true };
});
ipcMain.handle('fleet:detail', (e, sysid) => {
    const v = inst.manager.vehicle(sysid);
    return v ? vehicleDetail(v) : null;
});
ipcMain.handle('fleet:summary', () => {
    const snap = snapshot(inst.manager);
    const counts = { online: 0, warn: 0, error: 0 };
    for (const v of snap.vehicles) {
        if (v.alert === 'error') counts.error++;
        else if (v.alert === 'warn') counts.warn++;
        else counts.online++;
    }
    return { ...counts, total: snap.vehicles.length, ts: snap.ts };
});
ipcMain.handle('filter:apply', (_e, query) => {
    const { parseQuery, matchAll } = require('./fleet/filters.js');
    const trimmed = (query || '').trim();
    if (!trimmed) return null;
    return matchAll(inst.manager.vehicles(), parseQuery(trimmed));
});
const { load: loadSettings, save: saveSettings } = require('./settings.js');
ipcMain.handle('groups:list', () => loadSettings().groups);
ipcMain.handle('groups:update', (_e, n, patch) => {
    const cfg = loadSettings();
    const g = cfg.groups[String(n)];
    if (!g) return { ok: false };
    if (patch.name !== undefined) g.name = patch.name;
    if (patch.sysids !== undefined) g.sysids = patch.sysids;
    return { ok: saveSettings(cfg) };
});
ipcMain.handle('groups:get', (_e, n) => {
    const g = loadSettings().groups[String(n)];
    return g ? g.sysids : [];
});
// debug ops (near-field panel, spec 5.0b): run one semantic action for
// one vehicle, or broadcast the telemetry subscription on/off.
const { actionToOps } = require('./link/debug_cmds.js');
ipcMain.handle('debug:run', (_e, sysid, action, args) => {
    const target = resolveTarget(inst.collector, inst.tcpBySysid, sysid);
    if (!target || !action) return { ok: false };
    try {
        for (const op of actionToOps(action, args || {})) target.run(op);
        return { ok: true };
    } catch (err) {
        return { ok: false, error: String(err && err.message || err) };
    }
});
ipcMain.handle('debug:subscribe', (_e, mode) => {
    let targets = 0;
    for (const sysid of inst.manager.vehicles().keys()) {
        const t = resolveTarget(inst.collector, inst.tcpBySysid, sysid);
        if (!t) continue;
        for (const op of actionToOps('subscribe', { on: mode === 'on' })) {
            t.run(op);
        }
        targets++;
    }
    return { ok: true, targets };
});
const { fleetReadiness } = require('./fleet/readiness.js');
ipcMain.handle('fleet:readiness', () => {
    const r = fleetReadiness(inst.manager.vehicles());
    return { ...r, ts: Date.now() };
});
}

function main() {
app.whenReady().then(() => {
    const args = parseArgs(process.argv);
    appInst = new ShowGcsApp(args);
    appInst.start();
    registerIpc(appInst);
    createWindow();

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
});

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
});
}

if (require.main === module) {
    main();
}

module.exports = { ShowGcsApp, parseArgs, snapshot, registerIpc };
