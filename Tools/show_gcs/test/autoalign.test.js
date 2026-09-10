// autoalign - assignment + rigid-fit for the smart placement (auto-align)
// feature.  Pure; no GCS/firmware dependency.  Verified against brute force.
const test = require('node:test');
const assert = require('node:assert');
const { hungarian } = require('../fleet/autoalign.js');

// bruteTotal - brute-force minimum assignment cost for a square matrix
// (enumerates all permutations; only for small n, used to cross-check).
function bruteTotal(cost) {
    const n = cost.length;
    let best = Infinity;
    const used = new Array(n).fill(false);
    const perm = (k, sum) => {
        if (k === n) { best = Math.min(best, sum); return; }
        for (let j = 0; j < n; j++) {
            if (used[j]) continue;
            used[j] = true;
            perm(k + 1, sum + cost[k][j]);
            used[j] = false;
        }
    };
    perm(0, 0);
    return best;
}

test('hungarian assigns one-to-one with minimum total cost', () => {
    const cost = [[2, 3, 1], [4, 1, 2], [1, 5, 3]];
    const res = hungarian(cost);
    assert.strictEqual(res.length, 3);
    assert.strictEqual(new Set(res).size, 3, 'columns all distinct');
    let total = 0;
    for (let i = 0; i < res.length; i++) total += cost[i][res[i]];
    assert.strictEqual(total, 3, 'optimal total (brute-force matched)');
});

test('hungarian matches brute force on several matrices', () => {
    for (const cost of [
        [[5, 9, 1], [10, 3, 2], [8, 7, 4]],
        [[1, 2, 3], [3, 1, 2], [2, 3, 1]],
        [[4, 2, 8, 6], [3, 5, 1, 7], [6, 4, 2, 8], [2, 6, 4, 1]],
    ]) {
        const res = hungarian(cost);
        let total = 0; for (let i = 0; i < res.length; i++) total += cost[i][res[i]];
        assert.strictEqual(total, bruteTotal(cost), 'matches brute force');
    }
});

test('hungarian handles a single element', () => {
    const res = hungarian([[7]]);
    assert.deepStrictEqual(res, [0]);
});

test('fitProcrustes recovers a known rotation and translation', () => {
    const { fitProcrustes } = require('../fleet/autoalign.js');
    const th = 30 * Math.PI / 180, ct = Math.cos(th), st = Math.sin(th);
    const tx = 3, ty = -2;
    const base = [[1, 0], [2, 1], [0, 2], [-1, 1], [3, -1]];
    const pa = base;
    const pb = base.map(([x, y]) => [ct * x - st * y + tx, st * x + ct * y + ty]);
    const { theta, t } = fitProcrustes(pa, pb);
    assert.ok(Math.abs(theta - th) < 1e-9, 'theta ' + theta);
    assert.ok(Math.abs(t[0] - tx) < 1e-6, 'tx ' + t[0]);
    assert.ok(Math.abs(t[1] - ty) < 1e-6, 'ty ' + t[1]);
});

// cwSite - the site-frame position of a design point (C_g x=东/y=北)
// rotated by the SHOW rotation θ, which is CLOCKWISE positive (north→east)
// exactly like geo.designToSite / the firmware rotate_show_NE_mm:
//   east' = e·cosθ + n·sinθ ;  north' = n·cosθ − e·sinθ
// The fixture MUST use this matrix (not its inverse): with the CCW matrix
// the fitted angle comes out negated, which used to cement the wrong sign
// in align()'s `rotationDeg`.
function cwSite(e, n, deg) {
    const r = deg * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
    return { east: e * c + n * s, north: n * c - e * s };
}

test('align recovers a known origin and rotation', () => {
    const { align } = require('../fleet/autoalign.js');
    const M_PER_DEG = 111320.0, DEG = Math.PI / 180;
    const ref = { lat: -35.363261, lng: 149.165230 };
    const tx = 50, ty = -30;
    const designed = [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 0, y: 15 }, { x: 20, y: 15 }];
    const fake = designed.map(({ x, y }) => {
        const s = cwSite(x, y, 40);
        return { x: s.east + tx, y: s.north + ty };
    });
    const positions = fake.map(({ x: e, y: n }) => ({
        lat: ref.lat + n / M_PER_DEG,
        lng: ref.lng + e / (M_PER_DEG * Math.cos(ref.lat * DEG)),
    }));
    const res = align({ positions, designed });
    assert.ok(res.ok, JSON.stringify(res));
    assert.ok(Math.abs(res.rotationDeg - 40) < 0.5, 'rot ' + res.rotationDeg);
    assert.ok(res.totalDev < 1.0, 'totalDev ' + res.totalDev);
    assert.strictEqual(res.matched.length, designed.length, 'all matched');
    for (const m of res.matched) {
        assert.ok(m.fileIndex >= 0 && m.sysidIndex >= 0 && m.dev < 1.0, JSON.stringify(m));
    }
});

// 跨层一致性（autoalign spec 2026-09-08 §5：「align → setFieldOrientation
// 落到机位上」从未写过）。align() 返回的 θ 会被 app.js 原样交给服务端
// （planeOriginSet.orientation → SHOW_ORIENTATION），服务端/固件随后用
// geo.designToSite 把设计位点转到场地帧。因此必须证明：用 align 拟合出的
// θ 与 origin 经 designToSite/designToGps 映射后，正好落在无人机上。
// 这条断言在 θ 符号写反时失败（映射误差 = 2θ，200 m 量级），是 CF-1 的
// 跨层守卫。
// 角度范围限于 ±40°：align() 的分配步在 θ=0 上做，spec §2.2 注/§7 已把
// 「单步 → ICP 迭代」显式列为后续。实测的可信角限**与模板有关**：5 点夹具
// 到 40° 仍精确、50° 误分配（totalDev 18.81 m），而 30 点模板 20° 就已误
// 分配（totalDev 51.7 m）——「|θ|≳50° 才失效」是过于乐观的说法。这里只
// 锁已有算法能力内的跨层契约，不假装覆盖更大角度。
test('align theta maps the design points onto the vehicles (spec §5)', () => {
    const { align } = require('../fleet/autoalign.js');
    const { designToSite, designToGps } = require('../fleet/geo.js');
    const M_PER_DEG = 111320.0, DEG = Math.PI / 180;
    const ref = { lat: -35.363261, lng: 149.165230 };
    const designed = [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 0, y: 15 },
                      { x: 20, y: 15 }, { x: -12, y: 7 }];
    for (const deg of [0, 15, 40]) {
        const tx = 50, ty = -30;
        const fake = designed.map(({ x, y }) => {
            const s = cwSite(x, y, deg);
            return { east: s.east + tx, north: s.north + ty };
        });
        const positions = fake.map(({ east: e, north: n }) => ({
            lat: ref.lat + n / M_PER_DEG,
            lng: ref.lng + e / (M_PER_DEG * Math.cos(ref.lat * DEG)),
        }));
        const res = align({ positions, designed });
        assert.ok(res.ok, JSON.stringify(res));
        // angular difference (mod 360: 359.99999 means 0)
        const diff = Math.abs(((res.rotationDeg - deg + 540) % 360) - 180);
        assert.ok(diff < 0.5, `fitted ${res.rotationDeg} for ${deg}`);
        for (const m of res.matched) {
            const d = designed[m.fileIndex];
            const site = designToSite(d.x, d.y, res.rotationDeg);
            const gps = designToGps(site.east, site.north, res.origin);
            const vlat = positions[m.sysidIndex].lat;
            const vlng = positions[m.sysidIndex].lng;
            const err = Math.hypot((gps.lat - vlat) * M_PER_DEG,
                (gps.lng - vlng) * M_PER_DEG * Math.cos(ref.lat * DEG));
            assert.ok(err < 1.0,
                `θ=${deg} file=${m.fileIndex} lands ${err.toFixed(3)} m off`);
        }
    }
});

test('align returns ok:false when there is nothing to align', () => {
    const { align } = require('../fleet/autoalign.js');
    assert.strictEqual(align({ positions: [], designed: [] }).ok, false);
    assert.strictEqual(align({ positions: [{ lat: 0, lng: 0 }], designed: [] }).ok, false);
});
