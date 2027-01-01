# RunScript 进程内完整 Mineflayer 暴露

- **记录时间**：2026-12-31 18:55
- **领域**：general
- **交付档位**：full
- **规则名**：脚本执行模型与能力面（change-kind：added）
- **隐私策略**：只保存对话萃取摘要，不保存完整对话
- **关联 changelog**：`../changelog/2026-12-31_001_runscript-进程内完整-mineflayer-暴露.md`
- **关联 plan**：
- 无
- **关联 conversation**：
- 无

## 用户真实业务诉求

用户指出脚本自由度太低：最初不暴露完整 Mineflayer 有安全与可控性理由，但应尽量提高游戏侧暴露面和自由度；在方案 A（进程内完整暴露）、B（子进程代理门面）、C（双轨）中选定 A，并要求小粒度低依赖并行子代理开发与审核。

## 最终确认的业务规则

RunScript 从独立子进程受控沙箱（无 bot/事件/定时器/eval、不能接触 Mineflayer、超时/Stop 杀子进程）改为在宿主进程内 vm 上下文执行，并直接注入当前连接真实完整 Mineflayer bot（全部同步/异步方法、属性、事件、插件、bot._client），同时保留受控便利层（同名动作函数、observe/locateBlock/print/sleep/reflexes.claim/release）与新增运行支持（定时器、queueMicrotask、importModule、signal 等）；脚本会话结束时清理定时器、abort signal、拒绝未决 sleep 并结算挂起与排队的受控调用；超时与 Stop 只在让出事件循环的边界结束会话，无法打断同步阻塞代码，原始 bot 操作与监听不受挂起/守卫/清理控制；脚本按可信代码运行、不再是安全沙箱，不主动注入 process/require/fetch/Node 内置模块。

## 最终实现方案

新增 src/body/script_vm.ts 实现进程内 vm 上下文、全局接口注入、定时器/importModule/signal、错误格式化与回调异常归属；重写 src/body/script.ts 为进程内 ScriptSession，保留参数校验、串行队列、检查点续做、挂起/恢复、interrupted 与 Stop 清理，删除 src/body/script_child.ts；src/body/index.ts 的 scriptHost 注入当前 bot；同步重写 src/prompts.ts 的 RunScript 说明与 docs/RUNSCRIPT.md、ARCHITECTURE.md、CONVENTIONS.md、TOOLS.md、README.md、CONTEXT.md，并更新 tests/script*.test.ts、tests/body.test.ts 与文档门禁。

## 关键决策与取舍

本次未记录额外取舍。

## 涉及范围

| 类型 | 内容 |
|------|------|
| 领域 | `general` |
| 文件 | `src/body/script_vm.ts`, `src/body/script.ts`, `src/body/script_child.ts`, `src/body/index.ts`, `src/prompts.ts`, `docs/RUNSCRIPT.md`, `docs/ARCHITECTURE.md`, `docs/CONVENTIONS.md`, `docs/TOOLS.md`, `README.md`, `CONTEXT.md`, `tests/script_vm.test.ts`, `tests/script.test.ts`, `tests/script_integration.test.ts`, `tests/script_docs.test.ts`, `tests/body.test.ts` |

## 实现证据

- 提交 9eeb984..106594e（10 个提交）在分支 feat/runscript-inprocess；tests/script_vm.test.ts 14+ 用例覆盖 vm 接口/定时器/importModule/错误/终止，tests/script.test.ts 与 tests/script_integration.test.ts 覆盖受控层/挂起/Stop/死亡终止；文档门禁 30 项通过

## 验证结果

- npm run check：tsc --noEmit 通过；node --test 1001 项全部通过（0 失败）；改动文件 prettier 检查通过

## 后续风险或待确认点

同步死循环/未捕获异常会阻塞或带崩宿主进程，超时/Stop 无法打断同步代码；不再是安全沙箱，脚本可经宿主对象图触达宿主环境；原始 bot 操作绕过观察/液体/挖掘守卫、队列与挂起，反射并发冲突需脚本自行用 reflexes.claim 管理；未在真实 Minecraft 服务器实机验证；工具提示词总量 14991/15000 字符余量仅 9。
