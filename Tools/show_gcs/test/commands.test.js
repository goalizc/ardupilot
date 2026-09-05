const test = require('node:test');
const assert = require('node:assert');
const { FleetManager } = require('../fleet/manager.js');
const { CommandBus } = require('../fleet/commands.js');

test('estop fans out and tracks acks', () => {
    const fm = new FleetManager();
    fm.addVehicle(1, 'a'); fm.addVehicle(2, 'b');
    const sent = [];
    const bus = new CommandBus(fm, (sysid, msg) => sent.push([sysid, msg]));
    bus.run({ targets: [1, 2], kind: 'estop', args: { modeNum: 9 } });
    assert.strictEqual(sent.length, 2);
    bus.ack(1);
    const st = bus.status();
    assert.strictEqual(st.get(1).state, 'acked');
    assert.strictEqual(st.get(2).state, 'pending');
});

test('authorize builds START_CONFIG arguments', () => {
    const fm = new FleetManager();
    fm.addVehicle(1, 'a');
    const sent = [];
    const bus = new CommandBus(fm, (sysid, msg) => sent.push(msg));
    bus.run({ targets: [1], kind: 'authorize',
              args: { startTowSec: 215025 } });
    const m = sent[0];
    assert.strictEqual(m.user1[0], 10);          // START_CONFIG
    assert.strictEqual(m.user1[1], 215025);
    assert.strictEqual(m.user1[2], 1);           // granted
});

test('revoke clears the authorized bit', () => {
    const fm = new FleetManager();
    fm.addVehicle(1, 'a');
    const sent = [];
    const bus = new CommandBus(fm, (sysid, msg) => sent.push(msg));
    bus.run({ targets: [1], kind: 'revoke', args: { startTowSec: 215025 } });
    const m = sent[0];
    assert.strictEqual(m.user1[0], 10);
    assert.strictEqual(m.user1[2], 0);
});

test('timeout retries twice then fails', () => {
    const fm = new FleetManager();
    fm.addVehicle(1, 'a');
    const sent = [];
    const bus = new CommandBus(fm, (sysid, msg) => sent.push(msg),
                               3000, 2);
    bus.run({ targets: [1], kind: 'reload' });
    const t0 = Date.now();
    bus.tick(t0 + 4000);                 // 1st timeout
    bus.tick(t0 + 8000);                 // 2nd timeout
    bus.tick(t0 + 12000);                // exhausted
    const st = bus.status();
    assert.strictEqual(st.get(1).state, 'timeout');
    assert.strictEqual(sent.length, 3);          // original + 2 retries
});

test('unknown kind throws', () => {
    const fm = new FleetManager();
    fm.addVehicle(1, 'a');
    const bus = new CommandBus(fm, () => {});
    assert.throws(() => bus.run({ targets: [1], kind: 'nope' }));
});
