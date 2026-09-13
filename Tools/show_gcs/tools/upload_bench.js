#!/usr/bin/env node
// upload_bench - measure the ShowGCS upload channel against a running SITL
// fleet: synthesise a file of a given size, push it to N vehicles with a
// configurable in-flight limit, and report wall time, chunks, protocol
// round trips and failures.
//
//   Tools/show_gcs/tools/sitl_fleet_up.sh 3 14650        # fleet first
//   cd Tools/show_gcs && node tools/upload_bench.js --drones 3 --kb 439
//
// The numbers this prints are the only basis for choosing epsilon, the
// chunking strategy and whether compression is worth it (spec §8.1).
const { FleetManager } = require('../fleet/manager.js');
const { UdpCollector } = require('../link/udp_collector.js');
const { makeHandler } = require('../link/fleet_link.js');
const { runUpload, CHUNK } = require('../fleet/uploader.js');

// planUpload - how many WRITE chunks and protocol round trips a payload of
// sizeBytes costs: one OPEN, one WRITE per chunk, one TERMINATE.
function planUpload(sizeBytes) {
    const n = Number(sizeBytes) > 0 ? Math.ceil(Number(sizeBytes) / CHUNK) : 0;
    return { chunks: n, roundTrips: n + 2 };
}

// runPool - run fn over items with at most `limit` in flight, keeping the
// results in input order.  Uploads are independent per drone, so the
// concurrency limit is what models the GCS side of a fleet-wide push.
async function runPool(items, limit, fn) {
    const out = new Array(items.length);
    let next = 0;
    const worker = async () => {
        for (;;) {
            const i = next++;
            if (i >= items.length) return;
            out[i] = await fn(items[i], i);
        }
    };
    const n = Math.max(1, Math.min(limit, items.length));
    await Promise.all(Array.from({ length: n }, worker));
    return out;
}

// summarise - the aggregate the evidence document quotes.  wallMs is the
// slowest drone (the push is over when the last one finishes), while
// perDroneMs is the mean of the SUCCESSFUL transfers only: a failed run's ms
// is a timeout, not a transfer time, and folding it into the average would
// understate or overstate it exactly when failures exist.  It is 0 when no
// run succeeded; failures are reported separately by `failed`.
function summarise(runs) {
    const ok = runs.filter((r) => r.ok).length;
    const bytes = runs.reduce((a, r) => a + (r.bytes || 0), 0);
    const chunks = runs.reduce((a, r) => a + (r.chunks || 0), 0);
    // wallMs times the slowest attempt, a timed-out one included
    const times = runs.map((r) => r.ms || 0);
    const xfer = runs.filter((r) => r.ok).map((r) => r.ms || 0);
    return {
        drones: runs.length,
        ok,
        failed: runs.length - ok,
        bytes,
        chunks,
        roundTrips: chunks + 2 * runs.length,
        wallMs: times.length ? Math.max(...times) : 0,
        perDroneMs: xfer.length
            ? Math.round(xfer.reduce((a, t) => a + t, 0) / xfer.length) : 0,
    };
}

// makeBenchBuffer - a deterministic payload of the requested size.  The
// upload path does not care about content, so this stands in for a real
// show file until the v3 generator exists (spec 阶段 0).
function makeBenchBuffer(sizeBytes) {
    const buf = Buffer.alloc(sizeBytes);
    for (let i = 0; i < sizeBytes; i++) buf[i] = i & 0xff;
    return buf;
}

function parseArgs(argv) {
    const opt = (k, d) => {
        const i = argv.indexOf(`--${k}`);
        return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d;
    };
    return {
        drones: Number(opt('drones', 1)),
        kb: Number(opt('kb', 29)),
        port: Number(opt('port', 14650)),
        concurrency: Number(opt('concurrency', 4)),
        timeoutMs: Number(opt('timeout', 20000)),
        path: opt('path', '/show/show.bin'),
        waitSec: Number(opt('wait', 60)),
    };
}

// waitForFleet - heartbeat every source (SITL udpclient links only activate
// once the GCS talks to them) until `want` vehicles have been seen.
function waitForFleet(collector, want, waitSec) {
    return new Promise((resolve) => {
        const t0 = Date.now();
        const hb = setInterval(() => {
            for (const src of collector.all().values()) {
                if (src.handler) src.handler.sendHeartbeat();
            }
        }, 1000);
        const tick = setInterval(() => {
            const n = collector.all().size;
            if (n >= want || Date.now() - t0 > waitSec * 1000) {
                clearInterval(tick);
                clearInterval(hb);
                resolve(n);
            }
        }, 200);
    });
}

async function main() {
    const a = parseArgs(process.argv.slice(2));
    const bytes = makeBenchBuffer(a.kb * 1024);
    const plan = planUpload(bytes.length);
    const fm = new FleetManager();
    const collector = new UdpCollector(fm, (mgr, send, sysid) =>
        makeHandler(mgr, send, { sysid }));
    collector.attach(a.port);
    const seen = await waitForFleet(collector, a.drones, a.waitSec);
    if (seen === 0) {
        console.error(`no vehicles on port ${a.port} within ${a.waitSec}s`);
        process.exit(2);
    }
    // all() is a Map keyed by sysid; the VALUE has {handler, send, lastSeen}
    // and no sysid field, so the sysid must come from the key.
    const handlers = [...collector.all().entries()]
        .filter(([, s]) => s.handler).slice(0, a.drones)
        .map(([sysid, s]) => ({ sysid, handler: s.handler }));
    console.log(`bench: ${handlers.length} vehicle(s), ${a.kb} KB ` +
        `(${bytes.length} B, ${plan.chunks} chunks, ` +
        `${plan.roundTrips} round trips/drone), concurrency ${a.concurrency}`);
    const t0 = Date.now();
    const runs = await runPool(handlers, a.concurrency, async (h) => {
        const s = Date.now();
        const r = await runUpload(h.handler, h.sysid, a.path, bytes,
            { timeoutMs: a.timeoutMs });
        return { sysid: h.sysid, ok: !!r.ok, reason: r.reason,
            ms: Date.now() - s, bytes: bytes.length, chunks: plan.chunks };
    });
    const wallMs = Date.now() - t0;
    const summary = summarise(runs);
    for (const r of runs) {
        console.log(`  sys${r.sysid} ${r.ok ? 'ok' : 'FAIL'} ` +
            `${r.ms} ms${r.reason ? ' ' + r.reason : ''}`);
    }
    console.log(JSON.stringify({ ...summary, wallMs, concurrency:
        a.concurrency, kb: a.kb }, null, 2));
    process.exit(summary.failed ? 1 : 0);
}

if (require.main === module) main();

module.exports = { planUpload, runPool, summarise, makeBenchBuffer,
    parseArgs };
