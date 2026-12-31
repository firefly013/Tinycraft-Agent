# RunScript 标准库参考与教程

`RunScript` 让模型写一段 JavaScript，在身体侧的隔离沙箱里连续调用现有动作原语。整段脚本算一个占用身体的动作：调用后工具立刻返回 `Accepted` 并结束当前回合，脚本完成或失败时再用一条 Tool 事件把完整结果交回并唤醒模型。

本文档是脚本作者（模型）和人共用的参考：先讲执行模型与语言环境，再给出全部全局接口、动作函数、观测对象、错误与生命周期语义，最后是可直接照抄的教程示例和常见陷阱。

> 模型在提示词里看到的 `RunScript` 说明与本文核心契约一致；其中动作函数清单由工具声明与工具文案生成，新增动作或参数时会自动出现在模型看到的说明里。本文档需要与 `src/body/catalog.ts`、`src/prompts.ts` 保持同步；非脚本的工具调用契约与槽位/观察守卫见 [`TOOLS.md`](TOOLS.md)，建筑与下界脚本的流程见 [`BUILDING.md`](BUILDING.md) / [`NETHER.md`](NETHER.md)。

## 1. 什么时候用它

适合：

- 需要循环或条件判断的多步任务：收集 N 个木头、挖到目标数量、反复尝试直到满足条件。
- 连续调用多个动作，中间不需要模型逐步决策：走过去 → 挖 → 捡 → 返回摘要。
- 需要把多步操作作为一个不可分割的身体动作执行，并希望中途被反射打断时能自动挂起/继续。
- 想在代码里显式接管战斗、逃跑或进食反射，避免自动层打断自己的节奏。

不适合：

- 单个动作就能完成的事：直接调用对应工具更短、更清楚。
- 需要模型在看到每一步结果后重新规划的任务：拆成多轮工具调用更合适。
- 需要访问 Mineflayer 原始对象或文件系统的任务：沙箱不提供这些能力。

## 2. 一次脚本的完整生命周期

1. 模型调用 `RunScript({ code, timeoutSeconds, descriptions })`。
2. 工具立刻返回 `Accepted` 并结束本轮；脚本开始在身体侧执行，占用身体。
3. 脚本内部可以 `await` 任意多个动作函数、观测接口、`print`、`sleep`、反射声明。内部调用不会逐条产生模型可见事件或唤醒。
4. 脚本结束（`return` 或运行到底）或失败（异常/超时/停止）：
   - 正常结束或可报告失败：发一条 Tool 完成事件，唤醒模型；事件文本包含完整返回值、输出、错误和出错行。
   - `Stop`、死亡、断线：终止子进程，不补发完成事件；按这些路径原本的规则处理。
5. 脚本运行期间，世界事件按现有规则记录：直接玩家消息仍可立即叫醒模型回话（脚本转后台继续），其他事件等脚本结束一起可见；静默反射记录照常写入上下文。
6. 同一时刻只有一份脚本占身体；重复调用 `RunScript` 会回「已在跑」，其他动作调用会撞「身体正忙」。

脚本内部的动作调用**不**产生逐条 `tool.done` 事件，也不会每步唤醒模型。

## 3. 语言与执行环境

- `code` 是一个 **async 函数体**：可以直接写顶层 `await`，用 `return` 交出脚本返回值。
- 支持标准 JavaScript（ES）语法与内置对象：`Object`、`Array`、`JSON`、`Math`、`Date`、`Promise`、`Map`、`Set` 等。
- 可用全局接口（完整列表）：
  - 动作函数：与当前工具表里占身体的动作工具同名（不含 `RunScript`；配置建筑时另有 `BuildAt` / `UndoBuild`）。
  - 只读：`observe()`、`locateBlock(name, radius)`。
  - 输出：`print(...)`；`console.log` / `console.info` / `console.warn` / `console.error` 等价于 `print`。
  - 等待：`sleep(ms)`。
  - 反射：`reflexes.claim(...names)`、`reflexes.release(...names)`。
- **没有**的东西：Mineflayer 的 `bot` 对象、`require` / `import`、`process`、环境变量、`fetch` / 网络、文件系统、Node 定时器（用 `sleep` 代替）。`eval` / `Function` / `WebAssembly` 在上下文里存在但被沙箱禁用，调用会抛错（不是 `undefined`）。
- 不能递归调用 `RunScript`；不能调用本地工具 `Stop`、`Finish`、`UpdateGoal`、`findBlock` 或建筑设计类工具（找方块用 `locateBlock`）。
- 动作函数接收一个参数对象（无参数时可写 `await 动作名()`），参数与同名工具完全一致；`descriptions` 可省略（自动填「脚本内调用 动作名」）；在脚本里传非字符串或空白的 `descriptions` 也会被自动替换成默认值，不会因此报 `bad_argument`。其余参数的校验会以 `bad_argument` 拒绝：未知参数、类型错误、缺少必填、声明中带范围/枚举的约束越界或枚举外（例如 `collectBlock` 的 `count`/`radius`/`scope`）。没有在声明里设约束的参数由动作原语处理，非法值通常以回执文字 resolve，不一定是 `bad_argument`。
- 脚本里不存在的函数名是普通 JavaScript 错误（`ReferenceError`，未捕获时脚本失败类型为 `runtime`），不是 `bad_argument`；可用 `try/catch` 捕获。
- 所有动作与观测调用**按发出顺序串行执行**：即使写成 `Promise.all`，底层也不会并行动身体；调用按到达顺序排队。反射声明调用是即时控制，不进动作队列。动作原语自身仍保留与直接调用时相同的执行逻辑与内部等待边界（例如单次挖掘/合成等待与 `furnace smelt` 的等待上限；寻路类动作不设隐藏超时）；Runner 不设通用动作硬超时，脚本总墙钟由 `timeoutSeconds` 单独控制。
- 脚本在独立子进程中运行，文件、网络、子进程权限都被关闭，且不继承父进程环境变量；脚本里只有本文列出的受控接口。

## 4. 动作函数参考

调用形式：`await 动作名({ 参数... })`，无参数时可省略对象写 `await 动作名()`。所有动作函数返回 `Promise<string>`，解析为与同名工具相同的回执文字。

**关于返回值**：动作成功、物理拒绝或失败说明通常都写在 resolve 的回执文字里（例如没路、够不着、挖不动、材料不足）；`reject` 只用于参数非法（`bad_argument`）、被反射打断且不可续做（`interrupted`）、底层异常/执行失败（`failed`）。要判断世界是否真的改变，优先用 `observe()` / `locateBlock()` 检查，不要只看有没有抛错。两个看起来像异常的动作错误（例如 `BuildAt` 遇到未知 MC 版本、蓝图缺少 `plan.schem`，`mineBlock` 遇到不可破坏方块）也以 `failed` reject 或回执文字如实返回，取决于错误发生在参数/前置检查还是动作业务层。

**关于抢占**：反射抢占脚本时，下面标注「可续做」的动作会从检查点自动恢复，原 `await` 继续等待并拿到最终结果；标注「不可续做」的动作会在恢复时 reject `kind="interrupted"`，需要自己在代码里 `try/catch` 重试或处理。

### 4.1 移动、挖掘与放置

#### `await goTo({ x, y, z })` → `Promise<string>`

走到指定坐标：统一交给 vendored baritone-mf 引擎（目标为 `navTargets.near(x,y,z,1)` 三维球容差 1 格；可挖、可垫、可搭桥、可上下竖井，持续重规划）；不设业务超时——搜索超时不是终态（自动翻倍搜索预算重发同一目标），直到成功、证明无路、Stop/取消、掉血 ≥3 点、引擎异常或致命错误收口。坐标只接受有限 number 或非空数值字符串，其余直接拒绝；成功回执以 Navigator 成功为权威（相邻格中心不误判失败，已在目标附近时输出“已在目标附近”，成功但读不到当前位置时如实说明无法确认所在格）；失败仍区分没走到、原地没动、位移与打断。寻路入口对最终身体目的地（目标格及其上一格）做液体守卫：是液体就拒绝并记录 `goto-liquid`，读不到方块不拦；`place` 放置站位目标不受此限。路径中按 100ms 轮询累计掉血，起始血量读不到时等第一次读数作基线，累计 ≥3 点立即停手并回报“掉血了（start → now）”。**可续做**。

- `x`（整数；必填）
- `y`（整数；必填）
- `z`（整数；必填）

#### `await mineBlock({ x, y, z, force? })` → `Promise<string>`

挖掉指定坐标的一格方块；挖开后会引水/岩浆到身上时默认拒绝，不可破坏方块也会提前拒绝。**可续做**（续做前会确认该格是否已经是空气）。

- `x`、`y`、`z`（整数；必填）：方块坐标
- `force`（布尔；可选）：`true` = 强行挖，忽略掉落要求与液体保护（危险）；仍会拒绝液体/不可破坏方块、脚下承重方块和超过 4.5 格的目标。会自动装备能收获的工具有掉落（基于真实 1.21.4 数据：`harvestTools`/`canHarvest` 判定可收获、`block.digTime` 与修正 `incorrect_for_*` 材质后的真实工具速度，传入真实效率附魔、药水/水下/离地与头盔附魔；以当前主手/空手速度为基线，同速不换、不按耐久乱换，只有更快合格工具才换；装备失败如实报告原因，数据读不到不乱换、无法确认可收获时不挖）；挖完局部拾取周围掉落（半径 8、预算 5 秒、最多 8 件、到达半径 0.8、等待 800ms、单次寻路 8 秒）。

#### `await collectBlock({ type, count?, radius?, scope? })` → `Promise<string>`

收集指定方块若干个：在已加载区块扫描目标，走过去挖并捡起掉落。寻路统一交给 Navigator（不设隐藏超时）；候选耗尽而仍缺目标时继续扩大扫描并按位置去重补选远处同类；挖前一刻按真实位置做液体判定，会引液体到身上的目标在内部跳过并继续；工具选择自写，基于真实 1.21.4 数据按方块 `harvestTools`/`canHarvest` 判定可收获、`block.digTime` 与修正 `incorrect_for_*` 材质后的真实工具速度（传入效率附魔、药水/水下/离地状态与头盔附魔），以当前主手/空手速度为基线同速不换、只有更快的合格工具才换，装备失败如实报告原因，数据读不到不乱换、无法确认可收获时如实拒绝。**可续做**，检查点记录已经收集的数量。回执区分失败类型：寻路不可用（插件/世界未就绪或配置应用失败）单独报告；目标走不过去（NoPath 或调用方显式超时）计入“N 个目标走不过去”；其它寻路失败逐个列出真实错误原因；工具继续尝试后续目标；收尾局部拾取期间或之后被取消返回被打断。每挖一块后与收尾的局部拾取策略参数由调用方显式给出（每块后半径 6、预算 2 秒；收尾半径 8、预算 5 秒；两者均最多 8 件、到达半径 0.8、等待 800ms、单次寻路 8 秒）。

- `type`（字符串；必填）：方块 id，如 `iron_ore`、`oak_log`
- `count`（整数；可选；默认 1；范围 1–64）
- `radius`（整数；可选；默认 32；范围 8–128）：扫描半径（格），只扫描已加载区块
- `scope`（字符串；可选；默认 `near`；取值 `near` / `loaded`）：`near` 按 `radius` 扫描；`loaded` 扫描所有已加载区块并忽略 `radius`（全已加载区块扫描按列/段缓存，方块更新只失效所在段，区块加载/卸载失效整列并回收，随世界生命周期回收，不设条数上限；扫描不完整时如实说明，不把空结果当没有）

#### `await placeBlock({ slot, type, x, y, z })` → `Promise<string>`

从指定槽位取方块放到指定坐标；`type` 必须与该槽物品一致；槽位内容按最近观察记录校验。目标必须已加载、可替换（空气/草/水/岩浆等）且周围至少有一个实心方块可依附，否则回执拒绝并给出附近可放置位置。放置后回读世界确认。**可续做**（续做核对检查点里的主手槽与物品身份）。

- `slot`（字符串；必填）：玩家背包槽位地址 `inv:5`–`inv:45`，如 `inv:13`
- `type`（字符串；必填）：方块 id，如 `dirt`、`oak_planks`
- `x`、`y`、`z`（整数；必填）：放置位置

#### `await placeHere({ slot, type, count? })` → `Promise<string>`

跳起来在脚下垫高：每跳一次垫高 1 格，最多 8 格。要求已着地、头顶两格空气、脚下实心；每垫一格回读确认。**可续做**（检查点记录已垫格子与主手剩余物品身份，不重放已垫步骤）。

- `slot`（字符串；必填）：玩家背包槽位地址 `inv:5`–`inv:45`，如 `inv:13`
- `type`（字符串；必填）：方块 id，必须与槽位物品一致
- `count`（整数；可选；默认 1）：垫几格；非整数由参数校验以 `bad_argument` 拒绝；整数小于 1、大于 8 或超过源槽数量由动作回执拒绝

### 4.2 交互、合成与熔炼

#### `await container({ op, coords? })` → `Promise<string>`

操作附近容器：`inspect` 逐槽清点并打印 `container:N` 槽位地址与内容（空槽也列）并记录观察；`loot` 把容器物品尽量搬进背包 `inv:9`–`inv:44`，放不下时停下并列出剩余。**不可续做**（被抢占会收到 `interrupted`）。移动容器槽位前必须先 `inspect`（观察守卫）。

- `op`（字符串；必填）：`inspect` / `loot`；其他值回执拒绝
- `coords`（字符串；可选）：`"x,y,z"`；不给就找最近 4 格内的容器。坐标是熔炉时会提示改用 `furnace` 工具

#### `await useBlock({ x, y, z })` → `Promise<string>`

右键指定坐标的方块：开箱、开门、熔炉、工作台等；打开的窗口会立即关闭。主手空桶对准水源/岩浆源头时执行真实装桶并核对手上物品（流动液体不能舀）；其余液体情形如实回执、不触发右键。**可续做**（重新右键一次）。

#### `await craft({ item, count? })` → `Promise<string>`

合成指定物品若干个：会自动寻找/制作并放置工作台（附近 16 格内有工作台时经 Navigator 走过去，不设隐藏寻路超时；掉血→中止合成并如实说明，取消→中断，寻路不可用→寻路不可用失败，只有 NoPath 等普通走不到才按没有工作台处理）、自动补齐木板/木棍等中间材料；`count` 是期望产出数量（内部按配方产量换算合成次数），逐次单次合成并核对产物确实入包，某次无产出就停下并如实报告。**不可续做**。

- `item`（字符串；必填）：物品 id，如 `oak_planks`、`crafting_table`；未知物品名会返回候选/错误说明
- `count`（整数；可选；默认 1）

#### `await furnace({ op, coords?, input?, fuel?, to? })` → `Promise<string>`

操作熔炉。**可续做**：`smelt` 从检查点继续；`read` 不修改熔炉，被抢占后重新读取。续做或 Stop 清理回到熔炉时，已在 3 格内不动，否则经 Navigator 走到 2 格内（无隐藏寻路超时）。停止脚本时，正在进行的 `smelt` 会先执行清理钩子（按 output → input → fuel 把炉内物品收回），结果出现在 `Stop` 回执里。

- `op`（字符串；必填）：`read` 看三槽 / `smelt` 烧炼一整轮；其他值回执拒绝
- `coords`（字符串；可选）：熔炉坐标 `"x,y,z"`；不给就找最近 4 格内熔炉；附近没有就拒绝，不自动放置
- `input`（字符串；`smelt` 必填）：原料源槽地址，必须是 `inv:9`–`inv:44`，如 `inv:12`（整叠投入 `furnace:input`）
- `fuel`（字符串；`smelt` 必填）：燃料源槽地址，必须是 `inv:9`–`inv:44` 且与 `input` 不同，如 `inv:14`（整叠投入 `furnace:fuel`）
- `to`（字符串；可选）：产物目标槽地址，必须 `inv:9`–`inv:44`，如 `inv:20`；不给就在背包里找第一个可接收槽

`smelt` 首次要求熔炉三槽全空（否则拒绝并列出当前内容）；投料后等待原料烧完、产物满栈或等待时限到达，再把产物路由到 `to` 或背包空位（不覆盖异类/满槽），剩余燃料退回原燃料槽（放不下就留在炉内并报告），最后刷新观察记录。

#### `await attack({ entityId?, target?, type? })` → `Promise<string>`

攻击指定目标，直到它死亡或丢失（无固定时长上限）。自写近战：自动装备持续输出最高的近战武器；超出攻击距离时用 Navigator 跟随（跟随目标距 2 格，跟随到 ≤2.5 格停步原地攻击；攻击挥击距离 ≤3.5 格，不在 3.0–3.5 格提前停步；视野 128 格；目标跨格或变远超出攻击距离时重新跟随）；每次挥击前 `lookAt`，冷却按主手真实攻速（完整充能 1000/attackSpeed 毫秒，读不到时回退玩家基础攻速 4.0）；暂停/取消可中断等待中的 `lookAt` 与 `attack`；命中只统计来自自己的 `entityHurt`（事件带 `source` 时过滤非自己来源，无 `source` 的旧事件仍计数），击杀认 `entityDead` 或血量 ≤0（真机通常只靠 `entityDead`）；目标丢失或跑出视野时如实报告“无法确认是否死亡”。目标无敌或服务端持续拒绝伤害属于无进展，不设隐藏时长或次数上限，只由目标死亡/丢失/超出视野/取消 Stop/掉血/寻路失败收口（Stop-only 契约）。苦力怕引爆（`metadata[16]===1`）且副手有盾时停移动举盾，状态解除后放下；击杀后局部拾取（半径 8、预算 5 秒、最多 8 件、到达半径 0.8、等待 800ms、单次寻路 8 秒）。`entityId` 与 `target` 至少给一个。**可续做**（续做前确认 `entityId` 目标是否还在；不在时如实报告无法确认是否死亡，不重打）。

- `entityId`（整数；可选）：快照/`observe()` 里的实体 id
- `target`（字符串；可选）：实体 id 或名字/名字子串（如 `zombie`、`cow`、玩家名）
- `type`（字符串；可选）：配合 `target` 指定类型：`entity`（生物/动物）或 `player`

#### `await useEntity({ entityId?, target?, type? })` → `Promise<string>`

右键/使用一个实体（上船、开矿车、按按钮等）；不会攻击。猪灵交易请用 `TradeWithPiglin`。**不可续做**。

- `entityId`（整数；可选）
- `target`（字符串；可选）：实体名字，如 `piglin`、`boat`
- `type`（字符串；可选）：`entity` / `player`
- 目标必须存在、不是自己且距离不超过 4.5 格，否则回执拒绝

### 4.3 物品与槽位

槽位地址：`inv:5`–`inv:45`（5–8 护甲、9–35 主背包、36–44 快捷栏、45 副手；0–4 是合成/产物格不可寻址）、`container:N`（容器第 N 格，移动前先用 `container inspect` 记录）、`furnace:input` / `furnace:fuel` / `furnace:output`。涉及容器/熔炉窗口时只有 `inv:9`–`inv:44` 在窗口里可用，且一次 `moveItem` 不能直接跨容器和熔炉。显式引用槽位地址的模型动作（`placeBlock`/`placeHere`/`moveItem`/`inventory`/`smelt` 的源与目标槽）在修改前会按最近观察记录校验当前内容，不一致或未观察会被拒绝且不修改物品；`container loot` 这类自行清点并搬运的动作不走观察守卫。每轮世界快照刷新 `inv:5`–`inv:45` 的观察，`inspectItem` 只刷新被查看的那一格，`observe()` 不写入观察记录。

#### `await moveItem({ op, from, to, count?, coords? })` → `Promise<string>`

按槽位地址移动/合并/交换物品。**不可续做**。

- `op`（字符串；必填）：`move`（移动/合并/拆分）或 `swap`（整格交换）
- `from` / `to`（字符串；必填）：源/目标槽位地址，如 `inv:12`、`container:3`、`furnace:input`；两者不能相同
- `count`（整数；可选）：仅 `move`；移动几个，不给就整叠/尽量合并；必须是正整数且不超过源数量与目标剩余容量
- `coords`（字符串；可选）：引用 `container:` / `furnace:` 槽位时给方块坐标 `"x,y,z"`；不给就找最近 4 格内对应方块
- `move` 只能合并身份相同的物品（名称、耐久、附魔、自定义名称一致），不同物品会拒绝并提示改用 `swap`；`swap` 不接受 `count` 且两格都空时拒绝

#### `await inspectItem({ slot, coords? })` → `Promise<string>`

查看指定槽位物品的附加详情（Lore、药水效果、成书、染色/纹饰/烟花、内容物、修复成本等）；只读，不修改物品，但会记录该槽位观察。**不可续做**。

- `slot`（字符串；必填）：槽位地址，如 `inv:12`、`container:3`、`furnace:input`
- `coords`（字符串；可选）：容器/熔炉槽位坐标 `"x,y,z"`；不给就找最近 4 格内对应方块

#### `await inventory({ op, slot, count? })` → `Promise<string>`

背包操作：`equip` 装备指定槽位物品（自动装到手/护甲/副手）、`consume` 吃/喝、`discard` 丢弃；丢出的物品实体按单活动批次身份观察免疫（`entitySpawn`/`physicsTick`，结合背包清点差识别物品名、元数据可读时匹配物品、限定丢弃位置相邻区域，预期数量出现或下一物理 tick 实体表扫描后收口，取消/断线清理）。**不可续做**。

- `op`（字符串；必填）：`equip` / `consume` / `discard`；其他值回执拒绝
- `slot`（字符串；必填）：槽位地址，如 `inv:12`；只接受 `inv:5`–`inv:45`
- `count`（整数；可选）：仅 `discard`；丢几个（1 到该槽数量，不给就整叠）；`equip`/`consume` 传了会显式拒绝。`consume` 对非食物直接拒绝并列出背包里能吃的物品

### 4.4 下界与建筑脚本

#### `await BuildNetherPortal({ radius? })` → `Promise<string>`

仅在主世界可用：自动选址、搭 10 格黑曜石门框、点亮并进入下界。有 10 块黑曜石直接摆框（另需打火石与 10 个脚手架方块）；没有则用 10 个岩浆桶 + 1 个水桶浇筑（另需打火石与 80 个模具方块）。缺料或没场地直接拒绝，不跑腿。过程状态驱动、响应取消并回读真实世界；点亮按开口目标空气格与相邻门框黑曜石面交互并等待 `/` 回读 `nether_portal`。寻路失败不一律降级原地：掉血中止返回“建门中断（掉血中止）”并保留场地，寻路不可用如实失败，只有 NoPath 等普通走不到才原地尝试。**可续做**；`Stop` 清理钩子接收完整取消上下文，停止寻路/挖掘/用物品并状态驱动收水，不拆已生成的 obsidian。完整备料、场地与流程见 [`NETHER.md`](NETHER.md)。

- `radius`（整数；可选；默认 8；内部把上限夹到 32）：选址搜索半径

#### `await FindFortress({ direction?, maxDistance? })` → `Promise<string>`

在下界沿一个方向直线推进，扫描下界砖/刷怪笼/烈焰人，发现就停止并报告最近目标坐标（距离 ≤16 格时提示就在附近）；不主动进要塞。**可续做**；`Stop` 有清理钩子。寻路失败/不可达立即停止并按真实坐标报告实际已走距离（坐标读不到如实说明），零前进不重复同目标；`Stop` 后按真实坐标报告进度。完整行为见 [`NETHER.md`](NETHER.md)。

- `direction`（字符串；可选）：`x+` / `x-` / `z+` / `z-`；优先级为显式合法方向 > 续做检查点方向 > 当前朝向
- `maxDistance`（整数；可选；默认 512；内部夹到 24–4096）：最多走多少格

#### `await TradeWithPiglin({ item?, count?, maxGold?, radius? })` → `Promise<string>`

重复用金锭和成年猪灵以物易物，直到拿到目标物品或金锭耗尽；会先确保穿着金装备；不攻击猪灵、不开旁边容器；交易中掉血 ≥4 会停下来报信；幼年猪灵按 `metadata` baby 标记判断，读不到标记按未知跳过并说明；只有确认掉落物出现后才计数并写检查点，等待失败/取消/没等到掉落不计入；掉落拾取走统一拾取执行体（显式参数：半径 8、最多 4 件、预算 5 秒、到达半径 0.8、等待 800ms、单次寻路 8 秒）并沿用身体共享威胁追踪器（威胁或状态未知时停止并返回真实已捡数量）；取消覆盖装备/等待/拾取各步骤。**可续做**；`Stop` 有清理钩子。完整行为见 [`NETHER.md`](NETHER.md)。

- `item`（字符串；可选；默认 `ender_pearl`；未知名返回错误说明）
- `count`（整数；可选；默认 1；小于 1 按 1 处理）：背包里目标物品的总量目标
- `maxGold`（整数；可选；非正数按不限处理）：最多用几个金锭；不给用到目标达成或金锭耗尽
- `radius`（整数；可选；默认 16；内部夹到 2–32）

#### `await BuildAt({ blueprint, x, y, z, mode?, clearAir? })` → `Promise<string>`

把蓝图建到指定原点（原点对应蓝图最小角）。仅当配置了建筑工具时可用。默认先尝试服务器命令（`/fill` + `/setblock`，需 op）；命令被世界校验拒绝时**自动降级**为逐块放置；显式 `mode: "command"` 失败不降级，`mode: "place"` 直接逐块。逐块施工每步按 reach → dig（如需）→ equip → place 顺序；取消/Stop 抛出 aborted，掉血或寻路不可用中止整个计划（不推进检查点），其余单块失败跳过策略不变。**可续做**（按命令批次/放置步骤检查点继续）。完整施工与撤销语义见 [`BUILDING.md`](BUILDING.md)。

- `blueprint`（字符串；必填）：蓝图 id
- `x`、`y`、`z`（整数；必填）：原点坐标
- `mode`（字符串；可选）：`command`（`/fill`，需 op）或 `place`（逐块）；不给或其他值按自动模式（先 command，失败降级 place）
- `clearAir`（布尔；可选）：仅 `command` 模式，空气也写（清场）

#### `await UndoBuild({ blueprint })` → `Promise<string>`

按最近一次施工前快照还原该区域。仅当配置了建筑工具时可用。逐块还原同样按 reach → dig（如需）→ equip → place 顺序；取消/Stop 抛出 aborted，掉血或寻路不可用中止还原并保留未完成快照（回执“还原中断：…（剩余快照保留）”），其余单格失败跳过并计数。**不可续做**（还原跑一半比不跑更糟）。没有快照时返回 `没有可还原的现场：<id>`。

- `blueprint`（字符串；必填）：要还原的蓝图 id

## 5. 只读接口

### `await observe()` → 世界状态对象

返回调用时刻的结构化世界状态，与模型每轮看到的「世界快照」同源。读不到的字段可能是 `null`；用返回值判断，不要凭空猜测。

```jsonc
{
  "body": {
    "health": 20,
    "food": 20,
    "saturation": 5,
    "inWater": false,
    "xpLevel": 0,
    "xpProgress": 0,
    "onGround": true,
    "effects": ["strength II 45s"], // 字符串数组
  },
  "held": {
    "synced": true,
    "mainHand": { "slot": 36, "held": true, "name": "iron_sword", "count": 1 },
    "offHand": null,
    "armor": [],
    "mainHandDurability": 0.92, // 0–1 或 null
    "mainHandDurabilityUsed": 20,
    "mainHandDurabilityMax": 250,
    "mainHandDurabilityMaxInvalid": false, // 读到过 <=1 的无效上限时为 true
  },
  "backpack": {
    "synced": true,
    "freeSlots": 30, // inv:9–inv:44 的空位数；synced=false 时不可信
    "items": [
      {
        "slot": 36,
        "held": true,
        "name": "iron_sword",
        "count": 1,
        "durabilityUsed": 20,
        "durabilityMax": 250,
        "enchantments": ["sharpness II"],
        "hasDetails": true, // 可读字段才出现；无附加详情时省略
      },
    ],
  },
  "position": { "x": 0, "y": 64, "z": 0, "yaw": 0, "pitch": 0, "dimension": "overworld", "speed": 0 },
  "environment": { "timeOfDay": 6000, "weather": "Clear", "light": 15, "lightConfidence": "high", "day": 1 },
  "entities": [
    {
      "id": 7,
      "name": "zombie",
      "kind": "hostile",
      "distance": 3.2,
      "x": 3,
      "y": 64,
      "z": 0,
      "health": null, // mineflayer 不提供实体血量，当前恒为 null
      "power": 6.4, // 按真实属性/装备附魔与完整攻击档案计算的战力
      "threat": true, // 属于统一威胁集合时才出现（按可见度调整范围、视线与共享追踪宽限锁定你）
    },
  ],
  "entitiesPower": 6.4, // 威胁总战力：只汇总 threat === true 且战力已知的实体；扫描失败/不可知或威胁实体缺战力时为 null（未知）
  "selfPower": 12, // 自身战力：按真实武器/附魔、护甲/韧性与状态效果计算（含运行时重锤下落）；血量读不到时为 null（未知）
  "entitiesKnown": true, // 实体采样是否完整：false 表示位置不可读/采样出错/有坏实体（已采条目仍保留，不把空当 0）
  "blocksKnown": true, // 关键方块采样是否完整：false 保留已采条目并注明未知
  "fluidsKnown": true, // 液体扫描是否完整：false 保留已找到的源头并注明未知
  "blocks": [{ "name": "iron_ore", "distance": 5.1, "x": 5, "y": 62, "z": 0, "count": 3 }],
  "fluids": [{ "name": "water", "distance": 12.4, "x": 10, "y": 63, "z": 0 }],
  "screenshot": {
    "ref": null, // 或 { "file": "screenshot_xxx", "takenAt": 1730000000000 }
    "unavailableReason": "no screenshot taken yet", // ref 非空时为 null
    "view": { "yaw": 0, "pitch": 0 }, // 该帧自己的朝向（弧度），无则 null/省略
    "color": { "mean": 12, "p95": 40, "colouredFraction": 0.2, "grayscale": false }, // 该帧颜色统计，无则 null/省略
  },
  "goal": "收集木头",
  "meta": { "gamemode": "survival", "openScreen": null, "currentAction": "RunScript", "posture": null },
}
```

字段说明：

| 字段                                         | 内容                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `body`                                       | 血量、饱食、饱和度、是否在水里、经验等级/进度、是否着地、药水效果列表（`"strength II 45s"` 这类；罗马数字按完整数值展开，超出 1–3999 写“等级N”不截断）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `held`                                       | 主手/副手/护甲（`Item` 结构，耐久经组件感知读取：`damage`/`max_damage` 组件优先、`removedComponents` 不回退、缺失才回退 getter/注册表）、主手耐久比例（0–1 或 null）、原始耐久读数（已用/上限，与主手身份同源）、`mainHandDurabilityMaxInvalid`（读到过无效上限）；`synced=false` 表示背包还没同步（真实 bot 只在收到协议 `window_items(0)` 后为 true，初始未同步、login/respawn 重置；快照渲染“装备：未同步”），空手/空包不可信                                                                                                                                                                                                                                                                                                                 |
| `backpack`                                   | `items`（`inv:5`–`inv:45` 的 `Item` 数组）、`freeSlots`（`inv:9`–`inv:44` 空位数，未知为 null）、`synced`（口径同 `held.synced`，未同步时渲染“背包：未同步”）；`synced=false` 时不要把它读成背包空了                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `position`                                   | 坐标、朝向（弧度）、维度、水平速度估计（格/秒）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `environment`                                | 游戏内时间、天气（`Clear`/`Rain`/`Thunderstorm`/`Unknown`）、光照、光照可信度（`high`/`unknown`）、天数；时辰不可读时 `light: null` 且 `lightConfidence: 'unknown'`，露天扫描向上走到真实世界顶（世界高度/方块不可读时可信度为 unknown），不设固定 10 格上限                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `entities`                                   | 感知半径 32 格内的实体，加上所有超出半径但属于威胁集合的实体：id、名字（玩家为用户名，掉落物为物品名）、kind、距离、坐标、`health`（当前 mineflayer 不提供，通常为 `null`）、`power`（按实体真实属性、装备附魔与完整攻击档案（全部适用攻击方式及其伤害来源，含按伤害来源生效的保护附魔评估）计算的战力；玩家、掉落物、非生物实体没有该字段；战斗数值未知/不可信的实体不给战力，不编造数值）、`threat`（只在属于统一威胁集合时为 `true`——有效跟随距离按目标可见度调整、眼到眼视线与共享追踪宽限判定；其余省略）、附加标签 `tag`（玩家为 `player`、幼年村民为 `baby`，其余通常没有该字段）；生物眼高只认实体读数或原版数据表、玩家/自身眼高只认实体读数，读不到按未知不放行视线判定，不拿身高系数或默认值猜；威胁护甲/头部装备未知按最大可见度处理 |
| `entitiesPower` / `selfPower` / 三类采样标记 | 威胁总战力（只汇总 `threat === true` 的实体；扫描失败/状态不可知或威胁实体缺战力时为 `null`（未知），不当 0 或零威胁） / 自身战力（按真实武器/附魔、护甲/韧性与状态效果计算，含运行时重锤下落；血量读不到时为 null（未知），不当 0 或满血战力） / `entitiesKnown`（实体采样是否完整）、`blocksKnown`（关键方块采样是否完整）、`fluidsKnown`（液体扫描是否完整）：任一为 `false` 时保留已采条目并注明未知/不完整，不把空当 0；自身位置不可读时三者为 `false`                                                                                                                                                                                                                                                                                      |
| `blocks`                                     | 半径 32 格内关键方块列表；矿石按同名 26 邻域合并成矿脉并带 `count`（同脉格数，坐标是最近格），深板岩变体独立成脉；非矿关键方块逐格列出，不带 `count`；`blocksKnown=false` 时保留已采条目并注明方块采样不完整                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `fluids`                                     | 全已加载区块里最近的水、岩浆源头（`level=0`，每项 `{name, distance, x, y, z}`），没有则不列；与快照“寻找液体（全已加载区块）”一致；扫描按列/段缓存，方块更新只失效所在段，区块加载/卸载失效整列并回收，随世界生命周期回收，不设条数上限；`fluidsKnown=false` 时保留已找到项并注明液体扫描不完整                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `screenshot`                                 | 最近截图引用（`file`、`takenAt`）、不可用原因 `unavailableReason`、该帧朝向 `view` 与颜色统计 `color`（有则带，`grayscale=true` 表示该帧丢失颜色）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `goal` / `meta`                              | 当前目标；游戏模式 `gamemode`、打开的界面 `openScreen`、当前动作 `currentAction`、姿态 `posture`（`sneaking`/`sprinting` 等）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

`Item` 结构：`{ slot, held, name, count, durabilityUsed?, durabilityMax?, enchantments?, customName?, hasDetails? }`；可读到的耐久/附魔/自定义名称才带对应字段，`hasDetails` 只在有可查看附加详情时为 `true`。`held` 里的物品保留在主手所在槽位；`backpack.items` 与快照一样列出全部可寻址槽位（含护甲与副手）。

### `await locateBlock(name, radius = 64)` → `{ name, x, y, z, distance } | null`

在已加载区块、且距离不超过 `radius` 的范围内找最近的指定方块；支持矿石的深板岩别名（如 `iron_ore` 也会匹配 `deepslate_iron_ore`）。它不同于 `collectBlock({ scope: "loaded" })`：不会扫描半径之外的已加载区块。

- `name`（字符串）：方块 id；空字符串（含纯空白）报 `bad_argument`，未知方块名报 `failed`
- `radius`（整数；默认 64；范围 8–128）：搜索半径；非法值报 `bad_argument`
- 找到返回 `{ name, x, y, z, distance }`（`name` 是去掉命名空间后的查询键，距离保留 0.1 格；还没有自身位置时 `distance` 为 `null`）；范围内没有返回 `null`
- 只读：不移动、不占身体动作，但和其他调用一起按顺序串行排队

## 6. 输出、等待与返回值

- `print(...args)`：把参数用空格拼成一行写入输出；字符串原样，其余值尽量转 JSON 或字符串；`console.log/info/warn/error` 等价。所有输出按产生顺序收进回执的「输出：」段。
- `await sleep(ms)`：等待非负毫秒数；无效值会 reject。等待期间脚本仍占身体，反射可以抢占并挂起它；墙钟计时不暂停。
- `return value`：作为脚本返回值。字符串原样显示；其它值按 JSON（两空格缩进）格式化；无法 JSON 序列化时退回字符串形式。不 `return` 则回执没有「返回值」段。
- 回执完整包含返回值、输出、错误和出错行，**不做截断**。

成功回执：

```
返回值：
{ ... }

输出：
...
```

返回值与输出都为空时显示「脚本执行完成（没有输出）」。

## 7. 反射、挂起与覆盖

### 7.1 默认行为：反射照常，脚本可被挂起

反射（`mlg` 落地垫、`flee` 逃跑、`combat` 战斗、`eat` 进食、`hunt` 狩猎、`pickup` 拾取）默认全部生效，优先级高于脚本。脚本在等待动作、等待 `sleep` 或计算时被反射抢占：

1. 本次 `await` 暂停，脚本进程、变量、已有输出、声明都保留。
2. 反射结束后脚本从原处继续。
3. 正在等待的动作：
   - 可续做动作：自动从检查点恢复，原 `await` 继续等待直到拿到最终结果（见第 4 节各动作的「可续做」标注）。
   - 不可续做动作：恢复时该调用 reject `kind="interrupted"` 的错误，脚本可以 `try/catch` 后重试或改做别的。
   - 只读调用（`observe` / `locateBlock`）被挂起后自动重做。
4. 变量状态不丢；挂起时间**计入** `timeoutSeconds` 墙钟。

### 7.2 脚本覆盖反射

脚本需要自己接管某类自动行为时，可以在当前作用域内声明：

```js
await reflexes.claim('combat');
try {
  // 这里自动战斗反射不会启动
} finally {
  await reflexes.release('combat');
}
```

- `await reflexes.claim(...names)`：把反射名加入本脚本的负责集合；在集合内的反射不会启动。
  - 允许的名字：`mlg`、`flee`、`combat`、`eat`、`hunt`、`pickup`。
  - 声明 `mlg` 即关闭本次脚本作用域内的自动落地垫（落地由脚本自己负责）。
  - 未知名字报 `bad_argument`。
- `await reflexes.release(...names)`：释放指定反射；不传参数释放全部。
- 声明只影响本脚本当前这次动作，不会影响其他模型动作；脚本结束、报错、被 `Stop`/死亡时自动清空；挂起恢复后声明仍然有效。
- 未被声明的其他反射仍可抢占并挂起脚本。声明不会终止已经在跑的反射（正常执行时脚本占着身体，不会有已运行的反射）。
- 各反射的扫描与门卫语义：狩猎只在威胁集合为空且扫描状态已知时武装，自身或目标位置读不到一律拒绝；路线预检走 baritone 只读预检（独立的 hunt 设置快照，不改实时设置/目标/输入、不移动），success/noPath 才缓存、timeout 不缓存，缓存随世界变化与目标生命周期失效回收；非法/非有限目标、取消、搜索 error/canceled、无引擎/无预检能力/配置失败按作废收口，预检作废不算目标不可达且不缓存；空成功路径与起点已在近战 3 格内（含单节点/零移动成功路径）的路线仍做当前站位近身可达性检查（取整坐标、双方脚/头格干燥、脚格水平线与眼到眼视线无阻、眼高未知不放行、被围栏隔开等拒绝），所有非空路线终点必须在近战 3 格内并从终点站位复核近身可达（视线/干燥/围栏），读不到方块或眼高拒绝；追猎目标暂时超出 16 格仍跟踪，目标水状态未知/进水/路线失效立即放弃，自身相对血量基线累计掉血 ≥3 立即中止并放弃当前目标退出；自动战斗无固定时长上限，靠 250ms 动态复核、威胁消失、`assessCombat` 转逃、Stop/信号或攻击原语收口，自身相对血量基线累计掉血 ≥3 立即中止攻击并转撤退/停止拾取；落地垫不靠速度阈值门，排除非坠落状态后按落点真实倍率与 `ceil(fallDistance-3)` 判断（3 格内无伤、落点倍率未知不猜安全），只认世界回读成功（纯水只认水源方块（`water` 且 metadata 0）、收水只认本次实际放置格且收回只认空气），船按真实 1.21.4 实体名（如 `oak_boat`/`bamboo_raft`）在目标/相邻格识别、同一目标格只发一次并清理迟到骑乘，空桶收水检查可达/视线/空桶/主手并在确认 ack 仍失败时退出（无 ack 时无隐藏超时），蛛网落定后快速可取消挖掘；拾取在完整威胁集合非空或状态未知时立即停止，寻路/等待期间遇威胁也立即中止且当前件不计入已捡，返回真实已捡数量（部分成功不按完全失败静默；遇掉血中止、取消/Stop 或寻路不可用立即停止整轮、后续掉落不尝试且当前件不计数；失败掉落物按实体身份+位置+局部方块探针记住，消失/换对象/位置或局部方块变化即清、无时间/次数上限、全是失败目标则不武装反射；丢弃物免疫按单活动批次的实体身份观察（`entitySpawn`/`physicsTick`）+ 背包清点差识别物品名 + 实体元数据可读时要求匹配 + 丢弃位置相邻区域限定，预期数量出现或下一物理 tick 实体表扫描后收口、取消/断线清理，不按时间窗、不误标后续无关掉落；核心不藏默认参数，调用方显式给出半径/预算/件数/waitMs 等）；进食在饱食读不到时停止继续消耗。

## 8. 错误与回执

### 8.1 调用错误（脚本可捕获）

动作函数、`observe`、`locateBlock`、`reflexes` 调用失败时 reject 一个 Error 对象，带 `e.kind` 和 `e.message`，可用 `try/catch` 捕获：

| `e.kind`       | 触发情形                                                                                                                                              |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bad_argument` | 参数校验失败：未知参数、参数类型/必填不对、声明中带范围/枚举的约束越界或枚举外；`reflexes` 名字未知或不可覆盖；`locateBlock` 名字为空或 `radius` 非法 |
| `interrupted`  | 不可续做动作被反射打断（恢复时收到）；可重试                                                                                                          |
| `failed`       | 底层动作抛错/执行失败（如施工前置检查失败）、`locateBlock` 未知方块或读取失败；物理拒绝如没路、够不着、挖不动、缺材料通常以回执文字 resolve，不在此列 |

注意：动作的物理拒绝与业务失败通常以**回执文字** resolve（如没路、够不着、挖不动、缺材料），不是 reject；需要确认结果时请结合 `observe()` / `locateBlock()` 检查世界状态。脚本里不存在的函数名（拼错动作名或试图调用 `stop()` 等未提供的本地工具）会抛普通 `ReferenceError`，未捕获时按 `runtime` 失败，而不是 `bad_argument`。没有在声明中设置范围/枚举约束的参数（例如 `BuildNetherPortal` 的 `radius`）由动作原语处理，非法值通常也以回执文字返回。

### 8.2 脚本级失败（脚本接不住）

| 失败类型 `kind`                           | 含义                                                                                                    | 脚本能否捕获                 |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------- | ---------------------------- |
| `syntax`                                  | 编译期代码语法错误；回执附「第 N 行：源码行」                                                           | 否                           |
| `runtime`                                 | 未捕获的普通 JS 异常（含 `ReferenceError`、`TypeError`、运行时 `SyntaxError` 等）；尽量附出错行与源码行 | 否（未捕获时）               |
| `bad_argument` / `interrupted` / `failed` | 未捕获的 API 错误沿用原 kind                                                                            | 未捕获时失败；捕获后脚本继续 |
| `timeout`                                 | 达到 `timeoutSeconds` 指定墙钟超时                                                                      | 否                           |
| `failed`                                  | 子进程崩溃或启动失败                                                                                    | 否                           |

失败回执格式：

```
脚本失败（kind）：message
第 N 行：源码行

输出：
...
```

（没有定位或没有输出时相应段落省略。）

## 9. 超时、停止、死亡与并发

- **`timeoutSeconds`（必填）**：脚本允许运行的最长墙钟秒数（正整数，无上限）。从脚本开始执行算起，挂起时间也计入。到点强制杀死子进程并返回 `kind="timeout"` 的失败回执；若脚本正处于挂起，反射结束恢复时会拿到这条失败回执。脚本里无法捕获超时。
- **没有能力调用次数上限**，没有固定内存上限，返回值和输出不截断。动作函数本身仍可能带有与直接调用相同的内部时限（见第 3 节说明）。
- **Stop**：立即终止脚本进程，不产生完成事件；若脚本正在等待一个动作，该动作登记的清理钩子会先执行（例如正在 `smelt` 时的熔炉清空），清理结果出现在 Stop 回执里；如果脚本只是在 `sleep` 或计算，没有待清理的动作，直接停手。
- **死亡/断线**：终止脚本，不补发完成事件；按正常死亡/断线流程处理（重生/重连唤醒一次等）。
- **并发**：所有动作、`observe`、`locateBlock` 按发出顺序串行排队；`Promise.all` 不会让身体并行做多个动作。同一时刻只有一份脚本占身体。
- **停止与恢复的边界**：脚本变量在挂起期间保留；被 Stop/死亡彻底终止后不保留、不重放。

## 10. 教程：从零写脚本

### 10.1 循环收集并返回摘要

```js
const got = [];
for (let i = 0; i < 8; i++) {
  got.push(await collectBlock({ type: 'oak_log', count: 1, radius: 32 }));
}
return { count: got.length, last: got[got.length - 1] };
```

要点：

- `await` 保证每次收集结束后才开始下一次；`collectBlock` 本身会走去目标、挖并捡起。
- 返回对象会被格式化成「返回值：」段的 JSON；`print` 的内容进入「输出：」段。

### 10.2 先观察世界，再决定去哪、挖什么

```js
const state = await observe();
print('HP', state.body.health, 'pos', state.position);
if (state.body.health <= 0) return '已经死了，不开始行动';

const block = await locateBlock('iron_ore', 32);
if (!block) return '附近没有铁矿';
await goTo({ x: block.x, y: block.y, z: block.z });
return await mineBlock({ x: block.x, y: block.y, z: block.z });
```

要点：

- `observe()` 的字段可能是 `null`，判断后再用；不要假设一定有数值。
- `locateBlock` 只查已加载区块；返回 `null` 时换半径、换方向或先移动再查。

### 10.3 处理反射打断：捕获 `interrupted` 并重试

```js
for (let attempt = 1; attempt <= 3; attempt++) {
  try {
    return await craft({ item: 'oak_planks', count: 4 });
  } catch (e) {
    if (e.kind !== 'interrupted') throw e;
    print('被反射打断，重试第', attempt, '次');
  }
}
return '多次被打断，未能完成合成';
```

要点：

- `craft` 不可续做，被反射抢占后恢复时会抛 `interrupted`；捕获后重试。
- 如果用的是可续做动作（例如 `goTo`、`collectBlock`），不需要手动重试，原 `await` 会被自动恢复。
- 其他 `kind`（如 `bad_argument`）通常是代码/参数问题，直接 `throw` 让回执报告更好。

### 10.4 自己负责战斗：声明覆盖反射

```js
await reflexes.claim('combat');
try {
  return await attack({ target: 'zombie', type: 'entity' });
} finally {
  await reflexes.release('combat');
}
```

要点：

- 声明期间 `combat` 反射不会启动；`flee`、`eat`、`mlg` 等其他反射仍可抢占（需要的话分别 `claim`）。
- 用 `try/finally` 显式释放更清楚；即使忘写，脚本结束时也会自动释放。

### 10.5 使用观测、槽位地址与熔炉

```js
const state = await observe();
print('背包:', state.backpack.items.map((it) => `${it.slot}:${it.name}×${it.count}`).join(', '));

const read = await furnace({ op: 'read' });
print(read);

const result = await furnace({
  op: 'smelt',
  input: 'inv:12',
  fuel: 'inv:14',
  to: 'inv:20',
});
return result;
```

要点：

- 槽位地址形态见第 4.3 节；动容器槽位前先 `container({ op: "inspect" })`，动熔炉前先 `furnace({ op: "read" })` 并确保观察是最新的。
- `smelt` 首次要求熔炉三槽全空，`input`/`fuel`/`to` 都必须是 `inv:9`–`inv:44` 且 `input` 与 `fuel` 不能同槽；不满足会在回执里拒绝。
- `observe()` 里的背包物品带 `slot`，但 `observe()` 不写入槽位观察记录（`inventory` 也不是只读查询，只支持 equip/consume/discard）；背包观察来自每轮快照与成功操作后的回读，容器/熔炉先 `container({ op: "inspect" })` / `furnace({ op: "read" })`，单槽可用 `inspectItem`。

### 10.6 等待与轮询

```js
for (let i = 0; i < 20; i++) {
  const s = await observe();
  if ((s.backpack.freeSlots ?? 0) >= 4) return '背包有空间了';
  await sleep(500);
}
return '等待超时';
```

要点：

- 脚本没有 `setTimeout`，等待用 `sleep(ms)`。
- 轮询期间脚本仍占身体；如果这时反射触发，脚本会被挂起，`sleep` 和挂起时间都计入 `timeoutSeconds`，记得给足超时。
- 不要用无限循环；用明确次数或状态条件。

### 10.7 调试脚本

- 用 `print()` 打印关键步骤的观测值和动作回执；输出完整保留在回执里。
- 动作失败通常 resolve 在回执文字里；用 `observe()` 核对结果。
- 未捕获异常的失败回执会指出 kind、message、出错行和该行源码；先看第一处抛错点。

### 10.8 调用建筑与下界脚本

```js
// 仅当配置了建筑工具时可用：
const built = await BuildAt({ blueprint: 'cabin-3f9a', x: 100, y: 64, z: 100, mode: 'place' });
print(built);

// 下界脚本在任意配置下都可用：
const portal = await BuildNetherPortal({ radius: 12 });
return { portal };
```

要点：

- `BuildAt` / `UndoBuild` 只有在配置了建筑工具时才出现在脚本动作里（见 [`BUILDING.md`](BUILDING.md)）。
- `BuildNetherPortal`、`FindFortress`、`TradeWithPiglin` 的参数、备料要求与续做/清理语义见 [`NETHER.md`](NETHER.md)。

## 11. 常见陷阱

- **误以为 `Promise.all` 会并行动作**：实际按顺序串行执行；想让多个动作按特定顺序，直接依次 `await`。
- **只靠 try/catch 判断动作成功**：物理拒绝/失败常写在 resolve 的回执文字里；结合观测确认。
- **把所有错误都当成 `bad_argument`**：声明里没有约束的参数由动作原语处理，常以回执文字返回；调用不存在的函数是 `ReferenceError`（失败类型 `runtime`）。
- **忘了 `interrupted` 只针对不可续做动作**：可续做动作自动恢复，不用重试；不可续做动作要自己处理或让脚本失败报告。
- **以为 `claim` 能关闭所有反射**：只关闭声明的那几种；其他未声明反射仍会抢占。
- **超时时间给太小**：`timeoutSeconds` 计入 `sleep`、挂起和所有等待；长任务、可能被反射打断的任务给足时间。
- **打印太多内容**：输出不会截断，全部进入模型下一轮上下文；只打印需要看的部分。
- **在脚本里等模型/调用工具**：脚本不能调用 `RunScript`、`Finish`、`Stop`、`UpdateGoal`、`findBlock` 或建筑设计类本地工具；需要模型决策就结束脚本、用返回值汇报。
- **依赖未提供的 JS 环境**：没有 `setTimeout`、`process`、`require`、`fetch`；`eval`/`Function`/`WebAssembly` 被禁用；等待用 `sleep`，数据读写只能通过动作函数和只读接口。

## 12. 模型提示词与动作清单的生成关系

`src/prompts.ts` 中的 `RunScript` 文案是模型看到的静态参考；其中的 `{{SCRIPT_ACTIONS}}` 占位符由 `src/body/catalog.ts` 在构建工具目录时，根据动作声明和同名工具文案自动生成——新增动作或参数时，模型看到的动作函数参考会自动更新。`docs/RUNSCRIPT.md`（本文档）是面向人的完整教程与参考，新增/修改动作时需同步更新第 4 节；`docs/TOOLS.md`、`docs/BUILDING.md`、`docs/NETHER.md` 也覆盖同一批公开接口的说明。测试会检查每个占身体动作及其参数都出现在模型可见参考和本文档中。
