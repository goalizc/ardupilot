# 舞步 v3 · 阶段 3（千架上传通道工程）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把"一次一个 WRITE/ACK、无续传、无重试、串行逐机"的上传路径，做成千架规模可用的通道：可配流水线深度、断点续传、分级重试、可配并发调度、用机上文件 CRC 跳过未变文件，并把逐机进度与失败清单并入就绪报告（"还有 12 架没同步"是一句可读的结论）。

**Architecture:** 单机侧在 `fleet/uploader.js` 里换成**窗口化状态机**：`OPEN_FILE_WO`（不截断）→ 最多 `depth` 个在途 `WRITE` → `TERMINATE`；ACK 按固件真实合同匹配（`seq = 请求 seq + 1`、`req_opcode` 回声、WRITE 回显 `offset`），分片超时按**指数退避**用**同一个 seq** 重传（固件对同 seq 重请求回放缓存应答，不会重复落盘），分片重传耗尽则从**已确认的连续前缀偏移**放弃本次尝试；`uploadToDrone` 负责三段策略：CRC 握手跳过 → 从确认偏移续传的重试 → 传完用 `CalcFileCRC32` 校验、不一致就删除重发一次。机队侧新增 `fleet/upload_fleet.js`：按 `concurrency` 限流的并发池，逐机状态互不阻塞，失败只记清单不阻塞整队。测量面新增 `fleet/upload_config.js`（窗口是**可配指标**，不设目标值，只换算与告警）与 `fleet/crc32.js`（复刻 `AP_Math::crc_crc32`）。`gcs_core.js` 的 `showlibUpload` 变成调度器的薄包装并把状态交给 `readiness.js`，`tools/upload_bench.js` 扩展出 `--depth` 与 `--compare` 复测基线。

**Tech Stack:** Node 26（零构建、`node --test`，无新依赖）、MAVLink FTP（`link/ftp.js` 的 FAB 编解码）、SITL 机队（`tools/sitl_fleet_up.sh`）、spec 的固件合同（`libraries/GCS_MAVLink/GCS_FTP.cpp`）。

**Spec:** `docs/superpowers/specs/2026-09-13-showfile-v3-and-upload-design.md`（本计划覆盖 **§7.3**、**§7.4**、**§7.5 的配置化**、**§8.1 的复测**）
**前置计划:** `docs/superpowers/plans/2026-09-13-showfile-stage0-upload-baseline.md`（stage 0 **Task 1** 提供修正后的 opcode 值与钉死测试，**Task 2** 的 `runUpload(...)` 签名与 **Task 3** 的 `tools/upload_bench.js` 导出是本计划的消费面，见"接口契约"）

## Global Constraints

**从 spec 逐条抄录的约束（§7.3 / §7.4 / §7.5）**

- 分片：`CHUNK = 239`（固件 MAVLink FTP 上限）不变；分片数 = ⌈文件字节 / 239⌉。
- 流水线：允许 `depth > 1` 的在途请求（**可配，默认 4**），把 RTT 摊薄。
- 断点续传：以字节偏移为进度，失败后从**上次确认的偏移**继续；逐机记录。
- 重试：分级——瞬时错误退避重试 N 次 → 超限则该机**标记失败并继续其他机，不阻塞整队**。
- 并发：逐机状态机互不阻塞；并发度可配（受 GCS CPU 与链路约束）。
- 进度与就绪：逐机进度、成功/失败清单并入就绪报告（"还有 12 架没同步"必须是可读的结论）。
- §7.4："上传前先读机上文件 CRC（或让机上回报），**相同则整机跳过（零传输）**"；"**不需要新增任何格式字段**"。
- §7.5：`upload.target_window_min`，**默认关闭/仅告警**；给的是换算关系，**不给硬指标**。
- 上传目标路径固定 `/show/show.bin`（SITL 的 FS 根即进程工作目录）。

**本计划追加的绑定约束**

- `CHUNK = 239` **不得改**：固件的 FTP `size` 字段是 uint8（`libraries/GCS_MAVLink/GCS_FTP.h:65`）、`Transaction::data` 是 239 字节（`GCS_FTP.h:69`），调大必须改固件，本阶段不做。
- **上传窗口是"可配指标"，不是固定数字**：本计划**不声称任何窗口目标**（不写"10 分钟"、不写"必须 N 机/秒"）。它只做三件事：把参数做成可配、把换算做成可测的纯函数（`checkWindow`）、把实测数字交给证据文档。
- **零新依赖**：不加 npm 包、不引打包器、不改 `renderer/index.html` 的 CSP。
- **不改固件**：不碰 `libraries/**`；不碰 `modules/**`；不动任何参数索引。本计划对固件只做**引用**（行号即合同）。
- 改动只在 `Tools/show_gcs/**` 与 `docs/**` 内。
- 提交前缀：`Tools/show_gcs`（`Tools/show_gcs/**` 的每一次提交）。任务 12 的证据文档单独一次提交用 `docs:`——仓库"一次提交只碰一个子系统"规则要求如此（stage 0 同例：`docs: record the fleet upload baseline and its decisions`）。
- 基线（2026-09-13 本机实测）：**stage 0 已落地**（Task 1/2/3/3b），`cd Tools/show_gcs && node --test test/` = **251 pass / 0 fail**（`test/` 35 个文件；`uploader.test.js` 6 条、`ftp.test.js` 6 条、`upload_bench.test.js` 6 条、`fleet_link_ftp.test.js` 5 条）；`ui_drive` 带 `--enable-unsafe-swiftshader` = **101/101**。只增不减。
- **本计划的测试起点是实测的 251**，不是推算值。每个任务的 `Expected` 都写绝对数字并在括号里给出"上一任务 + k"的相对式；执行时若实测与 251 不符（例如 stage 0 又有新提交），以当次实测为准、按相对式重算，**不得**照抄本计划的绝对数字。
- 跑 SITL 相关命令必须带 `BUILDLOGS=<repo>/sitl/buildlogs`（否则 autotest 会试图写工作区外的 `/home/goalizc/buildlogs` 而直接退出）。
- 上传目标路径固定 `/show/show.bin`；`TARGET_PATH`（stage 0 定义为带结尾 NUL 的字符串）与不带 NUL 的路径都必须能被 `runUpload` 接受（内部统一补 NUL）。

**前提：opcode 值由 stage 0 Task 1 提供（本计划不重复修）**

`Tools/show_gcs/link/ftp.js` 的 `FTP_OP` 曾把四个 opcode 抄错（`TERMINATE` 2、`RENAME` 5、`OPEN_FILE_WO` 115、`WRITE` 117），所以上传路径**一个字节都没传成过**，spec §7.2 那句"字节其实已落到目标路径，只有报告是错的"在那个 HEAD 上不成立。**修正这些值、并把数值钉死在测试里的工作是 stage 0 的 Task 1**，证据是生成枚举：`build/sitl/libraries/GCS_MAVLink/include/mavlink/v2.0/common/common.h:2234,2240,2244,2246,2247` → `TERMINATESESSION=1`、`WRITEFILE=7`、`OPENFILEWO=11`、`RENAME=13`、`CALCFILECRC=14`。本计划：

- **不重新修这六个值**，也不改 stage 0 钉死它们的测试；
- 只**追加** stage 0 未覆盖、而本通道需要的常量：`FTP_ERR`（NAK 错误码表，`GCS_FTP.h:44-56`）与 `FTP_OP.CREATE_FILE=6` / `REMOVE_FILE=8` / `CALC_FILE_CRC32=14`，外加把 `FtpSession.rename()` 的载荷改成固件接受的形状（`GCS_FTP.cpp:657-677` 要 `old\0new\0` 且 `size != 0`）。这些落在 **Task 2**（同一张表、同一子系统，分两次提交）；
- **排序**：本计划的实测任务（**Task 11**）必须排在 stage 0 的 **Task 1（opcode 修正）与 Task 4（基线实测）** 之后。若在 Task 1 之前跑上传，固件会对每个请求回 NAK `UnknownCommand(7)`（`GCS_FTP.cpp:679-687`），测到的是假数据（AGENTS.md：不得伪造测试结果）。

**墙钟时间的词汇表（本项目反复出现的缺陷类型：一个名字跨边界承担两个含义——D3/D4/D5，以及 bench 里池宽计时覆盖 `summarise().wallMs`）**

本工具链的墙钟时间只有**一个整批名字、一个单机名字、一个单次名字**，两个模块、两个计划共用同一份字面量：

| 键 | 含义 | 出处 |
|---|---|---|
| `poolWallMs` | **整批**：第一个请求发出到最后一个完成（并发感知） | `upload_bench.js` 的 `runOnce`/CLI 与 `upload_fleet.js` 的 `summariseUpload` |
| `wallMs`（bench 内部）/ `slowestAttemptMs`（compare 输出） | **最慢的单机一次尝试**（含超时） | `upload_bench.js` 的 `summarise(runs)` |
| `perDroneMs` | **单机传输均值**（只统计成功的机） | `upload_bench.js` 的 `summarise(runs)` |

含义字符串同样只有一份：`POOL_WALL_MS_MEANING = 'whole pool, first launch to last completion'`、`WALL_MS_MEANING = 'slowest single-drone attempt, timeouts included'`，**逐字**与已落地的 `Tools/show_gcs/tools/upload_bench.js` 一致（Task 10 把它们提成模块常量，`main()` 与 `runOnce()` 共用，输出逐字节不变）。任何需要单机或单次数字的消费者一律用 `perDroneMs` / `slowestAttemptMs`，**不得**再用 `wallMs` 这个泛名——读者在 `upload_bench.js` 与 `upload_fleet.js` 之间移动时，不应该需要记住自己看的是哪一个 `wallMs`。

**字节数同理，两个名字各管一件事**：bench 的 `summarise().bytes` = **尝试发送的载荷字节**（`attempted` 口径，已落地）；机队摘要不再复用它，而是分别给出 **`attemptedBytes`**（尝试口径，跳过的机算 0、失败的机算整份载荷）与 **`confirmedBytes`**（该机已确认/已知在机上，跳过的机算整份）。机队摘要里**没有**裸 `bytes` 键。

**本阶段接手的两个跨阶段欠账（stage 0 明确留给阶段 3）**

1. **`seq` 的持久化/随机化**（stage 0 计划 RISK ⑤ 原文："这是阶段 3 的 seq 持久化/随机化要解决的问题，本任务显式不处理"）：机上的应答缓存**不随地面站重启而清空**，所以计数器不能每次从 0/1 重开。**Task 3** 负责给每条链接的计数器一个随机基址（其余语义不变：逐 handler 单调、16 位回绕）。
2. **`/show/` 目录的创建**（stage 0 只修了 SITL：`sitl_fleet_up.sh:49,55` 建目录并清旧文件，其注释把 GCS 侧留给阶段 3）：真机 SD 卡没有 `/show/` 时，上传会死在 `NAK 10`（`FileNotFound`）。**Task 5** 负责在 `OPEN_FILE_WO` 之前探测并按需创建该目录（幂等），创建不了就给出逐机失败原因。

---

## 文件结构（本计划定下的边界）

| 文件 | 职责 | 动作 |
|---|---|---|
| `Tools/show_gcs/link/ftp.js` | FAB 编解码 + 会话原语。六个 opcode 值的修正属 **stage 0 Task 1**；本计划只**追加** `FTP_ERR` 与 `CALC_FILE_CRC32`/`REMOVE_FILE`/`CREATE_FILE` 三个成员，并修正 `FtpSession.rename` 的载荷形状 | 修改（Task 2） |
| `Tools/show_gcs/fleet/crc32.js` | 与固件逐位一致的 `crc32`（init 0、无末尾异或） | 新建（Task 1） |
| `Tools/show_gcs/test/fake_firmware.js` | 按 `GCS_FTP.cpp` 建模的假固件（每 opcode 校验、ACK/NAK、丢/重/乱序 ACK、延迟旋钮） | 新建（Task 2） |
| `Tools/show_gcs/fleet/uploader.js` | **单机**：窗口化 `runUpload`、`probeFileCrc`、`removeFile`、`terminateSession`、`uploadToDrone` | 重写（Task 3/4/5） |
| `Tools/show_gcs/fleet/upload_config.js` | `UPLOAD_DEFAULTS`、`resolveUploadConfig`、`channelOptions`、`checkWindow`（窗口是量，不是目标） | 新建（Task 6） |
| `Tools/show_gcs/fleet/upload_fleet.js` | **机队**：并发池 `uploadFleet`、`summariseUpload`、`dedupeTargets` | 新建（Task 7） |
| `Tools/show_gcs/fleet/readiness.js` | 就绪报告并入上传同步状态 | 修改（Task 8） |
| `Tools/show_gcs/fleet/gcs_core.js` | `showlibUpload` 接线到机队调度器；`readiness()` 传入上传状态 | 修改（Task 9） |
| `Tools/show_gcs/tools/upload_bench.js` | 基线工具：扩展 `--depth` / `--compare`（**扩展，不重写**） | 修改（Task 10） |
| `Tools/show_gcs/test/*.test.js` | 各模块单测 | 新建/扩展 |

**不新建**：不引入 http/日志/进度条框架；进度只经 `uploadToDrone`/`uploadFleet` 的回调暴露。

**模块依赖方向（单向，无环）**：`crc32.js` ← `uploader.js` ← `upload_fleet.js` ← `gcs_core.js`；`upload_config.js` 只被 `gcs_core.js` 与测试消费。`link/ftp.js` 只被 `uploader.js` 与 `test/fake_firmware.js` 消费。

---

## 接口契约（与 stage 0 的边界，以及本计划新增的对外面）

**从 stage 0 消费（签名保持兼容，不重定义）**

| 来自 stage 0 | 本计划如何用 |
|---|---|
| `runUpload(handler, sysid, path, bytes, opts) -> Promise<{ok, reason?}>` | **签名不变**；返回值**纯新增** `confirmedBytes / writeFrames / retries / resumedFrom`，Task 10 的 bench 用 `opts.depth` 区分基线与流水线 |
| `fleet/uploader.js` 导出 `CHUNK`、`TARGET_PATH` | 名字与值不变（`CHUNK = 239`、`TARGET_PATH = '/show/show.bin\0'`），`upload_bench.js` 继续消费 |
| `tools/upload_bench.js` 导出 `planUpload / runPool / summarise / makeBenchBuffer / parseArgs` | 五个导出**原样保留**；Task 10 只新增 `compareRuns` / `runOnce`，并给 `parseArgs` 加 `depth` / `compare` |
| `tools/upload_bench.js` CLI `--drones/--kb/--port/--concurrency/--timeout/--path/--wait` | 全部保留，新增 `--depth`、`--compare` |
| `link/ftp.js` 的 `FTP_OP` **六个修正值**（`TERMINATE`/`WRITE`/`OPEN_FILE_WO`/`RENAME`/`ACK`/`NAK`）与钉死它们的测试 | **stage 0 Task 1 提供**；本计划不重复修、也不改这些数字 |

**本计划新增（Task 之间共享的名字与类型）**

| 新增 | 定义于 | 关键形状 |
|---|---|---|
| `FTP_ERR`（NAK 错误码表）；`FTP_OP.CREATE_FILE=6` / `REMOVE_FILE=8` / `CALC_FILE_CRC32=14` / `CREATE_DIRECTORY=9` / `LIST_DIRECTORY=3`；**删除死代码 `FtpSession`** | `link/ftp.js`（Task 2） | 值同出自生成的 MAVLink 枚举/`GCS_FTP.h:44-56`；**只追加，不动 stage 0 钉死的六个值**；`FtpSession` 无生产消费者且带三处同类缺陷，删除（其 2 条测试一并删除，理由写进计划） |
| `nextSeq(handler)`（**沿用 stage 0 已落地的名字与 `SEQ_COUNTERS`，不新建第二个计数器**） | `fleet/uploader.js`（Task 3 扩展） | `-> number`；逐 handler 单调、16 位回绕；阶段 3 增加**随机基址**：新链接的首个 seq 不再是 1，避免地面站重启后撞上机上残留的应答缓存 |
| `ensureDir(handler, sysid, dir, opts)` | `fleet/uploader.js`（Task 5） | `-> {ok, created, reason?}`；`OPEN_FILE_WO` 之前幂等保证目录存在（真机缺 `/show/` 的唯一修法） |
| `nulPath(path)` / `delay(ms)` / `backoffFor(t, base, cap)` | Task 3 | `-> Buffer` / `-> Promise` / `-> number` |
| `probeFileCrc(handler, sysid, path, opts)` | Task 5 | `-> {ok, crc?, reason?}`，`reason: 'missing'` 表示机上无此文件 |
| `removeFile(handler, sysid, path, opts)` | Task 5 | `-> {ok, reason?}`，文件本就不存在也算 `ok` |
| `terminateSession(handler, sysid, opts)` | Task 5 | `-> {ok}`；每次尝试前都必须调用 |
| `uploadToDrone(handler, sysid, path, bytes, opts)` | Task 5 | `-> {sysid, ok, reason?, skipped, verified, confirmedBytes, chunks, writeFrames, retries, attempts, localCrc, remoteCrc}` |
| `DRONE_DEFAULTS` / `progressReporter` | Task 5 | 单机默认值 / 进度节流器 |
| `UPLOAD_DEFAULTS` / `resolveUploadConfig` / `channelOptions` / `checkWindow` | `fleet/upload_config.js`（Task 6） | 设置词汇表（snake_case）→ uploader 选项；`checkWindow` 只换算与告警 |
| `uploadFleet(targets, opts)` / `summariseUpload` / `dedupeTargets` / `fleetProgress` / `uploadStateOf` / `POOL_WALL_MS_MEANING` | `fleet/upload_fleet.js`（Task 7） | 机队调度与可读结论；`summariseUpload(results, poolWallMs) -> {total, inSync, skipped, outOfSync, attemptedBytes, confirmedBytes, poolWallMs, poolWallMsMeaning, retries, writeFrames, failures}`（**整批时间只叫 `poolWallMs`**，**字节按口径分成 `attemptedBytes`/`confirmedBytes`，无裸 `bytes`**）；`uploadStateOf -> {state, confirmedBytes, totalBytes, reason, file}` |
| `uploadGate(upload)`；`fleetReadiness(vehicles, {upload})` | `fleet/readiness.js`（Task 8） | `uploadGate -> {ok: boolean\|null, reason}`；`fleetReadiness` 新增 `inSync/outOfSync/syncUnknown` |
| `actions(inst).showlibUpload({filesBuf, match, opts})` | `fleet/gcs_core.js`（Task 9） | `-> {ok, results, summary}`；`opts` 与 `settings.upload` 同词汇表 |
| `compareRuns(base, fast)` / `runOnce(handlers, bytes, plan, a, depth)` | `tools/upload_bench.js`（Task 10） | `compareRuns -> {baseline, pipelined, speedup, speedupMeaning}`；墙钟时间键是 **`poolWallMs`**（整批），`summarise().wallMs`（最慢单机）只作 `slowestAttemptMs` 带出 |

---

### Task 1: 与固件逐位一致的 CRC32

**Files:**
- Create: `Tools/show_gcs/fleet/crc32.js`
- Test: `Tools/show_gcs/test/crc32.test.js`

**Interfaces:**
- Consumes: 固件算法——`AP_Math::crc_crc32()`（`libraries/AP_Math/crc.cpp:362-368`：reflected poly `0xEDB88320`、**init 0、无末尾异或**，逐字节查表 `crc32_tab`）；`AP_Filesystem::crc32()` 先置 `checksum = 0` 再分 64 字节块累加（`libraries/AP_Filesystem/AP_Filesystem.cpp:390-421`），即分块累加等于整块累加。
- Produces: `crc32(buf, seed = 0) -> Number`（uint32）；`crc32Hex(buf, seed = 0) -> string`（`'0x' + 8 位小写十六进制`）。

- [ ] **Step 1: 写失败单测**

创建 `Tools/show_gcs/test/crc32.test.js`：

```js
// crc32 - the vehicle's file CRC.  Two independent implementations in this
// repo pin the same semantics: Tools/autotest/show_multi/gen_show.py:28-38
// and Tools/autotest/arducopter.py:7184-7190 ("CRC-32 matching AP_Math
// crc_crc32: init 0, no final xor, poly 0xEDB88320").  The vectors below
// were produced by running those implementations, not by running zlib:
// zlib's crc32("123456789") is 0xCBF43926 (it inits to 0xFFFFFFFF and
// XORs the result), which is NOT what the firmware reports.
const test = require('node:test');
const assert = require('node:assert');
const { crc32, crc32Hex } = require('../fleet/crc32.js');

// bitwiseRef - the algorithm exactly as the firmware writes it, used as an
// independent check so a wrong table cannot make the test agree with itself.
function bitwiseRef(buf, seed = 0) {
    let crc = seed >>> 0;
    for (const byte of buf) {
        crc = (crc ^ byte) >>> 0;
        for (let i = 0; i < 8; i++) {
            const mask = -(crc & 1) >>> 0;
            crc = ((crc >>> 1) ^ (0xEDB88320 & mask)) >>> 0;
        }
    }
    return crc >>> 0;
}

test('crc32 matches the firmware CRC (init 0, no final XOR)', () => {
    assert.strictEqual(crc32(Buffer.from('123456789')), 0x2dfd2d88);
    assert.strictEqual(crc32(Buffer.from('SHOW')), 0x25dfeba9);
    assert.strictEqual(crc32(Buffer.from('hello show')), 0x34bf879c);
    assert.strictEqual(crc32(Buffer.alloc(0)), 0);
    assert.strictEqual(crc32(Buffer.from([0])), 0);
    // the chunk framing this channel uses (239 is the FTP WRITE limit)
    assert.strictEqual(crc32(Buffer.alloc(239, 0x41)), 0x67862fca);
    assert.strictEqual(crc32Hex(Buffer.from('123456789')), '0x2dfd2d88');
});

test('crc32 continues from a seed, so a file can be checksummed in blocks',
    () => {
        const whole = Buffer.concat([Buffer.alloc(239, 0x41),
                                     Buffer.alloc(239, 0x42)]);
        assert.strictEqual(crc32(whole), 0x061788aa);
        // the firmware's AP::FS().crc32 reads in 64-byte blocks and chains
        // the result, so block-wise must equal whole-file
        let running = 0;
        for (let off = 0; off < whole.length; off += 64) {
            running = crc32(whole.slice(off, off + 64), running);
        }
        assert.strictEqual(running, crc32(whole));
    });

test('crc32 matches an independent bitwise reference over mixed buffers',
    () => {
        const cases = [Buffer.from('abcd'), Buffer.alloc(297, 0x5a),
                       Buffer.from([0, 255, 1, 254, 128])];
        for (const buf of cases) {
            assert.strictEqual(crc32(buf), bitwiseRef(buf), crc32Hex(buf));
        }
    });
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/crc32.test.js`
Expected: FAIL —— `Cannot find module '../fleet/crc32.js'`。

- [ ] **Step 3: 实现 crc32.js**

创建 `Tools/show_gcs/fleet/crc32.js`：

```js
// fleet/crc32 - the CRC32 the aircraft computes over a file.
//
// The firmware's file CRC is AP_Math::crc_crc32() (libraries/AP_Math/crc.cpp:362):
// reflected polynomial 0xEDB88320, initial value 0, NO final XOR.  That is
// deliberately not zlib's crc32, which inits to 0xFFFFFFFF and XORs the
// result at the end; the same AP_Math function is what show files use for
// their own header crc32 field (libraries/AC_ShowManager/ShowFile.h:26-28).
// This module is the JS twin of the two Python writers in
// Tools/autotest (show_multi/gen_show.py:28-38, arducopter.py:7184-7190).
const TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) {
            c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        }
        t[n] = c >>> 0;
    }
    return t;
})();

// crc32(buf, seed) -> unsigned 32-bit CRC, continuing from `seed`.  Chaining
// is how AP::FS().crc32() checksums a file it reads in 64-byte blocks
// (libraries/AP_Filesystem/AP_Filesystem.cpp:400-420).
function crc32(buf, seed = 0) {
    let crc = seed >>> 0;
    for (let i = 0; i < buf.length; i++) {
        crc = (TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)) >>> 0;
    }
    return crc >>> 0;
}

function crc32Hex(buf, seed = 0) {
    return '0x' + crc32(buf, seed).toString(16).padStart(8, '0');
}

module.exports = { crc32, crc32Hex };
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/crc32.test.js`
Expected: PASS 3/3。

- [ ] **Step 5: 跑全量单测**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/ 2>&1 | tail -4`
Expected: `pass 254`、`fail 0`（251 + 3）。

- [ ] **Step 6: 提交**

```bash
git add Tools/show_gcs/fleet/crc32.js Tools/show_gcs/test/crc32.test.js
git commit -m "Tools: show_gcs add the firmware-matching file CRC32"
```

---

### Task 2: 补齐本通道的 FTP 常量，并按固件合同建模假固件

**Files:**
- Modify: `Tools/show_gcs/link/ftp.js`（**追加**常量、修 `FtpSession.rename` 的载荷形状；**不改** stage 0 Task 1 钉死的六个值）
- Modify: `Tools/show_gcs/test/ftp.test.js`（追加 2 条、删除 2 条：净 0，见下）
- Create: `Tools/show_gcs/test/fake_firmware.js`
- Test: `Tools/show_gcs/test/fake_firmware.test.js`（新建，5 条）

**Interfaces:**
- Consumes: `link/ftp.js` 的 `FTP_OP`（六个 wire 值由 **stage 0 Task 1** 修正并钉死）/ `encodeFab` / `decodeFab`；`fleet/crc32.js` 的 `crc32`（Task 1）。
- Produces:
  - `FTP_ERR = { NONE:0, FAIL:1, FAIL_ERRNO:2, INVALID_DATA_SIZE:3, INVALID_SESSION:4, NO_SESSIONS_AVAILABLE:5, EOF:6, UNKNOWN_COMMAND:7, FILE_EXISTS:8, FILE_PROTECTED:9, FILE_NOT_FOUND:10 }`（值来自 `GCS_FTP.h:44-56`），以及 `FTP_OP` 新增的 `CREATE_FILE: 6` / `REMOVE_FILE: 8` / `CALC_FILE_CRC32: 14` / `CREATE_DIRECTORY: 9` / `LIST_DIRECTORY: 3`；
  - **删除 `FtpSession`**：它今天没有任何非测试消费者（只有 `test/ftp.test.js` 用它），却带三处同类缺陷——`onAck()` 不看参数（没有 `reqOpcode`/`seq` 护栏）、`_seq` 每个实例从 1 重开、`rename()`/`terminate()` 把路径塞进 `data` 却发 `size=0`（固件必然拒绝）。修它等于维护一条没人走的第二实现；上传路径的实际实现是 `uploader.js` 的窗口状态机（Task 3/4/5 有 20+ 条测试）。**决定：按死代码删除**，`test/ftp.test.js` 里它的 2 条测试一并删除，并在提交信息里写明理由；
  - `makeFakeFirmware(opts) -> fake`，其中
  - `fake.handler`：`{ sendFileTransfer(sysid, fab), onFtpAck(cb) }`（`link/fleet_link.js:33-40` 的合同），可直接喂给 `runUpload`；
  - `fake.log`：按到达顺序解码后的请求数组（`decodeFab` 的结果）；
  - `fake.fileOf(path) -> Buffer|null`：机上该路径的字节（假固件的"存储"）；
  - `fake.writes()`：`[{seq, offset, size}]`，所有 WRITE 请求；
  - `fake.peakOutstanding() -> number`：同时在途（已收请求 − 已发应答）的峰值；
  - `fake.resetSessions()`：关闭所有会话（模拟 `FTP_SESSION_KILL_TIMEOUT` / `ResetSessions`）；它在下一次被服务的请求上生效，**包括 `onRequest` 钩子在本次请求里触发的那一次**，此后未重新 `OPEN` 的 WRITE 回 NAK `FileNotFound`；
  - `fake.corrupt(path, offset, byte)`：改写机上字节（模拟闪存损坏），用于 CRC 校验的负向用例；
  - `fake.dirs() -> Set`：机上已有的目录集合；`opts.dirs` 默认 `['/show']`（stage 0 的 `sitl_fleet_up.sh:49` 建的就是它），传 `{ dirs: [] }` 即"裸 SD 卡"；
  - `opts = { latencyMs, dropAck(f), duplicateAck, reorderMod, onRequest(f) }`（`onRequest` 返回 `{nak: code}` 可对任一请求注入 NAK）。

- [ ] **Step 1: 追加 2 条失败测试、删除 2 条死代码测试**

在 `Tools/show_gcs/test/ftp.test.js` 末尾追加：

```js
// The six wire values (TERMINATE / WRITE / OPEN_FILE_WO / RENAME / ACK / NAK)
// are pinned by stage 0's Task 1.  These tests pin what THIS plan adds on top
// of them: the opcode members the CRC and repair paths use, and the NAK error
// codes the fake firmware and the uploader branch on (GCS_FTP.h:44-56).
test('FTP_OP adds the opcode members the upload channel uses', () => {
    const { FTP_OP } = require('../link/ftp.js');
    assert.strictEqual(FTP_OP.CREATE_FILE, 6);       // CREATEFILE (truncates)
    assert.strictEqual(FTP_OP.REMOVE_FILE, 8);       // REMOVEFILE
    assert.strictEqual(FTP_OP.CALC_FILE_CRC32, 14);  // CALCFILECRC
    // stage 0's values must be left alone
    assert.strictEqual(FTP_OP.TERMINATE, 1);
    assert.strictEqual(FTP_OP.WRITE, 7);
    assert.strictEqual(FTP_OP.OPEN_FILE_WO, 11);
    assert.strictEqual(FTP_OP.RENAME, 13);
    assert.strictEqual(FTP_OP.ACK, 128);
    assert.strictEqual(FTP_OP.NAK, 129);
});

test('FTP_ERR pins the NAK codes from the firmware error enum', () => {
    const { FTP_ERR } = require('../link/ftp.js');
    assert.strictEqual(FTP_ERR.INVALID_DATA_SIZE, 3);
    assert.strictEqual(FTP_ERR.NO_SESSIONS_AVAILABLE, 5);
    assert.strictEqual(FTP_ERR.UNKNOWN_COMMAND, 7);
    assert.strictEqual(FTP_ERR.FILE_EXISTS, 8);
    assert.strictEqual(FTP_ERR.FILE_NOT_FOUND, 10);
});

```

同时**删除** `Tools/show_gcs/test/ftp.test.js` 里的两条 `FtpSession` 测试（`FtpSession sends open, tracks ack, retries write on no ack`、`FtpSession gives up after maxTries`）以及它们上面的 `// FtpSession - ...` 注释块：`FtpSession` 已按死代码删除（无非测试消费者；`onAck()` 不看参数、`_seq` 每实例从 1 重开、`rename()`/`terminate()` 发 `size=0` 却塞路径——三处同类缺陷），上传路径的真实实现是 `uploader.js` 的窗口状态机，由 Task 3/4/5 的测试覆盖。文件里其余对 `FTP_OP` 的编解码测试全部保留。

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/ftp.test.js`
Expected: FAIL 2 条 —— `FTP_OP.CREATE_FILE` 为 `undefined`、`FTP_ERR` 读不到（stage 0 Task 1 的六值测试仍应 PASS）。

- [ ] **Step 3: 追加常量并修 rename 载荷**

在 `Tools/show_gcs/link/ftp.js` 的 `FTP_OP` 表里**追加三个成员**（不动 stage 0 修正过的六个值），并在表后加 `FTP_ERR`：

```js
const FTP_OP = {
    TERMINATE: 1, RENAME: 13,             // stage 0 Task 1: pinned wire values
    OPEN_FILE_WO: 11, WRITE: 7, ACK: 128, NAK: 129,
    CREATE_FILE: 6,       // CREATEFILE     (truncates, unlike OPEN_FILE_WO)
    REMOVE_FILE: 8,       // REMOVEFILE     (repairs a stale tail)
    CALC_FILE_CRC32: 14,  // CALCFILECRC    (the version handshake)
    CREATE_DIRECTORY: 9,  // CREATEDIRECTORY (provision /show/ on a bare SD)
    LIST_DIRECTORY: 3,    // LISTDIRECTORY   (does /show/ exist?)
};

// NAK payload codes, from GCS_FTP.h:44-56 (the generated MAV_FTP_ERR_*
// enum).  error() puts the code in data[0] and, for an unmapped errno, the
// errno itself in data[1] with size 2 (GCS_FTP.cpp:715-737).
const FTP_ERR = {
    NONE: 0, FAIL: 1, FAIL_ERRNO: 2, INVALID_DATA_SIZE: 3,
    INVALID_SESSION: 4, NO_SESSIONS_AVAILABLE: 5, EOF: 6,
    UNKNOWN_COMMAND: 7, FILE_EXISTS: 8, FILE_PROTECTED: 9,
    FILE_NOT_FOUND: 10,
};
```

把 `FtpSession` 整个类（`link/ftp.js` 里 `FtpSession` 起、到 `module.exports` 之前）**删除**，并删掉 `test/ftp.test.js` 中它的两条测试（`FtpSession sends open, tracks ack, retries write on no ack` 与 `FtpSession gives up after maxTries`）。文件末尾的导出改为：

```js
module.exports = { FTP_OP, FTP_ERR, FAB_LEN, FTP_PREFIX_LEN, encodeFab,
    decodeFab };
```

（`FTP_PREFIX_LEN` 由 stage 0 导出，`fleet_link.js:125-127` 靠它剥掉 3 字节消息前缀后再回调 `onFtpAck`——本计划的假固件直接收发**裸 251 字节 FAB**，与 `onFtpAck(sysid, fab)` 的合同一致。）

- [ ] **Step 4: 跑测试确认通过**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/ftp.test.js`
Expected: PASS 6/6（stage 0 Task 1 的 6 条 − 删除的 2 条 + 本任务 2 条）。

- [ ] **Step 5: 提交（第一个逻辑变更）**

```bash
git add Tools/show_gcs/link/ftp.js Tools/show_gcs/test/ftp.test.js
git commit -m "Tools: show_gcs add the FTP error codes and opcode members the channel uses"
```

- [ ] **Step 6: 写失败单测（同时是假固件自己的负向对照）**

创建 `Tools/show_gcs/test/fake_firmware.test.js`（6 条）：

```js
// fake_firmware - the stand-in used by every uploader test.  These tests
// check the fake itself against the firmware contract, so a bug in the
// fake cannot quietly turn an uploader test into a happy-path stub.
const test = require('node:test');
const assert = require('node:assert');
const { makeFakeFirmware } = require('./fake_firmware.js');
const { FTP_OP, FTP_ERR, encodeFab } = require('../link/ftp.js');
const { crc32 } = require('../fleet/crc32.js');

function send(fake, sysid, opcode, size, offset, data) {
    // the seq must move forward: a request that repeats the previous seq is
    // a re-request, which the firmware answers from its reply cache without
    // performing the operation (GCS_FTP.cpp:840-845)
    seq = (seq + 1) & 0xffff;
    fake.handler.sendFileTransfer(sysid,
        encodeFab(seq, 0, opcode, size, 0, 0, offset, data));
}
let seq = 0;
const pathBuf = () => Buffer.from('/show/show.bin\0', 'latin1');

test('the fake NAKs an unknown opcode with UnknownCommand', () => {
    const fake = makeFakeFirmware();
    let seen = null;
    fake.handler.onFtpAck((_s, fab) => { seen = require('../link/ftp.js')
        .decodeFab(fab); });
    // 115 is what link/ftp.js used before stage 0 Task 1: not in the enum at all
    send(fake, 3, 115, pathBuf().length, 0, pathBuf());
    assert.strictEqual(seen.opcode, FTP_OP.NAK);
    assert.strictEqual(seen.data[0], FTP_ERR.UNKNOWN_COMMAND);
    assert.strictEqual(seen.reqOpcode, 115);   // setup_reply echoes it
});

test('the fake answers with seq = request.seq + 1 and echoes req_opcode', () => {
    const fake = makeFakeFirmware();
    let seen = null;
    fake.handler.onFtpAck((_s, fab) => { seen = require('../link/ftp.js')
        .decodeFab(fab); });
    fake.handler.sendFileTransfer(3, encodeFab(41, 0, FTP_OP.OPEN_FILE_WO,
        pathBuf().length, 0, 0, 0, pathBuf()));
    assert.strictEqual(seen.opcode, FTP_OP.ACK);
    assert.strictEqual(seen.seq, 42);              // 41 + 1
    assert.strictEqual(seen.reqOpcode, FTP_OP.OPEN_FILE_WO);
    assert.strictEqual(seen.session, 0);
});

test('OpenFileWO does not truncate, CreateFile does (resume depends on it)',
    () => {
        const fake = makeFakeFirmware();
        const replies = [];
        fake.handler.onFtpAck((_s, fab) => replies.push(
            require('../link/ftp.js').decodeFab(fab)));
        const openWo = () => send(fake, 3, FTP_OP.OPEN_FILE_WO,
            pathBuf().length, 0, pathBuf());
        const term = () => send(fake, 3, FTP_OP.TERMINATE, 0, 0, null);
        openWo();
        send(fake, 3, FTP_OP.WRITE, 4, 0, Buffer.from('abcd'));
        assert.strictEqual(fake.fileOf('/show/show.bin').toString(), 'abcd');
        // one file per session: a second OPEN without a TERMINATE is NAKed
        // Fail (GCS_FTP.cpp:447-451), which is exactly why a resume attempt
        // has to release the session first
        openWo();
        assert.strictEqual(replies[replies.length - 1].opcode, FTP_OP.NAK);
        assert.strictEqual(replies[replies.length - 1].data[0], FTP_ERR.FAIL);
        // terminate, re-open and write further out: the earlier bytes
        // survive, because OPEN_FILE_WO opens with O_WRONLY|O_CREAT and only
        // CreateFile adds O_TRUNC (GCS_FTP.cpp:465-467)
        term();
        openWo();
        send(fake, 3, FTP_OP.WRITE, 4, 4, Buffer.from('efgh'));
        assert.strictEqual(fake.fileOf('/show/show.bin').toString(), 'abcdefgh');
        // the truncating opcode, for contrast
        term();
        send(fake, 3, FTP_OP.CREATE_FILE, pathBuf().length, 0, pathBuf());
        assert.strictEqual(fake.fileOf('/show/show.bin').length, 0);
        send(fake, 3, FTP_OP.WRITE, 2, 0, Buffer.from('xy'));
        assert.strictEqual(fake.fileOf('/show/show.bin').toString(), 'xy');
    });

test('a re-request with the same seq is answered from the cache, once', () => {
    // The firmware answers a request whose seq matches the previous one from
    // its reply cache WITHOUT performing the operation (GCS_FTP.cpp:840-845).
    // This is what makes a same-seq retransmit safe, and it is also the trap
    // the uploader must avoid: restarting the seq at 1 in every call would
    // make a new call's first request look like a re-request of the previous
    // call's last one (see test/uploader.test.js, "consecutive calls").
    const s = makeFakeFirmware();
    s.handler.sendFileTransfer(3, encodeFab(6, 0, FTP_OP.OPEN_FILE_WO,
        pathBuf().length, 0, 0, 0, pathBuf()));
    s.handler.sendFileTransfer(3, encodeFab(7, 0, FTP_OP.WRITE, 4, 0, 0, 0,
        Buffer.from('abcd')));
    assert.strictEqual(s.fileOf('/show/show.bin').toString(), 'abcd');
    // same seq again: the cached ACK comes back, nothing is re-applied
    s.handler.sendFileTransfer(3, encodeFab(7, 0, FTP_OP.WRITE, 4, 0, 0, 0,
        Buffer.from('abcd')));
    assert.strictEqual(s.writes().length, 1, 'cached re-request re-applied');
    assert.strictEqual(s.fileOf('/show/show.bin').toString(), 'abcd');
    // a new seq is a new request and is applied
    s.handler.sendFileTransfer(3, encodeFab(8, 0, FTP_OP.WRITE, 4, 0, 0, 4,
        Buffer.from('efgh')));
    assert.strictEqual(s.writes().length, 2);
    assert.strictEqual(s.fileOf('/show/show.bin').toString(), 'abcdefgh');
});

test('directories: a missing parent is FileNotFound, mkdir is once-only',
    () => {
        // A bare SD card: no /show.  OPEN cannot create it (the firmware hands
        // the path to open(), whose ENOENT becomes FileNotFound), which is the
        // production failure this plan's ensureDir exists to fix.
        const bare = makeFakeFirmware({ dirs: [] });
        const replies = [];
        bare.handler.onFtpAck((_s, fab) => replies.push(
            require('../link/ftp.js').decodeFab(fab)));
        send(bare, FTP_OP.OPEN_FILE_WO, pathBuf().length, 0, pathBuf());
        assert.strictEqual(replies[0].opcode, FTP_OP.NAK);
        assert.strictEqual(replies[0].data[0], 10);   // FILENOTFOUND
        // ListDirectory distinguishes missing / empty / populated
        send(bare, FTP_OP.LIST_DIRECTORY, 6, 0,
            Buffer.from('/show\0', 'latin1'));
        assert.strictEqual(replies[replies.length - 1].data[0], 10);
        send(bare, FTP_OP.CREATE_DIRECTORY, 6, 0,
            Buffer.from('/show\0', 'latin1'));
        assert.strictEqual(replies[replies.length - 1].opcode, FTP_OP.ACK);
        // mkdir of an existing directory is EEXIST -> FileExists
        send(bare, FTP_OP.CREATE_DIRECTORY, 6, 0,
            Buffer.from('/show\0', 'latin1'));
        assert.strictEqual(replies[replies.length - 1].data[0], 8);
        // now empty: EOF; and after an upload it is populated
        send(bare, FTP_OP.LIST_DIRECTORY, 6, 0,
            Buffer.from('/show\0', 'latin1'));
        assert.strictEqual(replies[replies.length - 1].data[0], 6);   // EOF
        send(bare, FTP_OP.OPEN_FILE_WO, pathBuf().length, 0, pathBuf());
        send(bare, FTP_OP.WRITE, 2, 0, Buffer.from('hi'));
        send(bare, FTP_OP.LIST_DIRECTORY, 6, 0,
            Buffer.from('/show\0', 'latin1'));
        assert.strictEqual(replies[replies.length - 1].opcode, FTP_OP.ACK);
        // the seeded default is the SITL/real-fleet state: /show exists
        const seeded = makeFakeFirmware();
        assert.deepStrictEqual([...seeded.dirs()], ['/show']);
    });

test('CalcFileCRC32 reports the CRC of the stored bytes and NAKs a miss',
    () => {        const fake = makeFakeFirmware();
        const replies = [];
        fake.handler.onFtpAck((_s, fab) => replies.push(
            require('../link/ftp.js').decodeFab(fab)));
        send(fake, 3, FTP_OP.CALC_FILE_CRC32, pathBuf().length, 0, pathBuf());
        assert.strictEqual(replies[0].opcode, FTP_OP.NAK);
        assert.strictEqual(replies[0].data[0], FTP_ERR.FILE_NOT_FOUND);
        send(fake, 3, FTP_OP.OPEN_FILE_WO, pathBuf().length, 0, pathBuf());
        send(fake, 3, FTP_OP.WRITE, 5, 0, Buffer.from('hello'));
        send(fake, 3, FTP_OP.CALC_FILE_CRC32, pathBuf().length, 0, pathBuf());
        const v = replies[replies.length - 1];
        assert.strictEqual(v.opcode, FTP_OP.ACK);
        assert.strictEqual(v.size, 4);
        assert.strictEqual(v.data.readUInt32LE(0), crc32(Buffer.from('hello')));
    });
```

- [ ] **Step 7: 跑测试确认失败**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/fake_firmware.test.js`
Expected: FAIL —— `Cannot find module './fake_firmware.js'`。

- [ ] **Step 8: 实现假固件**

创建 `Tools/show_gcs/test/fake_firmware.js`：

```js
// test/fake_firmware - a stand-in for the vehicle's MAVLink FTP server that
// follows the real contract instead of ACKing everything.  Every rule below
// is modelled from libraries/GCS_MAVLink/GCS_FTP.cpp (numbers are that
// file) and GCS_FTP.h:
//
//   * request validation per opcode; framed replies echo session and
//     request opcode, and carry seq = request.seq + 1 (setup_reply, :742-753);
//   * a name must be NUL-terminated with size == strlen+1 (:131-140);
//   * OpenFileWO / CreateFile keep one file per session; only CreateFile
//     truncates (:447-474, flags at :465-467);
//   * WriteFile with no open file is NAKed FileNotFound (:476-483) and an
//     accepted write echoes the request offset (:504);
//   * RemoveFile unlinks by name (:531-545); CalcFileCRC32 answers with the
//     le32 CRC of the stored bytes, size 4 (:546-570);
//   * Rename rejects size == 0 or a size that does not match (:657-677);
//   * any other opcode is NAKed UnknownCommand (:679-687);
//   * error() puts the FTP_ERROR code in data[0] with size 1 and maps
//     ENOENT to FileNotFound (:715-737);
//   * a re-request whose seq matches the previous request is answered from
//     the last-reply cache WITHOUT re-applying the operation (:840-845);
//     the seq numbers in test/fake_firmware.test.js therefore have to move
//     forward, exactly as a real client's must;
//   * open() resolves the path against the filesystem, so an upload whose
//     PARENT DIRECTORY does not exist is NAKed FileNotFound: the firmware
//     passes request.data straight to AP::FS().open() (:452-457) and error()
//     maps ENOENT to FileNotFound (:715-737).  This is the real-aircraft
//     failure mode (`/show/` missing on the SD card) that sitl_fleet_up.sh
//     hides by creating the directory at boot (:49);
//   * ListDirectory opendir()s the path (:222-232): a missing directory is
//     FileNotFound, an existing-but-empty one is EndOfFile (:282-286), and a
//     populated one is an entry blob;
//   * CreateDirectory is mkdir() by name (:507-522); an existing directory
//     fails with EEXIST, which error() maps to FileExists
//     (AP_Filesystem_FATFS.cpp:146 maps FR_EXIST to EEXIST);
//   * at most AP_MAVLINK_FTP_MAX_SESSIONS = 5 sessions (GCS_FTP.h:14), and
//     the server is one FIFO worker: at most one reply per request, in the
//     order the requests arrived (:800-847).
//
// The knobs inject what a real channel does to a client - latency, a lost or
// duplicated reply, reordered replies, a session reset mid-transfer, a NAK
// on a chosen request, a byte budget - so the uploader tests exercise retry
// and resume instead of a happy path.
const { FTP_OP, FTP_ERR, encodeFab, decodeFab } = require('../link/ftp.js');
const { crc32 } = require('../fleet/crc32.js');

const MAX_SESSIONS = 5;
const MAX_WRITE = 239;      // Transaction::data (GCS_FTP.h:69)

// dirOf - the parent directory an absolute path lives in.
function dirOf(path) {
    const i = path.lastIndexOf('/');
    return i <= 0 ? '/' : path.slice(0, i);
}

// stripNul - the firmware passes request.data straight to AP::FS(), which
// sees the C string (GCS_FTP.cpp:452-457).
function stripNul(data) {
    const s = data.toString('latin1');
    const nul = s.indexOf('\0');
    return nul >= 0 ? s.slice(0, nul) : s;
}

function makeFakeFirmware(opts = {}) {
    const files = new Map();        // path -> Buffer
    // dirs - the drone's directory set.  It defaults to ['/show'] because that
    // is the state stage 0's sitl_fleet_up.sh creates at boot (:49) and every
    // pre-existing uploader test assumes; pass `{ dirs: [] }` to model a bare
    // SD card, which is what the T5 provisioning tests do.
    const dirs = new Set(opts.dirs || ['/show']);
    const sessions = new Map();     // session id -> {path}
    const log = [];
    const writes = [];
    const faults = {
        latencyMs: opts.latencyMs || 0,
        dropAck: opts.dropAck || (() => false),
        duplicateAck: opts.duplicateAck || 0,
        reorderMod: opts.reorderMod || 0,
        onRequest: opts.onRequest || null,
    };
    let ackCb = null;
    let outstanding = 0;
    let peak = 0;
    let requested = 0;
    let duplicated = 0;
    let closed = false;
    let resetPending = false;
    let nextReplyDelay = 0;     // per-request, for the reorder knob
    let lastReply = null;       // {seqIn, session, fab} - the reply cache
                                // (GCS_FTP.cpp:840-845)

    // NOTE: sessions are keyed by session id alone.  The firmware keys them
    // by (sysid, compid, chan, session) (:795-830); the uploader is one
    // client on one channel per vehicle, so the simplification is exact for
    // every case these tests exercise.

    const checkNameLen = (f) => {
        if (f.size === 0) return false;
        const s = f.data.toString('latin1');
        const nul = s.indexOf('\0');
        if (nul < 0) return false;
        return nul === f.size || nul === f.size - 1;
    };

    const reply = (sysid, req, body) => {
        const fab = encodeFab((req.seq + 1) & 0xffff, req.session,
            body.opcode, body.size || 0, req.opcode, 0, body.offset || 0,
            body.data);
        // the firmware keeps the reply it just built, whether or not the
        // packet reaches the client (:839-845)
        lastReply = { seqIn: req.seq, session: req.session, fab };
        const drop = faults.dropAck(req);
        const delay = faults.latencyMs + nextReplyDelay;
        nextReplyDelay = 0;
        const emit = () => {
            outstanding = Math.max(0, outstanding - 1);
            if (drop || closed || !ackCb) return;
            ackCb(sysid, fab);
            if (duplicated < faults.duplicateAck) {
                duplicated++;
                ackCb(sysid, fab);   // a duplicated ACK must be harmless
            }
        };
        if (delay > 0) setTimeout(emit, delay); else emit();
    };
    const ack = (sysid, req, body = {}) =>
        reply(sysid, req, { ...body, opcode: FTP_OP.ACK });
    const fail = (sysid, req, code) =>
        reply(sysid, req, { opcode: FTP_OP.NAK, size: 1,
                            data: Buffer.from([code]) });

    const handle = (sysid, f) => {
        if (faults.onRequest) {
            const injected = faults.onRequest(f);
            if (injected && injected.nak !== undefined) {
                return fail(sysid, f, injected.nak);
            }
        }
        // a reset asked for by the onRequest hook applies to THIS request
        if (resetPending) { sessions.clear(); resetPending = false; }
        switch (f.opcode) {
        case FTP_OP.TERMINATE:
            sessions.delete(f.session);
            return ack(sysid, f);                       // :342-351
        case FTP_OP.OPEN_FILE_WO:
        case FTP_OP.CREATE_FILE: {
            const cur = sessions.get(f.session);
            if (cur && cur.path) return fail(sysid, f, FTP_ERR.FAIL);
            if (!checkNameLen(f)) {
                return fail(sysid, f, FTP_ERR.INVALID_DATA_SIZE);
            }
            const path = stripNul(f.data);
            // open() cannot create the parent directory: a missing one is
            // ENOENT -> FileNotFound, exactly as on a bare SD card
            if (!dirs.has(dirOf(path))) {
                return fail(sysid, f, FTP_ERR.FILE_NOT_FOUND);
            }
            if (f.opcode === FTP_OP.CREATE_FILE) files.set(path, Buffer.alloc(0));
            else if (!files.has(path)) files.set(path, Buffer.alloc(0));
            sessions.set(f.session, { path });
            return ack(sysid, f);
        }
        case FTP_OP.WRITE: {
            const cur = sessions.get(f.session);
            if (!cur || !cur.path) {
                return fail(sysid, f, FTP_ERR.FILE_NOT_FOUND);   // :476-483
            }
            if (f.size > MAX_WRITE) {
                return fail(sysid, f, FTP_ERR.INVALID_DATA_SIZE);  // :325-329
            }
            const old = files.get(cur.path) || Buffer.alloc(0);
            const need = f.offset + f.size;
            const next = Buffer.alloc(Math.max(need, old.length));
            old.copy(next, 0);
            f.data.copy(next, f.offset);
            files.set(cur.path, next);
            writes.push({ seq: f.seq, offset: f.offset, size: f.size });
            return ack(sysid, f, { offset: f.offset });          // :504
        }
        case FTP_OP.LIST_DIRECTORY: {
            if (!checkNameLen(f)) {
                return fail(sysid, f, FTP_ERR.INVALID_DATA_SIZE);
            }
            const dir = stripNul(f.data).replace(/\/$/, '');
            if (!dirs.has(dir)) return fail(sysid, f, FTP_ERR.FILE_NOT_FOUND);
            const entries = [...files.keys()].filter((k) => dirOf(k) === dir);
            if (entries.length === 0) {
                return fail(sysid, f, FTP_ERR.EOF);   // exists but empty
            }
            const blob = Buffer.from(entries.map((k) =>
                `F${k.slice(dir.length + 1)}\t${files.get(k).length}\0`).join(''),
                'latin1');
            return ack(sysid, f, { data: blob, size: blob.length });
        }
        case FTP_OP.CREATE_DIRECTORY: {
            if (!checkNameLen(f)) {
                return fail(sysid, f, FTP_ERR.INVALID_DATA_SIZE);
            }
            const dir = stripNul(f.data).replace(/\/$/, '');
            // mkdir() on an existing directory fails with EEXIST ->
            // FileExists (GCS_FTP.cpp:715-737, AP_Filesystem_FATFS.cpp:146)
            if (dirs.has(dir)) return fail(sysid, f, FTP_ERR.FILE_EXISTS);
            dirs.add(dir);
            return ack(sysid, f);
        }
        case FTP_OP.REMOVE_FILE: {
            if (!checkNameLen(f)) {
                return fail(sysid, f, FTP_ERR.INVALID_DATA_SIZE);
            }
            const path = stripNul(f.data);
            if (!files.delete(path)) {
                return fail(sysid, f, FTP_ERR.FILE_NOT_FOUND);   // ENOENT map
            }
            return ack(sysid, f);
        }
        case FTP_OP.CALC_FILE_CRC32: {
            if (!checkNameLen(f)) {
                return fail(sysid, f, FTP_ERR.INVALID_DATA_SIZE);
            }
            const path = stripNul(f.data);
            const bytes = files.get(path);
            if (!bytes) return fail(sysid, f, FTP_ERR.FILE_NOT_FOUND);
            const data = Buffer.alloc(4);
            data.writeUInt32LE(crc32(bytes), 0);
            return ack(sysid, f, { data, size: 4 });             // :546-570
        }
        case FTP_OP.RENAME: {
            const s = f.data.toString('latin1');
            const nul = s.indexOf('\0');
            const okShape = f.size > 0 && nul > 0
                && f.data[f.data.length - 1] === 0 && f.data.length === f.size;
            if (!okShape) return fail(sysid, f, FTP_ERR.INVALID_DATA_SIZE);
            const from = s.slice(0, nul);
            const to = stripNul(f.data.slice(nul + 1));
            if (!files.has(from)) return fail(sysid, f, FTP_ERR.FAIL_ERRNO);
            files.set(to, files.get(from));
            files.delete(from);
            return ack(sysid, f);
        }
        default:
            return fail(sysid, f, FTP_ERR.UNKNOWN_COMMAND);      // :679-687
        }
    };

    const handler = {
        sendFileTransfer(sysid, fab) {
            const f = decodeFab(fab);
            if (!f) return;
            log.push(f);
            // a re-request of the previous one: re-send its reply and do not
            // re-apply the operation (GCS_FTP.cpp:840-845).  The re-sent
            // packet is still subject to loss, so the dropAck knob applies.
            if (lastReply && lastReply.session === f.session
                && lastReply.seqIn === f.seq) {
                const cached = lastReply.fab;
                const drop = faults.dropAck(f);
                const emit = () => { if (!drop && ackCb) ackCb(sysid, cached); };
                if (faults.latencyMs > 0) setTimeout(emit, faults.latencyMs);
                else emit();
                return;
            }
            outstanding++;
            peak = Math.max(peak, outstanding);
            requested++;
            // reorderMod = N delays every Nth reply by one extra latency, so
            // an ACK is overtaken by the next one: the uploader must match on
            // the contract (seq/req_opcode/offset), not on arrival order.
            nextReplyDelay = (faults.reorderMod > 0
                && (requested % faults.reorderMod) === 0)
                ? faults.latencyMs : 0;
            handle(sysid, f);
        },
        onFtpAck(cb) { ackCb = cb; },
    };

    return {
        handler,
        log,
        writes: () => writes.slice(),
        fileOf: (path) => (files.has(path) ? Buffer.from(files.get(path)) : null),
        peakOutstanding: () => peak,
        outstanding: () => outstanding,
        dirs: () => new Set(dirs),
        resetSessions: () => { resetPending = true; },
        corrupt: (path, offset, byte) => {
            const b = files.get(path);
            if (b && offset < b.length) b[offset] = byte;
        },
        closeAll: () => { closed = true; },
        counts: () => ({ sessions: sessions.size, requested, peak,
                         transfers: writes.length }),
    };
}

module.exports = { makeFakeFirmware, MAX_SESSIONS, MAX_WRITE };
```

- [ ] **Step 9: 跑测试确认通过**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/fake_firmware.test.js`
Expected: PASS 6/6。

- [ ] **Step 10: 跑全量单测**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/ 2>&1 | tail -4`
Expected: `pass 260`、`fail 0`（254 + 6：`ftp.test.js` 净 0——追加 2、删除 2；`fake_firmware.test.js` 新增 6）。

- [ ] **Step 11: 提交**

```bash
git add Tools/show_gcs/test/fake_firmware.js Tools/show_gcs/test/fake_firmware.test.js
git commit -m "Tools: show_gcs add a contract-faithful fake FTP firmware"
```

---

### Task 3: 窗口化 `runUpload`（可配在途深度 + 按合同匹配 ACK）

**Files:**
- Modify: `Tools/show_gcs/fleet/uploader.js`（整体重写状态机；`CHUNK`、`TARGET_PATH`、`runUpload` 名字与签名不变；**沿用 stage 0 已落地的 `nextSeq`/`SEQ_COUNTERS`（`uploader.js:25-31`），并给它加随机基址**——不新建第二个计数器）
- Test: `Tools/show_gcs/test/uploader.test.js`（stage 0 已在此文件落 **6** 条；本任务保留其中 5 条的意图、新增 5 条 = **10** 条。内联的 `fakeHandler` 换成 Task 2 的 `makeFakeFirmware`）

**Interfaces:**
- Consumes: `link/ftp.js` 的 `FTP_OP` / `FTP_ERR` / `encodeFab` / `decodeFab`；`test/fake_firmware.js` 的 `makeFakeFirmware`。
- Produces:
  - `CHUNK = 239`、`TARGET_PATH = '/show/show.bin\0'`（导出名不变，stage 0 的 `upload_bench.js` 消费 `CHUNK`）；
  - `nulPath(path) -> Buffer`（带一次结尾 NUL，容忍入参已带）；
  - `nextSeq(handler) -> number`：**沿用 stage 0 落地的名字与 `SEQ_COUNTERS` WeakMap**（`uploader.js:25-31`），逐车链路单调、16 位回绕。固件对"seq 与上一次请求相同"的请求回放缓存应答且**不执行操作**（`GCS_FTP.cpp:840-845`），所以 (a) 每次调用都从 1 编号会让后一次调用的第一个请求像上一次最后一个请求的重传；(b) **地面站重启后计数器重开更危险**——机上的缓存不随重启清空，stage 0 的计划把这个欠账明确留给阶段 3（RISK ⑤）。本任务加**随机基址**：新链接的首个 seq 是 `seqBase()+1`（`seqBase()` 取 16 位随机），撞上机上残留缓存的概率约 1/65536/次重启，且真撞上时客户端的 `reqOpcode`+`seq` 护栏会拒绝那份陈旧应答、下一次尝试换 seq 即自愈。分片重传仍然复用**它自己那个** `rec.seq`，这不是分配器管的事；
  - `runUpload(handler, sysid, path, bytes, opts) -> Promise<Attempt>`，
    `opts = { depth = 1, resumeFrom = 0, tries = 3, ackTimeoutMs = 1500, backoffMs = 0, backoffMaxMs = 5000, onProgress }`，
    `Attempt = { ok, reason?, confirmedBytes, writeFrames, retries, resumedFrom }`（**新增字段，`ok`/`reason` 不变**，stage 0 的 `upload_bench.js` 继续可用）。

- [ ] **Step 1: 重写测试（保留 stage 0 的合同用例，先让它红）**

**stage 0 现在把 6 条测试放在这个文件里**（不是本计划早期假设的 2 条），其中 5 条编码的是本通道必须继续成立的合同。改写时**保留它们的意图**（名字可保留，fixture 换成 `makeFakeFirmware`），再加本任务的 5 条 = 最终 **10** 条：

1. `two sequential uploads through one handler do not reuse seq values` —— 保留，并升级为"新链接的基址是随机的 + 逐 handler 单调 + 两次 upload 不复用 seq"（本步骤新增的 seeding 用例）。
2. `a reply for a request we did not send is ignored, NAK included` —— 保留（护栏改成按在途记录匹配：`seq` 与 `reqOpcode` 都要对上）。
3. `a reply with our opcode but the wrong seq is ignored, NAK included` —— 保留。
4. `a prefixed FileNotFound NAK from the real link is not a timeout` —— 保留其意图（NAK 是一个**回答**，不是超时）；3 字节消息前缀本身由 stage 0 的 `test/fleet_link_ftp.test.js`（5 条）钉住，本计划**不动**那个文件。
5. `the fake firmware rejects a zero-size rename (negative control)` —— 保留（假固件对 `RENAME` 形状的保真度仍由 `GCS_FTP.cpp:657-677` 要求）。
6. `runUpload drives open -> write(s) -> terminate` —— 由本步骤第 1 条（带 `confirmedBytes` 与机上文件 CRC 断言的版本）**取代**。

把 `Tools/show_gcs/test/uploader.test.js` 改成：

```js
// uploader - drive one vehicle's FTP upload.  The fake firmware follows the
// real contract (see test/fake_firmware.js), so these tests exercise the
// window, the ACK matching and the failure paths rather than a stub that
// ACKs everything.
const test = require('node:test');
const assert = require('node:assert');
const { runUpload, nextSeq, CHUNK } = require('../fleet/uploader.js');
const { makeFakeFirmware } = require('./fake_firmware.js');
const { FTP_OP } = require('../link/ftp.js');
const { crc32 } = require('../fleet/crc32.js');

const PATH = '/show/show.bin';

function payload(n) {
    const b = Buffer.alloc(n);
    for (let i = 0; i < n; i++) b[i] = i & 0xff;
    return b;
}

test('runUpload drives open -> write(s) -> terminate and confirms every byte',
    async () => {
        const fake = makeFakeFirmware();
        const bytes = payload(600);          // 3 chunks at 239 B
        const r = await runUpload(fake.handler, 3, PATH, bytes);
        assert.ok(r.ok, JSON.stringify(r));
        assert.strictEqual(r.confirmedBytes, 600);
        const ops = fake.log.map((f) => f.opcode);
        assert.strictEqual(ops[0], FTP_OP.OPEN_FILE_WO);
        assert.strictEqual(ops[ops.length - 1], FTP_OP.TERMINATE);
        const w = fake.writes();
        assert.deepStrictEqual(w.map((x) => x.offset), [0, 239, 478]);
        // the file on the aircraft is exactly what we sent
        assert.strictEqual(crc32(fake.fileOf(PATH)), crc32(bytes));
    });

test('depth > 1 keeps that many WRITEs in flight; depth 1 keeps one',
    async () => {
        const serial = makeFakeFirmware({ latencyMs: 8 });
        await runUpload(serial.handler, 3, PATH, payload(239 * 6), { depth: 1 });
        assert.strictEqual(serial.peakOutstanding(), 1);
        const piped = makeFakeFirmware({ latencyMs: 8 });
        await runUpload(piped.handler, 3, PATH, payload(239 * 6), { depth: 4 });
        // 4 WRITEs must be on the wire before the first reply comes back
        assert.strictEqual(piped.peakOutstanding(), 4);
    });

test('an ACK is matched by seq/req_opcode/offset, not by arrival order',
    async () => {
        // every second reply is delayed by one extra latency, so a WRITE ACK
        // is overtaken by the next one (reorderMod = 2)
        const fake = makeFakeFirmware({ latencyMs: 3, reorderMod: 2 });
        const bytes = payload(239 * 5);
        const r = await runUpload(fake.handler, 3, PATH, bytes, { depth: 3 });
        assert.ok(r.ok, JSON.stringify(r));
        assert.strictEqual(r.confirmedBytes, bytes.length);
        assert.strictEqual(crc32(fake.fileOf(PATH)), crc32(bytes));
        // no chunk was written twice: a reply matched the wrong request
        // would have re-sent one
        const offsets = fake.writes().map((x) => x.offset);
        assert.deepStrictEqual(offsets, [...new Set(offsets)]);
        assert.deepStrictEqual(offsets, [0, 239, 478, 717, 956]);
    });

test('a duplicated ACK does not change the confirmed offset', async () => {
    const fake = makeFakeFirmware({ duplicateAck: 2 });
    const bytes = payload(239 * 3);
    const r = await runUpload(fake.handler, 3, PATH, bytes, { depth: 2 });
    assert.ok(r.ok, JSON.stringify(r));
    assert.strictEqual(r.confirmedBytes, 717);
    assert.strictEqual(r.writeFrames, 3);   // 3 chunks, no retransmit
    assert.strictEqual(r.retries, 0);
});

test('a fresh link does not restart its seq at 1, and stays monotonic',
    async () => {
        // The vehicle's reply cache survives a GCS restart (GCS_FTP.cpp:840-845
        // compares only sysid/compid/session and seq), so a counter that begins
        // again at 1 could be answered from a cached reply instead of being
        // performed.  The base is random per link handler: collect the first
        // seq of many fresh links and require them not to be identical.
        const firsts = new Set();
        const h0 = { tag: 0 };
        const a = nextSeq(h0);
        const b = nextSeq(h0);
        assert.strictEqual(b, ((a + 1) & 0xffff), 'monotonic per handler');
        for (let i = 0; i < 50; i++) {
            firsts.add(nextSeq({ tag: i }));
        }
        assert.ok(firsts.size > 1, 'every fresh link seeds the same base');
    });

test('data ACKs gate completion; a dropped terminal ACK does not', async () => {
    const fake = makeFakeFirmware({
        dropAck: (f) => f.opcode === FTP_OP.TERMINATE,
    });
    const bytes = payload(239);
    const r = await runUpload(fake.handler, 3, PATH, bytes);
    // every byte is confirmed (WRITE was ACKed); the firmware does ACK
    // TerminateSession (GCS_FTP.cpp:342-351) but a lost terminal ACK must
    // not turn a finished transfer into a failure
    assert.ok(r.ok, JSON.stringify(r));
    assert.strictEqual(r.confirmedBytes, 239);
    assert.ok(fake.log.some((f) => f.opcode === FTP_OP.TERMINATE));
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/uploader.test.js`
Expected: FAIL —— 第一条就报 `r.confirmedBytes` 为 `undefined`（现实现只有 `{ok}`），并有 `RENAME` 断言相关的旧行为差异。

- [ ] **Step 3: 重写 uploader.js 的窗口状态机**

把 `Tools/show_gcs/fleet/uploader.js` 整体替换为（本任务只到 `runUpload`；Task 4 在同一文件里补超时/重试路径，Task 5 追加 `probeFileCrc` / `removeFile` / `terminateSession` / `uploadToDrone`）：

```js
// fleet/uploader - drive one vehicle's MAVLink FTP upload.
//
// Protocol facts this file depends on, all from
// libraries/GCS_MAVLink/GCS_FTP.cpp:
//   * a reply carries seq = request.seq + 1 and echoes the request opcode in
//     req_opcode (setup_reply, :742-753); a WRITE reply also echoes the
//     request offset (:504).  ACKs are therefore matched on
//     (seq, req_opcode, offset), never on arrival order.
//   * a re-request with the same seq is answered from the reply cache
//     (:840-845), so a retransmit re-uses its seq and is not re-applied -
//     and, for the same reason, two DIFFERENT requests must never share a
//     seq (see SEQ below).
//   * OpenFileWO opens with O_WRONLY|O_CREAT and does NOT truncate
//     (:465-467) - that is what makes resume from a confirmed offset
//     possible with no firmware change.
//   * the server is one FIFO worker (:800-847), so `depth` overlapping
//     requests are served back to back.
//   * TerminateSession is ACKed (:342-351), but completion never waits for
//     that ACK: every data byte is already confirmed and a lost terminal
//     ACK must not turn a finished transfer into a failure.
const { FTP_OP, FTP_ERR, encodeFab, decodeFab } = require('../link/ftp.js');
const { crc32 } = require('./crc32.js');

// A single FTP WRITE carries at most 239 bytes (Transaction::data is 239 B,
// GCS_FTP.h:69) and the firmware's FTP size field is a uint8 (GCS_FTP.h:65).
// Do not raise this: it would need a firmware change.
const CHUNK = 239;
const TARGET_PATH = '/show/show.bin\0';   // firmware SHOW load path

// SEQ_COUNTERS / nextSeq - stage 0 shipped this per-handler monotonic seq
// allocator (fleet/uploader.js:25-31) and this plan KEEPS that name and that
// single counter; do not add a second one.  What stage 3 adds is the SEED.
//
// The vehicle's reply cache survives a GCS restart: the firmware re-sends its
// cached reply when the request merely matches (sysid, compid, session) and
// reply.seq == request.seq + 1, comparing neither opcode nor path
// (GCS_FTP.cpp:840-845).  A counter that restarts at 0/1 can therefore make
// the first request after a restart indistinguishable from a retransmit of
// the pre-restart session's last request - the vehicle would re-send that
// cached reply and never perform the op (stage 0's RISK 5 hands this to stage
// 3).  Seeding each link from a fresh random 16-bit base puts that collision
// at ~1/65536 per restart, and if it does happen the client-side guard rejects
// the stale reply and the next attempt takes a new seq, so it self-heals
// instead of corrupting.
//
// Every FTP call in this module draws its seq from here; only a retransmit
// re-uses a seq (its own `rec.seq`).
const crypto = require('node:crypto');   // built-in, not a new dependency
const SEQ_COUNTERS = new WeakMap();

function seqBase() {
    return crypto.randomInt(0, 0x10000) & 0xffff;
}

function nextSeq(handler) {
    if (!SEQ_COUNTERS.has(handler)) SEQ_COUNTERS.set(handler, seqBase());
    const n = ((SEQ_COUNTERS.get(handler) || 0) + 1) & 0xffff;
    SEQ_COUNTERS.set(handler, n);
    return n;
}

// nulPath - the firmware's check_name_len() wants the name NUL terminated
// with size == strlen + 1 (GCS_FTP.cpp:131-140), so exactly one trailing
// NUL, whether or not the caller supplied it (TARGET_PATH carries one).
function nulPath(path) {
    return Buffer.from(path.endsWith('\0') ? path : path + '\0', 'latin1');
}

// delay - awaitable pause; 0 resolves without a timer.
function delay(ms) {
    return ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();
}

// backoffFor - tier-1 backoff between per-chunk retransmits: exponential
// from `baseMs`, capped so one slow link cannot hold a channel slot forever.
function backoffFor(tryIndex, baseMs, capMs) {
    if (!baseMs || baseMs <= 0) return 0;
    const v = baseMs * Math.pow(2, Math.max(0, tryIndex - 1));
    return Math.min(v, capMs);
}

// runUpload(handler, sysid, path, bytes, opts) -> Promise<Attempt>
//   opts.depth         in-flight WRITE window (default 1 = strictly serial)
//   opts.resumeFrom    first byte offset to send (default 0)
//   opts.tries         retransmits of one chunk before the attempt fails (3)
//   opts.ackTimeoutMs  per-chunk ACK deadline (1500)
//   opts.backoffMs     base backoff between retransmits (0 = immediate)
//   opts.backoffMaxMs  backoff cap (5000)
//   opts.onProgress    cb({confirmedBytes, totalBytes})
// Attempt = {ok, reason?, confirmedBytes, writeFrames, retries, resumedFrom}
// `confirmedBytes` is always a contiguous prefix of the file: it is the
// offset a caller may safely resume from.
function runUpload(handler, sysid, path, bytes, opts = {}) {
    const depth = Math.max(1, opts.depth || 1);
    const tries = Math.max(1, opts.tries || 3);
    const ackTimeoutMs = opts.ackTimeoutMs || 1500;
    const backoffMs = opts.backoffMs || 0;
    const backoffMaxMs = opts.backoffMaxMs || 5000;
    const onProgress = typeof opts.onProgress === 'function'
        ? opts.onProgress : null;
    const total = bytes.length;
    const start = Math.max(0, Math.min(opts.resumeFrom || 0, total));
    return new Promise((resolve) => {
        const pathBuf = nulPath(path);
        const inflight = new Map();     // seq -> {seq, opcode, offset, data,
                                        //         bytes, tries, deadline}
        const acked = new Set();        // offsets of ACKed chunks
        let nextOffset = start;         // next byte to send
        let confirmed = start;          // contiguous confirmed prefix
        let writeFrames = 0;
        let retries = 0;
        let opening = true;             // WRITE must follow OPEN's ACK
        let settled = false;
        let tickTimer = null;

        const done = (ok, reason) => {
            if (settled) return;
            settled = true;
            if (tickTimer) clearTimeout(tickTimer);
            inflight.clear();
            resolve({ ok, reason, confirmedBytes: confirmed,
                      writeFrames, retries, resumedFrom: start });
        };
        const inflightOf = (opcode) => {
            let n = 0;
            for (const r of inflight.values()) if (r.opcode === opcode) n++;
            return n;
        };
        const send = (opcode, size, offset, data, recTries = 1) => {
            const s = nextSeq(handler);
            const rec = { seq: s, opcode, offset, data, bytes: size,
                          tries: recTries,
                          deadline: Date.now() + ackTimeoutMs };
            inflight.set(s, rec);
            if (opcode === FTP_OP.WRITE) writeFrames++;
            handler.sendFileTransfer(sysid, encodeFab(s, 0, opcode, size, 0, 0,
                offset, data));
            return rec;
        };
        const fillWindow = () => {
            while (!settled && !opening && nextOffset < total
                   && inflightOf(FTP_OP.WRITE) < depth) {
                const data = bytes.slice(nextOffset, nextOffset + CHUNK);
                send(FTP_OP.WRITE, data.length, nextOffset, data);
                nextOffset += data.length;
            }
            if (!settled && !opening && confirmed >= total
                && inflight.size === 0) {
                send(FTP_OP.TERMINATE, 0, 0, null);
                if (onProgress) {
                    onProgress({ confirmedBytes: confirmed, totalBytes: total });
                }
                return done(true);
            }
            scheduleTick();
        };
        // advance - run the window refill out of the ACK callback.  A reply
        // that arrives in the same tick as its request (a unit-test fake, or
        // a co-located link) would otherwise recurse
        // sendFileTransfer -> onAck -> fillWindow -> sendFileTransfer until
        // the stack overflows.
        const advance = () => setImmediate(fillWindow);
        function tick() {
            tickTimer = null;
            if (settled) return;
            const now = Date.now();
            for (const rec of [...inflight.values()]) {
                if (now < rec.deadline) continue;
                if (rec.tries >= tries) {
                    // tier 1 exhausted: abandon this attempt at the last
                    // confirmed offset so the caller can resume from there
                    return done(false,
                        `${rec.opcode === FTP_OP.WRITE ? 'write' : 'open'}`
                        + `-timeout@${rec.offset}`);
                }
                rec.tries++;
                rec.deadline = now + ackTimeoutMs
                    + backoffFor(rec.tries, backoffMs, backoffMaxMs);
                retries++;
                // re-send with the SAME seq: the firmware answers a
                // re-request from its reply cache (:840-845)
                if (rec.opcode === FTP_OP.WRITE) writeFrames++;
                handler.sendFileTransfer(sysid, encodeFab(rec.seq, 0,
                    rec.opcode, rec.bytes, 0, 0, rec.offset, rec.data));
            }
            scheduleTick();
        }
        function scheduleTick() {
            if (settled || tickTimer) return;
            const now = Date.now();
            let wait = ackTimeoutMs;
            for (const rec of inflight.values()) {
                wait = Math.min(wait, Math.max(0, rec.deadline - now));
            }
            tickTimer = setTimeout(tick, wait + 1);
        }
        const onAck = (srcSysid, fab) => {
            if (settled) return;
            if (sysid !== undefined && srcSysid !== undefined
                && srcSysid !== sysid) return;
            const f = fab ? decodeFab(fab) : null;
            if (!f) return;
            if (f.opcode === FTP_OP.NAK) {
                // a reply (including a NAK) carries seq = request.seq + 1
                // (:742-753), so the rejected request can be identified
                // exactly; fall back to the oldest in-flight request of the
                // echoed opcode, which is what the FIFO worker was serving
                const rec = inflight.get((f.seq - 1) & 0xffff)
                    || [...inflight.values()]
                        .find((r) => r.opcode === f.reqOpcode) || null;
                const err = f.data && f.data.length ? f.data[0] : FTP_ERR.FAIL;
                return done(false, `nak:${err}@${rec ? rec.offset : 0}`);
            }
            if (f.opcode !== FTP_OP.ACK) return;
            const s = (f.seq - 1) & 0xffff;
            const rec = inflight.get(s);
            if (!rec || rec.opcode !== f.reqOpcode) return;   // stale ACK
            if (rec.opcode === FTP_OP.WRITE && f.offset !== rec.offset) return;
            inflight.delete(s);
            if (rec.opcode === FTP_OP.OPEN_FILE_WO) {
                opening = false;
                return advance();
            }
            if (rec.opcode === FTP_OP.WRITE) {
                acked.add(rec.offset);
                while (acked.has(confirmed)) {
                    acked.delete(confirmed);
                    confirmed = Math.min(confirmed + CHUNK, total);
                }
                if (onProgress) {
                    onProgress({ confirmedBytes: confirmed, totalBytes: total });
                }
                return advance();
            }
            // TERMINATE's ACK: nothing to advance, the transfer is done
        };
        handler.onFtpAck(onAck);
        send(FTP_OP.OPEN_FILE_WO, pathBuf.length, 0, pathBuf);
        scheduleTick();
    });
}

module.exports = { runUpload, CHUNK, TARGET_PATH, nulPath, delay,
    backoffFor, nextSeq };
```

（`nulPath` 用上面这一行实现；`TARGET_PATH` 保持 stage 0 定义的带 NUL 形式，`runUpload`/`probeFileCrc` 对两种入参都接受。）
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/uploader.test.js`
Expected: PASS 10/10。

- [ ] **Step 5: 跑全量单测**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/ 2>&1 | tail -4`
Expected: `pass 264`、`fail 0`（260 + 4：`uploader.test.js` 从 stage 0 的 6 条变成 10 条——保留其中 5 条的意图、新增 5 条，见 Step 1；`tools/upload_bench.js` 依赖的 `runUpload`/`CHUNK` 仍在）。

- [ ] **Step 6: 提交**

```bash
git add Tools/show_gcs/fleet/uploader.js Tools/show_gcs/test/uploader.test.js
git commit -m "Tools: show_gcs pipeline the fleet upload window"
```

---

### Task 4: 分级重试与"从确认偏移续传"的单机语义

**Files:**
- Modify: `Tools/show_gcs/fleet/uploader.js`（`runUpload` 已含超时/重传骨架，本任务把 **重传即同 seq**、**耗尽即从确认偏移放弃**、**退避上限** 三条路径用测试钉死）
- Test: `Tools/show_gcs/test/uploader.test.js`（追加 4 条；本任务后该文件 14 条）

**Interfaces:**
- Consumes: Task 3 的 `runUpload`、`backoffFor`；`test/fake_firmware.js` 的 `dropAck` / `resetSessions` / `onRequest` 旋钮。
- Produces: 契约固化——分片重传沿用原 `seq`（固件 `:840-845` 的应答缓存，不重复落盘）；重传耗尽时 `Attempt.confirmedBytes` 是**连续已确认前缀**；`backoffFor(n, base, cap)`。

- [ ] **Step 1: 追加 4 条失败测试**

在 `Tools/show_gcs/test/uploader.test.js` 末尾追加：

```js
test('a dropped WRITE ACK is retransmitted with the same seq and succeeds',
    async () => {
        // drop (exactly once) the ACK of the chunk at offset 239
        let dropped = 0;
        const fake = makeFakeFirmware({
            dropAck: (f) => {
                if (f.opcode === FTP_OP.WRITE && f.offset === 239
                    && dropped === 0) {
                    dropped++;
                    return true;
                }
                return false;
            },
        });
        const bytes = payload(239 * 3);
        const r = await runUpload(fake.handler, 3, PATH, bytes,
            { ackTimeoutMs: 30, tries: 3, backoffMs: 1 });
        assert.ok(r.ok, JSON.stringify(r));
        assert.strictEqual(r.retries, 1);
        assert.strictEqual(r.confirmedBytes, bytes.length);
        // the retransmit re-used the original seq, so the firmware's reply
        // cache answered it and the chunk was not written twice
        const at239 = fake.writes().filter((w) => w.offset === 239);
        assert.strictEqual(at239.length, 1);
        assert.strictEqual(crc32(fake.fileOf(PATH)), crc32(bytes));
    });

test('a chunk that exhausts its retries aborts at the last confirmed offset',
    async () => {
        const fake = makeFakeFirmware({
            dropAck: (f) => f.opcode === FTP_OP.WRITE && f.offset === 478,
        });
        const bytes = payload(239 * 5);
        const r = await runUpload(fake.handler, 3, PATH, bytes,
            { depth: 1, ackTimeoutMs: 15, tries: 2, backoffMs: 1 });
        assert.strictEqual(r.ok, false);
        assert.strictEqual(r.reason, 'write-timeout@478');
        // 0 and 239 were ACKed; 478 never was -> a contiguous prefix only
        assert.strictEqual(r.confirmedBytes, 478);
        assert.strictEqual(r.retries, 1);      // tries: 2 -> exactly one retry
    });

test('a session reset mid-transfer NAKs the next WRITE with FileNotFound',
    async () => {
        // the firmware kills an idle session after FTP_SESSION_KILL_TIMEOUT
        // and a WRITE with no open file is NAKed FileNotFound
        // (GCS_FTP.cpp:476-483); ResetSessions does the same on request
        let writesSeen = 0;
        const fake = makeFakeFirmware({
            onRequest: (f) => {
                if (f.opcode === FTP_OP.WRITE) {
                    writesSeen++;
                    if (writesSeen === 3) fake.resetSessions();
                }
                return null;
            },
        });
        const bytes = payload(239 * 3);
        const r = await runUpload(fake.handler, 3, PATH, bytes,
            { ackTimeoutMs: 30 });
        assert.strictEqual(r.ok, false);
        assert.strictEqual(r.reason.startsWith('nak:10@'), true, r.reason);
        assert.strictEqual(r.confirmedBytes, 478);
    });

test('backoffFor grows exponentially and stops at the cap', () => {
    const { backoffFor } = require('../fleet/uploader.js');
    assert.strictEqual(backoffFor(1, 100, 5000), 100);
    assert.strictEqual(backoffFor(2, 100, 5000), 200);
    assert.strictEqual(backoffFor(3, 100, 5000), 400);
    assert.strictEqual(backoffFor(9, 100, 5000), 5000);
    assert.strictEqual(backoffFor(1, 0, 5000), 0);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/uploader.test.js`
Expected: FAIL —— 第 3 条（会话重置）应该是 PASS（Task 3 的实现已覆盖 NAK 路径）；第 1、2、4 条若 Task 3 已把重传骨架写全也应 PASS。**若 4 条全绿，说明重试路径已被 Task 3 一次写对**：此时不要跳过本任务，改成先跑一条**故意破坏**的验证（把 `tick()` 里的 `retries++` 与 `rec.deadline` 更新注释掉），确认第 1、2 条变红，再恢复，然后提交。这一步骤的目的是证明这些测试真的在测重试，而不是空转。

- [ ] **Step 3: 若第 1/2 条红，修正 `tick()` 的重传分支**

`Tools/show_gcs/fleet/uploader.js` 的 `tick()` 必须与下面完全一致（重传沿用 `rec.seq`；耗尽时 `done(false, 'write-timeout@<offset>')` 直接返回，不做别的清理）：

```js
        function tick() {
            tickTimer = null;
            if (settled) return;
            const now = Date.now();
            for (const rec of [...inflight.values()]) {
                if (now < rec.deadline) continue;
                if (rec.tries >= tries) {
                    return done(false,
                        `${rec.opcode === FTP_OP.WRITE ? 'write' : 'open'}`
                        + `-timeout@${rec.offset}`);
                }
                rec.tries++;
                rec.deadline = now + ackTimeoutMs
                    + backoffFor(rec.tries, backoffMs, backoffMaxMs);
                retries++;
                if (rec.opcode === FTP_OP.WRITE) writeFrames++;
                handler.sendFileTransfer(sysid, encodeFab(rec.seq, 0,
                    rec.opcode, rec.bytes, 0, 0, rec.offset, rec.data));
            }
            scheduleTick();
        }
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/uploader.test.js`
Expected: PASS 14/14。

- [ ] **Step 5: 跑全量单测**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/ 2>&1 | tail -4`
Expected: `pass 268`（264 + 4）、`fail 0`。

- [ ] **Step 6: 提交**

```bash
git add Tools/show_gcs/fleet/uploader.js Tools/show_gcs/test/uploader.test.js
git commit -m "Tools: show_gcs retry and resume an upload from the confirmed offset"
```

---

### Task 5: 目录就绪、CRC 跳过、CRC 校验与陈旧尾巴修复（单机策略）

**Files:**
- Modify: `Tools/show_gcs/fleet/uploader.js`（追加 `listDir`/`createDir`/`ensureDir`/`dirOfPath`、`probeFileCrc`、`removeFile`、`progressReporter`、`uploadToDrone`、`DRONE_DEFAULTS`）
- Test: `Tools/show_gcs/test/uploader.test.js`（追加 8 条；本任务后该文件 22 条）

**Interfaces:**
- Consumes: Task 3/4 的 `runUpload`、`nextSeq`；Task 2 的 `FTP_OP.LIST_DIRECTORY` / `CREATE_DIRECTORY` / `FTP_ERR`；`link/ftp.js` 的 `CALC_FILE_CRC32` / `REMOVE_FILE` / `TERMINATE`；`fleet/crc32.js` 的 `crc32`。
- Produces:
  - `dirOfPath(path) -> string`（`'/show/show.bin'` → `'/show'`；无目录部分时返回 `''`）；
  - `listDir(handler, sysid, dir, opts) -> Promise<{ok, missing?, empty?, code?, reason?}>`（opcode 3；**已存在但为空**的目录固件回 NAK `EOF`，仍算存在）；
  - `createDir(handler, sysid, dir, opts) -> Promise<{ok, exists?, code?, reason?}>`（opcode 9；已存在回 NAK `FileExists` = 8，按成功处理——`AP_Filesystem_FATFS.cpp:146` 把 `FR_EXIST` 映射成 `EEXIST`）；
  - `ensureDir(handler, sysid, dir, opts) -> Promise<{ok, created, reason?}>`：**本阶段接手的跨阶段欠账** —— stage 0 只在 SITL 侧建了 `/show/`（`sitl_fleet_up.sh:49`），其注释把 GCS 侧留给阶段 3；真机 SD 卡没有该目录时每个上传都会死在 `NAK 10`。探测 1 次往返（相对 ~127 分片可忽略），只在缺失时 `mkdir`，幂等；失败时给出 `ls:<code>` / `mkdir:<code>` 的逐机原因；
  - `uploadToDrone` 新增结果字段 `dirCreated`，并在 `DRONE_DEFAULTS.ensureDir = true` 时于**任何 FTP 操作之前**做目录就绪；
  - `probeFileCrc(handler, sysid, path, opts) -> Promise<{ok, crc?, reason?}>`，其中 `reason: 'missing'` 表示机上没有该文件（首次上传），其余 reason 表示真正的探测失败；
  - `removeFile(handler, sysid, path, opts) -> Promise<{ok, reason?}>`（文件本就不存在也算 `ok`）；
  - `terminateSession(handler, sysid, opts) -> Promise<{ok}>`：以 `TERMINATE` 释放该会话，**每次尝试之前必须调用**。原因是固件的 `OpenFileWO` 在会话里已有打开文件时回 NAK `Fail`（`GCS_FTP.cpp:447-451`），而一次被放弃的尝试不会自己收尾；不先释放，续传的 `OPEN` 会被拒。代价是每机每次尝试多 1 次往返（相对 127 分片可忽略）；
  - `DRONE_DEFAULTS`（本模块的单机默认值，Task 6 的 `UPLOAD_DEFAULTS` 是它的持久化面）；
  - `uploadToDrone(handler, sysid, path, bytes, opts) -> Promise<Result>`，
    `Result = {sysid, ok, reason?, skipped, verified, confirmedBytes, chunks, writeFrames, retries, attempts, localCrc, remoteCrc}`；
  - **同一 handler 上同时只能有一段 FTP 会话**：`probeFileCrc`/`removeFile`/`terminateSession`/`runUpload` 都通过 `handler.onFtpAck(cb)` 注册回调，而该回调是**替换**语义（`link/fleet_link.js:40`）。因此同一 `sysid` 的调用必须串行；机队调度器按 `sysid` 去重（Task 7）保证这一点。

- [ ] **Step 1: 追加 8 条失败测试**

在 `Tools/show_gcs/test/uploader.test.js` 末尾追加：

```js
test('uploadToDrone skips a drone whose file CRC already matches (zero WRITEs)',
    async () => {
        const bytes = payload(239 * 4);
        const fake = makeFakeFirmware();
        // provision the drone with exactly these bytes off-line
        await runUpload(fake.handler, 3, PATH, bytes);
        const writesBefore = fake.writes().length;
        const r = await uploadToDrone(fake.handler, 3, PATH, bytes);
        assert.strictEqual(r.ok, true);
        assert.strictEqual(r.skipped, true);
        assert.strictEqual(r.verified, true);
        assert.strictEqual(r.remoteCrc, r.localCrc);
        assert.strictEqual(fake.writes().length, writesBefore);  // zero transfer
    });

test('a mid-transfer failure resumes from the last confirmed offset', async () => {
    const bytes = payload(239 * 6);
    // The ACK of the chunk at offset 717 is lost twice: the first attempt
    // sends it, retransmits it (same seq) and gives up after `tries: 2`,
    // while the firmware has in fact applied both writes AND left the file
    // open.  The second attempt must therefore release the session before
    // re-opening, and must resume at 717 - not at 0, and not at 956.
    let drops = 0;
    const fake = makeFakeFirmware({
        dropAck: (f) => f.opcode === FTP_OP.WRITE
            && f.offset === 717 && ++drops <= 2,
    });
    const r = await uploadToDrone(fake.handler, 3, PATH, bytes,
        { depth: 1, ackTimeoutMs: 30, tries: 2, backoffMs: 1,
          restartDelayMs: 1 });
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.strictEqual(r.verified, true);
    assert.strictEqual(r.attempts, 2, 'the second attempt must be a resume');
    // the drone's CRC must equal the source's
    assert.strictEqual(crc32(fake.fileOf(PATH)), crc32(bytes));
    assert.strictEqual(r.remoteCrc, r.localCrc);
    // the resume released the session first (one TERMINATE per attempt plus
    // the successful one): without it the re-OPEN is NAKed Fail
    const terms = fake.log.filter((f) => f.opcode === FTP_OP.TERMINATE);
    assert.ok(terms.length >= 2, `terminates=${terms.length}`);
    // and it resumed at 717: the first attempt wrote it, the resume wrote it
    // again, and no byte below 717 was re-sent after the failure
    const w = fake.writes().map((x) => x.offset);
    assert.deepStrictEqual(w.slice(0, 4), [0, 239, 478, 717]);
    assert.ok(w.slice(4).every((o) => o >= 717), JSON.stringify(w));
});

test('a stale tail (CRC mismatch) is repaired by deleting and re-sending',
    async () => {
        const bytes = payload(239 * 3);
        const fake = makeFakeFirmware();
        // a longer, different file from an earlier show: OpenFileWO does not
        // truncate, so a plain resume would leave the old tail in place
        await runUpload(fake.handler, 3, PATH, payload(239 * 5));
        const r = await uploadToDrone(fake.handler, 3, PATH, bytes,
            { restartDelayMs: 1 });
        assert.strictEqual(r.ok, true, JSON.stringify(r));
        assert.strictEqual(r.verified, true);
        assert.strictEqual(fake.fileOf(PATH).length, bytes.length);
        assert.strictEqual(crc32(fake.fileOf(PATH)), crc32(bytes));
        assert.ok(fake.log.some((f) => f.opcode === FTP_OP.REMOVE_FILE));
    });

test('a bare SD card (no /show) is provisioned before the upload', async () => {
    const bytes = payload(239 * 3);
    const fake = makeFakeFirmware({ dirs: [] });     // no /show on the card
    const r = await uploadToDrone(fake.handler, 3, PATH, bytes,
        { restartDelayMs: 1 });
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.strictEqual(r.dirCreated, true);
    assert.ok(fake.dirs().has('/show'), JSON.stringify([...fake.dirs()]));
    // the directory was created BEFORE the first OPEN was attempted
    const ops = fake.log.map((f) => f.opcode);
    assert.ok(ops.indexOf(FTP_OP.CREATE_DIRECTORY) < ops.indexOf(FTP_OP.OPEN_FILE_WO),
        JSON.stringify(ops));
    assert.strictEqual(crc32(fake.fileOf(PATH)), crc32(bytes));
});

test('an existing /show is probed but never re-created', async () => {
    const fake = makeFakeFirmware();                 // stage 0's SITL state
    const r = await uploadToDrone(fake.handler, 3, PATH, payload(239));
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.strictEqual(r.dirCreated, false);
    assert.ok(!fake.log.some((f) => f.opcode === FTP_OP.CREATE_DIRECTORY),
        'mkdir must not be sent when the directory already exists');
    assert.ok(fake.log.some((f) => f.opcode === FTP_OP.LIST_DIRECTORY));
});

test('a directory that cannot be created fails the drone before any OPEN',
    async () => {
        const fake = makeFakeFirmware({
            dirs: [],
            onRequest: (f) => (f.opcode === FTP_OP.CREATE_DIRECTORY
                ? { nak: 1 } : null),               // mkdir fails with Fail
        });
        const r = await uploadToDrone(fake.handler, 3, PATH, payload(239));
        assert.strictEqual(r.ok, false);
        assert.strictEqual(r.reason, 'dir:mkdir:1');
        assert.strictEqual(r.confirmedBytes, 0);
        assert.ok(!fake.log.some((f) => f.opcode === FTP_OP.OPEN_FILE_WO),
            'no byte is attempted once the directory is known to be unusable');
    });

test('a drone that never answers is failed after its attempts', async () => {
    const fake = makeFakeFirmware({ dropAck: () => true });
    const r = await uploadToDrone(fake.handler, 3, PATH, payload(239 * 2),
        { ackTimeoutMs: 10, tries: 1, attempts: 2, restartDelayMs: 1,
          skipUnchanged: false });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.reason, 'open-timeout@0');
    assert.strictEqual(r.confirmedBytes, 0);
    assert.strictEqual(r.attempts, 2);
});

test('consecutive calls must not reuse a seq (a false cache hit skips work)',
    async () => {
        // The firmware answers a request whose seq repeats the previous one
        // from its reply cache and does NOT perform it (GCS_FTP.cpp:840-845).
        // A CRC probe is a single request; if the upload that follows started
        // its seq at 1 again, the firmware would answer its OPEN with the
        // probe's reply and never open the file - every WRITE would then be
        // NAKed FileNotFound.
        const fake = makeFakeFirmware();
        const bytes = payload(239);
        const p = await probeFileCrc(fake.handler, 3, PATH,
            { tries: 1, ackTimeoutMs: 20 });
        assert.strictEqual(p.ok, false);
        assert.strictEqual(p.reason, 'missing');    // no file yet
        const r = await runUpload(fake.handler, 3, PATH, bytes);
        assert.ok(r.ok, JSON.stringify(r));
        assert.strictEqual(r.confirmedBytes, 239);
        assert.strictEqual(crc32(fake.fileOf(PATH)), crc32(bytes));
    });
```

并在文件顶部的 `require` 列表里补本任务用到的两个函数：

```js
const { runUpload, uploadToDrone, probeFileCrc, CHUNK } =
    require('../fleet/uploader.js');
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/uploader.test.js`
Expected: FAIL 4 条 —— `uploadToDrone is not a function`。

- [ ] **Step 3: 实现单机策略**

在 `Tools/show_gcs/fleet/uploader.js` 的 `runUpload` 之后、`module.exports` 之前追加：

```js
// DRONE_DEFAULTS - this module's own defaults for one drone.  Task 6's
// upload_config resolves the persisted settings into exactly these keys.
const DRONE_DEFAULTS = {
    depth: 1,               // the primitive stays serial; the channel sets 4
    tries: 3,
    ackTimeoutMs: 1500,
    backoffMs: 0,
    backoffMaxMs: 5000,
    attempts: 3,            // whole-attempt retries, each resuming
    restartDelayMs: 500,
    verifyCrc: true,
    skipUnchanged: true,
    repair: true,
    ensureDir: true,        // provision /show/ on a bare SD card (stage 3)
    progressStepPct: 1,
};

// dirOfPath - the parent directory of an upload path.
function dirOfPath(path) {
    const clean = path.endsWith('\0') ? path.slice(0, -1) : path;
    const i = clean.lastIndexOf('/');
    return i <= 0 ? '' : clean.slice(0, i);
}

// listDir - ask the aircraft whether `dir` exists (opcode 3,
// GCS_FTP.cpp:222-286).  The firmware opendir()s the path, so a MISSING
// directory is NAK FileNotFound, an EXISTING but empty one is NAK EndOfFile
// (still "it exists"), and a populated one is an entry blob.
function listDir(handler, sysid, dir, opts = {}) {
    const ackTimeoutMs = opts.ackTimeoutMs || 1500;
    const tries = Math.max(1, opts.tries || 3);
    const dirBuf = nulPath(dir);
    return new Promise((resolve) => {
        let settled = false;
        let timer = null;
        let asked = 0;
        const finish = (v) => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            resolve(v);
        };
        handler.onFtpAck((srcSysid, fab) => {
            const f = fab ? decodeFab(fab) : null;
            if (!f || f.reqOpcode !== FTP_OP.LIST_DIRECTORY) return;
            if (f.opcode === FTP_OP.NAK) {
                const err = f.data && f.data.length ? f.data[0] : FTP_ERR.FAIL;
                if (err === FTP_ERR.FILE_NOT_FOUND) {
                    return finish({ ok: false, missing: true, code: err });
                }
                if (err === FTP_ERR.EOF) return finish({ ok: true, empty: true });
                return finish({ ok: false, code: err });
            }
            if (f.opcode === FTP_OP.ACK) return finish({ ok: true });
        });
        const ask = () => {
            asked++;
            handler.sendFileTransfer(sysid, encodeFab(nextSeq(handler), 0,
                FTP_OP.LIST_DIRECTORY, dirBuf.length, 0, 0, 0, dirBuf));
        };
        const retry = () => {
            if (settled) return;
            if (asked >= tries) return finish({ ok: false, reason: 'timeout' });
            ask();
            timer = setTimeout(retry, ackTimeoutMs);
        };
        timer = setTimeout(retry, ackTimeoutMs);
        ask();
    });
}

// createDir - mkdir on the aircraft (opcode 9, GCS_FTP.cpp:507-522).  An
// existing directory answers NAK FileExists (FAT's FR_EXIST -> EEXIST,
// AP_Filesystem_FATFS.cpp:146), which is success for us: we only need it to
// exist.
function createDir(handler, sysid, dir, opts = {}) {
    const ackTimeoutMs = opts.ackTimeoutMs || 1500;
    const tries = Math.max(1, opts.tries || 3);
    const dirBuf = nulPath(dir);
    return new Promise((resolve) => {
        let settled = false;
        let timer = null;
        let asked = 0;
        const finish = (v) => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            resolve(v);
        };
        handler.onFtpAck((srcSysid, fab) => {
            const f = fab ? decodeFab(fab) : null;
            if (!f || f.reqOpcode !== FTP_OP.CREATE_DIRECTORY) return;
            if (f.opcode === FTP_OP.NAK) {
                const err = f.data && f.data.length ? f.data[0] : FTP_ERR.FAIL;
                if (err === FTP_ERR.FILE_EXISTS) {
                    return finish({ ok: true, exists: true });
                }
                return finish({ ok: false, code: err });
            }
            if (f.opcode === FTP_OP.ACK) return finish({ ok: true });
        });
        const ask = () => {
            asked++;
            handler.sendFileTransfer(sysid, encodeFab(nextSeq(handler), 0,
                FTP_OP.CREATE_DIRECTORY, dirBuf.length, 0, 0, 0, dirBuf));
        };
        const retry = () => {
            if (settled) return;
            if (asked >= tries) return finish({ ok: false, reason: 'timeout' });
            ask();
            timer = setTimeout(retry, ackTimeoutMs);
        };
        timer = setTimeout(retry, ackTimeoutMs);
        ask();
    });
}

// ensureDir - idempotently make `dir` exist before an upload talks to the
// vehicle.  Stage 0 fixed this for SITL only (sitl_fleet_up.sh:49 creates each
// instance's show/ and :55 clears a stale show.bin, and its comment hands the
// GCS side to stage 3); on a real aircraft with no /show/ on the SD card every
// OPEN would be NAKed FileNotFound and the whole channel would be dead.  One
// ListDirectory decides whether a mkdir is needed at all, so the common case
// (directory already there) writes nothing new.
async function ensureDir(handler, sysid, dir, opts = {}) {
    if (!dir || dir === '/' || dir === '.') return { ok: true, created: false };
    const probe = await listDir(handler, sysid, dir, opts);
    if (probe.ok) return { ok: true, created: false };
    if (!probe.missing) {
        const why = probe.code === undefined ? probe.reason : probe.code;
        return { ok: false, created: false, reason: `ls:${why}` };
    }
    const mk = await createDir(handler, sysid, dir, opts);
    if (mk.ok || mk.exists) return { ok: true, created: true };
    const why = mk.code === undefined ? mk.reason : mk.code;
    return { ok: false, created: false, reason: `mkdir:${why}` };
}

// probeFileCrc - ask the aircraft for the CRC32 of `path` (opcode 14,
// GCS_FTP.cpp:546-570).  A missing file is not an error: it is the first
// upload, and the caller must not confuse it with a dead link.
function probeFileCrc(handler, sysid, path, opts = {}) {
    const ackTimeoutMs = opts.ackTimeoutMs || 1500;
    const tries = Math.max(1, opts.tries || 3);
    const pathBuf = nulPath(path);
    return new Promise((resolve) => {
        let settled = false;
        let timer = null;
        let asked = 0;
        const finish = (v) => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            resolve(v);
        };
        handler.onFtpAck((srcSysid, fab) => {
            const f = fab ? decodeFab(fab) : null;
            if (!f) return;
            if (f.opcode === FTP_OP.NAK) {
                const err = f.data && f.data.length ? f.data[0]
                    : FTP_ERR.FAIL;
                return finish(err === FTP_ERR.FILE_NOT_FOUND
                    ? { ok: false, reason: 'missing' }
                    : { ok: false, reason: `nak:${err}` });
            }
            if (f.opcode !== FTP_OP.ACK
                || f.reqOpcode !== FTP_OP.CALC_FILE_CRC32) return;
            if (f.size !== 4) return finish({ ok: false, reason: 'bad-crc-reply' });
            return finish({ ok: true, crc: f.data.readUInt32LE(0) >>> 0 });
        });
        const ask = () => {
            asked++;
            // the seq comes from the shared per-link allocator (stage 0's
            // nextSeq), not from this function's retry counter: a repeated
            // seq would be answered from the firmware's reply cache as a
            // re-request (GCS_FTP.cpp:840-845)
            handler.sendFileTransfer(sysid, encodeFab(nextSeq(handler), 0,
                FTP_OP.CALC_FILE_CRC32, pathBuf.length, 0, 0, 0, pathBuf));
        };
        const retry = () => {
            if (settled) return;
            if (asked >= tries) return finish({ ok: false, reason: 'timeout' });
            ask();
            timer = setTimeout(retry, ackTimeoutMs);
        };
        timer = setTimeout(retry, ackTimeoutMs);
        ask();
    });
}

// terminateSession - release the session before starting (or resuming) an
// attempt.  The firmware's OpenFileWO NAKs Fail when the session still has a
// file open (GCS_FTP.cpp:447-451, "only allow one file to be open per
// session"), and an attempt that timed out never sent TERMINATE itself, so
// without this the resume's OPEN would be rejected.  TERMINATE on a session
// that holds nothing is ACKed too (:342-351), so this is safe unconditionally
// and costs one round trip per attempt.
function terminateSession(handler, sysid, opts = {}) {
    const ackTimeoutMs = opts.ackTimeoutMs || 1500;
    const tries = Math.max(1, opts.tries || 3);
    return new Promise((resolve) => {
        let settled = false;
        let timer = null;
        let asked = 0;
        const finish = (v) => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            resolve(v);
        };
        handler.onFtpAck((srcSysid, fab) => {
            const f = fab ? decodeFab(fab) : null;
            if (!f) return;
            if (f.opcode === FTP_OP.NAK
                && f.reqOpcode === FTP_OP.TERMINATE) {
                const err = f.data && f.data.length ? f.data[0] : FTP_ERR.FAIL;
                return finish({ ok: false, reason: `nak:${err}` });
            }
            if (f.opcode === FTP_OP.ACK && f.reqOpcode === FTP_OP.TERMINATE) {
                return finish({ ok: true });
            }
        });
        const ask = () => {
            asked++;
            // the seq comes from the shared per-link allocator (stage 0's
            // nextSeq), not from this function's retry counter: a repeated
            // seq would be answered from the firmware's reply cache as a
            // re-request (GCS_FTP.cpp:840-845)
            handler.sendFileTransfer(sysid, encodeFab(nextSeq(handler), 0,
                FTP_OP.TERMINATE, 0, 0, 0, 0, null));
        };
        const retry = () => {
            if (settled) return;
            // A lost TERMINATE is not fatal: the OPEN that follows would be
            // NAKed Fail with a readable reason, which is the real problem
            // to report, so give up on the handshake and let the attempt
            // proceed.
            if (asked >= tries) return finish({ ok: true, unacked: true });
            ask();
            timer = setTimeout(retry, ackTimeoutMs);
        };
        timer = setTimeout(retry, ackTimeoutMs);
        ask();
    });
}

// removeFile - delete `path` on the aircraft (opcode 8, GCS_FTP.cpp:531-545).
// Only used to repair a target whose stored bytes are longer than the
// source, because OpenFileWO does not truncate (:465-467).
function removeFile(handler, sysid, path, opts = {}) {
    const ackTimeoutMs = opts.ackTimeoutMs || 1500;
    const tries = Math.max(1, opts.tries || 3);
    const pathBuf = nulPath(path);
    return new Promise((resolve) => {
        let settled = false;
        let timer = null;
        let asked = 0;
        const finish = (v) => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            resolve(v);
        };
        handler.onFtpAck((srcSysid, fab) => {
            const f = fab ? decodeFab(fab) : null;
            if (!f) return;
            if (f.opcode === FTP_OP.NAK) {
                const err = f.data && f.data.length ? f.data[0]
                    : FTP_ERR.FAIL;
                return finish(err === FTP_ERR.FILE_NOT_FOUND
                    ? { ok: true, missing: true }
                    : { ok: false, reason: `nak:${err}` });
            }
            if (f.opcode === FTP_OP.ACK
                && f.reqOpcode === FTP_OP.REMOVE_FILE) {
                return finish({ ok: true });
            }
        });
        const ask = () => {
            asked++;
            // the seq comes from the shared per-link allocator (stage 0's
            // nextSeq), not from this function's retry counter: a repeated
            // seq would be answered from the firmware's reply cache as a
            // re-request (GCS_FTP.cpp:840-845)
            handler.sendFileTransfer(sysid, encodeFab(nextSeq(handler), 0,
                FTP_OP.REMOVE_FILE, pathBuf.length, 0, 0, 0, pathBuf));
        };
        const retry = () => {
            if (settled) return;
            if (asked >= tries) return finish({ ok: false, reason: 'timeout' });
            ask();
            timer = setTimeout(retry, ackTimeoutMs);
        };
        timer = setTimeout(retry, ackTimeoutMs);
        ask();
    });
}

// progressReporter - throttle per-chunk callbacks to one per stepPct
// (default 1%), plus a terminal call.  A 439 KB file is 1881 chunks; the
// operator needs a percentage per drone, not 1881 pushes.
function progressReporter(total, stepPct, cb) {
    if (typeof cb !== 'function') return null;
    const step = Math.max(1, Math.round(total * ((stepPct || 1) / 100)));
    let next = step;
    return ({ confirmedBytes }) => {
        if (confirmedBytes >= total || confirmedBytes >= next) {
            next = confirmedBytes + step;
            cb({ confirmedBytes, totalBytes: total });
        }
    };
}

// uploadToDrone - one drone, from "is it already there?" to "verified".
//   1. CRC handshake: an identical file is skipped entirely (spec 7.4);
//   2. pipelined transfer, resuming from the last confirmed offset on each
//      retry (spec 7.3);
//   3. after the last byte, the aircraft must report the CRC of what we
//      sent - an ACK is not evidence that the bytes are right;
//   4. a mismatch is repaired once by deleting the file and re-sending from
//      zero, because OpenFileWO does not truncate a longer stale file.
async function uploadToDrone(handler, sysid, path, bytes, opts = {}) {
    const o = { ...DRONE_DEFAULTS, ...opts };
    const localCrc = crc32(bytes);
    const result = {
        sysid, ok: false, reason: undefined, skipped: false, verified: false,
        confirmedBytes: 0, chunks: Math.ceil(bytes.length / CHUNK),
        writeFrames: 0, retries: 0, attempts: 0, localCrc, remoteCrc: null,
        dirCreated: false,
    };
    const onProgress = progressReporter(bytes.length, o.progressStepPct,
        opts.onProgress);

    // The target directory comes FIRST: on a card without it every op below
    // (including the CRC probe) would be NAKed FileNotFound, and the probe's
    // "missing file" answer would be indistinguishable from "missing folder".
    if (o.ensureDir) {
        const d = await ensureDir(handler, sysid, dirOfPath(path), o);
        if (!d.ok) return { ...result, reason: `dir:${d.reason}` };
        result.dirCreated = d.created;
    }

    if (o.skipUnchanged) {
        const before = await probeFileCrc(handler, sysid, path, o);
        if (before.ok && before.crc === localCrc) {
            return { ...result, ok: true, skipped: true, verified: true,
                     confirmedBytes: bytes.length, remoteCrc: before.crc };
        }
        if (!before.ok && before.reason !== 'missing') {
            return { ...result, reason: 'probe:' + before.reason };
        }
    }

    let confirmed = 0;
    let lastReason = null;
    for (let n = 1; n <= o.attempts; n++) {
        result.attempts = n;
        // start every attempt from a released session: an abandoned attempt
        // leaves the file open and OpenFileWO would be NAKed Fail
        // (GCS_FTP.cpp:447-451)
        await terminateSession(handler, sysid, o);
        const a = await runUpload(handler, sysid, path, bytes, {
            depth: o.depth, tries: o.tries, ackTimeoutMs: o.ackTimeoutMs,
            backoffMs: o.backoffMs, backoffMaxMs: o.backoffMaxMs,
            resumeFrom: confirmed, onProgress,
        });
        result.retries += a.retries;
        result.writeFrames += a.writeFrames;
        confirmed = Math.max(confirmed, a.confirmedBytes);
        result.confirmedBytes = confirmed;
        if (a.ok) { lastReason = null; break; }
        lastReason = a.reason;
        if (n < o.attempts) await delay(o.restartDelayMs);
    }
    if (lastReason) return { ...result, reason: lastReason };

    result.confirmedBytes = bytes.length;
    if (!o.verifyCrc) return { ...result, ok: true };

    const after = await probeFileCrc(handler, sysid, path, o);
    if (after.ok && after.crc === localCrc) {
        return { ...result, ok: true, verified: true, remoteCrc: after.crc };
    }
    if (!after.ok && after.reason === 'missing') {
        return { ...result, reason: 'verify:missing' };
    }
    if (o.repair) {
        const del = await removeFile(handler, sysid, path, o);
        if (!del.ok) return { ...result, reason: 'remove:' + del.reason };
        result.attempts++;
        await terminateSession(handler, sysid, o);
        const a2 = await runUpload(handler, sysid, path, bytes, {
            depth: o.depth, tries: o.tries, ackTimeoutMs: o.ackTimeoutMs,
            backoffMs: o.backoffMs, backoffMaxMs: o.backoffMaxMs,
            resumeFrom: 0, onProgress,
        });
        result.retries += a2.retries;
        result.writeFrames += a2.writeFrames;
        if (!a2.ok) return { ...result, reason: a2.reason };
        const v2 = await probeFileCrc(handler, sysid, path, o);
        if (v2.ok && v2.crc === localCrc) {
            return { ...result, ok: true, verified: true, remoteCrc: v2.crc };
        }
        return { ...result, reason: 'crc-mismatch',
                 remoteCrc: v2.ok ? v2.crc : null };
    }
    return { ...result, reason: 'crc-mismatch',
             remoteCrc: after.ok ? after.crc : null };
}
```

把文件末尾的导出补齐为：

```js
module.exports = { runUpload, uploadToDrone, probeFileCrc, removeFile,
    terminateSession, listDir, createDir, ensureDir, dirOfPath,
    progressReporter, CHUNK, TARGET_PATH, DRONE_DEFAULTS, nulPath, delay,
    backoffFor, nextSeq };
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/uploader.test.js`
Expected: PASS 22/22。

- [ ] **Step 5: 跑全量单测**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/ 2>&1 | tail -4`
Expected: `pass 276`（268 + 8：5 条 CRC/续传 + 3 条目录就绪）、`fail 0`。

- [ ] **Step 6: 提交**

```bash
git add Tools/show_gcs/fleet/uploader.js Tools/show_gcs/test/uploader.test.js
git commit -m "Tools: show_gcs skip unchanged files by CRC and verify the result"
```

---

### Task 6: 通道参数可配（窗口是量，不是目标）

**Files:**
- Create: `Tools/show_gcs/fleet/upload_config.js`
- Modify: `Tools/show_gcs/settings.js:24-32`（`defaults()` 增加 `upload` 段）
- Test: `Tools/show_gcs/test/upload_config.test.js`

**Interfaces:**
- Consumes: `fleet/uploader.js` 的 `CHUNK`（往返数换算）。
- Produces:
  - `UPLOAD_DEFAULTS = { depth: 4, concurrency: 4, tries: 3, attempts: 3, ack_timeout_ms: 1500, backoff_ms: 200, backoff_max_ms: 5000, restart_delay_ms: 500, verify_crc: true, skip_unchanged: true, repair: true, progress_ms: 250, progress_step_pct: 1, target_window_min: null }`；
  - `resolveUploadConfig(raw) -> 同键的对象`（缺键取默认、数值越界钳制、`target_window_min` 缺省为 `null`）；
  - `channelOptions(cfg) -> uploader 的 camelCase 选项`（把配置词汇表翻译成 `uploader.js`/`upload_fleet.js` 接受的选项名：`ack_timeout_ms → ackTimeoutMs` 等）；
  - `checkWindow({ perDroneMs, drones, concurrency, targetWindowMin, roundTripsPerDrone, depth }) -> { projectedMs, projectedMin, perRoundMs, targetWindowMin, ok, warn, roundTrips, roundTripsPerSec, roundTripsPerSecAtDepth }`。

**命名说明（不是笔误）**：本段的键名用 snake_case，因为 spec §7.5 把配置项命名为 `upload.target_window_min`；整个 `upload` 段统一这一种写法，避免同一个概念出现两个名字。

- [ ] **Step 1: 写失败单测**

创建 `Tools/show_gcs/test/upload_config.test.js`：

```js
// upload_config - the channel's knobs.  The window is a *measurement*
// (spec 7.5): no target is asserted here, a null target means "off /
// warn only", and checkWindow is the conversion the spec asks for.
const test = require('node:test');
const assert = require('node:assert');
const { UPLOAD_DEFAULTS, resolveUploadConfig, channelOptions,
        checkWindow } = require('../fleet/upload_config.js');

test('resolveUploadConfig returns the defaults when nothing is configured',
    () => {
        const c = resolveUploadConfig(undefined);
        assert.strictEqual(c.depth, 4);            // spec 7.3: default 4
        assert.strictEqual(c.concurrency, 4);
        assert.strictEqual(c.tries, 3);
        assert.strictEqual(c.attempts, 3);
        assert.strictEqual(c.verify_crc, true);
        assert.strictEqual(c.skip_unchanged, true);
        assert.deepStrictEqual(Object.keys(c).sort(),
            Object.keys(UPLOAD_DEFAULTS).sort());
        // the settings vocabulary is not the option vocabulary: the mapping
        // lives in one place so the two cannot drift apart
        const o = channelOptions(c);
        assert.strictEqual(o.ackTimeoutMs, 1500);
        assert.strictEqual(o.backoffMaxMs, 5000);
        assert.strictEqual(o.restartDelayMs, 500);
        assert.strictEqual(o.skipUnchanged, true);
        assert.strictEqual(o.ensureDir, true);
        assert.strictEqual(o.progressStepPct, 1);
        assert.strictEqual(o.targetWindowMin, null);
    });

test('target_window_min stays null by default: this stage asserts no window',
    () => {
        assert.strictEqual(UPLOAD_DEFAULTS.target_window_min, null);
        assert.strictEqual(resolveUploadConfig({}).target_window_min, null);
        assert.strictEqual(
            resolveUploadConfig({ target_window_min: 30 }).target_window_min,
            30);
    });

test('resolveUploadConfig clamps out-of-range and non-numeric values', () => {
    const c = resolveUploadConfig({
        depth: 0, concurrency: 100000, tries: -3, ack_timeout_ms: 'abc',
        progress_step_pct: 0, verify_crc: false,
    });
    assert.strictEqual(c.depth, 1);              // 0 is meaningless as a window
    assert.strictEqual(c.concurrency, 256);
    assert.strictEqual(c.tries, 1);
    assert.strictEqual(c.ack_timeout_ms, 1500);  // non-numeric -> default
    assert.strictEqual(c.progress_step_pct, 1);
    assert.strictEqual(c.verify_crc, false);
});

test('checkWindow projects the window and is silent without a target', () => {
    // 1000 drones, 4 at a time, 6 s per drone -> 250 * 6 s = 1500 s = 25 min
    const noTarget = checkWindow({ perDroneMs: 6000, drones: 1000,
        concurrency: 4, targetWindowMin: null, roundTripsPerDrone: 127,
        depth: 4 });
    assert.strictEqual(noTarget.projectedMin, 25);
    assert.strictEqual(noTarget.targetWindowMin, null);
    assert.strictEqual(noTarget.ok, true);      // off / warn only
    assert.strictEqual(noTarget.warn, null);
    // 1000 * 127 = 127000 round trips in 1500 s = 84.7/s, /4 with depth 4
    assert.strictEqual(Math.round(noTarget.roundTripsPerSec * 10) / 10, 84.7);
    assert.strictEqual(
        Math.round(noTarget.roundTripsPerSecAtDepth * 10) / 10, 21.2);
    // a target turns the same number into a warning, not into a hard gate
    const withTarget = checkWindow({ perDroneMs: 6000, drones: 1000,
        concurrency: 4, targetWindowMin: 10 });
    assert.strictEqual(withTarget.ok, false);
    assert.strictEqual(withTarget.warn, '预计 25.0 分钟 > 目标 10 分钟');
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/upload_config.test.js`
Expected: FAIL —— `Cannot find module '../fleet/upload_config.js'`。

- [ ] **Step 3: 实现 upload_config.js 并在 settings.js 里加默认段**

创建 `Tools/show_gcs/fleet/upload_config.js`：

```js
// fleet/upload_config - the upload channel's knobs, and the conversion that
// turns a measured per-drone transfer time into a fleet-wide window.
//
// The keys are snake_case because spec 7.5 names the one binding knob
// `upload.target_window_min`; keeping the whole section in that vocabulary
// avoids two names for one concept.
//
// The window is a MEASUREMENT, not a target (spec 7.5): the default is null
// ("off / warn only"), checkWindow only converts and warns, and nothing in
// this stage asserts that a window must be met.
const UPLOAD_DEFAULTS = {
    depth: 4,               // in-flight WRITEs per drone (spec 7.3: default 4)
    concurrency: 4,         // drones uploading at once
    tries: 3,               // per-chunk retransmits before an attempt fails
    attempts: 3,            // whole-attempt retries, each resuming
    ack_timeout_ms: 1500,
    backoff_ms: 200,
    backoff_max_ms: 5000,
    restart_delay_ms: 500,
    verify_crc: true,
    skip_unchanged: true,
    repair: true,
    ensure_dir: true,       // create /show/ on a card that lacks it (Task 5)
    progress_ms: 250,       // scheduler progress pushes are throttled to this
    progress_step_pct: 1,   // per-drone progress callbacks: one per 1%
    target_window_min: null,   // spec 7.5: no target, warn only when set
};

// resolveUploadConfig(raw) - fill in missing keys and clamp the numeric ones
// so a hand-edited settings file cannot produce a 0-deep window or a
// 100000-droan pool.
function resolveUploadConfig(raw) {
    const r = (raw && typeof raw === 'object') ? raw : {};
    const pick = (k) => (r[k] === undefined || r[k] === null
        ? UPLOAD_DEFAULTS[k] : r[k]);
    const num = (k, lo, hi) => {
        const v = Number(pick(k));
        if (!Number.isFinite(v)) return UPLOAD_DEFAULTS[k];
        return Math.min(hi, Math.max(lo, v));
    };
    const bool = (k) => !!pick(k);
    const win = pick('target_window_min');
    return {
        depth: Math.round(num('depth', 1, 64)),
        concurrency: Math.round(num('concurrency', 1, 256)),
        tries: Math.round(num('tries', 1, 20)),
        attempts: Math.round(num('attempts', 1, 20)),
        ack_timeout_ms: Math.round(num('ack_timeout_ms', 50, 60000)),
        backoff_ms: Math.round(num('backoff_ms', 0, 60000)),
        backoff_max_ms: Math.round(num('backoff_max_ms', 0, 600000)),
        restart_delay_ms: Math.round(num('restart_delay_ms', 0, 60000)),
        verify_crc: bool('verify_crc'),
        skip_unchanged: bool('skip_unchanged'),
        repair: bool('repair'),
        progress_ms: Math.round(num('progress_ms', 0, 60000)),
        progress_step_pct: num('progress_step_pct', 1, 100),
        target_window_min: win === null ? null : Number(win),
    };
}

// channelOptions - translate the settings vocabulary to the option names
// uploader.js and upload_fleet.js take.  One place, so the persisted keys and
// the code cannot drift apart.
function channelOptions(cfg) {
    return {
        depth: cfg.depth,
        concurrency: cfg.concurrency,
        tries: cfg.tries,
        attempts: cfg.attempts,
        ackTimeoutMs: cfg.ack_timeout_ms,
        backoffMs: cfg.backoff_ms,
        backoffMaxMs: cfg.backoff_max_ms,
        restartDelayMs: cfg.restart_delay_ms,
        verifyCrc: cfg.verify_crc,
        skipUnchanged: cfg.skip_unchanged,
        repair: cfg.repair,
        ensureDir: cfg.ensure_dir,
        progressMs: cfg.progress_ms,
        progressStepPct: cfg.progress_step_pct,
        targetWindowMin: cfg.target_window_min,
    };
}

// checkWindow - spec 7.5's conversion, kept as arithmetic: with `drones`
// vehicles, `concurrency` transferring at once and a measured per-drone
// time, how long is the push, and what round-trip rate does that imply?
// Pipelining does not reduce the round-trip count; it raises the rate the
// channel sustains (roundTripsPerSecAtDepth divides by `depth`).
function checkWindow({ perDroneMs, drones, concurrency, targetWindowMin,
                       roundTripsPerDrone = 0, depth = 1 }) {
    const n = Math.max(0, Math.round(Number(drones) || 0));
    const c = Math.max(1, Math.round(Number(concurrency) || 1));
    const per = Math.max(0, Number(perDroneMs) || 0);
    const d = Math.max(1, Math.round(Number(depth) || 1));
    const projectedMs = n === 0 ? 0 : Math.ceil(n / c) * per;
    const projectedMin = projectedMs / 60000;
    const target = (targetWindowMin === null || targetWindowMin === undefined)
        ? null : Math.max(0, Number(targetWindowMin));
    const roundTrips = n * Math.max(0, Number(roundTripsPerDrone) || 0);
    const roundTripsPerSec = projectedMs > 0
        ? roundTrips / (projectedMs / 1000) : 0;
    return {
        projectedMs,
        projectedMin,
        perRoundMs: per,
        targetWindowMin: target,
        ok: target === null ? true : projectedMin <= target,
        warn: (target !== null && projectedMin > target)
            ? `预计 ${projectedMin.toFixed(1)} 分钟 > 目标 ${target} 分钟`
            : null,
        roundTrips,
        roundTripsPerSec,
        roundTripsPerSecAtDepth: roundTripsPerSec / d,
    };
}

module.exports = { UPLOAD_DEFAULTS, resolveUploadConfig, channelOptions,
    checkWindow };
```

把 `Tools/show_gcs/settings.js` 的 `defaults()` 改为（只加 `upload` 一行，其余不变）：

```js
function defaults() {
    const groups = {};
    for (let i = 1; i <= 9; i++) {
        groups[String(i)] = { name: `组 ${i}`, sysids: [] };
    }
    return { groups, display: {}, upload: {} };
}
```

（`load()` 用 `Object.assign(d, raw)`（`settings.js:61`）：配置文件里没有 `upload` 段时拿到 `{}`，段内缺键由 `resolveUploadConfig` 逐键补默认，所以老配置文件不需要迁移。）

- [ ] **Step 4: 跑测试确认通过**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/upload_config.test.js test/settings.test.js`
Expected: 两个文件都 PASS（`upload_config` 4/4；`settings` 既有条数全绿）。

- [ ] **Step 5: 跑全量单测**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/ 2>&1 | tail -4`
Expected: `pass 280`（276 + 4）、`fail 0`。

- [ ] **Step 6: 提交**

```bash
git add Tools/show_gcs/fleet/upload_config.js Tools/show_gcs/settings.js Tools/show_gcs/test/upload_config.test.js
git commit -m "Tools: show_gcs make the upload channel parameters configurable"
```

---

### Task 7: 机队并发调度器（替换串行 for 循环的引擎）

**Files:**
- Create: `Tools/show_gcs/fleet/upload_fleet.js`
- Test: `Tools/show_gcs/test/upload_fleet.test.js`

**Interfaces:**
- Consumes: Task 5 的 `uploadToDrone`；Task 2 的 `makeFakeFirmware`（测试）。
- Produces:
  - `dedupeTargets(targets) -> { kept, refused }`（`refused` 项形如 `{sysid, file, ok:false, reason:'duplicate-sysid'}`）；
  - `uploadStateOf(result) -> {state, confirmedBytes, totalBytes, reason, file}`，`state ∈ {'uploading','synced','failed'}`；
  - `fleetProgress(state, total) -> {total, done, failed, uploading, bytesSent, bytesTotal, drones}`（`drones` 是 `{sysid: state}` 普通对象，便于过 IPC）；
  - `summariseUpload(results, poolWallMs) -> {total, inSync, skipped, outOfSync, attemptedBytes, confirmedBytes, poolWallMs, poolWallMsMeaning, retries, writeFrames, failures}`；参数与键都叫 `poolWallMs`，含义字符串用 `POOL_WALL_MS_MEANING`（与 `upload_bench.js` 逐字一致）——机队侧没有单机/单次时间量，需要时用 `perDroneMs`/`slowestAttemptMs` 的明确名字，**不引入 `wallMs`**；字节数按口径分成 **`attemptedBytes`**（尝试发送，跳过的机算 0、失败的机算整份载荷）与 **`confirmedBytes`**（已确认在机上，跳过的机算整份），**不出现裸 `bytes`**（stage 0 的 `summarise().bytes` 是 `attempted` 口径，两个模块不能再共用一个名字指两件事）；
  - `uploadFleet(targets, opts) -> Promise<{ok, results, summary, state}>`，
    `targets = [{sysid, file, handler, bytes, path?}]`，
    `opts = { concurrency, progressMs, onProgress(snapshot), onResult(result), ...uploadToDrone 的选项 }`。

- [ ] **Step 1: 写失败单测**

创建 `Tools/show_gcs/test/upload_fleet.test.js`：

```js
// upload_fleet - the cross-drone scheduler.  A failed drone must never hold
// up the rest, and two files matched to one vehicle must be refused rather
// than raced (spec 7.1: the drone would fly someone else's choreography).
const test = require('node:test');
const assert = require('node:assert');
const { uploadFleet, summariseUpload, dedupeTargets,
        POOL_WALL_MS_MEANING } = require('../fleet/upload_fleet.js');
const { makeFakeFirmware } = require('./fake_firmware.js');
const { crc32 } = require('../fleet/crc32.js');

const PATH = '/show/show.bin';
function payload(n, seed = 0) {
    const b = Buffer.alloc(n);
    for (let i = 0; i < n; i++) b[i] = (i + seed) & 0xff;
    return b;
}
function target(sysid, bytes, fake, file = 'a.show') {
    return { sysid, file, handler: fake.handler, bytes, path: PATH };
}

test('uploadFleet runs at most `concurrency` drones at once', async () => {
    const bytes = payload(239 * 4);
    const fakes = [];
    const targets = [];
    for (let i = 0; i < 5; i++) {
        const f = makeFakeFirmware({ latencyMs: 5 });
        fakes.push(f);
        targets.push(target(i + 1, bytes, f));
    }
    let peak = 0;
    await uploadFleet(targets, {
        concurrency: 2,
        skipUnchanged: false,
        onProgress: (p) => { peak = Math.max(peak, p.uploading); },
    });
    assert.strictEqual(peak, 2);
    // every drone got exactly the right bytes, concurrently
    for (const f of fakes) {
        assert.strictEqual(crc32(f.fileOf(PATH)), crc32(bytes));
    }
});

test('a failed drone does not stop the others and lands in the failure list',
    async () => {
        const good = payload(239 * 2);
        const dead = makeFakeFirmware({ dropAck: () => true });
        const ok1 = makeFakeFirmware();
        const ok2 = makeFakeFirmware();
        const res = await uploadFleet([
            target(1, good, ok1), target(2, good, dead), target(3, good, ok2),
        ], { concurrency: 2, ackTimeoutMs: 10, tries: 1, attempts: 1,
             restartDelayMs: 1, skipUnchanged: false });
        assert.strictEqual(res.ok, false);
        assert.strictEqual(res.summary.total, 3);
        assert.strictEqual(res.summary.inSync, 2);
        assert.strictEqual(res.summary.outOfSync, 1);
        assert.deepStrictEqual(res.summary.failures,
            [{ sysid: 2, reason: 'open-timeout@0' }]);
        assert.strictEqual(crc32(ok1.fileOf(PATH)), crc32(good));
        assert.strictEqual(crc32(ok2.fileOf(PATH)), crc32(good));
    });

test('two files matched to one sysid are refused, not raced', () => {
    const f = makeFakeFirmware();
    const { kept, refused } = dedupeTargets([
        target(3, payload(10), f, 'a.show'),
        target(3, payload(20), f, 'b.show'),
        target(4, payload(30), f, 'c.show'),
    ]);
    assert.strictEqual(kept.length, 2);
    assert.deepStrictEqual(kept.map((t) => t.sysid), [3, 4]);
    assert.deepStrictEqual(refused, [{ sysid: 3, file: 'b.show', ok: false,
        reason: 'duplicate-sysid' }]);
});

test('summariseUpload reports inSync/outOfSync and the failure list', () => {
    const s = summariseUpload([
        { sysid: 1, ok: true, skipped: true, bytes: 239,
          confirmedBytes: 239, retries: 0 },
        { sysid: 2, ok: true, skipped: false, bytes: 29696,
          confirmedBytes: 29696, retries: 2, writeFrames: 127 },
        { sysid: 3, ok: false, reason: 'crc-mismatch', bytes: 29696,
          confirmedBytes: 478 },
    ], 1234);
    assert.strictEqual(s.total, 3);
    assert.strictEqual(s.inSync, 2);
    assert.strictEqual(s.skipped, 1);
    assert.strictEqual(s.outOfSync, 1);
    // payload bytes ATTEMPTED: sys1 skipped (0), sys2 and sys3 each attempted
    // their 29696 B payload - a failed attempt still counts as attempted
    assert.strictEqual(s.attemptedBytes, 59392);
    // what is known to be ON the aircraft: 239 + 29696 + the 478 the failed
    // drone had confirmed
    assert.strictEqual(s.confirmedBytes, 30413);
    assert.strictEqual('bytes' in s, false);   // the bench keeps that name
    assert.strictEqual(s.retries, 2);
    assert.strictEqual(s.writeFrames, 127);
    // the fleet-wide time is poolWallMs, and it says so in its own key
    assert.strictEqual(s.poolWallMs, 1234);
    assert.strictEqual(s.poolWallMsMeaning, POOL_WALL_MS_MEANING);
    assert.strictEqual('wallMs' in s, false);   // no generic second name
    assert.deepStrictEqual(s.failures,
        [{ sysid: 3, reason: 'crc-mismatch' }]);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/upload_fleet.test.js`
Expected: FAIL —— `Cannot find module '../fleet/upload_fleet.js'`。

- [ ] **Step 3: 实现 upload_fleet.js**

创建 `Tools/show_gcs/fleet/upload_fleet.js`：

```js
// fleet/upload_fleet - push one file per vehicle across the whole fleet.
//
// Each drone's upload is its own FTP conversation on its own link handler,
// so the drones do not interact; `concurrency` only bounds how many run at
// once so the GCS process and the shared link are not overrun.  A drone
// that fails is recorded and the fleet keeps going: one bad link must never
// block the other 999 (spec 7.3).
const { uploadToDrone, TARGET_PATH } = require('./uploader.js');

// uploadStateOf - the shape readiness.js consumes.
function uploadStateOf(r) {
    return {
        state: r.ok ? 'synced' : 'failed',
        confirmedBytes: r.confirmedBytes || 0,
        totalBytes: r.bytes || 0,
        reason: r.reason || null,
        file: r.file || null,
        skipped: !!r.skipped,
        verified: !!r.verified,
    };
}

// dedupeTargets - one upload per sysid.  Two files matched to the same
// vehicle is the failure mode spec 7.1 calls out: the aircraft would fly
// someone else's choreography, silently.  The extra entries are refused,
// never raced (racing them would also clobber the handler's single FTP
// callback, see link/fleet_link.js:40).
function dedupeTargets(targets) {
    const seen = new Set();
    const kept = [];
    const refused = [];
    for (const t of targets || []) {
        if (seen.has(t.sysid)) {
            refused.push({ sysid: t.sysid, file: t.file, ok: false,
                           reason: 'duplicate-sysid' });
            continue;
        }
        seen.add(t.sysid);
        kept.push(t);
    }
    return { kept, refused };
}

// fleetProgress - the aggregate the operator sees: how many are done, how
// many are still moving, and the per-drone detail for readiness.
function fleetProgress(state, total) {
    const drones = {};
    let done = 0;
    let failed = 0;
    let uploading = 0;
    let bytesSent = 0;
    let bytesTotal = 0;
    for (const [sysid, s] of state) {
        drones[sysid] = s;
        bytesSent += s.confirmedBytes || 0;
        bytesTotal += s.totalBytes || 0;
        if (s.state === 'uploading') uploading++;
        else {
            done++;
            if (s.state === 'failed') failed++;
        }
    }
    return { total, done, failed, uploading, bytesSent, bytesTotal, drones };
}

// POOL_WALL_MS_MEANING - the ONE description of the fleet-wide wall time.
// Byte-identical to the constant in tools/upload_bench.js, so the two
// summaries an operator/reader moves between carry the same sentence for the
// same quantity.  This is the project's recurring defect class (one name, two
// meanings) closed by naming: `poolWallMs` is the whole pass, and the bench's
// per-drone figures keep their own names (`perDroneMs`, `slowestAttemptMs`).
const POOL_WALL_MS_MEANING =
    'whole pool, first launch to last completion';

// summariseUpload - the readable conclusion ("still 12 out of sync"), plus
// the raw counters the evidence document quotes.  `poolWallMs` is the
// whole-fleet pass (the scheduler's own timer), never a per-drone figure.
// Two byte counts, two names - the same discipline as the wall times.
// `attemptedBytes` follows upload_bench.js's `summarise().bytes` definition
// (payload bytes ATTEMPTED: a skipped drone contributes 0, a failed drone
// still contributes its payload size because the attempt was made), so the
// bench keeps the name `bytes` and this summary does not reuse it.
// `confirmedBytes` sums the per-drone confirmed offsets: what is known to be
// on the aircraft (a skipped drone is fully confirmed).
function summariseUpload(results, poolWallMs) {
    const list = results || [];
    const inSync = list.filter((r) => r.ok);
    const failed = list.filter((r) => !r.ok);
    return {
        total: list.length,
        inSync: inSync.length,
        skipped: inSync.filter((r) => r.skipped).length,
        outOfSync: failed.length,
        attemptedBytes: list.reduce((a, r) =>
            a + (r.skipped ? 0 : (r.bytes || 0)), 0),
        confirmedBytes: list.reduce((a, r) => a + (r.confirmedBytes || 0), 0),
        poolWallMs,
        poolWallMsMeaning: POOL_WALL_MS_MEANING,
        retries: list.reduce((a, r) => a + (r.retries || 0), 0),
        writeFrames: list.reduce((a, r) => a + (r.writeFrames || 0), 0),
        failures: failed.map((r) => ({ sysid: r.sysid, reason: r.reason })),
    };
}

// uploadFleet(targets, opts) -> Promise<{ok, results, summary, state}>
//   opts.concurrency  drones uploading at once (default 1)
//   opts.progressMs   minimum gap between progress callbacks (0 = every one)
//   opts.onProgress   cb({total, done, failed, uploading, bytesSent,
//                         bytesTotal, drones})
//   opts.onResult     cb(result) for each finished drone
// Results are `refused` first, then the pool's results in input order.
async function uploadFleet(targets, opts = {}) {
    const concurrency = Math.max(1, Math.round(opts.concurrency || 1));
    const progressMs = Math.max(0, Math.round(opts.progressMs || 0));
    const { kept, refused } = dedupeTargets(targets);
    const state = new Map();
    let lastEmit = 0;
    const emit = (force) => {
        if (typeof opts.onProgress !== 'function') return;
        const now = Date.now();
        if (!force && progressMs > 0 && now - lastEmit < progressMs) return;
        lastEmit = now;
        opts.onProgress(fleetProgress(state, targets ? targets.length : 0));
    };
    const t0 = Date.now();
    const results = new Array(kept.length);
    let next = 0;
    const worker = async () => {
        for (;;) {
            const i = next++;
            if (i >= kept.length) return;
            const t = kept[i];
            const total = t.bytes ? t.bytes.length : 0;
            state.set(t.sysid, { state: 'uploading', confirmedBytes: 0,
                                 totalBytes: total, reason: null,
                                 file: t.file });
            emit(true);
            const r = await uploadToDrone(t.handler, t.sysid,
                t.path || TARGET_PATH, t.bytes, {
                    ...opts,
                    onProgress: (p) => {
                        state.set(t.sysid, {
                            state: 'uploading',
                            confirmedBytes: p.confirmedBytes,
                            totalBytes: p.totalBytes,
                            reason: null, file: t.file });
                        emit(false);
                    },
                });
            const full = { ...r, file: t.file, bytes: total };
            results[i] = full;
            state.set(t.sysid, uploadStateOf(full));
            if (typeof opts.onResult === 'function') opts.onResult(full);
            emit(true);
        }
    };
    await Promise.all(Array.from(
        { length: Math.min(concurrency, kept.length) }, worker));
    const all = refused.concat(results.filter(Boolean));
    // the scheduler's own timer IS the pool-wide wall time: it goes in as
    // poolWallMs, not as a generic wallMs
    const summary = summariseUpload(all, Date.now() - t0);
    return { ok: summary.outOfSync === 0, results: all, summary,
             state: fleetProgress(state, targets ? targets.length : 0) };
}

module.exports = { uploadFleet, summariseUpload, dedupeTargets,
    fleetProgress, uploadStateOf, POOL_WALL_MS_MEANING };
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/upload_fleet.test.js`
Expected: PASS 4/4。

- [ ] **Step 5: 跑全量单测**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/ 2>&1 | tail -4`
Expected: `pass 284`（280 + 4）、`fail 0`。

- [ ] **Step 6: 提交**

```bash
git add Tools/show_gcs/fleet/upload_fleet.js Tools/show_gcs/test/upload_fleet.test.js
git commit -m "Tools: show_gcs schedule the fleet upload with a concurrency limit"
```

---

### Task 8: 上传同步状态并入就绪报告

**Files:**
- Modify: `Tools/show_gcs/fleet/readiness.js:19-58`（`vehicleReady`）、`Tools/show_gcs/fleet/readiness.js:60-81`（`fleetReadiness`）、`Tools/show_gcs/fleet/readiness.js:83`（导出）
- Test: `Tools/show_gcs/test/readiness.test.js`（追加 3 条）

**Interfaces:**
- Consumes: Task 7 的 `uploadStateOf` 形状 `{state, confirmedBytes, totalBytes, reason}`。
- Produces:
  - `vehicleReady(v, upload)` —— 第二个参数可选。`upload` 为假值（本次会话没上传过）时**行为与今天完全一致**（SD 卡 provisioning 是合法路径，spec §7.1），`parts.uploadOk === null`；
  - `parts.uploadOk ∈ {true, false, null}`、`parts.upload = {state, confirmedBytes, totalBytes} | null`；
  - `uploadGate(upload) -> {ok, reason}`；
  - `fleetReadiness(vehicles, opts)`，`opts.upload` 可以是 `Map` 或普通对象；返回新增 `inSync` / `outOfSync` / `syncUnknown` 三个计数。

- [ ] **Step 1: 追加 3 条失败测试**

在 `Tools/show_gcs/test/readiness.test.js` 末尾追加（该文件顶部 import 需要补 `uploadGate`）：

```js
test('an upload that failed gates readiness with a readable reason', () => {
    const r = vehicleReady(state(1), {
        state: 'failed', confirmedBytes: 0, totalBytes: 29696,
        reason: 'nak:10@478',
    });
    assert.strictEqual(r.ready, false);
    assert.strictEqual(r.parts.uploadOk, false);
    assert.ok(r.reasons.some((x) => x.includes('舞步未同步')), r.reasons);
    assert.ok(r.reasons.some((x) => x.includes('nak:10@478')), r.reasons);
});

test('an upload in progress gates readiness with its percentage', () => {
    const r = vehicleReady(state(1), {
        state: 'uploading', confirmedBytes: 7424, totalBytes: 29696,
    });
    assert.strictEqual(r.parts.uploadOk, false);
    assert.ok(r.reasons.some((x) => x.includes('舞步上传中 25%')), r.reasons);
    // no upload attempted this session must not add a gate at all
    const untouched = vehicleReady(state(1));
    assert.strictEqual(untouched.parts.uploadOk, null);
    assert.deepStrictEqual(untouched.reasons, []);
});

test('fleetReadiness counts in-sync and out-of-sync drones', () => {
    const vehicles = new Map([[1, state(1)], [2, state(2)], [3, state(3)]]);
    const upload = new Map([
        [1, { state: 'synced', confirmedBytes: 29696, totalBytes: 29696 }],
        [2, { state: 'failed', confirmedBytes: 478, totalBytes: 29696,
              reason: 'timeout' }],
    ]);
    const r = fleetReadiness(vehicles, { upload });
    assert.strictEqual(r.total, 3);
    assert.strictEqual(r.inSync, 1);
    assert.strictEqual(r.outOfSync, 1);
    assert.strictEqual(r.syncUnknown, 1);
    assert.strictEqual(r.readyCount, 2);       // sys1 and sys3 are otherwise ready
    // the plain object form works too, and uploadGate is the single rule
    assert.deepStrictEqual(uploadGate(undefined), { ok: null, reason: null });
    assert.deepStrictEqual(uploadGate({ state: 'synced' }),
        { ok: true, reason: null });
    const byObject = fleetReadiness(vehicles, {
        upload: { 1: { state: 'synced' } } });
    assert.strictEqual(byObject.inSync, 1);
    assert.strictEqual(byObject.syncUnknown, 2);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/readiness.test.js`
Expected: FAIL —— `uploadGate` 未导出；`r.inSync` 为 `undefined`。

- [ ] **Step 3: 实现上传闸门与机队计数**

在 `Tools/show_gcs/fleet/readiness.js` 的 `versionString` 之后、`vehicleReady` 之前插入：

```js
// uploadGate - the upload channel's contribution to readiness.  `ok === null`
// means "no upload was attempted in this session", which must NOT gate
// readiness: provisioning from an SD card is a legitimate path (spec 7.1).
// Once a sync attempt exists, an aircraft whose file is not the intended one
// must not read as ready - it would fly the wrong choreography (spec 7.4).
function uploadGate(upload) {
    if (!upload || !upload.state) return { ok: null, reason: null };
    if (upload.state === 'synced') return { ok: true, reason: null };
    if (upload.state === 'failed') {
        return { ok: false,
                 reason: `舞步未同步(${upload.reason || '未知原因'})` };
    }
    const total = Number(upload.totalBytes) || 0;
    const done = Number(upload.confirmedBytes) || 0;
    const pct = total > 0 ? Math.floor((done / total) * 100) : 0;
    return { ok: false, reason: `舞步上传中 ${pct}%` };
}
```

把 `vehicleReady(v)` 的签名与结尾改为（其余闸门不动）：

```js
// vehicleReady(v, upload) -> { ready, reasons, parts }
function vehicleReady(v, upload) {
```

在 `parts.clockDiffMs = ...` 之后、`const ready = reasons.length === 0;` 之前插入：

```js
    const gate = uploadGate(upload);
    parts.uploadOk = gate.ok;
    parts.upload = upload
        ? { state: upload.state,
            confirmedBytes: Number(upload.confirmedBytes) || 0,
            totalBytes: Number(upload.totalBytes) || 0 }
        : null;
    if (gate.reason) reasons.push(gate.reason);
```

把 `fleetReadiness` 改为：

```js
// fleetReadiness(vehicles: Map, opts?) -> { rows, readyCount, total,
//   versionConsistent, version, inSync, outOfSync, syncUnknown }
// opts.upload is a Map (or plain object) of sysid -> upload state.
function fleetReadiness(vehicles, opts = {}) {
    const upload = opts.upload || null;
    const uploadFor = (sysid) => {
        if (!upload) return null;
        if (typeof upload.get === 'function') return upload.get(sysid) || null;
        return upload[sysid] || null;
    };
    const rows = [];
    let versionConsistent = true;
    let knownVersion = null;
    for (const v of vehicles.values()) {
        const row = vehicleReady(v, uploadFor(v.sysid));
        rows.push(row);
        const ver = row.parts.fwVersion;
        if (ver !== null) {
            if (knownVersion === null) knownVersion = ver;
            else if (knownVersion !== ver) versionConsistent = false;
        }
    }
    return {
        rows,
        readyCount: rows.filter((r) => r.ready).length,
        total: rows.length,
        versionConsistent,
        version: knownVersion,
        inSync: rows.filter((r) => r.parts.uploadOk === true).length,
        outOfSync: rows.filter((r) => r.parts.uploadOk === false).length,
        syncUnknown: rows.filter((r) => r.parts.uploadOk === null).length,
    };
}
```

把导出改为：

```js
module.exports = { vehicleReady, fleetReadiness, versionString, uploadGate };
```

测试文件顶部的 import 改为：

```js
const { vehicleReady, fleetReadiness, uploadGate } =
    require('../fleet/readiness.js');
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/readiness.test.js test/readiness_sort.test.js test/detail_health.test.js`
Expected: 三个文件全绿（`readiness` 原条数 + 3）。

- [ ] **Step 5: 跑全量单测**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/ 2>&1 | tail -4`
Expected: `pass 287`（284 + 3）、`fail 0`。

- [ ] **Step 6: 提交**

```bash
git add Tools/show_gcs/fleet/readiness.js Tools/show_gcs/test/readiness.test.js
git commit -m "Tools: show_gcs surface upload sync state in readiness"
```

---

### Task 9: `gcs_core.showlibUpload` 接线到调度器

**Files:**
- Modify: `Tools/show_gcs/fleet/gcs_core.js:241-247`（`readiness()`）、`Tools/show_gcs/fleet/gcs_core.js:390-430`（`showlibUpload`）
- Test: `Tools/show_gcs/test/showlib_upload.test.js`

**Interfaces:**
- Consumes: Task 6 的 `resolveUploadConfig`；Task 7 的 `uploadFleet`、`uploadStateOf`；`fleet/uploader.js` 的 `TARGET_PATH`；既有的 `resolveTarget(collector, tcpBySysid, sysid)`（`gcs_core.js:62-65`）。
- Produces:
  - `actions(inst).showlibUpload({ filesBuf, match, opts }) -> Promise<{ok, results, summary}>`。`results` 每项在原有 `{sysid, file, ok, reason}` 之上新增 `skipped/verified/confirmedBytes/chunks/writeFrames/retries/attempts/localCrc/remoteCrc`（**纯新增**，`tools/ui_drive.js:255` 只断言通道存在，渲染层不解析这些字段）；`summary` 为 Task 7 的形状；**`opts` 用的是设置段（snake_case）的键名**，与 `settings.upload` 同词汇表——两者合并后再经 `channelOptions` 翻译；
  - `inst.upload`：`Map<sysid, {state, confirmedBytes, totalBytes, reason, file}>`，供 `readiness()` 消费；
  - `actions(inst).readiness()` 把 `inst.upload` 传给 `fleetReadiness`；
  - 结束时的结论经既有的 `inst.logEvent(...)` → `onPush('event', ...)` 推送（`main.js:34-35` 把非 snapshot 一律发到 `fleet:event`；`tools/gcs_server.js:98-100` 广播并缓存），不新增推送类型，因此不改渲染层。

- [ ] **Step 1: 写失败单测**

创建 `Tools/show_gcs/test/showlib_upload.test.js`：

```js
// showlib_upload - the GCS action that pushes show files to the fleet.
// Exercised without SITL: the app's collector is replaced by fake vehicles
// so the scheduler, the CRC skip and the readiness wiring are all covered.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');

process.env.SHOW_GCS_CONFIG =
    path.join(os.tmpdir(), `showgcs-upload-test-${process.pid}.json`);

const { ShowGcsApp, actions } = require('../fleet/gcs_core.js');
const { makeFakeFirmware } = require('./fake_firmware.js');
const { crc32 } = require('../fleet/crc32.js');

const TARGET = '/show/show.bin';

function payload(n, seed = 0) {
    const b = Buffer.alloc(n);
    for (let i = 0; i < n; i++) b[i] = (i + seed) & 0xff;
    return b;
}

// appWith - a ShowGcsApp whose UDP sources are fake vehicles.  The fake
// exposes the same handler contract as link/fleet_link.js.
function appWith(fakes) {
    const app = new ShowGcsApp({ ports: [], tcpAddrs: [] });
    const bySysid = new Map();
    for (const [sysid, fake] of Object.entries(fakes)) {
        bySysid.set(Number(sysid), { handler: fake.handler });
    }
    app.collector = { source: (sysid) => bySysid.get(sysid) || null,
                      all: () => bySysid };
    for (const sysid of bySysid.keys()) {
        app.manager.onHeartbeat(sysid, false, 0, Date.now());
    }
    return app;
}

test('showlibUpload pushes each matched file and reports the sync summary',
    async () => {
        const bytes = payload(239 * 3);
        const f1 = makeFakeFirmware();
        const f2 = makeFakeFirmware();
        const app = appWith({ 1: f1, 2: f2 });
        const A = actions(app);
        const r = await A.showlibUpload({
            filesBuf: [{ name: 'a.show', buf: bytes }],
            match: [{ file: 'a.show', sysid: 1 }, { file: 'a.show', sysid: 2 }],
        });
        assert.strictEqual(r.ok, true, JSON.stringify(r));
        assert.strictEqual(r.results.length, 2);
        assert.strictEqual(r.summary.inSync, 2);
        assert.strictEqual(r.summary.outOfSync, 0);
        assert.strictEqual(r.summary.total, 2);
        for (const f of [f1, f2]) {
            assert.strictEqual(crc32(f.fileOf(TARGET)), crc32(bytes));
        }
        // the second run is a rehearsal with an unchanged file: zero uploads
        const writesBefore = f1.writes().length + f2.writes().length;
        const again = await A.showlibUpload({
            filesBuf: [{ name: 'a.show', buf: bytes }],
            match: [{ file: 'a.show', sysid: 1 }, { file: 'a.show', sysid: 2 }],
        });
        assert.strictEqual(again.summary.skipped, 2);
        assert.strictEqual(f1.writes().length + f2.writes().length,
            writesBefore);
    });

test('showlibUpload reports a missing file and an offline vehicle', async () => {
    const f1 = makeFakeFirmware();
    const app = appWith({ 1: f1 });
    const A = actions(app);
    const r = await A.showlibUpload({
        filesBuf: [{ name: 'a.show', buf: payload(100) }],
        // sysid 2 has no source; sysid 1 is matched to a file we did not send
        match: [{ file: 'a.show', sysid: 2 }, { file: 'b.show', sysid: 1 }],
    });
    assert.strictEqual(r.ok, false);
    assert.deepStrictEqual(r.results.map((x) => [x.sysid, x.reason]),
        [[2, 'offline'], [1, 'no-file']]);
    assert.strictEqual(r.summary.outOfSync, 2);
});

test('readiness surfaces the out-of-sync drones after an upload', async () => {
    const bytes = payload(239 * 2);
    const good = makeFakeFirmware();
    const dead = makeFakeFirmware({ dropAck: () => true });
    const app = appWith({ 1: good, 2: dead });
    const A = actions(app);
    const r = await A.showlibUpload({
        filesBuf: [{ name: 'a.show', buf: bytes }],
        match: [{ file: 'a.show', sysid: 1 }, { file: 'a.show', sysid: 2 }],
        // opts uses the settings vocabulary, like settings.upload does
        opts: { ack_timeout_ms: 50, tries: 1, attempts: 1,
                restart_delay_ms: 1 },
    });
    assert.strictEqual(r.summary.inSync, 1);
    assert.strictEqual(r.summary.outOfSync, 1);
    const ready = A.readiness();
    assert.strictEqual(ready.total, 2);
    assert.strictEqual(ready.inSync, 1);
    assert.strictEqual(ready.outOfSync, 1);
    const row = ready.rows.find((x) => x.sysid === 2);
    assert.strictEqual(row.parts.uploadOk, false);
    assert.ok(row.reasons.some((x) => x.includes('舞步未同步')), row.reasons);
    // and the conclusion is a pushed event, not a silent console line
    const events = [];
    app.onPush((type, payload) => { if (type === 'event') events.push(payload); });
    await A.showlibUpload({
        filesBuf: [{ name: 'a.show', buf: bytes }],
        match: [{ file: 'a.show', sysid: 2 }],
        opts: { ack_timeout_ms: 50, tries: 1, attempts: 1,
                restart_delay_ms: 1 },
    });
    assert.ok(events.some((e) => e.text.includes('未同步')), JSON.stringify(events));
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/showlib_upload.test.js`
Expected: FAIL —— `r.summary` 为 `undefined`（现实现只返回 `{ok, results}`，且是串行 for 且不写 `inst.upload`）。

- [ ] **Step 3: 接线 `showlibUpload` 与 `readiness`**

把 `Tools/show_gcs/fleet/gcs_core.js` 的 `readiness()` 改为：

```js
        readiness() {
            const { fleetReadiness } = require('./readiness.js');
            const r = fleetReadiness(inst.manager.vehicles(),
                { upload: inst.upload });
            return { ...r, ts: Date.now() };
        },
```

把 `showlibUpload` 整体替换为：

```js
        // showlib:upload - push each matched show file to its vehicle over
        // MAVLink FTP (/show/show.bin).  The transfer itself is
        // fleet/upload_fleet.js: configurable concurrency, per-drone resume,
        // tiered retry and a CRC handshake that skips an already-identical
        // file (spec 7.3/7.4).  `filesBuf` is [{name, buf}] (base64 in
        // browser mode) and `match` is the placement plan's match list
        // [{file, sysid}]; `opts` overrides the persisted upload settings.
        // Returns per-vehicle results and the fleet-wide sync summary, and
        // records the state in inst.upload so the readiness report can say
        // "still N drones out of sync".
        async showlibUpload({ filesBuf, match, opts }) {
            const { uploadFleet, uploadStateOf } =
                require('./upload_fleet.js');
            const { resolveUploadConfig, channelOptions } =
                require('./upload_config.js');
            const { load } = require('../settings.js');
            const { TARGET_PATH } = require('./uploader.js');
            // the persisted section and the per-call override share one
            // vocabulary; the channel takes the uploader's option names
            const cfg = resolveUploadConfig({
                ...(((load() || {}).upload) || {}), ...(opts || {}),
            });
            const o = channelOptions(cfg);
            const targets = [];
            const pre = [];
            for (const m of match || []) {
                const f = (filesBuf || []).find((x) => x.name === m.file);
                if (!f) {
                    pre.push({ sysid: m.sysid, file: m.file, ok: false,
                               reason: 'no-file' });
                    continue;
                }
                const buf = typeof f.buf === 'string'
                    ? Buffer.from(f.buf, 'base64') : f.buf;
                const handler = resolveTarget(inst.collector,
                    inst.tcpBySysid, m.sysid);
                if (!handler || typeof handler.sendFileTransfer !== 'function') {
                    pre.push({ sysid: m.sysid, file: m.file, ok: false,
                               reason: 'offline' });
                    continue;
                }
                targets.push({ sysid: m.sysid, file: m.file, handler,
                               bytes: buf, path: TARGET_PATH });
            }
            if (!inst.upload) inst.upload = new Map();
            const out = await uploadFleet(targets, {
                ...o,
                onResult: (r) => {
                    inst.upload.set(r.sysid,
                        { ...uploadStateOf(r), file: r.file,
                          totalBytes: r.bytes || 0 });
                    if (!r.ok) {
                        inst.logEvent(r.sysid, 'error',
                            `舞步上传失败 ${r.reason}`);
                    }
                },
                onProgress: (p) => {
                    for (const [sysid, st] of Object.entries(p.drones)) {
                        inst.upload.set(Number(sysid), st);
                    }
                },
            });
            const results = pre.concat(out.results);
            const summary = summariseSync(results, out.summary);
            if (summary.outOfSync > 0) {
                const names = summary.failures.map((f) => `sys${f.sysid}`)
                    .slice(0, 12).join(', ');
                inst.logEvent(0, 'warn', `舞步同步：${summary.inSync}/`
                    + `${summary.total} 已同步，未同步 ${summary.outOfSync} 架`
                    + ` (${names})`);
            } else if (summary.total > 0) {
                inst.logEvent(0, 'none', `舞步同步：${summary.total}/`
                    + `${summary.total} 已同步`
                    + (summary.skipped ? `（${summary.skipped} 架未变，零传输）`
                        : ''));
            }
            return { ok: results.every((r) => r.ok), results, summary };
        },
```

并把 `summariseSync` 作为模块内私有函数加在 `actions` 函数**之前**（`gcs_core.js` 顶层，`SNAPSHOT_MS` 附近）：

```js
// summariseSync - merge the scheduler's summary with the entries that never
// reached it (no-file / offline).  Kept here rather than in upload_fleet so
// the scheduler does not need to know about matching.  `poolWallMs` and its
// meaning string pass through unchanged (one name, one meaning); the
// operator-facing conclusion below prints counts only, so the payload the
// frontend receives never carries a second, unlabelled time.
function summariseSync(results, summary) {
    const failed = results.filter((r) => !r.ok);
    return {
        ...summary,
        total: results.length,
        inSync: results.filter((r) => r.ok).length,
        outOfSync: failed.length,
        failures: failed.map((r) => ({ sysid: r.sysid,
                                       reason: r.reason })).slice(0, 200),
    };
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/showlib_upload.test.js`
Expected: PASS 3/3。

- [ ] **Step 5: 跑全量单测**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/ 2>&1 | tail -4`
Expected: `pass 290`（287 + 3）、`fail 0`。

- [ ] **Step 6: 提交**

```bash
git add Tools/show_gcs/fleet/gcs_core.js Tools/show_gcs/test/showlib_upload.test.js
git commit -m "Tools: show_gcs wire the pipelined upload into the GCS action"
```

---

### Task 10: 扩展基线工具（`--depth` 与 `--compare`）

**Files:**
- Modify: `Tools/show_gcs/tools/upload_bench.js`（**扩展，不重写**：`planUpload` / `runPool` / `summarise` / `makeBenchBuffer` 原样保留；扩展 `parseArgs`、把 `main` 拆成 `runOnce` + `main`、新增 `compareRuns` 与 `--compare` 分支）
- Test: `Tools/show_gcs/test/upload_bench.test.js`（追加 3 条）

**Interfaces:**
- Consumes: Task 3/5 的 `runUpload(handler, sysid, path, bytes, opts)`（`opts.depth` 生效）；stage 0 已有的导出。
- Produces（stage 0 的 5 个导出全部保留）：
  - 新增导出 `compareRuns(base, fast) -> {baseline, pipelined, speedup, speedupMeaning}`，两个 branch 的键固定为 `{depth, poolWallMs, poolWallMsMeaning, slowestAttemptMs, slowestAttemptMsMeaning, perDroneMs, perDroneMsMeaning, roundTrips, roundTripsPerSec, roundTripsPerSecMeaning, failed}`；**墙钟时间一律读 `poolWallMs`**，`summarise().wallMs`（最慢单机尝试）只以 `slowestAttemptMs` 的名字带出、不参与任何速率计算；
  - 新增导出 `runOnce(handlers, bytes, plan, a, depth) -> Promise<summary>`（`summary` 为 stage 0 的 `summarise(runs)` 结果**原样**加上 `poolWallMs/depth/concurrency/kb` 与 stage 0 同款的两个 meaning 字符串；`summarise().wallMs` 不被覆盖）；
  - `parseArgs` 新增 `depth`（默认 4）、`compare`（布尔，`--compare`）；
  - CLI：`node tools/upload_bench.js --drones 10 --kb 29 --compare`（先 `--depth 1` 基线，再 `--depth 4` 流水线，两次都打印并给出对比）。

- [ ] **Step 1: 追加 3 条失败测试**

在 `Tools/show_gcs/test/upload_bench.test.js` 末尾追加，并把顶部 import 补上 `compareRuns`（`runOnce` 需要一个真机队，由 Task 11 的实测覆盖，这里不导入）：

```js
test('parseArgs reads --depth and --compare', () => {
    const a = parseArgs(['--drones', '10', '--kb', '29', '--depth', '8',
                         '--compare']);
    assert.strictEqual(a.drones, 10);
    assert.strictEqual(a.kb, 29);
    assert.strictEqual(a.depth, 8);
    assert.strictEqual(a.compare, true);
    // defaults keep the documented behaviour of the stage-0 tool
    const d = parseArgs([]);
    assert.strictEqual(d.depth, 4);
    assert.strictEqual(d.compare, false);
    assert.strictEqual(d.concurrency, 4);
});

test('compareRuns uses poolWallMs for wall time, never summarise().wallMs',
    () => {
        // summarise().wallMs is the SLOWEST SINGLE-DRONE attempt (timeouts
        // included); poolWallMs is the whole pass, which is what an operator
        // experiences and what the depth comparison is about.  The fixtures
        // give wallMs a value that would produce a different answer if it were
        // read by mistake, so a silent mix-up fails here.
        const base = { depth: 1, wallMs: 999999, poolWallMs: 60000,
                       perDroneMs: 60000, roundTrips: 127, failed: 0 };
        const fast = { depth: 4, wallMs: 999999, poolWallMs: 20000,
                       perDroneMs: 20000, roundTrips: 127, failed: 0 };
        const c = compareRuns(base, fast);
        assert.strictEqual(c.speedup, 3);            // 60000 / 20000
        assert.strictEqual(c.speedupMeaning,
            'baseline.poolWallMs / pipelined.poolWallMs');
        assert.strictEqual(c.baseline.poolWallMs, 60000);
        assert.strictEqual(c.pipelined.poolWallMs, 20000);
        // the slowest attempt is carried through renamed, never as "wallMs"
        assert.strictEqual(c.baseline.slowestAttemptMs, 999999);
        // roundTrips is unchanged by pipelining; the rate is what improves
        assert.strictEqual(c.baseline.roundTrips, c.pipelined.roundTrips);
        assert.strictEqual(c.baseline.roundTripsPerSecMeaning,
            'roundTrips / (poolWallMs / 1000)');
        // one vocabulary across both summaries: the fleet scheduler's
        // poolWallMs carries the very same meaning string as this tool
        assert.strictEqual(c.baseline.poolWallMsMeaning,
            require('../fleet/upload_fleet.js').POOL_WALL_MS_MEANING);
        assert.strictEqual(c.baseline.poolWallMsMeaning,
            POOL_WALL_MS_MEANING);
        assert.strictEqual(Math.round(c.baseline.roundTripsPerSec * 100) / 100,
            2.12);       // 127 / 60 s
        assert.strictEqual(Math.round(c.pipelined.roundTripsPerSec * 100) / 100,
            6.35);       // 127 / 20 s
    });

test('compareRuns reports failures from either run', () => {
    const c = compareRuns(
        { depth: 1, poolWallMs: 100, perDroneMs: 100, roundTrips: 5, failed: 2 },
        { depth: 4, poolWallMs: 0, perDroneMs: 0, roundTrips: 5, failed: 0 });
    assert.strictEqual(c.baseline.failed, 2);
    assert.strictEqual(c.pipelined.failed, 0);
    assert.strictEqual(c.speedup, 0);   // a zero pool time must not divide by 0
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/upload_bench.test.js`
Expected: FAIL —— `compareRuns is not a function`；`a.depth` 为 `undefined`。

- [ ] **Step 3: 扩展工具**

在 `Tools/show_gcs/tools/upload_bench.js` 的 `summarise` 之后插入：

```js
// The two meaning strings live here ONCE, byte-identical to the ones this
// tool already prints for the baseline JSON (they move out of main()'s
// console.log into these constants, so the printed output is unchanged and
// the file cannot grow a second description of the same quantity).
// `poolWallMs` is the whole pass; `perDroneMs` and `slowestAttemptMs` are the
// only names for single-drone / single-attempt figures.  These strings are
// shared with fleet/upload_fleet.js (POOL_WALL_MS_MEANING).
const WALL_MS_MEANING =
    'slowest single-drone attempt, timeouts included';
const POOL_WALL_MS_MEANING =
    'whole pool, first launch to last completion';

// compareRuns - the acceptance comparison the plan requires: the same fleet
// and the same payload pushed by the serial channel (depth 1) and by the
// pipelined channel.
//
// TWO different wall times exist and they must not be confused:
//   poolWallMs  - the whole pass (first request to last), what an operator
//                 experiences and therefore the quantity the comparison uses;
//   wallMs      - summarise()'s slowest SINGLE-DRONE attempt (timeouts
//                 included), which says nothing about the pass duration when
//                 concurrency < drones.
// This function reads `poolWallMs` for every rate and prints summarise()'s
// value only under the renamed key `slowestAttemptMs`, so a reader cannot
// mistake one for the other.
//
// Pipelining does not reduce the protocol round trips (planUpload is
// depth-independent); it raises the round-trip RATE the channel sustains,
// which is the quantity spec 7.5's table is about.
function compareRuns(base, fast) {
    const rate = (s) => (s && s.poolWallMs > 0
        ? s.roundTrips / (s.poolWallMs / 1000) : 0);
    const pick = (s) => ({
        depth: s.depth,
        poolWallMs: s.poolWallMs,
        poolWallMsMeaning: s.poolWallMsMeaning || POOL_WALL_MS_MEANING,
        slowestAttemptMs: s.wallMs,
        slowestAttemptMsMeaning: `summarise().wallMs: ${WALL_MS_MEANING}`,
        perDroneMs: s.perDroneMs,
        perDroneMsMeaning:
            'summarise().perDroneMs: mean successful single-drone transfer (ms)',
        roundTrips: s.roundTrips,
        roundTripsPerSec: rate(s),
        roundTripsPerSecMeaning: 'roundTrips / (poolWallMs / 1000)',
        failed: s.failed,
    });
    return {
        baseline: pick(base),
        pipelined: pick(fast),
        speedup: (fast && fast.poolWallMs > 0)
            ? base.poolWallMs / fast.poolWallMs : 0,
        speedupMeaning: 'baseline.poolWallMs / pipelined.poolWallMs',
    };
}

// runOnce - one fleet-wide pass: runUpload per drone, bounded by
// `concurrency`, returning the aggregate plus the settings that produced it.
// The pool-wide timer goes into its OWN key (`poolWallMs`): summarise()'s
// `wallMs` is the slowest single-drone attempt and must reach the printed
// JSON unmodified, exactly as stage 0's CLI reports it, or one key would
// carry two meanings in the evidence document.
async function runOnce(handlers, bytes, plan, a, depth) {
    const t0 = Date.now();
    const runs = await runPool(handlers, a.concurrency, async (h) => {
        const s = Date.now();
        const r = await runUpload(h.handler, h.sysid, a.path, bytes,
            { timeoutMs: a.timeoutMs, depth });
        return { sysid: h.sysid, ok: !!r.ok, reason: r.reason,
            ms: Date.now() - s, bytes: bytes.length, chunks: plan.chunks,
            confirmedBytes: r.confirmedBytes, writeFrames: r.writeFrames,
            retries: r.retries };
    });
    const poolWallMs = Date.now() - t0;
    for (const r of runs) {
        console.log(`  sys${r.sysid} ${r.ok ? 'ok' : 'FAIL'} `
            + `${r.ms} ms depth=${depth}`
            + `${r.retries ? ` retries=${r.retries}` : ''}`
            + `${r.reason ? ' ' + r.reason : ''}`);
    }
    const summary = summarise(runs);      // wallMs = slowest single attempt
    return {
        ...summary,                       // ... wallMs flows through untouched
        poolWallMs,
        depth,
        concurrency: a.concurrency,
        kb: a.kb,
        // the same two meaning strings stage 0's CLI prints (now constants),
        // so both the tool and fleet/upload_fleet.js produce one vocabulary
        wallMsMeaning: WALL_MS_MEANING,
        poolWallMsMeaning: POOL_WALL_MS_MEANING,
    };
}
```

把 `parseArgs` 的返回对象改为（补两行，其余不动）：

```js
    return {
        drones: Number(opt('drones', 1)),
        kb: Number(opt('kb', 29)),
        port: Number(opt('port', 14650)),
        concurrency: Number(opt('concurrency', 4)),
        timeoutMs: Number(opt('timeout', 20000)),
        path: opt('path', '/show/show.bin'),
        waitSec: Number(opt('wait', 60)),
        depth: Number(opt('depth', 4)),
        compare: argv.includes('--compare'),
    };
```

把 `main()` 里从 `const t0 = Date.now();` 到 `process.exit(...)` 的那一段替换为（原来 `console.log` 里内联的两个 meaning 字面量随之消失——它们已经变成上面的模块常量，所以这个文件里同一个量只有一份说法，单次运行的 JSON **逐字节不变**）：

```js
    if (a.compare) {
        // the stage-0 baseline is the same code with a serial window, so the
        // comparison is like-for-like on one machine and one fleet
        const base = await runOnce(handlers, bytes, plan, a, 1);
        const fast = await runOnce(handlers, bytes, plan, a, a.depth);
        console.log(JSON.stringify({ compare: compareRuns(base, fast),
            baseline: base, pipelined: fast }, null, 2));
        process.exit(base.failed || fast.failed ? 1 : 0);
    }
    const summary = await runOnce(handlers, bytes, plan, a, a.depth);
    console.log(JSON.stringify(summary, null, 2));
    process.exit(summary.failed ? 1 : 0);
```

把文件末尾的导出改为：

```js
module.exports = { planUpload, runPool, summarise, makeBenchBuffer,
    parseArgs, compareRuns, runOnce, WALL_MS_MEANING, POOL_WALL_MS_MEANING };
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/upload_bench.test.js`
Expected: PASS 9/9（stage 0 已落的 6 条 + 新 3 条）。

- [ ] **Step 5: 跑全量单测与模块装载自检**

Run:
```bash
cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/ 2>&1 | tail -4
cd /home/goalizc/ardupilot/Tools/show_gcs && node -e "require('./tools/upload_bench.js')" && echo "module ok"
```
Expected: `pass 293`（290 + 3）、`fail 0`；第二条打印 `module ok`（`require.main === module` 为假，不会去连机队）。

- [ ] **Step 6: 提交**

```bash
git add Tools/show_gcs/tools/upload_bench.js Tools/show_gcs/test/upload_bench.test.js
git commit -m "Tools: show_gcs compare baseline and pipelined uploads in the bench"
```

---

### Task 11: 复测验收并出证据（含"哪些不能在 SITL 里验证"）

**Files:**
- Create: `docs/superpowers/plans/2026-09-13-showfile-upload-channel-evidence.md`
- Test: 无新增单测（本任务是测量与归档；工具本身的单测在 Task 10）

**Interfaces:**
- Consumes: Task 10 的 `--compare`（`--depth`/`--concurrency`/`--drones`/`--kb`）；stage 0 的 `tools/sitl_fleet_up.sh` 与 `tools/fleet_probe.js`；`node --test` 的原始输出。
- Produces: 一份**只含实际输出**的证据文档，给出"流水线相对基线的实测差"与"哪些结论在 SITL 里不成立"。

- [ ] **Step 1: 起 SITL 机队**

Run（两个终端）：
```bash
# 终端 A
BUILDLOGS=/home/goalizc/ardupilot/sitl/buildlogs \
  /home/goalizc/ardupilot/Tools/show_gcs/tools/sitl_fleet_up.sh 10 14650
# 终端 B：等它们入网
cd /home/goalizc/ardupilot/Tools/show_gcs && node tools/fleet_probe.js 10 14650 120
```
Expected: 终端 B 打印 10 架 `hb=yes`。若本机资源起不来 10 架，**如实记录**（例如只起了 3 架），不要估算。

- [ ] **Step 2: 两种文件 × 基线与流水线各测一次（一条命令出对比）**

Run:
```bash
cd /home/goalizc/ardupilot/Tools/show_gcs
node tools/upload_bench.js --drones 10 --kb 439 --concurrency 10 --compare --wait 60
node tools/upload_bench.js --drones 10 --kb 29  --concurrency 10 --compare --wait 60
```
Expected: 每条命令两次 `depth=1` / `depth=4` 的逐机行 + 一段 `{compare, baseline, pipelined}` JSON；`failed` 必须为 0（这是 stage 0 Task 1 修正 opcode 后才能成立的——修正前这里全是 `nak:7`）。**把两段 JSON 原样抄进证据文档**，数字不得改写。
读数字时按键的含义走：**整批时长只认 `poolWallMs`**（`poolWallMsMeaning` = `whole pool, first launch to last completion`），`wallMs`/`slowestAttemptMs` 是**最慢单机一次尝试**（含超时，`slowest single-drone attempt, timeouts included`），`perDroneMs` 是**成功机的单机均值**——stage 0 的基线 JSON 里这三个键同名同义，若某次基线是在 stage 0 加入 `poolWallMs` 之前跑的，它只有 `wallMs`，那时只能当"最慢单机"用，**不得**当作整批时长。

- [ ] **Step 3: 确认字节真的落到机上，并且 CRC 能判定"未变"**

Run:
```bash
# 每架 SITL 的工作目录是 sitl/fleet_udp/<i>，sysid 与目录号差 1
# （sys1 → 0/、sys2 → 1/、sys3 → 2/ … sys10 → 9/；以各实例
#  sitl.out 首行的 Setting MAV_SYSID=N 为准，见 stage 0 证据文档 §2）
find /home/goalizc/ardupilot/sitl/fleet_udp -name show.bin -printf '%p %s bytes\n'
# 再跑一次同样的上传：应当整机跳过（零传输）
cd /home/goalizc/ardupilot/Tools/show_gcs && \
  node tools/upload_bench.js --drones 10 --kb 29 --concurrency 10 --wait 30
```
**不要**用仓库根的 `/home/goalizc/ardupilot/show/show.bin` 判断落盘：stage 0 实测那是一个旧的 **175 字节**残留物，`ls -l ... || find ...` 的 `||` 因此永远不会触发，会把"其实没落盘"读成"落盘了"（stage 0 证据文档 §2.1 已把它标成陷阱）。
Expected: `find` 列出 10 个 `<sysid 对应目录>/show/show.bin`，每个大小 = `--kb` × 1024（29 KB → 29696 字节）；最后一次运行里 `chunks` 仍按 ⌈字节/239⌉ 计（这是计划值，不是传输量），逐机 `ok` 且 `ms` 明显变小——**注意**：`upload_bench.js` 直接调 `runUpload`，不走 `uploadToDrone` 的 CRC 跳过，因此"零传输"要在单测里证明（Task 5/9 的 `skipped` 断言），这里只记录实测耗时。把路径、`ls -l` 与最后一次 JSON 抄进文档。

- [ ] **Step 4: 记录故障注入的原始证据（SITL 做不到的部分）**

Run:
```bash
cd /home/goalizc/ardupilot/Tools/show_gcs
node --test --test-name-pattern='resume|dropped WRITE|stale tail|exhausts' \
  test/uploader.test.js test/upload_fleet.test.js test/showlib_upload.test.js 2>&1 | tail -25
```
Expected: 上述 4 条（含"中途失败从最后确认偏移续传 + 机上 CRC == 源 CRC"）PASS。把完整输出抄进文档——这是"丢 ACK / 会话被杀 / 陈旧尾巴"这类只能在假固件上注入的证据。

- [ ] **Step 5: 写证据文档**

创建 `docs/superpowers/plans/2026-09-13-showfile-upload-channel-evidence.md`，内容**只含实际跑出来的输出**：

1. 环境（WSL2/Node 版本、SITL 实例数、`upload_bench.js` 完整参数）；
2. Step 2 的**原始 JSON**（`depth=1` 与 `depth=4`）×（439 KB / 29 KB）；
3. Step 3 的实际落盘路径与 `ls -l`；
4. 一张对照表：`roundTrips`（两 depth 相同——这是"流水线不减少往返次数"的直接证据）、**`poolWallMs`（整批时长，也是 `speedup` 的分子分母）**、`roundTripsPerSec`（= `roundTrips / poolWallMs × 1000`）、`perDroneMs`（成功机单机均值）、`slowestAttemptMs`（最慢单机尝试）、`failed`；每个数字旁标注它来自哪个键；
5. 结论：先引用 stage 0 已测得的**瓶颈结论**——往返次数而非字节（29 KB→439 KB：字节 ×15.14、分片 ×15.05、往返 ×14.83，而单机池化墙钟只 ×13.72；折算每次往返 6.45–6.97 ms；1/3/10 机的池化墙钟几乎不随机数变化，证据文档 §5），并说明本任务只补 **depth=1 对 depth=4 的增量**与"往返次数不随 depth 变化"的复现；再给出：**SITL（本机环回）的 RTT 近似为 0**，所以 `depth>1` 在本机测到的收益**必然低估**真实无线链路的收益；本机测量能证明的是机制正确（窗口真的在途、ACK 真的按合同匹配、无重复落盘、失败真的续传），不是窗口的最终取值；
6. **未做/受限项（必须如实列出）**：
   - **真实无线链路行为**（丢包率、抖动、半双工仲裁、RSSI/CCQ 与重传代价）——SITL 走本机 UDP，无损无抖动，无法验证；替代证据是 Task 2/5 的假固件注入用例（丢 ACK、乱序、重复、会话被杀）。
   - **1000 条并发链路**——本机起不了 1000 个 SITL 实例；`--concurrency` 的实测上限是**本机进程与 UDP 端口**的上限，不是链路的上限。至少 10 架（尽力 100 架）的结果只是下界。
   - **`upload.target_window_min` 的真实取值**——本阶段按 spec §7.5 不拍数字，文档只记录换算与实测，不给目标。
   - **TCP 直连机型（`TcpSource`, sysid 1）无法上传**——`link/tcp_source.js` 没有 `sendFileTransfer`/`onFtpAck`，`showlibUpload` 一律记 `offline`（既有缺口，本阶段未修，也不在本计划范围内）。
   - **`/show/show.bin` 的大小写与目录存在性**（真机 FAT 上 `/show` vs 固件的 `/SHOW`）——单测与 SITL 都不能判定，沿用研究文档的 UNVERIFIED 标记。
   - **`CHUNK` 上限不可实验**——239 来自固件 `size` 是 uint8，任何"更大分片"的对照都需要固件改动，本阶段明确不做。
7. 与 stage 0 证据的关系：`2026-09-13-showfile-upload-baseline-evidence.md` **已存在**（stage 0 已落地），直接引用其数字与 §5 的瓶颈结论（往返次数、非字节）；本任务只补 `depth=1` 对 `depth=4` 的增量与"往返次数不随 depth 变化"的复现，**不重做**基线。

- [ ] **Step 6: 常规回归并提交**

Run:
```bash
cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/ 2>&1 | tail -3
cd /home/goalizc/ardupilot/Tools/show_gcs && \
  WAYLAND_DISPLAY=wayland-0 /usr/bin/electron tools/ui_drive.js --no-sandbox \
  --disable-gpu --disable-dev-shm-usage --ozone-platform=wayland \
  --enable-unsafe-swiftshader 2>&1 | tail -2
python3 /home/goalizc/ardupilot/Tools/scripts/check_branch_conventions.py \
  --base-branch origin/show-mode
```
Expected: `fail 0`（`pass 293`，只增不减）；`ui_drive: 101/101 passed`；`All checks passed.`

```bash
git add docs/superpowers/plans/2026-09-13-showfile-upload-channel-evidence.md
git commit -m "docs: record the stage-3 upload channel measurements"
```

（本提交只碰 `docs/**`，按仓库"一次提交只碰一个子系统"必须用 `docs:` 前缀；阶段 3 的**代码**提交全部是 `Tools: show_gcs`。）

---

## 执行顺序

**前置（stage 0）**：stage 0 Task 1（opcode 修正）→ stage 0 Task 4（基线实测与决策证据）。本计划的 **Task 11** 必须排在它们之后：Task 1 之前上传会被固件回 NAK `UnknownCommand(7)`，测到的是假数据。

**本计划内部**：T1 → T2 → T3 → T4 → T5 → T6 → T7 → T8 → T9 → T10 → T11。

- T1（`crc32`）独立，是整个通道的基准；T2 依赖 T1（假固件用真 CRC 应答）**并且只追加常量，不改 stage 0 钉死的六个 opcode 值**；T3 依赖 T2（假固件）与 stage 0 Task 1（正确的 `OPEN_FILE_WO`/`WRITE`/`TERMINATE` 值）；T4、T5 依赖 T3；T6 独立；T7 依赖 T5；T8 只消费状态形状（与 T7 无编译期依赖）；T9 依赖 T6/T7/T8；T10 依赖 T3/T5；T11 依赖 T10，且必须在 stage 0 Task 1 + Task 4 之后。
- 每个任务结束都必须 `fail 0` 且 pass 只增不减；任何一次提交只碰一个子系统。

## 本计划不覆盖的部分

| 不在本阶段 | 原因 |
|---|---|
| 固件侧任何改动（含更大的分片、`TruncateFile` 实现、压缩/inflate） | 本阶段明确不改固件；`CHUNK = 239` 是 uint8 的硬上限 |
| 渲染层/UI 的上传入口与进度条 | 上传仍无生产 UI 入口（研究文档 C §3.2 已记录）；本阶段只把"进度与失败清单"接到就绪报告与 `event` 推送 |
| `TcpSource` 的 FTP 支持 | 不在本阶段列出的文件范围内 |
| `link/ftp.js` 的 `FtpSession` | 已按**死代码删除**（Task 2）：无非测试消费者，且 `onAck()` 无参数护栏、`_seq` 每实例从 1 重开、`rename()`/`terminate()` 的形状固件必拒；上传路径的真实实现是 `uploader.js` 的窗口状态机 |
| 上传窗口的最终取值（`concurrency`/`depth` 的现场标定） | spec §7.5：准备窗口是可配指标，本阶段只出测量与换算 |

## Self-Review

**1. spec 覆盖**

| spec 要求 | 落在哪个任务 |
|---|---|
| §7.3 分片 `CHUNK = 239` 不变 | Global Constraints + Task 3（常量与注释） |
| §7.3 流水线（`depth > 1` 可配，默认 4） | Task 3（窗口 + ACK 匹配）、Task 6（默认值 4） |
| §7.3 断点续传（按字节偏移，从上次确认处继续） | Task 4（确认前缀 + 同 seq 重传）、Task 5（`resumeFrom` 重试环） |
| §7.3 分级重试（退避 → 标记失败并继续） | Task 4（分片重传 + 退避）、Task 5（尝试级重试）、Task 7（失败不影响整队） |
| §7.3 并发（逐机互不阻塞、并发度可配） | Task 7（并发池 + 单测断言峰值并发） |
| §7.3 进度与就绪（逐机进度 + 失败清单） | Task 7（`fleetProgress`/`summariseUpload`）、Task 8（就绪行与计数）、Task 9（`event` 结论） |
| §7.4 CRC 握手、相同则整机跳过、零格式字段 | Task 1（CRC 算法）、Task 5（`probeFileCrc` 跳过 + `skipped`）、Task 9（彩排零上传的断言） |
| §7.4 "不需要新增任何格式字段" | 全程只读整文件 CRC，未动 `ShowFile`/`showlib.js` |
| 跨阶段欠账：`seq` 重启后不撞机上缓存（stage 0 RISK ⑤ 明确留给阶段 3） | Task 3（沿 stage 0 的 `nextSeq`/`SEQ_COUNTERS`，加 16 位随机基址；护栏 + 尝试级重试自愈） |
| 跨阶段欠账：真机 SD 缺 `/show/` 时上传必死 `NAK 10`（stage 0 只修了 SITL 的 `sitl_fleet_up.sh:49`） | Task 5（`ensureDir` = `listDir`→`createDir`，幂等；建不了给出 `dir:mkdir:<code>` 逐机原因） |
| §7.5 `upload.target_window_min` 默认关闭/仅告警、不给硬指标 | Task 6（默认 `null`、`checkWindow` 只换算与告警）、Task 11（不拍数字） |
| §8.1 复测（基线 vs 流水线/续传通道） | Task 10（`--compare`）、Task 11（两种文件 × 两 depth 的实测 + 证据） |
| 仓库回归门（`node --test`、`ui_drive`、`check_branch_conventions`） | 每个任务的 Step 5 + Task 11 Step 6 |

**2. 占位符扫描**：11 个任务的每个代码步骤都给了可直接落地的完整代码；每个验证步骤都给了命令与期望输出；Task 11 的证据文档要求"抄实测值"，这是该任务的性质而非占位符。无 TBD/TODO/"add appropriate error handling"。

**3. 命名/签名一致性**：`runUpload(handler, sysid, path, bytes, opts)` 与 `CHUNK`/`TARGET_PATH` 相对 stage 0 未变（stage 0 的 `upload_bench.js` 继续可跑）；`uploadToDrone(handler, sysid, path, bytes, opts)`、`probeFileCrc`、`removeFile`、`terminateSession`、`backoffFor`、`nulPath`、`delay` 在 Task 5 定义并被 T7/T10 消费；`uploadFleet(targets, opts)`/`uploadStateOf`/`summariseUpload`/`dedupeTargets`/`fleetProgress` 在 Task 7 定义，T8 消费 `{state, confirmedBytes, totalBytes, reason}`（T9 用 `uploadStateOf` 产出同一形状）；`UPLOAD_DEFAULTS`/`resolveUploadConfig`/`channelOptions`/`checkWindow` 在 Task 6 定义，T9 消费（`opts` 与 `settings.upload` 同词汇表，经 `channelOptions` 翻译为 uploader 的 camelCase 选项，避免两套键名各自漂流）；`compareRuns`/`runOnce` 在 T10 定义，T10 的测试与 T11 的命令消费；**只有一个 seq 分配器**——沿用 stage 0 落在 `uploader.js:25-31` 的 `nextSeq`/`SEQ_COUNTERS`（本计划只加随机基址，绝不新建第二个计数器），Task 3 的测试断言"新链接的首个 seq 不是固定值"且逐 handler 单调；`ensureDir`/`listDir`/`createDir`/`dirOfPath` 在 T5 定义并被 `uploadToDrone` 调用（T5 测试用 `dirs: []` 的假固件复现裸 SD 卡）；墙钟时间的词汇表在三个模块间统一——`poolWallMs`（整批：bench 的 `runOnce` 与 `upload_fleet.js` 的 `summariseUpload` 同名同义，含义字符串 `POOL_WALL_MS_MEANING` 逐字相同，Task 10 的测试断言两者相等）、`slowestAttemptMs`（最慢单机一次尝试，bench 内部仍叫 `summarise().wallMs`）、`perDroneMs`（成功机单机均值）；并有单测用"若误读 `wallMs` 则答案不同"的取值把这条钉死。

**3b. 固件合同里三条容易写错、本计划专门钉死的语义**
- 应答帧的 `seq = 请求 seq + 1` 且 `req_opcode` 回声请求 opcode（`GCS_FTP.cpp:742-753`），WRITE 还回显 `offset`（`:504`）——所以 ACK 必须按 `(seq-1, req_opcode, offset)` 匹配，不能按到达顺序；乱序/重复 ACK 的单测就是这条。
- `OpenFileWO` 在会话里已有打开文件时回 NAK `Fail`（`:447-451`），而一次超时放弃的尝试不会自己 `TERMINATE`——所以续传前必须 `terminateSession`，Task 5 的续传单测在没有这一步时会红。
- 固件对"seq 与上一次请求相同"的请求**回放缓存应答、不执行操作**（`:840-845`）——这既是同 seq 重传安全的原因，也是"每次调用都从 1 编号"会踩的坑：`CalcFileCRC32`（单请求）之后紧跟 `OPEN` 会被当成重传，固件重发探测应答、根本不打开文件。Task 3 的 `nextSeq`（沿 stage 0 的 `SEQ_COUNTERS`）与 Task 5 的 helper 全部走它，Task 5 的 "consecutive calls must not reuse a seq" 就是这条的回归。

**3c. 三个已在本计划的代码上实际复现并修好的缺陷（不是推测）**
- **同 tick 应答导致栈溢出**：假固件的应答是同步的（`latencyMs = 0`）时，`sendFileTransfer → onAck → fillWindow → sendFileTransfer` 会递归到 `RangeError`。修法是 ACK 里的推进走 `setImmediate`（`advance()`），Task 3 的 `advance` 注释即此。
- **seq 跨调用复用**：见 3b 第三条。反复调用（`probeFileCrc` → `terminateSession` → `runUpload`）时会让固件用缓存应答吞掉 `OPEN`。
- **假固件缺应答缓存**：若假固件不建模 `:840-845`，Task 4 的"重传只落盘一次"就无法成立（它会重复应用）。假固件已按固件行为缓存上一份应答，且缓存重发仍受丢包旋钮影响。

这三条是用同一份假固件把本计划的单机代码（`crc32.js` / `ftp.js` / `fake_firmware.js` / `uploader.js`）在临时沙箱里跑出来的：20 条场景（深度/乱序/重复/丢 ACK/重传耗尽/会话重置/CRC 跳过/中途失败续传/陈旧尾巴修复/从不应答/未知 opcode 回 NAK/CRC 向量）全部通过后才写进本计划。**这不等于仓库里的测试已经跑过**——Task 1..11 的 `Expected` 仍需执行者在仓库内逐条跑出。

**4. 假固件是否真的建模固件合同**：Task 2 的每条规则都标了 `GCS_FTP.cpp`/`GCS_FTP.h` 的行号——应答帧 `seq = 请求+1`/`req_opcode` 回声（`:742-753`）、`WRITE` 回显 `offset`（`:504`）、`OpenFileWO` 不截断而 `CreateFile` 截断（`:465-467`）、无打开文件时 `WRITE` 回 NAK `FileNotFound`（`:476-483`）、`CalcFileCRC32` 回 le32 且文件不存在回 `FileNotFound`（`:546-570`、`:715-737` 的 ENOENT 映射）、`Rename` 拒绝 `size == 0`（`:657-677`）、未知 opcode 回 `UnknownCommand`（`:679-687`）、`TerminateSession` 是 ACK 的（`:342-351`）、同 seq 重请求回放缓存（`:840-845`）。这不是"全 ACK"桩：stage 0 Task 1 的测试正是靠它把 opcode 缺陷暴露出来，Task 3 的"连续调用"用例靠它把 seq 复用缺陷暴露出来。

**5. 已知风险/诚实边界**
- SITL 环回 RTT≈0 ⇒ `depth` 的本机收益低估真实链路收益；结论以"机制正确 + 往返速率"表述，不声称窗口达标。
- `uploadFleet` 的并发上限受本机进程与 UDP 端口约束，`--concurrency` 超过实例数无意义。
- 1000 架无法在本机实测；至少 10 架，尽力 100 架，起不来就如实写未做。
- `runUpload` 的 `opts.depth` 默认是 1（原语保持串行），产品路径的 4 来自 `UPLOAD_DEFAULTS`；`upload_bench.js` 的 `--depth` 默认 4，`--compare` 显式用 1 做基线。
