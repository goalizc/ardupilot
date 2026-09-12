// showlib - parse firmware SHOW files into a GCS show library.
const test = require('node:test');
const assert = require('node:assert');
const { parseShow } = require('../fleet/showlib.js');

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
  ev.writeInt32LE(0, 5);         // pos_x_mm (north) = 0
  ev.writeInt32LE(3000, 9);      // pos_y_mm (east) = 3000 -> 3m east
  ev.writeInt32LE(500, 13);      // pos_z_mm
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
  // NED(x=north=0, y=east=3) -> C_g (x=east=3, y=north=0)
  assert.ok(Math.abs(info.designed.x - 3) < 1e-6, 'x=' + info.designed.x);
  assert.ok(Math.abs(info.designed.y) < 1e-6, 'y=' + info.designed.y);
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
    // zM is the design height, up positive; the file stores NED pos_z
    // (down positive), so 8 m up is written as -8000 mm and must come back
    // out as +8 in the design frame.
    const buf = buildShow(12, -7, 3, 1000, 2, { zM: 8 });
    const r = parseShow(buf);
    assert.strictEqual(r.ok, true, r.reason);
    assert.strictEqual(r.info.designed.x, 12);
    assert.strictEqual(r.info.designed.y, -7);
    assert.strictEqual(r.info.designed.z, 8);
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
