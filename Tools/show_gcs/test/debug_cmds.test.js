// debug_cmds - command mapping for the near-field debug panel
// (spec 5.0b).  Pure: every function returns a wire op consumed by the
// link layer; the renderer never builds MAVLink itself.
const test = require('node:test');
const assert = require('node:assert');
const { mavlink20 } = require('../mavlink.js');
const { calibrate, motorTest, arm, disarm, runPrearm, reboot,
    paramRead, paramSet, setIntervalOp, stopIntervalOp,
    telemetryIntervals, TELEMETRY_MSGS } = require('../link/debug_cmds.js');

test('calibration kinds map to MAV_CMD_PREFLIGHT_CALIBRATION', () => {
    const C = mavlink20.MAV_CMD_PREFLIGHT_CALIBRATION;
    assert.deepStrictEqual(calibrate('gyro'),
        { kind: 'cmd', cmd: C, params: [1, 0, 0, 0, 0, 0, 0] });
    assert.deepStrictEqual(calibrate('baro'),
        { kind: 'cmd', cmd: C, params: [0, 0, 1, 0, 0, 0, 0] });
    // accelerometer actions ride param5 (the x slot of the converted
    // command), per firmware GCS_Common.cpp _handle_command_preflight_calibration
    assert.deepStrictEqual(calibrate('accel'),
        { kind: 'cmd', cmd: C, params: [0, 0, 0, 0,
            mavlink20.PREFLIGHT_CALIBRATION_ACCELEROMETER_FULL, 0, 0] });
    assert.deepStrictEqual(calibrate('level'),
        { kind: 'cmd', cmd: C, params: [0, 0, 0, 0,
            mavlink20.PREFLIGHT_CALIBRATION_ACCELEROMETER_TRIM, 0, 0] });
    assert.deepStrictEqual(calibrate('mag'),
        { kind: 'cmd', cmd: mavlink20.MAV_CMD_DO_START_MAG_CAL,
          params: [0, 0, 0, 0, 0, 0, 0] });
});

test('unknown calibration kind throws', () => {
    assert.throws(() => calibrate('nope'));
});

test('motor test maps instance/percent/timeout', () => {
    assert.deepStrictEqual(motorTest(3, 12, 2),
        { kind: 'cmd', cmd: mavlink20.MAV_CMD_DO_MOTOR_TEST,
          params: [3, 0, 12, 2, 0, 0, 0] });     // throttle type = percent
});

test('system commands map to their MAV_CMD values', () => {
    assert.deepStrictEqual(arm(), { kind: 'cmd',
        cmd: mavlink20.MAV_CMD_COMPONENT_ARM_DISARM, params: [1, 0, 0, 0, 0, 0, 0] });
    assert.deepStrictEqual(disarm(), { kind: 'cmd',
        cmd: mavlink20.MAV_CMD_COMPONENT_ARM_DISARM, params: [0, 0, 0, 0, 0, 0, 0] });
    assert.deepStrictEqual(runPrearm(), { kind: 'cmd',
        cmd: mavlink20.MAV_CMD_RUN_PREARM_CHECKS, params: [0, 0, 0, 0, 0, 0, 0] });
    assert.deepStrictEqual(reboot(), { kind: 'cmd',
        cmd: mavlink20.MAV_CMD_PREFLIGHT_REBOOT_SHUTDOWN, params: [1, 0, 0, 0, 0, 0, 0] });
});

test('param read/set ops', () => {
    assert.deepStrictEqual(paramRead('SHOW_STATUS_HZ'),
        { kind: 'param_read', name: 'SHOW_STATUS_HZ' });
    assert.deepStrictEqual(paramSet('SHOW_STATUS_HZ', 0.5),
        { kind: 'param_set', name: 'SHOW_STATUS_HZ', value: 0.5,
          type: mavlink20.MAV_PARAM_TYPE_REAL32 });
});

test('telemetry interval ops cover the subscribed message set', () => {
    assert.ok(TELEMETRY_MSGS.length >= 5);
    for (const m of TELEMETRY_MSGS) {
        assert.ok(m.msgid > 0 && m.key);
        const op = setIntervalOp(m.msgid, 500000);
        assert.deepStrictEqual(op,
            { kind: 'cmd', cmd: mavlink20.MAV_CMD_SET_MESSAGE_INTERVAL,
              params: [m.msgid, 500000, 0, 0, 0, 0, 0] });
    }
    assert.deepStrictEqual(stopIntervalOp(30),
        { kind: 'cmd', cmd: mavlink20.MAV_CMD_SET_MESSAGE_INTERVAL,
          params: [30, 0, 0, 0, 0, 0, 0] });
});

test('telemetryIntervals builds start ops for every message', () => {
    const ops = telemetryIntervals(400000);
    assert.strictEqual(ops.length, TELEMETRY_MSGS.length);
    assert.ok(ops.every((o) => o.params[0] > 0 && o.params[1] === 400000));
});

test('the telemetry subscription includes the altitude source', () => {
    const M = mavlink20;
    assert.ok(TELEMETRY_MSGS.some(
        (m) => m.msgid === M.MAVLINK_MSG_ID_GLOBAL_POSITION_INT),
    'GLOBAL_POSITION_INT must be subscribed for altM/relAltM to arrive');
});

test('actionToOps maps semantic actions to wire ops', () => {
    const { actionToOps } = require('../link/debug_cmds.js');
    assert.strictEqual(actionToOps('calibrate', { kind: 'gyro' })[0].params[0], 1);
    const motor = actionToOps('motor', { motor: 2, percent: 10, seconds: 1 })[0];
    assert.deepStrictEqual([motor.cmd, motor.params[0], motor.params[2]],
        [mavlink20.MAV_CMD_DO_MOTOR_TEST, 2, 10]);
    assert.strictEqual(actionToOps('reboot')[0].cmd,
        mavlink20.MAV_CMD_PREFLIGHT_REBOOT_SHUTDOWN);
    assert.strictEqual(actionToOps('set_mode', { mode: 9 })[0].modeNum, 9);
    const sub = actionToOps('subscribe', { on: true });
    assert.strictEqual(sub.length, TELEMETRY_MSGS.length);
    const unsub = actionToOps('subscribe', { on: false });
    assert.ok(unsub.every((o) => o.params[1] === 0));
    assert.throws(() => actionToOps('nope'));
});
