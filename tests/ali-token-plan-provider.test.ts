/** 阿里 Token Plan 供应商定义：模型元数据、清单加载与白名单。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { imageLimits } from '@earendil-works/pi-durable/tools';
import { loadProvider, openProvider } from '../src/agent/config.ts';
import {
  ALI_TOKEN_PLAN_BASE_URL,
  ALI_TOKEN_PLAN_MODEL,
  ALI_TOKEN_PLAN_PROVIDER_ID,
  aliTokenPlanProvider,
} from '../src/agent/ali-token-plan-provider.ts';

test('aliTokenPlanProvider：产出 ali-token-plan id 与 DeepSeek-V4.1-Flash-1214 模型定义', () => {
  const provider = aliTokenPlanProvider();
  assert.equal(provider.id, ALI_TOKEN_PLAN_PROVIDER_ID);
  const models = provider.getModels();
  assert.equal(models.length, 1);
  const model = models[0];
  assert.equal(model.id, ALI_TOKEN_PLAN_MODEL);
  assert.equal(model.provider, ALI_TOKEN_PLAN_PROVIDER_ID);
  assert.equal(model.baseUrl, ALI_TOKEN_PLAN_BASE_URL);
  assert.equal(model.contextWindow, 1_000_000);
  assert.equal(model.maxTokens, 384_000);
  assert.deepEqual([...model.input], ['text', 'image']);
  assert.equal(model.reasoning, true);
  assert.equal(model.compat?.thinkingFormat, 'qwen');
  assert.equal(model.thinkingLevelMap?.low, 'low');
  assert.equal(model.thinkingLevelMap?.off, null);
});

test('aliTokenPlanProvider：图片不缩小/不重编码，上游 imageLimits 不回退到 2000 上限', () => {
  const provider = aliTokenPlanProvider();
  const model = provider.getModels()[0];
  assert.ok(model != null);
  assert.deepEqual(model.inputLimits?.images?.resize, {
    maxWidth: Number.MAX_SAFE_INTEGER,
    maxHeight: Number.MAX_SAFE_INTEGER,
    maxBytes: Number.MAX_SAFE_INTEGER,
  });
  assert.equal(Object.hasOwn(model.inputLimits?.images?.resize ?? {}, 'jpegQuality'), false);
  assert.deepEqual(imageLimits(model), {
    maxWidth: Number.MAX_SAFE_INTEGER,
    maxHeight: Number.MAX_SAFE_INTEGER,
    maxBytes: Number.MAX_SAFE_INTEGER,
  });
});

test('providers/ali-token-plan.json：清单加载，模型经 openProvider 端到端可用', async () => {
  const root = process.cwd();
  const config = loadProvider(root, 'ali-token-plan');
  assert.equal(config.id, ALI_TOKEN_PLAN_PROVIDER_ID);
  assert.equal(config.defaultModel, ALI_TOKEN_PLAN_MODEL);
  assert.ok(config.models?.includes(ALI_TOKEN_PLAN_MODEL));
  const opened = await openProvider(config, ALI_TOKEN_PLAN_PROVIDER_ID, root);
  assert.equal(opened.providerId, ALI_TOKEN_PLAN_PROVIDER_ID);
  const model = opened.models.getModel(ALI_TOKEN_PLAN_PROVIDER_ID, ALI_TOKEN_PLAN_MODEL);
  assert.ok(model != null);
  assert.equal(opened.models.getModel(ALI_TOKEN_PLAN_PROVIDER_ID, 'deepseek-v4.1-flash'), undefined);
});
