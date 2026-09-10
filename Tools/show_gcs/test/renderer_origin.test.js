// renderer_origin - core/origin.js is the single path for setting the show
// origin.  CF-2: applyOrigin must take the planeOrigin the SERVER returns
// (the one that actually landed) instead of leaving the stale local copy in
// place.  Otherwise the dance dial's write within one snapshot period
// (<=5 Hz) posts the OLD lat/lng back with the NEW theta, silently reverting
// the whole show reference frame.
//
// No jsdom in this testbed: the IPC boundary (window.gcs) and a minimal
// document for widgets/toast are stubbed.  The code under test is the real
// module; only its environment is faked.
const test = require('node:test');
const assert = require('node:assert');

function stubDom() {
    const el = () => ({
        id: '', textContent: '', _t: 0, style: {},
        classList: { add() {}, remove() {} },
    });
    global.document = {
        getElementById: () => null,
        createElement: el,
        body: { appendChild() {} },
    };
}

test('applyOrigin adopts the server origin and the dial writes it back',
    async () => {
        stubDom();
        const calls = [];
        global.window = { gcs: {
            planeOriginSet: async (o) => {
                calls.push(o);
                // the server normalises/echoes what it stored
                return { ok: true,
                         planeOrigin: { lat: 1, lng: 2,
                                        orientation: o.orientation || 0 } };
            },
        } };
        const { state } = await import('../renderer/core/state.js');
        const origin = await import('../renderer/core/origin.js');
        // stale local copy, as it is before the snapshot arrives
        state.planeOrigin = { lat: 9, lng: 9, orientation: 0 };
        await origin.applyOrigin({ lat: 0, lng: 0, orientation: 5 });
        assert.strictEqual(state.planeOrigin.lat, 1,
            'server origin adopted: ' + JSON.stringify(state.planeOrigin));
        assert.strictEqual(state.planeOrigin.lng, 2);
        // the dial committing right after must carry the NEW lat/lng
        await origin.applyOrientation(90);
        assert.deepStrictEqual(calls[1],
            { lat: 1, lng: 2, orientation: 90 },
            'dial write carried the stale origin: ' + JSON.stringify(calls));
    });
