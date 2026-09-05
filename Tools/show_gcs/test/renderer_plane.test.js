// renderer_plane - projection math of the 二维 view: north-up default
// mapping and 90° rotation roundtrip.
const test = require('node:test');
const assert = require('node:assert');

async function load() {
    const m = await import('../renderer/views/plane2d.js');
    return m;
}

test('project maps north up and east right at default view', async () => {
    const { projectToScreen } = await load();
    assert.deepStrictEqual(projectToScreen(800, 600, 0, 0),
        { x: 400, y: 300 });
    assert.deepStrictEqual(projectToScreen(800, 600, 100, 0),
        { x: 400, y: 200 });          // 100m north -> up
    assert.deepStrictEqual(projectToScreen(800, 600, 0, 100),
        { x: 500, y: 300 });          // 100m east -> right
});

test('project rotates with the view (show north toward screen right)', async () => {
    const { projectToScreen, _view } = await load();
    const v = _view();
    v.phi = 90;
    try {
        const north = projectToScreen(800, 600, 100, 0);
        assert.ok(Math.abs(north.x - 500) < 0.01
            && Math.abs(north.y - 300) < 0.01, JSON.stringify(north));
        const east = projectToScreen(800, 600, 0, 100);
        assert.ok(Math.abs(east.y - 400) < 0.01
            && Math.abs(east.x - 400) < 0.01, JSON.stringify(east));
    } finally {
        v.phi = 0;
    }
});

test('unproject inverts project', async () => {
    const { projectToScreen, unprojectFromScreen, _view } = await load();
    const v = _view();
    v.phi = 30; v.s = 1.7; v.panx = 13; v.pany = -7;
    try {
        const p = projectToScreen(900, 700, -12.3, 45.6);
        const back = unprojectFromScreen(900, 700, p.x, p.y);
        assert.ok(Math.abs(back.x + 12.3) < 0.01, JSON.stringify(back));
        assert.ok(Math.abs(back.y - 45.6) < 0.01, JSON.stringify(back));
    } finally {
        v.phi = 0; v.s = 1; v.panx = 0; v.pany = 0;
    }
});
