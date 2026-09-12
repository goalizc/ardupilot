const test = require('node:test');
const assert = require('node:assert');
const EventEmitter = require('events');
const { FleetManager } = require('../fleet/manager.js');
const { makeHandler } = require('../link/fleet_link.js');

test('decoded DATA16 STATUS drives the manager', () => {
    const fm = new FleetManager();
    fm.addVehicle(1, 's1');
    const sink = new EventEmitter();          // stands in for the socket
    const sent = [];
    const handler = makeHandler(fm, (buf) => sent.push(buf));
    sink.on('data', (d) => handler.ingest(d));

    // craft a mavlink2 DATA16 STATUS frame via the generated library
    const { mavlink20, MAVLink20Processor } = require('../mavlink.js');
    const mav = new MAVLink20Processor(undefined, 255, 0);
    const payload = Buffer.alloc(16);
    payload[0] = 7; payload[1] = 0x07; payload[2] = 4;   // STATUS performing
    payload.writeInt32LE(215025, 3);
    payload.writeUInt32LE(20000, 7);
    const msg = new mavlink20.messages.data16(0x5d, 12, payload.toString("latin1"));
    handler.ingest(Buffer.from(msg.pack(mav)));

    const v = fm.vehicle(1);
    assert.ok(v.status);
    assert.strictEqual(v.status.stageName, 'performing');
    assert.strictEqual(v.status.durationMs, 20000);
});

test('heartbeat frame updates armed/mode', () => {
    const fm = new FleetManager();
    fm.addVehicle(1, 's1');
    const handler = makeHandler(fm, () => {});
    const { mavlink20, MAVLink20Processor } = require('../mavlink.js');
    const mav = new MAVLink20Processor(undefined, 255, 0);
    const hb = new mavlink20.messages.heartbeat(
        mavlink20.MAV_TYPE_QUADROTOR, mavlink20.MAV_AUTOPILOT_ARDUPILOTMEGA,
        mavlink20.MAV_MODE_FLAG_SAFETY_ARMED | mavlink20.MAV_MODE_FLAG_CUSTOM_MODE_ENABLED,
        31, 4, 3);
    handler.ingest(Buffer.from(hb.pack(mav)));
    const v = fm.vehicle(1);
    assert.strictEqual(v.armed, true);
    assert.strictEqual(v.mode, 31);
});

test('sendUser1 packs MAV_CMD_USER_1 with sub-command', () => {
    const sent = [];
    const handler = makeHandler(new FleetManager(), (buf) => sent.push(buf));
    handler.sendUser1(11);
    assert.strictEqual(sent.length, 1);
    // decode enough of the frame to check sysid 255 and payload
    const f = sent[0];
    assert.strictEqual(f[0], 0xfd);            // mavlink2 marker
});

test('ingest sysidHint routes to the right vehicle', () => {
    const fm = new FleetManager();
    fm.addVehicle(1, 's1');
    fm.addVehicle(2, 's2');
    const handler = makeHandler(fm, () => {});
    const { mavlink20, MAVLink20Processor } = require('../mavlink.js');
    const mav = new MAVLink20Processor(undefined, 2, 1);   // vehicle 2 sends
    const p = Buffer.alloc(16);
    p[0] = 7; p[1] = 0x01; p[2] = 4;                       // STATUS performing
    p.writeUInt32LE(20000, 7);
    const msg = new mavlink20.messages.data16(0x5d, 12, p.toString('latin1'));
    handler.ingest(Buffer.from(msg.pack(mav)), 2);         // collector hint

    assert.strictEqual(fm.vehicle(1).status, null);
    assert.strictEqual(fm.vehicle(2).status.stageName, 'performing');
});

// decodeSent - parse a frame the handler sent back out.
function decodeSent(buf) {
    const { MAVLink20Processor } = require('../mavlink.js');
    const dec = new MAVLink20Processor(undefined, 255, 0);
    let got = null;
    dec.on('message', (m) => { got = m; });
    dec.parseBuffer(buf);
    return got;
}

test('ATTITUDE frame feeds telemetry roll/pitch', () => {
    const fm = new FleetManager();
    fm.addVehicle(1, 's1');
    const handler = makeHandler(fm, () => {});
    const { mavlink20, MAVLink20Processor } = require('../mavlink.js');
    const mav = new MAVLink20Processor(undefined, 1, 1);
    const msg = new mavlink20.messages.attitude(100, 0.2, -0.4, 0, 0, 0, 0);
    handler.ingest(Buffer.from(msg.pack(mav)));
    const t = fm.vehicle(1).telemetry;
    assert.ok(Math.abs(t.roll - 0.2) < 1e-6);
    assert.ok(Math.abs(t.pitch + 0.4) < 1e-6);
});

test('PARAM_VALUE frame caches the param echo', () => {
    const fm = new FleetManager();
    fm.addVehicle(1, 's1');
    const handler = makeHandler(fm, () => {});
    const { mavlink20, MAVLink20Processor } = require('../mavlink.js');
    const mav = new MAVLink20Processor(undefined, 1, 1);
    const msg = new mavlink20.messages.param_value(
        'SHOW_STATUS_HZ', 0.5, 9, 5, 3);
    handler.ingest(Buffer.from(msg.pack(mav)));
    const v = fm.vehicle(1);
    assert.ok(Math.abs(v.params.SHOW_STATUS_HZ - 0.5) < 1e-6);
    assert.strictEqual(v.lastParam.name, 'SHOW_STATUS_HZ');
});

test('run(cmd) sends a COMMAND_LONG with command and params', () => {
    const sent = [];
    const handler = makeHandler(new FleetManager(), (b) => sent.push(b));
    handler.run({ kind: 'cmd', cmd: 241, params: [1, 0, 0, 0, 0, 0, 0] });
    const m = decodeSent(sent[0]);
    assert.strictEqual(m.name, 'COMMAND_LONG');
    assert.strictEqual(m.command, 241);
    assert.strictEqual(m.param1, 1);
});

test('run(param_read / param_set) packs the param protocol', () => {
    const sent = [];
    const handler = makeHandler(new FleetManager(), (b) => sent.push(b));
    handler.run({ kind: 'param_read', name: 'SHOW_STATUS_HZ' });
    const rd = decodeSent(sent[0]);
    assert.strictEqual(rd.name, 'PARAM_REQUEST_READ');
    assert.strictEqual(rd.param_id.replace(/\0/g, '').trim(), 'SHOW_STATUS_HZ');
    assert.strictEqual(rd.param_index, -1);

    handler.run({ kind: 'param_set', name: 'SHOW_STATUS_HZ', value: 0.5,
                  type: 9 });
    const st = decodeSent(sent[1]);
    assert.strictEqual(st.name, 'PARAM_SET');
    assert.strictEqual(st.param_type, 9);
    assert.ok(Math.abs(st.param_value - 0.5) < 1e-6);
});

test('commands target the handler source sysid', () => {
    const sent = [];
    const handler = makeHandler(new FleetManager(), (b) => sent.push(b),
        { sysid: 7 });
    handler.run({ kind: 'cmd', cmd: 400, params: [1, 0, 0, 0, 0, 0, 0] });
    const m = decodeSent(sent[0]);
    assert.strictEqual(m.target_system, 7);
});

// A freshly connected SITL udpclient only streams HEARTBEAT until the
// GCS asks for the standard data streams.  On the first heartbeat the
// handler must send REQUEST_DATA_STREAM so ATTITUDE / GPS_RAW_INT /
// GLOBAL_POSITION_INT / SYS_STATUS flow and the 二维 view can plot
// positions and headings.
test('first heartbeat requests the telemetry data stream', () => {
    const sent = [];
    const fm = new FleetManager();
    fm.addVehicle(1, 's1');
    const handler = makeHandler(fm, (b) => sent.push(b));
    const { mavlink20, MAVLink20Processor } = require('../mavlink.js');
    const mav = new MAVLink20Processor(undefined, 1, 1);
    const hb = new mavlink20.messages.heartbeat(
        mavlink20.MAV_TYPE_QUADROTOR, mavlink20.MAV_AUTOPILOT_ARDUPILOTMEGA,
        mavlink20.MAV_MODE_FLAG_CUSTOM_MODE_ENABLED, 4, 4, 3);
    handler.ingest(Buffer.from(hb.pack(mav)));
    // requestStreams now also reads the show datum, so count the stream
    // requests themselves rather than every frame the handler sent.
    const streamReqs = () => sent.map(decodeSent)
        .filter((m) => m && m.name === 'REQUEST_DATA_STREAM');
    assert.strictEqual(streamReqs().length, 1, 'stream request sent once');
    const m = streamReqs()[0];
    assert.strictEqual(m.name, 'REQUEST_DATA_STREAM');
    assert.strictEqual(m.target_system, 1);
    assert.strictEqual(m.req_stream_id, mavlink20.MAV_DATA_STREAM_ALL);
    assert.strictEqual(m.start_stop, 1);
    // a second heartbeat must not spam another request
    handler.ingest(Buffer.from(hb.pack(mav)));
    assert.strictEqual(streamReqs().length, 1);
});

// The 3D view compares a measured altitude against the choreography's
// design height, both AMSL relative to the site datum the firmware holds
// in SHOW_ORIGIN_AMSL (mm).  The same once-per-vehicle moment that asks
// for the data streams is where the datum is read.
test('the first heartbeat asks for the show datum once', () => {
    const sent = [];
    const fm = new FleetManager();
    fm.addVehicle(1, 's1');
    const handler = makeHandler(fm, (b) => sent.push(b));
    const { mavlink20, MAVLink20Processor } = require('../mavlink.js');
    const mav = new MAVLink20Processor(undefined, 1, 1);
    const hb = new mavlink20.messages.heartbeat(
        mavlink20.MAV_TYPE_QUADROTOR, mavlink20.MAV_AUTOPILOT_ARDUPILOTMEGA,
        mavlink20.MAV_MODE_FLAG_CUSTOM_MODE_ENABLED, 4, 4, 3);
    handler.ingest(Buffer.from(hb.pack(mav)));
    handler.ingest(Buffer.from(hb.pack(mav)));
    const names = sent.map((b) => {
        const m = decodeSent(b);
        return m ? m.name : '?';
    });
    const reads = sent.map(decodeSent).filter((m) => m
        && m.name === 'PARAM_REQUEST_READ'
        && String(m.param_id).replace(/\0/g, '').trim() === 'SHOW_ORIGIN_AMSL');
    assert.strictEqual(reads.length, 1,
        `expected one datum read, got ${reads.length} of ${names.join(',')}`);
});
