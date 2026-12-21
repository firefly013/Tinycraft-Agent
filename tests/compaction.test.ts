/** 上下文压缩：按模型窗口推导参数，摘要源不截断工具结果，失败明确拒绝。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { fauxAssistantMessage, fauxProvider, fauxThinking, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { createModels } from '@earendil-works/pi-ai/models';
import type { Message } from '@earendil-works/pi-ai';
import {
  createCompactionSummaryHook,
  resolveCompactionSettings,
  serializeCompactionMessages,
} from '../src/agent/compaction.ts';

test('压缩参数：100 万窗口按比例推导，触发阈值与摘要上限合理', () => {
  const settings = resolveCompactionSettings(1_000_000, {});
  assert.deepEqual(settings, {
    enabled: true,
    reserveTokens: 80_000,
    keepRecentTokens: 100_000,
    backgroundTokens: 0,
  });
});

test('压缩参数：32768 窗口回退到最小保留空间与最小近期 tokens', () => {
  const settings = resolveCompactionSettings(32_768, {});
  assert.deepEqual(settings, {
    enabled: true,
    reserveTokens: 4_096,
    keepRecentTokens: 8_000,
    backgroundTokens: 0,
  });
});

test('压缩参数：未知窗口使用默认下限；环境变量覆盖；COMPACT=off 关闭', () => {
  assert.deepEqual(resolveCompactionSettings(undefined, {}), {
    enabled: true,
    reserveTokens: 4_096,
    keepRecentTokens: 8_000,
    backgroundTokens: 0,
  });
  assert.deepEqual(
    resolveCompactionSettings(1_000_000, {
      COMPACT_RESERVE_TOKENS: '1234',
      COMPACT_KEEP_RECENT_TOKENS: '5678',
      COMPACT_BACKGROUND_TOKENS: '90',
    }),
    { enabled: true, reserveTokens: 1234, keepRecentTokens: 5678, backgroundTokens: 90 },
  );
  assert.deepEqual(resolveCompactionSettings(1_000_000, { COMPACT: 'off' }), { enabled: false });
});

test('摘要源序列化：长工具结果全文保留，工具调用参数保留，思考与图片省略', () => {
  const long = `${'A'.repeat(4_990)}TAIL-END`;
  const messages: Message[] = [
    {
      role: 'user',
      content: [
        { type: 'text', text: '看看这个' },
        { type: 'image', data: 'QUJD', mimeType: 'image/jpeg' },
      ],
      timestamp: 1,
    },
    {
      role: 'assistant',
      content: [fauxThinking('内部思考'), { type: 'text', text: '我查一下' }, fauxToolCall('read', { path: 'a.ts' })],
      api: 'faux',
      provider: 'faux',
      model: 'm',
      usage: {
        input: 1,
        output: 1,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 2,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: 'toolUse',
      timestamp: 2,
    },
    {
      role: 'toolResult',
      toolCallId: 'c1',
      toolName: 'read',
      content: [{ type: 'text', text: long }],
      isError: false,
      timestamp: 3,
    },
  ];
  const text = serializeCompactionMessages(messages);
  assert.ok(text.includes('看看这个'));
  assert.ok(text.includes('我查一下'));
  assert.ok(text.includes('read(path="a.ts")'));
  assert.ok(text.includes(long), '5000 字符的工具结果必须完整保留');
  assert.ok(text.includes('TAIL-END'));
  assert.ok(!text.includes('内部思考'), '思考内容不进摘要源');
  assert.ok(!text.includes('QUJD'), '图片数据不进摘要源');
});

test('摘要钩子：干净文本回复返回摘要；失败返回拒绝并报告，不回落内置摘要', async () => {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const model = faux.getModel();
  const errors: string[] = [];
  const hook = createCompactionSummaryHook({
    models,
    model: { provider: 'faux', modelId: model.id },
    reserveTokens: 4096,
    onError: (error) => errors.push(error.message),
  });
  const handlers = hook.handlers as {
    beforeCompact: (
      compaction: {
        reason: 'auto';
        entries: readonly unknown[];
        messages: readonly Message[];
        firstKept: number;
      },
      api: { models: typeof models },
      context: { conversationId: number },
    ) => Promise<unknown>;
  };
  const compact = {
    reason: 'auto' as const,
    entries: [],
    messages: [{ role: 'user', content: '历史', timestamp: 1 }] as Message[],
    firstKept: 1,
  };
  const api = { models };
  const context = { conversationId: 1 };

  faux.setResponses([fauxAssistantMessage('## Goal\n继续游戏')]);
  assert.deepEqual(await handlers.beforeCompact(compact, api, context as never), {
    kind: 'summary',
    summary: '## Goal\n继续游戏',
  });

  faux.setResponses([fauxAssistantMessage('半截摘要', { stopReason: 'length' })]);
  assert.deepEqual(await handlers.beforeCompact(compact, api, context as never), { kind: 'decline' });

  faux.setResponses([fauxAssistantMessage('', { stopReason: 'error', errorMessage: 'boom' })]);
  assert.deepEqual(await handlers.beforeCompact(compact, api, context as never), { kind: 'decline' });

  faux.setResponses([fauxAssistantMessage([fauxToolCall('bash', { command: 'x' })], { stopReason: 'toolUse' })]);
  assert.deepEqual(await handlers.beforeCompact(compact, api, context as never), { kind: 'decline' });

  assert.equal(errors.length, 3);
  assert.match(errors[0] ?? '', /token limit|length|上限|不完整/);
  assert.match(errors[1] ?? '', /boom|失败|error/);
  assert.match(errors[2] ?? '', /tool|工具/);
});

test('摘要钩子：传入运行中止信号；onError 抛错也不会让钩子抛错回落内置摘要', async () => {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const model = faux.getModel();
  const compact = {
    reason: 'auto' as const,
    entries: [],
    messages: [{ role: 'user', content: '历史', timestamp: 1 }] as Message[],
    firstKept: 1,
  };
  const ctrl = new AbortController();
  let seenSignal: AbortSignal | undefined;
  const hook = createCompactionSummaryHook({
    models,
    model: { provider: 'faux', modelId: model.id },
    reserveTokens: 4096,
  });
  const handlers = hook.handlers as {
    beforeCompact: (compaction: typeof compact, api: unknown, context: unknown) => Promise<unknown>;
  };
  const api = {
    conversationId: 1,
    signal: ctrl.signal,
    models: {
      getModel: () => models.getModel('faux', model.id),
      completeSimple: async (_model: unknown, _ctx: unknown, opts?: { signal?: AbortSignal }) => {
        seenSignal = opts?.signal;
        return fauxAssistantMessage('摘要');
      },
    },
  };
  assert.deepEqual(await handlers.beforeCompact(compact, api, {}), { kind: 'summary', summary: '摘要' });
  assert.equal(seenSignal, ctrl.signal);

  const hook2 = createCompactionSummaryHook({
    models,
    model: { provider: 'faux', modelId: model.id },
    reserveTokens: 4096,
    onError: () => {
      throw new Error('logger boom');
    },
  });
  const handlers2 = hook2.handlers as typeof handlers;
  const api2 = {
    conversationId: 1,
    signal: ctrl.signal,
    models: {
      getModel: () => models.getModel('faux', model.id),
      completeSimple: async () => fauxAssistantMessage('半截', { stopReason: 'length' }),
    },
  };
  assert.deepEqual(await handlers2.beforeCompact(compact, api2, {}), { kind: 'decline' });
});
