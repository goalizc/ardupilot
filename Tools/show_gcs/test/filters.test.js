const test = require('node:test');
const assert = require('node:assert');
const { parseQuery, matchAll } = require('../fleet/filters.js');
const P = require('../protocol.js');

function state(over) {
    const v = P.newVehicleState(over.sysid || 1, over.label || 'u1');
    v.armed = !!over.armed;
    v.alert = over.alert || 'none';
    v.status = over.status || null;
    v.linkAgeMs = over.linkAgeMs || 0;
    v.connected = over.connected !== false;
    v.telemetry = over.telemetry !== undefined ? over.telemetry : null;
    if (over.group) v.group = over.group;
    return v;
}

test('stage token', () => {
    const q = parseQuery('stage:error');
    assert.ok(q(state({ status: { stageName: 'error' } })));
    assert.ok(!q(state({ status: { stageName: 'performing' } })));
});

test('alert token', () => {
    const q = parseQuery('alert:error');
    assert.ok(q(state({ alert: 'error' })));
    assert.ok(!q(state({ alert: 'warn' })));
});

test('armed token', () => {
    const q = parseQuery('armed:no');
    assert.ok(q(state({ armed: false })));
    assert.ok(!q(state({ armed: true })));
});

test('id range', () => {
    const q = parseQuery('id:3-7');
    assert.ok(q(state({ sysid: 5 })));
    assert.ok(!q(state({ sysid: 9 })));
});

test('group token', () => {
    const q = parseQuery('group:wave2');
    assert.ok(q(state({ group: 'wave2' })));
    assert.ok(!q(state({ group: 'wave3' })));
});

test('numeric comparison on telemetry', () => {
    const q = parseQuery('batt:<3.7');
    assert.ok(q(state({ telemetry: { battVolt: 3.5 } })));
    assert.ok(!q(state({ telemetry: { battVolt: 3.8 } })));
    assert.ok(!q(state({ telemetry: null })));          // no data -> no match
});

test('health token', () => {
    const q = parseQuery('health:gps');
    assert.ok(q(state({ telemetry: { health: { gps: false, ekf: true } } })));
    assert.ok(!q(state({ telemetry: { health: { gps: true } } })));
});

test('free text matches label', () => {
    const q = parseQuery('wave2');
    assert.ok(q(state({ label: 'wave2-07' })));
    assert.ok(!q(state({ label: 'wave3-07' })));
});

test('unknown token is free text', () => {
    const q = parseQuery('foo:bar');
    assert.ok(q(state({ label: 'x foo:bar y' })));
});

test('empty query matches everything', () => {
    const q = parseQuery('');
    assert.ok(q(state({ sysid: 1 })));
});

test('matchAll over a Map of vehicles', () => {
    const fm = new Map();
    for (let i = 1; i <= 5; i++) {
        fm.set(i, state({ sysid: i, alert: i === 3 ? 'error' : 'none' }));
    }
    const ids = matchAll(fm, parseQuery('alert:error'));
    assert.deepStrictEqual(ids, [3]);
});
