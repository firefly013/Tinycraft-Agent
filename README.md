<div align="center">

# Tinycraft-Agent

**一个极简、可观察的 Minecraft Agent**

_一个动作一轮 · 身体与大脑分离 · 工具即边界_

<a href="https://github.com/firefly013/Tinycraft-Agent/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/firefly013/Tinycraft-Agent?style=flat-square&logo=github"></a>
<a href="https://github.com/firefly013/Tinycraft-Agent/network/members"><img alt="GitHub forks" src="https://img.shields.io/github/forks/firefly013/Tinycraft-Agent?style=flat-square&logo=github"></a>
<a href="https://github.com/firefly013/Tinycraft-Agent/issues"><img alt="GitHub issues" src="https://img.shields.io/github/issues/firefly013/Tinycraft-Agent?style=flat-square"></a>
<a href="https://github.com/the-shop/mitnc/blob/v1.0/LICENSE"><img alt="License: MITNC-1.0" src="https://img.shields.io/badge/License-MITNC--1.0-red.svg?style=flat-square"></a>
<img alt="Last commit" src="https://img.shields.io/github/last-commit/firefly013/Tinycraft-Agent?style=flat-square">
<img alt="Node" src="https://img.shields.io/badge/node-%E2%89%A522.18-339933?style=flat-square&logo=node.js&logoColor=white">
<img alt="Minecraft" src="https://img.shields.io/badge/minecraft-1.21.4-62B47A?style=flat-square">

</div>

> 让语言模型通过「一个动作一轮」的协议控制 Minecraft 角色：模型只选工具和参数，工具只校验输入，反射层负责需要即时接管的身体反应，控制面保证同一时刻只有一个执行者。

Tinycraft-Agent 的原则是：**工具面最小、控制流显式、所有状态可观察**。它跑在真实的 Minecraft Java 服务器上，代码尽量保持小、直、可读。

---

## 目录

- [它是什么](#它是什么)
- [文档索引](#文档索引)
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

- **工具面最小**：18 个动作工具 + 4 个本地/查询工具；配置了 `mc-build` 后再多 9 个建筑工具（共 31 个）。模型能做的事，就是它看到的。
- **控制面显式**：谁在动身体、结果是否过期、被打断的动作怎么续做，全部落在一台纯函数状态机里，而不是散落在 prompt 和 `try/catch` 中。
- **反射与模型解耦**：落地水、自动战斗、打不过时的逃跑、自动进食、狩猎补给、空闲拾取由身体自己处理，不唤醒模型（但会在上下文里留一条记录），也不靠模型"记得"。
- **脚本执行**：`RunScript` 让模型写一段 JavaScript，在机器人进程内的 vm 上下文运行；全局 `bot` 是当前连接的真实 Mineflayer 对象（全部同步/异步方法、属性、事件、插件与 `_client`），同时保留同名动作函数、`observe()`/`locateBlock()`、`print`/`sleep`、`reflexes.claim/release` 等受控便利层。脚本是一个可挂起的身体动作，反射抢占时暂停受控调用、结束后继续，也可在作用域内声明负责某类自动反射；脚本按可信代码运行，不是安全沙箱，同步阻塞代码无法被超时或 Stop 打断。受控动作与注入定时器/微任务回调的同步异常归入脚本失败回执（`sleep` 不是回调异常来源；`queueMicrotask` 不可取消，会话结束后排入/执行的微任务异常被忽略）；任何未 await/未 catch 的浮动 Promise 拒绝（含注入 API、动作函数、`sleep` 返回的 Promise 或原始 `bot` 调用）不归属脚本会话，按宿主 unhandledRejection 传播；原始 `bot`/`bot._client` 监听器与 `signal` 的 `abort` 监听器抛错也不被捕获，按宿主 uncaughtException 传播，可能带崩整个进程，脚本应在监听器内 `try/catch` 并用 `signal` 清理。
- **会盖房子**：主模型派单、完整审稿、打回或接受；子模型按持久 Session ID 持续修改，身体负责施工。
- **一切可观察**：每次控制面转移、每次请求、每条工具回执都有结构化日志与轨迹。

代码按层切开：控制面是纯函数，工具只做输入校验，身体只负责读世界和执行。要改行为，就去改对应的那一层。

### 文档索引

| 文档                                           | 内容                                                                                                        |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| [`docs/RUNSCRIPT.md`](docs/RUNSCRIPT.md)       | `RunScript` 参考与教程：进程内执行模型、真实 Mineflayer `bot`、受控动作函数、观测对象、错误、反射覆盖与示例 |
| [`docs/TOOLS.md`](docs/TOOLS.md)               | 工具系统参考与教程：调用契约、槽位地址与观察守卫、各工具语义、常见任务流程与陷阱                            |
| [`docs/BUILDING.md`](docs/BUILDING.md)         | 建筑系统参考与教程：主模型/子模型工具、蓝图与会话、审稿、施工、撤销与冒烟                                   |
| [`docs/NETHER.md`](docs/NETHER.md)             | 下界里程碑参考与教程：备料、建门、找要塞、猪灵交易与验收                                                    |
| [`docs/OPERATIONS.md`](docs/OPERATIONS.md)     | 配置、环境变量、日志、管理口、运维脚本与冒烟测试参考                                                        |
| [`docs/PROTOCOL.md`](docs/PROTOCOL.md)         | 传输协议 Phase 0 骨架：JSON-RPC 2.0 over WebSocket、错误码与 schema                                         |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | 设计思想、控制面、事件与反射机制                                                                            |
| [`docs/CONVENTIONS.md`](docs/CONVENTIONS.md)   | 开发规范与改动定位                                                                                          |
| [`CONTEXT.md`](CONTEXT.md)                     | 业务术语表                                                                                                  |

## 一次动作的生命周期

![一次动作的生命周期](https://cdn.jsdelivr.net/gh/firefly013/Tinycraft-Agent@main/assets/lifecycle.png)

节奏是**异步事件驱动**的：工具调用不会阻塞等结果，而是立刻返回 `Accepted` 结束本轮；动作真正完成（或失败）后再用一条事件把模型叫醒。模型不需要轮询，也不会被一个耗时几分钟的动作卡住。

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
- **续做**：工具在执行中上报检查点；反射结束后，身体按 `resume` 钩子接着做，而不是重放整个动作。控制面只负责存 `pendingResume`。脚本动作还能原地挂起：反射抢占时暂停正在等待的受控调用，反射结束后从原处继续，不重放整个脚本；脚本直接操作 `bot` 不受挂起控制。

### 反射：不唤醒模型的自动层

| 反射              | 优先级         | 行为                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 落地垫 `mlg`      | 40（不可打断） | 按落点真实伤害倍率与 `ceil(落差-3)` 判断是否启动（3 格内无伤不消耗垫具；非坠落状态、未知倍率不猜安全）；按背包选水/细雪/蛛网/船/干草等；水在下界自动禁用；只认真实世界回读（纯水只认水源方块，收回只认空桶操作后变空气）；水桶落地后只回收本次实际放置格的水源，不误收附近自然水                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 逃跑 `flee`       | 35             | 威胁只算“能锁定或已锁定仇恨”的怪：按各自跟随距离 × 目标可见度（潜行/隐身与护甲、对应头颅减半）得到有效范围，配合眼到眼视线，共享同一次威胁扫描与追踪宽限，不看固定半径；威胁状态未知时不判安全，但仍会躲开已知敌对（unknown 唤醒模型说明无法确认安全）。判打不过时按所有方位与近/远距阶梯的真实可站立干点全局比较撤完后的安全间距（严格改善，同分选更远），逐个精确节点受控行走并在超时/无路/中止时先停稳旧路径（停稳未确认就抛错并终态退出、不继续下一节点；无导航引擎如实报 NavigationUnavailable；受控行走中掉血中止按终态 aborted/health-drop 收口、不再尝试下一候选点），一口气撤到全部威胁超出各自安全距离 ×1.25；找不到路线如实报失败并唤醒模型，同一威胁/位置不原地立刻重触发；失败候选记住不重试                                                                                                                                                   |
| 自动战斗 `combat` | 30             | 只打威胁集合里的敌对同层目标，不回退到食物动物；扫描未知时仍按已知可见威胁行动（未知只抑制安全结论）；自身或目标水状态未知的跳过；按每只怪的完整攻击档案（全部适用攻击方式与伤害来源）和按伤害来源生效的保护附魔取最坏情况评估，主手武器类别与远程附魔（Power/Quick Charge）、守卫者受击反伤与史莱姆/岩浆怪体型进入模型，重锤下落高度由运行时 tick 跟踪（三叉戟投掷仅显式上下文，身体不投掷）；目标战力未知时文案显示 名字(战力未知)（不输出占位数字），未知排序置前，已知按战力降序/距离；无固定战斗时长上限，靠 250ms 动态复核、威胁消失、转逃、Stop/信号或攻击原语收口；自身相对血量基线累计掉血 ≥3 立即中止攻击并触发撤退，不再继续拾取/接战；可被更高优先级打断                                                                                                                                                                                        |
| 自动进食 `eat`    | 20             | 饱食低于 18（自然回血门槛）且背包有自动进食候选（原版可食用物品，排除紫颂果等传送/非进食用途）时自动吃，一旦开始就吃到满 20 停（硬上限 16 轮）；饱食读不到（未知）时停止继续消耗，不当作吃饱或仍饿                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 狩猎 `hunt`       | 15             | 威胁集合为空且扫描状态已知时才武装，只打同层干燥食物动物（自身或目标位置读不到一律拒绝；路线先预检：不经过水、不挖不放，不合格跳过；预检缓存随世界变化与目标生命周期失效回收，success/noPath 才缓存、timeout 不缓存，取消/异常/无引擎/无预检能力/配置失败按作废收口，预检作废不算目标不可达；空成功路径与起点已在近战 3 格内（含单节点/零移动成功路径）仍做当前站位近身可达性检查：取整方块距离、双方脚/头格明确干燥、脚格水平线与眼到眼视线无阻、眼高未知不放行、被围栏隔开等拒绝；所有非空路线终点必须在近战 3 格内，并从终点站位复核近身可达（视线/干燥/围栏），读不到方块或眼高拒绝；追猎途中每 250ms 复核完整威胁集合、目标真实存在与水状态、受限路线，目标暂时超出 16 格仍跟踪，目标进水或水状态未知/路线失效立即停手放弃，出现威胁立即中止攻击并退出让位；自身相对血量基线累计掉血 ≥3 立即中止攻击并放弃当前目标退出；可被进食/战斗/逃跑按优先级抢占 |
| 空闲拾取 `pickup` | 10             | 只在身体空闲、完整威胁集合为空且状态已知时工作；开始前、每件之间以及寻路/到位等待期间（250ms 动态复核同节拍轮询共享扫描）都复核完整威胁集合，有威胁或状态未知立即停止、停掉寻路且当前件不计入已捡，返回真实已捡数量（部分成功不按完全失败静默）；遇掉血中止、取消/Stop 或寻路不可用立即停止整轮（后续掉落不尝试、当前件不计数）；失败掉落物按实体身份+位置+局部方块探针记住（消失/换对象/位置或局部方块变化即清，无时间/次数上限，全是失败目标则不武装反射）；丢弃物免疫按单活动批次实体身份（entitySpawn/physicsTick 观察）+ 背包清点差识别物品名 + 元数据可读时匹配 + 丢弃位置相邻区域，预期数量出现或下一物理 tick 实体表扫描后收口，取消/断线清理；模型一发动作就让位                                                                                                                                                                                   |

反射触发是 **L5 静默事件**：不唤醒模型，但会作为一条记录写进上下文，下一次请求能看到。危险进入/解除本身也是记录级事件（L2），逃跑由反射处理，不唤醒模型。所有事件文本只写一次；唤醒是独立信号，只在模型当下可行动时启动运行。

脚本可以用 `reflexes.claim("combat", "flee", "eat", "hunt", "pickup", "mlg")` 在作用域内声明自己负责这些自动反射（含关闭自动落地垫），结束时自动释放。脚本直接操作 `bot`（原始 bot 路径）绕过全部受控层校验与守卫——观察守卫、挖前/液体/不可破坏等原语守卫、回执校验、串行队列、挂起、检查点与 `Stop` 清理——与受控动作函数混用时脚本需自行避免冲突；需要独占身体时同样应先用 `reflexes.claim(...)` 声明。

## 工具面

18 个动作工具 + 4 个本地/查询工具：

| 工具                | 作用                                                                                                                                                                                                                                                                                                                |   续做   |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------: |
| `goTo`              | 走到坐标：统一交给 vendored baritone-mf 引擎（可挖、垫、搭桥、上下竖井，持续重规划；成功回执以 Navigator 成功为权威，已在目标附近或读不到当前位置如实说明；坐标只接受有限 number 或非空数值字符串）；最终目的地为液体拒绝（place 放置站位目标不受此限）；搜索超时非终态、自动翻倍预算续搜；掉血 ≥3 停手；无业务超时 |   支持   |
| `mineBlock`         | 挖指定坐标，带液体/不可破坏保护                                                                                                                                                                                                                                                                                     |   支持   |
| `collectBlock`      | 收集指定方块 N 个（回执区分目标走不过去、寻路失败与寻路不可用）                                                                                                                                                                                                                                                     |  检查点  |
| `placeBlock`        | 从指定槽位取方块，放到指定坐标                                                                                                                                                                                                                                                                                      |   支持   |
| `placeHere`         | 从指定槽位取方块，跳起垫高                                                                                                                                                                                                                                                                                          |  检查点  |
| `container`         | 清点附近容器（逐槽打印地址）/ 全取进背包                                                                                                                                                                                                                                                                            |    —     |
| `useBlock`          | 右键工作台/熔炉/床等；空桶可舀水源/岩浆源                                                                                                                                                                                                                                                                           |   支持   |
| `craft`             | 按配方合成                                                                                                                                                                                                                                                                                                          |    —     |
| `furnace`           | 读三槽 / 按指定实例烧炼一整轮                                                                                                                                                                                                                                                                                       |  检查点  |
| `attack`            | 攻击实体：自写近战（跟随到 ≤2.5 格停步原地攻击、挥击距离 ≤3.5、真实攻速冷却、仅统计来自自己的 entityHurt 命中、entityDead 或 health≤0 击杀、苦力怕举盾；无进展无固定时长上限，只由死亡/丢失/超出视野/取消 Stop/掉血/寻路失败收口）                                                                                  |   支持   |
| `useEntity`         | 右键实体（上船/矿车等）；交易用 `TradeWithPiglin`                                                                                                                                                                                                                                                                   |    —     |
| `moveItem`          | 按槽位地址移动/合并/交换物品                                                                                                                                                                                                                                                                                        |    —     |
| `inspectItem`       | 按槽位地址查看物品附加详情（只读）                                                                                                                                                                                                                                                                                  |    —     |
| `inventory`         | 按槽位地址装备/吃/丢弃                                                                                                                                                                                                                                                                                              |    —     |
| `RunScript`         | 在机器人进程内运行 JavaScript，直接使用真实 Mineflayer `bot`（全部方法/属性/事件/插件/`_client`），并保留同名动作函数、`observe()`/`locateBlock()`、`print`/`sleep`、`reflexes.claim()` 受控便利层；`timeoutSeconds` 指定墙钟超时（无调用次数上限）；不是安全沙箱，同步阻塞无法被超时或 Stop 打断                   | 挂起续做 |
| `findBlock`         | 查询已加载区块最近的方块（坐标/距离/方向）                                                                                                                                                                                                                                                                          |    —     |
| `BuildNetherPortal` | 自动选址、浇筑、点亮并进入下界（单用途脚本）                                                                                                                                                                                                                                                                        | 断点续做 |
| `FindFortress`      | 下界直线搜索要塞/刷怪笼/烈焰人并报告                                                                                                                                                                                                                                                                                | 断点续做 |
| `TradeWithPiglin`   | 重复以物易物直到目标物品或金锭耗尽                                                                                                                                                                                                                                                                                  | 断点续做 |
| `Stop`              | 有序停机：先让动作收尾再停                                                                                                                                                                                                                                                                                          |    —     |
| `UpdateGoal`        | 更新当前目标                                                                                                                                                                                                                                                                                                        |    —     |
| `Finish`            | 本轮没有动作要发起（含等待后台动作完成）                                                                                                                                                                                                                                                                            |    —     |

执行契约：占身体的工具立刻返回 `Accepted`；完成/失败通过事件回报。

`RunScript` 的完整参考（进程内真实 `bot`、运行支持接口、全部动作函数签名、观测对象结构与教程）见 [`docs/RUNSCRIPT.md`](docs/RUNSCRIPT.md)。工具调用契约、槽位地址与观察守卫、各工具行为与任务流程见 [`docs/TOOLS.md`](docs/TOOLS.md)，下界三个脚本见 [`docs/NETHER.md`](docs/NETHER.md)。

### 建筑（可选，需要外部 `mc-build`）

| 工具             | 作用                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DesignBuild`    | 派一个子模型设计建筑，返回稳定 `sessionId`                                                                                                                                                                                                                                                                                                                                                |
| `ReviewBuild`    | 重新编译并返回完整 SELFCHECK、check、ASCII 与六视角 PNG（总是附带图片）；可追加 `preview` 参数看细节（不接受 `--json`/`--manifest`）                                                                                                                                                                                                                                                      |
| `SendToSubagent` | 把具体修改意见打回同一会话，等下一 revision                                                                                                                                                                                                                                                                                                                                               |
| `AcceptBuild`    | 接受当前 revision                                                                                                                                                                                                                                                                                                                                                                         |
| `BuildAt`        | 把蓝图建到指定原点；`clearAir` 默认 `true`（仅命令模式清场，显式 `false` 只写非空气格）；默认先尝试 `/fill`，世界校验拒绝时自动降级逐块放置；显式 `mode: "command"` 失败不降级，`mode: "place"` 直接逐块                                                                                                                                                                                  |
| `UndoBuild`      | 按施工前的现场快照还原                                                                                                                                                                                                                                                                                                                                                                    |
| `ListBlueprints` | 搜索蓝图元数据（含历史成品与可复用组件），可按 `query`（匹配 sessionId/blueprintId/brief/tags）、`tag`（精确标签）与 `reusable`（按有效可复用：`reusable === true` 且已有 `plan.schem`）过滤；meta 不可读（缺失、非法 JSON 或字段缺失/类型不符）的会话保留为孤立行（排在蓝图条目之后，修复后恢复）；行内带关联会话与 revision/状态，brief 完整不截断；拿到 `blueprintId` 可直接 `BuildAt` |
| `MarkReusable`   | 声明或取消蓝图可复用并同步 `build/library/` 组件库；默认 `reusable: true`，声明需已有 `plan.schem`，设计会话运行中不能改；主模型声明 `true` 带优先级（后续子模型交付不会改回 `false`），取消后恢复按子模型 `finish` 声明决定                                                                                                                                                              |
| `CancelDesign`   | 取消一个正在跑的子模型会话，不影响身体                                                                                                                                                                                                                                                                                                                                                    |

设计任务不占身体、可以并发，`Stop` 不会停它们。每个子模型会话写入 SQLite，交付后关闭运行时；主模型可按 Session ID 重新唤醒。完整流程见 [建筑](#建筑)，完整工具参数、蓝图/会话产物与施工撤销细节见 [`docs/BUILDING.md`](docs/BUILDING.md)。

## 建筑

![子模型设计的小屋](https://cdn.jsdelivr.net/gh/firefly013/Tinycraft-Agent@main/assets/building.png)

_上面这座 7×8×7、154 格的小屋，是子模型自己写脚本、编译、看图、改到 SELFCHECK 通过后交出来的；图是 `mc-build` 的 `main` 视角，顶部是渲染器的自检栏。_

主模型负责派单、审稿和施工，子模型负责设计：

1. **设计**：`DesignBuild("一座带门廊的两层石屋")` 立刻返回 `sessionId`；子模型写 `script.js`
   → `mc-build build`（产出的 PNG 自动附在工具结果里）→ 对照 ASCII 与 SELFCHECK 的坐标簇改 → `finish`。
   每次运行打开 `bots/<name>/build/sessions/<sessionId>/conversation.db`，交付后关闭；上下文持久化。
2. **审稿**：`ReviewBuild(sessionId)` 重新编译，返回完整 SELFCHECK、check、ASCII 和六视角 PNG（总是直接附带图片）；
   还可通过 `preview` 参数追加裁剪、透视、标尺、分组高亮等细节审查（不接受 `--json`/`--manifest`），产出的 PNG 同样附带。
   不满意就 `SendToSubagent(sessionId, instructions)`，同一会话继续修改并交付下一 revision；
   满意就 `AcceptBuild(sessionId)`。主模型不直接改脚本。
3. **落盘**：蓝图是 `bots/<name>/build/blueprints/<id>/` 一个目录：`script.js`、`plan.schem`、
   `meta.json`、六视图 PNG 与 ASCII。有效可复用蓝图（meta `reusable === true` 且已有 `plan.schem`；
   默认由子模型 `finish` 声明，主模型可用 `MarkReusable` 设置/取消，主模型声明带优先级、后续子模型交付不会改回 `false`）会镜像到
   `bots/<name>/build/library/<id>.schem|.json`；子模型通过相对当前蓝图目录的 `../../library/` 用 `assets` 扫描、`pasteSchem` 复用。交付时组件库同步失败会回滚蓝图 meta 并把会话标为 `failed`；启动时全量同步失败不阻断启动，错误逐条写入 `library` 日志；蓝图 meta 不可读（缺失、非法 JSON 或字段缺失/类型不符）时同步保留库内已有条目并记错误，修复后下次同步恢复。`ListBlueprints` 可直接搜索历史成品与可复用组件（meta 不可读的会话保留为孤立行，修复后恢复），拿到 `blueprintId` 直接 `BuildAt` 施工。
4. **施工**：`BuildAt(blueprint, x, y, z)`。默认先尝试 `/fill` + `/setblock`，命令被世界校验拒绝时自动降级为逐块放置；显式 `mode: "command"` 失败不降级，`mode: "place"` 直接逐块。`clearAir` 默认 `true`（仅 command 模式清场），显式 `false` 只写蓝图非空气格；place 与自动降级都不带 `clearAir`。状态判断按蓝图声明的属性子集比较，施工前快照按补全默认值的完整状态比较（命令自动重置的属性也能正确撤销）。逐块模式无法保留方块实体数据（如带文字的告示牌），这类格子与其它规划跳过（不支持的物品、区块未加载、无依附面、不可挖等）一并跳过，规划跳过原因全量附在施工回执末尾；多数量/成对状态（如多层蜡烛、门上半、床头）在逐块模式也会明确跳过；命令模式不受影响。施工计划不可执行（例如命令超长或未标记 `ok=true`）会在发命令前直接拒绝。施工前记现场快照，`UndoBuild` 按同一条路还原：逐块撤销共用同一物品解析入口，目标 MC 版本未知时直接返回还原失败并保留快照；原状态解析失败或放完状态不符计入跳过并保留快照，可重试（已还原格幂等处理）。

设计、编译和施工共用同一个目标 MC 版本（来自 `mc.version` / `MC_VERSION` 或服务器握手）：子模型的 `build` / `preview` 与 `finish` 自动使用该版本，版本未知时编译、预览、交卷和 `BuildAt` 会拒绝，逐块撤销也会直接失败并保留快照。

子模型直接驱动 mc-build 的 CLI：不确定参数或 API 时先用 `tutorial --list` / `tutorial <章节>` 查内置完整教程；
`build --views` 挑视角、`preview --crop --persp --ruler` 放大审查、`check` 校验 palette、`assets` 扫构件库；
模型一律支持图片输入：`build` / `preview` 产出的 PNG 自动附在工具结果里，`ReviewBuild` 的审稿包总是附带图片，直接看图判断（没有单独的读图工具）。
`build` 会自动注入 `--import-root <构建工作区>` 以解析 `../../library/` 组件（`finish` 与 `ReviewBuild` 重编译同样）。

启用：克隆 [mc-build](https://github.com/firefly013/mc-build)，设 `MC_BUILD_DIR=/path/to/mc-build`
（或写进 `bot.json` 的 `build.mcBuildDir`）。没配置时这 9 个工具不会出现在工具表里。

## 下界

Roadmap 的下界链路是一条可复现的端到端能力：备料 → `BuildNetherPortal` → `FindFortress` → 烈焰棒/烈焰粉 → `TradeWithPiglin` → 末影之眼 → 返回主世界。

- 三个脚本是明确授权的单用途例外：`BuildNetherPortal`（建门/点亮/进入）、`FindFortress`（直线搜索/报告）、`TradeWithPiglin`（重复交易/拾取）。它们不互相吞并，也不顺手挖矿/打怪。
- 建门优先用 10 块黑曜石直接摆框（另需打火石 + 10 个土/圆石等模具方块做脚手架）；没有黑曜石时用 10 个岩浆桶 + 1 个水桶 + 打火石 + 80 个土/圆石等模具方块搭槽位模具浇筑。工具自动选址/点亮/进门，不负责找岩浆或合成桶；完整备料与流程见 [`docs/NETHER.md`](docs/NETHER.md)。
- 找要塞用 `FindFortress`；现代 1.16+ 是 432×432 区域抽样，没有方向捷径。它发现目标即停止并报告坐标（距离 16 格内会提示先停在原地）；烈焰人与目标方块都精确区分坐标可读/不可读数量，读不到坐标或距离时如实报告「不能当作安全」，不按安全/没发现处理，模型决定是否进入。
- 交易只验收猪灵以物易物（末影珍珠 2.13%/次，2–4 个/次）；`TradeWithPiglin` 会先确保穿金装备，不攻击猪灵、不开旁边的容器。
- 死亡后重生事件会带死亡维度；是否回收掉落物由模型决定。下界水会蒸发，落地水反射自动禁用；床在下界会爆炸。

## 安全边界

Agent 会挖穿地形，所以"挖开之后会发生什么"必须先算清楚。以下挖掘、采集、放置、竖井下潜与寻路的提前拒绝和液体安全判定适用于工具与脚本里的受控动作函数（受控便利层）；脚本直接操作真实 `bot` 的原始 bot 路径不经过这些守卫。

- **挖不动的方块提前拒绝**：液体、基岩、传送门框、命令方块等直接返回原因，不让 `dig` 白等超时；
- **统一液体安全判定**：挖掘、采集、放置、寻路挖路共用 `blockOpensLiquidRisk`——动作前一刻按真实方块算出机器人动作后可能占据或坠落的格子，再从这些格子反向洪水填充追踪可能流来的液体（向下直落、水平扩散；默认不设访问格数上限，显式 `maxVisited` 仍可用；水平上限 7 格由水与岩浆共用——岩浆实际 3 格，4–7 格保守拒绝，是否按液体拆分待用户裁决；反向向上追 24 格是既有上限、待裁决；单次调用同一格方块只读一次），会流到身体就由工具内部跳过目标或中止换位；液体破坏守卫在主线程执行侧（每次挖掘前）与 path worker 搜索侧（A*）都用同一完整判定，守卫按世界版本 `revision` 缓存方块读取与判定结果（方块更新、区块装卸、缓存更新/驱逐、维度切换使版本递增并整体失效），未加载或不可读的区块保守拒绝破坏，拒挖时停止当前挖掘并取消/重算路径；实测冷启动约 1–1.8ms/3738 次读取、同版本热命中约 0.001ms/0 次读取、相邻目标约 0.72ms/440 次读取（单次实测事实，不是绝对性能承诺）；
- **已加载区块扫描缓存**：快照液体源头与 `collectBlock`（`scope: "loaded"`）共用的全已加载区块扫描按列/段缓存；方块更新只失效所在段，区块加载/卸载失效整列并回收已卸载列；未扫描到的远列不写入缓存，全已加载覆盖不缩小；缓存随 bot 世界生命周期由 WeakMap 回收，不设条数上限；
- **寻路水域规则 B**：full 配置下水和岩浆以极高代价回避（水路径代价 1,000,000，远高于干路），优先走干路；只有没有干路时才可涉水/游泳过河；最终身体目的地（near/block）在液体里直接拒绝，place 放置站位目标不受此限（允许落在液体或上方有液体，放置会取代液体）；到达/成功收口前按实时世界复核目标脚/头两格（可读为液体拒绝；有 blockAt 但两格都读不到按确认失败，无 blockAt 的测试桩放行）；不允许任意高度落水（落水同样受 3 格上限约束，超过 3 格的落水被拒；且禁止水桶落地）；不主动进岩浆，也不加溺水反射；
- **寻路失败停用（fail-closed）**：插件加载失败、出生后仍未注入，或 world/pathWorker 就绪后配置应用失败、或 path worker 致命初始化失败（workerSetupModule 导入失败/启动即崩，经 getFatalError）时，Navigator 进入粘滞不可用、只通知一次 `system.error` 并停用自动寻路与依赖它的反射（狩猎预检按作废收口），绝不退回另一套默认寻路配置；
- **唯一导航层**：所有移动与寻路都经 `src/body/navigator.ts`（结构化的 near/block/place 目标、显式调用方超时、搜索超时自动翻倍预算续搜、Stop/NoPath/掉血中止、异常/致命错误分类、只读狩猎路线预检）；没有第二套导航实现或旧寻路补丁。

## 快速开始

前置：Node ≥ 22.18（直接运行 TypeScript，无需构建），Minecraft Java 服务器（推荐 1.21.4，开放局域网端口）。

```bash
# 1. 安装
npm install

# 2. 准备供应商
cp .env.example .env
# 在 providers/ 放一个供应商 JSON（字段格式见 docs/OPERATIONS.md），把 API key 环境变量写进 .env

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

视觉是**强制依赖**：`prismarine-viewer` / `three` / `node-canvas-webgl` 与实体贴图资产缺一不可；缺失时启动直接失败，没有关闭开关。世界版本不在渲染器原生支持范围时，视觉初始化失败并发出 `system.error`，本轮起降级为纯文本快照（不会出错误的图）。详见 [`docs/OPERATIONS.md`](docs/OPERATIONS.md)。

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

常用环境变量（完整优先级、默认值与全部选项见 [`docs/OPERATIONS.md`](docs/OPERATIONS.md)；`bot.json` 的 `provider`/`model`/`mc.*`/`combat`/`toolChat` 优先于对应环境变量）：

| 变量                          | 默认                                 | 说明                                                                                                  |
| ----------------------------- | ------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `MC_HOST`                     | `127.0.0.1`                          | 服务器地址                                                                                            |
| `MC_PORT`                     | 必填                                 | 服务器端口                                                                                            |
| `MC_VERSION`                  | 自动                                 | 例如 `1.21.4`                                                                                         |
| `MC_USERNAME`                 | 同 `BOT`（最终 `BaselineBot`）       | 游戏内名字                                                                                            |
| `MC_AUTH`                     | `offline`                            | `microsoft` 或 `offline`                                                                              |
| `BOT`                         | 同 `MC_USERNAME`                     | 使用哪个 `bots/<name>/`                                                                               |
| `MODEL_PROVIDER` / `MODEL_ID` | 供应商必填 / 取供应商 `defaultModel` | 供应商与模型；也可写在 `bot.json`（`bot.json` 优先）                                                  |
| `THINKING`                    | `low`                                | `off` / `minimal` / `low` / `medium` / `high` / `max` / `xhigh`                                       |
| `COMBAT`                      | 开                                   | `0` 关闭自动战斗                                                                                      |
| `TOOL_CHAT`                   | 关                                   | `1` 在游戏公聊打印工具调用                                                                            |
| `ADMIN_PORT` / `ADMIN_TOKEN`  | 关 / —                               | 本机 HTTP 管理口（只绑 `127.0.0.1`）与可选令牌                                                        |
| `TRACE`                       | 关                                   | `1` 打印控制面每次转移                                                                                |
| `TOKEN_BUDGET`                | `0`                                  | 单会话 token 上限；`0`/空/`unlimited`/`none` = 不限；只接受非负安全整数明文，非法值启动报错退出       |
| `MC_BUILD_DIR`                | —                                    | `mc-build` 仓库路径；配了才启用建筑工具                                                               |
| `TOOLS`                       | 全部                                 | 只把列出的工具交给模型                                                                                |
| `SNAPSHOT`                    | 全量                                 | `small` = 精简快照；也可用 `SNAPSHOT_SECTIONS` 精确指定                                               |
| `TOOL_CHOICE`                 | `auto`                               | `required` 时强制请求体 `tool_choice=required`                                                        |
| `COMPACT`                     | 开                                   | `off` 关闭上下文压缩；默认阈值按模型上下文窗口推导，`COMPACT_*_TOKENS` 可逐项覆盖；非法值启动报错退出 |

工具回执、日志字段、感知明细和施工报告都完整返回，不做长度截断；Minecraft 聊天按 256 字符分块发送，不截断文字内容（按行 trim、空行丢弃）。

## 可观测性

- **轨迹**：控制面每次转移都有 trace 记录（`TRACE=1` 打到终端）；
- **结构化日志**：`bots/<name>/logs/`，请求、事件、工具回执都在；会话本身在 `bots/<name>/session.db`，重启接着用；
- **截图**：视觉始终启用，每轮请求前拍图写到 `bots/<name>/screenshots/`；不可用时只发文本快照；
- **管理口**：`ADMIN_PORT` 打开后只绑 `127.0.0.1`，用于本机查看状态、看日志、注入消息与有序停机；接口细节与监控/控制脚本见 [`docs/OPERATIONS.md`](docs/OPERATIONS.md)。

## 目录

```
src/core/         事件分级、控制面、反射仲裁、轨迹（不认识领域）
src/shared/       工具声明、参数校验、LiveState 结构与渲染
src/agent/        pi-durable 装配、Runner、会话与日志
src/body/         工具对应的身体实现、mineflayer 原语、反射、每轮快照
src/body/portal.ts / fortress.ts / trade.ts  下界三个单用途脚本
src/body/script.ts / script_vm.ts             进程内脚本会话与 vm 上下文（RunScript）
src/body/hazards.ts / landing.ts             有害方块表、落地垫表
src/body/vision/  截图管线（prismarine-viewer + GL）
src/protocol/     JSON-RPC 2.0 over WebSocket 传输骨架、错误码与 schema（见 docs/PROTOCOL.md）
src/prompts.ts    系统提示词与全部工具说明
vendor/baritone-mf/  vendored 寻路/移动引擎（LGPL-3.0，保留 LICENSE/NOTICE 与构建产物）
providers/        供应商配置（一个供应商一个 JSON）
examples/         Bot 配置模板
bots/<name>/      运行数据：配置、session.db、日志、截图、build/blueprints/ 蓝图、build/sessions/ 子模型会话、build/library/ 可复用组件库
tests/            测试（node --test 直接跑 TypeScript）
docs/             参考与教程文档（入口见上方「文档索引」）
```

## 测试

```bash
npm run check   # tsc --noEmit + node --test（根 npm test 只跑 tests/，不跑 vendor）
npm run test:baritone   # vendor/baritone-mf 测试：先在 vendor 目录 npm ci（需要 npm 缓存/网络）再跑 vitest
npm run build:baritone  # 修改 vendor 源码后重建 dist：同样先在 vendor 目录 npm ci
npm run smoke   # 假 body + 假反射（直接驱动 Runner，不涉及模型）：控制面「accepted → 抢占 → 检查点续做 → 完成」链路，不连服务器
npm run smoke:build   # 建筑端到端：编译 → 命令施工 → 撤销（SMOKE_PLACE=1 时再跑真实逐块放置；需要 mc-build 与 op 用户名）
npm run smoke:design  # 架构师端到端：真实模型 + 真实 mc-build，不连服务器
npm run smoke:portal  # 真机：给材料，跑一次 BuildNetherPortal，断言点亮并进入下界
npm run smoke:mlg     # 真机：逐项给落地垫物品，从高台落下，记录是否放成/是否活下来
npm run smoke:goto    # 真机导航：竖井直达、未加载长距离、干路/过水、落水高度、液体守卫、掉血、取消、重连与 worker 失败 fail-closed
SMOKE_FRESH=1 npm run smoke:nether  # 固定种子、空背包、无作弊，真实模型跑完整下界链路（长跑，不进 CI）
```

`smoke:portal` / `smoke:mlg` / `smoke:goto` / `smoke:nether` 需要服务器开 RCON：`RCON_PORT`（默认 25575）、`RCON_PASSWORD`（默认 `tinycraft`）。`smoke:goto` 不接模型，会在测试区（X≈4000–5600 / Z≈4000–5600）布置并覆盖结构、临时改 difficulty/自然回血/昼夜规则后恢复，可用 `--only=场景名,...` 筛选。`smoke:nether` 还要求一个全新世界（固定 `level-seed`、`allow-cheats=false`、玩家不是 op、`keepInventory=false`、`difficulty=easy/normal`、`allow-nether=true`）；`SMOKE_FRESH=1` 会先删掉该 bot 的会话库，避免继承上一轮的目标与历史。

测试覆盖控制面纯函数、工具参数校验、反射仲裁、快照渲染、进程内脚本运行时和每个原语的错误分支。没有 mock 整个世界的"集成测试"——那类测试在这里只会骗自己。

## 扩展

**加一个工具**（五步，缺一不可）：

1. `src/body/catalog.ts` 声明工具名、是否占身体、参数类型；
2. `src/body/primitives.ts` 实现原语（键名即工具名；需要续做加 `resume`，需要收尾加 `stop`）；
3. `src/prompts.ts` 写模型能读懂的说明；
4. `tests/` 补一个正常路径和一个拒绝路径；
5. 同步面向人的文档：`RunScript` 动作清单会自动生成，但 `docs/RUNSCRIPT.md`、`docs/TOOLS.md` 以及建筑/下界/配置相关文档需要按行为变化更新。开发规范见 [`docs/CONVENTIONS.md`](docs/CONVENTIONS.md)。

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

[MITNC-1.0（MIT + NO CLAUDE License）](LICENSE)。

依赖：根 `package.json` 通过本地依赖 `baritone-mf: file:vendor/baritone-mf` 引用 vendored 寻路引擎，旧的寻路/战斗/采集插件依赖已移除；`vendor/baritone-mf/dist/`（含 worker 与共享 chunk）随仓库提交，修改 vendor 源码后用 `npm run build:baritone` 重建。

本仓库的 `vendor/baritone-mf/` 是独立子目录的 LGPL-3.0-only 第三方组件（源自 baritone-mf / Baritone），保留其 `LICENSE` 与 `NOTICE`；主项目仍为 MITNC-1.0。两者按仓库本地依赖（`baritone-mf: file:vendor/baritone-mf`）组合分发，构成组合分发事实；传给下游时需随附 baritone-mf 的许可证与源码/构建产物。

- [mineflayer](https://github.com/PrismarineJS/mineflayer) 与 PrismarineJS 生态
- [prismarine-viewer](https://github.com/PrismarineJS/prismarine-viewer)
- [@earendil-works/pi-ai](https://github.com/earendil-works/pi-ai) / `pi-durable`
- [baritone-mf](https://github.com/firefly013/baritone-mf)（vendored，LGPL-3.0-only；见 `vendor/baritone-mf/LICENSE` 与 `NOTICE`）

<div align="center">

如果这个项目对你有帮助，点个 Star 就是最好的支持。

</div>
