/** 工具参数校验与输出限制。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkArgs } from '../src/shared/tools.ts';
import type { ToolDeclaration } from '../src/shared/tools.ts';
import { declarationSchema, runnerTools } from '../src/agent/loop.ts';
import { TOOL_BY_NAME } from '../src/body/catalog.ts';

const MINE: ToolDeclaration = {
  name: 'mineBlock',
  description: '挖掉一格方块',
  action: true,
  params: {
    x: { type: 'int' },
    y: { type: 'int' },
    z: { type: 'int' },
    force: { type: 'boolean', optional: true },
  },
};

// 数值与 prompts.ts 现行 collectBlock 契约一致：约束字段的全部形态集中在这里。
const CONSTRAINED: ToolDeclaration = {
  name: 'collectBlock',
  description: '收集方块',
  action: true,
  params: {
    type: { type: 'string' },
    count: { type: 'int', optional: true, default: 1, min: 1, max: 64 },
    radius: { type: 'int', optional: true, default: 32, min: 8, max: 128 },
    scope: { type: 'string', optional: true, enum: ['near', 'loaded'], default: 'near' },
    preview: { type: 'array', optional: true, items: { type: 'string' } },
  },
};

test('参数合法：通过', () => {
  const result = checkArgs(MINE, { x: 1, y: 2, z: 3, force: true });
  assert.equal(result.ok, true);
});

test('可选参数缺省不算错', () => {
  assert.equal(checkArgs(MINE, { x: 1, y: 2, z: 3 }).ok, true);
});

test('拼错参数名：报错说清是哪一个', () => {
  const result = checkArgs(MINE, { x: 1, y: 2, zz: 3 });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.deepEqual(result.issues.map((issue) => issue.path).sort(), ['z', 'zz']);
  }
});

test('缺必填参数：报错', () => {
  const result = checkArgs(MINE, { x: 1, y: 2 });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.issues[0]?.path, 'z');
});

test('类型不对：int 不收小数，float 收', () => {
  const count: ToolDeclaration = {
    name: 'n',
    description: '',
    action: true,
    params: { n: { type: 'int' } },
  };
  assert.equal(checkArgs(count, { n: 1.5 }).ok, false);
  assert.equal(checkArgs(count, { n: 2 }).ok, true);

  const amount: ToolDeclaration = { ...count, params: { n: { type: 'float' } } };
  assert.equal(checkArgs(amount, { n: 1.5 }).ok, true);
});

test('越界 int 拒绝并点名：radius 超过 max', () => {
  const result = checkArgs(CONSTRAINED, { type: 'cobblestone', radius: 200 });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.issues[0]?.path, 'radius');
  }
});

test('低于下界拒绝：radius 小于 min', () => {
  const result = checkArgs(CONSTRAINED, { type: 'cobblestone', radius: 4 });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.issues[0]?.path, 'radius');
  }
});

test('枚举外拒绝且 message 含合法值', () => {
  const result = checkArgs(CONSTRAINED, { type: 'cobblestone', scope: 'far' });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.issues[0]?.path, 'scope');
    assert.match(result.issues[0]!.message, /near/);
    assert.match(result.issues[0]!.message, /loaded/);
  }
});

test('数组元素类型错拒绝：path 带下标', () => {
  const result = checkArgs(CONSTRAINED, { type: 'cobblestone', preview: [1] });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.issues[0]?.path, 'preview[0]');
  }
});

test('缺省可选参数填默认', () => {
  const result = checkArgs(CONSTRAINED, { type: 'x' });
  if (!result.ok) assert.fail(`应通过，实际报错：${JSON.stringify(result.issues)}`);
  assert.equal(result.args.count, 1);
  assert.equal(result.args.radius, 32);
  assert.equal(result.args.scope, 'near');
});

test('显式值不被默认覆盖', () => {
  const result = checkArgs(CONSTRAINED, { type: 'cobblestone', count: 5 });
  if (!result.ok) assert.fail(`应通过，实际报错：${JSON.stringify(result.issues)}`);
  assert.equal(result.args.count, 5);
});

test('注册给模型的工具没有输出长度上限', () => {
  const [tool] = runnerTools({ tool: async () => ({ text: 'ok' }) }, [MINE]);
  assert.equal(tool?.outputLimits?.maxBytes, Infinity);
  assert.equal(tool?.outputLimits?.maxLines, Infinity);
});

test('约束进入 JSON Schema', () => {
  const schema = declarationSchema(CONSTRAINED) as {
    properties: Record<string, Record<string, unknown>>;
    required: string[];
  };
  assert.deepEqual(schema.properties.radius, { type: 'integer', minimum: 8, maximum: 128, default: 32 });
  assert.deepEqual(schema.properties.scope?.enum, ['near', 'loaded']);
  assert.deepEqual(schema.properties.preview, { type: 'array', items: { type: 'string' } });
  assert.ok(schema.required.includes('type'));
  for (const name of ['count', 'radius', 'scope', 'preview']) {
    assert.ok(!schema.required.includes(name), `${name} 不该在 required 里`);
  }
});

test('未知参数判定不沿原型链：toString/constructor/__proto__ 一律「没有这个参数」', () => {
  // `key in params` 沿原型链命中 Object.prototype 成员（toString、constructor、
  // __proto__），未知参数被误判为已知而静默放行。Object.hasOwn 只认声明里
  // 真实存在的键。三种输入都必须被拒绝。
  const cases: [string, Record<string, unknown>][] = [
    ['toString', { type: 'x', toString: 123 }],
    ['constructor', { type: 'x', constructor: 1 }],
    // JSON.parse 造出的是 own 属性（不触发原型 setter），必须同样被拒。
    ['__proto__', JSON.parse('{"__proto__": {"pwned": true}, "type": "x"}') as Record<string, unknown>],
  ];
  for (const [key, given] of cases) {
    const result = checkArgs(CONSTRAINED, given);
    assert.equal(result.ok, false, `${key} 是未知参数，必须拒绝`);
    if (!result.ok) {
      assert.ok(
        result.issues.some((issue) => issue.path === key && issue.message === '没有这个参数'),
        `${key} 必须报「没有这个参数」，实际：${JSON.stringify(result.issues)}`,
      );
    }
  }
});

// 目录里的真实约束数据：用真声明钉住边界与默认，防止机制与数据脱节。
const FINDBLOCK = TOOL_BY_NAME.get('findBlock')!;
const REVIEWBUILD = TOOL_BY_NAME.get('ReviewBuild')!;
const COLLECTBLOCK = TOOL_BY_NAME.get('collectBlock')!;

test('目录真数据：findBlock radius 边界含两端 8 与 128', () => {
  assert.equal(checkArgs(FINDBLOCK, { name: 'nether_bricks', radius: 8, descriptions: '看方向' }).ok, true);
  assert.equal(checkArgs(FINDBLOCK, { name: 'nether_bricks', radius: 128, descriptions: '看方向' }).ok, true);
});

test('目录真数据：ReviewBuild preview 收字符串数组；没声明默认值的参数不凭空出现在 args', () => {
  const withPreview = checkArgs(REVIEWBUILD, { sessionId: 's', preview: ['preview'], descriptions: '审稿' });
  if (!withPreview.ok) assert.fail(`应通过，实际报错：${JSON.stringify(withPreview.issues)}`);
  assert.deepEqual(withPreview.args.preview, ['preview']);
  const without = checkArgs(REVIEWBUILD, { sessionId: 's', descriptions: '审稿' });
  if (!without.ok) assert.fail(`应通过，实际报错：${JSON.stringify(without.issues)}`);
  assert.equal('preview' in without.args, false, '没声明默认的可选参数不该被填进 args');
});

test('目录真数据：collectBlock 缺省填默认值；越界 radius 拒绝', () => {
  // 默认填充机制已有 CONSTRAINED 夹具覆盖，这里钉住真实 CATALOG 数据与夹具
  // 不脱节：真实声明走同一条 checkArgs 路径，默认值/边界必须与身体钳位一致。
  // 真实声明带 withIntent 注入的必填 descriptions（与 FINDBLOCK/REVIEWBUILD 同）。
  const filled = checkArgs(COLLECTBLOCK, { type: 'iron_ore', descriptions: '挖些铁' });
  if (!filled.ok) assert.fail(`应通过，实际报错：${JSON.stringify(filled.issues)}`);
  assert.equal(filled.args.count, 1);
  assert.equal(filled.args.radius, 32);
  assert.equal(filled.args.scope, 'near');

  const outOfRange = checkArgs(COLLECTBLOCK, { type: 'iron_ore', descriptions: '挖些铁', radius: 200 });
  assert.equal(outOfRange.ok, false, 'radius 200 超出声明的 max，必须拒绝');
  if (!outOfRange.ok) assert.equal(outOfRange.issues[0]?.path, 'radius');
});

test('工具回执同时保留文本与图片', async () => {
  const [tool] = runnerTools(
    {
      tool: async () => ({ text: '审稿报告', images: [{ data: 'aW1n', mimeType: 'image/png' }] }),
    },
    [MINE],
  );
  const result = await tool!.execute({ x: 1, y: 2, z: 3 }, {} as never, {} as never);
  const output = result.output ?? [];
  assert.deepEqual(
    output.map((part) => part.type),
    ['text', 'image'],
  );
  assert.equal(output[1].type === 'image' ? output[1].data : '', 'aW1n');
});
