// gcs_server - the browser frontend must be servable over HTTP: the
// page loads, actions respond over POST /api, and snapshot/event
// streams arrive over SSE (GET /events).
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');

process.env.SHOW_GCS_CONFIG =
    path.join(os.tmpdir(), `showgcs-server-test-${process.pid}.json`);

const { ShowGcsApp } = require('../fleet/gcs_core.js');
const { createServer } = require('../tools/gcs_server.js');

test('serves the renderer and answers actions over HTTP', async () => {
    const app = new ShowGcsApp({ ports: [], tcpAddrs: [] });
    const srv = createServer(app);
    const port = await new Promise((r) =>
        srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
    const base = `http://127.0.0.1:${port}`;

    // page loads with the app shell
    const page = await (await fetch(`${base}/`)).text();
    assert.ok(page.includes('ShowGCS'));
    assert.ok(page.includes('type="module" src="app.js"'));

    // actions work (groups list; isolated config => defaults)
    const r = await fetch(`${base}/api`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'groups:list', args: [] }),
    });
    const j = await r.json();
    assert.ok(j.v && j.v['1'] && Array.isArray(j.v['1'].sysids));

    // display settings round-trip over the API (theme persistence)
    const set = await fetch(`${base}/api`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'settings:set',
            args: [{ theme: 'amber' }] }),
    });
    assert.strictEqual((await set.json()).v.ok, true);
    const get = await (await fetch(`${base}/api`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'settings:get', args: [] }),
    })).json();
    assert.strictEqual(get.v.theme, 'amber');

    // unknown action surfaces an error, not a crash
    const bad = await fetch(`${base}/api`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'nope', args: [] }),
    });
    assert.ok((await bad.json()).e);

    // SSE stream carries snapshots
    const es = await new Promise((resolve, reject) => {
        const req = require('http').get(`${base}/events`, (res) => {
            assert.strictEqual(res.statusCode, 200);
            resolve(res);
        });
        req.on('error', reject);
    });
    const seen = [];
    const onData = (buf) => {
        for (const ev of buf.toString().split('\n\n')) {
            const m = /^event: (\w+)\ndata: (.+)$/m.exec(ev.trim());
            if (m) seen.push([m[1], JSON.parse(m[2])]);
        }
    };
    es.on('data', onData);

    // inject a vehicle then push a snapshot through the normal path
    const now = Date.now();
    app.manager.addVehicle(1, 'srv-1');
    app.manager.onHeartbeat(1, false, 31, now);
    app._pushSnapshot();

    const t0 = Date.now();
    while (Date.now() - t0 < 3000
           && !seen.some(([t, d]) => t === 'snapshot'
               && d.vehicles.some((v) => v.sysid === 1))) {
        await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(seen.some(([t, d]) => t === 'snapshot'
        && d.vehicles.some((v) => v.sysid === 1)),
        'snapshot with sysid 1 over SSE');

    es.destroy();
    await new Promise((r) => srv.close(r));
    const cfg = process.env.SHOW_GCS_CONFIG;
    if (require('fs').existsSync(cfg)) require('fs').unlinkSync(cfg);
});
