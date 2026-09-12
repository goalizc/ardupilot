// datum_settings - 操作员指定的基准面（垂直）搭在舞步原点（水平）记录上：
// 由右键真机写入、挪动原点时保留、只有显式清除才消失。这个文件把这条生命
// 周期钉在服务端，因为设置文件才是唯一事实来源（渲染层只读快照）。
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');

process.env.SHOW_GCS_CONFIG =
    path.join(os.tmpdir(), `showgcs-datum-${process.pid}.json`);

const { ShowGcsApp, actions, loadPlaneOrigin } =
    require('../fleet/gcs_core.js');

const ORIGIN = { lat: -35.353261, lng: 149.175230, orientation: 0 };

// freshApp - 每个用例都从"没有原点"开始，避免同文件里上一条用例留下的
// inst.planeOrigin 参与本轮判定（设置文件是共享的，实例状态不是）。
function freshApp() {
    const app = new ShowGcsApp({ ports: [], tcpAddrs: [] });
    app.planeOrigin = null;
    return { app, A: actions(app) };
}

test('planeOriginSet carries the operator datum and its provenance', () => {
    const { app, A } = freshApp();
    const r = A.planeOriginSet({ ...ORIGIN, amsl: 615,
        amslFrom: { sysid: 1, at: 1700000000000, alt: 620, relAlt: 5 } });
    assert.strictEqual(r.planeOrigin.amsl, 615);
    assert.deepStrictEqual(r.planeOrigin.amslFrom,
        { sysid: 1, at: 1700000000000, alt: 620, relAlt: 5 });
    assert.strictEqual(app.planeOrigin.amsl, 615);
    const { load } = require('../settings.js');
    assert.strictEqual(load().display.planeOrigin.amsl, 615);
    assert.strictEqual(load().display.planeOrigin.amslFrom.sysid, 1);
});

test('moving the origin keeps the operator datum', () => {
    const { app, A } = freshApp();
    A.planeOriginSet({ ...ORIGIN, amsl: 615,
        amslFrom: { sysid: 1, at: 1, alt: 620, relAlt: 5 } });
    // 拖动十字/自动对齐/「在此设置原点」都不带 amsl：缺省必须理解为"保留"，
    // 否则操作员顺手挪一下原点就把辛苦挑的基准面弄丢了。
    const r = A.planeOriginSet({ ...ORIGIN, orientation: 90 });
    assert.strictEqual(r.planeOrigin.orientation, 90);
    assert.strictEqual(r.planeOrigin.amsl, 615);
    assert.strictEqual(r.planeOrigin.amslFrom.sysid, 1);
});

test('an explicit null clears the datum and 0 never becomes one', () => {
    const { app, A } = freshApp();
    A.planeOriginSet({ ...ORIGIN, amsl: 615,
        amslFrom: { sysid: 1, at: 1, alt: 620, relAlt: 5 } });
    const cleared = A.planeOriginSet({ ...ORIGIN, amsl: null });
    assert.strictEqual(cleared.planeOrigin.amsl, undefined);
    assert.strictEqual(cleared.planeOrigin.amslFrom, undefined);
    // 0 是固件的「未设置」语义（SHOW_ORIGIN_AMSL 默认 0），不能当成基准面
    const zero = A.planeOriginSet({ ...ORIGIN, amsl: 0 });
    assert.strictEqual(zero.planeOrigin.amsl, undefined);
    assert.strictEqual(app.planeOrigin.amsl, undefined);
});

test('loadPlaneOrigin brings the datum back after a restart', () => {
    const { A } = freshApp();
    A.planeOriginSet({ ...ORIGIN, amsl: 615,
        amslFrom: { sysid: 2, at: 2, alt: 610, relAlt: 0 } });
    const reloaded = loadPlaneOrigin();
    assert.strictEqual(reloaded.lat, ORIGIN.lat);
    assert.strictEqual(reloaded.orientation, 0);
    assert.strictEqual(reloaded.amsl, 615);
    assert.strictEqual(reloaded.amslFrom.sysid, 2);
});
