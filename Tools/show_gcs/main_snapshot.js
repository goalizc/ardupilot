// main_snapshot - minimal per-vehicle payload for the renderer.  Only
// fields the UI needs cross the IPC boundary; the full state (status
// detail, telemetry, clock) stays in the main process and is fetched
// on demand for the detail panel.
function snapshot(fleet) {
    const vehicles = [];
    for (const v of fleet.vehicles().values()) {
        vehicles.push({
            sysid: v.sysid,
            label: v.label,
            armed: v.armed,
            mode: v.mode,
            linkAgeMs: v.linkAgeMs,
            alert: v.alert,
            stage: v.status ? v.status.stageName : 'off',
            durationMs: v.status ? v.status.durationMs : 0,
        });
    }
    return { ts: Date.now(), vehicles };
}

// vehicleDetail - full per-vehicle record for the detail panel.
function vehicleDetail(v) {
    return {
        sysid: v.sysid, label: v.label, armed: v.armed, mode: v.mode,
        connected: v.connected, linkAgeMs: v.linkAgeMs, alert: v.alert,
        status: v.status, clock: v.clock, telemetry: v.telemetry,
        lastStatustext: v.lastStatustext,
    };
}

module.exports = { snapshot, vehicleDetail };
