// manager - per-fleet state model.  Holds one vehicleState per sysid
// (protocol.js), applies decoded messages and derives linkAge/alert.
const P = require('../protocol.js');

const WARN_WORDS = ['ekf', 'prearm', 'variance', 'failsafe'];

class FleetManager {
    constructor() {
        this._v = new Map();   // sysid -> vehicleState
        this._dirty = new Set();
        this._textWarnUntil = new Map();   // sysid -> ms; keyword warn expiry
    }
    addVehicle(sysid, label) {
        this._v.set(sysid, P.newVehicleState(sysid, label));
        this._dirty.add(sysid);
    }
    vehicle(sysid) { return this._v.get(sysid); }
    vehicles() { return this._v; }
    _touch(sysid) { if (this._v.has(sysid)) this._dirty.add(sysid); }

    // setVehicleLink - record how this vehicle reaches the ground station
    // (type 'udp'|'tcp', plus remote address/port when known).
    setVehicleLink(sysid, link) {
        const v = this._v.get(sysid);
        if (!v) return;
        v.link = link;
        this._touch(sysid);
    }

    onHeartbeat(sysid, armed, mode, nowMs) {
        const v = this._v.get(sysid);
        if (!v) return;
        v.connected = true; v.armed = armed; v.mode = mode;
        v.lastSeenMs = nowMs; this._touch(sysid);
    }
    onStatus(sysid, s, nowMs) {
        const v = this._v.get(sysid);
        if (!v) return;
        v.status = s; v.lastSeenMs = Math.max(v.lastSeenMs, nowMs);
        this._touch(sysid);
    }
    // onTelemetry - merge one telemetry message's fields into the
    // vehicle cache (messages arrive per sensor stream, so later calls
    // must not clobber earlier ones); health bits merge per sensor.
    onTelemetry(sysid, fields, nowMs) {
        const v = this._v.get(sysid);
        if (!v) return;
        const prev = v.telemetry || {};
        const merged = { ...prev };
        for (const [k, val] of Object.entries(fields)) {
            if (k === 'health') {
                merged.health = { ...(prev.health || {}), ...(val || {}) };
            } else {
                merged[k] = val;
            }
        }
        v.telemetry = merged;
        v.lastSeenMs = Math.max(v.lastSeenMs, nowMs);
        this._touch(sysid);
    }
    // onParamValue - cache the param echo and remember the last one
    // (the UI shows read/write receipts through it, spec 5.0b).
    onParamValue(sysid, name, value, nowMs) {
        const v = this._v.get(sysid);
        if (!v) return;
        v.params[name] = value;
        v.lastParam = { name, value };
        v.lastSeenMs = Math.max(v.lastSeenMs, nowMs);
        this._touch(sysid);
    }
    // onAutopilotVersion - record the firmware version summary.
    onAutopilotVersion(sysid, summary) {
        const v = this._v.get(sysid);
        if (!v) return;
        v.autopilot = summary;
        this._touch(sysid);
    }
    onClock(sysid, c) {
        const v = this._v.get(sysid);
        if (!v) return;
        v.clock = c; this._touch(sysid);
    }
    onText(sysid, text, nowMs) {
        const v = this._v.get(sysid);
        if (!v) return;
        v.lastStatustext = text; this._touch(sysid);
        const low = text.toLowerCase();
        if (WARN_WORDS.some((w) => low.includes(w))) {
            // keyword alert stays visible for a while (expires after 10s)
            this._textWarnUntil.set(sysid, nowMs + 10000);
        }
    }

    // refreshDerived - recompute linkAge/alert for every vehicle and
    // return the sysids that changed since the previous call.
    refreshDerived(nowMs, lostAfterMs = 3000) {
        for (const [sysid, v] of this._v) {
            v.linkAgeMs = v.connected ? nowMs - v.lastSeenMs : 0;
            let alert = 'none';
            if (v.status && v.status.stageName === 'error') {
                alert = 'error';
            } else if (v.connected && v.linkAgeMs >= lostAfterMs) {
                alert = 'warn';
            } else if (this._textWarnUntil.get(sysid) !== undefined
                       && nowMs < this._textWarnUntil.get(sysid)) {
                alert = 'warn';
            }
            if (alert !== v.alert) { v.alert = alert; this._touch(sysid); }
        }
        const dirty = Array.from(this._dirty);
        this._dirty.clear();
        return dirty;
    }
}

module.exports = { FleetManager };
