/** Token 预算：累计、持久化、硬停与不限模式。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTokenBudget, DEFAULT_TOKEN_BUDGET, parseBudgetState, parseTokenBudget } from '../src/agent/budget.ts';
import { GenerationTask } from '@earendil-works/pi-durable';

function hookOf(budget: ReturnType<typeof createTokenBudget>): (message: any) => unknown {
  const handlers = (
    budget.hook as unknown as {
      handlers: { afterResponse: (message: any) => unknown };
    }
  ).handlers;
  return handlers.afterResponse;
}

test('Token 预算：按 totalTokens 累加并实时落盘', () => {
  const dir = mkdtempSync(join(tmpdir(), 'baseline-budget-'));
  try {
    const path = join(dir, 'token-budget.json');
    const updates: number[] = [];
    const budget = createTokenBudget({ statePath: path, limit: 1000, onUpdate: (s) => updates.push(s.used) });
    const after = hookOf(budget);
    after({ usage: { totalTokens: 120 } });
    after({ usage: { totalTokens: 80 } });
    assert.equal(budget.snapshot().used, 200);
    assert.deepEqual(updates, [120, 200]);
    assert.equal(JSON.parse(readFileSync(path, 'utf8')).used, 200);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Token 预算：跨重启保留累计值', () => {
  const dir = mkdtempSync(join(tmpdir(), 'baseline-budget-'));
  try {
    const path = join(dir, 'token-budget.json');
    const first = createTokenBudget({ statePath: path, limit: 1000 });
    hookOf(first)({ usage: { totalTokens: 300 } });
    const second = createTokenBudget({ statePath: path, limit: 1000 });
    assert.equal(second.snapshot().used, 300);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Token 预算：达到上限只回调一次并标记 exhausted', () => {
  const dir = mkdtempSync(join(tmpdir(), 'baseline-budget-'));
  try {
    const path = join(dir, 'token-budget.json');
    let hits = 0;
    const budget = createTokenBudget({
      statePath: path,
      limit: 100,
      onExhausted: () => {
        hits += 1;
      },
    });
    const after = hookOf(budget);
    after({ usage: { totalTokens: 60 } });
    after({ usage: { totalTokens: 60 } });
    after({ usage: { totalTokens: 10 } });
    assert.equal(hits, 1);
    assert.equal(budget.snapshot().used, 130);
    assert.equal(budget.snapshot().exhausted, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Token 预算：limit=0 表示不限，只统计不硬停', () => {
  const dir = mkdtempSync(join(tmpdir(), 'baseline-budget-'));
  try {
    const path = join(dir, 'token-budget.json');
    let hits = 0;
    const budget = createTokenBudget({
      statePath: path,
      limit: 0,
      onExhausted: () => {
        hits += 1;
      },
    });
    const after = hookOf(budget);
    after({ usage: { totalTokens: 10_000_000 } });
    after({ usage: { totalTokens: 10_000_000 } });
    assert.equal(hits, 0);
    assert.equal(budget.snapshot().limit, 0);
    assert.equal(budget.snapshot().exhausted, false);
    assert.equal(budget.snapshot().used, 20_000_000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('默认预算：0 = 不限', () => {
  assert.equal(DEFAULT_TOKEN_BUDGET, 0);
});

test('TOKEN_BUDGET 解析：空白/0/unlimited/none 不限，只接受非负安全整数，非法值显式报错', () => {
  for (const raw of [undefined, '', '  ', '0', '00', 'unlimited', 'UNLIMITED', 'none', ' None ']) {
    assert.equal(parseTokenBudget(raw), 0, `应解析为不限：${String(raw)}`);
  }
  assert.equal(parseTokenBudget('1000'), 1000);
  assert.equal(parseTokenBudget(' 150 '), 150);
  assert.equal(parseTokenBudget(String(Number.MAX_SAFE_INTEGER)), Number.MAX_SAFE_INTEGER);
  for (const bad of [
    'abc',
    '-1',
    '-0',
    'NaN',
    'Infinity',
    '0.5',
    '0.0',
    '12.9',
    '1e3',
    '1e-400',
    '1,000',
    '1abc',
    '0x10',
    '+5',
    String(Number.MAX_SAFE_INTEGER + 1),
    '9007199254740993',
    '9999999999999999999999999999999999999999',
  ]) {
    assert.throws(() => parseTokenBudget(bad), /TOKEN_BUDGET/, `应拒绝 ${bad}`);
  }
});

test('Token 预算上限：非法 limit（含 null、小数、非安全整数）显式报错而不是回退不限', () => {
  const dir = mkdtempSync(join(tmpdir(), 'baseline-budget-'));
  try {
    for (const bad of [null, Number.NaN, -1, Number.POSITIVE_INFINITY, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
      assert.throws(
        () => createTokenBudget({ statePath: join(dir, 'budget.json'), limit: bad as never }),
        /预算上限/,
        `应拒绝 limit=${String(bad)}`,
      );
    }
    assert.equal(createTokenBudget({ statePath: join(dir, 'default.json') }).snapshot().limit, 0);
    assert.equal(createTokenBudget({ statePath: join(dir, 'zero.json'), limit: 0 }).snapshot().limit, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('预算状态解析：最小状态文件（缺 updatedAt/exhausted、limit 可缺省）可恢复 used', () => {
  assert.deepEqual(parseBudgetState('{"used": 10}'), { used: 10, limit: 0 });
  assert.deepEqual(parseBudgetState('{"used": 10, "limit": 100}'), { used: 10, limit: 100 });
  assert.deepEqual(parseBudgetState('{"used": 0, "limit": 0, "updatedAt": 1, "exhausted": false}'), {
    used: 0,
    limit: 0,
  });

  const dir = mkdtempSync(join(tmpdir(), 'baseline-budget-'));
  try {
    const path = join(dir, 'minimum.json');
    writeFileSync(path, '{"used": 12}');
    const budget = createTokenBudget({ statePath: path, limit: 100 });
    assert.equal(budget.snapshot().used, 12);
    assert.equal(budget.snapshot().limit, 100);
    assert.equal(budget.snapshot().exhausted, false);
    // 写回后是完整状态，恢复出的 used 不会丢。
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), {
      used: 12,
      limit: 100,
      updatedAt: budget.snapshot().updatedAt,
      exhausted: false,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('预算状态解析：used/limit 只接受非负安全整数明文写法，拒绝小数/科学计数/溢出', () => {
  for (const bad of [
    '{"used": 12.9}',
    '{"used": 1e-400}',
    '{"used": 1e3}',
    '{"used": -0}',
    '{"used": -1}',
    '{"used": 9007199254740992}',
    '{"used": 9007199254740993}',
    '{"used": 10, "limit": 12.9}',
    '{"used": 10, "limit": 1e3}',
    '{"used": 10, "limit": 9007199254740992}',
    '{"used": 10, "limit": -1}',
  ]) {
    assert.throws(() => parseBudgetState(bad), /预算状态/, `应拒绝 ${bad}`);
  }
});

test('预算状态损坏/不可读/字段非法：显式抛错，不把未知当 0', () => {
  const dir = mkdtempSync(join(tmpdir(), 'baseline-budget-'));
  try {
    const cases: Array<[string, string]> = [
      ['bad-json', '{not json'],
      ['shape', '[]'],
      ['used-missing', JSON.stringify({ limit: 100, updatedAt: 1, exhausted: false })],
      ['used-string', JSON.stringify({ used: '10', limit: 100, updatedAt: 1, exhausted: false })],
      ['used-negative', JSON.stringify({ used: -1, limit: 100, updatedAt: 1, exhausted: false })],
      ['used-infinite', '{"used":1e999,"limit":100,"updatedAt":1,"exhausted":false}'],
      ['limit-invalid', JSON.stringify({ used: 10, limit: '100', updatedAt: 1, exhausted: false })],
      ['updatedAt-invalid', JSON.stringify({ used: 10, limit: 100, updatedAt: null, exhausted: false })],
      ['exhausted-invalid', JSON.stringify({ used: 10, limit: 100, updatedAt: 1, exhausted: 'no' })],
    ];
    for (const [name, content] of cases) {
      const path = join(dir, `${name}.json`);
      writeFileSync(path, content);
      assert.throws(() => createTokenBudget({ statePath: path, limit: 100 }), /预算状态/, name);
      assert.equal(readFileSync(path, 'utf8'), content, `${name} 损坏文件不应被覆盖`);
    }
    const asDir = join(dir, 'as-dir');
    mkdirSync(asDir);
    assert.throws(() => createTokenBudget({ statePath: asDir, limit: 100 }), /读取 Token 预算状态失败/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Token 预算：累计按 input+output，零用量不更新 onUpdate，重启保留用量并采用新 limit', () => {
  const dir = mkdtempSync(join(tmpdir(), 'baseline-budget-'));
  try {
    const path = join(dir, 'token-budget.json');
    const updates: number[] = [];
    const first = createTokenBudget({ statePath: path, limit: 1000, onUpdate: (s) => updates.push(s.used) });
    const after = hookOf(first);
    after({ usage: { totalTokens: 0 } });
    assert.equal(first.snapshot().used, 0);
    assert.deepEqual(updates, [], '零用量不调用 onUpdate');
    after({ usage: { input: 10, output: 5 } });
    assert.equal(first.snapshot().used, 15);
    assert.deepEqual(updates, [15]);

    const second = createTokenBudget({ statePath: path, limit: 500 });
    assert.equal(second.snapshot().used, 15);
    assert.equal(second.snapshot().limit, 500);
    assert.equal(second.snapshot().exhausted, false);
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), {
      ...second.snapshot(),
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
