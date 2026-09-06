// main_snapshot - minimal per-vehicle payload for the renderer.  Only
// fields the UI needs cross the IPC boundary; the full state (status
// detail, telemetry, clock) stays in the main process and is fetched
// on demand for the detail panel.  When a plane origin is configured
// and the vehicle reports GPS the snapshot also carries show-frame
// x/y and heading for the 二维 view.
const { gpsToPlane, planeHeading } = require('./fleet/geo.js');

function snapshot(fleet, origin) {
    const vehicles = [];
    for (const v of fleet.vehicles().values()) {
        const item = {
            sysid: v.sysid,
            label: v.label,
            armed: v.armed,
            mode: v.mode,
            linkAgeMs: v.linkAgeMs,
            alert: v.alert,
            stage: v.status ? v.status.stageName : 'off',
            durationMs: v.status ? v.status.durationMs : 0,
        };
        const t = v.telemetry || {};
        const hasOrigin = !!(origin && typeof origin.lat === 'number'
            && typeof origin.lng === 'number');
        if (hasOrigin && typeof t.lat === 'number'
            && typeof t.lon === 'number') {
            const p = gpsToPlane(t.lat, t.lon, origin);
            item.x = p.x;
            item.y = p.y;
            const yaw = typeof t.yawDeg === 'number' ? t.yawDeg
                : (typeof t.cog === 'number' ? t.cog : null);
            if (yaw !== null) {
                item.heading = planeHeading(yaw, origin.orientation);
            }
        }
        vehicles.push(item);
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
        link: v.link || null,
        autopilot: v.autopilot || null,
    };
}

module.exports = { snapshot, vehicleDetail };
