// fleet_link - the FTP reply boundary.  The generated MAVLink library hands
// the handler a 254-byte buffer for FILE_TRANSFER_PROTOCOL (mavlink.js:14886
// does `m.payload = payload` AFTER decoding the fields, so the 3-byte
// target_network/target_system/target_component prefix is still in front of
// the FAB).  The FAB codec must therefore be fed the 3-byte-stripped slice,
// not the whole buffer: reading from offset 0 misreads the opcode as
// buf[3] (the FAB's seq-low byte), so a client recognises neither ACK nor
// NAK and every upload dies on its 20 s timeout.
const test = require('node:test');
const assert = require('node:assert');
const { FleetManager } = require('../fleet/manager.js');
const { makeHandler } = require('../link/fleet_link.js');
const { FTP_OP, FAB_LEN, FTP_PREFIX_LEN, decodeFab, encodeFab } =
    require('../link/ftp.js');

// The prefix is a property of the MAVLink message, not of the codec: this is
// how many bytes mavlink.js:14886 leaves in front of the FAB.  link/ftp.js
// exports the same number as FTP_PREFIX_LEN once the fix lands; Step 5 pins
// that the two agree.
const PREFIX_LEN = 3;

// feedReply - push one FTP reply through the link handler the way a vehicle
// sends it, and return the (sysid, fab) pair onFtpAck was called with plus the
// raw frames the handler packed on its way out.  Two different packs are in
// play and they must not be confused: the reply that gets ingested is packed
// here by a separate VEHICLE-side processor, while the frames in `sent` come
// from the product's own sendFileTransfer().  The prefix test below asserts on
// those outbound frames, so this file no longer collects them unread.
function feedReply(fab) {
    const { mavlink20, MAVLink20Processor } = require('../mavlink.js');
    const vehicle = new MAVLink20Processor(undefined, 3, 1);   // sysid 3
    const sent = [];
    const handler = makeHandler(new FleetManager(), (b) => sent.push(b));
    handler.sendFileTransfer(255, fab);
    const msg = new mavlink20.messages.file_transfer_protocol(0, 255, 1,
        fab.toString('latin1'));
    let got = null;
    handler.onFtpAck((sysid, payload) => { got = { sysid, payload }; });
    handler.ingest(Buffer.from(msg.pack(vehicle)), 3);
    return { got, sent };
}

// decodeSent - parse a frame the handler packed (same helper shape as
// test/fleet_link.test.js:74-82 and test/uploader.test.js).
function decodeSent(buf) {
    const { MAVLink20Processor } = require('../mavlink.js');
    const dec = new MAVLink20Processor(undefined, 255, 0);
    let got = null;
    dec.on('message', (m) => { got = m; });
    dec.parseBuffer(buf);
    return got;
}

test('onFtpAck strips the 3-byte MAVLink FTP prefix and passes a bare FAB',
    () => {
        const { got } = feedReply(encodeFab(7, 0, FTP_OP.ACK, 0,
            FTP_OP.OPEN_FILE_WO, 0, 0, Buffer.alloc(0)));
        assert.ok(got, 'onFtpAck must be called for an FTP reply');
        assert.strictEqual(got.sysid, 3);
        assert.strictEqual(got.payload.length, FAB_LEN,
            'the callback gets the 251-byte FAB, not the 254-byte frame payload');
        const f = decodeFab(got.payload);
        assert.strictEqual(f.opcode, FTP_OP.ACK);
        assert.strictEqual(f.reqOpcode, FTP_OP.OPEN_FILE_WO);
    });

test('onFtpAck keeps the NAK error code and its reqOpcode', () => {
    // NAK code 10 = MAV_FTP_ERR_FILENOTFOUND, the reply the vehicles gave in
    // the stage-0 evidence run (GCS_FTP.cpp:715-733, :840-845).
    const { got } = feedReply(encodeFab(8, 0, FTP_OP.NAK, 1,
        FTP_OP.OPEN_FILE_WO, 0, 0, Buffer.from([10])));
    assert.ok(got);
    const f = decodeFab(got.payload);
    assert.strictEqual(f.opcode, FTP_OP.NAK);
    assert.strictEqual(f.reqOpcode, FTP_OP.OPEN_FILE_WO);
    assert.strictEqual(f.size, 1);
    assert.strictEqual(f.data[0], 10);
});

// Negative control: without the strip, the whole 254-byte buffer is parsed as
// a FAB whose opcode is the FAB's seq-low byte.  This proves the two tests
// above cannot pass vacuously.
test('the wire payload really does carry a 3-byte prefix (negative control)',
    () => {
        const fab = encodeFab(7, 0, FTP_OP.ACK, 0, FTP_OP.OPEN_FILE_WO,
            0, 0, Buffer.alloc(0));
        const payload = Buffer.concat([Buffer.from([0, 3, 1]), fab]);
        assert.strictEqual(payload.length, PREFIX_LEN + FAB_LEN);
        const wrong = decodeFab(payload);
        assert.ok(wrong.opcode !== FTP_OP.ACK && wrong.opcode !== FTP_OP.NAK,
            'an offset-0 parse must not look like an ACK or a NAK');
    });

// The 254-byte shape the F1 fix strips is produced by the product's own
// packer, not only by the test's message constructor:
// sendFileTransfer(targetSysid, fab) packs target_network(0),
// target_system(targetSysid), target_component(1) and then the raw 251-byte
// FAB.  Pinning it keeps the outbound frames this file collects from being
// dead weight, and pins the prefix shape the strip has to remove.
test('sendFileTransfer packs the FAB behind the same 3-byte prefix', () => {
    const fab = encodeFab(9, 0, FTP_OP.ACK, 0, FTP_OP.WRITE, 0, 0,
        Buffer.alloc(0));
    const { sent } = feedReply(fab);
    assert.strictEqual(sent.length, 1, 'one FTP frame goes out');
    const frame = decodeSent(sent[0]);
    assert.ok(frame, 'the packed frame decodes');
    const payload = Buffer.from(frame.payload);
    assert.strictEqual(payload.length, PREFIX_LEN + FAB_LEN,
        'the packer must produce the 254-byte payload the strip expects');
    assert.deepStrictEqual(Array.from(payload.subarray(0, PREFIX_LEN)),
        [0, 255, 1],
        'target_network, target_system and target_component come first');
    assert.ok(payload.subarray(PREFIX_LEN).equals(fab),
        'the FAB must follow the prefix byte for byte');
});

// The 3 must not be duplicated as two independent magic numbers: the codec
// owns it and the message layer must agree with it.
test('the exported prefix length matches the message layout', () => {
    assert.strictEqual(FTP_PREFIX_LEN, PREFIX_LEN);
});
