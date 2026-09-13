// fleet_link - message handler that ingests raw bytes and drives a
// FleetManager.  The transport (TCP/UDP) only supplies bytes via
// ingest() and receives commands through the returned helper methods.
const { mavlink20, MAVLink20Processor } = require('../mavlink.js');
const P = require('../protocol.js');
const telemetry = require('./telemetry.js');
const { FTP_PREFIX_LEN, FAB_LEN } = require('./ftp.js');

// makeHandler(manager, sendFn, opts) -> handler.
// sendFn(buf) writes bytes to the vehicle.  ingest(bytes, sysidHint):
// the transport knows the frame's source sysid (UDP routing), and the
// generated library does not expose it on message objects, so the hint
// is passed through per frame.  opts.onAck(sysid, result) is called for
// COMMAND_ACK messages (drives the command bus); opts.sysid sets the
// target of outgoing commands (defaults to 1, matching TCP/SITL).
function makeHandler(manager, sendFn, opts) {
    const mav = new MAVLink20Processor(undefined, 255, 0);
    const sysid = (opts && opts.sysid) || 1;
    let sysidHint;
    let onAck = opts && opts.onAck;
    let onFtpAck = null;
    let streamsRequested = false;   // SITL udpclient streams only HEARTBEAT
                                    // until the GCS asks for data streams
    const send = (msg) => sendFn(Buffer.from(msg.pack(mav)));
    const handler = {
        // commands (all go through MAV_CMD_USER_1, param1 = SUB_CMD)
        sendUser1(p1, p2 = 0, p3 = 0) {
            send(new mavlink20.messages.command_long(
                sysid, 1, mavlink20.MAV_CMD_USER_1, 0, p1, p2, p3, 0, 0, 0, 0));
        },
        // sendFileTransfer - a MAVLink FILE_TRANSFER_PROTOCOL frame with
        // the given FAB payload bytes target at the vehicle (FTP session).
        // The mavlink generator expects the payload as a latin1 string.
        sendFileTransfer(targetSysid, payloadBuf) {
            const payload = Buffer.isBuffer(payloadBuf)
                ? payloadBuf.toString('latin1') : payloadBuf;
            send(new mavlink20.messages.file_transfer_protocol(
                0, targetSysid, 1, payload));
        },
        // onFtpAck - register a callback for FTP ACK frames.
        onFtpAck(cb) { onFtpAck = cb; },
        sendSetMode(modeNum) {
            send(new mavlink20.messages.set_mode(
                sysid, mavlink20.MAV_MODE_FLAG_CUSTOM_MODE_ENABLED, modeNum));
        },
        sendHeartbeat() {
            send(new mavlink20.messages.heartbeat(
                mavlink20.MAV_TYPE_GCS, mavlink20.MAV_AUTOPILOT_INVALID,
                0, 0, 0, 3));
        },
        // requestStreams - ask the vehicle for the standard telemetry
        // streams once, so positions and headings reach the 二维 view.  The
        // same "once per vehicle" moment is where the show datum is read:
        // SHOW_ORIGIN_AMSL (mm) is the only vertical reference the 3D view may
        // compare a measured altitude against.
        requestStreams() {
            if (streamsRequested) return;
            streamsRequested = true;
            send(new mavlink20.messages.request_data_stream(
                sysid, 1, mavlink20.MAV_DATA_STREAM_ALL, 10, 1));
            send(new mavlink20.messages.param_request_read(
                sysid, 1, 'SHOW_ORIGIN_AMSL', -1));
        },
        // run - execute a debug/telemetry wire op (link/debug_cmds.js
        // builds ops; the renderer never touches MAVLink).
        run(op) {
            switch (op.kind) {
            case 'cmd':
                send(new mavlink20.messages.command_long(
                    sysid, 1, op.cmd, 0,
                    op.params[0] || 0, op.params[1] || 0, op.params[2] || 0,
                    op.params[3] || 0, op.params[4] || 0, op.params[5] || 0,
                    op.params[6] || 0));
                break;
            case 'param_read':
                send(new mavlink20.messages.param_request_read(
                    sysid, 1, op.name, -1));
                break;
            case 'param_set':
                send(new mavlink20.messages.param_set(
                    sysid, 1, op.name, op.value,
                    op.type !== undefined ? op.type
                        : mavlink20.MAV_PARAM_TYPE_REAL32));
                break;
            case 'set_mode':
                this.sendSetMode(op.modeNum);
                break;
            default:
                throw new Error(`unknown op kind ${op.kind}`);
            }
        },
        ingest(bytes, sysidHintArg) {
            if (sysidHintArg !== undefined) sysidHint = sysidHintArg;
            mav.parseBuffer(bytes);
        },
    };
    mav.on('message', (m) => {
        const srcSysid = (sysidHint !== undefined) ? sysidHint
            : (m.sysid !== undefined) ? m.sysid : 1;
        const now = Date.now();
        if (m.name === 'HEARTBEAT') {
            manager.onHeartbeat(srcSysid, !!(m.base_mode &
                mavlink20.MAV_MODE_FLAG_SAFETY_ARMED), m.custom_mode, now);
            handler.requestStreams();   // enable ATTITUDE/GPS/etc once
        } else if (m.name === 'DATA16'
                   && m.data[0] === String.fromCharCode(P.PACKET.STATUS)) {
            manager.onStatus(srcSysid, P.decodeStatus(m.data), now);
        } else if (m.name === 'DATA32'
                   && m.data[0] === String.fromCharCode(P.PACKET.CLOCK)) {
            manager.onClock(srcSysid, P.decodeClock(m.data));
        } else if (m.name === 'STATUSTEXT') {
            manager.onText(srcSysid, m.text.replace(/\0/g, '').trim(), now);
        } else if (m.name === 'COMMAND_ACK' && onAck) {
            onAck(srcSysid, m.result);
        } else if (m.name === 'FILE_TRANSFER_PROTOCOL') {
            // The generated library overwrites the `payload` field with the
            // WHOLE 254-byte message payload (mavlink.js:14886), i.e. the
            // 3-byte target_network/target_system/target_component prefix is
            // still in front of the FAB.  Hand the callback a bare 251-byte
            // FAB so it matches what sendFileTransfer takes and what
            // decodeFab reads; an offset-0 read would take the opcode from
            // the FAB's seq-low byte and recognise neither ACK nor NAK.
            // The length test keeps this safe for a short/cropped payload.
            const fab = m.payload &&
                m.payload.length >= FTP_PREFIX_LEN + FAB_LEN
                ? m.payload.slice(FTP_PREFIX_LEN) : m.payload;
            if (onFtpAck) onFtpAck(srcSysid, fab);
        } else if (m.name === 'PARAM_VALUE') {
            manager.onParamValue(srcSysid,
                m.param_id.replace(/\0/g, '').trim(), m.param_value, now);
        } else if (m.name === 'AUTOPILOT_VERSION') {
            manager.onAutopilotVersion(srcSysid, {
                flightSw: m.flight_sw_version,
                board: m.board_version,
                vendor: m.vendor_id,
                product: m.product_id,
            });
        } else {
            const fields = telemetry.fromMessage(m);
            if (fields) manager.onTelemetry(srcSysid, fields, now);
        }
    });
    return handler;
}

module.exports = { makeHandler };
