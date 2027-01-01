/** 硅基流动供应商定义：模型元数据、图片输入模态、清单加载与免费模型白名单。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { imageLimits } from '@earendil-works/pi-durable/tools';
import { loadProvider, openProvider } from '../src/agent/config.ts';
import {
  SILICONFLOW_BASE_URL,
  SILICONFLOW_FREE_MODEL,
  SILICONFLOW_PROVIDER_ID,
  assertFreeModel,
  siliconflowProvider,
} from '../src/agent/siliconflow-provider.ts';

/** 临时设置/清除环境变量，结束后恢复原值，避免测试受宿主环境或互相污染。 */
async function withEnv<T>(vars: Record<string, string | undefined>, run: () => T | Promise<T>): Promise<T> {
  const saved = new Map<string, string | undefined>();
  for (const [name, value] of Object.entries(vars)) {
    saved.set(name, process.env[name]);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try {
    return await run();
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

const DEFAULT_ENV = {
  SILICONFLOW_MODEL: undefined,
  SILICONFLOW_CONTEXT: undefined,
  SILICONFLOW_MAX_TOKENS: undefined,
};

test('siliconflowProvider：产出 siliconflow id 与 Qwen/Qwen3.5-4B 视觉模型定义', async () => {
  await withEnv(DEFAULT_ENV, () => {
    const provider = siliconflowProvider();
    assert.equal(provider.id, SILICONFLOW_PROVIDER_ID);
    const models = provider.getModels();
    assert.equal(models.length, 1);
    const model = models[0];
    assert.equal(model.id, SILICONFLOW_FREE_MODEL);
    assert.equal(model.provider, SILICONFLOW_PROVIDER_ID);
    assert.equal(model.baseUrl, SILICONFLOW_BASE_URL);
    assert.equal(model.contextWindow, 32_768);
    assert.equal(model.maxTokens, 2_048);
    assert.deepEqual([...model.input], ['text', 'image']);
    assert.equal(model.reasoning, true);
    assert.equal(model.compat?.thinkingFormat, 'qwen');
  });
});

test('siliconflowProvider：图片不缩小/不重编码，上游 imageLimits 不回退到 2000 上限', async () => {
  await withEnv(DEFAULT_ENV, () => {
    const provider = siliconflowProvider();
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
});

test('providers/siliconflow.json：清单加载，模型经 openProvider 端到端可用', async () => {
  await withEnv(DEFAULT_ENV, async () => {
    const root = process.cwd();
    const config = loadProvider(root, 'siliconflow');
    assert.equal(config.id, SILICONFLOW_PROVIDER_ID);
    assert.equal(config.defaultModel, SILICONFLOW_FREE_MODEL);
    assert.ok(config.models?.includes(SILICONFLOW_FREE_MODEL));
    const opened = await openProvider(config, SILICONFLOW_PROVIDER_ID, root);
    assert.equal(opened.providerId, SILICONFLOW_PROVIDER_ID);
    const model = opened.models.getModel(SILICONFLOW_PROVIDER_ID, SILICONFLOW_FREE_MODEL);
    assert.ok(model != null);
    assert.deepEqual([...model.input], ['text', 'image']);
    assert.equal(opened.models.getModel(SILICONFLOW_PROVIDER_ID, 'Qwen/Qwen3-8B'), undefined);
  });
});

test('siliconflowProvider：非免费模型被白名单拒绝启动', async () => {
  await withEnv({ SILICONFLOW_MODEL: 'Qwen/Qwen3-8B' }, () => {
    assert.throws(() => siliconflowProvider(), /只用免费模型/);
  });
  assert.doesNotThrow(() => assertFreeModel(SILICONFLOW_FREE_MODEL));
  assert.throws(() => assertFreeModel('Qwen/Qwen3-8B'), /只用免费模型/);
});
