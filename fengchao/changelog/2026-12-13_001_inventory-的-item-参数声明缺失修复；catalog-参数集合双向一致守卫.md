# inventory 的 item 参数声明缺失修复；catalog 参数集合双向一致守卫

- **变更时间**：2026-12-13 21:01
- **领域**：general
- **变更类型**：fix
- **关联任务记录**：无（lite 交付，未生成 task-record）

## 变更概述

物品引用审计发现三层漂移：prompts 告诉模型 inventory equip 可传 item（物品名），primitives 也按 item 解析并有回归测试，但 catalog 的 inventory 声明没有 item（e866601 收敛时删除，a73ad7b 恢复实现与文案时漏同步）。checkArgs 拒绝未声明参数，模型照文案传 item 会被门禁拒绝；declarationSchema 的 additionalProperties:false 让 schema 与描述互相矛盾。修复=三层对齐+通用守卫。

## 业务变化

本次没有稳定业务规则变化。

## 实现说明

catalog.ts inventory 补 item:string 声明；prompts.ts 补 item 参数说明；primitives.ts 删不可达的 args.name 双路径（checkArgs 之后 name 到不了身体，唯一内部调用方 index.ts 只传 slot）；catalog.test.ts 新增两条：27 个工具的 prompts 参数集合与 catalog 声明双向一致守卫、inventory 按 item 调用过 checkArgs 的 schema 级回归。

## 涉及文件

- src/body/catalog.ts
- src/prompts.ts
- src/body/primitives.ts
- tests/catalog.test.ts

## 验证

- npm run check（tsc --noEmit + node --test）412 测试全绿
