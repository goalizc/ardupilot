# ShowFile v3 上传基线实测证据（Post-fix：**基线已取得**）

> 日期：2026-09-13（测量窗口 11:31–11:41 本地时间）｜ 计划：`2026-09-13-showfile-stage3-upload-channel.md`（Task 4）｜
> spec：`docs/superpowers/specs/2026-09-13-showfile-v3-and-upload-design.md`（§5.5–§5.6、§7.2–§7.5、§8.1）
> 分支：show-mode（未切换、未推送）
> **测量时提交：`76e1baf184ca3c160a6644749842d8487d24cd80`**（三个阻断修复全部在树中：
> F1 `a3fbe712c7`、F3 `4987fd7481`、F2 `5387c7d3db`，外加 `76e1baf184` 的测试断言收紧）
> 环境：WSL2、Node `v26.8.1`、`nproc` = 16、`MemTotal` = 4008128 kB（约 3.9 GB；空闲可用约 2.7–2.8 GB）
> 二进制：`build/sitl/bin/arducopter`（mtime `2026-09-13T08:51:51`）
> 工具：出厂工具 `Tools/show_gcs/tools/upload_bench.js`、`tools/fleet_probe.js`、
> `tools/sitl_fleet_up.sh`（**没有使用任何 scratch 探针**）
> **本文档取代第一轮的 BLOCKED 版本。** 第一轮的记录（F1/F2/F3 根因分析与诊断复现）逐字保留在
> §附录 B，仅作为根因档案，**其中所有数字都已作废、不得再作为基线引用**。

**结论先行：基线已取得。** 出厂工具在 1 / 3 / 10 机上的 6 次上传全部 `ok`、`failed: 0`，
上传后机上文件字节数与内容逐字节核对无误。瓶颈是**往返次数（round trips）**，不是字节数：
439 KB 对 29 KB 的字节比是 **15.14×**、分片比 **15.05×**、往返比 **14.83×**，而单机池化墙钟比只有
**13.72×**；折算到**每次往返**，两档分别是 **6.97 ms** 与 **6.45 ms**（相差 8%）——成本几乎只跟
往返次数走，与字节数无关。1 / 3 / 10 机的池化墙钟几乎不随飞机数变化（29 KB：885 → 837 → 857 ms；
439 KB：12146 → 12049 → 11876 ms），说明在这台机器上 ≤10 架时**每架独立、完全并行**。

**100 机一档没有取得可用数字**（不是被省略）：100 架 SITL 能全部启动、全部被探针看到、全部对
`OPEN_FILE_WO` 作出应答（100 个 0 字节文件被创建），但这台机器**无法实时运行 100 个仿真实例**
（load average 从 46 涨到 256，16 核），20 s 超时内没有任何一架完成一个 WRITE 分片。作为对照，
同一条 `--drones 10 --concurrency 10` 命令在 10 架机队上 857 ms 全部成功，在 100 架机队上
10/10 全部超时。该失败是**仿真器侧的 CPU 饥饿**，不是上传通道缺陷（§7.1）。

## 1. 环境与命令

### 1.1 机队（四次启动）

```bash
# 第一轮（1 机档）：3 架
/home/goalizc/ardupilot/Tools/show_gcs/tools/sitl_fleet_up.sh 3 14650
# 第二轮（3 机池化）：3 架，重新起（脚本启动时清掉每实例的 show/show.bin）
/home/goalizc/ardupilot/Tools/show_gcs/tools/sitl_fleet_up.sh 3 14650
# 第三轮（10 机池化）：10 架
/home/goalizc/ardupilot/Tools/show_gcs/tools/sitl_fleet_up.sh 10 14650
# 第四轮（100 机尝试）：100 架
/home/goalizc/ardupilot/Tools/show_gcs/tools/sitl_fleet_up.sh 100 14650

# 每轮启动后等它们入网（心跳激活 udpclient）
cd /home/goalizc/ardupilot/Tools/show_gcs && node tools/fleet_probe.js <N> 14650 60
```

sysid ↔ 实例工作目录（由 `sitl.out` 首行确认，例如 `sitl/fleet_udp/0/sitl.out:1:Setting MAV_SYSID=1`，
本轮 100 机启动时 100 个目录全部确认到 `MAV_SYSID=<i+1>`）：

| sysid | SITL 工作目录（= 机上 `/` 的根） |
|---|---|
| 1 | `/home/goalizc/ardupilot/sitl/fleet_udp/0` |
| 2 | `/home/goalizc/ardupilot/sitl/fleet_udp/1` |
| 3 | `/home/goalizc/ardupilot/sitl/fleet_udp/2` |
| … | … |
| 100 | `/home/goalizc/ardupilot/sitl/fleet_udp/99` |

### 1.2 实测用的完整参数（8 次出厂工具运行，逐条照抄）

```bash
cd /home/goalizc/ardupilot/Tools/show_gcs
# R1 1 机 × 29 KB（先小）
node tools/upload_bench.js --drones 1  --kb 29  --concurrency 1  --wait 30
# R2 1 机 × 439 KB（后大）
node tools/upload_bench.js --drones 1  --kb 439 --concurrency 1  --wait 30
# R3 3 机 × 29 KB
node tools/upload_bench.js --drones 3  --kb 29  --concurrency 3  --wait 30
# R4 3 机 × 439 KB
node tools/upload_bench.js --drones 3  --kb 439 --concurrency 3  --wait 30
# R5 10 机 × 29 KB
node tools/upload_bench.js --drones 10 --kb 29  --concurrency 10 --wait 60
# R6 10 机 × 439 KB
node tools/upload_bench.js --drones 10 --kb 439 --concurrency 10 --wait 60
# R7 100 机 × 29 KB（尝试；失败）
node tools/upload_bench.js --drones 100 --kb 29 --concurrency 100 --wait 120
# R8 诊断对照（不是基线行）：在 100 架机队里只选 10 架、并发 10，同一条 R5 命令
node tools/upload_bench.js --drones 10 --kb 29 --concurrency 10 --wait 60
```

出厂工具的默认值（本次只在上面显式给出的地方改动）：`--port 14650`、`--timeout 20000`、
`--path /show/show.bin`、`CHUNK = 239`（`fleet/uploader.js:10`）。

顺序约束（小 → 大）在**每一代机队内**都遵守：R1→R2、R3→R4、R5→R6 都是 29 KB 先、439 KB 后
（100 机那轮 29 KB 就失败了，按顺序约束 439 KB 不再跑）。`OpenFileWO` 用 `O_WRONLY|O_CREAT`
且**没有 `O_TRUNC`**（`GCS_FTP.cpp:447-470`），小文件覆盖大文件会留下陈旧尾巴——所以"先小后大"
是硬约束，且本轮 3 机 / 10 机两代机队在同一批飞机上先写 29696 B、再写 449536 B，
**每一步都现场核对了落盘大小**（§3），没有留下陈旧尾巴。

### 1.3 机队怎么停的、临时状态怎么清的

每轮测量结束用 `job_kill` 取消启动机队的后台任务（脚本 `sitl_fleet_up.sh:29-32` 的
`EXIT/INT/TERM` trap 会 `kill` 它起的所有子进程），然后**用功能方式验证**（本沙箱每次命令
各在自己的 PID 命名空间里，`pgrep` 看不到别的任务，所以用探针 + load 衰减验证）：

```bash
cd /home/goalizc/ardupilot/Tools/show_gcs && node tools/fleet_probe.js <N> 14650 12
```

```text
# 第一代 3 机机队（R1/R2 之后）停掉
[timeout after 12s: 0/3] vehicles=0 elapsed=12s
# 第二代 3 机机队（R3/R4 之后）停掉
[timeout after 12s: 0/3] vehicles=0 elapsed=12s
# 10 机机队（R5/R6 之后）停掉
[timeout after 12s: 0/10] vehicles=0 elapsed=12s
# 100 机机队（R7/R8 之后）停掉
[timeout after 15s: 0/100] vehicles=0 elapsed=15s
```

系统 load 也随之回落（100 机停掉后 `uptime`：256 → 182 → 79），与"进程真的没了"一致。

清理（本任务创建的一切都删掉）：

```bash
cd /home/goalizc/ardupilot
find sitl/fleet_udp -name show.bin | wc -l      # 清理前：100
rm -f  sitl/fleet_udp/*/show/show.bin           # 删掉所有 show 文件
rmdir  sitl/fleet_udp/*/show 2>/dev/null        # 删掉本轮新建的 show/ 目录
for i in $(seq 3 99); do rm -rf "sitl/fleet_udp/$i"; done   # 删掉 10/100 机新增的实例目录
find sitl/fleet_udp -name show.bin -o -name show -type d | wc -l   # 清理后：0
rm -rf /tmp/rssprobe                            # 单实例内存测量用的临时目录
```

另外为估算 100 机可行性，在 `/tmp/rssprobe` 里单独起过 **1 个**临时 SITL
（`-I 200`、端口 14660），用 `ps -o rss=` 量到 RSS = 9600 kB，随后 `kill` 并确认进程消失。
清理后 `sitl/fleet_udp/` 只剩测量前就存在的 `0/ 1/ 2/` 三个目录。

## 2. 原始输出（出厂工具，逐字保留，未改数字）

> 每段都是 `... | tee <文件>` 的完整 stdout。`EXIT=` 是管道左侧 `upload_bench.js` 的退出码，
> 在代码块外单独照抄。

### 2.1 R1 — 1 机 × 29 KB × concurrency 1（sys2）

```bash
node tools/upload_bench.js --drones 1 --kb 29 --concurrency 1 --wait 30
```

```text
bench: 1 vehicle(s), 29 KB (29696 B, 125 chunks, 127 round trips/drone), concurrency 1
  sys2 ok 885 ms
{
  "drones": 1,
  "ok": 1,
  "failed": 0,
  "bytes": 29696,
  "chunks": 125,
  "roundTrips": 127,
  "wallMs": 885,
  "perDroneMs": 885,
  "poolWallMs": 885,
  "concurrency": 1,
  "kb": 29,
  "wallMsMeaning": "slowest single-drone attempt, timeouts included",
  "poolWallMsMeaning": "whole pool, first launch to last completion"
}
```

`EXIT=0`

### 2.2 R2 — 1 机 × 439 KB × concurrency 1（sys3）

```bash
node tools/upload_bench.js --drones 1 --kb 439 --concurrency 1 --wait 30
```

```text
bench: 1 vehicle(s), 439 KB (449536 B, 1881 chunks, 1883 round trips/drone), concurrency 1
  sys3 ok 12145 ms
{
  "drones": 1,
  "ok": 1,
  "failed": 0,
  "bytes": 449536,
  "chunks": 1881,
  "roundTrips": 1883,
  "wallMs": 12145,
  "perDroneMs": 12145,
  "poolWallMs": 12146,
  "concurrency": 1,
  "kb": 439,
  "wallMsMeaning": "slowest single-drone attempt, timeouts included",
  "poolWallMsMeaning": "whole pool, first launch to last completion"
}
```

`EXIT=0`

### 2.3 R3 — 3 机 × 29 KB × concurrency 3

```bash
node tools/upload_bench.js --drones 3 --kb 29 --concurrency 3 --wait 30
```

```text
bench: 3 vehicle(s), 29 KB (29696 B, 125 chunks, 127 round trips/drone), concurrency 3
  sys1 ok 825 ms
  sys2 ok 829 ms
  sys3 ok 835 ms
{
  "drones": 3,
  "ok": 3,
  "failed": 0,
  "bytes": 89088,
  "chunks": 375,
  "roundTrips": 381,
  "wallMs": 835,
  "perDroneMs": 830,
  "poolWallMs": 837,
  "concurrency": 3,
  "kb": 29,
  "wallMsMeaning": "slowest single-drone attempt, timeouts included",
  "poolWallMsMeaning": "whole pool, first launch to last completion"
}
```

`EXIT=0`

### 2.4 R4 — 3 机 × 439 KB × concurrency 3

```bash
node tools/upload_bench.js --drones 3 --kb 439 --concurrency 3 --wait 30
```

```text
bench: 3 vehicle(s), 439 KB (449536 B, 1881 chunks, 1883 round trips/drone), concurrency 3
  sys1 ok 11847 ms
  sys2 ok 11957 ms
  sys3 ok 12048 ms
{
  "drones": 3,
  "ok": 3,
  "failed": 0,
  "bytes": 1348608,
  "chunks": 5643,
  "roundTrips": 5649,
  "wallMs": 12048,
  "perDroneMs": 11951,
  "poolWallMs": 12049,
  "concurrency": 3,
  "kb": 439,
  "wallMsMeaning": "slowest single-drone attempt, timeouts included",
  "poolWallMsMeaning": "whole pool, first launch to last completion"
}
```

`EXIT=0`

### 2.5 R5 — 10 机 × 29 KB × concurrency 10

```bash
node tools/upload_bench.js --drones 10 --kb 29 --concurrency 10 --wait 60
```

```text
bench: 10 vehicle(s), 29 KB (29696 B, 125 chunks, 127 round trips/drone), concurrency 10
  sys9 ok 845 ms
  sys10 ok 821 ms
  sys1 ok 855 ms
  sys2 ok 819 ms
  sys3 ok 832 ms
  sys4 ok 836 ms
  sys5 ok 794 ms
  sys6 ok 847 ms
  sys7 ok 825 ms
  sys8 ok 852 ms
{
  "drones": 10,
  "ok": 10,
  "failed": 0,
  "bytes": 296960,
  "chunks": 1250,
  "roundTrips": 1270,
  "wallMs": 855,
  "perDroneMs": 833,
  "poolWallMs": 857,
  "concurrency": 10,
  "kb": 29,
  "wallMsMeaning": "slowest single-drone attempt, timeouts included",
  "poolWallMsMeaning": "whole pool, first launch to last completion"
}
```

`EXIT=0`

### 2.6 R6 — 10 机 × 439 KB × concurrency 10

```bash
node tools/upload_bench.js --drones 10 --kb 439 --concurrency 10 --wait 60
```

```text
bench: 10 vehicle(s), 439 KB (449536 B, 1881 chunks, 1883 round trips/drone), concurrency 10
  sys1 ok 11798 ms
  sys2 ok 11846 ms
  sys3 ok 11874 ms
  sys4 ok 11783 ms
  sys5 ok 11827 ms
  sys6 ok 11836 ms
  sys7 ok 11824 ms
  sys8 ok 11870 ms
  sys9 ok 11784 ms
  sys10 ok 11821 ms
{
  "drones": 10,
  "ok": 10,
  "failed": 0,
  "bytes": 4495360,
  "chunks": 18810,
  "roundTrips": 18830,
  "wallMs": 11874,
  "perDroneMs": 11826,
  "poolWallMs": 11876,
  "concurrency": 10,
  "kb": 439,
  "wallMsMeaning": "slowest single-drone attempt, timeouts included",
  "poolWallMsMeaning": "whole pool, first launch to last completion"
}
```

`EXIT=0`

### 2.7 R7 — 100 机 × 29 KB × concurrency 100（**失败**，100/100 超时）

```bash
node tools/upload_bench.js --drones 100 --kb 29 --concurrency 100 --wait 120
```

```text
bench: 100 vehicle(s), 29 KB (29696 B, 125 chunks, 127 round trips/drone), concurrency 100
  sys35 FAIL 20036 ms timeout
  sys36 FAIL 20034 ms timeout
  sys58 FAIL 20034 ms timeout
  sys67 FAIL 20021 ms timeout
  sys3 FAIL 20026 ms timeout
  sys81 FAIL 20026 ms timeout
  sys14 FAIL 20042 ms timeout
  sys72 FAIL 20041 ms timeout
  sys2 FAIL 20041 ms timeout
  sys56 FAIL 20042 ms timeout
  sys54 FAIL 20042 ms timeout
  sys100 FAIL 20042 ms timeout
  sys62 FAIL 20042 ms timeout
  sys20 FAIL 20042 ms timeout
  sys59 FAIL 20042 ms timeout
  sys48 FAIL 20042 ms timeout
  sys32 FAIL 20041 ms timeout
  sys4 FAIL 20041 ms timeout
  sys41 FAIL 20026 ms timeout
  sys40 FAIL 20018 ms timeout
  sys71 FAIL 20015 ms timeout
  sys70 FAIL 20106 ms timeout
  sys66 FAIL 20094 ms timeout
  sys89 FAIL 20094 ms timeout
  sys37 FAIL 20094 ms timeout
  sys85 FAIL 20094 ms timeout
  sys69 FAIL 20094 ms timeout
  sys1 FAIL 20094 ms timeout
  sys63 FAIL 20094 ms timeout
  sys78 FAIL 20094 ms timeout
  sys80 FAIL 20094 ms timeout
  sys39 FAIL 20094 ms timeout
  sys43 FAIL 20094 ms timeout
  sys75 FAIL 20094 ms timeout
  sys11 FAIL 20093 ms timeout
  sys27 FAIL 20093 ms timeout
  sys83 FAIL 20093 ms timeout
  sys79 FAIL 20093 ms timeout
  sys98 FAIL 20093 ms timeout
  sys10 FAIL 20093 ms timeout
  sys84 FAIL 20093 ms timeout
  sys96 FAIL 20093 ms timeout
  sys29 FAIL 20093 ms timeout
  sys16 FAIL 20093 ms timeout
  sys25 FAIL 20093 ms timeout
  sys34 FAIL 20093 ms timeout
  sys45 FAIL 20093 ms timeout
  sys7 FAIL 20093 ms timeout
  sys52 FAIL 20093 ms timeout
  sys97 FAIL 20093 ms timeout
  sys22 FAIL 20093 ms timeout
  sys99 FAIL 20084 ms timeout
  sys8 FAIL 20084 ms timeout
  sys23 FAIL 20084 ms timeout
  sys49 FAIL 20084 ms timeout
  sys33 FAIL 20084 ms timeout
  sys73 FAIL 20084 ms timeout
  sys44 FAIL 20084 ms timeout
  sys57 FAIL 20084 ms timeout
  sys24 FAIL 20084 ms timeout
  sys53 FAIL 20084 ms timeout
  sys87 FAIL 20084 ms timeout
  sys28 FAIL 20084 ms timeout
  sys5 FAIL 20083 ms timeout
  sys93 FAIL 20083 ms timeout
  sys65 FAIL 20083 ms timeout
  sys19 FAIL 20083 ms timeout
  sys13 FAIL 20083 ms timeout
  sys86 FAIL 20083 ms timeout
  sys60 FAIL 20083 ms timeout
  sys55 FAIL 20083 ms timeout
  sys9 FAIL 20083 ms timeout
  sys77 FAIL 20083 ms timeout
  sys30 FAIL 20083 ms timeout
  sys17 FAIL 20083 ms timeout
  sys6 FAIL 20083 ms timeout
  sys26 FAIL 20083 ms timeout
  sys15 FAIL 20083 ms timeout
  sys74 FAIL 20083 ms timeout
  sys38 FAIL 20083 ms timeout
  sys51 FAIL 20083 ms timeout
  sys95 FAIL 20083 ms timeout
  sys76 FAIL 20083 ms timeout
  sys46 FAIL 20082 ms timeout
  sys68 FAIL 20082 ms timeout
  sys82 FAIL 20082 ms timeout
  sys92 FAIL 20082 ms timeout
  sys18 FAIL 20082 ms timeout
  sys91 FAIL 20082 ms timeout
  sys64 FAIL 20082 ms timeout
  sys21 FAIL 20082 ms timeout
  sys31 FAIL 20082 ms timeout
  sys12 FAIL 20082 ms timeout
  sys88 FAIL 20082 ms timeout
  sys90 FAIL 20082 ms timeout
  sys42 FAIL 20081 ms timeout
  sys47 FAIL 20081 ms timeout
  sys61 FAIL 20081 ms timeout
  sys94 FAIL 20081 ms timeout
  sys50 FAIL 20062 ms timeout
{
  "drones": 100,
  "ok": 0,
  "failed": 100,
  "bytes": 2969600,
  "chunks": 12500,
  "roundTrips": 12700,
  "wallMs": 20106,
  "perDroneMs": 0,
  "poolWallMs": 20193,
  "concurrency": 100,
  "kb": 29,
  "wallMsMeaning": "slowest single-drone attempt, timeouts included",
  "poolWallMsMeaning": "whole pool, first launch to last completion"
}
```

`EXIT=1`

> 这一行的 `chunks: 12500` / `roundTrips: 12700` 是**计划值**（`summarise` 按每机计划累加），
> **不是实际完成的往返**：`ok: 0`，实际只完成了 100 次 OPEN（§3.7）。

### 2.8 R8 — 诊断对照（100 架机队里选 10 架 × 29 KB × concurrency 10，**不是基线行**）

同一条 R5 命令，唯一差别是机队里有 100 架而不是 10 架。

```bash
node tools/upload_bench.js --drones 10 --kb 29 --concurrency 10 --wait 60
```

```text
bench: 10 vehicle(s), 29 KB (29696 B, 125 chunks, 127 round trips/drone), concurrency 10
  sys87 FAIL 20004 ms timeout
  sys12 FAIL 20002 ms timeout
  sys16 FAIL 20002 ms timeout
  sys89 FAIL 20002 ms timeout
  sys9 FAIL 20003 ms timeout
  sys92 FAIL 20003 ms timeout
  sys75 FAIL 20003 ms timeout
  sys83 FAIL 20003 ms timeout
  sys86 FAIL 20004 ms timeout
  sys82 FAIL 20003 ms timeout
{
  "drones": 10,
  "ok": 0,
  "failed": 10,
  "bytes": 296960,
  "chunks": 1250,
  "roundTrips": 1270,
  "wallMs": 20004,
  "perDroneMs": 0,
  "poolWallMs": 20041,
  "concurrency": 10,
  "kb": 29,
  "wallMsMeaning": "slowest single-drone attempt, timeouts included",
  "poolWallMsMeaning": "whole pool, first launch to last completion"
}
```

`EXIT=1`

## 3. 机上落盘（不能只看 ACK）：实际路径与 `ls -l`

机上路径 = **SITL 进程工作目录** + 请求路径。请求是 `/show/show.bin`（`fleet/uploader.js:11`），
所以 sys1/2/3 的目标分别是 `sitl/fleet_udp/0|1|2/show/show.bin`。映射依据：
`libraries/AP_Filesystem/AP_Filesystem_posix.cpp:55-64`（SITL 下 `map_filename` 把开头的 `/`
去掉，即相对 cwd）。**仓库根的 `show/show.bin` 与本轮无关**：它是 175 字节、mtime 08:51 的旧
SITL（cwd = 仓库根）留下的陈旧产物，本轮从未写入（§3.6）。

每次上传后都跑（任务书 Step 3 的命令）：

```bash
find /home/goalizc/ardupilot/sitl/fleet_udp -name show.bin -printf '%p %s bytes\n' | sort
ls -l /home/goalizc/ardupilot/sitl/fleet_udp/*/show/
```

### 3.1 R1（29 KB → sys2，`1/`）之后

```text
sitl/fleet_udp/1/show/show.bin 29696 bytes
```

```text
sitl/fleet_udp/0/show/:
总计 0

sitl/fleet_udp/1/show/:
总计 32
-rw-r--r-- 1 goalizc goalizc 29696  9月13日 11:31 show.bin

sitl/fleet_udp/2/show/:
总计 0
```

任务书给的 `ls -l /home/goalizc/ardupilot/show/show.bin || find ...` 命令在本机**命中前者**
（陈旧产物存在），输出为：

```text
-rw-r--r-- 1 goalizc goalizc 175  9月13日 08:51 /home/goalizc/ardupilot/show/show.bin
```

即：那条命令因为 `ls` 成功而短路，**它证明的只是旧产物存在**；真实落盘事实以 `find` 的
`sitl/fleet_udp/1/show/show.bin 29696 bytes` 为准。

### 3.2 R2（439 KB → sys3，`2/`）之后

```text
sitl/fleet_udp/1/show/show.bin 29696 bytes
sitl/fleet_udp/2/show/show.bin 449536 bytes
```

```text
sitl/fleet_udp/0/show/:
总计 0

sitl/fleet_udp/1/show/:
总计 32
-rw-r--r-- 1 goalizc goalizc 29696  9月13日 11:31 show.bin

sitl/fleet_udp/2/show/:
总计 440
-rw-r--r-- 1 goalizc goalizc 449536  9月13日 11:31 show.bin
```

**内容校验**（不只比大小）：出厂工具写的是确定性序列 `i & 0xff`（`makeBenchBuffer`），
所以可以把机上文件与期望序列逐字节比较：

```bash
node -e '
const fs=require("fs");
for (const [p,n] of [["sitl/fleet_udp/1/show/show.bin",29696],["sitl/fleet_udp/2/show/show.bin",449536]]) {
  const b=fs.readFileSync(p);
  let ok=b.length===n;
  for (let i=0;ok&&i<b.length;i++) if (b[i]!==(i&0xff)) ok=false;
  console.log(p, b.length, "content-matches-expected:", ok);
}'
```

```text
sitl/fleet_udp/1/show/show.bin 29696 content-matches-expected: true
sitl/fleet_udp/2/show/show.bin 449536 content-matches-expected: true
```

### 3.3 R3 / R4（3 机，先 29 KB 再 439 KB）之后

```text
# R3 之后（3 机各 29696 B）
sitl/fleet_udp/0/show/show.bin 29696 bytes
sitl/fleet_udp/1/show/show.bin 29696 bytes
sitl/fleet_udp/2/show/show.bin 29696 bytes

# R4 之后（同一批飞机改写成 449536 B——小→大，整文件被覆盖，没有陈旧尾巴）
sitl/fleet_udp/0/show/show.bin 449536 bytes
sitl/fleet_udp/1/show/show.bin 449536 bytes
sitl/fleet_udp/2/show/show.bin 449536 bytes
```

### 3.4 R5 / R6（10 机，先 29 KB 再 439 KB）之后

```text
# R5（10 机 × 29 KB）之后
sitl/fleet_udp/0/show/show.bin 29696 bytes
sitl/fleet_udp/1/show/show.bin 29696 bytes
sitl/fleet_udp/2/show/show.bin 29696 bytes
sitl/fleet_udp/3/show/show.bin 29696 bytes
sitl/fleet_udp/4/show/show.bin 29696 bytes
sitl/fleet_udp/5/show/show.bin 29696 bytes
sitl/fleet_udp/6/show/show.bin 29696 bytes
sitl/fleet_udp/7/show/show.bin 29696 bytes
sitl/fleet_udp/8/show/show.bin 29696 bytes
sitl/fleet_udp/9/show/show.bin 29696 bytes

# R6（10 机 × 439 KB）之后：同一批飞机改写成 449536 B
sitl/fleet_udp/0/show/show.bin 449536 bytes
sitl/fleet_udp/1/show/show.bin 449536 bytes
sitl/fleet_udp/2/show/show.bin 449536 bytes
sitl/fleet_udp/3/show/show.bin 449536 bytes
sitl/fleet_udp/4/show/show.bin 449536 bytes
sitl/fleet_udp/5/show/show.bin 449536 bytes
sitl/fleet_udp/6/show/show.bin 449536 bytes
sitl/fleet_udp/7/show/show.bin 449536 bytes
sitl/fleet_udp/8/show/show.bin 449536 bytes
sitl/fleet_udp/9/show/show.bin 449536 bytes
```

R6 之后对全部 10 个文件做了与 §3.2 相同的逐字节内容校验，结果：

```text
sitl/fleet_udp/0/show/show.bin 449536 content-ok: true
sitl/fleet_udp/1/show/show.bin 449536 content-ok: true
sitl/fleet_udp/2/show/show.bin 449536 content-ok: true
sitl/fleet_udp/3/show/show.bin 449536 content-ok: true
sitl/fleet_udp/4/show/show.bin 449536 content-ok: true
sitl/fleet_udp/5/show/show.bin 449536 content-ok: true
sitl/fleet_udp/6/show/show.bin 449536 content-ok: true
sitl/fleet_udp/7/show/show.bin 449536 content-ok: true
sitl/fleet_udp/8/show/show.bin 449536 content-ok: true
sitl/fleet_udp/9/show/show.bin 449536 content-ok: true
ALL true
```

### 3.5 每次机队启动时 `show/show.bin` 都被清掉（F2 的落盘行为）

三代机队（3 / 3 / 10 / 100 共四次启动）在启动后立刻检查：

```bash
find sitl/fleet_udp -name show.bin -printf '%p %s bytes\n'   # 无输出
```

无输出 = 每一代机队都是"干净开局"，与 `sitl_fleet_up.sh:49-55` 的
`mkdir -p "$dir/show"` + `rm -f "$dir/show/show.bin"` 一致。

### 3.6 仓库根 `show/show.bin`（陈旧产物，未使用）

```text
-rw-r--r-- 1 goalizc goalizc 175  9月13日 08:51 /home/goalizc/ardupilot/show/show.bin
```

mtime 08:51 早于本轮测量窗口（11:31–11:41），大小 175 B 与本轮任何一次上传都不匹配。
**它不是本轮任何一次上传的落盘结果。**

### 3.7 R7（100 机，失败）之后：100 个 0 字节文件

```text
sitl/fleet_udp/0/show/show.bin 0 bytes
sitl/fleet_udp/10/show/show.bin 0 bytes
...
total files: 100
```

100 个文件**全部存在且为 0 字节** → 100/100 的 `OPEN_FILE_WO` 都被固件接受并执行了
（F1/F2 的修复在 100 机规模上成立），但 20 s 内**没有一个 WRITE 分片落盘**，
说明超时不是"路径不通"，而是应答/数据帧没能在超时内往返（§7.1）。
R8（100 架里选 10 架）之后，落盘分布是：`95 × 0 B`、`2 × 239 B`、`3 × 478 B`——
有个别飞机在 20 s 内推进了 1–2 个分片，进一步说明是"极慢"而不是"完全不通"。

## 4. 对照表：439 KB vs 29 KB × 1 / 3 / 10 /（100 尝试）

列按任务书要求给 `roundTrips`、`poolWallMs`、`perDroneMs`、`failed`；另附 `ok` / `wallMs` 便于核对。
`roundTrips`/`chunks` 是 JSON 里打印的值（`summarise` 按每机计划累加，**是计划值**）。

| 文件 | 机队 | `ok` | `failed` | `chunks`（总） | `roundTrips`（总） | `poolWallMs` | `perDroneMs` | `wallMs` | 来源 |
|---|---|---|---|---|---|---|---|---|---|
| 29 KB | 1 | 1 | 0 | 125 | 127 | 885 | 885 | 885 | §2.1 R1 |
| 439 KB | 1 | 1 | 0 | 1881 | 1883 | 12146 | 12145 | 12145 | §2.2 R2 |
| 29 KB | 3 | 3 | 0 | 375 | 381 | 837 | 830 | 835 | §2.3 R3 |
| 439 KB | 3 | 3 | 0 | 5643 | 5649 | 12049 | 11951 | 12048 | §2.4 R4 |
| 29 KB | 10 | 10 | 0 | 1250 | 1270 | 857 | 833 | 855 | §2.5 R5 |
| 439 KB | 10 | 10 | 0 | 18810 | 18830 | 11876 | 11826 | 11874 | §2.6 R6 |
| 29 KB | 100 | **0** | **100** | 12500（计划） | 12700（计划） | 20193 | 0 | 20106 | §2.7 R7（全部 `timeout`） |
| 439 KB | 100 | — | — | — | — | — | — | — | **未跑**（顺序约束小→大，29 KB 已失败；且该机队不实时，见 §7.1） |

折算成**每次上传、每架飞机**（消除机队规模）：

| 文件 | 机数 | 往返/机 | `poolWallMs` | 每次往返 | 有效吞吐/机 |
|---|---|---|---|---|---|
| 29 KB | 1 | 127 | 885 | 6.97 ms | 33.6 kB/s |
| 439 KB | 1 | 1883 | 12146 | 6.45 ms | 37.0 kB/s |
| 29 KB | 10 | 127 | 857 | 6.75 ms（池化口径） | 34.6 kB/s |
| 439 KB | 10 | 1883 | 11876 | 6.31 ms（池化口径） | 37.9 kB/s |

（kB = 1000 B；"池化口径"= `poolWallMs` ÷ 每机往返数，因为在 10 机时 10 条会话是并行的，
这个值代表"每条会话一次往返"的等效成本。）

## 5. 结论：瓶颈是**往返次数**，不是字节

同一台机器、同一协议、出厂工具，1 机档的两行（§2.1 / §2.2）：

| | 29 KB | 439 KB | 比值 |
|---|---|---|---|
| 字节 | 29696 | 449536 | **15.14×** |
| `chunks`（分片） | 125 | 1881 | 15.05× |
| `roundTrips`（= chunks + 2） | 127 | 1883 | **14.83×** |
| `poolWallMs`（单机） | 885 | 12146 | **13.72×** |
| **每次往返**（`poolWallMs` ÷ 往返） | **6.97 ms** | **6.45 ms** | **0.93×** |
| 有效吞吐（字节 ÷ 时间） | 33.6 kB/s | 37.0 kB/s | 1.10× |

算式（全部用表里的观测值，未做任何外推）：

* 字节涨 15.14×，往返涨 14.83×，耗时只涨 13.72×；
* 两档的**每次往返成本几乎相同**（6.97 ms vs 6.45 ms，差 8%，且小文件那档更贵——
  因为 125 个分片里 OPEN/TERMINATE 与首包的固定开销占比更大）；
* 有效吞吐在两档几乎相同（33.6 → 37.0 kB/s），说明链路**不是带宽受限**，而是**延迟受限**：
  每个 WRITE 只带 239 B（固件 FAB 的 `size` 是 `uint8`，`fleet/uploader.js:6-9`），
  而一个分片要等一个完整往返（`fleet/uploader.js` 是严格 stop-and-wait，一次只有一个 WRITE 在途）。
  239 B ÷ 6.5 ms ≈ **37 kB/s 就是这条链路的天花板**，与文件大小无关。

机队维度（§2.3–§2.6）进一步确认：**≤10 架时每架独立、池化墙钟不随飞机数增长**。

| 文件 | 1 机 | 3 机 | 10 机 |
|---|---|---|---|
| 29 KB `poolWallMs` | 885 ms | 837 ms | 857 ms |
| 439 KB `poolWallMs` | 12146 ms | 12049 ms | 11876 ms |
| 29 KB 池化往返速率 | 143.5 往返/s | 455 往返/s | 1482 往返/s |
| 439 KB 池化往返速率 | 155.0 往返/s | 469 往返/s | 1586 往返/s |

10 机池化速率 ≈ 单机的 10 倍（1482/143.5 = 10.3×；1586/155.0 = 10.2×），即**10 条会话完全并行、
没有相互拖慢**。所以"上传慢"的唯一杠杆是**减少每架飞机的往返次数**，或**把每次往返的等待摊薄
（流水线 depth > 1）**；单纯压缩字节只有在它**按比例减少分片数**时才等价有效——因为
`chunks = ceil(bytes/239)`，这两者在这条 stop-and-wait 链路上是同一件事。

## 6. 建议（据本轮实测给出，不拍板）

### 6.1 ε 默认值：**维持 spec §5.5 的 1 cm**

* 实测支撑：ε = 1 cm 对应的 v3 典型档（≈29 KB / 125 分片）**单机 885 ms、10 机池化 857 ms**
  （§2.1、§2.5），每架飞机的上传时间不到 1 秒——本轮没有任何"必须放宽 ε"的压力。
* 换算（spec §5.6）：`Δt ≤ √(8·R·ε)/v` → 采样间隔 ∝ √ε → 样本数（≈分片数）∝ 1/√ε。
  因此 ε 从 1 cm 放宽到 3 cm 只把分片数降到 `1/√3` ≈ **−42%**（125 → 约 72 片），
  单机时间从 885 ms 降到约 **0.51 s**（按 §5 的 6.97 ms/往返折算，是**估算**不是实测）。
  想让 29 KB 变成 3 KB 需要 ε 放大约 100 倍——远超 §5.5 的 10 cm 上限，不可行。
* 结论：**默认 1 cm；把"放宽 ε"留作千架时的操作杠杆**，且它只能带来约 40% 量级的收益，
  不是数量级杠杆。

### 6.2 分片策略：**`CHUNK = 239` 不动，第一优先是流水线（depth > 1）**

* 239 B 是协议上限（`uint8 size` 字段），**不能加大**；本轮 125/1881 分片在固件侧全部正常
  （含末片余数：449536 = 1880×239 + 216），没有出现分片相关 NAK。
* 真正的杠杆是 spec §7.3 的**请求流水线**：实测每次往返 6.45–6.97 ms，而每个分片只带 239 B。
  按这个单价外推（**估算**）：depth = 4 可把 439 KB 单机从 12.1 s 压到约 3 s 量级、
  29 KB 从 0.89 s 压到约 0.25 s 量级。**建议把流水线作为上传通道的第一优化项**，
  优先级高于改 chunk 或压缩。
* 断点续传（§7.3）本轮**未被压到**（没有故障注入）；它与实测的 stop-and-wait 语义不冲突，
  但"能省多少"没有数据。

### 6.3 是否值得上压缩：**本期不值得，先不要做**

* 数据：v3 典型档已经是 29 KB / 125 分片 / 单机 0.885 s。假设压缩率 2×（对位置样本这类
  浮点数据不算保守），分片降到约 62.5 片，按 6.97 ms/往返折算单机约 **0.44 s**，
  **只省约 0.45 s/架**（**估算**）。
* 代价：新增一条固件解码路径、v3 的 CRC/黄金文件体系要多覆盖一层不一致面（spec §4/§8.5）。
* 对照：同样的 0.45 s 量级收益，用流水线 depth = 2 就能拿到，且**不动文件格式**。
* 结论：**v3 先按未压缩格式落地**；只有当"千架实测显示总窗口不达标、且流水线已经用满"时再评估压缩。

### 6.4 `upload.target_window_min` 的参考值：**维持 §7.5 的"可配、默认关闭/仅告警"，暂不钉数字**

* 本轮拿到的可用锚点（localhost 地板值）：
  * **每次往返 6.45–6.97 ms**（同一架飞机、同一链路，stable across 29 KB / 439 KB）；
  * **单机 v3（127 次往返）885 ms**、**单机 v2（1883 次往返）12146 ms**；
  * **每架飞机的往返速率 ≈ 143–155 往返/s**；
  * **≤10 架时池化墙钟 ≈ 最快的单机时间**（并发 = 机数时，池化墙钟由最慢的那一架决定，
    本轮 1/3/10 三档分别为 885/837/857 ms 与 12146/12049/11876 ms）。
* **不可用的锚点**：100 机一档没有测到（§7.1），所以"≥10 架以后 GCS 侧能不能保持并发"
  **没有数据**。任何把 1000 架窗口写成 `单机时间 × 1` 的外推都是未经测量的。
* 建议：本期只保留"报警不阻断"的语义；若必须先给一个参考量，就用
  `窗口 ≈ 机数 × 每机往返数 × 6.7 ms ÷ 并发度`（**估算式**，6.7 ms 是本轮实测的单次往返地板），
  并明确标注它只在"并发度 = 机数且 GCS/链路不饱和"的假设下成立——而这个假设**只验证到 10 架**。

## 7. 未做 / 受限项（如实列出）

1. **100 机一档没有取得可用数字，且原因是仿真器而非通道。** 现象：100 架 SITL 全部启动
   （100 个 `sitl.out` 都有 `Setting MAV_SYSID=`）、`fleet_probe.js 100` 在 8 s 内看到
   `vehicles=100`、100 个 `OPEN_FILE_WO` 全部被应答（100 个 0 字节文件，§3.7）；
   但 R7（并发 100）与 R8（并发 10）**全部 20 s 超时**，`ok: 0`。同期系统 load average：
   机队起来 20 s 时 46 → 115 → 155 → 197 → 220 → 256（`nproc` = 16），
   期间单独量到的 SITL 常驻内存只有约 9.6 MB（RSS），**瓶颈是 CPU 而不是内存**。
   机理（读代码得出，不是实测）：SITL 的帧同步用"睡眠欠债"（`libraries/SITL/SIM_Aircraft.cpp:297-337`），
   一旦某一帧超时，`sleep_debt_us` 变负（下限 −100 ms），**只要欠债为负就完全不 sleep**；
   100 个实例在 16 核上互相抢占 → 每个都持续落在实时线后面 → 全部 100% 占着 CPU 空转，
   谁也追不上（这就是 load 一路涨到 256 的机制）。因此这台机器上 100 机的"上传计时"
   量的是仿真器饥饿，不是链路能力；**这一格记为"未取得"，不做估算、不填假数**。
2. **R7/R8 的数字不是基线。** `ok: 0`、`perDroneMs: 0`，只有"计划值"和超时时间，
   它们的作用是证明①100 机路由与 OPEN 通路成立、②失败可归因于机队不自实时。
3. **439 KB × 100 未跑**：顺序约束要求小→大，而 29 KB 在 100 机上已经失败；即使跑，
   在同一个饥饿机队上也拿不到可用数字。
4. **没有丢包 / 乱序 / 重传 / 断链注入**，分级重试与断点续传（spec §7.3）**完全未被压到**；
   本轮所有成功样本都是 localhost、零丢包的理想链路。
5. **每次往返 6.45–6.97 ms 是 localhost 地板**：没有电台、没有空中速率限制、没有远距离 RTT。
   真机链路的单次往返只会更差，而"耗时 ≈ 往返次数 × 单次往返"这个结论在真机上只会更明显。
6. **单机两档落在不同飞机上**（29 KB → sys2，439 KB → sys3），所以 1 机档没有在**同一架**
   飞机上验证"小→大覆盖、无陈旧尾巴"；这个覆盖验证是在 3 机 / 10 机两代机队上做的
   （同一批飞机先 29696 B 后 449536 B，每一步都核对了大小，§3.3/§3.4）。
7. **内容校验用的是确定性序列 `i & 0xff` 的逐字节比较**，没有跑固件的 `CalcFileCRC32`
   或任何端到端 CRC（spec §7.4 的"跳过未变文件"也尚未实现）。
8. **"落盘"在 SITL 下就是宿主文件系统的文件**（`AP_Filesystem_posix`）：没有 SD 卡的写延迟、
   扇区擦写、FAT 目录项开销；真机上的落盘时间与失败模式（写满、掉卡）本轮都没有覆盖。
9. **10 机以上的池化行为没有数据**：并发上限、GCS 侧事件循环、UDP 接收缓冲在 100 条会话下
   会不会丢帧，本轮都测不到（R7/R8 被仿真器饥饿掩盖）。
10. **本轮 create 的一切临时状态都已清理**（§1.3）；未提交的 scratch 脚本一个都没有用在本报告的
    任何数字上（上一轮的 scratch 探针结论已随 §附录 B 一起作废）。

## 附录 A：本轮回归门

```bash
cd /home/goalizc/ardupilot/Tools/show_gcs && node --test test/
```

```text
ℹ tests 251
ℹ suites 0
ℹ pass 251
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 15587.461981
```

```bash
cd /home/goalizc/ardupilot && git diff --check    # 退出码 0，无输出
```

```bash
python3 /home/goalizc/ardupilot/Tools/scripts/check_branch_conventions.py --base-branch origin/show-mode
```

```text
Checking 35 commit(s) since origin/show-mode...

✓ No merge commits.
✓ No fixup! commits.
✓ All commit messages have well-formed subsystem tags.
✓ All commits touch a single allowed subsystem.
✓ All commit subject lines within 160 characters.
✓ No unacceptable author emails.
✓ All submodule updates are isolated in their own commits.
~ Submodule reference check only applies to master-targeting PRs.
✓ board_types.txt not changed (board ID check).
✓ No changed source files lose their trailing newline.
~ markdownlint-cli2 not installed.
✓ No RST-style markup in changed markdown files.
✓ No setext/RST underline headings in changed markdown files.

All checks passed.
```

本任务只改这一个 docs 文件；三个阻断修复（`a3fbe712c7`、`4987fd7481`、`5387c7d3db`）与
`76e1baf184` 都是**测量之前**已在树中的提交，本轮未改任何产品代码。

## 附录 B：被取代的 BLOCKED 记录（第一轮，2026-09-13；逐字保留）

> **SUPERSEDED / 已作废。** 以下是第一轮的完整记录：那一轮**没有取得任何基线**，
> 它的价值在于定位了 F1/F2/F3 三个阻断的根因。三个阻断随后分别由
> `a3fbe712c7`（F1：去掉 3 字节前缀后再解 FAB）、`4987fd7481`（F3：seq 每链路单调分配 +
> 回复必须匹配 `reqOpcode` 与 `seq+1`）、`5387c7d3db`（F2：`sitl_fleet_up.sh` 建 `show/`
> 并清理陈旧 `show.bin`）修复，本轮（正文 §1–§7）是在这三个修复之上的重测。
> 下面文字里的 **§1–§7、附录 A、附录 B 都是第一轮的旧编号**，与正文同名小节无关；
> 其中的所有数字（包括 scratch 探针的 6.6–8.0 ms/往返）**一律不得再作为基线引用**。

**———— 以下为第一轮原文（archive），此后直到文件结尾不再有本轮的评论 ————**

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
