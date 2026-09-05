// udp_collector - fleet ground-side UDP collection.  One/many UDP ports
// receive mavlink frames from many vehicles; frames are routed by sysid
// (byte 5 of a mavlink2 frame) to per-vehicle handlers, and replies go
// back to the address each vehicle last sent from.
const dgram = require('dgram');

// sysidOf - source system id from a mavlink2 frame (byte 5), else null.
function sysidOf(frame) {
    if (!frame || frame.length < 6 || frame[0] !== 0xfd) return null;
    return frame[5];
}

class UdpCollector {
    // makeHandlerFor(manager, sendFn) is provided by the caller so the
    // collector stays transport-only (see main.js wiring).
    constructor(manager, makeHandlerFor) {
        this.manager = manager;
        this._makeHandler = makeHandlerFor;
        this._sockets = [];
        this._sources = new Map();   // sysid -> {handler, send, lastSeen}
    }
    attach(port) {
        const sock = dgram.createSocket('udp4');
        sock.on('message', (msg, rinfo) => {
            const sysid = sysidOf(msg);
            if (sysid === null) return;
            if (!this.manager.vehicle(sysid)) {
                this.manager.addVehicle(sysid, `sys${sysid}`);
            }
            let src = this._sources.get(sysid);
            if (!src) {
                const send = (buf) => sock.send(buf, rinfo.port, rinfo.address);
                src = {
                    send,
                    handler: this._makeHandler
                        ? this._makeHandler(this.manager, send, sysid)
                        : null,
                };
                this._sources.set(sysid, src);
                this.manager.setVehicleLink(sysid, {
                    type: 'udp', address: rinfo.address, port: rinfo.port });
            }
            src.lastSeen = Date.now();
            if (src.handler) src.handler.ingest(msg, sysid);
        });
        sock.bind(port);
        this._sockets.push(sock);
        return this;
    }
    source(sysid) { return this._sources.get(sysid); }
    // all - every known source (for the ground heartbeat ticker; SITL
    // udpclient links only start streaming once a GCS talks to them).
    all() { return this._sources; }
    close() { for (const s of this._sockets) s.close(); }
}

module.exports = { UdpCollector, sysidOf };
