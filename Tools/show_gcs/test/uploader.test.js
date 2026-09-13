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

// fakeHandler - records every request and answers the way the firmware does:
// ACK/NAK carry THEIR OWN seq = request seq + 1 (GCS_FTP.cpp:747) and name
// the opcode they are answering in req_opcode.  The NAK path models the
// firmware's Rename contract so a zero-size rename is rejected exactly as
// GCS_FTP.cpp:657-677 does.
//
// opts.autoFlush === false turns the scheduled flush off: the test then
// delivers every reply itself with pump().  A test that has to await an
// immediate (to see what an accepted reply scheduled) needs this, because the
// flush would otherwise deliver the genuine reply for the request in flight on
// that same immediate and advance the session behind the assertions.
function fakeHandler(opts = {}) {
    const autoFlush = opts.autoFlush !== false;
    const sent = [];
    let ackCb = null;
    // NAK exactly as the firmware frames it: its own seq = request seq + 1,
    // req_opcode = the request being refused.
    // Replies are QUEUED and delivered from a scheduled flush, not from
    // inside sendFileTransfer(): a vehicle answers on the wire, it does not
    // answer inside our send call.  The flush runs as an immediate, so a test
    // can await setImmediate() and then assert on exactly what was sent --
    // unless it passes autoFlush:false and pumps every reply itself.
    const queued = [];
    return {
        sent,
        onFtpAck: (cb) => { ackCb = cb; },
        // pump - deliver one reply now, or everything queued so far when
        // called without a fab.  Tests use it to inject a stale reply at a
        // chosen moment.
        pump: (sysid, fab) => {
            if (fab) { if (ackCb) ackCb(sysid, fab); return; }
            while (queued.length) { const q = queued.shift(); ackCb(sysid, q); }
        },
        sendFileTransfer: (sysid, fab) => {
            const f = decodeFab(fab);
            sent.push(f);
            const malformedRename = f.opcode === FTP_OP.RENAME
                && !firmwareRenameOk(f);
            if (malformedRename) {
                // The firmware answers a bad Rename with an InvalidDataSize
                // NAK, so this fake must too.  It is queued like every other
                // reply and therefore leaves through the flush below -- the
                // negative control awaits that flush and counts the call, so
                // this branch cannot silently stop being exercised.
                queued.push(encodeFab((f.seq + 1) & 0xffff, 0, FTP_OP.NAK,
                    NAK_INVALID_DATA_SIZE, f.opcode, 0, 0,
                    Buffer.from([NAK_INVALID_DATA_SIZE])));
            } else if (f.opcode !== FTP_OP.TERMINATE) {
                // TERMINATE is the one reply this fake deliberately omits.  The
                // firmware does ACK TerminateSession (GCS_FTP.cpp:342-349, push
                // at :152), but runUpload resolves the moment it sends
                // TERMINATE, so a faithful ACK would always land after the
                // session settled -- on whichever callback onFtpAck() was
                // handed next.  That adds timing coupling between sessions, not
                // coverage, so every opcode except TERMINATE is ACKed here with
                // the reply's OWN seq = request seq + 1.
                queued.push(encodeFab((f.seq + 1) & 0xffff, 0, FTP_OP.ACK, 0,
                    f.opcode, 0, 0, Buffer.alloc(0)));
            }
            if (autoFlush) {
                setImmediate(() => {
                    while (queued.length && ackCb) ackCb(sysid, queued.shift());
                });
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
// rename, so "the firmware would have refused that rename" is measured here
// rather than assumed.  The counter is the point: the NAK arrives on the
// scheduled flush, so the assertions below only run if the test waits for it.
// Without the counter, asserting from inside the callback would pass by never
// being called at all.
test('the fake firmware rejects a zero-size rename (negative control)',
    async () => {
        const h = fakeHandler();
        let calls = 0;
        h.onFtpAck((_sysid, fab) => {
            calls++;
            const f = decodeFab(fab);
            assert.strictEqual(f.opcode, FTP_OP.NAK);
            assert.strictEqual(f.data[0], NAK_INVALID_DATA_SIZE);
        });
        h.sendFileTransfer(3, encodeFab(1, 0, FTP_OP.RENAME, 0, 0, 0, 0,
            Buffer.alloc(0)));
        assert.strictEqual(calls, 0,
            'a reply leaves on the scheduled flush, not inside send');
        await new Promise((r) => setImmediate(r));
        assert.strictEqual(calls, 1,
            'the queued NAK must actually reach the callback');
    });

// The vehicle caches its previous reply and re-sends it when a request only
// matches (sysid, compid, session, seq+1) — it does NOT compare opcode or
// path (GCS_FTP.cpp:840-845).  runUpload restarted seq at 1 for every
// upload, so a second upload's first OPEN was answered out of that cache and
// never executed on the vehicle.  These tests pin both halves of the fix:
// a handler-wide monotonic seq, and a reply that must name the opcode we
// actually sent AND carry the seq we are owed.
test('two sequential uploads through one handler do not reuse seq values',
    async () => {
        const h = fakeHandler();
        const bytes = Buffer.alloc(1200, 0x7f);   // 6 chunks at 239 B
        const r1 = await runUpload(h, 3, '/show/show.bin', bytes);
        const first = h.sent.map((f) => f.seq);
        assert.ok(r1.ok, JSON.stringify(r1));
        assert.strictEqual(h.sent.length, 8, '1 open + 6 writes + 1 terminate');
        h.sent.length = 0;
        const r2 = await runUpload(h, 3, '/show/show.bin', bytes);
        const second = h.sent.map((f) => f.seq);
        assert.ok(r2.ok, JSON.stringify(r2));
        assert.strictEqual(h.sent.length, 8);
        // The one that matters: restarting at 1 makes the vehicle answer the
        // second OPEN out of the previous upload's cached reply.
        assert.strictEqual(first.filter((x) => second.includes(x)).length, 0,
            'no seq may appear in both uploads');
        assert.strictEqual(second[0], (first[first.length - 1] + 1) & 0xffff,
            'the second upload must continue the sequence, not restart at 1');
    });

test('a reply for a request we did not send is ignored, NAK included',
    async () => {
        const h = fakeHandler();
        const p = runUpload(h, 3, '/show/show.bin', Buffer.alloc(240, 0x5a));
        assert.strictEqual(h.sent.length, 1, 'one OPEN goes out');
        // Let the OPEN's own ACK (and the single WRITE it triggers) land; from
        // here on we watch only what happens AFTER that write.
        await new Promise((r) => setImmediate(r));
        await new Promise((r) => setImmediate(r));
        const write = h.sent.find((f) => f.opcode === FTP_OP.WRITE);
        assert.ok(write, 'the write is in flight');
        h.sent.length = 0;
        // A cached NAK from a PREVIOUS session.  The vehicle re-sends its last
        // reply whenever a request only matches (sysid, compid, session,
        // seq+1) — it does NOT compare opcode or path
        // (GCS_FTP.cpp:840-845).  Delivered as-is, outside the send path.
        h.pump(3, encodeFab(1, 0, FTP_OP.NAK, 1, FTP_OP.RENAME, 0, 0,
            Buffer.from([10])));
        assert.strictEqual(
            h.sent.filter((f) => f.opcode === FTP_OP.WRITE).length, 0,
            'stale NAK must neither abort the upload nor advance it');
        // The genuine reply for the outstanding WRITE (own seq = request + 1)
        // is the one that finishes the upload.
        h.pump(3, encodeFab((write.seq + 1) & 0xffff, 0, FTP_OP.ACK, 0,
            FTP_OP.WRITE, 0, 0, Buffer.alloc(0)));
        const done = await p;
        assert.ok(done.ok, JSON.stringify(done));
        assert.ok(h.sent.some((f) => f.opcode === FTP_OP.TERMINATE),
            'the upload finished with a TERMINATE');
    });

// The guard above has two clauses and each needs its own test: the stale-reply
// test uses the wrong reqOpcode, so deleting the seq clause would leave it
// green.  Here the reqOpcode is right and only the seq is wrong.
test('a reply with our opcode but the wrong seq is ignored, NAK included',
    async () => {
        // autoFlush off, so every reply below is one this test delivered.  The
        // assertions here have to await an immediate to see what an accepted
        // reply scheduled; with the fake's own flush running, that same
        // immediate would deliver the genuine ACK for the outstanding WRITE,
        // whose next request lands in h.sent and is indistinguishable from the
        // one an accepted wrong-seq ACK would schedule.
        const h = fakeHandler({ autoFlush: false });
        // one chunk (239 B), so the genuine ACK for the outstanding WRITE ends
        // the upload: an accepted wrong-seq ACK would finish it early instead
        // of queueing another WRITE, and that shows in h.sent either way.
        const p = runUpload(h, 3, '/show/show.bin', Buffer.alloc(239, 0x5a));
        assert.strictEqual(h.sent.length, 1, 'one OPEN goes out');
        h.pump(3);                                   // hand over the OPEN ACK
        await new Promise((r) => setImmediate(r));    // the WRITE it triggers
        const write = h.sent.find((f) => f.opcode === FTP_OP.WRITE);
        assert.ok(write, 'the write is in flight');
        h.sent.length = 0;
        // Record settlement as it happens.  An accepted NAK puts nothing on the
        // wire -- it resolves the session -- so on the wire it is invisible and
        // only this can see it before the final await.
        let settled = null;
        p.then((r) => { settled = r; });
        // We are owed write.seq + 1.  Both replies below name the WRITE we are
        // waiting on, so only the seq clause can reject them: a NAK that got
        // through would abort a healthy upload, an ACK that got through would
        // advance it.
        const wrongSeq = (write.seq + 5) & 0xffff;
        h.pump(3, encodeFab(wrongSeq, 0, FTP_OP.NAK, 1, FTP_OP.WRITE, 0, 0,
            Buffer.from([10])));
        // An accepted reply acts on a microtask (the NAK resolves the promise)
        // or on an immediate (the ACK's next request).  Letting that immediate
        // run is what makes the checks below discriminate: synchronously both
        // counts are 0 whether the reply was ignored or accepted.
        await new Promise((r) => setImmediate(r));
        assert.strictEqual(settled, null,
            'a wrong-seq NAK must not abort the upload');
        assert.strictEqual(
            h.sent.filter((f) => f.opcode === FTP_OP.WRITE).length, 0,
            'a wrong-seq NAK must not advance the upload');
        h.pump(3, encodeFab(wrongSeq, 0, FTP_OP.ACK, 0, FTP_OP.WRITE, 0, 0,
            Buffer.alloc(0)));
        await new Promise((r) => setImmediate(r));
        assert.strictEqual(h.sent.length, 0,
            'a wrong-seq ACK must not advance the upload');
        // The genuine reply for the outstanding WRITE is the one that does.
        h.pump(3, encodeFab((write.seq + 1) & 0xffff, 0, FTP_OP.ACK, 0,
            FTP_OP.WRITE, 0, 0, Buffer.alloc(0)));
        const done = await p;
        assert.ok(done.ok, JSON.stringify(done));
        assert.ok(h.sent.some((f) => f.opcode === FTP_OP.TERMINATE),
            'the upload finished with a TERMINATE');
    });

// decodeSent - parse a frame the handler sent back out (same helper shape as
// test/fleet_link.test.js:74-82).
function decodeSent(buf) {
    const { MAVLink20Processor } = require('../mavlink.js');
    const dec = new MAVLink20Processor(undefined, 255, 0);
    let got = null;
    dec.on('message', (m) => { got = m; });
    dec.parseBuffer(buf);
    return got;
}

// End-to-end against the REAL handler (Task 1's wire-correct opcodes plus the
// F1 strip): a vehicle that NAKs with FileNotFound must surface as nak:10
// instead of a 20 s timeout.
test('a prefixed FileNotFound NAK from the real link is not a timeout',
    async () => {
        const { FleetManager } = require('../fleet/manager.js');
        const { makeHandler } = require('../link/fleet_link.js');
        const { mavlink20, MAVLink20Processor } = require('../mavlink.js');
        const vehicle = new MAVLink20Processor(undefined, 3, 1);   // sysid 3
        let sentReq = null;
        // onFtpAck has ONE slot and runUpload takes it, so this test drives
        // the vehicle from INSIDE the handler's send path: when the OPEN goes
        // out, the drone answers immediately with the reply it gave in the
        // baseline run — NAK 10 = MAV_FTP_ERR_FILENOTFOUND, inside a
        // 254-byte library-shaped payload (3-byte prefix + FAB).
        const handler = makeHandler(new FleetManager(), (buf) => {
            const m = decodeSent(buf);
            // 3 = the MAVLink message prefix in front of the FAB; taken as a
            // literal here so this test does not depend on Task 3b's export.
            const MSG_PREFIX_LEN = 3;
            sentReq = decodeFab(Buffer.from(m.payload, 'latin1')
                .subarray(MSG_PREFIX_LEN));
            // The message constructor takes the bare 251-byte FAB and puts
            // the 3-byte target_network/target_system/target_component prefix
            // in front of it, which is exactly the library-shaped 254-byte
            // payload the F1 fix has to strip.
            const reply = encodeFab((sentReq.seq + 1) & 0xffff, 0, FTP_OP.NAK,
                1, sentReq.opcode, 0, 0, Buffer.from([10]));
            const msg = new mavlink20.messages.file_transfer_protocol(0, 255, 1,
                reply.toString('latin1'));
            handler.ingest(Buffer.from(msg.pack(vehicle)), 3);
        });
        const r = await runUpload(handler, 3, '/show/show.bin',
            Buffer.alloc(300, 0x33), { timeoutMs: 500 });
        assert.ok(sentReq, 'the handler put an FTP request on the wire');
        assert.strictEqual(sentReq.opcode, FTP_OP.OPEN_FILE_WO);
        assert.deepStrictEqual(r, { ok: false, reason: 'nak:10' });
    });
