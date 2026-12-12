# mc-build 零截断实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** mc-build 完整返回脚本输出、诊断、校验错误、自检簇、分组与施工计划，不再折叠或降采样丢失细节。

**Architecture:** 删除收集器和格式化层的条数/字符上限；计数直接来自全量数组；ASCII 以自然尺寸输出；保留协议与资源限制为显式错误。

**Tech Stack:** Node.js、JavaScript ES modules、canvas、minecraft-data、node:test。

**Spec:** `docs/superpowers/specs/2026-11-28-zero-silent-truncation.md`

## Global Constraints

- 不修改依赖包。
- 命令 256 字符、NBT 字符串长度、脚本超时、体素/网格/地形资源上限保留为显式错误。
- 删除旧上限常量、旧选项、旧测试，不留兼容层。

## Review Focus

- 超过 200 个非法状态时，总数与明细都完整。
- 超过 6 个异常簇时，所有簇完整返回。
- 超过 30 组与 10 条命令时，人类可读输出也完整。
- 等距 ASCII 不再按 72×40 降采样；图例与材料符号不折叠。
- 大场景不再默认跳过 ASCII 或减少视角。

---

### Task 1: console、诊断与粘贴审计全量

**Files:**
- Modify: `src/jsrun.mjs`
- Modify: `src/voxelbuilder.mjs`
- Test: `test/voxelbuilder.test.mjs`

**Interfaces:**
- Produces: `stats.console` 保留全部调用；每个参数值不截断；删除 `consoleDropped`。
- Produces: `builder.diagnostics` 保留全部诊断；`_diagLimit` 删除。
- Produces: `stats.paste.blockedSamples` 与错误消息保留全部失败坐标。

- [x] 改写测试：30 条 console 全保留，3000 字符参数完整。
- [x] 改写测试：200 条诊断全保留。
- [x] 写测试：25 个粘贴失败坐标全部返回。
- [x] 运行测试，确认旧上限失败。
- [x] 删除 console/诊断/样本上限。
- [x] 运行 `npm test`。

### Task 2: 校验、自检与 CLI 全量

**Files:**
- Modify: `src/validate.mjs`
- Modify: `src/selfcheck.mjs`
- Modify: `src/cli.mjs`
- Test: `test/selfcheck.test.mjs`
- Test: `test/schem.test.mjs`
- Test: `test/emit.test.mjs`

**Interfaces:**
- Produces: 校验错误数组全量；`truncated` 恒为 false。
- Produces: 自检每类异常簇全量；非法状态、材料、类别全量。
- Produces: `check --json.invalidCount` 等于真实错误数；CLI 打印全部错误、组、命令与建议。

- [x] 写测试：205 个非法状态全部返回，计数为 205。
- [x] 写测试：7 个异常簇全部返回。
- [x] 写测试：31 组分组报告全部输出；12 条 emit 命令全部输出。
- [x] 运行测试，确认旧上限失败。
- [x] 删除 200/20/10/6/5/4/3/30/8 等报告上限。
- [x] 修正错误总数使用全量计数。
- [x] 运行 `npm test`。

### Task 3: ASCII 与 PNG 完整细节

**Files:**
- Modify: `src/render.mjs`
- Modify: `src/selfcheck.mjs`
- Modify: `src/cli.mjs`
- Test: `test/render.test.mjs`
- Test: `test/selfcheck.test.mjs`

**Interfaces:**
- Produces: 等距 ASCII 以自然尺寸输出，不按宽度/高度降采样；图例完整；材料符号唯一。
- Produces: 大场景始终输出 ASCII 与默认六视角。
- Produces: PNG 删除 8000 像素硬上限；自动取景仍可等比缩放完整几何。

- [x] 写测试：宽 100 格的等距 ASCII 宽度超过旧 72 列上限且保留完整轮廓。
- [x] 写测试：材料种类超过符号池时符号仍唯一。
- [x] 写测试：大场景不产生 `ascii-skipped`，默认视角仍为 6。
- [x] 运行测试，确认旧降采样失败。
- [x] 删除 ASCII 尺寸/图例/符号折叠与大场景跳过。
- [x] 删除 PNG 8000 像素硬上限。
- [x] 运行 `npm test`。

### Task 4: 类型检查、文档与提交

**Files:**
- Create: `jsconfig.json`
- Modify: `package.json`
- Modify: `README.md`

**Interfaces:**
- Produces: `npm run typecheck` 在干净安装中可执行并检查源码。

- [x] 写最小 `jsconfig.json`，启用 allowJs/checkJs/noEmit。
- [x] 将 TypeScript 加入 devDependencies 并生成 package-lock。
- [x] 删除 README 中“回执有上限/大场景跳过”等描述。
- [x] 运行 `npm test` 与 `npm run typecheck`。
- [x] 提交并推送 mc-build。
