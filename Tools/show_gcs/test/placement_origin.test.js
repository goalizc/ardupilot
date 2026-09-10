// placement_origin - the show origin's dance orientation is the single
// source of truth: it persists through planeOriginSet and it feeds the
// placement computation, so the renderer never has to pass it.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');

process.env.SHOW_GCS_CONFIG =
    path.join(os.tmpdir(), `showgcs-placement-origin-${process.pid}.json`);

const { ShowGcsApp, actions } = require('../fleet/gcs_core.js');

function appWithOrigin(orientation) {
    const app = new ShowGcsApp({ ports: [], tcpAddrs: [] });
    const A = actions(app);
    A.planeOriginSet({ lat: -35.353261, lng: 149.175230,
                       orientation });
    return { app, A };
}

test('planeOriginSet persists the dance orientation', () => {
    const { app } = appWithOrigin(30);
    assert.strictEqual(app.planeOrigin.orientation, 30);
    const { load } = require('../settings.js');
    assert.strictEqual(load().display.planeOrigin.orientation, 30);
});

test('placementCompute uses the stored orientation as theta', () => {
    const { A } = appWithOrigin(90);
    // 设计点正东 100 m；θ=90° 后应在场地 north=-100 / east=0
    const showset = { files: [{ name: 'a', designed: { x: 100, y: 0 } }] };
    const r = A.placementCompute({ showset,
        vehicles: [{ sysid: 1, rx: 0, ry: -100 }] });
    assert.ok(r.ok);
    assert.strictEqual(r.plan.orientation, 90);
    assert.strictEqual(r.plan.match.length, 1, JSON.stringify(r.plan));
    assert.ok(r.plan.match[0].dev < 1e-6, 'dev ' + r.plan.match[0].dev);
    assert.strictEqual(r.plan.devThreshold, 1.0);
});

// T4★ 守卫：θ 与阈值只能来自服务端。客户端即使试着透传
// {orientation, devThreshold}，plan 也必须回服务端自己的值——否则
// placementCompute 里一旦有人重新加回 `...args` 透传，上面 3 条用例
// 仍会全绿，而渲染层就能单方面改掉「单一事实来源」。
test('placementCompute ignores client-supplied orientation and threshold',
    () => {
        const { A } = appWithOrigin(90);
        const showset = { files: [{ name: 'a', designed: { x: 100, y: 0 } }] };
        const r = A.placementCompute({ showset,
            vehicles: [{ sysid: 1, rx: 0, ry: -100 }],
            orientation: 0, devThreshold: 99 });
        assert.ok(r.ok);
        assert.strictEqual(r.plan.orientation, 90,
            'client overrode theta: ' + r.plan.orientation);
        assert.strictEqual(r.plan.devThreshold, 1.0,
            'client overrode the threshold: ' + r.plan.devThreshold);
    });

test('placementCompute defaults to theta=0 with no origin', () => {
    const app = new ShowGcsApp({ ports: [], tcpAddrs: [] });
    app.planeOrigin = null;
    const A = actions(app);
    const showset = { files: [{ name: 'a', designed: { x: 100, y: 0 } }] };
    const r = A.placementCompute({ showset,
        vehicles: [{ sysid: 1, rx: 100, ry: 0 }] });
    assert.strictEqual(r.plan.orientation, 0);
    assert.strictEqual(r.plan.match.length, 1);
});
