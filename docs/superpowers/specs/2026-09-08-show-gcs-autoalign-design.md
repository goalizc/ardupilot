# ShowGCS 自动对齐（智能摆位）设计

> 日期：2026-09-08
> 状态：评审中
> 子系统：GCS（`Tools: show_gcs`）
> 前置：本 spec 建立在「坐标 x=东/y=北/z=上」与 GCS 二维视图重构（已有 spec `2026-09-07-show-gcs-coordinate-xeyn-rework.md`）之上。

## 1. 目标与范围

把「对齐舞步朝向」重做为一个**智能摆位工具**：给定各机实际位置 + 舞步文件 designed 模板，自动计算**最优舞步原点（lat/lng）** 与 **最优舞步旋转角 θ**，使所有舞步位点（经旋转 + 原点平移后）与实际机位**一一对应**且**总偏离距离平方和最小**。

它本质是一个「比手动匹配更快更准」的智能工具——产出与人工匹配一致，但一次性全局最优、不依赖人工试错。

### 明确不做（解耦）
- **不写固件**、不做 GCS→飞控通信、不讨论「何时写入飞控」——这些与本功能无关，另行处理。
- **不改动** 固件 `AC_ShowManager` 参数语义。
- **不做** 实时（每个 snapshot）自动重算——仅手动触发、结果缓存（避免机位在动导致画面抖动）。
- **不引入** 新依赖违背 AGENTS 固件约束（本功能是 GCS 工具，可用 npm 依赖，见 §6）。

### 成功标准
- 给定一组机位（经纬度）+ 舞步模板，`autoalign` 返回的 origin + θ 使 totalDev 最小。
- 配对结果一一对应、无冲突（一个舞步位点不被多机位争用、一架机不服务两个舞步位点）。
- GCS 应用该 origin + θ 后，二维视图里舞步位点与实际机位明显贴合（手动匹配能达到的水准）。

## 2. 算法（纯函数模块 `fleet/autoalign.js`）

### 2.1 接口
```js
align({ positions: [{ lat, lng }], designed: [{ x, y }] })
  -> {
       origin:   { lat, lng },      // 最优舞步原点
       rotationDeg: number,        // 最优舞步旋转角 θ（绕原点，CW，北→东）
       totalDev: number,           // 总偏离（米）
       matched:  [{ fileIndex, sysidIndex, dev }],  // 一一对应 + 每对偏差
     }
```
- `positions`：各机**经纬度**（地理固定，来自 snapshot，不依赖当前 origin）。
- `designed`：舞步文件的 designed 位置（C_g 系，`{x=east, y=north}`）。

### 2.2 流程（单步对齐，非迭代）
1. **机位转平面**：把 `positions` 经 `gpsToPlane(lat, lng, ref)` 转成平面坐标 `P`（C_g）。`ref` 用机位集合的某个便捷参考点（如首架机经纬度），仅作尺度/方向参考，不影响最终 origin 语义。
2. **求一一对应（`munkres`）**：对当前 θ=0 的舞步位点 `D` ↔ 机位 `P` 构造代价矩阵（`cost[i][j] = |D_i - P_j|²`），用现成匈牙利库 `munkres` 求**总代价最小**的一一分配。
3. **Procrustes 刚体注册（手写 SVD）**：基于第 2 步的对应关系，解最优旋转 θ + 平移 `t`，使 `R(θ)·D_i + t ≈ P_σ(i)`（最小二乘）。
   - 用 SVD 闭式解：中心化两组点 → 计算交叉协方差 → SVD → 旋转矩阵 → 从旋转矩阵取 θ → 平移 = 机位质心 − Rθ·舞步质心。
4. **平移转回 origin**：舞步模板平移 `t`（在机位平面系），把 `t` 映射回绝对经纬度得到新 origin。
   - 用 `planeToGPS`（以第 1 步的参考点平移出去）得到 `{lat, lng}`。
5. **归一化 θ** 到 `[0,360)`，使 θ 与 `fieldOrientation` 定义一致。
6. 返回 `{origin, rotationDeg, totalDev, matched}`。

> 注：完整 ICP 交替迭代在数学上最优，但首次实现用「单步」已能应对单次部署；若实测偏差仍大，再升级为迭代（见 §7 后续）。

### 2.3 θ 旋转定义（一致性关键）
θ 使用与 `projectDance`/`danceRotated`/固件 `rotate_show_NE_mm` 完全相同的公式：
```
north' = north · cosθ − east · sinθ
east'  = north · sinθ + east · cosθ
```
（绕原点，顺时针，北→东）。这样 GCS 设 `setFieldOrientation(θ)` 后，二维视图里舞步位点才真正贴到机位。

## 3. 依赖选型：用现成工具，不造轮子

- **分配（一一对应）**：用现成库 **`munkres`**（匈牙利算法，成熟、O(n³)、被广泛使用）。输入代价矩阵，输出总代价最小的一一分配。**不手写**——这正是「减小调试难度、降低 bug 率」的核心。
- **刚体注册（旋转 + 平移）**：手写 **Procrustes（SVD 闭式解）**。这段是教科书标准公式（~30 行），无实现歧义，比引入一个质量参差的第三方配准库更稳（AGENTS 对 GCS 工具虽允许 npm 依赖，但对不确定质量的库仍偏保守）。
- **新增依赖**：`munkres` 写入 `Tools/show_gcs/package.json`（`dependencies`）并生成锁文件。GCS 工具不跑在嵌入式硬件，不违反 AGENTS「constrained embedded hardware」约束（该约束针对 `libraries/` 固件）。

## 4. GCS 接线（与现有交互融合）

### 4.1 重做「对齐舞步朝向」按钮 →「自动对齐」
- 按钮 `data-act="align"`（原 `alignShow` 只清视口，名不副实）改为触发**自动对齐**。
- 交互：
  1. 收集当前全部机位经纬度（snapshot 的 `vehicles`）+ 当前 showset 的 `designed` 模板。
  2. `IPC autoAlign(positions, showset)` → 服务端 `fleet/autoalign.js` → 返回 `{origin, rotationDeg, totalDev, matched}`。
  3. **应用**：写 `display.planeOrigin`（新 origin，经 `planeOriginSet`）+ `setFieldOrientation(rotationDeg)`（存 θ）→ 二维视图刷新，舞步位点贴到机位。
  4. **展示**：自动调 `togglePlacementLayer()` 打开对位图层，画机位↔舞步位点连线（颜色按偏差），复现「手动对位」的视觉，但现在是自动对齐后的最优结果。
  5. 若有未匹配/超阈值项，toast 提示 `totalDev` / 未匹配数。
- **保留**现有「显示/隐藏 舞步对位图层」按钮（`data-act="placement"`）为独立开关——只画当前 origin/θ 下的连线，不触发自动对齐。

### 4.2 服务端
- `gcs_core` 加 `autoAlign({ positions, showset })` action：调 `fleet/autoalign.js`，返回结果。
- 注册 IPC：`auto:align`（`gcs_server.js` ACTION_MAP）→ `ipc.js`（electron + http transport + export）→ app 调用。

## 5. 测试

### 5.1 单元测试（`test/autoalign.test.js`，`node --test`）
- **`munkres` 分配**：给定数量相等的舞步位点 + 机位，断言输出一一对应、总距离和最小、无冲突（无两个舞步位点配同一机位）。
- **Procrustes**：用已知最优 θ + 平移合成的数据，断言解出的 θ/t 正确（±容差）。
- **端到端 `autoalign`**：给定机位经纬度 + 模板，断言返回的 origin/θ 使 `totalDev` 最小，配对不冲突，结果与「手动匹配」本质一致。
- **θ 一致性**：断言 `rotationDeg` 使用 §2.3 公式，GCS `setFieldOrientation(θ)` 后舞步位点贴到对应机位。

### 5.2 回归
- `node --test test/*.test.js` 全绿（含既有 144 测试）。
- 手动验证：SITL 3 机 + 一个舞步集，点「自动对齐」，确认舞步位点贴到机位、对位图层连线按偏差着色。

## 6. 依赖与 AGENTS
- GCS（`Tools/show_gcs`）是 Node/Electron 工具，非嵌入式，`munkres` 依赖可行。
- 固件 `libraries/` 侧**零改动**。提交主体为 `Tools: show_gcs` 单子系统。

## 7. 后续（本 spec 之外）
- 若单步对齐偏差不足，升级为 ICP 交替迭代（分配 ↔ 注册，收敛后再返回）。
- 「把 origin/θ 写回飞控」的时机/命令，作为独立工作项。

## 8. 自审清单
- [ ] 无占位符（TBD/TODO）：无。
- [ ] 内部一致：§2.3 θ 公式与 §4 应用一致；§2 输出字段与 §4 IPC 一致。
- [ ] 范围聚焦：单步对齐 + GCS 交互；明确排除写固件/通信。
- [ ] 歧义清晰：θ 定义明确（绕原点 CW 北→东）；origin 用 `planeToGPS` 逆变换。
