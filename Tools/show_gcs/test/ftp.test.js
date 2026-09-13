// ftp - MAVLink FILE_TRANSFER_PROTOCOL (FTP) FAB payload codec and
// session state machine.
const test = require('node:test');
const assert = require('node:assert');
const { encodeFab, decodeFab, FTP_OP, FAB_LEN } = require('../link/ftp.js');

test('encodeFab packs a 251-byte file_transfer_protocol payload', () => {
    const data = Buffer.from('/show/show.bin\0', 'latin1');
    const buf = encodeFab(7, 0, FTP_OP.OPEN_FILE_WO, data.length, 0, 0, 0, data);
    assert.strictEqual(buf.length, 251);
    assert.strictEqual(buf.readUInt16LE(0), 7);   // seq
    assert.strictEqual(buf[2], 0);                 // session
    assert.strictEqual(buf[3], FTP_OP.OPEN_FILE_WO);
    assert.strictEqual(buf[4], data.length);       // size
    assert.strictEqual(buf[5], 0);                 // req_opcode
    assert.strictEqual(buf[6], 0);                 // burst
    assert.strictEqual(buf.readUInt32LE(8), 0);    // offset
    assert.strictEqual(buf.slice(12, 12 + data.length).toString('latin1'),
        '/show/show.bin\0');
});

test('decodeFab inverts encodeFab', () => {
    const data = Buffer.from('DATA', 'latin1');
    const buf = encodeFab(9, 1, FTP_OP.WRITE, 4, 0, 0, 2048, data);
    const f = decodeFab(buf);
    assert.strictEqual(f.seq, 9);
    assert.strictEqual(f.session, 1);
    assert.strictEqual(f.opcode, FTP_OP.WRITE);
    assert.strictEqual(f.offset, 2048);
    assert.strictEqual(f.data.toString('latin1'), 'DATA');
});

test('decodeFab reads a zero-length data (rename/terminate)', () => {
    const buf = encodeFab(3, 0, FTP_OP.RENAME, 0, 0, 0, 0, Buffer.alloc(0));
    const f = decodeFab(buf);
    assert.strictEqual(f.opcode, FTP_OP.RENAME);
    assert.strictEqual(f.size, 0);
    assert.strictEqual(f.data.length, 0);
});

// FtpSession - tracks the current op and retries on a missing ack.
test('FtpSession sends open, tracks ack, retries write on no ack', () => {
    const { FtpSession, FTP_OP } = require('../link/ftp.js');
    const sent = [];
    const ses = new FtpSession((op, fab) => { sent.push(op); }, 3,
        { timeoutMs: 100, maxTries: 2 });
    const path = Buffer.from('/show/show.bin\0', 'latin1');
    ses.open(path);
    assert.strictEqual(sent[0], 'OPEN_FILE_WO');
    assert.strictEqual(ses._pending, 'OPEN_FILE_WO');
    ses.onAck();            // open acked -> pending cleared
    assert.strictEqual(ses._pending, null);
    ses.write(Buffer.from('abc', 'latin1'), 0);
    assert.strictEqual(sent[1], 'WRITE');
    // no ack -> tick twice retries the write
    const now = Date.now();
    ses.tick(now + 200);   // past deadline -> retry write
    ses.tick(now + 400);   // again -> give up (maxTries)
    assert.ok(sent.filter((o) => o === 'WRITE').length >= 2,
        'write should be retried');
});

test('FtpSession gives up after maxTries', () => {
    const { FtpSession } = require('../link/ftp.js');
    const sent = [];
    const ses = new FtpSession((op, fab) => { sent.push(op); }, 3,
        { timeoutMs: 100, maxTries: 2 });
    ses.open(Buffer.from('/x\0', 'latin1'));
    ses._pending = 'OPEN_FILE_WO';   // never acked
    const now = Date.now();
    ses.tick(now + 300); ses.tick(now + 400);    // exceed timeout -> tries exhausted
    assert.strictEqual(ses._pending, null);   // gave up
});

// ftp.test.js 追加。
// 注意：本文件顶部第 5 行**已经**导入了 FTP_OP，第 3 行导入了 assert ——
// 这里绝不能再写 `const { FTP_OP } = require('../link/ftp.js')`：重复的 const
// 声明会让整个测试文件 SyntaxError（本仓库已经因为同类问题炸过一次）。
// The opcodes are MAVLink WIRE values, not an internal enum: a wrong number is
// rejected by the firmware's default branch (GCS_FTP.cpp:679-687 -> NAK
// UnknownCommand), which is exactly how this file shipped a table that had
// never transferred a byte.  Pin the NUMBERS.  The pre-existing tests only
// round-tripped FTP_OP.WRITE into a FAB and back, which is invariant under any
// wrong value — that is why the wrong table stayed green.
test('FTP opcodes match the generated MAVLink enum', () => {
    assert.strictEqual(FTP_OP.TERMINATE, 1);
    assert.strictEqual(FTP_OP.WRITE, 7);
    assert.strictEqual(FTP_OP.OPEN_FILE_WO, 11);
    assert.strictEqual(FTP_OP.RENAME, 13);
    assert.strictEqual(FTP_OP.ACK, 128);
    assert.strictEqual(FTP_OP.NAK, 129);
});
