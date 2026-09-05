const test = require('node:test');
const assert = require('node:assert');
const P = require('../protocol.js');

// a STATUS payload exactly as the firmware builds it (STATUS_LEN=12):
// [0]=7 type, [1]=flags 0x07, [2]=stage 4 (performing), [3..7)=start tow
// 215025 LE, [7..11)=duration 20000 LE
function statusBuf() {
    const b = Buffer.alloc(16);
    b[0] = P.PACKET.STATUS; b[1] = 0x07; b[2] = 4;
    b.writeInt32LE(215025, 3); b.writeUInt32LE(20000, 7);
    return b;
}

test('decodeStatus maps firmware fields', () => {
    const s = P.decodeStatus(statusBuf());
    assert.strictEqual(s.packetType, 7);
    assert.strictEqual(s.loaded, true);
    assert.strictEqual(s.startSet, true);
    assert.strictEqual(s.authorized, true);
    assert.strictEqual(s.stageNum, 4);
    assert.strictEqual(s.stageName, 'performing');
    assert.strictEqual(s.startTowSec, 215025);
    assert.strictEqual(s.durationMs, 20000);
});

test('decodeStatus accepts latin1 string payloads (generated lib)', () => {
    const s = P.decodeStatus(statusBuf().toString('latin1'));
    assert.strictEqual(s.stageName, 'performing');
});

test('STAGES covers firmware 0..9 and names match _stage_name', () => {
    assert.deepStrictEqual(P.STAGES, {
        0: 'off', 1: 'init', 2: 'waiting', 3: 'takeoff', 4: 'performing',
        5: 'loiter', 6: 'rtl', 7: 'landing', 8: 'landed', 9: 'error' });
});

test('decodeClock reads the two u64 clocks', () => {
    const b = Buffer.alloc(32);
    b[0] = P.PACKET.CLOCK; b[1] = 0x03; b[2] = 2;
    b.writeBigUInt64LE(1788537796853615n, 4);
    b.writeBigUInt64LE(123456789n, 12);
    const c = P.decodeClock(b);
    assert.strictEqual(c.gpsEpochUs, 1788537796853615n);
    assert.strictEqual(c.internalUs, 123456789n);
    assert.strictEqual(c.stageName, 'waiting');
});

test('newVehicleState default shape', () => {
    const v = P.newVehicleState(3, 'inst2');
    assert.strictEqual(v.sysid, 3);
    assert.strictEqual(v.connected, false);
    assert.strictEqual(v.status, null);
    assert.strictEqual(v.alert, 'none');
});
