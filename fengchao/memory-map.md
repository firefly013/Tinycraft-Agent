# FengWang Memory Map

> 按领域、关键词、接口、文件、状态和业务链路维护的渐进式路由表。
> 最后更新：2026-12-05

| 类型 | 状态 | 领域 | 触发词/线索 | 优先读取 | 说明 |
|------|------|------|-------------|----------|------|
| context | current | general | 项目 上下文 业务 当前事实 | [CONTEXT-INDEX.md](business-context/CONTEXT-INDEX.md) | 当前业务上下文入口 |
| fact | current | general | 事实 入口 接口 配置 术语 约定 常量 | [project-facts.md](business-context/project-facts.md) | 用户确认的项目事实登记 |
| task | historical | general | 任务 开发 落地 实现 | [TASK-INDEX.md](task-records/TASK-INDEX.md) | 已落地任务入口 |
| changelog | historical | general | changelog 变更 历史 代码 | [CHANGELOG-INDEX.md](changelog/CHANGELOG-INDEX.md) | 变更历史入口 |
| plan | proposed | general | plan 计划 方案 设计 | [PLAN-INDEX.md](plan-records/PLAN-INDEX.md) | 计划记录入口 |
| plan | implementing | nether | 下界 传送门 浇筑 烈焰棒 猪灵 交易 末影之眼 落地垫 | [2026-12-06_001_下界里程碑与末地门槛.md](plan-records/2026-12-06_001_下界里程碑与末地门槛.md) | 下界里程碑方案与当前真机卡点 |
| conversation | historical | general | 对话 解释 术语 偏好 边界 | [CONVERSATION-INDEX.md](conversation-records/CONVERSATION-INDEX.md) | 对话记忆入口 |
| conversation | historical | general | 项目开发原则与通用机制标准 用户要求把 AGENTS md 中的开发原则纳入 FengChao 对话记忆 仍是唯一真源 本记录存萃取摘要供路由 核心原则 先定位再动手 做完才停 不在半路等人 不替人做技术决策 但缺陷不能包装成决策 | [2026-12-06_001_项目开发原则与通用机制标准.md](conversation-records/2026-12-06_001_项目开发原则与通用机制标准.md) | 用户业务解释和偏好，非当前业务事实 |
| conversation | historical | general | 汇报必须交付全貌与证据 用户发布新的汇报原则 汇报必须绝对全面且详细 让用户对项目有绝对掌控 禁止撒谎和隐藏事实 AGENTS md 是唯一真源 新增 汇报 一节 每次汇报交全貌 改动逐项 验证命令与真实输出 未验证与未做到的部分 | [2026-12-06_002_汇报必须交付全貌与证据.md](conversation-records/2026-12-06_002_汇报必须交付全貌与证据.md) | 用户业务解释和偏好，非当前业务事实 |
| changelog | historical | general | 清理死代码与重复判定 用户要求先清理审计发现的死代码 文档已删除但代码仍在的机制 以及同一功能或判定的重复实现 点名逆水反射 业务行为保持不变 删除 weaponSpeed estimateTokens mlgWithWater | [2026-12-09_001_清理死代码与重复判定.md](changelog/2026-12-09_001_清理死代码与重复判定.md) | 已落地变更记录 |
