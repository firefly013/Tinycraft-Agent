/** 结构化日志、请求快照、生命周期 hooks 与内存采样。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { MemoryStorage } from '@earendil-works/pi-durable';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai/providers/faux';
import type { AssistantMessage, Message } from '@earendil-works/pi-ai';
import { startBaseline } from '../src/agent/bot.ts';
import { createLogger, createRequestLog, eventLogFields, loggingHooks, startMemorySampler } from '../src/agent/log.ts';
import type { LogEvent } from '../src/core/events.ts';

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'baseline-log-'));
}

function providerRecords(file: string): Array<Record<string, unknown>> {
  return readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((record) => record.mod === 'provider');
}

type GenerationHandlers = {
  beforeRequest: (request: { messages: readonly Message[] }) => unknown;
  afterResponse: (message: AssistantMessage) => unknown;
};

test('结构化日志：一行一个 JSON，带时间/级别/模块', () => {
  const logger = createLogger({ dir: tempDir(), now: () => new Date('2026-01-02T03:04:05Z') });
  logger.with('provider').info({ model: 'x', tokens: 3 });

  const lines = readFileSync(logger.file, 'utf8').trim().split('\n');
  assert.equal(lines.length, 1);
  const record = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>;
  assert.equal(record.level, 'info');
  assert.equal(record.mod, 'provider');
  assert.equal(record.model, 'x');
  assert.equal(record.tokens, 3);
  assert.equal(record.ts, '2026-01-02T03:04:05.000Z');
});

test('结构化日志：跨天按当前日期切文件，logger.file 跟随当前日期', () => {
  const dir = tempDir();
  let current = new Date(2026, 0, 1, 23, 59, 0);
  const logger = createLogger({ dir, now: () => current });
  const day1 = logger.file;
  assert.ok(day1.endsWith('agent-20260101.log'));
  logger.info({ mark: 'day1' });

  current = new Date(2026, 0, 2, 0, 0, 1);
  const day2 = logger.file;
  assert.ok(day2.endsWith('agent-20260102.log'));
  assert.notEqual(day1, day2);
  logger.info({ mark: 'day2' });

  assert.match(readFileSync(day1, 'utf8'), /"mark":"day1"/);
  const second = readFileSync(day2, 'utf8');
  assert.match(second, /"mark":"day2"/);
  assert.doesNotMatch(second, /day1/);
});

test('结构化日志：mkdir 成功后写入失败仍首次提示，且不拖垮 agent', () => {
  const dir = tempDir();
  const now = new Date(2026, 0, 2, 12, 0, 0);
  const logger = createLogger({ dir, now: () => now });
  // 用同名目录占据当天日志文件路径：mkdirSync(dir) 成功，appendFileSync 失败。
  mkdirSync(logger.file);
  const errors: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    errors.push(args.map((arg) => String(arg)).join(' '));
  };
  try {
    assert.doesNotThrow(() => logger.info({ n: 1 }));
    assert.doesNotThrow(() => logger.info({ n: 2 }));
  } finally {
    console.error = original;
  }
  assert.equal(errors.length, 1, '首次失败提示一次，后续失败不重复刷屏');
  assert.match(errors[0] ?? '', /agent log unavailable/);
  assert.match(errors[0] ?? '', /EISDIR|directory|illegal/i);

  rmSync(logger.file, { recursive: true });
  logger.info({ n: 3 });
  const line = JSON.parse(readFileSync(logger.file, 'utf8').trim()) as Record<string, unknown>;
  assert.equal(line.n, 3, '写失败后恢复写入');
});

test('结构化日志：超长字段完整落盘，行仍然可解析', () => {
  const logger = createLogger({ dir: tempDir() });
  const big = 'x'.repeat(5_000);
  logger.info({ big });

  const record = JSON.parse(readFileSync(logger.file, 'utf8').trim()) as Record<string, string>;
  assert.equal(record.big, big);
});

test('请求日志：同一页每次覆盖，round 累加；压缩翻页换新文件', () => {
  const log = createRequestLog({
    dir: tempDir(),
    tools: () => ['a', 'b'],
    now: () => new Date('2026-01-02T03:04:05Z'),
  });
  const messages = [{ role: 'user', content: 'hi', timestamp: 0 } satisfies Message];

  log.writeRequest(messages);
  const first = readFileSync(log.file, 'utf8');
  assert.match(first, /# round 1/);
  assert.match(first, /# page 1/);
  assert.match(first, /# tools a, b/);
  assert.match(first, /\[user\] hi/);

  log.writeRequest(messages);
  const overwritten = readFileSync(log.file, 'utf8');
  assert.match(overwritten, /# round 2/);
  assert.equal(overwritten.includes('# round 1'), false, '同一页应被覆盖，不是追加');

  log.nextPage();
  assert.equal(log.page, 2);
  assert.ok(log.file.endsWith('request-002.log'));
  log.writeRequest(messages);
  assert.match(readFileSync(log.file, 'utf8'), /# round 1/);
});

test('请求日志：system 的 sections 也要落盘（模型实际看到的提示词）', () => {
  const log = createRequestLog({ dir: tempDir(), tools: () => [] });
  log.writeRequest([
    { role: 'system', content: 'base', sections: { system: '你是一个机器人' }, timestamp: 0 } as unknown as Message,
  ]);

  const text = readFileSync(log.file, 'utf8');
  assert.match(text, /\[section:system\]/);
  assert.match(text, /你是一个机器人/);
});

test('端到端：一次请求写出请求快照与 provider 终态日志', async () => {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const dir = tempDir();
  const logger = createLogger({ dir });

  const baseline = await startBaseline({
    models,
    model: { provider: 'faux', modelId: faux.getModel().id },
    storage: new MemoryStorage(),
    body: { snapshot: () => '## 世界快照', execute: async () => ({ text: 'ok' }) },
    systemPrompt: '你是机器人。',
    goal: { value: null },
    say: () => {},
    logger,
  });

  faux.setResponses([fauxAssistantMessage('好')]);
  await baseline.kick('你好');
  await baseline.conversation.waitForIdle(BACKGROUND_CONTEXT);
  await baseline.close();

  const request = readFileSync(join(dir, 'request-001.log'), 'utf8');
  assert.match(request, /# page 1/);
  assert.match(request, /\[user\] 你好/);
  assert.match(request, /\[system\]/);

  const agent = readFileSync(logger.file, 'utf8');
  assert.match(agent, /"mod":"provider"/);
  assert.match(agent, /"stopReason":"stop"/);
  // 每轮终态带现场快照：事后还原“它当时看到什么、拿着什么、在哪”。
  assert.match(agent, /"snapshot":"## 世界快照"/);
  // 缓存命中/写入要可量化，否则“缓存命中率第一要素”无从验证。
  assert.match(agent, /"cacheReadTokens":/);
  assert.match(agent, /"cacheWriteTokens":/);
});

test('日志 hooks：只处理 provider 终态，不注册压缩钩子（压缩日志/翻页由摘要成功回调单点触发）', () => {
  const dir = tempDir();
  const logger = createLogger({ dir });
  const requestLog = createRequestLog({ dir, tools: () => [] });
  const hooks = loggingHooks({ logger, requestLog, state: () => ({ snapshot: '快照' }) });
  assert.equal(hooks.length, 1);
  assert.equal((hooks[0]!.handlers as Record<string, unknown>).beforeCompact, undefined);
});

test('端到端：压缩摘要成功才翻请求日志页并记 compact.info', async () => {
  const faux = fauxProvider({ models: [{ id: 'faux-small', contextWindow: 1_000, maxTokens: 200 }] });
  const models = createModels();
  models.setProvider(faux.provider);
  const dir = tempDir();
  const logger = createLogger({ dir });
  const baseline = await startBaseline({
    models,
    model: { provider: 'faux', modelId: 'faux-small' },
    storage: new MemoryStorage(),
    body: { snapshot: () => '## 世界快照', execute: async () => ({ text: 'ok' }) },
    systemPrompt: '你是机器人。',
    goal: { value: null },
    say: () => {},
    logger,
    compaction: { enabled: true, reserveTokens: 200, keepRecentTokens: 100, backgroundTokens: 0 },
  });
  faux.setResponses([
    fauxAssistantMessage('第一轮完成'),
    fauxAssistantMessage('SUMMARY-MARKER'),
    fauxAssistantMessage('第二轮完成'),
  ]);
  await baseline.kick('第一句');
  await baseline.conversation.waitForIdle(BACKGROUND_CONTEXT);
  await baseline.kick('长'.repeat(4_000));
  await baseline.conversation.waitForIdle(BACKGROUND_CONTEXT);
  await baseline.close();

  assert.equal(existsSync(join(dir, 'request-002.log')), true, '摘要成功后应翻到第 2 页');
  assert.match(readFileSync(join(dir, 'request-002.log'), 'utf8'), /SUMMARY-MARKER/);
  const records = readFileSync(logger.file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  const compactInfo = records.filter((record) => record.mod === 'compact' && record.level === 'info');
  const compactErrors = records.filter((record) => record.mod === 'compact' && record.level === 'error');
  assert.equal(compactInfo.length, 1);
  assert.equal(compactInfo[0]?.reason, 'threshold');
  assert.equal(typeof compactInfo[0]?.entriesReplaced, 'number');
  assert.equal(typeof compactInfo[0]?.messagesSummarized, 'number');
  assert.equal(typeof compactInfo[0]?.firstKept, 'number');
  assert.equal(compactErrors.length, 0);
});

test('端到端：压缩摘要失败/拒绝时不翻页、不记 compact.info，只如实记摘要失败原因', async () => {
  const faux = fauxProvider({ models: [{ id: 'faux-small', contextWindow: 1_000, maxTokens: 200 }] });
  const models = createModels();
  models.setProvider(faux.provider);
  const dir = tempDir();
  const logger = createLogger({ dir });
  const baseline = await startBaseline({
    models,
    model: { provider: 'faux', modelId: 'faux-small' },
    storage: new MemoryStorage(),
    body: { snapshot: () => '## 世界快照', execute: async () => ({ text: 'ok' }) },
    systemPrompt: '你是机器人。',
    goal: { value: null },
    say: () => {},
    logger,
    compaction: { enabled: true, reserveTokens: 200, keepRecentTokens: 100, backgroundTokens: 0 },
  });
  faux.setResponses([
    fauxAssistantMessage('第一轮完成'),
    fauxAssistantMessage('半截摘要', { stopReason: 'length' }),
    fauxAssistantMessage('第二轮完成'),
  ]);
  await baseline.kick('第一句');
  await baseline.conversation.waitForIdle(BACKGROUND_CONTEXT);
  await baseline.kick('长'.repeat(4_000));
  await baseline.conversation.waitForIdle(BACKGROUND_CONTEXT);
  await baseline.close();

  assert.equal(existsSync(join(dir, 'request-002.log')), false, '摘要被拒绝时不应翻页');
  const request = readFileSync(join(dir, 'request-001.log'), 'utf8');
  assert.match(request, /第一轮完成/, '原上下文保持原样');
  assert.doesNotMatch(request, /SUMMARY|半截摘要/);
  const records = readFileSync(logger.file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  const compactInfo = records.filter((record) => record.mod === 'compact' && record.level === 'info');
  const compactErrors = records.filter((record) => record.mod === 'compact' && record.level === 'error');
  assert.equal(compactInfo.length, 0, '拒绝时不能记 compact.info');
  assert.equal(compactErrors.length, 1);
  assert.match(String(compactErrors[0]?.error ?? ''), /上限|不完整/);
});

test('provider 终态日志：快照在请求前采样，响应后状态变化不影响当轮记录', async () => {
  const dir = tempDir();
  const logger = createLogger({ dir, now: () => new Date(2026, 0, 2, 12, 0, 0) });
  const requestLog = createRequestLog({ dir, tools: () => [] });
  let snapshot = '请求前世界';
  const hooks = loggingHooks({ logger, requestLog, state: () => ({ snapshot }) });
  const gen = hooks[0]!.handlers as GenerationHandlers;

  await gen.beforeRequest({ messages: [] });
  snapshot = '响应后世界';
  await gen.afterResponse(fauxAssistantMessage('好'));

  const records = providerRecords(logger.file);
  assert.equal(records.length, 1);
  assert.equal(records[0]?.snapshot, '请求前世界');
});

test('provider 终态日志：请求前快照采样失败如实记录，不静默空对象', async () => {
  const dir = tempDir();
  const logger = createLogger({ dir, now: () => new Date(2026, 0, 2, 12, 0, 0) });
  const requestLog = createRequestLog({ dir, tools: () => [] });
  const hooks = loggingHooks({
    logger,
    requestLog,
    state: () => {
      throw new Error('世界快照读不到');
    },
  });
  const gen = hooks[0]!.handlers as GenerationHandlers;

  await gen.beforeRequest({ messages: [] });
  await gen.afterResponse(fauxAssistantMessage('好'));

  const [record] = providerRecords(logger.file);
  assert.equal(record?.snapshot, null);
  assert.match(String(record?.snapshotError ?? ''), /世界快照读不到/);
  assert.equal(record?.error, null, '快照错误不能覆盖 provider 错误字段');
});

test('端到端：body.snapshot 采样抛错时终态日志记录 snapshotError，不拖垮回合', async () => {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const dir = tempDir();
  const logger = createLogger({ dir });
  let calls = 0;
  const baseline = await startBaseline({
    models,
    model: { provider: 'faux', modelId: faux.getModel().id },
    storage: new MemoryStorage(),
    body: {
      snapshot: () => {
        calls += 1;
        if (calls === 1) return '## 当轮世界快照';
        throw new Error('二次采样失败');
      },
      execute: async () => ({ text: 'ok' }),
    },
    systemPrompt: '你是机器人。',
    goal: { value: null },
    say: () => {},
    logger,
  });
  faux.setResponses([fauxAssistantMessage('好')]);
  await baseline.kick('你好');
  await baseline.conversation.waitForIdle(BACKGROUND_CONTEXT);
  await baseline.close();

  const request = readFileSync(join(dir, 'request-001.log'), 'utf8');
  assert.match(request, /## 当轮世界快照/);
  const [record] = providerRecords(logger.file);
  assert.equal(record?.snapshot, null);
  assert.match(String(record?.snapshotError ?? ''), /二次采样失败/);
});

test('工具子集：未知工具名与过滤后为空都显式报错，不静默变成 0 工具', async () => {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const base = {
    models,
    model: { provider: 'faux', modelId: faux.getModel().id },
    storage: new MemoryStorage(),
    body: { snapshot: () => 'ok', execute: async () => ({ text: 'ok' }) },
    systemPrompt: '你是机器人。',
    goal: { value: null },
    say: () => {},
  };
  await assert.rejects(() => startBaseline({ ...base, tools: ['goTo', '不存在工具'] }), /未知工具名.*不存在工具/);
  await assert.rejects(() => startBaseline({ ...base, tools: ['DesignBuild'] }), /工具子集里没有可用工具/);
});

test('内存采样：定时落一行 memory，停止后不再写', async () => {
  const logger = createLogger({ dir: tempDir() });
  const stop = startMemorySampler(logger, 10);
  await new Promise((resolve) => setTimeout(resolve, 40));
  stop();

  const records = readFileSync(logger.file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  const memory = records.filter((record) => record.mod === 'memory');
  assert.ok(memory.length > 0);
  assert.equal(typeof memory[0]?.rssMb, 'number');
  assert.equal(typeof memory[0]?.heapTotalMb, 'number');
  assert.equal(typeof memory[0]?.arrayBuffersMb, 'number');
});

test('事件日志字段：事件等级写 eventLevel，公共 level 保持 info', () => {
  const logger = createLogger({ dir: tempDir(), now: () => new Date('2026-01-02T03:04:05Z') });
  const event: LogEvent = {
    type: 'self.death',
    phase: 'point',
    kind: 'World',
    level: 5,
    payload: { x: 1, y: 64, z: 2 },
    text: '你死了',
    ts: 1767323045123,
  };
  logger.with('event').info(eventLogFields(event));
  const record = JSON.parse(readFileSync(logger.file, 'utf8').trim()) as Record<string, unknown>;
  assert.equal(record.level, 'info', '公共日志级别不能被事件等级覆盖');
  assert.equal(record.eventLevel, 5);
  assert.equal(record.eventTs, 1767323045123);
  assert.equal(record.type, 'self.death');
});
