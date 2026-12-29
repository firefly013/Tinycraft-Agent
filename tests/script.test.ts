/** 身体侧脚本沙箱：受控 API、错误、模型指定超时、挂起恢复与隔离。 */
import test from 'node:test';
import assert from 'node:assert/strict';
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

function makeHost() {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const resumes: Array<{ name: string; args: Record<string, unknown>; checkpoint: unknown }> = [];
  const overrides: string[][] = [];
  let active = 0;
  let maxActive = 0;
  const host: ScriptHost = {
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
  return { host, calls, resumes, overrides, maxActive: () => maxActive };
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

test('超时由模型指定：到点杀死死循环，宿主事件循环不被阻塞', async () => {
  const h = makeHost();
  const { primitive, shutdown } = createScriptPrimitive(h.host);
  try {
    const started = Date.now();
    const text = await primitive({ code: 'while (true) {}', timeoutSeconds: 1 }, makeContext());
    const elapsed = Date.now() - started;
    assert.ok(elapsed >= 900 && elapsed < 3000, `应在模型指定的 1 秒左右停止，实际 ${elapsed}ms`);
    assert.match(text, /脚本失败（timeout）/);
    assert.match(text, /指定超时（1 秒）/);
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

test('脚本不暴露 process/require/fetch，字符串代码生成被禁', async () => {
  const h = makeHost();
  const { primitive, shutdown } = createScriptPrimitive(h.host);
  try {
    const text = await primitive(
      {
        code: [
          'let escaped = false;',
          'try { print.constructor("return process")(); escaped = true; } catch {}',
          "return [typeof process, typeof require, typeof fetch, escaped].join(',');",
        ].join('\n'),
        timeoutSeconds: 30,
      },
      makeContext(),
    );
    assert.match(text, /返回值：\nundefined,undefined,undefined,false/);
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
