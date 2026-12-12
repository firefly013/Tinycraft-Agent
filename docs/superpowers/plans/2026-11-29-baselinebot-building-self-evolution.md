# BaselineBot 建筑功能自我进化测试计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use `executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 让 BaselineBot 在真实 Minecraft 服务器上完整验证建筑功能，并在发现代码缺陷时通过自我进化 worktree自行修复；主代理持续监控主模型、建筑子会话与进程，必要时接管修复。

**Architecture:** 使用现有 `scripts/self/supervisor.ts` 在 `C:\Users\bobo\tinycraft-labs-self` 启动 BaselineBot，代码改动只发生在该 worktree。真实服务器使用 `C:\Users\bobo\MyCraft\server` 的 1.21.4 世界，`mc-build` 使用 `C:\Users\bobo\mc-build`。通过本地 admin 口、建筑会话元数据、请求日志与 token 文件监控运行；测试指令通过 admin 注入。

**Tech Stack:** TypeScript、Node.js、pi-durable、mineflayer、mc-build、Minecraft Java 1.21.4、PowerShell/Git Bash。

**Spec:** 用户本轮直接要求；现有建筑契约见 `docs/BUILDING.md`，自我进化边界见 `docs/BASELINE.md` §0.5。

## Global Constraints

- 不启动或替换 DeepSeek Harness GUI 服务；只启动 Minecraft 测试服与项目自带 self supervisor。
- 不把 API key、token 或 `.env` 内容写入日志、计划、提交或最终回复。
- 不自动把 `self/auto` 合入主分支；修复先留在隔离 worktree，最终由用户决定是否采纳。
- 建筑子模型是 pi-durable 持久会话，不是 DSH Subagent；本会话 DSH 委派深度为 0，不再创建 DSH Subagent。
- 任何行为修复必须先在旧代码上复现并添加会失败的回归测试，再实现最小修复，最后运行 `npm run check`。
- 不删除或重建现有 Minecraft 世界；使用独立测试坐标并在结束时撤销建筑。

## Review Focus

- 子会话长时间无进展：监控 `meta.json` 的 `running` 时长、`conversation.db` 更新时间与请求日志；超过阈值由主代理注入具体指令或取消。
- 主模型只回文字不调用工具：检查 admin 状态、token 增量与请求日志；空闲超过阈值注入单步指令。
- 施工位置不安全或覆盖旧建筑：要求 BaselineBot 先报告原点、尺寸和周边 snapshot，再调用 `BuildAt`；主代理独立核对。
- 命令施工与逐块施工语义不一致：若服务器权限可用，至少验证命令路径；权限不足时明确记录并改测逐块路径，不伪装通过。
- 修复后重启失败：supervisor 会自动回滚；主代理检查 `state/supervisor.log`、`state/bugs.jsonl` 与坏版本 tag，必要时接管。

---

### Task 1: 固定测试基线与环境

**Files:**
- Read: `package.json`、`docs/BUILDING.md`、`scripts/self/supervisor.ts`
- Modify: `C:\Users\bobo\tinycraft-labs-self`（Git worktree，非主工作区）

- [x] 在主工作区运行 `npm run check`，确认 308 项测试通过。
- [x] 确认 `C:\Users\bobo\mc-build\src\cli.mjs` 与 1.21.4 服务器文件存在。
- [x] 将 `self/auto` 快进到当前 `master`，确认 worktree 干净。
- [x] 启动 Minecraft 测试服，确认端口 25600 监听且日志出现 `Done (...)`。
- [x] 确认 `ProtoCraft` 为 op，BaselineBot 将使用该游戏用户名但保留 `bots/BaselineBot` 身份目录。

### Task 2: 启动自我进化 BaselineBot 与监控

**Files:**
- Run: `scripts/self/supervisor.ts`
- Observe: `state/supervisor.log`、`state/token-budget.json`、`bots/BaselineBot/logs/`、`bots/BaselineBot/build/sessions/*/meta.json`

- [x] 以 `BOT=BaselineBot`、`MC_PORT=25600`、`MC_USERNAME=ProtoCraft`、`MC_VERSION=1.21.4`、`MC_BUILD_DIR=C:/Users/bobo/mc-build`、`SELF_THINKING=low`、`ADMIN_PORT=39002` 启动 supervisor。
- [x] 确认主模型实际加载 `opencode-go/deepseek-v4.1-flash`、思考 `low`、建筑工具与 5 个自我进化工具。
- [x] 启动持续监控，记录主模型状态、当前动作、token 增量、子会话状态和异常日志。
- [x] 通过 `/message` 注入建筑测试任务，而不是依赖自我进化模式的通用开场白。

### Task 3: 执行建筑端到端测试

**Files:**
- Runtime artifacts: `bots/BaselineBot/build/blueprints/`、`bots/BaselineBot/build/sessions/`

- [x] BaselineBot 设计一座约 5×5、带门和窗、有屋顶的小屋，并交付 revision 1。
- [x] BaselineBot 调用 `ReviewBuild` 审稿；必须检查 SELFCHECK、ASCII/图片、尺寸和材料。
- [x] 若审稿无问题，主代理提出一个具体、可验证的修订要求（例如门洞净空或屋顶材料），让 BaselineBot 调用 `SendToSubagent`，验证同一 Session ID 的 revision 2 与上下文恢复。
- [x] BaselineBot 接受 revision 2，选择安全原点调用 `BuildAt`，并读取施工回执。
- [x] 主代理独立核对建筑关键方块、门洞与尺寸，不把模型自述当作验收。
- [x] BaselineBot 调用 `UndoBuild`，主代理独立核对现场恢复到施工前状态。

### Task 4: 缺陷复现、自修复与必要接管

**Files:**
- Modify only on confirmed bug: `C:\Users\bobo\tinycraft-labs-self\src\...`、`tests\...`
- Observe: self worktree Git diff/log、supervisor rollback records

- [x] 每个异常先分类为测试指令问题、模型行为问题或代码缺陷；代码缺陷必须给出最小复现。
- [x] 先让 BaselineBot 在 self worktree 写失败回归测试并运行到红灯。
- [x] BaselineBot 实施最小修复、运行相关测试到绿灯，再运行 `npm run check`。
- [x] BaselineBot 提交修复并调用 `Restart`；主代理确认新进程健康、没有回滚。
- [x] 若同一错误重复 3 次、子会话 5 分钟无进展、BaselineBot 无法形成修复方案或需要改公开接口/依赖，主代理接管，使用系统化调试与 TDD 完成修复。
- [x] 修复后重跑失败步骤与完整建筑流程。

### Task 5: 收尾验证与报告

**Files:**
- Review: `C:\Users\bobo\tinycraft-labs-self` Git diff
- Report: 最终回复与必要artifact

- [x] 在 self worktree 运行 `npm run check`，保存最终结果。
- [x] 复核所有修复提交、测试与真实建筑/撤销证据。
- [x] 停止本轮 BaselineBot 与 Minecraft 测试服，确认没有遗留进程。
- [x] 汇总测试会话 ID、蓝图 ID、发现缺陷、修复提交、验证结果与未采纳状态。
