#!/usr/bin/env node
// gcs_server - ShowGCS in the browser.  Same application core
// (fleet/gcs_core.js, no Electron) served over HTTP: the renderer is
// static, commands are POST /api calls, and the snapshot/event streams
// are pushed over Server-Sent Events.
//
//   node tools/gcs_server.js --ports 14650 [--tcp 127.0.0.1:5760] [--http 8787]
//   open http://127.0.0.1:8787
const http = require('http');
const fs = require('fs');
const path = require('path');
const { ShowGcsApp, parseArgs, actions } = require('../fleet/gcs_core.js');

const RENDERER = path.join(__dirname, '..', 'renderer');
const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.ttf': 'application/font-sfnt',
    '.woff2': 'font/woff2',
};

function sendJson(res, code, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(code, { 'content-type': 'application/json' });
    res.end(body);
}

// serveStatic - only files under the renderer dir (no path escape).
function serveStatic(req, res, urlPath) {
    const rel = urlPath === '/' ? 'index.html' : decodeURIComponent(urlPath);
    const file = path.normalize(path.join(RENDERER, rel));
    if (!file.startsWith(RENDERER + path.sep) && file !== RENDERER) {
        res.writeHead(403); res.end('forbidden');
        return;
    }
    fs.readFile(file, (err, data) => {
        if (err) {
            res.writeHead(404); res.end('not found');
            return;
        }
        res.writeHead(200, {
            'content-type': MIME[path.extname(file).toLowerCase()]
                || 'application/octet-stream',
            'cache-control': 'no-store' });
        res.end(data);
    });
}

// ACTION_MAP - POST /api {name, args} -> core action.  Names match the
// Electron IPC channels so the renderer transport is swappable.
function buildActionMap(A) {
    return {
        'cmd:run': (a) => A.cmdRun(a[0]),
        'fleet:detail': (a) => A.detail(a[0]),
        'fleet:summary': () => A.summary(),
        'filter:apply': (a) => A.applyFilter(a[0]),
        'groups:list': () => A.groupsList(),
        'groups:update': (a) => A.groupsUpdate(a[0], a[1]),
        'groups:get': (a) => A.groupsGet(a[0]),
        'settings:get': () => A.settingsGet(),
        'settings:set': (a) => A.settingsSet(a[0]),
        'debug:run': (a) => A.debugRun(a[0], a[1], a[2]),
        'debug:subscribe': (a) => A.debugSubscribe(a[0]),
        'fleet:readiness': () => A.readiness(),
        'plane:originSet': (a) => A.planeOriginSet(a[0]),
        'plane:screenToOrigin': (a) => A.screenToOrigin(a[0]),
        'showlib:list': () => A.showlibList(),
        'showlib:loadSet': (a) => A.showlibLoadSet(a[0]),
        'showlib:loadZip': (a) => A.showlibLoadZip(a[0]),
        'showlib:remove': (a) => A.showlibRemove(a[0]),
        'placement:compute': (a) => A.placementCompute(a[0]),
        'auto:align': (a) => A.autoAlign(a[0]),
        'plane:placementLayerSet': (a) => A.placementLayerSet(a[0]),
        'showlib:upload': (a) => A.showlibUpload(a[0]),
    };
}

// createServer(app) -> http.Server.  Routes:
//   GET  /          renderer (static)
//   GET  /events    SSE stream (snapshot + event)
//   POST /api       {name, args} -> {v} | {e}
function createServer(app) {
    const A = actions(app);
    const MAP = buildActionMap(A);
    const clients = new Set();
    let latestSnap = null;
    let latestEv = null;

    const broadcast = (type, payload) => {
        const frame = `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`;
        for (const res of clients) res.write(frame);
    };
    const off = app.onPush((type, payload) => {
        if (type === 'snapshot') latestSnap = payload;
        else latestEv = payload;
        broadcast(type, payload);
    });

    return http.createServer((req, res) => {
        const u = new URL(req.url, 'http://localhost');

        if (req.method === 'GET' && u.pathname === '/events') {
            res.writeHead(200, {
                'content-type': 'text/event-stream',
                'cache-control': 'no-cache',
                connection: 'keep-alive',
            });
            // a fresh client gets the last state immediately
            if (latestSnap) {
                res.write(`event: snapshot\ndata: `
                    + `${JSON.stringify(latestSnap)}\n\n`);
            }
            if (latestEv) {
                res.write(`event: event\ndata: `
                    + `${JSON.stringify(latestEv)}\n\n`);
            }
            clients.add(res);
            const hb = setInterval(() => res.write(': keepalive\n\n'), 15000);
            req.on('close', () => {
                clients.delete(res);
                clearInterval(hb);
            });
            return;
        }

        if (req.method === 'POST' && u.pathname === '/api') {
            let body = '';
            req.on('data', (c) => { body += c; if (body.length > 1e6) req.destroy(); });
            req.on('end', () => {
                let name; let args;
                try {
                    const j = JSON.parse(body || '{}');
                    name = j.name; args = Array.isArray(j.args) ? j.args : [];
                } catch (e) {
                    sendJson(res, 400, { e: 'bad json' });
                    return;
                }
                const fn = MAP[name];
                if (!fn) { sendJson(res, 404, { e: `unknown action ${name}` }); return; }
                try {
                    const v = fn(args);
                    if (v && typeof v.then === 'function') {
                        v.then((val) => sendJson(res, 200, { v: val }))
                            .catch((err) => sendJson(res, 500,
                                { e: String(err && err.message || err) }));
                    } else {
                        sendJson(res, 200, { v });
                    }
                } catch (err) {
                    sendJson(res, 500, { e: String(err && err.message || err) });
                }
            });
            return;
        }

        if (req.method === 'GET') {
            serveStatic(req, res, u.pathname);
            return;
        }
        res.writeHead(405); res.end();
    }).on('close', () => {
        if (off) off();
        for (const c of clients) c.end();
        clients.clear();
    });
}

function main() {
    const argv = process.argv.slice(2);
    const httpArg = (() => {
        const i = argv.indexOf('--http');
        return (i >= 0 && argv[i + 1]) ? Number(argv[i + 1]) : 8787;
    })();
    const args = parseArgs(argv);
    const app = new ShowGcsApp(args);
    app.start();
    const server = createServer(app);
    server.listen(httpArg, '127.0.0.1', () => {
        console.log(`ShowGCS browser server on http://127.0.0.1:${httpArg}`);
        if (args.ports.length) console.log(`  UDP collector: ${args.ports.join(', ')}`);
        if (args.tcpAddrs.length) console.log(`  TCP sources: ${args.tcpAddrs.join(', ')}`);
        console.log('Ctrl-C to stop');
    });
    server.on('error', (e) => { console.error(e.message); process.exit(1); });
    const stop = () => { server.close(() => process.exit(0)); };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
}

if (require.main === module) {
    main();
}

module.exports = { createServer, buildActionMap };
