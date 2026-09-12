// renderer_three - pure math of the 三维 view.  three_math must stay free of
// three.js and of the DOM so this file can run under plain node.
const test = require('node:test');
const assert = require('node:assert');

async function load() { return import('../renderer/views/three_math.js'); }

test('designToScene keeps the C_g frame and lifts design z onto the datum', async () => {
    const { designToScene } = await load();
    // x=east, y=north, z=up - no axis swap, the datum only shifts z
    assert.deepStrictEqual(designToScene({ x: 3, y: -4, z: 5 }, 100),
        { x: 3, y: -4, z: 105 });
    // missing z is a ground-level design point
    assert.deepStrictEqual(designToScene({ x: 1, y: 2 }, 100),
        { x: 1, y: 2, z: 100 });
    // unknown datum: z stays relative instead of pretending AMSL 0
    assert.deepStrictEqual(designToScene({ x: 0, y: 0, z: 5 }, 0),
        { x: 0, y: 0, z: 5 });
    assert.deepStrictEqual(designToScene({ x: 0, y: 0, z: 5 }, null),
        { x: 0, y: 0, z: 5 });
});

test('originAmslKnown treats 0 as unset', async () => {
    const { originAmslKnown } = await load();
    assert.strictEqual(originAmslKnown(0), false);
    assert.strictEqual(originAmslKnown(null), false);
    assert.strictEqual(originAmslKnown(undefined), false);
    assert.strictEqual(originAmslKnown(NaN), false);
    assert.strictEqual(originAmslKnown(600), true);
    assert.strictEqual(originAmslKnown(-12.5), true);
});

test('verticalDeviationM is commanded minus measured, null without a datum',
    async () => {
        const { verticalDeviationM } = await load();
        // sign follows spec 3.7: (originAmsl + designed.z) - alt, so POSITIVE
        // means the commanded point is ABOVE the aircraft (the aircraft is low)
        assert.strictEqual(verticalDeviationM({ z: 10 }, 600, 608), 2);
        assert.strictEqual(verticalDeviationM({ z: 10 }, 600, 596), 14);
        assert.strictEqual(verticalDeviationM({ z: 10 }, 0, 608), null);
        assert.strictEqual(verticalDeviationM({ z: 10 }, 600, undefined), null);
    });

test('horizontalDeviationM ignores z and tolerates a missing side', async () => {
    const { horizontalDeviationM } = await load();
    assert.strictEqual(horizontalDeviationM({ x: 0, y: 0, z: 50 },
        { x: 3, y: 4, z: 0 }), 5);
    // a vehicle that has not reported a position yet must not crash a draw
    // frame: the siblings all guard, this one has to as well
    assert.strictEqual(horizontalDeviationM(null, null), 0);
    assert.strictEqual(horizontalDeviationM({ x: 3, y: 4 }, undefined), 5);
});

test('altScaleText switches unit at a kilometre', async () => {
    const { altScaleText } = await load();
    assert.strictEqual(altScaleText(50), '50 m');
    assert.strictEqual(altScaleText(500), '500 m');
    assert.strictEqual(altScaleText(1000), '1.0 km');
    assert.strictEqual(altScaleText(5000), '5.0 km');
});

test('gridStepM matches the 2D ladder for the same metres-per-pixel', async () => {
    const { gridStepM } = await load();
    const { gridStep } = await import('../renderer/views/plane2d.js');
    for (const s of [0.005, 0.02, 0.05, 0.1, 0.5, 1, 2, 7, 20]) {
        assert.strictEqual(gridStepM(1 / s), gridStep(s), `scale ${s}`);
    }
});

test('camera presets are finite and framed on the fleet radius', async () => {
    const { cameraPresets } = await load();
    const p = cameraPresets(100);
    for (const k of ['top', 'side', 'north', 'iso45']) {
        assert.ok(Number.isFinite(p[k].azDeg) && Number.isFinite(p[k].elDeg)
            && p[k].distM > 0, `${k} preset`);
    }
    assert.strictEqual(p.top.elDeg, 89.9);   // not exactly 90: keep up vector
    assert.ok(p.side.elDeg < 20);
    assert.ok(p.iso45.elDeg > 30 && p.iso45.elDeg < 60);
});

test('sphericalToPosition puts azimuth 0 to the south and elevation up', async () => {
    const { sphericalToPosition } = await load();
    const c = { x: 0, y: 0, z: 0 };
    const south = sphericalToPosition(c, 0, 0, 10);
    assert.ok(Math.abs(south.y + 10) < 1e-9, `south ${JSON.stringify(south)}`);
    const up = sphericalToPosition(c, 0, 90, 10);
    assert.ok(Math.abs(up.z - 10) < 1e-9);
});

test('fitBounds centres the fleet and covers every point', async () => {
    const { fitBounds } = await load();
    assert.strictEqual(fitBounds([]), null);
    const b = fitBounds([{ x: -10, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }]);
    assert.deepStrictEqual(b.center, { x: 0, y: 0, z: 0 });
    assert.ok(b.radiusM > 10, 'radius must cover the extent');
});

test('ndcToScreen flips y and scales to css pixels', async () => {
    const { ndcToScreen } = await load();
    assert.deepStrictEqual(ndcToScreen({ x: 0, y: 0 }, 800, 600),
        { x: 400, y: 300 });
    assert.deepStrictEqual(ndcToScreen({ x: -1, y: 1 }, 800, 600),
        { x: 0, y: 0 });
});

test('pickRadiusWorld grows with distance and shrinks with viewport height',
    async () => {
        const { pickRadiusWorld } = await load();
        const near = pickRadiusWorld(8, 800, 50, 100);
        const far = pickRadiusWorld(8, 800, 50, 200);
        const tall = pickRadiusWorld(8, 1600, 50, 100);
        assert.ok(far > near);
        assert.ok(tall < near);
        assert.ok(near > 0);
    });

test('impliedSiteAmsl is the median of alt - relAlt', async () => {
    const { impliedSiteAmsl } = await load();
    // three drones on ground at 600/601/602 m AMSL reporting 0 above home
    assert.deepStrictEqual(
        impliedSiteAmsl([{ alt: 600, relAlt: 0 }, { alt: 601, relAlt: 1 },
            { alt: 602, relAlt: 2 }]), { amsl: 600, count: 3 });
    // a drone already airborne contributes its own (alt - relAlt) too
    assert.deepStrictEqual(
        impliedSiteAmsl([{ alt: 600, relAlt: 0 }, { alt: 612, relAlt: 12 }]),
        { amsl: 600, count: 2 });
});

test('impliedSiteAmsl uses the median, not the mean', async () => {
    const { impliedSiteAmsl } = await load();
    // the airborne outlier must not drag the site elevation
    assert.deepStrictEqual(impliedSiteAmsl([
        { alt: 600, relAlt: 0 }, { alt: 612, relAlt: 12 },
        { alt: 900, relAlt: 5 }]), { amsl: 600, count: 3 });
});

test('impliedSiteAmsl drops unusable samples and refuses to guess', async () => {
    const { impliedSiteAmsl } = await load();
    assert.strictEqual(impliedSiteAmsl([]), null);
    assert.strictEqual(impliedSiteAmsl([{ alt: 600, relAlt: 0 }]), null);
    assert.strictEqual(impliedSiteAmsl([{ alt: 600 }, { relAlt: 0 }]), null);
    assert.strictEqual(impliedSiteAmsl(null), null);
    // non-finite values are excluded, not coerced
    const r = impliedSiteAmsl([{ alt: NaN, relAlt: 0 }, { alt: 600, relAlt: 0 },
        { alt: 620, relAlt: 0 }]);
    assert.deepStrictEqual(r, { amsl: 610, count: 2 });
});

test('datumFromVehicle takes alt - relAlt and refuses a missing relAlt',
    async () => {
        const { datumFromVehicle } = await load();
        assert.strictEqual(datumFromVehicle({ alt: 620, relAlt: 5 }), 615);
        assert.strictEqual(datumFromVehicle({ alt: 600, relAlt: 0 }), 600);
        // 缺 relAlt 就是没有地面高程：不能拿 0 顶替（0 是真实高度）
        assert.strictEqual(datumFromVehicle({ alt: 612 }), null);
        assert.strictEqual(datumFromVehicle({ relAlt: 0 }), null);
        assert.strictEqual(datumFromVehicle({ alt: 600, relAlt: NaN }), null);
        // AMSL 0 = 固件的「未设置」，不能当基准面
        assert.strictEqual(datumFromVehicle({ alt: 0, relAlt: 0 }), null);
        assert.strictEqual(datumFromVehicle(null), null);
    });

test('resolveDatum prefers a consistent firmware datum and flags a manual ' +
    'one that disagrees', async () => {
    const { resolveDatum, DATUM_MISMATCH_M } = await load();
    assert.strictEqual(DATUM_MISMATCH_M, 3);
    const r = resolveDatum({ firmware: { amsl: 608, consistent: true },
        manual: 615, derived: 600 });
    assert.strictEqual(r.state, 'known');
    assert.strictEqual(r.amsl, 608);
    assert.strictEqual(r.mismatchM, 7);
    assert.strictEqual(r.warn, 'manual-differs');
    // 边界：正好 3.0 m 不算不一致（同一场地的两次测量），3.5 m 才算
    const edge = resolveDatum({ firmware: { amsl: 600, consistent: true },
        manual: 603, derived: null });
    assert.strictEqual(edge.state, 'known');
    assert.strictEqual(edge.mismatchM, 3);
    assert.strictEqual(edge.warn, null);
    const over = resolveDatum({ firmware: { amsl: 600, consistent: true },
        manual: 603.5, derived: null });
    assert.strictEqual(over.warn, 'manual-differs');
});

test('resolveDatum uses the operator datum when the firmware has none or ' +
    'the fleet disagrees', async () => {
    const { resolveDatum } = await load();
    const a = resolveDatum({ firmware: null, manual: 615, derived: 600 });
    assert.deepStrictEqual(a,
        { state: 'manual', amsl: 615, mismatchM: null, warn: null });
    // 固件值各机不一致 + 有手动值：用手动值，并说明机上不一致
    const b = resolveDatum({ firmware: { amsl: 600, consistent: false },
        manual: 615, derived: 600 });
    assert.strictEqual(b.state, 'manual');
    assert.strictEqual(b.amsl, 615);
    assert.strictEqual(b.warn, 'firmware-inconsistent');
    // 无固件值、无手动值、机队可推算
    assert.deepStrictEqual(
        resolveDatum({ firmware: null, manual: null, derived: 600 }),
        { state: 'derived', amsl: 600, mismatchM: null, warn: null });
});

test('resolveDatum keeps an inconsistent fleet visibly unresolved',
    async () => {
        const { resolveDatum } = await load();
        // 固件值存在但各机不一致、且没有手动值：不画高度（S1 语义），也不能
        // 退到推算值去替操作员掩盖「某台机参数写错」这一事实
        assert.deepStrictEqual(
            resolveDatum({ firmware: { amsl: 600, consistent: false },
                manual: null, derived: 600 }),
            { state: 'inconsistent', amsl: null, mismatchM: null, warn: null });
        assert.deepStrictEqual(resolveDatum({}),
            { state: 'unknown', amsl: null, mismatchM: null, warn: null });
        // 退化输入：0 / 非有限 / 缺字段都不算基准
        assert.strictEqual(resolveDatum({
            firmware: { amsl: 0, consistent: true },
            manual: NaN, derived: Infinity }).state, 'unknown');
    });

test('manualAmslOf reads the operator datum off the origin record',
    async () => {
        const { manualAmslOf } = await load();
        assert.strictEqual(manualAmslOf({ amsl: 615 }), 615);
        assert.strictEqual(manualAmslOf({ amsl: -7 }), -7);   // 海平面以下
        assert.strictEqual(manualAmslOf({ amsl: 0 }), null);
        assert.strictEqual(manualAmslOf({}), null);
        assert.strictEqual(manualAmslOf(null), null);
    });
