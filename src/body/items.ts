/*
 * 物品名与物品查找：从原始物品对象（mineflayer `heldItem`、`inventory.slots`、窗口槽位）
 * 读出模型可见的耐久、附魔与自定义名称；物品名规范化、注册表解析与背包清点
 * 也是全仓库唯一入口，其它模块不再各写一份命名空间剥离、身份字段读取或背包查找
 * （例外只有建筑蓝图状态串与维度显示名——它们是不参与物品引用的独立格式）。
 * 物品附加详情读取（`readItemDetails`）同在此处：规范字段按固定顺序归一化，
 * 未识别组件紧凑回退不隐藏信息，不截断不限长。
 *
 * 原则：读不到就省略字段，绝不编造。"读不到"的形态因来源而异：
 * prismarine-item 的 `enchants` getter 在未知注册表下会 throw；
 * `durabilityUsed` 对无耐久物品返回 null；`maxDurability` 为 undefined 或 ≤1
 * （堆叠上限误读，真机 `stone_pickaxe max=1`）。这些都一律落成"字段缺失"，
 * 而不是 0 或假上限。
 *
 * 耐久（damage / max_damage）：1.21.4 组件表显式提供时以组件为准（即使对象同时带
 * 旧 getter）；组件被 `removedComponents` 移除时该值按缺失处理，不回退 getter/注册表；
 * 组件真正缺失时才回退旧 getter，耐久上限再缺失/≤1 时才回退注册表默认最大耐久。
 *
 * 1.21.4 组件形态：附魔与自定义名称优先从物品组件表（`components` / `componentMap`）
 * 读取——组件形态下 prismarine-item 的 `enchants` getter 返回协议对象
 * `{ enchantments: [{ id, level }] }` 而非旧 `{ name, lvl }` 数组，附魔书的附魔在
 * `stored_enchantments` 组件里，`customName` getter 返回 JSON/NBT 文本组件而非字符串。
 * 文本组件统一经 `itemText` 归一化为纯文本；附魔 id 经注册表解析，解析不到显示
 * `enchantment#<id>`，绝不猜名称。旧字段形态（`enchants` / `customName` / NBT display）
 * 全部保留回退，无注册表的测试对象仍按旧形态读取。
 *
 * 显式移除组件（prismarine-item 的 `item.removedComponents`）：组件被移除后该物品不再
 * 拥有该组件的默认数据——读取时按“组件为空”处理，且不得再回退到旧 getter / NBT 回退
 * 字段。组件完全缺失（既未提供也未移除）才走原版默认数据回退。
 */
import { formatItemIdentity, num, str, type ItemIdentity } from '../shared/live_state.ts';

/**
 * 命名空间剥离唯一入口：接受字符串或 `{ name }` 对象，去掉 `minecraft:` 前缀并
 * trim。物品名、方块名、维度名都走这里；空/未知一律返回 `''`。
 */
export function stripNamespace(value: unknown): string {
  const raw = typeof value === 'string' ? value : str((value as { name?: unknown } | null | undefined)?.name);
  if (raw == null) return '';
  return raw
    .trim()
    .replace(/^minecraft:/, '')
    .trim();
}

/**
 * 物品名规范化入口：复用 stripNamespace。空/未知一律返回 `''`，
 * 调用方把 `''` 当"读不到名字"处理。
 */
export function normalizeItemName(value: unknown): string {
  return stripNamespace(value);
}

interface InventorySyncState {
  synced: boolean;
}

/**
 * 每个真实 mineflayer bot 的背包同步状态。bot.inventory.slots 在创建时就是 46 个 null，
 * 不能据“没有物品”推断已收到服务端背包；只认协议事件 `window_items`（windowId=0）置为已同步。
 * login/respawn 会重置服务端窗口状态，必须先回到未同步，等下一次完整背包包。
 */
const inventorySyncStates = new WeakMap<object, InventorySyncState>();

type EventSource = { on?: (event: string, listener: (...args: any[]) => void) => unknown };

function protocolClientOf(bot: unknown): EventSource | null {
  if (bot == null || typeof bot !== 'object') return null;
  const client = (bot as { _client?: unknown })._client;
  if (client == null || typeof client !== 'object') return null;
  return typeof (client as EventSource).on === 'function' ? (client as EventSource) : null;
}

/**
 * 为真实 bot 挂上背包同步跟踪（幂等）。简化假 bot 没有协议客户端，不建立跟踪，
 * 由 `isInventorySynced` 按“显式给出 slots 或装备数组”判定数据已知。
 * 在创建 bot 后的首个同步调用点（ThreatTracker 构造）就挂上，保证早于任何网络包。
 */
export function trackInventorySync(bot: unknown): void {
  if (bot == null || typeof bot !== 'object') return;
  if (inventorySyncStates.has(bot)) return;
  const client = protocolClientOf(bot);
  if (client == null) return;
  const state: InventorySyncState = { synced: false };
  try {
    inventorySyncStates.set(bot, state);
    client.on?.('login', () => {
      state.synced = false;
    });
    client.on?.('respawn', () => {
      state.synced = false;
    });
    client.on?.('window_items', (packet: { windowId?: unknown } | null | undefined) => {
      if (packet != null && packet.windowId === 0) state.synced = true;
    });
    const botSource = bot as EventSource;
    if (typeof botSource.on === 'function') {
      botSource.on('setWindowItems:0', () => {
        state.synced = true;
      });
    }
  } catch {
    // 事件接口挂载失败：不能假装已同步，撤销跟踪点，由上层按未知处理。
    inventorySyncStates.delete(bot);
  }
}

/**
 * 背包数据是否已知/已同步。
 * - 真实形态（有协议客户端）：只信窗口协议事件维护的同步状态，初始为未同步；
 * - 简化假 bot（无协议客户端）：显式给出 inventory.slots 或 entity.equipment 数组 = 已知，
 *   都没有 = 未知（不把缺失当成空背包/无甲）。
 */
export function isInventorySynced(bot: unknown): boolean {
  if (bot == null || typeof bot !== 'object') return false;
  let state = inventorySyncStates.get(bot);
  if (state == null) {
    trackInventorySync(bot);
    state = inventorySyncStates.get(bot);
  }
  if (state != null) return state.synced;
  if (protocolClientOf(bot) != null) return false;
  try {
    if (Array.isArray((bot as { inventory?: { slots?: unknown } }).inventory?.slots)) return true;
    if (Array.isArray((bot as { entity?: { equipment?: unknown } }).entity?.equipment)) return true;
  } catch {
    return false;
  }
  return false;
}

export type ResolveItemResult = { ok: true; name: string; def: any } | { ok: false; message: string };

/**
 * 解析模型给的物品名：规范化后查注册表。查不到就按"复数/近似词"给候选
 * （去掉末尾 `s` 且词干长度 ≥3，在注册表键里找包含词干的），让模型下一步
 * 能改对名字，而不是在错名字上反复撞。
 */
export function resolveItem(bot: any, raw: unknown): ResolveItemResult {
  const name = normalizeItemName(raw);
  if (name === '') return { ok: false, message: '需要物品名。' };
  const itemsByName: Record<string, any> = bot?.registry?.itemsByName ?? {};
  const def = itemsByName[name];
  if (def != null) return { ok: true, name, def };
  const stem = name.replace(/s$/, '');
  const candidates = stem.length >= 3 ? Object.keys(itemsByName).filter((candidate) => candidate.includes(stem)) : [];
  return {
    ok: false,
    message: `没有叫 ${name} 的物品${candidates.length > 0 ? `；是不是 ${candidates.join(' / ')}？` : ''}`,
  };
}

/**
 * 背包物品：真机的 46 槽数组是权威来源，取 5–45 的非空项（护甲、主背包、
 * 快捷栏与副手都在内）；读不到 46 槽（旧假 bot）就回退 `inventory.items()`。
 */
export function inventoryItems(bot: any): any[] {
  const slots: unknown = bot?.inventory?.slots;
  if (Array.isArray(slots) && slots.length >= 46) {
    return slots.slice(5, 46).filter((item: any) => item != null);
  }
  return (bot?.inventory?.items?.() ?? []) as any[];
}

/** 背包里第一件名字匹配的物品；names 是规范化后的名字。 */
export function findInventoryItemByName(bot: any, names: readonly string[]): any | null {
  return inventoryItems(bot).find((item) => names.includes(normalizeItemName(item?.name))) ?? null;
}

/** 背包里名字匹配的物品总数。 */
export function countInventoryByName(bot: any, names: readonly string[]): number {
  return inventoryItems(bot)
    .filter((item) => names.includes(normalizeItemName(item?.name)))
    .reduce((sum, item) => sum + Number(item?.count ?? 0), 0);
}

/** 读一个可能抛错的字段：异常或 undefined 一律当"读不到"（null），只省略该字段，不连累整个身份。 */
function readField<T>(read: () => T): T | null {
  try {
    const value = read();
    return value === undefined ? null : value;
  } catch {
    return null;
  }
}

const ENCHANT_LEVEL_ROMAN = ['I', 'II', 'III', 'IV', 'V'] as const;

/** 附魔等级：1–5 用罗马数字，其它（0、负数、>5）如实用数字。 */
function romanLevel(level: number): string {
  return level >= 1 && level <= ENCHANT_LEVEL_ROMAN.length ? ENCHANT_LEVEL_ROMAN[level - 1] : String(level);
}

/** 组件条目：1.20.5+ 物品组件表的统一访问形态（`components` 数组元素 / `componentMap` 的值）。 */
type ComponentEntry = { type: string; data: unknown };

function isComponentEntry(entry: unknown): entry is ComponentEntry {
  return entry != null && typeof (entry as ComponentEntry).type === 'string';
}

/**
 * 组件访问唯一入口：合并 `raw.components` 数组与 `raw.componentMap.values()` 两个源，
 * 按组件类型去重。prismarine-item 的本地 setter（customName/customLore/repairCost）
 * 只更新 componentMap、components 数组保持为空或陈旧，所以 componentMap 后写入覆盖
 * 同类型（它是较新的值）；网络形态下两表同源（fromNotch 用 components 建 componentMap），
 * 合并结果一致。两个源各自独立包在 readField 里——任一 getter 抛错只让该源"读不到"，
 * 不阻断另一源，更绝不抛穿调用方。
 */
function componentEntries(raw: any): ComponentEntry[] {
  const merged = new Map<string, ComponentEntry>();
  const collect = (entries: unknown): void => {
    if (!Array.isArray(entries)) return;
    for (const entry of entries) {
      if (isComponentEntry(entry)) merged.set(entry.type, entry);
    }
  };
  collect(readField(() => raw?.components));
  collect(
    readField(() => {
      const map = raw?.componentMap as { values?: () => Iterable<unknown> } | undefined;
      return map?.values != null ? [...map.values()] : undefined;
    }),
  );
  return [...merged.values()];
}

/** 按组件类型取数据：被显式移除、没有该组件或读不到返回 null（不编造）。 */
function componentData(raw: any, type: string): unknown {
  if (isItemComponentRemoved(raw, type)) return null;
  for (const entry of componentEntries(raw)) {
    if (entry.type === type) return readField(() => entry.data);
  }
  return null;
}

/** 读取单个物品组件数据（components 数组与 componentMap 合并的唯一入口）；没有或读不到返回 null。 */
export function readItemComponent(raw: any, type: string): unknown {
  return componentData(raw, type);
}

/**
 * 该组件是否被显式移除（prismarine-item `item.removedComponents` 数组，网络包
 * `removeComponents` 经 fromNotch 映射到该字段；元素为 `{ type }` 或类型名字符串）。
 * 移除表示物品不再拥有该组件的默认数据，
 * 调用方不得再回退到原版物品默认属性或旧 getter 回退字段。
 */
export function isItemComponentRemoved(raw: any, type: string): boolean {
  const removed = readField(() => raw?.removedComponents);
  if (!Array.isArray(removed)) return false;
  const want = stripNamespace(type);
  for (const entry of removed) {
    if (typeof entry === 'string') {
      if (stripNamespace(entry) === want) return true;
      continue;
    }
    if (entry != null && typeof entry === 'object') {
      const entryType = readField(() => (entry as { type?: unknown }).type);
      if (typeof entryType === 'string' && stripNamespace(entryType) === want) return true;
    }
  }
  return false;
}

/**
 * 文本组件归一化唯一入口：把物品文本（自定义名称、Lore、书页等）读成纯文本。
 * 处理的形态：纯字符串、JSON 文本组件字符串（`'{"text":"Mine"}'`）、聊天组件对象
 * （`text`/`extra`，extra 元素可为字符串或嵌套组件）、匿名 NBT tag
 * （`{ type, value }`，含 compound/string/list）。空白、空内容与读不出文本的形态
 * 一律返回 null——省略字段，绝不编造。
 */
export function itemText(value: unknown): string | null {
  if (typeof value === 'string') {
    // 空白判断用 trim，内容原样保留：聊天组件 extra 里 `' 2'` 的前导空格
    // 是拼接语义的一部分，逐段 trim 会把 'Line 2' 拼成 'Line2'。
    if (value.trim() === '') return null;
    const trimmed = value.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        return value; // 不是合法 JSON：按纯文本原样返回。
      }
      const text = itemText(parsed);
      // 解析成功但读不出文本（字面 "[1]"、"{\"foo\":1}" 等）：这是字面文本而非文本组件，
      // 回退保留原字符串——玩家写的内容绝不因"长得像 JSON"而被静默丢弃。
      return text ?? value;
    }
    return value;
  }
  if (value == null || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    const parts = value.map((entry) => itemText(entry)).filter((part): part is string => part != null);
    return parts.length > 0 ? parts.join('') : null;
  }
  const tag = value as { type?: unknown; value?: unknown };
  if (typeof tag.type === 'string') {
    // string tag：值本身递归。
    if (tag.type === 'string') return itemText(tag.value);
    // list tag：prismarine-nbt 解码形态的 value 是 `{ type: 元素类型, value: 元素数组 }`
    // 嵌套包装（见 prismarine-nbt test/datatypes.js 与 simplify 的 value.value.map），
    // 取出元素数组交给 itemText（数组分支逐元素拼接）；空数组 → null。
    if (tag.type === 'list') {
      const elements = (tag.value as { value?: unknown } | null | undefined)?.value;
      return itemText(elements);
    }
    // compound tag：字段也是 NBT tag，按聊天组件对象提取文本。
    if (tag.type === 'compound') return chatComponentText(tag.value);
    return null; // 未知 tag 类型：读不出文本，不猜。
  }
  return chatComponentText(value);
}

/**
 * 聊天组件对象：`text` 与 `extra` 按顺序拼接；读不出任何文本返回 null。
 * extra 与 text 走同一个归一化入口 itemText——它既可是 JS 数组（JSON 聊天组件），
 * 也可是 NBT list tag（1.21.4 anonymousNbt 的 custom_name），还可为单个组件/字符串。
 */
function chatComponentText(value: unknown): string | null {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) return null;
  const component = value as Record<string, unknown>;
  const parts: string[] = [];
  const text = itemText(component.text);
  if (text != null) parts.push(text);
  const extra = itemText(component.extra);
  if (extra != null) parts.push(extra);
  return parts.length > 0 ? parts.join('') : null;
}

/** 附魔 id → 名称：先查注册表字符串键表，再查数组表；都查不到就用 `enchantment#<id>`，绝不猜名称。 */
function enchantNameById(id: number, registry: any): string {
  const byKey = str(readField(() => registry?.enchantments?.[String(id)]?.name));
  if (byKey != null) return byKey;
  const byIndex = str(readField(() => registry?.enchantmentsArray?.[id]?.name));
  return byIndex ?? `enchantment#${id}`;
}

/** 旧 `{ name, lvl }` 数组 → 摘要条目；名字或等级读不到的条目跳过（旧路径同样不编造）。 */
function formatLegacyEnchants(entries: readonly any[]): string[] {
  const formatted: string[] = [];
  for (const entry of entries) {
    const enchantName = normalizeItemName(entry);
    const level = num(entry?.lvl);
    if (enchantName !== '' && level != null) formatted.push(`${enchantName} ${romanLevel(level)}`);
  }
  return formatted;
}

/**
 * 附魔组件数据 → 摘要条目。支持 1.21.4 协议形态
 * `{ enchantments: [{ id, level }], showTooltip/showInTooltip }`（id 经注册表解析；
 * showTooltip 只影响客户端提示显示，不影响身份摘要）与旧 `[{ name, lvl }]` 数组形态；
 * 形态不认识返回 null（交给下一条读取路径）。
 */
function formatEnchantComponentData(data: unknown, registry: any): string[] | null {
  if (Array.isArray(data)) return formatLegacyEnchants(data);
  if (data != null && typeof data === 'object' && Array.isArray((data as { enchantments?: unknown }).enchantments)) {
    const formatted: string[] = [];
    for (const entry of (data as { enchantments: any[] }).enchantments) {
      const id = num(entry?.id);
      const level = num(entry?.level);
      if (id == null || level == null) continue;
      formatted.push(`${enchantNameById(id, registry)} ${romanLevel(level)}`);
    }
    return formatted;
  }
  return null;
}

/**
 * 附魔读取：`enchanted_book` 优先 `stored_enchantments`，否则 `enchantments`；
 * 组件数据读不出形态时回退旧 `raw.enchants` getter 路径。空列表落成"字段缺失"。
 */
function readEnchantments(raw: any, name: string, registry: any): string[] | undefined {
  const stored = componentData(raw, 'stored_enchantments');
  const ench = componentData(raw, 'enchantments');
  const source = name === 'enchanted_book' && stored != null ? stored : ench;
  if (source != null) {
    const formatted = formatEnchantComponentData(source, registry);
    if (formatted != null) return formatted.length > 0 ? formatted : undefined;
  }
  // 组件被显式移除：附魔为空，不回退到旧 enchants getter/NBT。
  if (
    isItemComponentRemoved(raw, 'enchantments') ||
    (name === 'enchanted_book' && isItemComponentRemoved(raw, 'stored_enchantments'))
  ) {
    return undefined;
  }
  const legacy = readField(() => raw?.enchants);
  if (Array.isArray(legacy)) {
    const formatted = formatLegacyEnchants(legacy);
    return formatted.length > 0 ? formatted : undefined;
  }
  return undefined;
}

/**
 * 已用耐久：damage 组件显式存在时以组件为准；组件被移除返回 null（不回退旧 getter）；
 * 组件缺失才回退 prismarine-item `durabilityUsed` getter。读不到或负数返回 null。
 */
function readDurabilityUsed(raw: any): number | null {
  if (isItemComponentRemoved(raw, 'damage')) return null;
  const component = componentData(raw, 'damage');
  if (component !== null) {
    const value = num(component);
    return value != null && value >= 0 ? value : null;
  }
  const legacy = num(readField(() => raw?.durabilityUsed));
  return legacy != null && legacy >= 0 ? legacy : null;
}

/**
 * 耐久上限：max_damage 组件显式存在时以组件为准（≤1 仍按无效上限省略，且不回退）；
 * 组件被移除返回 null（不回退 getter/注册表）；组件缺失才回退旧 `maxDurability` getter，
 * 再缺失/≤1 才回退注册表物品默认最大耐久。读不到返回 null，绝不把假上限当真值。
 */
function readDurabilityMax(raw: any, name: string, registry: any): number | null {
  if (isItemComponentRemoved(raw, 'max_damage')) return null;
  const component = componentData(raw, 'max_damage');
  if (component !== null) {
    const value = num(component);
    return value != null && value > 1 ? value : null;
  }
  const legacy = num(readField(() => raw?.maxDurability));
  if (legacy != null && legacy > 1) return legacy;
  const fromRegistry = num(readField(() => registry?.itemsByName?.[name]?.maxDurability));
  return fromRegistry != null && fromRegistry > 1 ? fromRegistry : null;
}

/**
 * 身份字段读取（快照/窗口/原语与详情读取、嵌套内容共用的唯一入口）：
 * 名字读不到就返回 null（该格当作空/不可识别，不编造）。可选字段只在读到时带：
 * 耐久已用（有限且 ≥0）、耐久上限（有限且 >1）、附魔（`efficiency IV` 形式）、
 * 自定义名称（归一化纯文本）。1.21.4 组件形态优先读取，旧字段形态回退；
 * `registry`（bot.registry）用于附魔 id→名称解析，缺省时解析不到显示 `enchantment#<id>`。
 * 本函数不设置 `hasDetails`（由公开入口 `readItemIdentity` 按详情读取结果补上）。
 */
function readIdentityFields(raw: any, registry?: any): ItemIdentity | null {
  // name/count 也走 readField：物品的 getter 抛错就是"读不到"——名字读不到该格
  // 当不可识别（null），数量读不到按 1；绝不把异常抛穿窗口读取或快照采样。
  const name = readField(() => normalizeItemName(raw)) ?? '';
  if (name === '') return null;
  const identity: ItemIdentity = { name, count: num(readField(() => raw?.count)) ?? 1 };
  // 耐久：1.21.4 组件表显式值优先；被 removedComponents 移除 = 该值不存在，不回退；
  // 组件缺失才回退旧 getter，上限仍要求有效读数 >1（≤1 是堆叠上限误读），最后回退注册表默认。
  const used = readDurabilityUsed(raw);
  if (used != null) identity.durabilityUsed = used;
  const max = readDurabilityMax(raw, name, registry);
  if (max != null) identity.durabilityMax = max;
  const enchantments = readEnchantments(raw, name, registry);
  if (enchantments != null) identity.enchantments = enchantments;
  // 自定义名称：组件数据（字符串/JSON 文本组件/NBT 文本组件）经 itemText 归一化；
  // 旧 `customName` getter 与 NBT display 路径只在组件未移除时回退。
  const custom = isItemComponentRemoved(raw, 'custom_name')
    ? null
    : (itemText(componentData(raw, 'custom_name')) ??
      str(readField(() => raw?.customName)) ??
      str(readField(() => raw?.nbt?.value?.display?.value?.Name?.value)));
  if (custom != null) identity.customName = custom;
  return identity;
}

/**
 * 从原始物品对象读出模型可见身份；名字读不到就返回 null。`registry`（bot.registry）
 * 用于附魔 id→名称解析；无注册表的测试对象可省略，按旧字段形态读取。
 * 附加详情读取（readItemDetails）非空时设 `hasDetails = true`——仅展示标记，
 * 不参与守卫指纹；无详情不设置该属性。嵌套内容摘要走内部 readIdentityFields，
 * 不递归计算内层物品的详情标记。
 */
export function readItemIdentity(raw: any, registry?: any): ItemIdentity | null {
  const identity = readIdentityFields(raw, registry);
  if (identity == null) return null;
  if (readItemDetails(raw, registry).length > 0) identity.hasDetails = true;
  return identity;
}

/** 身份摘要已表达的组件：固定排除，不重复进入详情，也不触发 `+详情`。 */
const IDENTITY_COMPONENTS: ReadonlySet<string> = new Set([
  'custom_name',
  'damage',
  'enchantments',
  'stored_enchantments',
  'max_damage',
]);

/**
 * 旧 getter 能直接映射的字段回退：旧版 NBT 物品形态（没有组件表）下，
 * 详情字段仍可由现有 prismarine-item getter 读到（customLore 读 display.Lore，
 * 与 lore 组件同样归一化）。只保留能直接映射的；无法映射的旧字段跳过。
 */
const LEGACY_DETAIL_FALLBACKS: Readonly<Record<string, (raw: any) => unknown>> = {
  lore: (raw) => readField(() => raw?.customLore),
};

/**
 * 空值判断（处理器与未知组件回退共用）：缺失、null、undefined、空白字符串、
 * 空数组、空对象、空 NBT compound、所有子项全空的容器视为空；数值 0 不算空。
 * 0 是合法取值（dyed_color.color = 0）还是语义默认（repair_cost = 0、
 * unbreakable = false）由各自处理器判断，通用层只管结构空。
 */
function isEmptyData(value: unknown): boolean {
  if (value == null) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.every(isEmptyData);
  const tag = value as { type?: unknown; value?: unknown };
  // 只有真正带 value 字段的对象才当 NBT tag（prismarine-nbt 简化形态恒为 { type, value }）；
  // 只带字符串 type 却没有 value 的是组件数据，不是 NBT tag——递归判断其各字段值，
  // 绝不误判为空让未知组件静默消失。
  if (typeof tag.type === 'string' && 'value' in value) {
    // NBT tag：list 剥一层取元素数组（空数组为空），compound/其它看 value 本身。
    if (tag.type === 'list') return isEmptyData((tag.value as { value?: unknown } | null | undefined)?.value);
    return isEmptyData(tag.value);
  }
  return Object.values(value as Record<string, unknown>).every(isEmptyData);
}

/** 数值颜色 → `#rrggbb`（小写 6 位）；0 是合法取值（#000000）。 */
function hexColor(value: number): string {
  return `#${value.toString(16).padStart(6, '0')}`;
}

/** 效果 id → 名称：查 registry.effects 字符串键表（name，再 displayName）；查不到用 `effect#<id>`，绝不猜名称。 */
function effectName(id: number, registry: any): string {
  const entry = readField(() => registry?.effects?.[String(id)]);
  const name = str(readField(() => entry?.name)) ?? str(readField(() => entry?.displayName));
  return name ?? `effect#${id}`;
}

/** 效果条目 → `<名> <等级> <秒>s`：等级 = amplifier + 1（罗马数字），时长（tick）换算秒；读不到的字段省略。 */
function formatEffect(id: number, amplifier: number | null, duration: number | null, registry: any): string {
  const level = amplifier != null ? ` ${romanLevel(amplifier + 1)}` : '';
  const seconds = duration != null ? ` ${Math.round(duration / 20)}s` : '';
  return `${effectName(id, registry)}${level}${seconds}`;
}

/**
 * 书页数组 → `第 N 页：…` 行：页元素为 `{ content }` 或文本（content 同样经
 * itemText 归一化：纯文本、JSON 文本组件、匿名 NBT tag 都可读）；空页跳过，
 * 但保留原始页号，页号始终对应书的实际页。
 */
function bookPageLines(pages: unknown): string[] {
  if (!Array.isArray(pages)) return [];
  const lines: string[] = [];
  pages.forEach((page, index) => {
    const content =
      page != null && typeof page === 'object' && !Array.isArray(page) && 'content' in page
        ? (page as { content: unknown }).content
        : page;
    const text = itemText(content);
    if (text != null) lines.push(`第 ${index + 1} 页：${text}`);
  });
  return lines;
}

/** Lore：元素经 itemText，非空行按原顺序以 ' / ' 连接；全空返回 null。 */
function renderLore(get: (type: string) => unknown): string[] | null {
  const data = get('lore');
  if (data == null) return null;
  const elements = Array.isArray(data) ? data : [data];
  const lines = elements.map((line) => itemText(line)).filter((line): line is string => line != null);
  return lines.length > 0 ? [`Lore：${lines.join(' / ')}`] : null;
}

/** 成书：标题/作者/代次只列存在字段（代次 0 合法）+ 每页完整正文；全无内容返回 null。 */
function renderWrittenBook(get: (type: string) => unknown): string[] | null {
  const data = get('written_book_content');
  if (data == null || typeof data !== 'object' || Array.isArray(data)) return null;
  const book = data as Record<string, unknown>;
  const meta: string[] = [];
  const title = itemText(readField(() => book.rawTitle)) ?? itemText(readField(() => book.title));
  if (title != null) meta.push(`标题《${title}》`);
  const author = itemText(readField(() => book.author));
  if (author != null) meta.push(`作者 ${author}`);
  const generation = num(readField(() => book.generation));
  if (generation != null) meta.push(`代次 ${generation}`);
  const lines = meta.length > 0 ? [`成书：${meta.join('，')}`] : [];
  lines.push(...bookPageLines(readField(() => book.pages)));
  return lines.length > 0 ? lines : null;
}

/** 可写书：有非空页时输出头行 + 每页；全空返回 null。 */
function renderWritableBook(get: (type: string) => unknown): string[] | null {
  const data = get('writable_book_content');
  if (data == null || typeof data !== 'object' || Array.isArray(data)) return null;
  const lines = bookPageLines((data as { pages?: unknown }).pages);
  return lines.length > 0 ? ['可写书：', ...lines] : null;
}

/** 药水自定义效果条目：`{ id, details: { amplifier, duration } }` 或 `{ id, amplifier, duration }`；id 读不到的条目跳过。 */
function formatPotionEffect(entry: unknown, registry: any): string | null {
  if (entry == null || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const effect = entry as Record<string, unknown>;
  const id = num(readField(() => effect.id));
  if (id == null) return null;
  const details = effect.details;
  const source =
    details != null && typeof details === 'object' && !Array.isArray(details)
      ? (details as Record<string, unknown>)
      : effect;
  return formatEffect(id, num(readField(() => source.amplifier)), num(readField(() => source.duration)), registry);
}

/** 药水：基础药水 id、自定义效果、颜色、名称组成片段以，连接；customColor = 0 是合法值；全无内容返回 null。 */
function renderPotionContents(get: (type: string) => unknown, registry: any): string[] | null {
  const data = get('potion_contents');
  if (data == null || typeof data !== 'object' || Array.isArray(data)) return null;
  const potion = data as Record<string, unknown>;
  const parts: string[] = [];
  const potionId = num(readField(() => potion.potionId));
  if (potionId != null) parts.push(`基础药水 #${potionId}`);
  const effects = readField(() => potion.customEffects);
  if (Array.isArray(effects)) {
    const formatted = effects
      .map((entry) => formatPotionEffect(entry, registry))
      .filter((line): line is string => line != null);
    if (formatted.length > 0) parts.push(`效果：${formatted.join('、')}`);
  }
  const customColor = num(readField(() => potion.customColor));
  if (customColor != null) parts.push(`颜色：${hexColor(customColor)}`);
  const customName = itemText(readField(() => potion.customName));
  if (customName != null) parts.push(`名称：${customName}`);
  return parts.length > 0 ? [`药水：${parts.join('，')}`] : null;
}

/** 可疑炖菜效果：`{ effects: [{ effect, duration }] }`（也接受直接数组）→ `炖菜效果：<名> <秒>s…`；空返回 null。 */
function renderStewEffects(get: (type: string) => unknown, registry: any): string[] | null {
  const data = get('suspicious_stew_effects');
  let entries: unknown = null;
  if (Array.isArray(data)) entries = data;
  else if (data != null && typeof data === 'object') entries = readField(() => (data as { effects?: unknown }).effects);
  if (!Array.isArray(entries)) return null;
  const parts: string[] = [];
  for (const entry of entries) {
    if (entry == null || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const stew = entry as Record<string, unknown>;
    const id = num(readField(() => stew.effect));
    if (id == null) continue;
    const duration = num(readField(() => stew.duration));
    parts.push(`${effectName(id, registry)}${duration != null ? ` ${Math.round(duration / 20)}s` : ''}`);
  }
  return parts.length > 0 ? [`炖菜效果：${parts.join('、')}`] : null;
}

/** 染料 id（0–15）→ 英文染料名；超出范围显示 `#<id>`，绝不猜名称。 */
const DYE_NAMES: readonly string[] = [
  'white',
  'orange',
  'magenta',
  'light_blue',
  'yellow',
  'lime',
  'pink',
  'gray',
  'light_gray',
  'cyan',
  'purple',
  'blue',
  'brown',
  'green',
  'red',
  'black',
];

function dyeName(id: number): string {
  return DYE_NAMES[id] ?? `#${id}`;
}

/** 属性操作 id → 名称；映射不到（或本来就是字符串）用原值。 */
const OPERATION_NAMES: Readonly<Record<number, string>> = {
  0: 'add',
  1: 'multiply_base',
  2: 'multiply_total',
};

function formatOperation(operation: unknown): string | null {
  const value = num(operation);
  if (value != null) return OPERATION_NAMES[value] ?? String(value);
  return str(operation);
}

/** 数值颜色读取：裸数字或 `{ color }`；0 是合法取值，读不出有限数字返回 null。 */
function numericColor(data: unknown): number | null {
  if (typeof data === 'number') return num(data);
  if (data != null && typeof data === 'object' && !Array.isArray(data)) {
    return num(readField(() => (data as { color?: unknown }).color));
  }
  return null;
}

/** 紧凑 JSON；序列化抛错（循环引用等）退回 String——信息绝不因序列化失败而隐藏。 */
function compactJson(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/**
 * holder（纹饰材料/图案、旗帜图案）名称解析唯一入口：字符串（剥命名空间）→ 数字转 `#<id>`
 * → `holder.data.assetName/assetId/name` → `holder.name` → `holder[idField]`（registryEntryHolder
 * ID 引用形态，如 `{ materialId }` / `{ patternId }`）转 `#<id>`；都读不到返回 null。
 */
function holderName(holder: unknown, idField: string): string | null {
  if (typeof holder === 'string') {
    const stripped = stripNamespace(holder);
    return stripped !== '' ? stripped : null;
  }
  if (typeof holder === 'number') return Number.isFinite(holder) ? `#${holder}` : null;
  if (holder == null || typeof holder !== 'object' || Array.isArray(holder)) return null;
  const data = readField(() => (holder as { data?: unknown }).data);
  if (data != null && typeof data === 'object' && !Array.isArray(data)) {
    const record = data as Record<string, unknown>;
    for (const key of ['assetName', 'assetId', 'name'] as const) {
      const value = str(readField(() => record[key]));
      if (value == null) continue;
      const stripped = stripNamespace(value);
      if (stripped !== '') return stripped;
    }
  }
  const name = str(readField(() => (holder as { name?: unknown }).name));
  if (name != null) {
    const stripped = stripNamespace(name);
    return stripped !== '' ? stripped : name;
  }
  // registryEntryHolder ID 引用形态：holder 内嵌 baseName 数字 id（纹饰材料 { materialId }、图案/旗帜图案 { patternId }）。
  const id = num(readField(() => (holder as Record<string, unknown>)[idField]));
  return id != null ? `#${id}` : null;
}

/** 方块 id → 名称：查 registry.blocks 数字键表或 blocksArray；读不到返回 null（交给紧凑 JSON 回退）。 */
function blockNameById(id: number, registry: any): string | null {
  const def = readField(() => registry?.blocks?.[String(id)]) ?? readField(() => registry?.blocksArray?.[id]);
  const name = str(readField(() => (def as { name?: unknown } | null | undefined)?.name));
  if (name == null) return null;
  const stripped = stripNamespace(name);
  return stripped !== '' ? stripped : name;
}

/** 属性 id → 名称：查 registry.attributesArray（按 id 索引）或 registry.attributes；读不到用 `attribute#<id>`。 */
function attributeNameById(id: number, registry: any): string {
  const def = readField(() => registry?.attributesArray?.[id]) ?? readField(() => registry?.attributes?.[String(id)]);
  if (typeof def === 'string') {
    const stripped = stripNamespace(def);
    if (stripped !== '') return stripped;
  } else if (def != null && typeof def === 'object' && !Array.isArray(def)) {
    const record = def as Record<string, unknown>;
    const name = str(readField(() => record.name)) ?? str(readField(() => record.resource));
    if (name != null) {
      const stripped = stripNamespace(name);
      if (stripped !== '') return stripped;
    }
  }
  return `attribute#${id}`;
}

/** 属性条目 → 名称：字符串 type/name（剥命名空间）优先，否则 typeId 经注册表解析；都读不到返回 null。 */
function attributeName(entry: unknown, registry: any): string | null {
  if (entry == null || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const record = entry as Record<string, unknown>;
  const typeStr = str(readField(() => record.type)) ?? str(readField(() => record.name));
  if (typeStr != null) {
    const stripped = stripNamespace(typeStr);
    if (stripped !== '') return stripped;
  }
  const typeId = num(readField(() => record.typeId));
  if (typeId != null) return attributeNameById(typeId, registry);
  return null;
}

/** 烟花爆炸 → `<shape>（颜色 … / 淡出 …，拖尾，闪烁）`；shape 读不到返回 null（跳过该爆炸）。 */
function formatExplosion(explosion: unknown): string | null {
  if (explosion == null || typeof explosion !== 'object' || Array.isArray(explosion)) return null;
  const record = explosion as Record<string, unknown>;
  const shape = str(readField(() => record.shape));
  if (shape == null) return null;
  const colorPart = (field: 'colors' | 'fadeColors', label: string): string | null => {
    const list = readField(() => record[field]);
    if (!Array.isArray(list)) return null;
    const hexes = list
      .map((color) => num(color))
      .filter((color): color is number => color != null)
      .map(hexColor);
    return hexes.length > 0 ? `${label} ${hexes.join('、')}` : null;
  };
  const inner: string[] = [];
  const colorParts = [colorPart('colors', '颜色'), colorPart('fadeColors', '淡出')].filter(
    (part): part is string => part != null,
  );
  if (colorParts.length > 0) inner.push(colorParts.join(' / '));
  if (record.hasTrail === true) inner.push('拖尾');
  if (record.hasTwinkle === true) inner.push('闪烁');
  return inner.length > 0 ? `${shape}（${inner.join('，')}）` : shape;
}

/**
 * 内层槽位 → 身份摘要：跳过空槽；名称经注册表 `items`/`itemsArray` 解析（失败 `item#<id>`）；
 * 只读身份（readIdentityFields + formatItemIdentity），不递归展开内层详情。
 */
function innerItemSummary(slot: unknown, registry: any): string | null {
  if (slot == null || typeof slot !== 'object' || Array.isArray(slot)) return null;
  const record = slot as Record<string, unknown>;
  const itemId = num(readField(() => record.itemId));
  const itemCount = num(readField(() => record.itemCount));
  if (itemId == null || itemCount == null || itemCount <= 0) return null;
  const def = readField(() => registry?.items?.[String(itemId)]) ?? readField(() => registry?.itemsArray?.[itemId]);
  const name = str(readField(() => (def as { name?: unknown } | null | undefined)?.name)) ?? `item#${itemId}`;
  const identity = readIdentityFields(
    { name, count: itemCount, components: readField(() => record.components) },
    registry,
  );
  return identity == null ? null : formatItemIdentity(identity);
}

/** 内容物列表 → `<标签>：<摘要>`；空槽跳过，全空返回 null。 */
function renderContentList(data: unknown, field: string, label: string, registry: any): string | null {
  if (data == null || typeof data !== 'object' || Array.isArray(data)) return null;
  const items = readField(() => (data as Record<string, unknown>)[field]);
  if (!Array.isArray(items)) return null;
  const summaries = items
    .map((item) => innerItemSummary(item, registry))
    .filter((summary): summary is string => summary != null);
  return summaries.length > 0 ? `${label}：${summaries.join('、')}` : null;
}

/**
 * blockSet → 可读方块名：name（剥命名空间）或 blockIds 经注册表解析。
 * blockIds 存在但解析不到 → 紧凑 JSON（不隐藏信息）；空 blockSet（无 name、无 blockIds
 * 或全空）→ null（无方块信息，交给上层判断是否还有约束）。
 */
function renderBlockSet(blockSet: unknown, registry: any): string | null {
  if (blockSet == null || typeof blockSet !== 'object' || Array.isArray(blockSet)) return null;
  const record = blockSet as Record<string, unknown>;
  if (isEmptyData(record)) return null;
  const name = str(readField(() => record.name));
  if (name != null) {
    const stripped = stripNamespace(name);
    if (stripped !== '') return stripped;
  }
  const blockIds = readField(() => record.blockIds);
  if (Array.isArray(blockIds) && blockIds.length > 0) {
    const names: string[] = [];
    for (const id of blockIds) {
      const numeric = num(id);
      const resolved = numeric != null ? blockNameById(numeric, registry) : null;
      if (resolved == null) return compactJson(record);
      names.push(resolved);
    }
    if (names.length > 0) return names.join('、');
  }
  return compactJson(record);
}

/**
 * 谓词 → 可读摘要：blockSet 方块名 + 非空的 properties/nbt 约束。1.21.4 ItemBlockPredicate
 * 可携带 properties（方块状态）与 nbt（匿名 NBT）约束，二者非空时绝不静默丢弃；
 * 整个谓词全空（空 blockSet 且无约束）返回 null——不输出、不触发 +详情。
 */
function renderPredicate(predicate: unknown, registry: any): string | null {
  if (predicate == null || typeof predicate !== 'object' || Array.isArray(predicate)) return null;
  const record = predicate as Record<string, unknown>;
  const blockPart = renderBlockSet(
    readField(() => record.blockSet),
    registry,
  );
  const constraints: string[] = [];
  const properties = readField(() => record.properties);
  if (!isEmptyData(properties)) constraints.push(`属性 ${compactJson(properties)}`);
  const nbt = readField(() => record.nbt);
  if (!isEmptyData(nbt)) constraints.push(`NBT ${compactJson(nbt)}`);
  if (blockPart == null && constraints.length === 0) return null;
  if (blockPart == null) return constraints.join('，');
  if (constraints.length === 0) return blockPart;
  return `${blockPart}（${constraints.join('，')}）`;
}

function renderPredicateList(data: unknown, label: string, registry: any): string | null {
  if (data == null || typeof data !== 'object' || Array.isArray(data)) return null;
  const predicates = readField(() => (data as { predicates?: unknown }).predicates);
  if (!Array.isArray(predicates)) return null;
  const names = predicates
    .map((predicate) => renderPredicate(predicate, registry))
    .filter((name): name is string => name != null);
  return names.length > 0 ? `${label}：${names.join('、')}` : null;
}

/** 染色：`{ color }` 或数字 → `染色：#rrggbb`；color = 0 输出 #000000。 */
function renderDyedColor(get: (type: string) => unknown): string[] | null {
  const color = numericColor(get('dyed_color'));
  return color != null ? [`染色：${hexColor(color)}`] : null;
}

/** 纹饰：`{ material, pattern }` → `纹饰：<材料> + <图案>`；holder 与 id 都解析不到返回 null。 */
function renderTrim(get: (type: string) => unknown): string[] | null {
  const data = get('trim');
  if (data == null || typeof data !== 'object' || Array.isArray(data)) return null;
  const trim = data as Record<string, unknown>;
  const material = holderName(
    readField(() => trim.material),
    'materialId',
  );
  const pattern = holderName(
    readField(() => trim.pattern),
    'patternId',
  );
  if (material == null || pattern == null) return null;
  return [`纹饰：${material} + ${pattern}`];
}

/** 旗帜：base_color + banner_patterns 合并一条；底色/图案色用染料名，未知编号 `#<id>`；任一字段存在且非空才输出。 */
function renderBanner(get: (type: string) => unknown): string[] | null {
  const parts: string[] = [];
  const baseColor = numericColor(get('base_color'));
  if (baseColor != null) parts.push(`底色 ${dyeName(baseColor)}`);
  const patternsData = get('banner_patterns');
  if (patternsData != null && typeof patternsData === 'object' && !Array.isArray(patternsData)) {
    const layers = readField(() => (patternsData as { layers?: unknown }).layers);
    if (Array.isArray(layers)) {
      for (const layer of layers) {
        if (layer == null || typeof layer !== 'object' || Array.isArray(layer)) continue;
        const record = layer as Record<string, unknown>;
        const patternName = holderName(
          readField(() => record.pattern),
          'patternId',
        );
        if (patternName == null) continue;
        const colorId = num(readField(() => record.colorId));
        parts.push(`图案 ${patternName}${colorId != null ? `（${dyeName(colorId)}）` : ''}`);
      }
    }
  }
  return parts.length > 0 ? [`旗帜：${parts.join('，')}`] : null;
}

/** 烟花：fireworks（飞行时间 + 爆炸）与 firework_explosion（单独爆炸）；多爆炸 `；` 连接；空数据跳过。 */
function renderFireworks(get: (type: string) => unknown): string[] | null {
  const parts: string[] = [];
  const fireworksData = get('fireworks');
  if (fireworksData != null && typeof fireworksData === 'object' && !Array.isArray(fireworksData)) {
    const fireworks = fireworksData as Record<string, unknown>;
    const flight = num(readField(() => fireworks.flightDuration));
    if (flight != null) parts.push(`飞行时间 ${flight}`);
    const explosions = readField(() => fireworks.explosions);
    if (Array.isArray(explosions)) {
      const formatted = explosions.map(formatExplosion).filter((explosion): explosion is string => explosion != null);
      if (formatted.length > 0) parts.push(`爆炸：${formatted.join('；')}`);
    }
  }
  const explosionData = get('firework_explosion');
  if (explosionData != null) {
    const formatted = formatExplosion(explosionData);
    if (formatted != null) parts.push(`爆炸：${formatted}`);
  }
  return parts.length > 0 ? [`烟花：${parts.join('，')}`] : null;
}

/** 内容物：container / bundle_contents / charged_projectiles → 容器内容 / 收纳袋内容 / 装填物；不递归展开内层详情。 */
function renderContents(get: (type: string) => unknown, registry: any): string[] | null {
  const lines: string[] = [];
  const container = renderContentList(get('container'), 'contents', '容器内容', registry);
  if (container != null) lines.push(container);
  const bundle = renderContentList(get('bundle_contents'), 'contents', '收纳袋内容', registry);
  if (bundle != null) lines.push(bundle);
  const charged = renderContentList(get('charged_projectiles'), 'projectiles', '装填物', registry);
  if (charged != null) lines.push(charged);
  return lines.length > 0 ? lines : null;
}

/** 叠放上限：数值存在即输出（包括 0）。 */
function renderMaxStackSize(get: (type: string) => unknown): string[] | null {
  const value = num(get('max_stack_size'));
  return value != null ? [`叠放上限：${value}`] : null;
}

/** 修复成本：仅 > 0 输出（0 是语义默认，不显示）。 */
function renderRepairCost(get: (type: string) => unknown): string[] | null {
  const value = num(get('repair_cost'));
  return value != null && value > 0 ? [`修复成本：${value}`] : null;
}

/** 无法破坏：仅 true 输出（false 是语义默认，不显示）。 */
function renderUnbreakable(get: (type: string) => unknown): string[] | null {
  return get('unbreakable') === true ? ['无法破坏'] : null;
}

/** 属性修饰：`{ attributes: [...] }` → `属性修饰：<属性名> +<数值>（<操作>，<槽位>）`；空列表返回 null。 */
function renderAttributeModifiers(get: (type: string) => unknown, registry: any): string[] | null {
  const data = get('attribute_modifiers');
  if (data == null || typeof data !== 'object' || Array.isArray(data)) return null;
  const attributes = readField(() => (data as { attributes?: unknown }).attributes);
  if (!Array.isArray(attributes)) return null;
  const parts: string[] = [];
  for (const attribute of attributes) {
    if (attribute == null || typeof attribute !== 'object' || Array.isArray(attribute)) continue;
    const name = attributeName(attribute, registry);
    if (name == null) continue;
    const record = attribute as Record<string, unknown>;
    const value = num(readField(() => record.value));
    const valueStr = value != null ? (value >= 0 ? `+${value}` : String(value)) : '';
    const opSlot: string[] = [];
    const operation = formatOperation(readField(() => record.operation));
    if (operation != null) opSlot.push(operation);
    const slot = str(readField(() => record.slot));
    if (slot != null) opSlot.push(slot);
    parts.push(`${name}${valueStr !== '' ? ` ${valueStr}` : ''}${opSlot.length > 0 ? `（${opSlot.join('，')}）` : ''}`);
  }
  return parts.length > 0 ? [`属性修饰：${parts.join('、')}`] : null;
}

/** 可放置/可破坏：can_place_on / can_break → `可放置于：…` / `可破坏：…`；空返回 null。 */
function renderPlaceBreak(get: (type: string) => unknown, registry: any): string[] | null {
  const lines: string[] = [];
  const placeOn = get('can_place_on');
  if (placeOn != null) {
    const line = renderPredicateList(placeOn, '可放置于', registry);
    if (line != null) lines.push(line);
  }
  const breakable = get('can_break');
  if (breakable != null) {
    const line = renderPredicateList(breakable, '可破坏', registry);
    if (line != null) lines.push(line);
  }
  return lines.length > 0 ? lines : null;
}

/** 地图：map_id / map_color 合并 `地图：编号 N，颜色 #rrggbb`；只列存在字段，0 保留。 */
function renderMap(get: (type: string) => unknown): string[] | null {
  const parts: string[] = [];
  const mapId = num(get('map_id'));
  if (mapId != null) parts.push(`编号 ${mapId}`);
  const mapColor = num(get('map_color'));
  if (mapColor != null) parts.push(`颜色 ${hexColor(mapColor)}`);
  return parts.length > 0 ? [`地图：${parts.join('，')}`] : null;
}

/** 自定义模型数据：所有子数组全空/空对象返回 null；否则紧凑 JSON。 */
function renderCustomModelData(get: (type: string) => unknown): string[] | null {
  const data = get('custom_model_data');
  if (data == null || isEmptyData(data)) return null;
  return [`自定义模型数据：${compactJson(data)}`];
}

/** 玩家头颅：`{ name?, uuid? }` → `玩家头颅：<名称>（<uuid>）`；只列存在字段，全空返回 null。 */
function renderProfile(get: (type: string) => unknown): string[] | null {
  const data = get('profile');
  if (data == null || typeof data !== 'object' || Array.isArray(data)) return null;
  const profile = data as Record<string, unknown>;
  const name = str(readField(() => profile.name));
  const uuid = str(readField(() => profile.uuid));
  if (name == null && uuid == null) return null;
  return [`玩家头颅：${name ?? ''}${uuid != null ? `（${uuid}）` : ''}`];
}

/**
 * 详情节处理器表：顺序即规范表顺序（Lore → 成书 → 可写书 → 药水 → 炖菜 → 染色 → 纹饰 → 旗帜 →
 * 烟花 → 内容物 → 叠放上限 → 修复成本 → 无法破坏 → 属性修饰 → 可放置/可破坏 → 地图 → 自定义模型数据 →
 * 玩家头颅）；每个处理器消费 types 中出现的组件，
 * 无内容返回 null（空值规则由各处理器的"读不到就省略"逻辑落实）。
 */
const DETAIL_HANDLERS: ReadonlyArray<{
  types: readonly string[];
  render: (get: (type: string) => unknown, registry: any) => string[] | null;
}> = [
  { types: ['lore'], render: renderLore },
  { types: ['written_book_content'], render: renderWrittenBook },
  { types: ['writable_book_content'], render: renderWritableBook },
  { types: ['potion_contents'], render: renderPotionContents },
  { types: ['suspicious_stew_effects'], render: renderStewEffects },
  { types: ['dyed_color'], render: renderDyedColor },
  { types: ['trim'], render: renderTrim },
  { types: ['base_color', 'banner_patterns'], render: renderBanner },
  { types: ['fireworks', 'firework_explosion'], render: renderFireworks },
  { types: ['container', 'bundle_contents', 'charged_projectiles'], render: renderContents },
  { types: ['max_stack_size'], render: renderMaxStackSize },
  { types: ['repair_cost'], render: renderRepairCost },
  { types: ['unbreakable'], render: renderUnbreakable },
  { types: ['attribute_modifiers'], render: renderAttributeModifiers },
  { types: ['can_place_on', 'can_break'], render: renderPlaceBreak },
  { types: ['map_id', 'map_color'], render: renderMap },
  { types: ['custom_model_data'], render: renderCustomModelData },
  { types: ['profile'], render: renderProfile },
];

/**
 * 未识别组件 → `组件 <类型>：<紧凑值>`；空值返回 null；空值判断或 JSON 序列化
 * 抛错（循环引用、BigInt 等）退回 String(data)——未知组件绝不因此隐藏。
 */
function unknownComponentLine(entry: ComponentEntry): string | null {
  const data = readField(() => entry.data);
  try {
    if (isEmptyData(data)) return null;
    return `组件 ${entry.type}：${JSON.stringify(data)}`;
  } catch {
    return `组件 ${entry.type}：${String(data)}`;
  }
}

/**
 * 物品附加详情读取唯一入口：返回归一化详情行（不含身份摘要行），固定按规范表
 * 顺序；身份摘要已表达的五项组件不重复进入详情；未识别的非空组件统一排在最后，
 * 按组件类型名排序输出。读不到的字段省略，绝不编造；不截断不限长——成书/长页
 * 全文原样返回。`registry`（bot.registry）用于效果 id→名称解析；缺省时解析不到
 * 显示 `effect#<id>`。
 */
export function readItemDetails(raw: any, registry?: any): string[] {
  // get 是详情字段读取的唯一入口：组件表优先；组件缺失且未被移除时才走旧 getter 回退。
  const get = (type: string): unknown =>
    isItemComponentRemoved(raw, type)
      ? null
      : (componentData(raw, type) ?? LEGACY_DETAIL_FALLBACKS[type]?.(raw) ?? null);
  const details: string[] = [];
  const handled = new Set<string>(IDENTITY_COMPONENTS);
  for (const handler of DETAIL_HANDLERS) {
    for (const type of handler.types) handled.add(type);
    // 单个处理器抛错只省略该节，不抛穿调用方。
    const lines = readField(() => handler.render(get, registry));
    if (lines != null) details.push(...lines);
  }
  const unrecognized = componentEntries(raw)
    .filter((entry) => !handled.has(entry.type) && !isItemComponentRemoved(raw, entry.type))
    .sort((a, b) => (a.type < b.type ? -1 : a.type > b.type ? 1 : 0));
  for (const entry of unrecognized) {
    const line = unknownComponentLine(entry);
    if (line != null) details.push(line);
  }
  return details;
}
