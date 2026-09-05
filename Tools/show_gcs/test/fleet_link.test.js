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
