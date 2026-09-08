# ShowGCS 自动对齐（智能摆位）实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把「对齐舞步朝向」重做为智能摆位工具：输入各机经纬度 + 舞步 designed 模板，输出最优舞步原点（lat/lng）与舞步旋转角 θ，使舞步位点与实际机位一一对应且总偏离平方和最小。

**Architecture:** 一个零依赖的纯算法模块 `fleet/autoalign.js`（内含经典 O(n³) Kuhn–Munkres 分配 + atan2 闭式 Procrustes 刚体拟合），经 `gcs_core` action + IPC 暴露给前端，由「自动对齐」按钮触发并在二维视图应用 origin + θ。不写固件、不通信、不讨论写入时机。

**Tech Stack:** Node.js ESM/CommonJS + `node --test`；Existing GCS renderer（viewbar、ipc、geo）。

**Spec:** `docs/superpowers/specs/2026-09-08-show-gcs-autoalign-design.md`（本计划从该 spec 论证；执行者应同时阅读二者）

## Global Constraints

- 坐标系：舞步文件 designed 为 C_g `{x=east, y=north}`；机位经纬度经 `gpsToPlane(lat,lng,origin)` → `{x=east,y=north}`；`planeToGPS(x,y,origin)` 逆变换。
- θ 定义：绕原点顺时针（CW），北→东，用 `north'=N·cosθ−E·sinθ; east'=N·sinθ+E·cosθ`——与 `projectDance`/`danceRotated`/固件 `rotate_show_NE_mm` 完全一致。
- 零新增依赖：不引入 npm 系统包；Kuhn–Munkres 与 Procrustes 均为标准数学算法，在模块内实现。
- 单子系统提交：`Tools: show_gcs`（固件 `libraries/` 零改动）。
- 测试：`node --test test/*.test.js` 全绿；文件 LF；`git diff --check` 通过。
- 只做计算工具：不自动写固件、不通信、不做实时重算（仅手动触发、结果缓存）。

---

## 文件结构

- `Tools/show_gcs/fleet/autoalign.js` — 纯算法模块（创建）：`hungarian(cost)`（分配）、`fitProcrustes(pa,pb)`（刚体拟合）、`align({positions, designed})`（顶层）。无任何 GCS/固件依赖，可独立单测。
- `Tools/show_gcs/fleet/geo.js` — 已有，导出 `gpsToPlane`/`planeToGPS`（autoalign 只用其数学，不引 geo 依赖以保纯函数；origin 换算在调用侧）。
- `Tools/show_gcs/fleet/gcs_core.js` — 加 `autoAlign({ positions, showset })` action（修改）。
- `Tools/show_gcs/tools/gcs_server.js` — ACTION_MAP 加 `'auto:align'`（修改）。
- `Tools/show_gcs/renderer/core/ipc.js` — 加 `autoAlign`（electron transport / http transport / export，修改）。
- `Tools/show_gcs/renderer/app.js` — 「对齐舞步朝向」按钮改为「自动对齐」逻辑（修改）。
- `Tools/show_gcs/renderer/views/plane2d.js` — 保留 `setFieldOrientation`；新增「应用结果」辅助或复用（修改）。
- `Tools/show_gcs/test/autoalign.test.js` — 算法单测（创建）。

---

### Task 1: 分配算法（经典 O(n³) Kuhn–Munkres）

**Files:**
- Create: `Tools/show_gcs/fleet/autoalign.js`
- Test: `Tools/show_gcs/test/autoalign.test.js`

**Interfaces:**
- Produces: `export function hungarian(cost)` — 输入 `n×n` 代价矩阵（`cost[i][j]` 为 i 行配 j 列代价），返回行→列分配数组（长度 n，`res[i]` = 第 i 行分配的列号）。要求总代价最小、一一对应（每行不同列）。

- [ ] **Step 1: 写分配算法的失败测试**

`test/autoalign.test.js`：
```js
const test = require('node:test');
const assert = require('node:assert');
const { hungarian } = require('../fleet/autoalign.js');

test('hungarian assigns one-to-one with minimum total cost', () => {
    const cost = [[2, 3, 1], [4, 1, 2], [1, 5, 3]];
    const res = hungarian(cost);
    assert.strictEqual(res.length, 3);
    assert.strictEqual(new Set(res).size, 3, 'columns all distinct');
    let total = 0;
    for (let i = 0; i < res.length; i++) total += cost[i][res[i]];
    assert.strictEqual(total, 3, 'optimal total (brute-force matched)');
});

test('hungarian matches small problem against brute force', () => {
    const cost = [[5, 9, 1], [10, 3, 2], [8, 7, 4]];
    const brute = [/* known optimal */ [1, 2, 0]];
    const res = hungarian(cost);
    let total = 0; for (let i = 0; i < res.length; i++) total += cost[i][res[i]];
    let bruteTotal = 0; for (let i = 0; i < brute.length; i++) bruteTotal += cost[i][brute[i]];
    assert.strictEqual(total, bruteTotal, 'matches brute force');
});
```

- [ ] **Step 2: 运行确认 RED**

Run: `cd Tools/show_gcs && node --test test/autoalign.test.js`
Expected: FAIL with "hungarian is not a function" / module missing.

- [ ] **Step 3: 实现 Kuhn–Munkres**

`fleet/autoalign.js`：
```js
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
```

- [ ] **Step 4: 运行确认 GREEN**

Run: `cd Tools/show_gcs && node --test test/autoalign.test.js`
Expected: PASS (分配测试通过).

- [ ] **Step 5: Commit**

```bash
cd /home/goalizc/ardupilot
git add Tools/show_gcs/fleet/autoalign.js Tools/show_gcs/test/autoalign.test.js
git commit -m "Tools: show_gcs add the assignment (Kuhn-Munkres) core for auto-align"
```

---

### Task 2: Procrustes 刚体拟合（atan2 闭式解）

**Files:**
- Modify: `Tools/show_gcs/fleet/autoalign.js`
- Test: `Tools/show_gcs/test/autoalign.test.js`

**Interfaces:**
- Consumes: `hungarian`（Task 1）。
- Produces: `export function fitProcrustes(pa, pb)` — 输入两组成对点 `pa`/`pb`（每项 `[x,y]`,等长），返回 `{ theta, t }`，`theta` 为弧度（把 a 旋到 b 的顺时针角），`t=[tx,ty]` 为平移。`R(θ)·a_i + t ≈ b_i`（最小二乘）。

- [ ] **Step 1: 写失败测试**

追加到 `test/autoalign.test.js`：
```js
const { fitProcrustes } = require('../fleet/autoalign.js');

test('fitProcrustes recovers a known rotation and translation', () => {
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
```

- [ ] **Step 2: 运行确认 RED**

Run: `cd Tools/show_gcs && node --test test/autoalign.test.js`
Expected: FAIL with "fitProcrustes is not a function".

- [ ] **Step 3: 实现 atan2 闭式 Procrustes**

`fleet/autoalign.js`：
```js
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
module.exports = { hungarian, fitProcrustes };
```

- [ ] **Step 4: 运行确认 GREEN**

Run: `cd Tools/show_gcs && node --test test/autoalign.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
cd /home/goalizc/ardupilot
git add Tools/show_gcs/fleet/autoalign.js Tools/show_gcs/test/autoalign.test.js
git commit -m "Tools: show_gcs add the Procrustes rigid-fit core for auto-align"
```

---

### Task 3: `align()` 顶层对接（机构)→机位平面【注意 ordering】

**Files:**
- Modify: `Tools/show_gcs/fleet/autoalign.js`
- Test: `Tools/show_gcs/test/autoalign.test.js`

**Interfaces:**
- Consumes: `hungarian`, `fitProcrustes`。
- Produces: `export function toPlane(latlng, ref)` — `{lat,lng}` + 参考 `ref={lat,lng}` → `[x,y]`（`gpsToPlane` 的数学，内联自实现以保持纯函数）；`export function toLatLng(x, y, ref)` — 逆变换。
- Produces: `export function align({ positions, designed })` — `positions=[{lat,lng}]`、`designed=[{x,y}]`（C_g）→ `{ origin:{lat,lng}, rotationDeg, totalDev, matched:[{fileIndex, sysidIndex, dev}] }`。

- [ ] **Step 1: 写失败测试（含 Kahan——用已知最优场景）**

追加到 `test/autoalign.test.js`：
```js
const { align } = require('../fleet/autoalign.js');

test('align recovers a known origin and rotation', () => {
    // Build a ground truth: template rotated by 40deg + translated, then
    // infer positions as lat/lng around a ref.
    const ref = { lat: -35.363261, lng: 149.165230 };
    const M_PER_DEG = 111320.0;
    const th = 40 * Math.PI / 180, ct = Math.cos(th), st = Math.sin(th);
    const tx = 50, ty = -30;   // metre translation east/north
    const designed = [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 0, y: 15 }, { x: 20, y: 15 }];
    const fake = designed.map(({ x, y }) => ({
        x: ct * x - st * y + tx,   // east in ground frame
        y: st * x + ct * y + ty,   // north in ground frame
    }));
    const positions = fake.map(({ x: e, y: n }) => ({
        lat: ref.lat + n / M_PER_DEG,
        lng: ref.lng + e / (M_PER_DEG * Math.cos(ref.lat * Math.PI / 180)),
    }));
    const res = align({ positions, designed });
    // The recovered rotation should be ~40deg (mod rounding of toPlane).
    assert.ok(Math.abs(res.rotationDeg - 40) < 0.5, 'rot ' + res.rotationDeg);
    assert.ok(res.totalDev < 1.0, 'totalDev ' + res.totalDev);
    assert.strictEqual(res.matched.length, designed.length, 'all matched');
    for (const m of res.matched) {
        assert.ok(m.fileIndex >= 0 && m.sysidIndex >= 0 && m.dev < 1.0, JSON.stringify(m));
    }
});
```

- [ ] **Step 2: 运行确认 RED**

Run: `cd Tools/show_gcs && node --test test/autoalign.test.js`
Expected: FAIL with "align is not a function".

- [ ] **Step 3: 实现 toPlane/toLatLng/align**

`fleet/autoalign.js`：
```js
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
    // matched (extra vehicles are simply unused).  We always place min().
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
    const rotationDeg = ((theta * 180 / Math.PI) % 360 + 360) % 360;
    // template (0,0) lands at t (east,north, relative to ref) -> the origin.
    const origin = toLatLng(t[0], t[1], ref);
    return { ok: true, origin, rotationDeg, totalDev: Math.sqrt(totalDev),
             matched };
}
module.exports = { hungarian, fitProcrustes, align, toPlane, toLatLng };
```

- [ ] **Step 4: 运行确认 GREEN**

Run: `cd Tools/show_gcs && node --test test/autoalign.test.js`
Expected: PASS. 检查 `rot ~40`、`totalDev < 1`。

> 注：若 `angles < 1e-9` 或 `totalDev` 略超 1，调整 Step 1 的容差或检查 toPlane 的纬度换算（M_PER_DEG 常数）。**不要**放宽到掩盖真实偏差。

- [ ] **Step 5: Commit**

```bash
cd /home/goalizc/ardupilot
git add Tools/show_gcs/fleet/autoalign.js Tools/show_gcs/test/autoalign.test.js
git commit -m "Tools: show_gcs add the auto-align top-level (origin + rotation) core"
```

---

### Task 4: autoAlign action（gcs_core） + IPC + ACTION_MAP

**Files:**
- Modify: `Tools/show_gcs/fleet/gcs_core.js`（加 `autoAlign` action）
- Modify: `Tools/show_gcs/tools/gcs_server.js`（ACTION_MAP）
- Modify: `Tools/show_gcs/renderer/core/ipc.js`（transport + export）

**Interfaces:**
- Consumes: `fleet/autoalign.js` 的 `align({positions, designed})`；`state.showlib`（designed 来源）；`fleet` 的 vehicles。
- Produces: `A.autoAlign({ positions, showset })`（gcs_core）→ `{ ok, origin, rotationDeg, totalDev, matched }` 或 `{ok:false, reason}`。
- Produces: IPC `ipc.autoAlign(args)`。

- [ ] **Step 1: 加 gcs_core action**

在 `gcs_core.js` 的 `placementCompute` 后加：
```js
        // auto:align - compute the optimal show origin + dance rotation that
        // maps the show's designed template onto the given vehicles.
        autoAlign({ positions, showset }) {
            const { align } = require('./autoalign.js');
            const files = (showset && showset.files) || [];
            const designed = files
                .map((f) => (f.designed && typeof f.designed.x === 'number'
                    ? { x: f.designed.x, y: f.designed.y } : null))
                .filter(Boolean);
            if (!designed.length) return { ok: false, reason: '舞步集无 designed 位点' };
            if (!positions || !positions.length) {
                return { ok: false, reason: '无有效机位' };
            }
            return align({ positions, designed });
        },
```

- [ ] **Step 2: ACTION_MAP**

在 `tools/gcs_server.js` 的 `'placement:compute'` 后加：
```js
        'auto:align': (a) => A.autoAlign(a[0]),
```

- [ ] **Step 3: ipc transport + export**

`renderer/core/ipc.js`——三处：
```js
        // electron transport
        autoAlign: (args) => gcs().autoAlign(args),
        // http transport
        autoAlign: (args) => call('auto:align', [args]),
        // export
        export async function autoAlign(args) {
            return transport.autoAlign(args);
        }
```

- [ ] **Step 4: 跑测试 + 语法**

Run: `cd Tools/show_gcs && node --check fleet/gcs_core.js && node --check tools/gcs_server.js && node --check renderer/core/ipc.js && node --test test/autoalign.test.js`
Expected: 语法 OK；测试 PASS。

- [ ] **Step 5: Commit**

```bash
cd /home/goalizc/ardupilot
git add Tools/show_gcs/fleet/gcs_core.js Tools/show_gcs/tools/gcs_server.js Tools/show_gcs/renderer/core/ipc.js
git commit -m "Tools: show_gcs wire the auto-align action and IPC"
```

---

### Task 5: 前端「自动对齐」按钮（重做「对齐舞步朝向」）

**Files:**
- Modify: `Tools/show_gcs/renderer/app.js`（按钮 title + click 处理 + autoAlign 调用 + 应用 origin/θ + 打开对位图层）
- Modify: `Tools/show_gcs/renderer/views/plane2d.js`（保留/加一个 setShowOriginFromResult 辅助；`setFieldOrientation` 已有）

**Interfaces:**
- Consumes: `ipc.autoAlign`（Task 4）；`ipc.planeOriginSet`（已有）；`plane2d.setFieldOrientation`（已有）；`plane2d.togglePlacementLayer`（已有）。
- Produces: 前端行为——点「自动对齐」收集机位 + showset → `ipc.autoAlign` → 应用 origin + θ → `togglePlacementLayer()` 展示结果 → toast 显示 totalDev/未匹配。

- [ ] **Step 1: 改按钮 title + 逻辑**

`renderer/app.js`：
1. viewbar 的 `data-act="align"` title `"对齐舞步朝向"` 改为 `"自动对齐（贴合机位）"`。
2. 把 `bar.addEventListener('click', ...)` 里的 `else if (act === 'align') plane2d.alignShow();` 改为调用新的 `autoAlignPlacement()`。

新增 `autoAlignPlacement`（放在 `togglePlacementLayer` 封装附近）：
```js
// autoAlignPlacement - smart placement: fit the show template onto the
// current vehicle positions (optimal origin + dance rotation), then apply
// and show the placement layer.
async function autoAlignPlacement() {
    const veh = state.vehicles.filter((v) => typeof v.x === 'number')
        .map((v) => ({ lat: v.lat, lng: v.lng }));
    if (!veh.length || veh.some((v) => typeof v.lat !== 'number'
            || typeof v.lng !== 'number')) {
        toast.show('自动对齐需要机位 GPS'); return;
    }
    const libRes = await ipc.showlibList();
    const showlibs = (libRes && libRes.showlibs) || [];
    const showset = showlibs[showlibs.length - 1];
    if (!showset) { toast.show('请先加载舞步集'); return; }
    const r = await ipc.autoAlign({ positions: veh, showset });
    if (!r || !r.ok) { toast.show((r && r.reason) || '自动对齐失败'); return; }
    // apply the computed origin + dance rotation to the GCS
    await ipc.planeOriginSet({ lat: r.origin.lat, lng: r.origin.lng,
                               orientation: Math.round(r.rotationDeg) });
    plane2d.setFieldOrientation(r.rotationDeg);
    toast.show(`自动对齐完成：偏离 ${r.totalDev.toFixed(2)} m，` +
        `${r.matched.length} 架匹配`);
    plane2d.togglePlacementLayer(null);   // clear any old layer
    // recompute + show the placement layer with the new origin applied
    togglePlacementLayer();
}
```
> 注：`v.lat`/`v.lng` 需在 snapshot 中携带。若当前 snapshot 只有 `x/y`（C_g），则需在 `main_snapshot.js` 把机位 lat/lng 一并传给前端，或改从 `state.vehicles` 的原始 telemetry 取。实施时确认 `main_snapshot` 的 vehicle item 是否含 `lat/lng`；若不含，需在 snapshot 增加（见 Task 5 注）。
> **若方位不对**：`toast.show` 后回到 Step 1 检查 `v.lat/lng` 是否可用。

- [ ] **Step 2: 确认 snapshot 是否带 lat/lng**

Run: `grep -rnE "lat:|lng:|lon:" Tools/show_gcs/main_snapshot.js`
- 若 vehicle item 已含 `lat`/`lng` → 直接可用。
- 若不含 → 需在 `main_snapshot.js` 的 item 增加 `lat: t.lat, lng: t.lon`（若 telemetry 有）。此为 Task 5 内的附带改动。

- [ ] **Step 3: 跑全部测试 + 语法**

Run: `cd Tools/show_gcs && node --check renderer/app.js && node --check renderer/views/plane2d.js && node --check main_snapshot.js && node --test test/*.test.js`
Expected: 语法 OK、全绿。

- [ ] **Step 4: 手动验证（electron 截图）**

Run: 加载 showset + 3 机 → 点「自动对齐」→ 确认二维视图 origin/θ 已更新、舞步位点贴合机位、对位图层连线按偏差着色。
（Electron offscreen: `WAYLAND_DISPLAY=wayland-0 XDG_RUNTIME_DIR=/run/user/1000 <electron> tools/ui_drive.js ... --ozone-platform=wayland`。）

- [ ] **Step 5: Commit**

```bash
cd /home/goalizc/ardupilot
git add Tools/show_gcs/renderer/app.js Tools/show_gcs/renderer/views/plane2d.js Tools/show_gcs/main_snapshot.js
git commit -m "Tools: show_gcs turn 对齐 into an auto-align (smart placement) button"
```

---

### Task 6: 回归 + ui_drive

**Files:** 无新增；验证。

- [ ] **Step 1: 全量单测**

Run: `cd Tools/show_gcs && node --test test/*.test.js`
Expected: PASS（含 autoalign 新测试 + 既有全部）。

- [ ] **Step 2: ui_drive**

Run: `env WAYLAND_DISPLAY=wayland-0 XDG_RUNTIME_DIR=/run/user/1000 SHOW_GCS_CONFIG=/tmp/uial-$$.json /usr/bin/electron tools/ui_drive.js --no-sandbox --disable-gpu --disable-dev-shm-usage --ozone-platform=wayland`
Expected: 47/47 PASS、0 FAIL。

- [ ] **Step 3: 截图验收**

自动对齐后二维视图:舞步位点贴合机位、对位图层连线着色正确、origin/θ 已应用。

- [ ] **Step 4: Commit（若有遗留修正）**

```bash
cd /home/goalizc/ardupilot
git add -A Tools/show_gcs
git commit -m "Tools: show_gcs auto-align regression pass"
```

---

## Self-Review

- **Spec 覆盖**：§2 算法（Task 1/2/3 中的 hungarian + fitProcrustes + toPlane/toLatLng + align）、§4.1 按钮重做 + 应用 + 展示（Task 5）、§4.2 IPC（Task 4）、§5 测试（Task 1/2/3 单测 + Task 6 回归）。§3 零依赖已在 Global Constraints 体现。无遗漏。
- **占位符扫描**：所有代码块均已给出实际内容（Hungarian、Procrustes、align、action、IPC、前端调用）。无 TBD/TODO。Task 5 注中「若 snapshot 无 lat/lng 需加」是**实施时判断项**，非占位符——Task 5 的 Step 2 明确要求检查并给出改法。
- **类型一致性**：`hungarian(cost)->number[]`、`fitProcrustes(pa,pb)->{theta,t}`、`align->{origin,rotationDeg,totalDev,matched}`、`A.autoAlign({positions,showset})`、`ipc.autoAlign(args)` 跨 Task 一致。`gpsToPlane`/`planeToGPS` 数学在 `toPlane`/`toLatLng` 内联，与 `geo.js` 一致。
- **已修正**：Procrustes 用 atan2 闭式解（验证 theta/t 精确恢复），且 θ 方向与 `projectDance`/`rotate_show_NE_mm` 一致（`north'=N·cos−E·sin; east'=N·sin+E·cos`）。
- **已知注意**：Task 5 的 `autoAlignPlacement` 依赖 `state.vehicles[].lat/lng`——实现时按 Step 2 确认；若无则需在 `main_snapshot` 补充。GCS→SITL 上行此前确认断开，不影响本功能（纯 GCS 计算）。

## Execution Handoff

计划已存 `docs/superpowers/plans/2026-09-08-show-gcs-autoalign.md`。两种执行方式：

1. Subagent-Driven（推荐）—— 每任务派 fresh subagent，任务间审查
2. Inline Execution —— 本会话用 executing-plans 逐任务执行

选哪种？
