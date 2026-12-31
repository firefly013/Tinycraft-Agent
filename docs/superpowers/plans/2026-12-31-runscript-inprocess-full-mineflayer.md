# RunScript 进程内完整 Mineflayer 暴露 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 `RunScript` 从独立子进程受控沙箱改成宿主进程内 vm 上下文，向脚本暴露真实 Mineflayer `bot`（全部方法/属性/事件/插件/`_client`）并保留既有受控便利层，让脚本获得完整游戏侧自由度。

**Architecture:** 新建 `src/body/script_vm.ts` 承载 vm 上下文、全局注入、定时器/`importModule`/`signal`/错误格式化；`src/body/script.ts` 重写为进程内 `ScriptSession`（复用现有队列、挂起/恢复、超时、Stop 清理语义），删除 `script_child.ts`；`src/body/index.ts` 向脚本宿主传入当前 `bot`；同步重写模型提示词与文档、更新测试门禁。

**Tech Stack:** Node ≥22.18（`node:vm`、`DONT_CONTEXTIFY`、ESM 动态导入、AbortSignal、EventEmitter）、TypeScript、`node --test`。

**Spec:** `docs/superpowers/specs/2026-12-31-runscript-inprocess-full-mineflayer-design.md`

## Global Constraints

- 工具目录仍为 30 项；`RunScript` 参数仍恰为 `code`、`timeoutSeconds`、`descriptions`；不新增工具。
- 模型可见工具文案总字符数 ≤ 15000（`tests/catalog.test.ts:18`，当前余量仅 23 字符，提示词必须精简重写）。
- `RunScript` 仍是占身体动作；受控便利层（同名动作函数、`observe()`、`locateBlock()`、`print`/`console`、`sleep`、`reflexes.claim/release`）的参数校验、串行队列、检查点、挂起/恢复、`interrupted`、Stop 清理行为保持。
- 不引入隐藏限额、截断、额外硬超时；`timeoutSeconds` 仍由模型指定、墙钟、挂起期间计入。
- 脚本在宿主进程内运行：不再有子进程隔离与安全边界；不主动注入 `process`/`require`/`import`/`fetch`/Node 内置模块；文档与提示词必须如实说明“可信代码、不是安全沙箱”。
- 标准 JavaScript 不再禁用 `eval`/`Function`；新增全局接口精确命名：`bot`、`setTimeout`/`clearTimeout`/`setInterval`/`clearInterval`、`queueMicrotask`、`Buffer`、`URL`、`TextEncoder`、`TextDecoder`、`AbortController`、`importModule(specifier)`、`signal`。
- 错误 `kind` 契约：`bad_argument`、`interrupted`、`failed`、`syntax`、`runtime`、`timeout`；回执/输出/返回值格式不变且不截断。
- `core/` 只 import core 或 `node:`；脚本实现留在 `src/body/`。
- 子代理按仓库 AGENTS：只用 Sonnet 模型；并行任务严格只改自己 Files 列出的文件；实现代理不执行 `git commit`，由主代理统一按任务提交。

## Review Focus

以下五类是设计暗示但常规测试容易漏掉的风险，已各自钉到所属任务的测试或文档约束里：

1. **同步死循环阻塞整个宿主进程**：`timeoutSeconds`/Stop 无法打断同步 CPU 计算；不能写自动化死循环测试（会挂住测试进程），由 `src/prompts.ts` 与 `docs/RUNSCRIPT.md` 明确写出限制，并由 Task 7 用异步等待型超时测试覆盖可打断路径。
2. **原始 bot 调用绕过挂起/守卫与反射并发**：脚本未 `reflexes.claim` 时反射仍可抢身体，原始 bot 操作不会在挂起时暂停；由提示词/文档明确要求独占时 `claim`，Task 7 保留所有 `claim` 与挂起恢复测试。
3. **原始 `bot.on` 监听器/浮动 Promise 异常不归属脚本会话**：按可信代码风险由宿主未捕获异常传播；不能写会崩测试进程的测试，由文档/提示词写明“监听器内部自行 try/catch 或用 signal 清理”，Task 1 只测注入定时器/微任务回调错误的归属。
4. **CJS/ESM 模块归一化**：`importModule` 必须让 `vec3`（CJS）与 `mineflayer-pathfinder` 的 `goals`（CJS 属性）都能顶层解构，而非只经 `.default`；Task 1 同时用 `vec3` 与 `mineflayer-pathfinder` 验证。
5. **定时器/监听/副作用清理边界**：注入定时器与会话 `signal` 在正常结束、失败、超时、Stop 时都要清理/abort，但原始 `bot.on` 监听不会自动移除；Task 1 覆盖定时器清理、signal abort、sleep 取消，Task 7 覆盖正式 Stop/超时链路，文档写明脚本需 `try/finally` 自清监听。

---

## Parallel Execution Waves & File Ownership

严格按文件所有权避免并发写冲突；每个实现任务只改自己 `Files` 列出的文件，不提交 git。

| 波次   | 并行任务                                                                                                                                                                                                | 依赖                                                                   |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Wave 1 | Task 1 (`script_vm.ts` + 测试)、Task 2 (`src/prompts.ts`)、Task 3 (`docs/RUNSCRIPT.md`)、Task 4 (`docs/ARCHITECTURE.md` + `docs/CONVENTIONS.md`)、Task 5 (`README.md` + `CONTEXT.md` + `docs/TOOLS.md`) | 无彼此依赖；可同时启动                                                 |
| Wave 2 | Task 7 (`src/body/script.ts` + `src/body/index.ts` + 删 `script_child.ts` + `tests/script.test.ts`)、Task 6 (`tests/script_docs.test.ts`)、以及 Wave 1 五个任务的并行审核子代理                         | Task 7 依赖 Task 1 已落盘；Task 6 依赖 Task 2/3 已落盘；审核与实现并行 |
| Wave 3 | Task 8 (`tests/script_integration.test.ts`)、Task 9 (`tests/body.test.ts`)、Task 7/6 的并行审核子代理与修复                                                                                             | 依赖 Task 7                                                            |
| Wave 4 | 全量验证（Task 10）、三个并行终审子代理（正确性/测试覆盖、文档与提示词契约、安全与生命周期边界）、问题修复、FengChao 记忆维护                                                                           | 全部任务完成                                                           |

**Review protocol（每个实现任务完成后立即并行发审核子代理）：** 审核只读、不改文件；对照 Spec 与本 Plan 审查该任务改动（正确性、契约/命名、测试是否真覆盖、是否有旧实现残余）；报告仅列问题与证据，按严重度排序。主代理汇总后决定直接修复或派修复子代理；终审三个子代理在 Wave 4 并行。

---

### Task 1: 进程内 vm 运行时模块（`script_vm.ts`）

**Files:**

- Create: `src/body/script_vm.ts`
- Test: `tests/script_vm.test.ts`

**Interfaces:**

- Produces（Task 7 依赖，签名必须逐字一致）：
  ```ts
  export interface ScriptErrorInfo {
    kind: string;
    message: string;
    line?: number;
    column?: number;
    source?: string;
  }
  export class ScriptApiError extends Error {
    readonly kind: string;
    constructor(kind: string, message: string);
  }
  export interface ScriptVmCallbacks {
    bot: unknown;
    actions: readonly string[];
    action(name: string, args: unknown): Promise<string>;
    observe(): Promise<unknown>;
    locateBlock(name: unknown, radius: unknown): Promise<unknown>;
    setOverrides(names: unknown): Promise<null>;
    print(text: string): void;
    onCallbackError(info: ScriptErrorInfo): void;
  }
  export type ScriptVmOutcome = { ok: true; returned: string | null } | { ok: false; error: ScriptErrorInfo };
  export interface ScriptVm {
    run(code: string): Promise<ScriptVmOutcome>;
    terminate(): void;
  }
  export function createScriptVm(callbacks: ScriptVmCallbacks): ScriptVm;
  ```

**行为契约（详见 Spec 5.1/5.2/5.5）：**

- 每个 `createScriptVm` 建独立 `vm.createContext(vm.constants.DONT_CONTEXTIFY)`（不设 `codeGeneration` 限制）；`run(code)` 把代码包成 `(async () => {\n${code}\n})()`，以 `script.js` 为 filename 运行，支持顶层 `await`/`return`。
- 上下文全局：`bot` = callbacks.bot 原对象；`actions` 每个名字一个 `(args={}) => Promise<string>` 函数；`observe()`、`locateBlock(name, radius=64)`、`reflexes.claim/release(...names)`（claim 维护本地集合，把全量集合传给 `callbacks.setOverrides`）；`print(...args)` 与 `console.log/info/warn/error` 调 `callbacks.print`（字符串原样，其他尽量 JSON/字符串）；`sleep(ms)`；`setTimeout`/`clearTimeout`/`setInterval`/`clearInterval`/`queueMicrotask`；`Buffer`、`URL`、`TextEncoder`、`TextDecoder`、`AbortController`；`importModule(specifier)`；`signal`。
- 所有 host 回调返回的 Promise rejection 在上下文内转成 context 域 `Error` 并带上字符串 `kind`（缺失按 `'failed'`）；`importModule` 非法说明符/导入失败同样以带 `kind` 的 Error reject。
- `importModule(specifier)`：只接受裸包名（拒绝以 `.`、`/` 开头及 `node:`/`file:` 等形式的说明符，`kind='bad_argument'`）；动态 `import()` 已安装包，返回**归一化对象**：保留命名导出与 `default`，并把 CJS `default`（对象）的自有可枚举属性提升到顶层；非字符串/相对/绝对/`node:` 说明符 `bad_argument`，导入失败 `failed`。
- 注入定时器回调与 `queueMicrotask` 回调的同步异常由包装捕获，调用 `callbacks.onCallbackError(info)`（`kind` 默认 `'runtime'`，能定位时带 line/column/source），不再向宿主抛出；`setTimeout`/`setInterval` 句柄被会话跟踪。
- `sleep(ms)`：非有限或负数 reject `TypeError('sleep 需要非负毫秒数')`；等待用被跟踪定时器；`terminate()` 时清除所有跟踪定时器并让未决 `sleep` 以 `kind='failed'` 的 Error reject。
- `signal` 是 host `AbortSignal`：`run` 结束（无论成功/失败）与 `terminate()` 时都会 abort（幂等）；`terminate()` 幂等、清理计时器、不抛出。
- 返回值格式沿用旧实现：`undefined → null`；`string` 原样；其他 `JSON.stringify(value, null, 2)`，失败退回 `String(value)`，再失败 `'[不可序列化的返回值]'`。
- 错误定位沿用旧实现：从 stack 匹配 `script.js:(\d+)(?::(\d+))?`，行号减 1，附对应源码行；编译期语法错误 `kind='syntax'`，运行期 `SyntaxError` 保持 `'runtime'`；被抛出的 error 自带字符串 `kind` 时沿用（如 API 错误的 `bad_argument`/`interrupted`/`failed`）。

- [ ] **Step 1: Write failing tests in `tests/script_vm.test.ts`**
      Write tests (names and key assertions):
  - `vm 暴露真实 bot 对象与标准 JS`：用 `EventEmitter` 构造 host bot（属性、同步方法、异步方法、嵌套对象、`_client`），脚本内读属性、调同步/异步方法、`bot.on` 收事件参数、访问嵌套与 `_client`、用 `eval`/`Function` 返回结果，并断言 `typeof process`/`require`/`fetch` 为 `undefined` 而 `eval`/`Function` 可用；断言 outcome `ok:true`、返回值包含预期字段、host bot 状态被改动。
  - `vm 定时器可用且 terminate/结束时清理`：脚本用 `setInterval`/`setTimeout` 改 host 计数、`await sleep(20)` 返回；`run` 结束后等待 50ms 断言计数不再增长（或 `onCallbackError` 未触发）。
  - `vm 定时器回调异常归入 onCallbackError`：脚本 `setTimeout(() => { missingFn(); }, 0)` 并 `await sleep(20)`；断言 `onCallbackError` 收到 `{kind:'runtime'}` 且 line/source 指向脚本行；脚本主函数不被该异常打断还是结束按实现定义（不 requeue）。
  - `vm importModule 归一化 CJS/ESM 并拒绝非法说明符`：`const { Vec3 } = await importModule('vec3')` 和 `const { goals } = await importModule('mineflayer-pathfinder')` 可用（返回 `new Vec3(1,2,3)` 坐标和 `typeof goals.GoalBlock === 'function'`）；`await importModule('node:fs')` 与 `await importModule('./x')` reject 且 `e.kind === 'bad_argument'`；不存在包 reject `kind='failed'`。
  - `vm 错误定位、分类与返回值格式`：语法错误附第 1 行源码；`missingFn()` 运行错误附第 2 行源码；抛出的带 `kind` 错误保留 kind；`return undefined` 得到 `returned:null`、字符串原样、对象 JSON（两空格缩进）。
  - `vm signal 与会话终止`：脚本注册 `signal.addEventListener('abort', ...)` 改 host 标记；测试 1: 正常 `run` 返回后 `signal.aborted === true`；测试 2: `const p = run("await sleep(10000); return 'x';")`，等待 tick 后 `terminate()`；断言 host 标记被置位、脚本捕获到 `e.kind === 'failed'` 或会话结束、重复 `terminate()` 不抛。
  - `vm sleep 参数校验`：`await sleep(-1)` catch 到 `TypeError`。

- [ ] **Step 2: Run red**
      Run: `node --test tests/script_vm.test.ts`
      Expected: FAIL —— 找不到 `src/body/script_vm.ts`（或导出缺失）。

- [ ] **Step 3: Implement `src/body/script_vm.ts`**
      按 Interfaces 与行为契约实现；用引导脚本在上下文内定义全局包装并用闭包隐藏宿主 bridge；定时器/微任务包装、`importModule` 归一化、错误格式化、`terminate` 清理按上述要求。不要触碰 `src/body/script.ts` 或其他文件。

- [ ] **Step 4: Run green**
      Run: `node --test tests/script_vm.test.ts`
      Expected: PASS（全部用例通过）。

- [ ] **Step 5: Commit（主代理统一执行；子代理不提交）**
      `git add src/body/script_vm.ts tests/script_vm.test.ts && git commit -m "feat(script): 新增进程内 vm 脚本运行时"`

---

### Task 2: 重写 RunScript 模型可见提示词

**Files:**

- Modify: `src/prompts.ts`（只改 `RunScript` 条目，其他工具文案与参数描述不动）

**Interfaces:**

- Consumes: 无代码依赖；契约来自 Spec 5.2/5.3/5.5/5.6/6.2 与 Task 1 接口名称。
- Produces: `TOOL_TEXT.RunScript.description` 必须继续含 `{{SCRIPT_ACTIONS}}` 占位符、现有 8 个章节标题，以及 `tests/script_docs.test.ts` 现有核心 token（含每个动作 `await 名称` 与参数名由 catalog 生成，无需手写动作清单）。新增 token：`importModule(`、`setTimeout`、`signal`（Task 6 会检查）。

**内容要求：**

- 开头说明脚本在机器人进程内运行，`bot` 是真实 Mineflayer 对象（全部同步/异步方法、属性、事件、插件、`_client`）；保留现有 `## 执行模型与语言`、`## 动作函数`、`## 只读接口`、`## 输出与返回值`、`## 反射、挂起与覆盖`、`## 错误与回执`、`## 超时、停止与事件`、`## 示例` 8 个标题顺序可保持不变。
- 删除旧禁止承诺（无 bot、无定时器/事件、`eval/Function/WebAssembly` 被禁、不能接触 Mineflayer、结束杀子进程）；改为：不主动注入 `process`/`require`/`import`/`fetch`/Node 内置模块，但脚本按可信代码运行、不是安全沙箱；标准 JS 全可用。
- 写明新增运行支持：`setTimeout`/`clearTimeout`/`setInterval`/`clearInterval`/`queueMicrotask`/`Buffer`/`URL`/`TextEncoder`/`TextDecoder`/`AbortController`、`importModule(specifier)`（裸包名、返回归一化模块对象、`bad_argument`/`failed`）、`signal`（会话结束 abort）。
- 写明保留的受控便利层（动作函数、`observe`、`locateBlock`、`print`/`sleep`、`reflexes.claim/release`）与原始 `bot` 路径的边界：受控层仍有校验/串行/守卫/挂起续做/Stop 清理；原始 `bot` 调用不经过这些，不被挂起暂停，需独占身体时用 `reflexes.claim`。
- 写明超时/Stop 在进程内的语义：`timeoutSeconds` 墙钟照常、挂起计入，到点结束会话；不能打断同步阻塞代码/已有原始 bot 操作；`Stop` 不产生完成事件，清理当前等待动作钩子。
- 必须保留 `tests/docs.test.ts` 中针对 `TOOL_TEXT.RunScript` 的正则要求（观察对象/威胁未知/完整攻击档案/狩猎缓存与预判/采样未知/`entitiesPower` 等），可精简措辞但不要删掉这些事实。
- 示例补充一个直接操作 `bot` 的短示例；所有内容必须使 `tests/catalog.test.ts:18` 总文案 ≤15000（当前仅剩 23 字符余量，需压缩旧冗余文案）。

- [ ] **Step 1: Rewrite `RunScript` entry** in `src/prompts.ts` following constraints.
- [ ] **Step 2: Verify prompt gates**
      Run: `node --test tests/catalog.test.ts` — Expected: PASS（尤其总字符 ≤15000）。
      Run: `node -e` / `rg` 核对新增 token 与旧禁止短语不存在（例如 `rg "沙箱没有 Mineflayer|eval/Function/WebAssembly" src/prompts.ts` 无输出；`rg "importModule\\(|setTimeout|signal" src/prompts.ts` 命中）。
- [ ] **Step 3: Commit（主代理）**
      `git add src/prompts.ts && git commit -m "docs(script): 重写 RunScript 模型可见说明为进程内完整 Mineflayer"`

---

### Task 3: 重写 `docs/RUNSCRIPT.md`

**Files:**

- Modify: `docs/RUNSCRIPT.md`（只改此文件）

**Interfaces:**

- 保留 `tests/script_docs.test.ts` 要求的章节标题（`## 2. 一次脚本的完整生命周期`、`## 4. 动作函数参考`、`## 5. 只读接口`、`## 7. 反射、挂起与覆盖`、`## 8. 错误与回执`、`## 10. 教程：从零写脚本`、`## 11. 常见陷阱`）与全部动作名/参数/核心 token；新增 token：`importModule(`、`setTimeout`、`signal`。
- 保留 `tests/docs.test.ts` 对 `docs/RUNSCRIPT.md` 的全部正则需要（观察字段 `entitiesPower/selfPower/threat/mainHandDurabilityMaxInvalid/colouredFraction/unavailableReason`、全已加载区块液体与缓存失效口径、完整攻击档案/保护附魔、狩猎缓存/作废/空路径近身/16 格、寻路不可用分类、组件耐久、`samplingKnown`、拾取途中威胁等——实现前先读 `tests/docs.test.ts` 对应断言）。
- 删除旧子进程/沙箱否认清单表述：`独立子进程`、`--permission`、`不能接触 Mineflayer`、`没有 Mineflayer 的 bot 对象`、`eval/Function/WebAssembly 被禁用`、`没有 setTimeout`、`到点强制杀死子进程`、`Stop 立即终止脚本进程`、`脚本进程保留` 等；改为进程内完整暴露与已知限制（同步阻塞不可打断、raw 路径绕过守卫/挂起、可信代码非安全沙箱）。
- 按 Spec 6.2 写全新执行模型、API 参考（原始 bot、便利层、定时器、`importModule`、`signal`、运行时对象）、生命周期（挂起/超时/Stop/死亡断线）、守卫边界、错误归属、安全信任模型、教程与常见陷阱（包含直接 `bot` 示例、`reflexes.claim` 独占提示、监听器清理 `try/finally`/`signal`）。

- [ ] **Step 1: Rewrite relevant sections of `docs/RUNSCRIPT.md`**.
- [ ] **Step 2: Verify static contract**
      Run: `rg -n "importModule\\(|setTimeout|signal" docs/RUNSCRIPT.md`（命中）；`rg -n "独立子进程|--permission|不能接触 Mineflayer|WebAssembly 被禁用|杀死子进程|终止脚本进程" docs/RUNSCRIPT.md`（无命中）。
      Note: full `tests/script_docs.test.ts`/`tests/docs.test.ts` 依赖 Task 2 与 Task 6，将在 Wave 2/4 由主代理跑全量门禁。
- [ ] **Step 3: Commit（主代理）**
      `git add docs/RUNSCRIPT.md && git commit -m "docs(script): 重写 RunScript 参考为进程内完整 Mineflayer"`

---

### Task 4: 更新 `docs/ARCHITECTURE.md` 与 `docs/CONVENTIONS.md`

**Files:**

- Modify: `docs/ARCHITECTURE.md`
- Modify: `docs/CONVENTIONS.md`

**Interfaces:**

- 只改 RunScript/脚本执行相关段落与文件定位表；**不要改**反射表（`docs.test.ts` 会逐行比对优先级）、威胁/攻击档案/狩猎/拾取/寻路等既有正则需要保持原样。
- 具体位置（读文件后按上下文改）：`docs/ARCHITECTURE.md` 顶部“自由度收在工具面里”段、`RunScript` 段（约 141 行“不能接触 Mineflayer…”整段）、不变式 9/10（约 173-174 行）、挂起段（约 76 行若需补 raw 不暂停说明）；`docs/CONVENTIONS.md` 对照表“通用脚本执行 / 沙箱子进程”行改为 `src/body/script.ts` / `script_vm.ts` 并说明进程内 vm，检查是否有其他沙箱/子进程措辞。
- 新事实：脚本进程内运行、vm 上下文、真实 `bot`（同步/异步方法、属性、事件、插件、`_client`）与保留受控便利层；原始路径绕过守卫/队列/挂起；不是安全沙箱；超时/Stop 在进程内只结束会话、不能打断同步阻塞；不提 `script_child.ts`。

- [ ] **Step 1: Update `docs/ARCHITECTURE.md` and `docs/CONVENTIONS.md`** per above and Spec 5.7/6.2.
- [ ] **Step 2: Verify**
      Run: `rg -n "script_child|受控能力面|不能接触 Mineflayer|独立子进程" docs/ARCHITECTURE.md docs/CONVENTIONS.md`（应无相关旧表述；`docs/ARCHITECTURE.md` 反射表与既有威胁段落未被破坏，可 `node --test tests/docs.test.ts` 在其余文档/提示词完成后由主代理统一跑）。
- [ ] **Step 3: Commit（主代理）**
      `git add docs/ARCHITECTURE.md docs/CONVENTIONS.md && git commit -m "docs(architecture): 同步 RunScript 进程内完整暴露契约"`

---

### Task 5: 更新 `README.md`、`CONTEXT.md` 与 `docs/TOOLS.md`

**Files:**

- Modify: `README.md`
- Modify: `CONTEXT.md`
- Modify: `docs/TOOLS.md`

**Interfaces:**

- 只改 RunScript/脚本相关描述与文件列表；保留 README 反射表（`docs.test.ts` 逐行比对）与所有既有正则需要（伤害来源/保护附魔、可见度、共享扫描、未知不判安全、饱食未知、部分拾取、`ensureMovements`、实际放置格、Power/Quick Charge、受击反伤、史莱姆体型、寻路/等待途中威胁、unknown 撤退等，改前先读 `tests/docs.test.ts`）。
- 具体位置：`README.md` 50（脚本执行 bullet）、138（工具表 RunScript 行）、308（文件列表 `script.ts / script_child.ts` → `script.ts / script_vm.ts` 且描述改进程内）、334（测试说明“脚本沙箱”）、可选顶部 21/47 产品定位句；`CONTEXT.md` 17-19“脚本动作”定义；`docs/TOOLS.md` 62（挂起说明“脚本进程保留”→“脚本会话保留/原地挂起”）、149/223（RunScript 说明补充完整 `bot` 能力并链到 RUNSCRIPT.md）。
- 新事实同 Task 4/5：进程内 vm、真实 `bot` 完整能力、保留受控便利层、不是安全沙箱、同步阻塞限制。

- [ ] **Step 1: Update the three files** per above.
- [ ] **Step 2: Verify**
      Run: `rg -n "script_child|受控沙箱|隔离沙箱|脚本进程保留|杀死.*脚本" README.md CONTEXT.md docs/TOOLS.md`（无旧表述；文档门禁由主代理在 Wave 2/4 跑）。
- [ ] **Step 3: Commit（主代理）**
      `git add README.md CONTEXT.md docs/TOOLS.md && git commit -m "docs: 同步 README/TOOLS/CONTEXT 的 RunScript 进程内能力说明"`

---

### Task 6: 更新文档质量门禁测试

**Files:**

- Modify: `tests/script_docs.test.ts`（必要时 `tests/docs.test.ts`，但仅当旧断言与新契约冲突）

**Interfaces:**

- Consumes: Task 2/3 的提示词与 `docs/RUNSCRIPT.md` 文本；Task 4/5 的文档。
- Produces: `assertCoreTokens` 新增 `'importModule('`、`'setTimeout'`、`'signal'`；保留原有全部 token、动作/参数覆盖与章节标题检查；新增负向断言：模型说明不得包含 `'沙箱没有 Mineflayer'`，`docs/RUNSCRIPT.md` 不得包含 `'不能接触 Mineflayer'` 或 `'独立子进程'`（按最终文案核对，若旧表述变体不存在可精确匹配）。
- 若 `tests/docs.test.ts` 存在与新契约直接冲突的断言才修改；对既有字段/威胁/狩猎等正向断言保持不动。

- [ ] **Step 1: Edit `tests/script_docs.test.ts`** with the new tokens and negative assertions.
- [ ] **Step 2: Run docs tests**
      Run: `node --test tests/script_docs.test.ts tests/docs.test.ts`
      Expected: PASS（依赖 Task 2/3/4/5 已落盘）；失败则只修自己测试或报告对应文档缺陷，不越权改他人文件。
- [ ] **Step 3: Commit（主代理）**
      `git add tests/script_docs.test.ts && git commit -m "test(script): 更新 RunScript 文档门禁为新进程内契约"`

---

### Task 7: 重写 `script.ts` 会话运行时并接线 `index.ts`

**Files:**

- Modify: `src/body/script.ts`（重写为进程内 `ScriptSession`）
- Modify: `src/body/index.ts`（`scriptHost` 传入 `bot`，更新相关注释）
- Delete: `src/body/script_child.ts`
- Test: `tests/script.test.ts`

**Interfaces:**

- Consumes Task 1：`createScriptVm`、`ScriptApiError`、`ScriptErrorInfo` 及 `ScriptVmCallbacks`；签名见 Task 1。
- Produces：
  - `ScriptHost` 增加必填字段 `bot: unknown;`（其余成员保持完全一致）。
  - 导出仍为 `createScriptPrimitive(host: ScriptHost): { primitive: ScriptPrimitive; shutdown: () => void }`、`ScriptHost`、`ScriptPrimitive`。
  - `src/body/index.ts` 的 `scriptHost` 对象加入 `bot,`（wireBody 闭包内的真实 mineflayer bot）。

**行为契约（详见 Spec 5.1/5.3/5.4/5.5）：**

- 删除 `child_process`/`fork`/IPC/子进程权限与 `script_child.ts`；`ScriptSession` 在首次 `attempt` 时创建 `createScriptVm` 并启动 `run(code)`；之后 `suspend`/`resume` 按既有 attempt 占位与队列恢复语义保留（挂起时 resolve `''`、标记中断；恢复时 `resumeInterruptedRpc` 对可续做调 `host.resume`、不可续做以 `interrupted` 拒绝、只读重做）。
- 保留现有队列/校验/错误文案/回执格式：
  - 动作白名单 `host.actions`；`validateAction` 复用宿主；`descriptions` 缺省补 `脚本内调用 ${name}`；非法名 `bad_argument` `没有可用的动作：${name}`；参数非对象 `bad_argument` `动作参数必须是对象`。
  - `locateBlock` 校验名字非空（`locateBlock 需要方块 id`）、radius 整数 8–128（`locateBlock 的 radius 要是 8–128 的整数`）；宿主抛错映射 `failed`。
  - `setOverrides` 校验名字存在/可覆盖，保存 `desiredOverrides`，在脚本未挂起且 attempt 活跃时调用 `context.overrides`，返回 `null`。
  - 受控 `action`/`observe`/`locateBlock` 全部经单一串行队列，`Promise.all` 不并行；`ActionContext.origin='model'`；检查点与 `host.stop` 清理钩子沿用；脚本内部受控动作不产生逐条事件。
- `createScriptVm` 回调：`bot: host.bot`、`actions: host.actions`、`action(name,args)`、`observe()`、`locateBlock(name,radius)`、`setOverrides(names)`、`print(text)` 追加 stdout 行、`onCallbackError(info)` 让会话以 `formatFailure(kind, message, stdout, line, source)` 结束（已结束则忽略）。
- 生命周期：
  - 正常 `run` 结果成功/失败：用 `formatSuccess`/`formatFailure` 生成回执，调用 `finishWithText` 设置 finished、中止 activeRpc、`runtime.terminate()`、resolve 当前 attempt；失败回执 kind 使用 `ScriptErrorInfo.kind`。
  - 墙钟超时：沿用 `deadline`/分段 timer 防溢出；到点 `finishWithFailure('timeout', 脚本达到指定超时（${formatWall(timeoutMs)}），已强制停止)` 并 `runtime.terminate()`；`timeoutSeconds` 非正整数仍返回 `参数不对：timeoutSeconds 必须是正整数`。
  - `Stop`/外部 abort：`abortExternal()` 记录当前等待动作 `pendingCleanup`、`finished=true`、`terminalText=''`、abort activeRpc、`runtime.terminate()`、resolve attempt `''`；`primitive.stop` 等 cleanup.done 后调 `host.stop`（与现状一致），等待跟随传入 signal 不设固定秒数。
  - `shutdown` 终止会话。
- 错误对象：校验/业务错误用 `new ScriptApiError(kind, message)`；runtime 转成上下文 Error 并带 `kind`（如旧测试 `e.kind + ':' + e.message` 和 `bad_argument` 断言）。

**`tests/script.test.ts` 更新要求（按 TDD 先改测试并先看红）：**

- `makeHost` 增加 `bot`（可复用 Task 1 风格的 EventEmitter host bot 或最小对象，具体见下）。
- 保留并更新现有全部用例（动作调用/输出/返回值、`bad_argument`、运行/语法错误行号、`observe/locateBlock`、反射 claim/release 含 mlg 与 `locked` 拒绝、205 次无上限、挂起/恢复检查点、`interrupted`、`Promise.all` 串行、长输出不截断、超大 timeout 不溢出）。
- 替换 `超时由模型指定：到点杀死死循环...` 为异步可打断超时：code `await sleep(5000); return 'done';`、`timeoutSeconds: 1`，断言耗时约 1 秒（`>=900 && <3000`）且回执含 `脚本失败（timeout）` 与 `指定超时（1 秒）`。
- 删除旧隔离测试 `脚本不暴露 process/require/fetch...`。
- 新增这些独立小用例（精确断言）：
  - `脚本直接持有真实 bot 对象且标准 JS 可用`：host.bot 为带属性/同步方法/嵌套对象/`_client` 的 EventEmitter；脚本同步读写 `bot`、收发事件、访问 `_client`、`eval('1+1')`；断言返回值与 host 状态变化。
  - `脚本定时器在会话结束时清理`：脚本 `setInterval(() => bot.ticks++, 5); await sleep(30);` 返回后等 40ms，断言 ticks 不再增加。
  - `会话结束时 signal abort 且挂起的 sleep 被拒绝`：脚本注册 abort 标记并 `try { await sleep(5000) } catch (e) { ... }`；用 `primitive.stop` 或超时终止后断言标记/错误 kind；或通过 timeout 场景验证。
  - `importModule 可加载 vec3 且拒绝 node: 说明符`（primitive 路径冒烟）。
- 确保该任务只改自己的文件，不修改 `tests/script_integration.test.ts`、`tests/body.test.ts`（由 Task 8/9 处理；`tsc` 可能在它们完成前因缺 `bot` 报错，Task 7 只需跑 `node --test tests/script.test.ts`）。

- [ ] **Step 1: Update `tests/script.test.ts` to new contract (RED)**
      Run: `node --test tests/script.test.ts`
      Expected: FAIL（新 bot/定时器/importModule 用例失败；旧超时用例语义不匹配）。
- [ ] **Step 2: Implement new `src/body/script.ts`**, update `src/body/index.ts` `scriptHost` 加 `bot`, delete `src/body/script_child.ts`.
- [ ] **Step 3: Run green**
      Run: `node --test tests/script.test.ts`
      Expected: PASS。
- [ ] **Step 4: Verify no old process references**
      Run: `rg -n "child_process|script_child|fork\\(|SPAWN|权限" src/body/script.ts src/body/index.ts`（除注释中无关内容外不应有子进程实现；`script_child.ts` 已删除）。
- [ ] **Step 5: Commit（主代理）**
      `git add src/body/script.ts src/body/index.ts src/body/script_child.ts tests/script.test.ts && git commit -m "feat(script): RunScript 改为进程内执行并暴露完整 bot"`

---

### Task 8: 更新全链路脚本测试夹具与命名

**Files:**

- Modify: `tests/script_integration.test.ts`

**Interfaces:**

- Consumes Task 7：`ScriptHost` 现在必须带 `bot` 字段；`createScriptPrimitive` 行为保持。
- 只为 `makeHarness` 与 Stop 清理用例里的两个 `ScriptHost` 夹具补 `bot`（可用 `{}` 或最小假对象），并把文件头注释与测试名中的“真实脚本子进程原语/杀死脚本进程/子进程”改为进程内语义（例如 `全链路：Stop 终止运行中的脚本会话，不产生完成事件`、`Stop 终止脚本时调用脚本内当前动作登记的清理钩子`）；其余断言保持不变。

- [ ] **Step 1: Update fixtures/names** as above.
- [ ] **Step 2: Run**
      Run: `node --test tests/script_integration.test.ts`
      Expected: PASS。
- [ ] **Step 3: Commit（主代理）**
      `git add tests/script_integration.test.ts && git commit -m "test(script): 全链路脚本测试适配进程内运行时"`

---

### Task 9: 更新身体测试并新增真实 bot 暴露用例

**Files:**

- Modify: `tests/body.test.ts`

**Interfaces:**

- Consumes Task 7：`wireBody` 把当前 `bot` 传入脚本宿主；`ScriptHost.bot` 可被脚本直接访问。
- 保留现有 `RunScript：身体原语可执行脚本...` 与 `脚本覆盖名单从 REFLEXES 派生...` 用例；新增一个用例 `RunScript：脚本直接持有当前 bot 的同步能力与底层客户端`：
  - 用 `wired()` 的假 bot（已有 `username: 'Bot'`、同步 `blockAt`、`_client`、`entities` 等），脚本执行 e.g.
    ```js
    const ore = bot.blockAt({ x: 5, y: 62, z: 0 });
    return {
      user: bot.username,
      ore: ore.name,
      hasClient: typeof bot._client === 'object',
      raw: bot === null ? 'bad' : 'ok',
    };
    ```
    断言回执含 `"user": "Bot"`、`"ore": "iron_ore"`、`"hasClient": true`、`"raw": "ok"`。
  - 可加同步返回值断言或 `bot.entities` 读取（不依赖真实网络）。
- 不修改其他测试。

- [ ] **Step 1: Add test and run targeting**
      Run: `node --test --test-name-pattern="RunScript|脚本覆盖名单" tests/body.test.ts`
      Expected: PASS（先确认在 Task 7 已完成后通过；若因 Task 7 未落盘失败，等主代理通知后再跑）。
- [ ] **Step 2: Commit（主代理）**
      `git add tests/body.test.ts && git commit -m "test(body): 覆盖脚本直接访问真实 bot 对象"`

---

### Task 10: 集成验证、文档门禁与记忆维护（主代理）

**Files:** 无新增实现文件；验证与提交。

**步骤：**

- [ ] **Step 1: Full check** — 在 worktree 根目录运行：
      `npm run check`
      Expected: `tsc --noEmit` 通过；`node --test` 全部用例通过（0 fail）。
- [ ] **Step 2: Format** — 运行 `npx prettier --check` 针对本次改动文件（或 `npm run format:check` 并确认无新增告警；仓库原有 8 个未改文件的 prettier 告警不在本次范围）。
- [ ] **Step 3: Contract grep** — 确认 `src/body/script_child.ts` 已删除，全仓无子进程脚本实现残余、无旧“不能接触 Mineflayer/淘汰”文档承诺：
      `rg -n "script_child|--permission|沙箱没有 Mineflayer|不能接触 Mineflayer|eval/Function/WebAssembly 被禁用" src/ tests/ docs/ README.md CONTEXT.md`
      （命中仅允许出现在历史 spec/plan 或本设计文档的“旧契约”说明中，并人工核对）。
- [ ] **Step 4: FengChao memory maintain** — 真实开发交付后按 `fengchao/SKILL` 规则运行 `python3 .fengchao/skill/scripts/fengchao.py maintain ...`（full tier，业务规则变更：RunScript 进程内完整 Mineflayer 暴露；运行 `fengchao.py check`）。
- [ ] **Step 5: Final report** — 向用户交付改动清单（文件+行为）、验证命令真实输出、未验证项（真实 MC 服务器实机未测）、风险（同步阻塞/安全边界/raw 绕过守卫）。
