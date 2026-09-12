// fleet/gcs_core - ShowGCS application core, independent of Electron.
// Owns the message pipeline (UDP collector / TCP sources ->
// FleetManager -> snapshots) and the command bus, and exposes:
//   - onPush(type, payload) for frontends (Electron webContents, HTTP
//     SSE, tests) to subscribe to snapshot/event streams;
//   - actions(inst) - the full command surface the UI talks to.
// Both the Electron main (main.js) and the browser server
// (tools/gcs_server.js) are thin shells over this file.
const { FleetManager } = require('./manager.js');
const { CommandBus } = require('./commands.js');
const { UdpCollector } = require('../link/udp_collector.js');
const { TcpSource } = require('../link/tcp_source.js');
const { makeHandler } = require('../link/fleet_link.js');
const { snapshot, vehicleDetail } = require('../main_snapshot.js');

const SNAPSHOT_MS = 200;

// usableAmsl - "一个 GCS 会认的基准面"的唯一定义：有限、非 0 的 AMSL 高程。
// 排除 0 是因为固件拿它表示"未设置"（SHOW_ORIGIN_AMSL 默认 0），三维视图绝
// 不能因此画出一个没人设过的海平面基准。负值合法（海平面以下的场地）。
function usableAmsl(v) {
    return typeof v === 'number' && Number.isFinite(v) && v !== 0 ? v : null;
}

// loadPlaneOrigin - the single show-space origin from display settings.
function loadPlaneOrigin() {
    try {
        const { load } = require('../settings.js');
        const o = load().display.planeOrigin;
        if (!o || typeof o.lat !== 'number' || typeof o.lng !== 'number') {
            return null;
        }
        const out = { lat: o.lat, lng: o.lng,
            orientation: Number(o.orientation) || 0 };
        const amsl = usableAmsl(o.amsl);
        if (amsl !== null) {
            out.amsl = amsl;
            if (o.amslFrom && typeof o.amslFrom === 'object') {
                out.amslFrom = o.amslFrom;
            }
        }
        return out;
    } catch (e) { return null; }
}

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

// resolveTarget - route one message to a vehicle.  UDP vehicles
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
        this.planeOrigin = loadPlaneOrigin();
        this._events = [];
        this.tcpBySysid = new Map();
        this._pushListeners = new Set();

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

    // onPush - subscribe to frontend pushes; cb(type, payload) with
    // type 'snapshot' | 'event'.  Returns an unsubscribe fn.
    onPush(cb) {
        this._pushListeners.add(cb);
        return () => this._pushListeners.delete(cb);
    }
    _broadcast(type, payload) {
        for (const cb of this._pushListeners) cb(type, payload);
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
        this._broadcast('snapshot', snapshot(this.manager, this.planeOrigin));
    }

    logEvent(sysid, level, text) {
        this._events.unshift({ ts: Date.now(), sysid, level, text });
        if (this._events.length > 200) this._events.pop();
        this._broadcast('event', this._events[0]);
    }
}

// actions - the whole renderer-facing command surface as plain
// functions over an app instance.  Frontends (Electron IPC, HTTP API)
// map their transport onto these; nothing else may call the model.
function actions(inst) {
    return {
        cmdRun(op) {
            if (inst.bus) inst.bus.run(op);
            return { ok: true };
        },
        detail(sysid) {
            const v = inst.manager.vehicle(sysid);
            return v ? vehicleDetail(v) : null;
        },
        summary() {
            const snap = snapshot(inst.manager);
            const counts = { online: 0, warn: 0, error: 0 };
            for (const v of snap.vehicles) {
                if (v.alert === 'error') counts.error++;
                else if (v.alert === 'warn') counts.warn++;
                else counts.online++;
            }
            return { ...counts, total: snap.vehicles.length, ts: snap.ts };
        },
        applyFilter(query) {
            const { parseQuery, matchAll } = require('./filters.js');
            const trimmed = (query || '').trim();
            if (!trimmed) return null;
            return matchAll(inst.manager.vehicles(), parseQuery(trimmed));
        },
        groupsList() {
            const { load } = require('../settings.js');
            return load().groups;
        },
        groupsUpdate(n, patch) {
            const { load, save } = require('../settings.js');
            const cfg = load();
            const g = cfg.groups[String(n)];
            if (!g) return { ok: false };
            if (patch.name !== undefined) g.name = patch.name;
            if (patch.sysids !== undefined) g.sysids = patch.sysids;
            return { ok: save(cfg) };
        },
        groupsGet(n) {
            const { load } = require('../settings.js');
            const g = load().groups[String(n)];
            return g ? g.sysids : [];
        },
        // display settings (theme etc; visual v2)
        settingsGet() {
            const { load } = require('../settings.js');
            return load().display;
        },
        settingsSet(patch) {
            const { load, save } = require('../settings.js');
            const cfg = load();
            cfg.display = { ...(cfg.display || {}), ...(patch || {}) };
            return { ok: save(cfg), display: cfg.display };
        },
        debugRun(sysid, action, args) {
            const { actionToOps } = require('../link/debug_cmds.js');
            const target = resolveTarget(inst.collector, inst.tcpBySysid,
                                         sysid);
            if (!target || !action) return { ok: false };
            try {
                for (const op of actionToOps(action, args || {})) {
                    target.run(op);
                }
                return { ok: true };
            } catch (err) {
                return { ok: false,
                         error: String(err && err.message || err) };
            }
        },
        debugSubscribe(mode) {
            const { actionToOps } = require('../link/debug_cmds.js');
            let targets = 0;
            for (const sysid of inst.manager.vehicles().keys()) {
                const t = resolveTarget(inst.collector, inst.tcpBySysid,
                                        sysid);
                if (!t) continue;
                for (const op of actionToOps('subscribe',
                    { on: mode === 'on' })) {
                    t.run(op);
                }
                targets++;
            }
            return { ok: true, targets };
        },
        readiness() {
            const { fleetReadiness } = require('./readiness.js');
            const r = fleetReadiness(inst.manager.vehicles());
            return { ...r, ts: Date.now() };
        },
        // planeOriginSet - store the single show-space origin and push
        // snapshots carrying plane x/y/heading.  The VERTICAL datum (amsl,
        // set by right-clicking an aircraft) rides the same record but has
        // its own lifecycle: an ABSENT amsl means "keep" - dragging the origin
        // cross or auto-aligning must not discard the datum the operator
        // picked - and only an explicit null clears it.
        planeOriginSet(origin) {
            const { load, save } = require('../settings.js');
            const cfg = load();
            const cur = inst.planeOrigin || {};
            const has = (k) => !!origin
                && Object.prototype.hasOwnProperty.call(origin, k);
            const base = (origin && typeof origin.lat === 'number'
                && typeof origin.lng === 'number')
                ? { lat: origin.lat, lng: origin.lng,
                    orientation: Number(origin.orientation) || 0 }
                : null;
            if (base) {
                const amsl = usableAmsl(has('amsl') ? origin.amsl : cur.amsl);
                if (amsl !== null) {
                    base.amsl = amsl;
                    const from = has('amslFrom') ? origin.amslFrom
                        : cur.amslFrom;
                    if (from && typeof from === 'object') base.amslFrom = from;
                }
            }
            cfg.display = { ...(cfg.display || {}), planeOrigin: base };
            const ok = save(cfg);
            inst.planeOrigin = base;
            inst._pushSnapshot();
            return { ok, planeOrigin: base };
        },
        // screenToOrigin - convert a design-frame point (x=east, y=north in
        // metres) to a lat/lng via the current origin with planeToGPS,
        // keeping the orientation.  Only converts; the frontend saves via
        // planeOriginSet so the fleet anchoring stays in one place (see
        // renderer/core/origin.js).
        screenToOrigin(world) {
            if (!world || typeof world.x !== 'number'
                || typeof world.y !== 'number') {
                return { ok: false, reason: '无效的坐标' };
            }
            const cur = inst.planeOrigin;
            if (!cur || typeof cur.lat !== 'number'
                || typeof cur.lng !== 'number') {
                return { ok: false,
                         reason: '请先在「地面站设置」里设一个初始舞步原点' };
            }
            const { planeToGPS } = require('./geo.js');
            // world is design-frame (east, north); planeToGPS inverts it.
            const ll = planeToGPS(world.x, world.y, cur);
            return { ok: true,
                     origin: { lat: ll.lat, lng: ll.lng,
                               orientation: cur.orientation || 0 } };
        },
        // showlib:list - the currently stored show libraries.
        showlibList() {
            const { load } = require('../settings.js');
            return { ok: true, showlibs: load().showlibs || [] };
        },
        // showlib:loadSet - parse a directory's show files into a library
        // set and persist it.
        showlibLoadSet({ dir, files, initText }) {
            const { loadShowset } = require('./showlib.js');
            const r = loadShowset(dir, { files, initText });
            if (!r.ok) return { ok: false, reason: r.reason };
            const { load, save } = require('../settings.js');
            const cfg = load();
            cfg.showlibs = [
                ...(cfg.showlibs || []).filter((s) => s.dir !== dir),
                r.showset,
            ];
            save(cfg);
            return { ok: true, showset: r.showset, showlibs: cfg.showlibs };
        },
        // showlib:loadZip - load a zip bundle of the dance show set (the
        // .show files + show-init.json).  `zip` is the raw zip bytes (base64
        // in browser mode / Buffer in Electron).  Unpacked with the built-in
        // zlib (see showzip.js) and then run through loadShowset.
        showlibLoadZip({ dir, zip }) {
            const { unzip } = require('./showzip.js');
            const buf = typeof zip === 'string' ? Buffer.from(zip, 'base64') : zip;
            let entries;
            try { entries = unzip(buf); }
            catch (e) { return { ok: false, reason: 'zip:' + e.message }; }
            const files = [];
            let initText = '';
            for (const e of entries) {
                if (e.name.endsWith('.show')) files.push({ name: e.name, buf: e.data });
                else if (e.name.endsWith('show-init.json')) initText = e.data.toString('utf8');
            }
            if (!files.length) {
                return { ok: false, reason: 'zip 中未找到 .show 文件' };
            }
            return this.showlibLoadSet({ dir: dir || 'zip', files, initText });
        },
        // showlib:remove - drop a persisted show set by its dir.
        showlibRemove({ dir }) {
            const { load, save } = require('../settings.js');
            const cfg = load();
            const before = (cfg.showlibs || []).length;
            cfg.showlibs = (cfg.showlibs || []).filter((s) => s.dir !== dir);
            const ok = save(cfg);
            return { ok, removed: before !== cfg.showlibs.length,
                     showlibs: cfg.showlibs };
        },
        // placement:compute - run the geometry assignment (R1-R5) for a
        // show set against ground vehicles (already site-frame C_g
        // positions).  The dance rotation is the show origin's
        // orientation: it is the single source of truth, so the client
        // does not pass theta (nor the threshold - the plan carries both).
        placementCompute({ showset, vehicles }) {
            const { assign } = require('./placement.js');
            const files = (showset && showset.files) || [];
            const orientation = (inst.planeOrigin
                && Number(inst.planeOrigin.orientation)) || 0;
            return { ok: true,
                     plan: assign(files, vehicles || [], { orientation }) };
        },
        // auto:align - compute the optimal show origin + dance rotation that
        // maps the show's designed template onto the given vehicles.
        autoAlign({ positions, showset }) {
            const { align } = require('./autoalign.js');
            const files = (showset && showset.files) || [];
            const designed = files
                .map((f) => (f.designed && typeof f.designed.x === 'number'
                    ? { x: f.designed.x, y: f.designed.y } : null))
                .filter(Boolean);
            if (!designed.length) return { ok: false, reason: '舞步集无 designed 位点' };
            if (!positions || !positions.length) {
                return { ok: false, reason: '无有效机位' };
            }
            return align({ positions, designed });
        },
        // plane:placementLayerSet - toggle/hold the placement layer the
        // renderer draws over the 2D view.
        placementLayerSet({ on, plan }) {
            inst.planePlacementLayer = on ? (plan || null) : null;
            inst._pushSnapshot();
            return { ok: true };
        },
        // showlib:upload - upload each matched show file to its vehicle
        // via MAVLink FTP (show/show.bin), then reload.  `filesBuf` is
        // [{name, buf}] (buf as base64 in browser mode); `match` is the
        // placement plan's match list [{file, sysid}].  Returns per-vehicle
        // results; the caller may retry failures.
        async showlibUpload({ filesBuf, match }) {
            const { runUpload } = require('./uploader.js');
            const results = [];
            let allOk = true;
            for (const m of match || []) {
                const f = (filesBuf || []).find((x) => x.name === m.file);
                if (!f) {
                    results.push({ sysid: m.sysid, file: m.file,
                                   ok: false, reason: 'no-file' });
                    allOk = false;
                    continue;
                }
                const buf = typeof f.buf === 'string'
                    ? Buffer.from(f.buf, 'base64') : f.buf;
                const handler = resolveTarget(inst.collector,
                    inst.tcpBySysid, m.sysid);
                if (!handler || typeof handler.sendFileTransfer !== 'function') {
                    results.push({ sysid: m.sysid, file: m.file,
                                   ok: false, reason: 'offline' });
                    allOk = false;
                    continue;
                }
                try {
                    const r = await runUpload(handler, m.sysid,
                        '/show/show.bin', buf);
                    results.push({ sysid: m.sysid, file: m.file,
                                   ok: !!r.ok, reason: r.reason });
                    if (!r.ok) allOk = false;
                } catch (e) {
                    results.push({ sysid: m.sysid, file: m.file,
                                   ok: false, reason: e.message });
                    allOk = false;
                }
            }
            return { ok: allOk, results };
        },
    };
}

module.exports = {
    SNAPSHOT_MS, parseArgs, ShowGcsApp, actions, loadPlaneOrigin,
    resolveTarget, makeSendForSysid,
};
