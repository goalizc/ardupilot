// fleet/uploader - drive a MAVLink FTP session to completion for one
// vehicle.  `handler` is the vehicle's link handler exposing
// sendFileTransfer(sysid, fab) and onFtpAck(cb) (link/fleet_link.js).
// Sequence: OpenFileWO(path) -> Write(chunks) -> Terminate.
const { FTP_OP, encodeFab, decodeFab } = require('../link/ftp.js');
// A single FTP WRITE carries at most 239 bytes of data (the 251-byte FAB
// minus the 12-byte FTP header).  The firmware's FTP size field is a
// uint8, so larger chunks would be truncated.  Keep the chunk at the
// protocol limit.
const CHUNK = 239;
const TARGET_PATH = '/show/show.bin\0';   // firmware SHOW load path

// The vehicle caches its last reply and re-sends it when a request only
// matches (sysid, compid, session, reply.seq == request.seq + 1); it does NOT
// compare opcode or path (GCS_FTP.cpp:840-845).  A per-upload seq starting at
// 1 therefore makes the NEXT upload's first OPEN match the previous upload's
// cached reply, and the vehicle never executes it.  Allocate seq per handler
// (one handler == one vehicle link) so consecutive requests always differ.
// The counter is 16-bit because the FAB's seq field is, so it wraps after
// 65536 sends on one link; that is harmless because the vehicle caches only
// its most recent reply, whose seq is the immediately preceding request's + 1
// (never this request's + 1), so a wrapped request still cannot match it.
// Full pipelining / retry / resume sequence handling is stage 3's
// (2026-09-13-showfile-stage3-upload-channel.md, Task 3) — keep this minimal.
const SEQ_COUNTERS = new WeakMap();

function nextSeq(handler) {
    const n = ((SEQ_COUNTERS.get(handler) || 0) + 1) & 0xffff;
    SEQ_COUNTERS.set(handler, n);
    return n;
}

function runUpload(handler, sysid, path, bytes, opts = {}) {
    return new Promise((resolve) => {
        const timeoutMs = opts.timeoutMs || 10000;   // no ACK -> fail
        const pathBuf = Buffer.from(path + '\0', 'latin1');
        let offset = 0;
        let step = 'open';
        let ackCb = null;
        let settled = false;
        let lastOpcode = null;   // the op we are waiting for a reply to
        let lastSeq = null;      // its seq; the reply must be seq + 1

        const fail = (reason) => { if (!settled) { settled = true;
            clearTimeout(timer); resolve({ ok: false, reason }); } };
        const timer = setTimeout(() => fail('timeout'), timeoutMs);

        const send = (opcode, size, offsetVal, data) => {
            lastOpcode = opcode;
            lastSeq = nextSeq(handler);
            const fab = encodeFab(lastSeq, 0, opcode, size, 0, 0, offsetVal,
                data);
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
            // Only the reply to the request we actually sent may move us on.
            // A cached reply names an earlier opcode (and seq); acting on it
            // would both fake progress and, for a cached NAK, abort a healthy
            // upload.
            if (f.reqOpcode !== lastOpcode) return;
            if (f.seq !== ((lastSeq + 1) & 0xffff)) return;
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
                    // No RENAME.  OPEN_FILE_WO already opened the FINAL path
                    // (/show/show.bin), so the rename was both redundant and a
                    // protocol error: the firmware's Rename handler rejects a
                    // zero-size request with InvalidDataSize
                    // (GCS_FTP.cpp:657-677), which made a fully written file
                    // report failure.
                    step = 'term';
                    send(FTP_OP.TERMINATE, 0, 0, null);
                    finish({ ok: true });
                } else {
                    setImmediate(doWrite);
                }
            }
        };
        const doWrite = () => {
            const data = bytes.slice(offset, offset + CHUNK);
            // Record the chunk as written BEFORE sending: a synchronous ACK
            // (unit-test fake, or a same-tick reply) re-enters ackCb inside
            // send(), and it must observe the post-write offset to know this
            // was the last chunk.  Otherwise it queues a further write and the
            // session ends with a spurious zero-size WRITE.
            offset += data.length;
            if (offset >= bytes.length) offset = bytes.length;
            send(FTP_OP.WRITE, data.length, offset - data.length, data);
        };

        handler.onFtpAck(ackCb);
        // open
        send(FTP_OP.OPEN_FILE_WO, pathBuf.length, 0, pathBuf);
    });
}

module.exports = { runUpload, CHUNK, TARGET_PATH };
