# 开发流程

> 日常开发在独立分支或 worktree 中进行，完成后合入 `master`；自我进化在 `self/auto` 分支的独立 worktree。

本文只写**实际存在的入口与行为**。编码规范见 [`CONVENTIONS.md`](CONVENTIONS.md)；运行配置（provider、bot.json、环境变量、日志、管理口、运维与冒烟脚本）见 [`OPERATIONS.md`](OPERATIONS.md)。

## 仓库与分支

| 位置                   | 职责                                                                                  |
| ---------------------- | ------------------------------------------------------------------------------------- |
| 本仓库                 | 唯一开发地。`master` 是主线，`docs/` 是开发文档；日常开发在独立分支或 worktree 中进行 |
| `self/auto` 分支       | 自我进化产物。由 `scripts/self/supervisor.ts` 在独立 worktree 里创建与提交            |
| `mc-build`（独立仓库） | 建筑脚本编译器，通过 CLI 被本仓库调用；按自己的流程提交                               |

## 环境

需要 Node ≥ 22.18（直接运行 TypeScript，不需要构建）。

```bash
npm ci
npm run check        # tsc --noEmit && node --test，基线必须全绿
```

原生依赖 `canvas` / `gl` 需要系统库（cairo、pango、giflib、libpng、mesa）与编译工具。npm 12 默认拦截依赖的安装脚本，本仓库在 `package.json` 的 `allowScripts` 里已授权；如果 npm 仍提示未授权，按提示运行：

```bash
npm install-scripts approve canvas gl protobufjs @google/genai
```

截图链的 `three` 固定在 `0.158.0`：`node-canvas-webgl` / `gl` 只提供 WebGL1，而 `three` 从 r159 起蒙皮着色器改用 WebGL2 专属 GLSL、r163 起移除 WebGL1 支持；升级到更高版本会导致世界与实体渲染失败。`package.json` 的 `overrides` 把 `prismarine-viewer` 等传递依赖的 `three` 也统一到该版本。

### 本地配置（都不进仓库）

- `.env`（gitignore）：供应商 key、模型与 MC 连接。进程环境变量优先于 `.env`。
  - 供应商 API key（由对应 provider 读取）、`MODEL_PROVIDER`、`MODEL_ID`
  - `MC_HOST` / `MC_PORT` / `MC_USERNAME`
- `providers/<id>.json`：一个供应商一个文件，`module` 指向 `pi-ai` 的 provider 或仓库内代码。
- `bots/<name>/bot.json`（不进主分支）：这个 Bot 引用哪个 provider/model、MC 连接、combat/toolChat、建筑配置等（`provider`/`model`/`mc.*`/`combat`/`toolChat` 在 `bot.json` 里优先于环境变量；视觉始终启用，没有 `vision` 开关）。完整字段与优先级表见 [`OPERATIONS.md`](OPERATIONS.md)。
  运行数据（`bots/`、`state/`）不进主分支历史。

运行：`npm start`。真机冒烟需要开放局域网端口的 Minecraft 世界。

## 日常开发

1. 从 `master` 创建独立分支或 worktree，不要在 `master` 上直接开发。
2. 在分支或 worktree 中跑 `npm run check` 确认基线是绿的。
3. 按 [`CONVENTIONS.md`](CONVENTIONS.md) 的对照表定位改动层，读该层头注释。
4. 行为变化必须带一个能复现它的测试；bug 先写旧代码上会红的测试。
5. `npm run check` 全绿后提交；提交信息写成 `type(scope): 中文摘要`。
6. 审查通过后合入 `master`，再 `git push origin master`。

## 自我进化（可选）

自我进化让机器人修改它自己运行的代码。它跑在一个独立 worktree 里：

```bash
node scripts/self/supervisor.ts [--worktree ../tinycraft-labs-self] [--branch self/auto]
                                [--crash-delay-ms 3000] [--max-crashes 3]
```

### 启动与环境

- 首次启动会创建 worktree（默认 `../tinycraft-labs-self`，分支 `self/auto`；分支已存在就复用）并把主仓 `node_modules` 用符号链接/junction 接进去，不重复安装。
- 子进程运行 `<worktree>/src/main.ts`，环境变量由 supervisor 注入：
  - `SELF_TOOLS=1`：给模型挂编码工具；
  - `SELF_REPO=<worktree>`：编码工具、`Restart`、回滚通知与项目规范都读 worktree；
  - `CONFIG_ROOT=<主仓>`：`bot.json`、provider 配置、提示词/人设仍从主仓读，运行数据/会话/日志/截图写 worktree；
  - `THINKING=SELF_THINKING ?? low`：自我进化模式默认思考等级 `low`，可用 `SELF_THINKING` 覆盖。
- 工具面 = 游戏工具（按主配置过滤建筑工具）+ 编码工具 `read` / `write` / `edit` / `bash`（Windows 为 `powershell`）+ `Restart`；所有工具同样带必填 `descriptions`。
- 项目规范（`AGENTS.md` / `CLAUDE.md` / `docs/CONVENTIONS.md`）每轮从 worktree 重新读取并注入 system 段；自我进化提示词只写模式特有契约（工具面、提交后重启、Token 预算、回滚通知、`state/bugs.jsonl`）。
- 会话、日志、截图与运行状态都在 worktree 内；`state/` 下的文件：
  - `supervisor.log`：supervisor 日志；
  - `bugs.jsonl`：崩溃/回滚/拒绝重启等记录（JSONL，`ts`/`source`/`text`）；
  - `restart-request`：`Restart` 工具写出的重启请求（内容为短提交号）；
  - `rollback-notice`：回滚通知（JSON：`at`/`from`/`to`/`reason`），下次启动由主进程读取一次后删除并作为第一条消息喂给模型；
  - `token-budget.json` / `token-budget-exhausted`：Token 用量与停机标记（预算跨重启保留）。

### 重启与回滚

- 每次改动必须提交后才能调用 `Restart`：工具先检查 worktree `git status --porcelain` 干净，再写 `state/restart-request`；工作区有未提交改动时直接拒绝并给出提交命令。supervisor 每秒轮询该文件，再次检查工作区干净后向子进程发 `SIGTERM`，子进程退出时按重启请求重启（成功重启清零崩溃计数）。
- 子进程**异常退出**（非 0 退出码或信号）时：
  1. 记录 `bugs.jsonl`；
  2. 回滚一个提交：给坏提交打 tag `self-bad-<时间戳>`（失败不影响回滚），`git reset --hard HEAD~1`；没有上一版可回滚时只记日志；
  3. 写 `rollback-notice`，下次启动让模型知道上一版没有生效，并提示不一定是代码问题，先查日志/git；
  4. 连续崩溃计数加一；达到 `--max-crashes`（默认 3）后停机；否则延迟 `--crash-delay-ms`（默认 3000ms）后重启。
- 子进程正常退出（退出码 0）或 Token 预算耗尽（停机标记存在，或 `token-budget.json` 中 `used >= limit` 且 `limit > 0`）时 supervisor 停机（退出码 0），不再重启；预算状态文件损坏/不可读/字段非法或 `exhausted` 与 used/limit 不一致时按 fail-closed 停机（退出码 1）并写 `bugs.jsonl`，不启动子进程、不触发回滚。
- 宿主**没有补丁门禁**：不限制 diff 大小或路径；由最终人工审查筛选。机制只负责崩了能退回能跑的版本。
- `Stop` 不影响 supervisor；生产进程不会被自我进化自动重启或合入。

### 人工采纳

```bash
node scripts/self/adopt.ts [--branch self/auto]
```

- 要求主工作区干净，且目标分支相对当前 HEAD 有新提交（否则明确退出）。
- 先打印 `git diff --stat` 与 `git log --oneline`，然后**直接执行** `git merge --ff-only <branch>`；脚本没有交互确认提示，需要先审查请单独运行 `git diff` / `git log` 或自行改造脚本。
- 只做 fast-forward；主分支与 `self/auto` 分叉时失败，需要手工 merge。合并后不会自动重启生产进程。

测试 `tests/self.test.ts` 覆盖编码工具、重启前置检查、回滚、回滚通知与自我进化提示词/环境；`scripts/self/adopt.ts` 是无导出的顶层脚本，没有独立单测。

## 验证清单

- [ ] `npm run check` 全绿
- [ ] 行为变化有测试
- [ ] 提交只做一件事，信息符合 `type(scope): 摘要`
