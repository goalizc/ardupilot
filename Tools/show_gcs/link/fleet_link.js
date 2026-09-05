// fleet_link - message handler that ingests raw bytes and drives a
// FleetManager.  The transport (TCP/UDP) only supplies bytes via
// ingest() and receives commands through the returned helper methods.
const { mavlink20, MAVLink20Processor } = require('../mavlink.js');
const P = require('../protocol.js');

// makeHandler(manager, sendFn, opts) -> handler.
// sendFn(buf) writes bytes to the vehicle.  ingest(bytes, sysidHint):
// the transport knows the frame's source sysid (UDP routing), and the
// generated library does not expose it on message objects, so the hint
// is passed through per frame.  opts.onAck(sysid, result) is called for
// COMMAND_ACK messages (drives the command bus).
function makeHandler(manager, sendFn, opts) {
    const mav = new MAVLink20Processor(undefined, 255, 0);
    let sysidHint;
    const onAck = opts && opts.onAck;
    const send = (msg) => sendFn(Buffer.from(msg.pack(mav)));
    const handler = {
        // commands (all go through MAV_CMD_USER_1, param1 = SUB_CMD)
        sendUser1(p1, p2 = 0, p3 = 0) {
            send(new mavlink20.messages.command_long(
                1, 1, mavlink20.MAV_CMD_USER_1, 0, p1, p2, p3, 0, 0, 0, 0));
        },
        sendSetMode(modeNum) {
            send(new mavlink20.messages.set_mode(
                mavlink20.MAV_MODE_FLAG_CUSTOM_MODE_ENABLED, modeNum));
        },
        sendHeartbeat() {
            send(new mavlink20.messages.heartbeat(
                mavlink20.MAV_TYPE_GCS, mavlink20.MAV_AUTOPILOT_INVALID,
                0, 0, 0, 3));
        },
        ingest(bytes, sysid) {
            if (sysid !== undefined) sysidHint = sysid;
            mav.parseBuffer(bytes);
        },
    };
    mav.on('message', (m) => {
        const sysid = (sysidHint !== undefined) ? sysidHint
            : (m.sysid !== undefined) ? m.sysid : 1;
        const now = Date.now();
        if (m.name === 'HEARTBEAT') {
            manager.onHeartbeat(sysid, !!(m.base_mode &
                mavlink20.MAV_MODE_FLAG_SAFETY_ARMED), m.custom_mode, now);
        } else if (m.name === 'DATA16'
                   && m.data[0] === String.fromCharCode(P.PACKET.STATUS)) {
            manager.onStatus(sysid, P.decodeStatus(m.data), now);
        } else if (m.name === 'DATA32'
                   && m.data[0] === String.fromCharCode(P.PACKET.CLOCK)) {
            manager.onClock(sysid, P.decodeClock(m.data));
        } else if (m.name === 'STATUSTEXT') {
            manager.onText(sysid, m.text.replace(/\0/g, '').trim(), now);
        } else if (m.name === 'COMMAND_ACK' && onAck) {
            onAck(sysid, m.result);
        }
    });
    return handler;
}

module.exports = { makeHandler };
