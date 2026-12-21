<div align="center">

# Tinycraft-Agent

**一个极简、可观察的 Minecraft Agent**

_一个动作一轮 · 身体与大脑分离 · 工具即边界_

<a href="https://github.com/firefly013/Tinycraft-Agent/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/firefly013/Tinycraft-Agent?style=flat-square&logo=github"></a>
<a href="https://github.com/firefly013/Tinycraft-Agent/network/members"><img alt="GitHub forks" src="https://img.shields.io/github/forks/firefly013/Tinycraft-Agent?style=flat-square&logo=github"></a>
<a href="https://github.com/firefly013/Tinycraft-Agent/issues"><img alt="GitHub issues" src="https://img.shields.io/github/issues/firefly013/Tinycraft-Agent?style=flat-square"></a>
<img alt="License" src="https://img.shields.io/github/license/firefly013/Tinycraft-Agent?style=flat-square">
<img alt="Last commit" src="https://img.shields.io/github/last-commit/firefly013/Tinycraft-Agent?style=flat-square">
<img alt="Node" src="https://img.shields.io/badge/node-%E2%89%A522.18-339933?style=flat-square&logo=node.js&logoColor=white">
<img alt="Minecraft" src="https://img.shields.io/badge/minecraft-1.21.4-62B47A?style=flat-square">

</div>

> 让语言模型通过「一个动作一轮」的协议控制 Minecraft 角色：模型只选工具和参数，工具只校验输入，反射层负责需要即时接管的身体反应，控制面保证同一时刻只有一个执行者。

Tinycraft-Agent 把自由度收得很小：**工具面最小、控制流显式、所有状态可观察**。它跑在真实的 Minecraft Java 服务器上，代码尽量保持小、直、可读。

---

## 目录

- [它是什么](#它是什么)
- [一次动作的生命周期](#一次动作的生命周期)
- [架构](#架构)
- [工具面](#工具面)
- [建筑](#建筑)
- [安全边界](#安全边界)
- [快速开始](#快速开始)
- [配置](#配置)
- [可观测性](#可观测性)
- [目录](#目录)
- [测试](#测试)
- [扩展](#扩展)
- [Roadmap](#roadmap)
- [许可与致谢](#许可与致谢)

## 它是什么

一个跑在真实 Minecraft Java 服务器上的最小 agent：

- **工具面最小**：18 个动作工具 + 4 个本地/查询工具；配置了 `mc-build` 后再多 8 个建筑工具。模型能做的事，就是它看到的。
- **控制面显式**：谁在动身体、结果是否过期、被打断的动作怎么续做，全部落在一台纯函数状态机里，而不是散落在 prompt 和 `try/catch` 中。
- **反射与模型解耦**：落地水、自动战斗、打不过时的逃跑、自动进食、空闲拾取由身体自己处理，不唤醒模型（但会在上下文里留一条记录），也不靠模型"记得"。
- **脚本执行**：`RunScript` 让模型写一段 JavaScript，在受控沙箱里连续调用现有动作原语；脚本是一个可挂起的身体动作，反射抢占时暂停、结束后继续，也可在作用域内声明负责某类自动反射。
- **会盖房子**：主模型派单、完整审稿、打回或接受；子模型按持久 Session ID 持续修改，身体负责施工。
- **一切可观察**：每次控制面转移、每次请求、每条工具回执都有结构化日志与轨迹。

代码按层切开：控制面是纯函数，工具只做输入校验，身体只负责读世界和执行。要改行为，就去改对应的那一层。

## 一次动作的生命周期

![一次动作的生命周期](https://cdn.jsdelivr.net/gh/firefly013/Tinycraft-Agent@main/assets/lifecycle.png)

节奏是**异步事件驱动**的：工具调用不会阻塞等结果，而是立刻返回 `accepted` 结束本轮；动作真正完成（或失败）后再用一条事件把模型叫醒。模型不需要轮询，也不会被一个耗时几分钟的动作卡住。

## 架构

![Tinycraft-Agent 架构](https://cdn.jsdelivr.net/gh/firefly013/Tinycraft-Agent@main/assets/architecture.png?v=2)

四层各管一件事：

| 层     | 位置        | 职责                                  | 关键点                                             |
| ------ | ----------- | ------------------------------------- | -------------------------------------------------- |
| 大脑   | `src/agent` | 供应商装配、Runner、会话              | 一次只发一个动作；模型只看到快照和工具             |
| 控制面 | `src/core`  | 谁可以动身体                          | `epoch` / `body` / `pendingResume`，纯函数、无 I/O |
| 身体   | `src/body`  | mineflayer 会话、工具原语、反射、快照 | 工具只校验输入，不裁决意图                         |
| 世界   | Minecraft   | Java 服务器                           | 通过 mineflayer 协议连接，离线/正版均可            |

### 控制面：三条转移

```ts
interface ControlState {
  epoch: number; // 回执是否过期
  body: BodyLock | null; // 谁在动身体（模型动作带 resumable）
  pendingResume: PendingResume | null; // 被打断的动作 + 检查点
}
```

- **抢占**：更高优先级的反射可以拿走身体；只有登记了 `resume` 钩子的模型动作才会被存进 `pendingResume`。
- **让位**：标了 `yieldToModel` 的反射（拾取）在模型要动手时立刻退出。
- **续做**：工具在执行中上报检查点；反射结束后，身体按 `resume` 钩子接着做，而不是重放整个动作。控制面只负责存 `pendingResume`。脚本动作还能原地挂起：反射结束后从正在等待的原调用继续，不重放整个脚本。

### 反射：不唤醒模型的自动层

| 反射     | 优先级         | 行为                                                                                                                                                                                                                                                                                                                                                        |
| -------- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 落地垫   | 40（不可打断） | 下落超过 3.6 格时按背包选水/细雪/蛛网/船/干草等；水在下界自动禁用                                                                                                                                                                                                                                                                                           |
| 逃跑     | 35             | 威胁只算“能锁定或已锁定仇恨”的怪（各自跟随距离 + 视线，不看固定半径）；判打不过时按所有方位与近/远距阶梯的真实可站立干点全局比较撤完后的安全间距（严格改善，同分选更远），逐个精确节点受控行走并在超时/无路/中止时先停稳旧路径，一口气撤到全部威胁超出各自安全距离 ×1.25；找不到路线如实报失败并唤醒模型，同一威胁/位置不原地立刻重触发；失败候选记住不重试 |
| 自动战斗 | 30             | 同层目标；可被更高优先级打断                                                                                                                                                                                                                                                                                                                                |
| 自动进食 | 20             | 饱食低于 18（自然回血门槛）且背包有自动进食候选（原版可食用物品，排除紫颂果等传送/非进食用途）时自动吃，一旦开始就吃到满 20 停（硬上限 16 轮）                                                                                                                                                                                                              |
| 空闲拾取 | 10             | 只在身体空闲时工作，模型一发动作就让位                                                                                                                                                                                                                                                                                                                      |

反射触发是 **L5 静默事件**：不唤醒模型，但会作为一条记录写进上下文，下一次请求能看到。危险进入/解除本身也是记录级事件（L2），逃跑由反射处理，不唤醒模型。所有事件文本只写一次；唤醒是独立信号，只在模型当下可行动时启动运行。

脚本可以用 `reflexes.claim("combat", "flee", "eat")` 在作用域内声明自己负责这些自动反射，结束时自动释放；落地垫不可覆盖。

## 工具面

18 个动作工具 + 4 个本地/查询工具：

| 工具                | 作用                                                                                                                                                                        |   续做   |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------: |
| `goTo`              | 走到坐标（可挖、可垫、可上下竖井）                                                                                                                                          |   支持   |
| `mineBlock`         | 挖指定坐标，带液体/不可破坏保护                                                                                                                                             |   支持   |
| `collectBlock`      | 收集指定方块 N 个                                                                                                                                                           |  检查点  |
| `placeBlock`        | 从指定槽位取方块，放到指定坐标                                                                                                                                              |   支持   |
| `placeHere`         | 从指定槽位取方块，跳起垫高                                                                                                                                                  |  检查点  |
| `container`         | 清点附近容器（逐槽打印地址）/ 全取进背包                                                                                                                                    |    —     |
| `useBlock`          | 右键工作台/熔炉/床等                                                                                                                                                        |   支持   |
| `craft`             | 按配方合成                                                                                                                                                                  |    —     |
| `furnace`           | 读三槽 / 按指定实例烧炼一整轮                                                                                                                                               |  检查点  |
| `attack`            | 攻击实体                                                                                                                                                                    |   支持   |
| `useEntity`         | 右键实体（上船/矿车等）；交易用 `TradeWithPiglin`                                                                                                                           |    —     |
| `moveItem`          | 按槽位地址移动/合并/交换物品                                                                                                                                                |    —     |
| `inspectItem`       | 按槽位地址查看物品附加详情（只读）                                                                                                                                          |    —     |
| `inventory`         | 按槽位地址装备/吃/丢弃                                                                                                                                                      |    —     |
| `RunScript`         | 在身体侧沙箱运行 JavaScript，连续调用同名动作函数；`timeoutSeconds` 指定墙钟超时（无调用次数上限）；可用 `observe()`/`locateBlock()` 只读观测与 `reflexes.claim()` 覆盖反射 | 挂起续做 |
| `findBlock`         | 查询已加载区块最近的方块（坐标/距离/方向）                                                                                                                                  |    —     |
| `BuildNetherPortal` | 自动选址、浇筑、点亮并进入下界（单用途脚本）                                                                                                                                | 断点续做 |
| `FindFortress`      | 下界直线搜索要塞/刷怪笼/烈焰人并报告                                                                                                                                        | 断点续做 |
| `TradeWithPiglin`   | 重复以物易物直到目标物品或金锭耗尽                                                                                                                                          | 断点续做 |
| `Stop`              | 有序停机：先让动作收尾再停                                                                                                                                                  |    —     |
| `UpdateGoal`        | 更新当前目标                                                                                                                                                                |    —     |
| `Finish`            | 本轮没有动作要发起（含等待后台动作完成）                                                                                                                                    |    —     |

执行契约：占身体的工具立刻返回 `accepted`；完成/失败通过事件回报。

`RunScript` 的完整标准库参考、全部动作函数签名、观测对象结构与教程见 [`docs/RUNSCRIPT.md`](docs/RUNSCRIPT.md)。

### 建筑（可选，需要外部 `mc-build`）

| 工具             | 作用                                                                                     |
| ---------------- | ---------------------------------------------------------------------------------------- |
| `DesignBuild`    | 派一个子模型设计建筑，返回稳定 `sessionId`                                               |
| `ReviewBuild`    | 重新编译并返回完整 SELFCHECK、check、ASCII 与六视角 PNG；可追加任意 `preview` 参数看细节 |
| `SendToSubagent` | 把具体修改意见打回同一会话，等下一 revision                                              |
| `AcceptBuild`    | 接受当前 revision                                                                        |
| `BuildAt`        | 把蓝图建到指定原点；有 op 自动用 `/fill`，没 op 逐块放置，`mode` 可强制                  |
| `UndoBuild`      | 按施工前的现场快照还原                                                                   |
| `ListBlueprints` | 列出会话、蓝图、revision、状态与可复用标记                                               |
| `CancelDesign`   | 取消一个正在跑的子模型会话，不影响身体                                                   |

设计任务不占身体、可以并发，`Stop` 不会停它们。每个子模型会话写入 SQLite，交付后关闭运行时；主模型可按 Session ID 重新唤醒。完整流程见 [建筑](#建筑)。

## 建筑

![子模型设计的小屋](https://cdn.jsdelivr.net/gh/firefly013/Tinycraft-Agent@main/assets/building.png)

_上面这座 7×8×7、154 格的小屋，是子模型自己写脚本、编译、看图、改到 SELFCHECK 通过后交出来的；图是 `mc-build` 的 `main` 视角，顶部是渲染器的自检栏。_

主模型负责派单、审稿和施工，子模型负责设计：

1. **设计**：`DesignBuild("一座带门廊的两层石屋")` 立刻返回 `sessionId`；子模型写 `script.js`
   → `mc-build build` → 看渲染图/ASCII → 按 SELFCHECK 的坐标簇改 → `finish`。
   每次运行打开 `bots/<name>/build/sessions/<sessionId>/conversation.db`，交付后关闭；上下文持久化。
2. **审稿**：`ReviewBuild(sessionId)` 重新编译，返回完整 SELFCHECK、check、ASCII 和六视角 PNG；
   还可通过 `preview` 参数追加裁剪、透视、标尺、分组高亮等细节审查。
   不满意就 `SendToSubagent(sessionId, instructions)`，同一会话继续修改并交付下一 revision；
   满意就 `AcceptBuild(sessionId)`。主模型不直接改脚本。
3. **落盘**：蓝图是 `bots/<name>/build/blueprints/<id>/` 一个目录：`script.js`、`plan.schem`、
   `meta.json`、六视图 PNG 与 ASCII。组件复用就是把小蓝图 `pasteSchem` 进新脚本。
4. **施工**：`BuildAt(blueprint, x, y, z)`。有 op 走 `/fill` + `/setblock`，没 op 走逐块放置。
   施工前记现场快照，`UndoBuild` 按同一条路还原。

子模型直接驱动 mc-build 的 CLI：不确定参数或 API 时先用 `tutorial --list` / `tutorial <章节>` 查内置完整教程；
`build --views` 挑视角、`preview --crop --persp --ruler` 放大审查、`check` 校验 palette、`assets` 扫构件库；
模型支持图片输入时还会把 PNG 读进上下文。

启用：克隆 [mc-build](https://github.com/firefly013/mc-build)，设 `MC_BUILD_DIR=/path/to/mc-build`
（或写进 `bot.json` 的 `build.mcBuildDir`）。没配置时这 8 个工具不会出现在工具表里。

## 下界

Roadmap 的下界链路是一条可复现的端到端能力：备料 → `BuildNetherPortal` → `FindFortress` → 烈焰棒/烈焰粉 → `TradeWithPiglin` → 末影之眼 → 返回主世界。

- 三个脚本是明确授权的单用途例外：`BuildNetherPortal`（建门/点亮/进入）、`FindFortress`（直线搜索/报告）、`TradeWithPiglin`（重复交易/拾取）。它们不互相吞并，也不顺手挖矿/打怪。
- 建门优先用 10 块黑曜石直接摆框（另需打火石 + 6 个土/圆石做顶层脚手架）；没有黑曜石时用 10 个岩浆桶 + 1 个水桶 + 打火石 + ≥80 个土/圆石搭槽位模具浇筑。工具自动选址/点亮/进门，不负责找岩浆或合成桶。
- 找要塞用 `FindFortress`；现代 1.16+ 是 432×432 区域抽样，没有方向捷径。它停在 16 格外报告，模型决定是否进入。
- 交易只验收猪灵以物易物（末影珍珠 2.13%/次，2–4 个/次）；`TradeWithPiglin` 会先确保穿金装备，不攻击猪灵、不开旁边的容器。
- 死亡后重生事件会带死亡维度；是否回收掉落物由模型决定。下界水会蒸发，落地水反射自动禁用；床在下界会爆炸。

## 安全边界

Agent 会挖穿地形，所以"挖开之后会发生什么"必须先算清楚：

- **挖不动的方块提前拒绝**：液体、基岩、传送门框、命令方块等直接返回原因，不让 `dig` 白等超时；
- **统一液体安全判定**：挖掘、采集、放置、竖井下潜和寻路挖路共用一个判定——动作前一刻先算出机器人动作后可能占据或坠落的格子，再从这些格子反向洪水填充追踪可能流来的液体（按向下直落、水平扩散规则，水最多 7 格），会流到身体就由工具内部跳过目标或中止换位；
- **寻路避水**：水不进入寻路图，过河靠搭桥；
- **下潜竖井逐格检查**：深目标不走 A* 斜挖，走到干柱子后竖直下挖，逐格用同一液体判定；会流到身体或坠落路径上就停手横挪。

## 快速开始

前置：Node ≥ 22.18（直接运行 TypeScript，无需构建），Minecraft Java 服务器（推荐 1.21.4，开放局域网端口）。

```bash
# 1. 安装
npm install

# 2. 准备供应商
cp .env.example .env
# 在 providers/ 放一个供应商 JSON（格式见「配置」），把 API key 环境变量写进 .env

# 3. 准备一个 bot 配置
mkdir -p bots/alice
cp examples/bots/alice/bot.json bots/alice/bot.json
# 把 bot.json 里的 provider/model 和 mc.port 改成你的配置

# 4. 启动
BOT=alice npm start
```

想让它盖房子就多一步：克隆 [mc-build](https://github.com/firefly013/mc-build)，启动时带上路径：

```bash
MC_BUILD_DIR=/path/to/mc-build BOT=alice npm start
```

服务器建议（`server.properties`）：

```properties
online-mode=false
server-port=25565
difficulty=peaceful
```

视觉是**强制依赖**：`prismarine-viewer` / `three` / `node-canvas-webgl` 与实体贴图资产缺一不可；缺失时启动直接失败，不再提供关闭开关。

## 配置

`bots/<name>/bot.json`：

```json
{
  "provider": "<provider-id>",
  "model": "<model-id>",
  "thinking": "low",
  "mc": { "host": "127.0.0.1", "port": 25565, "username": "Alice", "auth": "offline" },
  "combat": true,
  "toolChat": true,
  "build": { "mcBuildDir": "/path/to/mc-build" }
}
```

仓库不内置供应商配置；把你的供应商放在 `providers/<id>.json`（指向 pi-ai 的 provider 模块或仓库内实现），再在 `bot.json` 里写 `"provider": "<id>"`（或设 `MODEL_PROVIDER` / `MODEL_ID`）。API key 由对应 provider 读取自己的环境变量。

常用环境变量（完整列表见 `src/main.ts`）：

| 变量                          | 默认                       | 说明                                                 |
| ----------------------------- | -------------------------- | ---------------------------------------------------- |
| `MC_HOST`                     | `127.0.0.1`                | 服务器地址                                           |
| `MC_PORT`                     | 必填                       | 服务器端口                                           |
| `MC_VERSION`                  | 自动                       | 例如 `1.21.4`                                        |
| `MC_USERNAME`                 | `BaselineBot`              | 游戏内名字                                           |
| `BOT`                         | 同 `MC_USERNAME`           | 使用哪个 `bots/<name>/`                              |
| `MODEL_PROVIDER` / `MODEL_ID` | —（必填，或写在 bot.json） | 供应商与模型                                         |
| `THINKING`                    | `low`                      | `off` / `low` / `high` / `max`                       |
| `COMBAT`                      | 开                         | `0` 关闭自动战斗                                     |
| `ADMIN_PORT`                  | 关                         | 本机 HTTP 管理口（只绑 `127.0.0.1`）                 |
| `TRACE`                       | 关                         | `1` 打印控制面每次转移                               |
| `TOKEN_BUDGET`                | `0`                        | 单会话 token 上限；默认 `0` = 不限（只统计、不硬停） |
| `MC_BUILD_DIR`                | —                          | `mc-build` 仓库路径；配了才启用建筑工具              |
| `TOOLS`                       | 全部                       | 只把列出的工具交给模型                               |
| `SNAPSHOT`                    | 全量                       | `small` = 精简快照                                   |

工具回执、文件读取、shell 输出、日志字段、感知明细和施工报告都完整返回，不做长度截断；Minecraft 聊天只做 256 字符无损分块。

## 可观测性

- **轨迹**：控制面每次转移都有 trace 记录（`TRACE=1` 打到终端）；
- **结构化日志**：`bots/<name>/logs/`，请求、事件、工具回执都在；会话本身在 `bots/<name>/session.db`，重启接着用；
- **截图**：视觉开启时写到 `bots/<name>/screenshots/`；
- **管理口**：`ADMIN_PORT` 打开后只绑 `127.0.0.1`，用于本机查看状态。

## 目录

```
src/core/         事件分级、控制面、反射仲裁、轨迹（不认识领域）
src/shared/       工具声明、参数校验、LiveState 结构与渲染
src/agent/        pi-durable 装配、Runner、会话与日志
src/body/         工具对应的身体实现、mineflayer 原语、反射、每轮快照
src/body/portal.ts / fortress.ts / trade.ts  下界三个单用途脚本
src/body/script.ts / script_child.ts          脚本沙箱与子进程入口（RunScript）
src/body/hazards.ts / landing.ts             有害方块表、落地垫表
src/body/vision/  截图管线（prismarine-viewer + GL）
src/prompts.ts    系统提示词与全部工具说明
providers/        供应商配置（一个供应商一个 JSON）
examples/         Bot 配置模板
bots/<name>/      运行数据：配置、session.db、日志、截图、build/blueprints/ 蓝图、build/sessions/ 子模型会话
tests/            测试（node --test 直接跑 TypeScript）
```

## 测试

```bash
npm run check   # tsc --noEmit + node --test
npm run smoke   # 假 body + 假模型：控制面「accepted → 抢占 → 检查点续做 → 完成」链路，不连服务器
npm run smoke:build   # 建筑端到端：编译 → 命令施工 → 撤销 → 真实放置（需要 mc-build 与 op 用户名）
npm run smoke:design  # 架构师端到端：真实模型 + 真实 mc-build，不连服务器
npm run smoke:portal  # 真机：给材料，跑一次 BuildNetherPortal，断言点亮并进入下界
npm run smoke:mlg     # 真机：逐项给落地垫物品，从高台落下，记录是否放成/是否活下来
SMOKE_FRESH=1 npm run smoke:nether  # 固定种子、空背包、无作弊，真实模型跑完整下界链路（长跑，不进 CI）
```

`smoke:portal` / `smoke:mlg` / `smoke:nether` 需要服务器开 RCON：`RCON_PORT`（默认 25575）、`RCON_PASSWORD`（默认 `tinycraft`）。`smoke:nether` 还要求一个全新世界（固定 `level-seed`、`allow-cheats=false`、玩家不是 op、`keepInventory=false`、`difficulty=easy/normal`、`allow-nether=true`）；`SMOKE_FRESH=1` 会先删掉该 bot 的会话库，避免继承上一轮的目标与历史。

测试覆盖控制面纯函数、工具参数校验、反射仲裁、快照渲染、脚本沙箱和每个原语的错误分支。没有 mock 整个世界的"集成测试"——那类测试在这里只会骗自己。

## 扩展

**加一个工具**（四步，缺一不可）：

1. `src/body/catalog.ts` 声明工具名、是否占身体、参数类型；
2. `src/body/primitives.ts` 实现原语（键名即工具名；需要续做加 `resume`，需要收尾加 `stop`）；
3. `src/prompts.ts` 写模型能读懂的说明；
4. `tests/` 补一个正常路径和一个拒绝路径。

**加一个供应商**：在 `providers/` 放一个 JSON，指向 pi-ai 的模块与 factory，然后在 `bot.json` 里改 `provider`。

## Roadmap

- [x] 生存循环：采集、合成、熔炼、吃饭、战斗、拾取
- [x] 控制面 / 反射 / 检查点续做
- [x] 挖掘安全边界：液体、不可破坏方块、间接流动
- [x] 建筑：子模型设计蓝图，身体逐块施工（可撤销）
- [x] 下界：传送门浇筑、烈焰棒、猪灵交易
- [ ] 末地：要塞定位、末影龙
- [ ] 录一段完整通关视频

## 贡献

有 bug 或建议请开 issue。提交前请先跑 `npm run check`；新增行为请附带能复现问题的测试。

## 许可与致谢

[GPL-3.0](LICENSE)。

- [mineflayer](https://github.com/PrismarineJS/mineflayer) 与 PrismarineJS 生态
- [prismarine-viewer](https://github.com/PrismarineJS/prismarine-viewer)
- [@earendil-works/pi-ai](https://github.com/earendil-works/pi-ai) / `pi-durable`
- [mineflayer-pathfinder](https://github.com/PrismarineJS/mineflayer-pathfinder)

<div align="center">

如果这个项目对你有帮助，点个 Star 就是最好的支持。

</div>
