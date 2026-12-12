# OpenCode Go 自动重试实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use `executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 为 OpenCode Go 配置无限、立即执行的可重试错误重试，覆盖 BaselineBot 主模型与建筑子模型。

**Architecture:** 在 `openRuntime` 中按 provider 选择 `pi-durable` 的 `settings.retry`；不新增网络层或第二套重试实现。

**Tech Stack:** TypeScript、pi-durable、pi-ai、Node.js。

**Spec:** `docs/superpowers/specs/2026-11-29-opencode-go-retry-design.md`

## Global Constraints

- 只改隔离 worktree `C:\Users\bobo\tinycraft-labs-self` 的产品代码与测试。
- 不新增依赖。
- 其它 provider 保持库默认策略。
- 先写失败测试并观察红灯，再实现。

## Review Focus

- OpenCode Go 连续超时后能成功，且实际调用次数正确。
- 配额/账单等确定性错误不重试。
- 非 OpenCode provider 不继承这项覆盖。
- 主模型和建筑子模型都通过 `openRuntime`，无需两处配置。

---

### Task 1: 钉住重试策略

**Files:**
- Modify: `tests/runtime.test.ts`
- Produce: `retryPolicyForProvider(provider: string)` from `src/agent/runtime.ts`

- [x] 添加测试：`opencode-go` 返回无限重试、0ms 退避。
- [x] 添加测试：其它 provider 返回 `undefined`。
- [x] 运行测试，确认因函数不存在而失败。

### Task 2: 接入运行时

**Files:**
- Modify: `src/agent/runtime.ts`

- [x] 实现 `retryPolicyForProvider`。
- [x] 在 `Harness.open` 的 `settings.retry` 中应用该策略。
- [x] 运行相关测试，确认通过。

### Task 3: 验证真实重试语义

**Files:**
- Modify: `tests/runtime.test.ts`

- [x] 用自定义 `opencode-go` 假供应商连续返回两次 `Request timed out.` 后成功，断言提交完成且调用 3 次。
- [x] 用假供应商返回 `insufficient_quota`，断言提交失败且只调用 1 次。
- [x] 运行 `npm run check`，确认全绿。
- [x] 提交修复。
