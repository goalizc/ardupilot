#!/usr/bin/env node
// Minimal MAVLink2 TCP client against one SITL instance, proving the
// generated JS dialect can drive the SHOW protocol: heartbeat, a
// STATUS_REQUEST (MAV_CMD_USER_1 p1=11) and parsing the DATA16 STATUS.
const net = require('net');
const { mavlink20, MAVLink20Processor } = require('./mavlink.js');
const { SUB_CMD, PACKET, FLAG, decodeStatus, decodeClock } = require('./protocol.js');

const port = process.argv[2] || 5760;
const socket = net.createConnection(port, '127.0.0.1');
const mav = new MAVLink20Processor(undefined, 255, 0);   // GCS sysid 255

// the generated processor's send() writes the raw byte array to
// this.file; wrap it so it goes out as a Buffer on the real socket
function send(msg) {
    const buf = Buffer.from(msg.pack(mav));
    socket.write(buf);
    mav.seq = (mav.seq + 1) % 256;
    mav.total_packets_sent += 1;
    mav.total_bytes_sent += buf.length;
}

let hb_timer = null;
let saw_vehicle_hb = false;

socket.on('connect', () => {
    console.log(`connected to 127.0.0.1:${port}`);
    hb_timer = setInterval(() => {
        const hb = new mavlink20.messages.heartbeat(
            mavlink20.MAV_TYPE_GCS,        // 6
            mavlink20.MAV_AUTOPILOT_INVALID, // 8
            0, 0, 0, 3);
        send(hb);
    }, 1000);
    // after a couple of heartbeats, ask the vehicle for its show status
    setTimeout(() => {
        const cl = new mavlink20.messages.command_long(
            1, 1, mavlink20.MAV_CMD_USER_1, 0,
            SUB_CMD.STATUS_REQUEST, 0, 0, 0, 0, 0, 0);
        send(cl);
        console.log('sent STATUS_REQUEST (MAV_CMD_USER_1 p1=11)');
    }, 4000);
    // also request the show clock (p1=12) a bit later
    setTimeout(() => {
        const cl = new mavlink20.messages.command_long(
            1, 1, mavlink20.MAV_CMD_USER_1, 0,
            SUB_CMD.CLOCK_REQUEST, 0, 0, 0, 0, 0, 0);
        send(cl);
        console.log('sent CLOCK_REQUEST (MAV_CMD_USER_1 p1=12)');
    }, 8000);
    // keep polling the status every 5s so a late reply still shows up
    setInterval(() => {
        const cl = new mavlink20.messages.command_long(
            1, 1, mavlink20.MAV_CMD_USER_1, 0,
            SUB_CMD.STATUS_REQUEST, 0, 0, 0, 0, 0, 0);
        send(cl);
    }, 5000);
});

socket.on('data', (d) => {
    mav.parseBuffer(d);
});

mav.on('message', (m) => {
    if (m.name === 'HEARTBEAT' && !saw_vehicle_hb) {
        saw_vehicle_hb = true;
        console.log(`vehicle heartbeat: sysid=${m.sysid} ` +
                    `mode=${m.custom_mode} armed=${!!(m.base_mode & mavlink20.MAV_MODE_FLAG_SAFETY_ARMED)}`);
    } else if (m.name === 'DATA16') {
        if (m.data[0] === PACKET.STATUS) {
            console.log('DATA16 STATUS:', JSON.stringify(decodeStatus(m.data)));
        } else {
            console.log(`DATA16: type=${m.data[0]} hex=${Buffer.from(m.data).toString('hex')}`);
        }
    } else if (m.name === 'DATA32') {
        if (m.data[0] === PACKET.CLOCK) {
            const c = decodeClock(m.data);
            console.log('DATA32 CLOCK: stage=' + c.stageName +
                        ' gps_epoch_us=' + c.gpsEpochUs +
                        ' internal_us=' + c.internalUs);
        }
    } else if (m.name === 'STATUSTEXT') {
        console.log(`STATUSTEXT: ${m.text}`);
    }
});

socket.on('error', (e) => { console.error('socket error', e.message); process.exit(1); });
socket.on('close', () => {
    if (hb_timer) clearInterval(hb_timer);
    console.log('closed');
    process.exit(0);
});
setTimeout(() => { console.log('timeout'); process.exit(0); }, 15000);
