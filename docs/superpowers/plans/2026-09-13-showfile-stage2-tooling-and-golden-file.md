# 舞步 v3 · 阶段 2（工具端写入/读取 + 跨语言黄金文件）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让固件之外**每一个**写/读舞步文件的地方都遵守同一份 v3 字节契约，并用一个**入库的黄金文件**把 JS / Python / C++ 三端钉在同一组字节上——这一步把 D1（SITL 回归网红）、D3（GCS 自产文件 CRC 恒 0）、D4（假 v1 兼容）三条缺陷一起关掉，并让"两侧各写一遍"这类缺陷以后必须过一次跨语言测试。

**Architecture:** 三个纯 Node 模块构成工具端的单一事实来源，全部可 `node --test` 直测：`fleet/sampler.js`（§5 的 ε 时空采样契约 + §5.3 结构约束校验）、`fleet/showfile.js`（§3 的 v3 字节契约：常量、CRC、`buildShow`）、`fleet/showlib.js`（GCS 读端：只接受 3、校验 CRC、读段表/灯光/事件/`max_dev_um`）。写入端 `tools/make_showset.js`（GCS）与 `tools/make_golden.js`（黄金文件）只调用前两个模块，不再自己拼字节。Python 侧不重复实现采样器：`Tools/autotest/show_multi/gen_show.py` 直接为它自己的测试形状采样，其**常量与 CRC 算法被 `check_golden.py` 复用**，一旦漂移就被黄金文件检查打红。C++ 侧只新增一个读黄金文件的 gtest（不改固件）。

**Tech Stack:** Node 22+（`node --test`，零构建、零依赖）、Python 3（`struct`/`math`，`AP_FLAKE8_CLEAN`）、C++ gtest（`ap_find_tests` 自动发现）、SITL autotest。

**Spec:** `docs/superpowers/specs/2026-09-13-showfile-v3-and-upload-design.md`（本计划覆盖 §3、§4、§5、§6.7 的实验、§8.4/§8.5/§8.6/§8.7）
**前置调研：** `docs/superpowers/research/2026-09-13-showfile-format.md`（D1/D3/D4 的原始证据）
**风格基准：** `docs/superpowers/plans/2026-09-13-showfile-stage0-upload-baseline.md`

## Global Constraints

**v3 文件布局（spec §3，权威，逐值照抄）**

```
绝对偏移      头内偏移   长度  字段
0..3          —          4     magic "SHOW"（不参与 CRC）
4             0          1     version = 3
5             1          1     flags（bit0 = 位置已按 ε 校验；其余保留，写 0）
6..7          2..3       2     drone_id u16
8..11         4..7       4     duration_ms u32
12..15        8..11      4     frame_count u32        ← 全部帧数
16..19        12..15     4     position_count u32
20..23        16..19     4     light_count u32
24..27        20..23     4     event_count u32
28..31        24..27     4     max_dev_um u32         ← 工具端声明的最大时空偏差（µm）
32            28         1     segment_count u8
33..35        29..31     3     reserved（写 0）
36..39        32..35     4     crc32 u32（自身不参与 CRC）
40 .. 40+12N-1  —       12N   段表（N = segment_count）
40+12N ..      —         —     事件流：frame_count 帧，按 t_ms 严格单调
```

- `HEADER_SIZE = 36`、`CRC_OFFSET = 32`、`SEGMENT_TABLE_OFFSET = 4 + HEADER_SIZE = 40`。
- **CRC**：反射多项式 `0xEDB88320`、初值 0、**无最终异或**（不是 zlib 的 `crc32`）；覆盖 **`[4,36) ∪ [40,EOF)`**——跳过 magic 与存储的 CRC 自身。绝对偏移 `36..39` 是 CRC 字段，绝对偏移 `40` 起是段表。
- **计数不变式**：`frame_count == position_count + light_count + event_count`，违反即 `BAD_FRAME_COUNT`。
- 帧类型：POSITION = 1（**17 B**：`type(1) t_ms u32 x i32 y i32 z i32`，mm，`x=东 y=北 z=上正`）；LIGHT = 2（**8 B**：`type(1) t_ms u32 r u8 g u8 b u8`，整体色、线性插值、**无 index**）；EVENT = 3（**13 B**：`type(1) t_ms u32 code u16 p1 i16 p2 i16 p3 i16`，固件与工具侧的常量名统一为 **`EVENT_ACTION`**：`EVENT_POSITION`/`EVENT_LIGHT`/`EVENT_ACTION` 一族，裸 `EVENT` 在 JS/Python 侧读起来像类别而非类型）。
- `SHOW_MAX_FRAME_SIZE = 17`。读取端不得写死帧长数字，一律走具名常量。
- 段表条目固定 **12 B**：`name[4]`（不足补 0，不依赖 NUL 终止）`| start_ms u32 | end_ms u32`。

**ε 与采样契约（spec §5）**

- 定义是**时空误差**，不是到路径的距离：`∀ t ∈ [0, duration_ms]：| P重建(t) − P设计(t) | ≤ ε`；`P重建` 为文件内位置样本的线性插值（首样本之前、末样本之后钳制）。
- 默认 **ε = 1 cm**；可调范围 **5 mm – 10 cm**（`EPS_DEFAULT_MM = 10`、`EPS_MIN_MM = 5`、`EPS_MAX_MM = 100`）。低于 ~5 mm 无意义。
- 采样算法：区间中点二分递归，最小区间 **1 ms**；在速度不连续处**强制打断点**。
- 结构约束（工具端必须保证）：位置样本 `t` **严格单调**；第一个位置样本 **`t == 0`**；最后一个位置样本 **`t >= duration_ms`**；同一 `t` 只允许一个位置样本。灯光/事件不要求在 `t == 0` 有帧。
- 导出前必须做一次全时段"重建 vs 设计"回放比对，并把实测最大偏差写进 `max_dev_um`；超限**不得静默通过**。
- §5.6 的弦高公式（工具提示用）：`Δt ≤ √(8·R·ε)/v`；本计划把这 9 个档位锁进单测。
- 本计划的三个写入端一律发**整条事件流 `t` 严格单调**的文件（§3 的"严格单调" + §6.6 的载入期校验）；即灯光/事件帧的 `t` **不与**任何位置帧重合。

**可行性门（spec §5.4(a)，逐字要求）**

- 原文：*"计算并检查：最大速度、最大向心加速度 `v²/R`、最大爬升率，与机型限制比对；**超限则拒绝导出**或给出显著警告（由工具决定呈现方式，但不得静默通过）"*。
- 三项检查：最大速度（3D `|ΔP|/Δt`）、最大向心加速度 `v²/R`（R = 三个连续**样本**的外接圆半径，见 Task 1b 的理由）、最大爬升率（`|Δz|/Δt`）。
- 限制值是**显式、可调、且有记录的默认值**（不是魔法数）：`DEFAULT_LIMITS = {maxSpeedMps: 12, maxAccelMps2: 4, maxClimbMps: 3}`，逐项理由写在 `Tools/show_gcs/fleet/feasibility.js` 的模块注释里（唯一事实来源），并可由 CLI `--max-speed-mps/--max-accel-mps2/--max-climb-mps` 按机型/场地覆盖，**每次导出都把这组限制打进日志**：
  - 12 m/s = 比固件载入期速度门 `SHOW_MAX_SPEED` 的默认 15 m/s 低 20%（spec §6.6）——工具必须在机上前拒绝；
  - 4 m/s² = 高于 spec §5.6 公布的参考表最狠一档（8 m/s、R=20 m → `v²/R` = 3.2 m/s²），保证"符合规范参考表的舞步不会被工具拒"，P7 实测后再按机型下调；
  - 3 m/s = 让最坏 3D 速度 `√(12²+3²)` = 12.37 m/s 仍低于 15 m/s 的固件门（有单测断言）。
- **默认行为是拒绝导出**（CLI 退出码 3，且**不写任何文件**）；`--force-infeasible` 只放宽工具门，必须**响亮**（stdout/stderr 的 WARNING 逐条列出违规项）**并留痕**（写入 `show-init.json` 的 `feasibility_overrides`），**没有静默通过路径**。

- ε 的可接受范围 **5 mm – 10 cm**（`EPS_MIN_MM = 5`、`EPS_MAX_MM = 100`）由 `validateEps` 强制，越界抛 `BAD_EPSILON`；Task 1 的单测覆盖范围两端，Task 1b 的单测覆盖"该错误必须能从导出路径冒出来"。

**"0 = 未设置"式的精确取值纪律**

- `flags`：只定义 bit0 = 位置已按 ε 校验；其余位保留并**写 0**。
- 头内 `29..31` reserved：**写 0**，读取端不解析、测试断言其为 0。
- `code = 0x0000` 非法（解析期拒绝）；`0x0001-0x00FF` 固件内建、`0x0100-0xFFFF` 工具扩展。
- v3 不再有 `yaw` 哨兵（偏航不控制），也不再有权重字段 `index`（灯光只有整体色）。
- `max_dev_um = 0` 是合法值（piecewise-linear 设计 + 在断点处采样时偏差确为 0），但 `flags` bit0 = 0 才是"工具未声明已校验"的可读信号；GCS 必须把它暴露出来而不是丢弃。

**黄金文件（spec §8.5，三方断言）**

- 路径：`libraries/AC_ShowManager/tests/golden/show-v3-golden.show`（**入库二进制**）。
- 冻结值：**161 字节**；`crc32 = 0x39608d6a`（十进制 `962628970`，存于绝对 `36..39`）；version 3、flags `0x01`、drone_id 7、duration 20000、`frame_count/position_count/light_count/event_count = 7/4/2/1`、`max_dev_um = 0`、`segment_count = 2`。
- 段表（绝对 40 起）：`TAKE` 0–5000、`PERF` 5000–20000。
- 位置样本（mm，`x=东 y=北 z=上正`）：`(t=0, 0,0,5000)`、`(5000, 0,0,5000)`、`(15000, 5000,0,5000)`、`(20000, 5000,5000,8000)`。
- 灯光：`(t=1000, 255,0,0)`、`(t=19000, 0,0,255)`；事件：`(t=9000, code=0x0001, p1=1, p2=0, p3=0)`。
- 三方断言同一 CRC、同一首末位置样本、同一段表名：C++ gtest（Task 6）、JS 测试（Task 7）、Python 检查（Task 8）。三端各自把上述字面值**独立写死**，不得互相 import 期望值。

**仓库规则与门禁**

- 零构建：不引打包器、**不加任何依赖**（只用 Node/Python 标准库）、零构建产物入库。
- **不改 `renderer/index.html` 的 CSP**；canvas/UI 一律取 token，**禁止散色值**（`Tools/show_gcs/DESIGN.md:8-11`）。
- 提交前缀：`Tools: show_gcs`（`Tools/show_gcs/**`）、`Tools: autotest` 或 `autotest:`（`Tools/autotest/**`）、`AC_ShowManager:`（`libraries/AC_ShowManager/**`）、`docs:`（`docs/**`）。**一次提交只碰一个子系统**，绝不混。
- 基线（2026-09-13 实测，本机当前分支）：`cd Tools/show_gcs && node --test test/` = **235 pass / 0 fail**；阶段 0 执行完后为 **239 pass / 0 fail**。另外两个门禁：`ui_drive` = **101/101**、`check_branch_conventions` = `All checks passed.`。**只增不减**：任何任务都不许让 `fail` 从 0 变正，也不许删既有用例（阶段 2 唯一的重写是 `test/showlib.test.js`，净增）。
- 每任务结束跑：`cd Tools/show_gcs && node --test test/ 2>&1 | tail -4` → `fail 0`。
- 本阶段的 `node --test` 增量：+11(T1) +8(T2) +8(T1b) +8(T3 重写净增) +7(T4) +3(T5) +5(T7) = **+50**；若阶段 0 已执行（239），阶段 2 收尾应为 **289 pass / 0 fail**。**若实测起点不同，以实测起点 + 各自增量**，不要照抄绝对数。
- Electron 门禁（本机无 GPU，必须带 swiftshader）：
  ```bash
  cd /home/goalizc/ardupilot/Tools/show_gcs && WAYLAND_DISPLAY=wayland-0 \
    /usr/bin/electron tools/ui_drive.js --no-sandbox --disable-gpu \
    --disable-dev-shm-usage --ozone-platform=wayland --enable-unsafe-swiftshader 2>&1 | tail -2
  ```
  Expected: `ui_drive: 101/101 passed`。
- SITL 相关命令必须带 `BUILDLOGS=<repo>/sitl/buildlogs`（否则 autotest 试图写工作区外的 `/home/goalizc/buildlogs` 而直接退出）：
  ```bash
  cd /home/goalizc/ardupilot && BUILDLOGS=/home/goalizc/ardupilot/sitl/buildlogs \
    Tools/autotest/autotest.py build.Copter test.Copter.test_show_trajectory
  ```
- gtest 命令必须**在仓库根目录**执行（黄金文件用仓库根相对路径打开）：
  ```bash
  cd /home/goalizc/ardupilot && ./waf --targets tests/test_show_golden && ./build/sitl/tests/test_show_golden
  ```
- 收尾跑 `python3 Tools/scripts/check_branch_conventions.py --base-branch origin/show-mode` → `All checks passed.`
- 每个任务收尾提交；**不 push、不开 PR**。

### 阶段 1 接口假设（阶段 1 在与本计划并行设计，以下名字/签名是对账项，不是可选）

本阶段的 C++ gtest（Task 6）与 SITL 夹具（Task 9）依赖阶段 1 的固件改动。执行前先与阶段 1 的实际实现核对这 6 条；不一致时改**本计划**的调用点，不改契约值：

1. `libraries/AC_ShowManager/ShowFile.h`：`FORMAT_VERSION = 3`、`HEADER_SIZE = 36`、`CRC_OFFSET = 32`、`EVENT_POSITION = 1`、`EVENT_LIGHT = 2`、`EVENT_ACTION = 3`、`SHOW_MAX_FRAME_SIZE = 17`；`struct Segment { char name[4]; uint32_t start_ms; uint32_t end_ms; }` 且 `static_assert(sizeof(Segment) == 12)`；位置帧结构体改名为 **`PositionFrame`** 且不再有 `vel_*`/`yaw_cd`：`struct PositionFrame { uint32_t t_ms; int32_t x_mm, y_mm, z_mm; }`（本计划的 JS/Python 侧一律叫"position frame"，不引用 C++ 结构体名）。
2. `ShowFileParser::parse_header(data, len)` 与 `ShowFileParser::crc_accumulate(data, len, file_offset, crc)` 保留现名（CRC 区间随 `HEADER_SIZE/CRC_OFFSET` 变为 `[4,36) ∪ [40,EOF)`）。
3. 头内计数访问器改名：`frame_count()`/`position_count()`/`light_count()`/`event_count()`（本计划的 C++ 测试**不依赖**它们，只用常量 + 原始字节读取，所以这 3 个名字即使不同也不阻塞 Task 6——但仍需阶段 1 保 `frame_count == position_count + light_count + event_count` 的不变式）。
4. 固件 STATUSTEXT 文案（阶段 1 已定稿，与 v2 **不同**）：载入成功 = **`Show loaded: %u pos, %u light, %u evt`**（例如默认夹具 3 个位置帧 + 2 个灯帧 + 0 个事件 → `Show loaded: 3 pos, 2 light, 0 evt`，32 字符，完整落在 MAVLink STATUSTEXT 的 50 字符内，可以整串断言）；其余不变：`Show light: RRGGBB`、`Show: drift exceeded`、`Show stage: <waiting|takeoff|performing|rtl|landing>`。Task 9 必须把树内 5 处等待该文案的断言全部改成新格式（见 Task 9 Step 2/3/4 的完整代码）。
5. 载入期校验会拒绝"`t` 非严格单调"与"首位置帧 `t != 0`"的文件；本阶段所有写入端因此发严格单调流（见 Global Constraints）。
6. `SHOW_CTRL_RATE`（`libraries/AC_ShowManager/AC_ShowManager.cpp:28` 的 `AP_GROUPINFO("CTRL_RATE", 1, ...)`）默认值**仍是 10**；`SHOW_MAX_SPEED` 默认 15 且与本阶段无耦合（本计划的轨迹最大隐含速度 3 m/s，不会被速度门拒绝）。

---

### Task 1: ε 采样器（`fleet/sampler.js`）

**Files:**
- Create: `Tools/show_gcs/fleet/sampler.js`
- Test: `Tools/show_gcs/test/sampler.test.js`

**Interfaces:**
- Consumes: 无（纯模块，不 require 任何东西，可在 `node --test` 直测）。
- Produces（本阶段后续所有任务与阶段 3 共用）：
  - 常量 `EPS_DEFAULT_MM = 10`、`EPS_MIN_MM = 5`、`EPS_MAX_MM = 100`、`MIN_INTERVAL_MS = 1`
  - `validateEps(epsMm) -> number`（越界/非有限抛 `Error('BAD_EPSILON')`）
  - `suggestedSampleIntervalMs(vMps, radiusM, epsMm) -> number`（ms，§5.6 弦高公式）
  - `rebuildAt(samples, tMs) -> {x,y,z}`（线性插值 + 两端钳制）
  - `checkStructure(samples, durationMs) -> {ok, reason}`，reason ∈ `NO_POSITION_SAMPLES | FIRST_SAMPLE_NOT_ZERO | POSITION_NOT_INT | POSITION_OUT_OF_RANGE | DUPLICATE_T | NOT_STRICTLY_MONOTONIC | LAST_SAMPLE_BEFORE_DURATION`
  - `measureMaxDevUm(samples, design, opts) -> number`（µm；`opts.durationMs`、`opts.stepMs`）
  - `sampleTrajectory(design, opts) -> {ok, reason, samples, maxDevUm, epsMm, breakpoints}`，`design = {durationMs, breakpoints?, at(tMs) -> {x,y,z}}`（mm，可为浮点）

- [ ] **Step 1: 写失败测试**

创建 `Tools/show_gcs/test/sampler.test.js`：

```js
// sampler - the tool-side sampling contract of show-file v3 (spec §5).
const test = require('node:test');
const assert = require('node:assert');
const {
    EPS_DEFAULT_MM, EPS_MIN_MM, EPS_MAX_MM, MIN_INTERVAL_MS,
    validateEps, suggestedSampleIntervalMs, rebuildAt, checkStructure,
    measureMaxDevUm, sampleTrajectory,
} = require('../fleet/sampler.js');

// --- design curves, all in millimetres ------------------------------- //

// a straight line at constant speed: two samples are exact
const LINE = {
    durationMs: 10000,
    breakpoints: [0, 10000],
    at: (t) => ({ x: 10000 * t / 10000, y: 0, z: 0 }),
};

// a quarter circle R = 15 m: needs subdivision
const ARC = {
    durationMs: 10000,
    breakpoints: [0, 10000],
    at: (t) => {
        const th = Math.PI / 2 * t / 10000;
        return { x: 15000 * Math.sin(th), y: 15000 * (1 - Math.cos(th)), z: 0 };
    },
};

// quadratic along a straight line: the DISTANCE to the path is 0 for the
// two-sample file, while the space-time error is metres.  This is the case
// spec §5.1 refuses to accept (formation changes are synced to music).
const QUAD = {
    durationMs: 10000,
    breakpoints: [0, 10000],
    at: (t) => { const f = t / 10000; return { x: 15000 * f * f, y: 0, z: 0 }; },
};

// a sharp corner at t = 3000: velocity is discontinuous there
const CORNER = {
    durationMs: 6000,
    breakpoints: [0, 3000, 6000],
    at: (t) => (t <= 3000
        ? { x: 3000 * t / 3000, y: 0, z: 0 }
        : { x: 3000, y: 3000 * (t - 3000) / 3000, z: 0 }),
};

// a position jump: no sample set can stay within 10 mm of it
const STEP = {
    durationMs: 10000,
    breakpoints: [0, 10000],
    at: (t) => ({ x: t < 5000 ? 0 : 1000, y: 0, z: 0 }),
};

test('validateEps accepts the documented 5 mm - 10 cm range only', () => {
    assert.strictEqual(EPS_DEFAULT_MM, 10);
    assert.strictEqual(EPS_MIN_MM, 5);
    assert.strictEqual(EPS_MAX_MM, 100);
    assert.strictEqual(MIN_INTERVAL_MS, 1);
    for (const good of [5, 10, 30, 100]) {
        assert.strictEqual(validateEps(good), good);
    }
    for (const bad of [4.9, 100.1, 0, -1, NaN, Infinity, undefined, '10 mm']) {
        assert.throws(() => validateEps(bad), /BAD_EPSILON/, String(bad));
    }
});

test('the chord-height hint reproduces the spec §5.6 table', () => {
    // eps(mm), v(m/s), R(m), expected rate in Hz to one decimal
    const table = [
        [10, 3, 15, '2.7'], [10, 5, 10, '5.6'], [10, 8, 20, '6.3'],
        [30, 3, 15, '1.6'], [30, 5, 10, '3.2'], [30, 8, 20, '3.7'],
        [100, 3, 15, '0.9'], [100, 5, 10, '1.8'], [100, 8, 20, '2.0'],
    ];
    for (const [eps, v, r, hz] of table) {
        const dt = suggestedSampleIntervalMs(v, r, eps);
        assert.strictEqual((1000 / dt).toFixed(1), hz,
            `eps=${eps}mm v=${v} R=${r}`);
    }
});

test('a straight line needs only its two end samples', () => {
    const r = sampleTrajectory(LINE);
    assert.strictEqual(r.ok, true, r.reason);
    assert.deepStrictEqual(r.samples.map((s) => s.t), [0, 10000]);
    assert.strictEqual(r.maxDevUm, 0);
});

test('a curved design is subdivided until the space-time error is within '
    + 'epsilon', () => {
    const r = sampleTrajectory(ARC);
    assert.strictEqual(r.ok, true, r.reason);
    // dyadic bisection on a quarter circle at eps = 1 cm
    assert.strictEqual(r.samples.length, 33);
    assert.strictEqual(r.maxDevUm, 4908);
    assert.ok(r.maxDevUm <= EPS_DEFAULT_MM * 1000);
    // the reconstruction is the aircraft's rule: interpolate between the
    // bracketing samples and clamp outside the track
    assert.deepStrictEqual(rebuildAt(r.samples, -5),
        { x: 0, y: 0, z: 0 });
    assert.deepStrictEqual(rebuildAt(r.samples, 99999),
        { x: r.samples[r.samples.length - 1].x,
          y: r.samples[r.samples.length - 1].y,
          z: r.samples[r.samples.length - 1].z });
    const mid = rebuildAt(r.samples, 156);        // halfway 0 -> 312
    assert.ok(Math.abs(mid.x - (r.samples[0].x + r.samples[1].x) / 2) < 1e-9,
        'linear interpolation at the interval midpoint: ' + mid.x);
});

test('the epsilon is space-time, not distance to the path', () => {
    const r = sampleTrajectory(QUAD);
    assert.strictEqual(r.ok, true, r.reason);
    // the two-sample file would have zero distance-to-path error, so a
    // distance-based criterion would have emitted 2 samples; the space-time
    // criterion must subdivide
    assert.ok(r.samples.length > 2, 'subdivided: ' + r.samples.length);
    assert.strictEqual(r.samples.length, 33);
    assert.ok(r.maxDevUm <= EPS_DEFAULT_MM * 1000, 'dev ' + r.maxDevUm);
    // the peak error of the reconstruction happens inside an interval, and
    // it is a real position error, not a distance to the path
    const worst = measureMaxDevUm(
        [{ t: 0, x: 0, y: 0, z: 0 }, { t: 10000, x: 15000, y: 0, z: 0 }], QUAD);
    assert.strictEqual(worst, 3750000);
});

test('a velocity discontinuity is a forced breakpoint', () => {
    const r = sampleTrajectory(CORNER);
    assert.strictEqual(r.ok, true, r.reason);
    assert.deepStrictEqual(r.samples.map((s) => s.t), [0, 3000, 6000]);
    assert.strictEqual(r.maxDevUm, 0);
    assert.deepStrictEqual(r.breakpoints, [0, 3000, 6000]);
});

test('loosening epsilon coarsens the track', () => {
    const coarse = sampleTrajectory(ARC, { epsMm: 30 });
    assert.strictEqual(coarse.samples.length, 17);
    assert.strictEqual(coarse.maxDevUm, 18297);
    const coarsest = sampleTrajectory(ARC, { epsMm: 100 });
    assert.strictEqual(coarsest.samples.length, 9);
    assert.strictEqual(coarsest.maxDevUm, 72305);
    assert.ok(coarsest.samples.length < coarse.samples.length);
});

test('a design that cannot meet epsilon is reported, never written', () => {
    const r = sampleTrajectory(STEP);
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.reason, 'EPSILON_EXCEEDED');
    assert.strictEqual(r.maxDevUm, 750000);
    // the sampler still returns the best track it could build, so the tool
    // can show the user where it is impossible
    assert.ok(r.samples.length > 2);
});

test('checkStructure enforces the four structural constraints', () => {
    const at = (t, x) => ({ t, x, y: 0, z: 0 });
    assert.deepStrictEqual(checkStructure([], 1000),
        { ok: false, reason: 'NO_POSITION_SAMPLES' });
    assert.deepStrictEqual(checkStructure([at(1, 0), at(1000, 0)], 1000),
        { ok: false, reason: 'FIRST_SAMPLE_NOT_ZERO' });
    // non-monotonic and duplicate times
    assert.deepStrictEqual(checkStructure([at(0, 0), at(900, 0), at(500, 0)], 1000),
        { ok: false, reason: 'NOT_STRICTLY_MONOTONIC' });
    assert.deepStrictEqual(checkStructure([at(0, 0), at(500, 0), at(500, 0)], 1000),
        { ok: false, reason: 'DUPLICATE_T' });
    // the tail must not stop before the show ends
    assert.deepStrictEqual(checkStructure([at(0, 0), at(900, 0)], 1000),
        { ok: false, reason: 'LAST_SAMPLE_BEFORE_DURATION' });
    // integral millimetres inside int32
    assert.deepStrictEqual(checkStructure([{ t: 0, x: 0.5, y: 0, z: 0 }], 0),
        { ok: false, reason: 'POSITION_NOT_INT' });
    assert.deepStrictEqual(
        checkStructure([{ t: 0, x: 3e9, y: 0, z: 0 }], 0),
        { ok: false, reason: 'POSITION_OUT_OF_RANGE' });
    assert.deepStrictEqual(checkStructure([at(0, 0), at(1000, 0)], 1000),
        { ok: true });
});

test('sampleTrajectory output always satisfies checkStructure', () => {
    for (const d of [LINE, ARC, QUAD, CORNER, STEP]) {
        const r = sampleTrajectory(d);
        assert.deepStrictEqual(checkStructure(r.samples, d.durationMs),
            { ok: true }, JSON.stringify(d.breakpoints));
    }
});

test('a malformed design is rejected instead of half-sampled', () => {
    assert.throws(() => sampleTrajectory(null), /NO_DESIGN_FUNCTION/);
    assert.throws(() => sampleTrajectory({ at: () => ({ x: 0, y: 0, z: 0 }) }),
        /BAD_DURATION/);
    assert.throws(() => sampleTrajectory({ durationMs: 0, at: () => ({ x: 0 }) }),
        /BAD_DURATION/);
    assert.throws(() => sampleTrajectory({
        durationMs: 1000, breakpoints: [0, 2000],
        at: () => ({ x: 0, y: 0, z: 0 }),
    }), /BAD_BREAKPOINT/);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/sampler.test.js`
Expected: FAIL —— `Cannot find module '../fleet/sampler.js'`（11 条全红）。

- [ ] **Step 3: 实现模块**

创建 `Tools/show_gcs/fleet/sampler.js`：

```js
// fleet/sampler - the tool-side sampling contract of show-file v3 (spec §5).
//
// The file stores position samples and the aircraft rebuilds the path by
// linear interpolation, so the contract is a SPACE-TIME bound:
//
//   for all t in [0, duration_ms]:  |P_rebuild(t) - P_design(t)| <= epsilon
//
// Not "distance from the rebuilt polyline to the design curve": a slow-out /
// slow-in on a straight line has zero distance-to-path error and a large
// space-time error, and formation changes are synced to music (spec §5.1).
//
// A design curve is a plain object, so this module needs neither three.js nor
// Electron and `node --test` can exercise it directly:
//
//   { durationMs: 20000,
//     breakpoints: [0, 5000, 15000, 20000],   // forced breaks (velocity jumps)
//     at(tMs) -> {x, y, z} }                  // millimetres, may be fractional
const EPS_DEFAULT_MM = 10;   // spec §5.5: 1 cm
const EPS_MIN_MM = 5;        // 5 mm: below this, 1 ms quantisation dominates
const EPS_MAX_MM = 100;      // 10 cm
const MIN_INTERVAL_MS = 1;   // spec §5.2: smallest bisection interval

// validateEps - epsilon is a millimetre count inside the documented range
function validateEps(epsMm) {
    const e = Number(epsMm);
    if (!Number.isFinite(e) || e < EPS_MIN_MM || e > EPS_MAX_MM) {
        throw new Error('BAD_EPSILON');
    }
    return e;
}

// suggestedSampleIntervalMs - spec §5.6 chord-height hint, for tool prompts
function suggestedSampleIntervalMs(vMps, radiusM, epsMm) {
    const epsM = validateEps(epsMm) / 1000;
    return 1000 * Math.sqrt(8 * radiusM * epsM) / vMps;
}

function dist3(a, b) {
    const dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z;
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function lerp3(a, b, f) {
    return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f,
             z: a.z + (b.z - a.z) * f };
}

// rebuildAt - what the aircraft does: clamp outside the track, otherwise
// linear interpolation between the bracketing samples (spec §5.1)
function rebuildAt(samples, tMs) {
    const first = samples[0];
    if (tMs <= first.t) return { x: first.x, y: first.y, z: first.z };
    const last = samples[samples.length - 1];
    if (tMs >= last.t) return { x: last.x, y: last.y, z: last.z };
    let lo = 0, hi = samples.length - 1;
    while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (samples[mid].t <= tMs) lo = mid; else hi = mid;
    }
    const a = samples[lo], b = samples[hi];
    return lerp3(a, b, (tMs - a.t) / (b.t - a.t));
}

// checkStructure - the four structural constraints of spec §5.3 (plus the
// integer-millimetre / int32 rules the file format needs).  Shared by the
// sampler, the GCS writer and the GCS reader: one implementation, so the
// three of them cannot disagree.
function checkStructure(samples, durationMs) {
    if (!Array.isArray(samples) || samples.length === 0) {
        return { ok: false, reason: 'NO_POSITION_SAMPLES' };
    }
    if (samples[0].t !== 0) {
        return { ok: false, reason: 'FIRST_SAMPLE_NOT_ZERO' };
    }
    for (let i = 0; i < samples.length; i++) {
        const s = samples[i];
        for (const k of ['t', 'x', 'y', 'z']) {
            if (!Number.isInteger(s[k])) {
                return { ok: false, reason: 'POSITION_NOT_INT' };
            }
        }
        if (Math.abs(s.x) > 2147483647 || Math.abs(s.y) > 2147483647
            || Math.abs(s.z) > 2147483647) {
            return { ok: false, reason: 'POSITION_OUT_OF_RANGE' };
        }
        if (i > 0) {
            if (s.t === samples[i - 1].t) {
                return { ok: false, reason: 'DUPLICATE_T' };
            }
            if (s.t < samples[i - 1].t) {
                return { ok: false, reason: 'NOT_STRICTLY_MONOTONIC' };
            }
        }
    }
    if (samples[samples.length - 1].t < durationMs) {
        return { ok: false, reason: 'LAST_SAMPLE_BEFORE_DURATION' };
    }
    return { ok: true };
}

// measureMaxDevUm - the §5.4 replay comparison, in micrometres.  The error of
// a linear reconstruction peaks INSIDE its intervals, so the integer-ms grid
// alone can miss it (a 1 ms interval hides its own error); the quarter,
// mid and three-quarter points of every interval are probed as well.
function measureMaxDevUm(samples, design, opts = {}) {
    const durationMs = opts.durationMs === undefined
        ? design.durationMs : opts.durationMs;
    const stepMs = opts.stepMs === undefined ? MIN_INTERVAL_MS : opts.stepMs;
    let worst = 0;
    const probe = (t) => {
        const d = dist3(rebuildAt(samples, t), design.at(t));
        if (d > worst) worst = d;
    };
    for (let t = 0; t <= durationMs; t += stepMs) probe(t);
    for (let i = 0; i + 1 < samples.length; i++) {
        const t0 = samples[i].t, t1 = samples[i + 1].t;
        probe(t0 + (t1 - t0) * 0.25);
        probe(t0 + (t1 - t0) * 0.5);
        probe(t0 + (t1 - t0) * 0.75);
    }
    return Math.round(worst * 1000);
}

// subdivide - spec §5.2 step 1: compare the linear interpolant of [t0,t1] with
// the design curve at the midpoint; recurse while the error exceeds epsilon
// and the interval is still longer than 1 ms.
function subdivide(t0, t1, design, epsMm, out) {
    if (t1 - t0 <= MIN_INTERVAL_MS) return;
    const tm = Math.floor((t0 + t1) / 2);
    if (tm <= t0 || tm >= t1) return;
    const p0 = design.at(t0), p1 = design.at(t1), pm = design.at(tm);
    const lin = lerp3(p0, p1, (tm - t0) / (t1 - t0));
    if (dist3(lin, pm) <= epsMm) return;
    subdivide(t0, tm, design, epsMm, out);
    out.push(tm);
    subdivide(tm, t1, design, epsMm, out);
}

// sampleTrajectory - the tool-side sampler.  Always returns the best track it
// could build plus the measured maximum deviation; `ok` is false only when
// that deviation still exceeds epsilon, and callers must then refuse to write
// the file (spec §5.4: never pass silently).
function sampleTrajectory(design, opts = {}) {
    if (!design || typeof design.at !== 'function') {
        throw new Error('NO_DESIGN_FUNCTION');
    }
    const durationMs = design.durationMs;
    if (!Number.isInteger(durationMs) || durationMs <= 0) {
        throw new Error('BAD_DURATION');
    }
    const epsMm = validateEps(opts.epsMm === undefined
        ? EPS_DEFAULT_MM : opts.epsMm);
    const raw = Array.isArray(design.breakpoints) ? design.breakpoints : [];
    const brk = [...new Set([0, durationMs, ...raw])].sort((a, b) => a - b);
    for (const t of brk) {
        if (!Number.isInteger(t) || t < 0 || t > durationMs) {
            throw new Error('BAD_BREAKPOINT');
        }
    }
    const ts = [0];
    for (let i = 0; i + 1 < brk.length; i++) {
        const out = [];
        subdivide(brk[i], brk[i + 1], design, epsMm, out);
        for (const t of out) ts.push(t);
        ts.push(brk[i + 1]);
    }
    const uniq = [...new Set(ts)].sort((a, b) => a - b);
    const samples = uniq.map((t) => {
        const p = design.at(t);
        return { t, x: Math.round(p.x), y: Math.round(p.y),
                 z: Math.round(p.z) };
    });
    const structure = checkStructure(samples, durationMs);
    if (!structure.ok) {
        return { ok: false, reason: structure.reason, samples, maxDevUm: 0,
                 epsMm, breakpoints: brk };
    }
    const maxDevUm = measureMaxDevUm(samples, design, { durationMs });
    const ok = maxDevUm <= epsMm * 1000;
    return { ok, reason: ok ? 'OK' : 'EPSILON_EXCEEDED', samples, maxDevUm,
             epsMm, breakpoints: brk };
}

module.exports = {
    EPS_DEFAULT_MM, EPS_MIN_MM, EPS_MAX_MM, MIN_INTERVAL_MS,
    validateEps, suggestedSampleIntervalMs, rebuildAt, checkStructure,
    measureMaxDevUm, sampleTrajectory,
};
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/sampler.test.js`
Expected: `pass 11`，`fail 0`。

- [ ] **Step 5: 跑全量单测**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/ 2>&1 | tail -4`
Expected: `pass <起点+11>`（起点 239 时为 `pass 250`），`fail 0`。

- [ ] **Step 6: 提交**

```bash
cd /home/goalizc/ardupilot
git add Tools/show_gcs/fleet/sampler.js Tools/show_gcs/test/sampler.test.js
git commit -m "Tools: show_gcs add the show-file v3 epsilon sampler"
```

---

### Task 2: v3 字节契约模块（`fleet/showfile.js`）

**Files:**
- Create: `Tools/show_gcs/fleet/showfile.js`
- Test: `Tools/show_gcs/test/showfile.test.js`

**Interfaces:**
- Consumes: Task 1 的 `checkStructure(samples, durationMs)`（`require('./sampler.js')`）。
- Produces：
  - 常量 `MAGIC`、`FORMAT_VERSION = 3`、`HEADER_SIZE = 36`、`CRC_OFFSET = 32`、`SEGMENT_TABLE_OFFSET = 40`、`SEGMENT_SIZE = 12`、`SEGMENT_NAME_LEN = 4`、`EVENT_POSITION = 1`、`EVENT_LIGHT = 2`、`EVENT_ACTION = 3`、`POS_FRAME_SIZE = 17`、`LIGHT_FRAME_SIZE = 8`、`EVENT_FRAME_SIZE = 13`、`SHOW_MAX_FRAME_SIZE = 17`、`FLAG_POSITION_VERIFIED = 0x01`、`CRC_FIELD_START = 36`、`CRC_FIELD_END = 40`
  - `crc32Show(buf) -> uint32`（覆盖 `[4,36) ∪ [40,EOF)`，init 0，无最终异或）
  - `frameSize(type) -> number`（未知类型返回 0）
  - `buildShow({droneId, durationMs, positions, lights, events, segments, flags, maxDevUm}) -> Buffer`（结构约束/时间单调/段名超长时抛 `Error(reason)`）

- [ ] **Step 1: 写失败测试**

创建 `Tools/show_gcs/test/showfile.test.js`：

```js
// showfile - the show-file v3 byte contract (spec §3).  The offsets below are
// asserted as ABSOLUTE file offsets, so a change to HEADER_SIZE/CRC_OFFSET
// cannot pass by moving both sides of a round trip together (the v2 lesson).
const test = require('node:test');
const assert = require('node:assert');
const {
    MAGIC, FORMAT_VERSION, HEADER_SIZE, CRC_OFFSET, SEGMENT_TABLE_OFFSET,
    SEGMENT_SIZE, EVENT_POSITION, EVENT_LIGHT, EVENT_ACTION, POS_FRAME_SIZE,
    LIGHT_FRAME_SIZE, EVENT_FRAME_SIZE, SHOW_MAX_FRAME_SIZE,
    FLAG_POSITION_VERIFIED, CRC_FIELD_START, frameSize, crc32Show, buildShow,
} = require('../fleet/showfile.js');

// the frozen golden content, built here so the byte offsets are independent of
// the committed binary (Task 7 compares the binary itself)
function goldenSpec() {
    return {
        droneId: 7, durationMs: 20000, flags: FLAG_POSITION_VERIFIED,
        maxDevUm: 0,
        positions: [
            { t: 0, x: 0, y: 0, z: 5000 },
            { t: 5000, x: 0, y: 0, z: 5000 },
            { t: 15000, x: 5000, y: 0, z: 5000 },
            { t: 20000, x: 5000, y: 5000, z: 8000 },
        ],
        lights: [{ t: 1000, r: 255, g: 0, b: 0 },
                 { t: 19000, r: 0, g: 0, b: 255 }],
        events: [{ t: 9000, code: 0x0001, p1: 1, p2: 0, p3: 0 }],
        segments: [{ name: 'TAKE', startMs: 0, endMs: 5000 },
                   { name: 'PERF', startMs: 5000, endMs: 20000 }],
    };
}

test('the constants pin the v3 layout', () => {
    assert.strictEqual(FORMAT_VERSION, 3);
    assert.strictEqual(HEADER_SIZE, 36);
    assert.strictEqual(CRC_OFFSET, 32);
    assert.strictEqual(SEGMENT_TABLE_OFFSET, 40);
    assert.strictEqual(CRC_FIELD_START, 36);
    assert.strictEqual(SEGMENT_SIZE, 12);
    assert.strictEqual(POS_FRAME_SIZE, 17);
    assert.strictEqual(LIGHT_FRAME_SIZE, 8);
    assert.strictEqual(EVENT_FRAME_SIZE, 13);
    assert.strictEqual(SHOW_MAX_FRAME_SIZE, POS_FRAME_SIZE);
    assert.strictEqual(frameSize(EVENT_POSITION), 17);
    assert.strictEqual(frameSize(EVENT_LIGHT), 8);
    assert.strictEqual(frameSize(EVENT_ACTION), 13);
    assert.strictEqual(frameSize(99), 0);
});

test('the header is written at the documented absolute offsets', () => {
    const buf = buildShow(goldenSpec());
    assert.strictEqual(buf.length, 161);
    assert.ok(buf.slice(0, 4).equals(MAGIC));
    assert.strictEqual(buf.readUInt8(4), 3);              // version
    assert.strictEqual(buf.readUInt8(5), 0x01);           // flags bit0
    assert.strictEqual(buf.readUInt16LE(6), 7);           // drone_id
    assert.strictEqual(buf.readUInt32LE(8), 20000);       // duration_ms
    assert.strictEqual(buf.readUInt32LE(12), 7);          // frame_count
    assert.strictEqual(buf.readUInt32LE(16), 4);          // position_count
    assert.strictEqual(buf.readUInt32LE(20), 2);          // light_count
    assert.strictEqual(buf.readUInt32LE(24), 1);          // event_count
    assert.strictEqual(buf.readUInt32LE(28), 0);          // max_dev_um
    assert.strictEqual(buf.readUInt8(32), 2);             // segment_count
    assert.deepStrictEqual([buf[33], buf[34], buf[35]], [0, 0, 0]);
});

test('the crc32 covers the header and the stream but not the magic or the '
    + 'stored field', () => {
    const buf = buildShow(goldenSpec());
    const stored = buf.readUInt32LE(CRC_FIELD_START);
    assert.notStrictEqual(stored, 0, 'D3: a tool-made file must not store 0');
    assert.strictEqual(stored, 0x39608d6a);
    assert.strictEqual(stored, crc32Show(buf));
    // changing the magic or the stored crc field must not change the value
    // the writer would compute: the span is [4,36) + [40,EOF)
    const a = Buffer.from(buf);
    a[0] = 0x58;
    a.writeUInt32LE(0xdeadbeef, CRC_FIELD_START);
    a[34] = 0x7f;               // reserved byte, inside [4,36) -> DOES count
    assert.notStrictEqual(crc32Show(a), stored);
    const b = Buffer.from(buf);
    b[0] = 0x58;
    b.writeUInt32LE(0xdeadbeef, CRC_FIELD_START);
    assert.strictEqual(crc32Show(b), stored);
});

test('the segment table starts at absolute 40 with 12-byte entries', () => {
    const buf = buildShow(goldenSpec());
    assert.strictEqual(SEGMENT_TABLE_OFFSET, 40);
    assert.strictEqual(buf.slice(40, 44).toString(), 'TAKE');
    assert.strictEqual(buf.readUInt32LE(44), 0);
    assert.strictEqual(buf.readUInt32LE(48), 5000);
    assert.strictEqual(buf.slice(52, 56).toString(), 'PERF');
    assert.strictEqual(buf.readUInt32LE(56), 5000);
    assert.strictEqual(buf.readUInt32LE(60), 20000);
});

test('frames are written at the documented sizes and offsets', () => {
    const buf = buildShow(goldenSpec());
    // the stream starts at SEGMENT_TABLE_OFFSET + 2 * 12 = 64
    const at = (o) => buf.readUInt8(o);
    assert.strictEqual(at(64), EVENT_POSITION);
    assert.strictEqual(buf.readUInt32LE(65), 0);
    assert.strictEqual(buf.readInt32LE(69), 0);
    assert.strictEqual(buf.readInt32LE(73), 0);
    assert.strictEqual(buf.readInt32LE(77), 5000);
    assert.strictEqual(at(64 + 17), EVENT_LIGHT);
    assert.strictEqual(buf.readUInt32LE(64 + 17 + 1), 1000);
    assert.strictEqual(buf.readUInt8(64 + 17 + 5), 255);
    const ev = 64 + 17 + 8 + 17;                    // after light + position
    assert.strictEqual(at(ev), EVENT_ACTION);
    assert.strictEqual(buf.readUInt32LE(ev + 1), 9000);
    assert.strictEqual(buf.readUInt16LE(ev + 5), 1);
    assert.strictEqual(buf.readInt16LE(ev + 7), 1);
    // the last frame is the last position sample
    const last = buf.length - POS_FRAME_SIZE;
    assert.strictEqual(at(last), EVENT_POSITION);
    assert.strictEqual(buf.readUInt32LE(last + 1), 20000);
    assert.strictEqual(buf.readInt32LE(last + 13), 8000);
});

test('max_dev_um and flags are written, not left at zero', () => {
    const spec = goldenSpec();
    spec.maxDevUm = 1234;
    spec.flags = FLAG_POSITION_VERIFIED;
    const buf = buildShow(spec);
    assert.strictEqual(buf.readUInt32LE(28), 1234);
    assert.strictEqual(buf.readUInt8(5), 1);
    // a file with the flag clear still carries its declared deviation
    spec.flags = 0;
    assert.strictEqual(buildShow(spec).readUInt8(5), 0);
});

test('the header counts always match the frames written', () => {
    const spec = goldenSpec();
    const buf = buildShow(spec);
    const frameCount = buf.readUInt32LE(12);
    assert.strictEqual(frameCount,
        buf.readUInt32LE(16) + buf.readUInt32LE(20) + buf.readUInt32LE(24));
    assert.strictEqual(frameCount, 7);
    // no segment table: the stream starts at 40
    const bare = buildShow({ ...spec, segments: [] });
    assert.strictEqual(bare.length, 4 + HEADER_SIZE + 97);
    assert.strictEqual(bare.readUInt8(40), EVENT_POSITION);
});

test('a structurally invalid track is refused, not truncated', () => {
    const spec = goldenSpec();
    assert.throws(() => buildShow({ ...spec, positions: [
        { t: 1, x: 0, y: 0, z: 0 }, { t: 20000, x: 0, y: 0, z: 0 }] }),
    /FIRST_SAMPLE_NOT_ZERO/);
    assert.throws(() => buildShow({ ...spec, positions: [
        { t: 0, x: 0, y: 0, z: 0 }, { t: 5000, x: 0, y: 0, z: 0 },
        { t: 500, x: 0, y: 0, z: 0 }] }), /NOT_STRICTLY_MONOTONIC/);
    assert.throws(() => buildShow({ ...spec, positions: [
        { t: 0, x: 0, y: 0, z: 0 }, { t: 5000, x: 0, y: 0, z: 0 }] }),
    /LAST_SAMPLE_BEFORE_DURATION/);
    // two frames at the same t: the whole stream must be strictly monotonic
    assert.throws(() => buildShow({ ...spec, lights: [
        { t: 0, r: 1, g: 2, b: 3 }] }), /TIME_NOT_STRICTLY_MONOTONIC/);
    assert.throws(() => buildShow({ ...spec, segments: [
        { name: 'TOOLONG', startMs: 0, endMs: 1 }] }),
    /SEGMENT_NAME_TOO_LONG/);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/showfile.test.js`
Expected: FAIL —— `Cannot find module '../fleet/showfile.js'`（9 条全红）。

- [ ] **Step 3: 实现模块**

创建 `Tools/show_gcs/fleet/showfile.js`：

```js
// fleet/showfile - the SHOW v3 byte contract, shared by the GCS writer
// (tools/make_showset.js), the golden-file generator (tools/make_golden.js)
// and the GCS reader (fleet/showlib.js).
//
// Authoritative layout:
//   docs/superpowers/specs/2026-09-13-showfile-v3-and-upload-design.md §3
// Little-endian, fixed-size integers, no padding.
//
//   absolute  header  len  field
//   0..3      -       4    magic "SHOW" (not covered by the CRC)
//   4         0       1    version = 3
//   5         1       1    flags (bit0 = positions verified against epsilon)
//   6..7      2..3    2    drone_id u16
//   8..11     4..7    4    duration_ms u32
//   12..15    8..11   4    frame_count u32
//   16..19    12..15  4    position_count u32
//   20..23    16..19  4    light_count u32
//   24..27    20..23  4    event_count u32
//   28..31    24..27  4    max_dev_um u32
//   32        28      1    segment_count u8
//   33..35    29..31  3    reserved, written 0
//   36..39    32..35  4    crc32 u32 (not covered by the CRC)
//   40..       -      12N  segment table
//   ...        -      -    event stream, t_ms strictly increasing
const { checkStructure } = require('./sampler.js');

const MAGIC = Buffer.from('SHOW');
const FORMAT_VERSION = 3;
const HEADER_SIZE = 36;
const CRC_OFFSET = 32;
const SEGMENT_TABLE_OFFSET = 4 + HEADER_SIZE;   // 40
const SEGMENT_SIZE = 12;
const SEGMENT_NAME_LEN = 4;

const EVENT_POSITION = 1;
const EVENT_LIGHT = 2;
const EVENT_ACTION = 3;
const POS_FRAME_SIZE = 17;
const LIGHT_FRAME_SIZE = 8;
const EVENT_FRAME_SIZE = 13;
const SHOW_MAX_FRAME_SIZE = 17;    // spec §3.1: the one named frame-size bound

const FLAG_POSITION_VERIFIED = 0x01;

const CRC_FIELD_START = 4 + CRC_OFFSET;          // 36
const CRC_FIELD_END = CRC_FIELD_START + 4;       // 40

// crc32Show - reflected poly 0xEDB88320, init 0, NO final xor, covering
// [4,36) + [40,EOF): every byte after the magic except the stored crc field
// itself.  The firmware uses the same rule (ShowFileParser::crc_accumulate).
function crc32Show(buf) {
    let crc = 0;
    for (let i = 0; i < buf.length; i++) {
        if (i < 4 || (i >= CRC_FIELD_START && i < CRC_FIELD_END)) continue;
        crc ^= buf[i];
        for (let b = 0; b < 8; b++) {
            crc = (crc >>> 1) ^ (0xEDB88320 & -(crc & 1));
        }
    }
    return crc >>> 0;
}

// frameSize - readers must never hard-code a frame length (spec §3.1)
function frameSize(type) {
    if (type === EVENT_POSITION) return POS_FRAME_SIZE;
    if (type === EVENT_LIGHT) return LIGHT_FRAME_SIZE;
    if (type === EVENT_ACTION) return EVENT_FRAME_SIZE;
    return 0;
}

// buildShow - serialise one v3 file.  Throws (never truncates or zero-fills)
// when the inputs violate the format: a bad file must not be written at all.
function buildShow({ droneId, durationMs, positions, lights = [], events = [],
                     segments = [], flags = 0, maxDevUm = 0 }) {
    const structure = checkStructure(positions, durationMs);
    if (!structure.ok) throw new Error(structure.reason);
    if (segments.length > 255) throw new Error('TOO_MANY_SEGMENTS');
    for (const v of [maxDevUm, ...positions.map((p) => p.t)]) {
        if (!Number.isInteger(v) || v < 0 || v > 0xffffffff) {
            throw new Error('FIELD_OUT_OF_RANGE');
        }
    }
    const frames = [];
    for (const p of positions) frames.push({ t: p.t, type: EVENT_POSITION, p });
    for (const l of lights) frames.push({ t: l.t, type: EVENT_LIGHT, p: l });
    for (const e of events) frames.push({ t: e.t, type: EVENT_ACTION, p: e });
    frames.sort((a, b) => a.t - b.t);
    for (let i = 1; i < frames.length; i++) {
        if (frames[i].t <= frames[i - 1].t) {
            throw new Error('TIME_NOT_STRICTLY_MONOTONIC');
        }
    }
    // header + segment table, at buffer offset 0 = absolute 4
    const head = Buffer.alloc(HEADER_SIZE + segments.length * SEGMENT_SIZE);
    let o = HEADER_SIZE;                 // absolute 40 = header +magic
    for (const s of segments) {
        const name = Buffer.from(String(s.name), 'utf8');
        if (name.length > SEGMENT_NAME_LEN) throw new Error('SEGMENT_NAME_TOO_LONG');
        name.copy(head, o);
        head.writeUInt32LE(s.startMs, o + 4);
        head.writeUInt32LE(s.endMs, o + 8);
        o += SEGMENT_SIZE;
    }
    const parts = [head];
    for (const f of frames) {
        if (f.type === EVENT_POSITION) {
            const b = Buffer.alloc(POS_FRAME_SIZE);
            b.writeUInt8(EVENT_POSITION, 0);
            b.writeUInt32LE(f.t, 1);
            b.writeInt32LE(f.p.x, 5);
            b.writeInt32LE(f.p.y, 9);
            b.writeInt32LE(f.p.z, 13);
            parts.push(b);
        } else if (f.type === EVENT_LIGHT) {
            const b = Buffer.alloc(LIGHT_FRAME_SIZE);
            b.writeUInt8(EVENT_LIGHT, 0);
            b.writeUInt32LE(f.t, 1);
            b.writeUInt8(f.p.r, 5);
            b.writeUInt8(f.p.g, 6);
            b.writeUInt8(f.p.b, 7);
            parts.push(b);
        } else {
            const b = Buffer.alloc(EVENT_FRAME_SIZE);
            b.writeUInt8(EVENT_ACTION, 0);
            b.writeUInt32LE(f.t, 1);
            b.writeUInt16LE(f.p.code, 5);
            b.writeInt16LE(f.p.p1, 7);
            b.writeInt16LE(f.p.p2, 9);
            b.writeInt16LE(f.p.p3, 11);
            parts.push(b);
        }
    }
    const buf = Buffer.concat([MAGIC, ...parts]);
    buf[4] = FORMAT_VERSION;
    buf[5] = flags;
    buf.writeUInt16LE(droneId, 6);
    buf.writeUInt32LE(durationMs, 8);
    buf.writeUInt32LE(frames.length, 12);
    buf.writeUInt32LE(positions.length, 16);
    buf.writeUInt32LE(lights.length, 20);
    buf.writeUInt32LE(events.length, 24);
    buf.writeUInt32LE(maxDevUm, 28);
    buf[32] = segments.length;
    // 33..35 reserved stay 0
    buf.writeUInt32LE(crc32Show(buf), CRC_FIELD_START);
    return buf;
}

module.exports = {
    MAGIC, FORMAT_VERSION, HEADER_SIZE, CRC_OFFSET, SEGMENT_TABLE_OFFSET,
    SEGMENT_SIZE, SEGMENT_NAME_LEN, EVENT_POSITION, EVENT_LIGHT, EVENT_ACTION,
    POS_FRAME_SIZE, LIGHT_FRAME_SIZE, EVENT_FRAME_SIZE, SHOW_MAX_FRAME_SIZE,
    FLAG_POSITION_VERIFIED, CRC_FIELD_START, CRC_FIELD_END, frameSize,
    crc32Show, buildShow,
};
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/showfile.test.js`
Expected: `pass 8`，`fail 0`。若 `the crc32 covers...` 失败，先确认覆盖区间是 `[4,36) ∪ [40,EOF)`（不是 `[4,32) ∪ [36,EOF)`）。

- [ ] **Step 5: 跑全量单测**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/ 2>&1 | tail -4`
Expected: `pass <起点+19>`（起点 239 时为 `pass 258`），`fail 0`。

- [ ] **Step 6: 提交**

```bash
cd /home/goalizc/ardupilot
git add Tools/show_gcs/fleet/showfile.js Tools/show_gcs/test/showfile.test.js
git commit -m "Tools: show_gcs add the show-file v3 byte contract"
```

---

### Task 1b: §5.4(a) 可行性门（`fleet/feasibility.js`）+ 导出路径

> **编号说明：** 本任务编号是 `1b` 而**不是**把后续任务重编号，这样 Task 1..10 的编号与各自的提交前缀全部不动。它在**执行顺序上位于 Task 2 之后**（它要用 Task 2 的 `buildShow` 组成"导出路径"并对其做否定对照），在文档里就放在 Task 2 与 Task 3 之间。

**Files:**
- Create: `Tools/show_gcs/fleet/feasibility.js`
- Test: `Tools/show_gcs/test/feasibility.test.js`

**Interfaces:**
- Consumes: Task 1 的 `EPS_DEFAULT_MM`/`validateEps`/`checkStructure`/`measureMaxDevUm`/`sampleTrajectory`；Task 2 的 `FLAG_POSITION_VERIFIED`/`buildShow`。外部依赖：**零**。
- Produces：
  - `DEFAULT_LIMITS = {maxSpeedMps: 12, maxAccelMps2: 4, maxClimbMps: 3}`（含逐项理由的模块注释 = 限制值的唯一事实来源；可用 CLI 覆盖，见 Task 4）
  - `KINDS = {SPEED, CENTRIPETAL, CLIMB}`
  - `validateLimits(limits) -> {maxSpeedMps, maxAccelMps2, maxClimbMps}`（缺项补默认；非有限或 ≤ 0 抛 `BAD_LIMIT:<key>`）
  - `checkFeasibility(samples, limits) -> {ok, worst, violations, limits}`，`worst = {kind, tMs, value, limit} | null`（按 `value/limit` 比值取最严重的一项）；`samples` 为 mm 的 `[{t,x,y,z}]`；不足 2 点抛 `NO_TRACK`
  - `describeViolation(v) -> string`（`"SPEED 20.00 > limit 12 at t=7500ms"`；CLI 与留痕都用它）
  - `exportTrack({design, samples?, droneId, epsMm?, limits, force?, segments?, lights?, events?, flags?}) -> {ok:true, bytes, maxDevUm, feasibility, forced, violations} | {ok:false, refused:'SAMPLING'|'INFEASIBLE', reason?|message?, maxDevUm?, worst?, violations?}`（**工具端唯一导出路径**：ε/结构 → §5.4(b) 回放比对 → §5.4(a) 门 → 才 build 字节）

- [ ] **Step 1: 写失败测试**

创建 `Tools/show_gcs/test/feasibility.test.js`：

```js
// feasibility - the §5.4(a) gate: maximum speed, maximum centripetal
// acceleration v^2/R and maximum climb rate, against explicit tunable limits.
// The last two tests drive the EXPORT PATH, not just the predicate: a gate
// that returns ok:false but still writes bytes would defeat the spec.
const test = require('node:test');
const assert = require('node:assert');
const {
    DEFAULT_LIMITS, KINDS, checkFeasibility, describeViolation, exportTrack,
    validateLimits,
} = require('../fleet/feasibility.js');
const { crc32Show } = require('../fleet/showfile.js');
const { sampleTrajectory } = require('../fleet/sampler.js');

// --- design curves, millimetres, all straight or circular ---------------- //

// 30 m/s along +east: over the 12 m/s speed limit and nothing else
const FAST = { durationMs: 1000, breakpoints: [0, 1000],
               at: (t) => ({ x: 30000 * t / 1000, y: 0, z: 0 }) };

// one full circle, R = 10 m, in 6 s -> v = 10.47 m/s (under the speed limit)
// and v^2/R = 10.96 m/s^2 (over the 4 m/s^2 centripetal limit)
const TURN = { durationMs: 6000, breakpoints: [0, 6000],
               at: (t) => { const th = 2 * Math.PI * t / 6000;
                   return { x: 10000 * Math.cos(th), y: 10000 * Math.sin(th), z: 0 }; } };

// 3.5 m/s straight up: over the 3 m/s climb limit, under the speed limit
const STEEP = { durationMs: 1000, breakpoints: [0, 1000],
                at: (t) => ({ x: 0, y: 0, z: 3500 * t / 1000 }) };

// the shape of the golden design (Task 5/6): two corners, every limit met
const CALM = {
    durationMs: 20000, breakpoints: [0, 5000, 15000, 20000],
    at(t) {
        if (t <= 5000) return { x: 0, y: 0, z: 5000 };
        if (t <= 15000) { const f = (t - 5000) / 10000;
            return { x: 5000 * f, y: 0, z: 5000 }; }
        const f = (t - 15000) / 5000;
        return { x: 5000, y: 5000 * f, z: 5000 + 3000 * f };
    },
};

test('the limits are documented defaults, explicit and tunable', () => {
    assert.deepStrictEqual(DEFAULT_LIMITS,
        { maxSpeedMps: 12, maxAccelMps2: 4, maxClimbMps: 3 });
    // a show that passes all three tool gates must also pass the firmware's
    // 3D load-time gate (SHOW_MAX_SPEED default 15 m/s, spec §6.6)
    assert.ok(Math.hypot(DEFAULT_LIMITS.maxSpeedMps, DEFAULT_LIMITS.maxClimbMps)
        < 15, 'tool gates must stay inside the firmware gate');
    // the spec's own worst reference row (8 m/s at R = 20 m -> 3.2 m/s^2,
    // spec §5.6) must not be refused by the default accel limit
    assert.ok(DEFAULT_LIMITS.maxAccelMps2 > (8 * 8) / 20);
    // missing keys fall back to the defaults, overrides win
    assert.deepStrictEqual(validateLimits({}), DEFAULT_LIMITS);
    assert.strictEqual(validateLimits({ maxSpeedMps: 5 }).maxSpeedMps, 5);
    assert.strictEqual(validateLimits({ maxSpeedMps: 5 }).maxClimbMps, 3);
    for (const bad of [{ maxSpeedMps: 0 }, { maxAccelMps2: -1 },
                       { maxClimbMps: NaN }, { maxClimbMps: 'fast' }]) {
        assert.throws(() => validateLimits(bad), /BAD_LIMIT/, JSON.stringify(bad));
    }
    assert.throws(() => checkFeasibility([{ t: 0, x: 0, y: 0, z: 0 }], {}),
        /NO_TRACK/);
});

test('a curve over the speed limit is refused at the offending time', () => {
    const samples = sampleTrajectory(FAST).samples;
    const r = checkFeasibility(samples, {});
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.worst.kind, KINDS.SPEED);
    assert.strictEqual(r.worst.tMs, 500);            // the only segment's mid
    assert.strictEqual(r.worst.value, 30);
    assert.strictEqual(r.worst.limit, 12);
    assert.strictEqual(describeViolation(r.worst),
        'SPEED 30.00 > limit 12 at t=500ms');
    assert.strictEqual(r.violations.length, 1);
});

test('a tight arc at speed is refused on v^2/R', () => {
    const samples = sampleTrajectory(TURN).samples;
    const r = checkFeasibility(samples, {});
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.worst.kind, KINDS.CENTRIPETAL);
    assert.ok(r.worst.value > DEFAULT_LIMITS.maxAccelMps2,
        'accel ' + r.worst.value);
    // the straight-line checks must NOT have tripped: this test is about the
    // curvature check, so no SPEED or CLIMB violation may be present
    assert.deepStrictEqual([...new Set(r.violations.map((v) => v.kind))],
        [KINDS.CENTRIPETAL]);
    // the peak is an interior vertex, not an endpoint artefact
    assert.ok(r.worst.tMs > 0 && r.worst.tMs < TURN.durationMs,
        'tMs ' + r.worst.tMs);
});

test('a steep climb is refused on the climb rate', () => {
    const samples = sampleTrajectory(STEEP).samples;
    const r = checkFeasibility(samples, {});
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.worst.kind, KINDS.CLIMB);
    assert.strictEqual(r.worst.tMs, 500);
    assert.strictEqual(r.worst.value, 3.5);
    assert.strictEqual(r.violations.length, 1);
});

test('a curve inside every limit is accepted', () => {
    const r = checkFeasibility(sampleTrajectory(CALM).samples, {});
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.worst, null);
    assert.deepStrictEqual(r.violations, []);
    // collinear / repeated samples must not fabricate curvature (R -> inf)
    const flat = checkFeasibility([
        { t: 0, x: 0, y: 0, z: 0 },
        { t: 1000, x: 1000, y: 0, z: 0 },
        { t: 2000, x: 2000, y: 0, z: 0 },
    ], {});
    assert.strictEqual(flat.ok, true);
    const degenerate = checkFeasibility([
        { t: 0, x: 0, y: 0, z: 0 },
        { t: 1000, x: 0, y: 0, z: 0 },
        { t: 2000, x: 0, y: 0, z: 0 },
    ], {});
    assert.strictEqual(degenerate.ok, true);
});

// --- the export path, negative control ---------------------------------- //

test('the export path refuses instead of writing bytes', () => {
    const r = exportTrack({ design: FAST, droneId: 1, epsMm: 10, limits: {} });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.refused, 'INFEASIBLE');
    assert.strictEqual(r.bytes, undefined, 'a refused export must not carry bytes');
    assert.strictEqual(r.worst.kind, KINDS.SPEED);
    assert.match(r.message, /^SPEED 30\.00 > limit 12 at t=500ms$/);
    // and a feasible design does produce bytes
    const good = exportTrack({ design: CALM, droneId: 7, epsMm: 10, limits: {},
                               segments: [{ name: 'PERF', startMs: 0, endMs: 20000 }] });
    assert.strictEqual(good.ok, true);
    assert.ok(Buffer.isBuffer(good.bytes));
    assert.strictEqual(good.bytes.readUInt32LE(36), crc32Show(good.bytes));
    assert.strictEqual(good.forced, false);
    assert.strictEqual(good.maxDevUm, 0);
});

test('the forced override stays loud: bytes plus the violation list', () => {
    const r = exportTrack({ design: FAST, droneId: 1, epsMm: 10, limits: {},
                            force: true });
    assert.strictEqual(r.ok, true);
    assert.ok(Buffer.isBuffer(r.bytes));
    assert.strictEqual(r.forced, true);
    assert.deepStrictEqual(r.violations.map((v) => [v.kind, v.tMs, v.value]),
        [[KINDS.SPEED, 500, 30]],
        'the caller needs the full list to print and to record');
});

test('the export path enforces the epsilon range of spec §5.5', () => {
    for (const eps of [4.9, 100.1, 0]) {
        assert.throws(() => exportTrack({ design: CALM, droneId: 1, epsMm: eps,
                                          limits: {} }), /BAD_EPSILON/);
    }
    // a design the sampler cannot meet is refused, never truncated
    const STEP = { durationMs: 10000, breakpoints: [0, 10000],
                   at: (t) => ({ x: t < 5000 ? 0 : 1000, y: 0, z: 0 }) };
    const r = exportTrack({ design: STEP, droneId: 1, epsMm: 10, limits: {} });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.refused, 'SAMPLING');
    assert.strictEqual(r.reason, 'EPSILON_EXCEEDED');
    assert.strictEqual(r.bytes, undefined);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/feasibility.test.js`
Expected: FAIL —— `Cannot find module '../fleet/feasibility.js'`（9 条全红）。

- [ ] **Step 3: 实现模块**

创建 `Tools/show_gcs/fleet/feasibility.js`：

```js
// fleet/feasibility - the tool-side feasibility gate of spec §5.4(a):
// maximum speed, maximum centripetal acceleration v^2/R and maximum climb
// rate, compared against explicit, operator-tunable limits.  Exceeding a limit
// REFUSES THE EXPORT by default - spec §5.4: "超限则拒绝导出或给出显著警告
// ... 不得静默通过".
//
// Units: show-file positions are millimetres; this module converts to metres
// once, so speeds are m/s and accelerations are m/s^2.
//
// `checkFeasibility`/`validateLimits`/`DEFAULT_LIMITS`/`describeViolation` use
// nothing but the JS standard library (no external dependencies, either way);
// `exportTrack` is the export path and composes fleet/sampler.js and
// fleet/showfile.js, which are its only requires.
const {
    EPS_DEFAULT_MM, validateEps, checkStructure, measureMaxDevUm,
    sampleTrajectory,
} = require('./sampler.js');
const { FLAG_POSITION_VERIFIED, buildShow } = require('./showfile.js');

// The defaults are NOT the airframe's limits: they are documented, tunable
// site values, recorded here (the single source of truth for the rationale)
// and overridable per show/site on the make_showset CLI, which prints the
// values it used on every run:
//   12 m/s   = 20% under the firmware load-time speed gate SHOW_MAX_SPEED's
//              default of 15 m/s (spec §6.6) - the tool must refuse before
//              the aircraft would;
//    4 m/s^2 = above the worst row the spec itself publishes (8 m/s at
//              R = 20 m -> v^2/R = 3.2 m/s^2, spec §5.6), so a show that
//              matches the published reference table is never refused; lower
//              it per airframe after the P7 flights;
//    3 m/s   = keeps the worst-case 3D speed sqrt(12^2 + 3^2) = 12.37 m/s
//              inside the same 15 m/s gate.
const DEFAULT_LIMITS = { maxSpeedMps: 12, maxAccelMps2: 4, maxClimbMps: 3 };
const LIMIT_KEYS = ['maxSpeedMps', 'maxAccelMps2', 'maxClimbMps'];
const KINDS = { SPEED: 'SPEED', CENTRIPETAL: 'CENTRIPETAL', CLIMB: 'CLIMB' };

// validateLimits - fill the defaults, refuse anything that is not > 0
function validateLimits(limits) {
    const out = {};
    for (const k of LIMIT_KEYS) {
        const v = Number(limits && limits[k] !== undefined
            ? limits[k] : DEFAULT_LIMITS[k]);
        if (!Number.isFinite(v) || v <= 0) throw new Error('BAD_LIMIT:' + k);
        out[k] = v;
    }
    return out;
}

// checkFeasibility - the three checks of spec §5.4(a).
//
// Centripetal acceleration is v^2/R with R taken from the circumradius of
// three CONSECUTIVE SAMPLES, and the speed is the mean of those two segment
// speeds.  Why the samples and not the analytic curve: (a) the gate has to
// describe the artifact that is uploaded, which is exactly the sampled track
// the aircraft interpolates; (b) the authored curve may be an arbitrary
// parametric curve and is not differentiable at the §5.2 forced breakpoints,
// where an analytic curvature is undefined; (c) the ε sampler already
// guarantees the sample spacing that makes the three-sample circumradius
// meaningful, and it is exact when the three points lie on a circular arc,
// which is the case this check exists for.  A collinear (or repeated) triple
// has infinite R -> zero centripetal acceleration; a true 180 deg reversal is
// a velocity discontinuity (§5.2 marks it as a forced breakpoint) and is a
// documented limitation of this approximation, not a hidden pass.
//
// Each segment quantity is attributed to the segment's mid-time and each
// curvature to its middle sample time, so a refusal always names a t_ms that
// lies on the offending part of the track.
function checkFeasibility(samples, limits) {
    const lim = validateLimits(limits);
    if (!Array.isArray(samples) || samples.length < 2) {
        throw new Error('NO_TRACK');
    }
    const p = samples.map((s) => ({ t: s.t, x: s.x / 1000, y: s.y / 1000,
                                    z: s.z / 1000 }));
    const violations = [];
    const record = (kind, tMs, value, limit) => {
        if (value > limit) violations.push({ kind, tMs, value, limit });
    };
    for (let i = 0; i + 1 < p.length; i++) {
        const dt = (p[i + 1].t - p[i].t) / 1000;
        if (dt <= 0) throw new Error('BAD_TRACK_TIME');
        const dx = p[i + 1].x - p[i].x;
        const dy = p[i + 1].y - p[i].y;
        const dz = p[i + 1].z - p[i].z;
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
        const tMid = Math.round((p[i].t + p[i + 1].t) / 2);
        record(KINDS.SPEED, tMid, dist / dt, lim.maxSpeedMps);
        record(KINDS.CLIMB, tMid, Math.abs(dz) / dt, lim.maxClimbMps);
    }
    for (let j = 1; j + 1 < p.length; j++) {
        const a = p[j - 1], b = p[j], c = p[j + 1];
        const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
        const bcx = c.x - b.x, bcy = c.y - b.y, bcz = c.z - b.z;
        const lab = Math.hypot(abx, aby, abz);
        const lbc = Math.hypot(bcx, bcy, bcz);
        const lca = Math.hypot(c.x - a.x, c.y - a.y, c.z - a.z);
        // |AB x BC| = 2 * triangle area, so R = a*b*c / (2 * cross)
        const cx = aby * bcz - abz * bcy;
        const cy = abz * bcx - abx * bcz;
        const cz = abx * bcy - aby * bcx;
        const cross = Math.hypot(cx, cy, cz);
        const v1 = lab / ((b.t - a.t) / 1000);
        const v2 = lbc / ((c.t - b.t) / 1000);
        const v = 0.5 * (v1 + v2);
        const accel = cross > 1e-9
            ? (v * v) / ((lab * lbc * lca) / (2 * cross)) : 0;
        record(KINDS.CENTRIPETAL, b.t, accel, lim.maxAccelMps2);
    }
    // the most severe violation by ratio is the one a refusal names
    const ratio = (v) => v.value / v.limit;
    let worst = null;
    for (const v of violations) {
        if (worst === null || ratio(v) > ratio(worst)) worst = v;
    }
    return { ok: violations.length === 0, worst, violations, limits: lim };
}

// describeViolation - one line that names quantity, value, limit and time
function describeViolation(v) {
    return `${v.kind} ${v.value.toFixed(2)} > limit ${v.limit} at t=${v.tMs}ms`;
}

// exportTrack - THE tool-side export path: sample (or accept an explicit
// grid), validate the structure, run the §5.4(b) replay comparison, gate on
// §5.4(a), and only then build the v3 bytes.  A tripped gate returns a refusal
// object and NEVER bytes, unless `force` is set - and then `forced` and
// `violations` are returned so the caller prints them and records the trace.
function exportTrack({ design, samples, droneId, epsMm = EPS_DEFAULT_MM,
                       limits, force = false, segments = [], lights = [],
                       events = [], flags = FLAG_POSITION_VERIFIED }) {
    if (!design || typeof design.at !== 'function'
        || !Number.isInteger(design.durationMs)) {
        throw new Error('NO_DESIGN_FUNCTION');
    }
    const eps = validateEps(epsMm);          // outside 5..100 mm -> BAD_EPSILON
    let track = samples;
    let maxDevUm;
    if (track === undefined) {
        const run = sampleTrajectory(design, { epsMm: eps });
        if (!run.ok) {
            return { ok: false, refused: 'SAMPLING', reason: run.reason,
                     maxDevUm: run.maxDevUm };
        }
        track = run.samples;
        maxDevUm = run.maxDevUm;
    } else {
        const structure = checkStructure(track, design.durationMs);
        if (!structure.ok) {
            return { ok: false, refused: 'SAMPLING', reason: structure.reason };
        }
        maxDevUm = measureMaxDevUm(track, design,
                                   { durationMs: design.durationMs });
        if (maxDevUm > eps * 1000) {
            return { ok: false, refused: 'SAMPLING', reason: 'EPSILON_EXCEEDED',
                     maxDevUm };
        }
    }
    const feasibility = checkFeasibility(track, limits || {});
    if (!feasibility.ok && !force) {
        return { ok: false, refused: 'INFEASIBLE', worst: feasibility.worst,
                 violations: feasibility.violations,
                 message: describeViolation(feasibility.worst) };
    }
    const bytes = buildShow({ droneId, durationMs: design.durationMs,
                              positions: track, lights, events, segments,
                              flags, maxDevUm });
    Object.defineProperty(bytes, 'maxDevUm',
                          { value: maxDevUm, enumerable: false });
    return { ok: true, bytes, maxDevUm, feasibility, forced: !feasibility.ok,
             violations: feasibility.violations };
}

module.exports = {
    DEFAULT_LIMITS, KINDS, validateLimits, checkFeasibility, describeViolation,
    exportTrack,
};
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/feasibility.test.js`
Expected: `pass 8`，`fail 0`。若 `a tight arc at speed is refused on v^2/R` 报的是 `SPEED`，说明圆半径/时长写错（应为 R=10 m、6 s 一圈 → v≈10.47 m/s < 12）。

- [ ] **Step 5: 跑全量单测**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/ 2>&1 | tail -4`
Expected: `pass <起点+27>`（起点 239 时为 `pass 266`），`fail 0`。

- [ ] **Step 6: 提交**

```bash
cd /home/goalizc/ardupilot
git add Tools/show_gcs/fleet/feasibility.js Tools/show_gcs/test/feasibility.test.js
git commit -m "Tools: show_gcs gate show exports on speed, curvature and climb rate"
```

---

### Task 3: GCS 读端升 v3、显式拒绝 1/2（修 D4）

**Files:**
- Modify: `Tools/show_gcs/fleet/showlib.js`（整体替换）
- Test: `Tools/show_gcs/test/showlib.test.js`（整体替换）

**Interfaces:**
- Consumes: Task 2 的 `showfile.js`（常量、`crc32Show`、`frameSize`、`buildShow`）与 Task 1 的 `checkStructure`。
- Produces（`fleet/gcs_core.js:311` 的 `showlibLoadSet` 与 `renderer/**` 继续消费）：
  - `parseShow(buf) -> {ok: true, info} | {ok: false, reason}`
  - `info = {version, flags, droneId, durationMs, frameCount, positionCount, lightCount, eventCount, maxDevUm, segmentCount, segments:[{name,startMs,endMs}], positions:[{t,x,y,z}] (mm), lights:[{t,r,g,b}], events:[{t,code,p1,p2,p3}], crc, designed:{x,y,z} (metres)}`
  - `parseInit(text)`、`loadShowset(dir, {files, initText})`（签名不变；每个 file 条目新增 `maxDevUm`、`flags`、`version`）
  - reason ∈ `INVALID_MAGIC | UNSUPPORTED_VERSION | BAD_CRC | BAD_FRAME_COUNT | TRUNCATED | UNKNOWN_FRAME_TYPE | TRAILING_BYTES | NO_POSITION_FRAME | NO_POSITION_SAMPLES | FIRST_SAMPLE_NOT_ZERO | POSITION_NOT_INT | POSITION_OUT_OF_RANGE | DUPLICATE_T | NOT_STRICTLY_MONOTONIC | LAST_SAMPLE_BEFORE_DURATION`

- [ ] **Step 1: 写失败测试（整体替换 `test/showlib.test.js`）**

创建/覆盖 `Tools/show_gcs/test/showlib.test.js`：

```js
// showlib - parse show-file v3 into a GCS show library.
//
// The fixtures are built with fleet/showfile.js's writer, and every negative
// case repairs the stored crc32 after mutating the buffer: otherwise BAD_CRC
// (correctly) fires first and the test would not prove the reason it names.
const test = require('node:test');
const assert = require('node:assert');
const { parseShow, parseInit, loadShowset } = require('../fleet/showlib.js');
const {
    FORMAT_VERSION, CRC_FIELD_START, SEGMENT_TABLE_OFFSET, buildShow,
    crc32Show,
} = require('../fleet/showfile.js');

// a small v3 fixture: 4 positions, 2 lights, 1 event, 2 segments
function makeSpec() {
    return {
        droneId: 7, durationMs: 20000, flags: 1, maxDevUm: 250,
        positions: [
            { t: 0, x: -2000, y: 3000, z: 500 },
            { t: 5000, x: 0, y: 0, z: 5000 },
            { t: 15000, x: 5000, y: 0, z: 5000 },
            { t: 20000, x: 5000, y: 5000, z: 8000 },
        ],
        lights: [{ t: 1000, r: 255, g: 0, b: 0 },
                 { t: 19000, r: 0, g: 0, b: 255 }],
        events: [{ t: 9000, code: 0x0001, p1: 1, p2: 0, p3: 0 }],
        segments: [{ name: 'TAKE', startMs: 0, endMs: 5000 },
                   { name: 'PERF', startMs: 5000, endMs: 20000 }],
    };
}
const makeShow = (spec = makeSpec()) => buildShow(spec);

// repair the stored crc after a mutation so the reader reaches the check the
// test is about
function repair(buf) {
    buf.writeUInt32LE(crc32Show(buf), CRC_FIELD_START);
    return buf;
}

test('parseShow reads the v3 header, segments, frames and max_dev_um', () => {
    const r = parseShow(makeShow());
    assert.ok(r.ok, r.reason);
    assert.strictEqual(r.info.version, FORMAT_VERSION);
    assert.strictEqual(r.info.flags, 1);
    assert.strictEqual(r.info.droneId, 7);
    assert.strictEqual(r.info.durationMs, 20000);
    assert.strictEqual(r.info.frameCount, 7);
    assert.strictEqual(r.info.positionCount, 4);
    assert.strictEqual(r.info.lightCount, 2);
    assert.strictEqual(r.info.eventCount, 1);
    assert.strictEqual(r.info.maxDevUm, 250);
    assert.strictEqual(r.info.segmentCount, 2);
    assert.deepStrictEqual(r.info.segments,
        [{ name: 'TAKE', startMs: 0, endMs: 5000 },
         { name: 'PERF', startMs: 5000, endMs: 20000 }]);
    assert.deepStrictEqual(r.info.lights,
        [{ t: 1000, r: 255, g: 0, b: 0 }, { t: 19000, r: 0, g: 0, b: 255 }]);
    assert.deepStrictEqual(r.info.events,
        [{ t: 9000, code: 1, p1: 1, p2: 0, p3: 0 }]);
    // positions are the raw file millimetres; designed is metres
    assert.deepStrictEqual(r.info.positions[0], { t: 0, x: -2000, y: 3000, z: 500 });
    assert.deepStrictEqual(r.info.positions[3], { t: 20000, x: 5000, y: 5000, z: 8000 });
    assert.deepStrictEqual(r.info.designed, { x: -2, y: 3, z: 0.5 });
});

test('parseShow rejects bad magic', () => {
    const r = parseShow(Buffer.alloc(64));
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.reason, 'INVALID_MAGIC');
});

test('a version 1 file is rejected explicitly (D4)', () => {
    const buf = Buffer.from(makeShow());
    buf[4] = 1;
    const r = parseShow(buf);
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.reason, 'UNSUPPORTED_VERSION');
});

test('a version 2 file is rejected explicitly (D4)', () => {
    const buf = Buffer.from(makeShow());
    buf[4] = 2;
    const r = parseShow(buf);
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.reason, 'UNSUPPORTED_VERSION');
});

test('an unknown version is rejected', () => {
    const buf = Buffer.from(makeShow());
    buf[4] = 9;
    assert.strictEqual(parseShow(buf).reason, 'UNSUPPORTED_VERSION');
});

test('the stored crc32 is verified, not hard-coded to 0 (D3)', () => {
    const good = makeShow();
    assert.strictEqual(parseShow(good).info.crc, good.readUInt32LE(CRC_FIELD_START));
    assert.notStrictEqual(good.readUInt32LE(CRC_FIELD_START), 0);
    // a corrupted payload byte
    const flipped = Buffer.from(good);
    flipped[70] ^= 0xff;
    assert.strictEqual(parseShow(flipped).reason, 'BAD_CRC');
    // a zeroed stored crc (what the old writer produced)
    const zeroed = Buffer.from(good);
    zeroed.writeUInt32LE(0, CRC_FIELD_START);
    assert.strictEqual(parseShow(zeroed).reason, 'BAD_CRC');
});

test('a frame_count that disagrees with the counts is rejected', () => {
    const buf = Buffer.from(makeShow());
    buf.writeUInt32LE(6, 16);              // position_count 4 -> 6, so
    // frame_count(7) != 6 + 2 + 1 and the invariant is broken
    assert.strictEqual(parseShow(repair(buf)).reason, 'BAD_FRAME_COUNT');
});

test('a truncated frame is rejected', () => {
    const buf = makeShow();
    const cut = repair(Buffer.from(buf.slice(0, buf.length - 3)));
    assert.strictEqual(parseShow(cut).reason, 'TRUNCATED');
});

test('an unknown frame type is rejected', () => {
    const buf = Buffer.from(makeShow());
    buf.writeUInt8(99, SEGMENT_TABLE_OFFSET + 2 * 12);
    assert.strictEqual(parseShow(repair(buf)).reason, 'UNKNOWN_FRAME_TYPE');
});

test('trailing bytes are rejected', () => {
    const buf = Buffer.concat([makeShow(), Buffer.from([0])]);
    assert.strictEqual(parseShow(repair(buf)).reason, 'TRAILING_BYTES');
});

test('a first position sample that is not at t=0 is rejected', () => {
    const buf = Buffer.from(makeShow());
    buf.writeUInt32LE(1, SEGMENT_TABLE_OFFSET + 2 * 12 + 1);
    assert.strictEqual(parseShow(repair(buf)).reason, 'FIRST_SAMPLE_NOT_ZERO');
});

test('non-monotonic and duplicate frame times are rejected', () => {
    const dup = Buffer.from(makeShow());
    // the third position frame (at absolute 119, t=15000) -> 5000, which is
    // behind the second position frame's t
    dup.writeUInt32LE(5000, 119 + 1);
    assert.strictEqual(parseShow(repair(dup)).reason, 'NOT_STRICTLY_MONOTONIC');
    const light = Buffer.from(makeShow());
    // a light frame on the first position frame's t
    light.writeUInt32LE(0, 64 + 17 + 1);
    assert.strictEqual(parseShow(repair(light)).reason, 'NOT_STRICTLY_MONOTONIC');
});

test('a track whose last sample ends before duration_ms is rejected', () => {
    const buf = Buffer.from(makeShow());
    const last = buf.length - 17;
    buf.writeUInt32LE(19001, last + 1);
    assert.strictEqual(parseShow(repair(buf)).reason, 'LAST_SAMPLE_BEFORE_DURATION');
});

test('an unverified file parses but reports flags bit0 = 0', () => {
    const spec = makeSpec();
    spec.flags = 0;
    spec.maxDevUm = 0;
    const r = parseShow(buildShow(spec));
    assert.ok(r.ok, r.reason);
    assert.strictEqual(r.info.flags, 0);
    assert.strictEqual(r.info.maxDevUm, 0);
});

test('parseInit reads entries and originRequired', () => {
    const r = parseInit(JSON.stringify({ origin_required: true, units: 'm',
        entries: [{ file: 'a.show', x: 1, y: 2 }, { file: 'b.show', x: 3, y: -4 }] }));
    assert.strictEqual(r.originRequired, true);
    assert.strictEqual(r.entries.length, 2);
    assert.strictEqual(r.entries[0].x, 1);
});

test('loadShowset prefers show-init positions and keeps the file height', () => {
    const init = JSON.stringify({ origin_required: true, units: 'm',
        entries: [{ file: 'a.show', x: 5, y: 6 }] });
    const r = loadShowset('demo', { files: [{ name: 'a.show', buf: makeShow() }],
                                    initText: init });
    assert.ok(r.ok, r.reason);
    assert.strictEqual(r.showset.files[0].designed.x, 5);    // meta wins x
    assert.strictEqual(r.showset.files[0].designed.y, 6);    // meta wins y
    assert.strictEqual(r.showset.files[0].designed.z, 0.5);  // file wins z
    // the ready report / audit path needs these to survive the load
    assert.strictEqual(r.showset.files[0].maxDevUm, 250);
    assert.strictEqual(r.showset.files[0].flags, 1);
    assert.strictEqual(r.showset.files[0].crc, makeShow().readUInt32LE(CRC_FIELD_START));
});

test('loadShowset names the failing file and its reason', () => {
    const bad = Buffer.from(makeShow());
    bad[4] = 2;
    const r = loadShowset('demo', { files: [{ name: 'b.show', buf: bad }],
                                    initText: '' });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.reason, 'UNSUPPORTED_VERSION:b.show');
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/showlib.test.js`
Expected: FAIL —— 多数用例红；`a version 1 file is rejected explicitly (D4)` 会因为当前实现接受 v1 而报 `ok`（或 `BAD_EVENT_COUNT`），`the stored crc32 is verified` 会因为当前返回 `crc: 0` 而失败。

- [ ] **Step 3: 实现读端（整体替换 `fleet/showlib.js`）**

创建/覆盖 `Tools/show_gcs/fleet/showlib.js`：

```js
// fleet/showlib - load a show file set (firmware SHOW v3 format) into a GCS
// show library.  Pure parser, aligned with AC_ShowManager::ShowFile and with
// the shared byte contract in fleet/showfile.js.
//
// Version policy (spec §4): the GCS accepts version 3 ONLY and rejects 1 and 2
// explicitly.  v1/v2 files are not compatible (HANDOFF.md:192) and must be
// regenerated with a v3 tool - silently mis-parsing them into a wrong dance
// shape is how D4 hid for a release.
const {
    MAGIC, FORMAT_VERSION, HEADER_SIZE, SEGMENT_TABLE_OFFSET, SEGMENT_SIZE,
    SEGMENT_NAME_LEN, EVENT_POSITION, EVENT_LIGHT, EVENT_ACTION,
    CRC_FIELD_START, crc32Show, frameSize,
} = require('./showfile.js');
const { checkStructure } = require('./sampler.js');

// parseShow - parse one firmware SHOW v3 file.  Returns
//   { ok: true, info: {...} }
//   { ok: false, reason }
// `positions` are the raw file millimetres; `designed` is the design-frame C_g
// position (x=east, y=north, z=up, metres) of the show's first position frame.
function parseShow(buf) {
    if (!buf || buf.length < 4 + HEADER_SIZE
        || !buf.slice(0, 4).equals(MAGIC)) {
        return { ok: false, reason: 'INVALID_MAGIC' };
    }
    // version before crc: a v1/v2 file must say UNSUPPORTED_VERSION, not
    // BAD_CRC (its crc field is at a different offset anyway)
    const version = buf.readUInt8(4);
    if (version !== FORMAT_VERSION) {
        return { ok: false, reason: 'UNSUPPORTED_VERSION' };
    }
    const storedCrc = buf.readUInt32LE(CRC_FIELD_START);
    if (storedCrc !== crc32Show(buf)) {
        return { ok: false, reason: 'BAD_CRC' };
    }
    const flags = buf.readUInt8(5);
    const droneId = buf.readUInt16LE(6);
    const durationMs = buf.readUInt32LE(8);
    const frameCount = buf.readUInt32LE(12);
    const positionCount = buf.readUInt32LE(16);
    const lightCount = buf.readUInt32LE(20);
    const eventCount = buf.readUInt32LE(24);
    const maxDevUm = buf.readUInt32LE(28);
    const segmentCount = buf.readUInt8(32);
    if (frameCount !== positionCount + lightCount + eventCount) {
        return { ok: false, reason: 'BAD_FRAME_COUNT' };
    }
    let p = SEGMENT_TABLE_OFFSET;
    const segments = [];
    for (let i = 0; i < segmentCount; i++) {
        if (p + SEGMENT_SIZE > buf.length) {
            return { ok: false, reason: 'TRUNCATED' };
        }
        const raw = buf.slice(p, p + SEGMENT_NAME_LEN);
        const nul = raw.indexOf(0);
        segments.push({
            name: raw.slice(0, nul === -1 ? SEGMENT_NAME_LEN : nul).toString('utf8'),
            startMs: buf.readUInt32LE(p + 4),
            endMs: buf.readUInt32LE(p + 8),
        });
        p += SEGMENT_SIZE;
    }
    const positions = [], lights = [], events = [];
    let lastT = -1;
    for (let i = 0; i < frameCount; i++) {
        if (p + 1 > buf.length) return { ok: false, reason: 'TRUNCATED' };
        const type = buf.readUInt8(p);
        const size = frameSize(type);
        if (size === 0) return { ok: false, reason: 'UNKNOWN_FRAME_TYPE' };
        if (p + size > buf.length) return { ok: false, reason: 'TRUNCATED' };
        const t = buf.readUInt32LE(p + 1);
        // spec §3/§6.6: the whole stream is strictly increasing in t
        if (t <= lastT) return { ok: false, reason: 'NOT_STRICTLY_MONOTONIC' };
        lastT = t;
        if (type === EVENT_POSITION) {
            positions.push({ t, x: buf.readInt32LE(p + 5), y: buf.readInt32LE(p + 9),
                             z: buf.readInt32LE(p + 13) });
        } else if (type === EVENT_LIGHT) {
            lights.push({ t, r: buf.readUInt8(p + 5), g: buf.readUInt8(p + 6),
                          b: buf.readUInt8(p + 7) });
        } else {
            events.push({ t, code: buf.readUInt16LE(p + 5),
                          p1: buf.readInt16LE(p + 7), p2: buf.readInt16LE(p + 9),
                          p3: buf.readInt16LE(p + 11) });
        }
        p += size;
    }
    if (positions.length !== positionCount || lights.length !== lightCount
        || events.length !== eventCount) {
        return { ok: false, reason: 'BAD_FRAME_COUNT' };
    }
    // the GCS holds the whole file, so it checks the tail consistency the
    // firmware's streaming reader cannot (spec §6.6): first sample t=0,
    // strictly monotonic, last sample >= duration_ms
    const structure = checkStructure(positions, durationMs);
    if (!structure.ok) return { ok: false, reason: structure.reason };
    if (p !== buf.length) return { ok: false, reason: 'TRAILING_BYTES' };
    const d0 = positions[0];
    return {
        ok: true,
        info: {
            version, flags, droneId, durationMs, frameCount, positionCount,
            lightCount, eventCount, maxDevUm, segmentCount, segments,
            positions, lights, events, crc: storedCrc,
            designed: { x: d0.x / 1000, y: d0.y / 1000, z: d0.z / 1000 },
        },
    };
}

// parseInit - parse the show-init.json metadata.  Fields are the design
// frame C_g (x=east, y=north, metres).  Malformed -> empty, tolerated.
function parseInit(text) {
    let j;
    try { j = JSON.parse(text || '{}'); } catch (e) {
        return { originRequired: false, entries: [] };
    }
    return { originRequired: !!j.origin_required, entries: j.entries || [] };
}

// loadShowset - build a show library set from a directory's files and an
// optional init-text.  `files` = [{name, buf}].  designed positions prefer
// show-init.json; otherwise fall back to each file's first frame.
function loadShowset(dir, { files, initText }) {
    const init = parseInit(initText);
    const byFile = {};
    for (const en of init.entries) byFile[en.file] = en;
    const out = [];
    for (const f of files || []) {
        // HTTP transport sends binary as base64; Electron passes a Buffer.
        const buf = typeof f.buf === 'string' ? Buffer.from(f.buf, 'base64') : f.buf;
        const r = parseShow(buf);
        if (!r.ok) return { ok: false, reason: r.reason + ':' + f.name };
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
        out.push({ name: f.name, droneId: r.info.droneId,
                   durationMs: r.info.durationMs, designed, crc: r.info.crc,
                   // audit fields (spec §6.8): a tool that did not verify its
                   // own epsilon must be visible in the ready report
                   maxDevUm: r.info.maxDevUm, flags: r.info.flags,
                   version: r.info.version });
    }
    return { ok: true,
             showset: { name: String(dir).split(/[\\/]/).pop(), dir,
                        files: out, originRequired: init.originRequired } };
}

module.exports = { parseShow, parseInit, loadShowset, MAGIC, HEADER_SIZE };
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/showlib.test.js`
Expected: `pass 17`，`fail 0`（原文件 9 条，重写后净增 8 条）。

- [ ] **Step 5: 跑全量单测**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/ 2>&1 | tail -4`
Expected: `pass <起点+35>`（起点 239 时为 `pass 274`），`fail 0`。

- [ ] **Step 6: 提交**

```bash
cd /home/goalizc/ardupilot
git add Tools/show_gcs/fleet/showlib.js Tools/show_gcs/test/showlib.test.js
git commit -m "Tools: show_gcs read v3 show files only and verify their CRC"
```

---

### Task 4: GCS 写入端升 v3 并补 CRC（修 D3）

**Files:**
- Modify: `Tools/show_gcs/tools/make_showset.js`（整体替换）
- Test: `Tools/show_gcs/test/make_showset.test.js`（创建）
- 依赖（不改）：`Tools/show_gcs/tools/ui_drive.js:27,1108-1119` 继续 `require('./make_showset.js').buildShow(...)`，签名保持 `buildShow(xe, yn, droneId, durationMs, count, opts)`。

**Interfaces:**
- Consumes: Task 2 的 `FLAG_POSITION_VERIFIED`；Task 1 的 `EPS_DEFAULT_MM`/`validateEps`；**Task 1b 的 `DEFAULT_LIMITS`/`validateLimits`/`describeViolation`/`exportTrack`（§5.4(a) 门必须走这条导出路径，不能自己拼 `buildShow`）**。
- Produces：
  - `buildShow(xe, yn, droneId, durationMs, count, opts) -> Buffer`（v3 文件；`opts = {zM = 0, epsMm = EPS_DEFAULT_MM, limits, force}`），内部经 `exportTrack`（结构 + ε 回放 + §5.4(a) 门），返回的 buffer 上附带只读属性 `maxDevUm`；被门拒绝时**抛错**（fixture API 不吞原因）
  - `buildDriftShow(xe, yn, droneId, durationMs, driftM, opts) -> exportTrack 结果`（会动的夹具：沿东向飞 `driftM` 米再飞回；CLI 用它在不写测试文件的前提下驱动可行性门）
  - CLI：`node tools/make_showset.js [--out DIR] [--n COUNT] [--layout l|v|grid] [--alt-m METRES] [--eps-cm CM] [--track hold|drift] [--drift-m M] [--max-speed-mps M] [--max-accel-mps2 A] [--max-climb-mps C] [--force-infeasible] [--help]`
  - 退出码：`0` 成功；`2` 参数非法（ε 越界或限制 ≤ 0）；`3` **可行性拒绝**（stderr 打印 `refusing to export <file>: <describeViolation>`，**一个文件都不写**）；force 时 WARNING 到 stderr + `show-init.json.feasibility_overrides` 留痕

- [ ] **Step 1: 写失败测试**

创建 `Tools/show_gcs/test/make_showset.test.js`：

```js
// make_showset - the GCS fixture writer.  It must produce v3 bytes with a real
// crc32 (D3: the old writer zero-filled the header and the aircraft rejected
// every file the GCS made), and it must go through the §5.4(a) feasibility
// gate on the way out (the last three tests drive the REAL CLI).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { buildShow } = require('../tools/make_showset.js');
const {
    MAGIC, FORMAT_VERSION, HEADER_SIZE, SEGMENT_TABLE_OFFSET, CRC_FIELD_START,
    FLAG_POSITION_VERIFIED, crc32Show,
} = require('../fleet/showfile.js');
const { parseShow } = require('../fleet/showlib.js');

const CLI = path.join(__dirname, '..', 'tools', 'make_showset.js');

// runCli - drive the real CLI (not buildShow) and return status + streams
function runCli(args) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'showset-'));
    const r = spawnSync(process.execPath, [CLI, '--out', dir, ...args],
                        { encoding: 'utf8' });
    return { dir, status: r.status, stdout: r.stdout, stderr: r.stderr };
}

test('buildShow writes a v3 header, segments and max_dev_um', () => {
    const buf = buildShow(12, -7, 3, 30000, 8, { zM: 8 });
    assert.ok(buf.slice(0, 4).equals(MAGIC));
    assert.strictEqual(buf.readUInt8(4), FORMAT_VERSION);
    assert.strictEqual(buf.readUInt8(5), FLAG_POSITION_VERIFIED);
    assert.strictEqual(buf.readUInt16LE(6), 3);
    assert.strictEqual(buf.readUInt32LE(8), 30000);
    assert.strictEqual(buf.readUInt32LE(12), 10);   // 8 positions + 2 lights
    assert.strictEqual(buf.readUInt32LE(16), 8);
    assert.strictEqual(buf.readUInt32LE(20), 2);
    assert.strictEqual(buf.readUInt32LE(24), 0);
    // the design holds still, so the measured deviation is genuinely 0
    assert.strictEqual(buf.readUInt32LE(28), 0);
    assert.strictEqual(buf.readUInt8(32), 2);       // TAKE + HOLD
    assert.deepStrictEqual([buf[33], buf[34], buf[35]], [0, 0, 0]);
    assert.strictEqual(buf.slice(SEGMENT_TABLE_OFFSET, SEGMENT_TABLE_OFFSET + 4)
        .toString(), 'TAKE');
});

test('the crc32 is computed, and the reader verifies it (D3)', () => {
    const buf = buildShow(1.5, -2.5, 1, 5000, 4, { zM: 5 });
    const stored = buf.readUInt32LE(CRC_FIELD_START);
    assert.notStrictEqual(stored, 0, 'a GCS-made file must not store crc 0');
    assert.strictEqual(stored, crc32Show(buf));
    const r = parseShow(buf);
    assert.strictEqual(r.ok, true, r.reason);
    // the on-disk axes follow the firmware contract: pos_x = east, pos_y =
    // north, pos_z = up positive, all in millimetres
    const first = SEGMENT_TABLE_OFFSET + 2 * 12;
    assert.strictEqual(buf.readUInt8(first), 1);
    assert.strictEqual(buf.readInt32LE(first + 5), 1500);
    assert.strictEqual(buf.readInt32LE(first + 9), -2500);
    assert.strictEqual(buf.readInt32LE(first + 13), 5000);
    assert.deepStrictEqual(r.info.designed, { x: 1.5, y: -2.5, z: 5 });
});

test('a count that cannot satisfy the structural constraints is refused', () => {
    // count = 1 has no well-defined sample grid (division by count - 1) and
    // cannot span the show, so the writer refuses instead of emitting a
    // truncated or NaN-filled show
    assert.throws(() => buildShow(0, 0, 1, 30000, 1), /BAD_SAMPLE_COUNT/);
    assert.throws(() => buildShow(0, 0, 1, 30000, 0), /BAD_SAMPLE_COUNT/);
});

test('the sample grid is strictly monotonic and spans the whole show', () => {
    const buf = buildShow(0, 0, 1, 1000, 2);
    const first = SEGMENT_TABLE_OFFSET + 2 * 12;
    assert.strictEqual(buf.readUInt32LE(first + 1), 0);
    // second position frame is the last one; a light frame may sit between
    const r = parseShow(buf);
    assert.strictEqual(r.ok, true, r.reason);
    const ts = r.info.positions.map((p) => p.t);
    assert.deepStrictEqual(ts, [0, 1000]);
    assert.ok(r.info.lights.every((l, i, a) => i === 0 || l.t > a[i - 1].t));
    // the light times do not collide with the position grid
    for (const l of r.info.lights) {
        assert.ok(!ts.includes(l.t), 'light at a position time: ' + l.t);
    }
});

// --- the §5.4(a) gate must stop the EXPORT, not just return ok:false ------ //

test('the CLI refuses an infeasible show and writes nothing', () => {
    // 300 m out and back over 30 s = 20 m/s, over the 12 m/s limit
    const { dir, status, stderr } = runCli(['--n', '1', '--track', 'drift',
                                            '--drift-m', '300']);
    assert.strictEqual(status, 3, stderr);
    assert.match(stderr,
        /refusing to export show-01\.show: SPEED 20\.00 > limit 12 at t=7500ms/);
    assert.ok(!fs.existsSync(path.join(dir, 'show-01.show')),
        'a refused export must not leave a file behind');
    assert.ok(!fs.existsSync(path.join(dir, 'show-init.json')),
        'a refused export must not leave a half-written set');
    fs.rmSync(dir, { recursive: true, force: true });
});

test('the CLI exports a feasible set and prints the limits it used', () => {
    // 30 m out and back = 2 m/s, inside every default limit
    const { dir, status, stdout, stderr } = runCli(['--n', '1', '--track',
                                                    'drift', '--drift-m', '30']);
    assert.strictEqual(status, 0, stderr);
    assert.match(stdout, /limits: speed 12 m\/s, accel 4 m\/s\^2, climb 3 m\/s/);
    const buf = fs.readFileSync(path.join(dir, 'show-01.show'));
    assert.strictEqual(buf.readUInt8(4), 3);
    assert.strictEqual(buf.readUInt32LE(CRC_FIELD_START), crc32Show(buf));
    const init = JSON.parse(fs.readFileSync(path.join(dir, 'show-init.json'),
                                            'utf8'));
    assert.strictEqual(init.feasibility_overrides, undefined,
        'a feasible run records no override');
    fs.rmSync(dir, { recursive: true, force: true });
});

test('the override is loud and leaves a trace in show-init.json', () => {
    const { dir, status, stderr } = runCli(['--n', '1', '--track', 'drift',
                                            '--drift-m', '300',
                                            '--force-infeasible']);
    assert.strictEqual(status, 0, stderr);
    assert.match(stderr,
        /WARNING: show-01\.show exceeds the feasibility limits/);
    assert.match(stderr, /SPEED 20\.00 > limit 12 at t=7500ms/);
    const init = JSON.parse(fs.readFileSync(path.join(dir, 'show-init.json'),
                                            'utf8'));
    // both legs of the out-and-back are over the limit: two records, not none
    assert.deepStrictEqual(
        init.feasibility_overrides.map((v) => [v.kind, v.tMs, v.value]),
        [['SPEED', 7500, 20], ['SPEED', 22500, 20]]);
    fs.rmSync(dir, { recursive: true, force: true });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/make_showset.test.js`
Expected: FAIL —— `buildShow writes a v3 header...` 在那条断言上失败（当前树内实现写 v2），`the CLI refuses an infeasible show and writes nothing` 因为 CLI 还没有 `--track` 而以退出码 0/2 结束（断言 `status === 3` 红）。

- [ ] **Step 3: 实现写入端（整体替换 `tools/make_showset.js`，含 §5.4(a) 门与 CLI 退出码）**

创建/覆盖 `Tools/show_gcs/tools/make_showset.js`：

```js
#!/usr/bin/env node
// make_showset - generate a舞步集(show files + show-init.json) for
// testing the show-gcs dance functions (load / display / placement).
//
//   node tools/make_showset.js [--out DIR] [--n COUNT] [--layout l|v|grid]
//                              [--alt-m METRES] [--eps-cm CM]
//                              [--track hold|drift] [--drift-m M]
//                              [--max-speed-mps M] [--max-accel-mps2 A]
//                              [--max-climb-mps C] [--force-infeasible]
//
// Each show file is a v3 firmware SHOW file (magic + 36B header + segment
// table + position/light frames) with a REAL crc32 - the v2 writer zero-filled
// the header, so the aircraft rejected every file this tool made (D3).
//
// Every export goes through fleet/feasibility.js's exportTrack: the §5
// sampler's structure/epsilon result, the §5.4(b) replay comparison
// (max_dev_um) and the §5.4(a) speed / centripetal / climb gate.  A track that
// breaks a limit REFUSES THE EXPORT (exit 3, no file written) unless
// --force-infeasible is given, which is loud (WARNING per violation) and
// recorded in show-init.json - never a silent pass.
//
// The slot's x/y come from show-init.json (the design frame C_g, x=东 y=北,
// metres) and the height (up positive) lives only in the file.
const fs = require('fs');
const path = require('path');
const { FLAG_POSITION_VERIFIED } = require('../fleet/showfile.js');
const { EPS_DEFAULT_MM, validateEps } = require('../fleet/sampler.js');
const {
    DEFAULT_LIMITS, describeViolation, exportTrack, validateLimits,
} = require('../fleet/feasibility.js');

// holdDesign - the fixture design: hover at the slot for the whole show.
function holdDesign(xe, yn, zM, durationMs) {
    return {
        durationMs,
        breakpoints: [0, durationMs],
        at: () => ({ x: xe * 1000, y: yn * 1000, z: zM * 1000 }),
    };
}

// driftDesign - fly `driftM` metres east and back, holding the slot's north
// and height.  The leg speed is 2 * driftM / duration_s, so the CLI can drive
// the §5.4(a) gate deliberately (the export-refusal test does exactly that).
function driftDesign(xe, yn, zM, durationMs, driftM) {
    const half = Math.floor(durationMs / 2);
    return {
        durationMs,
        breakpoints: [0, half, durationMs],
        at(t) {
            const z = zM * 1000;
            if (t <= half) {
                return { x: (xe + driftM * (t / half)) * 1000, y: yn * 1000, z };
            }
            const f = (t - half) / (durationMs - half);
            return { x: (xe + driftM * (1 - f)) * 1000, y: yn * 1000, z };
        },
    };
}

// fixtureSegments - two meaningful segments (spec §3.2)
function fixtureSegments(durationMs) {
    return [
        { name: 'TAKE', startMs: 0, endMs: Math.floor(durationMs / 2) },
        { name: 'HOLD', startMs: Math.floor(durationMs / 2), endMs: durationMs },
    ];
}

// buildShow(pos_east_m, pos_north_m, droneId, durationMs, count, opts)
// `count` position frames on an even grid at the slot; opts =
// {zM, epsMm, limits, force}.  Returns the v3 bytes with `maxDevUm` attached;
// throws on a refusal (the CLI reports refusals, this fixture API does not
// swallow the reason).
function buildShow(xe, yn, droneId, durationMs, count, opts = {}) {
    const zM = opts.zM === undefined ? 0 : opts.zM;
    const epsMm = validateEps(opts.epsMm === undefined
        ? EPS_DEFAULT_MM : opts.epsMm);
    if (!Number.isInteger(count) || count < 2) {
        throw new Error('BAD_SAMPLE_COUNT');
    }
    const positions = [];
    for (let i = 0; i < count; i++) {
        const t = Math.round((durationMs * i) / (count - 1));
        positions.push({ t, x: Math.round(xe * 1000), y: Math.round(yn * 1000),
                         z: Math.round(zM * 1000) });
    }
    // two overall-colour light frames (v3 has no per-pixel index).  The whole
    // event stream must be strictly monotonic, so a light time that collides
    // with a position frame is nudged into the next free millisecond.
    const used = new Set(positions.map((p) => p.t));
    const free = (t) => {
        while (used.has(t)) t++;
        used.add(t);
        return t;
    };
    const lights = [
        { t: free(1), r: 255, g: 0, b: 0 },
        { t: free(durationMs - 1), r: 0, g: 255, b: 0 },
    ];
    const res = exportTrack({
        design: holdDesign(xe, yn, zM, durationMs),
        samples: positions, droneId, epsMm,
        limits: opts.limits, force: !!opts.force,
        segments: fixtureSegments(durationMs), lights,
        flags: FLAG_POSITION_VERIFIED,
    });
    if (!res.ok) {
        throw new Error(res.refused + ':' + (res.reason || res.message));
    }
    return res.bytes;
}

// buildDriftShow - the moving fixture.  Returns the whole exportTrack result
// (not bytes) so the CLI can print either the refusal message or the
// forced-override trace and record it.
function buildDriftShow(xe, yn, droneId, durationMs, driftM, opts = {}) {
    const zM = opts.zM === undefined ? 0 : opts.zM;
    const epsMm = validateEps(opts.epsMm === undefined
        ? EPS_DEFAULT_MM : opts.epsMm);
    return exportTrack({
        design: driftDesign(xe, yn, zM, durationMs, driftM),
        droneId, epsMm, limits: opts.limits, force: !!opts.force,
        segments: fixtureSegments(durationMs), lights: [],
        flags: FLAG_POSITION_VERIFIED,
    });
}

// layout positions (design frame x=东, y=北) for N drones.
function layout(n, kind) {
    const pts = [];
    for (let i = 0; i < n; i++) {
        if (kind === 'grid') {
            const col = i % 3, row = Math.floor(i / 3);
            pts.push({ x: col * 10, y: row * 10 });
        } else if (kind === 'v') {
            pts.push({ x: 0, y: i * 12 });
        } else {   // 'l' — an L formation
            // half a column on x, half up on y
            const half = (n + 1) / 2;
            if (i < Math.floor(half)) pts.push({ x: 0, y: i * 12 });
            else pts.push({ x: (i - Math.floor(half) + 1) * 12, y: 0 });
        }
    }
    return pts;
}

function main() {
    const args = process.argv.slice(2);
    const opt = (k, d) => {
        const i = args.indexOf(`--${k}`);
        return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : d;
    };
    if (args.includes('--help')) {
        console.log('usage: node tools/make_showset.js [--out DIR] [--n COUNT]');
        console.log('       [--layout l|v|grid] [--alt-m M] [--eps-cm CM]');
        console.log('       [--track hold|drift] [--drift-m M]');
        console.log('       [--max-speed-mps M] [--max-accel-mps2 A]');
        console.log('       [--max-climb-mps C] [--force-infeasible]');
        console.log(`feasibility limits default to speed ${DEFAULT_LIMITS.maxSpeedMps} m/s, `
            + `accel ${DEFAULT_LIMITS.maxAccelMps2} m/s^2, `
            + `climb ${DEFAULT_LIMITS.maxClimbMps} m/s`);
        console.log('  (spec §5.4(a); tunable per site/airframe - the rationale '
            + 'and the values live in fleet/feasibility.js)');
        return;
    }
    const out = opt('out', 'build/showset');
    const n = Number(opt('n', 3));
    const kind = opt('layout', 'l');
    const track = opt('track', 'hold');
    const driftM = Number(opt('drift-m', 0));
    const durationMs = 30000;
    const altM = Number(opt('alt-m', 0));
    // epsilon in cm on the command line, millimetres internally (spec §5.5:
    // default 1 cm, range 0.5 - 10 cm)
    const epsCm = Number(opt('eps-cm', 1));
    let epsMm;
    try {
        epsMm = validateEps(epsCm * 10);
    } catch (e) {
        console.error(`invalid --eps-cm ${epsCm}: epsilon must be `
            + '0.5 - 10 cm (spec §5.5)');
        process.exit(2);
    }
    // §5.4(a) limits: explicit and tunable, printed on every run so the log
    // always records what the export was judged against
    let limits;
    try {
        limits = validateLimits({
            maxSpeedMps: Number(opt('max-speed-mps', DEFAULT_LIMITS.maxSpeedMps)),
            maxAccelMps2: Number(opt('max-accel-mps2', DEFAULT_LIMITS.maxAccelMps2)),
            maxClimbMps: Number(opt('max-climb-mps', DEFAULT_LIMITS.maxClimbMps)),
        });
    } catch (e) {
        console.error(`invalid feasibility limit (${e.message}): all three `
            + 'must be > 0');
        process.exit(2);
    }
    const force = args.includes('--force-infeasible');
    if (track !== 'hold' && track !== 'drift') {
        console.error(`unknown --track ${track} (want hold|drift)`);
        process.exit(2);
    }
    console.log(`limits: speed ${limits.maxSpeedMps} m/s, `
        + `accel ${limits.maxAccelMps2} m/s^2, climb ${limits.maxClimbMps} m/s `
        + '(spec §5.4(a), tunable per site)');
    const pts = layout(n, kind);
    const entries = [], buffers = [], overrides = [];
    for (let i = 0; i < n; i++) {
        const name = `show-${String(i + 1).padStart(2, '0')}.show`;
        const p = pts[i];
        let res;
        if (track === 'drift') {
            res = buildDriftShow(p.x, p.y, i + 1, durationMs, driftM,
                                 { zM: altM, epsMm, limits, force });
        } else {
            try {
                res = { ok: true, bytes: buildShow(p.x, p.y, i + 1, durationMs, 8,
                                                   { zM: altM, epsMm, limits,
                                                     force }) };
            } catch (e) {
                res = { ok: false, message: e.message };
            }
        }
        if (!res.ok) {
            console.error(`refusing to export ${name}: `
                + `${res.message || res.reason || res.refused}`);
            process.exit(3);
        }
        if (res.forced) {
            console.warn(`WARNING: ${name} exceeds the feasibility limits and `
                + 'was exported because --force-infeasible was given:');
            for (const v of res.violations) {
                console.warn(`  ${describeViolation(v)}`);
                overrides.push({ file: name, ...v });
            }
        }
        buffers.push({ name, buf: res.bytes });
        entries.push({ file: name, x: p.x, y: p.y });
        console.log(`  ${name}: ${res.bytes.length} B, CRC ok, `
            + `max_dev ${res.bytes.maxDevUm} um`);
    }
    // write only after every drone exported: a refusal leaves no partial set
    fs.mkdirSync(out, { recursive: true });
    for (const b of buffers) {
        fs.writeFileSync(path.join(out, b.name), b.buf);
    }
    const init = { origin_required: true, units: 'm', entries };
    if (overrides.length) init.feasibility_overrides = overrides;
    fs.writeFileSync(path.join(out, 'show-init.json'),
        JSON.stringify(init, null, 2) + '\n');
    console.log(`wrote ${n} show files (v3, eps ${epsCm} cm, track ${track}) `
        + `+ show-init.json to ${out}`);
    console.log(`layout=${kind} origin_required=${init.origin_required}`);
    for (const e of entries) {
        console.log(`  ${e.file}: designed (x=${e.x}, y=${e.y})`);
    }
}

// Only run the CLI when invoked directly: the parser unit tests and ui_drive
// require() buildShow, and an unguarded main() made that require write files.
if (require.main === module) main();

module.exports = { buildShow, buildDriftShow, holdDesign, driftDesign };
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/make_showset.test.js`
Expected: `pass 7`，`fail 0`（4 条 fixture/字节用例 + 3 条驱动真 CLI 的可行性门用例）。

- [ ] **Step 5: 跑全量单测 + Electron 门禁（writer 的唯一外部消费者是 `ui_drive.js`）**

Run:
```bash
cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/ 2>&1 | tail -4
WAYLAND_DISPLAY=wayland-0 /usr/bin/electron tools/ui_drive.js --no-sandbox \
  --disable-gpu --disable-dev-shm-usage --ozone-platform=wayland \
  --enable-unsafe-swiftshader 2>&1 | tail -2
```
Expected: `pass <起点+42>`（起点 239 时为 `pass 281`），`fail 0`；`ui_drive: 101/101 passed`（`ui_drive.js` 用 `buildShow(0,0,1,30000,8,{zM:5})` 造的三份 v3 文件必须仍能被 `loadShowset` 解析，这正是"读端只收 v3 + 写端发 v3 + 悬停设计天然过可行性门"的端到端证据）。

- [ ] **Step 6: 提交**

```bash
cd /home/goalizc/ardupilot
git add Tools/show_gcs/tools/make_showset.js Tools/show_gcs/test/make_showset.test.js
git commit -m "Tools: show_gcs write v3 files with a real CRC behind a feasibility gate"
```

---

### Task 5: 黄金文件生成器（`tools/make_golden.js`）

**Files:**
- Create: `Tools/show_gcs/tools/make_golden.js`
- Test: `Tools/show_gcs/test/make_golden.test.js`

**Interfaces:**
- Consumes: Task 1 的 `sampleTrajectory`/`EPS_DEFAULT_MM`；Task 2 的 `buildShow`/`FLAG_POSITION_VERIFIED`。
- Produces：
  - `GOLDEN_FILE = 'libraries/AC_ShowManager/tests/golden/show-v3-golden.show'`（仓库根相对）
  - `GOLDEN_LEN = 161`、`GOLDEN_CRC = 0x39608d6a`
  - `GOLDEN_SPEC`、`GOLDEN_DESIGN`（供 Task 7 复用/对照）
  - `goldenBytes() -> Buffer`（确定性；每次调用字节相同）
  - CLI：`node Tools/show_gcs/tools/make_golden.js [--out PATH] [--check]`

- [ ] **Step 1: 写失败测试**

创建 `Tools/show_gcs/test/make_golden.test.js`：

```js
// make_golden - the frozen cross-language artifact.  These literals are
// written down INDEPENDENTLY here (Task 6's C++ test and Task 8's Python check
// do the same), which is the point: three sides, one byte contract.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
    GOLDEN_FILE, GOLDEN_LEN, GOLDEN_CRC, GOLDEN_SPEC, GOLDEN_DESIGN,
    goldenBytes,
} = require('../tools/make_golden.js');
const { crc32Show } = require('../fleet/showfile.js');
const { parseShow } = require('../fleet/showlib.js');

test('the golden bytes match the frozen length and crc', () => {
    const buf = goldenBytes();
    assert.strictEqual(buf.length, GOLDEN_LEN);
    assert.strictEqual(GOLDEN_LEN, 161);
    assert.strictEqual(buf.readUInt32LE(36), GOLDEN_CRC);
    assert.strictEqual(GOLDEN_CRC, 0x39608d6a);
    assert.strictEqual(buf.readUInt32LE(36), crc32Show(buf));
    assert.strictEqual(buf.readUInt8(4), 3);
    assert.strictEqual(buf.readUInt8(5), 0x01);
    assert.strictEqual(buf.readUInt16LE(6), 7);
    assert.strictEqual(buf.readUInt32LE(8), 20000);
    assert.deepStrictEqual(
        [12, 16, 20, 24, 28, 32].map((o) => buf.readUInt32LE(o)),
        [7, 4, 2, 1, 0, 2]);
    assert.deepStrictEqual([buf[33], buf[34], buf[35]], [0, 0, 0]);
});

test('the golden content is the frozen one, all four channels present', () => {
    const r = parseShow(goldenBytes());
    assert.strictEqual(r.ok, true, r.reason);
    assert.deepStrictEqual(r.info.segments,
        [{ name: 'TAKE', startMs: 0, endMs: 5000 },
         { name: 'PERF', startMs: 5000, endMs: 20000 }]);
    assert.deepStrictEqual(r.info.positions, [
        { t: 0, x: 0, y: 0, z: 5000 },
        { t: 5000, x: 0, y: 0, z: 5000 },
        { t: 15000, x: 5000, y: 0, z: 5000 },
        { t: 20000, x: 5000, y: 5000, z: 8000 },
    ]);
    assert.deepStrictEqual(r.info.lights,
        [{ t: 1000, r: 255, g: 0, b: 0 }, { t: 19000, r: 0, g: 0, b: 255 }]);
    assert.deepStrictEqual(r.info.events,
        [{ t: 9000, code: 1, p1: 1, p2: 0, p3: 0 }]);
    // the positions are the sampler's output for the frozen design, so the
    // artifact also pins §5's sampler to bytes
    assert.strictEqual(GOLDEN_SPEC.maxDevUm, 0);
    assert.strictEqual(GOLDEN_DESIGN.durationMs, 20000);
});

test('the CLI writes exactly goldenBytes()', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'golden-'));
    const out = path.join(dir, 'show-v3-golden.show');
    // the CLI path is exercised through the same module the tests import
    const { execFileSync } = require('child_process');
    execFileSync(process.execPath,
        [path.join(__dirname, '..', 'tools', 'make_golden.js'), '--out', out],
        { stdio: 'pipe' });
    assert.ok(fs.existsSync(out), 'CLI wrote ' + out);
    assert.ok(fs.readFileSync(out).equals(goldenBytes()));
    assert.strictEqual(path.basename(GOLDEN_FILE), 'show-v3-golden.show');
    fs.rmSync(dir, { recursive: true, force: true });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/make_golden.test.js`
Expected: FAIL —— `Cannot find module '../tools/make_golden.js'`（3 条全红）。

- [ ] **Step 3: 实现生成器**

创建 `Tools/show_gcs/tools/make_golden.js`：

```js
#!/usr/bin/env node
// make_golden - build the committed cross-language golden show file
// (spec §8.5).
//
//   node Tools/show_gcs/tools/make_golden.js
//   node Tools/show_gcs/tools/make_golden.js --out /tmp/x.show --check
//
// The artifact is the one place where the JS writer, the Python generator and
// the firmware parser are pinned to the SAME bytes: same crc32, same first and
// last position samples, same segment names.  It is regenerated ONLY when the
// format changes on purpose, and every side has its own copy of the expected
// values, so a drift cannot be made to pass by regenerating.
const fs = require('fs');
const path = require('path');
const { FLAG_POSITION_VERIFIED, CRC_FIELD_START, buildShow, MAGIC } = require('../fleet/showfile.js');
const { EPS_DEFAULT_MM, sampleTrajectory } = require('../fleet/sampler.js');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const GOLDEN_FILE = 'libraries/AC_ShowManager/tests/golden/show-v3-golden.show';
const GOLDEN_LEN = 161;
const GOLDEN_CRC = 0x39608d6a;

// the frozen design: hover 5 s, fly 5 m east over 10 s, then 5 m north and
// 3 m up over 5 s.  Piecewise linear, so the sampler reproduces it exactly at
// the four forced breakpoints (max_dev_um = 0, honestly measured).
const GOLDEN_DESIGN = {
    durationMs: 20000,
    breakpoints: [0, 5000, 15000, 20000],
    at(t) {
        if (t <= 5000) return { x: 0, y: 0, z: 5000 };
        if (t <= 15000) {
            const f = (t - 5000) / 10000;
            return { x: 5000 * f, y: 0, z: 5000 };
        }
        const f = (t - 15000) / 5000;
        return { x: 5000, y: 5000 * f, z: 5000 + 3000 * f };
    },
};

const GOLDEN_SPEC = {
    droneId: 7,
    durationMs: 20000,
    flags: FLAG_POSITION_VERIFIED,
    segments: [{ name: 'TAKE', startMs: 0, endMs: 5000 },
               { name: 'PERF', startMs: 5000, endMs: 20000 }],
    lights: [{ t: 1000, r: 255, g: 0, b: 0 },
             { t: 19000, r: 0, g: 0, b: 255 }],
    events: [{ t: 9000, code: 0x0001, p1: 1, p2: 0, p3: 0 }],
};

// goldenBytes - the committed bytes, every time the same
function goldenBytes() {
    const run = sampleTrajectory(GOLDEN_DESIGN, { epsMm: EPS_DEFAULT_MM });
    if (!run.ok) throw new Error('golden design violates epsilon: ' + run.reason);
    if (run.maxDevUm !== 0) {
        throw new Error('golden design is no longer exact: ' + run.maxDevUm);
    }
    return buildShow({ ...GOLDEN_SPEC, positions: run.samples,
                       maxDevUm: run.maxDevUm });
}

function main() {
    const args = process.argv.slice(2);
    const opt = (k, d) => {
        const i = args.indexOf(`--${k}`);
        return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : d;
    };
    const out = opt('out', path.join(REPO_ROOT, GOLDEN_FILE));
    const buf = goldenBytes();
    if (buf.length !== GOLDEN_LEN || buf.readUInt32LE(CRC_FIELD_START) !== GOLDEN_CRC) {
        console.error(`golden bytes changed: len=${buf.length} `
            + `crc=0x${buf.readUInt32LE(CRC_FIELD_START).toString(16)}`);
        process.exit(1);
    }
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, buf);
    console.log(`wrote ${out}: ${buf.length} B, crc 0x${GOLDEN_CRC.toString(16)}`);
    if (args.includes('--check')) {
        const onDisk = fs.readFileSync(path.join(REPO_ROOT, GOLDEN_FILE));
        if (!onDisk.equals(buf)) {
            console.error('the committed golden file differs from goldenBytes()');
            process.exit(1);
        }
        console.log('committed golden file matches goldenBytes()');
    }
}

if (require.main === module) main();

module.exports = { GOLDEN_FILE, GOLDEN_LEN, GOLDEN_CRC, GOLDEN_SPEC,
                   GOLDEN_DESIGN, goldenBytes };
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/make_golden.test.js`
Expected: `pass 3`，`fail 0`。

- [ ] **Step 5: 跑全量单测**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/ 2>&1 | tail -4`
Expected: `pass <起点+45>`（起点 239 时为 `pass 284`），`fail 0`。

- [ ] **Step 6: 提交（只提交 Tools 侧；黄金文件在 Task 6 以 `AC_ShowManager:` 提交）**

```bash
cd /home/goalizc/ardupilot
git add Tools/show_gcs/tools/make_golden.js Tools/show_gcs/test/make_golden.test.js
git commit -m "Tools: show_gcs add the golden show-file generator"
git status --short   # 期望：无未跟踪的 golden 文件（Task 6 才生成它）
```

---

### Task 6: 提交黄金文件 + C++ gtest（跨语言防御第一方）

**Files:**
- Create: `libraries/AC_ShowManager/tests/golden/show-v3-golden.show`（**二进制**，由 Task 5 的生成器产出）
- Create: `libraries/AC_ShowManager/tests/test_show_golden.cpp`
- 不改 `libraries/AC_ShowManager/tests/wscript`（`ap_find_tests` 自动发现 `test_*.cpp`）

**Interfaces:**
- Consumes：Task 5 的 `node Tools/show_gcs/tools/make_golden.js --out <path>`；阶段 1 的 `ShowFile` 常量（见"阶段 1 接口假设"第 1/2 条）。
- Produces：`build/sitl/tests/test_show_golden`（gtests `ShowFileGolden.HeaderAndCrc`、`ShowFileGolden.FramesAndSegments`），以及入库的黄金文件——Task 7（JS）与 Task 8（Python）都读它。

- [ ] **Step 1: 生成并检视黄金文件**

Run:
```bash
cd /home/goalizc/ardupilot
node Tools/show_gcs/tools/make_golden.js \
  --out libraries/AC_ShowManager/tests/golden/show-v3-golden.show
ls -l libraries/AC_ShowManager/tests/golden/show-v3-golden.show
xxd -l 64 libraries/AC_ShowManager/tests/golden/show-v3-golden.show
```
Expected:
```
wrote /home/goalizc/ardupilot/libraries/AC_ShowManager/tests/golden/show-v3-golden.show: 161 B, crc 0x39608d6a
... 161 ... show-v3-golden.show
00000000: 5348 4f57 0301 0700 204e 0000 0700 0000  SHOW.... N......
00000010: 0400 0000 0200 0000 0100 0000 0000 0000  ................
00000020: 0200 0000 6a8d 6039 5441 4b45 0000 0000  ....j.`9TAKE....
00000030: 8813 0000 5045 5246 8813 0000 204e 0000  ....PERF.... N..
```
（绝对 36..39 = `6a 8d 60 39` 小端 → `0x39608d6a`；绝对 40 = `TAKE`。）

- [ ] **Step 2: 写 gtest**

创建 `libraries/AC_ShowManager/tests/test_show_golden.cpp`：

```cpp
// The committed v3 golden file is the cross-language defence against the
// D1/D3/D4 class of defects: the same bytes are asserted by this gtest, by a
// JS test (Tools/show_gcs/test/golden.test.js) and by a Python check
// (Tools/autotest/show_multi/check_golden.py).  Each side writes the expected
// values down itself, so three independent readers must agree.
//
// The test opens the artifact relative to the repository root, which is where
// the unit-test runner executes from (Tools/autotest/autotest.py run.unit_tests
// and `./build/sitl/tests/test_show_golden` launched from the repo root).
#include <AP_gtest.h>

#include <AP_HAL/AP_HAL.h>

#include <AC_ShowManager/ShowFileParser.h>

#include <stdio.h>
#include <string.h>
#include <vector>

const AP_HAL::HAL& hal = AP_HAL::get_HAL();

// frozen contract of the artifact (spec §8.5)
static const uint32_t GOLDEN_LEN = 161;
static const uint32_t GOLDEN_CRC = 0x39608d6a;
static const uint16_t GOLDEN_DRONE_ID = 7;
static const uint32_t GOLDEN_DURATION_MS = 20000;
static const uint32_t GOLDEN_FRAME_COUNT = 7;
static const uint32_t GOLDEN_POSITION_COUNT = 4;
static const uint32_t GOLDEN_LIGHT_COUNT = 2;
static const uint32_t GOLDEN_EVENT_COUNT = 1;
static const uint32_t GOLDEN_MAX_DEV_UM = 0;
static const uint8_t GOLDEN_SEGMENT_COUNT = 2;

static const char *GOLDEN_PATH =
    "libraries/AC_ShowManager/tests/golden/show-v3-golden.show";

static uint32_t rd_u32(const uint8_t *p)
{
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16)
        | ((uint32_t)p[3] << 24);
}

static int32_t rd_i32(const uint8_t *p)
{
    return (int32_t)rd_u32(p);
}

static uint16_t rd_u16(const uint8_t *p)
{
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

// load_golden - read the artifact; the caller EXPECTs the result, so a missing
// file fails the test loudly instead of skipping the cross-language check
static bool load_golden(std::vector<uint8_t> &b)
{
    FILE *f = fopen(GOLDEN_PATH, "rb");
    if (f == nullptr) {
        return false;
    }
    uint8_t tmp[512];
    const size_t n = fread(tmp, 1, sizeof(tmp), f);
    fclose(f);
    b.assign(tmp, tmp + n);
    return true;
}

TEST(ShowFileGolden, HeaderAndCrc)
{
    std::vector<uint8_t> b;
    ASSERT_TRUE(load_golden(b)) << "run this test from the repository root";
    EXPECT_EQ(b.size(), GOLDEN_LEN);
    EXPECT_EQ(memcmp(b.data(), "SHOW", 4), 0);
    // absolute offsets per ShowFile.h (HEADER_SIZE = 36, CRC_OFFSET = 32)
    EXPECT_EQ(b[4], ShowFile::FORMAT_VERSION);
    EXPECT_EQ(b[4], 3);
    EXPECT_EQ(b[5], 0x01);                       // flags bit0: epsilon verified
    EXPECT_EQ(rd_u16(&b[6]), GOLDEN_DRONE_ID);
    EXPECT_EQ(rd_u32(&b[8]), GOLDEN_DURATION_MS);
    EXPECT_EQ(rd_u32(&b[12]), GOLDEN_FRAME_COUNT);
    EXPECT_EQ(rd_u32(&b[16]), GOLDEN_POSITION_COUNT);
    EXPECT_EQ(rd_u32(&b[20]), GOLDEN_LIGHT_COUNT);
    EXPECT_EQ(rd_u32(&b[24]), GOLDEN_EVENT_COUNT);
    EXPECT_EQ(rd_u32(&b[28]), GOLDEN_MAX_DEV_UM);
    EXPECT_EQ(b[32], GOLDEN_SEGMENT_COUNT);
    EXPECT_EQ(b[33], 0);
    EXPECT_EQ(b[34], 0);
    EXPECT_EQ(b[35], 0);
    // the counts invariant of spec §3
    EXPECT_EQ(rd_u32(&b[12]),
              rd_u32(&b[16]) + rd_u32(&b[20]) + rd_u32(&b[24]));
    // the stored crc, and the firmware's own accumulator over [4,36)+[40,EOF)
    EXPECT_EQ(rd_u32(&b[4 + ShowFile::CRC_OFFSET]), GOLDEN_CRC);
    EXPECT_EQ(ShowFileParser::crc_accumulate(b.data(), b.size(), 0, 0),
              GOLDEN_CRC);
    // the parser accepts it
    ShowFileParser p;
    EXPECT_TRUE(p.parse_header(b.data(), b.size()));
    EXPECT_EQ(p.failure(), ShowFileParser::Failure::NONE);
}

TEST(ShowFileGolden, FramesAndSegments)
{
    std::vector<uint8_t> b;
    ASSERT_TRUE(load_golden(b));
    // segment table at absolute 40
    EXPECT_EQ(b.size(), 40u + GOLDEN_SEGMENT_COUNT * 12 + 17 * 4 + 8 * 2 + 13);
    EXPECT_EQ(memcmp(&b[40], "TAKE", 4), 0);
    EXPECT_EQ(rd_u32(&b[44]), 0u);
    EXPECT_EQ(rd_u32(&b[48]), 5000u);
    EXPECT_EQ(memcmp(&b[52], "PERF", 4), 0);
    EXPECT_EQ(rd_u32(&b[56]), 5000u);
    EXPECT_EQ(rd_u32(&b[60]), 20000u);
    // frame stream starts at 40 + 24 = 64
    const uint8_t *p = &b[64];
    EXPECT_EQ(p[0], ShowFile::EVENT_POSITION);
    EXPECT_EQ(rd_u32(&p[1]), 0u);
    EXPECT_EQ(rd_i32(&p[5]), 0);
    EXPECT_EQ(rd_i32(&p[9]), 0);
    EXPECT_EQ(rd_i32(&p[13]), 5000);            // first sample: 5 m up
    // walk the whole stream with the named frame-size bound and check that the
    // last frame is the last position sample
    uint32_t t = 0, last_t = 0, n_pos = 0, n_light = 0, n_event = 0;
    bool have_prev = false;
    const uint8_t *q = &b[64];
    const uint8_t *end = &b[b.size()];
    while (q < end) {
        const uint8_t type = q[0];
        t = rd_u32(&q[1]);
        if (have_prev) {
            EXPECT_GT(t, last_t) << "t_ms must be strictly monotonic";
        }
        last_t = t;
        have_prev = true;
        if (type == ShowFile::EVENT_POSITION) {
            n_pos++;
            q += ShowFile::SHOW_MAX_FRAME_SIZE;
        } else if (type == ShowFile::EVENT_LIGHT) {
            n_light++;
            q += 8;
        } else {
            EXPECT_EQ(type, ShowFile::EVENT_ACTION);
            n_event++;
            q += 13;
        }
    }
    EXPECT_EQ(q, end);
    EXPECT_EQ(n_pos, GOLDEN_POSITION_COUNT);
    EXPECT_EQ(n_light, GOLDEN_LIGHT_COUNT);
    EXPECT_EQ(n_event, GOLDEN_EVENT_COUNT);
    EXPECT_EQ(t, GOLDEN_DURATION_MS);
    const uint8_t *last = end - ShowFile::SHOW_MAX_FRAME_SIZE;
    EXPECT_EQ(last[0], ShowFile::EVENT_POSITION);
    EXPECT_EQ(rd_u32(&last[1]), 20000u);
    EXPECT_EQ(rd_i32(&last[5]), 5000);          // last sample: 5 m east
    EXPECT_EQ(rd_i32(&last[9]), 5000);          // 5 m north
    EXPECT_EQ(rd_i32(&last[13]), 8000);         // 8 m up
}

AP_GTEST_PANIC()
AP_GTEST_MAIN()
```

- [ ] **Step 3: 构建并运行 gtest（必须从仓库根目录运行）**

Run:
```bash
cd /home/goalizc/ardupilot
./waf configure --board sitl >/dev/null 2>&1 || true
./waf --targets tests/test_show_golden
./build/sitl/tests/test_show_golden
```
Expected: `[  PASSED  ] 2 tests.`（若报 `run this test from the repository root`，说明当前工作目录不是仓库根）。

- [ ] **Step 4: 提交（`AC_ShowManager:`，只含这个子系统的两个文件）**

```bash
cd /home/goalizc/ardupilot
git add libraries/AC_ShowManager/tests/golden/show-v3-golden.show \
        libraries/AC_ShowManager/tests/test_show_golden.cpp
git commit -m "AC_ShowManager: add the v3 golden show file and its unit test"
python3 Tools/scripts/check_branch_conventions.py --base-branch origin/show-mode
```
Expected: `All checks passed.`（黄金文件是二进制：确认 `git status` 里它已被跟踪，不是被 `.gitignore` 挡下）。

---

### Task 7: 黄金文件 JS 断言 + 渲染层消费端（跨语言防御第二方）

**Files:**
- Create: `Tools/show_gcs/test/golden.test.js`

**Interfaces:**
- Consumes：Task 6 的入库黄金文件；Task 5 的 `goldenBytes()`；Task 3 的 `parseShow`/`loadShowset`；渲染层既有导出 `designToScene(designed, originAmslM)`（`renderer/views/three_math.js:16`）、`drawPlacementLayer(ctx, w, h, opts)` 与 `_view()`（`renderer/views/plane2d.js`）、`actions.setShowlib`（`renderer/core/state.js`）。
- Produces：对黄金文件的 JS 侧断言（CRC/首末样本/段表名 + 写端可逐字节重现），以及"v3 解析结果经真实渲染消费端仍取到设计位点"的回归。

- [ ] **Step 1: 写失败测试**

创建 `Tools/show_gcs/test/golden.test.js`：

```js
// golden - the JS side of the cross-language assertion (spec §8.5).  The
// expected values are written down here independently of the C++ test
// (libraries/AC_ShowManager/tests/test_show_golden.cpp) and the Python check
// (Tools/autotest/show_multi/check_golden.py).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { parseShow, loadShowset } = require('../fleet/showlib.js');
const { goldenBytes } = require('../tools/make_golden.js');

const GOLDEN_PATH = path.join(__dirname, '..', '..', '..', 'libraries',
    'AC_ShowManager', 'tests', 'golden', 'show-v3-golden.show');
// frozen literals - second independent copy
const GOLDEN_LEN = 161;
const GOLDEN_CRC = 0x39608d6a;

function golden() {
    assert.ok(fs.existsSync(GOLDEN_PATH), 'committed golden file at ' + GOLDEN_PATH);
    return fs.readFileSync(GOLDEN_PATH);
}

test('the committed golden file matches the frozen contract', () => {
    const buf = golden();
    assert.strictEqual(buf.length, GOLDEN_LEN);
    assert.strictEqual(buf.slice(0, 4).toString(), 'SHOW');
    assert.strictEqual(buf.readUInt8(4), 3);
    assert.strictEqual(buf.readUInt8(5), 0x01);
    assert.strictEqual(buf.readUInt16LE(6), 7);
    assert.strictEqual(buf.readUInt32LE(8), 20000);
    assert.deepStrictEqual(
        [12, 16, 20, 24, 28, 32].map((o) => buf.readUInt32LE(o)),
        [7, 4, 2, 1, 0, 2]);
    assert.deepStrictEqual([buf[33], buf[34], buf[35]], [0, 0, 0]);
    assert.strictEqual(buf.readUInt32LE(36), GOLDEN_CRC);
    const r = parseShow(buf);
    assert.strictEqual(r.ok, true, r.reason);
    assert.strictEqual(r.info.crc, GOLDEN_CRC);
});

test('the committed golden segments and first/last samples are the frozen ones',
    () => {
        const r = parseShow(golden());
        assert.deepStrictEqual(r.info.segments.map((s) => s.name), ['TAKE', 'PERF']);
        assert.deepStrictEqual(r.info.positions[0], { t: 0, x: 0, y: 0, z: 5000 });
        assert.deepStrictEqual(r.info.positions[3],
            { t: 20000, x: 5000, y: 5000, z: 8000 });
    });

test('the JS writer reproduces the committed bytes exactly', () => {
    assert.ok(goldenBytes().equals(golden()),
        'goldenBytes() must equal the committed artifact byte for byte');
});

test('the parsed design position reaches the 3D renderer consumer', async () => {
    const { designToScene } = await import('../renderer/views/three_math.js');
    const r = parseShow(golden());
    assert.deepStrictEqual(r.info.designed, { x: 0, y: 0, z: 5 });
    // an unknown datum (0 = unset) keeps the design's own height; a known
    // datum raises it - either way z stays UP POSITIVE from the file
    assert.deepStrictEqual(designToScene(r.info.designed, 0), { x: 0, y: 0, z: 5 });
    assert.deepStrictEqual(designToScene(r.info.designed, 100),
        { x: 0, y: 0, z: 105 });
});

test('the parsed design position reaches the 2D placement consumer', async () => {
    global.window = global.window || {};
    const { drawPlacementLayer, _view } = await import('../renderer/views/plane2d.js');
    const { actions } = await import('../renderer/core/state.js');
    const loaded = loadShowset('golden', {
        files: [{ name: 'show-v3-golden.show', buf: golden() }], initText: '' });
    assert.strictEqual(loaded.ok, true, loaded.reason);
    actions.setShowlib(loaded.showset);
    actions.setVehicles([{ sysid: 1, x: 0, y: 0 }]);
    const v = _view();
    v.s = 1; v.phi = 0; v.panx = 0; v.pany = 0;
    const moves = [];
    const ctx = {
        globalAlpha: 1, lineWidth: 1, strokeStyle: '', fillStyle: '',
        font: '', textAlign: 'left', textBaseline: 'alphabetic',
        save() {}, restore() {}, beginPath() {}, closePath() {},
        moveTo(x, y) { moves.push({ x, y }); }, lineTo() {},
        stroke() {}, strokeRect() {}, fill() {}, fillRect() {},
        fillText() {}, arc() {},
    };
    // a plan without site points forces the local show-set fallback: the
    // design point must come from the parsed v3 file, not from the server
    drawPlacementLayer(ctx, 800, 600, { on: true, plan: {
        orientation: 0, devThreshold: 1.0,
        match: [{ file: 'show-v3-golden.show', sysid: 1, dev: 0.1 }],
        overDev: [], missingFiles: [], conflicts: [] } });
    // design (east 0, north 0) -> screen centre; the diamond apex is 7 px up
    assert.ok(moves.some((p) => p.x === 400 && p.y === 293),
        'design diamond drawn from the golden file: ' + JSON.stringify(moves));
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/golden.test.js`
Expected: FAIL 前先确认 Step 0 不存在——若 Task 6 尚未执行，第一条会报 `committed golden file at .../show-v3-golden.show`。若 Task 6 已执行，5 条应全绿（此时直接进入 Step 4）。

- [ ] **Step 3: 确认渲染层没有"消费灯光颜色"的代码（§6.4 的影响面核查，不需要改渲染层）**

Run:
```bash
cd /home/goalizc/ardupilot
grep -rn "lights\?\b" Tools/show_gcs/renderer/views/*.js Tools/show_gcs/renderer/panels/*.js \
  Tools/show_gcs/renderer/core/*.js | grep -iv "light-day\|light-paper\|light-frost\|highlight"
```
Expected: 无输出（渲染层只消费 `designed {x,y,z}` 与主题 token；v3 的 LIGHT 线性插值是机上语义，GCS 目前没有灯光预览，因此本阶段**不改任何渲染代码**，也不新增散色值——Global Constraints 的"禁止散色值"保持不变）。**这条输出要抄进 Task 10 的证据文档**。

- [ ] **Step 4: 跑测试确认通过 + 全量单测**

Run:
```bash
cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/golden.test.js
node --test test/ 2>&1 | tail -4
```
Expected: `pass 5`；全量 `pass <起点+50>`（起点 239 时为 `pass 289`），`fail 0`。

- [ ] **Step 5: 提交**

```bash
cd /home/goalizc/ardupilot
git add Tools/show_gcs/test/golden.test.js
git commit -m "Tools: show_gcs assert the committed golden show file"
```

---

### Task 8: Python 生成器升 v3 + 黄金文件检查（跨语言防御第三方）

**Files:**
- Modify: `Tools/autotest/show_multi/gen_show.py`（整体替换）
- Create: `Tools/autotest/show_multi/check_golden.py`

**Interfaces:**
- Consumes：Task 6 的入库黄金文件。
- Produces：
  - `gen_show.py` 的常量 `MAGIC`、`FORMAT_VERSION = 3`、`HEADER_SIZE = 36`、`CRC_OFFSET = 32`、`SEGMENT_TABLE_OFFSET = 40`、`SEGMENT_SIZE = 12`、`FRAME_SIZE = {1: 17, 2: 8, 3: 13}`、`FLAG_POSITION_VERIFIED`、`crc32_stream(data, crc=0)`、`generate(...)`、`check(path)`
  - `check_golden.py`：`python3 Tools/autotest/show_multi/check_golden.py [PATH]`，退出码 0 = 通过。
  - **漂移防线**：`check_golden.py` 只从 `gen_show.py` import 常量与 `crc32_stream`，所以生成器只要改错头偏移/CRC 区间/版本号，黄金文件检查立刻红。

- [ ] **Step 1: 先写检查（它会因为生成器还是 v2 而红）**

创建 `Tools/autotest/show_multi/check_golden.py`：

```python
#!/usr/bin/env python3
"""check_golden - assert the committed v3 golden show file (spec §8.5).

This is the Python side of the cross-language defence.  The expected values
below are written down independently of the JS test
(Tools/show_gcs/test/golden.test.js) and the C++ gtest
(libraries/AC_ShowManager/tests/test_show_golden.cpp).

The byte-contract constants and the crc32 implementation are imported from
gen_show.py ON PURPOSE: if the Python writer's header offsets, frame sizes,
version or CRC span ever drift, this check fails instead of quietly agreeing
with a copy of itself.

Usage:  python3 Tools/autotest/show_multi/check_golden.py [PATH]
AP_FLAKE8_CLEAN
"""
import os
import struct
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import gen_show  # noqa: E402

# frozen literals - the third independent copy
GOLDEN_LEN = 161
GOLDEN_CRC = 0x39608D6A
GOLDEN_DRONE_ID = 7
GOLDEN_DURATION_MS = 20000
GOLDEN_FRAME_COUNT = 7
GOLDEN_POSITION_COUNT = 4
GOLDEN_LIGHT_COUNT = 2
GOLDEN_EVENT_COUNT = 1
GOLDEN_MAX_DEV_UM = 0
GOLDEN_FLAGS = 0x01
GOLDEN_SEGMENTS = [(b'TAKE', 0, 5000), (b'PERF', 5000, 20000)]
GOLDEN_FIRST_POS = (0, 0, 0, 5000)
GOLDEN_LAST_POS = (20000, 5000, 5000, 8000)
GOLDEN_LIGHTS = [(1000, 255, 0, 0), (19000, 0, 0, 255)]
GOLDEN_EVENTS = [(9000, 1, 1, 0, 0)]

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_PATH = os.path.join(HERE, '..', '..', '..', 'libraries',
                            'AC_ShowManager', 'tests', 'golden',
                            'show-v3-golden.show')


def fail(msg):
    raise SystemExit('golden check FAILED: ' + msg)


def check(path):
    with open(path, 'rb') as f:
        data = f.read()
    if len(data) != GOLDEN_LEN:
        fail('length %u != %u' % (len(data), GOLDEN_LEN))
    if data[:4] != gen_show.MAGIC:
        fail('bad magic %r' % data[:4])
    if data[4] != gen_show.FORMAT_VERSION:
        fail('version %u != %u' % (data[4], gen_show.FORMAT_VERSION))
    if data[5] != GOLDEN_FLAGS:
        fail('flags 0x%02x != 0x%02x' % (data[5], GOLDEN_FLAGS))
    (drone_id, duration_ms, frame_count, position_count, light_count,
     event_count, max_dev_um) = struct.unpack_from('<HIIIIII', data, 6)
    if drone_id != GOLDEN_DRONE_ID:
        fail('drone_id %u' % drone_id)
    if duration_ms != GOLDEN_DURATION_MS:
        fail('duration_ms %u' % duration_ms)
    if (frame_count, position_count, light_count, event_count) != \
            (GOLDEN_FRAME_COUNT, GOLDEN_POSITION_COUNT, GOLDEN_LIGHT_COUNT,
             GOLDEN_EVENT_COUNT):
        fail('counts %u/%u/%u/%u' % (frame_count, position_count, light_count,
                                     event_count))
    if frame_count != position_count + light_count + event_count:
        fail('frame_count invariant')
    if max_dev_um != GOLDEN_MAX_DEV_UM:
        fail('max_dev_um %u' % max_dev_um)
    segment_count = data[32]
    if segment_count != len(GOLDEN_SEGMENTS):
        fail('segment_count %u' % segment_count)
    if data[33] != 0 or data[34] != 0 or data[35] != 0:
        fail('reserved bytes are not zero')
    stored = struct.unpack_from('<I', data, 4 + gen_show.CRC_OFFSET)[0]
    if stored != GOLDEN_CRC:
        fail('stored crc 0x%08x != 0x%08x' % (stored, GOLDEN_CRC))
    computed = gen_show.crc32_stream(data)
    if computed != stored:
        fail('crc mismatch: stored=0x%08x computed=0x%08x' % (stored, computed))
    # segments
    pos = gen_show.SEGMENT_TABLE_OFFSET
    for (name, start, end) in GOLDEN_SEGMENTS:
        if pos + gen_show.SEGMENT_SIZE > len(data):
            fail('truncated segment table')
        got = struct.unpack_from('<4sII', data, pos)
        if got[0].rstrip(b'\x00') != name or got[1] != start or got[2] != end:
            fail('segment at %u: %r' % (pos, got))
        pos += gen_show.SEGMENT_SIZE
    # frames
    positions, lights, events = [], [], []
    last_t = -1
    for _ in range(frame_count):
        if pos + 1 > len(data):
            fail('truncated frame stream')
        typ = data[pos]
        size = gen_show.FRAME_SIZE.get(typ, 0)
        if size == 0:
            fail('unknown frame type %u at %u' % (typ, pos))
        if pos + size > len(data):
            fail('truncated frame at %u' % pos)
        (t,) = struct.unpack_from('<I', data, pos + 1)
        if t <= last_t:
            fail('t_ms not strictly monotonic at %u' % pos)
        last_t = t
        if typ == gen_show.EVENT_POSITION:
            positions.append(struct.unpack_from('<Iiii', data, pos + 1))
        elif typ == gen_show.EVENT_LIGHT:
            lights.append(struct.unpack_from('<IBBB', data, pos + 1))
        elif typ == gen_show.EVENT_ACTION:
            events.append(struct.unpack_from('<IHhhh', data, pos + 1))
        else:
            fail('unhandled frame type %u at %u' % (typ, pos))
        pos += size
    if pos != len(data):
        fail('trailing bytes: %u' % (len(data) - pos))
    if positions[0] != GOLDEN_FIRST_POS:
        fail('first position %r' % (positions[0],))
    if positions[-1] != GOLDEN_LAST_POS:
        fail('last position %r' % (positions[-1],))
    if lights != GOLDEN_LIGHTS:
        fail('lights %r' % (lights,))
    if events != GOLDEN_EVENTS:
        fail('events %r' % (events,))
    print('OK: golden v3 %u bytes, crc 0x%08x, segments %s, '
          'first %s, last %s'
          % (len(data), GOLDEN_CRC,
             ','.join(n.decode() for (n, _s, _e) in GOLDEN_SEGMENTS),
             positions[0], positions[-1]))


def main():
    path = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_PATH
    check(path)


if __name__ == '__main__':
    main()
```

- [ ] **Step 2: 跑检查确认失败**

Run: `cd /home/goalizc/ardupilot && python3 Tools/autotest/show_multi/check_golden.py`
Expected: FAIL —— `ModuleNotFoundError: No module named 'gen_show'`（此时生成器还没有 `FORMAT_VERSION` 等常量；Step 3 之后也不该有 import 错误）或 `golden check FAILED: version 2 != 3`（若 import 恰好成立）。两种情况都说明检查确实在读生成器的契约。

- [ ] **Step 3: 生成器升 v3（整体替换 `gen_show.py`）**

创建/覆盖 `Tools/autotest/show_multi/gen_show.py`：

```python
#!/usr/bin/env python3
"""Generate a v3 drone-show event-stream file for the multi-vehicle demo.

Writes a ShowFile v3 file (libraries/AC_ShowManager/ShowFile.h, spec §3):
magic + 36B header + a 12B-per-segment table + a time-ordered event stream of
position frames (type 1) and light frames (type 2).  The choreography is one
shape traced at constant altitude around an optional centre offset: hover at
the origin (takeoff), fly out to the shape, trace it, fly back, hover.

Frame semantics (v3): pos_x = east, pos_y = north, pos_z = UP positive, all
millimetres; light frames carry one overall colour (no per-pixel index) and the
aircraft interpolates linearly between them.  The v2 generator wrote z
down-positive, which is the semantics half of defect D1.

Position frames are emitted on the frame_ms grid PLUS at every waypoint
breakpoint, so the piecewise-linear design is reproduced exactly by the
aircraft's linear interpolation: max_dev_um = 0 and flags bit0 are therefore
true facts about the file, not assumptions.

Shapes: rect (closed rectangle), circle, figure8, triangle, diamond.

Usage:
  gen_show.py OUT.bin [duration_s] [--drone-id N] [--shape S]
             [--alt-m M] [--center X,Y] [--frame-ms N]
  gen_show.py --check OUT.bin   # validate a previously generated file
"""
import math
import struct
import sys

MAGIC = b"SHOW"
POLY = 0xEDB88320
FORMAT_VERSION = 3
HEADER_SIZE = 36
CRC_OFFSET = 32                       # within the header
SEGMENT_TABLE_OFFSET = 4 + HEADER_SIZE    # 40, absolute
SEGMENT_SIZE = 12
SEGMENT_NAME_LEN = 4
EVENT_POSITION = 1
EVENT_LIGHT = 2
EVENT_ACTION = 3
FRAME_SIZE = {EVENT_POSITION: 17, EVENT_LIGHT: 8, EVENT_ACTION: 13}
MAX_FRAME_SIZE = 17                   # SHOW_MAX_FRAME_SIZE
FLAG_POSITION_VERIFIED = 0x01


def crc32_stream(data, crc=0):
    """CRC over file bytes, skipping the magic [0,4) and the stored crc
    field [4+CRC_OFFSET, 4+CRC_OFFSET+4) - mirrors the firmware (reflected
    poly 0xEDB88320, init 0, no final xor)."""
    for i, byte in enumerate(data):
        if i < 4 or (4 + CRC_OFFSET <= i < 4 + CRC_OFFSET + 4):
            continue
        crc ^= byte
        for _ in range(8):
            crc = (crc >> 1) ^ (POLY & -(crc & 1))
    return crc


# size of each shape for a 60s show, in mm; scales with duration.
# Sizes are modest so the fleet can be arranged with tight spacing and
# the fly-out legs stay below ~1.5m/s (kept inside the drift budget).
SHAPE_R = {
    'rect': 3000,        # half width/height of the rectangle
    'circle': 3500,      # radius
    'figure8': 2000,     # radius of each lobe
    'triangle': 4000,    # circumradius
    'diamond': 3500,     # distance of each vertex from the centre
}


def shape_points(shape, scale, center):
    """Return the closed loop of (east, north) mm traced around 'center' by
    the given shape.  The first and last points are the same (loop closure)."""
    cx, cy = center
    if shape == 'rect':
        r = SHAPE_R['rect'] * scale
        pts = [(-r, -r), (r, -r), (r, r), (-r, r)]
    elif shape == 'circle':
        r = SHAPE_R['circle'] * scale
        pts = [(int(r * math.cos(2 * math.pi * i / 36)),
                int(r * math.sin(2 * math.pi * i / 36))) for i in range(36)]
    elif shape == 'figure8':
        # two full tangent circles: left lobe clockwise (centre -r,0),
        # right lobe counter-clockwise (centre r,0), both starting and
        # ending at the tangent point (0,0) - no crossing segments
        r = SHAPE_R['figure8'] * scale
        pts = []
        for i in range(37):          # 36 segments, closes on (0,0)
            th = 2 * math.pi * i / 36
            pts.append((int(-r + r * math.cos(th)),
                        int(r * math.sin(th))))
        for i in range(37):
            th = 2 * math.pi * i / 36
            pts.append((int(r - r * math.cos(th)),
                        int(-r * math.sin(th))))
    elif shape == 'triangle':
        r = SHAPE_R['triangle'] * scale
        pts = []
        for i in range(3):
            th = -math.pi / 2 + 2 * math.pi * i / 3
            pts.append((int(r * math.cos(th)), int(r * math.sin(th))))
    elif shape == 'diamond':
        r = SHAPE_R['diamond'] * scale
        pts = [(0, -r), (r, 0), (0, r), (-r, 0)]
    else:
        raise SystemExit("unknown shape '%s'" % shape)
    # loop closure: trace back to the first point
    pts.append(pts[0])
    return [(x + cx, y + cy) for (x, y) in pts]


def generate(duration_s=60, drone_id=7, frame_ms=1000, shape='rect',
             alt_m=5.0, center=(0, 0), max_dev_um=0):
    """Return the full v3 show file for one traced shape.  frame_ms is the
    position-frame spacing (1000ms = 1Hz, 100ms = 10Hz); every waypoint
    breakpoint is sampled as well so the design is reproduced exactly."""
    duration_ms = duration_s * 1000
    alt_mm = int(round(alt_m * 1000))     # v3: z is UP positive
    scale = duration_s / 60.0
    pts = shape_points(shape, scale, center)

    # time budget: hover at origin, fly out, trace the loop, fly back,
    # hover again.  The out/back legs share the fly time with the shape
    # loop: with the modest sizes above and 18m max centre offset the
    # legs stay at ~1.2-1.5m/s.
    hover1_end = int(0.05 * duration_ms)
    go_end = int(0.30 * duration_ms)
    loop_end = int(0.70 * duration_ms)
    back_end = int(0.90 * duration_ms)
    n_seg = len(pts) - 1
    seg_ms = (loop_end - go_end) // n_seg

    waypoints = [(0, 0, 0), (hover1_end, 0, 0), (go_end, pts[0][0], pts[0][1])]
    for k in range(1, n_seg + 1):
        waypoints.append((go_end + k * seg_ms, pts[k][0], pts[k][1]))
    waypoints.append((back_end, 0, 0))
    waypoints.append((duration_ms, 0, 0))

    # sample times: the frame_ms grid plus every breakpoint (t=0 and
    # t=duration_ms included), which makes the reconstruction exact
    times = set(range(0, duration_ms + 1, frame_ms))
    times.update(wp[0] for wp in waypoints)

    pos_frames = []                      # (t_ms, x_east, y_north)
    for t in sorted(times):
        for wi in range(len(waypoints) - 1):
            (t0, x0, y0) = waypoints[wi]
            (t1, x1, y1) = waypoints[wi + 1]
            if t1 > t0 and t0 <= t <= t1:
                frac = (t - t0) / float(t1 - t0)
                x = int(round(x0 + (x1 - x0) * frac))
                y = int(round(y0 + (y1 - y0) * frac))
                break
        else:
            raise SystemExit("internal waypoint search failed")
        pos_frames.append((t, x, y))

    # light frames: one overall colour each (v3 has no per-pixel index), and
    # the whole stream must be strictly increasing in t, so a light time that
    # collides with a position frame is nudged into the next free millisecond
    used = set(t for (t, _x, _y) in pos_frames)

    def free(t):
        t0 = t
        while t in used and t <= duration_ms:
            t += 1
        if t > duration_ms:
            raise SystemExit("no free light time after %ums "
                             "(frame grid fills the show)" % t0)
        used.add(t)
        return t

    light_frames = [(free(hover1_end), 255, 0, 0),
                    (free(loop_end), 0, 0, 255)]

    frames = [(t, EVENT_POSITION, x, y, alt_mm) for (t, x, y) in pos_frames]
    frames += [(t, EVENT_LIGHT, r, g, b) for (t, r, g, b) in light_frames]
    frames.sort(key=lambda f: (f[0], f[1]))

    n_pos = sum(1 for f in frames if f[1] == EVENT_POSITION)
    n_light = sum(1 for f in frames if f[1] == EVENT_LIGHT)
    n_event = 0

    # meaningful segments (spec §3.2): hover / shape / return
    segments = [(b'HOVR', 0, go_end), (b'SHAP', go_end, loop_end),
                (b'RTN', loop_end, duration_ms)]

    b = bytearray()
    b += MAGIC
    b += struct.pack('<BBHIIIIIIB3x', FORMAT_VERSION, FLAG_POSITION_VERIFIED,
                     drone_id, duration_ms, len(frames), n_pos, n_light,
                     n_event, max_dev_um, len(segments))
    b += b'\x00\x00\x00\x00'              # crc placeholder [36,40)
    for (name, start, end) in segments:
        b += struct.pack('<4sII', name[:SEGMENT_NAME_LEN]
                         .ljust(SEGMENT_NAME_LEN, b'\x00'), start, end)
    for f in frames:
        t, typ = f[0], f[1]
        if typ == EVENT_POSITION:
            _, _, x, y, z = f
            b += struct.pack('<BIiii', typ, t, x, y, z)
        else:
            _, _, r, g, bl = f
            b += struct.pack('<BIBBB', typ, t, r, g, bl)
    crc = crc32_stream(bytes(b))
    b[4 + CRC_OFFSET:4 + CRC_OFFSET + 4] = struct.pack('<I', crc)
    return bytes(b)


def check(path):
    """Validate a v3 file: magic/version/crc/counts/segments/frame sizes,
    strictly monotonic t, no trailing bytes."""
    with open(path, 'rb') as f:
        data = f.read()
    if len(data) < 4 + HEADER_SIZE:
        raise SystemExit("short file")
    if not data.startswith(MAGIC):
        raise SystemExit("bad magic")
    (version, flags, drone_id, duration_ms, frame_count, n_pos, n_light,
     n_event, max_dev_um, n_seg) = struct.unpack_from('<BBHIIIIIIB3x',
                                                      data, 4)
    if version != FORMAT_VERSION:
        raise SystemExit("bad version %u" % version)
    if frame_count != n_pos + n_light + n_event:
        raise SystemExit("frame count mismatch")
    stored = struct.unpack_from('<I', data, 4 + CRC_OFFSET)[0]
    if stored != crc32_stream(data):
        raise SystemExit("crc mismatch: stored=%08x" % stored)
    pos = SEGMENT_TABLE_OFFSET + n_seg * SEGMENT_SIZE
    last_t = -1
    for _ in range(frame_count):
        (typ,) = struct.unpack_from('<B', data, pos)
        size = FRAME_SIZE.get(typ)
        if size is None:
            raise SystemExit("unknown event type %u" % typ)
        (t,) = struct.unpack_from('<I', data, pos + 1)
        if t <= last_t:
            raise SystemExit("event time not strictly monotonic")
        last_t = t
        pos += size
    if pos != len(data):
        raise SystemExit("trailing bytes: %u" % (len(data) - pos))
    print("OK: v3 drone_id=%u duration=%ums frames=%u (pos=%u light=%u "
          "event=%u) segments=%u max_dev=%uum flags=0x%02x total=%u bytes"
          % (drone_id, duration_ms, frame_count, n_pos, n_light, n_event,
             n_seg, max_dev_um, flags, len(data)))


def main():
    args = sys.argv[1:]
    if len(args) >= 2 and args[0] == '--check':
        check(args[1])
        return
    out = args[0]
    duration_s = int(args[1]) if len(args) > 1 else 60
    drone_id = 7
    frame_ms = 1000
    shape = 'rect'
    alt_m = 5.0
    center = (0, 0)
    if '--drone-id' in args:
        drone_id = int(args[args.index('--drone-id') + 1])
    if '--frame-ms' in args:
        frame_ms = int(args[args.index('--frame-ms') + 1])
    if '--shape' in args:
        shape = args[args.index('--shape') + 1]
        if shape not in SHAPE_R:
            raise SystemExit("unknown shape '%s' (want %s)"
                             % (shape, ','.join(sorted(SHAPE_R))))
    if '--alt-m' in args:
        alt_m = float(args[args.index('--alt-m') + 1])
    if '--center' in args:
        cx, cy = args[args.index('--center') + 1].split(',')
        center = (int(cx), int(cy))
    with open(out, 'wb') as f:
        f.write(generate(duration_s=duration_s, drone_id=drone_id,
                         frame_ms=frame_ms, shape=shape, alt_m=alt_m,
                         center=center))
    print("wrote %s (%us show, %ums frames, shape %s, alt %.1fm, "
          "center %s)" % (out, duration_s, frame_ms, shape, alt_m, center))
    check(out)


if __name__ == '__main__':
    main()
```

- [ ] **Step 4: 三方断言之一通过 + 生成器自校验通过**

Run:
```bash
cd /home/goalizc/ardupilot
python3 Tools/autotest/show_multi/check_golden.py
python3 Tools/autotest/show_multi/gen_show.py /tmp/show60.bin 60 --shape rect
python3 -m flake8 --max-line-length=127 Tools/autotest/show_multi/check_golden.py
```
Expected:
```
OK: golden v3 161 bytes, crc 0x39608d6a, segments TAKE,PERF, first (0, 0, 0, 5000), last (20000, 5000, 5000, 8000)
wrote /tmp/show60.bin (60s show, 1000ms frames, shape rect, alt 5.0m, center (0, 0))
OK: v3 drone_id=7 duration=60000ms frames=... (pos=..., light=2 event=0) segments=3 max_dev=0um flags=0x01 total=... bytes
```
（flake8 无输出，退出码 0；`gen_show.py` 本身没有 `AP_FLAKE8_CLEAN` 标记，不纳入 CI lint，别顺手改它——那会是无关改动。）

- [ ] **Step 5: 提交**

```bash
cd /home/goalizc/ardupilot
git add Tools/autotest/show_multi/gen_show.py Tools/autotest/show_multi/check_golden.py
git commit -m "Tools: autotest generate v3 show files and check the golden file"
```

---

### Task 9: SITL 夹具升 v3、修 D1 语义、灯光线性插值断言

**Files:**
- Modify: `Tools/autotest/arducopter.py`（`_show_crc32` 7184-7190、`_build_show_file` 7192-7237、`test_show_load` 的 loader 断言 7257、`test_show_protocol` 7283、`test_show_light` 7503-7568、`test_show_full_flow` 7589、`_dist_to_polyline` 7688-7705 的注释、`test_show_trajectory` 7707-7843）

**Interfaces:**
- Consumes：Task 8 的 v3 字节契约（同一份常量在测试里独立写出）；阶段 1 的固件（见"阶段 1 接口假设"第 4/5 条）。
- Produces：`_build_show_file(corrupt_crc=False, duration_ms=5000, trajectory=None, light_events=None, max_dev_um=0)`，其中 `trajectory` 是 `(t_ms, x_east_mm, y_north_mm, z_up_mm)`、`light_events` 是 `(t_ms, r, g, b)`；`test_show_light` 改为断言"颜色确实被插值"；`test_show_trajectory` 的语义修正后用 `SHOW_CTRL_RATE_HZ` 环境变量驱动 §6.7 的频率实验。

- [ ] **Step 1: 替换 CRC helper 与造文件夹具**

把 `Tools/autotest/arducopter.py:7184-7237`（`_show_crc32` 与 `_build_show_file` 全函数）替换为：

```python
    def _show_crc32(self, data, crc=0):
        '''CRC-32 matching AP_Math crc_crc32: init 0, no final xor, poly 0xEDB88320'''
        for byte in data:
            crc ^= byte
            for _ in range(8):
                crc = (crc >> 1) ^ (0xEDB88320 & -(crc & 1))
        return crc

    def _build_show_file(self, corrupt_crc=False, duration_ms=5000,
                         trajectory=None, light_events=None, max_dev_um=0):
        # Build a v3 event-stream show file (spec §3: 36-byte header, crc32 at
        # header offset 32 = absolute 36, segment table from absolute 40).
        # trajectory is a list of (t_ms, x_east_mm, y_north_mm, z_up_mm)
        # position frames; light_events is a list of (t_ms, r, g, b) light
        # frames - v3 light frames carry ONE overall colour (no per-pixel
        # index) and the aircraft interpolates linearly between them.
        # Both merge into one event stream whose t_ms must be STRICTLY
        # increasing, so the defaults keep light frames off position times.
        # The crc covers [4,36) + [40,EOF): every byte after the magic except
        # the stored crc field itself.
        HEADER_SIZE = 36
        CRC_OFFSET = 32
        POS_FRAME_SIZE = 17
        LIGHT_FRAME_SIZE = 8
        FLAG_POSITION_VERIFIED = 0x01
        payload = bytearray()
        if trajectory is None:
            # x = 东 east, y = 北 north, z = 上正 up (v3 axes; the old fixture
            # wrote z = -5000 "down positive", which the up-positive consumer
            # read as 5 m BELOW home - half of D1)
            trajectory = [(duration_ms // 2 * i, 100 * i, 0, 5000)
                          for i in range(3)]
        if light_events is None:
            light_events = [(1, 255, 0, 0),
                            (duration_ms // 2 + 1, 0, 255, 0)]
        segments = [(b'TAKE', 0, duration_ms // 2),
                    (b'PERF', duration_ms // 2, duration_ms)]
        events = []
        for (t, x, y, z) in trajectory:
            events.append((t, 1, x, y, z))
        for (t, r, g, b) in light_events:
            events.append((t, 2, r, g, b))
        events.sort(key=lambda e: (e[0], e[1]))
        n_pos = sum(1 for e in events if e[1] == 1)
        n_light = len(events) - n_pos
        payload += struct.pack('<BBHIIIIIIB3x', 3, FLAG_POSITION_VERIFIED, 7,
                               duration_ms, len(events), n_pos, n_light, 0,
                               max_dev_um, len(segments))
        payload += b'\x00\x00\x00\x00'          # crc32 placeholder [36,40)
        for (name, start, end) in segments:
            payload += struct.pack('<4sII', name[:4].ljust(4, b'\x00'),
                                   start, end)
        for e in events:
            if e[1] == 1:
                payload += struct.pack('<BIiii', e[1], e[0], e[2], e[3], e[4])
            else:
                payload += struct.pack('<BIBBB', e[1], e[0], e[2], e[3], e[4])
        body = bytearray(b'SHOW' + bytes(payload))
        crc = self._show_crc32(bytes(body[4:4 + CRC_OFFSET]))        # [4,36)
        crc = self._show_crc32(bytes(body[4 + HEADER_SIZE:]), crc)   # [40,EOF)
        if corrupt_crc:
            crc ^= 1
        body[4 + CRC_OFFSET:4 + CRC_OFFSET + 4] = struct.pack('<I', crc)
        return bytes(body)
```

- [ ] **Step 2: 把树内其余 3 处 loader 断言改成阶段 1 的新文案**

阶段 1 的载入成功文案是 `Show loaded: %u pos, %u light, %u evt`（这是阶段 1 定稿的新格式，工具与固件两侧都已统一）。默认夹具是 **3 个位置帧 + 2 个灯帧 + 0 个事件**，因此这三处都断言 `Show loaded: 3 pos, 2 light, 0 evt`。逐处替换：

`Tools/autotest/arducopter.py:7257`（`test_show_load`，同时把上面那段"消息被截断所以只断言前缀"的注释改掉——新文案 32 字符，整串断言成立）：
```python
        # The match string is the whole message: with the v3 counts
        # ("3 pos, 2 light, 0 evt") it is 32 characters, well inside the
        # 50-character MAVLink STATUSTEXT limit.
        self.wait_statustext("Show loaded: 3 pos, 2 light, 0 evt",
                             timeout=10, the_function=lambda: trigger_reload(0))
```

`Tools/autotest/arducopter.py:7283`（`test_show_protocol`）：
```python
        self.wait_statustext("Show loaded: 3 pos, 2 light, 0 evt",
                             timeout=10, the_function=trigger_reload)
```

`Tools/autotest/arducopter.py:7589`（`test_show_full_flow`）：
```python
        self.wait_statustext("Show loaded: 3 pos, 2 light, 0 evt",
                             timeout=10, the_function=trigger_reload)
```

Run:
```bash
cd /home/goalizc/ardupilot && BUILDLOGS=/home/goalizc/ardupilot/sitl/buildlogs \
  Tools/autotest/autotest.py build.Copter test.Copter.test_show_load \
    test.Copter.test_show_protocol 2>&1 | tail -5
```
Expected: `PASSED 2 tests`（`Show loaded: 3 pos, 2 light, 0 evt` 命中；`bad checksum` 分支仍能触发），且树内不再有任何用例等待 v2 的计数文案。

- [ ] **Step 3: 替换 `test_show_light`（按 §6.4 的线性插值新语义改写）**

把 `Tools/autotest/arducopter.py:7503-7568`（整个 `test_show_light`）替换为：

```python
    def test_show_light(self):
        '''P4: the overall-colour light track is linearly interpolated on the
        show clock and reported via statustext for SITL verification'''
        self.context_set_speedup(1)
        show_dir = "./show"
        show_path = os.path.join(show_dir, "show.bin")
        os.makedirs(show_dir, exist_ok=True)
        duration_ms = 12000
        # v3: one overall colour per light frame, no per-pixel index, and the
        # aircraft interpolates linearly between frames (spec §6.4).  The
        # position frames avoid the light times: the stream is strictly
        # monotonic in t.
        traj = [(0, 0, 0, 5000), (4000, 0, 0, 5000), (8000, 0, 0, 5000),
                (12000, 0, 0, 5000)]
        light_events = [
            (1000, 255, 0, 0),      # red
            (5000, 0, 255, 0),      # green (linear ramp red -> green)
            (9000, 0, 0, 255),      # blue  (linear ramp green -> blue)
        ]
        with open(show_path, "wb") as f:
            f.write(self._build_show_file(duration_ms=duration_ms,
                                          trajectory=traj,
                                          light_events=light_events))

        def trigger_reload():
            self.run_cmd(mavutil.mavlink.MAV_CMD_USER_1, p1=0,
                         want_result=mavutil.mavlink.MAV_RESULT_ACCEPTED)
        # 4 position frames + 3 light frames + 0 events, v3 count wording
        self.wait_statustext("Show loaded: 4 pos, 3 light, 0 evt",
                             timeout=10, the_function=trigger_reload)

        self.wait_ready_to_arm()
        self.set_message_rate_hz(mavutil.mavlink.MAVLINK_MSG_ID_SYSTEM_TIME, 1)
        tstart = self.get_sim_time()
        m = None
        while self.get_sim_time_cached() < tstart + 20:
            m = self.mav.recv_match(type='SYSTEM_TIME', blocking=True, timeout=1)
            if m is not None and m.time_unix_usec > 0:
                break
        if m is None or m.time_unix_usec == 0:
            raise NotAchievedException("Did not receive valid SYSTEM_TIME")
        unix_offset_msec = 17000 * 86400 + 520 * 604800 * 1000 - 18000
        tow_ms = ((m.time_unix_usec // 1000) - unix_offset_msec) % (604800 * 1000)
        start_tow = (tow_ms // 1000 + 15) % 604800
        if start_tow < tow_ms // 1000:
            raise NotAchievedException("GPS week boundary too close to schedule a start time")
        origin = self.mav.location()
        self.set_parameters({
            "SHOW_START_TIME": start_tow,
            "SHOW_START_MSEC": 0,
            "SHOW_TAKEOFF_ALT": 5,
            "SHOW_POST_ACTION": 2,
            "DISARM_DELAY": 0,
            "SHOW_ORIGIN_LAT": int(origin.lat * 1e7),
            "SHOW_ORIGIN_LNG": int(origin.lng * 1e7),
            "SHOW_ORIGIN_AMSL": 0,
            "SHOW_ORIENTATION": 0,
        })
        self.arm_vehicle()
        self.change_mode(31)
        self.wait_statustext("Show stage: performing", timeout=60)
        # Collect every reported colour during the show.  The v2 track was a
        # zero-order hold, so only the frame colours could ever appear; with
        # linear interpolation the report must pass through intermediate
        # values.  Asserting an intermediate green is therefore a real test of
        # the new semantics and is robust to report rate jitter.
        colours = []
        tstart = self.get_sim_time()
        while self.get_sim_time_cached() < tstart + 8:
            m = self.mav.recv_match(type='STATUSTEXT', blocking=True, timeout=5)
            if m is None:
                continue
            if 'Show light: ' not in m.text:
                continue
            hexs = m.text.split('Show light: ')[1].strip().split()[0]
            if len(hexs) < 6:
                continue
            colours.append((int(hexs[0:2], 16), int(hexs[2:4], 16),
                            int(hexs[4:6], 16)))
        self.progress("Show light colours seen: %s" % str(colours[:16]))
        if not colours:
            raise NotAchievedException("no 'Show light: RRGGBB' statustext seen")
        intermediates = [c for c in colours
                         if (0 < c[1] < 255) or (0 < c[0] < 255 and c[1] > 0)]
        if not intermediates:
            raise NotAchievedException(
                "light track was never interpolated (zero-order hold?): %s"
                % str(colours))
        if len(set(colours)) < 3:
            raise NotAchievedException(
                "expected at least three distinct colours, got %s"
                % str(set(colours)))
        self.wait_statustext("Show stage: rtl", timeout=40)
        self.wait_altitude(0, 1, relative=True, timeout=60)
        self.delay_sim_time(2, reason="vehicle to settle on the ground")
        self.disarm_vehicle(force=True)
```

- [ ] **Step 4: 修正轨迹坐标系并重写 `test_show_trajectory`（D1 的直接修复）**

先把 `Tools/autotest/arducopter.py:7688-7689` 的 `_dist_to_polyline` 文档串改为说明它吃的是**show 帧**（x=東、y=北）而 `LOCAL_POSITION_NED` 是（x=北、y=東）：

```python
    def _dist_to_polyline(self, traj, x_east, y_north):
        '''minimum distance in metres from (x_east, y_north) in the show frame
        to the trajectory polyline (also the show frame: x=東 east, y=北 north).
        The caller converts LOCAL_POSITION_NED (x=north, y=east) into the show
        frame - passing m.x/m.y straight in was the second half of D1.'''
```

然后把 `Tools/autotest/arducopter.py:7707-7843`（整个 `test_show_trajectory`）替换为：

```python
    def test_show_trajectory(self):
        '''P3: the show performs a real choreography trajectory with tracking within tolerance,
        and the drift monitor triggers the error stage when tracking is impossible'''
        self.context_set_speedup(1)
        show_dir = "./show"
        show_path = os.path.join(show_dir, "show.bin")
        os.makedirs(show_dir, exist_ok=True)
        # The control rate is the §6.7 experiment knob: the firmware default is
        # still 10 Hz and this test does not change it, but the same test can
        # be re-run at 25/50 Hz without editing the file.
        ctrl_rate = float(os.environ.get('SHOW_CTRL_RATE_HZ', '10'))
        # 20s trajectory in the v3 show frame: x = 東 east, y = 北 north,
        # z = 上正 up, millimetres.  Hover 5s, fly 5m east, climb to 8m, hold
        # the last point for the final 6s so "the end position" is well defined
        # even with a second of sampling jitter.
        traj = [
            (0,     0,    0, 5000),
            (5000,  0,    0, 5000),
            (10000, 5000, 0, 5000),
            (14000, 5000, 0, 8000),
            (20000, 5000, 0, 8000),
        ]
        with open(show_path, "wb") as f:
            f.write(self._build_show_file(duration_ms=20000, trajectory=traj))

        def trigger_reload():
            self.run_cmd(mavutil.mavlink.MAV_CMD_USER_1, p1=0,
                         want_result=mavutil.mavlink.MAV_RESULT_ACCEPTED)
        # 5 position frames + 2 light frames + 0 events, v3 count wording
        self.wait_statustext("Show loaded: 5 pos, 2 light, 0 evt",
                             timeout=10, the_function=trigger_reload)

        self.wait_ready_to_arm()
        # schedule the start 15s ahead of the current GPS time-of-week
        self.set_message_rate_hz(mavutil.mavlink.MAVLINK_MSG_ID_SYSTEM_TIME, 1)
        tstart = self.get_sim_time()
        m = None
        while self.get_sim_time_cached() < tstart + 20:
            m = self.mav.recv_match(type='SYSTEM_TIME', blocking=True, timeout=1)
            if m is not None and m.time_unix_usec > 0:
                break
        if m is None or m.time_unix_usec == 0:
            raise NotAchievedException("Did not receive valid SYSTEM_TIME")
        unix_offset_msec = 17000 * 86400 + 520 * 604800 * 1000 - 18000
        tow_ms = ((m.time_unix_usec // 1000) - unix_offset_msec) % (604800 * 1000)
        start_tow = (tow_ms // 1000 + 15) % 604800
        if start_tow < tow_ms // 1000:
            raise NotAchievedException("GPS week boundary too close to schedule a start time")
        # the show coordinate system origin is the current vehicle position
        origin = self.mav.location()
        self.set_parameters({
            "SHOW_START_TIME": start_tow,
            "SHOW_START_MSEC": 0,
            "SHOW_TAKEOFF_ALT": 5,
            "SHOW_POST_ACTION": 2,
            "DISARM_DELAY": 0,
            "SHOW_VEL_FF_GAIN": 1.0,
            "SHOW_MAX_XY_ERR": 3.0,
            "SHOW_MAX_Z_ERR": 3.0,
            "SHOW_CTRL_RATE": ctrl_rate,
            "SHOW_ORIGIN_LAT": int(origin.lat * 1e7),
            "SHOW_ORIGIN_LNG": int(origin.lng * 1e7),
            "SHOW_ORIGIN_AMSL": 0,
            "SHOW_ORIENTATION": 0,
        })

        self.arm_vehicle()
        self.change_mode(31)
        self.wait_statustext("Show stage: performing", timeout=60)

        # Sample the actual position while performing.  The show clock phase
        # is unknown to the test (takeoff duration varies), so instead of a
        # per-sample phase comparison we check the distance from each sample
        # to the trajectory polyline (shape tracking) plus the end position.
        # LOCAL_POSITION_NED is (x=north, y=east) and the trajectory is
        # (x=east, y=north), so the comparison swaps the two - the second half
        # of the D1 defect was comparing them without the swap.
        self.context_set_message_rate_hz('LOCAL_POSITION_NED', 10)
        self.context_set_message_rate_hz('SYS_STATUS', 1)
        tstart = self.get_sim_time()
        max_dist = 0.0
        samples = 0
        saw_rtl = False
        max_load = 0
        end_ned = None
        while not saw_rtl and self.get_sim_time_cached() < tstart + 25:
            m = self.mav.recv_match(type=['LOCAL_POSITION_NED', 'STATUSTEXT',
                                          'SYS_STATUS'],
                                    blocking=True, timeout=5)
            if m is None:
                raise NotAchievedException("Lost mavlink stream")
            if m.get_type() == 'SYS_STATUS':
                max_load = max(max_load, m.load)
                continue
            if m.get_type() == 'STATUSTEXT':
                if 'Show stage: rtl' in m.text:
                    saw_rtl = True
                    # the last position before the post action: the vehicle is
                    # still on the final position frame, which RTL is about to leave
                    lp = self.mav.messages.get('LOCAL_POSITION_NED')
                    if lp is not None:
                        end_ned = (lp.x, lp.y, lp.z)
                continue
            dist = self._dist_to_polyline(traj, m.y, m.x)
            max_dist = max(max_dist, dist)
            samples += 1
        self.progress("Trajectory shape tracking: %u samples, max distance to track %.2f m"
                      % (samples, max_dist))
        # recorded for the §6.7 control-rate decision (peak ErrXY + CPU load)
        self.progress("Show control rate %.0f Hz: peak track error %.2f m, max CPU load %.1f%%"
                      % (ctrl_rate, max_dist, max_load / 10.0))
        if samples < 30:
            raise NotAchievedException("Too few trajectory samples: %u" % samples)
        if max_dist > 1.5:
            raise NotAchievedException("Trajectory tracking distance %.2f m exceeds 1.5 m" % max_dist)

        # the last position frame is (x=5000 east, y=0 north, z=8000 up) in the
        # show frame, i.e. NED (north=0, east=5, up=8)
        if end_ned is None:
            raise NotAchievedException("no LOCAL_POSITION_NED captured at the end of the show")
        end_err = math.hypot(end_ned[0] - 0.0, end_ned[1] - 5.0)
        self.progress("End position error: %.2f m (NED %.2f, %.2f, %.2f)"
                      % (end_err, end_ned[0], end_ned[1], end_ned[2]))
        if end_err > 2.0:
            raise NotAchievedException("End position error %.2f m exceeds 2.0 m" % end_err)
        # the climb proves the z axis: the old fixture wrote -8000 (down
        # positive) into an up-positive consumer, asking the vehicle to fly
        # 8 m BELOW home
        end_up = -end_ned[2]
        if abs(end_up - 8.0) > 2.0:
            raise NotAchievedException("End altitude %.2f m is not 8 m up" % end_up)

        if not saw_rtl:
            self.wait_statustext("Show stage: rtl", timeout=40)
        self.wait_altitude(0, 1, relative=True, timeout=60)
        self.delay_sim_time(2, reason="vehicle to settle on the ground")
        self.disarm_vehicle(force=True)

        # --- drift monitor: make tracking impossible and expect the error stage ---
        self.set_parameters({
            "SHOW_MAX_XY_ERR": 0.05,   # far below any real tracking error
            "SHOW_ORIGIN_LAT": int(origin.lat * 1e7),
            "SHOW_ORIGIN_LNG": int(origin.lng * 1e7),
            "SHOW_ORIGIN_AMSL": 0,
            "SHOW_ORIENTATION": 0,
        })
        self.wait_ready_to_arm()
        self.set_message_rate_hz(mavutil.mavlink.MAVLINK_MSG_ID_SYSTEM_TIME, 1)
        m = self.mav.recv_match(type='SYSTEM_TIME', blocking=True, timeout=5)
        tow_ms = ((m.time_unix_usec // 1000) - unix_offset_msec) % (604800 * 1000)
        start_tow = (tow_ms // 1000 + 15) % 604800
        self.set_parameters({"SHOW_START_TIME": start_tow})
        # leave SHOW mode and re-enter it so the mode initialiser runs again
        # for the second performance (the vehicle is still in mode 31 from
        # the first run, and re-issuing change_mode(31) would be a no-op)
        self.change_mode('LOITER')
        self.arm_vehicle()
        self.change_mode(31)
        self.wait_statustext("Show stage: performing", timeout=60)
        # tracking the trajectory is impossible with a 5cm tolerance, so the
        # drift monitor must flag it and fall back to landing
        self.wait_statustext("Show: drift exceeded", timeout=30)
        self.wait_statustext("Show stage: landing", timeout=30)
        self.wait_altitude(0, 1, relative=True, timeout=60)
        self.delay_sim_time(2, reason="vehicle to settle on the ground")
        self.disarm_vehicle(force=True)
```

- [ ] **Step 5: 跑这一条 SITL 用例确认 D1 关闭**

Run:
```bash
cd /home/goalizc/ardupilot && BUILDLOGS=/home/goalizc/ardupilot/sitl/buildlogs \
  Tools/autotest/autotest.py build.Copter test.Copter.test_show_trajectory 2>&1 | tail -8
```
Expected: `PASSED 1 tests` —— 关键两行进度是
`Trajectory shape tracking: <n> samples, max distance to track <x> m`（`x <= 1.5`）、
`End position error: <y> m (NED ..., ..., ...)`（`y <= 2.0`，且 `End altitude` 检查通过）。
**这是本阶段把 `test_show_trajectory` 从红（`End position error 5.30 m exceeds 2.0 m`）变回绿的那一步。**

- [ ] **Step 6: 提交**

```bash
cd /home/goalizc/ardupilot
git add Tools/autotest/arducopter.py
git commit -m "Tools: autotest use v3 show files and up-positive east/north axes"
```

---

### Task 10: SHOW 全用例回绿 + 10/25/50 Hz 实验与证据（验收）

**Files:**
- Create: `docs/superpowers/plans/2026-09-13-showfile-stage2-evidence.md`
- Modify（**仅当判据选中 25 Hz 时**）：`libraries/AC_ShowManager/AC_ShowManager.cpp:28`
- Test: 无新增单测（本任务是跑端到端验收与测量）

**Interfaces:**
- Consumes：Task 9 的 `SHOW_CTRL_RATE_HZ` 环境变量钩子与两行 progress 输出；Task 8 的 `check_golden.py`；Task 7 的 `grep` 结论。
- Produces：SHOW 全套 SITL 用例的绿色记录、§6.7 频率实验的原始数据与**按判据得出的**结论、（条件性）`SHOW_CTRL_RATE` 默认值提交。

- [ ] **Step 1: 跑整套 SHOW SITL 用例（spec §8.4）**

Run:
```bash
cd /home/goalizc/ardupilot && BUILDLOGS=/home/goalizc/ardupilot/sitl/buildlogs \
  Tools/autotest/autotest.py build.Copter test.Copter.test_show_mode \
    test.Copter.test_show_load test.Copter.test_show_full_flow \
    test.Copter.test_show_trajectory test.Copter.test_show_light \
    test.Copter.test_show_protocol 2>&1 | tail -6
```
Expected: `PASSED 6 tests`（含 `test_show_trajectory` 回绿）。
若某个用例红：**如实记录失败原文，不要继续**——先按 systematic-debugging 定位到是夹具、固件还是本计划的语义错误，修好对应的那一侧（阶段 1 的固件问题交回阶段 1，不要在本阶段改固件语义）。

- [ ] **Step 2: 生成超长/多形状文件做一次跨窗回归（不改代码，只验证生成器 v3 的规模语义）**

Run:
```bash
cd /home/goalizc/ardupilot
python3 Tools/autotest/show_multi/gen_show.py /tmp/long.bin 1800 --frame-ms 100 --shape circle
python3 Tools/autotest/show_multi/gen_show.py --check /tmp/long.bin
python3 Tools/autotest/show_multi/check_golden.py
```
Expected: `OK: v3 drone_id=7 duration=1800000ms frames=... segments=3 max_dev=0um flags=0x01 ...`、最后一条 `OK: golden v3 161 bytes, crc 0x39608d6a, ...`。（v2 时代的 18001 帧对照数字只作规模参考，不再要求帧数相同；本轮只要求 `check()` 全过、无 trailing bytes、`t` 严格单调。）

- [ ] **Step 3: §6.7 的 10/25/50 Hz 对比实验**

Run（每次跑完**立刻**把两行 progress 原样抄进证据文档，三组都用同一条轨迹、同一次 build）：
```bash
cd /home/goalizc/ardupilot
BUILDLOGS=/home/goalizc/ardupilot/sitl/buildlogs Tools/autotest/autotest.py build.Copter
for R in 10 25 50; do
  echo "=== SHOW_CTRL_RATE_HZ=$R ==="
  BUILDLOGS=/home/goalizc/ardupilot/sitl/buildlogs SHOW_CTRL_RATE_HZ=$R \
    Tools/autotest/autotest.py --no-clean test.Copter.test_show_trajectory 2>&1 \
    | grep -E "Trajectory shape tracking|Show control rate|End position error|PASSED|FAILED"
done
find sitl/buildlogs -name '*.BIN' -newermt '-30 minutes' -printf '%s %p\n' | sort -n | tail -3
```
Expected: 三组都 `PASSED`；每组都有
`Show control rate <R> Hz: peak track error <x> m, max CPU load <cpu>%`
以及 `Trajectory shape tracking: ... max distance to track <x> m`。
记录三组的峰值 `ErrXY`（取 `max distance to track` 与 `End position error` 中较大的那个，并在文档里说明取法）、日志量（`ls -l` 的 `.BIN` 字节数）、峰值 CPU load。

- [ ] **Step 4: 写证据文档（只写实测输出）**

创建 `docs/superpowers/plans/2026-09-13-showfile-stage2-evidence.md`，内容必须**只包含实测结果**：

1. 环境与命令（`autotest.py` 的完整命令行、`SHOW_CTRL_RATE_HZ` 取值、构建是否复用）；
2. Step 1 的 6 条用例结果原文（`PASSED`/`FAILED` 行）；
3. Step 2 的 `check()` 与 `check_golden.py` 原始输出；
4. 三方黄金断言的运行证据：`./build/sitl/tests/test_show_golden`（C++）、`node --test test/golden.test.js`（JS）、`python3 Tools/autotest/show_multi/check_golden.py`（Python），三条命令 + 各自的关键输出行；
5. Task 7 Step 3 的 `grep` 结论（渲染层不消费灯光颜色，本阶段不改渲染代码，无散色值）；
6. 频率实验表：`10/25/50 Hz` × `峰值 ErrXY / CPU 峰值 / .BIN 字节数 / PASSED`；
7. **结论**：逐字引用 spec §6.7 的判据——
   > 在同一舞步上分别以 10/25/50 Hz 跑 `test_show_trajectory`，比较峰值 `ErrXY`、日志量与任务 CPU 余量。若 25 Hz 的峰值 `ErrXY` 不劣于 10 Hz 且 CPU 余量 ≥ 20%，默认取 25 Hz；否则保持 10 Hz。
   然后写实测是否满足（CPU 余量 = `100 − peak CPU load`；**若三组的 peak load 都是 0**，说明 SITL 未提供可用的 CPU 余量读数——此时判据的 CPU 项不可评估，按判据的保守分支**保持 10 Hz**，并把这个事实写进文档，不得编造余量数字）；
8. **未做/受限项**：例如 100 机上传基线属阶段 0、本阶段未做；真机 P7 未做。

- [ ] **Step 5: 按判据决定默认值（条件性提交）**

若 Step 3/4 的结论是"默认取 25 Hz"，做**这一行**修改并单独提交（`AC_ShowManager:` 子系统）：

`libraries/AC_ShowManager/AC_ShowManager.cpp:28`：
```cpp
    AP_GROUPINFO("CTRL_RATE", 1, AC_ShowManager, _ctrl_rate_hz, 25.0f),
```
Run:
```bash
cd /home/goalizc/ardupilot
git add libraries/AC_ShowManager/AC_ShowManager.cpp
git commit -m "AC_ShowManager: default the show control rate to 25Hz"
BUILDLOGS=/home/goalizc/ardupilot/sitl/buildlogs \
  Tools/autotest/autotest.py build.Copter test.Copter.test_show_trajectory 2>&1 | tail -3
```
Expected: `PASSED 1 tests`。

若结论是"保持 10 Hz"：**不动固件**，在证据文档里写明"判据不成立，默认值保持 10"，本步骤不产生提交。

- [ ] **Step 6: 收尾门禁 + 提交证据**

Run:
```bash
cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/ 2>&1 | tail -4
cd /home/goalizc/ardupilot && ./build/sitl/tests/test_show_golden
python3 Tools/autotest/show_multi/check_golden.py
cd /home/goalizc/ardupilot/Tools/show_gcs && WAYLAND_DISPLAY=wayland-0 \
  /usr/bin/electron tools/ui_drive.js --no-sandbox --disable-gpu \
  --disable-dev-shm-usage --ozone-platform=wayland --enable-unsafe-swiftshader 2>&1 | tail -2
cd /home/goalizc/ardupilot && python3 Tools/scripts/check_branch_conventions.py --base-branch origin/show-mode
```
Expected: `fail 0`、`[  PASSED  ] 2 tests.`、`OK: golden v3 161 bytes, crc 0x39608d6a, ...`、`ui_drive: 101/101 passed`、`All checks passed.`

```bash
cd /home/goalizc/ardupilot
git add docs/superpowers/plans/2026-09-13-showfile-stage2-evidence.md
git commit -m "docs: record the stage-2 v3 tooling and control-rate evidence"
```

---

## 执行顺序

T1 → T2 → **T1b** → T3 → T4 → T5 → T6 → T7 → T8 → T9 → T10。

硬依赖：T2 用 T1（`checkStructure`）；**T1b 用 T1 的采样器 + T2 的 `buildShow`（`exportTrack` 就是导出路径，否定对照必须真的走到"建字节"前一步），所以它的编号是 1b、执行位置在 T2 之后、T3 之前**；T3/T4/T5 用 T1+T2；T4 另用 T1b 的 `exportTrack`（写入端不得绕开 §5.4(a) 门）；T6 用 T5 的 CLI；T7 用 T6 的入库文件；T8 用 T6 的入库文件；T9 用 T8 的 v3 契约（语义上同源，实现上独立）；T10 用 T9。T6 是唯一一个 `AC_ShowManager:` 提交（T10 若判据选中 25 Hz 会追加一个，见 T10 Step 5），T8/T9/T10 的 SITL 部分依赖阶段 1 已落地（见"阶段 1 接口假设"）。

## 本计划不覆盖的部分（已按子系统拆成后续计划）

| 归属 | 内容 |
|---|---|
| 阶段 0（已规划） | `uploader.js` 的非法 RENAME、`tools/upload_bench.js`、千架上传基线实测（spec §7.2/§7.3 度量/§8.1） |
| 阶段 1（并行规划中） | 固件 v3：`ShowFile.h`/`ShowFileParser`/`ShowStreamReader`/`ShowPlayer`/`ShowLightPlayer`/`mode_show.cpp`（去 vel/yaw、派生 FF、不控制偏航、灯光插值、事件、载入期三道校验、`SHOW_MAX_SPEED`） |
| 阶段 3 | 上传通道工程：请求流水线、断点续传、分级重试、并发调度、用文件 CRC 跳过未变文件（本阶段把 `parseShow().info.crc` 变成**真值**，正是它的前置）、就绪报告集成（spec §7.3/§7.4） |

## Self-Review

- **spec 覆盖**：§3 布局 → T2（写入）/T3（读取）/T6（C++ 断言）；§3.1 `SHOW_MAX_FRAME_SIZE` 具名常量 → T2 的 `frameSize`/常量 + T3 的读端（不写死数字）；§3.2 段表（写有意义的名字、GCS 读出）→ T2/T3/T4/T8；§3.3 与 v2 的差异 → 各任务的断言；§4 版本政策（写入端发 3、GCS 只收 3 并显式拒 1/2、修掉 `crc: 0`、改写"v1 still parses"测试）→ T2/T3/T4/T8/T9；§5.1 时空误差 → T1 的 `the epsilon is space-time, not distance to the path`；§5.2 二分 + 强制断点 → T1；§5.3 四条结构约束（含"故意违反被拒")→ T1 的 `checkStructure` 负向用例 + T2/T3 的写入/读取拒绝；**§5.4(a) 可行性门（最大速度 / 最大向心加速度 `v²/R` / 最大爬升率 + 超限拒绝导出 + 不得静默通过）→ T1b 的 `checkFeasibility`（三项检查各一条负向用例 + 一条"全项合规"用例）+ T1b 的导出路径否定对照（`exportTrack` 拒绝且不返回字节）+ T4 驱动真 CLI 的三条用例（退出码 3、不落盘、force 时 WARNING + `show-init.json.feasibility_overrides` 留痕）**；§5.4(b) 回放比对 + 写 `max_dev_um` + 超限不静默 → T1 `measureMaxDevUm`/`EPSILON_EXCEEDED` + T1b 的 `exportTrack` + T2/T4 写头 + T5 冻结；§5.5 ε 默认/范围（1 cm 默认、5 mm–10 cm）→ T1 `validateEps` 的范围用例 + T1b 的"越界必须从导出路径抛出"用例；§5.6 分档表 → T1 的 9 格单测；§6.7 频率实验与判据 → T10；§6.8 `max_dev_um`/`flags` 可见性 → T3 的 `info.maxDevUm/flags` + `loadShowset` 透传 + T7 的 `flags=0` 用例；§8.4 端到端几何回绿 → T9/T10；§8.5 黄金文件三方 → T6/T7/T8（+ T10 的并列证据）；§8.6 工具端契约与负向用例 → T1/T1b；§8.7 只增不减 → 每个任务的 `node --test` 步骤。D1 → T9 Step 5；D3 → T4 Step 1/4；D4 → T3 Step 1/4。**未覆盖**：§7 的上传通道（阶段 0/3，已列明），§6.0-§6.6 的固件行为（阶段 1）。
- **无占位符**：每个代码步骤都给了可整段粘贴的完整实现；每个验证步骤都给了命令与期望输出；T10 的证据文档要求填**实测值**（本任务性质，不是占位符），并显式禁止编造 CPU 余量。
- **类型/命名一致**：`checkStructure(samples, durationMs)` 由 T1 定义、T2/T3/T1b 复用；`buildShow({...})` 在 T2 定义并被 T4/T5/T6 的断言调用，`T1b` 的 `exportTrack` 是二者之上的导出路径（T4 的写入端必须走它，不能自己拼字节），而 T4 的 `tools/make_showset.js::buildShow(xe, yn, droneId, durationMs, count, opts)` 保持旧签名（`tools/ui_drive.js` 不改）；§5.4(a) 的限制对象在 T1b 是 `{maxSpeedMps, maxAccelMps2, maxClimbMps}`，T4 的 CLI 旗标是 `--max-speed-mps/--max-accel-mps2/--max-climb-mps`（同一组值，命名风格随两侧惯例）；`crc32Show`/`CRC_FIELD_START = 36`/`HEADER_SIZE = 36`/`SEGMENT_TABLE_OFFSET = 40` 三处（T2/T3/T4）与 C++/Python 侧同值；黄金字面值 `161`/`0x39608d6a` 在三端各自独立写死。
- **已知风险**：① 阶段 1 的接口名若与"阶段 1 接口假设"不一致，T6/T9 需要改调用点（契约值不变）；② `test_show_light` 的插值断言依赖固件按 10 Hz 汇报灯光颜色（若阶段 1 改为"仅在变化时汇报"，中间色仍会汇报，断言仍成立）；③ `SYS_STATUS.load` 在 SITL 可能恒为 0 → T10 已把这种情况写成"CPU 项不可评估 → 按判据保守分支保持 10 Hz"，不编数字；④ §5.4(a) 的向心加速度用"三个连续样本的外接圆半径"近似（理由写在 T1b 的模块注释里），因此**180° 折返这类速度不连续点会被算成零向心加速度**（三点共线，R→∞）：这是本近似的公开局限，已在模块注释里写明；真正的圆弧（检查存在的理由）是精确的，且折返在文件里是 §5.2 的强制断点，不是被忽略的曲线段。若现场需要在折返处也设限，由工具端在折返附近加密采样或局部减小 ε（spec §9 的既有处置）。
