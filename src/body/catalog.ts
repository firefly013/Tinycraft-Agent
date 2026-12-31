/**
 * 工具目录：模型能看到的全部能力面。
 *
 * 一共 31 条声明 = 22 个核心工具（18 个动作原语 + Finish / Stop / UpdateGoal / findBlock）
 * + 9 个建筑工具。建筑工具在运行时是否交给模型，由装配层按 `building` 是否存在过滤。
 * 其中 BuildNetherPortal / FindFortress / TradeWithPiglin 是明确授权的单用途脚本例外。
 *
 * 名字沿用旧仓库（模型已经学会）；**说明文字全部在 `src/prompts.ts`**，
 * 这里只留结构：名字、占不占身体、参数类型。
 *
 * 动作工具的执行契约由 Runner 统一保证：**调用立刻 accepted，完成以 L3 Tool
 * 事件回报**，查询类立刻返回；两者只由 `action` 区分。
 *
 * 续做能力由身体侧原语登记的 `resume` 钩子决定：没登记 = 抢占后不续做。
 */
import { TOOL_TEXT } from '../prompts.ts';
import type { ToolDeclaration } from '../shared/tools.ts';

/** 只有结构；description 由 prompts.ts 填。 */
type Declaration = Omit<ToolDeclaration, 'description'>;

// 约束字段（min/max/enum/default/items）是参数契约的唯一真源：checkArgs 据此校验并填默认，
// 越界一律拒绝（身体侧钳位只作纵深防御）。约束=行为收紧，接线一个工具核实一个身体处理，不预先铺满。
const DECLARATIONS: readonly Declaration[] = [
  {
    name: 'goTo',
    action: true,
    params: { x: { type: 'int' }, y: { type: 'int' }, z: { type: 'int' } },
  },
  {
    name: 'mineBlock',
    action: true,
    // 可续做：resume 先确认目标格是否已经是空气，再继续挖。
    params: {
      x: { type: 'int' },
      y: { type: 'int' },
      z: { type: 'int' },
      force: { type: 'boolean', optional: true },
    },
  },
  {
    name: 'collectBlock',
    action: true,
    // 数值与身体 collectBlockRun 的钳位一致（count∈[1,64]、radius∈[8,128]、scope 二选一），
    // 区别只在越界从“静默钳位”变成 checkArgs 拒绝。
    params: {
      type: { type: 'string' },
      count: { type: 'int', optional: true, default: 1, min: 1, max: 64 },
      radius: { type: 'int', optional: true, default: 32, min: 8, max: 128 },
      scope: { type: 'string', optional: true, enum: ['near', 'loaded'], default: 'near' },
    },
  },
  {
    name: 'placeBlock',
    action: true,
    params: {
      slot: { type: 'string' },
      type: { type: 'string' },
      x: { type: 'int' },
      y: { type: 'int' },
      z: { type: 'int' },
    },
  },
  {
    name: 'placeHere',
    action: true,
    params: {
      slot: { type: 'string' },
      type: { type: 'string' },
      count: { type: 'int', optional: true },
    },
  },
  {
    name: 'container',
    action: true,
    params: {
      op: { type: 'string' },
      coords: { type: 'string', optional: true },
    },
  },
  {
    name: 'useBlock',
    action: true,
    params: { x: { type: 'int' }, y: { type: 'int' }, z: { type: 'int' } },
  },
  {
    name: 'craft',
    action: true,
    params: { item: { type: 'string' }, count: { type: 'int', optional: true } },
  },
  {
    name: 'furnace',
    action: true,
    // 只有 smelt 写检查点、可续做；read 不修改熔炉，被抢占就重读。
    params: {
      op: { type: 'string' },
      coords: { type: 'string', optional: true },
      input: { type: 'string', optional: true },
      fuel: { type: 'string', optional: true },
      to: { type: 'string', optional: true },
    },
  },
  {
    name: 'attack',
    action: true,
    params: {
      entityId: { type: 'int', optional: true },
      target: { type: 'string', optional: true },
      type: { type: 'string', optional: true },
    },
  },
  {
    name: 'useEntity',
    action: true,
    // 右键实体可能有副作用；不登记 resume。
    params: {
      entityId: { type: 'int', optional: true },
      target: { type: 'string', optional: true },
      type: { type: 'string', optional: true },
    },
  },
  {
    name: 'moveItem',
    action: true,
    params: {
      op: { type: 'string' },
      from: { type: 'string' },
      to: { type: 'string' },
      count: { type: 'int', optional: true },
      coords: { type: 'string', optional: true },
    },
  },
  {
    name: 'inspectItem',
    action: true,
    // 只读：不修改槽位、不登记 resume；只记录被查看槽位的观察。
    params: {
      slot: { type: 'string' },
      coords: { type: 'string', optional: true },
    },
  },
  {
    name: 'inventory',
    action: true,
    params: {
      op: { type: 'string' },
      slot: { type: 'string' },
      count: { type: 'int', optional: true },
    },
  },
  {
    name: 'RunScript',
    action: true,
    params: { code: { type: 'string' }, timeoutSeconds: { type: 'int', min: 1 } },
  },
  {
    name: 'findBlock',
    action: false,
    // 边界含两端；缺省 64 与原 bot.ts 钳位默认一致。方块名归一化唯一真源在身体 locateBlock。
    params: { name: { type: 'string' }, radius: { type: 'int', optional: true, min: 8, max: 128, default: 64 } },
  },
  // ── 下界：明确授权的单用途脚本；不互相吞并 ──
  {
    name: 'BuildNetherPortal',
    action: true,
    params: { radius: { type: 'int', optional: true } },
  },
  {
    name: 'FindFortress',
    action: true,
    params: {
      direction: { type: 'string', optional: true },
      maxDistance: { type: 'int', optional: true },
    },
  },
  {
    name: 'TradeWithPiglin',
    action: true,
    params: {
      item: { type: 'string', optional: true },
      count: { type: 'int', optional: true },
      maxGold: { type: 'int', optional: true },
      radius: { type: 'int', optional: true },
    },
  },
  { name: 'Finish', action: false },
  { name: 'Stop', action: false },
  {
    name: 'UpdateGoal',
    action: false,
    params: { goal: { type: 'string' } },
  },
  // ── 建筑：设计是后台任务（本地工具，立刻返回、完成事件唤醒），施工占身体 ──
  {
    name: 'DesignBuild',
    action: false,
    params: { brief: { type: 'string' }, tags: { type: 'string', optional: true } },
  },
  {
    name: 'ReviewBuild',
    action: false,
    // preview 是真字符串数组（mc-build 参数透传）；元素类型由 checkArgs 校验，不再手工 JSON.parse。
    params: { sessionId: { type: 'string' }, preview: { type: 'array', optional: true, items: { type: 'string' } } },
  },
  {
    name: 'SendToSubagent',
    action: false,
    params: { sessionId: { type: 'string' }, instructions: { type: 'string' } },
  },
  {
    name: 'AcceptBuild',
    action: false,
    params: { sessionId: { type: 'string' } },
  },
  {
    name: 'CancelDesign',
    action: false,
    params: { sessionId: { type: 'string' } },
  },
  {
    name: 'ListBlueprints',
    action: false,
    params: {
      query: { type: 'string', optional: true },
      tag: { type: 'string', optional: true },
      reusable: { type: 'boolean', optional: true },
    },
  },
  {
    name: 'MarkReusable',
    action: false,
    params: {
      blueprint: { type: 'string' },
      reusable: { type: 'boolean', optional: true, default: true },
    },
  },
  {
    name: 'BuildAt',
    action: true,
    params: {
      blueprint: { type: 'string' },
      x: { type: 'int' },
      y: { type: 'int' },
      z: { type: 'int' },
      mode: { type: 'string', optional: true },
      clearAir: { type: 'boolean', optional: true, default: true },
    },
  },
  {
    name: 'UndoBuild',
    action: true,
    // 有副作用：没有登记 resume，抢占后不续做（还原跑一半比不跑更糟）。
    params: { blueprint: { type: 'string' } },
  },
];

const PARAM_TYPE_TEXT: Readonly<Record<string, string>> = {
  string: '字符串',
  int: '整数',
  float: '数字',
  boolean: '布尔',
  array: '数组',
};

/** 单个参数的紧凑类型/约束说明：类型、必填/可选、默认值、范围、枚举、数组元素。 */
function paramConstraint(
  param: NonNullable<ToolDeclaration['params']>[string],
  description: string | undefined,
): string {
  const parts: string[] = [PARAM_TYPE_TEXT[param.type] ?? param.type];
  const conditionallyRequired = description?.includes('必填') === true;
  parts.push(param.optional === true ? (conditionallyRequired ? '条件必填' : '可选') : '必填');
  if (param.default !== undefined) parts.push(`默认 ${JSON.stringify(param.default)}`);
  if (param.min !== undefined && param.max !== undefined) parts.push(`范围 ${param.min}–${param.max}`);
  else if (param.min !== undefined) parts.push(`最小 ${param.min}`);
  else if (param.max !== undefined) parts.push(`最大 ${param.max}`);
  if (param.enum != null) parts.push(`取值 ${param.enum.join(' / ')}`);
  if (param.type === 'array' && param.items != null)
    parts.push(`元素 ${PARAM_TYPE_TEXT[param.items.type] ?? param.items.type}`);
  return parts.join('；');
}

/**
 * RunScript 的「动作函数」章节由 catalog 声明 + prompts.ts 文案生成：
 * 新加动作或参数只改声明与 prompts，RunScript 的模型可见参考自动跟上，不另写一份副本。
 */
function renderScriptActionReference(): string {
  const lines: string[] = [];
  for (const declaration of DECLARATIONS) {
    if (declaration.name === 'RunScript' || declaration.action !== true) continue;
    const text = TOOL_TEXT[declaration.name];
    if (text == null) throw new Error(`工具 ${declaration.name} 缺提示词（src/prompts.ts）`);
    const params = declaration.params ?? {};
    const paramNames = Object.keys(params).filter((key) => key !== 'descriptions');
    const signature =
      paramNames.length === 0
        ? '()'
        : `({ ${paramNames.map((key) => `${key}${params[key]?.optional === true ? '?' : ''}`).join(', ')} })`;
    lines.push(`### await ${declaration.name}${signature} → Promise<string>`);
    lines.push(text.description);
    if (declaration.name === 'BuildAt' || declaration.name === 'UndoBuild') {
      lines.push('（仅当配置了建筑工具时可用。）');
    }
    for (const key of paramNames) {
      const param = params[key];
      if (param == null) continue;
      const rawDescription = text.params?.[key];
      const description =
        rawDescription != null && param.optional === true && rawDescription.startsWith('可选；')
          ? rawDescription.slice('可选；'.length)
          : rawDescription;
      lines.push(
        `- \`${key}\`（${paramConstraint(param, rawDescription)}）${description == null ? '' : `：${description}`}`,
      );
    }
    lines.push('');
  }
  return lines.join('\n').trimEnd();
}

/** 把 prompts.ts 里的文字贴到结构上；RunScript 的 `{{SCRIPT_ACTIONS}}` 由声明生成的动作参考替换。 */
function withText(declaration: Declaration): ToolDeclaration {
  const text = TOOL_TEXT[declaration.name];
  if (text == null) throw new Error(`工具 ${declaration.name} 缺提示词（src/prompts.ts）`);
  const params =
    declaration.params == null
      ? undefined
      : Object.fromEntries(
          Object.entries(declaration.params).map(([key, param]) => [
            key,
            text.params?.[key] == null ? param : { ...param, description: text.params[key] },
          ]),
        );
  const description =
    declaration.name === 'RunScript'
      ? text.description.replace('{{SCRIPT_ACTIONS}}', renderScriptActionReference())
      : text.description;
  return { ...declaration, description, ...(params == null ? {} : { params }) };
}

/** 所有模型可见工具都必须带这个参数：解释这一次调用是为了干什么。 */
export const TOOL_INTENT_PARAM_DESCRIPTION = '必填；一句话说明这次调用要干什么（人会看，也会进日志）';

/** 给每个工具补上 descriptions 参数，保证“每次调用都解释目的”是契约而不是自觉。 */
function withIntent(declaration: ToolDeclaration): ToolDeclaration {
  return {
    ...declaration,
    params: {
      ...(declaration.params ?? {}),
      descriptions: { type: 'string', description: TOOL_INTENT_PARAM_DESCRIPTION },
    },
  };
}

/** 模型可见的完整工具声明：结构 + prompts.ts 文案 + 必填 descriptions。 */
export const CATALOG: readonly ToolDeclaration[] = DECLARATIONS.map(withText).map(withIntent);

/** 按名字查声明；执行器与参数校验用。 */
export const TOOL_BY_NAME = new Map(CATALOG.map((tool) => [tool.name, tool]));
