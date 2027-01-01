# RunScript 进程内完整 Mineflayer 暴露

- **变更时间**：2026-12-31 18:55
- **领域**：general
- **变更类型**：development
- **关联任务记录**：`../task-records/2026-12-31_001_runscript-进程内完整-mineflayer-暴露.md`

## 变更概述

用户指出脚本自由度太低：最初不暴露完整 Mineflayer 有安全与可控性理由，但应尽量提高游戏侧暴露面和自由度；在方案 A（进程内完整暴露）、B（子进程代理门面）、C（双轨）中选定 A，并要求小粒度低依赖并行子代理开发与审核。

## 业务变化

RunScript 从独立子进程受控沙箱（无 bot/事件/定时器/eval、不能接触 Mineflayer、超时/Stop 杀子进程）改为在宿主进程内 vm 上下文执行，并直接注入当前连接真实完整 Mineflayer bot（全部同步/异步方法、属性、事件、插件、bot._client），同时保留受控便利层（同名动作函数、observe/locateBlock/print/sleep/reflexes.claim/release）与新增运行支持（定时器、queueMicrotask、importModule、signal 等）；脚本会话结束时清理定时器、abort signal、拒绝未决 sleep 并结算挂起与排队的受控调用；超时与 Stop 只在让出事件循环的边界结束会话，无法打断同步阻塞代码，原始 bot 操作与监听不受挂起/守卫/清理控制；脚本按可信代码运行、不再是安全沙箱，不主动注入 process/require/fetch/Node 内置模块。

## 实现说明

新增 src/body/script_vm.ts 实现进程内 vm 上下文、全局接口注入、定时器/importModule/signal、错误格式化与回调异常归属；重写 src/body/script.ts 为进程内 ScriptSession，保留参数校验、串行队列、检查点续做、挂起/恢复、interrupted 与 Stop 清理，删除 src/body/script_child.ts；src/body/index.ts 的 scriptHost 注入当前 bot；同步重写 src/prompts.ts 的 RunScript 说明与 docs/RUNSCRIPT.md、ARCHITECTURE.md、CONVENTIONS.md、TOOLS.md、README.md、CONTEXT.md，并更新 tests/script*.test.ts、tests/body.test.ts 与文档门禁。

## 涉及文件

- src/body/script_vm.ts
- src/body/script.ts
- src/body/script_child.ts
- src/body/index.ts
- src/prompts.ts
- docs/RUNSCRIPT.md
- docs/ARCHITECTURE.md
- docs/CONVENTIONS.md
- docs/TOOLS.md
- README.md
- CONTEXT.md
- tests/script_vm.test.ts
- tests/script.test.ts
- tests/script_integration.test.ts
- tests/script_docs.test.ts
- tests/body.test.ts

## 验证

- npm run check：tsc --noEmit 通过；node --test 1001 项全部通过（0 失败）；改动文件 prettier 检查通过
