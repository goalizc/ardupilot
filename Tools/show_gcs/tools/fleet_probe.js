#!/usr/bin/env node
// fleet_probe - headless end-to-end probe for the SITL UDP demo: like
// the main process, listen on one UDP port, heartbeat every source
// (activates SITL udpclient links) and report vehicles/status as they
// appear.  Usage: node tools/fleet_probe.js [expectN] [port] [timeout]
const { FleetManager } = require('../fleet/manager.js');
const { UdpCollector } = require('../link/udp_collector.js');
const { makeHandler } = require('../link/fleet_link.js');

const expectN = Number(process.argv[2] || 3);
const PORT = Number(process.argv[3] || 14650);
const TIMEOUT = Number(process.argv[4] || 90);

const fm = new FleetManager();
const collector = new UdpCollector(fm, (mgr, send, sysid) =>
    makeHandler(mgr, send, { sysid }));
collector.attach(PORT);

let started = false;
const t0 = Date.now();
const hb = setInterval(() => {
    for (const src of collector.all().values()) {
        if (src.handler) src.handler.sendHeartbeat();
    }
}, 1000);

function report(why) {
    const lines = [];
    for (const v of fm.vehicles().values()) {
        lines.push(`sys${v.sysid} ${v.label} hb=${v.lastSeenMs ? 'yes' : 'no'} ` +
            `armed=${v.armed} mode=${v.mode} ` +
            `stage=${v.status ? v.status.stageName : '-'} ` +
            `flags=${v.status ? v.status.flags : '-'} ` +
            `tel=${v.telemetry ? JSON.stringify(v.telemetry) : '-'}`);
    }
    console.log(`\n[${why}] vehicles=${fm.vehicles().size} elapsed=${Math.round((Date.now() - t0) / 1000)}s`);
    for (const l of lines) console.log(l);
    clearInterval(hb);
    process.exit(0);
}

const check = setInterval(() => {
    fm.refreshDerived(Date.now());
    const seen = [...fm.vehicles().values()]
        .filter((v) => v.lastSeenMs && Date.now() - v.lastSeenMs < 5000);
    if (seen.length >= expectN) {
        report(`all ${expectN} vehicles seen`);
        clearInterval(check);
    }
}, 500);

console.log(`fleet_probe: expecting ${expectN} vehicles on udp ${PORT} ` +
    `(heartbeating every source)`);
setTimeout(() => {
    report(`timeout after ${TIMEOUT}s: ${fm.vehicles().size}/${expectN}`);
}, TIMEOUT * 1000);
