# RunScript 进程内完整 Mineflayer 暴露设计

- 日期：2026-12-31
- 状态：已批准（2026-12-31 用户确认采用方案 A；实施计划见 `docs/superpowers/plans/2026-12-31-runscript-inprocess-full-mineflayer.md`）
- 关联：用户 2026-12-31 确认方向：脚本自由度太低；最初不暴露完整 Mineflayer 有安全与可控性理由，但现在应尽量提高暴露面和自由度，并选定方案 A（进程内完整暴露，见第 4 节）。此前 2026-12-29 已完成的脚本反射覆盖扩展（`mlg` 等六种反射均可 `claim`）保持有效。

## 1. 现状与动机

### 1.1 当前实现

`RunScript` 是模型唯一的通用代码执行入口，也是占用身体的动作工具。它的执行链路是：

1. 模型调用 `RunScript({ code, timeoutSeconds, descriptions })`，Runner 把整段脚本登记为占身体的动作，拿到单写者身体锁。
2. 身体侧启动**独立子进程**（`fork`，带 Node 权限开关、空环境变量、只留 IPC），子进程在 `vm` 上下文里运行用户代码。
3. 脚本里只有一组受控接口：与动作工具同名的动作函数（`goTo`、`mineBlock` 等，`await 名字({...}) → Promise<string>`）、只读 `observe()` / `locateBlock()`、`print` / `console` / `sleep`、`reflexes.claim/release`。没有 Mineflayer `bot` 对象、事件订阅、Node 定时器、`require`/`import`、`process`、`fetch`、文件系统；`eval`/`Function`/`WebAssembly` 被禁用。
4. 动作函数调用通过 IPC 回到宿主进程，依次复用工具声明的参数校验与身体原语，队列串行；整段脚本只算一个身体动作，内部动作不逐条产生模型可见回执。
5. 反射抢占时脚本挂起（子进程保留），反射结束后继续；可续做动作按检查点恢复，其余调用收到 `interrupted`。`timeoutSeconds` 是墙钟超时，到点由宿主杀掉子进程；`Stop` 同样杀子进程并调用当前等待动作的清理钩子。

这一设计最初刻意“只暴露受控 API，不交出原始 Mineflayer 能力”（见 `fengchao/task-records/2026-12-21_001_身体侧脚本执行-runscript.md`），配合了单写者锁、观察守卫、挖前/液体守卫、可恢复的挂起与强制的子进程超时。代价是脚本能做的事被严格限制在既有动作工具内：不能同步查方块/实体、不能直接监听世界事件、不能用插件或协议客户端、不能使用未封装进工具的原生 Mineflayer 能力、不能构造 `Vec3`/寻路目标等生态对象。

### 1.2 为什么要改

用户认为现有自由度太低：模型写脚本时只能绕着一组高层动作函数打转，遇到工具没覆盖的需求就无法完成，或被迫多轮调用。希望把**游戏侧能力尽量完整地交给脚本**：脚本应能像普通 Mineflayer 程序一样做事，直接使用真实 `bot` 的全部方法、属性、事件、插件与协议客户端，同时保留既有动作函数与观测接口作为高层的受控便利层。

### 1.3 术语

- **宿主进程**：当前运行 Mineflayer 会话、身体原语、反射、Runner 的主 Node 进程。
- **脚本会话**：一次 `RunScript` 调用对应的执行实例，从开始执行到成功、失败、超时、被 `Stop` 或死亡/断线终止为止。
- **受控便利层**：`RunScript` 当前已有的受控接口集合——同名动作函数、`observe()`、`locateBlock()`、`reflexes.claim/release`、`print`/`console`/`sleep`。它们继续经过工具参数校验、身体原语、队列串行、检查点与清理钩子。
- **原始 bot 路径**：脚本直接持有并操作真实 Mineflayer `bot` 对象（含插件对象与 `bot._client`）的路径；不经过受控便利层的校验、队列与守卫。
- **单写者**：控制面同一时刻只允许一个执行者（模型动作或反射）持有身体锁。
- **挂起/恢复**：反射抢占脚本时，脚本会话不终止、反射结束后继续当前调用与后续执行的机制。

## 2. 目标 / 非目标 / 反目标

### 2.1 目标

- `RunScript` 在**宿主进程内**执行脚本（不再启动子进程），并在脚本的 vm 上下文中注入当前连接的真实 Mineflayer `bot`。脚本能直接使用完整 Mineflayer API：全部同步/异步方法、属性、EventEmitter 事件、已加载插件对象、`bot._client` 协议客户端，以及它们返回的真实对象（`Vec3`、`Block`、`Entity`、`Window`、`Item` 等，保留方法与事件）。
- 保留现有受控便利层及其行为（动作函数清单与参数、`observe`、`locateBlock`、`print/console`、`sleep`、`reflexes.claim/release`、串行队列、检查点、挂起/恢复、Stop 清理钩子）。
- 放开标准 JavaScript 能力与脚本常用运行支持：不再禁用 `eval`/`Function`/代码生成；脚本内可使用 `setTimeout`/`setInterval` 及清理函数、`queueMicrotask`、`Buffer`、`URL`、`TextEncoder`/`TextDecoder`、`AbortController`；提供 `importModule(specifier)` 加载已安装的包（如 `vec3`、`mineflayer-pathfinder`、prismarine 生态类）；提供 `signal` 让脚本感知会话结束以做收尾。
- 把超时、`Stop`、死亡/断线、反射抢占与挂起在进程内模型下的语义写清楚并保持可预测：受控便利层与脚本计时器可被取消；原始 bot 调用不再保证可暂停/可取消；同步阻塞代码无法被定时器打断。
- 同步更新模型提示词、人读文档、测试与设计契约；删除旧子进程实现，不留兼容路径。

### 2.2 非目标

- 不做安全沙箱：不再保证脚本不能接触宿主进程的文件、网络或环境变量。不主动注入 `process`、`require`、`import`、`fetch` 或 Node 内置模块，但明确承认 vm 不是安全边界，脚本须视为可信代码。
- 不保留子进程执行模式，不做双轨（受控沙箱 + raw 模式并存）。方案 C 已明确排除。
- 不改工具数量、工具名或 `RunScript` 参数（仍为 `code`、`timeoutSeconds`、`descriptions`）。
- 不为具体插件设计专属 API；插件通过原始 `bot` 对象与 `importModule` 通用访问。待审批的 baritone-mf 设计若替换 pathfinder/pvp/collectblock，不影响本设计（本设计不耦合这些插件）。
- 不改反射优先级、反射触发条件、事件等级与身体原语的行为。
- 不改受控便利层的队列串行、检查点续做或 `timeoutSeconds` 由模型指定、无调用次数/内存上限、不截断回执等既有契约。

### 2.3 反目标

- 不把同步 Mineflayer API 悄悄改成异步，或把真实对象转成 JSON 快照来伪装“完整暴露”。
- 不保留 `fork`/IPC/`script_child.ts` 死代码或可切换的旧模式。
- 不引入新的隐藏限额、截断或未经用户批准的固定超时。
- 不破坏受控便利层既有的守卫与续做行为（虽然原始 bot 路径绕过它们）。

## 3. 约束

- `RunScript` 仍是占用身体的动作工具，整段脚本只 claim 一次单写者锁；受控动作函数的调用仍复用 `catalog.ts` 的参数声明与 `checkArgs` 校验、`primitives` 的入口与 `ActionContext`（`origin: 'model'`）。
- 既有测试门禁继续生效：工具目录固定 30 项、`RunScript` 参数集合固定、模型提示词总字符数 ≤ 15000、`docs/RUNSCRIPT.md` 与模型提示词覆盖全部动作/参数/核心 token、文档字段同步门禁。提示词改写必须仍满足这些门禁；细节说明主要放人读文档。
- 分层约束不变：`src/core` 不 import 上层；脚本实现住在身体层（`src/body`）。
- 项目运行环境 Node ≥ 22.18，`vm.constants.DONT_CONTEXTIFY` 可用（当前实测 Node 26 默认允许 `eval`/`Function`、该上下文没有 `setTimeout` 等宿主全局）。
- 脚本代码来源为模型生成，按可信代码对待；游戏聊天仍按不可信输入处理，这一风险变化必须写入文档。

## 4. 方案对比与选择

### 方案 A：进程内完整暴露（已选中）

**做出来是什么**：删除子进程与 IPC，`RunScript` 直接在宿主进程内创建 vm 上下文执行脚本，向上下文注入真实 `bot` 对象与既有便利层。脚本的同步查询直接返回本地对象、事件监听直接挂在同一 EventEmitter 上、插件与协议客户端直接可用。脚本仍是一个占身体的动作；受控动作函数仍经队列与检查点。

**消费者体验**：模型写脚本与写一段普通 Mineflayer 脚本相同——`bot.blockAt(pos)`、`bot.entities`、`bot.on('chat', ...)`、`bot.inventory.slots`、`bot.pathfinder`、`bot._client`、`await bot.dig(block)` 等都能用；同时仍可 `await goTo(...)` 等高层动作、`observe()`、`reflexes.claim()`。

**代价**：

- 失去子进程隔离与强制终止：同步死循环或未捕获异常会阻塞/带崩整个机器人进程；`timeoutSeconds` 与 `Stop` 只能在一个个 await/计时器边界上结束脚本会话，无法打断同步 CPU 计算；脚本已发出的原始 bot 调用与后台监听不会被强制收回。
- 失去安全边界：vm 只隔离全局对象，不隔离宿主对象图；拿到活 `bot` 后脚本理论上可经原型链访问宿主进程环境（包括 `.env` 中的模型密钥）、文件与网络。必须把脚本当作可信代码并更新文档中的安全承诺。
- 原始 bot 操作绕过受控便利层的守卫与协调：观察守卫、挖前/液体守卫、单写者挂起语义、检查点续做、Stop 清理都不覆盖 raw 路径；反射抢占时 raw 操作不会暂停。

### 方案 B：保留子进程隔离，做尽量完整的 Mineflayer 代理面

**做出来是什么**：脚本仍跑在独立子进程，宿主维护一套 IPC 门面：方法调用转发到主进程、属性/状态通过同步快照或本地镜像读取、事件经订阅转发并转成可序列化载荷，`Vec3`/`Block`/`Entity`/`Window` 等在子进程侧重建成带方法的轻量对象，插件能力按需包装。

**消费者体验**：大多数异步 API 与事件可用，读写状态通常要多一次 await 或可能读到略旧的快照；对象身份、同步 API 与插件内部对象不能与真实 Mineflayer 完全一致。

**代价**：工程量大且没有终点——同步 API（`blockAt`、`entities`、`inventory`、`recipesFor` 等）必须改成异步或本地镜像，复杂对象与闭环引用需要 DTO/重建，动态事件名（`blockUpdate:(x,y,z)`、`chat:<name>`）、高频事件（`physicsTick`）与插件内部对象都要专门处理；长期维护一层永远追不上上游的兼容层，且不满足“完整 Mineflayer”的字面目标。保留隔离、超时强杀、不能触达宿主等好处。

### 方案 C：双轨（受控默认 + 显式 raw 模式）

**做出来是什么**：现有子进程受控入口保持不变；另加一个显式的 raw 模式（配置开关或单独的 raw 执行入口），在该模式下按方案 A 在同一进程把完整 bot 交给脚本。

**消费者体验**：默认脚本安全可控；需要完整能力时显式使用 raw 入口。模型与运维需要知道两套入口及何时用哪套。

**代价**：两套执行语义、测试、文档共存；与“同一类能力只走一个入口”的项目原则冲突；边界与切换成本长期存在。

### 选择结论

用户明确选择 **方案 A**：把自由度放在第一位，接受失去隔离/强制终止与守卫覆盖的代价，不要双轨复杂度。B 因仍不完整且工程量最大被排除，C 因两套语义被排除。

## 5. 详细设计

### 5.1 执行模型

- 每个脚本会话在宿主进程内创建一个独立 `vm` 上下文（`vm.createContext(vm.constants.DONT_CONTEXTIFY)`），不再 `fork` 子进程；删除 `src/body/script_child.ts` 与全部 IPC 代码。
- 用户代码仍包装成 `(async () => {\n${code}\n})()` 执行，支持顶层 `await` 与 `return`；语法错误与运行时错误按既有格式回报，错误定位行号/源码行保留（`script.js` 行号减 1 的换算规则不变）。
- 不再设置 `codeGeneration` 限制，标准 JavaScript 能力（含 `eval`/`Function`）可用。
- 脚本与宿主共享事件循环：脚本的异步等待期间物理 tick、网络、反射、模型循环照常运行；同步 CPU 计算会阻塞整个宿主进程。
- 每次连接/重连产生新的 `bot` 与新的身体实例；旧身体关闭时终止旧脚本会话，新脚本拿到当前连接的真实 `bot`。

### 5.2 脚本可见的 API

#### 5.2.1 原始 bot（新增，核心）

- 全局 `bot` 是当前连接的真实 Mineflayer `bot` 对象，不序列化、不代理。脚本可直接访问：
  - 同步查询与命令：`bot.blockAt`、`bot.findBlock`、`bot.findBlocks`、`bot.nearestEntity`、`bot.entities`、`bot.players`、`bot.inventory`、`bot.heldItem`、`bot.currentWindow`、`bot.game`、`bot.time`、`bot.registry`、`bot.entity`、`bot.world` 等属性与同步方法；
  - 异步动作与等待：`bot.dig`、`bot.placeBlock`、`bot.equip`、`bot.craft`、`bot.openContainer`、`bot.openFurnace`、`bot.clickWindow`、`bot.look`、`bot.lookAt`、`bot.waitForTicks`、`bot.sleep`、`bot.chat` 等全部 Mineflayer 方法；
  - 事件：`bot.on` / `bot.once` / `bot.off` / `bot.removeListener` 等 EventEmitter 接口，事件参数就是真实对象（`Entity`、`Block`、`Window`、`ChatMessage` 等）；
  - 插件与底层：已加载插件对象（当前为 `bot.pathfinder`、`bot.pvp`、`bot.collectBlock`、`bot.tool` 等，随身体装配变化）、`bot._client` 协议客户端及其事件/发包方法。
- `bot` 是活引用：脚本修改的状态、添加的监听、发出的操作直接作用于当前会话；重连后旧引用随会话结束失效。

#### 5.2.2 保留的受控便利层（行为不变）

- 与当前工具表一致的动作函数（当前 19 个，含配置建筑时的 `BuildAt`/`UndoBuild`）：`await 名字({...}) → Promise<string>`，参数校验、身体原语、观察/液体/挖掘守卫、检查点续做、串行队列、`origin: 'model'` 全部沿用；`descriptions` 缺省自动补。
- `observe()`：返回调用时刻的 `LiveState` 结构对象（与快照同源，不写观察记录）。
- `locateBlock(name, radius=64)`：返回最近方块或 `null`；参数约束不变。
- `print(...args)`、`console.log/info/warn/error`：输出收集进回执“输出”段。
- `sleep(ms)`：等待非负毫秒；等待期间会话照常。实现为受会话跟踪的定时器，会话结束时清理。
- `reflexes.claim(...names)` / `reflexes.release(...names)`：六个反射（`mlg`、`flee`、`combat`、`eat`、`hunt`、`pickup`）均可声明，语义与作用域自动释放不变。

#### 5.2.3 运行支持接口（新增）

- **脚本定时器**：`setTimeout`、`clearTimeout`、`setInterval`、`clearInterval`；由会话跟踪注册的计时器，在脚本会话结束时（正常结束、失败、超时、`Stop`、死亡/断线）统一清理，避免残留后台循环。`sleep` 使用同一清理机制。
- **`importModule(specifier) → Promise<module>`**：按 ESM 动态导入已安装的包，供脚本使用生态对象（如 `const { Vec3 } = await importModule('vec3')`、`const { goals } = await importModule('mineflayer-pathfinder')`）。返回**归一化模块对象**：ESM 命名导出与 `default` 保留，同时把 CommonJS `module.exports` 的自有可枚举属性提升到顶层，避免生态里大量 CJS 包只能经 `.default` 访问（实现决定：兼容 `vec3`、`mineflayer-pathfinder`、`prismarine-block` 等 ESM/CJS 两种形态）。只接受裸包名：相对路径、绝对路径、`node:`/`file:` 等内置或 URL 形式的说明符以 `kind='bad_argument'` 拒绝；导入失败以 `kind='failed'` 拒绝。不提供通用 `require`/`import` 语法或 Node 内置模块。
- **`signal`**：一个 `AbortSignal`，在脚本会话结束时 abort（含正常完成、报错、超时、`Stop`、死亡/断线），供脚本用 `addEventListener('abort', ...)` 清理自己挂在 `bot` 上的监听、外部定时器或后台循环；挂起/恢复不会 abort 它。
- **通用运行时对象**：`Buffer`、`URL`、`TextEncoder`、`TextDecoder`、`AbortController`、`queueMicrotask`。

#### 5.2.4 不主动注入的宿主能力

- 不在上下文中提供 `process`、`require`、`import`、`fetch`、Node 内置模块（`node:fs`、`node:net` 等）或环境变量。宿主只通过上述接口与本设计列出的对象进入脚本。
- 但这不再是安全保证：`bot` 与宿主对象真实存在于同一进程，脚本可沿对象原型/宿主函数访问宿主能力。文档与提示词必须如实说明“脚本按可信代码运行，不是安全沙箱”。

### 5.3 生命周期：挂起/恢复、超时、Stop、死亡与断线

- **挂起/恢复保持不变**：脚本作为可挂起动作接入控制面；反射抢占时 `suspend()` 终止当前在等的受控调用，反射结束后 `resume()`；可续做原语按检查点恢复，不可续做动作以 `kind='interrupted'` 失败，只读调用重做。挂起只暂停受控便利层的调用队列，不暂停脚本 JS 本身的计时与计算（与旧子进程行为一致）；原始 bot 调用不受挂起控制，脚本若需独占身体应使用 `reflexes.claim(...)`。
- **`timeoutSeconds`**：仍为墙钟超时，从执行开始计时、挂起期间也计时，无上限。到点时脚本会话以 `kind='timeout'` 失败收场；中止当前等待中的受控动作、清理脚本计时器、abort `signal`，后续受控调用/等待被拒绝。**限制**：它不能打断同步 CPU 循环（事件循环被占住时定时器无法到期），也不能撤销脚本已发出的原始 bot 操作；后台 JS 若捕获了取消错误仍可能继续运行，但结果已固定为超时，且 `signal` 已 abort。
- **`Stop`**：仍为有序停机。中止当前等待的受控动作并在锁仍在时执行该动作登记的清理钩子（与现状一致），终止脚本会话且不产生完成事件；清理脚本计时器、abort `signal`、拒绝后续受控调用。原始 bot 调用/监听不会被强制撤销（断线/死亡时由 Mineflayer 自身结束连接）。正在执行的同步脚本代码无法被中断，`Stop` 只能在它让出事件循环后生效。
- **死亡/断线**：沿用现有流程，终止脚本会话、abort `signal`、清理计时器；`wireBody.close()` 关闭旧会话；新连接不自动重跑旧脚本。
- **正常结束/失败**：返回格式、输出合并、错误行号与源码行、不截断规则不变；结束后清理脚本计时器、abort `signal`、丢弃脚本上下文；脚本对 `bot` 的监听、窗口、寻路、控制状态等原始副作用不会自动回滚，需脚本自行清理（可用 `try/finally` 与 `signal`）。

### 5.4 守卫与单写者语义边界

- **受控便利层**：行为与现在完全一致——动作函数仍经 `checkArgs`、原语入口、观察守卫、液体/挖掘守卫、检查点、串行队列；反射覆盖仍经控制面。
- **原始 bot 路径**：直接操作 `bot` 不经过上述校验、队列、守卫、控制面或检查点；它绕过观察守卫（槽位操作不要求先观察）、挖前守卫与回执校验；`observe()` 也不会写入观察记录。原始路径与受控动作函数可混用，脚本需自行保证它们不互相冲突。
- **控制面**：整段脚本仍占用身体锁，Runner 仍视其为一个动作；但身体锁只约束其他模型动作/反射的准入，不会阻止脚本内部的原始 bot 操作与反射并发。需要独占时显式 `reflexes.claim(...)`。

### 5.5 错误与回执

- 受控接口错误保持既有语义：`bad_argument`（参数/名字/说明符非法）、`interrupted`（不可续做动作被反射打断）、`failed`（底层失败/导入失败）；错误对象在脚本上下文中创建并带 `kind`。
- `sleep` 参数非法仍抛 `TypeError`；脚本会话结束时仍在等待的 `sleep`/定时器等待被拒绝（`kind='failed'`），不会悬挂。
- 脚本级失败：`syntax`（附第 N 行与源码行）、`runtime`（未捕获的普通 JS 异常，尽量附行号）、`timeout`；格式与“完整不截断”不变。
- 错误归属边界（实现决定）：
  - 脚本主 async 函数的同步/异步异常（含其中 await 的受控调用与 `importModule` 拒绝）归入该脚本的失败回执（`syntax`/`runtime`，保留行号与源码行）。
  - 通过注入的 `setTimeout`/`setInterval`/`sleep`/`queueMicrotask` 回调抛出的同步异常由运行时捕获并以 `runtime` 终止脚本会话，避免常见定时回调异常直接带崩宿主进程。
  - 直接挂在原始 `bot`/`bot._client` 上的监听器异常、以及未经注入接口包裹的浮动 Promise 拒绝（包括原始 bot 调用返回的 Promise）不归属脚本会话，按普通宿主未捕获异常/未处理拒绝传播；这是可信代码前提下的已知风险，脚本应在监听器内部自行 `try/catch`，并用 `signal` 做清理。

### 5.6 安全与信任模型

- 本次改动后 `RunScript` **不再是安全沙箱**：vm 只提供独立全局与内建对象，不隔离宿主对象图；脚本与机器人共享进程，可阻塞进程、抛出未处理异常或通过宿主对象触达宿主能力。
- 不主动注入宿主能力（见 5.2.4），但这是减少误用，不是安全保证。模型可能受游戏聊天等外部文本影响，上线前需知悉脚本可访问宿主进程的风险；文档与提示词必须删除“脚本不能接触 Mineflayer/文件/网络/环境变量”的旧承诺。

### 5.7 旧实现与旧契约的删除/改写

- 删除 `src/body/script_child.ts`、`fork`/IPC/permission/env 清空、子进程杀进程逻辑及相应导入。
- 删除/改写以下旧契约表述与对应测试：
  - “脚本不能接触 Mineflayer”；“无 `bot`、无事件订阅、无 Node 定时器、无 `require`/`process`/`fetch`、`eval`/`Function`/`WebAssembly` 禁用”；“独立子进程 + 空环境变量”。
  - “到点杀死死循环/杀子进程”“Stop 杀死脚本进程”——改为进程内会话终止语义与同步阻塞不可打断的限制说明。
  - “脚本只走受控能力面 / 脚本只能调用同名原语”的设计原则——改为“脚本在进程内直接持有完整 Mineflayer，另有受控便利层；不是安全边界”。
- `src/body/index.ts` 构造 `ScriptHost` 时传入当前 `bot` 引用；更新相关注释。
- 模型提示词 `src/prompts.ts` 的 `RunScript` 段改写为进程内完整 Mineflayer 说明（见第 6 节要求），并控制在总文案 15000 字符门禁内；详细参考与教程落 `docs/RUNSCRIPT.md`。
- 同步 `docs/RUNSCRIPT.md`、`docs/ARCHITECTURE.md`（原则/不变式 9、10 与 RunScript 段）、`README.md`、`CONTEXT.md`、`docs/TOOLS.md`、`docs/CONVENTIONS.md` 中相关表述及文件位置。

## 6. 实现范围与文件影响

### 6.1 代码

- `src/body/script.ts`：重写为进程内会话运行时——创建 vm 上下文、注入 `bot`/便利层/运行支持接口、执行与错误收集、受控调用队列、挂起/恢复、超时与终止、计时器清理、`signal`、`importModule`。`ScriptHost` 增加 `bot` 供注入（类型可为 `unknown`/只读引用）。
- `src/body/script_child.ts`：删除。
- `src/body/index.ts`：`scriptHost` 传入当前连接的 `bot`；相关注释同步；保持 `createScriptPrimitive` 接口与身体生命周期。
- `src/prompts.ts`：重写 `RunScript` 说明，保留 `{{SCRIPT_ACTIONS}}` 自动生成动作清单与必填 `descriptions` 语义；包含核心 token（`observe()`、`locateBlock(`、`print(`、`sleep(`、`reflexes.claim`、`reflexes.release`、`timeoutSeconds`、错误 kind）与新接口说明；总字符不超门禁。
- 不需要新增依赖；使用 Node 内置 `node:vm`。

### 6.2 模型提示词与人读文档

- 模型提示词必须告诉模型：脚本在机器人进程内运行、全局 `bot` 是真实 Mineflayer 对象（全部同步/异步方法、属性、事件、插件、`_client`）；受控动作函数/`observe`/`locateBlock`/`print`/`sleep`/`reflexes` 仍可用；标准 JS、定时器、`importModule`、`signal` 可用；不注入 `process`/`require`/`fetch` 但不是安全沙箱；`timeoutSeconds` 不能在同步循环中打断；受控动作仍可能被反射打断/挂起，原始 bot 调用不受挂起/守卫控制，需独占时 `reflexes.claim`；回执/错误/不截断语义不变。示例补充直接操作 `bot` 的用法。
- `docs/RUNSCRIPT.md` 重写执行模型、API 参考（新增原始 bot、定时器、`importModule`、`signal`；删除“没有 bot/定时器/事件”的旧列表）、生命周期、安全说明、教程与陷阱；保留文档门禁要求的章节/字段/token。
- `docs/ARCHITECTURE.md`、`README.md`、`CONTEXT.md`、`docs/TOOLS.md`、`docs/CONVENTIONS.md` 同步改写“受控能力面/不交出原始 Mineflayer/沙箱子进程/超时杀子进程”等表述，明确新的信任模型与限制。

### 6.3 测试

- 删除针对独立子进程/隔离的测试（`process/require/fetch` 不可见、字符串代码生成逃逸失败、杀子进程超时、子进程权限等）并改写为进程内语义测试。
- 新增/改造覆盖：
  - `bot` 对象暴露：属性读取、同步方法立即返回、异步方法 Promise、事件监听收到参数、嵌套插件/`_client` 可访问、对象状态修改直接可见。
  - 标准 JS/`eval` 可用；定时器（`setTimeout`/`setInterval`）工作且会话结束时被清理；`sleep` 与会话终止/超时的交互。
  - `importModule` 成功导入（如 `vec3` 与 CJS 包顶层解构）、拒绝 `node:`/相对/绝对说明符、导入失败错误 kind。
  - 注入定时器/`queueMicrotask` 回调抛错时脚本以 `runtime` 失败且计时器被清理；原始 bot 监听器抛错不归属会话（不在自动化测试中故意触发未捕获异常）。
  - `signal` 在正常结束、报错、超时、`Stop` 时 abort；挂起不 abort。
  - 受控便利层回归：参数校验、串行队列、检查点续做、`interrupted`、`reflexes.claim/release`、`observe`/`locateBlock`、输出/返回值/错误格式、大输出不截断、无调用次数上限、大超时不溢出。
  - 超时：等待型脚本到点返回 timeout 失败；不再断言“杀死死循环且宿主事件循环不被阻塞”。
  - `Stop`：终止会话、不产生完成事件、清理当前受控动作钩子、后续受控调用被拒。
  - 身体集成：`wireBody` 装配后脚本可访问真实注入的 bot 对象；Runner 全链路挂起/恢复/反射覆盖/事件不逐条产生保持。
  - 文档/提示词门禁：`tests/script_docs.test.ts`、`tests/docs.test.ts`、`tests/catalog.test.ts` 同步新契约与 token；提示词总量 ≤ 15000 字符。
- 测试不得使用会真正阻塞事件循环的同步死循环（会挂住测试进程）；同步阻塞限制由文档说明而非自动化测试验证。

## 7. 验证方式

- `npm run check`（`tsc --noEmit` + 全量 `node --test`）全绿；改动的文档/代码通过 prettier。
- 单元与集成测试覆盖 6.3 列出的全部语义。
- 未验证项：未在真实 Minecraft 服务器上跑脚本直接操作 `bot`（真实网络/物理/插件环境），需后续真机冒烟或人工验证；本设计不引入新的客户端协议层，风险主要在生命周期与原始副作用。

## 8. 风险与已知取舍

- **同步阻塞不可中断**：脚本写同步死循环会卡死整个机器人进程，定时器/`Stop`/外部监控都无法恢复；属于选 A 的已接受代价，提示词与文档需明确提醒避免同步阻塞。
- **进程崩溃风险**：未捕获异常、未处理 Promise 拒绝、破坏 `bot` 内部状态可能带崩进程；无隔离兜底。
- **安全边界消失**：可被提示注入诱导访问宿主环境；不主动注入宿主接口，但不设防。
- **原始操作与反射/受控动作并发**：脚本直接操作 `bot` 时若未 `reflexes.claim`，反射可能同时控制身体；原始调用也不受挂起/超时/Stop 撤销。文档需把这条作为首要使用约束。
- **监听/副作用泄漏**：脚本挂在 `bot` 上的监听、打开的窗口、寻路/控制状态不会自动恢复；提供 `signal` 与会话结束 abort 作为清理钩子，由脚本负责 `try/finally` 清理。
- **提示词预算**：模型可见总量受 15000 字符门禁约束，新增说明需精简，细节放 `docs/RUNSCRIPT.md`。
- **插件变动**：`bot.pathfinder`/`bot.pvp`/`bot.collectBlock` 的暴露不构成对外契约；若 baritone-mf 设计落地，插件对象随之变化，脚本改用当前实际对象或 `importModule` 加载新库。
