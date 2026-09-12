// main_snapshot - minimal per-vehicle payload for the renderer.  Only
// fields the UI needs cross the IPC boundary; the full state (status
// detail, telemetry, clock) stays in the main process and is fetched
// on demand for the detail panel.  When a plane origin is configured
// and the vehicle reports GPS the snapshot also carries show-frame
// x/y and heading for the 二维 view.
const { gpsToPlane, planeHeading } = require('./fleet/geo.js');

// autoOrigin - derive a default show origin from the fleet's GPS: the
// minimum latitude/longitude of all vehicles that report a position, so
// the 2D view still shows vehicle positions (relative to that south-west
// corner) before an explicit show origin is configured.
function autoOrigin(fleet) {
    let lat = Infinity, lng = Infinity, seen = false;
    for (const v of fleet.vehicles().values()) {
        const t = v.telemetry || {};
        if (typeof t.lat === 'number' && typeof t.lon === 'number') {
            lat = Math.min(lat, t.lat);
            lng = Math.min(lng, t.lon);
            seen = true;
        }
    }
    return seen ? { lat, lng, orientation: 0 } : null;
}

function snapshot(fleet, origin) {
    const vehicles = [];
    // Use the configured origin, else fall back to the fleet's min-GPS
    // corner so positions are always available for the 2D view.
    const useOrigin = (origin && typeof origin.lat === 'number'
        && typeof origin.lng === 'number') ? origin : autoOrigin(fleet);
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
        if (useOrigin && typeof t.lat === 'number'
            && typeof t.lon === 'number') {
            const p = gpsToPlane(t.lat, t.lon, useOrigin);
            item.x = p.x;
            item.y = p.y;
            item.lat = t.lat;      // absolute position, for the auto-align tool
            item.lng = t.lon;
            const yaw = typeof t.yawDeg === 'number' ? t.yawDeg
                : (typeof t.cog === 'number' ? t.cog : null);
            if (yaw !== null) {
                item.heading = planeHeading(yaw);
            }
        }
        if (typeof t.altM === 'number') item.alt = t.altM;
        if (typeof t.relAltM === 'number') item.relAlt = t.relAltM;
        // GPS 定位类型：右键基准面菜单要显示它，让操作员判断这架机自己的
        // 高度偏置可信到什么程度（单点定位不是 RTK）。
        if (typeof t.gpsFix === 'number') item.fix = t.gpsFix;
        vehicles.push(item);
    }
    // Show datum: the firmware's SHOW_ORIGIN_AMSL (millimetres, 0 = unset).
    // It is the ONE vertical reference the 3D view may compare against; when
    // the fleet disagrees the caller must not draw a vertical deviation.
    const amsls = [];
    for (const v of fleet.vehicles().values()) {
        const raw = v.params ? v.params.SHOW_ORIGIN_AMSL : undefined;
        if (typeof raw === 'number' && raw !== 0) amsls.push(raw / 1000);
    }
    const originAmsl = amsls.length ? amsls[0] : null;
    const originAmslConsistent = amsls.length > 0
        && amsls.every((a) => Math.abs(a - amsls[0]) <= 0.5);
    return { ts: Date.now(), vehicles, planeOrigin: useOrigin,
             originAmsl, originAmslConsistent };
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

module.exports = { snapshot, vehicleDetail, autoOrigin };
