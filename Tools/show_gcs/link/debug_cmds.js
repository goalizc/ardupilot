// link/debug_cmds - near-field debug command mapping (spec 5.0b).
// Pure functions return wire ops the link layer executes per vehicle;
// the renderer never touches MAVLink.  Values mirror the firmware
// handlers (GCS_Common.cpp) and the mavlink definitions:
//   PREFLIGHT_CALIBRATION 241: param1=1 gyro, param3=1 baro,
//     accelerometer action in param5 (x slot) FULL/TRIM/SIMPLE...
//   DO_START_MAG_CAL 42424 (ardupilotmega): param1 bitmask, 0 = all
//   DO_MOTOR_TEST 209: motor, throttle-type (0=percent), value, timeout
//   ARM_DISARM 400 / RUN_PREARM_CHECKS 401 / REBOOT 246 (param1=1)
//   SET_MESSAGE_INTERVAL 511: msgid, interval_us (0 stops)
const { mavlink20: M } = require('../mavlink.js');

// cmd - build a command_long op (param5 rides through as the x slot,
// which PREFLIGHT_CALIBRATION uses for accelerometer actions).
function cmd(command, params) {
    return { kind: 'cmd', cmd: command, params };
}

// calibrate(kind) - sensor calibration actions for the debug panel.
const CAL = {
    gyro: () => [1, 0, 0, 0, 0, 0, 0],
    baro: () => [0, 0, 1, 0, 0, 0, 0],
    accel: () => [0, 0, 0, 0, M.PREFLIGHT_CALIBRATION_ACCELEROMETER_FULL, 0, 0],
    level: () => [0, 0, 0, 0, M.PREFLIGHT_CALIBRATION_ACCELEROMETER_TRIM, 0, 0],
    mag: () => cmd(M.MAV_CMD_DO_START_MAG_CAL, [0, 0, 0, 0, 0, 0, 0]),
};
function calibrate(kind) {
    const mk = CAL[kind];
    if (!mk) throw new Error(`unknown calibration kind ${kind}`);
    return kind === 'mag'
        ? mk()
        : cmd(M.MAV_CMD_PREFLIGHT_CALIBRATION, mk());
}

// motorTest(n, percent, seconds) - motor instance 1-based, throttle as
// percent, timeout seconds (Copter rejects while armed).
function motorTest(n, percent, seconds) {
    return cmd(M.MAV_CMD_DO_MOTOR_TEST,
        [n, 0, percent, seconds, 0, 0, 0]);     // throttle type = percent
}

// arm/disarm - COMPONENT_ARM_DISARM (no force bit; failures surface
// as COMMAND_ACK / STATUSTEXT in the event stream).
function arm() {
    return cmd(M.MAV_CMD_COMPONENT_ARM_DISARM, [1, 0, 0, 0, 0, 0, 0]);
}
function disarm() {
    return cmd(M.MAV_CMD_COMPONENT_ARM_DISARM, [0, 0, 0, 0, 0, 0, 0]);
}
function runPrearm() {
    return cmd(M.MAV_CMD_RUN_PREARM_CHECKS, [0, 0, 0, 0, 0, 0, 0]);
}
function reboot() {
    return cmd(M.MAV_CMD_PREFLIGHT_REBOOT_SHUTDOWN, [1, 0, 0, 0, 0, 0, 0]);
}

// param read/set (spec 5.0b parameter edit: read -> change -> write)
function paramRead(name) {
    return { kind: 'param_read', name };
}
function paramSet(name, value) {
    return { kind: 'param_set', name, value,
             type: M.MAV_PARAM_TYPE_REAL32 };
}

// telemetry subscription set (spec 4.2 telemetry shape; extend here and
// in fleet/filters.js TELEMETRY_ALIAS when new fields are added).
const TELEMETRY_MSGS = [
    { msgid: M.MAVLINK_MSG_ID_ATTITUDE, key: 'att' },
    { msgid: M.MAVLINK_MSG_ID_BATTERY_STATUS, key: 'batt' },
    { msgid: M.MAVLINK_MSG_ID_GPS_RAW_INT, key: 'gps' },
    { msgid: M.MAVLINK_MSG_ID_GLOBAL_POSITION_INT, key: 'gpos' },
    { msgid: M.MAVLINK_MSG_ID_RADIO_STATUS, key: 'rssi' },
    { msgid: M.MAVLINK_MSG_ID_SYS_STATUS, key: 'sys' },
    { msgid: M.MAVLINK_MSG_ID_EKF_STATUS_REPORT, key: 'ekf' },
];

function setIntervalOp(msgid, intervalUs) {
    return cmd(M.MAV_CMD_SET_MESSAGE_INTERVAL, [msgid, intervalUs, 0, 0, 0, 0, 0]);
}
function stopIntervalOp(msgid) {
    return setIntervalOp(msgid, 0);
}
// telemetryIntervals - one start op per subscribed message.
function telemetryIntervals(intervalUs) {
    return TELEMETRY_MSGS.map((m) => setIntervalOp(m.msgid, intervalUs));
}

// actionToOps - the renderer only speaks semantic actions; this maps
// them to the wire ops the link layer executes (single extension point
// for new debug actions, spec 4.4).
function actionToOps(action, args = {}) {
    switch (action) {
    case 'calibrate': return [calibrate(args.kind)];
    case 'motor': return [motorTest(args.motor, args.percent, args.seconds)];
    case 'arm': return [arm()];
    case 'disarm': return [disarm()];
    case 'prearm': return [runPrearm()];
    case 'reboot': return [reboot()];
    case 'param_read': return [paramRead(args.name)];
    case 'param_set': return [paramSet(args.name, args.value)];
    case 'set_mode': return [{ kind: 'set_mode', modeNum: args.mode }];
    case 'subscribe':
        return args.on
            ? telemetryIntervals(args.intervalUs || 400000)
            : TELEMETRY_MSGS.map((m) => stopIntervalOp(m.msgid));
    default:
        throw new Error(`unknown debug action ${action}`);
    }
}

module.exports = {
    calibrate, motorTest, arm, disarm, runPrearm, reboot,
    paramRead, paramSet, setIntervalOp, stopIntervalOp,
    telemetryIntervals, actionToOps, TELEMETRY_MSGS,
};
