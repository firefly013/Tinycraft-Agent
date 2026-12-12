# 持久化建筑子模型与主模型审稿实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 建筑子模型拥有持久化 Session ID，主模型可完整审稿、打回同一会话修改并重新交付。

**Architecture:** 会话元数据使用原子 JSON，子模型对话使用每会话独立 SQLite；Architecture 只保留活动运行句柄。主模型审稿复用 mc-build 的 build/check/ASCII/PNG 产物，并通过现有工具通道返回文本与图片。

**Tech Stack:** Node.js、TypeScript、pi-durable、Node SQLite、mineflayer、node:test。

**Spec:** `docs/superpowers/specs/2026-11-28-persistent-build-subagents-design.md`

## Global Constraints

- 会话按 bot 隔离，目录为 `bots/<name>/build/sessions/<sessionId>/`。
- 每次运行结束关闭 Harness 与 SQLite；SendToSubagent 重新打开同一库。
- 主模型不能写脚本，只能审稿、打回、接受或施工。
- 输出不截断；图片只在主模型支持图片输入时附加。
- 删除 ReworkDesign 旧路径。

## Review Focus

- 进程重启后残留 running 会话必须恢复为 failed。
- 同一 Session ID 并发 SendToSubagent 必须拒绝，不能开两个运行。
- 第二次运行必须读到第一次对话与工具记录，而不是只读到蓝图文件。
- 审稿编译失败时仍返回完整错误，不能伪装成通过。
- 主模型无图片能力时审稿仍可用完整 ASCII，不返回空报告。

---

### Task 1: 持久会话存储与子模型运行时

**Files:**
- Create: `src/agent/build_sessions.ts`
- Create: `tests/build_sessions.test.ts`
- Modify: `src/agent/design_session.ts`
- Modify: `tests/design_session.test.ts`

**Interfaces:**
- Produces: `BuildDelivery`、`BuildSessionMeta`、`BuildSessionState`。
- Produces: `createBuildSession/readBuildSession/writeBuildSession/listBuildSessions/buildSessionStoragePath/recoverInterruptedSessions`。
- Produces: `createDesignSession({ storagePath, sessionId, ... })`，run 使用 SQLite 并在结束后关闭。

- [x] 写失败测试：会话 meta 可创建、原子更新、按 ID 读取与列出。
- [x] 写失败测试：无活动任务的 running 会话恢复为 failed。
- [x] 写失败测试：同一 SQLite 路径两次 createDesignSession.run，第二次请求包含第一次 brief 与工具记录。
- [x] 运行测试确认失败。
- [x] 实现 build_sessions.ts 与 SQLite 运行时生命周期。
- [x] 运行相关测试与类型检查。

### Task 2: Architecture 会话生命周期

**Files:**
- Modify: `src/agent/architect.ts`
- Modify: `tests/architect.test.ts`

**Interfaces:**
- Produces: `Architecture.start/send/accept/cancel/get/list/settle`。
- Produces: `DesignInput { sessionId, blueprintId, blueprintDir, brief, message, revision, signal }`。
- Produces: `DesignEvent { kind, sessionId, blueprintId, revision, text }`。

- [x] 改写失败测试：start 返回 sessionId，交付后状态 awaiting_review、revision 1。
- [x] 写失败测试：send 使用同一 sessionId/blueprintId，factory 每次收到同一 sessionId，revision 2。
- [x] 写失败测试：running 时 send 拒绝；accept 只接受 awaiting_review；cancel 中止活动任务。
- [x] 写失败测试：并发两个会话仍可运行。
- [x] 运行测试确认失败。
- [x] 用持久 meta + 活动运行 Map 重写 architect.ts，删除 rework 与闭包 close 包装。
- [x] 运行相关测试。

### Task 3: 主模型完整审稿包

**Files:**
- Create: `src/agent/build_review.ts`
- Create: `tests/build_review.test.ts`
- Modify: `src/shared/tools.ts`
- Modify: `src/agent/loop.ts`
- Modify: `tests/tools.test.ts`

**Interfaces:**
- Produces: `ToolOutcome.images?: { data: string; mimeType: string }[]`。
- Produces: `reviewBuild({ blueprintsRoot, blueprintId, mcBuild, mc, vision }) => Promise<ToolOutcome>`。
- Produces: 工具注册输出同时包含 text 与 images。

- [x] 写失败测试：审稿 text 包含 brief、SELFCHECK、check、完整 ASCII 与图片路径。
- [x] 写失败测试：vision=true 时返回六张 PNG；vision=false 时 images 为空但 ASCII 完整。
- [x] 写失败测试：build 失败时返回完整 stderr，不抛空报告。
- [x] 写失败测试：runnerTools 保留图片输出。
- [x] 运行测试确认失败。
- [x] 实现 build_review.ts 与 ToolOutcome 图片通道。
- [x] 运行相关测试。

### Task 4: 主模型工具面与工作流

**Files:**
- Modify: `src/body/catalog.ts`
- Modify: `src/prompts.ts`
- Modify: `src/agent/bot.ts`
- Modify: `src/main.ts`
- Modify: `tests/bot.test.ts`
- Modify: `tests/catalog.test.ts`
- Modify: `tests/budget.test.ts`
- Modify: `tests/self.test.ts`

**Interfaces:**
- Deletes: `ReworkDesign`。
- Produces: `ReviewBuild(sessionId)`、`SendToSubagent(sessionId, instructions)`、`AcceptBuild(sessionId)`。
- Produces: `BuildingBridge.design/send/review/accept/cancel/list`。
- Produces: 建筑系统提示词规定“审稿 → 打回或接受 → 施工”。

- [x] 写失败测试：工具面 22 个，建筑工具包含新三工具且不含 ReworkDesign。
- [x] 写失败测试：DesignBuild 回执含 sessionId；SendToSubagent 回 accepted；ReviewBuild 返回图片；AcceptBuild 改变状态。
- [x] 写失败测试：ListBlueprints 显示 sessionId/revision/state。
- [x] 运行测试确认失败。
- [x] 更新 catalog/prompts/bot/main 接线与建筑工作流。
- [x] 运行 TinyCraft `npm run check`。

### Task 5: 文档、提交与公开同步

**Files:**
- Modify: `README.md`
- Modify: `docs/BASELINE.md`
- Modify: `docs/CONVENTIONS.md`
- Modify: `docs/superpowers/plans/2026-11-28-persistent-build-subagents.md`

**Interfaces:**
- Produces: README 记录 Session ID、审稿、打回、重新交付流程。

- [x] 更新 README 与私有文档。
- [x] 运行两仓相关完整检查。
- [x] 提交 TinyCraft 私有仓。
- [x] 渲染公开仓、检查、提交并推送。
- [x] 标记计划完成并推送。
