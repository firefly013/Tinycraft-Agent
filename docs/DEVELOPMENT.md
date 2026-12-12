# 开发流程

> 本仓库是私有开发仓。日常改动在 `master`；自我进化在 `self/auto` 分支的独立 worktree；公开仓只接收 `scripts/render-public.ts` 的渲染结果。

本文只写**实际存在的入口与行为**。编码规范见 [`CONVENTIONS.md`](CONVENTIONS.md)，发布细则见 [`PUBLISH.md`](PUBLISH.md)。

## 仓库与分支

| 位置                                      | 职责                                                                       |
| ----------------------------------------- | -------------------------------------------------------------------------- |
| 本仓库（`origin`，私有）                  | 唯一开发地。`master` 是主线，`docs/` 是开发文档                            |
| `self/auto` 分支                          | 自我进化产物。由 `scripts/self/supervisor.ts` 在独立 worktree 里创建与提交 |
| 公开仓工作区（默认 `../tinycraft-agent`） | 只接收渲染结果；不在这里写代码                                             |
| `mc-build`（独立仓库）                    | 建筑脚本编译器，通过 CLI 被本仓库调用；按自己的流程提交                    |

公开仓的默认路径是 `../tinycraft-agent`（小写）。Linux 区分大小写，目录名必须是这个才能用默认参数。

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

### 本地配置（都不进仓库）

- `.env`（gitignore）：供应商 key、模型与 MC 连接。环境变量优先于文件。
  - `OPENCODE_API_KEY`、`MODEL_PROVIDER=opencode-go`、`MODEL_ID=deepseek-v4.1-flash`
  - `MC_HOST` / `MC_PORT` / `MC_USERNAME`
- `providers/<id>.json`：一个供应商一个文件，`module` 指向 `pi-ai` 的 provider 或仓库内代码。
- `bots/<name>/bot.json`（不进主分支）：这个 Bot 引用哪个 provider/model、MC 连接、vision/combat 等。
  运行数据（`bots/`、`state/`）用 `scripts/sync-data.sh` 同步到私有仓 `data` 分支，只保留最新一份。

运行：`npm start`。真机冒烟需要开放局域网端口的 Minecraft 世界。

## 日常开发

1. 在 `master` 上 `npm run check` 确认基线是绿的。
2. 按 [`CONVENTIONS.md`](CONVENTIONS.md) 的对照表定位改动层，读该层头注释。
3. 行为变化必须带一个能复现它的测试；bug 先写旧代码上会红的测试。
4. `npm run check` 全绿后提交；提交信息写成 `type(scope): 中文摘要`。
5. `git push origin master`（只推私有仓）。

不要直接改公开仓工作区——它的内容由渲染生成。

## 自我进化（可选）

自我进化让机器人修改它自己运行的代码。它跑在一个独立 worktree 里：

```bash
node scripts/self/supervisor.ts
```

- 首次会创建 `../tinycraft-labs-self`（分支 `self/auto`），之后启动 Bot（带 `SELF_TOOLS=1`）。
- 崩溃回滚、连续崩溃停机、重启请求都由 supervisor 处理；**不自动把改动合入主分支**。
- 每次改动必须提交后才能 `Restart`；工作区有未提交改动时 `Restart` 会拒绝。

人工审查后采纳：

```bash
node scripts/self/adopt.ts
# 打出 self/auto 相对当前分支的 diff 与提交日志，确认后 git merge --ff-only self/auto
# 可选 -- --branch=<分支名>
```

`adopt` 只做 fast-forward；主分支与 `self/auto` 分叉时会失败，需要手工 merge。合并后不会自动重启生产进程。

自我进化的私有边界见下一节；`scripts/self/`、`src/agent/self.ts`、`tests/self.test.ts` 不进入公开仓。

## 发布到公开仓

开发只在私有仓进行，公开仓只接收渲染结果：

```bash
npm run check
node scripts/render-public.ts        # 默认目标 ../tinycraft-agent
```

- `--force`：目标工作区不干净时覆盖；
- `--no-check`：跳过目标仓的 `npm run check`。


标记外会原样公开。`docs/` 作为开发文档随渲染发布。

## 安全网
