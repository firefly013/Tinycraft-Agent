/**
 * 方块状态 → 放置物品：逐块放置规划与逐块撤销共用的解析入口。
 *
 * 规则从 minecraft-data 的方块/物品表推导：先看挂墙变体，再看同名物品与掉落物；
 * 只有数据里确实缺口（无掉落、无同名物品）的少数方块才用显式映射补齐。
 */
import { createRequire } from 'node:module';

interface McItem {
  name: string;
}

interface McBlockState {
  name: string;
  type?: string;
  num_values?: number;
  values?: readonly string[];
}

interface McBlock {
  id: number;
  name: string;
  boundingBox?: string;
  drops?: readonly unknown[];
  states?: readonly McBlockState[];
  /** 默认状态在状态表里的编号；用于推导默认属性（如默认 age）。 */
  defaultState?: number;
  minStateId?: number;
}

interface McDataView {
  blocksByName: Record<string, McBlock | undefined>;
  items: Record<number, McItem | undefined>;
  itemsByName: Record<string, McItem | undefined>;
}

const require = createRequire(import.meta.url);
const loadMcData = require('minecraft-data') as (version: string) => McDataView | null;

const dataCache = new Map<string, McDataView | null>();

/** 按版本缓存 minecraft-data 实例；未知版本返回 null，由调用方给出明确 reason。 */
function dataFor(version: string): McDataView | null {
  if (!dataCache.has(version)) {
    try {
      dataCache.set(version, loadMcData(version) ?? null);
    } catch {
      // 非法/不支持的版本号：统一按“不认识该版本”处理并在解析结果里说明。
      dataCache.set(version, null);
    }
  }
  return dataCache.get(version) ?? null;
}

export type PlaceItemResolution = { item: string } | { reason: string };

/** 方块状态串里的方块名：去掉命名空间与属性。 */
export function stateName(state: string): string {
  return state.replace(/^minecraft:/, '').split('[')[0];
}

/** 挂墙变体名：oak_wall_sign → oak_sign，wall_torch → torch。 */
function wallVariantName(name: string): string | null {
  if (name.includes('_wall_')) return name.replace('_wall_', '_');
  if (name.startsWith('wall_')) return name.slice('wall_'.length);
  return null;
}

function dropItemId(entry: unknown): number | null {
  if (typeof entry === 'number') return entry;
  if (typeof entry !== 'object' || entry == null) return null;
  const drop = (entry as { drop?: unknown }).drop;
  if (typeof drop === 'number') return drop;
  if (typeof drop === 'object' && drop != null) {
    const id = (drop as { id?: unknown }).id;
    return typeof id === 'number' ? id : null;
  }
  return null;
}

/**
 * 方块掉落物里存在的物品名（去重、去掉伪物品 air）。
 *
 * 数据里的 drops 是物品 id；1.21.4 里个别方块把 air 写成掉落物（如 resin_clump），
 * 不滤掉会把树脂团块错映射成空气。
 */
function dropItemNames(block: McBlock, data: McDataView): string[] {
  const names = new Set<string>();
  for (const entry of block.drops ?? []) {
    const id = dropItemId(entry);
    if (id == null) continue;
    const item = data.items[id];
    if (item != null && item.name !== 'air' && data.itemsByName[item.name] != null) names.add(item.name);
  }
  return [...names];
}

function hasAgeState(block: McBlock): boolean {
  return (block.states ?? []).some((state) => state.name === 'age');
}

/** 状态串里的属性表（不解析方块名；无属性返回空表）。 */
function stateProps(state: string): Record<string, string> {
  const open = state.indexOf('[');
  if (open < 0) return {};
  const props: Record<string, string> = {};
  const body = state.slice(open + 1, state.endsWith(']') ? -1 : undefined);
  for (const pair of body.split(',')) {
    const eq = pair.indexOf('=');
    if (eq < 0) continue;
    props[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
  }
  return props;
}

/**
 * 从 minecraft-data 的默认状态编号推导该方块默认状态的全部属性。
 *
 * 状态编号的编码方式与 prismarine-block 一致：states 数组靠后的属性变化最快；
 * 按默认状态相对 minStateId 的偏移从后往前逐位解码，不写死任何属性的默认值。
 * 缺状态表编号或偏移越界时返回 null，由调用方保守处理。
 */
function defaultProps(block: McBlock): Record<string, string> | null {
  const states = block.states ?? [];
  if (states.length === 0) return {};
  if (block.defaultState == null || block.minStateId == null) return null;
  let offset = block.defaultState - block.minStateId;
  if (offset < 0) return null;
  const props: Record<string, string> = {};
  for (let i = states.length - 1; i >= 0; i -= 1) {
    const state = states[i];
    const count = state.num_values ?? state.values?.length ?? 0;
    if (count <= 0) return null;
    const valueIndex = offset % count;
    offset = Math.floor(offset / count);
    if (state.type === 'bool') {
      props[state.name] = valueIndex === 0 ? 'true' : 'false';
    } else {
      props[state.name] = state.values?.[valueIndex] ?? String(valueIndex);
    }
  }
  return offset === 0 ? props : null;
}

type StatePropRule = { kind: 'count' } | { kind: 'reject'; value: string };

/**
 * 状态属性中的“数量/成对”规则（按属性名而非方块名匹配）。
 *
 * - count：蜡烛/海泡菜/海龟蛋/粉红花瓣/蛋糕咬痕等数量或阶段属性，显式值偏离默认值
 *   意味着需要多件物品或分次操作，单次放置无法复现。
 * - reject：门/高植物等上半（half=upper）、床头（part=head）单次放置只能得到另一半；
 *   stairs/trapdoor 的 half=top/bottom 不在此规则内。
 */
const STATE_PROP_RULES: Readonly<Record<string, StatePropRule>> = {
  candles: { kind: 'count' },
  pickles: { kind: 'count' },
  eggs: { kind: 'count' },
  flower_amount: { kind: 'count' },
  bites: { kind: 'count' },
  half: { kind: 'reject', value: 'upper' },
  part: { kind: 'reject', value: 'head' },
};

/** 显式数量/成对属性无法由单次物品放置复现时返回 reason。 */
function statePropRejection(
  block: McBlock,
  props: Record<string, string>,
  defaults: Record<string, string> | null,
): string | null {
  for (const [prop, rule] of Object.entries(STATE_PROP_RULES)) {
    const value = props[prop];
    if (value == null) continue;
    const defaultValue = defaults?.[prop];
    if (rule.kind === 'reject') {
      if (value !== rule.value) continue;
      const defaultInfo = defaultValue == null ? '' : `（默认 ${prop}=${defaultValue}）`;
      return `该方块状态的 ${prop}=${value}${defaultInfo}，单次物品放置无法复现`;
    }
    if (defaults == null) {
      return `无法解码方块 ${block.name} 的默认状态，不能确认显式属性 ${prop}=${value} 能否由单次物品放置复现（需要多件物品或分次放置）`;
    }
    if (value !== defaultValue) {
      return `该方块状态的 ${prop}=${value} 与默认值 ${prop}=${defaultValue ?? '未知'} 不同，单次物品放置无法复现，需要多件物品或分次放置`;
    }
  }
  return null;
}

/**
 * 数据缺口映射：drops 与同名物品都推不出来的少数方块。
 *
 * 能用 drops 或同名物品推导的都不放这里。melon_stem / pumpkin_stem 在部分版本
 * 的 drops 是空气或缺失，统一在这里补齐种子；附着的茎由前面的 attached_* 规则拒绝。
 * cave_vines 不再映射 glow_berries：物品放下无法保证 berries 状态。
 */
const DATA_GAP_ITEMS: Readonly<Record<string, string>> = {
  sweet_berry_bush: 'sweet_berries',
  melon_stem: 'melon_seeds',
  pumpkin_stem: 'pumpkin_seeds',
};

/**
 * 把方块状态解析成逐块放置需要的物品名。
 *
 * - 方块名先去命名空间和属性；不认识方块/版本直接返回 reason，不猜。
 * - attached_*（附着的瓜茎等）由果实长成时自动形成，种子放下只会得到无附着的茎，
 *   不能直接放置，直接返回 reason。
 * - 带 age 状态且状态串显式写了非默认 age 时返回 reason：种子/作物物品放下只能得到
 *   默认成熟度（通常 age=0），无法复现 age=7 等成熟状态；未写 age 或等于默认 age 时放行。
 * - 状态中显式指定数量/成对属性且无法由单次放置复现时返回 reason：多数量属性
 *   （candles/pickles/eggs/flower_amount/bites）偏离默认值意味着需要多件物品或分次放置；
 *   half=upper（门/高植物上半）、part=head（床头）单次放置只能得到默认的另一半。
 *   默认值由 defaultState 解码，裸名或显式值等于默认值时放行。
 * - 挂墙变体（`_wall_` → `_`，前缀 `wall_` → 去掉）对应物品存在时优先用它：
 *   覆盖墙上的火把/红石火把/灵魂火把、各色挂墙告示牌/悬挂告示牌/旗帜、
 *   头颅以及珊瑚墙扇。这是唯一有意做的跨方块转换。
 * - 有同名物品时通常用同名物品；但空心且带生长阶段（`age`）的作物方块，
 *   若 drops 恰好是一件与同名物品不同的物品（wheat → wheat_seeds），
 *   则以 drops 为准。遍历四个目标版本确认只有 wheat 命中；同为空心的
 *   cobweb（drops=string）、dead_bush（drops=stick）不是作物，避免被 drops 误导。
 * - 无同名物品时：drops 恰好一件物品就用它（redstone_wire→redstone、作物种子、
 *   tripwire→string 等）；多件掉落（potted_*）说明需要多件物品组合，逐块模式不支持。
 * - 最后查少量显式缺口映射；仍无对应物品的方块返回明确 reason。
 * - 候选物品若在方块表里存在同名方块且不是目标方块本身，物品对应的是那个方块而不是目标方块
 *   （water_cauldron→cauldron、*_candle_cake→*_candle、kelp_plant→kelp、
 *   big_dripleaf_stem→big_dripleaf、bamboo_sapling→bamboo 等），返回 reason。
 */
export function resolvePlaceItem(state: string, mcVersion: string): PlaceItemResolution {
  const name = stateName(state);
  if (name === '') return { reason: '方块状态缺少方块名' };
  const data = dataFor(mcVersion);
  if (data == null) return { reason: `不认识的 Minecraft 版本：${mcVersion}` };
  const block = data.blocksByName[name];
  if (block == null) return { reason: `minecraft-data 不认识的方块：${name}` };

  if (name.startsWith('attached_')) {
    return { reason: `附着的方块 ${name} 由生长自动形成，不能由物品直接放置` };
  }

  const props = stateProps(state);
  const defaults = defaultProps(block);
  if (hasAgeState(block) && props.age != null) {
    const fallbackAge = defaults?.age ?? null;
    if (fallbackAge != null && props.age !== fallbackAge) {
      return {
        reason: `该方块带生长阶段（age=${props.age}），物品放置无法复现成熟度（默认 age=${fallbackAge}）`,
      };
    }
  }

  const propRejection = statePropRejection(block, props, defaults);
  if (propRejection != null) return { reason: propRejection };

  const wallItem = wallVariantName(name);
  if (wallItem != null && data.itemsByName[wallItem] != null) return { item: wallItem };

  const drops = dropItemNames(block, data);
  const sameItem = data.itemsByName[name];
  let item: string;
  if (sameItem != null) {
    if (block.boundingBox === 'empty' && hasAgeState(block) && drops.length === 1 && drops[0] !== name) {
      item = drops[0];
    } else {
      item = name;
    }
  } else if (drops.length === 1) {
    item = drops[0];
  } else if (drops.length > 1) {
    return { reason: `该方块需要多件物品组合放置（${drops.join(' + ')}），逐块模式不支持` };
  } else {
    const gapItem = DATA_GAP_ITEMS[name];
    if (gapItem == null) return { reason: '该方块无法用物品直接放置' };
    if (data.itemsByName[gapItem] == null) return { reason: `物品 ${gapItem} 在 ${mcVersion} 中不存在` };
    item = gapItem;
  }

  const itemBlock = data.blocksByName[item];
  if (itemBlock != null && itemBlock.id !== block.id) {
    return { reason: `物品 ${item} 对应的方块是 ${item}，不是目标方块 ${name}，无法放出 ${name}` };
  }
  return { item };
}
