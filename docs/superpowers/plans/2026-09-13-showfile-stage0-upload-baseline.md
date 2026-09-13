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
- 基线（2026-09-13 实测）：`cd Tools/show_gcs && node --test test/` = **235 pass / 0 fail**；`ui_drive --enable-unsafe-swiftshader` = **101/101**。只增不减。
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

`OPEN_FILE_WO` 打在 `/show/show.bin`，SITL 的文件系统根就是 SITL 进程的工作目录。Run（在**每次**上传后各跑一次，顺序与 Step 2 相同）:
```bash
ls -l /home/goalizc/ardupilot/show/show.bin 2>/dev/null \
  || find /home/goalizc/ardupilot -name 'show.bin' -newermt '-10 minutes' 2>/dev/null
```
Expected: 29 KB 那次之后文件应为 **29696** 字节；439 KB 那次之后应为 **449536** 字节。**把实际路径与两次 `ls -l` 输出抄进证据文档**；若路径与上面不同，记录实测路径（这正是要写下来的事实）。若第一次之后就发现大小不对，**先停下来查 stale tail，不要带着它继续跑**。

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

T1 → T2 → T3 → T4。**T1（opcode 表）是任何上传能成功的前提**：不修它，每个请求都被固件 NAK `UnknownCommand`，T4 采到的基线全是 `nak:7` 的假数据。T2 去掉多余的非法 RENAME；T3 依赖 T2 修好的 uploader（否则测的是坏路径）；T4 依赖 T3 的工具。

## 本计划不覆盖的部分（已按子系统拆成后续计划）

| 后续计划 | 内容 | spec 章节 |
|---|---|---|
| 阶段 1 | 固件 v3：`ShowFile.h`/`ShowFileParser`/`ShowStreamReader`/`ShowPlayer`/`ShowLightPlayer`/`mode_show.cpp`（去 vel/yaw、派生 FF、灯光插值、事件、载入期三道校验） | §3、§6 |
| 阶段 2 | 工具端与跨端一致性：容差采样器、三个写入端升 v3（含 D3 的 CRC、D1 的语义）、GCS 读写端（含 D4 的假 v1 兼容）、**黄金文件三方断言** | §4、§5、§8.5 |
| 阶段 3 | 上传通道工程：请求流水线、断点续传、分级重试、并发调度、`CalcFileCRC32` 跳过未变文件、就绪报告集成 | §7.3、§7.4 |

## Self-Review

- **spec 覆盖**：§7.2 的两个正确性缺陷（**opcode 表 D5**、多余的非法 RENAME）→ Task 1/2；§7.3 的度量与算式（分片/往返）→ Task 3（`planUpload` 把 spec 表格里的 1881/125 锁进单测）；§8.1（第 1 条验收：千架上传基线实测）→ Task 4；§7.5（窗口是配置项、不拍数字）→ 本计划只产出建议而不断言阈值。**未覆盖**：§7.4 的 CRC 跳过（阶段 3）、§3/§5/§6 的格式与工具端（阶段 1/2）——已在"本计划不覆盖的部分"列明，不是遗漏。
- **无占位符**：每个代码步骤都给了完整可粘贴的代码；每个验证步骤给了命令与期望输出。Task 4 的证据内容有明确条目，但**不含预设数字**（要求填实测值）——这不是占位符，而是本任务的性质。
- **类型/命名一致**：`planUpload/runPool/summarise/makeBenchBuffer/parseArgs` 在 Task 3 定义并被其单测消费；`runUpload(handler, sysid, path, bytes, opts)` 签名在 Task 2 前后不变；`CHUNK = 239` 为唯一分片常量；`TERMINATE` 无 ACK 的假设与 Task 2 的假固件、`fleet/uploader.js` 现行为一致；`FTP_OP` 的数值由 Task 1 钉死并被 T2/T3 共享。
- **已知风险**：① `sitl_fleet_up.sh` 起 100 架可能受本机资源限制（Task 4 Step 4 要求如实记录未做）；② SITL 的文件系统映射需在 Step 3 实测确认；③ `runPool` 的并发上限受 GCS 单进程与 UDP 端口约束，`--concurrency` 超过实例数无意义（Step 4 用 10/10）；④ 生成的 mavlink 头在未 configure 过的检出里可能不存在，Task 1 Step 5 已给出前置命令。
