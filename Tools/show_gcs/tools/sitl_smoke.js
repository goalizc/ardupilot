#!/usr/bin/env node
// sitl_smoke - connect one SITL over TCP and print what the model sees
// (heartbeat, periodic STATUS if the firmware has SHOW_STATUS_HZ).
// Usage: node tools/sitl_smoke.js [port]
const { FleetManager } = require('../fleet/manager.js');
const { TcpSource } = require('../link/tcp_source.js');

const port = Number(process.argv[2] || 5760);
const fm = new FleetManager();
const src = new TcpSource('127.0.0.1', port, fm, `sitl:${port}`);
src.connect();

let last = '';
setInterval(() => {
    const v = fm.vehicle(1);
    if (!v) return;
    const line = `hb=${v.lastSeenMs ? 'yes' : 'no'} armed=${v.armed} ` +
                 `mode=${v.mode} stage=${v.status ? v.status.stageName : '-'} ` +
                 `flags=${v.status ? v.status.flags : '-'} ` +
                 `text=${v.lastStatustext || '-'}`;
    if (line !== last) { console.log(line); last = line; }
    fm.refreshDerived(Date.now());
}, 500);

setTimeout(() => { console.log('smoke done'); process.exit(0); }, 20000);
