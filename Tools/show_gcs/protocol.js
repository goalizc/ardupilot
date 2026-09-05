// ShowProtocol - single source of truth for the SHOW ground protocol.
//
// Field names, payload layouts and stage numbering here mirror the
// firmware exactly:
//   libraries/AC_ShowManager/ShowProtocol.h   (packet types, payloads)
//   ArduCopter/mode.h ModeShow::Stage         (stage numbers)
//   ArduCopter/mode_show.cpp _stage_name()    (stage display names)
//   ArduCopter/GCS_MAVLink_Copter.cpp         (MAV_CMD_USER_1 sub-commands)
//
// Both the comm layer (main.js) and the UI (renderer) consume this
// module, so a field has exactly one name and one layout everywhere.

// ------------------------------------------------------------------ //
// MAV_CMD_USER_1 sub-commands (param1)
const SUB_CMD = Object.freeze({
    RELOAD: 0,
    CLEAR: 1,
    START_CONFIG: 10,   // param2 = start ToW (s, -1 clears), param3 = auth
    STATUS_REQUEST: 11,
    CLOCK_REQUEST: 12,
});

// ------------------------------------------------------------------ //
// packet types inside DATA16/DATA32 (payload byte 0)
const PACKET = Object.freeze({
    STATUS: 7,          // DATA16, ShowProtocol::STATUS
    CLOCK: 8,           // DATA32, ShowProtocol::CLOCK
});

// STATUS/CLOCK flags byte (same bits in both packets and in the
// firmware STATUS packet; the CLOCK packet reuses them)
const FLAG = Object.freeze({
    LOADED: 0x01,
    START_SET: 0x02,
    AUTHORIZED: 0x04,
});

// ------------------------------------------------------------------ //
// Stage numbers and display names (ModeShow::Stage / _stage_name()).
const STAGES = Object.freeze({
    0: 'off',
    1: 'init',
    2: 'waiting',
    3: 'takeoff',
    4: 'performing',
    5: 'loiter',
    6: 'rtl',
    7: 'landing',
    8: 'landed',
    9: 'error',
});
const STAGE_NUM = Object.freeze(Object.fromEntries(
    Object.entries(STAGES).map(([n, name]) => [name, Number(n)])));

// ------------------------------------------------------------------ //
// decode helpers - turn a raw DATA payload into a plain object with the
// firmware field names.  The generated JS library decodes uint8 arrays
// as latin1 strings, so normalise first (latin1 = one byte per char).
function toBytes(data) {
    if (typeof data === 'string') {
        return Buffer.from(data, 'latin1');
    }
    return Buffer.from(data);
}

function decodeStatus(data) {
    const b = toBytes(data);
    const flags = b[1];
    return {
        packetType: b[0],
        flags,
        loaded: !!(flags & FLAG.LOADED),
        startSet: !!(flags & FLAG.START_SET),
        authorized: !!(flags & FLAG.AUTHORIZED),
        stageNum: b[2],
        stageName: STAGES[b[2]] || 'unknown',
        startTowSec: b.readInt32LE(3),
        durationMs: b.readUInt32LE(7),
    };
}

function decodeClock(data) {
    const b = toBytes(data);
    const flags = b[1];
    return {
        packetType: b[0],
        flags,
        loaded: !!(flags & FLAG.LOADED),
        startSet: !!(flags & FLAG.START_SET),
        authorized: !!(flags & FLAG.AUTHORIZED),
        stageNum: b[2],
        stageName: STAGES[b[2]] || 'unknown',
        syncMode: b[3],
        gpsEpochUs: b.readBigUInt64LE(4),
        internalUs: b.readBigUInt64LE(12),
    };
}

// ------------------------------------------------------------------ //
// vehicle state object - one per fleet member.  The comm layer fills
// it, the UI renders it; every field below has one meaning everywhere.
function newVehicleState(sysid, label) {
    return {
        sysid,
        label,               // e.g. "inst0" or "Unit 3"
        connected: false,
        armed: false,
        mode: null,          // custom_mode from HEARTBEAT
        lastSeenMs: 0,       // Date.now() of the last heartbeat
        status: null,        // decodeStatus() result or null
        clock: null,         // decodeClock() result or null
        telemetry: null,     // near-field subscription cache (spec 4.2)
        lastStatustext: null,
        link: null,          // {type:'udp'|'tcp', address, port} via setVehicleLink
        params: {},          // param cache (PARAM_VALUE echoes, spec 5.0b)
        lastParam: null,     // {name, value} of the most recent PARAM_VALUE
        autopilot: null,     // AUTOPILOT_VERSION summary (spec 5.0a)
        // derived fields, refreshed by the fleet manager:
        linkAgeMs: 0,        // ms since the last heartbeat
        alert: 'none',       // 'none' | 'warn' | 'error'
    };
}

module.exports = {
    SUB_CMD, PACKET, FLAG, STAGES, STAGE_NUM,
    decodeStatus, decodeClock, newVehicleState,
};
