# 建筑系统设计（当前实现）

> 状态：实现完成。蓝图目录、mc-build 适配、规划器、命令/逐块执行器、撤销、持久子模型会话、主模型审稿与打回均已落地。
> `npm run smoke:build` 已在真实 1.21.4 服务器跑通「编译 → 命令施工 → 撤销 → 真实放置」；
> `npm run smoke:design` 用真实模型跑通「写脚本 → 编译 → 交卷 → 落盘蓝图」。

## 一句话

主模型负责派单、完整审稿、打回或接受；子模型按稳定 Session ID 持续修改；身体负责一键施工。

## 数据流

```text
主模型 ──DesignBuild(brief)──▶ 创建 blueprint + session(running, revision 0)
                                      │ 打开 conversation.db
                                      ▼
                              子模型写脚本 / build / preview / check / tutorial
                                      │ finish（重新编译 + SELFCHECK）
                                      ▼
                       session(awaiting_review, revision 1) + design.done
                                      │ 关闭 Harness 与 SQLite
主模型 ◀───────────────────────────────┘
  │
  ├─ ReviewBuild(sessionId)
  │    ├─ 不满意 → SendToSubagent(sessionId, instructions)
  │    │              → 同一 conversation.db 重开 → 子模型修改 → revision +1
  │    └─ 满意   → AcceptBuild(sessionId)
  │
  └─ BuildAt(blueprint, x, y, z)
       ├─ 有 op：/fill + /setblock
       └─ 没 op：逐块放置
```

## 持久会话

1. 每个子模型有独立 `sessionId`，与 `blueprintId` 分离。
2. 元数据：`bots/<name>/build/sessions/<sessionId>/meta.json`。
3. 对话与工具状态：同目录 `conversation.db`，使用 pi-durable SQLite。
4. 每次运行结束关闭 Harness 与 SQLite；主模型打回时重新打开同一数据库。
5. 状态：`running / awaiting_review / accepted / failed / cancelled`。
6. 每次成功交付 revision +1；失败不增加 revision。
7. 进程重启后，没有活动句柄的 `running` 会话恢复为 `failed`；重开 SQLite 时会先 abort 陈旧任务，清除持久化的 busy 状态。
8. 同一会话同一时刻只允许一个运行任务。

## 蓝图与产物

1. 蓝图是目录包：`script.js`、`plan.schem`、`meta.json`、六视图 PNG、ASCII。
2. 产物落在 `bots/<name>/build/blueprints/<id>/`，每个 bot 独立。
3. 蓝图 id = `slug + 4 位随机`；会话 id = `session- + 8 位随机`。
4. `meta.json` 记尺寸、方块数、材料、tags、`reusable`、MC 版本与时间。
5. 组件复用就是把小蓝图 `pasteSchem` 进新脚本。

## 子模型工具

- `writeScript` / `readScript`
- `runMcBuild`：允许 `tutorial / build / preview / check / assets`
- `viewImage`：仅模型支持图片输入时存在
- `listBlueprints`
- `finish`：内部重新编译并检查 SELFCHECK，失败继续改，成功才结束回合

不确定参数或 API 时，提示词要求先查 `mc-build tutorial`，不靠猜。

## 主模型工具（8 个）

1. `DesignBuild(brief, tags?)`：返回 sessionId 与 blueprintId。
2. `ReviewBuild(sessionId)`：完整审稿包。
3. `SendToSubagent(sessionId, instructions)`：打回同一会话。
4. `AcceptBuild(sessionId)`：接受当前 revision。
5. `BuildAt(blueprint, x, y, z, mode?)`：占身体锁。
6. `UndoBuild(blueprint)`：按快照还原。
7. `ListBlueprints(query?)`：列会话、revision、状态与蓝图摘要。
8. `CancelDesign(sessionId)`：只取消活动运行。

## 审稿包

`ReviewBuild` 重新编译当前脚本，返回：

- 原始需求、tags、材料、尺寸、方块数、palette
- SELFCHECK 全部错误与警告
- `check --json` 全量结果
- 完整 ASCII 侧影与平面图
- 六视角 PNG；仅主模型支持图片输入时附加
- 可选任意 `preview` 参数：裁剪、透视、自由相机、标尺、分组高亮、不连通高亮、ASCII

主模型不写脚本。不满意只能打回；满意后接受，再施工。

## 取消与并发

- `Stop` 只管身体锁，不取消子模型会话。
- 多个会话可以并发，各自独立数据库。
- 同一会话运行中拒绝再次打回。
- 取消只影响活动运行；持久 meta 保留失败/取消记录。

## 执行器

1. 默认按权限自动选：有 op 走命令，没 op 走逐块放置；`mode` 可强制。
2. 命令执行器每 10 条一批，`replace` 语义幂等，前后 forceload。
3. 命令被拒绝立即停，回报已发数量与错误原文。
4. 逐块执行器按块上报检查点；续做前核对世界。
5. 材料不足停止；单块失败跳过，连续 10 块失败整体停。
6. 施工前记录现场快照，`UndoBuild` 按相同模式还原。
7. MC 版本由配置或握手结果显式传给 mc-build。

## 模块

| 文件 | 职责 |
|---|---|
| `src/agent/blueprints.ts` | 蓝图目录、meta、slug、检索 |
| `src/agent/build_sessions.ts` | 持久会话 meta、SQLite 路径、重启恢复 |
| `src/agent/architect.ts` | 会话生命周期、并发、取消、revision、事件 |
| `src/agent/design_session.ts` | 子模型 Harness、SQLite、窄工具、finish |
| `src/agent/build_review.ts` | 主模型完整审稿包 |
| `src/body/mcbuild.ts` | mc-build CLI 适配 |
| `src/body/build_planner.ts` | 纯函数建造计划 |
| `src/body/build.ts` | 命令/逐块执行、UndoBuild |
| `src/body/place_bot.ts` | mineflayer 放置适配 |
| `src/body/undo.ts` | 施工前快照 |
| `src/body/catalog.ts` / `src/prompts.ts` | 8 个建筑工具与工作流 |

## 不变式

1. 子模型运行不占身体锁；`Stop` 不影响它们。
2. 同一 Session ID 只有一个活动运行。
3. 交付必须显式 `finish` 且 SELFCHECK 通过。
4. 主模型不直接修改脚本，只能审稿、打回、接受或施工。
5. 施工占身体锁，可被反射抢占，续做前核对世界。
6. 所有命令/步骤都从蓝图推导，不在执行器里临时改设计。
7. 会话关闭后上下文仍可从 SQLite 恢复。

## 测试分层

- 会话存储：meta、原子写、重启恢复。
- 子模型：假模型 + 真实 SQLite，验证跨运行上下文。
- Architecture：假会话验证 revision、打回、接受、取消、并发。
- 审稿：假 mc-build + 真文件，验证报告、ASCII、图片与失败路径。
- 执行器：假 bot 验证命令、逐块、检查点、撤销。
- 端到端：`npm run smoke:build` / `npm run smoke:design`，真实服务器与真实模型。
- 会话恢复冒烟：`SMOKE_SESSION_ID=<id> npm run smoke:design`，同一真实会话继续交付。
