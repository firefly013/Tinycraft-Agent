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

test('当前行为文档同步：Navigator/baritone-mf 契约与落地水只回收实际放置格', () => {
  const architecture = doc('ARCHITECTURE.md');
  assert.match(architecture, /baritone-mf/, 'ARCHITECTURE 应说明 vendored baritone-mf 唯一寻路引擎');
  assert.match(architecture, /ensureReady/, 'ARCHITECTURE 应说明 Navigator 就绪入口 ensureReady');
  assert.match(architecture, /navTargets/, 'ARCHITECTURE 应说明结构化寻路目标 navTargets');
  assert.match(architecture, /NoPath/, 'ARCHITECTURE 应写证明无路 NoPath 的结果分类');
  assert.match(architecture, /不可用/, 'ARCHITECTURE 应写寻路初始化失败后的不可用状态');
  assert.match(architecture, /blockOpensLiquidRisk/, 'ARCHITECTURE 应说明寻路挖路共用完整液体破坏守卫');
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
  const architecture = doc('ARCHITECTURE.md');
  const prompt = TOOL_TEXT.RunScript?.description ?? '';
  // 三类采样完整性标记取代旧合并 samplingKnown：模型可见文案与人读文档都必须使用新字段。
  assert.match(prompt, /entitiesKnown/, 'prompts.ts 应写明实体采样完整性标记');
  assert.match(prompt, /blocksKnown/, 'prompts.ts 应写明方块采样完整性标记');
  assert.match(prompt, /fluidsKnown/, 'prompts.ts 应写明液体采样完整性标记');
  assert.doesNotMatch(prompt, /samplingKnown/, 'prompts.ts 不再使用已拆分的 samplingKnown');
  for (const [label, text] of [
    ['docs/RUNSCRIPT.md', runscript],
    ['docs/ARCHITECTURE.md', architecture],
  ] as const) {
    assert.match(text, /entitiesKnown/, `${label} 应写明实体采样完整性标记`);
    assert.match(text, /blocksKnown/, `${label} 应写明方块采样完整性标记`);
    assert.match(text, /fluidsKnown/, `${label} 应写明液体采样完整性标记`);
    assert.doesNotMatch(text, /samplingKnown/, `${label} 不应再出现已拆分的 samplingKnown`);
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

test('当前行为文档同步：baritone-mf 导航、水域规则 B 与旧寻路表述清理', () => {
  const waterRuleB = /(极高代价|无干路|没有干路)/;
  for (const [label, text] of [
    ['README.md', readme('README.md')],
    ['docs/ARCHITECTURE.md', doc('ARCHITECTURE.md')],
    ['docs/CONVENTIONS.md', doc('CONVENTIONS.md')],
    ['docs/TOOLS.md', doc('TOOLS.md')],
  ] as const) {
    assert.match(text, /(baritone-mf|Navigator|导航)/, `${label} 应写明统一导航引擎`);
    assert.match(text, /(水域规则 B|规则 B|干路)/, `${label} 应写明水域规则 B 的干路优先`);
    assert.match(text, waterRuleB, `${label} 应写明水/岩浆以极高代价回避、无干路才过河`);
  }
  for (const [label, text] of [
    ['README.md', readme('README.md')],
    ['docs/ARCHITECTURE.md', doc('ARCHITECTURE.md')],
    ['docs/CONVENTIONS.md', doc('CONVENTIONS.md')],
    ['docs/TOOLS.md', doc('TOOLS.md')],
    ['docs/RUNSCRIPT.md', doc('RUNSCRIPT.md')],
    ['docs/OPERATIONS.md', doc('OPERATIONS.md')],
    ['docs/NETHER.md', doc('NETHER.md')],
    ['docs/BUILDING.md', doc('BUILDING.md')],
  ] as const) {
    assert.doesNotMatch(
      text,
      /ensureMovements|thinkTimeout|samplingKnown|MLG_FALL_VELOCITY|mineflayer-pathfinder|mineflayer-pvp|mineflayer-collectblock|GoalNear|半高|Movements|水不进入寻路图|让自动寻路不进水域/,
      `${label} 不应残留已删除依赖/旧寻路/旧超时的现状表述`,
    );
  }
  for (const [label, text] of [
    ['README.md', readme('README.md')],
    ['docs/ARCHITECTURE.md', doc('ARCHITECTURE.md')],
    ['docs/TOOLS.md', doc('TOOLS.md')],
    ['docs/RUNSCRIPT.md', doc('RUNSCRIPT.md')],
    ['docs/NETHER.md', doc('NETHER.md')],
  ] as const) {
    assert.doesNotMatch(text, /90 秒|6 分钟/, `${label} 不应残留已移除的操作时长上限表述`);
  }
  const toL = doc('TOOLS.md');
  const runscript = doc('RUNSCRIPT.md');
  for (const [label, text] of [
    ['docs/TOOLS.md', toL],
    ['docs/RUNSCRIPT.md', runscript],
  ] as const) {
    assert.match(text, /半径 6、预算 2 秒/, `${label} 应写明 collectBlock 每块后的显式拾取参数`);
    assert.match(text, /半径 8、预算 5 秒/, `${label} 应写明局部拾取的显式半径与预算`);
    assert.match(text, /真实攻速|1000\/attackSpeed/, `${label} 应写明 attack 按真实攻速冷却`);
  }
});

test('当前行为文档同步：MLG 真实回读、下界失败停止、快照三类未知与运维契约', () => {
  for (const [label, text] of [
    ['README.md', readme('README.md')],
    ['docs/ARCHITECTURE.md', doc('ARCHITECTURE.md')],
  ] as const) {
    assert.match(text, /ceil\(|ceil\s*\(/, `${label} 应写明摔落伤害按 ceil(落差-3) 判定`);
    assert.match(text, /非坠落|着地.*水|水.*蛛网|鞘翅/, `${label} 应写明 MLG 排除非坠落状态`);
    assert.match(text, /水源/, `${label} 应写明纯水只认水源方块`);
    assert.match(text, /实际放置格/, `${label} 应写明只回收实际放置格`);
  }
  const nether = doc('NETHER.md');
  assert.match(nether, /实际已走/, 'NETHER 应写明 FindFortress 失败按真实坐标报告已走距离');
  assert.match(nether, /立即停止/, 'NETHER 应写明 FindFortress 寻路失败立即停止');
  assert.match(nether, /baby/, 'NETHER 应写明猪灵幼年按 metadata baby 标记判断');
  const operations = doc('OPERATIONS.md');
  for (const token of ['fileKey', 'startLine', 'compact.info', 'fail-closed']) {
    assert.ok(operations.includes(token), `docs/OPERATIONS.md 缺少 ${token}`);
  }
  assert.match(operations, /Number\.MAX_SAFE_INTEGER|全尺寸/, 'OPERATIONS 应写明图片进模型的 resize 配置');
});

test('当前行为文档同步：goTo 权威成功回执、采集工具选择与近战契约', () => {
  for (const [label, text] of [
    ['README.md', readme('README.md')],
    ['docs/TOOLS.md', doc('TOOLS.md')],
    ['docs/RUNSCRIPT.md', doc('RUNSCRIPT.md')],
  ] as const) {
    assert.match(
      text,
      /成功回执[^\n]{0,40}Navigator[^\n]{0,20}权威/,
      `${label} 应写明 goTo 成功回执以 Navigator 成功为权威`,
    );
    assert.match(text, /坐标只接受有限 number 或非空数值字符串/, `${label} 应写明 goTo 坐标参数校验`);
    assert.match(text, /读不到当前位置[^\n]{0,20}如实/, `${label} 应写明 goTo 成功但位置读不到时如实说明`);
    assert.match(text, /≤\s*2\.5 格[^\n]{0,20}停步/, `${label} 应写明近战跟随到 ≤2.5 格停步`);
    assert.match(text, /挥击距离 ≤\s*3\.5/, `${label} 应写明近战挥击距离 ≤3.5`);
    assert.match(text, /无进展[^\n]{0,160}(Stop-only|只由[^\n]{0,80}收口)/, `${label} 应写明无进展 Stop-only 收口`);
    assert.match(text, /entityDead[^\n]{0,20}(或|or)[^\n]{0,20}(health|血量)/, `${label} 应写明击杀判定`);
  }
  for (const [label, text] of [
    ['docs/TOOLS.md', doc('TOOLS.md')],
    ['docs/RUNSCRIPT.md', doc('RUNSCRIPT.md')],
  ] as const) {
    assert.match(text, /harvestTools[^\n]{0,40}canHarvest/, `${label} 应写明可收获判定来源`);
    assert.match(text, /digTime[^\n]{0,80}incorrect_for_/, `${label} 应写明真实挖掘速度与材质修正`);
    assert.match(text, /同速不换/, `${label} 应写明同速不换工具`);
    assert.match(text, /装备失败如实报告原因/, `${label} 应写明装备失败如实报告原因`);
    assert.match(text, /数据读不到不乱换/, `${label} 应写明数据读不到不乱换`);
    assert.match(text, /entityHurt[^\n]{0,80}(source|来源)/, `${label} 应写明命中按来源过滤的 entityHurt`);
    assert.doesNotMatch(text, /剩余耐久/, `${label} 不应保留按剩余耐久选工具的旧表述`);
  }
});

test('当前行为文档同步：HealthDrop/NavigationUnavailable 向调用方传播', () => {
  const architecture = doc('ARCHITECTURE.md');
  assert.match(
    architecture,
    /HealthDrop[^\n]{0,20}aborted[^\n]{0,20}NavigationUnavailable[^\n]{0,20}传播/,
    'ARCHITECTURE 应写明 HealthDrop/aborted/NavigationUnavailable 传播',
  );
  assert.match(architecture, /portal[^\n]{0,80}建门中断（掉血中止）/, 'ARCHITECTURE 应写明建门掉血中止');
  assert.match(architecture, /pickup[^\n]{0,80}立即停止整轮/, 'ARCHITECTURE 应写明拾取遇中止立即停止整轮');
  assert.match(architecture, /retreat[^\n]{0,80}掉血[^\n]{0,60}终态中止/, 'ARCHITECTURE 应写明撤退掉血终态中止');
  assert.match(architecture, /UndoBuild[^\n]{0,100}撤销保留未完成快照/, 'ARCHITECTURE 应写明撤销中止保留快照');
  assert.match(architecture, /KillAura[^\n]{0,60}掉血 ≥3/, 'ARCHITECTURE 应写明 KillAura 掉血阈值');
  const nether = doc('NETHER.md');
  assert.match(nether, /建门中断（掉血中止）/, 'NETHER 应写明建门掉血中止回执');
  assert.match(nether, /寻路不可用[^\n]{0,60}不降级原地继续/, 'NETHER 应写明寻路不可用不降级原地');
  assert.match(nether, /只有 NoPath 等普通走不到才/, 'NETHER 应写明只有普通走不到才原地尝试');
  for (const [label, text] of [
    ['docs/TOOLS.md', doc('TOOLS.md')],
    ['docs/RUNSCRIPT.md', doc('RUNSCRIPT.md')],
  ] as const) {
    assert.match(text, /掉血[^\n]{0,40}中止合成/, `${label} 应写明合成遇掉血中止`);
    assert.match(text, /寻路不可用[^\n]{0,20}→寻路不可用失败/, `${label} 应写明合成寻路不可用失败`);
    assert.match(text, /NoPath[^\n]{0,60}没有工作台/, `${label} 应写明只有普通走不到才按没有工作台处理`);
    assert.doesNotMatch(text, /失败按没有工作台处理/, `${label} 不应保留合成失败一律按没有工作台的旧表述`);
  }
  const building = doc('BUILDING.md');
  assert.match(
    building,
    /先走到交互位置[\s\S]{0,260}挖掉现有方块[\s\S]{0,260}装备对应物品[\s\S]{0,160}放置/,
    'BUILDING 应写明逐块施工的顺序',
  );
  assert.match(
    building,
    /HealthDrop[^\n]{0,60}NavigationUnavailable[^\n]{0,40}中止整个计划/,
    'BUILDING 应写明施工遇掉血/寻路不可用中止整个计划',
  );
  assert.match(building, /不推进检查点/, 'BUILDING 应写明施工中止不推进检查点');
  assert.match(building, /剩余快照保留/, 'BUILDING 应写明撤销中止保留快照');
  const readmeText = readme('README.md');
  assert.match(readmeText, /掉血中止、取消\/Stop 或寻路不可用立即停止整轮/, 'README 应写明拾取中止传播');
  assert.match(readmeText, /掉血中止按终态 aborted\/health-drop/, 'README 应写明撤退掉血终态');
  assert.match(readmeText, /掉血 ≥3 立即中止攻击并触发撤退/, 'README 应写明自动战斗掉血中止');
  assert.match(readmeText, /掉血 ≥3 立即中止攻击并放弃当前目标/, 'README 应写明狩猎掉血中止');
  const runscript = doc('RUNSCRIPT.md');
  assert.match(runscript, /遇掉血中止、取消\/Stop 或寻路不可用立即停止整轮/, 'RUNSCRIPT 应写明拾取中止传播');
  assert.match(runscript, /掉血 ≥3 立即中止并放弃当前目标/, 'RUNSCRIPT 应写明狩猎掉血中止');
  assert.match(runscript, /掉血 ≥3 立即中止攻击并转撤退/, 'RUNSCRIPT 应写明自动战斗掉血中止');
});

test('当前行为文档同步：拾取失败记忆、丢弃物身份与未知战力文案', () => {
  for (const [label, text] of [
    ['README.md', readme('README.md')],
    ['docs/ARCHITECTURE.md', doc('ARCHITECTURE.md')],
    ['docs/RUNSCRIPT.md', doc('RUNSCRIPT.md')],
  ] as const) {
    assert.match(text, /失败掉落物[^\n]{0,80}实体身份/, `${label} 应写明失败掉落物按实体身份记忆`);
    assert.match(text, /(消失|换对象)[^\n]{0,80}(清|清理)/, `${label} 应写明失败记忆的清理条件`);
    assert.match(text, /无时间\/次数上限/, `${label} 应写明失败记忆不设时间/次数上限`);
  }
  for (const [label, text] of [
    ['README.md', readme('README.md')],
    ['docs/ARCHITECTURE.md', doc('ARCHITECTURE.md')],
    ['docs/TOOLS.md', doc('TOOLS.md')],
    ['docs/RUNSCRIPT.md', doc('RUNSCRIPT.md')],
  ] as const) {
    assert.match(text, /单活动批次/, `${label} 应写明丢弃物免疫是单活动批次`);
    assert.match(text, /元数据[^\n]{0,40}(匹配|一致)/, `${label} 应写明丢弃物元数据可读时匹配物品`);
    assert.match(text, /物理 tick/, `${label} 应写明丢弃物观察在下个物理 tick 收口`);
    assert.doesNotMatch(text, /丢弃物免疫按新生成/, `${label} 不应保留按新生成对象观察的旧表述`);
    assert.doesNotMatch(text, /不按位置\/时间窗/, `${label} 不应保留不按位置/时间窗的旧表述`);
  }
  for (const [label, text] of [
    ['README.md', readme('README.md')],
    ['docs/ARCHITECTURE.md', doc('ARCHITECTURE.md')],
  ] as const) {
    assert.match(text, /战力未知/, `${label} 应写明战力未知文案`);
    assert.match(text, /(未知|未知战力)[^\n]{0,80}(置前|之前|排序前)/, `${label} 应写明未知战力排序置前`);
    assert.match(text, /名字\(战力未知\)/, `${label} 应写明未知战力的显示格式`);
    assert.match(text, /战力降序/, `${label} 应写明已知战力排序`);
  }
});

test('当前行为文档同步：Navigator 搜索超时预算、异常/致命错误与参数校验', () => {
  const architecture = doc('ARCHITECTURE.md');
  assert.match(architecture, /搜索超时[^\n]{0,80}(翻倍|双倍)/, 'ARCHITECTURE 应写明搜索超时翻倍预算');
  assert.match(architecture, /primaryTimeoutMS[^\n]{0,40}failureTimeoutMS/, 'ARCHITECTURE 应写明翻倍两项搜索预算');
  assert.match(architecture, /陈旧[^\n]{0,20}CALC_FAILED/, 'ARCHITECTURE 应写明陈旧 CALC_FAILED 不误判新 goto');
  assert.match(
    architecture,
    /NavigationError[^\n]{0,80}getLastCalcError/,
    'ARCHITECTURE 应写明异常映射并保留 getLastCalcError',
  );
  assert.match(architecture, /getFatalError\(\)/, 'ARCHITECTURE 应写明 worker 致命错误入口');
  assert.match(architecture, /粘滞不可用/, 'ARCHITECTURE 应写明致命错误进入粘滞不可用');
  assert.match(
    architecture,
    /timeoutMs[^\n]{0,40}正有限数[^\n]{0,40}Infinity/,
    'ARCHITECTURE 应写明 timeoutMs 参数范围',
  );
  assert.match(architecture, /NaN\/≤0\/非数字/, 'ARCHITECTURE 应写明非法 timeoutMs 拒绝');
  assert.match(architecture, /2\^31-1[^\n]{0,80}分段/, 'ARCHITECTURE 应写明大值分段计时');
  assert.match(architecture, /没有 baritone[^\n]{0,60}stopDigging/, 'ARCHITECTURE 应写明无引擎时 stop 仍清输入');
  assert.match(architecture, /无路径\/目标\/进程且输入已清/, 'ARCHITECTURE 应写明 settle 口径');
  assert.match(
    architecture,
    /settle\(timeoutMs\)[^\n]{0,120}正有限数[^\n]{0,40}Infinity/,
    'ARCHITECTURE 应写明 settle 参数规则',
  );
  assert.doesNotMatch(architecture, /不传[^\n]{0,20}timeoutMs[^\n]{0,40}只靠/, 'ARCHITECTURE 不应保留旧超时收口描述');
  for (const [label, text] of [
    ['README.md', readme('README.md')],
    ['docs/TOOLS.md', doc('TOOLS.md')],
    ['docs/RUNSCRIPT.md', doc('RUNSCRIPT.md')],
  ] as const) {
    assert.match(text, /搜索超时[^\n]{0,80}(翻倍|双倍)/, `${label} 应写明搜索超时自动翻倍续搜`);
  }
  assert.match(doc('NETHER.md'), /搜索超时自动翻倍/, 'NETHER 应写明 FindFortress 搜索超时自动翻倍续搜');
});

test('当前行为文档同步：液体破坏守卫 revision 缓存、液体风险上限现状与 place 豁免', () => {
  const architecture = doc('ARCHITECTURE.md');
  const readmeText = readme('README.md');
  const tools = doc('TOOLS.md');
  for (const [label, text] of [
    ['README.md', readmeText],
    ['docs/ARCHITECTURE.md', architecture],
    ['docs/TOOLS.md', tools],
  ] as const) {
    assert.match(text, /revision/, `${label} 应写明守卫按世界版本缓存`);
    assert.match(text, /方块更新[^\n]{0,80}(失效|丢弃|重建)/, `${label} 应写明版本变化使守卫缓存失效`);
    assert.match(text, /7 格[^\n]{0,80}(共用|水和岩浆|水与岩浆)/, `${label} 应写明水平 7 格水/岩浆共用现状`);
    assert.match(text, /4[–-]7/, `${label} 应写明岩浆 4–7 格保守拒绝`);
    assert.match(text, /maxVisited/, `${label} 应写明 maxVisited 默认变化`);
    assert.match(text, /不设访问格数上限|不限制/, `${label} 应写明默认不限制访问格数`);
    assert.match(text, /24 格[^\n]{0,60}待/, `${label} 应写明向上 24 格上限待裁决`);
    assert.match(text, /place[^\n]{0,60}(不受此限|不拦截|允许)/, `${label} 应写明 place 目标不受液体守卫拦截`);
  }
  for (const [label, text] of [
    ['README.md', readmeText],
    ['docs/ARCHITECTURE.md', architecture],
    ['docs/TOOLS.md', tools],
    ['docs/CONVENTIONS.md', doc('CONVENTIONS.md')],
  ] as const) {
    assert.match(text, /place[^\n]{0,60}(不受此限|不拦截|允许)/, `${label} 应写明 place 目标允许在液体`);
  }
  assert.match(architecture, /3738/, 'ARCHITECTURE 应写明守卫冷启动实测读取数');
  assert.match(architecture, /0\.001ms|0 次读取/, 'ARCHITECTURE 应写明守卫热命中约 0 次读取');
  assert.match(architecture, /0\.72ms|440/, 'ARCHITECTURE 应写明相邻目标实测读取数');
  assert.match(architecture, /100\+ 格[^\n]{0,40}回归/, 'ARCHITECTURE 应写明 100+ 格平地 A* 回归');
  assert.match(architecture, /先于引擎就绪检查/, 'ARCHITECTURE 应写明液体守卫先于引擎就绪检查');
  assert.match(
    architecture,
    /4[–-]7 格[^\n]{0,60}拒绝|岩浆[^\n]{0,60}4[–-]7/,
    'ARCHITECTURE 应写明岩浆 4–7 格保守拒绝',
  );
});

test('当前行为文档同步：狩猎 timeout 不缓存与路线终点复核', () => {
  for (const [label, text] of [
    ['README.md', readme('README.md')],
    ['docs/ARCHITECTURE.md', doc('ARCHITECTURE.md')],
    ['docs/RUNSCRIPT.md', doc('RUNSCRIPT.md')],
  ] as const) {
    assert.match(text, /timeout[^\n]{0,30}不缓存/, `${label} 应写明狩猎预检 timeout 不缓存`);
    assert.match(text, /success[^\n]{0,20}noPath[^\n]{0,30}缓存/, `${label} 应写明 success/noPath 才缓存`);
    assert.match(text, /自身或目标位置读不到[^\n]{0,40}拒绝/, `${label} 应写明自身/目标位置读不到拒绝`);
    assert.match(
      text,
      /所有非空路线终点[^\n]{0,60}近战 3 格内[^\n]{0,100}(终点站位|从终点)/,
      `${label} 应写明所有非空路线终点复核`,
    );
    assert.match(
      text,
      /起点已在近战 3 格内[^\n]{0,120}(近身可达性检查|复核)/,
      `${label} 应写明起点已在近战范围内仍做当前站位复核`,
    );
  }
  const architecture = doc('ARCHITECTURE.md');
  assert.match(architecture, /withGoalSettings/, 'ARCHITECTURE 应写明到达判定经 withGoalSettings');
  assert.match(architecture, /playerFeet[^\n]{0,80}0\.1251/, 'ARCHITECTURE 应写明 playerFeet 回退口径');
  assert.match(architecture, /0\.1251[^\n]{0,40}台阶/, 'ARCHITECTURE 应写明台阶脚格修正');
  assert.match(architecture, /无预检能力|配置构造失败/, 'ARCHITECTURE 应写明无预检能力/配置失败按作废');
  assert.match(architecture, /不冒充[^\n]{0,20}noPath/, 'ARCHITECTURE 应写明作废不冒充 noPath');
});

test('模型一律支持图片输入：非历史文档不残留非视觉路径，建筑与压缩写明始终支持', () => {
  const deadVision =
    /不支持图片|不能看图|看不了图|无图片能力|纯文本路径|仅当子模型支持图片输入|支持图片输入时|模型 `input` 包含 `image`/;
  for (const [label, text] of [
    ['README.md', readme('README.md')],
    ['docs/BUILDING.md', doc('BUILDING.md')],
    ['docs/OPERATIONS.md', doc('OPERATIONS.md')],
    ['docs/CONVENTIONS.md', doc('CONVENTIONS.md')],
  ] as const) {
    assert.doesNotMatch(text, deadVision, `${label} 不应残留非视觉模型的过时描述`);
  }
  const readmeText = readme('README.md');
  assert.doesNotMatch(readmeText, /viewImage/, 'README 不应再出现单独的读图工具 viewImage');
  assert.match(
    readmeText,
    /build[^\n]{0,40}preview[^\n]{0,120}(?:自动附|附在工具结果|直接附)[^\n]{0,40}/,
    'README 应写明 build / preview 产出图片自动直接附在工具结果里',
  );
  assert.match(readmeText, /ReviewBuild[^\n]{0,80}(?:总是附带图片|直接看图)/, 'README 应写明 ReviewBuild 总是附带图片');
  const building = doc('BUILDING.md');
  assert.doesNotMatch(building, /viewImage/, 'BUILDING 不应再出现单独的读图工具 viewImage');
  assert.match(
    building,
    /(?:所有建筑主模型与子模型都直接接收图片|视觉[^\n]{0,40}强制依赖)/,
    'BUILDING 应写明建筑视觉是强制前提、主模型与子模型直接接收图片',
  );
  assert.match(
    building,
    /(?:build|preview)[\s\S]{0,160}(?:自动附在工具结果里|直接附在工具结果里)/,
    'BUILDING 应写明 build / preview 图片直接附在工具结果里',
  );
  assert.match(
    building,
    /ReviewBuild[\s\S]{0,200}(?:(?:附带|附加|附上|收到|直接附带)[^\n]{0,60}PNG|PNG[^\n]{0,60}(?:附带|附加|附上))/,
    'BUILDING 应写明 ReviewBuild 总是直接附带 PNG',
  );
  assert.match(
    building,
    /PNG[^\n]{0,80}base64[^\n]{0,40}图片块|base64[^\n]{0,40}图片块/,
    'BUILDING 应写明审稿 PNG 以 base64 图片块附加',
  );
  const operations = doc('OPERATIONS.md');
  for (const provider of ['ali-token-plan-provider', 'siliconflow-provider']) {
    assert.match(
      operations,
      new RegExp(`${provider}[^\\n]{0,160}全尺寸|全尺寸[^\\n]{0,160}${provider}`),
      `OPERATIONS 应写明 ${provider} 声明全尺寸图片`,
    );
  }
  assert.match(
    operations,
    /历史图片块[^\n]{0,80}base64|base64[^\n]{0,80}历史图片块/,
    'OPERATIONS 应写明摘要始终附带完整 base64 历史图片块',
  );
});

test('模型工具文案总量不设上限的原则与文档同步', () => {
  for (const [label, text] of [
    ['AGENTS.md', readme('AGENTS.md')],
    ['docs/CONVENTIONS.md', doc('CONVENTIONS.md')],
  ] as const) {
    assert.match(text, /工具文案[^\n]{0,40}(不设上限|不设总量上限)/, `${label} 应写明模型工具文案总量不设上限`);
    assert.match(text, /工具文案[^\n]{0,60}(高质量|质量优先)/, `${label} 应写明工具文案以质量优先`);
  }
});
