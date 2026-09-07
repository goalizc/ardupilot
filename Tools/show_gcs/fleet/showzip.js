// fleet/showzip - unpack a zip bundle of a dance show set (the .show files
// plus show-init.json) into a list of {name, data} entries.  Uses only
// Node's built-in zlib (inflateRaw) — no zip dependency — so it works for
// both the browser path (bytes POSTed) and the Electron path (local file
// read).  See spec: setting panel "加载舞步集 (ZIP)".
const zlib = require('zlib');

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LH_SIG = 0x04034b50;
const MAX_ENTRIES = 2000;         // sanity cap
const MAX_ENTRY = 64 * 1024 * 1024;   // per-file cap

// unzip - parse a zip byte buffer into [{name, data}] (name is a plain
// path string; data decompressed).  Non-deflate (stored) entries are copied
// as-is.  Throws on a malformed zip.
function unzip(buf) {
    if (!buf || buf.length < 22) throw new Error('bad zip: too short');
    // find EOCD from the tail (max comment 65535)
    let eocd = -1;
    const lo = Math.max(0, buf.length - 22 - 65535);
    for (let i = buf.length - 22; i >= lo; i--) {
        if (buf.readUInt32LE(i) === EOCD_SIG) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('bad zip: no EOCD');
    const entryCount = buf.readUInt16LE(eocd + 10);
    const cdOffset = buf.readUInt32LE(eocd + 16);
    if (entryCount > MAX_ENTRIES) throw new Error('zip too many entries');
    const out = [];
    let p = cdOffset;
    for (let i = 0; i < entryCount; i++) {
        if (buf.readUInt32LE(p) !== CD_SIG) throw new Error('bad zip: cd entry');
        const method = buf.readUInt16LE(p + 10);
        const compSize = buf.readUInt32LE(p + 20);
        const uncompSize = buf.readUInt32LE(p + 24);
        const nameLen = buf.readUInt16LE(p + 28);
        const extraLen = buf.readUInt16LE(p + 30);
        const commentLen = buf.readUInt16LE(p + 32);
        const lhOffset = buf.readUInt32LE(p + 42);
        const name = buf.slice(p + 46, p + 46 + nameLen).toString('utf8');
        // read the local header to locate the data
        if (buf.readUInt32LE(lhOffset) !== LH_SIG) throw new Error('bad zip: lh');
        const lhNameLen = buf.readUInt16LE(lhOffset + 26);
        const lhExtraLen = buf.readUInt16LE(lhOffset + 28);
        const dataStart = lhOffset + 30 + lhNameLen + lhExtraLen;
        const raw = buf.slice(dataStart, dataStart + compSize);
        let data;
        if (method === 0) { data = raw; }                                // stored
        else if (method === 8) { data = zlib.inflateRawSync(raw); }      // deflate
        else throw new Error(`unsupported zip method ${method}`);
        if (data.length > MAX_ENTRY) throw new Error('zip entry too big');
        out.push({ name, data });
        p += 46 + nameLen + extraLen + commentLen;
    }
    return out;
}

module.exports = { unzip };
