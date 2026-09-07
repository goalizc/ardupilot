// tcp_source - one TCP connection per vehicle (SITL local validation).
// Same handler/model as UDP; only the transport differs.
const net = require('net');
const { makeHandler } = require('./fleet_link.js');

class TcpSource {
    constructor(host, port, manager, label) {
        this.host = host;
        this.port = port;
        this.manager = manager;
        this.label = label || `${host}:${port}`;
        this._hb = null;
        this._handler = null;
        this._socket = null;
        if (!manager.vehicle(1)) {
            manager.addVehicle(1, this.label);
        }
    }
    connect() {
        this._socket = net.createConnection(this.port, this.host);
        const send = (buf) => { try { this._socket.write(buf); } catch (e) {} };
        const h = makeHandler(this.manager, send);
        this._handler = h;
        this._socket.on('data', (d) => h.ingest(d));
        this._socket.on('connect', () => {
            this._hb = setInterval(() => h.sendHeartbeat(), 1000);
            this.manager.setVehicleLink(1, {
                type: 'tcp', address: this.host, port: this.port });
        });
        this._socket.on('close', () => {
            if (this._hb) clearInterval(this._hb);
            const v = this.manager.vehicle(1);
            if (v) v.connected = false;
        });
        this._socket.on('error', () => {});
        return this;
    }
    sendUser1(p1, p2, p3) { if (this._handler) this._handler.sendUser1(p1, p2, p3); }
    sendSetMode(m) { if (this._handler) this._handler.sendSetMode(m); }
    run(op) { if (this._handler) this._handler.run(op); }
    close() { if (this._socket) this._socket.destroy(); }
}

module.exports = { TcpSource };
