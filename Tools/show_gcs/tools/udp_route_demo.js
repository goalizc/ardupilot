#!/usr/bin/env node
// udp_route_demo - prove the UDP collector routes by sysid: two fake
// vehicles (sysid 1 and 2) send mavlink frames to the same ground UDP
// port from different source sockets; the collector must keep them
// apart.  (A real SITL udpclient does not emit its first frame until it
// receives one, so fleet-level UDP validation uses this injector; the
// real ground link is driven by the vehicle gateways which do send.)
const dgram = require('dgram');
const { FleetManager } = require('../fleet/manager.js');
const { UdpCollector, sysidOf } = require('../link/udp_collector.js');
const { makeHandler } = require('../link/fleet_link.js');
const { mavlink20, MAVLink20Processor } = require('../mavlink.js');

const PORT = Number(process.argv[2] || 14650);
const fm = new FleetManager();
const collector = new UdpCollector(fm, (mgr, send) =>
    makeHandler(mgr, send));
collector.attach(PORT);

// fake vehicle: own sysid, own UDP source socket, sends heartbeat +
// DATA16 STATUS with its own sysid in the frame header
function fakeVehicle(sysid, label) {
    const sock = dgram.createSocket('udp4');
    const mav = new MAVLink20Processor(undefined, sysid, 1);
    const send = (msg) => sock.send(Buffer.from(msg.pack(mav)), PORT, '127.0.0.1');
    const hb = () => send(new mavlink20.messages.heartbeat(
        mavlink20.MAV_TYPE_QUADROTOR, mavlink20.MAV_AUTOPILOT_ARDUPILOTMEGA,
        0, 0, 4, 3));
    const status = () => {
        const p = Buffer.alloc(16);
        p[0] = 7; p[1] = 0x01; p[2] = 4;      // STATUS loaded, performing
        p.writeUInt32LE(20000, 7);
        send(new mavlink20.messages.data16(0x5d, 12, p.toString('latin1')));
    };
    return { sysid, label, sock,
             start() { hb(); setInterval(hb, 1000); status(); } };
}

const v1 = fakeVehicle(1, 'veh-1'); v1.start();
const v2 = fakeVehicle(2, 'veh-2'); v2.start();

const t0 = Date.now();
const timer = setInterval(() => {
    fm.refreshDerived(Date.now());
    const ok1 = fm.vehicle(1) && fm.vehicle(1).status
                && fm.vehicle(1).status.stageName === 'performing';
    const ok2 = fm.vehicle(2) && fm.vehicle(2).status
                && fm.vehicle(2).status.stageName === 'performing';
    console.log(`sys1 stage=${fm.vehicle(1) && fm.vehicle(1).status
                ? fm.vehicle(1).status.stageName : '-'}  ` +
                `sys2 stage=${fm.vehicle(2) && fm.vehicle(2).status
                ? fm.vehicle(2).status.stageName : '-'}`);
    if (ok1 && ok2 || Date.now() - t0 > 8000) {
        clearInterval(timer);
        console.log(ok1 && ok2 ? 'ROUTING OK: two sysids kept apart'
                               : 'ROUTING FAILED');
        v1.sock.close(); v2.sock.close(); collector.close();
        process.exit(ok1 && ok2 ? 0 : 1);
    }
}, 600);
