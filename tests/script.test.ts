/** 身体侧脚本运行时：受控 API、错误、模型指定超时、挂起恢复与进程内 bot 暴露。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ActionContext } from '../src/shared/body.ts';
import { createScriptPrimitive } from '../src/body/script.ts';
import type { ScriptHost } from '../src/body/script.ts';

const waitFor = async (check: () => boolean, timeoutMs = 5000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('waitFor 超时');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

interface Hold {
  signal: AbortSignal;
  resolve: (text: string) => void;
  reject: (error: Error) => void;
}

type HostBot = EventEmitter & {
  name: string;
  ticks: number;
  aborted: boolean;
  caught: string;
  catchKind: string;
  catchMessage: string;
  finallyRan: boolean;
  slowKind: string;
  observeKind: string;
  lateKind: string;
  endAborted: boolean;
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
  bot.catchKind = '';
  bot.catchMessage = '';
  bot.finallyRan = false;
  bot.slowKind = '';
  bot.observeKind = '';
  bot.lateKind = '';
  bot.endAborted = false;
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

function makeHost() {
  const bot = makeBot();
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const resumes: Array<{ name: string; args: Record<string, unknown>; checkpoint: unknown }> = [];
  const overrides: string[][] = [];
  let active = 0;
  let maxActive = 0;
  const host: ScriptHost = {
    bot,
    actions: ['goTo', 'craft', 'slow', 'observeLike'],
    validateAction(name, args) {
      if (!['goTo', 'craft', 'slow', 'observeLike'].includes(name)) {
        return { ok: false, message: `没有可用的动作：${name}` };
      }
      if (args != null && (typeof args !== 'object' || Array.isArray(args))) {
        return { ok: false, message: '动作参数必须是对象' };
      }
      if (name === 'goTo' && typeof (args as { x?: unknown }).x !== 'number') {
        return { ok: false, message: 'goTo 缺少数字参数 x' };
      }
      return { ok: true, args: { ...(args as Record<string, unknown>), descriptions: '脚本调用' } };
    },
    async invoke(name, args) {
      calls.push({ name, args });
      active += 1;
      maxActive = Math.max(maxActive, active);
      try {
        if (name === 'slow') await new Promise((resolve) => setTimeout(resolve, 20));
        return `${name}:${JSON.stringify(args)}`;
      } finally {
        active -= 1;
      }
    },
    async resume(name, args, _context, checkpoint) {
      resumes.push({ name, args, checkpoint });
      active += 1;
      maxActive = Math.max(maxActive, active);
      try {
        return `${name}:resumed:${JSON.stringify(args)}`;
      } finally {
        active -= 1;
      }
    },
    canResume: (name) => name === 'goTo' || name === 'slow',
    observe: () => ({ body: { health: 20 }, position: { x: 1, y: 64, z: 2 } }),
    locateBlock: (name, radius) => (name === 'oak_log' ? { name, x: 3, y: 64, z: 4, distance: 5, radius } : null),
    reflexNames: ['mlg', 'flee', 'combat', 'eat', 'hunt', 'pickup', 'locked'],
    overridableReflexes: ['mlg', 'flee', 'combat', 'eat', 'hunt', 'pickup'],
  };
  return { host, bot, calls, resumes, overrides, maxActive: () => maxActive };
}

function makeContext(overridesLog: string[][] = []): ActionContext {
  return {
    signal: new AbortController().signal,
    origin: 'model',
    checkpoint: () => {},
    overrides: (names) => overridesLog.push([...names]),
  };
}

test('脚本能调用动作并完整返回输出与返回值', async () => {
  const h = makeHost();
  const { primitive, shutdown } = createScriptPrimitive(h.host);
  try {
    const text = await primitive(
      {
        code: [
          'const r = await goTo({ x: 1, y: 64, z: 2 });',
          "print('走了', r);",
          'return { ok: true, text: r };',
        ].join('\n'),
        timeoutSeconds: 30,
      },
      makeContext(),
    );
    assert.match(text, /返回值：/);
    assert.match(text, /"ok": true/);
    assert.match(text, /输出：/);
    assert.match(text, /走了 goTo:/);
    assert.equal(h.calls.length, 1);
    assert.equal(h.calls[0]?.name, 'goTo');
    assert.equal(h.calls[0]?.args.descriptions, '脚本调用');
  } finally {
    shutdown();
  }
});

test('参数错误是脚本可捕获的带 kind 业务错误', async () => {
  const h = makeHost();
  const { primitive, shutdown } = createScriptPrimitive(h.host);
  try {
    const text = await primitive(
      {
        code: [
          'try {',
          '  await goTo({});',
          "  return 'no-error';",
          '} catch (e) {',
          "  return e.kind + ':' + e.message;",
          '}',
        ].join('\n'),
        timeoutSeconds: 30,
      },
      makeContext(),
    );
    assert.match(text, /返回值：\nbad_argument:/);
    assert.match(text, /goTo 缺少数字参数 x/);
  } finally {
    shutdown();
  }
});

test('运行时错误带行号与源码行', async () => {
  const h = makeHost();
  const { primitive, shutdown } = createScriptPrimitive(h.host);
  try {
    const text = await primitive(
      { code: ['const a = 1;', 'await missingFn();'].join('\n'), timeoutSeconds: 30 },
      makeContext(),
    );
    assert.match(text, /脚本失败（runtime）/);
    assert.match(text, /missingFn/);
    assert.match(text, /第 2 行：await missingFn\(\);/);
  } finally {
    shutdown();
  }
});

test('语法错误带源码行', async () => {
  const h = makeHost();
  const { primitive, shutdown } = createScriptPrimitive(h.host);
  try {
    const text = await primitive({ code: 'const x = ;', timeoutSeconds: 30 }, makeContext());
    assert.match(text, /脚本失败（syntax）/);
    assert.match(text, /第 1 行：const x = ;/);
  } finally {
    shutdown();
  }
});

test('运行时 SyntaxError 归为 runtime，不冒充编译期语法错误', async () => {
  const h = makeHost();
  const { primitive, shutdown } = createScriptPrimitive(h.host);
  try {
    const text = await primitive({ code: "JSON.parse('{');", timeoutSeconds: 30 }, makeContext());
    assert.match(text, /脚本失败（runtime）/);
    assert.match(text, /第 1 行：JSON\.parse/);
  } finally {
    shutdown();
  }
});

test('observe 与 locateBlock 返回结构化只读数据', async () => {
  const h = makeHost();
  const { primitive, shutdown } = createScriptPrimitive(h.host);
  try {
    const text = await primitive(
      {
        code: [
          'const s = await observe();',
          "const b = await locateBlock('oak_log', 32);",
          'return { health: s.body.health, b };',
        ].join('\n'),
        timeoutSeconds: 30,
      },
      makeContext(),
    );
    assert.match(text, /"health": 20/);
    assert.match(text, /"x": 3/);
    assert.match(text, /"radius": 32/);
  } finally {
    shutdown();
  }
});

test('反射覆盖声明经宿主下发；mlg 可声明，不可覆盖的反射被拒绝', async () => {
  const h = makeHost();
  const log: string[][] = [];
  const { primitive, shutdown } = createScriptPrimitive(h.host);
  try {
    const text = await primitive(
      {
        code: [
          "await reflexes.claim('combat', 'flee', 'hunt', 'mlg');",
          "await reflexes.release('flee');",
          "try { await reflexes.claim('locked'); return 'no'; } catch (e) { return e.kind + ':' + e.message; }",
        ].join('\n'),
        timeoutSeconds: 30,
      },
      makeContext(log),
    );
    assert.match(text, /bad_argument:.*不可覆盖/);
    assert.deepEqual(log[0], ['combat', 'flee', 'hunt', 'mlg'], 'mlg 可被脚本声明负责');
    assert.deepEqual(log[1], ['combat', 'hunt', 'mlg']);
  } finally {
    shutdown();
  }
});

test('能力调用次数没有上限', async () => {
  const h = makeHost();
  const { primitive, shutdown } = createScriptPrimitive(h.host);
  try {
    const text = await primitive(
      {
        code: ['for (let i = 0; i < 205; i++) await observe();', "return 'all-done';"].join('\n'),
        timeoutSeconds: 30,
      },
      makeContext(),
    );
    assert.match(text, /返回值：\nall-done/);
  } finally {
    shutdown();
  }
});

test('超时由模型指定：等待型脚本到点以 timeout 结束', async () => {
  const h = makeHost();
  const { primitive, shutdown } = createScriptPrimitive(h.host);
  try {
    const started = Date.now();
    const text = await primitive({ code: "await sleep(5000); return 'done';", timeoutSeconds: 1 }, makeContext());
    const elapsed = Date.now() - started;
    assert.ok(elapsed >= 900 && elapsed < 3000, `应在模型指定的 1 秒左右停止，实际 ${elapsed}ms`);
    assert.match(text, /脚本失败（timeout）/);
    assert.match(text, /指定超时（1 秒）/);
  } finally {
    shutdown();
  }
});

test('超时拒绝等待中的受控动作并执行脚本 catch/finally', async () => {
  const h = makeHost();
  h.host.invoke = async (name, args, context) => {
    h.calls.push({ name, args });
    return new Promise<string>((_resolve, reject) => {
      context.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
  };
  const { primitive, shutdown } = createScriptPrimitive(h.host);
  try {
    const code = [
      'try {',
      '  await slow({});',
      "  bot.catchKind = 'none';",
      '} catch (e) {',
      '  bot.catchKind = e.kind;',
      '  bot.catchMessage = e.message;',
      '} finally {',
      '  bot.finallyRan = true;',
      '}',
    ].join('\n');
    const text = await primitive({ code, timeoutSeconds: 1 }, makeContext());
    assert.match(text, /脚本失败（timeout）/);
    await waitFor(() => h.bot.catchKind === 'failed' && h.bot.finallyRan === true);
    assert.equal(h.bot.catchMessage, '脚本会话已结束');
  } finally {
    shutdown();
  }
});

test('墙钟超时计入挂起时间；挂起期间到点后恢复直接收到超时回执', async () => {
  const h = makeHost();
  let hold: Hold | null = null;
  h.host.invoke = async (name, args, context) => {
    h.calls.push({ name, args });
    return new Promise<string>((resolve, reject) => {
      hold = { signal: context.signal, resolve, reject };
      context.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
  };
  const { primitive, shutdown } = createScriptPrimitive(h.host);
  try {
    const code = "await goTo({ x: 1 }); return 'done';";
    const p1 = primitive({ code, timeoutSeconds: 1 }, makeContext());
    await waitFor(() => hold != null);
    await primitive.suspend({ code, timeoutSeconds: 1 }, makeContext());
    assert.equal(await p1, '');
    await new Promise((resolve) => setTimeout(resolve, 1150));
    const text = await primitive.resume({ code, timeoutSeconds: 1 }, makeContext(), { scriptId: 'x' });
    assert.match(text, /脚本失败（timeout）/);
    assert.match(text, /指定超时（1 秒）/);
  } finally {
    shutdown();
  }
});

test('timeoutSeconds 必须是正整数', async () => {
  const h = makeHost();
  const { primitive, shutdown } = createScriptPrimitive(h.host);
  try {
    const text = await primitive({ code: 'return 1;', timeoutSeconds: 0 }, makeContext());
    assert.match(text, /timeoutSeconds/);
  } finally {
    shutdown();
  }
});

test('超时后脚本内 signal 被 abort，且超时回执正确', async () => {
  const h = makeHost();
  const { primitive, shutdown } = createScriptPrimitive(h.host);
  try {
    const code = [
      'bot.signalRef = signal;',
      "signal.addEventListener('abort', () => { bot.aborted = true; });",
      'await sleep(5000);',
      "return 'done';",
    ].join('\n');
    const text = await primitive({ code, timeoutSeconds: 1 }, makeContext());
    assert.match(text, /脚本失败（timeout）/);
    assert.match(text, /指定超时（1 秒）/);
    assert.equal(h.bot.signalRef?.aborted, true);
    assert.equal(h.bot.aborted, true);
  } finally {
    shutdown();
  }
});

test('反射挂起保留脚本现场，恢复后从原调用处继续，不重复执行已完步骤', async () => {
  const h = makeHost();
  let firstHold: Hold | null = null;
  h.host.invoke = async (name, args, context) => {
    h.calls.push({ name, args });
    if ((args as { x?: number }).x === 1) {
      return new Promise<string>((resolve, reject) => {
        firstHold = {
          signal: context.signal,
          resolve,
          reject,
        };
        context.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    }
    return `${name}:${JSON.stringify(args)}`;
  };
  const { primitive, shutdown } = createScriptPrimitive(h.host);
  try {
    const code = [
      'const a = await goTo({ x: 1 });',
      "print('a=' + a);",
      'const b = await goTo({ x: 2 });',
      "print('b=' + b);",
      "return 'done';",
    ].join('\n');
    const p1 = primitive({ code, timeoutSeconds: 30 }, makeContext());
    await waitFor(() => firstHold != null);
    await primitive.suspend({ code, timeoutSeconds: 30 }, makeContext());
    assert.equal(await p1, '', '挂起时本次尝试以占位结算，由 Runner 丢弃');

    const p2 = primitive.resume({ code, timeoutSeconds: 30 }, makeContext(), { scriptId: 'x' });
    const text = await p2;
    assert.equal(h.resumes.length, 1);
    assert.equal(h.resumes[0]?.name, 'goTo');
    assert.match(text, /a=goTo:resumed/);
    assert.match(text, /b=goTo:\{"x":2/);
    assert.match(text, /返回值：\ndone/);
    assert.equal(h.calls.filter((c) => c.name === 'goTo').length, 2, '第一次调用不被重放 execute，只走 resume');
  } finally {
    shutdown();
  }
});

test('反射挂起期间脚本内 signal 不 abort，恢复并正常结束后才 abort', async () => {
  const h = makeHost();
  let hold: Hold | null = null;
  h.host.invoke = async (name, args, context) => {
    h.calls.push({ name, args });
    return new Promise<string>((resolve, reject) => {
      hold = { signal: context.signal, resolve, reject };
      context.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
  };
  const { primitive, shutdown } = createScriptPrimitive(h.host);
  try {
    const code = [
      'bot.signalRef = signal;',
      "signal.addEventListener('abort', () => { bot.aborted = true; });",
      'const r = await goTo({ x: 1 });',
      'bot.endAborted = signal.aborted;',
      "return 'done:' + r;",
    ].join('\n');
    const p1 = primitive({ code, timeoutSeconds: 30 }, makeContext());
    await waitFor(() => hold != null);
    await primitive.suspend({ code, timeoutSeconds: 30 }, makeContext());
    assert.equal(await p1, '');
    assert.equal(h.bot.signalRef?.aborted, false, '挂起不 abort 脚本内 signal');
    assert.equal(h.bot.aborted, false);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(h.bot.signalRef?.aborted, false, '挂起期间持续不 abort 脚本内 signal');
    assert.equal(h.bot.aborted, false);

    const text = await primitive.resume({ code, timeoutSeconds: 30 }, makeContext(), { scriptId: 'x' });
    assert.match(text, /返回值：/);
    assert.match(text, /done:goTo:resumed/);
    assert.equal(h.bot.endAborted, false, '恢复运行期间 signal 仍未 abort');
    assert.equal(h.bot.signalRef?.aborted, true, '正常结束后 abort 脚本内 signal');
    assert.equal(h.bot.aborted, true);
  } finally {
    shutdown();
  }
});

test('不可续做动作被抢占时，脚本调用处收到可捕获的 interrupted 错误', async () => {
  const h = makeHost();
  let craftHold: Hold | null = null;
  h.host.invoke = async (name, args, context) => {
    h.calls.push({ name, args });
    return new Promise<string>((resolve, reject) => {
      craftHold = { signal: context.signal, resolve, reject };
      context.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
  };
  const { primitive, shutdown } = createScriptPrimitive(h.host);
  try {
    const code = [
      'try {',
      "  await craft({ item: 'plank' });",
      "  return 'ok';",
      '} catch (e) {',
      "  return 'caught:' + e.kind;",
      '}',
    ].join('\n');
    const p1 = primitive({ code, timeoutSeconds: 30 }, makeContext());
    await waitFor(() => craftHold != null);
    await primitive.suspend({ code, timeoutSeconds: 30 }, makeContext());
    assert.equal(await p1, '');
    const text = await primitive.resume({ code, timeoutSeconds: 30 }, makeContext(), { scriptId: 'x' });
    assert.match(text, /caught:interrupted/);
    assert.equal(h.resumes.length, 0, '不可续做动作不走 resume');
  } finally {
    shutdown();
  }
});

test('并发 Promise.all 的动作严格串行执行', async () => {
  const h = makeHost();
  const { primitive, shutdown } = createScriptPrimitive(h.host);
  try {
    const text = await primitive(
      {
        code: ['const [a, b] = await Promise.all([slow({ id: 1 }), slow({ id: 2 })]);', 'return [a, b];'].join('\n'),
        timeoutSeconds: 30,
      },
      makeContext(),
    );
    assert.equal(h.maxActive(), 1, '同一时刻只允许一个原语在跑');
    assert.ok(text.includes('id\\":1'), text);
    assert.ok(text.includes('id\\":2'), text);
  } finally {
    shutdown();
  }
});

test('脚本直接持有真实 bot 对象且标准 JS 可用', async () => {
  const h = makeHost();
  const { primitive, shutdown } = createScriptPrimitive(h.host);
  try {
    const text = await primitive(
      {
        code: [
          'const before = bot.name;',
          "bot.name = 'Changed';",
          'const got = await new Promise((resolve) => {',
          "  bot.once('ping', (a, b) => resolve([a, b]));",
          '  bot.trigger();',
          '});',
          "const evalValue = eval('1 + 1');",
          'return {',
          '  before,',
          '  name: bot.name,',
          '  sync: bot.syncDouble(4),',
          '  async: await bot.asyncDouble(5),',
          '  nested: bot.nested.value,',
          '  client: bot._client.connected,',
          '  got,',
          '  evalValue,',
          "  hasFunction: typeof Function === 'function',",
          '};',
        ].join('\n'),
        timeoutSeconds: 30,
      },
      makeContext(),
    );
    assert.match(text, /"before": "Bot"/);
    assert.match(text, /"name": "Changed"/);
    assert.match(text, /"sync": 8/);
    assert.match(text, /"async": 10/);
    assert.match(text, /"nested": 7/);
    assert.match(text, /"client": true/);
    assert.match(text, /"got": \[\n\s+"first",\n\s+42\n\s+\]/);
    assert.match(text, /"evalValue": 2/);
    assert.match(text, /"hasFunction": true/);
    assert.equal(h.bot.name, 'Changed');
  } finally {
    shutdown();
  }
});

test('脚本定时器在会话结束时清理', async () => {
  const h = makeHost();
  const { primitive, shutdown } = createScriptPrimitive(h.host);
  try {
    const text = await primitive(
      {
        code: ['setInterval(() => { bot.ticks += 1; }, 5);', 'await sleep(30);', "return 'done';"].join('\n'),
        timeoutSeconds: 30,
      },
      makeContext(),
    );
    assert.match(text, /返回值：\ndone/);
    const frozen = h.bot.ticks;
    assert.ok(frozen > 0, `定时器应在会话期间运行，ticks=${frozen}`);
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(h.bot.ticks, frozen, '会话结束后定时器应被清理');
  } finally {
    shutdown();
  }
});

test('脚本定时器回调异常以 runtime 结束会话', async () => {
  const h = makeHost();
  const { primitive, shutdown } = createScriptPrimitive(h.host);
  try {
    const text = await primitive(
      {
        code: ['setTimeout(() => {', '  missingTimerFn();', '}, 0);', 'await sleep(5000);'].join('\n'),
        timeoutSeconds: 30,
      },
      makeContext(),
    );
    assert.match(text, /脚本失败（runtime）/);
    assert.match(text, /missingTimerFn/);
    assert.match(text, /第 2 行：  missingTimerFn\(\);/);
  } finally {
    shutdown();
  }
});

test('会话结束时 signal abort 且挂起的 sleep 被拒绝', async () => {
  const h = makeHost();
  const { primitive, shutdown } = createScriptPrimitive(h.host);
  try {
    const code = [
      'bot.signalRef = signal;',
      "signal.addEventListener('abort', () => { bot.aborted = true; });",
      'try {',
      '  await sleep(5000);',
      "  return 'slept';",
      '} catch (e) {',
      '  bot.caught = e.kind;',
      "  return 'caught:' + e.kind;",
      '}',
    ].join('\n');
    const p = primitive({ code, timeoutSeconds: 30 }, makeContext());
    await waitFor(() => h.bot.signalRef != null);
    const stopped = await primitive.stop(makeContext(), undefined);
    assert.equal(stopped, '');
    assert.equal(await p, '');
    assert.equal(h.bot.signalRef?.aborted, true);
    await waitFor(() => h.bot.aborted && h.bot.caught === 'failed');
  } finally {
    shutdown();
  }
});

test('Stop 拒绝当前与排队的受控调用并执行脚本 catch/finally', async () => {
  const h = makeHost();
  let hold: Hold | null = null;
  let cleanupName = '';
  h.host.invoke = async (name, args, context) => {
    h.calls.push({ name, args });
    return new Promise<string>((resolve, reject) => {
      hold = { signal: context.signal, resolve, reject };
      context.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
  };
  h.host.stop = async (name) => {
    cleanupName = name;
    return `清理 ${name}`;
  };
  const { primitive, shutdown } = createScriptPrimitive(h.host);
  try {
    const code = [
      'try {',
      '  await Promise.all([',
      '    slow({ id: 1 }).catch((e) => { bot.slowKind = e.kind; throw e; }),',
      '    observe().catch((e) => { bot.observeKind = e.kind; throw e; }),',
      '  ]);',
      '} catch (e) {',
      '  bot.catchKind = e.kind;',
      '  bot.catchMessage = e.message;',
      '} finally {',
      '  try {',
      '    await observe();',
      "    bot.lateKind = 'resolved';",
      '  } catch (e) {',
      '    bot.lateKind = e.kind;',
      '  }',
      '  bot.finallyRan = true;',
      '}',
    ].join('\n');
    const p = primitive({ code, timeoutSeconds: 30 }, makeContext());
    await waitFor(() => hold != null);
    const stopped = await primitive.stop(makeContext(), undefined);
    assert.equal(stopped, '清理 slow');
    assert.equal(cleanupName, 'slow');
    assert.equal(await p, '');
    await waitFor(
      () =>
        h.bot.slowKind === 'failed' &&
        h.bot.observeKind === 'failed' &&
        h.bot.catchKind === 'failed' &&
        h.bot.catchMessage === '脚本会话已结束' &&
        h.bot.lateKind === 'failed' &&
        h.bot.finallyRan === true,
    );
    assert.equal(h.calls.length, 1, '排队中的 observe 不应被执行');
  } finally {
    shutdown();
  }
});

const hostileReasons: ReadonlyArray<() => unknown> = [
  () => Object.create(null),
  () =>
    new Proxy(
      {},
      {
        get() {
          throw new Error('get');
        },
        getPrototypeOf() {
          throw new Error('proto');
        },
      },
    ),
  () => ({
    get message(): string {
      throw new Error('message');
    },
    get kind(): string {
      throw new Error('kind');
    },
    toString(): string {
      throw new Error('toString');
    },
  }),
  () => {
    const error = new Error('x');
    Object.defineProperty(error, 'message', {
      get() {
        throw new Error('message');
      },
    });
    Object.defineProperty(error, 'toString', {
      value() {
        throw new Error('toString');
      },
    });
    return error;
  },
];

test('宿主 invoke 拒绝不可字符串化值：脚本收到 failed 且会话不悬挂、无未处理拒绝', async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown): void => {
    unhandled.push(reason);
  };
  process.on('unhandledRejection', onUnhandled);
  try {
    for (const makeReason of hostileReasons) {
      const h = makeHost();
      const { primitive, shutdown } = createScriptPrimitive(h.host);
      try {
        h.host.invoke = () => Promise.reject(makeReason());
        const code = [
          'const out = [];',
          'try {',
          '  await goTo({ x: 1 });',
          "  out.push('no-error');",
          '} catch (e) {',
          "  out.push(e.kind + ':' + e.message);",
          '}',
          'const state = await observe();',
          'return { out, health: state.body.health };',
        ].join('\n');
        const text = await primitive({ code, timeoutSeconds: 2 }, makeContext());
        assert.match(text, /返回值：/);
        assert.match(text, /failed:\[unprintable\]/);
        assert.match(text, /"health": 20/);
      } finally {
        shutdown();
      }
    }
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(unhandled, [], '不应产生未处理拒绝');
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('宿主 invoke 同步抛不可字符串化值也按 failed 结算', async () => {
  const h = makeHost();
  h.host.invoke = () => {
    throw Object.create(null);
  };
  const { primitive, shutdown } = createScriptPrimitive(h.host);
  try {
    const code = [
      'try {',
      '  await goTo({ x: 1 });',
      "  return 'no-error';",
      '} catch (e) {',
      "  return e.kind + ':' + e.message;",
      '}',
    ].join('\n');
    const text = await primitive({ code, timeoutSeconds: 2 }, makeContext());
    assert.match(text, /返回值：\nfailed:\[unprintable\]/);
  } finally {
    shutdown();
  }
});

test('宿主 observe 与 locateBlock 抛不可字符串化值都转成 failed 且会话继续可用', async () => {
  const cases = [
    {
      method: 'observe',
      call: 'await observe();',
      retry: 'await observe();',
      okPattern: /"health": 20/,
    },
    {
      method: 'locateBlock',
      call: "await locateBlock('oak_log', 8);",
      retry: "await locateBlock('oak_log', 8);",
      okPattern: /"x": 3/,
    },
  ] as const;
  for (const entry of cases) {
    const h = makeHost();
    let first = true;
    if (entry.method === 'observe') {
      const original = h.host.observe;
      h.host.observe = () => {
        if (first) {
          first = false;
          throw Object.create(null);
        }
        return original();
      };
    } else {
      const original = h.host.locateBlock;
      h.host.locateBlock = (name, radius) => {
        if (first) {
          first = false;
          throw Object.create(null);
        }
        return original(name, radius);
      };
    }
    const { primitive, shutdown } = createScriptPrimitive(h.host);
    try {
      const code = [
        'const out = [];',
        'try {',
        `  ${entry.call}`,
        "  out.push('no-error');",
        '} catch (e) {',
        "  out.push(e.kind + ':' + e.message);",
        '}',
        `const retry = ${entry.retry}`,
        'return { out, retry };',
      ].join('\n');
      const text = await primitive({ code, timeoutSeconds: 2 }, makeContext());
      assert.match(text, /返回值：/);
      assert.match(text, /failed:\[unprintable\]/);
      assert.match(text, entry.okPattern);
    } finally {
      shutdown();
    }
  }
});

test('宿主 resume 拒绝不可字符串化值时脚本收到 failed 并正常结束', async () => {
  const h = makeHost();
  let hold: Hold | null = null;
  h.host.invoke = async (name, args, context) => {
    h.calls.push({ name, args });
    return new Promise<string>((resolve, reject) => {
      hold = { signal: context.signal, resolve, reject };
      context.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
  };
  h.host.resume = () => Promise.reject(Object.create(null));
  const { primitive, shutdown } = createScriptPrimitive(h.host);
  try {
    const code = [
      'const out = [];',
      'try {',
      '  await goTo({ x: 1 });',
      "  out.push('no-error');",
      '} catch (e) {',
      "  out.push(e.kind + ':' + e.message);",
      '}',
      'const state = await observe();',
      'return { out, health: state.body.health };',
    ].join('\n');
    const p1 = primitive({ code, timeoutSeconds: 5 }, makeContext());
    await waitFor(() => hold != null);
    await primitive.suspend({ code, timeoutSeconds: 5 }, makeContext());
    assert.equal(await p1, '');
    const text = await primitive.resume({ code, timeoutSeconds: 5 }, makeContext(), { scriptId: 'x' });
    assert.match(text, /返回值：/);
    assert.match(text, /failed:\[unprintable\]/);
    assert.match(text, /"health": 20/);
  } finally {
    shutdown();
  }
});

test('宿主 stop 拒绝不可字符串化值时返回安全清理失败文案', async () => {
  const h = makeHost();
  let hold: Hold | null = null;
  h.host.invoke = async (name, args, context) => {
    h.calls.push({ name, args });
    return new Promise<string>((resolve, reject) => {
      hold = { signal: context.signal, resolve, reject };
      context.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
  };
  h.host.stop = () => Promise.reject(Object.create(null));
  const { primitive, shutdown } = createScriptPrimitive(h.host);
  try {
    const p = primitive({ code: 'await slow({});', timeoutSeconds: 5 }, makeContext());
    await waitFor(() => hold != null);
    const stopped = await primitive.stop(makeContext(), undefined);
    assert.equal(stopped, '脚本内动作清理失败：[unprintable]');
    assert.equal(await p, '');
  } finally {
    shutdown();
  }
});

test('importModule 可加载 vec3 且拒绝 node: 说明符', async () => {
  const h = makeHost();
  const { primitive, shutdown } = createScriptPrimitive(h.host);
  try {
    const text = await primitive(
      {
        code: [
          "const { Vec3 } = await importModule('vec3');",
          'const point = new Vec3(1, 2, 3);',
          'const kinds = [];',
          "for (const spec of ['node:fs', './x']) {",
          '  try {',
          '    await importModule(spec);',
          "    kinds.push('no-error');",
          '  } catch (e) {',
          '    kinds.push(e.kind);',
          '  }',
          '}',
          'return { coords: [point.x, point.y, point.z], kinds };',
        ].join('\n'),
        timeoutSeconds: 30,
      },
      makeContext(),
    );
    assert.match(text, /"coords": \[\n\s+1,\n\s+2,\n\s+3\n\s+\]/);
    assert.match(text, /"kinds": \[\n\s+"bad_argument",\n\s+"bad_argument"\n\s+\]/);
  } finally {
    shutdown();
  }
});

test('长输出与返回值完整返回，不截断', async () => {
  const h = makeHost();
  const { primitive, shutdown } = createScriptPrimitive(h.host);
  try {
    const text = await primitive(
      { code: ["print('x'.repeat(35000));", "return 'y'.repeat(35000);"].join('\n'), timeoutSeconds: 30 },
      makeContext(),
    );
    assert.ok(text.includes('x'.repeat(35000)), '输出完整');
    assert.ok(text.includes('y'.repeat(35000)), '返回值完整');
  } finally {
    shutdown();
  }
});

test('很大的 timeoutSeconds 不会被定时器溢出提前触发', async () => {
  const h = makeHost();
  const { primitive, shutdown } = createScriptPrimitive(h.host);
  try {
    const text = await primitive({ code: "await sleep(50); return 'ok';", timeoutSeconds: 3_000_000 }, makeContext());
    assert.match(text, /返回值：\nok/);
  } finally {
    shutdown();
  }
});
