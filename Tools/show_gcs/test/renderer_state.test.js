// renderer_state - the renderer store is the single writer of shared
// UI state; every action mutates and notifies subscribers.
const test = require('node:test');
const assert = require('node:assert');

test('state actions update the store and notify subscribers', async () => {
    const { state, actions, subscribe } =
        await import('../renderer/core/state.js');
    let notified = 0;
    const unsub = subscribe(() => notified++);

    actions.setVehicles([{ sysid: 1, label: 'Unit-1' }]);
    assert.strictEqual(state.vehicles.length, 1);
    assert.strictEqual(notified, 1);

    actions.setMatched([1]);
    assert.deepStrictEqual(state.matched, [1]);
    actions.setMatched(null);
    assert.strictEqual(state.matched, null);

    actions.select(1);
    assert.strictEqual(state.selected, 1);
    assert.strictEqual(state.selectedSysids.size, 0);

    actions.toggleMulti(1);
    actions.toggleMulti(2);
    assert.deepStrictEqual([...state.selectedSysids], [1, 2]);
    actions.toggleMulti(1);
    assert.deepStrictEqual([...state.selectedSysids], [2]);

    actions.clearSelection();
    assert.strictEqual(state.selected, null);
    assert.strictEqual(state.selectedSysids.size, 0);

    actions.setMultiSelect([1, 2]);
    assert.deepStrictEqual([...state.selectedSysids], [1, 2]);
    actions.setMultiSelect([3]);                     // replace semantics
    assert.deepStrictEqual([...state.selectedSysids], [3]);
    actions.setMultiSelect([]);
    assert.strictEqual(state.selectedSysids.size, 0);

    actions.setView('timeline');
    assert.strictEqual(state.view, 'timeline');

    unsub();
    const n = notified;
    actions.setVehicles([]);
    assert.strictEqual(notified, n, 'unsubscribed listeners not called');
});

test('setShowDatum stores the datum and clears it', async () => {
    const { state, actions } = await import('../renderer/core/state.js');
    actions.setShowDatum({ amsl: 612.5, consistent: true });
    assert.deepStrictEqual(state.showDatum, { amsl: 612.5, consistent: true });
    actions.setShowDatum(null);
    assert.strictEqual(state.showDatum, null);
});
