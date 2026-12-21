/**
 * 协议一致性测试架：契约的机器可检门禁。
 *
 * Task 4 的三件 schema 工件在这里按 $id 装配（ajv draft-07、allErrors），
 * 三类数据逐条校验：
 *   - CATALOG 全部工具声明——契约数据用真实的目录，不用手工样本；
 *   - 事件 wire 信封——内联 fixture，形状抄自真实发射点
 *     （runner.ts deliverToolDone 的 tool.done；body/conditions.ts 的 danger enter/exit 对）；
 *   - 手工构造的 initialize 响应样本（body 四必填 + contract 六必填 + tools 取 CATALOG 前两条）。
 *
 * 此后任何 schema 违约（目录、事件、能力样本）在这里红，进 CI。
 * 反例钉住 schema 的拒绝力：缺必填、越界枚举、信封缺字段一律被拒——
 * 门禁既要检"形状是对的"，也要检"形状是错的会被拦"。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Ajv } from 'ajv';
import type { ValidateFunction } from 'ajv';
import { CATALOG } from '../src/body/catalog.ts';
import { ACTION_HARD_TIMEOUT_MS } from '../src/agent/runner.ts';

const schemasDir = new URL('../src/protocol/schemas/', import.meta.url);

// strictTypes:false——toolParam.default 的 type 是刻意的联合类型（TS 孪生
// ToolParam.default?: string | number | boolean），draft-07 完全合法；ajv 的 strictTypes
// 是超出 draft-07 的额外 lint，关掉它只为输出干净，不改变任何数据的校验语义。
const ajv = new Ajv({ allErrors: true, strictTypes: false });
for (const file of ['tool-declaration.schema.json', 'event.schema.json', 'capabilities.schema.json']) {
  ajv.addSchema(JSON.parse(readFileSync(new URL(file, schemasDir), 'utf8')));
}

/** 按 $id 取校验函数；缺装配在加载时即失败，不拖到用例里才暴露。 */
function compile(id: string): ValidateFunction {
  const validate = ajv.getSchema(id);
  assert.ok(validate != null, `schema 未装配：${id}`);
  return validate;
}

const validateToolDeclaration = compile('tool-declaration.schema.json');
const validateEventEnvelope = compile('event.schema.json');
// capabilities.schema.json 顶层 $ref 指 initializeResponse：按 $id 校验即直接校验响应。
const validateInitializeResponse = compile('capabilities.schema.json');

/** 正样本：不通过时把 ajv 的错误明细带进断言消息（错误不悄悄溜走）。 */
function expectValid(validate: ValidateFunction, data: unknown, label: string): void {
  assert.ok(validate(data), `${label} 不符合 schema：${ajv.errorsText(validate.errors)}`);
}

// ── 事件 fixture：形状抄自真实发射点 ──

/** runner.ts deliverToolDone：L3 Tool point 事件，payload 是 {tool, callId}。 */
const toolDoneEnvelope = {
  seq: 1,
  event: {
    type: 'tool.done',
    phase: 'point',
    kind: 'Tool',
    level: 3,
    payload: { tool: 'collectBlock', callId: 'collectBlock#1' },
    text: 'collectBlock 完成：捡到 8 个铁矿石',
    ts: 1765000000000,
  },
};

/**
 * danger 是状态条件：enter/exit 成对、共享同一个 key。
 * danger 的观测 key 等于条件名，按 conditions.ts 的缺省规则（key === name → 不发 key，
 * 消费方缺省用 type），一对事件都不带 key 字段——"同 key"在这表现为两侧都缺省。
 * enter/exit 都是 L2（只记录；逃跑由反射处理，不唤醒模型）：body/index.ts 的 danger spec 原样。
 * exit 是后继消息，seq 递增。
 */
const dangerEnterEnvelope = {
  seq: 2,
  event: {
    type: 'danger',
    phase: 'enter',
    kind: 'World',
    level: 2,
    payload: {},
    text: '危险：附近有掠夺者',
    ts: 1765000001000,
  },
};
const dangerExitEnvelope = {
  seq: 3,
  event: {
    type: 'danger',
    phase: 'exit',
    kind: 'World',
    level: 2,
    payload: {},
    text: '危险解除：附近没有判定为打不过的目标。',
    ts: 1765000031000,
  },
};

/**
 * 手工构造的最小 initialize 响应：形状是断言对象，取值为样本值。
 * 有据的部分：actionTimeoutMs 用真实常量 ACTION_HARD_TIMEOUT_MS；
 * resumable/reflexes 取身体真实能力（collectBlock 有 resume 钩子；flee 反射 priority 35）。
 */
const initializeResponseSample = {
  protocolVersion: '1',
  serverInfo: { name: 'tinycraft-agent', implementation: 'mineflayer' },
  capabilities: {
    body: { implementation: 'mineflayer', vision: 'on', combat: true, build: true },
    contract: {
      asyncActions: true,
      idempotent: false,
      pairing: true,
      actionTimeoutMs: ACTION_HARD_TIMEOUT_MS,
      resumable: ['collectBlock'],
      reflexes: [{ name: 'flee', priority: 35, armed: true }],
    },
    tools: CATALOG.slice(0, 2),
  },
};

test('CATALOG 全部 30 条工具声明符合 tool-declaration.schema.json', () => {
  assert.equal(CATALOG.length, 30);
  for (const declaration of CATALOG) {
    expectValid(validateToolDeclaration, declaration, `声明 ${declaration.name}`);
  }
});

test('真实形状事件符合信封', () => {
  expectValid(validateEventEnvelope, toolDoneEnvelope, 'tool.done 信封');
  expectValid(validateEventEnvelope, dangerEnterEnvelope, 'danger enter 信封');
  expectValid(validateEventEnvelope, dangerExitEnvelope, 'danger exit 信封');
});

test('手工构造的 initialize 响应样本符合', () => {
  expectValid(validateInitializeResponse, initializeResponseSample, 'initialize 响应样本');
});

test('缺 description 的声明被拒', () => {
  const { description: _omitted, ...withoutDescription } = CATALOG[0];
  assert.equal(validateToolDeclaration(withoutDescription), false);
});

test('level=6 的事件被拒', () => {
  const outOfRange = { ...dangerEnterEnvelope, event: { ...dangerEnterEnvelope.event, level: 6 } };
  assert.equal(validateEventEnvelope(outOfRange), false);
});

test('缺 contract 的能力样本被拒', () => {
  const { contract: _omitted, ...capabilities } = initializeResponseSample.capabilities;
  assert.equal(validateInitializeResponse({ ...initializeResponseSample, capabilities }), false);
});

test('信封缺 seq 被拒', () => {
  assert.equal(validateEventEnvelope({ event: toolDoneEnvelope.event }), false);
});

test('seq=0 被拒', () => {
  assert.equal(validateEventEnvelope({ seq: 0, event: toolDoneEnvelope.event }), false);
});
