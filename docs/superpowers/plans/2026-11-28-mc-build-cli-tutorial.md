# mc-build CLI 内置教程实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** mc-build CLI 自带官方级完整教程，TinyCraft 架构师可直接查询。

**Architecture:** 教程章节集中在 `src/tutorial.mjs`，由 CLI 统一渲染；`tutorial` 与 `help` 只是同一数据的不同入口。TinyCraft 通过现有 `runMcBuild` 调用，不新增工具。

**Tech Stack:** Node.js、JavaScript ES modules、node:test、TypeScript。

**Spec:** `docs/superpowers/specs/2026-11-28-mc-build-cli-tutorial.md`

## Global Constraints

- 教程全中文，代码与参数名保持原样。
- 输出不截断；成功退出码 0，用法错误 2。
- 不引入网络或新运行时依赖。
- 现有命令行为不变。

## Review Focus

- 教程必须覆盖实际解析器支持的所有参数，不能只复述 README。
- `--help` 不能落入未知参数分支或打印过时 USAGE。
- 章节查询要区分未知章节与空章节，错误必须明确。
- 架构师的路径守卫不能误拦 `tutorial --list`。
- 教程中的默认值、互斥规则和退出码必须与实现一致。

---

### Task 1: 建立教程单一真源与 `tutorial` 路由

**Files:**
- Create: `src/tutorial.mjs`
- Create: `test/tutorial.test.mjs`
- Modify: `src/cli.mjs`
- Modify: `scripts/run-all-tests.mjs`（无需改，自动发现测试）

**Interfaces:**
- Produces: `TUTORIAL_CHAPTERS`，每项 `{ id, title, body }`。
- Produces: `renderTutorial(chapterId?)`、`listTutorialChapters()`。
- Produces: CLI `tutorial [chapter] [--list]`。

- [x] 写失败测试：完整教程包含所有命令、Builder API、确定性、退出码和排错。
- [x] 写失败测试：`--list` 列出稳定章节 id；单章只输出该章；未知章节退出 2。
- [x] 运行测试确认失败。
- [x] 新增结构化章节与渲染函数。
- [x] 在 CLI 增加 `tutorial` 路由和顶层帮助入口。
- [x] 运行测试与 `npm test`。

### Task 2: 完整命令帮助与别名

**Files:**
- Modify: `src/tutorial.mjs`
- Modify: `src/cli.mjs`
- Test: `test/tutorial.test.mjs`

**Interfaces:**
- Produces: `renderCommandHelp(command)`。
- Produces: `mc-build <command> --help|-h` 与 `mc-build help <command>`。

- [x] 写失败测试：五个命令的帮助包含全部关键参数、默认值和互斥规则。
- [x] 写失败测试：`help build` 与 `build --help` 输出一致且退出 0。
- [x] 运行测试确认失败。
- [x] 增加命令帮助数据与早期路由，避免 parseArgs 把 `--help` 当未知参数。
- [x] 运行测试与 `npm test`。

### Task 3: TinyCraft 架构师查询教程

**Files:**
- Modify: `src/agent/design_session.ts`
- Test: `tests/design_session.test.ts`
- Modify: `README.md`

**Interfaces:**
- Produces: `ALLOWED_VERBS` 包含 `tutorial`。
- Produces: 架构师提示词包含教程查询示例与“先查再猜”的规则。

- [x] 写失败测试：`runMcBuild(["tutorial","--list"])` 被允许并完整返回。
- [x] 写失败测试：提示词要求不确定时查询教程。
- [x] 运行测试确认失败。
- [x] 扩展允许动词与提示词。
- [x] README 增加 CLI 内置教程入口。
- [x] 运行 TinyCraft `npm run check`。

### Task 4: 文档、提交与同步

**Files:**
- Modify: `README.md`（mc-build）
- Modify: `docs/superpowers/plans/2026-11-28-mc-build-cli-tutorial.md`

**Interfaces:**
- Produces: README 指向 `mc-build tutorial`，不再暗示完整文档只在 README。

- [x] 更新 README 教程入口与命令帮助说明。
- [x] mc-build 运行 `npm test` 与 `npm run typecheck`。
- [x] TinyCraft 运行 `npm run check`。
- [x] 提交并推送 mc-build。
- [x] 提交、渲染、检查并推送 TinyCraft 私有仓与公开仓。
