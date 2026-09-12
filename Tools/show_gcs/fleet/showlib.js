// fleet/showlib - load a show file set (firmware SHOW format) into a
// GCS show library.  Pure parser, aligned with AC_ShowManager::ShowFile.
const MAGIC = Buffer.from('SHOW');
const HEADER_SIZE = 28;
const EVENT_POSITION = 1;
const EVENT_POS_SIZE = 25;   // type(1)+t_ms(4)+pos_x/y/z(12)+vel_x/y/z(6)+yaw(2)=25

// parseShow - parse one firmware SHOW file.  Returns
//   { ok: true, info: { droneId, durationMs, designed:{x,y,z}, crc } }
//   { ok: false, reason }
// `designed` is the design-frame C_g position (x=east, y=north, z=up, metres)
// of the show's first position frame, from the show's own coordinates.
function parseShow(buf) {
    if (!buf || buf.length < 4 + HEADER_SIZE
        || !buf.slice(0, 4).equals(MAGIC)) {
        return { ok: false, reason: 'INVALID_MAGIC' };
    }
    const version = buf.readUInt8(4);
    // v1 and v2 share this 28-byte header layout (see AC_ShowManager/ShowFile.h);
    // the firmware requires 2, older GCS-made sets say 1.  Accept both, reject
    // anything else.
    if (version !== 1 && version !== 2) {
        return { ok: false, reason: 'UNSUPPORTED_VERSION' };
    }
    const droneId = buf.readUInt16LE(6);
    const durationMs = buf.readUInt32LE(8);
    const eventCount = buf.readUInt32LE(12);
    const keyframeCount = buf.readUInt32LE(16);
    const lightCount = buf.readUInt32LE(20);
    if (eventCount !== keyframeCount + lightCount) {
        return { ok: false, reason: 'BAD_EVENT_COUNT' };
    }
    // scan events after the header for the first position frame
    let p = 4 + HEADER_SIZE;
    let designed = null;
    for (let i = 0; i < eventCount; i++) {
        const type = buf.readUInt8(p);
        if (type === EVENT_POSITION) {
            // FIRMWARE CONTRACT (see make_showset.js): the file frame IS the
            // design frame C_g - pos_x = east, pos_y = north, pos_z = up.
            // A straight read; the old nedToDesign() call swapped x/y and would
            // have negated z, which mirrored real firmware v2 files.
            const px = buf.readInt32LE(p + 5);   // pos_x_mm = 东 (east)
            const py = buf.readInt32LE(p + 9);   // pos_y_mm = 北 (north)
            const pz = buf.readInt32LE(p + 13);  // pos_z_mm = 上正 (up)
            designed = { x: px / 1000, y: py / 1000, z: pz / 1000 };
            break;
        }
        // skip to the next event (type1=25 bytes, type2=9 bytes)
        p += (type === EVENT_POSITION ? EVENT_POS_SIZE : 9);
    }
    if (!designed) return { ok: false, reason: 'NO_POSITION_FRAME' };
    return { ok: true,
             info: { droneId, durationMs, designed, crc: 0 } };
}

// parseInit - parse the show-init.json metadata.  Fields are the design
// frame C_g (x=east, y=north, metres).  Malformed -> empty, tolerated.
function parseInit(text) {
    let j;
    try { j = JSON.parse(text || '{}'); } catch (e) {
        return { originRequired: false, entries: [] };
    }
    return { originRequired: !!j.origin_required, entries: j.entries || [] };
}

// loadShowset - build a show library set from a directory's files and an
// optional init-text.  `files` = [{name, buf}].  designed positions prefer
// show-init.json; otherwise fall back to each file's first frame.
function loadShowset(dir, { files, initText }) {
    const init = parseInit(initText);
    const byFile = {};
    for (const en of init.entries) byFile[en.file] = en;
    const out = [];
    for (const f of files || []) {
        // HTTP transport sends binary as base64; Electron passes a Buffer.
        const buf = typeof f.buf === 'string' ? Buffer.from(f.buf, 'base64') : f.buf;
        const r = parseShow(buf);
        if (!r.ok) return { ok: false, reason: r.reason + ':' + f.name };
        const meta = byFile[f.name];
        // x/y come from the show-init metadata (the assigned formation slot -
        // gen_show.py files hover at the origin for their first frames, so the
        // first position frame is NOT the slot), but the HEIGHT only exists in
        // the file.  Taking the meta wholesale dropped z and flattened every
        // design point onto the ground, which is the one thing the 3D view is
        // for; a future init that carries its own z still wins.
        const designed = meta
            ? { x: +meta.x, y: +meta.y,
                z: meta.z !== undefined ? +meta.z : r.info.designed.z }
            : r.info.designed;
        out.push({ name: f.name, droneId: r.info.droneId,
                   durationMs: r.info.durationMs, designed, crc: r.info.crc });
    }
    return { ok: true,
             showset: { name: String(dir).split(/[\\/]/).pop(), dir,
                        files: out, originRequired: init.originRequired } };
}

module.exports = { parseShow, parseInit, loadShowset, MAGIC, HEADER_SIZE };
