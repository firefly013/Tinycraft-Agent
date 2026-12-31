/** 进程内脚本 vm 运行时：完整 bot 暴露、定时器/importModule/signal、错误与终止语义。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createScriptVm, ScriptApiError } from '../src/body/script_vm.ts';
import type { ScriptErrorInfo, ScriptVmCallbacks, ScriptVmOutcome } from '../src/body/script_vm.ts';

type HostBot = EventEmitter & {
  name: string;
  ticks: number;
  aborted: boolean;
  caught: string;
  cancelled: boolean;
  nested: { value: number };
  _client: { connected: boolean };
  signalRef: AbortSignal | null;
  syncDouble(n: number): number;
  asyncDouble(n: number): Promise<number>;
  trigger(): void;
};

function makeBot(): HostBot {
  const bot = new EventEmitter() as unknown as HostBot;
  bot.name = 'Bot';
  bot.ticks = 0;
  bot.aborted = false;
  bot.caught = '';
  bot.cancelled = false;
  bot.nested = { value: 7 };
  bot._client = { connected: true };
  bot.signalRef = null;
  bot.syncDouble = (n) => n * 2;
  bot.asyncDouble = async (n) => n * 2;
  bot.trigger = () => {
    bot.emit('ping', 'first', 42);
  };
  return bot;
}

function baseCallbacks(bot: unknown): {
  callbacks: ScriptVmCallbacks;
  calls: Array<{ name: string; args: unknown }>;
  overrides: unknown[];
  printed: string[];
  errors: ScriptErrorInfo[];
} {
  const calls: Array<{ name: string; args: unknown }> = [];
  const overrides: unknown[] = [];
  const printed: string[] = [];
  const errors: ScriptErrorInfo[] = [];
  const callbacks: ScriptVmCallbacks = {
    bot,
    actions: ['goTo'],
    async action(name, args) {
      calls.push({ name, args });
      return `${name}:${JSON.stringify(args)}`;
    },
    async observe() {
      return { body: { health: 20 }, position: { x: 1, y: 64, z: 2 } };
    },
    async locateBlock(name, radius) {
      return { name, radius };
    },
    async setOverrides(names) {
      overrides.push(names);
      return null;
    },
    print(text) {
      printed.push(text);
    },
    onCallbackError(info) {
      errors.push(info);
    },
  };
  return { callbacks, calls, overrides, printed, errors };
}

function returnedOf(outcome: ScriptVmOutcome): string | null {
  if (!outcome.ok) {
    assert.fail(`预期脚本成功，实际失败：${outcome.error.kind}: ${outcome.error.message}`);
  }
  return outcome.returned;
}

function failureOf(outcome: ScriptVmOutcome): ScriptErrorInfo {
  if (outcome.ok) {
    assert.fail(`预期脚本失败，实际成功：${outcome.returned ?? 'null'}`);
  }
  return outcome.error;
}

async function waitFor(check: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('waitFor 超时');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} 超时`)), ms);
      }),
    ]);
  } finally {
    if (timer != null) clearTimeout(timer);
  }
}

test('vm 暴露真实 bot 对象与标准 JS', async () => {
  const bot = makeBot();
  const { callbacks } = baseCallbacks(bot);
  const vm = createScriptVm(callbacks);
  const outcome = await vm.run(
    [
      'const before = bot.name;',
      "bot.name = 'Changed';",
      'bot.ticks += 3;',
      'const got = await new Promise((resolve) => {',
      "  bot.once('ping', (a, b) => resolve([a, b]));",
      '  bot.trigger();',
      '});',
      "const evalValue = eval('1 + 2');",
      "const fnValue = Function('a', 'b', 'return a + b')(3, 4);",
      'return {',
      '  before,',
      '  name: bot.name,',
      '  sync: bot.syncDouble(4),',
      '  async: await bot.asyncDouble(5),',
      '  nested: bot.nested.value,',
      '  client: bot._client.connected,',
      '  got,',
      '  evalValue,',
      '  fnValue,',
      "  types: [typeof process, typeof require, typeof fetch, typeof eval, typeof Function].join(','),",
      '};',
    ].join('\n'),
  );
  const value = JSON.parse(returnedOf(outcome) ?? 'null') as Record<string, unknown>;
  assert.equal(value.before, 'Bot');
  assert.equal(value.name, 'Changed');
  assert.equal(value.sync, 8);
  assert.equal(value.async, 10);
  assert.equal(value.nested, 7);
  assert.equal(value.client, true);
  assert.deepEqual(value.got, ['first', 42]);
  assert.equal(value.evalValue, 3);
  assert.equal(value.fnValue, 7);
  assert.equal(value.types, 'undefined,undefined,undefined,function,function');
  assert.equal(bot.name, 'Changed');
  assert.equal(bot.ticks, 3);
});

test('vm setInterval/clearInterval 精确计数且结束后清理', async () => {
  const bot = makeBot();
  const { callbacks, errors } = baseCallbacks(bot);
  const vm = createScriptVm(callbacks);
  const outcome = await withTimeout(
    vm.run(
      [
        'let managedTicks = 0;',
        'const managed = setInterval(() => { managedTicks += 1; }, 5);',
        'let clearedIntervalTicks = 0;',
        'const clearedInterval = setInterval(() => { clearedIntervalTicks += 1; }, 5);',
        'clearInterval(clearedInterval);',
        'let cancelledTimeoutTicks = 0;',
        'const cancelledTimeout = setTimeout(() => { cancelledTimeoutTicks += 1; }, 5);',
        'clearTimeout(cancelledTimeout);',
        'let timeoutTicks = 0;',
        'setTimeout(() => { timeoutTicks += 1; }, 5);',
        'setInterval(() => { bot.ticks += 1; }, 5);',
        'while (managedTicks < 3) await sleep(1);',
        'clearInterval(managed);',
        'const managedAtClear = managedTicks;',
        'await sleep(30);',
        'return { managedTicks, managedAtClear, clearedIntervalTicks, cancelledTimeoutTicks, timeoutTicks };',
      ].join('\n'),
    ),
    2000,
    'setInterval/clearInterval 精确计数',
  );
  const value = JSON.parse(returnedOf(outcome) ?? 'null') as {
    managedTicks: number;
    managedAtClear: number;
    clearedIntervalTicks: number;
    cancelledTimeoutTicks: number;
    timeoutTicks: number;
  };
  assert.equal(value.managedAtClear, 3);
  assert.equal(value.managedTicks, value.managedAtClear, 'clearInterval 后 interval 不应再触发');
  assert.equal(value.clearedIntervalTicks, 0, '被 clearInterval 清除的 interval 不应触发');
  assert.equal(value.cancelledTimeoutTicks, 0, '被 clearTimeout 清除的 timeout 不应触发');
  assert.equal(value.timeoutTicks, 1, 'setTimeout 应恰好触发一次');
  assert.deepEqual(errors, []);
  assert.ok(bot.ticks > 0, `未清理的后台 interval 应在会话内触发，ticks=${bot.ticks}`);
  const frozen = bot.ticks;
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(bot.ticks, frozen, 'run 结束后计时应停止');
});

test('vm clearTimeout/clearInterval 无法清除 sleep 定时器', async () => {
  const bot = makeBot();
  const { callbacks } = baseCallbacks(bot);
  const vm = createScriptVm(callbacks);
  const outcome = await withTimeout(
    vm.run(
      [
        'const p = sleep(20);',
        'for (let i = 0; i <= 5; i += 1) {',
        '  clearTimeout(i);',
        '  clearInterval(i);',
        '}',
        'await p;',
        "return 'slept';",
      ].join('\n'),
    ),
    1000,
    'clearTimeout 后 sleep',
  );
  assert.equal(returnedOf(outcome), 'slept');
});

test('vm clearTimeout/clearInterval 后 terminate 仍拒绝挂起的 sleep', async () => {
  const bot = makeBot();
  const { callbacks } = baseCallbacks(bot);
  const vm = createScriptVm(callbacks);
  const p = vm.run(
    [
      'const pendingSleep = sleep(10000);',
      'for (let i = 0; i <= 5; i += 1) {',
      '  clearTimeout(i);',
      '  clearInterval(i);',
      '}',
      "bot.caught = 'cleared';",
      'try {',
      '  await pendingSleep;',
      "  return 'slept';",
      '} catch (e) {',
      "  return 'caught:' + e.kind;",
      '}',
    ].join('\n'),
  );
  await waitFor(() => bot.caught === 'cleared');
  vm.terminate();
  const outcome = await withTimeout(p, 1000, 'terminate 后 sleep');
  assert.equal(returnedOf(outcome), 'caught:failed');
});

test('vm 定时器回调异常归入 onCallbackError', async () => {
  const bot = makeBot();
  const { callbacks, errors } = baseCallbacks(bot);
  const vm = createScriptVm(callbacks);
  const outcome = await vm.run(
    ['setTimeout(() => {', '  missingFn();', '}, 0);', 'await sleep(20);', "return 'main-finished';"].join('\n'),
  );
  assert.equal(returnedOf(outcome), 'main-finished');
  assert.equal(errors.length, 1);
  const info = errors[0];
  assert.equal(info?.kind, 'runtime');
  assert.equal(info?.line, 2);
  assert.equal(info?.source, '  missingFn();');
});

test('vm 不可字符串化或带抛错 getter/toString 的抛出值仍按契约处理', async () => {
  {
    const bot = makeBot();
    const { callbacks } = baseCallbacks(bot);
    const vm = createScriptVm(callbacks);
    const outcome = await withTimeout(vm.run('throw Object.create(null);'), 1000, '不可字符串化主路径');
    const info = failureOf(outcome);
    assert.equal(info.kind, 'runtime');
    assert.equal(info.message, '[unprintable]');
  }

  {
    const bot = makeBot();
    const { callbacks } = baseCallbacks(bot);
    const vm = createScriptVm(callbacks);
    const outcome = await withTimeout(
      vm.run(
        [
          'const err = {',
          "  get message() { throw new Error('message'); },",
          "  get kind() { throw new Error('kind'); },",
          "  get stack() { throw new Error('stack'); },",
          "  toString() { throw new Error('toString'); },",
          '};',
          'throw err;',
        ].join('\n'),
      ),
      1000,
      '抛错 getter/toString 主路径',
    );
    const info = failureOf(outcome);
    assert.equal(info.kind, 'runtime');
    assert.equal(info.message, '[unprintable]');
  }

  {
    const bot = makeBot();
    const { callbacks, errors } = baseCallbacks(bot);
    const vm = createScriptVm(callbacks);
    const outcome = await withTimeout(
      vm.run(
        [
          'setTimeout(() => {',
          '  throw Object.create(null);',
          '}, 0);',
          'await sleep(20);',
          "return 'main-finished';",
        ].join('\n'),
      ),
      1000,
      '不可字符串化定时器回调',
    );
    assert.equal(returnedOf(outcome), 'main-finished');
    assert.equal(errors.length, 1);
    assert.equal(errors[0]?.kind, 'runtime');
    assert.equal(errors[0]?.message, '[unprintable]');
  }
});

test('vm queueMicrotask 回调异常归入 onCallbackError', async () => {
  const bot = makeBot();
  const { callbacks, errors } = baseCallbacks(bot);
  const vm = createScriptVm(callbacks);
  const outcome = await vm.run(
    ['queueMicrotask(() => {', '  microMissing();', '});', 'await sleep(10);', "return 'ok';"].join('\n'),
  );
  assert.equal(returnedOf(outcome), 'ok');
  assert.equal(errors.length, 1);
  const info = errors[0];
  assert.equal(info?.kind, 'runtime');
  assert.equal(info?.line, 2);
  assert.equal(info?.source, '  microMissing();');
});

test('vm 会话结束后的晚到微任务异常被忽略', async () => {
  {
    const bot = makeBot();
    const { callbacks, errors } = baseCallbacks(bot);
    const vm = createScriptVm(callbacks);
    const outcome = await withTimeout(
      vm.run(
        [
          'queueMicrotask(() => {',
          '  queueMicrotask(() => {',
          "    throw new Error('late');",
          '  });',
          '});',
          "return 'ok';",
        ].join('\n'),
      ),
      1000,
      '正常返回后的晚到微任务',
    );
    assert.equal(returnedOf(outcome), 'ok');
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(errors, []);
  }

  {
    const bot = makeBot();
    const { callbacks, errors } = baseCallbacks(bot);
    const vm = createScriptVm(callbacks);
    const p = vm.run(
      [
        'queueMicrotask(() => {',
        "  throw new Error('late-after-terminate');",
        '});',
        'await sleep(10000);',
        "return 'slept';",
      ].join('\n'),
    );
    vm.terminate();
    const outcome = await withTimeout(p, 1000, 'terminate 后晚到微任务');
    assert.equal(failureOf(outcome).kind, 'failed');
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(errors, []);
  }
});

test('vm importModule 归一化 CJS/ESM 并拒绝非法说明符', async () => {
  const bot = makeBot();
  const { callbacks } = baseCallbacks(bot);
  const vm = createScriptVm(callbacks);
  const outcome = await vm.run(
    [
      "const { Vec3 } = await importModule('vec3');",
      "const { goals } = await importModule('mineflayer-pathfinder');",
      "const scoped = await importModule('@isaacs/cliui');",
      "const subpath = await importModule('abbrev/lib/index.js');",
      'const point = new Vec3(1, 2, 3);',
      'const errors = [];',
      "for (const spec of ['node:fs', 'fs', './x', '/abs', 'file:///x', 123, '']) {",
      '  try {',
      '    await importModule(spec);',
      "    errors.push('no-error:' + String(spec));",
      '  } catch (e) {',
      '    errors.push(e.kind);',
      '  }',
      '}',
      'try {',
      "  await importModule('definitely-not-installed-package-xyz');",
      "  errors.push('no-error:missing');",
      '} catch (e) {',
      '  errors.push(e.kind);',
      '}',
      'return {',
      '  coords: [point.x, point.y, point.z],',
      '  goalBlock: typeof goals.GoalBlock,',
      "  defaultGoalBlock: typeof (await importModule('mineflayer-pathfinder')).default.goals.GoalBlock,",
      '  scopedDefault: typeof scoped.default,',
      '  subpathDefault: typeof subpath.default,',
      '  errors,',
      '};',
    ].join('\n'),
  );
  const value = JSON.parse(returnedOf(outcome) ?? 'null') as {
    coords: number[];
    goalBlock: string;
    defaultGoalBlock: string;
    scopedDefault: string;
    subpathDefault: string;
    errors: string[];
  };
  assert.deepEqual(value.coords, [1, 2, 3]);
  assert.equal(value.goalBlock, 'function');
  assert.equal(value.defaultGoalBlock, 'function');
  assert.equal(value.scopedDefault, 'function');
  assert.equal(value.subpathDefault, 'function');
  assert.deepEqual(value.errors, [
    'bad_argument',
    'bad_argument',
    'bad_argument',
    'bad_argument',
    'bad_argument',
    'bad_argument',
    'bad_argument',
    'failed',
  ]);
});

test('vm importModule 拒绝路径穿越且不执行包外模块', async () => {
  const sentinel = '__scriptVmTraversalExecuted';
  const packageRoot = realpathSync(fileURLToPath(new URL('../node_modules/mineflayer/', import.meta.url)));
  const tempDir = mkdtempSync(join(tmpdir(), 'script-vm-import-'));
  try {
    const probePath = join(tempDir, 'probe.mjs');
    writeFileSync(probePath, `globalThis[${JSON.stringify(sentinel)}] = true;\nexport const marker = true;\n`);
    const relativePath = relative(packageRoot, realpathSync(probePath)).split(sep).join('/');
    assert.ok(relativePath.startsWith('../'), `测试目标应位于包根外：${relativePath}`);
    const malicious = [
      'mineflayer/../../src/body/script_vm.ts',
      'mineflayer/../../package.json',
      'mineflayer/..\\..\\src\\body\\script_vm.ts',
      'mineflayer/%2e%2e/%2e%2e/src/body/script_vm.ts',
      'mineflayer/.%2e/.%2e/package.json',
      `mineflayer/${relativePath}`,
    ];
    delete (globalThis as Record<string, unknown>)[sentinel];
    const bot = makeBot();
    const { callbacks } = baseCallbacks(bot);
    const vm = createScriptVm(callbacks);
    const outcome = await withTimeout(
      vm.run(
        [
          `const specs = ${JSON.stringify(malicious)};`,
          'const results = [];',
          'for (const spec of specs) {',
          '  try {',
          '    const mod = await importModule(spec);',
          "    results.push('resolved:' + Object.keys(mod).length);",
          '  } catch (e) {',
          '    results.push(e.kind);',
          '  }',
          '}',
          'return results;',
        ].join('\n'),
      ),
      2000,
      '拒绝路径穿越说明符',
    );
    assert.deepEqual(
      JSON.parse(returnedOf(outcome) ?? '[]'),
      malicious.map(() => 'bad_argument'),
    );
    assert.equal((globalThis as Record<string, unknown>)[sentinel], undefined, '穿越目标模块不应执行');
  } finally {
    delete (globalThis as Record<string, unknown>)[sentinel];
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test('vm importModule 在会话结束后被拒绝', async () => {
  {
    const bot = makeBot();
    const { callbacks } = baseCallbacks(bot);
    const vm = createScriptVm(callbacks);
    const p = vm.run(
      [
        'bot.signalRef = signal;',
        "signal.addEventListener('abort', () => {",
        "  importModule('vec3').then(",
        "    () => { bot.caught = 'resolved'; },",
        '    (e) => { bot.caught = e.kind; },',
        '  );',
        '});',
        'await sleep(10000);',
        "return 'slept';",
      ].join('\n'),
    );
    await waitFor(() => bot.signalRef != null);
    vm.terminate();
    const outcome = await withTimeout(p, 1000, 'abort 回调 importModule');
    assert.equal(failureOf(outcome).kind, 'failed');
    await waitFor(() => bot.caught !== '');
    assert.equal(bot.caught, 'failed');
  }

  {
    const bot = makeBot();
    const { callbacks } = baseCallbacks(bot);
    const vm = createScriptVm(callbacks);
    const p = vm.run(
      [
        'try {',
        '  await sleep(10000);',
        '} catch {',
        '  try {',
        "    await importModule('vec3');",
        "    bot.caught = 'resolved';",
        '  } catch (e) {',
        '    bot.caught = e.kind;',
        '  }',
        '}',
        'return bot.caught;',
      ].join('\n'),
    );
    vm.terminate();
    const outcome = await withTimeout(p, 1000, 'terminate 后 importModule');
    assert.equal(returnedOf(outcome), 'failed');
    assert.equal(bot.caught, 'failed');
  }

  {
    const bot = makeBot();
    const { callbacks } = baseCallbacks(bot);
    const vm = createScriptVm(callbacks);
    const p = vm.run(
      [
        "const pending = importModule('vec3');",
        'try {',
        '  const mod = await pending;',
        "  bot.caught = 'resolved:' + typeof mod.Vec3;",
        '} catch (e) {',
        "  bot.caught = 'rejected:' + e.kind;",
        '}',
        'return bot.caught;',
      ].join('\n'),
    );
    vm.terminate();
    const outcome = await withTimeout(p, 1000, '在飞 import 完成时已终止');
    assert.equal(returnedOf(outcome), 'rejected:failed');
    assert.equal(bot.caught, 'rejected:failed');
  }
});

test('vm 错误定位、分类与返回值格式', async () => {
  const run = async (code: string): Promise<ScriptVmOutcome> => {
    const bot = makeBot();
    const { callbacks } = baseCallbacks(bot);
    return createScriptVm(callbacks).run(code);
  };

  const syntax = failureOf(await run('const x = ;'));
  assert.equal(syntax.kind, 'syntax');
  assert.equal(syntax.line, 1);
  assert.equal(syntax.source, 'const x = ;');

  const eofSyntax = failureOf(await run('const x = {'));
  assert.equal(eofSyntax.kind, 'syntax');
  assert.equal(eofSyntax.line, 1);
  assert.equal(eofSyntax.source, 'const x = {');

  const multiLineEofSyntax = failureOf(await run('const x = {\n  a: 1,'));
  assert.equal(multiLineEofSyntax.kind, 'syntax');
  assert.equal(multiLineEofSyntax.line, 2);
  assert.equal(multiLineEofSyntax.source, '  a: 1,');

  const runtime = failureOf(await run('const a = 1;\nmissingFn();'));
  assert.equal(runtime.kind, 'runtime');
  assert.equal(runtime.line, 2);
  assert.equal(runtime.source, 'missingFn();');

  const runtimeSyntax = failureOf(await run("JSON.parse('{');"));
  assert.equal(runtimeSyntax.kind, 'runtime');
  assert.equal(runtimeSyntax.line, 1);

  const kindedCode = "throw Object.assign(new Error('自定义错误'), { kind: 'bad_argument' });";
  const kinded = failureOf(await run(kindedCode));
  assert.equal(kinded.kind, 'bad_argument');
  assert.equal(kinded.message, '自定义错误');
  assert.equal(kinded.line, 1);
  assert.equal(kinded.source, kindedCode);

  assert.equal(returnedOf(await run('return undefined;')), null);
  assert.equal(returnedOf(await run("return 'hello';")), 'hello');
  assert.equal(returnedOf(await run('return { a: 1, b: [2] };')), JSON.stringify({ a: 1, b: [2] }, null, 2));
  assert.equal(returnedOf(await run('const o = {}; o.self = o; return o;')), '[object Object]');
  assert.equal(
    returnedOf(await run("return { toJSON() { throw new Error('x'); }, toString() { throw new Error('y'); } };")),
    '[不可序列化的返回值]',
  );
});

test('vm signal 与会话终止', async () => {
  {
    const bot = makeBot();
    const { callbacks } = baseCallbacks(bot);
    const vm = createScriptVm(callbacks);
    const outcome = await vm.run(
      [
        'bot.signalRef = signal;',
        "signal.addEventListener('abort', () => { bot.aborted = true; });",
        'return signal.aborted;',
      ].join('\n'),
    );
    assert.equal(returnedOf(outcome), 'false');
    assert.equal(bot.signalRef?.aborted, true);
    assert.equal(bot.aborted, true);
  }

  {
    const bot = makeBot();
    const { callbacks } = baseCallbacks(bot);
    const vm = createScriptVm(callbacks);
    const outcome = await vm.run(['bot.signalRef = signal;', "throw new Error('boom');"].join('\n'));
    assert.equal(failureOf(outcome).kind, 'runtime');
    assert.equal(bot.signalRef?.aborted, true);
  }

  {
    const bot = makeBot();
    const { callbacks } = baseCallbacks(bot);
    const vm = createScriptVm(callbacks);
    const code = [
      'bot.signalRef = signal;',
      "signal.addEventListener('abort', () => { bot.aborted = true; });",
      'setInterval(() => { bot.ticks += 1; }, 5);',
      'try {',
      '  await sleep(10000);',
      "  return 'slept';",
      '} catch (e) {',
      '  bot.caught = e.kind;',
      "  return 'caught:' + e.kind;",
      '}',
    ].join('\n');
    const p = vm.run(code);
    await waitFor(() => bot.signalRef != null);
    vm.terminate();
    assert.doesNotThrow(() => vm.terminate());
    const outcome = await withTimeout(p, 1000, 'terminate 后 run');
    assert.equal(returnedOf(outcome), 'caught:failed');
    assert.equal(bot.aborted, true);
    assert.equal(bot.caught, 'failed');
    assert.equal(bot.signalRef?.aborted, true);
    const frozen = bot.ticks;
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(bot.ticks, frozen, 'terminate 后计时应停止');
  }

  {
    const bot = makeBot();
    const { callbacks } = baseCallbacks(bot);
    const vm = createScriptVm(callbacks);
    const p = vm.run("await sleep(10000);\nreturn 'x';");
    vm.terminate();
    const outcome = await withTimeout(p, 1000, 'terminate 未捕获 sleep');
    assert.equal(failureOf(outcome).kind, 'failed');
  }
});

test('vm sleep 参数校验', async () => {
  const bot = makeBot();
  const { callbacks } = baseCallbacks(bot);
  const vm = createScriptVm(callbacks);
  const outcome = await vm.run(
    [
      'const out = [];',
      'for (const ms of [-1, NaN, Infinity, -Infinity]) {',
      '  try {',
      '    await sleep(ms);',
      "    out.push('resolved');",
      '  } catch (e) {',
      "    out.push((e instanceof TypeError ? 'TypeError:' : 'other:') + e.message);",
      '  }',
      '}',
      'return out;',
    ].join('\n'),
  );
  assert.deepEqual(JSON.parse(returnedOf(outcome) ?? '[]'), [
    'TypeError:sleep 需要非负毫秒数',
    'TypeError:sleep 需要非负毫秒数',
    'TypeError:sleep 需要非负毫秒数',
    'TypeError:sleep 需要非负毫秒数',
  ]);
});

test('vm 注入动作函数、观察接口与 reflexes 覆盖', async () => {
  const bot = makeBot();
  const { callbacks, calls, overrides, printed } = baseCallbacks(bot);
  const vm = createScriptVm(callbacks);
  const outcome = await vm.run(
    [
      'const a = await goTo();',
      'const b = await goTo({ x: 1, y: 2 });',
      'const state = await observe();',
      "const near = await locateBlock('oak_log');",
      "const near32 = await locateBlock('oak_log', 32);",
      "await reflexes.claim('combat', 'mlg');",
      "await reflexes.release('mlg');",
      "print('hello', 42, { a: 1 });",
      "console.error('oops');",
      'return { a, b, health: state.body.health, near, near32 };',
    ].join('\n'),
  );
  const value = JSON.parse(returnedOf(outcome) ?? 'null') as {
    a: string;
    b: string;
    health: number;
    near: { name: string; radius: number };
    near32: { name: string; radius: number };
  };
  assert.equal(value.a, 'goTo:{}');
  assert.equal(value.b, 'goTo:{"x":1,"y":2}');
  assert.equal(value.health, 20);
  assert.deepEqual(value.near, { name: 'oak_log', radius: 64 });
  assert.deepEqual(value.near32, { name: 'oak_log', radius: 32 });
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    { name: 'goTo', args: {} },
    { name: 'goTo', args: { x: 1, y: 2 } },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(overrides)), [['combat', 'mlg'], ['combat']]);
  assert.deepEqual(printed, ['hello 42 {"a":1}', 'oops']);
});

test('vm reflexes 并发 claim/release 串行并保持宿主与本地一致', async () => {
  const bot = makeBot();
  const { callbacks, overrides } = baseCallbacks(bot);
  const vm = createScriptVm(callbacks);
  const outcome = await vm.run(
    [
      "await Promise.all([reflexes.claim('combat'), reflexes.claim('flee')]);",
      "await reflexes.claim('eat');",
      "await Promise.all([reflexes.release('combat'), reflexes.release('flee')]);",
      "await reflexes.release('eat');",
      "await Promise.all([reflexes.claim('mlg'), reflexes.claim('hunt')]);",
      'await reflexes.release();',
      "return 'done';",
    ].join('\n'),
  );
  assert.equal(returnedOf(outcome), 'done');
  assert.deepEqual(JSON.parse(JSON.stringify(overrides)), [
    ['combat'],
    ['combat', 'flee'],
    ['combat', 'flee', 'eat'],
    ['flee', 'eat'],
    ['eat'],
    [],
    ['mlg'],
    ['mlg', 'hunt'],
    [],
  ]);
});

test('vm reflexes 单次 setOverrides 失败后后续操作继续', async () => {
  const bot = makeBot();
  const { callbacks, overrides } = baseCallbacks(bot);
  let fail = true;
  callbacks.setOverrides = async (names) => {
    overrides.push(names);
    if (fail) {
      fail = false;
      throw new ScriptApiError('failed', '覆盖失败');
    }
    return null;
  };
  const vm = createScriptVm(callbacks);
  const outcome = await withTimeout(
    vm.run(
      [
        'const out = [];',
        "try { await reflexes.claim('combat'); out.push('claim1-ok'); } catch (e) { out.push(e.kind); }",
        "await reflexes.claim('flee');",
        "await reflexes.release('flee');",
        'return out;',
      ].join('\n'),
    ),
    1000,
    'reflexes 失败后继续',
  );
  assert.deepEqual(JSON.parse(returnedOf(outcome) ?? '[]'), ['failed']);
  assert.deepEqual(JSON.parse(JSON.stringify(overrides)), [['combat'], ['flee'], []]);
});

test('vm 宿主回调拒绝转成带 kind 的上下文 Error', async () => {
  const bot = makeBot();
  const { callbacks } = baseCallbacks(bot);
  callbacks.actions = ['goTo', 'bad'];
  callbacks.action = async (name) => {
    if (name === 'bad') throw new ScriptApiError('bad_argument', '参数不对');
    throw new Error('普通失败');
  };
  callbacks.observe = async () => {
    throw new ScriptApiError('failed', '观测失败');
  };
  const vm = createScriptVm(callbacks);
  const outcome = await vm.run(
    [
      'const out = [];',
      'try { await bad({}); } catch (e) { out.push((e instanceof Error) + ":" + e.kind + ":" + e.message); }',
      'try { await goTo({}); } catch (e) { out.push((e instanceof Error) + ":" + e.kind + ":" + e.message); }',
      'try { await observe(); } catch (e) { out.push((e instanceof Error) + ":" + e.kind + ":" + e.message); }',
      'return out;',
    ].join('\n'),
  );
  assert.deepEqual(JSON.parse(returnedOf(outcome) ?? '[]'), [
    'true:bad_argument:参数不对',
    'true:failed:普通失败',
    'true:failed:观测失败',
  ]);
});

test('vm 注入运行时对象与 queueMicrotask', async () => {
  const bot = makeBot();
  const { callbacks } = baseCallbacks(bot);
  const vm = createScriptVm(callbacks);
  const outcome = await vm.run(
    [
      "const url = new URL('https://example.com/a?b=1');",
      'const encoder = new TextEncoder();',
      'const decoder = new TextDecoder();',
      "const decoded = decoder.decode(encoder.encode('hi'));",
      "const hex = Buffer.from('ok', 'utf8').toString('hex');",
      'const controller = new AbortController();',
      'let micro = "";',
      "queueMicrotask(() => { micro = 'ran'; });",
      'await sleep(0);',
      'return { href: url.href, path: url.pathname, decoded, hex, aborted: controller.signal.aborted, micro };',
    ].join('\n'),
  );
  const value = JSON.parse(returnedOf(outcome) ?? 'null') as {
    href: string;
    path: string;
    decoded: string;
    hex: string;
    aborted: boolean;
    micro: string;
  };
  assert.equal(value.href, 'https://example.com/a?b=1');
  assert.equal(value.path, '/a');
  assert.equal(value.decoded, 'hi');
  assert.equal(value.hex, '6f6b');
  assert.equal(value.aborted, false);
  assert.equal(value.micro, 'ran');
});
