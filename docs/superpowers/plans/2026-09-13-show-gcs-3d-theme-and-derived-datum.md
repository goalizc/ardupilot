# ShowGCS 三维主题化配色 + 机队推算基准 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让三维场景的配色随主题变化，并在固件高度基准未设置时用机队自身推算出一个真实基准，消除 597 m 的错位画面。

**Architecture:** 两处独立改动。① 把 `three3d.js` 里对位连线的**字面量**颜色换成主题 token（与二维同一约定、同一三档分级），并给两个深色 accent 主题补上场景结构色 token。② 快照多带 `relAlt`，纯逻辑层新增 `impliedSiteAmsl()`（`median(alt − relAlt)`），视图按 `known → derived → unknown` 优先级解析垂直基准，`derived` 用推算值走与 `known` 相同的几何。

**Tech Stack:** 原生 ES modules（零构建）、three.js 0.186.0（vendor）、`node --test`、`tools/ui_drive.js`（Electron + SwiftShader）。

**Spec:** `docs/superpowers/specs/2026-09-13-show-gcs-3d-theme-and-derived-datum-design.md`

## Global Constraints

- 改动只在 `Tools/show_gcs/` 内；不碰固件、`modules/`、参数索引。
- 代码提交前缀 `Tools: show_gcs`；计划/证据文档用 `docs:`（`docs/**` 归 `docs` 子系统，CI 会拒 `Tools:`）。
- 一次提交只碰一个子系统。
- 零构建：不引入打包器、不加 import map、**不改 `renderer/index.html` 的 CSP**。
- 颜色一律取 token（`core/theme.js` 的 `getVar`）；**禁止散落字面量色值**（DESIGN.md 铁律 #1）。
- 无 WebGL 时三维断言按设计失败，**不得中断整轮**。
- 回归基线（实测）：`node --test test/` **220 pass / 0 fail**；`ui_drive --enable-unsafe-swiftshader` **80/80**。只增不减。
- 本机无 GPU：三维只在 `--enable-unsafe-swiftshader` 下可用；所有命令带 `WAYLAND_DISPLAY=wayland-0 --ozone-platform=wayland`。

---

## Task 1: 三维配色随主题

**Files:**
- Modify: `Tools/show_gcs/renderer/styles/tokens.css`（`amber` / `magenta` 两个块补场景色）
- Modify: `Tools/show_gcs/renderer/views/three3d.js`（`updateLines` 去字面量、补三档）
- Modify: `Tools/show_gcs/tools/ui_drive.js`（主题断言）

**Interfaces:**
- Produces: 对位连线颜色取自 `--ok` / `--warn` / `--danger`（三档，语义与二维一致）；`amber` / `magenta` 各自拥有 `--grid3d` / `--grid3d-major` / `--fade3d`。

- [ ] **Step 1: 写失败断言**

在 `ui_drive.js` 的 3D 块内（对位图层已开启、连线已画出的位置之后）追加：

```js
            // 连线颜色必须是主题 token，而不是散落的字面量
            check('placement line colours come from the theme tokens',
                await js(win, `(async () => {
                    const { getVar } = await import('./core/theme.js');
                    const m = await import('./views/three3d.js');
                    const d = m._debug();
                    const lines = d.scene.children.find((o) => o.isLineSegments);
                    const col = lines.geometry.getAttribute('color');
                    const rgb = [col.getX(0), col.getY(0), col.getZ(0)];
                    const toRgb = (css) => {
                        const c = document.createElement('canvas')
                            .getContext('2d');
                        c.fillStyle = css;
                        const n = parseInt(c.fillStyle.slice(1), 16);
                        return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255,
                            (n & 255) / 255];
                    };
                    const tokens = ['--ok', '--warn', '--danger']
                        .map((t) => toRgb(getVar(t)));
                    return tokens.some((t) => t.every((v, i) =>
                        Math.abs(v - rgb[i]) < 0.02)); })()`));

            // 深色 accent 主题必须有自己的场景结构色（不再只随 :root）
            check('the dark accent themes define their own scene colours',
                await js(win, `(async () => {
                    const { getVar } = await import('./core/theme.js');
                    const html = document.documentElement;
                    const before = getVar('--fade3d');
                    html.dataset.theme = 'amber';
                    const amber = getVar('--fade3d');
                    html.dataset.theme = 'magenta';
                    const magenta = getVar('--fade3d');
                    html.dataset.theme = 'night-cyan';
                    return !!before && !!amber && !!magenta
                        && (amber !== before || magenta !== before); })()`));
```

- [ ] **Step 2: 跑断言确认失败**

Run:
`cd Tools/show_gcs && WAYLAND_DISPLAY=wayland-0 /usr/bin/electron tools/ui_drive.js --no-sandbox --disable-gpu --disable-dev-shm-usage --ozone-platform=wayland --enable-unsafe-swiftshader 2>&1 | grep -E '^(FAIL|ui_drive)'`
Expected: 两条新断言 FAIL（连线颜色是 `#2FD98A` 字面量；amber/magenta 的 `--fade3d` 与 night-cyan 相同）。

- [ ] **Step 3: 连线改走 token 并补三档**

`renderer/views/three3d.js` 的 `updateLines` 中：

```js
    const GREEN = new THREE.Color('#2FD98A');
    const RED = new THREE.Color('#E5484D');
```

替换为：

```js
    // Theme tokens, never literals (DESIGN.md rule 1).  Three tiers, matching
    // the 2D layer's colFor(), so both views read the same legend.
    const tier = (dev) => (dev > 2 * thr ? 'danger'
        : (dev > thr ? 'warn' : 'ok'));
    const tok = (name) => new THREE.Color(getVar('--' + name) || '#35C4F0');
    const OK = tok('ok');
    const WARN = tok('warn');
    const DANGER = tok('danger');
```

并把循环里的

```js
            const c = dev > thr ? RED : GREEN;
```

替换为：

```js
            const c = tier(dev) === 'danger' ? DANGER
                : (tier(dev) === 'warn' ? WARN : OK);
```

注意：`thr` 必须在 `tier()` 被调用之前已赋值（当前代码里 `const thr = ...` 位于 `if (plan)` 块内，
把 `tier`/`tok` 的定义放在 `if (plan)` 之后、循环之前即可，保证 `thr` 在调用点可见）。

- [ ] **Step 4: 两个深色主题补场景色**

`renderer/styles/tokens.css` 的 `html[data-theme='amber']` 与 `html[data-theme='magenta']` 块内各加三行，
取值从各自 accent/底色推导（保持暗场观感，示例值可按实际观感微调）：

```css
  /* 三维场景结构色：随 accent 族变化（A2） */
  --grid3d: #2A2114;          /* amber：暖调暗面 */
  --grid3d-major: #3A2E1B;
  --fade3d: #140F06;
```

`magenta`：

```css
  --grid3d: #2A1424;
  --grid3d-major: #3A1C33;
  --fade3d: #140610;
```

- [ ] **Step 5: 跑断言确认通过**

Run: 同 Step 2 的命令
Expected: `ui_drive: 82/82 passed`（80 + 2），无 FAIL。

- [ ] **Step 6: 提交**

```bash
git add Tools/show_gcs/renderer/views/three3d.js Tools/show_gcs/renderer/styles/tokens.css \
  Tools/show_gcs/tools/ui_drive.js
git commit -m "Tools: show_gcs take the 3D scene colours from the theme"
```

---

## Task 2: 基准未知时用机队推算

**Files:**
- Modify: `Tools/show_gcs/main_snapshot.js`（车辆项加 `relAlt`）
- Modify: `Tools/show_gcs/fleet/filters.js`（`TELEMETRY_ALIAS` 加 `relalt`）
- Modify: `Tools/show_gcs/renderer/views/three_math.js`（`impliedSiteAmsl`）
- Modify: `Tools/show_gcs/renderer/views/three3d.js`（基准优先级 + 几何 + 文案）
- Test: `Tools/show_gcs/test/renderer_three.test.js`、`test/snapshot_plane.test.js`、`tools/ui_drive.js`

**Interfaces:**
- Consumes: 遥测 `relAltM`（Task 6 已产出，此前无消费者）
- Produces: 快照车辆项 `relAlt`；`impliedSiteAmsl(samples) -> {amsl, count} | null`；`debugState().datum ∈ {known, derived, unknown, inconsistent}`

- [ ] **Step 1: 写失败单测**

`test/renderer_three.test.js` 追加：

```js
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
```

`test/snapshot_plane.test.js` 追加：

```js
test('the snapshot carries the relative altitude too', () => {
    const M = new FleetManager();
    M.addVehicle(1, 'U1');
    M.onHeartbeat(1, false, 0, Date.now());
    M.onTelemetry(1, { lat: -35.353, lon: 149.175, altM: 610.5, relAltM: 10.5 },
        Date.now());
    const snap = snapshot(M, { lat: -35.353261, lng: 149.175230, orientation: 0 });
    assert.strictEqual(snap.vehicles[0].alt, 610.5);
    assert.strictEqual(snap.vehicles[0].relAlt, 10.5);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd Tools/show_gcs && node --test test/renderer_three.test.js test/snapshot_plane.test.js`
Expected: FAIL —— `impliedSiteAmsl is not a function`；`snap.vehicles[0].relAlt` 为 undefined。

- [ ] **Step 3: 实现 `impliedSiteAmsl`**

`renderer/views/three_math.js` 追加：

```js
// impliedSiteAmsl - the ground height under the fleet, derived from what the
// aircraft themselves report: each one's AMSL altitude minus its height above
// its own home gives the elevation of the ground it launched from, and the
// median of those is the site's implied AMSL.  Used only when the firmware's
// SHOW_ORIGIN_AMSL is unset, and only for display - nothing is written to the
// aircraft, so a wrong derivation can never become a trusted flight datum.
// The median (not the mean) keeps one odd aircraft from dragging the site.
// Fewer than two usable samples returns null: better to draw no height at all
// than to invent a datum from a single aircraft.
export function impliedSiteAmsl(samples) {
    const vals = (samples || [])
        .filter((s) => s && Number.isFinite(s.alt) && Number.isFinite(s.relAlt))
        .map((s) => s.alt - s.relAlt);
    if (vals.length < 2) return null;
    vals.sort((a, b) => a - b);
    const mid = vals.length >> 1;
    const amsl = vals.length % 2 ? vals[mid]
        : (vals[mid - 1] + vals[mid]) / 2;
    return { amsl, count: vals.length };
}
```

- [ ] **Step 4: 快照与别名**

`main_snapshot.js` 在 `if (typeof t.altM === 'number') item.alt = t.altM;` 之后加：

```js
        if (typeof t.relAltM === 'number') item.relAlt = t.relAltM;
```

`fleet/filters.js` 的 `TELEMETRY_ALIAS` 加：

```js
    relalt: 'relAltM',
```

- [ ] **Step 5: 视图按优先级解析基准**

`renderer/views/three3d.js`：
1. import 追加 `impliedSiteAmsl`；
2. 新增（放在 `fleetOriginAmsl` 附近）：

```js
// derivedSiteAmsl - the fallback datum when the firmware has none set: the
// elevation the fleet's own altitude reports imply (see impliedSiteAmsl).
function derivedSiteAmsl() {
    const out = impliedSiteAmsl(state.vehicles.map((v) => ({
        alt: typeof v.alt === 'number' ? v.alt : NaN,
        relAlt: typeof v.relAlt === 'number' ? v.relAlt : NaN,
    })));
    return out ? out.amsl : null;
}
```

3. `fleetOriginAmsl()` 改为：`known` 优先，否则用 `derivedSiteAmsl()`：

```js
function fleetOriginAmsl() {
    const d = state.showDatum;
    if (d && originAmslKnown(d.amsl) && d.consistent !== false) return d.amsl;
    return derivedSiteAmsl();
}
```

4. `datumState()` 增加 `derived`：

```js
function datumState() {
    const d = state.showDatum;
    if (d && originAmslKnown(d.amsl)) {
        return d.consistent === false ? 'inconsistent' : 'known';
    }
    return derivedSiteAmsl() === null ? 'unknown' : 'derived';
}
```

5. **四态语义（消除 spec §2.3③ 的歧义）**：
   - `known`：固件基准有效且一致 → 用它，几何照旧；
   - `derived`：固件基准缺失（=0 未设置）但机队可推算 → 用推算值，**几何与 known 完全一致**，文案标注推算来源；
   - `inconsistent`：固件基准存在但各机不一致 → **不比较高度**（保持 Task 9 既有断言与语义：不替操作员掩盖
     某台机参数写错的事实），几何上把设计点画在**机队高度中位数**处、**不画**竖直连线；
   - `unknown`：既无固件基准也无推算值 → 同上（设计点落在机队中位高度、无竖直连线），文案说明原因。
   即：`known`/`derived` 画真实高度关系；`inconsistent`/`unknown` 只表达水平对位，**绝不画假高度**。

6. `updateHud()` 的降级分支改为：`derived` 时正常给出两个数值并标注推算来源；`unknown`/`inconsistent`
   才显示"未比较高度"：

```js
    } else if (d === 'derived' && sel && entry) {
        const dh = horizontalDeviationM(sel,
            { x: entry.siteEast, y: entry.siteNorth });
        const dv = verticalDeviationM({ z: designZFor(entry.file) },
            fleetOriginAmsl(), sel.alt);
        text = `平面偏差 ${dh.toFixed(2)} m · 高度偏差 `
            + (dv === null ? '未知' : `${dv >= 0 ? '+' : ''}${dv.toFixed(2)} m`)
            + '（基准由机队推算）';
    } else if (d !== 'known' && designPoints().length > 0) {
```

7. **把所有 `datum === 'known'` 的判断改为 `datum === 'known' || datum === 'derived'`**
   （实现时 `grep -n "'known'" three3d.js` 找全，漏一处会让 `derived` 下不画）；`inconsistent`/`unknown`
   走新的"中位高度 + 无竖直连线"分支。

- [ ] **Step 6: 视图断言**

> **两个已实测的陷阱，别再踩**（Task 1 的评审已证实）：
> ① `scene.children.find((o) => o.isLineSegments)` **可能选到 `GridHelper`**（它继承 LineSegments），
> 而 GridHelper 的 `drawRange.count` 是 `Infinity` —— 照它循环会**挂住整轮**而不是失败。必须像 Task 1
> 那样排除 `scene._grid`（或直接筛 `o === scene._lines` / 用 `geometry.drawRange.count` 并先做有限性检查）。
> ② three 的颜色属性存的是**线性**值，比较期望值必须经 `THREE.Color` 生成，不能用 canvas 的 sRGB 解析。

`ui_drive.js` 的 3D 块内，在基准未设置的那一段（现有 `an unset datum is reported...` 附近）追加：

```js
            // 注意顺序：既有那条 `an unset datum is reported...`（期望 unknown）跑在**注入 relAlt 之前**，
            // 此时机队没有可推算样本，所以仍然成立；本段才注入 relAlt 让 derived 生效。
            // 基准未设置但机队给出了可推算的地面高度：必须用推算值画，
            // 而不是让两端落在不同基准里（曾经差 597 m）
            await js(win, `(async () => {
                const { state } = await import('./core/state.js');
                for (const v of state.vehicles) v.relAlt = 0;
                return true; })()`);
            await sleep(400);
            check('an unset datum falls back to the fleet-derived one',
                await js(win, `(async () => {
                    const m = await import('./views/three3d.js');
                    return m.debugState().datum === 'derived'; })()`));
            check('the derived datum keeps the two ends in one frame',
                await js(win, `(async () => {
                    const m = await import('./views/three3d.js');
                    const d = m._debug();
                    // 排除 GridHelper（它也是 LineSegments，且 drawRange 为 Infinity）
                    const lines = d.scene.children.find((o) =>
                        o.isLineSegments && o !== d.scene._grid);
                    const pos = lines.geometry.getAttribute('position');
                    let worst = 0;
                    for (let i = 0; i < lines.geometry.drawRange.count / 2;
                        i++) {
                        worst = Math.max(worst,
                            Math.abs(pos.getZ(i * 2) - pos.getZ(i * 2 + 1)));
                    }
                    return worst < 50; })()`));
```

- [ ] **Step 7: 跑全部门禁**

Run:
```bash
cd Tools/show_gcs && node --test test/ 2>&1 | tail -3
WAYLAND_DISPLAY=wayland-0 /usr/bin/electron tools/ui_drive.js --no-sandbox \
  --disable-gpu --disable-dev-shm-usage --ozone-platform=wayland \
  --enable-unsafe-swiftshader 2>&1 | tail -3
```
Expected: `pass 223`（220 + **3** 新单测——本步共 3 个 test 块，初稿写成 4 是笔误）；`ui_drive: 84/84`（82 + 2 新断言）。
若无 WebGL 的那一轮：既有 56 条仍过，三维断言按设计失败，**不中断**。

- [ ] **Step 8: 提交**

```bash
git add Tools/show_gcs/renderer/views/three_math.js Tools/show_gcs/renderer/views/three3d.js \
  Tools/show_gcs/main_snapshot.js Tools/show_gcs/fleet/filters.js \
  Tools/show_gcs/test/renderer_three.test.js Tools/show_gcs/test/snapshot_plane.test.js \
  Tools/show_gcs/tools/ui_drive.js
git commit -m "Tools: show_gcs derive the height datum from the fleet when unset"
```

---

## 执行顺序

T1 → T2（T2 依赖 T1 的 `ui_drive` 计数基线；两者互不改同一函数）。

## Self-Review

- **spec 覆盖**：§1.1 → T1 Step 3；§1.2 → T1 Step 4；§2.1 → T2 Step 4；§2.2 → T2 Step 3；
  §2.3/2.4/2.5 → T2 Step 5；§4.1-4.3 → T2 Step 6/7；§4.4 → T1 Step 1/5；§3（不做 B3）→ 无任务（有意）。
- **无占位符**：所有步骤都有可执行命令或完整代码。
- **命名一致**：`impliedSiteAmsl` → `fleetOriginAmsl`/`datumState` 消费；`relAlt`（快照）↔ `relAltM`（遥测）
  ↔ `relalt`（别名）；`datum` 取值 `known|derived|unknown|inconsistent` 在 spec §2.4 与 T2 Step 5/6 一致。
- **已知风险**：T2 Step 5.6 要求把若干 `datum === 'known'` 判断放宽到 `known|derived`——实现时必须逐一找全
  （`grep -n "'known'" three3d.js`），漏一处会让曲线在 `derived` 下不画。
