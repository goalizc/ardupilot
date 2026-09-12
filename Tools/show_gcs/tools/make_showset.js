#!/usr/bin/env node
// make_showset - generate a舞步集(show files + show-init.json) for
// testing the show-gcs dance functions (load / display / placement).
//
//   node tools/make_showset.js [--out DIR] [--n COUNT] [--layout l|v|grid]
//                              [--alt-m METRES]
//
// Each show file is a minimal but valid firmware SHOW file (magic + 28B
// header + position keyframes).  show-init.json records each file's design
// position in the design frame (x=东, y=北, metres) — the authoritative
// source for the designed location (parseShow's first frame is the
// fallback).  --alt-m sets one uniform design height for every drone
// (up positive); the height lives only in the files, not in the init.
const fs = require('fs');
const path = require('path');

const MAGIC = Buffer.from('SHOW');
const HEADER_SIZE = 28;
const EVENT_POSITION = 1;
const EVENT_POS_SIZE = 25;

// buildShow(pos_east_m, pos_north_m, droneId, durationMs, count) -> Buffer
// A position track from the design position, with a short outward drift so
// the file has several keyframes (and a real duration).
function buildShow(xe, yn, droneId, durationMs, count, opts = {}) {
    const version = opts.version === undefined ? 2 : opts.version;
    const zM = opts.zM === undefined ? 0 : opts.zM;      // design z, up positive
    const hdr = Buffer.alloc(HEADER_SIZE);
    hdr.writeUInt8(version, 0);
    hdr.writeUInt8(0, 1);            // flags
    hdr.writeUInt16LE(droneId, 2);   // drone_id
    hdr.writeUInt32LE(durationMs, 4);
    hdr.writeUInt32LE(count, 8);     // event_count
    hdr.writeUInt32LE(count, 12);    // keyframe_count
    hdr.writeUInt32LE(0, 16);        // light_count
    hdr.writeUInt8(0, 20);           // segment_count
    // bytes 21..27 reserved / crc
    const events = Buffer.alloc(count * EVENT_POS_SIZE);
    // FIRMWARE CONTRACT (ShowFile.h:60-62 + AC_ShowManager.cpp:563,572):
    // pos_x = 东/east, pos_y = 北/north, pos_z = 上正/up-positive.  The design
    // frame C_g is the SAME frame, so this is a straight copy with no axis swap
    // and no sign flip.
    const dte = Math.round(xe * 1000);        // pos_x_mm (东) -> int32
    const dtn = Math.round(yn * 1000);        // pos_y_mm (北) -> int32
    const dtz = Math.round(zM * 1000);        // pos_z_mm (上正)
    for (let i = 0; i < count; i++) {
        const off = i * EVENT_POS_SIZE;
        const t = Math.round((durationMs * i) / (count - 1 || 1));
        events.writeUInt8(EVENT_POSITION, off);        // type=1
        events.writeUInt32LE(t, off + 1);               // t_ms
        events.writeInt32LE(dte, off + 5);              // pos_x_mm (东)
        events.writeInt32LE(dtn, off + 9);              // pos_y_mm (北)
        events.writeInt32LE(dtz, off + 13);             // pos_z_mm (上正)
        events.writeInt16LE(0, off + 17);               // vel_x_mms
        events.writeInt16LE(0, off + 19);               // vel_y_mms
        events.writeInt16LE(0, off + 21);               // vel_z_mms
        events.writeInt16LE(0, off + 23);               // yaw_cd
    }
    return Buffer.concat([MAGIC, hdr, events]);
}

// layout positions (design frame x=东, y=北) for N drones.
function layout(n, kind) {
    const pts = [];
    for (let i = 0; i < n; i++) {
        if (kind === 'grid') {
            const col = i % 3, row = Math.floor(i / 3);
            pts.push({ x: col * 10, y: row * 10 });
        } else if (kind === 'v') {
            pts.push({ x: 0, y: i * 12 });
        } else {   // 'l' — an L formation
            // half a column on x, half up on y
            const half = (n + 1) / 2;
            if (i < Math.floor(half)) pts.push({ x: 0, y: i * 12 });
            else pts.push({ x: (i - Math.floor(half) + 1) * 12, y: 0 });
        }
    }
    return pts;
}

function main() {
    const args = process.argv.slice(2);
    const opt = (k) => (args.includes(`--${k}`) ? args[args.indexOf(`--${k}`) + 1] : null);
    const out = opt('out') || 'build/showset';
    const n = Number(opt('n') || 3);
    const kind = opt('layout') || 'l';
    const durationMs = 30000;
    let altM = 0;                                   // design height, up positive
    if (args.includes('--alt-m')) {
        altM = Number(args[args.indexOf('--alt-m') + 1]);
    }
    fs.mkdirSync(out, { recursive: true });
    const pts = layout(n, kind);
    const entries = [];
    for (let i = 0; i < n; i++) {
        const name = `show-${String(i + 1).padStart(2, '0')}.show`;
        const p = pts[i];
        const buf = buildShow(p.x, p.y, i + 1, durationMs, 8, { zM: altM });
        fs.writeFileSync(path.join(out, name), buf);
        entries.push({ file: name, x: p.x, y: p.y });
    }
    const init = { origin_required: true, units: 'm', entries };
    fs.writeFileSync(path.join(out, 'show-init.json'),
        JSON.stringify(init, null, 2) + '\n');
    console.log(`wrote ${n} show files + show-init.json to ${out}`);
    console.log(`layout=${kind} origin_required=${init.origin_required}`);
    for (const e of entries) {
        console.log(`  ${e.file}: designed (x=${e.x}, y=${e.y})`);
    }
}

// Only run the CLI when invoked directly: the parser unit tests require()
// buildShow, and an unguarded main() made that require write show files.
if (require.main === module) main();

module.exports = { buildShow };
