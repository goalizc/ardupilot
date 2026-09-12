// filters - query language for picking groups / single vehicles.
// Tokens: key:value where key in {stage, alert, armed, auth, id, group,
// health} or a numeric comparison on a telemetry field (batt:<3.7);
// any other token is free text matched against label/sysid.
const P = require('../protocol.js');   // eslint-disable-line no-unused-vars

function parseQuery(text) {
    const tokens = (text || '').trim().split(/\s+/).filter(Boolean);
    const preds = tokens.map(parseToken);
    if (preds.length === 0) return () => true;
    return (v) => preds.every((p) => p(v));
}

function parseToken(tok) {
    const m = /^([a-z]+):(.*)$/.exec(tok);
    if (!m) return freeText(tok);
    const [, key, val] = m;
    switch (key) {
    case 'stage': return (v) => !!(v.status && v.status.stageName === val);
    case 'alert': return (v) => v.alert === val;
    case 'armed': return (v) => (val === 'yes' ? v.armed : !v.armed);
    case 'auth': {
        const want = val === 'yes';
        return (v) => !!(v.status && v.status.authorized === want);
    }
    case 'health': return healthField(val);
    case 'id': {
        const [a, b] = val.split('-').map(Number);
        return (v) => (b === undefined ? v.sysid === a
                                       : v.sysid >= a && v.sysid <= b);
    }
    case 'group': return (v) => (v.group === val);
    default: {
        // numeric comparison on a telemetry field: key:OPvalue.  key is
        // a short alias resolved here (single place to extend).
        const num = /^(<|>|<=|>=)([0-9.]+)$/.exec(val);
        if (num) {
            const field = TELEMETRY_ALIAS[key];
            if (field) return numericField(field, num[1], Number(num[2]));
        }
        return freeText(tok);          // unknown key -> literal text
    }
    }
}

// short filter keys -> telemetry field names (spec 4.2 telemetry shape).
// Extend here when new telemetry fields are added.
const TELEMETRY_ALIAS = {
    roll: 'roll', pitch: 'pitch', yaw: 'yaw',
    batt: 'battVolt', volt: 'battVolt', battpct: 'battPct',
    rssi: 'rssi', gpsfix: 'gpsFix', rtkfix: 'rtkFix', alt: 'altM',
    relalt: 'relAltM',
};

// numericField - compare a telemetry field against a value; vehicles
// without the field never match.
function numericField(field, op, val) {
    return (v) => {
        const t = v.telemetry;
        if (!t) return false;
        const got = t[field];
        if (got === undefined || got === null) return false;
        switch (op) {
        case '<': return got < val;
        case '>': return got > val;
        case '<=': return got <= val;
        case '>=': return got >= val;
        default: return false;
        }
    };
}

// healthField - health:ekf|gps|mag matches when that sensor is bad
// (the manager stores health bits as booleans, false = bad).
function healthField(name) {
    return (v) => !!(v.telemetry && v.telemetry.health
                     && v.telemetry.health[name] === false);
}

function freeText(tok) {
    const t = tok.toLowerCase();
    return (v) => (v.label || '').toLowerCase().includes(t)
        || String(v.sysid).includes(t);
}

function matchAll(vehicles, pred) {
    const out = [];
    for (const v of vehicles.values()) {
        if (pred(v)) out.push(v.sysid);
    }
    return out;
}

module.exports = { parseQuery, matchAll };
