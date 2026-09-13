// link/ftp - MAVLink FILE_TRANSFER_PROTOCOL (FTP) FAB encode/decode.
// Payload layout matches AC_ShowManager GCS_FTP::handle_file_transfer_protocol:
//   byte 0-1 seq (LE u16), 2 session, 3 opcode, 4 size, 5 req_opcode,
//   6 burst, 7 reserved, 8-11 offset (LE u32), 12+ data.
// MAVLink FTP opcodes.  These are WIRE VALUES from the generated MAVLink
// enum (MAV_FTP_OPCODE_* in common.h); the firmware switches on them and
// answers UnknownCommand for anything it does not know, so they must match
// byte for byte.  test/ftp.test.js pins each number.
const FTP_OP = {
    TERMINATE: 1, RENAME: 13,
    OPEN_FILE_WO: 11, WRITE: 7, ACK: 128, NAK: 129,
};
const FAB_LEN = 251;
// The MAVLink message layer wraps the bare 251-byte FAB in
// FILE_TRANSFER_PROTOCOL's own payload: target_network(1) + target_system(1)
// + target_component(1) + the FAB.  The codec below stays a BARE-FAB codec on
// purpose — its round-trip tests and every caller of encodeFab/decodeFab work
// on the 251-byte frame, and the offset belongs to the message layering, not
// to the codec.  Strip this prefix once, at the wire boundary in
// link/fleet_link.js.  Reading a received payload from offset 0 misreads the
// opcode as buf[3] — the FAB's seq-low byte — so no ACK or NAK is ever
// recognised.
const FTP_PREFIX_LEN = 3;

function encodeFab(seq, session, opcode, size, reqOpcode, burst, offset, data) {
    const b = Buffer.alloc(FAB_LEN);
    b.writeUInt16LE(seq & 0xffff, 0);
    b[2] = session & 0xff;
    b[3] = opcode & 0xff;
    b[4] = size & 0xff;
    b[5] = reqOpcode & 0xff;
    b[6] = burst ? 1 : 0;
    b[7] = 0;
    b.writeUInt32LE(offset & 0xffffffff, 8);
    if (data) data.copy(b, 12);
    return b;
}

function decodeFab(payload) {
    const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
    const size = buf[4];
    return {
        seq: buf.readUInt16LE(0),
        session: buf[2],
        opcode: buf[3],
        size,
        reqOpcode: buf[5],
        burst: !!buf[6],
        offset: buf.readUInt32LE(8),
        data: buf.slice(12, 12 + size),
    };
}

// FtpSession - send one FTP op at a time (open/write/rename/terminate),
// tracking the outstanding op and retrying on a missing ack.  Callers
// advance by calling the op methods and feeding ACKs with onAck().
class FtpSession {
    constructor(sendFrame, sysid, opts = {}) {
        this.sendFrame = sendFrame;
        this.sysid = sysid;
        this.session = 0;
        this._seq = 0;
        this.timeoutMs = opts.timeoutMs || 1000;
        this.maxTries = opts.maxTries || 2;
        this._pending = null;
        this._tries = 0;
        this._deadline = 0;
        this._lastOp = null;
        this._lastFab = null;
    }
    _nextSeq() { this._seq = (this._seq + 1) & 0xffff; return this._seq; }
    _send(op, fab) {
        this.sendFrame(op, fab);
        this._pending = op;
        this._lastOp = op;
        this._lastFab = fab;
        this._tries = 1;
        this._deadline = Date.now() + this.timeoutMs;
        return this._seq;
    }
    open(pathBuf) {
        return this._send('OPEN_FILE_WO',
            encodeFab(this._nextSeq(), this.session, FTP_OP.OPEN_FILE_WO,
                pathBuf.length, 0, 0, 0, pathBuf));
    }
    write(buf, offset) {
        return this._send('WRITE',
            encodeFab(this._nextSeq(), this.session, FTP_OP.WRITE,
                buf.length, 0, 0, offset, buf));
    }
    rename() {
        return this._send('RENAME',
            encodeFab(this._nextSeq(), this.session, FTP_OP.RENAME, 0, 0, 0, 0,
                Buffer.from('/show/show.bin\0', 'latin1')));
    }
    terminate() {
        return this._send('TERMINATE',
            encodeFab(this._nextSeq(), this.session, FTP_OP.TERMINATE, 0, 0, 0, 0,
                Buffer.from('/show/show.bin\0', 'latin1')));
    }
    // onAck - the vehicle acked the outstanding op; clear pending.
    onAck() {
        if (this._pending) { this._pending = null; this._tries = 0; }
    }
    // tick - retry the outstanding op after timeout, until maxTries.
    tick(now = Date.now()) {
        if (!this._pending) return;
        if (now < this._deadline) return;
        if (this._tries >= this.maxTries) {
            this._pending = null; this._lastOp = null; this._lastFab = null;
            return;
        }
        this._tries += 1;
        this._deadline = now + this.timeoutMs;
        if (this._lastFab) {
            this.sendFrame(this._lastOp, this._lastFab);
        }
    }
}

module.exports = { FTP_OP, FAB_LEN, FTP_PREFIX_LEN, encodeFab, decodeFab,
    FtpSession };
