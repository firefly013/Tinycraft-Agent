# 挖掘类工具自己避开不合格目标：collectBlock 液体判定移到挖前一刻

- **变更时间**：2026-12-12 19:44
- **领域**：general
- **变更类型**：development
- **关联任务记录**：无（lite 交付，未生成 task-record）

## 变更概述

用户质询 CollectBlock 是否被液体守卫拦截，查明缺陷：collectBlockRun 在扫描时刻批量过滤液体风险目标——此时 bot 还没走到目标旁，水流模拟按远处位置判，会漏放危险目标；全部被拒时回执'先 goTo 到别处再挖'，等于让模型放弃这里的矿。用户否定该设计并立原则：所有用到挖掘的工具应自己主动避开不符合条件的方块（已按原则入档写进 AGENTS.md：判定在动作时刻、失败在工具内部消化）。同轮按用户要求审计其余工具：goTo 深目标发现不可达死代码（'挖到水换位置'主循环块，deepTarget 恒走竖井路径且必返回），一并清理；portal.ts selectPortalSite 注释与实现不符修正。观察项未动：planDig'去背包换工具'回执（ensureHarvestTool 已搜遍背包，常见情形下是死胡同差遣）、place_bot.ts ops.dig 与 placeBlockAdjacent 无液体守卫（建筑内部机制，先问生存属边缘场景）。

## 业务变化

本次没有稳定业务规则变化。

## 实现说明

collectBlockRun：删除扫描时刻的 digLiquidRisk 批量过滤与'先 goTo 到别处再挖'放弃回执；digLiquidRisk 移到循环内 goto 就位后、dig 前一刻按真实位置判定，危险目标当场跳过计数 skipped，成功回执追加'避开 N 个挖开会引水/岩浆到身上的目标'；位置无关的 diggRefusal 批量过滤保留（方块自身事实）。goTo：删除不可达的死代码块（主循环 waterHit 换位置分支、relocations/waterHit 变量、healthTimer 挖到水停手分支及其注释），深目标实际路径（竖井 descendShaft+横挪 4 次）不变。测试：新增 2 个 TDD 用例（mock goto 真实移动 bot，暴露扫描时刻 vs 挖掘时刻判定时机差），先红后绿；全量 412 测试通过、tsc --noEmit 通过、prettier 通过。未提交：工作区另有 5 个非本次改动的在途文件，提交时机留给用户。

## 涉及文件

- 未记录

## 验证

- 未记录
