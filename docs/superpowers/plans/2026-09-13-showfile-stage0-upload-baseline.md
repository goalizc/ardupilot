# 舞步 v3 · 阶段 0（上传正确性 + 千架上传基线实测）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 修掉"上传成功却报失败"的协议缺陷，并建立千架上传的可重复基线测量——它是 spec §8.1 的第一条验收项，也是 ε 默认值、分片策略、是否压缩的**唯一决策依据**。

**Architecture:** 两件事。① `fleet/uploader.js` 的最后一个 FTP 操作是 `RENAME(size=0)`，而固件 `GCS_FTP.cpp:657-677` 对 `size == 0` 回 `InvalidDataSize` → 字节已落盘却报失败；因为 `OPEN_FILE_WO` 打开的**就是最终路径**，这一步本身也是多余的，直接删除并让它进入 `TERMINATE`。② 新增 `tools/upload_bench.js`：合成指定大小的文件，按可配并发驱动 N 架 SITL 的 FTP 会话，统计**总时长 / 分片数 / 往返次数 / 失败率**，产出可比数据。

**Tech Stack:** Node（零构建，`node --test`）、MAVLink FTP（`link/ftp.js` 的 FAB 编解码）、SITL 机队（`tools/sitl_fleet_up.sh`）。

**Spec:** `docs/superpowers/specs/2026-09-13-showfile-v3-and-upload-design.md`（本计划覆盖 §7.2、§7.3 的度量部分、§8.1）

## Global Constraints

- 改动只在 `Tools/show_gcs/` 与 `docs/` 内；**不改固件**、不碰 `modules/`、不动任何参数索引。
- 提交前缀：CI 取**冒号前**那段作为子系统名，并要求该提交内**所有**文件都属于它。所以 `Tools/show_gcs/**` 的提交写作 **`Tools: show_gcs …`**（前缀是 `Tools`，冒号后是描述），`docs/**` 的提交写作 `docs:`。**不要**写成 `Tools/show_gcs: …`（`Tools/show_gcs` 不在允许列表里，CI 会拒）。
- 零构建：不引打包器、不加依赖、不改 `renderer/index.html` 的 CSP。
- **不修好 Rename 缺陷之前，不得采集任何吞吐数据**（spec §7.2：那是假数据）。
- 上传窗口是**配置项**，本期不拍数字（spec §7.5）；本计划只产出测量结果与建议。
- 基线（2026-09-13 实测）：`cd Tools/show_gcs && node --test test/` = **235 pass / 0 fail**；`ui_drive --enable-unsafe-swiftshader` = **101/101**。只增不减。Task 1/2/3 落地后本机实测已是 **242 pass / 0 fail**（证据文档附录 B）；Task 3b 在 242 之上只做加法（新增 7 条），**不得**删改既有断言。
- **Task 4 的基线测量需要上传通道真的能跑通**：`link/fleet_link.js` 的回复偏移（F1）、`sitl_fleet_up.sh` 的 `show/` 目录（F2）、`fleet/uploader.js` 的 seq/回复归属（F3）都由 **Task 3b** 修；在这三者落地之前，任何"上传基线"都不存在，**也不得用 scratch 探针的数字充数**（证据文档 §4.2 明确那些不是基线）。
- 跑 SITL 相关命令必须带 `BUILDLOGS=<repo>/sitl/buildlogs`（否则 autotest 会试图写工作区外的 `/home/goalizc/buildlogs` 而直接退出）。
- 本机无 GPU 时 `ui_drive` 需 `--enable-unsafe-swiftshader`；命令见 Task 4 Step 6。
- 上传目标路径固定 `/show/show.bin`；MAVLink FTP 单次 WRITE 上限 239 字节（`fleet/uploader.js:10` 的 `CHUNK`），**不得调大**（固件 size 字段是 uint8）。

---

### Task 1: 修 FTP opcode 表（数值抄错 → 上传从未成功过）

**Files:**
- Modify: `Tools/show_gcs/link/ftp.js:5-8`
- Test: `Tools/show_gcs/test/ftp.test.js`（追加一条）

**Interfaces:**
- Consumes: 固件权威枚举（生成的 MAVLink 头）`build/sitl/libraries/GCS_MAVLink/include/mavlink/v2.0/common/common.h`：
  `MAV_FTP_OPCODE_TERMINATESESSION=1`(:2234)、`MAV_FTP_OPCODE_WRITEFILE=7`(:2240)、`MAV_FTP_OPCODE_OPENFILEWO=11`(:2244)、`MAV_FTP_OPCODE_RENAME=13`(:2246)、`MAV_FTP_OPCODE_CALCFILECRC=14`(:2247)。
- Produces: `FTP_OP = { TERMINATE: 1, RENAME: 13, OPEN_FILE_WO: 11, WRITE: 7, ACK: 128, NAK: 129 }`，且**数值被测试钉死**（而不是只钉符号一致性）。

- [ ] **Step 1: 写失败测试（钉死数值）**

`Tools/show_gcs/test/ftp.test.js` 追加：

```js
// ftp.test.js 追加。
// 注意：本文件顶部第 5 行**已经**导入了 FTP_OP，第 3 行导入了 assert ——
// 这里绝不能再写 `const { FTP_OP } = require('../link/ftp.js')`：重复的 const
// 声明会让整个测试文件 SyntaxError（本仓库已经因为同类问题炸过一次）。
// The opcodes are MAVLink WIRE values, not an internal enum: a wrong number is
// rejected by the firmware's default branch (GCS_FTP.cpp:679-687 -> NAK
// UnknownCommand), which is exactly how this file shipped a table that had
// never transferred a byte.  Pin the NUMBERS.  The pre-existing tests only
// round-tripped FTP_OP.WRITE into a FAB and back, which is invariant under any
// wrong value — that is why the wrong table stayed green.
test('FTP opcodes match the generated MAVLink enum', () => {
    assert.strictEqual(FTP_OP.TERMINATE, 1);
    assert.strictEqual(FTP_OP.WRITE, 7);
    assert.strictEqual(FTP_OP.OPEN_FILE_WO, 11);
    assert.strictEqual(FTP_OP.RENAME, 13);
    assert.strictEqual(FTP_OP.ACK, 128);
    assert.strictEqual(FTP_OP.NAK, 129);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/ftp.test.js`
Expected: FAIL 4 条 —— `TERMINATE` 2≠1、`WRITE` 117≠7、`OPEN_FILE_WO` 115≠11、`RENAME` 5≠13；`ACK`/`NAK` 两条本就正确、应 PASS。

- [ ] **Step 3: 改表**

`Tools/show_gcs/link/ftp.js` 第 5-8 行的 `FTP_OP` 换成：

```js
// MAVLink FTP opcodes.  These are WIRE VALUES from the generated MAVLink
// enum (MAV_FTP_OPCODE_* in common.h); the firmware switches on them and
// answers UnknownCommand for anything it does not know, so they must match
// byte for byte.  test/ftp.test.js pins each number.
const FTP_OP = {
    TERMINATE: 1, RENAME: 13,
    OPEN_FILE_WO: 11, WRITE: 7, ACK: 128, NAK: 129,
};
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/ftp.test.js`
Expected: PASS（原有用例 + 新增 1 条）。

- [ ] **Step 5: 留证据——数值不是凭空来的**

Run:
```bash
cd /home/goalizc/ardupilot && grep -n "MAV_FTP_OPCODE_\(TERMINATESESSION\|WRITEFILE\|OPENFILEWO\|RENAME\|CALCFILECRC\|ACK\|NAK\)" \
  build/sitl/libraries/GCS_MAVLink/include/mavlink/v2.0/common/common.h
```
Expected: 打印出 1/7/11/13/14/128/129。**把这段原文抄进报告**（若该路径不存在，先 `./waf configure --board sitl` 生成 mavlink 头再比对）。测试钉的是常量，常量必须来源于固件枚举——两者都要有。

- [ ] **Step 6: 跑全量单测**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/ 2>&1 | tail -4`
Expected: `pass 236`（235 + 1），`fail 0`。

- [ ] **Step 7: 提交**

```bash
git add Tools/show_gcs/link/ftp.js Tools/show_gcs/test/ftp.test.js
git commit -m "Tools: show_gcs fix the FTP opcode table to match the MAVLink enum"
```

---

### Task 2: 删掉上传末尾的非法 RENAME

**Files:**
- Modify: `Tools/show_gcs/fleet/uploader.js:51-66`
- Test: `Tools/show_gcs/test/uploader.test.js`（整体替换）

**Interfaces:**
- Consumes: `link/ftp.js` 的 `FTP_OP` / `encodeFab(seq, session, opcode, size, reqOpcode, ...)` / `decodeFab(fab)`；固件合同：`Rename` 要求 `data = "old\0new\0"`、`size = 两名长度含 NUL`，`size == 0` → NAK `InvalidDataSize`。
- Produces: `runUpload(handler, sysid, path, bytes, opts) -> Promise<{ok: boolean, reason?: string}>`（签名不变），其 FTP 操作序列变为 **OPEN_FILE_WO → WRITE×⌈size/239⌉ → TERMINATE**（不再有 RENAME）。

- [ ] **Step 1: 重写测试（先让它红）**

把 `Tools/show_gcs/test/uploader.test.js` 整体替换为：

```js
// uploader - drive a MAVLink FTP session to completion for one vehicle,
// using a handler that exposes sendFileTransfer(sysid, fab) and
// onFtpAck(cb) (from link/fleet_link.js).
//
// The fake below models the firmware's FTP contract closely enough to
// catch a malformed request, not merely to ACK everything: GCS_FTP.cpp
// validates each opcode before acting, and a client that ignores that
// validation will report success/failure incorrectly.
const test = require('node:test');
const assert = require('node:assert');
const { runUpload } = require('../fleet/uploader.js');
const { FTP_OP, decodeFab, encodeFab } = require('../link/ftp.js');

// MAV_FTP_ERR_INVALIDDATASIZE.  The tests assert the uploader's plumbing
// (NAK data[0] -> reason), not this number, so a mismatch with the mavlink
// header cannot make them lie.
const NAK_INVALID_DATA_SIZE = 3;

// firmwareRenameOk - GCS_FTP.cpp:657-677 accepts a rename only when the
// payload is "old\0new\0" and size counts both names including their NULs.
function firmwareRenameOk(f) {
    if (f.size === 0 || !f.data || f.data.length !== f.size) return false;
    const nul = f.data.indexOf(0);
    return nul > 0 && f.data[f.data.length - 1] === 0;
}

// fakeHandler - records every request; ACKs the well-formed ones and NAKs
// a malformed RENAME exactly as the firmware does.
function fakeHandler() {
    const sent = [];
    let ackCb = null;
    const nak = (sysid, f) => ackCb(sysid, encodeFab(f.seq, 0, FTP_OP.NAK,
        NAK_INVALID_DATA_SIZE, f.opcode, 0, 0,
        Buffer.from([NAK_INVALID_DATA_SIZE])));
    return {
        sent,
        onFtpAck: (cb) => { ackCb = cb; },
        sendFileTransfer: (sysid, fab) => {
            const f = decodeFab(fab);
            sent.push(f);
            if (f.opcode === FTP_OP.RENAME && !firmwareRenameOk(f)) {
                nak(sysid, f);
                return;
            }
            // TERMINATE is not answered, same as the firmware
            if (f.opcode !== FTP_OP.TERMINATE) {
                ackCb(sysid, encodeFab(f.seq, 0, FTP_OP.ACK, 0, f.opcode,
                    0, 0, Buffer.alloc(0)));
            }
        },
    };
}

test('runUpload drives open -> write(s) -> terminate', async () => {
    const h = fakeHandler();
    const bytes = Buffer.alloc(600, 0x41);   // 3 chunks at 239 B
    const r = await runUpload(h, 3, '/show/show.bin', bytes);
    assert.ok(r.ok, JSON.stringify(r));
    assert.strictEqual(h.sent[0].opcode, FTP_OP.OPEN_FILE_WO);
    const writes = h.sent.filter((f) => f.opcode === FTP_OP.WRITE);
    assert.strictEqual(writes.length, 3, '600 bytes -> 3 chunks');
    assert.deepStrictEqual(writes.map((f) => f.offset), [0, 239, 478]);
    assert.strictEqual(h.sent[h.sent.length - 1].opcode, FTP_OP.TERMINATE);
    // the redundant rename (which the firmware rejects) must be gone
    assert.ok(!h.sent.some((f) => f.opcode === FTP_OP.RENAME),
        'upload must not send RENAME: OPEN_FILE_WO already targets the final path');
});

// Negative control: proves the fake above really does reject a zero-size
// rename, so the assertion in the first test cannot pass vacuously.
test('the fake firmware rejects a zero-size rename (negative control)', () => {
    const h = fakeHandler();
    h.onFtpAck((_sysid, fab) => {
        const f = decodeFab(fab);
        assert.strictEqual(f.opcode, FTP_OP.NAK);
        assert.strictEqual(f.data[0], NAK_INVALID_DATA_SIZE);
    });
    h.sendFileTransfer(3, encodeFab(1, 0, FTP_OP.RENAME, 0, 0, 0, 0,
        Buffer.alloc(0)));
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/uploader.test.js`
Expected: FAIL —— 第一条测试报 `upload must not send RENAME...`（当前实现会发 `RENAME(size=0)`；第二条负向对照应 PASS）。

- [ ] **Step 3: 删掉 RENAME，直接收尾**

> **实现时发现的前置缺陷（必须一并修，已实测确认）**：`doWrite` 原来**先 `send` 再推进 `offset`**；而假固件（以及任何同 tick 回复）会在 `send()` 内部**同步**进入 `ackCb`，于是状态机读到的是**陈旧** `offset`，认为文件还没写完，在末尾多发一个 `WRITE(size=0, offset=600)` —— 实测在未改动的上传器上，这个畸形请求就出现在 `RENAME` 之前。它一直没被发现，**原因不是 RENAME** —— 评审用变异实验证明：无论有没有 RENAME 分支，这个畸形 WRITE 都会出现；真正的掩盖者是旧测试那条**弱断言** `writes.length >= 2`（它看不见末尾多出来的那个请求）。教训：**"至少 N 个"式的断言会把畸形请求放过去。**
> 因此**只删 RENAME 会让本任务 Step 1 的 `writes.length === 3` 断言变红（`4 !== 3`）**。修法是把 `offset` 的推进放到 `send` 之前，并把 `offset - data.length` 作为该分片的起始偏移：**异步链路下行为完全不变，只有同步 ACK 下才纠正**。
> 顺带的好处：通道上的 WRITE 数将等于 `⌈size/239⌉`，与 `planUpload` 的模型一致——否则 Task 3/4 统计的往返数会比模型多 1/机。

`Tools/show_gcs/fleet/uploader.js`：把 `ackCb` 里 `prev === 'write'` 与 `prev === 'rename'` 两个分支换成：

```js
            } else if (prev === 'write') {
                if (offset >= bytes.length) {
                    // No RENAME.  OPEN_FILE_WO already opened the FINAL path
                    // (/show/show.bin), so the rename was both redundant and a
                    // protocol error: the firmware's Rename handler rejects a
                    // zero-size request with InvalidDataSize
                    // (GCS_FTP.cpp:657-677), which made a fully written file
                    // report failure.
                    step = 'term';
                    send(FTP_OP.TERMINATE, 0, 0, null);
                    finish({ ok: true });
                } else {
                    setImmediate(doWrite);
                }
            }
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/uploader.test.js`
Expected: PASS 2/2。

- [ ] **Step 5: 跑全量单测**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/ 2>&1 | tail -4`
Expected: `pass 236`（235 + 新增 1 条），`fail 0`。

- [ ] **Step 6: 提交**

```bash
git add Tools/show_gcs/fleet/uploader.js Tools/show_gcs/test/uploader.test.js
git commit -m "Tools: show_gcs stop sending an invalid FTP rename after an upload"
```

---

### Task 3: 上传基准工具（合成文件 + 并发驱动 + 统计）

**Files:**
- Create: `Tools/show_gcs/tools/upload_bench.js`
- Create: `Tools/show_gcs/test/upload_bench.test.js`

**Interfaces:**
- Consumes: Task 2 的 `runUpload(handler, sysid, path, bytes, opts)`；`link/udp_collector.js` 的 `UdpCollector`、`link/fleet_link.js` 的 `makeHandler`；`fleet/manager.js` 的 `FleetManager`；`fleet/uploader.js` 的 `CHUNK`。
- Produces:
  - `planUpload(sizeBytes) -> {chunks: number, roundTrips: number}`（纯函数）
  - `runPool(items, limit, fn) -> Promise<Array>`（纯并发限制器）
  - `summarise(runs) -> {drones, ok, failed, bytes, chunks, roundTrips, wallMs, perDroneMs}`（纯函数）
  - CLI：`node tools/upload_bench.js --drones N --kb SIZE [--port P] [--concurrency C] [--timeout MS] [--path /show/show.bin] [--wait SEC]`

- [ ] **Step 1: 写失败单测**

创建 `Tools/show_gcs/test/upload_bench.test.js`：

```js
// upload_bench - the measuring tool's pure parts.  The CLI itself needs a
// running SITL fleet and is exercised by the stage-0 evidence run, not here.
const test = require('node:test');
const assert = require('node:assert');
const { planUpload, runPool, summarise } =
    require('../tools/upload_bench.js');

test('planUpload counts chunks at the protocol limit and the round trips',
    () => {
        // 239 B per WRITE (MAVLink FTP size is a uint8)
        assert.deepStrictEqual(planUpload(600), { chunks: 3, roundTrips: 5 });
        // the two file sizes the spec compares, pinned so the spec's table
        // cannot silently drift from this tool
        assert.strictEqual(planUpload(439 * 1024).chunks, 1881);
        assert.strictEqual(planUpload(29 * 1024).chunks, 125);
        assert.deepStrictEqual(planUpload(0), { chunks: 0, roundTrips: 2 });
    });

test('runPool keeps at most `limit` jobs in flight and preserves order',
    async () => {
        let live = 0;
        let peak = 0;
        const out = await runPool([1, 2, 3, 4, 5], 2, async (n) => {
            live++;
            peak = Math.max(peak, live);
            await new Promise((r) => setTimeout(r, 5));
            live--;
            return n * 2;
        });
        assert.strictEqual(peak, 2);
        assert.deepStrictEqual(out, [2, 4, 6, 8, 10]);
    });

test('summarise aggregates the run records', () => {
    const runs = [
        { ok: true, ms: 100, bytes: 29696, chunks: 125 },
        { ok: false, ms: 300, bytes: 29696, chunks: 125, reason: 'timeout' },
        { ok: true, ms: 200, bytes: 29696, chunks: 125 },
    ];
    const s = summarise(runs);
    assert.strictEqual(s.drones, 3);
    assert.strictEqual(s.ok, 2);
    assert.strictEqual(s.failed, 1);
    assert.strictEqual(s.bytes, 3 * 29696);
    assert.strictEqual(s.chunks, 3 * 125);
    // roundTrips = chunks + 2 per drone (OPEN + TERMINATE)
    assert.strictEqual(s.roundTrips, 3 * 127);
    assert.strictEqual(s.wallMs, 300);          // slowest drone, not the sum
    // perDroneMs averages the SUCCESSFUL transfers only: the failed run's
    // 300 ms is a timeout, not a transfer time (mean(100,200) = 150).
    assert.strictEqual(s.perDroneMs, 150);
    assert.notStrictEqual(s.perDroneMs, 200);   // NOT all attempts
    assert.notStrictEqual(s.perDroneMs, 100);   // NOT failures-as-zero
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/upload_bench.test.js`
Expected: FAIL —— `Cannot find module '../tools/upload_bench.js'`。

- [ ] **Step 3: 实现工具**

创建 `Tools/show_gcs/tools/upload_bench.js`：

```js
#!/usr/bin/env node
// upload_bench - measure the ShowGCS upload channel against a running SITL
// fleet: synthesise a file of a given size, push it to N vehicles with a
// configurable in-flight limit, and report wall time, chunks, protocol
// round trips and failures.
//
//   Tools/show_gcs/tools/sitl_fleet_up.sh 3 14650        # fleet first
//   cd Tools/show_gcs && node tools/upload_bench.js --drones 3 --kb 439
//
// The numbers this prints are the only basis for choosing epsilon, the
// chunking strategy and whether compression is worth it (spec §8.1).
const { FleetManager } = require('../fleet/manager.js');
const { UdpCollector } = require('../link/udp_collector.js');
const { makeHandler } = require('../link/fleet_link.js');
const { runUpload, CHUNK } = require('../fleet/uploader.js');

// planUpload - how many WRITE chunks and protocol round trips a payload of
// sizeBytes costs: one OPEN, one WRITE per chunk, one TERMINATE.
function planUpload(sizeBytes) {
    const n = Number(sizeBytes) > 0 ? Math.ceil(Number(sizeBytes) / CHUNK) : 0;
    return { chunks: n, roundTrips: n + 2 };
}

// runPool - run fn over items with at most `limit` in flight, keeping the
// results in input order.  Uploads are independent per drone, so the
// concurrency limit is what models the GCS side of a fleet-wide push.
async function runPool(items, limit, fn) {
    const out = new Array(items.length);
    let next = 0;
    const worker = async () => {
        for (;;) {
            const i = next++;
            if (i >= items.length) return;
            out[i] = await fn(items[i], i);
        }
    };
    // A non-finite limit (e.g. `--concurrency x` -> Number('x') = NaN) would give
    // Array.from({length: NaN}) = zero workers: fn never runs and the promise
    // resolves an array of holes.  Fall back to serial.
    const lim = Number.isFinite(limit) ? limit : 1;
    const n = Math.max(1, Math.min(lim, items.length));
    await Promise.all(Array.from({ length: n }, worker));
    return out;
}

// summarise - the aggregate the evidence document quotes.  wallMs is the
// slowest single-drone attempt (timeouts included); the whole-pool wall time is
// reported separately by the CLI as poolWallMs, because the two differ whenever
// concurrency < drones.  perDroneMs is the mean of the SUCCESSFUL transfers only: a
// failed run's ms is a timeout, not a transfer time, and folding it into the
// average would understate or overstate it exactly when failures exist.
function summarise(runs) {
    const ok = runs.filter((r) => r.ok).length;
    const bytes = runs.reduce((a, r) => a + (r.bytes || 0), 0);
    const chunks = runs.reduce((a, r) => a + (r.chunks || 0), 0);
    const times = runs.map((r) => r.ms || 0);
    const okTimes = runs.filter((r) => r.ok).map((r) => r.ms || 0);
    return {
        drones: runs.length,
        ok,
        failed: runs.length - ok,
        bytes,
        chunks,
        roundTrips: chunks + 2 * runs.length,
        wallMs: times.length ? Math.max(...times) : 0,
        perDroneMs: okTimes.length
            ? Math.round(okTimes.reduce((a, t) => a + t, 0) / okTimes.length) : 0,
    };
}

// makeBenchBuffer - a deterministic payload of the requested size.  The
// upload path does not care about content, so this stands in for a real
// show file until the v3 generator exists (spec 阶段 0).
function makeBenchBuffer(sizeBytes) {
    const buf = Buffer.alloc(sizeBytes);
    for (let i = 0; i < sizeBytes; i++) buf[i] = i & 0xff;
    return buf;
}

function parseArgs(argv) {
    const opt = (k, d) => {
        const i = argv.indexOf(`--${k}`);
        return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d;
    };
    return {
        drones: Number(opt('drones', 1)),
        kb: Number(opt('kb', 29)),
        port: Number(opt('port', 14650)),
        concurrency: Number(opt('concurrency', 4)),
        timeoutMs: Number(opt('timeout', 20000)),
        path: opt('path', '/show/show.bin'),
        waitSec: Number(opt('wait', 60)),
    };
}

// waitForFleet - heartbeat every source (SITL udpclient links only activate
// once the GCS talks to them) until `want` vehicles have been seen.
function waitForFleet(collector, want, waitSec) {
    return new Promise((resolve) => {
        const t0 = Date.now();
        const hb = setInterval(() => {
            for (const src of collector.all().values()) {
                if (src.handler) src.handler.sendHeartbeat();
            }
        }, 1000);
        const tick = setInterval(() => {
            const n = collector.all().size;
            if (n >= want || Date.now() - t0 > waitSec * 1000) {
                clearInterval(tick);
                clearInterval(hb);
                resolve(n);
            }
        }, 200);
    });
}

async function main() {
    const a = parseArgs(process.argv.slice(2));
    const bytes = makeBenchBuffer(a.kb * 1024);
    const plan = planUpload(bytes.length);
    const fm = new FleetManager();
    const collector = new UdpCollector(fm, (mgr, send, sysid) =>
        makeHandler(mgr, send, { sysid }));
    collector.attach(a.port);
    const seen = await waitForFleet(collector, a.drones, a.waitSec);
    if (seen === 0) {
        console.error(`no vehicles on port ${a.port} within ${a.waitSec}s`);
        process.exit(2);
    }
    // all() is a Map keyed by sysid; the VALUE has {handler, send, lastSeen}
    // and no sysid field, so the sysid must come from the key.
    const handlers = [...collector.all().entries()]
        .filter(([, s]) => s.handler).slice(0, a.drones)
        .map(([sysid, s]) => ({ sysid, handler: s.handler }));
    console.log(`bench: ${handlers.length} vehicle(s), ${a.kb} KB ` +
        `(${bytes.length} B, ${plan.chunks} chunks, ` +
        `${plan.roundTrips} round trips/drone), concurrency ${a.concurrency}`);
    const t0 = Date.now();
    const runs = await runPool(handlers, a.concurrency, async (h) => {
        const s = Date.now();
        const r = await runUpload(h.handler, h.sysid, a.path, bytes,
            { timeoutMs: a.timeoutMs });
        return { sysid: h.sysid, ok: !!r.ok, reason: r.reason,
            ms: Date.now() - s, bytes: bytes.length, chunks: plan.chunks };
    });
    // The pool-wide timer gets its OWN key.  It must NOT overwrite
    // summarise().wallMs (the max per-drone attempt time, timeouts included):
    // the evidence document quotes this JSON, and one key carrying two meanings
    // is unreadable — with `--drones 6 --concurrency 4` it would be four serial
    // waves under one reading and one slow drone under the other.
    const poolWallMs = Date.now() - t0;
    const summary = summarise(runs);
    for (const r of runs) {
        console.log(`  sys${r.sysid} ${r.ok ? 'ok' : 'FAIL'} ` +
            `${r.ms} ms${r.reason ? ' ' + r.reason : ''}`);
    }
    console.log(JSON.stringify({ ...summary, poolWallMs,
        wallMsMeaning: 'slowest single-drone attempt, timeouts included',
        poolWallMsMeaning: 'whole pool, first launch to last completion',
        concurrency: a.concurrency, kb: a.kb }, null, 2));
    process.exit(summary.failed ? 1 : 0);
}

if (require.main === module) main();

module.exports = { planUpload, runPool, summarise, makeBenchBuffer,
    parseArgs };
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/upload_bench.test.js`
Expected: PASS 3/3。

- [ ] **Step 5: 跑全量单测并确认没破坏 CI 的"只增不减"**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/ 2>&1 | tail -4`
Expected: `pass 242`（237 + 本任务 3 条 + 语义守卫 1 条 + NaN 守卫 1 条），`fail 0`。

- [ ] **Step 6: 提交**

```bash
git add Tools/show_gcs/tools/upload_bench.js Tools/show_gcs/test/upload_bench.test.js
git commit -m "Tools: show_gcs add a fleet upload benchmark"
```

---

### Task 3b: 修掉三个阻断缺陷（回复偏移 / seq 重用 / 缺 `show/` 目录）——Task 4 的前置

> **为什么插在 T3 与 T4 之间**：Task 4 在 2026-09-13 跑过一次，结果是 **BLOCKED** —— 出厂工具一次 `ok` 都没有（1 机 29 KB 两次都是 20 s `timeout`），**没有任何基线数字存在**。诊断见 `.superpowers/sdd/task-4-report.md` 与 `docs/superpowers/plans/2026-09-13-showfile-upload-baseline-evidence.md`（后者是诚实的 BLOCKED 记录，**不改**，留作证据）。本任务修掉那三个缺陷，**任务本身不产出任何基线数字**。
>
> 本任务只碰 `Tools/show_gcs/**`：三个缺陷都在工具侧。**不改固件**（`GCS_FTP.cpp` 的缓存行为是既有合同，适配方是我们）；不碰 `docs/` 里除本计划外的任何文件。

**Files:**
- Modify: `Tools/show_gcs/link/ftp.js:13`（新增 `FTP_PREFIX_LEN`）、`:111`（导出）
- Modify: `Tools/show_gcs/link/fleet_link.js:4`（导入）、`:114-115`（剥掉 3 字节前缀）
- Create: `Tools/show_gcs/test/fleet_link_ftp.test.js`（F1 回归测试）
- Modify: `Tools/show_gcs/fleet/uploader.js`（按 handler 单调分配 seq + 校验回复归属）
- Modify: `Tools/show_gcs/test/uploader.test.js`（Step 7 **先**把假固件的回复 seq 改成"请求 seq + 1"以对齐真固件 `GCS_FTP.cpp:747`，**再**追加 F3 的 3 条测试）
- Modify: `Tools/show_gcs/tools/sitl_fleet_up.sh:35-38`（每实例建 `show/`）

**Interfaces:**
- Consumes: `link/ftp.js` 的 `FAB_LEN = 251`；MAVLink 生成库对 `FILE_TRANSFER_PROTOCOL` 的解包结果（`mavlink.js:14886` 把 `m.payload` 覆盖成**整条 254 字节 payload**）；固件合同 `GCS_FTP.cpp:840-845`（只按 `(sysid, compid, session, seq+1)` 命中"上一条回复"缓存，**不看 opcode/路径**）、`:447-470`（`OpenFileWO` 用 `O_WRONLY|O_CREAT` 打开，`ENOENT → FailErrno`）、`:715-733`（`ENOENT → FTP_ERROR::FileNotFound`）、`:657-677`（RENAME 合同）。
- Produces: `FTP_PREFIX_LEN = 3`（与 `FAB_LEN` 并列导出，属于**消息分层**而不是编解码：编解码器永远只认裸 251 字节 FAB）；`link/fleet_link.js` 的 `onFtpAck(sysid, fab)` 回调收到的**恒为 251 字节裸 FAB**（与 `sendFileTransfer` 的入参形状对称）；`runUpload` 的 seq 按 handler **单调递增**（`WeakMap`），且只接受 `reqOpcode` 与本次实际发出的 opcode 相等、`seq == 本次请求 seq + 1` 的回复。

#### F1 修复（地面站，阻断级）

- [ ] **Step 1: 先写 F1 的回归测试（在今天的代码上必须是红的）**

创建 `Tools/show_gcs/test/fleet_link_ftp.test.js`：

```js
// fleet_link - the FTP reply boundary.  The generated MAVLink library hands
// the handler a 254-byte buffer for FILE_TRANSFER_PROTOCOL (mavlink.js:14886
// does `m.payload = payload` AFTER decoding the fields, so the 3-byte
// target_network/target_system/target_component prefix is still in front of
// the FAB).  The FAB codec must therefore be fed the 3-byte-stripped slice,
// not the whole buffer: reading from offset 0 misreads the opcode as
// buf[3] (the FAB's seq-low byte), so a client recognises neither ACK nor
// NAK and every upload dies on its 20 s timeout.
const test = require('node:test');
const assert = require('node:assert');
const { FleetManager } = require('../fleet/manager.js');
const { makeHandler } = require('../link/fleet_link.js');
const { FTP_OP, FAB_LEN, FTP_PREFIX_LEN, decodeFab, encodeFab } =
    require('../link/ftp.js');

// The prefix is a property of the MAVLink message, not of the codec: this is
// how many bytes mavlink.js:14886 leaves in front of the FAB.  link/ftp.js
// exports the same number as FTP_PREFIX_LEN once the fix lands; Step 5 pins
// that the two agree.
const PREFIX_LEN = 3;

// feedReply - push one FTP reply through the link handler the way a vehicle
// sends it, and return the (sysid, fab) pair onFtpAck was called with.
// sendFileTransfer() is the product's own packer, so this reproduces the
// library's 254-byte m.payload exactly: target_network(1) + target_system(1)
// + target_component(1) + the 251-byte FAB.
function feedReply(fab) {
    const { mavlink20, MAVLink20Processor } = require('../mavlink.js');
    const vehicle = new MAVLink20Processor(undefined, 3, 1);   // sysid 3
    const sent = [];
    const handler = makeHandler(new FleetManager(), (b) => sent.push(b));
    handler.sendFileTransfer(255, fab);
    const msg = new mavlink20.messages.file_transfer_protocol(0, 255, 1,
        fab.toString('latin1'));
    let got = null;
    handler.onFtpAck((sysid, payload) => { got = { sysid, payload }; });
    handler.ingest(Buffer.from(msg.pack(vehicle)), 3);
    return got;
}

test('onFtpAck strips the 3-byte MAVLink FTP prefix and passes a bare FAB',
    () => {
        const got = feedReply(encodeFab(7, 0, FTP_OP.ACK, 0,
            FTP_OP.OPEN_FILE_WO, 0, 0, Buffer.alloc(0)));
        assert.ok(got, 'onFtpAck must be called for an FTP reply');
        assert.strictEqual(got.sysid, 3);
        assert.strictEqual(got.payload.length, FAB_LEN,
            'the callback gets the 251-byte FAB, not the 254-byte frame payload');
        const f = decodeFab(got.payload);
        assert.strictEqual(f.opcode, FTP_OP.ACK);
        assert.strictEqual(f.reqOpcode, FTP_OP.OPEN_FILE_WO);
    });

test('onFtpAck keeps the NAK error code and its reqOpcode', () => {
    // NAK code 10 = MAV_FTP_ERR_FILENOTFOUND, the reply the vehicles gave in
    // the stage-0 evidence run (GCS_FTP.cpp:715-733, :840-845).
    const got = feedReply(encodeFab(8, 0, FTP_OP.NAK, 1, FTP_OP.OPEN_FILE_WO,
        0, 0, Buffer.from([10])));
    assert.ok(got);
    const f = decodeFab(got.payload);
    assert.strictEqual(f.opcode, FTP_OP.NAK);
    assert.strictEqual(f.reqOpcode, FTP_OP.OPEN_FILE_WO);
    assert.strictEqual(f.size, 1);
    assert.strictEqual(f.data[0], 10);
});

// Negative control: without the strip, the whole 254-byte buffer is parsed as
// a FAB whose opcode is the FAB's seq-low byte.  This proves the two tests
// above cannot pass vacuously.
test('the wire payload really does carry a 3-byte prefix (negative control)',
    () => {
        const fab = encodeFab(7, 0, FTP_OP.ACK, 0, FTP_OP.OPEN_FILE_WO,
            0, 0, Buffer.alloc(0));
        const payload = Buffer.concat([Buffer.from([0, 3, 1]), fab]);
        assert.strictEqual(payload.length, PREFIX_LEN + FAB_LEN);
        const wrong = decodeFab(payload);
        assert.ok(wrong.opcode !== FTP_OP.ACK && wrong.opcode !== FTP_OP.NAK,
            'an offset-0 parse must not look like an ACK or a NAK');
    });

// The 3 must not be duplicated as two independent magic numbers: the codec
// owns it and the message layer must agree with it.
test('the exported prefix length matches the message layout', () => {
    assert.strictEqual(FTP_PREFIX_LEN, PREFIX_LEN);
});

- [ ] **Step 2: 跑测试确认失败（RED）**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/fleet_link_ftp.test.js`
Expected: **FAIL 3 条、PASS 1 条**（只有负向对照本就 PASS，因为它是本地构造的 254 字节 buffer + 裸 FAB 编解码，不经过链路）。三条失败的期望报错：
① `got.payload.length === 251` 得到 **254**（`link/fleet_link.js:115` 直接把 `m.payload` 交出去）；
② `decodeFab(got.payload).opcode === 128` 得到 **0**（offset 0 读到的是 prefix 的 `target_network`，`reqOpcode` 同样错位）；
③ `FTP_PREFIX_LEN === 3` 得到 **undefined**（常量还没导出）。
如果它不是红的，说明修已经在别处发生 —— 先查清楚再往下走，不要跳过。

- [ ] **Step 3: 在 `link/ftp.js` 定义并导出 `FTP_PREFIX_LEN`**

`Tools/show_gcs/link/ftp.js` 第 13 行 `const FAB_LEN = 251;` 换成：

```js
const FAB_LEN = 251;
// The MAVLink message layer wraps the bare 251-byte FAB in
// FILE_TRANSFER_PROTOCOL's own payload: target_network(1) + target_system(1)
// + target_component(1) + the FAB.  The codec below stays a BARE-FAB codec on
// purpose — its round-trip tests and every caller of encodeFab/decodeFab work
// on the 251-byte frame, and the offset belongs to the message layering, not
// to the codec.  Strip this prefix once, at the wire boundary in
// link/fleet_link.js.  Reading a received payload from offset 0 misreads the
// opcode as buf[3] — the FAB's seq-low byte — so no ACK or NAK is ever
// recognised.
const FTP_PREFIX_LEN = 3;
```

`Tools/show_gcs/link/ftp.js:111` 的导出换成：

```js
module.exports = { FTP_OP, FAB_LEN, FTP_PREFIX_LEN, encodeFab, decodeFab,
    FtpSession };
```

- [ ] **Step 4: 在 `link/fleet_link.js` 的收包边界剥掉前缀**

`Tools/show_gcs/link/fleet_link.js` 第 4 行的 require 之后加一行：

```js
const { FTP_PREFIX_LEN, FAB_LEN } = require('./ftp.js');
```

同文件 `:114-115` 的 FTP 分支换成：

```js
        } else if (m.name === 'FILE_TRANSFER_PROTOCOL') {
            // The generated library overwrites the `payload` field with the
            // WHOLE 254-byte message payload (mavlink.js:14886), i.e. the
            // 3-byte target_network/target_system/target_component prefix is
            // still in front of the FAB.  Hand the callback a bare 251-byte
            // FAB so it matches what sendFileTransfer takes and what
            // decodeFab reads; an offset-0 read would take the opcode from
            // the FAB's seq-low byte and recognise neither ACK nor NAK.
            // The length test keeps this safe for a short/cropped payload.
            const fab = m.payload &&
                m.payload.length >= FTP_PREFIX_LEN + FAB_LEN
                ? m.payload.slice(FTP_PREFIX_LEN) : m.payload;
            if (onFtpAck) onFtpAck(srcSysid, fab);
```

（`FAB_LEN` 也要一起导入，因为收包分支用 `FTP_PREFIX_LEN + FAB_LEN` 判断"这条 payload 真的带前缀"，见上面的代码。）
`link/ftp.js` 里的 `FtpSession` 还留有 `rename()`，但**它不在 `runUpload` 的路径上**（Task 2 已经把 RENAME 从上传流程里去掉了）；本任务**不动它** —— 删类是阶段 3 的清理面，不属于"让 Task 4 能测出基线"的最小修复。

- [ ] **Step 5: 跑测试确认通过（GREEN）**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/fleet_link_ftp.test.js`
Expected: PASS **4/4**（新增的 `FTP_PREFIX_LEN === 3` 一致性检查从"因 undefined 而红"变成 PASS）。
再跑 `node --test test/ftp.test.js test/fleet_link.test.js`，Expected: 原有用例全 PASS（`encodeFab`/`decodeFab` 仍是裸 FAB 编解码，不需要改）。

- [ ] **Step 6: 提交 F1**

```bash
git add Tools/show_gcs/link/ftp.js Tools/show_gcs/link/fleet_link.js \
  Tools/show_gcs/test/fleet_link_ftp.test.js
git commit -m "Tools: show_gcs strip the FTP prefix before decoding a reply FAB"
```

#### F3 修复（seq 重用与回复归属，必须最小化）

- [ ] **Step 7: 先让假固件的回复符合真固件的 seq 约定，再追加 F3 的 3 条测试**

真固件的回复 seq 是 **请求 seq + 1**（`GCS_FTP.cpp:747`；证据文档 §A.2 实测：请求 40961 → 回复 40962）。现有假固件回的是**请求自己的 seq**（`test/uploader.test.js:47`、`:32`），这会让"回复必须属于本次请求"这条新规则**在任何实现下都不成立** —— 那样测试就不是在测产品代码，而是在测一个错的假固件。所以先改假固件。

把 `Tools/show_gcs/test/uploader.test.js` 里的 `fakeHandler()` 换成（只改 `nak` 与 ACK 两处的 seq，其余不变）：

```js
// fakeHandler - records every request and answers the way the firmware does:
// ACK/NAK carry THEIR OWN seq = request seq + 1 (GCS_FTP.cpp:747) and name
// the opcode they are answering in req_opcode.  The NAK path models the
// firmware's Rename contract so a zero-size rename is rejected exactly as
// GCS_FTP.cpp:657-677 does.
function fakeHandler() {
    const sent = [];
    let ackCb = null;
    // NAK exactly as the firmware frames it: its own seq = request seq + 1,
    // req_opcode = the request being refused.
    // Replies are QUEUED and delivered from a scheduled flush, not from
    // inside sendFileTransfer(): a vehicle answers on the wire, it does not
    // answer inside our send call.  The flush runs as an immediate, so a test
    // can await setImmediate() and then assert on exactly what was sent.
    const queued = [];
    return {
        sent,
        onFtpAck: (cb) => { ackCb = cb; },
        // pump - deliver one reply now, or everything queued so far when
        // called without a fab.  Tests use it to inject a stale reply at a
        // chosen moment.
        pump: (sysid, fab) => {
            if (fab) { if (ackCb) ackCb(sysid, fab); return; }
            while (queued.length) { const q = queued.shift(); ackCb(sysid, q); }
        },
        sendFileTransfer: (sysid, fab) => {
            const f = decodeFab(fab);
            sent.push(f);
            if (f.opcode === FTP_OP.RENAME && !firmwareRenameOk(f)) {
                queued.push(encodeFab((f.seq + 1) & 0xffff, 0, FTP_OP.NAK,
                    NAK_INVALID_DATA_SIZE, f.opcode, 0, 0,
                    Buffer.from([NAK_INVALID_DATA_SIZE])));
                return;
            }
            // TERMINATE is not answered, same as the firmware; every other
            // opcode is ACKed with the reply's OWN seq = request seq + 1.
            if (f.opcode !== FTP_OP.TERMINATE) {
                queued.push(encodeFab((f.seq + 1) & 0xffff, 0, FTP_OP.ACK, 0,
                    f.opcode, 0, 0, Buffer.alloc(0)));
            }
            setImmediate(() => {
                while (queued.length && ackCb) ackCb(sysid, queued.shift());
            });
        },
    };
}
```

然后在 `Tools/show_gcs/test/uploader.test.js` **末尾追加**（该文件顶部第 12 行已经导入了 `FTP_OP, decodeFab, encodeFab`，第 10 行导入了 `assert` —— **不要**再写一次 `const ... = require(...)`，重复声明会让整个文件 SyntaxError）：

```js
// The vehicle caches its previous reply and re-sends it when a request only
// matches (sysid, compid, session, seq+1) — it does NOT compare opcode or
// path (GCS_FTP.cpp:840-845).  runUpload restarted seq at 1 for every
// upload, so a second upload's first OPEN was answered out of that cache and
// never executed on the vehicle.  These tests pin both halves of the fix:
// a handler-wide monotonic seq, and a reply that must name the opcode we
// actually sent.
test('two sequential uploads through one handler do not reuse seq values',
    async () => {
        const h = fakeHandler();
        const bytes = Buffer.alloc(1200, 0x7f);   // 6 chunks at 239 B
        const r1 = await runUpload(h, 3, '/show/show.bin', bytes);
        const first = h.sent.map((f) => f.seq);
        assert.ok(r1.ok, JSON.stringify(r1));
        assert.strictEqual(h.sent.length, 8, '1 open + 6 writes + 1 terminate');
        h.sent.length = 0;
        const r2 = await runUpload(h, 3, '/show/show.bin', bytes);
        const second = h.sent.map((f) => f.seq);
        assert.ok(r2.ok, JSON.stringify(r2));
        assert.strictEqual(h.sent.length, 8);
        // The one that matters: restarting at 1 makes the vehicle answer the
        // second OPEN out of the previous upload's cached reply.
        assert.strictEqual(first.filter((x) => second.includes(x)).length, 0,
            'no seq may appear in both uploads');
        assert.strictEqual(second[0], (first[first.length - 1] + 1) & 0xffff,
            'the second upload must continue the sequence, not restart at 1');
    });

test('a reply for a request we did not send is ignored, NAK included',
    async () => {
        const h = fakeHandler();
        const p = runUpload(h, 3, '/show/show.bin', Buffer.alloc(240, 0x5a));
        assert.strictEqual(h.sent.length, 1, 'one OPEN goes out');
        const openSeq = h.sent[0].seq;
        // Let the OPEN's own ACK (and the single WRITE it triggers) land; from
        // here on we watch only what happens AFTER that write.
        await new Promise((r) => setImmediate(r));
        await new Promise((r) => setImmediate(r));
        const write = h.sent.find((f) => f.opcode === FTP_OP.WRITE);
        assert.ok(write, 'the write is in flight');
        h.sent.length = 0;
        // A cached NAK from a PREVIOUS session.  The vehicle re-sends its last
        // reply whenever a request only matches (sysid, compid, session,
        // seq+1) — it does NOT compare opcode or path
        // (GCS_FTP.cpp:840-845).  Delivered as-is, outside the send path.
        h.pump(3, encodeFab(1, 0, FTP_OP.NAK, 1, FTP_OP.RENAME, 0, 0,
            Buffer.from([10])));
        assert.strictEqual(
            h.sent.filter((f) => f.opcode === FTP_OP.WRITE).length, 0,
            'stale NAK must neither abort the upload nor advance it');
        // The genuine reply for the outstanding WRITE (own seq = request + 1)
        // is the one that finishes the upload.
        h.pump(3, encodeFab((write.seq + 1) & 0xffff, 0, FTP_OP.ACK, 0,
            FTP_OP.WRITE, 0, 0, Buffer.alloc(0)));
        const done = await p;
        assert.ok(done.ok, JSON.stringify(done));
        assert.ok(h.sent.some((f) => f.opcode === FTP_OP.TERMINATE),
            'the upload finished with a TERMINATE');
    });

// decodeSent - parse a frame the handler sent back out (same helper shape as
// test/fleet_link.test.js:74-82).
function decodeSent(buf) {
    const { MAVLink20Processor } = require('../mavlink.js');
    const dec = new MAVLink20Processor(undefined, 255, 0);
    let got = null;
    dec.on('message', (m) => { got = m; });
    dec.parseBuffer(buf);
    return got;
}

// End-to-end against the REAL handler (Task 1's wire-correct opcodes plus the
// F1 strip): a vehicle that NAKs with FileNotFound must surface as nak:10
// instead of a 20 s timeout.
test('a prefixed FileNotFound NAK from the real link is not a timeout',
    async () => {
        const { FleetManager } = require('../fleet/manager.js');
        const { makeHandler } = require('../link/fleet_link.js');
        const { mavlink20, MAVLink20Processor } = require('../mavlink.js');
        const vehicle = new MAVLink20Processor(undefined, 3, 1);   // sysid 3
        let sentReq = null;
        // onFtpAck has ONE slot and runUpload takes it, so this test drives
        // the vehicle from INSIDE the handler's send path: when the OPEN goes
        // out, the drone answers immediately with the reply it gave in the
        // baseline run — NAK 10 = MAV_FTP_ERR_FILENOTFOUND, inside a
        // 254-byte library-shaped payload (3-byte prefix + FAB).
        const handler = makeHandler(new FleetManager(), (buf) => {
            const m = decodeSent(buf);
            // 3 = the MAVLink message prefix in front of the FAB; taken as a
            // literal here so this test does not depend on Task 3b's export.
            const MSG_PREFIX_LEN = 3;
            sentReq = decodeFab(Buffer.from(m.payload, 'latin1')
                .subarray(MSG_PREFIX_LEN));
            // The message constructor takes the bare 251-byte FAB and puts
            // the 3-byte target_network/target_system/target_component prefix
            // in front of it, which is exactly the library-shaped 254-byte
            // payload the F1 fix has to strip.
            const reply = encodeFab((sentReq.seq + 1) & 0xffff, 0, FTP_OP.NAK,
                1, sentReq.opcode, 0, 0, Buffer.from([10]));
            const msg = new mavlink20.messages.file_transfer_protocol(0, 255, 1,
                reply.toString('latin1'));
            handler.ingest(Buffer.from(msg.pack(vehicle)), 3);
        });
        const r = await runUpload(handler, 3, '/show/show.bin',
            Buffer.alloc(300, 0x33), { timeoutMs: 500 });
        assert.ok(sentReq, 'the handler put an FTP request on the wire');
        assert.strictEqual(sentReq.opcode, FTP_OP.OPEN_FILE_WO);
        assert.deepStrictEqual(r, { ok: false, reason: 'nak:10' });
    });
- [ ] **Step 8: 跑测试确认失败（RED）**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/uploader.test.js`
Expected: **FAIL 3 条、PASS 2 条**（原有的两条必须仍然 PASS —— 这是"假固件与真固件一致、产品代码还没被动过"的哨兵）：
① `two sequential uploads through one handler do not reuse seq values`：失败在 `no seq may appear in both uploads`（两次上传都从 1 开始 —— `fleet/uploader.js:16` 每次上传都 `seq = [0]` 重开）；
② `a reply for a request we did not send is ignored, NAK included`：失败在 `{"ok":false,"reason":"nak:10"}` —— 那条 stale NAK 被当成本次回复，上传被它判死；
③ `a prefixed FileNotFound NAK from the real link is not a timeout`：失败在 `{ok:false, reason:'timeout'}`（F1 未修，`link/fleet_link.js:115` 交出去的是 254 字节整包，NAK 认不出来）。

> **哨兵规则**：若原有两条里任何一条红了，先停下来查清 —— **RED 必须来自产品代码的缺失，而不是假固件自身的错误**；否则 Step 9 之后它们还是会红，而那时你会忍不住去改断言。
> **若 F1（Step 1–6）已经落地**，③ 会**提前 PASS**（20–30 ms 量级，而不是 500 ms 超时）—— 那是对的，不要为了凑 RED 去动它；它的价值在 Step 1–2 已经兑现（没有 F1 时它必须先失败在 `the real handler forwarded a bare FAB` / 超时）。

- [ ] **Step 9: 改 `fleet/uploader.js`（整文件替换）**

把 `Tools/show_gcs/fleet/uploader.js` **整个文件**替换为：

```js
// fleet/uploader - drive a MAVLink FTP session to completion for one
// vehicle.  `handler` is the vehicle's link handler exposing
// sendFileTransfer(sysid, fab) and onFtpAck(cb) (link/fleet_link.js).
// Sequence: OpenFileWO(path) -> Write(chunks) -> Terminate.
const { FTP_OP, encodeFab, decodeFab } = require('../link/ftp.js');
// A single FTP WRITE carries at most 239 bytes of data (the 251-byte FAB
// minus the 12-byte FTP header).  The firmware's FTP size field is a
// uint8, so larger chunks would be truncated.  Keep the chunk at the
// protocol limit.
const CHUNK = 239;
const TARGET_PATH = '/show/show.bin\0';   // firmware SHOW load path

// The vehicle caches its last reply and re-sends it when a request only
// matches (sysid, compid, session, reply.seq == request.seq + 1); it does NOT
// compare opcode or path (GCS_FTP.cpp:840-845).  A per-upload seq starting at
// 1 therefore makes the NEXT upload's first OPEN match the previous upload's
// cached reply, and the vehicle never executes it.  Allocate seq per handler
// (one handler == one vehicle link) so it never repeats within a link's
// lifetime.  Full pipelining / retry / resume sequence handling is stage 3's
// (2026-09-13-showfile-stage3-upload-channel.md, Task 3) — keep this minimal.
const SEQ_COUNTERS = new WeakMap();

function nextSeq(handler) {
    const n = ((SEQ_COUNTERS.get(handler) || 0) + 1) & 0xffff;
    SEQ_COUNTERS.set(handler, n);
    return n;
}

function runUpload(handler, sysid, path, bytes, opts = {}) {
    return new Promise((resolve) => {
        const timeoutMs = opts.timeoutMs || 10000;   // no ACK -> fail
        const pathBuf = Buffer.from(path + '\0', 'latin1');
        let offset = 0;
        let step = 'open';
        let ackCb = null;
        let settled = false;
        let lastOpcode = null;   // the op we are waiting for a reply to
        let lastSeq = null;      // its seq; the reply must be seq + 1

        const fail = (reason) => { if (!settled) { settled = true;
            clearTimeout(timer); resolve({ ok: false, reason }); } };
        const timer = setTimeout(() => fail('timeout'), timeoutMs);

        const send = (opcode, size, offsetVal, data) => {
            lastOpcode = opcode;
            lastSeq = nextSeq(handler);
            const fab = encodeFab(lastSeq, 0, opcode, size, 0, 0, offsetVal,
                data);
            handler.sendFileTransfer(sysid, fab);
        };
        const finish = (ok, extra) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve({ ok, ...extra });
        };

        // ACK handler: advance the state machine on each ACK.  Dispatch
        // the advance asynchronously so a synchronous ACK (unit-test fake,
        // or a same-tick reply) cannot recurse to a stack overflow.
        ackCb = (srcSysid, fab) => {
            const f = fab ? decodeFab(fab) : null;
            if (!f) return;
            // Only the reply to the request we actually sent may move us on.
            // A cached reply names an earlier opcode (and seq); acting on it
            // would both fake progress and, for a cached NAK, abort a healthy
            // upload.
            if (f.reqOpcode !== lastOpcode) return;
            if (f.seq !== ((lastSeq + 1) & 0xffff)) return;
            if (f.opcode === FTP_OP.NAK) {
                // firmware NAK: data[0] is the FTP error code
                fail('nak:' + (f.data[0] || '?'));
                return;
            }
            if (f.opcode !== FTP_OP.ACK) return;   // other -> ignore
            const prev = step;
            if (prev === 'open') {
                step = 'write';
                setImmediate(doWrite);
            } else if (prev === 'write') {
                if (offset >= bytes.length) {
                    // No RENAME.  OPEN_FILE_WO already opened the FINAL path
                    // (/show/show.bin), so the rename was both redundant and a
                    // protocol error: the firmware's Rename handler rejects a
                    // zero-size request with InvalidDataSize
                    // (GCS_FTP.cpp:657-677), which made a fully written file
                    // report failure.
                    step = 'term';
                    send(FTP_OP.TERMINATE, 0, 0, null);
                    finish({ ok: true });
                } else {
                    setImmediate(doWrite);
                }
            }
        };
        const doWrite = () => {
            const data = bytes.slice(offset, offset + CHUNK);
            // Record the chunk as written BEFORE sending: a synchronous ACK
            // (unit-test fake, or a same-tick reply) re-enters ackCb inside
            // send(), and it must observe the post-write offset to know this
            // was the last chunk.  Otherwise it queues a further write and the
            // session ends with a spurious zero-size WRITE.
            offset += data.length;
            if (offset >= bytes.length) offset = bytes.length;
            send(FTP_OP.WRITE, data.length, offset - data.length, data);
        };

        handler.onFtpAck(ackCb);
        // open
        send(FTP_OP.OPEN_FILE_WO, pathBuf.length, 0, pathBuf);
    });
}

module.exports = { runUpload, CHUNK, TARGET_PATH };
```

> **为什么这一条 `reqOpcode` 检查是必要的**（不是防御性编程）：`GCS_FTP.cpp:840-845` 的缓存判据里**没有** opcode，所以"上一条回复"完全可能是**另一种 opcode** 的 NAK（证据文档 §A.4 就抓到过：发 `LIST_DIRECTORY` 收到上一条 `OPEN_FILE_WO` 的 NAK）。没有这条检查，一次本该成功的上传会被一条过期 NAK 直接判死。
> **为什么还要 `seq` 检查**：`reqOpcode` 相同、只有 seq 不同的缓存回复（同一个操作码的重复请求）同样会被固件当作"重发"命中缓存，`seq == 请求 seq + 1` 是唯一能识别它的判据。两条都留。

- [ ] **Step 10: 跑测试确认通过（GREEN）**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/uploader.test.js`
Expected: PASS **5/5**（原有 2 条 + 新增 3 条）。**注意**：假固件的 ACK 现在带 `req_opcode` 且 seq 为"请求 seq + 1"（Step 7 已改），产品代码的归属校验因此可以正常判定；若某条红在 `timeout`（10 s），说明假固件与真固件的 seq 约定又对不上了，**先修假固件，不要放松产品代码**。

- [ ] **Step 11: 提交 F3**

```bash
git add Tools/show_gcs/fleet/uploader.js Tools/show_gcs/test/uploader.test.js
git commit -m "Tools: show_gcs allocate FTP seq per link and match replies to requests"
```

#### F2 修复（环境/默认值）

- [ ] **Step 12: 让 `sitl_fleet_up.sh` 为每个实例建 `show/`**

`Tools/show_gcs/tools/sitl_fleet_up.sh` 的 `:35-38` 换成：

```bash
for i in $(seq 0 $((N - 1))); do
    dir="$WORK/$i"
    mkdir -p "$dir"
    # The vehicle's filesystem root is the SITL process working directory:
    # AP_Filesystem_posix::map_filename strips the leading '/' and resolves
    # relative to cwd, so a request for /show/show.bin becomes
    # "$dir/show/show.bin".  This script changes into $dir before launching,
    # so the directory must exist HERE.  Without it AP::FS().open() with
    # O_WRONLY|O_CREAT returns ENOENT, and the firmware maps that to
    # NAK code 10 = MAV_FTP_ERR_FILENOTFOUND (GCS_FTP.cpp:447-470, :715-733):
    # the upload never starts.  On a real aircraft the same rule applies — the
    # uploader or the SD-card preparation has to ensure the directory exists
    # before an upload; doing it from the GCS side (create/verify over FTP) is
    # stage 3's business, not this task's.
    mkdir -p "$dir/show"
    # A show file left by a previous run is a stale tail waiting to happen:
    # OpenFileWO opens with O_WRONLY|O_CREAT and no O_TRUNC, so overwriting a
    # larger file with a smaller one leaves the old tail in place and the size
    # check fails for reasons that have nothing to do with this run.  Every boot
    # starts with no show file.
    rm -f "$dir/show/show.bin" "$dir/sitl.out" "$dir/eeprom.bin"
    (cd "$dir" && "$COPTER" -I"$((i + 10))" -M quad \
        --home "-35.363261,149.165230,584,353" \
        --start-time="$STIME" \
        --sysid "$((i + 1))" \
        --serial0 "udpclient:127.0.0.1:$PORT" > sitl.out 2>&1) &
    pids+=($!)
done
```

> `mkdir -p` 是幂等的，所以重复起机队不会失败，但**也不会清空**上一轮留下的 `show/`。这正是要的：Task 4 Step 2 的"小 → 大"顺序仍须遵守（`OpenFileWO` 没有 `O_TRUNC`，见 Task 4 Step 2 的说明）。

- [ ] **Step 13: 语法检查（本脚本没有单测）**

Run: `bash -n /home/goalizc/ardupilot/Tools/show_gcs/tools/sitl_fleet_up.sh && echo OK`
Expected: `OK`（无输出即语法通过）。

- [ ] **Step 14: 提交 F2**

```bash
git add Tools/show_gcs/tools/sitl_fleet_up.sh
git commit -m "Tools: show_gcs create the SITL instance show directory for uploads"
```

- [ ] **Step 15: 全量单测并钉住计数**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/ 2>&1 | tail -4`
Expected: `fail 0`，且 `pass` = **242 + 本任务新增的 7 条**（`fleet_link_ftp.test.js` 4 条：ACK 剥离、NAK 剥离、负向对照、前缀常量一致性；`uploader.test.js` 3 条：两次上传 seq 单调、错 opcode 的回复被忽略、真链路报 `nak:10`）。本任务开工时的基线是实测的 **242 pass / 0 fail**（证据文档附录 B 的回归门），本任务在此之上只做加法。**若本机实测不是这个数，以实测为准并把实测值写进报告 —— 不要把它改写成推算值，也不要发明一个总数。**

- [ ] **Step 16: 分支规范检查**

Run: `python3 /home/goalizc/ardupilot/Tools/scripts/check_branch_conventions.py --base-branch origin/show-mode`
Expected: `All checks passed.`（三个提交都只含 `Tools/show_gcs/**`，前缀都是 `Tools`。）

---

### Task 4: 跑基线实测并出决策证据

**Files:**
- Create: `docs/superpowers/plans/2026-09-13-showfile-upload-baseline-evidence.md`
- Test: 无新增单测（本任务是测量与归档；工具本身的单测在 Task 3）

**Interfaces:**
- Consumes: Task 3 的 CLI（`--drones/--kb/--port/--concurrency/--timeout/--path/--wait`）。
- Produces: 一份含**原始输出**的证据文档，给出 ε 默认值、分片策略、是否压缩的建议与依据。

- [ ] **Step 1: 起 3 架 SITL 机队**

Run（两个终端）：
```bash
# 终端 A：起机队（每实例自己的 sysid，帧按 sysid 路由）
/home/goalizc/ardupilot/Tools/show_gcs/tools/sitl_fleet_up.sh 3 14650
# 终端 B：等它们入网（心跳激活 udpclient）
cd /home/goalizc/ardupilot/Tools/show_gcs && node tools/fleet_probe.js 3 14650 60
```
Expected: 终端 B 打印 3 架 `hb=yes`。

- [ ] **Step 2: 单机两种大小各测一次（必须从小到大）**

> **为什么要按这个顺序**：固件 `OpenFileWO` 用 `O_WRONLY|O_CREAT` 打开（`GCS_FTP.cpp:447-470`），**没有 `O_TRUNC`** —— 用一个更小的文件覆盖更大的文件会**留下陈旧尾巴**（旧文件的后半段仍在），大小校验必然不符、CRC 也会错。所以先从 29 KB 开始（此时机上没有文件，是干净的），再跑 439 KB（变大，整文件都被覆盖）。这也正是阶段 3 T5「陈旧尾巴修复」为何必要。

Run:
```bash
cd /home/goalizc/ardupilot/Tools/show_gcs
node tools/upload_bench.js --drones 1 --kb 29  --concurrency 1 --wait 30
node tools/upload_bench.js --drones 1 --kb 439 --concurrency 1 --wait 30
```
Expected: 两次都 `ok`，`chunks` 分别为 **125** 与 **1881**，并各自打印单机耗时。**把两次的完整 JSON 原样抄进证据文档**。

- [ ] **Step 3: 确认字节真的落到机上（不能只看 ACK）**

`OPEN_FILE_WO` 打在 `/show/show.bin`，SITL 的文件系统根就是 SITL 进程的工作目录（`AP_Filesystem_posix::map_filename` 去掉开头的 `/`），而 `sitl_fleet_up.sh` 是 **`cd "$WORK/$i"` 之后**才启动实例的 —— 所以机上 `/show/show.bin` 落在 **`sitl/fleet_udp/<i>/show/show.bin`**，不是仓库根。sysid ↔ 实例目录：sys1→`0/`、sys2→`1/`、sys3→`2/`。

> **本步的路径已在 2026-09-13 的实测里改正**：原任务书写的是 `/home/goalizc/ardupilot/show/show.bin`，那是**错的**。证据文档 §3 记录：仓库根下确实有一个 `show/show.bin`（175 字节，mtime 08:51），但那是更早一次 cwd=仓库根的 SITL 留下的，与本次无关；本次测量的真实落盘位置是 `sitl/fleet_udp/<i>/show/show.bin`（且当时因为 F2 缺目录，文件根本没被创建）。**不要再相信仓库根那个文件。**

Run（在**每次**上传后各跑一次，顺序与 Step 2 相同；把 `<i>` 换成该次上传命中的 sysid 的实例目录）:
```bash
find /home/goalizc/ardupilot/sitl/fleet_udp -name 'show.bin' -printf '%p %s bytes\n'
```
Expected: 29 KB 那次之后，被测实例的 `show.bin` 应为 **29696** 字节（`sitl/fleet_udp/<i>/show/show.bin`）；439 KB 那次之后应为 **449536** 字节。**把实际路径与两次实测输出抄进证据文档**；若路径与上面不同，记录实测路径（这正是要写下来的事实）。仓库根的 `/home/goalizc/ardupilot/show/show.bin` 若存在也一并记下，并注明它与本次测量无关。若第一次之后就发现大小不对，**先停下来查 stale tail，不要带着它继续跑**。
测量结束后把 `sitl/fleet_udp/*/show/` 里本轮生成的 `show.bin` 删掉（避免给后续测量留陈旧尾巴），并在证据文档里写明已清理。

- [ ] **Step 4: 10 机并发两种大小各测一次**

Run:
```bash
cd /home/goalizc/ardupilot/Tools/show_gcs
node tools/upload_bench.js --drones 10 --kb 439 --concurrency 10 --wait 60
node tools/upload_bench.js --drones 10 --kb 29  --concurrency 10 --wait 60
```
Expected: 两次的 `drones=10`，记录 **`poolWallMs`（整批时长，这才是准备时间）**、`perDroneMs`（成功机的单机均值）、`roundTrips`、`failed`；注意 `wallMs` 是**最慢单机一次尝试**（含超时），**不是**整批时长——三个键的含义字符串在 JSON 里自带（`upload_bench.js` 的 `*Meaning`），引用时按键名走。若机器资源允许，追加一轮 `--drones 100`（用 `sitl_fleet_up.sh 100`）并把结果一并记录；起不来就**如实写明未做**，不要估算。

- [ ] **Step 5: 写证据文档**

创建 `docs/superpowers/plans/2026-09-13-showfile-upload-baseline-evidence.md`，内容必须**只包含实际跑出来的输出**：

1. 环境与命令（含 `sitl_fleet_up.sh` 的实例数、`upload_bench.js` 的完整参数）；
2. Step 2/4 的**原始 JSON 输出**（不得改写数字）；
3. Step 3 的实际落盘路径与 `ls -l`；
4. 一张对照表：`439 KB vs 29 KB` × `1 机 / 10 机 /（若做了）100 机`，列 `roundTrips`、**`poolWallMs`**（整批时长）与 `perDroneMs`、`failed`（**不要**把 `wallMs` 当整批时长，它是最慢单机一次尝试）；
5. **结论**：瓶颈是"字节"还是"往返次数"，用数据说明；
6. **建议**（据此给出，不拍板）：ε 默认值（spec §5.5 的 1 cm 是否合适）、分片策略、是否值得上压缩、`upload.target_window_min` 的参考值；
7. **未做/受限项**（例如 100 机未跑成、SITL 与真机链路差异）——如实列出。

- [ ] **Step 6: 常规回归并提交**

Run:
```bash
cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/ 2>&1 | tail -3
WAYLAND_DISPLAY=wayland-0 /usr/bin/electron tools/ui_drive.js --no-sandbox \
  --disable-gpu --disable-dev-shm-usage --ozone-platform=wayland \
  --enable-unsafe-swiftshader 2>&1 | tail -2
python3 /home/goalizc/ardupilot/Tools/scripts/check_branch_conventions.py --base-branch origin/show-mode
```
Expected: `fail 0`；`ui_drive: 101/101 passed`；`All checks passed.`

```bash
git add docs/superpowers/plans/2026-09-13-showfile-upload-baseline-evidence.md
git commit -m "docs: record the fleet upload baseline and its decisions"
```

---

## 执行顺序

T1 → T2 → T3 → **T3b** → T4。**T1（opcode 表）是任何上传能成功的前提**：不修它，每个请求都被固件 NAK `UnknownCommand`，T4 采到的基线全是 `nak:7` 的假数据。T2 去掉多余的非法 RENAME；T3 依赖 T2 修好的 uploader（否则测的是坏路径）；**T3b 依赖 T1/T2/T3 已落地**（它的 F3 测试直接建在 T2 之后的 `runUpload` 上，F1 测试建在 T1 的数值正确的 opcode 表上）；**T4 依赖 T3b**。

**T3b 必须先于 T4 重跑落地**，理由是实测出来的、不是推测：

- 没有 **F1**，地面站认不出任何 ACK/NAK，T4 重跑还是 20 s `timeout`（证据文档 §2.1/§2.2 两次都是）；
- 没有 **F2**，即使 F1 修好，第一条 OPEN 也会被固件回 `NAK 10`（`MAV_FTP_ERR_FILENOTFOUND`），上传一步都走不了（证据文档 §A.2）；
- 没有 **F3**，T4 每次上传都会重用 seq，同一架飞机的第二次上传的第一个 OPEN 会命中上一次的**缓存回复**、机上根本没执行（证据文档 §A.4）。T4 的 10 机两档是**同一批飞机连做两次上传**（439 KB 之后又跑 29 KB），所以 F3 不修就一定污染重测。

**T4 重跑必须用出厂工具（`tools/upload_bench.js` + `sitl_fleet_up.sh`），不得用 scratch 探针。** 证据文档 §4.2 的那两个 `ok` 数字来自 `.superpowers/sdd/upload_probe.js`（本地未提交脚本，自己按 offset 3 解析）—— 那些是**根因证据与量级锚点，不是基线**，因为它们不是出厂路径跑出来的。只有出厂工具跑出来的 JSON 才能进基线表。重跑时若又出现协议失败，仍按任务书"出现协议失败即停止测量"处理，如实记 BLOCKED，**不要**用探针数字补格子。

## 本计划不覆盖的部分（已按子系统拆成后续计划）

| 后续计划 | 内容 | spec 章节 |
|---|---|---|
| 阶段 1 | 固件 v3：`ShowFile.h`/`ShowFileParser`/`ShowStreamReader`/`ShowPlayer`/`ShowLightPlayer`/`mode_show.cpp`（去 vel/yaw、派生 FF、灯光插值、事件、载入期三道校验） | §3、§6 |
| 阶段 2 | 工具端与跨端一致性：容差采样器、三个写入端升 v3（含 D3 的 CRC、D1 的语义）、GCS 读写端（含 D4 的假 v1 兼容）、**黄金文件三方断言** | §4、§5、§8.5 |
| 阶段 3 | 上传通道工程：请求流水线、断点续传、分级重试、并发调度、`CalcFileCRC32` 跳过未变文件、就绪报告集成 | §7.3、§7.4 |

## Self-Review

- **spec 覆盖**：§7.2 的两个正确性缺陷（**opcode 表 D5**、多余的非法 RENAME）→ Task 1/2；§7.3 的度量与算式（分片/往返）→ Task 3（`planUpload` 把 spec 表格里的 1881/125 锁进单测）；§8.1（第 1 条验收：千架上传基线实测）→ Task 4，其**前置阻断缺陷**（F1 回复偏移、F2 缺 `show/` 目录、F3 回复缓存污染）→ Task 3b；§7.5（窗口是配置项、不拍数字）→ 本计划只产出建议而不断言阈值。**未覆盖**：§7.4 的 CRC 跳过（阶段 3）、§3/§5/§6 的格式与工具端（阶段 1/2）、以及**真正的流水线/断点续传/重试**（阶段 3 Task 3/4；Task 3b 只做"seq 不重复 + 回复必须属于本次请求"这一最小改动，不引入在途深度）——已在"本计划不覆盖的部分"列明，不是遗漏。
- **Task 3b 与阶段 3 的边界**：`2026-09-13-showfile-stage3-upload-channel.md` 的 Task 3（窗口化 `runUpload`、可配在途深度、按合同匹配 ACK）与 Task 4（分级重试、从确认偏移续传）是本通道的**完整**方案；Task 3b 只是为了让 Task 4 能测出基线而做的最小可测修复，**不得**顺手把窗口/重试/续传塞进来（否则 Task 4 测的就不是阶段 0 的链路了）。
- **无占位符**：每个代码步骤都给了完整可粘贴的代码（`uploader.js` 整文件替换、`fleet_link.js`/`ftp.js`/`sitl_fleet_up.sh` 给出精确片段）；每个验证步骤给了命令与期望输出。Task 4 的证据内容有明确条目，但**不含预设数字**（要求填实测值）——这不是占位符，而是本任务的性质。
- **不发明基线数字**：Task 3b 与 Task 4 都**不**给出任何 `poolWallMs`/`perRoundTrip` 的目标值或估算；证据文档 §4.2 的探针数字（1015 ms / 12402 ms / 每次往返 6.6–8.0 ms）只能作为量级锚点引用，**不得**写进基线表。Task 4 重跑前，仓库里**不存在**任何可用的上传基线。
- **类型/命名一致**：`planUpload/runPool/summarise/makeBenchBuffer/parseArgs` 在 Task 3 定义并被其单测消费；`runUpload(handler, sysid, path, bytes, opts)` 签名在 Task 2/3b 前后不变；`CHUNK = 239` 为唯一分片常量；`FAB_LEN = 251` 是编解码器的裸 FAB 长度，`FTP_PREFIX_LEN = 3` 是**消息分层**的前缀长度，两者都在 `link/ftp.js` 导出、都被 `test/fleet_link_ftp.test.js` 引用（`FTP_PREFIX_LEN + FAB_LEN === 254` 由负向对照钉住）；`onFtpAck(sysid, fab)` 的 `fab` 在 T1/T3b 之后**恒为 251 字节裸 FAB**，与 `sendFileTransfer(sysid, fab)` 的入参形状对称；`FTP_OP` 的数值由 Task 1 钉死并被 T2/T3/T3b 共享；`TERMINATE` 无 ACK 的假设与 Task 2 的假固件、`fleet/uploader.js` 现行为一致。
- **计数**：本任务开工时的单测基线是实测的 **242 pass / 0 fail**（证据文档附录 B）。Task 3b 新增 **7 条**（`test/fleet_link_ftp.test.js` 4 条 + `test/uploader.test.js` 追加 3 条），并且**不改**既有测试文件的断言强度。因此全量跑完的期望值是 **`242` + 本任务新增的测试数**；**不得**在报告里写一个没有实测支撑的总数（Task 1/2/3 若尚未合并，则以当时的实测基线为准再相加）。Step 15 要求以本机实测值为准，并在报告里写实测值 + 新增条数，而不是推算值。
- **已知风险**：① `sitl_fleet_up.sh` 起 100 架可能受本机资源限制（Task 4 Step 4 要求如实记录未做）；② SITL 的文件系统映射在 Task 4 Step 3 已按实测改正为 `sitl/fleet_udp/<i>/show/show.bin`；③ `runPool` 的并发上限受 GCS 单进程与 UDP 端口约束，`--concurrency` 超过实例数无意义（Step 4 用 10/10）；④ 生成的 mavlink 头在未 configure 过的检出里可能不存在，Task 1 Step 5 已给出前置命令；⑤ Task 3b 的 `seq` 计数器只在**进程内**按 handler 唯一 —— 地面站重启后 seq 从 1 重开，此时若飞机上仍留着上一条回复缓存，第二次 OPEN 仍可能被命中；这是阶段 3 的 seq 持久化/随机化要解决的问题，本任务**显式不处理**，但测量时应在每次上传前确认机队是**新起**的（新进程 → 机上无缓存）。
