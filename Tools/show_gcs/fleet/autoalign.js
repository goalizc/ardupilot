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


// fitProcrustes - least-squares rigid fit of pa onto pb (2D).  Minimises
// sum |R a_i + t - b_i|^2.  Closed form via atan2(cross, dot) after centering.
function fitProcrustes(pa, pb) {
    const n = pa.length;
    const ma = [0, 0], mb = [0, 0];
    for (let i = 0; i < n; i++) {
        ma[0] += pa[i][0]; ma[1] += pa[i][1];
        mb[0] += pb[i][0]; mb[1] += pb[i][1];
    }
    ma[0] /= n; ma[1] /= n; mb[0] /= n; mb[1] /= n;
    let dot = 0, cross = 0;
    for (let i = 0; i < n; i++) {
        const x = pa[i][0] - ma[0], y = pa[i][1] - ma[1];
        const X = pb[i][0] - mb[0], Y = pb[i][1] - mb[1];
        dot += x * X + y * Y;
        cross += x * Y - y * X;
    }
    const theta = Math.atan2(cross, dot);
    const ct = Math.cos(theta), st = Math.sin(theta);
    const t = [ mb[0] - (ct * ma[0] - st * ma[1]),
                mb[1] - (st * ma[0] + ct * ma[1]) ];
    return { theta, t };
}


const M_PER_DEG = 111320.0;
const DEG = Math.PI / 180;

// toPlane - {lat,lng} relative to ref -> [east, north] metres (north-at-origin).
function toPlane(latlng, ref) {
    const dLat = latlng.lat - ref.lat;
    const dLng = latlng.lng - ref.lng;
    return [ dLng * M_PER_DEG * Math.cos(ref.lat * DEG), dLat * M_PER_DEG ];
}
// toLatLng - [east, north] relative to ref -> {lat,lng} (inverse of toPlane).
function toLatLng(x, y, ref) {
    return { lat: ref.lat + y / M_PER_DEG,
             lng: ref.lng + x / (M_PER_DEG * Math.cos(ref.lat * DEG)) };
}

// align - given the vehicles' absolute positions and the show's designed
// template, find the show origin (lat/lng) and dance rotation that map the
// template onto the fleet with minimum total deviation.  Returns a summary;
// the caller applies the result (sets GCS origin + fieldOrientation).
function align({ positions, designed }) {
    if (!designed || designed.length === 0) return { ok: false, reason: 'no designed' };
    if (!positions || positions.length === 0) return { ok: false, reason: 'no positions' };
    const ref = positions[0];   // arbitrary reference for the plane frame
    // ground-plane points (east,north) around ref
    const P = positions.map((p) => toPlane(p, ref));
    // template points are already C_g (east,north)
    const D = designed.map((d) => [d.x, d.y]);
    // NOTE: len(P) must be >= len(D) for a full one-to-one placement.  If
    // there are more vehicles than designed points, only the closest n are
    // matched (extra vehicles are unused).  We always place min().
    const n = Math.min(P.length, D.length);
    // centre each set to remove translation BEFORE assignment, so the
    // rot/translation doesn't bias which template point pairs with which
    // vehicle (otherwise a 40deg layout mis-pairs at theta=0 -> large dev).
    const mc = [0, 0], mp = [0, 0];
    for (let i = 0; i < n; i++) { mc[0] += D[i][0]; mc[1] += D[i][1]; mp[0] += P[i][0]; mp[1] += P[i][1]; }
    mc[0] /= n; mc[1] /= n; mp[0] /= n; mp[1] /= n;
    const Dc = D.slice(0, n).map((p) => [p[0] - mc[0], p[1] - mc[1]]);
    const Pc = P.slice(0, n).map((p) => [p[0] - mp[0], p[1] - mp[1]]);
    // assignment on centred points (translation-free)
    const cost = [];
    for (let i = 0; i < n; i++) {
        const row = [];
        for (let j = 0; j < n; j++) {
            const dx = Dc[i][0] - Pc[j][0], dy = Dc[i][1] - Pc[j][1];
            row.push(dx * dx + dy * dy);
        }
        cost.push(row);
    }
    const assign = hungarian(cost);   // Dc[i] -> Pc[assign[i]]
    // rigid fit of the centred template onto the centred vehicles
    const { theta } = fitProcrustes(Dc, Pc.map((_, i) => Pc[assign[i]]));
    const ct = Math.cos(theta), st = Math.sin(theta);
    // translation on the ORIGINAL points: rotate template's mean into ground
    const t = [ mp[0] - (ct * mc[0] - st * mc[1]),
                mp[1] - (st * mc[0] + ct * mc[1]) ];
    // apply the rigid transform to the original template and measure the
    // real deviation against each assigned vehicle.
    const matched = [];
    let totalDev = 0;
    for (let i = 0; i < n; i++) {
        const j = assign[i];
        const rx = ct * D[i][0] - st * D[i][1] + t[0];
        const ry = st * D[i][0] + ct * D[i][1] + t[1];
        const dev = Math.hypot(rx - P[j][0], ry - P[j][1]);
        totalDev += dev * dev;
        matched.push({ fileIndex: i, sysidIndex: j, dev });
    }
    // fitProcrustes returns the angle of the standard CCW rotation that
    // maps the template onto the fleet.  Every consumer of this value
    // (geo.designToSite, plane2d.projectDance, firmware SHOW_ORIENTATION)
    // uses the site convention, which is CLOCKWISE positive (north->east),
    // i.e. the INVERSE rotation -- so negate before returning.  Returning
    // the raw fitted angle applies the inverse of the fit (error 2θ).
    const rotationDeg = (((-theta * 180 / Math.PI) % 360) + 360) % 360;
    // template (0,0) lands at t (east,north, relative to ref) -> the origin.
    const origin = toLatLng(t[0], t[1], ref);
    return { ok: true, origin, rotationDeg, totalDev: Math.sqrt(totalDev),
             matched };
}

module.exports = { hungarian, fitProcrustes, align, toPlane, toLatLng };
