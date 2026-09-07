// fleet/uploader - drive a MAVLink FTP session to completion for one
// vehicle.  `handler` is the vehicle's link handler exposing
// sendFileTransfer(sysid, fab) and onFtpAck(cb) (link/fleet_link.js).
// Sequence: OpenFileWO(path) -> Write(chunks) -> Rename -> Terminate.
const { FTP_OP, encodeFab, decodeFab } = require('../link/ftp.js');
// A single FTP WRITE carries at most 239 bytes of data (the 251-byte FAB
// minus the 12-byte FTP header).  The firmware's FTP size field is a
// uint8, so larger chunks would be truncated.  Keep the chunk at the
// protocol limit.
const CHUNK = 239;
const TARGET_PATH = '/show/show.bin\0';   // firmware SHOW load path

function runUpload(handler, sysid, path, bytes, opts = {}) {
    return new Promise((resolve) => {
        const timeoutMs = opts.timeoutMs || 10000;   // no ACK -> fail
        const seq = [0];
        const nextSeq = () => { seq[0] = (seq[0] + 1) & 0xffff; return seq[0]; };
        const pathBuf = Buffer.from(path + '\0', 'latin1');
        let offset = 0;
        let step = 'open';
        let ackCb = null;
        let settled = false;

        const fail = (reason) => { if (!settled) { settled = true;
            clearTimeout(timer); resolve({ ok: false, reason }); } };
        const timer = setTimeout(() => fail('timeout'), timeoutMs);

        const send = (opcode, size, offsetVal, data) => {
            const fab = encodeFab(nextSeq(), 0, opcode, size, 0, 0, offsetVal, data);
            handler.sendFileTransfer(sysid, fab);
        };
        const finish = (ok, extra) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve({ ok, ...extra });
        };

        // ACK handler: advance the state machine on each ACK.  Dispatch
        // the advance asynchronously so a synchronous ACK (unit-test fake,
        // or a same-tick reply) cannot recurse to a stack overflow.
        ackCb = (srcSysid, fab) => {
            const f = fab ? decodeFab(fab) : null;
            if (!f) return;
            if (f.opcode === FTP_OP.NAK) {
                // firmware NAK: data[0] is the FTP error code
                fail('nak:' + (f.data[0] || '?'));
                return;
            }
            if (f.opcode !== FTP_OP.ACK) return;   // other -> ignore
            const prev = step;
            if (prev === 'open') {
                step = 'write';
                setImmediate(doWrite);
            } else if (prev === 'write') {
                if (offset >= bytes.length) {
                    step = 'rename';
                    send(FTP_OP.RENAME, 0, 0, null);
                } else {
                    setImmediate(doWrite);
                }
            } else if (prev === 'rename') {
                step = 'term';
                send(FTP_OP.TERMINATE, 0, 0, null);
                finish({ ok: true });
            }
        };
        const doWrite = () => {
            const data = bytes.slice(offset, offset + CHUNK);
            send(FTP_OP.WRITE, data.length, offset, data);
            offset += data.length;
            if (offset >= bytes.length) offset = bytes.length;
        };

        handler.onFtpAck(ackCb);
        // open
        send(FTP_OP.OPEN_FILE_WO, pathBuf.length, 0, pathBuf);
    });
}

module.exports = { runUpload, CHUNK, TARGET_PATH };
