// fleet/autoalign - smart placement: given the vehicles' absolute positions
// and a show's designed template, find the show origin (lat/lng) + dance
// rotation that map the template onto the fleet with minimum total deviation.
// Pure module (assignment + rigid fit) -- no GCS/firmware dependency.
//
//   - hungarian(cost): classic O(n^3) Kuhn-Munkres assignment (min cost).
//   - fitProcrustes(pa, pb): 2D least-squares rigid fit (atan2 closed form).
//   - align({positions, designed}): the top-level entry point.

// hungarian - classic O(n^3) Kuhn-Munkres (assignment problem), minimises
// total cost.  cost[i][j] is row i -> col j; returns an array res where
// res[i] is the column assigned to row i.  Square cost matrix.
function hungarian(cost) {
    const n = cost.length;
    if (n === 0) return [];
    const INF = Number.MAX_SAFE_INTEGER;
    const u = new Array(n + 1).fill(0);
    const v = new Array(n + 1).fill(0);
    const p = new Array(n + 1).fill(0);
    const way = new Array(n + 1).fill(0);
    for (let i = 1; i <= n; i++) {
        p[0] = i;
        let j0 = 0;
        const minv = new Array(n + 1).fill(INF);
        const used = new Array(n + 1).fill(false);
        do {
            used[j0] = true;
            const i0 = p[j0];
            let delta = INF, j1 = 0;
            for (let j = 1; j <= n; j++) {
                if (used[j]) continue;
                const cur = cost[i0 - 1][j - 1] - u[i0] - v[j];
                if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
                if (minv[j] < delta) { delta = minv[j]; j1 = j; }
            }
            for (let j = 0; j <= n; j++) {
                if (used[j]) { u[p[j]] += delta; v[j] -= delta; }
                else minv[j] -= delta;
            }
            j0 = j1;
        } while (p[j0] !== 0);
        do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
    }
    const res = new Array(n).fill(-1);
    for (let j = 1; j <= n; j++) if (p[j]) res[p[j] - 1] = j - 1;
    return res;
}

module.exports = { hungarian };
