# 持久化建筑子模型会话与主模型审稿

## 意图

建筑子模型不再是一次性任务。每个子模型拥有稳定 Session ID 和持久化上下文；主模型可以查看完整审稿包，不满意时把具体意见打回同一个会话，子模型修改后重新交付。

## 目标

- 每个建筑子模型有独立 Session ID、蓝图 ID、交付 revision 和状态。
- 子模型会话使用 SQLite 持久化；每次运行结束关闭 Harness 与存储，按 ID 再打开时继续原对话。
- 保留显式 `finish` 工具交付：重新编译、SELFCHECK 通过后才算交付。
- 主模型新增完整审稿工具：重新编译、check、SELFCHECK、ASCII、六视角 PNG；支持追加任意 preview 参数做细节审查；模型支持图片时返回图片，否则返回完整 ASCII。
- 主模型新增 `SendToSubagent(sessionId, instructions)`，把审稿意见送回原子会话；子模型继续修改并提交下一 revision。
- 主模型新增 `AcceptBuild(sessionId)`；接受后才进入建议施工流程。
- 删除旧 `ReworkDesign` 路径，不留“新会话返工”的兼容分支。

## 非目标

- 不保存子模型进程常驻内存；idle 会话不占 Harness 内存。
- 不自动让主模型修改脚本；主模型只能审稿、打回、接受或施工。
- 不引入跨 bot 的全局子模型注册表；会话按 bot 隔离。
- 不把施工变成自动流程；`BuildAt` 仍是显式身体动作。

## 约束

- Node ≥22.18，TypeScript、pi-durable、Node SQLite。
- 会话目录：`bots/<name>/build/sessions/<sessionId>/meta.json` 与 `conversation.db`。
- 输出不截断；审稿图片仅在主模型声明支持图片输入时附加。
- 进程重启后，遗留 `running` 会话必须恢复为 `failed`，不能假装仍在运行。
- 同一会话同一时刻只允许一个运行任务。

## 方案

### 方案 A：常驻 Harness + MemoryStorage

不采用。语义简单，但空闲会话长期占用内存，进程退出即丢上下文。

### 方案 B：SQLite + 按需重开（采用）

会话元数据用原子 JSON 文件；对话与工具状态用 pi-durable SQLite。Architecture 只保留活动运行句柄，交付后关闭。主模型 SendToSubagent 时重新打开同一数据库，追加输入，继续原对话。

### 方案 C：集中式 SQLite 管理所有会话

不采用。单库便于全局查询，但会话生命周期、表前缀和并发关闭更复杂；每会话独立库更符合当前 bot 隔离边界。

## 生命周期

```text
DesignBuild
  → 创建 blueprint + session(running, revision 0)
  → 打开 conversation.db
  → 子模型设计并 finish
  → 写 blueprint meta + session(awaiting_review, revision 1)
  → 关闭 Harness / SQLite
  → design.done(sessionId, revision)

ReviewBuild(sessionId)
  → 主模型获得完整审稿包
  → AcceptBuild
     或 SendToSubagent(sessionId, instructions)
       → 同一 conversation.db 重开
       → 子模型 finish，revision +1
       → 重新审稿
```

## 工具面变化

删除：
- `ReworkDesign`

新增：
- `ReviewBuild(sessionId)`
- `SendToSubagent(sessionId, instructions)`
- `AcceptBuild(sessionId)`

保留并调整：
- `DesignBuild` 回执返回 sessionId。
- `CancelDesign` 参数改为 sessionId。
- `ListBlueprints` 同时显示 sessionId、状态、revision。
- `BuildAt` / `UndoBuild` 不变。

## 审稿包

`ReviewBuild` 返回一个 ToolOutcome：

- text：原始需求、会话/revision、编译结果、SELFCHECK 全量错误与警告、check JSON、完整 ASCII 侧影与平面图、图片路径。
- images：六视角 PNG；仅主模型支持图片输入时附加。

审稿不修改脚本语义，只重新编译当前 `script.js` 并刷新审稿产物。

## 验收

- 同一 Session ID 两次运行能读到第一次对话与工具记录。
- Architecture 重建后能列出旧会话；running 残留恢复为 failed。
- 打回使用同一 sessionId、blueprintId 和数据库，revision 递增。
- 主模型审稿包包含完整报告与图片/ASCII；不打回时子模型不会被修改。
- 工具面、提示词、测试、README 同步更新。
