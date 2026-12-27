# 战斗插件由 custom-pvp 换成 mineflayer-pvp

- **变更时间**：2026-12-27 13:16
- **领域**：general
- **变更类型**：development
- **关联任务记录**：无（lite 交付，未生成 task-record）

## 变更概述

custom-pvp 及其 5 个传递依赖是 GPL-3.0，与 MITNC 许可证冲突；换成 MIT 许可的 mineflayer-pvp。

## 业务变化

本次没有稳定业务规则变化。

## 实现说明

package.json/package-lock 替换依赖（无 GPL-3.0 残留）；src/body/index.ts 加载 mineflayer-pvp 并把 pvp.movements 置空以防覆盖 Navigator 的 Movements，删除 custom-pvp 瞄准点补丁；src/body/primitives.ts 改用 bot.pvp，用同步 forceStop() 停止（避开 stop() 的 5 秒等待与 removeAllListeners），命中事件改为 bot 级监听；tests 与 docs/TOOLS.md 同步。npm run check 954 测试全绿。

## 涉及文件

- 未记录

## 验证

- 未记录
