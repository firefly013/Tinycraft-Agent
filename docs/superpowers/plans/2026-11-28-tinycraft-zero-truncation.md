# TinyCraft 零截断实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** TinyCraft 不再静默截断模型回执、工具输出、感知、日志、聊天或施工报告。

**Architecture:** 在统一工具注册入口关闭 pi-durable 输出限制；Runner 与设计会话直接返回全文；自我进化模式用本地完整文件/shell 工具替代依赖的截断实现；其余列表与日志保存全量数据。

**Tech Stack:** Node.js、TypeScript、pi-durable、mineflayer、node:test。

**Spec:** `docs/superpowers/specs/2026-11-28-zero-silent-truncation.md`

## Global Constraints

- 不修改 `node_modules`。
-  Minecraft 聊天 256 字符无损分块保留。
- 协议/格式/资源超限显式失败，不截断。
- 删除旧字段、旧配置、旧测试，不留兼容层。

## Review Focus

- 中文长回执同时经过 Runner 与 pi-durable，必须全文保留。
- 自我进化 `read` 必须支持超过 2000 行与 50 KiB 的文件。
- shell 输出超过 50 KiB 必须完整返回，不能只给临时文件路径。
- 感知明细超过 16 条必须全部出现，不能只给聚合摘要。
- `chatMaxChars` 删除后，多行正文必须完整进入公聊。

---

### Task 1: 关闭工具输出上限，删除 Runner 与设计会话截断

**Files:**
- Create: `src/shared/output.ts`
- Modify: `src/agent/loop.ts`
- Modify: `src/agent/design_session.ts`
- Modify: `src/agent/runner.ts`
- Modify: `src/main.ts`
- Test: `tests/runner.test.ts`
- Test: `tests/design_session.test.ts`
- Test: `tests/tools.test.ts`

**Interfaces:**
- Produces: `UNLIMITED_OUTPUT = { maxBytes: Infinity, maxLines: Infinity, retain: 'head' }`。
- Produces: `Runner.tool()` 原样返回工具文本；不再提供 `clampToolOutput` / `MAX_TOOL_OUTPUT_CHARS`。
- Produces: 设计会话 `runMcBuild` 原样返回 stdout/stderr；蓝图列表与错误详情无条数/字符上限。

- [x] 写测试：25,001 字符工具回执全文返回。
- [x] 写测试：超过 12,000 字符的 mc-build stdout 与超过 4,000 字符的 stderr 全文返回。
- [x] 写测试：所有注册工具的 `outputLimits.maxBytes/maxLines` 为 `Infinity`。
- [x] 运行测试，确认旧实现失败。
- [x] 新增统一无限输出常量并接入工具注册。
- [x] 删除 Runner 截断函数、配置项和设计会话 clamp/列表上限。
- [x] 运行相关测试与 `npm run check`。

### Task 2: 完整自我进化 read/shell 与子进程捕获

**Files:**
- Modify: `src/agent/self.ts`
- Modify: `src/body/mcbuild.ts`
- Modify: `scripts/render-public.ts`
- Test: `tests/self.test.ts`
- Test: `tests/mcbuild.test.ts`

**Interfaces:**
- Produces: `createSelfTools()` 的 read/shell 输出无隐式上限。
- Produces: `read` 支持 `path/offset/limit` 与图片 base64；不给 limit 时全文。
- Produces: shell 返回完整 stdout/stderr 与非零退出码。
- Produces: mc-build 子进程 `maxBuffer: Infinity`；公开渲染 `maxBuffer: Infinity`。

- [x] 写测试：2500 行、60 KiB 文件读取全文。
- [x] 写测试：shell 输出 60 KiB 全文。
- [x] 写测试：工具输出限制为 Infinity。
- [x] 运行测试，确认依赖实现失败。
- [x] 用本地 defineTool 实现完整 read/shell，替换依赖工具。
- [x] 移除子进程 maxBuffer 硬上限。
- [x] 运行相关测试与 `npm run check`。

### Task 3: 感知、日志、轨迹、管理口与聊天全量返回

**Files:**
- Modify: `src/shared/live_state.ts`
- Modify: `src/body/live_state.ts`
- Modify: `src/agent/log.ts`
- Modify: `src/core/trace.ts`
- Modify: `src/agent/runner.ts`
- Modify: `src/agent/admin.ts`
- Modify: `src/agent/bot.ts`
- Modify: `src/agent/config.ts`
- Modify: `src/main.ts`
- Modify: `src/body/index.ts`
- Modify: `src/body/primitives.ts`
- Modify: `scripts/monitor.ts`
- Modify: `scripts/self/supervisor.ts`
- Test: `tests/live_state.test.ts`
- Test: `tests/log.test.ts`
- Test: `tests/trace.test.ts`
- Test: `tests/admin.test.ts`
- Test: `tests/bot.test.ts`
- Test: `tests/config.test.ts`

**Interfaces:**
- Produces: 实体/关键方块保存全部明细；`entitiesTruncated/blocksTruncated/entitiesSummary/blocksSummary` 删除。
- Produces: 日志字段原样序列化；轨迹不设容量；管理口日志/trace 全量。
- Produces: `chatMaxChars` 配置与环境变量删除；公聊只做 256 字符无损分块。
- Produces: 危险事件与合成候选返回全量列表。

- [x] 写测试：20 个实体与 20 个关键方块全部出现在快照。
- [x] 写测试：5000 字符日志字段完整落盘。
- [x] 写测试：501 条轨迹全部保留。
- [x] 写测试：多行公聊完整发送；工具播报超 230 字符不丢内容。
- [x] 运行测试，确认旧上限失败。
- [x] 删除明细上限、聚合摘要、字段截断、环形容量、tail 上限和首行截断。
- [x] 删除 `chatMaxChars` 旧配置与 `TOOL_OUTPUT_CHARS` 旧环境变量。
- [x] 运行相关测试与 `npm run check`。

### Task 4: 建筑报告、蓝图列表与显示缩写清理

**Files:**
- Modify: `src/body/build.ts`
- Modify: `src/body/mcbuild.ts`
- Modify: `src/agent/blueprints.ts`
- Modify: `src/agent/design_session.ts`
- Modify: `src/main.ts`
- Modify: `src/agent/self.ts`
- Modify: `scripts/build-smoke.ts`
- Modify: `scripts/self/supervisor.ts`
- Test: `tests/build_command.test.ts`
- Test: `tests/build_place.test.ts`
- Test: `tests/blueprints.test.ts`
- Test: `tests/mcbuild.test.ts`

**Interfaces:**
- Produces: 施工错误全文、抽查全部非空气方块、失败明细全量。
- Produces: JSON 解析错误全文；蓝图列表与 slug 不截断。
- Produces: commit hash 与诊断文本完整显示。

- [x] 写测试：25 个方块全部抽查，12 个失败坐标全部返回。
- [x] 写测试：超过 24 字符的 brief slug 完整保留可读部分。
- [x] 写测试：31 个蓝图全部返回。
- [x] 运行测试，确认旧上限失败。
- [x] 删除施工/蓝图/错误预览/显示缩写上限。
- [x] 运行相关测试与 `npm run check`。

### Task 5: 文档、公开渲染与提交

**Files:**
- Modify: `README.md`
- Modify: `docs/CONVENTIONS.md`
- Modify: `docs/PUBLISH.md`
- Modify: `scripts/render-public.ts`

**Interfaces:**
- Produces: 公开仓与私有仓行为一致；私有自我进化工具仍不出现在公开仓。

- [x] 删除文档中的截断/上限描述，写入“完整返回，超限显式失败”。
- [x] 运行 `npm run check`。
- [x] 提交私有仓。
- [x] 渲染公开仓并检查 diff。
- [x] 公开仓运行 `npm run check`、提交并推送。
