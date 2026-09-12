// link/telemetry - pure translation of decoded telemetry messages into
// the per-vehicle telemetry cache fields (spec 4.2).  The link layer
// calls fromMessage(m) per relevant message; field names here are the
// single map from streams to the telemetry shape (mirror in
// fleet/filters.js TELEMETRY_ALIAS when extending).
const { mavlink20: M } = require('../mavlink.js');

const RTK_FIX = [M.GPS_FIX_TYPE_RTK_FLOAT, M.GPS_FIX_TYPE_RTK_FIXED];

// ekfHealthy - EKF_STATUS_REPORT has a single flags word; the five
// core estimates (attitude, vel horiz/vert, pos horiz/vert) are the
// usable-health proxy for this tool.
function ekfHealthy(flags) {
    return (flags & 0x1F) === 0x1F;
}

function healthFrom(m) {
    const present = m.onboard_control_sensors_present || 0;
    const health = m.onboard_control_sensors_health || 0;
    const ok = (bit) => !!(present & bit) && !!(health & bit);
    return {
        gps: ok(M.MAV_SYS_STATUS_SENSOR_GPS),
        mag: ok(M.MAV_SYS_STATUS_SENSOR_3D_MAG),
        ekf: true,          // placeholder; refined by EKF_STATUS_REPORT
    };
}

function fromMessage(m) {
    switch (m.name) {
    case 'ATTITUDE':
        return { roll: m.roll, pitch: m.pitch,
                 yawDeg: (typeof m.yaw === 'number')
                     ? Math.round(m.yaw * 180 / Math.PI * 10) / 10
                     : undefined };
    case 'BATTERY_STATUS': {
        const t = {};
        if (Array.isArray(m.voltages) && m.voltages.length) {
            t.battVolt = m.voltages[0];
        }
        if (m.battery_remaining !== undefined && m.battery_remaining !== -1) {
            t.battPct = m.battery_remaining;
        }
        return t;
    }
    case 'GPS_RAW_INT': {
        const t = {
            gpsFix: m.fix_type,
            rtkFix: RTK_FIX.includes(m.fix_type) ? m.fix_type : null,
            satellites: m.satellites_visible,
        };
        if (typeof m.lat === 'number' && typeof m.lon === 'number') {
            t.lat = m.lat / 1e7;
            t.lon = m.lon / 1e7;
        }
        if (typeof m.cog === 'number') t.cog = m.cog / 100;
        // NOTE: no altitude here.  MAVLink's GPS_RAW_INT has no relative-altitude
        // field, and a second source for the same datum could silently disagree
        // with GLOBAL_POSITION_INT - see that case below.
        return t;
    }
    case 'GLOBAL_POSITION_INT': {
        // The ONE altitude source: the EKF-fused position, where alt is AMSL
        // (the same datum as SHOW_ORIGIN_AMSL) and relative_alt is above home,
        // both millimetres.  GPS_RAW_INT cannot supply relative altitude at all
        // (its field list has only `alt`), and MAV_DATA_STREAM_POSITION - which
        // this link already requests via MAV_DATA_STREAM_ALL - is documented as
        // "Enable LOCAL_POSITION, GLOBAL_POSITION_INT messages".
        const t = {};
        if (typeof m.alt === 'number') t.altM = m.alt / 1000;
        if (typeof m.relative_alt === 'number') t.relAltM = m.relative_alt / 1000;
        return t;
    }
    case 'RADIO_STATUS':
        return { rssi: m.rssi };
    case 'SYS_STATUS':
        return { health: healthFrom(m) };
    case 'EKF_STATUS_REPORT':
        return { health: { ekf: ekfHealthy(m.flags) } };
    default:
        return null;
    }
}

module.exports = { fromMessage, ekfHealthy };
