// uploader - drive a MAVLink FTP session to completion for one vehicle,
// using a handler that exposes sendFileTransfer(sysid, fab) and
// onFtpAck(cb) (from link/fleet_link.js).
//
// The fake below models the firmware's FTP contract closely enough to
// catch a malformed request, not merely to ACK everything: GCS_FTP.cpp
// validates each opcode before acting, and a client that ignores that
// validation will report success/failure incorrectly.
const test = require('node:test');
const assert = require('node:assert');
const { runUpload } = require('../fleet/uploader.js');
const { FTP_OP, decodeFab, encodeFab } = require('../link/ftp.js');

// MAV_FTP_ERR_INVALIDDATASIZE.  The tests assert the uploader's plumbing
// (NAK data[0] -> reason), not this number, so a mismatch with the mavlink
// header cannot make them lie.
const NAK_INVALID_DATA_SIZE = 3;

// firmwareRenameOk - GCS_FTP.cpp:657-677 accepts a rename only when the
// payload is "old\0new\0" and size counts both names including their NULs.
function firmwareRenameOk(f) {
    if (f.size === 0 || !f.data || f.data.length !== f.size) return false;
    const nul = f.data.indexOf(0);
    return nul > 0 && f.data[f.data.length - 1] === 0;
}

// fakeHandler - records every request; ACKs the well-formed ones and NAKs
// a malformed RENAME exactly as the firmware does.
function fakeHandler() {
    const sent = [];
    let ackCb = null;
    const nak = (sysid, f) => ackCb(sysid, encodeFab(f.seq, 0, FTP_OP.NAK,
        NAK_INVALID_DATA_SIZE, f.opcode, 0, 0,
        Buffer.from([NAK_INVALID_DATA_SIZE])));
    return {
        sent,
        onFtpAck: (cb) => { ackCb = cb; },
        sendFileTransfer: (sysid, fab) => {
            const f = decodeFab(fab);
            sent.push(f);
            if (f.opcode === FTP_OP.RENAME && !firmwareRenameOk(f)) {
                nak(sysid, f);
                return;
            }
            // TERMINATE is not answered, same as the firmware
            if (f.opcode !== FTP_OP.TERMINATE) {
                ackCb(sysid, encodeFab(f.seq, 0, FTP_OP.ACK, 0, f.opcode,
                    0, 0, Buffer.alloc(0)));
            }
        },
    };
}

test('runUpload drives open -> write(s) -> terminate', async () => {
    const h = fakeHandler();
    const bytes = Buffer.alloc(600, 0x41);   // 3 chunks at 239 B
    const r = await runUpload(h, 3, '/show/show.bin', bytes);
    assert.ok(r.ok, JSON.stringify(r));
    assert.strictEqual(h.sent[0].opcode, FTP_OP.OPEN_FILE_WO);
    const writes = h.sent.filter((f) => f.opcode === FTP_OP.WRITE);
    assert.strictEqual(writes.length, 3, '600 bytes -> 3 chunks');
    assert.deepStrictEqual(writes.map((f) => f.offset), [0, 239, 478]);
    assert.strictEqual(h.sent[h.sent.length - 1].opcode, FTP_OP.TERMINATE);
    // the redundant rename (which the firmware rejects) must be gone
    assert.ok(!h.sent.some((f) => f.opcode === FTP_OP.RENAME),
        'upload must not send RENAME: OPEN_FILE_WO already targets the final path');
});

// Negative control: proves the fake above really does reject a zero-size
// rename, so the assertion in the first test cannot pass vacuously.
test('the fake firmware rejects a zero-size rename (negative control)', () => {
    const h = fakeHandler();
    h.onFtpAck((_sysid, fab) => {
        const f = decodeFab(fab);
        assert.strictEqual(f.opcode, FTP_OP.NAK);
        assert.strictEqual(f.data[0], NAK_INVALID_DATA_SIZE);
    });
    h.sendFileTransfer(3, encodeFab(1, 0, FTP_OP.RENAME, 0, 0, 0, 0,
        Buffer.alloc(0)));
});
