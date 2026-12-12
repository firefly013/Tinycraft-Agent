# OpenCode Go 自动重试设计

## 意图

OpenCode Go 在真实运行中频繁出现 `Request timed out.`。这些超时是瞬时供应商/传输故障，不应直接结束 BaselineBot 或建筑子模型的一轮生成。

## 目标

- 主模型与建筑子模型都自动重试 OpenCode Go 的瞬时失败。
- 只重试可恢复错误：超时、网络错误、429、5xx、过载/上游错误。
- 不重试鉴权、参数、配额/账单等确定性错误。
- 可重试错误无限重试、立即发起、不做退避；仍可取消，并继续使用现有 provider 错误日志。

## 非目标

- 不改变其它供应商的策略。
- 不自行实现 fetch 包装或第二套流式重试。
- 不通过重启 Bot 掩盖单次请求失败。
- 不修改快照、建筑或游戏行为。

## 约束

- 使用 `pi-durable` 现有 `settings.retry` 与 `pi-ai` 的错误分类。
- 主模型和建筑子模型共用 `openRuntime`，策略必须在那里生效。
- 不新增依赖。

## 方案对比

1. **配置现有 `pi-durable` 重试策略（采用）**：覆盖整轮生成、持久化重试状态、支持取消和立即重试，主模型/子模型自动共用。
2. 自定义 fetch/provider 包装器：重复实现流式状态、错误分类和取消，容易与上游重试叠加。
3. supervisor 崩溃重启：粒度太粗，会中断建筑会话和身体动作。

## 决策

`opencode-go` 使用 `enabled:true`、`maxRetries:Infinity`、`baseDelayMs:0`、`maxAgentDelayMs:0`。其它 provider 不覆盖，继续使用库默认值。可重试错误会立即不断重试，直到成功、被取消或遇到不可重试错误。

## 验证

- 纯测试钉住 OpenCode Go 策略与其它 provider 不覆盖。
- 假供应商连续返回两次超时后成功，验证整轮提交最终完成且调用 3 次。
- 假供应商返回 `insufficient_quota`，验证不重试且快速失败。
- `npm run check` 全绿。
