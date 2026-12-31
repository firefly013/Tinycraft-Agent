# 全仓限额兜底清理与 goTo/baritone-mf 替换

- **记录时间**：2026-12-31 21:22
- **领域**：general
- **计划状态**：implemented
- **捕获策略**：final-plan-only

## 用户目标

让 goTo 达到万能可达（人类可达处 Bot 可达），移除全仓未逐项批准的隐藏限额、假成功兜底与过时插件，改为统一完整的引擎与如实未知语义。

## 当前理解的业务背景

goTo 弱、mineflayer-pathfinder 缺陷与补丁套补丁；全仓审计发现大量未批准限额与假成功；用户确认直接 vendored 并自由修改 baritone-mf、弃用 pvp/collectblock、水域规则 B（干路优先、无干路可过水）。

## AI 制定的计划

Wave 1 并行清理：trace 不截断、预算/启动显式失败、日志与管理员口、压缩保留信息、监控脚本、感知未知与分类标记、下界门/要塞/交易、落地垫真实回读、战斗未知传播、拾取显式参数与丢弃身份、原语缺陷；Wave 2 vendored baritone-mf 改造并重写 Navigator，自写近战与工具选择，迁移全部调用方，移除 pathfinder/pvp/collectblock/dig_guard，文档与真机验收。详见 docs/superpowers/plans/2026-12-31-goto-baritone-and-cleanup.md 与设计/审计文档。

## 关键假设

- 无

## 待确认问题

- 无

## 预计影响范围

- 未记录

## 后续落地链接

- task-records：[2026-12-31_001_用-baritone-mf-统一寻路与移动执行.md](../task-records/2026-12-31_001_用-baritone-mf-统一寻路与移动执行.md)
- changelog：待落地后补充
