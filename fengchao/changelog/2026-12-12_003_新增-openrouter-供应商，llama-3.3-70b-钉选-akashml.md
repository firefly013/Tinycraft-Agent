# 新增 OpenRouter 供应商，llama-3.3-70b 钉选 AkashML

- **变更时间**：2026-12-12 18:35
- **领域**：general
- **变更类型**：development
- **关联任务记录**：无（lite 交付，未生成 task-record）

## 变更概述

项目 Agent 工况需要缓存价可控的模型调用：从 OpenRouter 466 个模型中按用户五条件筛出 llama-3.3-70b（AkashML 缓存价 $0.10/M，3K 前缀实测命中 99.7%），以钉选+硬失败策略落地为项目第 4 个供应商。gpt-4o 系（区域 403）、qwen-plus（无隐式缓存）、Nova（无缓存）均被排除。

## 业务变化

本次没有稳定业务规则变化。

## 实现说明

src/agent/openrouter-provider.ts：本地 provider（pi-ai 内置 openrouter 目录无 openRouterRouting），白名单单模型，openRouterRouting={order:[akashml,parasail,deepinfra], allow_fallbacks:false}，cost=AkashML 实测口径（in 0.2/cacheRead 0.1/out 0.52 USD/M），ctx=131072/maxOutput=32768（pi-ai 内置目录的 maxTokens=16384 与 DeepInfra 定价是旧数据，不采用）。providers/openrouter.json 清单。tests/openrouter-provider.test.ts 2 个测试（工厂产出形状/钉选一致性/清单端到端/白名单拒绝）。scripts/render-public.ts PRIVATE_PATHS 收录两个新文件（沿用 siliconflow/opencode-go 私有供应商先例）。.env 追加 OPENROUTER_API_KEY（gitignored 不入库）。默认 MODEL_PROVIDER 仍为 opencode-go——切换是用户运行时决定（MODEL_PROVIDER=openrouter + MODEL_ID=meta-llama/llama-3.3-70b-instruct，或 bot.json 的 provider/model 字段）。

## 涉及文件

- src/agent/openrouter-provider.ts
- providers/openrouter.json
- tests/openrouter-provider.test.ts
- scripts/render-public.ts

## 验证

- npm run check：tsc --noEmit 通过 + 408/408 测试通过（含新增 2 个）；冒烟（一次性脚本，已删）：pi-ai 链路 2 个真实请求，totalFromProvider=true，账单组件与 AkashML 定价逐项吻合（cacheRead 3056×$0.1/M=$0.0003056 精确一致），钉选生效
