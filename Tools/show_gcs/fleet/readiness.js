// fleet/readiness - near-field fleet readiness evaluation (spec 5.0a).
// Pure: one row per vehicle with the STATUS gates (loaded/authorized/
// startSet/stage=waiting) plus GPS/RTK/firmware/battery telemetry
// gates; RTK and clock are reported as info columns rather than gates
// (the SITL demo has no RTK base).  Any unmet gate marks the row red
// with a concrete reason.
const BATTERY_MIN = 3.5;          // V per cell threshold for flight-ready

// versionString - pretty "4.6.0" from the AUTOPILOT_VERSION
// flight_sw_version int32 encoding (major<<24|minor<<16|patch<<8).
function versionString(sw) {
    if (sw === undefined || sw === null) return null;
    const major = (sw >> 24) & 0xff;
    const minor = (sw >> 16) & 0xff;
    const patch = (sw >> 8) & 0xff;
    return `${major}.${minor}.${patch}`;
}

// vehicleReady(v) -> { ready, reasons, parts }
function vehicleReady(v) {
    const reasons = [];
    const parts = {};
    const st = v.status;
    const t = v.telemetry;

    parts.loaded = !!(st && st.loaded);
    parts.authorized = !!(st && st.authorized);
    parts.startSet = !!(st && st.startSet);
    parts.stageWaiting = !!(st && st.stageName === 'waiting');
    if (!parts.loaded) reasons.push('舞步未加载');
    if (!parts.authorized) reasons.push('未授权');
    if (!parts.startSet) reasons.push('起播未设置');
    if (!parts.stageWaiting) reasons.push(`阶段=${st ? st.stageName : '-'}，需 waiting`);

    if (!t) {
        reasons.push('遥测未订阅');
    } else {
        parts.gpsFix = t.gpsFix;
        parts.rtkFix = t.rtkFix ?? null;
        parts.battVolt = t.battVolt;
        parts.gpsOk = typeof t.gpsFix === 'number' && t.gpsFix >= 3;
        if (!parts.gpsOk) reasons.push('GPS < 3D 定位');
        if (typeof t.battVolt === 'number' && t.battVolt < BATTERY_MIN) {
            reasons.push(`电量 ${t.battVolt.toFixed(2)}V < ${BATTERY_MIN}V`);
        }
    }
    parts.fwVersion = versionString(v.autopilot && v.autopilot.flightSw);
    if (!v.autopilot) reasons.push('固件版本未知');

    parts.clockDiffMs = v.clock
        ? Math.abs(Number(v.clock.gpsEpochUs - v.clock.internalUs)) / 1000
        : null;

    const ready = reasons.length === 0;
    return { sysid: v.sysid, label: v.label, alert: v.alert,
             stage: v.status ? v.status.stageName : '-', ready, reasons,
             parts };
}

// fleetReadiness(vehicles: Map) -> { rows, readyCount, total, versionConsistent }
function fleetReadiness(vehicles) {
    const rows = [];
    let versionConsistent = true;
    let knownVersion = null;
    for (const v of vehicles.values()) {
        const row = vehicleReady(v);
        rows.push(row);
        const ver = row.parts.fwVersion;
        if (ver !== null) {
            if (knownVersion === null) knownVersion = ver;
            else if (knownVersion !== ver) versionConsistent = false;
        }
    }
    return {
        rows,
        readyCount: rows.filter((r) => r.ready).length,
        total: rows.length,
        versionConsistent,
        version: knownVersion,
    };
}

module.exports = { vehicleReady, fleetReadiness, versionString };
