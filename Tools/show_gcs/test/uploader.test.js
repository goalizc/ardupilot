// uploader - drive a MAVLink FTP session to completion for one vehicle,
// using a handler that exposes sendFileTransfer(sysid, fab) and
// onFtpAck(cb) (from link/fleet_link.js).
const test = require('node:test');
const assert = require('node:assert');
const { runUpload } = require('../fleet/uploader.js');
const { FTP_OP, decodeFab, encodeFab } = require('../link/ftp.js');

// A fake handler that records sent FABs and ACKs each request (except
// Terminate) so the uploader's state machine advances synchronously.
function fakeHandler() {
    const sent = [];
    let ackCb = null;
    return {
        sent,
        onFtpAck: (cb) => { ackCb = cb; },
        sendFileTransfer: (sysid, fab) => {
            const f = decodeFab(fab);
            sent.push(f.opcode);
            if (f.opcode !== FTP_OP.TERMINATE) {
                // reply with an ACK fab for the same request seq
                const ack = encodeFab(f.seq, 0, FTP_OP.ACK, 0, f.opcode,
                    0, 0, Buffer.alloc(0));
                ackCb(sysid, ack);
            }
        },
    };
}

test('runUpload drives open->write(s)->rename->terminate', async () => {
    const h = fakeHandler();
    const bytes = Buffer.alloc(600, 0x41);   // > 239 -> multiple chunks
    const r = await runUpload(h, 3, '/show/show.bin', bytes);
    assert.ok(r.ok, JSON.stringify(r));
    assert.strictEqual(h.sent[0], FTP_OP.OPEN_FILE_WO);
    const writes = h.sent.filter((o) => o === FTP_OP.WRITE);
    assert.ok(writes.length >= 2, 'should have >=2 writes for 600 bytes');
    assert.ok(h.sent.includes(FTP_OP.RENAME));
    assert.strictEqual(h.sent[h.sent.length - 1], FTP_OP.TERMINATE);
});
