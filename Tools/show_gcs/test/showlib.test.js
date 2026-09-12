// showlib - parse firmware SHOW files into a GCS show library.
const test = require('node:test');
const assert = require('node:assert');
const { parseShow, loadShowset } = require('../fleet/showlib.js');

// Construct a minimal SHOW fixture: magic + 28B header + 1 position frame.
function makeShow() {
  const h = Buffer.alloc(28);
  h.writeUInt8(1, 0);        // version
  h.writeUInt8(0, 1);        // flags
  h.writeUInt16LE(7, 2);     // drone_id = 7
  h.writeUInt32LE(12000, 4); // duration_ms
  h.writeUInt32LE(1, 8);     // event_count
  h.writeUInt32LE(1, 12);    // keyframe_count
  h.writeUInt32LE(0, 16);    // light_count
  h.writeUInt8(0, 20);       // segment_count
  // bytes 21..23 reserved; 24..27 crc placeholder
  const ev = Buffer.alloc(25);   // type1 pos frame
  ev.writeUInt8(1, 0);           // type=1 position
  ev.writeUInt32LE(0, 1);        // t_ms=0
  ev.writeInt32LE(-2000, 5);     // pos_x_mm (east) = -2000 -> 2m west
  ev.writeInt32LE(3000, 9);      // pos_y_mm (north) = 3000 -> 3m north
  ev.writeInt32LE(500, 13);      // pos_z_mm (up) = 500 -> 0.5m up
  ev.writeInt16LE(0, 17);        // vel_x
  ev.writeInt16LE(0, 19);        // vel_y
  ev.writeInt16LE(1500, 21);     // vel_z
  ev.writeInt16LE(0, 23);        // yaw
  return Buffer.concat([Buffer.from('SHOW'), h, ev]);
}

test('parseShow reads header, drone id, duration and first frame design position', () => {
  const { ok, info } = parseShow(makeShow());
  assert.ok(ok, 'parse should succeed');
  assert.strictEqual(info.droneId, 7);
  assert.strictEqual(info.durationMs, 12000);
  // File frame IS the design frame C_g (x=east, y=north, z=up): a straight read.
  assert.ok(Math.abs(info.designed.x + 2) < 1e-6, 'x=' + info.designed.x);
  assert.ok(Math.abs(info.designed.y - 3) < 1e-6, 'y=' + info.designed.y);
  assert.ok(Math.abs(info.designed.z - 0.5) < 1e-6, 'z=' + info.designed.z);
});

test('parseShow rejects bad magic', () => {
  const r = parseShow(Buffer.alloc(64));
  assert.strictEqual(r.ok, false);
});

test('parseInit reads entries and originRequired', () => {
    const { parseInit } = require('../fleet/showlib.js');
    const r = parseInit(JSON.stringify({ origin_required: true, units: 'm',
        entries: [{ file: 'a.show', x: 1, y: 2 }, { file: 'b.show', x: 3, y: -4 }] }));
    assert.strictEqual(r.originRequired, true);
    assert.strictEqual(r.entries.length, 2);
    assert.strictEqual(r.entries[0].x, 1);
});

test('loadShowset prefers show-init positions over first-frame', () => {
    const { loadShowset } = require('../fleet/showlib.js');
    const init = JSON.stringify({ origin_required: true, entries: [{ file: 'a.show', x: 5, y: 6 }] });
    const showset = loadShowset('dir', {
        files: [{ name: 'a.show', buf: makeShow() }],
        initText: init,
    });
    assert.ok(showset.ok);
    assert.strictEqual(showset.showset.files[0].designed.x, 5);
    assert.strictEqual(showset.showset.files[0].designed.y, 6);
});

const { buildShow } = require('../tools/make_showset.js');

test('a version 2 file is accepted and its z is kept', () => {
    // zM is the design height, up positive, and the file frame is the design
    // frame (x=east, y=north, z=up) - so it round-trips unchanged.
    const buf = buildShow(12, -7, 3, 1000, 2, { zM: 8 });
    const r = parseShow(buf);
    assert.strictEqual(r.ok, true, r.reason);
    assert.strictEqual(r.info.designed.x, 12);
    assert.strictEqual(r.info.designed.y, -7);
    assert.strictEqual(r.info.designed.z, 8);
});

test('the on-disk axes follow the firmware contract', () => {
    // Read the raw int32s of the first position frame, independently of BOTH
    // the generator and the parser.  This is the guard against the two bugs
    // cancelling again: the old generator wrote north into pos_x and the old
    // parser read pos_x back as north, so a round-trip test passed while the
    // files were mirrored for the firmware.
    const buf = buildShow(12, -7, 3, 1000, 2, { zM: 8 });
    const off = 4 + 28;                          // magic + header
    assert.strictEqual(buf.readUInt8(off), 1);           // EVENT_POSITION
    assert.strictEqual(buf.readInt32LE(off + 5), 12000);  // pos_x_mm = 东 east
    assert.strictEqual(buf.readInt32LE(off + 9), -7000);  // pos_y_mm = 北 north
    assert.strictEqual(buf.readInt32LE(off + 13), 8000);  // pos_z_mm = 上正 up
});

test('a version 1 file still parses (backwards compatibility)', () => {
    const buf = buildShow(1, 2, 4, 500, 2, { version: 1 });
    const r = parseShow(buf);
    assert.strictEqual(r.ok, true, r.reason);
    assert.strictEqual(r.info.designed.z, 0);
});

test('an unknown version is still rejected', () => {
    const buf = buildShow(1, 2, 4, 500, 2, { version: 9 });
    const r = parseShow(buf);
    assert.strictEqual(r.ok, false);
    assert.match(r.reason, /UNSUPPORTED_VERSION/);
});

test('loadShowset keeps the height the file carries', () => {
    const buf = buildShow(12, -7, 3, 1000, 2, { zM: 8 });
    const r = loadShowset('demo', {
        files: [{ name: 'show-01.show', buf }],
        initText: JSON.stringify({ origin_required: true, units: 'm',
            entries: [{ file: 'show-01.show', x: 0, y: 12 }] }),
    });
    assert.strictEqual(r.ok, true, r.reason);
    assert.strictEqual(r.showset.files[0].designed.x, 0);    // meta wins x
    assert.strictEqual(r.showset.files[0].designed.y, 12);   // meta wins y
    assert.strictEqual(r.showset.files[0].designed.z, 8);    // file wins z
});
