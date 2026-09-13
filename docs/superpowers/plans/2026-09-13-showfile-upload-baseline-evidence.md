# ShowFile v3 上传基线实测证据（**未取得基线：通道 BLOCKED**）

> 日期：2026-09-13 ｜ 计划：`2026-09-13-showfile-stage3-upload-channel.md`（Task 4）｜
> spec：`docs/superpowers/specs/2026-09-13-showfile-v3-and-upload-design.md`（§7.3–§7.5、§8.1）
> 分支：show-mode（未切换、未推送）
> 测量时提交：`6f8a00ef8e`（收尾时 HEAD 已是 `d03ea33259`，两者之间只多了一条 docs 提交，
> `Tools/` 与固件未变）
> 环境：WSL2、Node `v26.8.1`、16 核 / 3 GB 内存（实测 `free -g` 可用约 2 GB）
> 机队：`Tools/show_gcs/tools/sitl_fleet_up.sh 3 14650`（3 架 SITL Copter，sysid 1/2/3）
> 二进制：`build/sitl/bin/arducopter`（mtime 2026-09-13 08:51）

**结论先行：本次没有测得任何可用的上传基线。** 修复后的上传通道第一次端到端运行时，
`tools/upload_bench.js` 对 1 机 29 KB 的两次实测都是 `failed: 1` / `timeout`（20 s），
一次 `ok` 都没有出现。按任务书要求，测量在第一次失败处**停止**：439 KB 单机、10 机、
100 机都**未跑**，表里没有这些数字。

根因已定位（附录 A），是**两个独立缺陷**，都不属于本任务可修的范围（本任务禁止改产品代码）：

| # | 侧 | 缺陷 | 证据 |
|---|---|---|---|
| **F1** | 地面站（**阻断**） | `mavlink.js:14886` 在解包后把 `m.payload` 覆盖成**整条 254 字节 MAVLink payload**（前 3 字节是 `target_network/target_system/target_component`），从机收到的 FAB 实际从 **offset 3** 开始；`link/fleet_link.js:115` 把这个整 Buffer 交给 `link/ftp.js:decodeFab`，后者按 offset 0 解析 → ACK/NAK **全部认不出** → `runUpload` 永远停在 `step === 'open'`，20 s 后 `timeout`（`fleet/uploader.js:26`） | §A.1 离线复现 + §A.3 实机对照 |
| **F2** | 环境/工具默认值 | `OPEN_FILE_WO` 打 `/show/show.bin`，而 SITL 的文件系统根 = **SITL 进程的工作目录**，`sitl_fleet_up.sh` 只建 `sitl/fleet_udp/<i>/`，没有 `show/` → `AP::FS().open` 返回 `ENOENT` → 固件 `GCS_FTP::error(FailErrno)` 经 `GCS_FTP.cpp:726-729` 映射为 **NAK code 10 = `MAV_FTP_ERR_FILENOTFOUND`** | §A.2 实机 NAK + §A.3 LISTDIR |

另外查出一条**会影响后续测量方法**的固件行为（不是本任务的缺陷，但会污染重测）：
`GCS_FTP.cpp:840-845` 只用 `(sysid, compid, session, seq+1)` 判定"重发请求"就重发**缓存的上一条回复**，
**不比较 opcode 或路径**；而 `fleet/uploader.js:16` 每次上传的 seq 都从 1 重新开始 →
同一架飞机的上一次上传留下的缓存回复会被下一次上传的第一个 OPEN 命中，**机上根本不会重新执行该请求**（§A.4）。

---

## 1. 环境与命令

### 1.1 机队（3 架）

```bash
# 后台任务（脚本阻塞，故必须后台跑）
/home/goalizc/ardupilot/Tools/show_gcs/tools/sitl_fleet_up.sh 3 14650
# 等待入网（心跳激活 udpclient）
cd /home/goalizc/ardupilot/Tools/show_gcs && node tools/fleet_probe.js 3 14650 60
```

```text
fleet_probe: expecting 3 vehicles on udp 14650 (heartbeating every source)

[all 3 vehicles seen] vehicles=3 elapsed=1s
sys2 sys2 hb=yes armed=false mode=0 stage=- flags=- tel=-
sys3 sys3 hb=yes armed=false mode=0 stage=- flags=-
sys1 sys1 hb=yes armed=false mode=0 stage=- flags=-
```

sysid ↔ 实例目录（由 `sitl.out` 首行确认：`sitl/fleet_udp/0/sitl.out:1:Setting MAV_SYSID=1`，
`1/`→2、`2/`→3）：

| sysid | SITL 工作目录（= 机上 `/` 的根） |
|---|---|
| 1 | `/home/goalizc/ardupilot/sitl/fleet_udp/0` |
| 2 | `/home/goalizc/ardupilot/sitl/fleet_udp/1` |
| 3 | `/home/goalizc/ardupilot/sitl/fleet_udp/2` |

### 1.2 实测用的完整参数

```bash
# R1（第一次、真实的基线尝试；顺序：小→大，只跑了小的那一步）
cd /home/goalizc/ardupilot/Tools/show_gcs
node tools/upload_bench.js --drones 1 --kb 29  --concurrency 1 --wait 30
# ↑ 失败后按任务书停止，以下命令均未执行：
#   node tools/upload_bench.js --drones 1 --kb 439 --concurrency 1 --wait 30
#   node tools/upload_bench.js --drones 10 --kb 29  --concurrency 10 --wait 60
#   node tools/upload_bench.js --drones 10 --kb 439 --concurrency 10 --wait 60
#   node tools/upload_bench.js --drones 100 ...
```

`upload_bench.js` 的默认值（本次未改）：`--port 14650`、`--timeout 20000`、
`--path /show/show.bin`、`CHUNK = 239`（`fleet/uploader.js:10`）。

### 1.3 机队怎么停的

启动机队的后台任务用 `job_kill` 取消（脚本 `sitl_fleet_up.sh:29-32` 的 `EXIT/INT/TERM` trap 会
`kill` 它起的所有 `$!` 子进程）。停止后**用功能方式验证**（看不到 PID 命名空间里的进程）：

```bash
cd /home/goalizc/ardupilot/Tools/show_gcs && node tools/fleet_probe.js 3 14650 12
ls -l --time-style=+%H:%M:%S /home/goalizc/ardupilot/sitl/fleet_udp/*/eeprom.bin && date +%H:%M:%S
```

```text
fleet_probe: expecting 3 vehicles on udp 14650 (heartbeating every source)

[timeout after 12s: 0/3] vehicles=0 elapsed=12s
-rw-r--r-- 1 goalizc goalizc 16384 11:01:04 .../sitl/fleet_udp/0/eeprom.bin
-rw-r--r-- 1 goalizc goalizc 16384 11:01:04 .../sitl/fleet_udp/1/eeprom.bin
-rw-r--r-- 1 goalizc goalizc 16384 11:01:04 .../sitl/fleet_udp/2/eeprom.bin
11:01:31
```

`0/3` 且 `eeprom.bin` 的 mtime 停在 11:01:04（27 s 未再变化）→ 3 架 SITL 都已结束。
另查过一次性探针机（端口 14660）：`[timeout after 6s: 0/1] vehicles=0`。

---

## 2. 原始 JSON（唯一两次用**出厂工具**跑出来的上传实测，均为失败）

### 2.1 R1 — 1 机 × 29 KB × concurrency 1（第一次基线尝试，sys2）

```bash
node tools/upload_bench.js --drones 1 --kb 29 --concurrency 1 --wait 30
```

```text
bench: 1 vehicle(s), 29 KB (29696 B, 125 chunks, 127 round trips/drone), concurrency 1
  sys2 FAIL 20001 ms timeout
{
  "drones": 1,
  "ok": 0,
  "failed": 1,
  "bytes": 29696,
  "chunks": 125,
  "roundTrips": 127,
  "wallMs": 20001,
  "perDroneMs": 0,
  "poolWallMs": 20001,
  "concurrency": 1,
  "kb": 29,
  "wallMsMeaning": "slowest single-drone attempt, timeouts included",
  "poolWallMsMeaning": "whole pool, first launch to last completion"
}
```

退出码 1。

### 2.2 D6 — 1 机 × 29 KB × concurrency 1（**诊断复跑**，sys3；先清干净了回复缓存与机上文件）

复跑前先删掉机上残留文件（`rm -f sitl/fleet_udp/*/show/show.bin`，确认 0 个残留），
并用本附录 A 的探针把 3 架飞机的"上一条回复"缓存都顶掉，使这次 OPEN **必定被执行**。

```bash
node tools/upload_bench.js --drones 1 --kb 29 --concurrency 1 --wait 30
```

```text
bench: 1 vehicle(s), 29 KB (29696 B, 125 chunks, 127 round trips/drone), concurrency 1
  sys3 FAIL 20000 ms timeout
{
  "drones": 1,
  "ok": 0,
  "failed": 1,
  "bytes": 29696,
  "chunks": 125,
  "roundTrips": 127,
  "wallMs": 20000,
  "perDroneMs": 0,
  "poolWallMs": 20000,
  "concurrency": 1,
  "kb": 29,
  "wallMsMeaning": "slowest single-drone attempt, timeouts included",
  "poolWallMsMeaning": "whole pool, first launch to last completion"
}
```

退出码 1。

> `wallMs` / `poolWallMs` / `perDroneMs` 的含义按 `upload_bench.js:45-72` 与打印的
> `*Meaning` 字符串引用：**总准备时间要引用 `poolWallMs`**（整个池的墙钟），`wallMs` 是
> 单机最慢一次尝试（含超时）。本表两次都为 20 s 整，因为两次都是**超时**结束，不是传输耗时。

### 2.3 439 KB / 10 机 / 100 机：未跑

严格按照任务书"出现协议失败即停止测量"的要求，上面两条失败之后**没有再跑**任何配置，
因此 439 KB 单机、10 机两档、100 机都没有 JSON 可抄。不存在被省略的输出。

---

## 3. 机上落盘（不能只看 ACK）

机上路径 = **SITL 进程工作目录** + 请求路径。请求是 `/show/show.bin`（`fleet/uploader.js:11`），
所以 R1 的目标机上路径是 `/home/goalizc/ardupilot/sitl/fleet_udp/1/show/show.bin`。
SITL 映射依据：`libraries/AP_Filesystem/AP_Filesystem_posix.cpp:55-64`（SITL 下 `map_filename`
把开头的 `/` 去掉，即相对 cwd）。

### 3.1 R1 之后（sys2 → `sitl/fleet_udp/1/`）

```bash
ls -l /home/goalizc/ardupilot/show/show.bin 2>/dev/null \
  || find /home/goalizc/ardupilot -name 'show.bin' -newermt '-10 minutes' 2>/dev/null
```

```text
（无输出：R1 之后 10 分钟内没有任何 show.bin 被创建或改动）
```

R1 时 `sitl/fleet_udp/1/` 下**没有 `show/` 目录**，OPEN 被固件 NAK（§A.2），文件根本没被创建。
任务书给的期望值 `29696` 字节、以及 `/home/goalizc/ardupilot/show/show.bin` 这个路径，
**都不是本次实测的落盘事实**。仓库根下确实有一个 `show/show.bin`（175 字节，mtime 08:51），
但那是**更早一次 cwd=仓库根**的 SITL 留下的，与本次测量无关。

### 3.2 D6 之后（sys3 → `sitl/fleet_udp/2/`；先把 `show/` 建好）

```bash
find /home/goalizc/ardupilot/sitl/fleet_udp -name show.bin -printf '%p %s bytes\n'
```

```text
/home/goalizc/ardupilot/sitl/fleet_udp/2/show/show.bin 0 bytes
```

**0 字节**：这次 OPEN 被固件**接受**（`O_WRONLY|O_CREAT` 成功即创建空文件），
所以机上确实"收到了"OPEN；但地面站认不出那条 ACK（F1），**一个 WRITE 分片都没发出去**，
20 s 后超时。期望的 29696 字节没有出现——这正是"不能只看 ACK"要抓的东西。

---

## 4. 对照表：439 KB vs 29 KB × 1 / 10 / 100 机

只填**真实观测到的**格子；未跑的格子明确写"未跑"。

### 4.1 出厂工具（`tools/upload_bench.js`）的实测

| 文件 | 机数 | `roundTrips` | `poolWallMs` | `failed` | 来源 |
|---|---|---|---|---|---|
| 29 KB | 1 | 127 | 20001 | 1 | R1（§2.1） |
| 29 KB | 1 | 127 | 20000 | 1 | D6 诊断复跑（§2.2） |
| 439 KB | 1 | — | — | — | **未跑**（顺序要求小→大，29 KB 就失败了，测量已停止） |
| 439 KB | 10 | — | — | — | **未跑** |
| 29 KB | 10 | — | — | — | **未跑** |
| 439 KB | 100 | — | — | — | **未跑**（本机 3 GB 内存，100 实例本来也不现实） |
| 29 KB | 100 | — | — | — | **未跑**（同上） |

### 4.2 附录 A 的 scratch 探针（**不是基线**，只用于定位根因与给建议提供量级）

探针 = 本地未提交脚本 `.superpowers/sdd/upload_probe.js`，状态机与 `runUpload` 相同
（OPEN_FILE_WO → 239 字节 WRITE × N → TERMINATE），**唯一差别是把回复 FAB 从 offset 3 解析**
（即 F1 的一行修复）。它没有改任何产品文件，但它**不是出厂工具**，数字**不得当作基线引用**。

```text
=== SB1: 29 KB → sys3, seqBase 30000 ===
SEND OPEN_FILE_WO sysid=3 kb=29 chunks=125 seqBase=30000
RESULT ok=true chunksSent=125 bytes=29696/29696 ms=1015

=== SB2: 439 KB → 同一架 sys3（小→大）, seqBase 40000 ===
SEND OPEN_FILE_WO sysid=3 kb=439 chunks=1881 seqBase=40000
RESULT ok=true chunksSent=1881 bytes=449536/449536 ms=12402
```

| 文件 | 机数 | `chunks` | `roundTrips`(=chunks+2) | 单机 ms | `failed` | 落盘字节（`ls -l`） | md5 与期望一致 |
|---|---|---|---|---|---|---|---|
| 29 KB | 1（sys3） | 125 | 127 | 1015 | 0 | 29696 | 是（`7c85c15fd80e6db5e4110b95f92f89d6`） |
| 439 KB | 1（sys3） | 1881 | 1883 | 12402 | 0 | 449536 | 是（`f931fee38cd284cecff54150121b2ea5`） |

落盘校验（探针写的内容是 `makeBenchBuffer` 的同一确定性序列 `i & 0xff`）：

```bash
ls -l /home/goalizc/ardupilot/sitl/fleet_udp/2/show/
cmp .superpowers/sdd/expected_29k.bin  sitl/fleet_udp/2/show/show.bin   # identical
cmp .superpowers/sdd/expected_439k.bin sitl/fleet_udp/2/show/show.bin   # identical
```

```text
-rw-r--r-- 1 goalizc goalizc  29696  show.bin     # SB1 之后
-rw-r--r-- 1 goalizc goalizc 449536  show.bin     # SB2 之后
```

排序合规：SB1（29 KB）先、SB2（439 KB）后，同一架飞机；439 KB 那轮把整个文件覆盖，
所以大小校验有意义（没有 stale tail）。测量结束后这两个文件与本次创建的 `show/` 目录**都已删除**
（`rm -f sitl/fleet_udp/*/show/show.bin && rmdir sitl/fleet_udp/*/show`），以免给后续真正测量留下陈旧尾巴；
期望文件与 md5 保留在 `.superpowers/sdd/`。

---

## 5. 结论：瓶颈是"字节"还是"往返次数"

**是往返次数（round trips），不是字节数。** 依据是 §4.2 那两行**同一台机器、同一架飞机、
同一协议**的实测：

| | 29 KB | 439 KB | 比值 |
|---|---|---|---|
| 字节 | 29696 | 449536 | **15.14×** |
| `chunks`（分片） | 125 | 1881 | 15.05× |
| `roundTrips` | 127 | 1883 | 14.83× |
| 单机耗时 | 1015 ms | 12402 ms | **12.2×** |
| **每次往返** | **8.0 ms** | **6.6 ms** | **0.82×** |

耗时几乎完全跟随**往返次数**而不是字节数：每次往返的成本在两个体积下是同一量级（6.6–8.0 ms，
同一数量级内），也就是说这条链路是**严格的 stop-and-wait**（`fleet/uploader.js` 一次只有一个
WRITE 在途），带宽完全没被用满——439 KB / 12.4 s ≈ **36 kB/s**，29 KB / 1.0 s ≈ **29 kB/s**。
把文件从 30 分钟 10 Hz（439 KB）换成 v3（≈29 KB）能省时间，原因**只是分片从 1881 降到 125**，
不是"字节少了所以传得快"。

因此：
* 想让上传变快，**减少往返次数**（更少分片）或**把 RTT 摊薄**（流水线 depth>1）是唯一有效的杠杆；
* 单纯"压字节"只有在它能**按比例减少分片数**时才等价有效；
* §4.2 每次往返 6.6–8.0 ms 是**localhost 的地板**，真机无线链路只会更差，
  所以"往返次数"这个瓶颈在真机上只会更突出。

> 注意：上面的量级来自**探针**（§4.2），基线本身**未测得**。F1 修好之后必须用出厂工具重测，
> 这几行数字不能直接当基线结论引用。

---

## 6. 建议（据本次数据给出，不拍板）

### 6.1 ε 默认值（spec §5.5 的 1 cm）

**建议保持 1 cm 作为默认，并把"放宽 ε"作为千架时的操作杠杆。** 理由：本次实测没有给出
任何要求放宽 ε 的压力——ε=1 cm 对应的 v3 典型档是 125 分片，单机实测约 **1.0 s**（§4.2），
这个量级在单机层面是轻松可接受的；而 spec §5.5 已经指出低于 5 mm 无意义（`t` 的毫秒量化
在 5 m/s 下就是 5 mm）。ε 与耗时的换算关系本次给出了可用的斜率：**每分片 ≈ 6.6–8.0 ms**
（localhost 地板）；而按 §5.6 的弦高公式 `Δt ≤ √(8·R·ε)/v`，采样间隔 ∝ √ε，所以把 ε 放大 3 倍
（1 cm → 3 cm）只把样本数降到约 `1/√3`（≈ −42%），**不是线性**——分片数按这个比例下降后，
可以直接用"分片数 × 每次往返成本"估时间。**但"ε 放宽多少能救千架"必须有 10/100 机实测才能定**，
本次没有数据，不做断言。

### 6.2 分片策略

* **`CHUNK = 239` 保持不变**：这是固件 FTP 的 `uint8` size 字段上限（`fleet/uploader.js:6-9`），
  本次实测 125/1881 分片在固件侧全部正常（含 offset 递增、末片余数：449536 = 1880×239 + 216，
  最后一片 216 字节），没有出现分片相关的 NAK。**不要为了减小分片数去加大 chunk。**
* 真正的杠杆是 spec §7.3 的**流水线（`depth > 1`，默认 4）**：本次实测一次往返 6.6–8.0 ms，
  而每片只有 239 字节；depth=4 理论上能把这段等待摊掉约 4×。**建议把流水线作为 v3 上传
  通道的第一优先项**，而不是动 chunk 大小或文件格式。
* 断点续传（§7.3）在本次测量里**未被压到**（没有故障注入），但它天然是按"已确认偏移"推进，
  与本次观测的 stop-and-wait 语义一致，无冲突。

### 6.3 是否值得上压缩

**不建议把压缩作为这一期的决策依据或前置依赖。** 数据：439 KB vs 29 KB 的字节比是 15.14×，
而耗时比只有 12.2×，每次往返成本两档几乎相同（6.6 vs 8.0 ms）→ 链路在这两个体积下都是
**往返受限**而非带宽受限（约 30–36 kB/s）。压缩能省的是字节，只有当它**按比例减少分片数**
时才等比例省时间；对 v3 的 29 KB/125 片，把文件压掉一半大约省 **0.5 s/机**，而代价是新增
一条固件解码路径与新的不一致面（v3 的 CRC/黄金文件体系还要多覆盖一层）。**建议：v3 先用
未压缩格式落地；压缩只在"千架实测显示总窗口不达标、且流水线已经用满"时再评估。**

### 6.4 `upload.target_window_min` 的参考值

**建议本期维持 spec §7.5 的现状（默认关闭/仅告警），不要现在就钉死数字。** spec
§7.5 明确"本期不拍数字"，只定义换算关系；本次**没有**任何机队级（10/100 机）实测，
池化墙钟 `poolWallMs` 一次都没测到过（唯一两次 `poolWallMs` 都是 20 s 超时，§2.1/§2.2），
所以任何窗口秒数都会是编的。可用的**唯一**实测换算量是单机单流：**≈152 次往返/秒**
（1883 次往返 / 12.402 s），即 spec §7.5 表里"每次往返/秒"的口径下，**一架飞机**跑 v3（127 次往返）
约 **0.84 s**、跑 v2（1883 次往返）约 **12.4 s**；千架的池化时间取决于并发度与 GCS CPU，
**必须等 F1 修好后的 10/100 机实测**才能把窗口参考值算出来。建议在那之前只保留
"报警不阻断"的语义，并把这行单机数字作为后续外推的锚点。

---

## 7. 未做 / 受限项（如实列出）

1. **基线本身没有测到。** 出厂工具一次 `ok` 都没有；§2.1/§2.2 是仅有的两条出厂工具输出，
   两条都是超时。§4.1 里 439 KB、10 机、100 机全部**未跑**，不是省略。
2. **439 KB 从未用出厂工具测过。** 顺序要求（小→大）在 29 KB 那一步就失败了，测量按任务书停止。
3. **10 机、100 机机队从未启动。** 本次只起过 3 架。100 机另受本机资源限制
   （3 GB 内存 / 约 2 GB 可用），"未尝试"是如实记录，不做估算。
4. **§4.2 / §5 的量级来自 scratch 探针**（`.superpowers/sdd/upload_probe.js`，未提交，
   未改产品代码），它本地按 offset 3 解回复 FAB。那些数字是**根因证据与量级锚点**，
   **不是基线**，F1 修好后必须用出厂工具重测。
5. **F1 与 F2 都未修**（本任务禁止改产品代码）。F1 的修法属于另一个 `Tools: show_gcs` 任务；
   F2 是环境/默认路径问题（`sitl_fleet_up.sh` 不建 `show/`，或 bench 的 `--path` 默认值）。
   修复后重测时**必须同时**处理 §A.4 的回复缓存问题，否则第一发 OPEN 会被上一次的缓存回复顶掉。
6. **SITL 与真机链路差异**：本次 RTT 是 localhost（每次往返 6.6–8.0 ms，是地板值）。
   没有电台、没有丢包/乱序/重传、没有 100 架同时流遥测的 CPU 争用；分级重试与断点续传
   （spec §7.3）**完全未被压到**。
7. **多机池化路径（`runPool`）本次未被有效验证**：唯一的出厂工具运行都停在第一个 OPEN，
   并发度、UDP 按 sysid 路由在多个同时上传下的行为都没有数据。
8. **本任务创建的一切临时状态都已清理**：`sitl/fleet_udp/<i>/show/` 目录与其中的 `show.bin`
   都删掉了（避免给后续测量留陈旧尾巴）；探针脚本与期望文件留在 `.superpowers/sdd/`。
9. **`ui_drive.js`（brief Step 6 的 UI 回归）**：见附录 B 的实测记录。本提交只碰 `docs/`，
   UI 与本次改动无交集。

---

## 附录 A：根因调查（诊断脚本与逐条证据）

诊断脚本（**均为本次新建的 scratch，未提交，不在产品路径**）：

* `.superpowers/sdd/ftp_diag.js`：向指定 sysid 发**一条**任意 opcode 的 FTP 请求，
  把回复**同时按 offset 0 和 offset 3** 解析打印。
* `.superpowers/sdd/upload_probe.js`：与 `runUpload` 同状态机的整文件上传探针（按 offset 3 解析）。
* `.superpowers/sdd/mav_roundtrip.js` / `mav_probe2.js`：离线复现地面站的收包解析路径。

### A.1 F1 的离线复现（不需要飞机）

```bash
node .superpowers/sdd/mav_roundtrip.js
```

```text
wire frame len 41 hex fd1d000000ff006e00000002010100000b0f000000000000002f73686f772f73686f772e62696e8b27
name FILE_TRANSFER_PROTOCOL
payload type object isBuf true len 254 ctor Buffer
payload hex[0..20] 0002010100000b0f000000000000002f73686f77
tn 0 ts 2 tc 1
```

自己发的帧里，`payload` 字段（offset 0 起）就是 FAB；但收回来时 `m.payload` 是 **254 字节**，
`payload[0..2] = 00 02 01` 恰好等于 `tn/ts/tc`，FAB 实际从 **offset 3** 开始。
机制在生成库里：`mavlink.js:14886` 在按字段解包并 `set()` 之后又执行 `m.payload = payload`，
把语义化的 `payload` 字段**覆盖成整条 MAVLink payload**。

### A.2 F2 的实机 NAK（完整请求序列 + 飞机回复）

对 **sys2**（工作目录 `sitl/fleet_udp/1/`，**没有 `show/`**）发一条 OPEN_FILE_WO：

```bash
node .superpowers/sdd/ftp_diag.js 14650 2 11 /show/show.bin 40961
```

```text
SEND op=11(OPEN_FILE_WO) sysid=2 seq=40961 size=15 path="/show/show.bin\\0"
REPLY from sys2 type=object
  as-is  (offset 0, product path): len=254 hex[0..16]=00ff0002a00081010b0000000000000a | op=2(?) seq=65280 size=160 reqOp=0(?) off=11 data0=0
  slice3 (offset 3, true FAB) : len=251 hex[0..16]=02a00081010b0000000000000a000000 | op=129(NAK) seq=40962 size=1 reqOp=11(OPEN_FILE_WO) off=0 data0=10 => FileNotFound
```

按 offset 3 解析（真值）：

| 字段 | 值 | 含义 |
|---|---|---|
| opcode | **129 = `NAK`** | 拒绝 |
| seq | 40962 | = 请求 seq 40961 + 1（`GCS_FTP.cpp:747`） |
| **req_opcode** | **11 = `OPEN_FILE_WO`** | 拒绝的就是我们刚发的 OPEN |
| size | 1 | 1 字节错误码 |
| offset | 0 | — |
| **data[0]** | **10 = `MAV_FTP_ERR_FILENOTFOUND`** | `libraries/GCS_MAVLink/GCS_FTP.h:44-56` 的 `FTP_ERROR::FileNotFound` |

**同一条回复按 offset 0 解析**（也就是出厂代码走的路）得到 `op=2 / seq=65280 / reqOp=0`：
既不是 `ACK(128)` 也不是 `NAK(129)`，`fleet/uploader.js:45-50` 直接 `return` 丢掉 →
状态的 `step` 永远停在 `open` → 20 s 超时。**这就是出厂工具报 `timeout` 而不是 `nak:10` 的原因。**

错误码 10 的来源：`GCS_FTP.cpp:447-470` 的 `OpenFileWO` 只可能返回 `Fail(1)`/`InvalidDataSize(3)`/
`FailErrno(2)`；`FailErrno` 经 `GCS_FTP.cpp:715-733` 的 errno 翻译，`ENOENT → FTP_ERROR::FileNotFound`。
`ENOENT` 来自 `AP::FS().open("/show/show.bin", O_WRONLY|O_CREAT)`——SITL 下
`map_filename` 把 `/show/show.bin` 变成相对 cwd 的 `show/show.bin`（`AP_Filesystem_posix.cpp:55-64`），
而 `sitl/fleet_udp/1/` 下没有 `show/`。**机上确实"应答了"，只是内容是"路径不存在"。**

### A.3 对照实验：把 `show/` 建出来 → ACK

```bash
mkdir -p /home/goalizc/ardupilot/sitl/fleet_udp/0/show     # sys1 的工作目录
node .superpowers/sdd/ftp_diag.js 14650 1 11 /show/show.bin 40963
```

```text
SEND op=11(OPEN_FILE_WO) sysid=1 seq=40963 size=15 path="/show/show.bin\\0"
REPLY from sys1 type=object
  as-is  (offset 0, product path): len=254 hex[0..16]=00ff0004a00080000b00000000000000 | op=4(?) seq=65280 size=160 reqOp=0(?) off=11 data0=0
  slice3 (offset 3, true FAB) : len=251 hex[0..16]=04a00080000b00000000000000000000 | op=128(ACK) seq=40964 size=0 reqOp=11(OPEN_FILE_WO) off=0 data0=undefined
```

```text
$ ls -l /home/goalizc/ardupilot/sitl/fleet_udp/0/show/
-rw-r--r-- 1 goalizc goalizc 0  show.bin
```

→ 目录存在时 OPEN **被 ACK**，并创建 0 字节文件；**即使这样，offset 0 的解析结果是 `op=4`**，
出厂代码仍然认不出来。**F1 与 F2 是相互独立的两个问题**：修好目录并不能让出厂工具跑通。

### A.4 附带发现：固件的"重发上一条回复"缓存会污染重测

`GCS_FTP.cpp:840-845`：

```cpp
// if it's a rerequest and we still have the last response then send it
if ((request.sysid == reply.sysid) && (request.compid == reply.compid) &&
    (request.session == reply.session) && (request.seq_number + 1 == reply.seq_number) &&
    reply.data[0] != uint8_t(FTP_ERROR::NoSessionsAvailable)) {
    session->push_reply(reply);
    continue;
}
```

判据只有 `(sysid, compid, session, seq+1)`，**不看 opcode、不看路径**。实测踩到过两次：

* 发 `LIST_DIRECTORY(3)`（seq=1）时收到的是**上一条 OPEN_FILE_WO 的 NAK**
  （`reqOp=11`，字节与上一次回复完全相同）——因为 `fleet/uploader.js:16` 每次上传 seq 都从 1 重开，
  `seq+1 == 上一条 reply.seq_number` 成立，飞机**根本没执行**这条 LIST_DIRECTORY。
* 出厂工具 D6 之前之所以必须先"顶掉"缓存，也是同一个原因（`sitl/fleet_udp/2/show/` 里没有文件
  就是被缓存 NAK 顶掉的结果）。

对测量的影响：**同一个 sysid 上连续做两次上传时，第二次的第一个 OPEN 会拿到第一次的缓存回复。**
若两次路径/大小不同，这就是一条**假结果**（而且因为不比较 opcode，连换操作码也躲不掉）。
本附录所有诊断用非 1 的、递增且不重复的 seq（40961…、50000、30000/40000）来规避；
探针里也写了注释。**建议后续测量/工具把每次上传的 seq 起点做成不重复的值**（例如按时间或
按上传序号偏移），并在报告里显式检查"回复的 `req_opcode` 是否等于我发的 opcode"。

### A.5 LISTDIR 证明"机上 `/` = SITL 进程 cwd"

```bash
node .superpowers/sdd/ftp_diag.js 14650 2 3 . 40967
```

```text
SEND op=3(LIST_DIRECTORY) sysid=2 seq=40967 size=2 path=".\\0"
REPLY from sys2 type=object
  as-is  (offset 0, product path): len=254 hex[0..16]=00ff0008a00080300300000000000046 | op=8(?) seq=65280 size=160 reqOp=0(?) off=3 data0=0
  slice3 (offset 3, true FAB) : len=251 hex[0..16]=08a00080300300000000000046656570 | op=128(ACK) seq=40968 size=48 reqOp=3(LIST_DIRECTORY) off=0 data0=70
    data="Feeprom.bin\t16384\\0Fsitl.out\t964\\0Dterrain\\0D.\\0D..\\0"
```

sys2 的工作目录 `sitl/fleet_udp/1/` 里有 `eeprom.bin`、`sitl.out`、`terrain` —— 与 LISTDIR 一致
（`show` 当时还没建，也确实不在列表里）。**机上 `/` 就是 SITL 进程的工作目录。**

（附带：`LIST_DIRECTORY /` 只列出目录不列文件，因为 `full_path` 会拼成 `//eeprom.bin`，
`map_filename` 只去掉一个前导 `/` 就变成绝对路径 `/eeprom.bin` → `stat` 失败 →
`GCS_FTP.cpp:158-190` 的 `gen_dir_entry` 把它丢掉。这是 SITL 路径映射的边角行为，与本次阻断无关，
记录在此以免后续把它当成都一次新缺陷。）

---

## 附录 B：回归门

```bash
cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/
```

```text
ℹ tests 242
ℹ suites 0
ℹ pass 242
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 15811.965959
```

```bash
python3 /home/goalizc/ardupilot/Tools/scripts/check_branch_conventions.py --base-branch origin/show-mode
```

```text
~ markdownlint-cli2 not installed.
✓ No RST-style markup in changed markdown files.
✓ No setext/RST underline headings in changed markdown files.

All checks passed.
```

```bash
WAYLAND_DISPLAY=wayland-0 /usr/bin/electron tools/ui_drive.js --no-sandbox \
  --disable-gpu --disable-dev-shm-usage --ozone-platform=wayland \
  --enable-unsafe-swiftshader
```

（输出经 `tail -25` 截取；下面引最后两行与总计行）

```text
PASS  clearing the operator datum falls back to the derived one  -- true true derived
PASS  the grid follows the datum back to the derived one  -- {"ok":true,"z":600}

ui_drive: 101/101 passed
```

```bash
git diff --check        # 退出码 0（无输出）
```

**242 pass / 0 fail**、**ui_drive 101/101 passed**，与前一题冻结时一致；本任务未改任何产品代码
（本提交 `git diff --name-only` 只有本文档一个文件）。
