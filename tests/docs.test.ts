/** 文档完整性门禁：工具面、脚本参考与当前行为事实必须随实现同步。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CATALOG } from '../src/body/catalog.ts';
import { REFLEXES } from '../src/body/reflexes.ts';
import { TOOL_TEXT } from '../src/prompts.ts';
import { renderLiveState } from '../src/shared/live_state.ts';

const doc = (name: string): string => readFileSync(new URL(`../docs/${name}`, import.meta.url), 'utf8');
const readme = (name: string): string => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');

test('docs/TOOLS.md 覆盖全部工具名', () => {
  const text = doc('TOOLS.md');
  for (const tool of CATALOG) {
    assert.ok(text.includes(tool.name), `docs/TOOLS.md 缺少工具 ${tool.name}`);
  }
});

test('docs/BUILDING.md 覆盖 9 个建筑工具及参数', () => {
  const text = doc('BUILDING.md');
  const building = CATALOG.filter((tool) =>
    [
      'DesignBuild',
      'ReviewBuild',
      'SendToSubagent',
      'AcceptBuild',
      'CancelDesign',
      'ListBlueprints',
      'MarkReusable',
      'BuildAt',
      'UndoBuild',
    ].includes(tool.name),
  );
  assert.equal(building.length, 9);
  for (const tool of building) {
    assert.ok(text.includes(tool.name), `docs/BUILDING.md 缺少工具 ${tool.name}`);
    for (const param of Object.keys(tool.params ?? {})) {
      if (param === 'descriptions') continue;
      assert.ok(text.includes(param), `docs/BUILDING.md 缺少参数 ${tool.name}.${param}`);
    }
  }
});

test('docs/BUILDING.md 与 docs/TOOLS.md 同步可复用组件库、MarkReusable、ListBlueprints 与导入根', () => {
  const building = doc('BUILDING.md');
  const tools = doc('TOOLS.md');
  for (const [label, text] of [
    ['docs/BUILDING.md', building],
    ['docs/TOOLS.md', tools],
  ] as const) {
    assert.match(text, /MarkReusable/, `${label} 应覆盖 MarkReusable`);
    assert.match(text, /library/, `${label} 应说明可复用组件库目录`);
    assert.match(text, /31/, `${label} 应写工具总数 31`);
    assert.match(text, /9 个建筑工具/, `${label} 应写 9 个建筑工具`);
  }
  for (const token of [
    'bots/<name>/build/library/',
    '<blueprintId>.schem',
    '<blueprintId>.json',
    'query',
    'tag',
    'reusable',
    '（没有匹配的蓝图）',
    '已声明可复用并加入组件库：',
    '已取消可复用并移出组件库：',
    '--import-root',
    '../../library/',
    'pasteSchem',
    '子模型 `finish`',
  ]) {
    assert.ok(building.includes(token), `docs/BUILDING.md 缺少 ${token}`);
  }
  assert.match(tools, /query/);
  assert.match(tools, /tag/);
  assert.match(tools, /reusable/);
});

test('docs/NETHER.md 覆盖三个下界脚本及参数', () => {
  const text = doc('NETHER.md');
  const nether = CATALOG.filter((tool) => ['BuildNetherPortal', 'FindFortress', 'TradeWithPiglin'].includes(tool.name));
  assert.equal(nether.length, 3);
  for (const tool of nether) {
    assert.ok(text.includes(tool.name), `docs/NETHER.md 缺少工具 ${tool.name}`);
    for (const param of Object.keys(tool.params ?? {})) {
      if (param === 'descriptions') continue;
      assert.ok(text.includes(param), `docs/NETHER.md 缺少参数 ${tool.name}.${param}`);
    }
  }
});

test('docs/OPERATIONS.md 覆盖公开配置项与运维入口', () => {
  const text = doc('OPERATIONS.md');
  for (const token of [
    'CONFIG_ROOT',
    'MODEL_PROVIDER',
    'MODEL_ID',
    'THINKING',
    'SYSTEM_PROMPT',
    'INIT_MESSAGE',
    'COMBAT',
    'TOOL_CHAT',
    'ADMIN_PORT',
    'ADMIN_TOKEN',
    'TRACE',
    'TOKEN_BUDGET',
    'TOOLS',
    'SNAPSHOT',
    'SNAPSHOT_SECTIONS',
    'TOOL_CHOICE',
    'COMPACT',
    'MC_BUILD_DIR',
    '/status',
    '/logs',
    '/message',
    '/stop',
    'monitor.ts',
    'supervise.ts',
  ]) {
    assert.ok(text.includes(token), `docs/OPERATIONS.md 缺少 ${token}`);
  }
});

test('docs/PROTOCOL.md 覆盖错误码与主要接口', () => {
  const text = doc('PROTOCOL.md');
  for (const token of [
    'parseError',
    'invalidRequest',
    'methodNotFound',
    'internalError',
    'createProtocolServer',
    'ProtocolClient',
    'x-protocol-token',
    'event.schema.json',
  ]) {
    assert.ok(text.includes(token), `docs/PROTOCOL.md 缺少 ${token}`);
  }
});

test('docs/RUNSCRIPT.md 覆盖观察对象与脚本错误的关键字段', () => {
  const text = doc('RUNSCRIPT.md');
  for (const token of [
    'entitiesPower',
    'selfPower',
    'threat',
    'mainHandDurabilityMaxInvalid',
    'colouredFraction',
    'unavailableReason',
    'ReferenceError',
    'bad_argument',
    'interrupted',
  ]) {
    assert.ok(text.includes(token), `docs/RUNSCRIPT.md 缺少 ${token}`);
  }
});

test('反射优先级表与 REFLEXES 单一真源一致', () => {
  const expected = REFLEXES.map(({ name, priority }) => ({ name, priority }));
  assert.ok(expected.length > 0, 'REFLEXES 不能为空');

  const architecture = doc('ARCHITECTURE.md');
  const archRows = [...architecture.matchAll(/^\|\s*`([a-z]+)`\s*\|\s*(\d+)\s*\|/gm)].map((match) => ({
    name: match[1],
    priority: Number(match[2]),
  }));
  assert.deepEqual(archRows, expected, 'docs/ARCHITECTURE.md 反射表应与 REFLEXES 的名称、优先级和顺序一致');

  const rootReadme = readme('README.md');
  const reflectionStart = rootReadme.indexOf('### 反射');
  const reflectionEnd = rootReadme.indexOf('反射触发', reflectionStart);
  assert.ok(reflectionStart >= 0 && reflectionEnd > reflectionStart, 'README 应保留反射章节');
  const reflectionSection = rootReadme.slice(reflectionStart, reflectionEnd);
  const readmeRows = [...reflectionSection.matchAll(/^\|[^|\n]*`([a-z]+)`[^|\n]*\|\s*(\d+)/gm)].map((match) => ({
    name: match[1],
    priority: Number(match[2]),
  }));
  assert.deepEqual(readmeRows, expected, 'README.md 反射表应与 REFLEXES 一致');
});

test('液体快照文案与已加载区块扫描缓存口径一致', () => {
  const rendered = renderLiveState({ fluids: [{ name: 'water', distance: 12.4, x: 10, y: 63, z: 0 }] } as any, {
    sections: ['fluids'],
  });
  assert.equal(rendered, '寻找液体（全已加载区块）：水 最近 12.4 格 (10, 63, 0)');
  const prompt = TOOL_TEXT.RunScript?.description ?? '';
  const runscript = doc('RUNSCRIPT.md');
  const architecture = doc('ARCHITECTURE.md');
  for (const [label, text] of [
    ['prompts.ts', prompt],
    ['docs/RUNSCRIPT.md', runscript],
  ] as const) {
    assert.match(text, /全已加载区块里最近的水[、和]岩浆源头/, `${label} 应与渲染文案同口径`);
    assert.match(text, /寻找液体（全已加载区块）/, `${label} 应点名快照里的液体段标题`);
  }
  for (const [label, text] of [
    ['prompts.ts', prompt],
    ['docs/RUNSCRIPT.md', runscript],
    ['docs/ARCHITECTURE.md', architecture],
  ] as const) {
    assert.match(text, /缓存/, `${label} 应说明已加载区块扫描使用缓存`);
    assert.match(
      text,
      /(方块更新|方块变化)[\s\S]{0,120}(失效|重扫)|(失效|重扫)[\s\S]{0,120}(方块更新|方块变化)/,
      `${label} 应说明方块变化使缓存失效`,
    );
    assert.match(
      text,
      /(区块(?:加载|卸载|装卸)|chunk)[\s\S]{0,80}(失效|回收)|(失效|回收)[\s\S]{0,80}(区块(?:加载|卸载|装卸)|chunk)/,
      `${label} 应说明区块生命周期使缓存失效/回收`,
    );
  }
});

test('模型可见参考与文档同步：威胁未知、完整攻击档案与来源保护', () => {
  const prompt = TOOL_TEXT.RunScript?.description ?? '';
  const runscript = doc('RUNSCRIPT.md');
  for (const [label, text] of [
    ['prompts.ts', prompt],
    ['docs/RUNSCRIPT.md', runscript],
  ] as const) {
    assert.match(
      text,
      /entitiesPower[^\n]{0,180}(扫描失败|状态不可知|不可知)[^\n]{0,120}(null|未知)/,
      `${label} 应说明威胁扫描失败/不可知时 entitiesPower 为 null（未知）`,
    );
    assert.match(
      text,
      /(完整攻击档案|全部适用攻击方式|全部攻击方式|攻击档案)[^\n]{0,160}(伤害来源|保护附魔)|(伤害来源|保护附魔)[^\n]{0,160}(完整攻击档案|全部适用攻击方式|全部攻击方式|攻击档案)/,
      `${label} 应说明完整攻击档案与按伤害来源生效的保护附魔`,
    );
    assert.match(
      text,
      /(威胁集合|threat)[^\n]{0,200}(可见度|共享|追踪宽限)|(可见度|共享|追踪宽限)[^\n]{0,200}(威胁集合|threat)/,
      `${label} 应说明统一威胁集合的可见度与共享追踪口径`,
    );
  }
});

test('当前行为文档同步：战斗来源保护、可见度、共享扫描与未知不判安全', () => {
  for (const [label, text] of [
    ['README.md', readme('README.md')],
    ['docs/ARCHITECTURE.md', doc('ARCHITECTURE.md')],
  ] as const) {
    assert.match(
      text,
      /(伤害来源|damage type)[\s\S]{0,200}(保护附魔|保护类附魔)|(保护附魔|保护类附魔)[\s\S]{0,200}(伤害来源|damage type)/,
      `${label} 应写明保护附魔按伤害来源生效`,
    );
    assert.match(
      text,
      /(完整攻击档案|全部适用攻击方式|全部攻击方式|攻击档案)/,
      `${label} 应写明按完整攻击档案/全部攻击方式评估`,
    );
  }
  for (const [label, text] of [
    ['README.md', readme('README.md')],
    ['docs/ARCHITECTURE.md', doc('ARCHITECTURE.md')],
  ] as const) {
    assert.match(text, /(可见度|visibility)/, `${label} 应写明可见度调整威胁有效范围`);
    assert.match(
      text,
      /(共享|同一次|统一)[^\n]{0,40}(威胁扫描|威胁|扫描|ThreatTracker|追踪)/,
      `${label} 应写明快照/反射共享同一次威胁扫描或追踪状态`,
    );
    assert.match(
      text,
      /(扫描失败|状态未知|威胁未知|不可知|扫描不可读)[^\n]{0,100}(不当|不按|不判|不是|不能)[^\n]{0,40}(安全|零威胁|0)/,
      `${label} 应写明威胁未知时不判安全或不按零威胁处理`,
    );
  }
  assert.match(doc('ARCHITECTURE.md'), /(ThreatTracker|追踪宽限|宽限期)/, 'ARCHITECTURE 应写明共享追踪器的宽限语义');
  assert.match(
    doc('ARCHITECTURE.md'),
    /(扫描失败|不可知|未知)[^\n]{0,80}(null|未知)|entitiesPower[^\n]{0,80}(null|未知)/,
    'ARCHITECTURE 应写明扫描失败时 entitiesPower 为未知/null',
  );
});

test('当前行为文档同步：进食未知、拾取部分成功与未知门卫、采集错误分类', () => {
  for (const [label, text] of [
    ['README.md', readme('README.md')],
    ['docs/ARCHITECTURE.md', doc('ARCHITECTURE.md')],
  ] as const) {
    assert.match(
      text,
      /(饱食|食物)[^\n]{0,100}(未知|读不到)[^\n]{0,100}(停止|不再|不继续)/,
      `${label} 应写明饱食未知时停止继续消耗`,
    );
    assert.match(text, /(真实(?:已捡)?(?:数量|数)|已捡数量|真实已捡数)/, `${label} 应写明拾取返回真实已捡数量`);
    assert.match(
      text,
      /(部分成功|部分拾取)[^\n]{0,100}(不按|不当作|不是|不完全)[^\n]{0,60}(失败|完全失败)/,
      `${label} 应写明部分拾取不按完全失败处理`,
    );
    assert.match(
      text,
      /(威胁|状态)[^\n]{0,50}(未知|不可知)[^\n]{0,100}(停止|不寻路|不当安全|不按安全|不按未知安全)/,
      `${label} 应写明拾取遇威胁未知时停止`,
    );
  }
  for (const [label, text] of [
    ['docs/TOOLS.md', doc('TOOLS.md')],
    ['docs/RUNSCRIPT.md', doc('RUNSCRIPT.md')],
    ['prompts.ts collectBlock', TOOL_TEXT.collectBlock?.description ?? ''],
  ] as const) {
    assert.match(text, /寻路不可用/, `${label} 应区分寻路不可用`);
    assert.match(text, /(走不过去|目标不可达|不可达)/, `${label} 应区分目标走不过去/不可达`);
    assert.match(text, /(寻路失败|其它寻路失败|其他寻路失败|真实错误)/, `${label} 应区分其它寻路失败`);
  }
});

test('当前行为文档同步：寻路不可用状态与落地水只回收实际放置格', () => {
  const architecture = doc('ARCHITECTURE.md');
  assert.match(architecture, /ensureMovements/, 'ARCHITECTURE 应说明寻路配置入口 ensureMovements');
  assert.match(architecture, /不可用/, 'ARCHITECTURE 应写寻路初始化失败后的不可用状态');
  for (const [label, text] of [
    ['README.md', readme('README.md')],
    ['docs/ARCHITECTURE.md', architecture],
  ] as const) {
    assert.match(text, /实际放置格/, `${label} 应写落地水只回收本次实际放置格`);
  }
});

test('当前行为文档同步：FindFortress 区分坐标可读/不可读数量', () => {
  assert.match(doc('NETHER.md'), /距离读不到/, 'NETHER 应说明距离读不到的情况');
  assert.match(doc('NETHER.md'), /不能当作安全/, 'NETHER 应说明读不到不能当作安全');
  for (const [label, text] of [
    ['docs/NETHER.md', doc('NETHER.md')],
    ['prompts.ts FindFortress', TOOL_TEXT.FindFortress?.description ?? ''],
  ] as const) {
    assert.match(text, /坐标可读/, `${label} 应报告坐标可读数量`);
    assert.match(text, /坐标不可读/, `${label} 应报告坐标不可读数量`);
    assert.match(text, /(不能当作安全|不当作安全|未知)/, `${label} 应写明读不到不能当作安全`);
  }
});

test('当前行为文档同步：狩猎缓存、预检作废、空路径近身可达与目标短暂出圈', () => {
  for (const [label, text] of [
    ['README.md', readme('README.md')],
    ['docs/ARCHITECTURE.md', doc('ARCHITECTURE.md')],
    ['docs/RUNSCRIPT.md', doc('RUNSCRIPT.md')],
  ] as const) {
    assert.match(
      text,
      /缓存[^\n]{0,160}(失效|回收)|(失效|回收)[^\n]{0,100}缓存/,
      `${label} 应写明狩猎路线缓存随世界变化/生命周期失效回收`,
    );
    assert.match(
      text,
      /作废[^\n]{0,120}(不代表|不算|不是)[^\n]{0,40}不可达/,
      `${label} 应写明预检作废不代表目标不可达`,
    );
    assert.match(
      text,
      /空(?:成功)?路径[^\n]{0,160}近身[^\n]{0,120}(可达|围栏|视线|干燥|阻挡)/,
      `${label} 应写明空成功路径需近身可达性检查`,
    );
    assert.match(
      text,
      /16 格[^\n]{0,100}(不|仍|继续)[^\n]{0,40}(放弃|跟踪|追踪)/,
      `${label} 应写明目标暂时超出 16 格仍跟踪/不放弃`,
    );
  }
  const prompt = TOOL_TEXT.RunScript?.description ?? '';
  assert.match(
    prompt,
    /(缓存|失效|回收)[^\n]{0,120}(世界|目标)/,
    'prompts.ts 应说明狩猎预检缓存随世界/目标生命周期失效回收',
  );
  assert.match(prompt, /作废[^\n]{0,80}(不代表|不算|不是)[^\n]{0,30}不可达/, 'prompts.ts 应说明预检作废不算不可达');
  assert.match(prompt, /空(?:成功)?路径[^\n]{0,100}近身/, 'prompts.ts 应说明空成功路径近身可达性');
  assert.match(prompt, /16 格[^\n]{0,80}(不|仍)[^\n]{0,30}(放弃|跟踪|追踪)/, 'prompts.ts 应说明目标短暂出圈仍跟踪');
});

test('当前文档与模型可见提示词不出现已删除的伤害来源镜像字段 damageKind', () => {
  const texts: Array<[string, string]> = [
    ['README.md', readme('README.md')],
    ['docs/ARCHITECTURE.md', doc('ARCHITECTURE.md')],
    ['docs/RUNSCRIPT.md', doc('RUNSCRIPT.md')],
    ['docs/TOOLS.md', doc('TOOLS.md')],
    ['docs/NETHER.md', doc('NETHER.md')],
    ['src/prompts.ts', JSON.stringify(TOOL_TEXT)],
  ];
  for (const [label, text] of texts) {
    assert.doesNotMatch(text, /\bdamageKind\b/, `${label} 仍列出已删除的 damageKind`);
  }
});

test('当前行为文档同步：采样未知、组件耐久、远程装备反伤与拾取途中威胁', () => {
  const runscript = doc('RUNSCRIPT.md');
  const prompt = TOOL_TEXT.RunScript?.description ?? '';
  for (const [label, text] of [
    ['docs/RUNSCRIPT.md', runscript],
    ['prompts.ts', prompt],
  ] as const) {
    assert.match(text, /samplingKnown/, `${label} 应写明快照采样未知标记`);
  }
  assert.match(
    runscript,
    /damage.*max_damage.*removedComponents|removedComponents.*不.*回退/,
    'RUNSCRIPT 应写明组件耐久语义',
  );
  for (const [label, text] of [
    ['README.md', readme('README.md')],
    ['docs/ARCHITECTURE.md', doc('ARCHITECTURE.md')],
  ] as const) {
    assert.match(text, /Power[^\n]{0,20}Quick Charge/, `${label} 应写明远程武器附魔模型`);
    assert.match(text, /(受击反伤|thorns)/, `${label} 应写明守卫者受击反伤`);
    assert.match(text, /史莱姆\/岩浆怪体型/, `${label} 应写明史莱姆/岩浆怪体型`);
  }
  for (const [label, text] of [
    ['README.md', readme('README.md')],
    ['docs/ARCHITECTURE.md', doc('ARCHITECTURE.md')],
    ['docs/TOOLS.md', doc('TOOLS.md')],
    ['docs/RUNSCRIPT.md', runscript],
  ] as const) {
    assert.match(
      text,
      /寻路[^\n]{0,40}等待[^\n]{0,80}威胁|等待途中[^\n]{0,80}威胁|寻路\/等待[^\n]{0,80}威胁/,
      `${label} 应写明拾取在寻路/等待途中遇威胁立即停止`,
    );
  }
  for (const [label, text] of [
    ['README.md', readme('README.md')],
    ['docs/ARCHITECTURE.md', doc('ARCHITECTURE.md')],
  ] as const) {
    assert.match(
      text,
      /unknown[^\n]{0,80}(无法确认安全|不判安全|唤醒)|无法确认安全[^\n]{0,40}unknown/,
      `${label} 应写明撤退未知收口`,
    );
  }
});
