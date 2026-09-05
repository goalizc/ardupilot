#!/usr/bin/env node
// bench - thousand-vehicle message-pipeline benchmark (spec 7.3 / plan
// B9).  Synthesises N vehicles sending heartbeat/STATUS/telemetry-like
// updates at hz, drives the FleetManager + refreshDerived + snapshot
// pipeline exactly as the main process does, and reports throughput.
//   node tools/bench.js --count 1000 --seconds 30
// Acceptance line: the pipeline keeps up with the injected fleet load
// (measured msgs/s and wall share; parse is excluded - transports are
// exercised separately by udp_route_demo).
const { FleetManager } = require('../fleet/manager.js');
const { snapshot } = require('../main_snapshot.js');

function arg(name, dflt) {
    const i = process.argv.indexOf('--' + name);
    return i >= 0 && process.argv[i + 1] !== undefined
        ? Number(process.argv[i + 1]) : dflt;
}

// runBench({count, seconds, hz, statusHz}) -> stats
async function runBench({ count = 1000, seconds = 5, hz = 1, statusHz = 0.5 }) {
    const fm = new FleetManager();
    const now0 = Date.now();
    for (let i = 1; i <= count; i++) {
        fm.addVehicle(i, `bench-${String(i).padStart(4, '0')}`);
        fm.onHeartbeat(i, false, 0, now0);
    }
    fm.refreshDerived(now0);

    let msgCount = 0;
    let snapshots = 0;
    let dirtyTotal = 0;
    const rounds = seconds * hz;
    const t0 = process.hrtime.bigint();
    let sim = now0;
    for (let r = 0; r < rounds; r++) {
        sim += Math.round(1000 / hz);
        // every vehicle heartbeats this round; some also move stage /
        // alert state so derived refresh has work to do
        for (let i = 1; i <= count; i++) {
            fm.onHeartbeat(i, r % 100 < 1, r === 0 ? 31 : 0, sim);
            msgCount++;
        }
        if (r % Math.round(hz / statusHz || 1) === 0) {
            for (let i = 1; i <= count; i += 7) {
                fm.onStatus(i, {
                    stageName: r % 3 === 0 ? 'performing' : 'waiting',
                    authorized: r % 2 === 0, loaded: true, startSet: true,
                    flags: 0x07, durationMs: 60000,
                }, sim);
                msgCount++;
            }
        }
        if (r % 50 === 0) {
            fm.onTelemetry(1, { battVolt: 3.9, gpsFix: 3 }, sim);
            msgCount++;
        }
        const dirty = fm.refreshDerived(sim);
        dirtyTotal += dirty.length;
        if (r % hz === 0) {              // snapshot once per simulated second
            snapshot(fm);
            snapshots++;
        }
    }
    const elapsedMs = Number(process.hrtime.bigint() - t0) / 1e6;
    const msgsPerSec = msgCount / (elapsedMs / 1000);
    return {
        vehicles: count,
        seconds, hz,
        msgCount, msgsPerSec: Math.round(msgsPerSec),
        elapsedMs: Math.round(elapsedMs),
        snapshots,
        dirtyTotal,
        avgDirtyPerRefresh: Math.round(dirtyTotal / rounds),
    };
}

async function main() {
    const count = arg('count', 1000);
    const seconds = arg('seconds', 30);
    const hz = arg('hz', 1);
    const stats = await runBench({ count, seconds, hz });
    console.log(JSON.stringify(stats, null, 2));
    const wall = stats.elapsedMs / (seconds * 1000) * 100;
    console.log(`synthetic wall share: ${wall.toFixed(1)}% of realtime`);
    console.log(wall < 5
        ? 'PASS: < 5% single-core budget'
        : `NOTE: ${wall.toFixed(1)}% > 5% line`);
}

if (require.main === module) {
    main();
}

module.exports = { runBench };
