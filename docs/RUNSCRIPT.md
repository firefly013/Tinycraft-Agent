# RunScript 标准库参考与教程

`RunScript` 让模型写一段 JavaScript，在身体侧的隔离沙箱里连续调用现有动作原语。整段脚本算一个占用身体的动作：调用后工具立刻返回 `accepted` 并结束当前回合，脚本完成或失败时再用一条 Tool 事件把完整结果交回并唤醒模型。

本文档是脚本作者（模型）和人共用的参考：先讲执行模型与语言环境，再给出全部全局接口、动作函数、观测对象、错误与生命周期语义，最后是可直接照抄的教程示例和常见陷阱。

> 模型在提示词里看到的 `RunScript` 说明与本文内容一致；其中动作函数清单由工具声明与工具文案生成，新增动作或参数时会自动出现在模型看到的说明里。本文档需要与 `src/body/catalog.ts`、`src/prompts.ts` 保持同步。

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
2. 工具立刻返回 `accepted` 并结束本轮；脚本开始在身体侧执行，占用身体。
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
- **没有**的东西：Mineflayer 的 `bot` 对象、`require` / `import`、`process`、环境变量、`fetch` / 网络、文件系统、`eval` / `Function`、WebAssembly、Node 定时器（用 `sleep` 代替）。
- 不能递归调用 `RunScript`；不能调用本地工具 `Stop`、`Finish`、`UpdateGoal`、`findBlock` 或建筑设计类工具（找方块用 `locateBlock`）。
- 动作函数接收一个参数对象，参数与同名工具完全一致；`descriptions` 可省略（自动填「脚本内调用 动作名」）。所有未知参数、类型错误、缺少必填、越界、枚举外都会以 `bad_argument` 拒绝。
- 所有动作与观测调用**按发出顺序串行执行**：即使写成 `Promise.all`，底层也不会并行动身体；调用按到达顺序排队。反射声明调用是即时控制，不进动作队列。
- 脚本在独立子进程中运行，文件、网络、子进程权限都被关闭，且不继承父进程环境变量；脚本里只有本文列出的受控接口。

## 4. 动作函数参考

调用形式：`await 动作名({ 参数... })`，无参数时可省略对象写 `await 动作名()`。所有动作函数返回 `Promise<string>`，解析为与同名工具相同的回执文字。

**关于返回值**：动作成功、物理拒绝或失败说明通常都写在 resolve 的回执文字里（例如没路、够不着、挖不动、材料不足）；`reject` 只用于参数非法（`bad_argument`）、被反射打断且不可续做（`interrupted`）、底层异常/执行失败（`failed`）。要判断世界是否真的改变，优先用 `observe()` / `locateBlock()` 检查，不要只看有没有抛错。

**关于抢占**：反射抢占脚本时，下面标注「可续做」的动作会从检查点自动恢复，原 `await` 继续等待并拿到最终结果；标注「不可续做」的动作会在恢复时 reject `kind="interrupted"`，需要自己在代码里 `try/catch` 重试或处理。

### 4.1 移动、挖掘与放置

#### `await goTo({ x, y, z })` → `Promise<string>`

走到指定坐标；寻路可挖、可垫、可上下竖井。最终目的地在液体里会被拒绝。**可续做**。

- `x`（整数；必填）
- `y`（整数；必填）
- `z`（整数；必填）

#### `await mineBlock({ x, y, z, force? })` → `Promise<string>`

挖掉指定坐标的一格方块；挖开后会引水/岩浆到身上时默认拒绝，不可破坏方块也会提前拒绝。**可续做**（续做前会确认该格是否已经是空气）。

- `x`、`y`、`z`（整数；必填）：方块坐标
- `force`（布尔；可选）：`true` = 强行挖，忽略掉落要求与液体保护（危险）

#### `await collectBlock({ type, count?, radius?, scope? })` → `Promise<string>`

收集指定方块若干个：在已加载区块扫描目标，走过去挖并捡起掉落。**可续做**，检查点记录已经收集的数量。

- `type`（字符串；必填）：方块 id，如 `iron_ore`、`oak_log`
- `count`（整数；可选；默认 1；范围 1–64）
- `radius`（整数；可选；默认 32；范围 8–128）：扫描半径（格），只扫描已加载区块
- `scope`（字符串；可选；默认 `near`；取值 `near` / `loaded`）：`near` 按 `radius` 扫描；`loaded` 扫描所有已加载区块并忽略 `radius`

#### `await placeBlock({ slot, type, x, y, z })` → `Promise<string>`

从指定槽位取方块放到指定坐标；`type` 必须与该槽物品一致；槽位内容按最近观察记录校验。**可续做**。

- `slot`（字符串；必填）：槽位地址，如 `inv:13`
- `type`（字符串；必填）：方块 id，如 `dirt`、`oak_planks`
- `x`、`y`、`z`（整数；必填）：放置位置

#### `await placeHere({ slot, type, count? })` → `Promise<string>`

跳起来在脚下垫高：每跳一次垫高 1 格，最多 8 格。**可续做**。

- `slot`（字符串；必填）：槽位地址，如 `inv:13`
- `type`（字符串；必填）：方块 id，必须与槽位物品一致
- `count`（整数；可选；默认 1）：垫几格

### 4.2 交互、合成与熔炼

#### `await container({ op, coords? })` → `Promise<string>`

操作附近容器：`inspect` 逐槽清点并打印 `container:N` 槽位地址与内容；`loot` 把容器物品全部搬进背包。**不可续做**（被抢占会收到 `interrupted`）。移动容器槽位前必须先 `inspect`。

- `op`（字符串；必填）：`inspect` / `loot`
- `coords`（字符串；可选）：`"x,y,z"`；不给就找最近 4 格内的容器

#### `await useBlock({ x, y, z })` → `Promise<string>`

右键指定坐标的方块：开箱、开门、熔炉、工作台等。**可续做**。

#### `await craft({ item, count? })` → `Promise<string>`

合成指定物品若干个，会自动寻找或放置工作台。**不可续做**。

- `item`（字符串；必填）：物品 id，如 `oak_planks`、`crafting_table`
- `count`（整数；可选；默认 1）

#### `await furnace({ op, coords?, input?, fuel?, to? })` → `Promise<string>`

操作熔炉。**可续做**：`smelt` 从检查点继续；`read` 不修改熔炉，被抢占后重新读取。停止脚本时，正在执行的熔炉操作会先执行清理钩子（把炉内物品收回），结果出现在 `Stop` 回执里。

- `op`（字符串；必填）：`read` 看三槽 / `smelt` 烧炼一整轮
- `coords`（字符串；可选）：熔炉坐标 `"x,y,z"`；不给就找最近 4 格内熔炉；附近没有就拒绝，不自动放置
- `input`（字符串；`smelt` 必填）：原料源槽地址，如 `inv:12`（整叠投入 `furnace:input`）
- `fuel`（字符串；`smelt` 必填）：燃料源槽地址，如 `inv:14`（整叠投入 `furnace:fuel`）
- `to`（字符串；可选）：产物目标槽地址，如 `inv:20`；不给就在背包里找第一个可接收槽

#### `await attack({ entityId?, target?, type? })` → `Promise<string>`

攻击指定目标，直到它死亡或跑掉。**可续做**（续做前确认目标是否已经不在了）。

- `entityId`（整数；可选）：快照/`observe()` 里的实体 id
- `target`（字符串；可选）：实体 id 或名字（如 `zombie`、`cow`、玩家名）
- `type`（字符串；可选）：配合 `target` 指定类型：`entity` 或 `player`

#### `await useEntity({ entityId?, target?, type? })` → `Promise<string>`

右键/使用一个实体（上船、开矿车、按按钮等）；不会攻击。猪灵交易请用 `TradeWithPiglin`。**不可续做**。

- `entityId`（整数；可选）
- `target`（字符串；可选）：实体名字，如 `piglin`、`boat`
- `type`（字符串；可选）：`entity` / `player`

### 4.3 物品与槽位

槽位地址：`inv:5`–`inv:45`（背包/快捷栏/护甲/副手）、`container:N`（容器第 N 格，移动前一览用 `container inspect` 记录）、`furnace:input` / `furnace:fuel` / `furnace:output`。模型提交槽位操作前会按最近观察记录校验当前内容，不一致或未观察会被拒绝且不修改物品。

#### `await moveItem({ op, from, to, count?, coords? })` → `Promise<string>`

按槽位地址移动/合并/交换物品。**不可续做**。

- `op`（字符串；必填）：`move`（移动/合并/拆分）或 `swap`（整格交换）
- `from` / `to`（字符串；必填）：源/目标槽位地址，如 `inv:12`、`container:3`、`furnace:input`
- `count`（整数；可选）：仅 `move`；移动几个，不给就整叠
- `coords`（字符串；可选）：引用 `container:` / `furnace:` 槽位时给方块坐标 `"x,y,z"`；不给就找最近 4 格内对应方块

#### `await inspectItem({ slot, coords? })` → `Promise<string>`

查看指定槽位物品的附加详情（Lore、药水效果、成书、染色/纹饰/烟花、内容物、修复成本等）；只读，不修改物品，但会记录该槽位观察。**不可续做**。

- `slot`（字符串；必填）：槽位地址，如 `inv:12`、`container:3`、`furnace:input`
- `coords`（字符串；可选）：容器/熔炉槽位坐标 `"x,y,z"`

#### `await inventory({ op, slot, count? })` → `Promise<string>`

背包操作：`equip` 装备指定槽位物品（自动装到手/护甲/副手）、`consume` 吃/喝、`discard` 丢弃。**不可续做**。

- `op`（字符串；必填）：`equip` / `consume` / `discard`
- `slot`（字符串；必填）：槽位地址，如 `inv:12`；只接受 `inv:5`–`inv:45`
- `count`（整数；可选）：仅 `discard`；丢几个，不给就整叠

### 4.4 下界与建筑脚本

#### `await BuildNetherPortal({ radius? })` → `Promise<string>`

自动选址、搭 10 格黑曜石门框、点亮并进入下界。有 10 块黑曜石直接摆框；没有则用 10 个岩浆桶 + 1 个水桶浇筑。缺料或没场地直接拒绝，不跑腿。**可续做**；`Stop` 有清理钩子。

- `radius`（整数；可选；默认 8；范围 4–32）：选址搜索半径

#### `await FindFortress({ direction?, maxDistance? })` → `Promise<string>`

在下界沿一个方向直线推进，扫描下界砖/刷怪笼/烈焰人，报告最近要塞坐标；停在 16 格外，不主动进要塞。**可续做**；`Stop` 有清理钩子。

- `direction`（字符串；可选）：`x+` / `x-` / `z+` / `z-`；不给按当前朝向
- `maxDistance`（整数；可选；默认 512）：最多走多少格

#### `await TradeWithPiglin({ item?, count?, maxGold?, radius? })` → `Promise<string>`

重复用金锭和成年猪灵以物易物，直到拿到目标物品或金锭耗尽；会先确保穿着金装备；不攻击猪灵、不开旁边容器。**可续做**；`Stop` 有清理钩子。

- `item`（字符串；可选；默认 `ender_pearl`）
- `count`（整数；可选；默认 1）
- `maxGold`（整数；可选）：最多用几个金锭；不给用到目标达成或金锭耗尽
- `radius`（整数；可选；默认 16）

#### `await BuildAt({ blueprint, x, y, z, mode?, clearAir? })` → `Promise<string>`

把蓝图建到指定原点（原点对应蓝图最小角）。仅当配置了建筑工具时可用。有 op 自动用服务器命令（快），没 op 逐块放置。**可续做**。

- `blueprint`（字符串；必填）：蓝图 id
- `x`、`y`、`z`（整数；必填）：原点坐标
- `mode`（字符串；可选）：`command`（`/fill`，需 op）或 `place`（逐块）；不给按权限自动选
- `clearAir`（布尔；可选）：仅 `command` 模式，空气也写（清场）

#### `await UndoBuild({ blueprint })` → `Promise<string>`

按施工前快照还原该区域。仅当配置了建筑工具时可用。**不可续做**（还原跑一半比不跑更糟）。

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
  },
  "backpack": {
    "synced": true,
    "freeSlots": 30,
    "items": [
      {
        "slot": 36,
        "held": true,
        "name": "iron_sword",
        "count": 1,
        "durabilityUsed": 20,
        "durabilityMax": 250,
        "enchantments": ["sharpness II"],
        "customName": null,
        "hasDetails": false,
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
      "health": 20,
      "power": 4,
    },
  ],
  "entitiesPower": 4,
  "selfPower": 12,
  "blocks": [{ "name": "iron_ore", "distance": 5.1, "x": 5, "y": 62, "z": 0, "count": 3 }],
  "fluids": [{ "name": "water", "distance": 12.4, "x": 10, "y": 63, "z": 0 }],
  "screenshot": { "ref": null, "unavailableReason": "no screenshot taken yet" },
  "goal": "收集木头",
  "meta": { "gamemode": "survival", "openScreen": null, "currentAction": "RunScript", "posture": null },
}
```

字段说明：

| 字段                          | 内容                                                                                                                                    |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `body`                        | 血量、饱食、饱和度、是否在水里、经验等级/进度、是否着地、药水效果列表（`"strength II 45s"` 这类）                                       |
| `held`                        | 主手/副手/护甲（`Item` 结构）、主手耐久比例（0–1 或 null）、原始耐久读数（已用/上限）；`synced=false` 表示背包还没同步，空手/空包不可信 |
| `backpack`                    | `items`（`Item` 数组）、`freeSlots`、`synced`                                                                                           |
| `position`                    | 坐标、朝向（弧度）、维度、水平速度估计                                                                                                  |
| `environment`                 | 游戏内时间、天气（`Clear`/`Rain`/`Thunderstorm`/`Unknown`）、光照、光照可信度、天数                                                     |
| `entities`                    | 感知范围内实体：id、名字、kind、距离、坐标、血量、威胁战力 `power`（食物/中立怪无）、附加标签 `tag`（村民职业/幼年等）                  |
| `entitiesPower` / `selfPower` | 附近敌对实体战力总和 / 自身战力                                                                                                         |
| `blocks`                      | 关键方块最近列表；矿石按矿脉合并时带 `count`（同脉格数），非矿关键方块逐格列出                                                          |
| `fluids`                      | 已加载区块里最近的水/岩浆                                                                                                               |
| `screenshot`                  | 最近截图引用（文件、时间）、不可用原因，以及该帧的朝向/颜色统计（有则带）                                                               |
| `goal` / `meta`               | 当前目标；游戏模式、打开的界面、当前动作、姿态（潜行/疾跑等）                                                                           |

`Item` 结构：`{ slot, held, name, count, durabilityUsed?, durabilityMax?, enchantments?, customName?, hasDetails? }`；可读到的耐久/附魔/自定义名称才带对应字段。

### `await locateBlock(name, radius = 64)` → `{ name, x, y, z, distance } | null`

在已加载区块里找最近的指定方块；支持矿石的深板岩别名（如 `iron_ore` 也会匹配 `deepslate_iron_ore`）。

- `name`（字符串）：方块 id；空字符串报 `bad_argument`，未知方块名报 `failed`
- `radius`（整数；默认 64；范围 8–128）：搜索半径；非法值报 `bad_argument`
- 找到返回 `{ name, x, y, z, distance }`（距离保留 0.1 格）；范围内没有返回 `null`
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

反射（`mlg` 落地垫、`flee` 逃跑、`combat` 战斗、`eat` 进食、`pickup` 拾取）默认全部生效，优先级高于脚本。脚本在等待动作、等待 `sleep` 或计算时被反射抢占：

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
  - 允许的名字：`combat`、`flee`、`eat`、`pickup`。
  - `mlg` 落地垫不可覆盖；声明 `mlg` 会报 `kind="bad_argument"` 的错误。
  - 未知名字同样报 `bad_argument`。
- `await reflexes.release(...names)`：释放指定反射；不传参数释放全部。
- 声明只影响本脚本当前这次动作，不会影响其他模型动作；脚本结束、报错、被 `Stop`/死亡时自动清空；挂起恢复后声明仍然有效。
- 未被声明的其他反射仍可抢占并挂起脚本；`mlg` 永远可以抢占。声明不会终止已经在跑的反射（正常执行时脚本占着身体，不会有已运行的反射）。

## 8. 错误与回执

### 8.1 调用错误（脚本可捕获）

动作函数、`observe`、`locateBlock`、`reflexes` 调用失败时 reject 一个 Error 对象，带 `e.kind` 和 `e.message`，可用 `try/catch` 捕获：

| `e.kind`       | 触发情形                                                                                                                   |
| -------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `bad_argument` | 动作名不存在、参数类型/必填/范围/枚举不对、额外参数、`reflexes` 名字非法或不可覆盖、`locateBlock` 名字为空或 `radius` 非法 |
| `interrupted`  | 不可续做动作被反射打断（恢复时收到）；可重试                                                                               |
| `failed`       | 底层动作抛错/执行失败、`locateBlock` 未知方块或读取失败                                                                    |

注意：动作的物理拒绝与业务失败通常以**回执文字** resolve（如没路、够不着、挖不动、缺材料），不是 reject；需要确认结果时请结合 `observe()` / `locateBlock()` 检查世界状态。

### 8.2 脚本级失败（脚本接不住）

| 失败类型 `kind`                           | 含义                                       | 脚本能否捕获                 |
| ----------------------------------------- | ------------------------------------------ | ---------------------------- |
| `syntax`                                  | 代码语法错误；回执附「第 N 行：源码行」    | 否                           |
| `runtime`                                 | 未捕获的普通 JS 异常；尽量附出错行与源码行 | 否（未捕获时）               |
| `bad_argument` / `interrupted` / `failed` | 未捕获的 API 错误沿用原 kind               | 未捕获时失败；捕获后脚本继续 |
| `timeout`                                 | 达到 `timeoutSeconds` 指定墙钟超时         | 否                           |
| `failed`                                  | 子进程崩溃或启动失败                       | 否                           |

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
- **没有能力调用次数上限**，没有固定内存上限，返回值和输出不截断。
- **Stop**：立即终止脚本进程，不产生完成事件；若脚本正在等待一个动作，该动作的清理钩子（如熔炉清空）会先执行，清理结果出现在 Stop 回执里。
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

- 声明期间 `combat` 反射不会启动；`flee`、`eat`、`mlg` 等其他反射仍可抢占（需要的话分别 `claim`，除了不可覆盖的 `mlg`）。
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
- `observe()` 里的背包物品带 `slot`，但 `observe()` 不替代槽位观察记录；不确定时先调用 `inventory`/`inspectItem`/`container`/`furnace` 的工具调用形成观察。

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

## 11. 常见陷阱

- **误以为 `Promise.all` 会并行动作**：实际按顺序串行执行；想让多个动作按特定顺序，直接依次 `await`。
- **只靠 try/catch 判断动作成功**：物理拒绝/失败常写在 resolve 的回执文字里；结合观测确认。
- **忘了 `interrupted` 只针对不可续做动作**：可续做动作自动恢复，不用重试；不可续做动作要自己处理或让脚本失败报告。
- **以为 `claim` 能关闭所有反射**：只关闭声明的那几种；`mlg` 永远不可覆盖，其他未声明反射仍会抢占。
- **超时时间给太小**：`timeoutSeconds` 计入 `sleep`、挂起和所有等待；长任务、可能被反射打断的任务给足时间。
- **打印太多内容**：输出不会截断，全部进入模型下一轮上下文；只打印需要看的部分。
- **在脚本里等模型/调用工具**：脚本不能调用 `RunScript`、`Finish`、`Stop`、`UpdateGoal`、`findBlock` 或建筑设计工具；需要模型决策就结束脚本、用返回值汇报。
- **依赖未提供的 JS 环境**：没有 `setTimeout`、`process`、`require`、`fetch`、`eval`；等待用 `sleep`，数据读写只能通过动作函数和只读接口。

## 12. 模型提示词与动作清单的生成关系

`src/prompts.ts` 中的 `RunScript` 文案是模型看到的静态参考；其中的 `{{SCRIPT_ACTIONS}}` 占位符由 `src/body/catalog.ts` 在构建工具目录时，根据动作声明和同名工具文案自动生成——新增动作或参数时，模型看到的动作函数参考会自动更新。`docs/RUNSCRIPT.md`（本文档）是面向人的完整教程与参考，新增/修改动作时需同步更新第 4 节。测试会检查每个占身体动作及其参数都出现在模型可见参考中。
