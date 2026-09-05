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

// fitViewport - frame the fleet bbox with a margin; a tiny formation
// (a few metres across) must not stay jammed at 1px/m where symbols and
// heading arrows overlap into an unreadable cluster.
test('fitViewport returns null for no points', async () => {
    const { fitViewport } = await load();
    assert.strictEqual(fitViewport(800, 600, []), null);
});

test('fitViewport centres the bbox and fits every point with margin', async () => {
    const { fitViewport, projectToScreen, _view } = await load();
    // ~11m north x ~18m east spread (matches the 3-SITL demo fleet)
    const pts = [{ x: 0, y: 0 }, { x: 11.13, y: -0.009 },
                 { x: 0.2, y: 18.15 }];
    const fp = fitViewport(800, 600, pts, 40);
    assert.ok(fp, 'expected a viewport');
    assert.strictEqual(fp.phi, 0, 'fit keeps north-up');
    // apply the fitted viewport to the module view, then project
    const v = _view();
    v.s = fp.s; v.phi = fp.phi; v.panx = fp.panx; v.pany = fp.pany;
    // the bbox centre lands exactly on the canvas centre
    const minX = 0, maxX = 11.13, minY = -0.009, maxY = 18.15;
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
    const c = projectToScreen(800, 600, cx, cy);
    assert.ok(Math.abs(c.x - 400) < 0.01, 'centre x ' + JSON.stringify(c));
    assert.ok(Math.abs(c.y - 300) < 0.01, 'centre y ' + JSON.stringify(c));
    // every fleet point projects inside the safe (margined) area
    for (const p of pts) {
        const s = projectToScreen(800, 600, p.x, p.y);
        assert.ok(s.x >= 39 && s.x <= 761, `x in range ${JSON.stringify(s)}`);
        assert.ok(s.y >= 39 && s.y <= 561, `y in range ${JSON.stringify(s)}`);
    }
    // expected: the tighter dimension drives the scale
    //   availW = 720, availH = 520; spanEast=18.15, spanNorth=11.13
    //   s = min(720/18.15, 520/11.13) ~ min(39.67, 46.72) = 39.67
    assert.ok(fp.s > 30 && fp.s < 45, 'scale ' + fp.s);
    v.s = 1; v.phi = 0; v.panx = 0; v.pany = 0;
});

test('fitViewport handles a degenerate no-spread fleet', async () => {
    const { fitViewport } = await load();
    const fp = fitViewport(800, 600, [{ x: 100, y: 100 }], 40);
    assert.ok(fp, 'single point still yields a finite viewport');
    assert.ok(Number.isFinite(fp.s) && fp.s > 0, 'finite scale ' + fp.s);
    assert.strictEqual(fp.phi, 0);
});

// headingDir - the nose arrow must follow the vehicle under view rotation.
test('headingDir east at north-up view', async () => {
    const { headingDir } = await load();
    const d = headingDir(90, 0);
    assert.ok(Math.abs(d.x - 1) < 1e-9 && Math.abs(d.y) < 1e-9,
        JSON.stringify(d));
});

test('headingDir north at north-up view', async () => {
    const { headingDir } = await load();
    const d = headingDir(0, 0);
    assert.ok(Math.abs(d.x) < 1e-9 && Math.abs(d.y + 1) < 1e-9,
        'north is up: ' + JSON.stringify(d));
});

test('headingDir follows a 90° view rotation', async () => {
    const { headingDir } = await load();
    // viewing rotated +90° (show-north now points screen-right): a
    // vehicle heading north must point screen-right, not stay up-fixed.
    const d = headingDir(0, 90);
    assert.ok(Math.abs(d.x - 1) < 1e-9 && Math.abs(d.y) < 1e-9,
        'rotated north is right: ' + JSON.stringify(d));
});

test('headingDir unchanged length and sign-invariant', async () => {
    const { headingDir } = await load();
    for (const phiDeg of [0, 45, 180, -90]) {
        const d = headingDir(37, phiDeg);
        assert.ok(Math.abs(Math.hypot(d.x, d.y) - 1) < 1e-9, 'unit ' + phiDeg);
    }
});
