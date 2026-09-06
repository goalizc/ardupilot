// link/ftp - MAVLink FILE_TRANSFER_PROTOCOL (FTP) FAB encode/decode.
// Payload layout matches AC_ShowManager GCS_FTP::handle_file_transfer_protocol:
//   byte 0-1 seq (LE u16), 2 session, 3 opcode, 4 size, 5 req_opcode,
//   6 burst, 7 reserved, 8-11 offset (LE u32), 12+ data.
const FTP_OP = {
    TERMINATE: 2, RENAME: 5,
    OPEN_FILE_WO: 115, WRITE: 117, ACK: 128,
};
const FAB_LEN = 251;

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

module.exports = { FTP_OP, FAB_LEN, encodeFab, decodeFab };
