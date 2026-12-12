# 发布：labs → 公开仓库

> 完整开发流程（环境、自我进化、验证）见 [`DEVELOPMENT.md`](DEVELOPMENT.md)。本文只讲发布。

开发只在**私有仓库**（本仓库，labs）进行；公开仓库工作区（默认 `../tinycraft-agent`）只接收渲染结果。

## 规则

根目录 `AGENTS.md` 是与全局规则一致的公开文件，不列入私有路径，随渲染发布。

1. 私有内容只能放在两类位置：
   - **私有文件/目录**：`src/agent/self.ts`、`scripts/self/`、`tests/self.test.ts`、
     `src/agent/siliconflow-provider.ts`、`providers/siliconflow.json`、`providers/opencode-go.json`、
     `scripts/render-public.ts`、`scripts/sync-data.sh`、`.githooks/`、`.workbuddy/`、
     `docs/README.private.md`，
     以及本机凭据与运行数据 `.env`、`auth.json`、`bots/`、`state/`、`.fengchao/tmp/`；
   - **公共文件里的私有区**：用标记包起来，渲染时整段删除：

     ```ts
     ```

   标记外的代码会原样进入公开仓库，所以不要在标记外写"自我进化"、"Qwen"、"Restart"等字样。

2. 只有 `node_modules/`、`.env`、`auth.json`、`.DS_Store` 不入库；`bots/`、`state/` 等运行数据同步到私有仓的 `data` 分支，不进入主分支历史。

3. `docs/` 是开发文档：随渲染进入公开仓库，与代码一起维护。

清单以 `scripts/render-public.ts` 的 `PRIVATE_PATHS` 为准；两边必须一致。

## 数据分支（本机运行数据）

`bots/`、`state/` 是运行时产生的数据（`session.db`、日志、截图），不进主分支历史。
它们同步到私有仓的 `data` 分支：

```bash
scripts/sync-data.sh            # 重建唯一提交并 push -f origin data
scripts/sync-data.sh --dry-run  # 只预演，不推送
```

脚本每次在临时仓库里重新生成一个提交再强推，远端 `data` 分支永远只有最新一份，
二进制对象不会在历史里累积。恢复数据：`git fetch origin data && git checkout data`
（会覆盖工作区）。`data` 分支只存在于私有仓，永远不要推公开仓。

## Remotes 与安全网

- `origin` = 私有仓库（labs 推这里）；
- `public` = 公开仓库（只用来 fetch，不推）；其 push URL 设为 `no_push`；
- `.githooks/pre-push`（`core.hooksPath` 指向 `.githooks`）会拒绝把私有文件、