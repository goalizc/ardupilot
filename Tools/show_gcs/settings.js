// settings - local ShowGCS configuration (ground-station software
// settings, not vehicle parameters).  Persisted as JSON.  Shape:
//   { groups: { "1": {name, sysids:[...]}, ... }, display: {...} }
// Primary location: SHOW_GCS_CONFIG if set, else a writable relative
// directory under this tool (Tools/show_gcs/.showgcs-data/), so the
// config survives restarts even when the home config dir is read-only
// (sandboxes / read-only deployments).
const fs = require('fs');
const path = require('path');

// dataDir - writable relative directory in this tool for persistence.
const dataDir = path.join(__dirname, '.showgcs-data');

// FILE - primary config location.
const FILE = process.env.SHOW_GCS_CONFIG
    || path.join(dataDir, 'show-gcs.json');

// fallbackFile - tool-directory runtime copy used when FILE is not
// writable (kept out of git via .gitignore).
const fallbackFile = path.join(__dirname, '.showgcs-runtime.json');

// active - the file the last successful write used (defaults to FILE).
let active = null;
function effective() { return active || FILE; }

function defaults() {
    const groups = {};
    for (let i = 1; i <= 9; i++) {
        groups[String(i)] = { name: `组 ${i}`, sysids: [] };
    }
    return { groups, display: {} };
}

function readRaw(path_) {
    return JSON.parse(fs.readFileSync(path_, 'utf8'));
}

function load(file) {
    const path_ = file || effective();
    let raw;
    try {
        raw = readRaw(path_);
    } catch (e) {
        if (path_ !== fallbackFile) {
            try { raw = readRaw(fallbackFile); } catch (e2) { return defaults(); }
        } else {
            return defaults();
        }
    }
    const d = defaults();
    try {
        // merge so newly added keys always exist
        for (const k of Object.keys(d.groups)) {
            if (!raw.groups || !raw.groups[k]) {
                if (!raw.groups) raw.groups = {};
                raw.groups[k] = { name: `组 ${k}`, sysids: [] };
            } else {
                raw.groups[k] = Object.assign(d.groups[k], raw.groups[k]);
            }
        }
        return Object.assign(d, raw);
    } catch (e) {
        return defaults();
    }
}

function save(cfg, file) {
    const path_ = file || effective();
    const candidates = path_ === fallbackFile ? [fallbackFile]
        : [path_, fallbackFile];
    for (const target of candidates) {
        try {
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, JSON.stringify(cfg, null, 2));
            active = target;
            return true;
        } catch (e) { /* try next candidate */ }
    }
    return false;
}

module.exports = { load, save, FILE, fallbackFile };
