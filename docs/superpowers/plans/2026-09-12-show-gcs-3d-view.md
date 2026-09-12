# ShowGCS 三维视图（S1）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 给 ShowGCS 加一个三维视图，用设计点高度分层 + 机队实测高度做现场摆位校验。

**Architecture:** three.js 以 vendor 单文件形式引入（不用 import map——页面 CSP 会拦内联 importmap）。三维是**独立视图模块** `renderer/views/three3d.js` + 独立 `<canvas id="three">`，不重写点阵/二维；可测的数学全部隔离在无 three 依赖的 `renderer/views/three_math.js`。三条主进程数据通路补上高度：舞步文件 v2 解析含 z、`GPS_RAW_INT.alt` 进快照、固件 `SHOW_ORIGIN_AMSL` 作为唯一垂直基准。

**Tech Stack:** Electron 43 / Node 26（本机 WSL2，SwiftShader 软件渲染）、three.js 0.186.0（vendor）、原生 ES modules（零构建）、`node --test`、`tools/ui_drive.js`。

**Spec:** `docs/superpowers/specs/2026-09-12-show-gcs-3d-view-design.md`

## Global Constraints

- 所有代码改动位于 `Tools/show_gcs/` 内；**不触碰固件**、不改 `modules/`、不改任何参数索引。
- 代码提交前缀一律 `Tools: show_gcs`；本计划文档本身用 `docs:` 前缀（`allowed_subsystems.py` 把 `docs/**` 归给 `docs` 子系统，CI 会拒绝 `Tools:`）。
- 一次提交只碰一个子系统（即一次提交只动 `Tools/show_gcs/`），中文/英文注释风格沿用所在文件既有风格。
- **零构建**：渲染层是原生 ES modules，不引入打包器、不引入 import map、**不改 `renderer/index.html` 的 CSP**。
- three.js 版本 pin 在 `0.186.0`，只入仓实际引用的 5 个文件 + `LICENSE`；addon 的裸 `from 'three'` 必须改写为相对路径。
- 基准线（2026-09-12 实测，改动后不得下降）：`node --test test/` = **191 pass / 0 fail**；`ui_drive` = **56/56 passed**。
- 所有 `ui_drive` 与 Electron 命令都必须带 `--ozone-platform=wayland` 且设 `WAYLAND_DISPLAY=wayland-0`（本机 `DISPLAY=:0` 是死值）；需要三维时必须再加 `--enable-unsafe-swiftshader`（本机无 GPU，默认参数下 WebGL2 不可用）。
- 坐标约定：全项目统一 design 帧 C_g = **x=东、y=北、z=上**（`fleet/geo.js` 头注释）。三维场景**保持同一坐标系**，靠 `Object3D.DEFAULT_UP.set(0,0,1)` + `camera.up.set(0,0,1)` 适配 three 的 Y-up 习惯，**不做轴交换**。
- 新增视觉必须先加 token（`renderer/styles/tokens.css`，三个 accent 主题同步），canvas 读 CSS 变量。
- 不设帧率断言；性能只在真实浏览器量（WASP：本机是 SwiftShader）。

---

## File Structure

**新建**

| 文件 | 职责 |
|---|---|
| `Tools/show_gcs/tools/vendor_three.js` | vendor 脚本：pin 版本 → `npm pack`（cache 落工作区）→ 取 5 文件 → 改写 addon specifier → 写 `VERSION`（版本 + sha256） |
| `Tools/show_gcs/renderer/vendor/three/three.module.js` `three.core.js` `LICENSE` | three 核心（原样） |
| `Tools/show_gcs/renderer/vendor/three/addons/OrbitControls.js` `CSS2DRenderer.js` | 两个 addon（各改 1 处 specifier） |
| `Tools/show_gcs/renderer/vendor/three/VERSION` | 版本与 sha256 清单（vendor 脚本生成） |
| `Tools/show_gcs/renderer/views/three_math.js` | 纯数学层：**不 import three、不碰 DOM**，供 `node --test` 直测 |
| `Tools/show_gcs/renderer/views/three3d.js` | 三维视图模块：scene/camera/renderer/OrbitControls/四层内容/拾取/降级 |
| `Tools/show_gcs/test/vendor_three.test.js` | vendor 完整性断言（裸 specifier 为 0、sha256 匹配） |
| `Tools/show_gcs/test/renderer_three.test.js` | `three_math.js` 单测 |

**修改**

| 文件 | 改什么 |
|---|---|
| `Tools/show_gcs/renderer/index.html` | 加 `<canvas id="three" class="hidden">` 与标签覆盖层容器 |
| `Tools/show_gcs/renderer/app.js` | 注册表能力声明（`caps`）收口 8 处硬分支 + `#three` 尺寸/切显隐 + 降级回退 |
| `Tools/show_gcs/renderer/styles/tokens.css` | 三维地面网格/淡化色（三主题） |
| `Tools/show_gcs/fleet/showlib.js` | 接受 version 2、提取 `designed.z` |
| `Tools/show_gcs/tools/make_showset.js` | 写 version 2 |
| `Tools/show_gcs/link/telemetry.js` | `GPS_RAW_INT` → `altM` / `relAltM` |
| `Tools/show_gcs/link/fleet_link.js` | 首次心跳时顺带 `param_request_read('SHOW_ORIGIN_AMSL')` |
| `Tools/show_gcs/main_snapshot.js` | 车辆带 `alt`；快照带 `originAmsl` + `originAmslConsistent` |
| `Tools/show_gcs/fleet/filters.js` | `TELEMETRY_ALIAS` 加 `alt` |
| `Tools/show_gcs/test/showlib.test.js` `test/telemetry.test.js` `test/snapshot_plane.test.js` | 新字段用例 |
| `Tools/show_gcs/tools/ui_drive.js` | 三维断言（16 条）+ 负向对照 |
| `Tools/show_gcs/README.md` `DESIGN.md` | 三维视图用法、swiftshader 参数、视图注册表说明 |

## 执行顺序（与编号不同，务必按此顺序）

Task 编号是逻辑分组，**执行顺序**是：

```
T1 → T2 → T4 → T3 → T5 → T6 → T7 → T8 → T9 → T10
              ^^^^  ^^^^
```

**T4 必须早于 T3**：T3 在 `app.js` 顶部 `import './views/three3d.js'` 并把它加进视图注册表，
而该模块由 T4 创建。若先做 T3，模块解析失败会让整个渲染层起不来，T3 的回归门
（`ui_drive` 56/56）必然全红，且失败原因与 T3 的改动无关，会把人引偏。

由此，**画布容器与三维 DOM/CSS 全部归 T4**（`#canvases` 包裹层、`#three`、`#three-labels`、
`#three-note`、`#three-scale` 及三个 token），T3 只改 `app.js`。

---

## Task 1: vendor three.js（可复现 + 可断言）

**Files:**
- Create: `Tools/show_gcs/tools/vendor_three.js`
- Create: `Tools/show_gcs/test/vendor_three.test.js`
- Create（由脚本生成）: `Tools/show_gcs/renderer/vendor/three/{three.module.js,three.core.js,LICENSE,VERSION}`, `.../addons/{OrbitControls.js,CSS2DRenderer.js}`

**Interfaces:**
- Produces: `renderer/vendor/three/VERSION`（JSON：`{version, files:{relPath:sha256}}`）；`renderer/vendor/three/three.module.js` 可被 `import '../vendor/three/three.module.js'`；`.../addons/OrbitControls.js` 导出 `OrbitControls`，`.../addons/CSS2DRenderer.js` 导出 `CSS2DRenderer`、`CSS2DObject`。

- [ ] **Step 1: 写失败测试**

创建 `Tools/show_gcs/test/vendor_three.test.js`：

```js
// vendor_three - the vendored three.js must be complete, pinned and free of
// bare 'three' specifiers (the page CSP rejects an inline import map, so the
// addons import the core by relative path; a re-vendor that forgets that
// rewrite would break the 3D view at runtime only).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DIR = path.join(__dirname, '..', 'renderer', 'vendor', 'three');
const PIN = '0.186.0';
const FILES = [
    'three.module.js', 'three.core.js', 'LICENSE',
    'addons/OrbitControls.js', 'addons/CSS2DRenderer.js',
];

test('vendored three files all exist', () => {
    for (const f of FILES) {
        assert.ok(fs.existsSync(path.join(DIR, f)), `missing ${f}`);
    }
});

test('VERSION pins the version and matches every file hash', () => {
    const v = JSON.parse(fs.readFileSync(path.join(DIR, 'VERSION'), 'utf8'));
    assert.strictEqual(v.version, PIN);
    for (const f of FILES) {
        const h = crypto.createHash('sha256')
            .update(fs.readFileSync(path.join(DIR, f))).digest('hex');
        assert.strictEqual(v.files[f], h, `hash mismatch for ${f}`);
    }
});

test('no vendored file imports the bare specifier three', () => {
    for (const f of FILES) {
        const src = fs.readFileSync(path.join(DIR, f), 'utf8');
        assert.ok(!/from\s+'three'/.test(src), `${f} still imports 'three'`);
        assert.ok(!/from\s+"three"/.test(src), `${f} still imports "three"`);
    }
});

test('the addons import the core by relative path', () => {
    for (const f of ['addons/OrbitControls.js', 'addons/CSS2DRenderer.js']) {
        const src = fs.readFileSync(path.join(DIR, f), 'utf8');
        assert.ok(/from\s+'\.\.\/three\.module\.js'/.test(src),
            `${f} does not import ../three.module.js`);
    }
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd Tools/show_gcs && node --test test/vendor_three.test.js`
Expected: FAIL —— `missing three.module.js`

- [ ] **Step 3: 写 vendor 脚本**

创建 `Tools/show_gcs/tools/vendor_three.js`：

```js
#!/usr/bin/env node
// vendor_three - the ONE reproducible source of renderer/vendor/three.
// Pins the version, unpacks the npm tarball, keeps only the files the 3D
// view imports, rewrites the addons' bare 'three' specifier to the relative
// core path (an inline import map would be blocked by the page CSP) and
// records a sha256 per file.  npm cache must live inside the repo: ~/.npm is
// read-only under the sandbox (rofs).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const PIN = '0.186.0';
const ROOT = path.join(__dirname, '..');
const TMP = path.join(ROOT, '.vendor_tmp');
const OUT = path.join(ROOT, 'renderer', 'vendor', 'three');
const KEEP = ['three.module.js', 'three.core.js', 'LICENSE'];
// the package keeps LICENSE at its root; only the builds live in build/.
const KEEP_SRC = {
    'three.module.js': 'build/three.module.js',
    'three.core.js': 'build/three.core.js',
    'LICENSE': 'LICENSE',
};
const ADDONS = [
    ['controls/OrbitControls.js', 'addons/OrbitControls.js'],
    ['renderers/CSS2DRenderer.js', 'addons/CSS2DRenderer.js'],
];

function main() {
    fs.rmSync(TMP, { recursive: true, force: true });
    fs.mkdirSync(path.join(TMP, 'cache'), { recursive: true });
    execFileSync('npm', ['pack', `three@${PIN}`,
        '--cache', path.join(TMP, 'cache')], { cwd: TMP, stdio: 'inherit' });
    const tgz = fs.readdirSync(TMP).find((f) => f.endsWith('.tgz'));
    if (!tgz) throw new Error('npm pack produced no tarball');
    execFileSync('tar', ['xzf', tgz], { cwd: TMP });
    const pkg = path.join(TMP, 'package');

    fs.mkdirSync(path.join(OUT, 'addons'), { recursive: true });
    for (const f of KEEP) {
        fs.copyFileSync(path.join(pkg, KEEP_SRC[f]), path.join(OUT, f));
    }
    // three.module.js imports ./three.core.js and three.core.js imports
    // nothing: verify that assumption instead of trusting it.
    const mod = fs.readFileSync(path.join(OUT, 'three.module.js'), 'utf8');
    if (!/from\s+'\.\/three\.core\.js'/.test(mod)) {
        throw new Error('three.module.js no longer imports ./three.core.js');
    }
    const core = fs.readFileSync(path.join(OUT, 'three.core.js'), 'utf8');
    if (/^\s*import\s/m.test(core)) {
        throw new Error('three.core.js gained imports; vendor them too');
    }
    for (const [src, dst] of ADDONS) {
        let text = fs.readFileSync(path.join(pkg, 'examples', 'jsm', src), 'utf8');
        const hits = text.match(/from\s+'three'/g) || [];
        if (hits.length === 0) {
            throw new Error(`${src}: no bare 'three' specifier to rewrite`);
        }
        text = text.replace(/from\s+'three'/g, "from '../three.module.js'");
        fs.writeFileSync(path.join(OUT, dst), text);
    }

    const files = {};
    const all = KEEP.concat(ADDONS.map(([, d]) => d));
    for (const f of all) {
        // hash with LF endings, exactly as they sit in the repo
        const buf = fs.readFileSync(path.join(OUT, f));
        files[f] = crypto.createHash('sha256').update(buf).digest('hex');
    }
    fs.writeFileSync(path.join(OUT, 'VERSION'),
        JSON.stringify({ version: PIN, files }, null, 2) + '\n');
    fs.rmSync(TMP, { recursive: true, force: true });
    console.log(`vendored three@${PIN} -> renderer/vendor/three (${all.length} files)`);
}

main();
```

- [ ] **Step 4: 跑脚本并确认测试通过**

Run: `cd Tools/show_gcs && node tools/vendor_three.js && node --test test/vendor_three.test.js`
Expected: `vendored three@0.186.0 -> renderer/vendor/three (5 files)`，随后 4 个用例全 PASS。
（若 npm 报 `rofs`，说明 cache 没落在工作区内——脚本已写死 `.vendor_tmp/cache`。）

- [ ] **Step 5: 提交**

```bash
cd /home/goalizc/ardupilot
git add Tools/show_gcs/tools/vendor_three.js Tools/show_gcs/test/vendor_three.test.js \
  Tools/show_gcs/renderer/vendor/three
git commit -m "Tools: show_gcs vendor three.js for the 3D view"
```

---

## Task 2: `three_math.js` 纯数学层

**Files:**
- Create: `Tools/show_gcs/renderer/views/three_math.js`
- Test: `Tools/show_gcs/test/renderer_three.test.js`

**Interfaces:**
- Produces（后续所有任务按这些签名调用）:
  - `designToScene(designed, originAmslM) -> {x, y, z}`：`designed` 为 design 帧 `{x,y,z?}`（x=东,y=北,z=上，米）；`z` 缺省按 0；`originAmslM` 为 `null|undefined|0` 时 z 退化为纯相对高度
  - `originAmslKnown(amslM) -> boolean`（`0`/`null`/`undefined`/非有限数 → false）
  - `verticalDeviationM(designed, amslM, altM) -> number|null`（基准未知或缺 `altM` → null）
  - `horizontalDeviationM(a, b) -> number`（东/北平面距离）
  - `cameraPresets(radiusM) -> {top, side, north, iso45}`，每项 `{azDeg, elDeg, distM}`
  - `sphericalToPosition(center, azDeg, elDeg, distM) -> {x, y, z}`
  - `fitBounds(points) -> {center:{x,y,z}, radiusM}|null`
  - `gridStepM(metresPerPixel) -> number`（与 `plane2d.gridStep` 同一阶梯）
  - `ndcToScreen(ndc, cssW, cssH) -> {x, y}`
  - `pickRadiusWorld(pxRadius, viewportHpx, fovDeg, distM) -> number`
  - `altScaleText(stepM) -> string`

- [ ] **Step 1: 写失败测试**

创建 `Tools/show_gcs/test/renderer_three.test.js`：

```js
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
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd Tools/show_gcs && node --test test/renderer_three.test.js`
Expected: FAIL —— `Cannot find module '../renderer/views/three_math.js'`

- [ ] **Step 3: 实现 `three_math.js`**

创建 `Tools/show_gcs/renderer/views/three_math.js`：

```js
// views/three_math - pure math behind the 三维 view.  Deliberately imports
// neither three.js nor any DOM-touching module so `node --test` can exercise
// the datum, deviation and camera maths directly (three_3d.js is the thin
// layer that feeds these numbers into three objects).
//
// Frame: design C_g everywhere - x = east, y = north, z = up, metres.  The
// scene keeps this frame and switches three's up vector to +z instead of
// swapping axes (one frame in the whole project, see fleet/geo.js).

// designToScene - place a design-frame point in the scene.  When the show
// datum (SHOW_ORIGIN_AMSL) is unknown the point keeps its OWN relative
// height: drawing it at sea level would be a fabricated altitude.
export function designToScene(designed, originAmslM) {
    const p = designed || {};
    const x = Number(p.x) || 0;
    const y = Number(p.y) || 0;
    const z = Number(p.z) || 0;
    return { x, y, z: originAmslKnown(originAmslM) ? originAmslM + z : z };
}

// originAmslKnown - the firmware ships 0 for "unset" (ORIGIN_AMSL default 0),
// so 0 must not be mistaken for a sea-level site.
export function originAmslKnown(amslM) {
    return typeof amslM === 'number' && Number.isFinite(amslM) && amslM !== 0;
}

// verticalDeviationM - commanded altitude minus measured (spec 3.7).  POSITIVE
// therefore means the commanded point is ABOVE the aircraft, i.e. the aircraft
// is low.  null (not 0) when either side is unknown, so callers cannot colour a
// missing datum as "ok".
export function verticalDeviationM(designed, amslM, altM) {
    if (!originAmslKnown(amslM)) return null;
    if (typeof altM !== 'number' || !Number.isFinite(altM)) return null;
    const z = Number((designed || {}).z) || 0;
    return (amslM + z) - altM;
}

export function horizontalDeviationM(a, b) {
    const p = a || {};
    const q = b || {};
    return Math.hypot((p.x || 0) - (q.x || 0), (p.y || 0) - (q.y || 0));
}

// cameraPresets - azimuth/elevation/distance for the viewbar buttons.  The
// top preset stops just short of 90 deg so the up vector stays well defined.
export function cameraPresets(radiusM) {
    const r = Number(radiusM) > 0 ? Number(radiusM) : 50;
    return {
        top:   { azDeg: 0,   elDeg: 89.9, distM: r * 2.6 },
        side:  { azDeg: 0,   elDeg: 8,    distM: r * 3.2 },
        north: { azDeg: 0,   elDeg: 45,   distM: r * 3.0 },
        iso45: { azDeg: -45, elDeg: 45,   distM: r * 3.0 },
    };
}

// sphericalToPosition - target-relative camera position.  Azimuth 0 looks from
// the south (so the default view has north up-screen), positive azimuth turns
// towards east, elevation is degrees above the horizon.
export function sphericalToPosition(center, azDeg, elDeg, distM) {
    const az = azDeg * Math.PI / 180;
    const el = elDeg * Math.PI / 180;
    const horiz = distM * Math.cos(el);
    return {
        x: center.x + horiz * Math.sin(az),
        y: center.y - horiz * Math.cos(az),
        z: center.z + distM * Math.sin(el),
    };
}

// fitBounds - centre + radius that contains every point, padded so markers are
// not clipped at the screen edge.
export function fitBounds(points) {
    const pts = (points || []).filter((p) => p
        && Number.isFinite(p.x) && Number.isFinite(p.y));
    if (!pts.length) return null;
    let minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity;
    let minz = Infinity, maxz = -Infinity;
    for (const p of pts) {
        minx = Math.min(minx, p.x); maxx = Math.max(maxx, p.x);
        miny = Math.min(miny, p.y); maxy = Math.max(maxy, p.y);
        const z = Number.isFinite(p.z) ? p.z : 0;
        minz = Math.min(minz, z); maxz = Math.max(maxz, z);
    }
    const center = {
        x: (minx + maxx) / 2, y: (miny + maxy) / 2, z: (minz + maxz) / 2,
    };
    let radius = 1;
    for (const p of pts) {
        const z = Number.isFinite(p.z) ? p.z : 0;
        radius = Math.max(radius, Math.hypot(p.x - center.x, p.y - center.y,
            z - center.z));
    }
    return { center, radiusM: radius * 1.25 };
}

// gridStepM - the 2D ladder (plane2d.gridStep), expressed in metres per
// screen pixel.  test/renderer_three.test.js locks the two together.
const LADDER = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];
export function gridStepM(metresPerPixel) {
    const mpp = Number(metresPerPixel) > 0 ? Number(metresPerPixel) : 1;
    const target = 64 * mpp;
    for (const m of LADDER) if (m >= target) return m;
    return 5000;
}

export function ndcToScreen(ndc, cssW, cssH) {
    return { x: (ndc.x + 1) / 2 * cssW, y: (1 - ndc.y) / 2 * cssH };
}

// pickRadiusWorld - the world-space radius that a pxRadius hit circle covers
// at the given camera distance (perspective, vertical fov).
export function pickRadiusWorld(pxRadius, viewportHpx, fovDeg, distM) {
    const h = viewportHpx > 0 ? viewportHpx : 800;
    const worldPerPx = (2 * Math.tan(fovDeg * Math.PI / 360) * distM) / h;
    return Math.max(worldPerPx * pxRadius, 0.05);
}

export function altScaleText(stepM) {
    return stepM >= 1000 ? `${(stepM / 1000).toFixed(1)} km`
        : `${Math.round(stepM)} m`;
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd Tools/show_gcs && node --test test/renderer_three.test.js`
Expected: `pass 11` / `fail 0`

- [ ] **Step 5: 提交**

```bash
git add Tools/show_gcs/renderer/views/three_math.js Tools/show_gcs/test/renderer_three.test.js
git commit -m "Tools: show_gcs add the 3D view maths layer"
```

---

## Task 3: 视图注册表能力声明收口

> **执行顺序：本任务在 Task 4 之后做。** 本任务在 `app.js` 顶部 `import './views/three3d.js'`，
> 而该模块由 Task 4 创建——模块不存在时整个渲染层起不来，本任务的回归门会全红。

**Files:**
- Modify: `Tools/show_gcs/renderer/app.js`（注册表、8 处硬分支、`fitCanvas`、启动恢复）

**Interfaces:**
- Consumes: `views/three3d.js` 的 `mount/unmount/resize/onEnter/onLeave/draw/hit/status`（Task 4 已实现并提交）
- Produces: `viewModes` 第三项 `three3d`；`caps = { marquee, pan, wheel, contextmenu, originDrag, viewbar, placement, ownsPointer }`

- [ ] **Step 1: 注册表与 import**

`app.js:9-10`（`import * as pointsView` 之前）加一行 import：

```js
import * as three3d from './views/three3d.js';
```

> **修正（最终修复波，2026-09-12）**：这一行**不能是静态 import**。静态 import 在解析期
> 就执行 `three.module.js` 与 addons；vendor 缺失/损坏时整个模块图 reject，`mount()` 的
> `catch` 永远跑不到，spec §3 的 `no-vendor` 降级行与 `statusText()` 都不可达 —— 页面
> 直接白屏。改为在 try 里动态 import，失败时注册一个降级视图（导出接口与注册表消费的
> 一致：`status/statusText/mount/unmount/resize/onEnter/onLeave/draw/hit`，并写
> `canvas.dataset.threeStatus = 'no-vendor'` 与 `#three-note` 的方向性文案）：
>
> ```js
> let three3d;
> try {
>     three3d = await import('./views/three3d.js');
> } catch (e) {
>     console.error('three3d: vendor import failed', e);
>     three3d = degradedThree3d();      // app.js 内定义，见最终代码
> }
> ```
>
> 代价是 `ui_drive` 里那句静态 shell 断言之后必须等 `app.js` 真正启动完成再点切换器
> （`waitFor('#filterbar [data-view="plane2d"]')`）——静态 id 立即可见，多出来的 await
> 会让「点 null」抛 `Script failed to execute` 而中断整轮。

`app.js:22` 之后加：

```js
const threeCanvas = document.getElementById('three');
const activeCaps = () => (viewModes[state.view] || {}).caps || {};
```

`app.js:26-39` 的注册表整体替换为：

```js
// viewMode registry.  A view is {label, caps, draw, hit} plus optional
// mount/unmount/onEnter/onLeave/resize.  `caps` is the ONE place that says
// which interaction channels a view wants: app.js's canvas handlers consult
// it instead of naming views, so registering a view does not mean editing
// eight if-statements.
//   marquee     - drag box selection on the shared #points canvas
//   pan         - middle-button pan delegated to the view
//   wheel       - mouse wheel delegated to the view
//   contextmenu - view wants the contextmenu event
//   originDrag  - left-drag on the origin cross moves the show origin
//   viewbar     - the 2D viewbar is shown for this view
//   placement   - the view draws the 舞步对位 layer, so the shared placement
//                 toggle/refresh keeps it computed while this view is active
//   ownsPointer - the view installs its own pointer handling on its own
//                 canvas; app.js must ignore events while it is active
const viewModes = {
    points: {
        label: '点阵',
        canvas,
        caps: { marquee: true, pan: false, wheel: false, contextmenu: false,
                originDrag: false, viewbar: false, placement: false,
                ownsPointer: false },
        draw: (live) => pointsView.draw(ctx, live),
        hit: (x, y) => pointsView.hit(x, y),
    },
    plane2d: {
        label: '二维',
        canvas,
        caps: { marquee: true, pan: true, wheel: true, contextmenu: true,
                originDrag: true, viewbar: true, placement: true,
                ownsPointer: false },
        draw: (live) => plane2d.draw(ctx, live),
        hit: (x, y) => plane2d.hit(x, y),
    },
    three3d: {
        label: '三维',
        canvas: threeCanvas,
        caps: { marquee: false, pan: false, wheel: false, contextmenu: false,
                originDrag: false, viewbar: false, placement: true,
                ownsPointer: true },
        mount: () => three3d.mount(),
        unmount: () => three3d.unmount(),
        resize: () => three3d.resize(),
        onEnter: () => three3d.onEnter(),
        onLeave: () => three3d.onLeave(),
        draw: (live) => three3d.draw(live),
        hit: (x, y) => three3d.hit(x, y),
    },
};
```

- [ ] **Step 2: 收口 `renderFrame` 与 `fitCanvas`**

`app.js:130-139` 的 `renderFrame` 替换为：

```js
function renderFrame() {
    const vm = viewModes[state.view];
    const live = (gesture && gesture.active && gesture.live) ? gesture.live
        : null;
    const n = vm && vm.draw ? vm.draw(live) : 0;
    emptyState.classList.toggle('hidden', n > 0);
    if (gesture && gesture.active) drawMarquee(gesture);
}
```

`app.js:42-54` 的 `fitCanvas` + resize 监听替换为：

```js
function fitCanvas() {
    // Sizes the drawing buffer from each CANVAS's own laid-out box.  Using the
    // parent's rect made the canvas claim the whole stage (the filterbar's
    // height too), so the bottom of the drawing - the placement legend - was
    // clipped away by #stage's overflow:hidden.  The 3D view sizes its own
    // canvas the same way, through the registry's optional resize().
    const vm = viewModes[state.view];
    if (vm && vm.resize) vm.resize();
    // Size the point-field buffer ONLY when the active view draws on it.  While
    // the 3D view is active #points is display:none, so measuring it would set a
    // 300x200 backing store whose drawing space no longer matches the full-size
    // hit-testing space - returning to the 2D/point view then clipped the
    // drawing and selected the wrong vehicles until the next resize.
    if (vm && vm.canvas !== canvas) return;
    const w = canvas.clientWidth || 300;
    const h = canvas.clientHeight || 200;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(10, Math.round(w * dpr));
    canvas.height = Math.max(10, Math.round(h * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
window.addEventListener('resize', fitCanvas);
```

- [ ] **Step 3: 收口 6 个指针/滚轮/菜单分支**

以下每处都是精确替换（左=原文，右=新文）。

`app.js:175-197`（mousedown）替换为：

```js
canvas.addEventListener('mousedown', (e) => {
    const caps = activeCaps();
    if (caps.ownsPointer) return;            // the 3D view handles its own
    if (caps.pan) {
        // 二维: middle-button drags to pan; left-button runs the same
        // marquee/select as the point-field view.
        if (e.button === 1) { plane2d.onDown(e); return; }
        if (e.button !== 0) return;
        const p = canvasPos(e);
        if (caps.originDrag
            && plane2d.originHitTest(p.x, p.y, canvas.clientWidth,
                                     canvas.clientHeight)) {
            originDrag = { start: plane2d.screenToWorld(p.x, p.y) };
            plane2d.beginOriginDrag();
            suppressClick = true;
            return;
        }
        gesture = { x0: p.x, y0: p.y, active: false, live: null };
        suppressClick = false;
        return;
    }
    // The marquee channel is DECLARED, not implied: without this gate a view
    // with {marquee:false, pan:false, ownsPointer:false} would still get box
    // selection, which is exactly the "caps is the one place" contract broken.
    if (!caps.marquee) return;
    if (e.button !== 0) return;
    const p = canvasPos(e);
    gesture = { x0: p.x, y0: p.y, active: false, live: null };
    suppressClick = false;
});
```

`app.js:199-237`（mousemove）替换为：

```js
window.addEventListener('mousemove', (e) => {
    const caps = activeCaps();
    if (caps.ownsPointer) return;
    if (originDrag) {
        const p = canvasPos(e);
        const w = plane2d.screenToWorld(p.x, p.y);
        plane2d.moveOriginDrag(w.x - originDrag.start.x,
                               w.y - originDrag.start.y);
        return;
    }
    const preview = caps.pan ? planePreview : computePreview;
    if (caps.pan && e.buttons === 4) { plane2d.onMove(e); return; }
    if (!gesture) return;
    const p = canvasPos(e);
    if (!gesture.active
        && (Math.abs(p.x - gesture.x0) > 4 || Math.abs(p.y - gesture.y0) > 4)) {
        gesture.active = true;      // a drag, not a click
        suppressClick = true;
    }
    if (gesture.active) {
        gesture.x1 = p.x; gesture.y1 = p.y;
        gesture.live = preview(gesture, p.x, p.y,
            e.ctrlKey || e.metaKey, e.shiftKey);
        queueFrame();
    }
});
```

`app.js:239-256`（mouseup）替换为：

```js
window.addEventListener('mouseup', (e) => {
    const caps = activeCaps();
    if (caps.ownsPointer) return;
    if (originDrag) { void finishOriginDrag(); return; }
    if (caps.pan && e.button === 1) { plane2d.onUp(); return; }
    const g = gesture;
    if (!g) return;
    gesture = null;
    if (!g.active) return;          // a plain click; click handler runs
    suppressClick = true;           // drag release must not re-click
    const p = canvasPos(e);
    const preview = caps.pan ? planePreview : computePreview;
    actions.setMultiSelect(preview(g, p.x, p.y, e.ctrlKey || e.metaKey,
        e.shiftKey));
    renderFrame();
});
```

`app.js:258-273`（click）替换为：

```js
canvas.addEventListener('click', (e) => {
    const caps = activeCaps();
    if (caps.ownsPointer) return;
    if (caps.pan && plane2d.consumedClick()) {
        plane2d.clearClick();
        return;
    }
    if (suppressClick) { suppressClick = false; return; }
    const p = canvasPos(e);
    const sysid = viewModes[state.view].hit(p.x, p.y);
    if (sysid === null) { actions.clearSelection(); return; }
    if (e.ctrlKey || e.metaKey) {
        actions.toggleMulti(sysid);
    } else {
        actions.select(sysid);
        vehicle.open(sysid);
    }
});
```

`app.js:276-283`（mouseleave + wheel）替换为：

```js
canvas.addEventListener('mouseleave', () => {
    if (activeCaps().pan) plane2d.onLeave();
});
canvas.addEventListener('wheel', (e) => {
    if (!activeCaps().wheel) return;
    e.preventDefault();
    plane2d.onWheel(e);
}, { passive: false });
```

`app.js:286-287`（contextmenu 头两行）替换为：

```js
canvas.addEventListener('contextmenu', (e) => {
    if (!activeCaps().contextmenu) return;   // the origin menu is 二维 only
```

- [ ] **Step 4: 视图切换时 mount/unmount + viewbar 显隐 + 降级回退**

`app.js:624-628`（`buildViewBar` 里的 `sync`）替换为：

```js
    // the plane controls only apply to the 二维 view: hidden elsewhere.
    const sync = () => {
        bar.style.display = activeCaps().viewbar ? 'flex' : 'none';
    };
```

`app.js:703-715`（视图变化订阅 + 启动 fit）替换为：

```js
// view switching: mount/unmount the 3D view and run each view's onEnter.
//
// ORDER MATTERS: syncViewChrome() must un-hide the target canvas BEFORE
// onEnter() runs.  three3d.resize() skips a hidden canvas on purpose (three's
// setSize writes inline width/height that would then override the stylesheet
// and lock a 0x0 box), so entering while still hidden would leave the 3D canvas
// at zero size until the next window resize.
let lastView = state.view;
subscribe(() => {
    if (state.view !== lastView) {
        const prev = viewModes[lastView];
        if (prev && prev.onLeave) prev.onLeave();
        // 注册表声明了 unmount；不接线时 `mounted` 永远回不到 false，renderSoon()
        // 已经排进 rAF 的那一帧仍会画进（此时已隐藏的）三维画布。
        if (prev && prev.unmount) prev.unmount();
        const next = viewModes[state.view];
        if (next && next.mount) next.mount();
        lastView = state.view;
        syncViewChrome();                       // un-hide first
        if (next && next.onEnter) next.onEnter();   // then measure + fit
        fitCanvas();                            // and size the now-visible canvas
        return;
    }
    syncViewChrome();
});
filterbar.addViewSwitcher(Object.entries(viewModes)
    .map(([name, v]) => ({ name, label: v.label })));
// the 二维 view is the default; fit the fleet once on startup.
plane2d.onEnter();
viewBar = buildViewBar();
// A restored 三维 view was seeded into lastView above, so the change handler
// will NOT fire for it: mount, un-hide and enter it explicitly, in that order
// (same hidden-canvas rule as above).
const bootView = viewModes[state.view];
if (bootView && bootView.mount) bootView.mount();
syncViewChrome();
if (bootView && bootView.onEnter) bootView.onEnter();
fitCanvas();
```

同一步里把 `viewBar` 从 `const` 改成模块级 `let`（`syncViewChrome()` 会在启动时先于赋值被调用，
`const` 在 TDZ 里会抛 `ReferenceError`）：把 `app.js:716` 的 `const viewBar = buildViewBar();`
改成模块级声明，并在 `subscribe(renderFrame);` 附近加 `let viewBar = null;`。

并把订阅块里的"每次同步画布显隐"抽成一个函数（启动时也要用同一条逻辑）：

```js
// syncViewChrome - exactly one canvas visible at a time, plus the 2D viewbar
// only where it applies.  Called from the view-change handler and once at boot.
//
// Keyed off the active view's canvas ELEMENT, never off the registry entry
// name: `points` and `plane2d` share #points, so a name-based toggle let the
// later entry re-hide the canvas the active view was drawing into
// (`utilities.css` `.hidden` is `display:none !important`, so the point field
// went blank and the marquee box degenerated to nothing).
function syncViewChrome() {
    const activeCanvas = (viewModes[state.view] || {}).canvas;
    for (const vm of Object.values(viewModes)) {
        if (!vm.canvas) continue;
        vm.canvas.classList.toggle('hidden', vm.canvas !== activeCanvas);
    }
    if (viewBar) viewBar.sync();
}
```

`app.js:689-694`（启动恢复）替换为：

```js
await config.loadConfig();
{
    const c = config.getConfig();
    theme.applyTheme(theme.resolveThemeName(c));
    // A persisted 三维 selection must not strand the operator on a view this
    // machine cannot render (no GPU: WebGL needs --enable-unsafe-swiftshader).
    // mount() is what actually probes for WebGL2 - the initial status is
    // deliberately optimistic - so probe before trusting the saved view.
    if (c.view === 'three3d' && three3d.mount() !== 'ok') {
        actions.setView('plane2d');
    } else if (c.view && viewModes[c.view]) {
        actions.setView(c.view);
    }
}
```

- [ ] **Step 5: 跑既有回归，确认二维/点阵没被改坏**

Run:
```bash
cd Tools/show_gcs && node --test test/ 2>&1 | tail -5
WAYLAND_DISPLAY=wayland-0 /usr/bin/electron tools/ui_drive.js --no-sandbox \
  --disable-gpu --disable-dev-shm-usage --ozone-platform=wayland 2>&1 | tail -3
```
Expected: `pass 206`（基线 191 + Task 2 的 11 条；本任务无新增单测）；`ui_drive: 56/56 passed`。
**这一步必须绿**——本任务用 caps 重写了 8 处交互分支，回归是唯一证据。

- [ ] **Step 6: 提交**

```bash
git add Tools/show_gcs/renderer/app.js
git commit -m "Tools: show_gcs declare view capabilities instead of naming views"
```

---

## Task 4: 三维视图模块 `three3d.js`

**Files:**
- Create: `Tools/show_gcs/renderer/views/three3d.js`
- Modify: `Tools/show_gcs/renderer/styles/tokens.css`（三维配色 token，三主题）
- Modify: `Tools/show_gcs/renderer/index.html`（`#three-note` —— 无 WebGL 时的提示宿主）
- Modify: `Tools/show_gcs/renderer/styles/components.css`（`#three-note` 样式）

**Interfaces:**
- Consumes: `three_math.js`（全部 11 个函数）、`plane2d.js` 的 `alertColor`、`core/state.js` 的 `state`/`actions`、`core/theme.js` 的 `getVar`、`panels/vehicle.js` 的 `open`、vendor 的 `three.module.js` + `addons/OrbitControls.js` + `addons/CSS2DRenderer.js`
- Consumes（由 Task 8 交付）: `state.showDatum = {amsl, consistent} | null`。本任务按"读不到就是 null"处理，所以 Task 8 之前三维仍可用，只是 `datum === 'unknown'`、不比较高度。
- Produces: `mount()`, `unmount()`, `resize()`, `onEnter()`, `onLeave()`, `fitView()`, `setPreset(name, radiusM)`, `draw(live) -> number`, `hit(x,y) -> sysid|null`, `status() -> 'ok'|'no-webgl'|'no-vendor'`, `statusText() -> string`, `screenPointForSysid(sysid) -> {x,y}|null`, `debugState() -> {azDeg,elDeg,distM,target,counts,truncated,noAlt,theme,datum}`, `_debug() -> {…, mounted}`

**两条实现取舍（与 spec §3.3 的差异，理由写在这里）**

1. **机队主体用 `THREE.Points`，不是 `InstancedMesh`**：spec 写的"instanced 几何"目标是"一个 draw call 承载千架"。用 InstancedMesh 画平面标记时，相机绕到侧视会变成一条薄片（标记躺在地面平面上，不朝向相机）；`Points` 永远朝向相机、像素尺寸恒定、单 draw call，才是千架机队的正确画法。**形状双编码没有丢**：告警/选中/悬停的子集另外用 InstancedMesh 按形状（圆/◇/□）绘制 —— 也就是 DESIGN.md"色+形双编码"落在真正需要区分的那部分上，与 Task 4 的标签策略（只给子集）同一取舍。
2. **`Points` 的未用槽位停在 1e6 米处**：three 的 `Points` 射线检测遍历整个 `position` 属性（不看 drawRange），所以空槽位不能留在原点，否则原点附近会误选。停在 1e6 m 既避免了误选，也不用每帧重建属性。

- [ ] **Step 1: 加三维 token（三主题）、画布容器与提示宿主**

`renderer/index.html` 第 59-60 行的 `<canvas id="points"></canvas>` 与 `#emptystate` 替换为：

```html
        <div id="canvases">
          <canvas id="points"></canvas>
          <canvas id="three" class="hidden"></canvas>
          <div id="three-labels" class="hidden"></div>
        </div>
        <div id="three-note" class="hidden" data-datum="unknown"></div>
        <div id="three-scale" class="hidden"></div>
        <div id="emptystate" class="hidden">没有匹配的无人机——换个条件试试</div>
```

**为什么要包一层 `#canvases`、而不是直接给 `#points` 加绝对定位**：`#points` 现在是
`#stage.card` 里的 flex 子项（`layout.css:65`：`display:block; width:100%; height:100%;
flex:1; min-height:0`），那条规则正是 V1 修复（画布高度溢出被 `overflow:hidden` 裁掉）的产物。
把它改成 `position:absolute` 会让它脱离 flex 布局、以最近定位祖先为基准，点阵视图的尺寸与
点击映射（`ui_drive` 的 `clickGrid` 依赖 `getBoundingClientRect`）都会变。所以保持 `#points`
是普通流元素，把 flex 语义上移到 `#canvases`，只让三维做覆盖层。

`renderer/styles/components.css` 追加：

```css
/* 三维视图：叠在点阵画布之上，按 state.view 切显隐。  #canvases 接管原本
   #points 的 flex:1/min-height:0 语义（见 layout.css 的 V1 说明），#points
   仍是普通流元素，其尺寸与点击映射不受影响。 */
#canvases { position: relative; display: block; flex: 1; min-height: 0; }
#points { display: block; width: 100%; height: 100%; }
#three { position: absolute; inset: 0; width: 100%; height: 100%; }
#three.hidden { display: none; }
#three-labels { position: absolute; inset: 0; overflow: hidden;
  pointer-events: none; }
#three-labels.hidden { display: none; }
#three-labels .lbl3d { position: absolute; font: 11px var(--font-mono);
  color: var(--text); background: rgba(8, 11, 15, 0.7); padding: 1px 4px;
  border-radius: 3px; white-space: nowrap; }
/* 三维提示/读数：状态提示与偏差读数共用一条 HUD。 */
#three-note { position: absolute; left: 50%; bottom: 16px;
  transform: translateX(-50%); max-width: 70%;
  padding: 6px 10px; border-radius: var(--r-sm, 6px);
  background: rgba(8, 11, 15, 0.85); border: 1px solid var(--line);
  color: var(--text-dim); font-size: var(--fs-sm, 12px); }
#three-note.hidden { display: none; }
/* 三维比例尺：与二维一样只放画布左下角一处（spec §3.6）。 */
#three-scale { position: absolute; left: 10px; bottom: 10px;
  font: 11px var(--font-mono); color: var(--text-dim);
  background: rgba(8, 11, 15, 0.7); padding: 2px 6px;
  border-radius: 4px; pointer-events: none; }
#three-scale.hidden { display: none; }
```

在 `renderer/styles/tokens.css` 的结构 token 区加：

```css
  /* 三维场景：深色默认值；浅色主题在下面各自覆盖（spec 3.9 要求三令牌同步） */
  --grid3d: #1B2430;
  --grid3d-major: #26313F;
  --fade3d: #0A0E13;
```

在三个 accent 主题块（`[data-theme="night-cyan"]` / `amber` / `magenta`）各加一行：

```css
  --design3d: var(--accent);       /* 设计点菱形：图例承诺的 accent 色 */
```

> **修正（最终修复波，2026-09-12）**：spec §3.9 的「三主题同步」不只指三个**深色**
> 主题。`light-day` / `light-paper` / `light-frost` 是后来加的主题，没有覆盖
> `--grid3d` / `--grid3d-major` / `--fade3d`，于是浅色界面下三维仍是一片深蓝
> （实测 `data-theme='light-day'` 时 `--fade3d` 仍是 `#0A0E13`；`--design3d` 因为
> 派生自 `--accent` 反而是对的）。三个浅色主题各自补上三令牌，取值来自该主题自己的
> 页面底色与内嵌色阶。渲染层也必须**真的重读**：`GridHelper` 把两个颜色烘焙进顶点色、
> 设计点材质也烘焙颜色，所以新增 `core/theme.js` 的 `onThemeChange()` 通知 +
> `draw()` 里的令牌比对，令牌变化时 `updateGrid(true)` 重建网格、重设设计点颜色并重读
> clear 色 —— 三维激活期间切主题不需要刷新页面。

- [ ] **Step 2: 视图模块骨架（GL 生命周期 + 状态）**

创建 `Tools/show_gcs/renderer/views/three3d.js`：

```js
// views/three3d - the 三维 viewMode: the show frame drawn with three.js so the
// height layers of a choreography are visible (the 2D view collapses design
// points that share x/y onto each other).  Read-only: origin drag, auto-align
// and the dance-theta dial stay in the 二维 view.
//
// The scene keeps the project's C_g frame (x=east, y=north, z=up) and moves
// three's up vector to +z instead of swapping axes - one frame in the whole
// project (fleet/geo.js), and all the maths stays in the unit-tested
// three_math.js.
//
// Rendering is on demand (renderSoon): no permanent rAF loop, so an idle
// ground station does not burn CPU and the UI regression gate stays
// deterministic.
import * as THREE from '../vendor/three/three.module.js';
import { OrbitControls } from '../vendor/three/addons/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject }
    from '../vendor/three/addons/CSS2DRenderer.js';
import { state, actions } from '../core/state.js';
import { getVar } from '../core/theme.js';
import { alertColor } from './points.js';
import * as vehicle from '../panels/vehicle.js';
import { gridStepM, designToScene, originAmslKnown, horizontalDeviationM,
    cameraPresets, sphericalToPosition, fitBounds, ndcToScreen,
    pickRadiusWorld } from './three_math.js';

const canvas = document.getElementById('three');
const labelHost = document.getElementById('three-labels');
const FOV = 50;
const PICK_PX = 9;              // hit radius in css px
const MAX_FLEET = 2048;         // Points slots (parked far away when unused)
const MAX_DESIGN = 2048;
const MAX_ALERT = 512;          // shaped markers for the interesting subset
const PARKED_M = 1e6;           // where unused Points slots sit
const GRID_CELLS = 40;

let renderer = null;
let labelRenderer = null;
let scene = null;
let camera = null;
let controls = null;
let mounted = false;
let glStatus = 'ok';            // 'ok' | 'no-webgl' | 'no-vendor'
let rafPending = false;
let hoverSysid = null;
let fleetPoints = null;
let designMesh = null;
let lineMesh = null;
let alertMeshes = [];           // one InstancedMesh per shape
let pickOrder = [];             // Points vertex slot -> sysid
let labelObjs = new Map();      // sysid -> CSS2DObject
let bar = null;
let suppressClick = false;
let downAt = null;
let lastCounts = { fleet: 0, design: 0, lines: 0 };
let lastTruncated = false;      // draw() saw more vehicles than MAX_FLEET
let lastNoAlt = 0;              // positioned vehicles with no reported altitude
let themeState = { clear: null, grid: null, gridMajor: null, design: null };
let _target = { x: 0, y: 0, z: 0 };
let _radius = 50;

// status - exposed on canvas.dataset.threeStatus too, so tools/ui_drive.js can
// assert the degradation path without reaching into module internals.
export function status() { return glStatus; }

// statusText - the direction an operator needs when 3D cannot run here.
export function statusText() {
    if (glStatus === 'no-webgl') {
        return '当前环境不支持 WebGL，三维视图不可用；请用带硬件加速的浏览器，'
            + '或给 Electron 加 --enable-unsafe-swiftshader';
    }
    if (glStatus === 'no-vendor') return 'three.js 资源加载失败，三维视图不可用';
    return '';
}

export function mount() {
    if (renderer) { mounted = true; ensureBar(); return glStatus; }
    let gl = null;
    try { gl = canvas.getContext('webgl2'); } catch (e) { gl = null; }
    if (!gl) {
        glStatus = 'no-webgl';
        canvas.dataset.threeStatus = glStatus;
        return glStatus;
    }
    try {
        THREE.Object3D.DEFAULT_UP.set(0, 0, 1);
        renderer = new THREE.WebGLRenderer({ canvas, context: gl,
            antialias: true });
        renderer.setClearColor(new THREE.Color(getVar('--fade3d') || '#0A0E13'),
            1);
        scene = new THREE.Scene();
        camera = new THREE.PerspectiveCamera(FOV, 1, 0.5, 100000);
        camera.up.set(0, 0, 1);
        controls = new OrbitControls(camera, canvas);
        controls.enableDamping = false;      // on-demand rendering
        controls.screenSpacePanning = true;
        controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE,
            MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN };
        controls.addEventListener('change', renderSoon);
        // right-drag pans (OrbitControls); no menu here - the origin menu is a
        // 二维 editing action
        canvas.addEventListener('contextmenu', (e) => e.preventDefault());
        labelRenderer = new CSS2DRenderer({ element: labelHost });
        buildScene();
        canvas.addEventListener('mousedown', onDown);
        canvas.addEventListener('click', onClick);
        canvas.addEventListener('mousemove', onMove);
        canvas.addEventListener('mouseleave', onLeaveCanvas);
        mounted = true;
    } catch (e) {
        glStatus = 'no-vendor';
    }
    if (glStatus === 'ok') ensureBar();
    canvas.dataset.threeStatus = glStatus;
    return glStatus;
}

// unmount - keep the GL context (recreating it on every view switch is
// wasteful and re-allocates GPU buffers); just stop drawing and drop the bar.
export function unmount() {
    mounted = false;
    removeBar();
}

export function resize() {
    if (glStatus !== 'ok' || !renderer) return;
    const w = canvas.clientWidth || 300;
    const h = canvas.clientHeight || 200;
    renderer.setPixelRatio(window.devicePixelRatio || 1);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    if (labelRenderer) labelRenderer.setSize(w, h);
    updateGrid();
    renderSoon();
}

export function onEnter() {
    if (mount() !== 'ok') { showStatusNote(); return; }
    // The CSS2D host ships with class="hidden" and NOTHING else un-hides it
    // (mount() only hands it to CSS2DRenderer).  Without this line the label
    // objects exist in the scene while their whole layer stays display:none, so
    // the spec's labelled subset is invisible - found by Task 10's screenshot
    // probe and fixed here.
    labelHost.classList.remove('hidden');
    ensureBar();
    resize();
    fitView();
}

// showStatusNote - the 三维 view can fail before a single frame is drawn (no
// WebGL2 on this machine), and draw() returns early exactly then, so the
// message cannot live inside draw().
function showStatusNote() {
    const el = document.getElementById('three-note');
    if (!el) return;
    el.dataset.datum = 'unavailable';
    el.textContent = statusText();
    el.classList.remove('hidden');
}

// onLeave - drop the toolbar AND both DOM readouts.  They live outside the
// canvas registry, so nothing else hides them, and a stale HUD would sit on top
// of the 2D view's own scale readout at the same corner - breaking the project's
// "one scale readout" rule (app.js) and spec 3.6.
export function onLeave() {
    removeBar();
    for (const id of ['three-note', 'three-scale', 'three-labels']) {
        const el = document.getElementById(id);
        if (el) el.classList.add('hidden');
    }
}

// fitView - frame the fleet plus the design points.
export function fitView() {
    const b = fitBounds(scenePoints())
        || { center: { x: 0, y: 0, z: 0 }, radiusM: 50 };
    _target = b.center;
    setPreset('iso45', b.radiusM);
}

// setPreset - move the camera to a preset for the given fleet radius.
export function setPreset(name, radiusM) {
    if (glStatus !== 'ok' || !camera) return;
    const r = Number(radiusM) > 0 ? Number(radiusM) : _radius;
    _radius = r;
    const p = cameraPresets(r)[name];
    if (!p) return;
    const pos = sphericalToPosition(_target, p.azDeg, p.elDeg, p.distM);
    camera.position.set(pos.x, pos.y, pos.z);
    controls.target.set(_target.x, _target.y, _target.z);
    controls.update();
    updateGrid();
    renderSoon();
}

// debugState - camera + scene facts for the UI regression gate.  Azimuth is
// measured the same way three_math.sphericalToPosition builds the position
// (0 = looking from the south), NOT three's Y-up Spherical helper: this scene
// is z-up.
export function debugState() {
    const out = { azDeg: 0, elDeg: 0, distM: 0,
        target: { x: 0, y: 0, z: 0 }, counts: lastCounts,
        truncated: lastTruncated, noAlt: lastNoAlt, theme: { ...themeState },
        datum: datumState() };
    if (!camera || !controls) return out;
    const off = new THREE.Vector3().subVectors(camera.position, controls.target);
    const dist = off.length() || 1;
    out.distM = dist;
    out.elDeg = Math.asin(off.z / dist) * 180 / Math.PI;
    out.azDeg = Math.atan2(off.x, -off.y) * 180 / Math.PI;
    out.target = { x: controls.target.x, y: controls.target.y,
        z: controls.target.z };
    return out;
}

export function _debug() {
    return { renderer, scene, camera, controls, status: glStatus, mounted };
}

function glReady() { return glStatus === 'ok' && mounted && renderer; }
```

- [ ] **Step 3: 场景五层（网格 / 机队 / 告警形状 / 设计点 / 连线）**

同文件继续追加：

```js
// ---- scene layers ------------------------------------------------- //

function buildScene() {
    updateGrid(true);

    // Fleet: camera-facing points, one draw call, constant pixel size.  A
    // ground-plane quad would turn edge-on as soon as the operator orbits to a
    // side view, which is exactly the view the height layers are read from.
    const fgeo = new THREE.BufferGeometry();
    const pos = new Float32Array(MAX_FLEET * 3);
    const col = new Float32Array(MAX_FLEET * 3);
    for (let i = 0; i < MAX_FLEET; i++) pos[i * 3 + 1] = PARKED_M;
    fgeo.setAttribute('position',
        new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
    fgeo.setAttribute('color',
        new THREE.BufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage));
    fleetPoints = new THREE.Points(fgeo, new THREE.PointsMaterial({
        size: 9, sizeAttenuation: false, vertexColors: true }));
    fleetPoints.frustumCulled = false;
    scene.add(fleetPoints);

    // Shape double-encoding for the subset that has to stand out: one
    // InstancedMesh per alert shape, drawn on top of the points.
    alertMeshes = ['circle', 'diamond', 'square'].map((shape) => {
        const geo = shape === 'circle' ? new THREE.CircleGeometry(0.5, 16)
            : shape === 'diamond' ? new THREE.CircleGeometry(0.5, 4)
                : new THREE.PlaneGeometry(0.9, 0.9);
        const mesh = new THREE.InstancedMesh(geo,
            new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }), MAX_ALERT);
        mesh.count = 0;
        mesh.frustumCulled = false;
        mesh.userData.shape = shape;
        scene.add(mesh);
        return mesh;
    });

    // Design points: accent-coloured diamonds, scaled with the scene so a
    // 500 m show does not draw invisible 1 m markers.
    designMesh = new THREE.InstancedMesh(new THREE.CircleGeometry(0.5, 4),
        new THREE.MeshBasicMaterial({ side: THREE.DoubleSide,
            color: new THREE.Color(getVar('--design3d')
                || getVar('--accent') || '#35C4F0') }), MAX_DESIGN);
    designMesh.count = 0;
    designMesh.frustumCulled = false;
    scene.add(designMesh);

    // One dynamic line buffer for both line kinds (match lines and the 3D gap
    // to the design point); preallocated, drawn by range.
    const lgeo = new THREE.BufferGeometry();
    lgeo.setAttribute('position', new THREE.BufferAttribute(
        new Float32Array(MAX_DESIGN * 2 * 3), 3)
        .setUsage(THREE.DynamicDrawUsage));
    lgeo.setAttribute('color', new THREE.BufferAttribute(
        new Float32Array(MAX_DESIGN * 2 * 3), 3)
        .setUsage(THREE.DynamicDrawUsage));
    lgeo.setDrawRange(0, 0);
    lineMesh = new THREE.LineSegments(lgeo, new THREE.LineBasicMaterial({
        vertexColors: true }));
    lineMesh.frustumCulled = false;
    scene.add(lineMesh);
}

// updateGrid - rebuild the ground grid only when its step changes.  The step
// comes from the same ladder the 2D view uses (three_math.gridStepM, locked to
// plane2d.gridStep by test/renderer_three.test.js).
function updateGrid(force = false) {
    if (!scene) return;
    let step = 50;
    if (camera && controls) {
        const dist = camera.position.distanceTo(controls.target);
        const spanM = 2 * Math.tan(FOV * Math.PI / 360) * dist;
        const mpp = spanM / (canvas.clientHeight || 800);
        step = gridStepM(mpp);
    }
    if (!force && scene._gridStep === step) return;
    scene._gridStep = step;
    if (scene._grid) {
        scene.remove(scene._grid);
        scene._grid.geometry.dispose();
        scene._grid.material.dispose();
    }
    const grid = new THREE.GridHelper(step * GRID_CELLS, GRID_CELLS,
        new THREE.Color(getVar('--grid3d-major') || '#26313F'),
        new THREE.Color(getVar('--grid3d') || '#1B2430'));
    grid.rotation.x = Math.PI / 2;   // GridHelper is XZ; our ground is XY
    grid.material.transparent = true;
    grid.material.opacity = 0.8;
    grid.renderOrder = -1;
    scene.add(grid);
    scene._grid = grid;
}

function vehicles() {
    return state.vehicles.filter((v) => typeof v.x === 'number');
}

// designPoints - the loaded show set's per-file design positions (design
// frame metres, z up when the file carried it).
function designPoints() {
    const lib = state.showlib;
    if (!lib || !Array.isArray(lib.files)) return [];
    return lib.files.map((f) => f.designed).filter(Boolean);
}

// fleetOriginAmsl - the fleet-wide datum, from the snapshot (Task 8 wires
// state.showDatum; until then it is null and every height stays relative).
// A datum the vehicles disagree on is treated as ABSENT: a fleet split across
// two origins has no meaningful vertical reference, and reporting a deviation
// against one of them would be a fabricated number.
function fleetOriginAmsl() {
    const d = state.showDatum;
    if (!d || !originAmslKnown(d.amsl) || d.consistent === false) return null;
    return d.amsl;
}

function datumState() {
    const d = state.showDatum;
    if (!d || !originAmslKnown(d.amsl)) return 'unknown';
    return d.consistent === false ? 'inconsistent' : 'known';
}

function scenePoints() {
    const amsl = fleetOriginAmsl();
    const pts = drawableVehicles().map((v) => ({ x: v.x, y: v.y, z: zOf(v) }));
    for (const d of designPoints()) pts.push(designToScene(d, amsl));
    return pts;
}

// zOf - the reported AMSL altitude, or NULL when none has been reported.
function zOf(v) {
    return vehicleAltM(v);          // three_math.js: number | null
}
```

> **修正（最终修复波，2026-09-12）**：此处原写
> `return typeof v.alt === 'number' && Number.isFinite(v.alt) ? v.alt : 0;`。
> 那让「没报高度」与「高度 0」不可区分：一架还没收到 `GLOBAL_POSITION_INT` 的飞机被画在
> 地面，它的对位连线从地面拉到 `originAmsl + designed.z`，等于断言「这架低了 600 m」——
> 与 `three_math.designToScene` 对缺失基准的规则（"drawing it at sea level would be a
> fabricated altitude"）和 HUD 的 `未知` 处理直接矛盾。现在 `vehicleAltM()` 返回 `null`，
> `drawableVehicles()` 把这类机排除出三维绘制（不画、不标、不拾取、不产生对位线），
> `draw()` 把数量以 `noAlt` 暴露给 `debugState()`，HUD 追加
> `N 架未报高度，未画入三维`，而不是静默省略。

- [ ] **Step 4: `draw()` —— 刷新缓冲、落标、画一帧**

同文件继续：

```js
// draw - refresh the scene from the store and render one frame.  Returns the
// number of markers the view WOULD show, so app.js can drive #emptystate.
export function draw() {
    if (!glReady()) {
        // #emptystate means "no vehicle matches the filter", NOT "the GPU is
        // missing".  Returning 0 here put 没有匹配的无人机 on top of the
        // WebGL-unavailable note, contradicting the one message the operator
        // needs in that state; the note (showStatusNote) carries the reason.
        return vehicles().length + designPoints().length;
    }
    const positioned = vehicles();
    // 只画报过高度的机；noAlt 报告被排除的数量（见 Step 3 的修正说明）。
    const all = drawableVehicles();
    const noAlt = positioned.length - all.length;
    const truncated = all.length > MAX_FLEET;
    const fleet = truncated ? all.slice(0, MAX_FLEET) : all;
    const amsl = fleetOriginAmsl();
    // 主题切换必须到达「烘焙」的部分：GridHelper 的两个颜色写进了顶点色、设计点材质
    // 也烘焙了颜色，所以令牌变化时重建/重新上色；clear 色每帧重读。
    const th = themeColors();
    if (th.clear !== themeState.clear || th.grid !== themeState.grid
        || th.gridMajor !== themeState.gridMajor) {
        themeState = { ...themeState, clear: th.clear, grid: th.grid,
            gridMajor: th.gridMajor };
        updateGrid(true);
    }
    if (th.design !== themeState.design) {
        themeState.design = th.design;
        designMesh.material.color.set(th.design);
    }
    const fog = new THREE.Color(th.clear);

    const pos = fleetPoints.geometry.getAttribute('position');
    const col = fleetPoints.geometry.getAttribute('color');
    pickOrder = [];
    fleet.forEach((v, i) => {
        pos.setXYZ(i, v.x, v.y, zOf(v));
        const c = new THREE.Color(state.selected === v.sysid
            || state.selectedSysids.has(v.sysid)
            ? (getVar('--accent') || '#35C4F0') : alertColor(v.alert));
        col.setXYZ(i, c.r, c.g, c.b);
        pickOrder[i] = v.sysid;
    });
    // Unused slots park far away instead of sitting at the origin: three's
    // Points raycast walks the whole attribute, so a (0,0,0) slot would be
    // selectable at the show origin.
    for (let i = fleet.length; i < MAX_FLEET; i++) pos.setXYZ(i, 0, PARKED_M, 0);
    pos.needsUpdate = true;
    col.needsUpdate = true;
    // The raycaster computes geometry.boundingSphere ONCE and caches it
    // (`if (geometry.boundingSphere === null) ...` in three.core.js).  A first
    // raycast that runs while every slot is still parked caches a ZERO-radius
    // sphere a million metres away, after which picking never works again -
    // measured in Task 9's driver.  Recompute after every write.
    fleetPoints.geometry.computeBoundingSphere();

    // shaped markers only for the subset that must stand out
    const shaped = { circle: [], diamond: [], square: [] };
    for (const v of fleet) {
        const interesting = state.selected === v.sysid
            || state.selectedSysids.has(v.sysid) || v.sysid === hoverSysid
            || (v.alert && v.alert !== 'none');
        if (!interesting) continue;
        const shape = v.alert === 'warn' ? 'diamond'
            : (v.alert === 'error' || v.alert === 'danger') ? 'square'
                : 'circle';
        shaped[shape].push(v);
    }
    const scale = Math.max(1.5, _radius / 40);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3(scale, scale, scale);
    alertMeshes.forEach((mesh) => {
        const list = shaped[mesh.userData.shape] || [];
        const n = Math.min(list.length, MAX_ALERT);
        for (let i = 0; i < n; i++) {
            m.compose(new THREE.Vector3(list[i].x, list[i].y, zOf(list[i])), q, s);
            mesh.setMatrixAt(i, m);
            mesh.setColorAt(i, new THREE.Color(
                state.selected === list[i].sysid
                || state.selectedSysids.has(list[i].sysid)
                    ? (getVar('--accent') || '#35C4F0')
                    : alertColor(list[i].alert)));
        }
        mesh.count = n;
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    });

    const designs = designPoints();
    const dscale = Math.max(1.5, _radius / 30);
    const ds = new THREE.Vector3(dscale, dscale, dscale);
    const dn = Math.min(designs.length, MAX_DESIGN);
    for (let i = 0; i < dn; i++) {
        const p = designToScene(designs[i], amsl);
        m.compose(new THREE.Vector3(p.x, p.y, p.z), q, ds);
        designMesh.setMatrixAt(i, m);
    }
    designMesh.count = dn;
    designMesh.instanceMatrix.needsUpdate = true;

    // keep the drawn grid (and therefore the scale readout) in step with the
    // camera: wheel zoom changes the distance without a resize or a preset
    updateGrid();
    const segs = updateLines(fleet, amsl);
    updateLabels(fleet);
    lastCounts = { fleet: fleet.length, design: dn, lines: segs };
    lastNoAlt = noAlt;
    renderer.setClearColor(fog, 1);
    renderer.render(scene, camera);
    if (labelRenderer) labelRenderer.render(scene, camera);
    // 没报高度的机仍然匹配过滤条件，#emptystate 不能因此显示；按「有位置」的机计数，
    // 未报高度的数量由 noAlt / HUD 承担。
    return positioned.length + dn;
}

// updateLines - the placement layer, in three dimensions.  Each assigned pair
// gets ONE line from the aircraft to its design point, so the line itself is
// the 3D gap (horizontal offset plus height difference).  Its colour is decided
// by the horizontal deviation - the same criterion the 2D layer colours by -
// while the two deviations are reported as separate numbers by updateHud()
// (Task 8); they are deliberately never summed into one figure.
export function updateLines(fleet, amsl) {
    const geo = lineMesh.geometry;
    const pos = geo.getAttribute('position');
    const col = geo.getAttribute('color');
    const layer = state.showPlacementLayer;
    const plan = layer && layer.on ? layer.plan : null;
    const GREEN = new THREE.Color('#2FD98A');
    const RED = new THREE.Color('#E5484D');
    let n = 0;
    const maxSeg = pos.count / 2;
    if (plan) {
        const thr = Number(plan.devThreshold) || 1;
        for (const e of [...(plan.match || []), ...(plan.overDev || [])]) {
            if (n >= maxSeg) break;
            const v = fleet.find((x) => x.sysid === e.sysid);
            if (!v) continue;
            const dev = horizontalDeviationM(v,
                { x: e.siteEast, y: e.siteNorth });
            const c = dev > thr ? RED : GREEN;
            const p = designToScene({ x: e.siteEast, y: e.siteNorth,
                z: designZFor(e.file) }, amsl);
            pos.setXYZ(n * 2, v.x, v.y, zOf(v));
            pos.setXYZ(n * 2 + 1, p.x, p.y, p.z);
            col.setXYZ(n * 2, c.r, c.g, c.b);
            col.setXYZ(n * 2 + 1, c.r, c.g, c.b);
            n++;
        }
    }
    pos.needsUpdate = true;
    col.needsUpdate = true;
    geo.setDrawRange(0, n * 2);
    geo.computeBoundingSphere();
    return n;
}

// designZFor - the design height the plan refers to.  The plan carries the file
// name, not the height, so the loaded set is where it is looked up.
function designZFor(file) {
    const lib = state.showlib;
    if (!lib || !Array.isArray(lib.files)) return 0;
    const hit = lib.files.find((f) => f.name === file);
    return hit && hit.designed && Number(hit.designed.z)
        ? Number(hit.designed.z) : 0;
}

// updateLabels - DOM labels only for the interesting subset: 1000 CSS2D nodes
// would cost more than the whole GL scene (same reasoning as the shaped
// markers above).
function updateLabels(fleet) {
    const want = new Map();
    for (const v of fleet) {
        const interesting = state.selected === v.sysid
            || state.selectedSysids.has(v.sysid)
            || (v.alert && v.alert !== 'none') || v.sysid === hoverSysid;
        if (interesting) want.set(v.sysid, v);
    }
    for (const [sysid, obj] of [...labelObjs]) {
        if (!want.has(sysid)) { scene.remove(obj); labelObjs.delete(sysid); }
    }
    for (const [sysid, v] of want) {
        let obj = labelObjs.get(sysid);
        if (!obj) {
            const el = document.createElement('div');
            el.className = 'lbl3d';
            obj = new CSS2DObject(el);
            labelObjs.set(sysid, obj);
        }
        obj.position.set(v.x, v.y, zOf(v) + _radius / 30);
        obj.element.textContent = v.label || `sys${sysid}`;
        if (!obj.parent) scene.add(obj);
    }
}
```

- [ ] **Step 5: 拾取与渲染调度**

同文件继续追加：

```js
// ---- picking ------------------------------------------------------ //

function pointerPos(e) {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
}

function onDown(e) {
    // OrbitControls drags with the left button, and a drag still ends in a
    // click event: remember where it started so a rotate does not also select
    // (the same 4px rule the 2D canvas uses).
    downAt = pointerPos(e);
    suppressClick = false;
}

function onClick(e) {
    if (!glReady()) return;
    const p = pointerPos(e);
    if (downAt && Math.hypot(p.x - downAt.x, p.y - downAt.y) > 4) return;
    if (suppressClick) { suppressClick = false; return; }
    const sysid = hit(p.x, p.y);
    if (sysid === null) { actions.clearSelection(); return; }
    if (e.ctrlKey || e.metaKey) actions.toggleMulti(sysid);
    else { actions.select(sysid); vehicle.open(sysid); }
}

function onMove(e) {
    if (!glReady()) return;
    const p = pointerPos(e);
    const sysid = hit(p.x, p.y);
    if (sysid !== hoverSysid) { hoverSysid = sysid; renderSoon(); }
}

function onLeaveCanvas() {
    if (hoverSysid !== null) { hoverSysid = null; renderSoon(); }
}

// hit - raycast the fleet points.  The threshold is a world radius derived
// from the camera distance (pure maths in three_math.pickRadiusWorld) so a
// marker stays clickable however far the fleet is zoomed out.
export function hit(px, py) {
    if (!glReady() || !pickOrder.length) return null;
    const w = canvas.clientWidth || 1;
    const h = canvas.clientHeight || 1;
    const ray = new THREE.Raycaster();
    ray.setFromCamera({ x: (px / w) * 2 - 1, y: -(py / h) * 2 + 1 }, camera);
    ray.params.Points = { threshold: pickRadiusWorld(PICK_PX, h, FOV,
        camera.position.distanceTo(controls.target)) };
    const hits = ray.intersectObject(fleetPoints, false);
    if (!hits.length) return null;
    const sysid = pickOrder[hits[0].index];
    return sysid === undefined ? null : sysid;
}

// screenPointForSysid - where a marker currently sits in css pixels.  Used by
// tools/ui_drive.js to click a known vehicle (and by any future overlay).
export function screenPointForSysid(sysid) {
    if (!glReady()) return null;
    const v = vehicles().find((x) => x.sysid === sysid);
    if (!v) return null;
    const p = new THREE.Vector3(v.x, v.y, zOf(v)).project(camera);
    return ndcToScreen({ x: p.x, y: p.y }, canvas.clientWidth || 300,
        canvas.clientHeight || 200);
}

function renderSoon() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => { rafPending = false; draw(); });
}

// ---- the view's own toolbar --------------------------------------- //
// Mounted only while 3D is active, so the 2D bar's buttons (data-act) stay
// unambiguous and the existing ui_drive assertions that query
// '#stage .viewbar button[data-act=...]' keep matching exactly one element.
// Separate data-cam namespace for the same reason.
function ensureBar() {
    if (bar || glStatus !== 'ok') return;
    bar = document.createElement('div');
    bar.className = 'viewbar viewbar-3d';
    bar.innerHTML = `
        <button data-cam="top" title="俯视">俯视</button>
        <button data-cam="side" title="侧视">侧视</button>
        <button data-cam="north" title="正北">正北</button>
        <button data-cam="iso45" title="斜 45°">斜 45°</button>
        <button data-cam="fit" title="框住全部机位与舞步位点">框住</button>
        <button data-cam="placement" title="显示/隐藏 舞步对位图层">对位</button>`;
    bar.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-cam]');
        if (!b) return;
        const act = b.dataset.cam;
        if (act === 'fit') { fitView(); return; }
        if (act === 'placement') {
            // 与二维工具条同一个 toggle（core/placement.js）：它会读服务端算一份
            // plan 并保持刷新。
            togglePlacementLayer();
            renderSoon();
            return;
        }
        setPreset(act, _radius);
    });
    document.getElementById('stage').appendChild(bar);
    // 与二维条同一条摆放规则（core/viewbar.js）。
    unregisterBar = registerViewBar(bar);
}

function removeBar() {
    if (!bar) return;
    if (unregisterBar) { unregisterBar(); unregisterBar = null; }
    bar.remove();
    bar = null;
}
```

> **修正（最终修复波，2026-09-12）**：上面两个缺陷都出在这个块里。
>
> **① 三维 viewbar 没有 top 偏移。** 原 `ensureBar()` 只 `appendChild(bar)`；
> `.viewbar` 的 CSS 兜底是 `top: var(--sp-3)`，所以三维条压在 `#filterbar` 上，
> 正好盖住 点阵/二维/三维 切换器。1280×800 实测：切换器盒 `[839,77,154,36]`，
> `.viewbar-3d` `[695,81,297,34]`，`document.elementFromPoint`（切换器中心）返回
> `<button data-cam="fit">框住</button>` —— 三维激活期间切换器完全点不到
> （`ui_drive` 按选择器派发事件、绕过命中测试，所以没发现）。现在与二维条走同一条
> 摆放规则 `core/viewbar.js`（filterbar 高 + 12px），并在 window resize 上由该模块
> 统一重摆；注册返回的注销函数在 `removeBar()` 里调用。
>
> **④ 三维「对位」按钮只翻标志、不算 plan。** 原处理器直接
> `actions.setShowPlacementLayer({on: true, plan: (cur||{}).plan || null})`：会话里第一次
> 点击只会把按钮点亮、什么都不画，之后也不会刷新。现在与二维入口共用
> `core/placement.js` 的 `toggle()`（算 plan、缓存、`scheduleRefresh()`）；
> 视图是否画这一层由注册表的 `caps.placement` 声明，快照处理器读 caps 而不是写
> 「如果是某个视图」的分支。

- [ ] **Step 6: 跑单测与既有回归**

Run:
```bash
cd Tools/show_gcs && node --test test/ 2>&1 | tail -3
WAYLAND_DISPLAY=wayland-0 /usr/bin/electron tools/ui_drive.js --no-sandbox \
  --disable-gpu --disable-dev-shm-usage --ozone-platform=wayland 2>&1 | tail -3
```
Expected: `pass 206` / `fail 0`；`ui_drive: 56/56 passed`
（本任务无新增单测——`three3d.js` 需要 WebGL，只在 Task 9 的 Electron 断言里被驱动。）

- [ ] **Step 7: 提交**

```bash
git add Tools/show_gcs/renderer/views/three3d.js Tools/show_gcs/renderer/styles/tokens.css \
  Tools/show_gcs/renderer/index.html Tools/show_gcs/renderer/styles/components.css
git commit -m "Tools: show_gcs add the three.js 3D view module"
```

---

## Task 5: 舞步文件 v2 与设计点 z

**Files:**
- Modify: `Tools/show_gcs/fleet/showlib.js`
- Modify: `Tools/show_gcs/tools/make_showset.js`
- Test: `Tools/show_gcs/test/showlib.test.js`

**Interfaces:**
- Produces: `parseShow(buf)` 返回 `info.designed = {x, y, z}`（design 帧米，z 向上为正）；接受 version 1 与 2。

- [ ] **Step 1: 写失败测试**

在 `test/showlib.test.js` 末尾追加：

```js
const { buildShow } = require('../tools/make_showset.js');

test('a version 2 file is accepted and its z is kept', () => {
    // zM is the design height, up positive, and the file frame is the design
    // frame (x=east, y=north, z=up) - so it round-trips unchanged.
    const buf = buildShow(12, -7, 3, 1000, 2, { zM: 8 });
    const r = parseShow(buf);
    assert.strictEqual(r.ok, true, r.reason);
    assert.strictEqual(r.info.designed.x, 12);
    assert.strictEqual(r.info.designed.y, -7);
    assert.strictEqual(r.info.designed.z, 8);
});

test('the on-disk axes follow the firmware contract', () => {
    // Read the raw int32s of the first position frame, independently of BOTH
    // the generator and the parser.  This is the guard against the two bugs
    // cancelling again: the old generator wrote north into pos_x and the old
    // parser read pos_x back as north, so a round-trip test passed while the
    // files were mirrored for the firmware.
    const buf = buildShow(12, -7, 3, 1000, 2, { zM: 8 });
    const off = 4 + 28;                          // magic + header
    assert.strictEqual(buf.readUInt8(off), 1);           // EVENT_POSITION
    assert.strictEqual(buf.readInt32LE(off + 5), 12000);  // pos_x_mm = 东 east
    assert.strictEqual(buf.readInt32LE(off + 9), -7000);  // pos_y_mm = 北 north
    assert.strictEqual(buf.readInt32LE(off + 13), 8000);  // pos_z_mm = 上正 up
});

test('a version 1 file still parses (backwards compatibility)', () => {
    const buf = buildShow(1, 2, 4, 500, 2, { version: 1 });
    const r = parseShow(buf);
    assert.strictEqual(r.ok, true, r.reason);
    assert.strictEqual(r.info.designed.z, 0);
});

test('an unknown version is still rejected', () => {
    const buf = buildShow(1, 2, 4, 500, 2, { version: 9 });
    const r = parseShow(buf);
    assert.strictEqual(r.ok, false);
    assert.match(r.reason, /UNSUPPORTED_VERSION/);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd Tools/show_gcs && node --test test/showlib.test.js`
Expected: FAIL —— `version 2` 用例返回 `UNSUPPORTED_VERSION`；`buildShow` 尚无 `{zM, version}` 选项。

- [ ] **Step 3: 改 `make_showset.js`：写 version 2 且支持传入 z 与版本**

`tools/make_showset.js` 的 `buildShow` 签名与实现改为（保留其余部分不变）：

```js
function buildShow(xe, yn, droneId, durationMs, count, opts = {}) {
    const version = opts.version === undefined ? 2 : opts.version;
    const zM = opts.zM === undefined ? 0 : opts.zM;      // design z, up positive
    const hdr = Buffer.alloc(HEADER_SIZE);
    hdr.writeUInt8(version, 0);
    hdr.writeUInt8(0, 1);            // flags
    hdr.writeUInt16LE(droneId, 2);   // drone_id
    hdr.writeUInt32LE(durationMs, 4);
    hdr.writeUInt32LE(count, 8);     // event_count
    hdr.writeUInt32LE(count, 12);    // keyframe_count
    hdr.writeUInt32LE(0, 16);        // light_count
    hdr.writeUInt8(0, 20);           // segment_count
    // bytes 21..27 reserved / crc
    const events = Buffer.alloc(count * EVENT_POS_SIZE);
    // FIRMWARE CONTRACT (ShowFile.h:60-62 + AC_ShowManager.cpp:563,572):
    // pos_x = 东/east, pos_y = 北/north, pos_z = 上正/up-positive.  The design
    // frame C_g is the SAME frame, so this is a straight copy with no axis swap
    // and no sign flip.
    const dte = Math.round(xe * 1000);        // pos_x_mm (东) -> int32
    const dtn = Math.round(yn * 1000);        // pos_y_mm (北) -> int32
    const dtz = Math.round(zM * 1000);        // pos_z_mm (上正)
    for (let i = 0; i < count; i++) {
        const off = i * EVENT_POS_SIZE;
        const t = Math.round((durationMs * i) / (count - 1 || 1));
        events.writeUInt8(EVENT_POSITION, off);        // type=1
        events.writeUInt32LE(t, off + 1);               // t_ms
        events.writeInt32LE(dte, off + 5);              // pos_x_mm (东)
        events.writeInt32LE(dtn, off + 9);              // pos_y_mm (北)
        events.writeInt32LE(dtz, off + 13);             // pos_z_mm (上正)
        events.writeInt16LE(0, off + 17);               // vel_x_mms
```

（上面到 `vel_x_mms` 为止是替换范围：函数头、三个轴的取整与循环内的写入。
原函数循环里 `vel_x_mms` 之后的 `vel_y_mms`/`vel_z_mms`/`yaw` 三行**保持原样不动**。）

并在文件末尾把 CLI 入口加上守卫、补上导出（**这一步是必需的**：该文件现在末尾是裸 `main();`，
测试 `require` 它时会真的执行 CLI 并往磁盘写舞步文件）：

```js
// Only run the CLI when invoked directly: the parser unit tests require()
// buildShow, and an unguarded main() made that require write show files.
if (require.main === module) main();

module.exports = { buildShow };
```

- [ ] **Step 3b: 让生成器 CLI 能产出高度（否则 Task 10 的证据图无法演示分层）**

现在 `main()` 调的是 `buildShow(p.x, p.y, i + 1, durationMs, 8)`，没有 `opts.zM`，`layout()` 也没有
高度概念——于是 `zM` 只被单测覆盖，**仓库里没有任何一条端到端数据带非零设计高度**，三维视图最该
展示的"设计点在离地某高度悬浮"就没法在证据图里出现。给 CLI 加一个统一高度选项：

```js
    let altM = 0;                                   // design height, up positive
    if (args.includes('--alt-m')) {
        altM = Number(args[args.indexOf('--alt-m') + 1]);
    }
```

（用该文件已有的 `args.includes(...)` + `Number(...)` 惯用法；`'--alt-m' in args` 对数组恒为 false，
`Float64` 也不是 JS 全局——初稿这两处都是错的。）

并把文件生成循环里的调用改为：

```js
        const buf = buildShow(p.x, p.y, i + 1, durationMs, 8, { zM: altM });
```

（`--alt-m` 只给统一高度就够演示；分层排布属编排工具的职责，不在本计划范围。）

- [ ] **Step 4: 改 `showlib.js`：接受 v1/v2、提取 z**

`fleet/showlib.js` 中版本判定与首帧解析替换为：

```js
    const version = buf.readUInt8(4);
    // v1 and v2 share this 28-byte header layout (see AC_ShowManager/ShowFile.h);
    // the firmware requires 2, older GCS-made sets say 1.  Accept both, reject
    // anything else.
    if (version !== 1 && version !== 2) {
        return { ok: false, reason: 'UNSUPPORTED_VERSION' };
    }
```

首个位置帧的解析替换为：

```js
            // FIRMWARE CONTRACT (see make_showset.js): the file frame IS the
            // design frame C_g - pos_x = east, pos_y = north, pos_z = up.
            // A straight read; the old nedToDesign() call swapped x/y and would
            // have negated z, which mirrored real firmware v2 files.
            const px = buf.readInt32LE(p + 5);   // pos_x_mm = 东 (east)
            const py = buf.readInt32LE(p + 9);   // pos_y_mm = 北 (north)
            const pz = buf.readInt32LE(p + 13);  // pos_z_mm = 上正 (up)
            designed = { x: px / 1000, y: py / 1000, z: pz / 1000 };
            break;
```

`fleet/showlib.js` 顶部 `const { nedToDesign } = require('./geo.js');` 若因此不再被本文件使用，
一并删掉该 require（不要留下未使用的导入）。

- [ ] **Step 4b: `loadShowset` 必须保留解析出来的 z（否则本功能端到端不可见）**

`fleet/showlib.js` 的 `loadShowset` 现在按元数据**整体替换** `designed`，而 `show-init.json` 的
entries 只有 `x`/`y`（`make_showset.js` 写的就是 `{file, x, y}`），于是 z 被丢掉——**任何带 init 的
真实舞步集，三维设计点都会平铺在零高度**，正是本功能要展示的东西。`loadShowset` 的两个调用点
（`fleet/gcs_core.js` 的 `showlibLoadSet` 与 zip 路径）都走这条分支。

替换为（z 取解析值；若将来 init 里带 z，则以 init 为准）：

```js
        const meta = byFile[f.name];
        // x/y come from the show-init metadata (the assigned formation slot -
        // gen_show.py files hover at the origin for their first frames, so the
        // first position frame is NOT the slot), but the HEIGHT only exists in
        // the file.  Taking the meta wholesale dropped z and flattened every
        // design point onto the ground, which is the one thing the 3D view is
        // for; a future init that carries its own z still wins.
        const designed = meta
            ? { x: +meta.x, y: +meta.y,
                z: meta.z !== undefined ? +meta.z : r.info.designed.z }
            : r.info.designed;
```

并在 `test/showlib.test.js` 追加一条断言（**当前必须失败**）：

```js
test('loadShowset keeps the height the file carries', () => {
    const buf = buildShow(12, -7, 3, 1000, 2, { zM: 8 });
    const r = loadShowset('demo', {
        files: [{ name: 'show-01.show', buf }],
        initText: JSON.stringify({ origin_required: true, units: 'm',
            entries: [{ file: 'show-01.show', x: 0, y: 12 }] }),
    });
    assert.strictEqual(r.ok, true, r.reason);
    assert.strictEqual(r.showset.files[0].designed.x, 0);    // meta wins x
    assert.strictEqual(r.showset.files[0].designed.y, 12);   // meta wins y
    assert.strictEqual(r.showset.files[0].designed.z, 8);    // file wins z
});
```

（`loadShowset` 已在该测试文件顶部导入；若没有，补进 require 列表。）

- [ ] **Step 5: 跑测试确认通过**

Run: `cd Tools/show_gcs && node --test test/showlib.test.js && node --test test/ 2>&1 | tail -3`
Expected: showlib 全绿；总数 `pass 211`（206 + 5）

- [ ] **Step 6: 提交**

```bash
git add Tools/show_gcs/fleet/showlib.js Tools/show_gcs/tools/make_showset.js \
  Tools/show_gcs/test/showlib.test.js
git commit -m "Tools: show_gcs read version 2 show files and their design height"
```

---

## Task 6: 机队实测高度进快照

**Files:**
- Modify: `Tools/show_gcs/link/telemetry.js`（`GPS_RAW_INT` 去掉高度；新增 `GLOBAL_POSITION_INT` case）
- Modify: `Tools/show_gcs/link/debug_cmds.js`（`TELEMETRY_MSGS` 加 `GLOBAL_POSITION_INT`）
- Modify: `Tools/show_gcs/main_snapshot.js`
- Modify: `Tools/show_gcs/fleet/filters.js`（`TELEMETRY_ALIAS`）
- Test: `Tools/show_gcs/test/telemetry.test.js`, `Tools/show_gcs/test/snapshot_plane.test.js`, `Tools/show_gcs/test/debug_cmds.test.js`

**Interfaces:**
- Produces: 遥测字段 `altM`（AMSL 米）、`relAltM`（相对 home 米）——**来源改为 `GLOBAL_POSITION_INT`**（见 Step 3）；快照车辆项新增 `alt`（AMSL 米）；`snapshot()` 顶层新增 `originAmsl`、`originAmslConsistent`。

> **2026-09-12 追补（实现期发现，已与用户确认）**：初稿让 `GPS_RAW_INT` 提供 `altM`/`relAltM`，
> 但 **MAVLink 的 `GPS_RAW_INT` 根本没有相对高度字段**——vendor 解码器的 fieldnames 是
> `[time_usec, fix_type, lat, lon, alt, eph, epv, vel, cog, satellites_visible, alt_ellipsoid, …]`，
> 所以 `m.relative_alt` 恒为 undefined，初稿那条测试是**伪造了一条线上不可能出现的报文**。
> `relative_alt` 属于 `GLOBAL_POSITION_INT`（`alt`=AMSL、`relative_alt`=相对 home，均 mm），
> 而 `MAV_DATA_STREAM_POSITION = 6` 的注释就写着 "Enable LOCAL_POSITION, GLOBAL_POSITION_INT
> messages" —— 本 GCS 一直在发 `request_data_stream(..., MAV_DATA_STREAM_ALL, 10, ...)`，
> 即飞机很可能**早就在发**这条报文，只是 `fromMessage` 的 default 分支把它丢掉了。
> 故改用 `GLOBAL_POSITION_INT` 作为**唯一**高度源（EKF 融合值，比原始 GNSS 高度稳），
> 并把 `GPS_RAW_INT` 的高度字段移除（单源，不做优先级），`GPS_RAW_INT` 继续供 lat/lon/fix/cog。
> `relAltM` 从此真实可产，但 S1 只消费 `altM`，`relAltM` 留给 S2/S3（计划内标注为当前未消费）。

- [ ] **Step 1: 写失败测试**

在 `test/telemetry.test.js` 末尾追加：

```js
test('GLOBAL_POSITION_INT supplies AMSL and relative altitude in metres', () => {
    const t = fromMessage({ name: 'GLOBAL_POSITION_INT', lat: -353532610,
        lon: 1491752300, alt: 612345, relative_alt: 12345, hdg: 9000 });
    assert.strictEqual(t.altM, 612.345);
    assert.strictEqual(t.relAltM, 12.345);
    assert.strictEqual(t.lat, undefined);   // position still comes from GPS_RAW_INT
});

test('GPS_RAW_INT no longer reports a height (single altitude source)', () => {
    // pins the decision: GPS_RAW_INT has no relative-altitude field at all, and
    // two sources for one datum would silently disagree
    const t = fromMessage({ name: 'GPS_RAW_INT', fix_type: 6,
        satellites_visible: 18, lat: -353532610, lon: 1491752300,
        cog: 12345, alt: 612345 });
    assert.strictEqual(t.lat, -35.353261);
    assert.strictEqual(t.cog, 123.45);
    assert.strictEqual(t.altM, undefined);
    assert.strictEqual(t.relAltM, undefined);
});
```

在 `test/debug_cmds.test.js` 追加（订阅表必须真的包含新高度源）：

```js
test('the telemetry subscription includes the altitude source', () => {
    const M = mavlink20;
    assert.ok(TELEMETRY_MSGS.some(
        (m) => m.msgid === M.MAVLINK_MSG_ID_GLOBAL_POSITION_INT),
    'GLOBAL_POSITION_INT must be subscribed for altM/relAltM to arrive');
});
```

在 `test/snapshot_plane.test.js` 末尾追加：

```js
test('snapshot carries the measured altitude and the show datum', () => {
    const M = new FleetManager();
    M.addVehicle(1, 'U1');
    M.onHeartbeat(1, false, 0, Date.now());
    M.onTelemetry(1, { lat: -35.353, lon: 149.175, altM: 610.5 }, Date.now());
    M.onParamValue(1, 'SHOW_ORIGIN_AMSL', 600000, Date.now());   // mm
    const snap = snapshot(M, { lat: -35.353261, lng: 149.175230, orientation: 0 });
    assert.strictEqual(snap.vehicles[0].alt, 610.5);
    assert.strictEqual(snap.originAmsl, 600);       // mm -> m
    assert.strictEqual(snap.originAmslConsistent, true);
});

test('originAmsl is null while no vehicle reported the parameter', () => {
    const M = new FleetManager();
    M.addVehicle(1, 'U1');
    M.onHeartbeat(1, false, 0, Date.now());
    const snap = snapshot(M, { lat: -35.35, lng: 149.17, orientation: 0 });
    assert.strictEqual(snap.originAmsl, null);
    assert.strictEqual(snap.originAmslConsistent, false);
});

test('originAmsl treats the firmware default 0 as no datum', () => {
    // SHOW_ORIGIN_AMSL defaults to 0 = unset; reporting it as a sea-level datum
    // would make every height comparison nonsense
    const M = new FleetManager();
    M.addVehicle(1, 'U1');
    M.onHeartbeat(1, false, 0, Date.now());
    M.onParamValue(1, 'SHOW_ORIGIN_AMSL', 0, Date.now());
    const snap = snapshot(M, { lat: -35.35, lng: 149.17, orientation: 0 });
    assert.strictEqual(snap.originAmsl, null);
    assert.strictEqual(snap.originAmslConsistent, false);
});

test('originAmslConsistent is false when the fleet disagrees', () => {
    const M = new FleetManager();
    for (const s of [1, 2]) {
        M.addVehicle(s, `U${s}`);
        M.onHeartbeat(s, false, 0, Date.now());
    }
    M.onParamValue(1, 'SHOW_ORIGIN_AMSL', 600000, Date.now());
    M.onParamValue(2, 'SHOW_ORIGIN_AMSL', 640000, Date.now());   // 40 m apart
    const snap = snapshot(M, { lat: -35.35, lng: 149.17, orientation: 0 });
    assert.strictEqual(snap.originAmsl, 600);
    assert.strictEqual(snap.originAmslConsistent, false);
});
```

（文件顶部若未引入 `FleetManager`/`snapshot`/`mavlink20`，按既有测试文件同样方式 `require` 补上。）

- [ ] **Step 2: 跑测试确认失败**

Run: `cd Tools/show_gcs && node --test test/telemetry.test.js test/snapshot_plane.test.js`
Expected: FAIL —— `t.altM` 为 undefined、`snap.originAmsl` 为 undefined

- [ ] **Step 3: 改 `telemetry.js`**

`link/telemetry.js` 的 `GPS_RAW_INT` case 替换为：

```js
    case 'GPS_RAW_INT': {
        const t = {
            gpsFix: m.fix_type,
            rtkFix: RTK_FIX.includes(m.fix_type) ? m.fix_type : null,
            satellites: m.satellites_visible,
        };
        if (typeof m.lat === 'number' && typeof m.lon === 'number') {
            t.lat = m.lat / 1e7;
            t.lon = m.lon / 1e7;
        }
        if (typeof m.cog === 'number') t.cog = m.cog / 100;
        // NOTE: no altitude here.  MAVLink's GPS_RAW_INT has no relative-altitude
        // field, and a second source for the same datum could silently disagree
        // with GLOBAL_POSITION_INT - see that case below.
        return t;
    }
    case 'GLOBAL_POSITION_INT': {
        // The ONE altitude source: the EKF-fused position, where alt is AMSL
        // (the same datum as SHOW_ORIGIN_AMSL) and relative_alt is above home,
        // both millimetres.  GPS_RAW_INT cannot supply relative altitude at all
        // (its field list has only `alt`), and MAV_DATA_STREAM_POSITION - which
        // this link already requests via MAV_DATA_STREAM_ALL - is documented as
        // "Enable LOCAL_POSITION, GLOBAL_POSITION_INT messages".
        const t = {};
        if (typeof m.alt === 'number') t.altM = m.alt / 1000;
        if (typeof m.relative_alt === 'number') t.relAltM = m.relative_alt / 1000;
        return t;
    }
```

- [ ] **Step 3b: 把高度源加进订阅表**

`link/debug_cmds.js` 的 `TELEMETRY_MSGS` 加一项（否则地面站不会主动要这条报文，
只能指望 ALL 数据流默认把它带上来）：

```js
    { msgid: M.MAVLINK_MSG_ID_GLOBAL_POSITION_INT, key: 'gpos' },
```

（`test/debug_cmds.test.js` 用 `length >= 5` 下界与"操作数 == 列表长度"断言，
加一条不会打破；同文件里 `TELEMETRY_ALIAS` 与本列表的注释都要求"加字段必同步"。）

- [ ] **Step 4: 改 `main_snapshot.js`**

在 `snapshot()` 的车辆项构造里（`item.heading = ...` 之后、`vehicles.push(item)` 之前）插入：

```js
        if (typeof t.altM === 'number') item.alt = t.altM;
```

在 `return { ts: Date.now(), vehicles, planeOrigin: useOrigin };` 之前插入（并替换该 return）：

```js
    // Show datum: the firmware's SHOW_ORIGIN_AMSL (millimetres, 0 = unset).
    // It is the ONE vertical reference the 3D view may compare against; when
    // the fleet disagrees the caller must not draw a vertical deviation.
    const amsls = [];
    for (const v of fleet.vehicles().values()) {
        const raw = v.params ? v.params.SHOW_ORIGIN_AMSL : undefined;
        if (typeof raw === 'number' && raw !== 0) amsls.push(raw / 1000);
    }
    const originAmsl = amsls.length ? amsls[0] : null;
    const originAmslConsistent = amsls.length > 0
        && amsls.every((a) => Math.abs(a - amsls[0]) <= 0.5);
    return { ts: Date.now(), vehicles, planeOrigin: useOrigin,
             originAmsl, originAmslConsistent };
```

- [ ] **Step 5: 改 `filters.js` 的别名表**

`fleet/filters.js` 的 `TELEMETRY_ALIAS` 加一项：

```js
    rssi: 'rssi', gpsfix: 'gpsFix', rtkfix: 'rtkFix', alt: 'altM',
```

- [ ] **Step 6: 跑测试确认通过**

Run: `cd Tools/show_gcs && node --test test/ 2>&1 | tail -3`
Expected: `pass 218`（211 + 7）

- [ ] **Step 7: 提交**

```bash
git add Tools/show_gcs/link/telemetry.js Tools/show_gcs/link/debug_cmds.js \
  Tools/show_gcs/main_snapshot.js Tools/show_gcs/fleet/filters.js \
  Tools/show_gcs/test/telemetry.test.js Tools/show_gcs/test/snapshot_plane.test.js \
  Tools/show_gcs/test/debug_cmds.test.js
git commit -m "Tools: show_gcs carry measured altitude and the show datum"
```

---

## Task 7: 读取固件 `SHOW_ORIGIN_AMSL`

**Files:**
- Modify: `Tools/show_gcs/link/fleet_link.js:50-57`（`requestStreams`）

**Interfaces:**
- Consumes: `manager.onParamValue`（已存在，把 `SHOW_ORIGIN_AMSL` 缓存进 `v.params`）
- Produces: 每机首次心跳时发出一次 `param_request_read`；后续 Task 6 的快照逻辑据此得到 `originAmsl`

- [ ] **Step 1: 写失败测试**

在 `test/fleet_link.test.js` 末尾追加：

```js
test('the first heartbeat asks for the show datum once', () => {
    const sent = [];
    const handler = makeHandler(new FleetManager(), (buf) => sent.push(buf));
    const hb = new mavlink20.messages.heartbeat(0, 0, 0, 0, 0, 0, 0);
    const ping = () => handler.ingest(Buffer.from(hb.pack(mavlink20)));
    ping();
    ping();                           // a second heartbeat must not re-ask
    const reads = sent.map((buf) => {
        const m = new mavlink20.messages.param_request_read();
        m.unpack(buf);
        return String(m.param_id).replace(/\0/g, '');
    }).filter((id) => id === 'SHOW_ORIGIN_AMSL');
    assert.strictEqual(reads.length, 1,
        `expected one datum read, got ${reads.length}`);
});
```

（**用该文件已有的真实 API**：`makeHandler(manager, sendFn)` 把编码后的帧交给 sendFn，入站用
`handler.ingest(bytes)`。初稿写的 `makeHandler({...})` / `handler.onMessage` / `fakeManager`
都不存在——实现时按文件既有写法来，`makeHandler`/`FleetManager`/`mavlink20` 该文件顶部已 require。）

另外：`requestStreams()` 现在会多发一帧，**既有那条"首次心跳只请求一次数据流"的断言会失败**。
不要删它，把它改成只统计 `REQUEST_DATA_STREAM` 帧（其余字段断言全部保留）——这样断言更准，不是更弱。

- [ ] **Step 2: 跑测试确认失败**

Run: `cd Tools/show_gcs && node --test test/fleet_link.test.js`
Expected: FAIL —— `expected one datum read, got 0`

- [ ] **Step 3: 在 `requestStreams` 里顺带读一次**

`link/fleet_link.js` 的 `requestStreams()` 替换为：

```js
        // requestStreams - ask the vehicle for the standard telemetry
        // streams once, so positions and headings reach the 二维 view.  The
        // same "once per vehicle" moment is where the show datum is read:
        // SHOW_ORIGIN_AMSL (mm) is the only vertical reference the 3D view may
        // compare a measured altitude against.
        requestStreams() {
            if (streamsRequested) return;
            streamsRequested = true;
            send(new mavlink20.messages.request_data_stream(
                sysid, 1, mavlink20.MAV_DATA_STREAM_ALL, 10, 1));
            send(new mavlink20.messages.param_request_read(
                sysid, 1, 'SHOW_ORIGIN_AMSL', -1));
        },
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd Tools/show_gcs && node --test test/fleet_link.test.js && node --test test/ 2>&1 | tail -3`
Expected: `pass 219`（218 + 1）

- [ ] **Step 5: 提交**

```bash
git add Tools/show_gcs/link/fleet_link.js Tools/show_gcs/test/fleet_link.test.js
git commit -m "Tools: show_gcs read SHOW_ORIGIN_AMSL from the fleet"
```

---

## Task 8: 消费垂直基准 + 降级提示

**Files:**
- Modify: `Tools/show_gcs/renderer/core/state.js`（新增 `showDatum`）
- Modify: `Tools/show_gcs/renderer/app.js`（把快照的基准写进 store）
- Modify: `Tools/show_gcs/renderer/views/three3d.js`（`updateHud()`、`updateScale()`）
- Modify: `Tools/show_gcs/renderer/index.html`（`#three-scale`）
- Modify: `Tools/show_gcs/renderer/styles/components.css`
- Test: `Tools/show_gcs/test/renderer_state.test.js`

**Interfaces:**
- Consumes: 快照的 `originAmsl` / `originAmslConsistent`（Task 6 产出）、车辆 `alt`（Task 6）、`three3d.js` 的 `datumState()`（Task 4 已按此读 store）
- Produces: `state.showDatum = {amsl:number, consistent:boolean} | null`；`actions.setShowDatum(d)`；`#three-note[data-datum="known|unknown|inconsistent"]`

> 说明：Task 4 的 `fleetOriginAmsl()`/`datumState()` 已经按 `state.showDatum` 写好了，本任务只是把那个 store 字段接上并让降级**看得见**。降级提示**不能复用 `#emptystate`**——只要画出了设计点，app.js 就会把 `#emptystate` 置为 `hidden`，提示会被自己藏掉；所以要一个独立的提示元素。

- [ ] **Step 1: 写失败测试**

在 `test/renderer_state.test.js` 末尾追加：

```js
test('setShowDatum stores the datum and clears it', async () => {
    const { state, actions } = await import('../renderer/core/state.js');
    actions.setShowDatum({ amsl: 612.5, consistent: true });
    assert.deepStrictEqual(state.showDatum, { amsl: 612.5, consistent: true });
    actions.setShowDatum(null);
    assert.strictEqual(state.showDatum, null);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd Tools/show_gcs && node --test test/renderer_state.test.js`
Expected: FAIL —— `actions.setShowDatum is not a function`

- [ ] **Step 3: 加 store 字段与 action**

`renderer/core/state.js` 的 `state` 对象加一项：

```js
    showDatum: null,         // {amsl, consistent} from the snapshot (3D view)
```

`actions` 加：

```js
    // show datum: the firmware SHOW_ORIGIN_AMSL (mm -> m, null = unset) plus
    // whether every reporting vehicle agreed on it.  The 3D view must not draw
    // a height comparison when this is unset or inconsistent.
    setShowDatum(d) {
        state.showDatum = d || null;
        changed();
    },
```

- [ ] **Step 4: app.js 把快照字段写进 store**

`app.js` 的 `ipc.onSnapshot` 回调里，`actions.setVehicles(snap.vehicles);` 之后插入：

```js
    actions.setShowDatum(snap.originAmsl
        ? { amsl: snap.originAmsl,
            consistent: snap.originAmslConsistent !== false }
        : null);
```

- [ ] **Step 5: HUD 读数（两个偏差分开报）**

`#three-note` 元素与样式已在 Task 4 Step 1 建好（那里先用于无 WebGL 提示），本步只加读数逻辑。

`renderer/views/three3d.js` 加 `updateHud()` 并在 `draw()` 末尾调用（`return fleet.length + dn;` 之前）：

```js
// updateHud - two contracts in one line of HUD text.
//
// (1) 平面偏差 and 高度偏差 are reported as TWO numbers and never summed: a
//     3 m height mismatch behind a 0.2 m horizontal offset is a different
//     problem from a 3.2 m horizontal one, and a single number hides which one
//     the operator has to fix.
// (2) When no usable datum arrived the height comparison is NOT made at all,
//     and the operator is told why instead of reading a silently relative
//     picture.
function updateHud() {
    const el = document.getElementById('three-note');
    if (!el) return;
    // Same view guard updateScale() has.  draw() can still run once after the
    // operator has switched away - renderSoon() queues a rAF from an orbit,
    // hover or preset, and a rAF callback is not ordered against the viewbar
    // click that follows - and without this the note would reappear over the
    // 2D view that onLeave() had just cleared.
    if (state.view !== 'three3d') return;
    const d = datumState();
    const amsl = fleetOriginAmsl();
    el.dataset.datum = d;
    const sel = state.vehicles.find((v) => v.sysid === state.selected);
    const plan = state.showPlacementLayer && state.showPlacementLayer.on
        ? state.showPlacementLayer.plan : null;
    const entry = sel && plan
        ? [...(plan.match || []), ...(plan.overDev || [])]
            .find((e) => e.sysid === sel.sysid)
        : null;
    let text = '';
    if (sel && entry && d === 'known') {
        const dh = horizontalDeviationM(sel,
            { x: entry.siteEast, y: entry.siteNorth });
        const dv = verticalDeviationM({ z: designZFor(entry.file) }, amsl,
            sel.alt);
        text = `平面偏差 ${dh.toFixed(2)} m · 高度偏差 `
            + (dv === null ? '未知' : `${dv >= 0 ? '+' : ''}${dv.toFixed(2)} m`);
    } else if (d !== 'known' && designPoints().length > 0) {
        text = d === 'inconsistent'
            ? '高度基准各机不一致，未比较高度'
            : '未取到高度基准（SHOW_ORIGIN_AMSL），未比较高度';
    }
    el.classList.toggle('hidden', text === '');
    if (text) el.textContent = text;
}
```

把 `verticalDeviationM` 加进该文件的 `three_math.js` import 列表（Task 4 的 import 里没有它）。

- [ ] **Step 6: 比例尺（spec §3.6）**

spec 要求"比例尺只有一处、放画布左下角"。`#three-scale` 元素与样式已在 Task 4 Step 1 建好
（在那里的本步只用 `altScaleText()`，但元素一次建齐，避免两个任务各改一次同一段 HTML/CSS）。

`renderer/views/three3d.js` 加 `updateScale()`，**在 `draw()` 末尾调用**（与 `updateHud()` 一起），
不要只在 `resize()` 里调：orbit/缩放/视角预设只触发 `renderSoon() -> draw()`，只在 resize 里更新会让
读数与已经重算过的网格互相矛盾（二维那边是每帧重画的）：

```js
import { altScaleText } from './three_math.js';   // 补进 import 列表

// updateScale - the ONE scale readout for this view, bottom-left, in the same
// wording as the 2D view's (no second readout anywhere else in the chrome).
function updateScale() {
    const el = document.getElementById('three-scale');
    if (!el) return;
    const visible = glStatus === 'ok' && state.view === 'three3d';
    el.classList.toggle('hidden', !visible);
    if (!visible) return;
    const dist = camera.position.distanceTo(controls.target);
    const spanM = 2 * Math.tan(FOV * Math.PI / 360) * dist;
    const mpp = spanM / (canvas.clientHeight || 800);
    // Print the step the GRID was actually built with (scene._gridStep), not a
    // freshly derived one: after a wheel zoom the two could disagree, which is
    // the same readout-vs-screen contradiction this readout exists to avoid.
    const step = scene._gridStep || gridStepM(mpp);
    el.textContent = `1 像素 ≈ ${mpp.toFixed(2)} m · 网格 ≈ `
        + `${altScaleText(step)}`;
}
```

- [ ] **Step 7: 跑单测 + 回归**

Run:
```bash
cd Tools/show_gcs && node --test test/ 2>&1 | tail -3
WAYLAND_DISPLAY=wayland-0 /usr/bin/electron tools/ui_drive.js --no-sandbox \
  --disable-gpu --disable-dev-shm-usage --ozone-platform=wayland 2>&1 | tail -3
```
Expected: `pass 220`（219 + 本任务 1 条）；`ui_drive: 56/56 passed`

- [ ] **Step 8: 提交**

```bash
git add Tools/show_gcs/renderer/core/state.js Tools/show_gcs/renderer/app.js \
  Tools/show_gcs/renderer/index.html Tools/show_gcs/renderer/styles/components.css \
  Tools/show_gcs/renderer/views/three3d.js Tools/show_gcs/test/renderer_state.test.js
git commit -m "Tools: show_gcs consume the show datum and report a missing one"
```

---

---

## Task 9: `ui_drive` 三维断言（含负向对照）

**Files:**
- Modify: `Tools/show_gcs/tools/ui_drive.js`
- Modify: `Tools/show_gcs/README.md`
- Modify: `Tools/show_gcs/renderer/views/three3d.js`——**仅当包围球失效修复尚未在代码里**（实现时用
  `git log -S computeBoundingSphere -- renderer/views/three3d.js` 确认；计划文本里有这行不等于代码里有了）

**Interfaces:**
- Consumes: `three3d.screenPointForSysid()`、`three3d.debugState()`、`#three` 的 `dataset.threeStatus`、`#filterbar [data-view="three3d"]`

- [ ] **Step 1: 在 `ui_drive.js` 末尾的 try 块内加断言**

在 `ui_drive.js` 的 `try {` 块最后（既有 `switching back to 点阵` 之后的位置即可，但**必须在 `seedFleet(inst)` 之后**）插入：

```js
            // ---- 三维 viewMode ---------------------------------- //
            // WebGL only exists here with --enable-unsafe-swiftshader; this
            // block asserts the wiring, never pixels or frame rate.
            const now3 = Date.now();
            const M3 = inst.manager;
            // three vehicles on a 600 m datum; #1 sits 5 m above it, so the
            // height comparison has something to compare
            M3.onTelemetry(1, { lat: -35.353261, lon: 149.175230, altM: 605.0 },
                now3);
            M3.onTelemetry(2, { lat: -35.353351, lon: 149.175230 }, now3);
            M3.onTelemetry(3, { lat: -35.353261, lon: 149.175320 }, now3);
            for (const s of [1, 2, 3]) {
                M3.onParamValue(s, 'SHOW_ORIGIN_AMSL', 600000, now3);
            }
            inst.planeOrigin = { lat: -35.353261, lng: 149.175230,
                orientation: 0 };
            // a show set in the store, so the design layer and the datum
            // degradation both have something to draw
            await js(win, `(async () => {
                const { actions } = await import('./core/state.js');
                actions.setShowlib({ name: 'ui-drive', files: [
                    { name: 'show-01.show', designed: { x: 0, y: 0, z: 5 } },
                    { name: 'show-02.show', designed: { x: 0, y: 10, z: 5 } },
                    { name: 'show-03.show', designed: { x: 10, y: 0, z: 10 } },
                ] });
                return true; })()`);
            await js(win, `document.querySelector(
                '#filterbar [data-view="three3d"]').click()`);
            await waitFor(win, `document.querySelector(
                '#filterbar [data-view="three3d"]')
                .classList.contains('active')`, 3000, '3D view active');
            check('三维 view switcher appears and activates', true);
            check('the 3D canvas replaces the point canvas',
                await js(win, `!document.getElementById('three').classList
                    .contains('hidden')
                    && document.getElementById('points').classList
                    .contains('hidden')`));
            check('the 3D view reports a usable WebGL context',
                await js(win, `document.getElementById('three')
                    .dataset.threeStatus === 'ok'`),
                await js(win, `document.getElementById('three')
                    .dataset.threeStatus`));
            // environment-agnostic: passes in the swiftshader run (nothing to
            // explain) AND in the no-WebGL run (the note must say why)
            check('the 3D view either renders or explains the missing WebGL',
                await js(win, `(() => {
                    const cv = document.getElementById('three');
                    const note = document.getElementById('three-note');
                    if (cv.dataset.threeStatus === 'ok') return true;
                    return !note.classList.contains('hidden')
                        && note.dataset.datum === 'unavailable'
                        && note.textContent.includes('WebGL'); })()`));
            check('the 3D scene holds the fleet and the design points',
                await js(win, `(async () => {
                    const m = await import('./views/three3d.js');
                    const d = m.debugState();
                    return d.counts.fleet === 3 && d.counts.design === 3
                        && d.datum === 'known';
                })()`), await js(win, `(async () => {
                    const m = await import('./views/three3d.js');
                    return JSON.stringify(m.debugState()); })()`));

            // camera preset actually moves the camera (read state, not pixels)
            const before3d = await js(win, `(async () => {
                const m = await import('./views/three3d.js');
                return m.debugState().elDeg; })()`);
            await js(win, `document.querySelector(
                '.viewbar-3d [data-cam="top"]').click()`);
            const after3d = await js(win, `(async () => {
                const m = await import('./views/three3d.js');
                return m.debugState().elDeg; })()`);
            check('a 3D camera preset moves the camera',
                Math.abs(after3d - before3d) > 20,
                `el ${before3d} -> ${after3d}`);

            // picking.  Three preconditions, each of which the first draft of
            // this block got wrong: the fleet must have REACHED the renderer
            // (a projection before that is null), the camera must be framing it
            // (onEnter ran before the data arrived), and a null projection is a
            // FAIL to record - never a dereference that aborts the round.
            await waitFor(win, `(async () => {
                const m = await import('./views/three3d.js');
                return m.debugState().counts.fleet === 3; })()`, 6000,
                '3D fleet count');
            // guard the click: an unguarded querySelector().click() would throw
            // and abort the whole round if the bar were ever absent
            await js(win, `(() => {
                const b = document.querySelector('.viewbar-3d [data-cam="fit"]');
                if (b) b.click();
                return !!b; })()`);
            await sleep(250);
            const pickPoint = await js(win, `(async () => {
                const m = await import('./views/three3d.js');
                return m.screenPointForSysid(1) || null; })()`);
            check('the 3D view projects a vehicle to a screen point',
                !!pickPoint, JSON.stringify(pickPoint));
            const isModal = `!!document.querySelector('#modal-root .modal')`;
            if (pickPoint) {
                await js(win, `(() => {
                    const cv = document.getElementById('three');
                    const r = cv.getBoundingClientRect();
                    const base = { bubbles: true, button: 0,
                        clientX: r.left + ${pickPoint.x},
                        clientY: r.top + ${pickPoint.y} };
                    cv.dispatchEvent(new MouseEvent('mousedown', base));
                    cv.dispatchEvent(new MouseEvent('click', base));
                    return true; })()`);
                await waitFor(win, isModal, 4000, '3D pick opens the modal')
                    .catch(() => null);
            }
            check('clicking a 3D marker opens the vehicle modal',
                await js(win, `${textOf('#modal-root')}.includes('Unit-1')`));
            await js(win, `(async () => {
                const { actions } = await import('./core/state.js');
                actions.clearSelection(); return true; })()`);

            // datum degradation: 0 mm means "unset" and must not be drawn as
            // a sea-level origin
            for (const s of [1, 2, 3]) {
                M3.onParamValue(s, 'SHOW_ORIGIN_AMSL', 0, now3);
            }
            await sleep(400);
            check('an unset datum is reported, not silently treated as 0',
                await js(win, `(async () => {
                    const m = await import('./views/three3d.js');
                    return m.debugState().datum === 'unknown'; })()`));
            check('the degradation note is visible while the datum is unset',
                await js(win, `(() => {
                    const n = document.getElementById('three-note');
                    return !!n && !n.classList.contains('hidden')
                        && n.dataset.datum === 'unknown'
                        && n.textContent.includes('未比较高度'); })()`));
            for (const s of [1, 2, 3]) {
                M3.onParamValue(s, 'SHOW_ORIGIN_AMSL', 600000, now3);
            }
            await sleep(400);
            check('the degradation note clears once the fleet agrees on a datum',
                await js(win, `document.getElementById('three-note')
                    .classList.contains('hidden')`));
            M3.onParamValue(3, 'SHOW_ORIGIN_AMSL', 640000, now3);
            await sleep(400);
            check('a datum the fleet disagrees on is reported as inconsistent',
                await js(win, `(async () => {
                    const m = await import('./views/three3d.js');
                    return m.debugState().datum === 'inconsistent'; })()`));
            check('the note names the disagreement, not a generic failure',
                await js(win, `(() => {
                    const n = document.getElementById('three-note');
                    return !!n && !n.classList.contains('hidden')
                        && n.dataset.datum === 'inconsistent'; })()`));
            M3.onParamValue(3, 'SHOW_ORIGIN_AMSL', 600000, now3);
            await sleep(200);

            // placement layer is the SAME toggle as the 2D view
            await js(win, `(async () => {
                const { actions } = await import('./core/state.js');
                actions.setShowPlacementLayer({ on: true, plan: {
                    orientation: 0, match: [{ file: 'show-01.show', sysid: 1,
                        dev: 0.4, siteEast: 0, siteNorth: 0 }],
                    overDev: [], missingFiles: [], conflicts: [],
                    devThreshold: 1 } });
                return true; })()`);
            await sleep(300);
            check('the placement layer drives 3D lines too',
                await js(win, `(async () => {
                    const m = await import('./views/three3d.js');
                    return m.debugState().counts.lines >= 1; })()`));
            // both deviations reported as separate numbers, never summed
            await js(win, `(async () => {
                const { actions } = await import('./core/state.js');
                actions.select(1); return true; })()`);
            await sleep(300);
            check('the HUD reports the horizontal and vertical deviations apart',
                await js(win, `(() => {
                    const t = document.getElementById('three-note').textContent;
                    return t.includes('平面偏差') && t.includes('高度偏差'); })()`),
                await js(win, `document.getElementById('three-note').textContent`));
            // The CSS2D host ships hidden and, before this fix, nothing un-hid
            // it: the label objects were in the scene while the whole layer
            // stayed display:none, so none of them ever appeared.  Asserted
            // while 3D is active, where the selected vehicle's label exists.
            check('the label layer is visible while the 3D view is active',
                await js(win, `!document.getElementById('three-labels')
                    .classList.contains('hidden')`));
            await js(win, `(async () => {
                const { actions } = await import('./core/state.js');
                actions.clearSelection(); return true; })()`);
            check('clearing the placement layer clears the 3D lines',
                await js(win, `(async () => {
                    const { actions } = await import('./core/state.js');
                    actions.setShowPlacementLayer(null);
                    await new Promise((r) => setTimeout(r, 250));
                    const m = await import('./views/three3d.js');
                    return m.debugState().counts.lines === 0; })()`));

            await js(win, `document.querySelector(
                '#filterbar [data-view="plane2d"]').click()`);
            await waitFor(win, `document.querySelector(
                '#filterbar [data-view="plane2d"]')
                .classList.contains('active')`, 3000, 'back to 2D');
            check('the 3D viewbar is removed once 3D is left',
                await js(win, `!document.querySelector('.viewbar-3d')`));
            // the DOM readouts live outside the canvas registry, so nothing but
            // onLeave() hides them; a stale one lands exactly on the 2D view's
            // own scale-readout corner (the project's one-readout rule)
            check('the 3D readouts are hidden once 3D is left', await js(win,
                `['three-note', 'three-scale', 'three-labels'].every((id) =>
                    document.getElementById(id).classList.contains('hidden'))`));

```

- [ ] **Step 2: 跑新断言（本机必须带 swiftshader）**

Run:
```bash
cd Tools/show_gcs && WAYLAND_DISPLAY=wayland-0 /usr/bin/electron tools/ui_drive.js \
  --no-sandbox --disable-gpu --disable-dev-shm-usage --ozone-platform=wayland \
  --enable-unsafe-swiftshader 2>&1 | tail -12
```
Expected: 全部 PASS，末行 `ui_drive: 80/80 passed`（56 + 24 条新增）
> **修正（最终修复波，2026-09-12）**：75 → 80。本轮新增 5 条断言（全部先跑红再修绿）：
> `while 3D is active the view switcher is hit-testable`（缺陷 1 的 `elementFromPoint`
> 断言，正是它的缺失让压住切换器的三维条 shipped）、
> `a vehicle with no reported altitude is excluded, not drawn at z=0`（缺陷 2，读
> `debugState().noAlt`）、`clicking 对位 computes a plan and draws 3D placement lines`
> （缺陷 4，真实舞步集 + 真实按钮点击）、
> `the light themes re-skin the live 3D scene without a reload`（缺陷 3，读
> `debugState().theme`）、`leaving 3D unmounts the view`（缺陷 5）。实测数字见证据文档。

- [ ] **Step 3: 无 WebGL 降级路径（同一文件，不带 swiftshader）**

Run:
```bash
cd Tools/show_gcs && WAYLAND_DISPLAY=wayland-0 /usr/bin/electron tools/ui_drive.js \
  --no-sandbox --disable-gpu --disable-dev-shm-usage --ozone-platform=wayland 2>&1 | tail -6
```
Expected: 三维相关断言中 `the 3D view reports a usable WebGL context` **FAIL**（这是预期的：无 WebGL），
其余三维断言同样 FAIL 但**必须优雅失败**——不得抛异常中断整轮、不得白屏。
把这一条**预期失败**写进 README（下下步），以带 `--enable-unsafe-swiftshader` 的那一轮为准。

> **实测（最终修复波，2026-09-12）**：`ui_drive: 66/80 passed`，`grep -c '^FAIL'` = 14、
> `grep -c 'ui_drive ERROR'` = **0**（整轮跑完），退出码 1（驱动对 FAIL 的既定约定）。
> 66 = 56 条既有 + 10 条与环境无关的三维断言（三维块里不依赖真实 WebGL2 的那些）。
> **三维工具条的点击必须加守卫**（`const b = querySelector(...); if (b) b.click();`）：
> 无 WebGL 时根本没有 `.viewbar-3d`，无守卫的 `b.click()` 会以
> `Script failed to execute` 中断整轮 —— 与相机预设那几处同样的写法。

- [ ] **Step 4: 负向对照（证明断言不是空转）**

把产品代码复制到 `/tmp` 副本改坏后重跑，每改一处必须由对应断言变红：

```bash
cd /home/goalizc/ardupilot/Tools/show_gcs
cp -r . /tmp/gcs-neg && cd /tmp/gcs-neg
# (a) 只把三维画布藏起来（不要动 #points——那会让既有的点阵/marquee 断言先炸）
sed -i 's/export function onEnter() {/export function onEnter() { canvas.classList.add(\'hidden\');/' renderer/views/three3d.js
# (b) 「0 = 未设置」有**三道**独立守卫：快照 main_snapshot.js 的 `raw !== 0`、
#     three_math.js 的 `originAmslKnown`、以及 app.js 写 store 时的真值判断
#     （`snap.originAmsl ? {...} : null`）。只破一道或两道仍会得到 unknown/null、
#     断言照样绿——三道都破才会变红。
sed -i 's/raw !== 0/true/' main_snapshot.js
sed -i 's/amslM !== 0/true/' renderer/views/three_math.js
sed -i 's/actions.setShowDatum(snap.originAmsl/actions.setShowDatum({ amsl: 0, consistent: true } \&\& snap.originAmsl/' renderer/app.js
# (c) 让对位图层不驱动 3D 线 → 「the placement layer drives 3D lines」变红
sed -i 's/const plan = layer \&\& layer.on ? layer.plan : null;/const plan = null;/' renderer/views/three3d.js
WAYLAND_DISPLAY=wayland-0 /usr/bin/electron tools/ui_drive.js --no-sandbox \
  --disable-gpu --disable-dev-shm-usage --ozone-platform=wayland \
  --enable-unsafe-swiftshader 2>&1 | grep -E '^(FAIL|ui_drive)' | head
cd /home/goalizc/ardupilot && rm -rf /tmp/gcs-neg
```
Expected: 至少 3 条 FAIL（分别对应 (a)(b)(c)），证明断言真的盯着产品代码。

- [ ] **Step 5: 更新 README**

`Tools/show_gcs/README.md` 的「测试与回归」节加：

```markdown
三维视图需要 WebGL：本机（WSL，无 GPU）跑 `ui_drive` 的三维断言**必须**
加 `--enable-unsafe-swiftshader`，否则 WebGL2 不可用（属预期失败，见该节说明）。
真实使用走浏览器模式（硬件加速），性能以浏览器实测为准。
```

- [ ] **Step 6: 提交**

```bash
git add Tools/show_gcs/tools/ui_drive.js Tools/show_gcs/renderer/views/three3d.js \
  Tools/show_gcs/README.md
git commit -m "Tools: show_gcs cover the 3D view in the UI regression gate"
```

---

## Task 10: 证据文档（截图 + 真实浏览器基准）

**Files:**
- Create: `docs/superpowers/plans/2026-09-12-show-gcs-3d-view-evidence.md`（`docs:` 前缀提交）
- Create: `docs/superpowers/plans/2026-09-12-show-gcs-3d-view-evidence/`（截图）

- [ ] **Step 1: 出截图**

用 `tools/shots.js`（既有截图工具）在带 `--enable-unsafe-swiftshader` 的 Electron 下拍四张：
① 斜 45° 全队 + 设计点分层；② 俯视；③ 开启对位图层（match/overDev 配色与竖直偏差线）；
④ 基准未设置时的降级提示。存到 `docs/superpowers/plans/2026-09-12-show-gcs-3d-view-evidence/`。

- [ ] **Step 2: 真实浏览器基准**

让用户在自己的浏览器里跑（本机 SwiftShader 的数字不作数）：

```bash
node Tools/show_gcs/tools/gcs_server.js --ports 14650 --http 8787
# 浏览器打开 http://127.0.0.1:8787，切到三维，
# 用 tools/bench.js --count 1000 造 1000 架的点阵负载，
# 在控制台读 requestAnimationFrame 计数 5 秒的平均帧率
```
把数字与机器/浏览器写进证据文档，并注明**本机未测**（无 GPU）。

- [ ] **Step 3: 写证据文档并提交**

```bash
git add docs/superpowers/plans/2026-09-12-show-gcs-3d-view-evidence.md \
  docs/superpowers/plans/2026-09-12-show-gcs-3d-view-evidence/
git commit -m "docs: add the 3D view S1 evidence"
```

---

## Self-Review

**Spec coverage**

| spec 节 | 落点 |
|---|---|
| §3.1 vendor 机制 / D3 | Task 1（含裸 specifier 断言） |
| §3.2 caps 收口 | Task 3（8 处分支精确替换） |
| §3.3 three3d + three_math 分层 | Task 2、Task 4 |
| §3.4 DOM/canvas | Task 4 Step 1（`#canvases` 包裹层 + `#three`/标签层）|
| §3.5(a) 舞步 v2 + z | Task 5 |
| §3.5(b) 机队高度 | Task 6 |
| §3.5(c) 基准 SHOW_ORIGIN_AMSL | Task 7（读取）+ Task 8（消费与降级提示） |
| §3.6 相机与交互 / D10 | Task 4 Step 4-5（拾取/调度）+ Task 4 Step 5（viewbar，无框选、无表盘） |
| §3.7 偏差分离 / 图层共享 | Task 4 `updateLines` + Task 8 `updateHud`（两个数分开报）+ Task 9 的共享开关与 HUD 断言 |
| §3.8 错误与降级 | Task 3 Step 6（回退）+ Task 4 Step 2（文案）+ Task 8（可见提示）+ Task 9 Step 2-3 |
| §3.9 视觉 token | Task 4 Step 1 |
| §4.1 单测 | Task 2、5、6、7、8 |
| §4.2 ui_drive | Task 9 |
| §4.3 人工/截图证据 | Task 10 |
| §4.4 基线 | Global Constraints + Task 3 Step 5、Task 9 Step 2 |

**与 spec §3.3 的一处有意偏离（已写在 Task 4 开头，评审时请看那两条理由）**

机队主体用 `THREE.Points` 而不是 `InstancedMesh`：InstancedMesh 画的地面平面标记在侧视时会变成薄片，
而侧视恰恰是读高度分层的视角。形状（色+形双编码）改为只画在告警/选中/悬停子集上——与"标签只给子集"
同一取舍。spec §3.3 的"规模手段"一列写的是 `InstancedMesh`，**目标（单 draw call 承载千架）不变**。

**类型一致性检查**

- `three_math` 的 11 个函数在 Task 2 定义；Task 4 用 `designToScene`/`originAmslKnown`/`horizontalDeviationM`/`cameraPresets`/`sphericalToPosition`/`fitBounds`/`ndcToScreen`/`pickRadiusWorld`/`gridStepM`；Task 8 的 `updateHud` 用 `verticalDeviationM`、`updateScale` 用 `gridStepM`/`altScaleText`。名称与签名一致。
- **`verticalDeviationM` 的符号是跨任务契约**：`(amsl + designed.z) − alt`（spec §3.7），**正 = 设计点在飞机之上（飞机偏低）**。Task 8 的 HUD 直接格式化它，不得再翻符号。
- `state.showDatum` 在 Task 8 定义；Task 4 的 `fleetOriginAmsl`/`datumState` 按 `state.showDatum || null` 读取，因此 **Task 8 之前三维仍可用**（`datum === 'unknown'`，只是不比较高度）。
- `filters.js` 的 `alt → altM` 与 `telemetry.js` 产出的 `altM` 一致；快照车辆字段是 `alt`（Task 6），Task 4 的 `zOf()` 读 `v.alt`。
- `make_showset.buildShow(xe, yn, droneId, durationMs, count, opts)` 的 `opts.{version, zM}` 与 Task 5 的测试调用一致；`parseShow` 返回 `designed.{x,y,z}`，**直读文件帧**：`pos_x=东, pos_y=北, pos_z=上正`（`ShowFile.h:60-62` + `AC_ShowManager.cpp:563,572`），既不换轴也不取负。
- `loadShowset` 的 x/y 取 `show-init.json`、**z 取文件解析值**（init 里没有 z）；三维的 `designZFor` 依赖这条，Step 4b 有对应断言。
- Task 4 的 `ensureBar()/removeBar()` 用 `data-cam` 命名空间，与二维 viewbar 的 `data-act`/`data-zb` 不重叠；`.viewbar-3d` 只在三维激活期间存在，既有 `#stage .viewbar button[data-act=...]` 断言始终只匹配到二维那一个。
