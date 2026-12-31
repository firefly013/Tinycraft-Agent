/** 上下文压缩：按窗口推导/显式配置阈值，摘要源保留思考与完整图片块，失败明确拒绝。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { fauxAssistantMessage, fauxProvider, fauxThinking, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { createModels } from '@earendil-works/pi-ai/models';
import type { Message } from '@earendil-works/pi-ai';
import {
  buildCompactionSource,
  createCompactionSummaryHook,
  resolveCompactionSettings,
  serializeCompactionMessages,
} from '../src/agent/compaction.ts';
import type { CompactionEnv } from '../src/agent/compaction.ts';

test('压缩参数：未配置环境变量时按 contextWindow 推导，小窗口也能得到有效阈值', () => {
  assert.deepEqual(resolveCompactionSettings(1_000_000, {}), {
    enabled: true,
    reserveTokens: 125_000,
    keepRecentTokens: 750_000,
    backgroundTokens: 125_000,
  });
  assert.deepEqual(resolveCompactionSettings(32_000, {}), {
    enabled: true,
    reserveTokens: 4_000,
    keepRecentTokens: 24_000,
    backgroundTokens: 4_000,
  });
  const small = resolveCompactionSettings(1_000, {});
  assert.deepEqual(small, { enabled: true, reserveTokens: 125, keepRecentTokens: 750, backgroundTokens: 125 });
  assert.ok((small.reserveTokens ?? 0) < 1_000, '预留不超过窗口');
  assert.ok((small.keepRecentTokens ?? 0) < 1_000 - (small.reserveTokens ?? 0), '保留最近小于触发线，保证可切分');
  assert.ok((small.backgroundTokens ?? 0) <= 1_000 - (small.reserveTokens ?? 0), '后台提前量不超过触发线');
  assert.deepEqual(resolveCompactionSettings(8, {}), {
    enabled: true,
    reserveTokens: 1,
    keepRecentTokens: 6,
    backgroundTokens: 1,
  });
});

test('压缩参数：显式环境变量逐项覆盖，全部显式时不依赖窗口；COMPACT=off 关闭', () => {
  assert.deepEqual(
    resolveCompactionSettings(1_000_000, {
      COMPACT_RESERVE_TOKENS: '1234',
      COMPACT_KEEP_RECENT_TOKENS: ' 5678 ',
      COMPACT_BACKGROUND_TOKENS: '0',
    }),
    { enabled: true, reserveTokens: 1234, keepRecentTokens: 5678, backgroundTokens: 0 },
  );
  assert.deepEqual(resolveCompactionSettings(1_000_000, { COMPACT_RESERVE_TOKENS: '1234' }), {
    enabled: true,
    reserveTokens: 1234,
    keepRecentTokens: 750_000,
    backgroundTokens: 125_000,
  });
  assert.deepEqual(
    resolveCompactionSettings(undefined, {
      COMPACT_RESERVE_TOKENS: '10',
      COMPACT_KEEP_RECENT_TOKENS: '20',
      COMPACT_BACKGROUND_TOKENS: '30',
    }),
    { enabled: true, reserveTokens: 10, keepRecentTokens: 20, backgroundTokens: 30 },
  );
  assert.deepEqual(resolveCompactionSettings(1_000_000, { COMPACT: 'off' }), { enabled: false });
  assert.deepEqual(resolveCompactionSettings(undefined, { COMPACT: 'off' }), { enabled: false });
  assert.deepEqual(resolveCompactionSettings(128_000, { COMPACT: 'on' }), {
    enabled: true,
    reserveTokens: 16_000,
    keepRecentTokens: 96_000,
    backgroundTokens: 16_000,
  });
  assert.deepEqual(resolveCompactionSettings(128_000, { COMPACT: '' }), {
    enabled: true,
    reserveTokens: 16_000,
    keepRecentTokens: 96_000,
    backgroundTokens: 16_000,
  });
});

test('压缩参数：窗口缺失/非法/过小显式报错；非法 COMPACT/COMPACT_*_TOKENS 不静默回退', () => {
  for (const badWindow of [undefined, null, 0, -1, Number.NaN, 1.5]) {
    assert.throws(
      () => resolveCompactionSettings(badWindow, {}),
      (error: unknown) => error instanceof RangeError && /contextWindow/.test(error.message),
      `应拒绝 contextWindow=${String(badWindow)}`,
    );
  }
  assert.throws(
    () => resolveCompactionSettings(7, {}),
    (error: unknown) => error instanceof RangeError && /过小/.test(error.message),
  );
  assert.throws(
    () => resolveCompactionSettings(1_000_000, { COMPACT: 'maybe' }),
    (error: unknown) => error instanceof RangeError && /COMPACT/.test(error.message),
  );
  const cases: Array<[string, CompactionEnv]> = [
    ['COMPACT_RESERVE_TOKENS', { COMPACT_RESERVE_TOKENS: 'abc' }],
    ['COMPACT_RESERVE_TOKENS', { COMPACT_RESERVE_TOKENS: '-1' }],
    ['COMPACT_KEEP_RECENT_TOKENS', { COMPACT_KEEP_RECENT_TOKENS: '1.5' }],
    ['COMPACT_KEEP_RECENT_TOKENS', { COMPACT_KEEP_RECENT_TOKENS: 'NaN' }],
    ['COMPACT_BACKGROUND_TOKENS', { COMPACT_BACKGROUND_TOKENS: 'Infinity' }],
    ['COMPACT_BACKGROUND_TOKENS', { COMPACT_BACKGROUND_TOKENS: '1e3' }],
    ['COMPACT_BACKGROUND_TOKENS', { COMPACT_BACKGROUND_TOKENS: '9007199254740992' }],
  ];
  for (const [name, env] of cases) {
    assert.throws(
      () => resolveCompactionSettings(1_000_000, env),
      (error: unknown) =>
        error instanceof RangeError && error.message.includes(name) && error.message.includes('非负整数'),
      `${name}=${Object.values(env)[0]}`,
    );
  }
  assert.throws(
    () => resolveCompactionSettings(1_000_000, { COMPACT: 'off', COMPACT_RESERVE_TOKENS: 'abc' }),
    (error: unknown) => error instanceof RangeError && error.message.includes('COMPACT_RESERVE_TOKENS'),
    '关闭压缩时非法阈值仍显式报错',
  );
});

test('摘要源：长工具结果/思考全文保留，图片像素块按原顺序完整收集（不是只留元数据）', () => {
  const long = `${'A'.repeat(4_990)}TAIL-END`;
  const longThinking = `${'想'.repeat(500)}THINKING-END`;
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
      content: [fauxThinking(longThinking), { type: 'text', text: '我查一下' }, fauxToolCall('read', { path: 'a.ts' })],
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
      content: [
        { type: 'text', text: long },
        { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
      ],
      isError: false,
      timestamp: 3,
    },
    {
      role: 'toolResult',
      toolCallId: 'c2',
      toolName: 'viewImage',
      content: [{ type: 'image', data: 'AAAA', mimeType: 'image/png' }],
      isError: false,
      timestamp: 4,
    },
  ];
  const source = buildCompactionSource(messages);
  const text = serializeCompactionMessages(messages);
  assert.equal(text, source.text);
  assert.match(text, /\[User\]: 看看这个\n\[Image #1: image\/jpeg, 4 base64 chars\]/);
  assert.ok(text.includes(longThinking), '思考文本必须完整保留');
  assert.ok(text.includes('THINKING-END'));
  assert.ok(text.includes('[Assistant thinking]: '));
  assert.ok(text.includes('我查一下'));
  assert.ok(text.includes('read(path="a.ts")'));
  assert.ok(text.includes(long), '5000 字符的工具结果必须完整保留');
  assert.ok(text.includes('TAIL-END'));
  assert.ok(text.includes(`[Tool result]: ${long}\n[Image #2: image/png, 12 base64 chars]`));
  assert.ok(text.includes('[Tool result]: [Image #3: image/png, 4 base64 chars]'));
  assert.deepEqual(source.images, [
    { type: 'image', data: 'QUJD', mimeType: 'image/jpeg' },
    { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
    { type: 'image', data: 'AAAA', mimeType: 'image/png' },
  ]);
});

test('摘要源序列化：redacted 思考保留存在标记', () => {
  const messages: Message[] = [
    fauxAssistantMessage([
      { type: 'thinking', thinking: '', redacted: true },
      { type: 'text', text: '答复' },
    ]),
  ];
  const text = serializeCompactionMessages(messages);
  assert.ok(text.includes('[Assistant thinking]: [redacted thinking]'));
  assert.ok(text.includes('答复'));
});

test('摘要钩子：干净文本回复返回摘要并触发 onCompact；失败返回拒绝并报告，不触发 onCompact', async () => {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const model = faux.getModel();
  const errors: string[] = [];
  const compactions: unknown[] = [];
  const hook = createCompactionSummaryHook({
    models,
    model: { provider: 'faux', modelId: model.id },
    onError: (error) => errors.push(error.message),
    onCompact: (observation) => compactions.push(observation),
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
  assert.deepEqual(compactions, [{ reason: 'auto', entriesReplaced: 0, messagesSummarized: 1, firstKept: 1 }]);

  faux.setResponses([fauxAssistantMessage('半截摘要', { stopReason: 'length' })]);
  assert.deepEqual(await handlers.beforeCompact(compact, api, context as never), { kind: 'decline' });

  faux.setResponses([fauxAssistantMessage('', { stopReason: 'error', errorMessage: 'boom' })]);
  assert.deepEqual(await handlers.beforeCompact(compact, api, context as never), { kind: 'decline' });

  faux.setResponses([fauxAssistantMessage([fauxToolCall('bash', { command: 'x' })], { stopReason: 'toolUse' })]);
  assert.deepEqual(await handlers.beforeCompact(compact, api, context as never), { kind: 'decline' });

  faux.setResponses([fauxAssistantMessage('')]);
  assert.deepEqual(await handlers.beforeCompact(compact, api, context as never), { kind: 'decline' });

  assert.equal(compactions.length, 1, '只有成功产出摘要时才触发 onCompact');
  assert.equal(errors.length, 4);
  assert.match(errors[0] ?? '', /token limit|length|上限|不完整/);
  assert.match(errors[1] ?? '', /boom|失败|error/);
  assert.match(errors[2] ?? '', /tool|工具/);
  assert.match(errors[3] ?? '', /非空|摘要/);
});

test('摘要钩子：输出上限直接取模型 maxTokens，摘要请求含思考文本与完整图片块', async () => {
  const faux = fauxProvider({ models: [{ id: 'faux-max', contextWindow: 100_000, maxTokens: 2_000 }] });
  const models = createModels();
  models.setProvider(faux.provider);
  const model = faux.getModel();
  let seenMaxTokens: number | undefined;
  let seenPrompt = '';
  let seenImage: unknown;
  const hook = createCompactionSummaryHook({
    models,
    model: { provider: 'faux', modelId: 'faux-max' },
  });
  const handlers = hook.handlers as {
    beforeCompact: (compaction: unknown, api: unknown, context: unknown) => Promise<unknown>;
  };
  const compact = {
    reason: 'auto' as const,
    entries: [],
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: '看看图' },
          { type: 'image', data: 'QUJD', mimeType: 'image/jpeg' },
        ],
        timestamp: 1,
      },
      fauxAssistantMessage([fauxThinking('思考原文'), { type: 'text', text: '好' }]),
    ] as Message[],
    firstKept: 1,
  };
  const api = {
    conversationId: 1,
    models: {
      getModel: () => model,
      completeSimple: async (_model: unknown, context: unknown, opts?: { maxTokens?: number }) => {
        seenMaxTokens = opts?.maxTokens;
        seenPrompt = JSON.stringify(context);
        const messages = (context as { messages: Array<{ content?: unknown }> }).messages;
        const content = messages.at(-1)?.content;
        if (Array.isArray(content)) seenImage = content.find((part) => part?.type === 'image');
        return fauxAssistantMessage('摘要');
      },
    },
  };
  assert.deepEqual(await handlers.beforeCompact(compact, api, {}), { kind: 'summary', summary: '摘要' });
  assert.equal(seenMaxTokens, 2_000, '摘要输出上限应按模型 maxTokens，而不是 0.8×reserveTokens');
  assert.ok(seenPrompt.includes('思考原文'));
  assert.ok(seenPrompt.includes('[Image #1: image/jpeg, 4 base64 chars]'));
  assert.deepEqual(
    seenImage,
    { type: 'image', data: 'QUJD', mimeType: 'image/jpeg' },
    '原始图片像素块必须完整附给摘要模型',
  );
});

test('摘要钩子：模型不支持图片输入时含图片历史显式拒绝，不丢像素也不调用摘要模型', async () => {
  const faux = fauxProvider({
    models: [{ id: 'faux-text', contextWindow: 100_000, maxTokens: 2_000, input: ['text'] }],
  });
  const models = createModels();
  models.setProvider(faux.provider);
  let calls = 0;
  const errors: string[] = [];
  const compactions: unknown[] = [];
  const hook = createCompactionSummaryHook({
    models,
    model: { provider: 'faux', modelId: 'faux-text' },
    onError: (error) => errors.push(error.message),
    onCompact: (observation) => compactions.push(observation),
  });
  const handlers = hook.handlers as {
    beforeCompact: (compaction: unknown, api: unknown, context: unknown) => Promise<unknown>;
  };
  const compact = {
    reason: 'auto' as const,
    entries: [],
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: '看图' },
          { type: 'image', data: 'QUJD', mimeType: 'image/png' },
        ],
        timestamp: 1,
      },
    ] as Message[],
    firstKept: 1,
  };
  const api = {
    conversationId: 1,
    models: {
      getModel: () => models.getModel('faux', 'faux-text'),
      completeSimple: async () => {
        calls += 1;
        return fauxAssistantMessage('不该调用');
      },
    },
  };
  assert.deepEqual(await handlers.beforeCompact(compact, api, {}), { kind: 'decline' });
  assert.equal(calls, 0);
  assert.deepEqual(compactions, []);
  assert.equal(errors.length, 1);
  assert.match(errors[0] ?? '', /不支持图片输入|图片/);
});

test('摘要钩子：图片块格式非法或 maxTokens<=0 时显式拒绝并报告', async () => {
  const faux = fauxProvider({
    models: [
      { id: 'faux-bad-img', contextWindow: 100_000, maxTokens: 2_000 },
      { id: 'faux-zero', contextWindow: 100_000, maxTokens: 0 },
    ],
  });
  const models = createModels();
  models.setProvider(faux.provider);
  const errors: string[] = [];
  let calls = 0;
  const hook = createCompactionSummaryHook({
    models,
    model: { provider: 'faux', modelId: 'faux-bad-img' },
    onError: (error) => errors.push(error.message),
  });
  const handlers = hook.handlers as {
    beforeCompact: (compaction: unknown, api: unknown, context: unknown) => Promise<unknown>;
  };
  const apiFor = (modelId: string) => ({
    conversationId: 1,
    models: {
      getModel: () => models.getModel('faux', modelId),
      completeSimple: async () => {
        calls += 1;
        return fauxAssistantMessage('不该调用');
      },
    },
  });
  const malformed = {
    reason: 'auto' as const,
    entries: [],
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: '坏图' },
          { type: 'image', data: '', mimeType: 'image/png' },
        ],
        timestamp: 1,
      },
    ] as Message[],
    firstKept: 1,
  };
  assert.deepEqual(await handlers.beforeCompact(malformed, apiFor('faux-bad-img'), {}), { kind: 'decline' });

  const zeroMax = {
    reason: 'auto' as const,
    entries: [],
    messages: [{ role: 'user', content: '历史', timestamp: 1 }] as Message[],
    firstKept: 1,
  };
  const zeroHook = createCompactionSummaryHook({
    models,
    model: { provider: 'faux', modelId: 'faux-zero' },
    onError: (error) => errors.push(error.message),
  });
  const zeroHandlers = zeroHook.handlers as typeof handlers;
  assert.deepEqual(await zeroHandlers.beforeCompact(zeroMax, apiFor('faux-zero'), {}), { kind: 'decline' });

  assert.equal(calls, 0);
  assert.equal(errors.length, 2);
  assert.match(errors[0] ?? '', /图片块/);
  assert.match(errors[1] ?? '', /maxTokens/);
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
