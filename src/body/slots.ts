/*
 * 槽位地址、观察记录与移动校验——身体层纯函数，不打开窗口、不执行点击。
 *
 * 物品引用统一为实例引用后，模型看到与提交的每一格都用同一种地址写法：
 * `inv:12`（玩家背包绝对槽位）、`container:3`（打开中的容器窗口格号）、
 * `furnace:input|fuel|output`（熔炉逻辑槽）。本模块只做纯数据：
 *
 * - 地址解析与格式化（全仓库唯一入口）：非法输入显式报错并说明合法格式，
 *   绝不猜测、不静默截断；
 * - 窗口作用域键（windowScopeKey）：观察记录按窗口为键，双箱的两个半箱归并到
 *   同一个键——清点任一半后，用另一半坐标操作也命中同一份观察记录；
 * - 观察库（ObservationStore）与快照守卫（guardObserved）：记录"模型最近一次
 *   被告知的槽位内容"，模型动作在第一次修改之前比对当前内容——未观察或已变化
 *   就整次拒绝，不留下半完成状态。反射与目标型动作不使用观察记录，由调用方绕过；
 * - 移动/交换的纯推导（planMove/validateSwap）：源数量、目标容量与物品身份全部
 *   在执行前校验，并产出期望的源/目标内容，供执行层回读比对。
 *
 * 窗口槽位映射、点击序列与回读属于调用方（身体层的窗口适配模块），本模块不接触 mineflayer。
 */
import { formatItemIdentity, type ItemIdentity, type LiveItem } from '../shared/live_state.ts';

/** 玩家背包可寻址槽位：5–8 护甲、9–35 主背包、36–44 快捷栏、45 副手；0–4 是合成/产物格，不可寻址。 */
export const INV_SLOT_MIN = 5;
export const INV_SLOT_MAX = 45;
/** 容器/熔炉窗口里的玩家物品栏只有 9–44 这 36 格；护甲槽 5–8 与副手槽 45 不在窗口中。 */
export const WINDOW_INV_SLOT_MIN = 9;
export const WINDOW_INV_SLOT_MAX = 44;

export type SlotScope = 'inv' | 'container' | 'furnace';
export type FurnaceSlotName = 'input' | 'fuel' | 'output';

export interface SlotAddress {
  scope: SlotScope;
  index: number | FurnaceSlotName;
  /** 规范化后的地址字符串（如 `inv:12`）；回执与观察记录用同一份文本。 */
  raw: string;
}

export type SlotParse = { ok: true; address: SlotAddress } | { ok: false; message: string };

/** 合法格式说明：所有"形状不对"的报错都以它开头，让模型一眼看到合法写法。 */
const FORMAT_GUIDE =
  '槽位地址格式不对：合法格式为 inv:5 到 inv:45、container:0 起的非负整数、furnace:input|furnace:fuel|furnace:output。';

/** 报错里回显未知输入：字符串以外的值用 JSON 展示（不可序列化时退回 String）。 */
function describeInput(value: unknown): string {
  return JSON.stringify(value) ?? String(value);
}

/**
 * 槽位地址解析唯一入口。`inv` 只接受 5–45 的纯数字；`container` 只接受非负纯数字
 * （上限由窗口决定，这里不拦）；`furnace` 只接受三个逻辑槽名。非字符串、空串、
 * 未知前缀、非法数字都返回说明合法格式的消息；`raw` 存规范化后的地址。
 */
export function parseSlotAddress(raw: unknown): SlotParse {
  const invalid = (received: string): SlotParse => ({ ok: false, message: `${FORMAT_GUIDE}收到 ${received}。` });
  if (typeof raw !== 'string') return invalid(describeInput(raw));
  const text = raw.trim();
  if (text === '') return invalid('空字符串');
  const colon = text.indexOf(':');
  const scope = colon < 0 ? '' : text.slice(0, colon);
  const rest = colon < 0 ? '' : text.slice(colon + 1);
  switch (scope) {
    case 'inv': {
      if (!/^\d+$/.test(rest)) return invalid(text);
      const slot = Number(rest);
      if (slot < INV_SLOT_MIN || slot > INV_SLOT_MAX) {
        return {
          ok: false,
          message: `inv 槽位地址必须在 ${INV_SLOT_MIN}–${INV_SLOT_MAX} 范围内（${INV_SLOT_MIN}–8 护甲、9–35 主背包、36–44 快捷栏、45 副手），收到 ${text}。`,
        };
      }
      return { ok: true, address: { scope: 'inv', index: slot, raw: `inv:${slot}` } };
    }
    case 'container': {
      if (!/^\d+$/.test(rest)) return invalid(text);
      const index = Number(rest);
      return { ok: true, address: { scope: 'container', index, raw: `container:${index}` } };
    }
    case 'furnace': {
      if (rest !== 'input' && rest !== 'fuel' && rest !== 'output') return invalid(text);
      return { ok: true, address: { scope: 'furnace', index: rest, raw: `furnace:${rest}` } };
    }
    default:
      return invalid(text);
  }
}

/** 把规范化地址格式化回文本：`inv:12` / `container:3` / `furnace:input`。 */
export function formatSlotAddress(address: SlotAddress): string {
  return `${address.scope}:${address.index}`;
}

/**
 * inv 槽位在指定窗口上下文里是否可用：单独操作玩家背包时 5–45 都可用；
 * 涉及容器/熔炉窗口时只有 9–44 在窗口里，护甲槽与副手槽直接拒绝。
 */
export function invSlotAllowedInWindow(slot: number, kind: 'player' | 'container' | 'furnace'): boolean {
  if (!Number.isInteger(slot)) return false;
  if (kind === 'player') return slot >= INV_SLOT_MIN && slot <= INV_SLOT_MAX;
  return slot >= WINDOW_INV_SLOT_MIN && slot <= WINDOW_INV_SLOT_MAX;
}

export interface BlockPos {
  x: number;
  y: number;
  z: number;
}

export interface BlockLike {
  name?: unknown;
  position: BlockPos;
  getProperties?: () => Record<string, unknown>;
}

/** 只有这两种方块会并箱；木桶、潜影盒等其它容器永不合并。 */
const DOUBLE_CHEST_NAMES: ReadonlySet<string> = new Set(['chest', 'trapped_chest']);

/** 四个水平相邻方向（双箱只水平合并，不上下合并）。 */
const HORIZONTAL_OFFSETS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;

function coordsOf(pos: BlockPos): string {
  return `${pos.x},${pos.y},${pos.z}`;
}

/**
 * 观察记录的窗口作用域键。熔炉与普通容器：`kind|dimension|single|坐标`。
 * 箱子（chest/trapped_chest）额外检查四个水平相邻格：有同名方块时两半共享同一个
 * 54 槽窗口，两个坐标排序后生成 `kind|dimension|pair|坐标A;坐标B`——从任一半
 * 计算都得到同一个键。neighborAt 只回答"这一格是否站着同名方块"；相邻格坐标
 * 直接取查询位置，不读返回对象的 position。
 */
export function windowScopeKey(
  kind: 'container' | 'furnace',
  dimension: string,
  block: BlockLike,
  neighborAt: (pos: BlockPos) => BlockLike | null,
): string {
  if (kind === 'container' && typeof block.name === 'string' && DOUBLE_CHEST_NAMES.has(block.name)) {
    for (const [dx, dz] of HORIZONTAL_OFFSETS) {
      const pos = { x: block.position.x + dx, y: block.position.y, z: block.position.z + dz };
      const neighbor = neighborAt(pos);
      if (neighbor == null || neighbor.name !== block.name) continue;
      const [first, second] = [coordsOf(block.position), coordsOf(pos)].sort();
      return `${kind}|${dimension}|pair|${first};${second}`;
    }
  }
  return `${kind}|${dimension}|single|${coordsOf(block.position)}`;
}

/** 槽位观察：模型最近一次被告知的身份；null = 观察到是空槽。 */
export type SlotObservation = ItemIdentity | null;

/** 玩家背包观察记录的作用域键。 */
export const INV_SCOPE_KEY = 'inv';

/**
 * 从 LiveItem 剥掉 slot/held，只取物品身份字段（可选字段只在读到时带）。
 * `hasDetails` 仅 true 时复制：详情标记随观察记录保留，守卫回执与快照标记一致；
 * 指纹比较（sameItemComponents/sameItemIdentity/sameItemKind）不读它。
 */
function itemIdentity(item: LiveItem): ItemIdentity {
  const identity: ItemIdentity = { name: item.name, count: item.count };
  if (item.durabilityUsed != null) identity.durabilityUsed = item.durabilityUsed;
  if (item.durabilityMax != null) identity.durabilityMax = item.durabilityMax;
  if (item.enchantments != null) identity.enchantments = [...item.enchantments];
  if (item.customName != null) identity.customName = item.customName;
  if (item.hasDetails === true) identity.hasDetails = true;
  return identity;
}

/**
 * 观察库：Map<scopeKey, Map<address, 观察>>。快照渲染、容器清点、熔炉读取与
 * 槽位操作回执都把"模型最近一次被告知的内容"写进来。
 * `get` 返回 undefined = 从未观察过（守卫拒绝并提示先看快照/清点）；
 * 返回 null = 观察到空槽（空对空放行，空与非空互变拒绝）。
 */
export class ObservationStore {
  private scopes = new Map<string, Map<string, SlotObservation>>();

  record(scopeKey: string, address: string, item: SlotObservation): void {
    const slots = this.scopes.get(scopeKey) ?? new Map<string, SlotObservation>();
    this.scopes.set(scopeKey, slots);
    slots.set(address, item);
  }

  recordEntries(scopeKey: string, entries: ReadonlyArray<{ address: string; item: SlotObservation }>): void {
    for (const entry of entries) this.record(scopeKey, entry.address, entry.item);
  }

  /** 玩家背包 inv:5–inv:45 全部写入：items 里有的写身份，缺的写 null（观察到是空槽）。 */
  recordInv(items: readonly LiveItem[]): void {
    for (let slot = INV_SLOT_MIN; slot <= INV_SLOT_MAX; slot++) {
      const item = items.find((candidate) => candidate.slot === slot);
      this.record(INV_SCOPE_KEY, `inv:${slot}`, item != null ? itemIdentity(item) : null);
    }
  }

  get(scopeKey: string, address: string): SlotObservation | undefined {
    return this.scopes.get(scopeKey)?.get(address);
  }
}

function sameEnchantments(a: string[] | undefined, b: string[] | undefined): boolean {
  const left = a ?? [];
  const right = b ?? [];
  return left.length === right.length && left.every((entry, i) => entry === right[i]);
}

/**
 * 身份组件比较（不含 count）：两个非空观察是否"同一叠"。Minecraft 里只有身份
 * 完全相同的 stack 才能合并——名称、耐久已用/上限、附魔（缺省与空表等价，逐项
 * 按序相等）或自定义名称任一组件不同，就是不同物品。
 */
function sameItemComponents(a: ItemIdentity, b: ItemIdentity): boolean {
  return (
    a.name === b.name &&
    a.durabilityUsed === b.durabilityUsed &&
    a.durabilityMax === b.durabilityMax &&
    sameEnchantments(a.enchantments, b.enchantments) &&
    a.customName === b.customName
  );
}

/**
 * 身份组件比较（不含 count）：两个非空观察是否"同一种物品"。合并匹配只看身份
 * 组件（名称、耐久已用/上限、附魔、自定义名称）——数量不同不影响可合并性。
 * 找可接收的同类槽位（loot 合并、熔炉找料）用这个；"槽位内容是否变化"的守卫
 * 比较才用含数量的 `sameItemIdentity`。空槽一律 false（空槽没有"种类"可言）。
 */
export function sameItemKind(a: SlotObservation, b: SlotObservation): boolean {
  if (a == null || b == null) return false;
  return sameItemComponents(a, b);
}

/**
 * 身份指纹比较：null 表示空槽，两空相等、一空一非空不等。非空要求数量与身份
 * 组件都相同——任何一项不同即"槽位已变化"。
 */
export function sameItemIdentity(a: SlotObservation, b: SlotObservation): boolean {
  if (a == null || b == null) return a == null && b == null;
  return a.count === b.count && sameItemComponents(a, b);
}

/** 槽位内容的回执文本：空槽写“空”，非空写完整身份（含耐久/附魔/自定义名称）。 */
export function describeSlotItem(observation: SlotObservation): string {
  return observation == null ? '空' : formatItemIdentity(observation);
}

/**
 * 快照守卫：返回 null = 与观察一致，可以继续执行；否则返回拒绝消息
 * （未观察 / 已变化，消息含地址、上次看到与当前内容，并声明未执行任何修改）。
 * 调用方必须在第一次修改之前比对所有引用槽位，任一拒绝即整次拒绝。
 */
export function guardObserved(
  store: ObservationStore,
  scopeKey: string,
  address: string,
  current: SlotObservation,
): string | null {
  const observed = store.get(scopeKey, address);
  if (observed === undefined) {
    return `还没有观察过 ${address}，请先看快照或清点容器。`;
  }
  if (!sameItemIdentity(observed, current)) {
    return (
      `槽位 ${address} 已变化：上次看到 ${describeSlotItem(observed)}，现在是 ${describeSlotItem(current)}。` +
      '未执行任何修改；请重新看快照或清点后再选。'
    );
  }
  return null;
}

export type MoveValidation =
  | { ok: true; moved: number; expectedFrom: SlotObservation; expectedTo: SlotObservation }
  | { ok: false; message: string };

/**
 * 移动推导（纯）：所有校验在第一次修改之前完成，产出期望的源/目标内容供执行层
 * 回读比对。规则：
 * - 源空 → 拒绝；count 给了就必须是正整数、不超源数量、不超目标剩余容量；
 * - 目标为不同物品（名称或耐久/附魔/自定义名称任一不同——Minecraft 里只有身份
 *   完全相同的 stack 才能合并）→ 拒绝并提示改用 op=swap，不做隐式交换；
 * - 目标同类 → 合并到堆叠上限；count 为空时尽量合并，装不下的留在源槽
 *   （体现在 expectedFrom），回执据此说明移动与剩余；
 * - expectedFrom/expectedTo 用展开保留身份字段（耐久/附魔/自定义名称），只改数量；
 *   源数量减到 0 时 expectedFrom 为 null。合并要求身份组件完全相同，
 *   expectedTo 取目标槽身份展开即与源槽身份一致。
 */
export function planMove(
  from: SlotObservation,
  to: SlotObservation,
  count: number | null,
  maxStack: number,
  fromAddress: string,
  toAddress: string,
): MoveValidation {
  if (from == null) {
    return { ok: false, message: `源槽 ${fromAddress} 是空的，无法移动。` };
  }
  if (count != null && (!Number.isInteger(count) || count < 1)) {
    return { ok: false, message: `count 必须是正整数，收到 ${count}。` };
  }
  if (to != null && !sameItemComponents(from, to)) {
    return {
      ok: false,
      message: `目标槽 ${toAddress} 是 ${formatItemIdentity(to)}，与源槽的 ${formatItemIdentity(from)} 不是同一叠物品，不能合并；需要交换两格内容时请用 op=swap。`,
    };
  }
  const capacity = to != null ? maxStack - to.count : maxStack;
  if (to != null && capacity <= 0) {
    return {
      ok: false,
      message: `目标槽 ${toAddress} 已满（${formatItemIdentity(to)}），无法合并更多 ${from.name}。`,
    };
  }
  if (count != null && count > from.count) {
    return { ok: false, message: `源槽 ${fromAddress} 只有 ${from.count} 个，最多移动 ${from.count} 个。` };
  }
  if (count != null && count > capacity) {
    return { ok: false, message: `目标槽 ${toAddress} 剩余容量 ${capacity}，最多移动 ${capacity} 个。` };
  }
  const moved = count ?? Math.min(from.count, capacity);
  const remaining = from.count - moved;
  return {
    ok: true,
    moved,
    expectedFrom: remaining > 0 ? { ...from, count: remaining } : null,
    expectedTo: to == null ? { ...from, count: moved } : { ...to, count: to.count + moved },
  };
}

/**
 * 交换校验（纯）：交换整格内容，不接受 count；两格都空是无意义操作，拒绝。
 * 一空一非空的交换合法（等价于移动）。
 */
export function validateSwap(
  a: SlotObservation,
  b: SlotObservation,
  count: number | null,
): { ok: true } | { ok: false; message: string } {
  if (count != null) {
    return { ok: false, message: `swap 不接受 count，收到 ${count}；交换是整格内容互换，请去掉 count。` };
  }
  if (a == null && b == null) {
    return { ok: false, message: '两个槽位都是空的，无需交换。' };
  }
  return { ok: true };
}
