# 2026-12-31 实施计划：全仓清理 + goTo/baritone-mf 替换

用户决定（2026-12-31）：

- 全仓审计中未逐项批准的限额/兜底按默认清理：未批准的一律移除、或改为调用方/模型显式参数、或如实报错/报未知；只保留明确批准基线（见 `docs/superpowers/specs/2026-12-31-limits-fallback-audit.md` §1）；明确缺陷立即修。
- 全量替换 pathfinder/pvp/collectblock 为 vendored `baritone-mf`，按设计 `docs/superpowers/specs/2026-12-31-goto-universal-baritone-design.md`；
- 任务拆小、低依赖、最大并行开发与审核（子代理用 Sonnet + 高 effort）。

## 并行规则

- Wave 1 每个任务拥有明确文件集合，禁止改集合外文件；不提交、不运行全量 `npm run check`（其他任务在并行改文件）；只运行自己相关定向测试。
- 主代理负责提交、集成、全量检查、冲突处理。
- 每个任务完成后进入审核队列；审核与下一波开发并行。

## Wave 1（并行）

| ID            | 任务                                                                                                                                                                                                                                | 文件所有权                                                                                                                     | 交付                                         |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------- |
| W1-vendor     | 把 `~/baritone-mf` vendored 进 `vendor/baritone-mf`（排除 .git/node_modules；保留 LICENSE/NOTICE；提交 dist/worker/chunk；根 package.json 加 `file:vendor/baritone-mf` 与 build/test 脚本；确保根 `npm test` 不误跑 vendor vitest） | vendor/**, package.json, package-lock.json, .gitignore                                                                         | vendor 单测可跑、根测试发现范围不包含 vendor |
| W1-control    | trace 参数不截断（去掉 160 字符省略）与测试                                                                                                                                                                                         | src/core/control.ts, tests/control.test.ts                                                                                     | 参数完整进 trace/日志                        |
| W1-budget     | 非法/损坏预算不再 fail-open；出生等待超时不再静默继续；非法/缺失配置如实报错                                                                                                                                                        | src/main.ts, src/agent/budget.ts, scripts/self/supervisor.ts, tests/budget.test.ts, tests/token_budget.test.ts                 | 启动/预算错误显式失败或如实报未知            |
| W1-log        | 日志按天切换、写失败首次提示、provider snapshot 采样时机、admin 请求体/日志行号/非法 tail 处理如实现实                                                                                                                              | src/agent/log.ts, src/agent/admin.ts, src/agent/bot.ts, tests/log.test.ts, tests/admin.test.ts                                 | 日志/admin 与文档一致                        |
| W1-compact    | 压缩阈值/0.8 上限/丢弃思考图片块/图片 resize：按默认清理审查并修正（显式参数/如实现实，禁止静默降级）                                                                                                                               | src/agent/compaction.ts, src/agent/ali-token-plan-provider.ts, tests/compaction.test.ts, tests/ali-token-plan-provider.test.ts | 不再静默丢失模型可见信息或隐藏阈值           |
| W1-scripts    | monitor/poll/supervise/self supervisor 的参数校验、NaN、泄漏行、累计/连续重启措辞、无上限 stderr 等修正                                                                                                                             | scripts/monitor.ts, scripts/poll.ts, scripts/supervise.ts, scripts/self/supervisor.ts, tests/poll.test.ts                      | 监控/控制脚本不再静默失效                    |
| W1-sense      | threat 未知护甲按未知（不放 0）、未知物种标 known=false、眼高/潜行不猜值；live_state 药水等级不截断、采样异常如实未知、天空暴露扫描不设 10 格隐性上限                                                                               | src/body/threat.ts, src/body/live_state.ts, src/shared/live_state.ts, tests/threat.test.ts, tests/live_state.test.ts           | 未知不当安全；模型可见信息不丢               |
| W1-portal     | portal Promise.race 不取消底层/equip 假成功/静默吞错/隐藏等待重试上限清理                                                                                                                                                           | src/body/portal.ts, tests/portal.test.ts                                                                                       | 无假成功、失败如实、不设隐藏限额             |
| W1-mlg        | mlg/landing 假成功（executeEntity 无条件 true、fluid activateItem 即成功、pickUpWater 空水源成功、block 回读不核对）与隐藏阈值清理                                                                                                  | src/body/mlg.ts, src/body/landing.ts, tests/mlg.test.ts, tests/landing.test.ts                                                 | 只报真实成功；不设隐藏限额                   |
| W1-fortress   | fortress 超时不计前进、校验 NaN、隐藏超时清理；trade 参数校验与默认猜测清理                                                                                                                                                         | src/body/fortress.ts, src/body/trade.ts, tests/fortress.test.ts, tests/trade.test.ts                                           | 失败不冒充进展                               |
| W1-combat     | combat 固定低血阈值按记录移除、SAFETY_MARGIN 等常量审视、combat_math 未知兜底如实                                                                                                                                                   | src/body/combat.ts, src/body/combat_math.ts, src/body/vanilla_data.ts, tests/combat.test.ts, tests/combat_math.test.ts         | 符合 2026-12-20_009 记录与未知不当安全       |
| W1-pickup     | pickup 整组未批准常量/静默放弃/失败 3 次/id 空当成功等清理（改为明确行为或调用方参数、如实失败）                                                                                                                                    | src/body/pickup.ts, tests/pickup.test.ts                                                                                       | 无静默虚报/隐藏限额                          |
| W1-primitives | primitives 非导航杂项：attack 假击杀/续死、canHarvestWith 未知、stackSize 64 猜测、recipes 异常当无配方、craft count/radius NaN 等清理                                                                                              | src/body/primitives.ts, tests/primitives.test.ts                                                                               | 明确 bug 修掉、不以未知当成功                |

## Wave 2（Wave 1 后/并行推进）

| ID         | 任务                                                                                                                                                           | 依赖         |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| W2-bm      | vendor baritone-mf 修改：落水高度上限、水域高代价设置、搜索超时 vs 证明无路区分、破坏前完整液体守卫钩子、只读预检 API、等价 GoalPlaceBlock、d.ts 修正 + vitest | W1-vendor    |
| W2-nav     | 重写 navigator 适配层（Promise goto/stop/settle/ensureReady/modes/planHuntPath/health stop/abort/liquid target guard） + 新适配层测试                          | W2-bm 接口   |
| W2-body    | wireBody 接 baritone 插件生命周期、移除 pvp/collectblock 插件加载与自写工具选择/近战移动、移除 dig_guard                                                       | W2-bm/W2-nav |
| W2-callers | goTo/collectBlock/furnace/craft/attack/portal/fortress/place_bot/pickup/retreat/hunt/mlg 调用方迁移 + 旧测试改写                                               | W2-nav/W2-bm |
| W2-remove  | 删除 mineflayer-pathfinder/pvp/collectblock 依赖、清残余引用与 tests/navigator 旧实现测试                                                                      | W2-callers   |
| W2-docs    | 同步 ARCHITECTURE/CONVENTIONS/TOOLS/RUNSCRIPT/README/OPERATIONS/docs.test                                                                                      | W2-callers   |
| W2-e2e     | 真机/可运行验收（竖井 goTo 地面、未加载长距离、水 B、落水上限、液体守卫、掉血/Stop、重连）                                                                     | W2 全部      |

## 集成门槛

- 每 Wave 1 任务完成后主代理跑 `npm run check` 修复冲突；随后派审核子代理逐任务 review。
- Wave 2 每阶段同样全量检查 + 独立 review；不得带入未批准限额/兜底。
