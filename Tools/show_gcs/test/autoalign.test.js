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
