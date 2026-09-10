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
    // pts are C_g {x=east, y=north}.  ~11m east x ~18m north spread.
    const pts = [{ x: 0, y: 0 }, { x: 11.13, y: -0.009 },
                 { x: 0.2, y: 18.15 }];
    const fp = fitViewport(800, 600, pts, 40);
    assert.ok(fp, 'expected a viewport');
    assert.strictEqual(fp.phi, 0, 'fit keeps north-up');
    // apply the fitted viewport to the module view, then project
    const v = _view();
    v.s = fp.s; v.phi = fp.phi; v.panx = fp.panx; v.pany = fp.pany;
    // the bbox centre lands exactly on the canvas centre (screen x=east,
    // screen y=-north, so pass (north, east)).
    const eastMin = 0, eastMax = 11.13, northMin = -0.009, northMax = 18.15;
    const eastC = (eastMin + eastMax) / 2, northC = (northMin + northMax) / 2;
    const c = projectToScreen(800, 600, northC, eastC);
    assert.ok(Math.abs(c.x - 400) < 0.01, 'centre x ' + JSON.stringify(c));
    assert.ok(Math.abs(c.y - 300) < 0.01, 'centre y ' + JSON.stringify(c));
    // every content point projects inside the safe (margined) area
    for (const p of pts) {
        const s = projectToScreen(800, 600, p.y, p.x);
        assert.ok(s.x >= 39 && s.x <= 761, `x in range ${JSON.stringify(s)}`);
        assert.ok(s.y >= 39 && s.y <= 561, `y in range ${JSON.stringify(s)}`);
    }
    // contain fit: the binding axis spans the full available extent.
    //   availW = 720, availH = 520; eastSpan=11.13, northSpan=18.15
    //   s = min(720/11.13, 520/18.15) ~ min(64.69, 28.65) = 28.65
    assert.ok(fp.s > 24 && fp.s < 33, 'scale ' + fp.s);
    v.s = 1; v.phi = 0; v.panx = 0; v.pany = 0;
});

test('fitViewport handles a degenerate no-spread fleet', async () => {
    const { fitViewport } = await load();
    const fp = fitViewport(800, 600, [{ x: 100, y: 100 }], 40);
    assert.ok(fp, 'single point still yields a finite viewport');
    assert.ok(Number.isFinite(fp.s) && fp.s > 0, 'finite scale ' + fp.s);
    assert.strictEqual(fp.phi, 0);
});

test('fitViewport frames vehicles AND dance design positions at 80%', async () => {
    const { fitViewport, projectToScreen, _view } = await load();
    // The combined scene fitView hands to fitViewport: vehicles + dance
    // design positions (all C_g {x=east,y=north}).
    const scene = [{ x: 0, y: 0 }, { x: 10, y: 5 }, { x: 4, y: 12 }];
    const margin = 60;   // 10% of min(800,600)
    const fp = fitViewport(800, 600, scene, margin);
    assert.ok(fp, 'expected a viewport');
    const v = _view(); v.s = fp.s; v.phi = fp.phi; v.panx = fp.panx; v.pany = fp.pany;
    let mx = Infinity, Mx = -Infinity, my = Infinity, My = -Infinity;
    for (const p of scene) {
        const s = projectToScreen(800, 600, p.y, p.x);
        mx = Math.min(mx, s.x); Mx = Math.max(Mx, s.x);
        my = Math.min(my, s.y); My = Math.max(My, s.y);
    }
    // 80% span: content stays inside [margin, dim-margin]
    assert.ok(mx >= 59 && Mx <= 741, 'x in 80% area ' + JSON.stringify({ mx, Mx }));
    assert.ok(my >= 59 && My <= 541, 'y in 80% area ' + JSON.stringify({ my, My }));
    // centred
    assert.ok(Math.abs((mx + Mx) / 2 - 400) < 1, 'centre x ' + (mx + Mx) / 2);
    assert.ok(Math.abs((my + My) / 2 - 300) < 1, 'centre y ' + (my + My) / 2);
    // binding axis drives: northSpan=12 -> availH=480, eastSpan=10 -> availW=680
    //   s = min(680/10, 480/12) = min(68, 40) = 40  (north is binding)
    assert.ok(fp.s > 36 && fp.s < 44, 'scale ' + fp.s);
    v.s = 1; v.phi = 0; v.panx = 0; v.pany = 0;
});

test('fitViewport keeps the view rotation, contains and centres a rotated scene', async () => {
    const { fitViewport, projectToScreen, _view } = await load();
    const pts = [{ x: 0, y: 0 }, { x: 11.13, y: -0.009 }, { x: 0.2, y: 18.15 }];
    for (const phi of [0, 45, 90, 180]) {
        const fp = fitViewport(800, 600, pts, 80, phi);
        assert.strictEqual(fp.phi, phi, 'phi preserved ' + phi);
        const v = _view(); v.s = fp.s; v.phi = fp.phi; v.panx = fp.panx; v.pany = fp.pany;
        let mx = Infinity, Mx = -Infinity, my = Infinity, My = -Infinity;
        for (const p of pts) {
            const s = projectToScreen(800, 600, p.y, p.x);
            mx = Math.min(mx, s.x); Mx = Math.max(Mx, s.x);
            my = Math.min(my, s.y); My = Math.max(My, s.y);
        }
        // every point fits inside the margined area
        assert.ok(mx >= 79 && Mx <= 721, 'x margin ' + phi + ' ' + JSON.stringify({ mx, Mx }));
        assert.ok(my >= 79 && My <= 521, 'y margin ' + phi + ' ' + JSON.stringify({ my, My }));
        // and the screen-space bounds are centred on the canvas centre
        assert.ok(Math.abs((mx + Mx) / 2 - 400) < 0.5, 'cx ' + phi + ' ' + (mx + Mx) / 2);
        assert.ok(Math.abs((my + My) / 2 - 300) < 0.5, 'cy ' + phi + ' ' + (my + My) / 2);
        v.s = 1; v.phi = 0; v.panx = 0; v.pany = 0;
    }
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

// dartPoints / rotatePoints - the vehicle dart symbol.  The nose (index
// 0) must be the sharp 30° point and point along +x before rotation;
// rotatePoints then spins it to follow a screen heading direction.
function interiorAngle(pts, i) {
    const n = pts.length;
    const p = pts[(i - 1 + n) % n], q = pts[i], r = pts[(i + 1) % n];
    const u = [q[0] - p[0], q[1] - p[1]], v = [q[0] - r[0], q[1] - r[1]];
    const dot = u[0] * v[0] + u[1] * v[1];
    const a = Math.acos(dot / (Math.hypot(u[0], u[1]) * Math.hypot(v[0], v[1])));
    return a * 180 / Math.PI;
}

test('dart is symmetric and forward = +x', async () => {
    const { dartPoints } = await load();
    const pts = dartPoints(10);
    assert.strictEqual(pts.length, 4);
    // nose at +x with y=0
    assert.ok(Math.abs(pts[0][0]) > 0 && Math.abs(pts[0][1]) < 1e-9);
    // wings at equal +-y, same x
    assert.ok(Math.abs(pts[1][0] - pts[3][0]) < 1e-9);
    assert.ok(pts[1][1] > 0 && pts[3][1] < 0);
    assert.ok(Math.abs(pts[1][1] + pts[3][1]) < 1e-9);
    // tail notch on the axis, x between nose and wings
    assert.ok(Math.abs(pts[2][1]) < 1e-9);
});

test('dart interior angles are 45 / 27 / 27 / 261', async () => {
    const { dartPoints } = await load();
    const pts = dartPoints(10);
    const angles = pts.map((_, i) => interiorAngle(pts, i));
    // traversal order: nose(0), wing+(1), tail(2), wing-(3).  The dart is
    // concave at the tail, so the interior angle there is the reflex
    // (360 - acute); the other three are convex.
    assert.ok(Math.abs(angles[0] - 45) < 0.5, 'nose ' + angles[0]);
    assert.ok(Math.abs(angles[1] - 27) < 0.5, 'wing+ ' + angles[1]);
    assert.ok(Math.abs(angles[2] - 99) < 0.5, 'tail acute ' + angles[2]);
    assert.ok(Math.abs(angles[3] - 27) < 0.5, 'wing- ' + angles[3]);
    const reflexSum = angles[0] + angles[1] + angles[3]
        + (360 - angles[2]);
    assert.ok(Math.abs(reflexSum - 360) < 1, 'reflex sum ' + reflexSum);
});

test('rotatePoints spins the nose to a heading direction', async () => {
    const { dartPoints, rotatePoints } = await load();
    const pts = dartPoints(10);
    // north (0,-1): nose should point up (negative y is up in screen)
    const north = rotatePoints(pts, { x: 0, y: -1 });
    assert.ok(Math.abs(north[0][0]) < 1e-9 && north[0][1] < 0,
        'nose up ' + JSON.stringify(north[0]));
    // east (1,0): nose should point right
    const east = rotatePoints(pts, { x: 1, y: 0 });
    assert.ok(Math.abs(east[0][1]) < 1e-9 && east[0][0] > 0,
        'nose right ' + JSON.stringify(east[0]));
    // rotation preserves distances from the origin
    const d0 = Math.hypot(pts[1][0], pts[1][1]);
    const d1 = Math.hypot(north[1][0], north[1][1]);
    assert.ok(Math.abs(d0 - d1) < 1e-9, 'wing distance preserved');
});

// ② 比例尺合并：右上 viewbar 的「网格跨度」读数已删除，只剩左下角画布这一
// 处，且两种量纲统一成「像素」风格；旋转角不在这里重复（viewbar 已有旋转
// 输入框）。gridStep 的 nice-step 计算本身不变。
test('scaleReadout merges both readouts into one pixel-style line', async () => {
    const { scaleReadout, _view } = await load();
    const v = _view();
    v.s = 3.2;              // 1 px = 0.3125 m；64/3.2 = 20 -> 网格 20 m
    try {
        const label = scaleReadout();
        assert.ok(label.includes('1 像素 ≈ 0.31 m'), label);
        assert.ok(label.includes('网格 ≈ 20 m'), label);
        assert.ok(!label.includes('旋转'), '旋转角不重复：' + label);
        assert.ok(!label.includes('1px'), '统一用「像素」而不是 px：' + label);
    } finally {
        v.s = 1;
    }
});

// gridStep - the grid cell spans a "nice" number of metres at the current
// zoom.
test('gridStep picks a nice metre spacing for the zoom', async () => {
    const { gridStep } = await load();
    // at 1px/m a 64px cell is 64m -> next nice value 100
    assert.strictEqual(gridStep(1), 100);
    // at ~6.4px/m a 64px cell is ~10m -> 10
    assert.strictEqual(gridStep(6.4), 10);
    // at ~64px/m a cell is ~1m -> 1
    assert.strictEqual(gridStep(64), 1);
});


// The grid must cover the whole canvas even with the view rotated.  A
// screen corner maps to a rotated world point, so the visible world area
// is the bbox of all four screen corners; deriving it from just the two
// diagonal corners (0,0)-(w,h) drops the other two and leaves empty bands
// once phi != 0.
function visWorldCorners(unproject, w, h) {
    return [unproject(w, h, 0, 0), unproject(w, h, w, 0),
            unproject(w, h, 0, h), unproject(w, h, w, h)];
}
function bbox(pts) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of pts) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
    }
    return { minX, maxX, minY, maxY, sx: maxX - minX, sy: maxY - minY };
}

test('all four screen corners bound the world area at 45° rotation', async () => {
    const { unprojectFromScreen, projectToScreen, _view } = await load();
    const v = _view();
    v.s = 1; v.phi = 45; v.panx = 0; v.pany = 0;
    const W = 1090, H = 820;
    const cs = visWorldCorners(unprojectFromScreen, W, H);
    const b4 = bbox(cs);
    // the two-diagonal-corner version (the old bug)
    const diag = bbox([cs[0], cs[3]]);
    // every screen corner's world point is inside the 4-corner bbox
    for (const p of cs) {
        assert.ok(p.x >= b4.minX && p.x <= b4.maxX, 'x in bbox ' + JSON.stringify(p));
        assert.ok(p.y >= b4.minY && p.y <= b4.maxY, 'y in bbox ' + JSON.stringify(p));
    }
    // at 45° the diagonal-only extent badly under-covers the X span
    assert.ok(b4.sx > diag.sx * 3, `4-corner spans more than diagonal: ${b4.sx} vs ${diag.sx}`);
    // and every corner round-trips back onto the canvas
    for (const p of cs) {
        const s = projectToScreen(W, H, p.x, p.y);
        assert.ok(s.x > -0.01 && s.x < W + 0.01 && s.y > -0.01 && s.y < H + 0.01,
            'corner projects within canvas ' + JSON.stringify(s));
    }
    v.s = 1; v.phi = 0; v.panx = 0; v.pany = 0;
});

// fieldRotate - the 场地 view mode rotates the design frame (C_g, x=east,
// y=north) clockwise about the origin by fieldOrientation degrees, so the
// fleet keeps its relative spacing while its overall heading changes.
test('fieldRotate rotates north clockwise to east at +90', async () => {
    const { fieldRotate } = await load();
    // north = (y=+1 in C_g, x=0).  Clockwise +90 -> east (x=+1).
    const r = fieldRotate(0, 1, 90);
    assert.ok(Math.abs(r.x - 1) < 1e-9 && Math.abs(r.y) < 1e-9,
        JSON.stringify(r));
});

test('fieldRotate rotates east clockwise to south at +90', async () => {
    const { fieldRotate } = await load();
    // east = (x=+1).  Clockwise +90 -> south (y=-1 in C_g).
    const r = fieldRotate(1, 0, 90);
    assert.ok(Math.abs(r.x) < 1e-9 && Math.abs(r.y + 1) < 1e-9,
        JSON.stringify(r));
});

test('fieldRotate 0 is identity and 360 returns to start', async () => {
    const { fieldRotate } = await load();
    const id = fieldRotate(3, 4, 0);
    assert.ok(Math.abs(id.x - 3) < 1e-9 && Math.abs(id.y - 4) < 1e-9,
        JSON.stringify(id));
    const full = fieldRotate(3, 4, 360);
    assert.ok(Math.abs(full.x - 3) < 1e-9 && Math.abs(full.y - 4) < 1e-9,
        JSON.stringify(full));
});

// 舞步绕原点旋转(fieldOrientation)只作用于舞步位点(projectDance), 不旋转整个画面.
test('projectDance applies dance rotation east/north to the design point', async () => {
    const { projectDance, setFieldOrientation, _view } = await load();
    const v = _view(); v.phi = 0; v.s = 1; v.panx = 0; v.pany = 0;
    setFieldOrientation(90);
    try {
        // 设计点 C_g (x=east=100, y=north=0): dance 90° -> 屏幕(下/南)
        const p = projectDance(800, 600, 100, 0);
        assert.ok(Math.abs(p.x - 400) < 0.01 && Math.abs(p.y - 400) < 0.01,
            JSON.stringify(p));
    } finally {
        setFieldOrientation(0);
    }
});

test('projectDance at field=0 keeps east to the right', async () => {
    const { projectDance, setFieldOrientation, _view } = await load();
    const v = _view(); v.phi = 0; v.s = 1; v.panx = 0; v.pany = 0;
    setFieldOrientation(0);
    const p = projectDance(800, 600, 100, 0);   // 设计正东100
    assert.ok(Math.abs(p.x - 500) < 0.01 && Math.abs(p.y - 300) < 0.01,
        JSON.stringify(p));
});

// 画面投影 project 只受视口 view.phi 旋转, 不含舞步旋转(fieldOrientation).
test('project does not rotate with the dance orientation', async () => {
    const { projectToScreen, setFieldOrientation, _view } = await load();
    const v = _view(); v.phi = 0; v.s = 1; v.panx = 0; v.pany = 0;
    setFieldOrientation(90);
    try {
        // 画面点(north=0,east=100)不受 dance 影响 -> 东在右(500,300)
        const p = projectToScreen(800, 600, 0, 100);
        assert.ok(Math.abs(p.x - 500) < 0.01 && Math.abs(p.y - 300) < 0.01,
            JSON.stringify(p));
    } finally {
        setFieldOrientation(0);
    }
});

test('project at field=0 keeps east to the right (no regress)', async () => {
    const { projectToScreen, _view } = await load();
    const v = _view(); v.phi = 0; v.s = 1; v.panx = 0; v.pany = 0;
    const p = projectToScreen(800, 600, 0, 100);
    assert.ok(Math.abs(p.x - 500) < 0.01 && Math.abs(p.y - 300) < 0.01,
        JSON.stringify(p));
});

// compassNeedle - 罗盘北针屏幕方向(随视口旋转 phi)。
test('compassNeedle points north at phi=0 and turns with the view', async () => {
    const { compassNeedle } = await load();
    const n0 = compassNeedle(0);
    assert.ok(Math.abs(n0.x) < 1e-9, 'n0.x=' + n0.x);
    assert.ok(Math.abs(n0.y + 1) < 1e-9, 'n0.y=' + n0.y);   // 北在屏幕上(上)
    const n90 = compassNeedle(90);
    assert.ok(Math.abs(n90.x - 1) < 1e-9, 'n90.x=' + n90.x); // 视口转90°北在右
    assert.ok(Math.abs(n90.y) < 1e-9, 'n90.y=' + n90.y);
});

// 跨层一致性锁（经验库 E3）：服务端的 designToSite 与渲染层的
// projectDance 必须在任意角度给出同一个场地位置，否则对位图层的
// 空心圆与舞步设计位点菱形会再次错位。
test('geo designToSite and projectDance agree at every angle', async () => {
    const { designToSite } = require('../fleet/geo.js');
    const { projectDance, projectToScreen, setFieldOrientation, _view } =
        await load();
    const v = _view();
    v.s = 1; v.phi = 0; v.panx = 0; v.pany = 0;
    const designed = [{ x: 100, y: 0 }, { x: 0, y: 100 },
                      { x: -30, y: 55 }, { x: 12, y: -8 }];
    try {
        for (const deg of [0, 45, 90, 180, 270, 330]) {
            setFieldOrientation(deg);
            for (const d of designed) {
                const site = designToSite(d.x, d.y, deg);
                const viaDance = projectDance(800, 600, d.x, d.y);
                const viaSite = projectToScreen(800, 600, site.north,
                    site.east);
                assert.ok(Math.abs(viaDance.x - viaSite.x) < 1e-6
                    && Math.abs(viaDance.y - viaSite.y) < 1e-6,
                    `θ=${deg} d=${JSON.stringify(d)} `
                    + JSON.stringify({ viaDance, viaSite }));
            }
        }
    } finally {
        setFieldOrientation(0);
        v.s = 1; v.phi = 0; v.panx = 0; v.pany = 0;
    }
});

// CF-5：渲染层的旋转只剩 fieldRotate 一份实现。projectDance 必须由它
// 派生（这条锁会在有人再写一遍公式并漂移时失败）。
test('projectDance derives from fieldRotate at every angle', async () => {
    const { projectDance, projectToScreen, fieldRotate, setFieldOrientation,
            _view } = await load();
    const v = _view();
    v.s = 1; v.phi = 0; v.panx = 0; v.pany = 0;
    const designed = [{ x: 100, y: 0 }, { x: 0, y: 100 },
                      { x: -30, y: 55 }, { x: 12, y: -8 }];
    try {
        for (const deg of [0, 37, 90, 180, 271, 359]) {
            setFieldOrientation(deg);
            for (const d of designed) {
                const r = fieldRotate(d.x, d.y, deg);
                const viaDance = projectDance(800, 600, d.x, d.y);
                const viaRot = projectToScreen(800, 600, r.y, r.x);
                assert.ok(Math.abs(viaDance.x - viaRot.x) < 1e-9
                    && Math.abs(viaDance.y - viaRot.y) < 1e-9,
                    `θ=${deg} d=${JSON.stringify(d)} `
                    + JSON.stringify({ viaDance, viaRot }));
            }
        }
    } finally {
        setFieldOrientation(0);
        v.s = 1; v.phi = 0; v.panx = 0; v.pany = 0;
    }
});

// ① 菱形与表盘同源（新规则，取代 CF-3 原先的「图层开着时菱形跟 plan 的
// 服务端 θ」）：plan 里的 θ 是服务端**上一次**的值，拖表盘期间用它画图就
// 表现为「旋转舞步角度不重绘」。表盘值才是操作员此刻的意思表示，服务端
// 一旦带上同一个 θ，两者取值自然相同。与标记/连线的同源关系由下面
// "a dial move redraws the layer at once" 的两条断言同时锁住。
test('the dance diamonds follow the dial theta in both layer states',
    async () => {
        const { projectDance, setFieldOrientation, _view } = await load();
        const { actions } = await import('../renderer/core/state.js');
        const v = _view();
        v.s = 1; v.phi = 0; v.panx = 0; v.pany = 0;
        setFieldOrientation(0);            // dial shows 0
        try {
            const off = projectDance(800, 600, 100, 0);
            assert.deepStrictEqual(off, { x: 500, y: 300 },
                'layer off: dial θ=0 keeps east to the right');
            actions.setShowPlacementLayer({ on: true,
                plan: { orientation: 90, devThreshold: 1.0, match: [],
                        overDev: [], missingFiles: [], conflicts: [] } });
            const on = projectDance(800, 600, 100, 0);
            assert.deepStrictEqual(on, { x: 500, y: 300 },
                'layer on: the dial θ=0 must still win while the plan says 90');
            setFieldOrientation(90);       // 服务端 θ 追上了表盘
            const agreed = projectDance(800, 600, 100, 0);
            assert.ok(Math.abs(agreed.x - 400) < 0.01
                && Math.abs(agreed.y - 400) < 0.01,
                'dial θ=90 rotates east to south, got ' + JSON.stringify(agreed));
        } finally {
            actions.setShowPlacementLayer(null);
            setFieldOrientation(0);
            v.s = 1; v.phi = 0; v.panx = 0; v.pany = 0;
        }
    });

// CF-3：图层开启期间必须随状态失效。失效判据是纯函数（app.js 只负责
// 防抖重算），所以在这里锁：key 由**服务端 θ**、原点与机位构成。
test('placementKey tracks the server theta and the live site positions',
    async () => {
        const { placementKey } = await load();
        const o = { lat: 1, lng: 2, orientation: 0 };
        const v = [{ sysid: 1, x: 0, y: 0 }];
        const base = placementKey(o, v);
        assert.strictEqual(base, placementKey({ ...o }, [{ sysid: 1, x: 0, y: 0 }]),
            'stable for equal inputs');
        assert.notStrictEqual(base,
            placementKey({ ...o, orientation: 30 }, v), 'θ change');
        assert.notStrictEqual(base,
            placementKey({ ...o, lat: 1.5 }, v), 'origin change');
        assert.notStrictEqual(base,
            placementKey(o, [{ sysid: 1, x: 5, y: 0 }]), 'vehicle move');
        // a vehicle with no show-frame position cannot change a plan
        assert.strictEqual(base,
            placementKey(o, [{ sysid: 1, x: 0, y: 0 }, { sysid: 2 }]));
    });

// 固件锚点：期望值逐字抄自固件自己的单测
// libraries/AC_ShowManager/tests/test_show_player.cpp:119-142。
// 固件公式若漂移，在这里留下可追溯的对照点（见 spec Ruling 4）。
test('designToSite matches the firmware gtest expectations', async () => {
    const { designToSite } = require('../fleet/geo.js');
    // ShowEastMapsToEastAtOri0: (0, x=东1000, y=北0) -> north 0, east 1.0
    const a = designToSite(1, 0, 0);
    assert.ok(Math.abs(a.north) < 1e-9 && Math.abs(a.east - 1) < 1e-9,
        JSON.stringify(a));
    // ShowNorthMapsToNorthAtOri0: (0, x=东0, y=北1000) -> north 1.0, east 0
    const b = designToSite(0, 1, 0);
    assert.ok(Math.abs(b.north - 1) < 1e-9 && Math.abs(b.east) < 1e-9,
        JSON.stringify(b));
    // ShowEastMapsToSouthAtOri90: (90, x=东1000, y=北0) -> north -1.0, east 0
    const c = designToSite(1, 0, 90);
    assert.ok(Math.abs(c.north + 1) < 1e-9 && Math.abs(c.east) < 1e-9,
        JSON.stringify(c));
});

// off-axis 绝对值锚点：轴对齐角度之外的情况（θ=45 时 cos/sin 均非 0），
// 关闭「两边同错且仅在非轴对齐可见」的逃逸类。
test('designToSite off-axis absolute anchor', async () => {
    const { designToSite } = require('../fleet/geo.js');
    // 设计正东 1 m、θ=45°顺时针 -> 场地 north = -sin45, east = +cos45
    const s = designToSite(1, 0, 45);
    assert.ok(Math.abs(s.north + Math.SQRT1_2) < 1e-12, 'north ' + s.north);
    assert.ok(Math.abs(s.east - Math.SQRT1_2) < 1e-12, 'east ' + s.east);
    // 设计正北 1 m、θ=45° -> north = +cos45, east = +sin45
    const n = designToSite(0, 1, 45);
    assert.ok(Math.abs(n.north - Math.SQRT1_2) < 1e-12, 'north ' + n.north);
    assert.ok(Math.abs(n.east - Math.SQRT1_2) < 1e-12, 'east ' + n.east);
});

// drawPlacementLayer - the designed marker must be FIXED at the plan's
// site point; it must NOT be re-derived from the vehicle position (that
// old behaviour dragged the marker along with the aircraft and froze the
// match line length).
function fakeCtx() {
    const arcs = [];
    const fills = [];
    const moves = [];
    const lines = [];
    const strokes = [];
    const stack = [];
    let pathFills = 0;
    return { arcs, fills, moves, lines, strokes,
        get pathFills() { return pathFills; },
        globalAlpha: 1, lineWidth: 1, strokeStyle: '', fillStyle: '',
        font: '', textAlign: 'left', textBaseline: 'alphabetic',
        save() {
            stack.push({ globalAlpha: this.globalAlpha, lineWidth: this.lineWidth,
                strokeStyle: this.strokeStyle, fillStyle: this.fillStyle,
                font: this.font, textAlign: this.textAlign,
                textBaseline: this.textBaseline });
        },
        restore() {
            const s = stack.pop();
            if (s) Object.assign(this, s);
        },
        beginPath() {}, closePath() {},
        moveTo(x, y) { moves.push({ x, y }); },
        lineTo(x, y) { lines.push({ x, y }); },
        stroke() { strokes.push({ style: this.strokeStyle }); },
        strokeRect() {}, fill() { pathFills++; },
        fillRect(x, y, w, h) { fills.push({ x, y, w, h }); },
        fillText() {},
        arc(x, y, r) { arcs.push({ x, y, r }); } };
}

// 图例在同一帧里改 textBaseline/font，调用方之后还要画文字（机位名、比例尺）
// ——不清干净会把后面所有文字整体偏移半行（控制器的 V1 线索；实测确认该
// 泄漏真实存在，但 V1 的截断另有根因，见报告）。
test('the placement legend restores the context text state', async () => {
    global.window = global.window || {};
    const { drawPlacementLayer, _view } = await load();
    const { actions } = await import('../renderer/core/state.js');
    const v = _view();
    v.s = 1; v.phi = 0; v.panx = 0; v.pany = 0;
    actions.setVehicles([{ sysid: 1, x: 0, y: -100 }]);
    const ctx = fakeCtx();
    const font0 = ctx.font, base0 = ctx.textBaseline;
    drawPlacementLayer(ctx, 800, 600, { on: true,
        plan: { orientation: 0, devThreshold: 1.0,
                match: [{ file: 'a', sysid: 1, dev: 0,
                          siteEast: 0, siteNorth: -100 }],
                overDev: [], missingFiles: [], conflicts: [] } });
    assert.strictEqual(ctx.textBaseline, base0,
        'legend leaked textBaseline: ' + ctx.textBaseline);
    assert.strictEqual(ctx.font, font0, 'legend leaked font: ' + ctx.font);
    actions.setVehicles([]);
});

test('drawPlacementLayer pins the designed marker to the plan site point',
    async () => {
        global.window = global.window || {};     // color() reads window.gcsTokens
        const { drawPlacementLayer, _view } = await load();
        const { actions } = await import('../renderer/core/state.js');
        const v = _view();
        v.s = 1; v.phi = 0; v.panx = 0; v.pany = 0;
        const plan = { orientation: 90, devThreshold: 1.0,
            match: [{ file: 'a', sysid: 1, dev: 0,
                      siteEast: 0, siteNorth: -100 }],
            overDev: [], missingFiles: [], conflicts: [] };
        actions.setVehicles([{ sysid: 1, x: 0, y: -100 }]);
        const ctx1 = fakeCtx();
        drawPlacementLayer(ctx1, 800, 600, { on: true, plan });
        // 实心菱形 r=7，中心 (400,400) -> 顶点 (400,393)。绝对值锚点：没有
        // 这一行，NaN 点位也能通过下面的比较（Object.is(NaN,NaN) 为 true）。
        const top = { x: 400, y: 393 };
        assert.ok(ctx1.moves.some((p) => p.x === top.x && p.y === top.y),
            'designed marker drawn at the plan site point: '
            + JSON.stringify(ctx1.moves));
        // 机位东移 30 m：设计位点的标记必须原地不动，而连线的机位端要跟着动
        actions.setVehicles([{ sysid: 1, x: 30, y: -100 }]);
        const ctx2 = fakeCtx();
        drawPlacementLayer(ctx2, 800, 600, { on: true, plan });
        assert.ok(ctx2.moves.some((p) => p.x === top.x && p.y === top.y),
            'the marker stayed at the plan site point: '
            + JSON.stringify(ctx2.moves));
        assert.ok(ctx2.lines.some((p) => p.x === 430 && p.y === 400),
            'the vehicle end of the match line did move: '
            + JSON.stringify(ctx2.lines));
        actions.setVehicles([]);
    });

test('drawPlacementLayer draws nothing when the layer is off', async () => {
    global.window = global.window || {};
    const { drawPlacementLayer } = await load();
    const ctx = fakeCtx();
    drawPlacementLayer(ctx, 800, 600, { on: false, plan: null });
    assert.strictEqual(ctx.arcs.length, 0);
});

test('drawPlacementLayer shows the legend and an empty-state hint',
    async () => {
        global.window = global.window || {};
        const { drawPlacementLayer, _view } = await load();
        const { actions } = await import('../renderer/core/state.js');
        const v = _view();
        v.s = 1; v.phi = 0; v.panx = 0; v.pany = 0;
        actions.setVehicles([]);
        const seen = [];
        const ctx = fakeCtx();
        ctx.fillText = (t) => seen.push(String(t));
        drawPlacementLayer(ctx, 800, 600, { on: true,
            plan: { orientation: 0, devThreshold: 1.0, match: [],
                    overDev: [], missingFiles: ['a'], conflicts: [] } });
        assert.ok(seen.some((t) => t.includes('舞步设计位点')),
            'legend present: ' + JSON.stringify(seen));
        assert.ok(seen.some((t) => t.includes('无可用机位')),
            'empty-state hint present: ' + JSON.stringify(seen));
        // 全局约束：图例必须落在画布右下角（右上 viewbar、左上罗盘、
        // 左下比例尺都不许压）。fakeCtx 记录的 fillRect 即图例底板。
        const box = ctx.fills[0];
        assert.ok(box, 'legend box drawn: ' + JSON.stringify(ctx.fills));
        assert.ok(box.x > 800 / 2 && box.y > 600 / 2,
            'legend in the bottom-right quadrant: ' + JSON.stringify(box));
    });

// 版本错位（真实用户缺陷）：浏览器模式的 gcs_server 进程可以比 renderer
// 旧 —— 2026-09-10 20:16:08（8363a09594）之前服务端 assign() 返回的 match
// 条目只有 {file,sysid,dx,dy,dev}，没有 siteEast/siteNorth。渲染层照旧拿
// m.siteEast 投影得到 NaN，而 Canvas 对非有限路径坐标**静默丢弃**：空心圆
// 与连线一个像素都不画；图例照画，空态提示又因 match 非空而不出现 ——
// 正是用户 图1「没看出来有什么变化」。（overDev 的红环画在机位自身坐标
// 上，所以 图2 只剩红圈。）渲染层必须能用本地 showlib 的设计位点兜底。
test('a plan without site points still draws its markers (stale server)',
    async () => {
        global.window = global.window || {};
        const { drawPlacementLayer, _view } = await load();
        const { actions } = await import('../renderer/core/state.js');
        const v = _view();
        v.s = 1; v.phi = 0; v.panx = 0; v.pany = 0;
        // 旧服务端的 plan：match 只有 dx/dy，没有 siteEast/siteNorth
        const plan = { match: [{ file: 'a.show', sysid: 1, dx: 0, dy: 100,
                                dev: 0.3 }],
                       overDev: [], missingFiles: [], conflicts: [] };
        actions.setShowlib({ name: 'legacy',
            files: [{ name: 'a.show', designed: { x: 0, y: 100 } }] });
        actions.setVehicles([{ sysid: 1, x: 0, y: 100 }]);
        try {
            const ctx = fakeCtx();
            drawPlacementLayer(ctx, 800, 600, { on: true, plan });
            // 设计位点 (东0,北100) -> 屏 (400,200)；实心菱形顶点 (400,193)
            assert.ok(ctx.moves.some((p) => p.x === 400 && p.y === 193),
                'designed marker drawn from the local show set: '
                + JSON.stringify(ctx.moves));
        } finally {
            actions.setShowlib(null);
            actions.setVehicles([]);
        }
    });

// ① 拖表盘立即重绘：图层开着时，plan 里那个 θ 是**服务端上一次**的值
// （写盘 300 ms 防抖 + ≤200 ms 快照 + 200 ms 刷新防抖才回来）。若画图仍用
// 它，拖表盘期间画面一点不动——用户报告「开对位图层，旋转舞步角度不重绘」。
// 表盘值是操作员**此刻**的意思表示，所以画图用它；plan 带上同一个 θ 后两者
// 自然一致。菱形与标记必须同源（CF-3 的不变量由本用例的两条断言同时锁住）。
test('a dial move redraws the layer at once (dial theta wins while the plan lags)',
    async () => {
        global.window = global.window || {};
        const { drawPlacementLayer, projectDance, setFieldOrientation, _view } =
            await load();
        const { actions } = await import('../renderer/core/state.js');
        const v = _view();
        v.s = 1; v.phi = 0; v.panx = 0; v.pany = 0;
        setFieldOrientation(0);                    // 表盘停在 0°
        actions.setShowlib({ name: 'live',
            files: [{ name: 'a.show', designed: { x: 0, y: 100 } }] });
        actions.setVehicles([{ sysid: 1, x: 0, y: 100 }]);
        try {
            // plan 是服务端用旧的 θ=90 算的：设计正北 100 m -> 场地东 100 m
            const layer = { on: true,
                plan: { orientation: 90, devThreshold: 1.0,
                        match: [{ file: 'a.show', sysid: 1, dev: 0,
                                  siteEast: 100, siteNorth: 0 }],
                        overDev: [], missingFiles: [], conflicts: [] } };
            // 必须同时写进 state：菱形读的是 state.showPlacementLayer 的 θ
            // 状态，只把 layer 传给 drawPlacementLayer 会让菱形那条断言假通过。
            actions.setShowPlacementLayer(layer);
            const ctx = fakeCtx();
            drawPlacementLayer(ctx, 800, 600, layer);
            const diamond = projectDance(800, 600, 0, 100);
            // 表盘 θ=0：设计正北 100 m 保持正北 -> 屏 (400,200)
            assert.deepStrictEqual(diamond, { x: 400, y: 200 },
                'diamond must use the dial theta, got ' + JSON.stringify(diamond));
            assert.deepStrictEqual(ctx.moves[0], { x: 400, y: 200 },
                'the match line must start at the dial-theta site point, got '
                + JSON.stringify(ctx.moves[0]));
        } finally {
            actions.setShowPlacementLayer(null);
            actions.setShowlib(null);
            actions.setVehicles([]);
            setFieldOrientation(0);
        }
    });

// plan 自带的 siteEast/siteNorth 是服务端算出的权威值：本地 show 集解析不到
// 这个文件时（换了舞步集、或旧服务端），标记仍要画在 plan 给的位点上，而不
// 是什么都不画。
test('the marker uses the plan site point when the show set cannot resolve it',
    async () => {
        global.window = global.window || {};
        const { drawPlacementLayer, setFieldOrientation, _view } = await load();
        const { actions } = await import('../renderer/core/state.js');
        const v = _view();
        v.s = 1; v.phi = 0; v.panx = 0; v.pany = 0;
        setFieldOrientation(90);                   // 与 plan 的 θ 一致
        actions.setShowlib({ name: 'other',
            files: [{ name: 'b.show', designed: { x: 0, y: 100 } }] });
        actions.setVehicles([{ sysid: 1, x: 100, y: 0 }]);
        try {
            const ctx = fakeCtx();
            drawPlacementLayer(ctx, 800, 600, { on: true,
                plan: { orientation: 90, devThreshold: 1.0,
                        match: [{ file: 'a.show', sysid: 1, dev: 0.3,
                                  siteEast: 100, siteNorth: 0 }],
                        overDev: [], missingFiles: [], conflicts: [] } });
            // θ=90：设计正北 100 m -> 场地东 100 m -> 屏 (500,300)；实心菱形
            // 的顶点在 (500,293)（r=7，与舞步菱形同尺寸）。
            assert.ok(ctx.moves.some((p) => p.x === 500 && p.y === 293),
                'marker diamond at the plan site point: '
                + JSON.stringify(ctx.moves));
        } finally {
            actions.setShowlib(null);
            actions.setVehicles([]);
            setFieldOrientation(0);
        }
    });

// 表盘与 plan 的 θ 不一致（陈旧）**且**本地 show 集也解析不到该文件时，用
// plan 的位点而不是丢弃：它至多偏一个 θ，而刷新（≤200–500 ms）就会把它换成
// 正确位点；丢弃则会让这一条在窗口期内彻底消失。这个取舍是刻意的。
test('a stale plan site point is still drawn when the show set cannot resolve it',
    async () => {
        global.window = global.window || {};
        const { drawPlacementLayer, setFieldOrientation, _view } = await load();
        const { actions } = await import('../renderer/core/state.js');
        const v = _view();
        v.s = 1; v.phi = 0; v.panx = 0; v.pany = 0;
        setFieldOrientation(0);                    // 表盘 0°，plan 90°（陈旧）
        actions.setShowlib({ name: 'other',
            files: [{ name: 'b.show', designed: { x: 0, y: 100 } }] });
        actions.setVehicles([{ sysid: 1, x: 100, y: 0 }]);
        try {
            const ctx = fakeCtx();
            drawPlacementLayer(ctx, 800, 600, { on: true,
                plan: { orientation: 90, devThreshold: 1.0,
                        match: [{ file: 'a.show', sysid: 1, dev: 0.3,
                                  siteEast: 100, siteNorth: 0 }],
                        overDev: [], missingFiles: [], conflicts: [] } });
            // 实心菱形顶点 (500,293)：陈旧 plan 的位点仍被采用（见用例说明）
            assert.ok(ctx.moves.some((p) => p.x === 500 && p.y === 293),
                'marker diamond at the stale plan site point: '
                + JSON.stringify(ctx.moves));
        } finally {
            actions.setShowlib(null);
            actions.setVehicles([]);
            setFieldOrientation(0);
        }
    });

// ④ 对位标记改成**实心菱形**：舞步集本身的设计位点画的是空心菱形
// （drawDanceDesignPositions，r=7），而标记原来是与它内切的空心圆 r=5，
// 于是摆准时两者叠在一起，几乎只表现为「菱形稍微厚一点」。改成同尺寸实心
// 菱形后画面语言是：空心菱形 = 舞步集的设计位点；实心菱形 = 该位点已匹配
// 到机位。
test('the designed marker is a filled diamond, not a hollow circle',
    async () => {
        global.window = global.window || {};
        const { drawPlacementLayer, setFieldOrientation, _view } = await load();
        const { actions } = await import('../renderer/core/state.js');
        const v = _view();
        v.s = 1; v.phi = 0; v.panx = 0; v.pany = 0;
        setFieldOrientation(0);
        actions.setVehicles([{ sysid: 1, x: 10, y: 0 }]);
        try {
            const ctx = fakeCtx();
            drawPlacementLayer(ctx, 800, 600, { on: true,
                plan: { orientation: 0, devThreshold: 1.0,
                        match: [{ file: 'a', sysid: 1, dev: 0,
                                  siteEast: 0, siteNorth: 100 }],
                        overDev: [], missingFiles: [], conflicts: [] } });
            // 设计位点在屏 (400,200)：内切空心圆 r=5 已不该再出现
            assert.ok(!ctx.arcs.some((a) => a.r === 5),
                'the hollow r=5 marker is gone: ' + JSON.stringify(ctx.arcs));
            // 实心菱形 r=7：顶点在 (400,193)，且路径被 fill（不是 stroke）
            assert.ok(ctx.moves.some((p) => p.x === 400 && p.y === 193),
                'diamond top vertex drawn: ' + JSON.stringify(ctx.moves));
            assert.strictEqual(ctx.pathFills, 2,
                'marker + legend swatch are the two filled paths: '
                + ctx.pathFills);
        } finally {
            actions.setVehicles([]);
            setFieldOrientation(0);
        }
    });

// ④ 图例第一行（「舞步设计位点」）的色标必须与画面上的标记同形状：原来画的是
// r=4 空心圆，与画面上的菱形对不上。
test('the legend draws its designed-position swatch as a filled diamond',
    async () => {
        global.window = global.window || {};
        const { drawPlacementLayer, setFieldOrientation, _view } = await load();
        const { actions } = await import('../renderer/core/state.js');
        const v = _view();
        v.s = 1; v.phi = 0; v.panx = 0; v.pany = 0;
        setFieldOrientation(0);
        try {
            const ctx = fakeCtx();
            // 无 match：唯一被填充的路径就是图例第一行的色标
            drawPlacementLayer(ctx, 800, 600, { on: true,
                plan: { orientation: 0, devThreshold: 1.0, match: [],
                        overDev: [], missingFiles: [], conflicts: [] } });
            assert.ok(!ctx.arcs.some((a) => a.r === 4),
                'legend swatch is no longer a hollow circle: '
                + JSON.stringify(ctx.arcs));
            assert.strictEqual(ctx.pathFills, 1,
                'the swatch is filled: ' + ctx.pathFills);
        } finally {
            setFieldOrientation(0);
        }
    });

// 兜底也拿不到位点时（本地 showlib 里没有这个文件）必须**说出来**，不能再
// 静默什么都不画：图例要报条数，并点名设计位点缺失。
test('an unresolvable match is reported in the legend, not drawn as NaN',
    async () => {
        global.window = global.window || {};
        const { drawPlacementLayer, _view } = await load();
        const { actions } = await import('../renderer/core/state.js');
        const v = _view();
        v.s = 1; v.phi = 0; v.panx = 0; v.pany = 0;
        actions.setShowlib({ name: 'other',
            files: [{ name: 'b.show', designed: { x: 5, y: 5 } }] });
        actions.setVehicles([{ sysid: 1, x: 0, y: 100 }]);
        const seen = [];
        const ctx = fakeCtx();
        ctx.fillText = (t) => seen.push(String(t));
        try {
            drawPlacementLayer(ctx, 800, 600, { on: true,
                plan: { match: [{ file: 'a.show', sysid: 1, dev: 0.3 }],
                        overDev: [], missingFiles: ['c.show'],
                        conflicts: [] } });
            assert.strictEqual(ctx.arcs.filter((a) => a.r === 5).length, 0,
                'no NaN marker');
            assert.ok(seen.some((t) => t.includes('匹配 1')),
                'counts line: ' + JSON.stringify(seen));
            assert.ok(seen.some((t) => t.includes('设计位点')),
                'site-point warning: ' + JSON.stringify(seen));
        } finally {
            actions.setShowlib(null);
            actions.setVehicles([]);
        }
    });

// 全超差时图例必须说出「差多少」：用户 图2 只看到机位处的红圈，不知道
// 是原点偏了 4.75 m（实测该 origin 相对机队设计位点偏 4.73-4.78 m）。
test('the legend reports the counts and the worst over-dev deviation',
    async () => {
        global.window = global.window || {};
        const { drawPlacementLayer, _view } = await load();
        const { actions } = await import('../renderer/core/state.js');
        const v = _view();
        v.s = 1; v.phi = 0; v.panx = 0; v.pany = 0;
        actions.setVehicles([{ sysid: 2, x: 0, y: 0 }]);
        const seen = [];
        const ctx = fakeCtx();
        ctx.fillText = (t) => seen.push(String(t));
        try {
            drawPlacementLayer(ctx, 800, 600, { on: true,
                plan: { orientation: 0, devThreshold: 1.0, match: [],
                        overDev: [{ file: 'b.show', sysid: 2, dev: 4.7845,
                                    siteEast: 0, siteNorth: 11 }],
                        missingFiles: ['c.show'], conflicts: [] } });
            assert.ok(seen.some((t) => t.includes('匹配 0 · 超差 1 · 缺失 1')),
                'counts line: ' + JSON.stringify(seen));
            assert.ok(seen.some((t) => t.includes('最大超差 4.8 m')),
                'worst deviation: ' + JSON.stringify(seen));
        } finally {
            actions.setVehicles([]);
        }
    });

// 实时刷新（用户要求）：plan 只提供「谁配谁」，偏差/颜色/条数按**当前** θ
// 当场重算。否则拖表盘时几何会跟着转（①）而颜色与条数要等服务端往返
// （实测防抖叠加后 ~0.2–2.5 s），看上去仍像「只有刚开启时的一个状态」。
test('a dial move re-colours and re-counts the layer at once', async () => {
    global.window = global.window || {};
    const saved = global.window.gcsTokens;
    global.window.gcsTokens = { COLORS: { ok: '#0F0', warn: '#FA0',
                                          danger: '#F00', accent: '#0FF' } };
    const { drawPlacementLayer, setFieldOrientation, _view } = await load();
    const { actions } = await import('../renderer/core/state.js');
    const v = _view();
    v.s = 1; v.phi = 0; v.panx = 0; v.pany = 0;
    setFieldOrientation(90);          // 表盘已到 90°，plan 还是 0° 时算的
    actions.setShowlib({ name: 'live',
        files: [{ name: 'a.show', designed: { x: 0, y: 100 } }] });
    actions.setVehicles([{ sysid: 1, x: 0, y: 100 }]);
    const seen = [];
    const ctx = fakeCtx();
    ctx.fillText = (t) => seen.push(String(t));
    try {
        drawPlacementLayer(ctx, 800, 600, { on: true,
            plan: { orientation: 0, devThreshold: 1.0,
                    match: [{ file: 'a.show', sysid: 1, dev: 0.1,
                              siteEast: 0, siteNorth: 100 }],
                    overDev: [], missingFiles: [], conflicts: [] } });
        // θ=90 时设计正北 100 m 落到场地东 100 m，而机位还在正北 100 m
        // -> 偏差 141.42 m > 2×阈值 -> danger，而不是 plan 里那个 0.1 m
        assert.ok(ctx.strokes.length > 0, 'something was stroked');
        // strokes[0] 是第一条匹配连线（图例的色标描边在其后）
        assert.strictEqual(ctx.strokes[0].style, '#F00',
            'line colour must follow the recomputed deviation: '
            + JSON.stringify(ctx.strokes));
        assert.ok(seen.some((t) => t.includes('匹配 0 · 超差 1 · 缺失 0')),
            'counts must follow the recompute: ' + JSON.stringify(seen));
        assert.ok(seen.some((t) => t.includes('最大超差 141.4 m')),
            'worst deviation must follow the recompute: '
            + JSON.stringify(seen));
    } finally {
        actions.setShowlib(null);
        actions.setVehicles([]);
        setFieldOrientation(0);
        global.window.gcsTokens = saved;
    }
});

// 稳态零行为变化：plan 的 θ 与当前画图 θ 一致时，plan 自带的 dev 是权威值
// （服务端算出来的那个），画面与图例都不许被本地重算改写。
test('the plan deviation stays authoritative while the plan is current',
    async () => {
        global.window = global.window || {};
        const saved = global.window.gcsTokens;
        global.window.gcsTokens = { COLORS: { ok: '#0F0', warn: '#FA0',
                                              danger: '#F00', accent: '#0FF' } };
        const { drawPlacementLayer, setFieldOrientation, _view } = await load();
        const { actions } = await import('../renderer/core/state.js');
        const v = _view();
        v.s = 1; v.phi = 0; v.panx = 0; v.pany = 0;
        setFieldOrientation(0);
        actions.setVehicles([{ sysid: 1, x: 0, y: 105 }]);
        const seen = [];
        const ctx = fakeCtx();
        ctx.fillText = (t) => seen.push(String(t));
        try {
            // 故意让 plan 的 dev(0.1) 与几何距离(5 m) 不一致：plan 当前有效
            // 时以 plan 为准（这条钉住「fresh 就用 plan」的规则）。
            drawPlacementLayer(ctx, 800, 600, { on: true,
                plan: { orientation: 0, devThreshold: 1.0,
                        match: [{ file: 'a.show', sysid: 1, dev: 0.1,
                                  siteEast: 0, siteNorth: 100 }],
                        overDev: [], missingFiles: [], conflicts: [] } });
            assert.strictEqual(ctx.strokes[0].style, '#0F0',
                'current plan keeps its own dev: ' + JSON.stringify(ctx.strokes));
            assert.ok(seen.some((t) => t.includes('匹配 1 · 超差 0 · 缺失 0')),
                'counts follow the current plan: ' + JSON.stringify(seen));
        } finally {
            actions.setVehicles([]);
            setFieldOrientation(0);
            global.window.gcsTokens = saved;
        }
    });

// ③ 原点可拖动：十字的命中测试与拖动量都是纯函数，先在 node 里钉住。
test('originHitTest hits the cross and nothing far from it', async () => {
    const { originHitTest, originScreenPos, beginOriginDrag, endOriginDrag,
            _view } = await load();
    const v = _view();
    v.s = 1; v.phi = 0; v.panx = 0; v.pany = 0;
    beginOriginDrag();
    try {
        // 800x600 canvas: 场地原点 (0,0) 落在画布中心
        assert.deepStrictEqual(originScreenPos(800, 600), { x: 400, y: 300 });
        assert.strictEqual(originHitTest(400, 300, 800, 600), true,
            'the cross itself is a hit');
        assert.strictEqual(originHitTest(412, 300, 800, 600), true,
            'within the 12 px grab radius');
        assert.strictEqual(originHitTest(414, 300, 800, 600), false,
            'outside the grab radius is not a hit');
        assert.strictEqual(originHitTest(200, 200, 800, 600), false);
    } finally {
        endOriginDrag();
    }
});

test('the origin drag accumulates and returns the world delta', async () => {
    const { beginOriginDrag, moveOriginDrag, endOriginDrag, originDragDelta,
            originScreenPos, _view } = await load();
    const v = _view();
    v.s = 1; v.phi = 0; v.panx = 0; v.pany = 0;
    assert.strictEqual(originDragDelta(), null, 'no drag before it starts');
    beginOriginDrag();
    assert.deepStrictEqual(originDragDelta(), { east: 0, north: 0 });
    moveOriginDrag(30, -10);
    assert.deepStrictEqual(originDragDelta(), { east: 30, north: -10 });
    // the cross follows the drag (east right, north up on screen)
    assert.deepStrictEqual(originScreenPos(800, 600), { x: 430, y: 310 });
    assert.deepStrictEqual(endOriginDrag(), { east: 30, north: -10 });
    assert.strictEqual(originDragDelta(), null, 'cleared on release');
});

// ③ 拖动期间的实时重绘：十字、舞步设计位点与对位标记一起平移，机队按真实
// 位置不动；偏差必须按**画出来的**位点重算（此时的 plan 仍是拖动前的，
// 若继续信它的 dev，颜色会在整个拖动过程中冻住）。
test('dragging the origin moves the show and recomputes the deviation live',
    async () => {
        global.window = global.window || {};
        const saved = global.window.gcsTokens;
        global.window.gcsTokens = { COLORS: { ok: '#0F0', warn: '#FA0',
                                              danger: '#F00', accent: '#0FF' } };
        const { drawPlacementLayer, setFieldOrientation, beginOriginDrag,
                moveOriginDrag, endOriginDrag, _view } = await load();
        const { actions } = await import('../renderer/core/state.js');
        const v = _view();
        v.s = 1; v.phi = 0; v.panx = 0; v.pany = 0;
        setFieldOrientation(0);
        actions.setShowlib({ name: 'drag',
            files: [{ name: 'a.show', designed: { x: 0, y: 100 } }] });
        actions.setVehicles([{ sysid: 1, x: 0, y: 100 }]);
        const seen = [];
        const ctx = fakeCtx();
        ctx.fillText = (t) => seen.push(String(t));
        try {
            // plan 与当前 θ 一致（dev 0，绿），拖动前的一切都正常
            beginOriginDrag();
            moveOriginDrag(100, 0);          // 原点东移 100 m
            drawPlacementLayer(ctx, 800, 600, { on: true,
                plan: { orientation: 0, devThreshold: 1.0,
                        match: [{ file: 'a.show', sysid: 1, dev: 0,
                                  siteEast: 0, siteNorth: 100 }],
                        overDev: [], missingFiles: [], conflicts: [] } });
            // 设计位点随之东移到 (东100, 北100) -> 屏 (500,200)
            assert.ok(ctx.moves.some((p) => p.x === 500 && p.y === 193),
                'the drawn design point followed the drag: '
                + JSON.stringify(ctx.moves));
            // 机位仍在 (0,100)：偏差 100 m > 2×阈值 -> danger，而不是 plan 的 0
            assert.strictEqual(ctx.strokes[0].style, '#F00',
                'deviation recomputed from the dragged point: '
                + JSON.stringify(ctx.strokes));
            assert.ok(seen.some((t) => t.includes('匹配 0 · 超差 1 · 缺失 0')),
                'counts follow the drag: ' + JSON.stringify(seen));
            assert.ok(seen.some((t) => t.includes('最大超差 100.0 m')),
                'worst deviation follows the drag: ' + JSON.stringify(seen));
        } finally {
            endOriginDrag();
            actions.setShowlib(null);
            actions.setVehicles([]);
            setFieldOrientation(0);
            global.window.gcsTokens = saved;
        }
    });

// 画什么（连线/菱形/红圈）必须由**本地重算的偏差**决定，而不是由 plan 把它
// 分进了 match 还是 overDev：否则拉远时颜色实时变红、可服务端一重算把这一对
// 挪进 overDev，连线与菱形就整条消失、只剩红圈——用户报的「本来有对位关系，
// 突然就没有了」。
test('a pair the plan put in overDev still draws its line and marker',
    async () => {
        global.window = global.window || {};
        const saved = global.window.gcsTokens;
        global.window.gcsTokens = { COLORS: { ok: '#0F0', warn: '#FA0',
                                              danger: '#F00', accent: '#0FF' } };
        const { drawPlacementLayer, setFieldOrientation, _view } = await load();
        const { actions } = await import('../renderer/core/state.js');
        const v = _view();
        v.s = 1; v.phi = 0; v.panx = 0; v.pany = 0;
        setFieldOrientation(0);
        actions.setShowlib({ name: 'ink',
            files: [{ name: 'a.show', designed: { x: 0, y: 100 } }] });
        actions.setVehicles([{ sysid: 1, x: 100, y: 100 }]);   // 偏离 100 m
        try {
            const ctx = fakeCtx();
            drawPlacementLayer(ctx, 800, 600, { on: true,
                plan: { orientation: 0, devThreshold: 1.0, match: [],
                        overDev: [{ file: 'a.show', sysid: 1, dev: 100,
                                    siteEast: 0, siteNorth: 100 }],
                        missingFiles: [], conflicts: [] } });
            // 设计位点 (东0,北100) -> 屏 (400,200)，菱形顶点 (400,193)
            assert.ok(ctx.strokes.length > 0 && ctx.strokes[0].style === '#F00',
                'the over-dev pair keeps its line: '
                + JSON.stringify(ctx.strokes));
            assert.ok(ctx.moves.some((p) => p.x === 400 && p.y === 193),
                'and its designed marker: ' + JSON.stringify(ctx.moves));
            assert.ok(ctx.arcs.some((a) => a.r === 9),
                'and the warning ring at the aircraft: '
                + JSON.stringify(ctx.arcs));
        } finally {
            actions.setShowlib(null);
            actions.setVehicles([]);
            setFieldOrientation(0);
            global.window.gcsTokens = saved;
        }
    });

// 反过来：plan 说这一对是 match（偏差 0），但按当前 θ 重算后偏离很远——菱形
// 与连线留着（它们就是「该在哪」的参考），同时补上机位处的红圈。
test('a match that drifted out of threshold gains the warning ring',
    async () => {
        global.window = global.window || {};
        const saved = global.window.gcsTokens;
        global.window.gcsTokens = { COLORS: { ok: '#0F0', warn: '#FA0',
                                              danger: '#F00', accent: '#0FF' } };
        const { drawPlacementLayer, setFieldOrientation, _view } = await load();
        const { actions } = await import('../renderer/core/state.js');
        const v = _view();
        v.s = 1; v.phi = 0; v.panx = 0; v.pany = 0;
        setFieldOrientation(90);           // plan 还是 0° 时算的
        actions.setShowlib({ name: 'ink',
            files: [{ name: 'a.show', designed: { x: 0, y: 100 } }] });
        actions.setVehicles([{ sysid: 1, x: 0, y: 100 }]);
        try {
            const ctx = fakeCtx();
            drawPlacementLayer(ctx, 800, 600, { on: true,
                plan: { orientation: 0, devThreshold: 1.0,
                        match: [{ file: 'a.show', sysid: 1, dev: 0,
                                  siteEast: 0, siteNorth: 100 }],
                        overDev: [], missingFiles: [], conflicts: [] } });
            // θ=90：设计正北 100 -> 场地东 100；机位仍在正北 100 -> 偏差 141.42
            assert.strictEqual(ctx.strokes[0].style, '#F00',
                'line colour follows the recompute: '
                + JSON.stringify(ctx.strokes));
            assert.ok(ctx.moves.some((p) => p.x === 500 && p.y === 293),
                'marker still drawn at the designed point: '
                + JSON.stringify(ctx.moves));
            assert.ok(ctx.arcs.some((a) => a.r === 9),
                'warning ring added at the aircraft: '
                + JSON.stringify(ctx.arcs));
        } finally {
            actions.setShowlib(null);
            actions.setVehicles([]);
            setFieldOrientation(0);
            global.window.gcsTokens = saved;
        }
    });

// 「不定时的重刷」：key 里含机位**原始** x/y，GPS 抖动每次快照都改 key，于是
// 每 ~200 ms 就重算一次对位（用户看到的不定时刷新）。分类现在由渲染层实时
// 重算，服务端重算只负责**配对**，亚米级抖动不该触发它。
test('placementKey ignores sub-metre jitter but follows a real move',
    async () => {
        const { placementKey } = await load();
        const o = { lat: 1, lng: 2, orientation: 0 };
        const base = placementKey(o, [{ sysid: 1, x: 10, y: 10 }]);
        assert.strictEqual(base,
            placementKey(o, [{ sysid: 1, x: 10.3, y: 9.8 }]),
            'sub-metre GPS jitter must not invalidate the assignment');
        assert.notStrictEqual(base,
            placementKey(o, [{ sysid: 1, x: 11.5, y: 10 }]),
            'a metre-scale move still does');
    });

// 自动对齐的 sanity bound：fitWithinSingleStep 决定 app.js 是否允许把拟合
// 出的 origin/θ 写进服务端。align() 的分配步固定做在 θ=0 上，大角度会
// 误配，拟合角与 totalDev 都会变错。实测（零误差合成摆位）：
//   30 点规则网格：0–10° ≈ 0.001 m，20° 起 51.7 m
//   5 点夹具：     0–40° ≈ 0 m，     50°   18.81 m
// totalDev 是匹配残差的 2-范数（随点数按 √n 增长）。阈值 5 m：良合有数千
// 倍余量，实测最坏下限 18.81 m 仍有 3.8 倍余量。
test('single-step fit guard accepts good fits and rejects the measured bad ones',
    async () => {
        const { fitWithinSingleStep, MAX_SINGLE_STEP_DEV_M } = await load();
        assert.strictEqual(MAX_SINGLE_STEP_DEV_M, 5);
        assert.strictEqual(fitWithinSingleStep(0.001), true, 'good fit');
        assert.strictEqual(fitWithinSingleStep(5), true, 'exactly at the bound');
        assert.strictEqual(fitWithinSingleStep(5.01), false, 'over the bound');
        assert.strictEqual(fitWithinSingleStep(18.81), false,
            'smallest measured bad fit (5 points @ 50deg)');
        assert.strictEqual(fitWithinSingleStep(NaN), false,
            'a missing totalDev must not pass');
    });

test('the guard verdict follows the real fit at the measured angles',
    async () => {
        const { fitWithinSingleStep } = await load();
        const { align } = require('../fleet/autoalign.js');
        const { designToSite } = require('../fleet/geo.js');
        const M_PER_DEG = 111320.0, DEG = Math.PI / 180;
        const ref = { lat: -35.363261, lng: 149.165230 };
        const tx = 50, ty = -30;
        const at = (designed, deg) => {
            const positions = designed.map(({ x, y }) => {
                const s = designToSite(x, y, deg);
                return { lat: ref.lat + (s.north + ty) / M_PER_DEG,
                         lng: ref.lng + (s.east + tx)
                             / (M_PER_DEG * Math.cos(ref.lat * DEG)) };
            });
            return align({ positions, designed });
        };
        const grid30 = [];
        for (let i = 0; i < 6; i++) {
            for (let j = 0; j < 5; j++) {
                grid30.push({ x: i * 20 - 50, y: j * 20 - 40 });
            }
        }
        const five = [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 0, y: 15 },
                      { x: 20, y: 15 }, { x: -12, y: 7 }];
        for (const r of [at(grid30, 10), at(five, 40)]) {
            assert.ok(r.totalDev < 1, 'good fit dev ' + r.totalDev);
            assert.strictEqual(fitWithinSingleStep(r.totalDev), true,
                'good fit dev ' + r.totalDev);
        }
        for (const r of [at(grid30, 20), at(five, 50)]) {
            assert.ok(r.totalDev >= 18, 'bad fit dev ' + r.totalDev);
            assert.strictEqual(fitWithinSingleStep(r.totalDev), false,
                'bad fit dev ' + r.totalDev);
        }
    });
