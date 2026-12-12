/**
 * 工具目录：模型能看到的全部能力面。
 *
 * 一共 27 条声明 = 19 个核心工具（15 个动作原语 + Finish / Stop / UpdateGoal / findBlock）
 * + 8 个建筑工具。建筑工具在运行时是否交给模型，由装配层按 `building` 是否存在过滤。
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

const DECLARATIONS: readonly Declaration[] = [
  {
    name: 'goTo',
    action: true,
    params: { x: { type: 'int' }, y: { type: 'int' }, z: { type: 'int' } },
  },
  {
    name: 'mineBlock',
    action: true,
    // 有副作用：身体侧没有登记 resume，抢占后不续做。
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
    params: {
      type: { type: 'string' },
      count: { type: 'int', optional: true },
      radius: { type: 'int', optional: true },
      scope: { type: 'string', optional: true },
    },
  },
  {
    name: 'placeBlock',
    action: true,
    params: { type: { type: 'string' }, x: { type: 'int' }, y: { type: 'int' }, z: { type: 'int' } },
  },
  {
    name: 'placeHere',
    action: true,
    params: { type: { type: 'string' }, count: { type: 'int', optional: true } },
  },
  {
    name: 'container',
    action: true,
    params: {
      op: { type: 'string' },
      items: { type: 'string', optional: true },
      type: { type: 'string', optional: true },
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
    // 只对 smelt 有效（它写检查点）；put 被续做时只回一句"不确定，先看一眼"。
    params: {
      op: { type: 'string' },
      slot: { type: 'string', optional: true },
      items: { type: 'string', optional: true },
      fuel: { type: 'string', optional: true },
      coords: { type: 'string', optional: true },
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
    name: 'inventory',
    action: true,
    params: {
      op: { type: 'string' },
      slot: { type: 'int', optional: true },
      count: { type: 'int', optional: true },
    },
  },
  {
    name: 'findBlock',
    action: false,
    params: { name: { type: 'string' }, radius: { type: 'int', optional: true } },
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
    params: { sessionId: { type: 'string' }, preview: { type: 'string', optional: true } },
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
    params: { query: { type: 'string', optional: true } },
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
      clearAir: { type: 'boolean', optional: true },
    },
  },
  {
    name: 'UndoBuild',
    action: true,
    // 有副作用：没有登记 resume，抢占后不续做（还原跑一半比不跑更糟）。
    params: { blueprint: { type: 'string' } },
  },
];

/** 把 prompts.ts 里的文字贴到结构上。 */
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
  return { ...declaration, description: text.description, ...(params == null ? {} : { params }) };
}

/** 所有模型可见工具都必须带这个参数：解释这一次调用是为了干什么。 */
export const TOOL_INTENT_PARAM_DESCRIPTION = '必填；用一句话说明这一次调用是为了干什么（人会看，也会进工具调用日志）';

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
