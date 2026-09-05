// settings - local ShowGCS configuration (ground-station software
// settings, not vehicle parameters).  Persisted as JSON in
// ~/.config/show-gcs.json.  Shape:
//   { groups: { "1": {name, sysids:[...]}, ... }, display: {...} }
const fs = require('fs');
const os = require('os');
const path = require('path');

// FILE - config location.  SHOW_GCS_CONFIG lets automated drivers
// (tools/ui_drive.js) run against a throwaway file instead of the
// operator's real configuration.
const FILE = process.env.SHOW_GCS_CONFIG
    || path.join(os.homedir(), '.config', 'show-gcs.json');

function defaults() {
    const groups = {};
    for (let i = 1; i <= 9; i++) {
        groups[String(i)] = { name: `组 ${i}`, sysids: [] };
    }
    return { groups, display: {} };
}

function load(file) {
    const path_ = file || FILE;
    try {
        const raw = JSON.parse(fs.readFileSync(path_, 'utf8'));
        const d = defaults();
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
    const path_ = file || FILE;
    try {
        fs.mkdirSync(path.dirname(path_), { recursive: true });
        fs.writeFileSync(path_, JSON.stringify(cfg, null, 2));
        return true;
    } catch (e) {
        return false;
    }
}

module.exports = { load, save, FILE };
