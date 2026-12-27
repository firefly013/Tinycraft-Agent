/*
 * 窗口/槽位测试假 bot：模拟 window_ops 依赖的 mineflayer / prismarine-windows 切面。
 *
 * 保真点（对照真实实现核对过）：
 * - bot.inventory 是 46 槽窗口：inventoryStart=9，slots 按绝对槽位号（0–45）索引；
 * - 容器窗口：inventoryStart=containerSize（单箱 27、双箱 54），slots 长度 containerSize+36，
 *   玩家区（后 36 槽）与 bot.inventory.slots 共享物品对象；窗口槽位变动后把玩家区同步回
 *   inventory——真实 mineflayer 也这样同步（window.slots[i] ↔ inventory.slots[i-inventoryStart+9]）；
 * - 熔炉窗口：inventoryStart=3，slots 长度 39，slots[0..2] 依次是原料/燃料/产物；
 *   inputItem/fuelItem/outputItem 与 putInput/putFuel/takeOutput 按真实 furnace 插件语义实现；
 * - transfer 按真实语义：在 [sourceStart, sourceEnd) 找匹配 itemType/metadata/nbt 的槽，
 *   目标先找同类非满槽（合并）、再找空槽，都没有报 'destination full'；移动最多 count 个、
 *   不超堆叠上限；count 非正或目标放不下时不改动任何槽（真实 transfer 的 count=0 也是空操作）；
 * - moveSlotItem 作用在 currentWindow || inventory 上，交换两槽内容——异步（真实的
 *   moveSlotItem 也 await 点击事务，可因超时/服务器拒绝而 reject）；
 * - closeWindow 记录被关窗口并把 currentWindow 置空。
 *
 * onTransfer / onMoveSlot 钩子：提供后由钩子完全控制这一次动作——调用 applyDefault()
 * 才执行真实移动/交换，await 模拟服务端延迟，throw 模拟失败，不调 applyDefault()
 * 模拟"服务端没更新槽位"。
 * onOpen 钩子：await 模拟开窗延迟，throw 模拟失败，返回永不 resolve 的 Promise 模拟挂死。
 *
 * containerSlots / furnaceSlots 预置：开容器/熔炉窗口时把预置物品写进窗口槽，
 * 供需要容器/熔炉内容的测试（如 inspectItem）使用；未预置时默认开窗行为不变。
 *
 * 开窗保真（对照真实插件核对过）：openContainer 只接受 mineflayer chest.js
 * allowedWindowTypes 去掉命名空间后的方块名（存储容器族 + 16 色潜影盒），
 * openFurnace 只接受熔炉族——其它方块按真实行为抛错，防止窗口适配层的
 * 方块名集合里混进打不开窗口的条目（工作台/铁砧/酿造台等）而不被发现。
 */

/** 窗口槽物品：真实 prismarine-item 的字段子集，readItemIdentity 按原样读取。 */
export interface FakeSlotItem {
  name: string;
  count: number;
  type: number;
  metadata: number;
  nbt: unknown;
  stackSize: number;
  /** 可选身份字段：不设置就省略（readItemIdentity 读不到时同样省略）。 */
  durabilityUsed?: number | null;
  maxDurability?: number;
  enchants?: Array<{ name: string; lvl: number }>;
  customName?: string;
  /** 1.21.4 组件表形态：详情/身份测试按真实组件条目传入（`type` + `data`）。 */
  components?: Array<{ type: string; data?: unknown }>;
}

/**
 * 造一件窗口槽物品：type 缺省按名字派生稳定数字 id（同名同型、异名异型，够用测试合并/匹配），
 * stackSize 缺省 64——工具类物品由调用方显式传 1。components 不设置就省略（无组件表）。
 */
export function makeSlotItem(spec: {
  name: string;
  count?: number;
  stackSize?: number;
  type?: number;
  metadata?: number;
  nbt?: unknown;
  durabilityUsed?: number | null;
  maxDurability?: number;
  enchants?: Array<{ name: string; lvl: number }>;
  customName?: string;
  components?: Array<{ type: string; data?: unknown }>;
}): FakeSlotItem {
  const item: FakeSlotItem = {
    name: spec.name,
    count: spec.count ?? 1,
    type: spec.type ?? itemTypeOfName(spec.name),
    metadata: spec.metadata ?? 0,
    nbt: spec.nbt ?? null,
    stackSize: spec.stackSize ?? 64,
  };
  if (spec.durabilityUsed !== undefined) item.durabilityUsed = spec.durabilityUsed;
  if (spec.maxDurability !== undefined) item.maxDurability = spec.maxDurability;
  if (spec.enchants !== undefined) item.enchants = spec.enchants;
  if (spec.customName !== undefined) item.customName = spec.customName;
  if (spec.components !== undefined) item.components = spec.components;
  return item;
}

/**
 * 注册表名称映射条目（按 id 索引）：name 为主；effects 还读 displayName，
 * attributes 还读 resource——与 src/body/items.ts 的读取路径一一对应。
 */
export interface FakeRegistryEntry {
  name?: string;
  displayName?: string;
  resource?: string;
}

/** FNV-1a 哈希：同名同 type、异名大概率异 type，测试里足够当稳定物品 id。 */
function itemTypeOfName(name: string): number {
  let hash = 2166136261;
  for (let i = 0; i < name.length; i++) {
    hash ^= name.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** 窗口操作实际用到的槽区切面：玩家背包、容器窗口、熔炉窗口都满足它。 */
export interface FakeSlotArea {
  inventoryStart: number;
  inventoryEnd: number;
  slots: Array<FakeSlotItem | null>;
}

export interface FakeSlotWindow extends FakeSlotArea {
  title: string;
  close(): void;
}

export interface FakeContainerWindow extends FakeSlotWindow {
  /** 容器区（前 inventoryStart 槽）里的非空物品。 */
  containerItems(): FakeSlotItem[];
}

export interface FakeFurnaceWindow extends FakeSlotWindow {
  inputItem(): FakeSlotItem | null;
  fuelItem(): FakeSlotItem | null;
  outputItem(): FakeSlotItem | null;
  putInput(itemType: number, metadata: number | null, count: number): Promise<void>;
  putFuel(itemType: number, metadata: number | null, count: number): Promise<void>;
  /** 把产物整叠经 transfer 移进玩家背包区；产物槽为空返回 null。 */
  takeOutput(): Promise<FakeSlotItem | null>;
}

export interface FakeBlock {
  name: string;
  position: { x: number; y: number; z: number };
  id?: number;
}

export interface FakeTransferOptions {
  window: FakeSlotArea;
  itemType: number;
  metadata?: number | null;
  nbt?: unknown;
  count?: number;
  sourceStart: number;
  sourceEnd?: number;
  destStart: number;
  destEnd?: number;
}

export interface FakeSlotBotOptions {
  /** 容器窗口容量：单箱 27（默认），双箱 54。 */
  containerSize?: number;
  /** 已知方块：键 "x,y,z"，值是方块名（可给 id，缺省按 registry 查）。 */
  blocks?: Record<string, { name: string; id?: number }>;
  /** 注册表补充/覆盖：blocksByName 与默认容器/熔炉族合并；其余名称映射缺省空表。 */
  registry?: {
    blocksByName?: Record<string, { id: number; name: string }>;
    itemsByName?: Record<string, { id: number; name: string }>;
    /** 附魔 id→名称（身份摘要的附魔解析）。 */
    enchantments?: Record<string, FakeRegistryEntry>;
    /** 效果 id→名称（详情效果解析）。 */
    effects?: Record<string, FakeRegistryEntry>;
    /** 属性 id→名称（属性修饰解析）。 */
    attributes?: Record<string, FakeRegistryEntry>;
    /** 物品 id→名称（内容物内层物品解析）。 */
    items?: Record<string, FakeRegistryEntry>;
  };
  /** 容器窗口预置：开容器窗口时复制进容器区前 containerSize 槽（多出的忽略），供容器类测试预置物品。 */
  containerSlots?: Array<FakeSlotItem | null>;
  /** 熔炉窗口预置：开熔炉窗口时写入 slots[0..2]（原料/燃料/产物），供熔炉类测试预置物品。 */
  furnaceSlots?: { input?: FakeSlotItem | null; fuel?: FakeSlotItem | null; output?: FakeSlotItem | null };
  /** bot 站位（findBlock 最近搜索的起点），默认 (0,0,0)。 */
  entityPosition?: { x: number; y: number; z: number };
  /** 维度（进入观察作用域键），默认 'minecraft:overworld'。 */
  dimension?: string;
  /** transfer 钩子（见文件头）：控制延迟/失败/不更新槽位。 */
  onTransfer?: (call: FakeTransferOptions, applyDefault: () => void) => void | Promise<void>;
  /** moveSlotItem 钩子（见文件头）：控制延迟/失败/不执行交换。 */
  onMoveSlot?: (a: number, b: number, applyDefault: () => void) => void | Promise<void>;
  /** 开窗钩子（见文件头）：控制延迟/失败/挂死。 */
  onOpen?: (block: FakeBlock) => void | Promise<void>;
}

export interface FakeSlotBot {
  inventory: FakeSlotArea & { items(): FakeSlotItem[] };
  currentWindow: FakeSlotWindow | null;
  /** 被 closeWindow 关过的窗口（按序；含对非当前窗口的关闭）。 */
  closedWindows: FakeSlotWindow[];
  /** 全部 transfer 调用（按序，options 按引用记录）。 */
  transferCalls: FakeTransferOptions[];
  /** 全部 moveSlotItem(a, b) 调用（按序）。 */
  moveSlotCalls: Array<[number, number]>;
  /** blockAt 调用计数：验证"无熔炉直接拒绝、不探方块不放方块"。 */
  blockAtCalls: number;
  placeBlockCalls: number;
  registry: {
    blocksByName: Record<string, { id: number; name: string }>;
    itemsByName: Record<string, { id: number; name: string }>;
    enchantments: Record<string, FakeRegistryEntry>;
    effects: Record<string, FakeRegistryEntry>;
    attributes: Record<string, FakeRegistryEntry>;
    items: Record<string, FakeRegistryEntry>;
  };
  entity: { position: { x: number; y: number; z: number } };
  game: { dimension: string };
  closeWindow(window: FakeSlotWindow): void;
  openContainer(block: FakeBlock): Promise<FakeContainerWindow>;
  openFurnace(block: FakeBlock): Promise<FakeFurnaceWindow>;
  transfer(options: FakeTransferOptions): Promise<void>;
  moveSlotItem(a: number, b: number): Promise<void>;
  blockAt(pos: { x: number; y: number; z: number }): FakeBlock | null;
  findBlock(search: { matching: number | number[]; maxDistance: number }): FakeBlock | null;
  placeBlock(reference: unknown, face: unknown): Promise<unknown>;
}

/**
 * openContainer 实际能打开的方块名（镜像 mineflayer chest.js allowedWindowTypes
 * 去掉 `minecraft:` 后的方块名部分；`generic`/`container` 是窗口类型不是方块名）。
 * 工作台/附魔台/铁砧/酿造台打开的是别的窗口类型，真实 openContainer 对它们抛错。
 */
const OPENABLE_CONTAINER_BLOCKS: ReadonlySet<string> = new Set([
  'chest',
  'trapped_chest',
  'barrel',
  'ender_chest',
  'hopper',
  'dispenser',
  'dropper',
  'shulker_box',
  'white_shulker_box',
  'orange_shulker_box',
  'magenta_shulker_box',
  'light_blue_shulker_box',
  'yellow_shulker_box',
  'lime_shulker_box',
  'pink_shulker_box',
  'gray_shulker_box',
  'light_gray_shulker_box',
  'cyan_shulker_box',
  'purple_shulker_box',
  'blue_shulker_box',
  'brown_shulker_box',
  'green_shulker_box',
  'red_shulker_box',
  'black_shulker_box',
]);

/** openFurnace 实际能打开的方块名（熔炉族；真实实现按窗口类型校验，与方块名一一对应）。 */
const OPENABLE_FURNACE_BLOCKS: ReadonlySet<string> = new Set([
  'furnace',
  'lit_furnace',
  'blast_furnace',
  'lit_blast_furnace',
  'smoker',
  'lit_smoker',
]);

/** 默认注册表：存储容器族（含 16 色潜影盒）+ 熔炉族方块名（与窗口适配层使用的列表一致），id 按序分配。 */
const DEFAULT_BLOCK_IDS: ReadonlyArray<readonly [string, number]> = [
  ['chest', 1],
  ['trapped_chest', 2],
  ['barrel', 3],
  ['ender_chest', 4],
  ['hopper', 5],
  ['dispenser', 6],
  ['dropper', 7],
  ['shulker_box', 8],
  ['white_shulker_box', 9],
  ['orange_shulker_box', 10],
  ['magenta_shulker_box', 11],
  ['light_blue_shulker_box', 12],
  ['yellow_shulker_box', 13],
  ['lime_shulker_box', 14],
  ['pink_shulker_box', 15],
  ['gray_shulker_box', 16],
  ['light_gray_shulker_box', 17],
  ['cyan_shulker_box', 18],
  ['purple_shulker_box', 19],
  ['blue_shulker_box', 20],
  ['brown_shulker_box', 21],
  ['green_shulker_box', 22],
  ['red_shulker_box', 23],
  ['black_shulker_box', 24],
  ['furnace', 25],
  ['lit_furnace', 26],
  ['blast_furnace', 27],
  ['lit_blast_furnace', 28],
  ['smoker', 29],
  ['lit_smoker', 30],
];

export function makeSlotBot(options: FakeSlotBotOptions = {}): FakeSlotBot {
  const containerSize = options.containerSize ?? 27;
  const blocks = options.blocks ?? {};
  const blocksByName: Record<string, { id: number; name: string }> = {};
  for (const [name, id] of DEFAULT_BLOCK_IDS) blocksByName[name] = { id, name };
  const registry: FakeSlotBot['registry'] = {
    blocksByName: { ...blocksByName, ...options.registry?.blocksByName },
    itemsByName: options.registry?.itemsByName ?? {},
    enchantments: options.registry?.enchantments ?? {},
    effects: options.registry?.effects ?? {},
    attributes: options.registry?.attributes ?? {},
    items: options.registry?.items ?? {},
  };
  const inventorySlots: Array<FakeSlotItem | null> = new Array(46).fill(null);

  const bot: FakeSlotBot = {
    inventory: {
      inventoryStart: 9,
      inventoryEnd: 45,
      slots: inventorySlots,
      items: () => inventorySlots.slice(9, 45).filter((item): item is FakeSlotItem => item != null),
    },
    currentWindow: null,
    closedWindows: [],
    transferCalls: [],
    moveSlotCalls: [],
    blockAtCalls: 0,
    placeBlockCalls: 0,
    registry,
    entity: { position: options.entityPosition ?? { x: 0, y: 0, z: 0 } },
    game: { dimension: options.dimension ?? 'minecraft:overworld' },
    closeWindow,
    openContainer,
    openFurnace,
    transfer,
    moveSlotItem,
    blockAt,
    findBlock,
    placeBlock,
  };

  /** 窗口槽数组：玩家区（后 36 槽）与 inventory 共享物品对象——真实 mineflayer 相同。 */
  function seedSlots(inventoryStart: number): Array<FakeSlotItem | null> {
    const slots: Array<FakeSlotItem | null> = new Array(inventoryStart + 36).fill(null);
    for (let i = inventoryStart; i < inventoryStart + 36; i++) {
      slots[i] = inventorySlots[i - inventoryStart + 9];
    }
    return slots;
  }

  /** 窗口槽位变动后把玩家区同步回 inventory 槽（真实 mineflayer 也这样同步）。 */
  function syncPlayerSlots(window: FakeSlotArea): void {
    const offset = window.inventoryStart - 9;
    for (let i = window.inventoryStart; i < window.inventoryEnd; i++) {
      inventorySlots[i - offset] = window.slots[i];
    }
  }

  function closeWindow(window: FakeSlotWindow): void {
    bot.closedWindows.push(window);
    if (bot.currentWindow === window) bot.currentWindow = null;
  }

  async function openContainer(block: FakeBlock): Promise<FakeContainerWindow> {
    // 真实 openContainer 对不在 allowedWindowTypes 里的方块抛错（开不了容器窗口）：
    // 窗口适配层的方块名集合混进无效条目时，这里立刻暴露，而不是悄悄开出假窗口。
    if (!OPENABLE_CONTAINER_BLOCKS.has(block.name)) {
      throw new Error('containerToOpen is neither a block nor an entity');
    }
    await options.onOpen?.(block);
    const slots = seedSlots(containerSize);
    // 预置容器物品：写进容器区前 containerSize 槽（多出的忽略）；未预置时容器区保持全空。
    const containerSlots = options.containerSlots;
    if (containerSlots != null) {
      for (let i = 0; i < containerSize; i++) {
        slots[i] = containerSlots[i] ?? null;
      }
    }
    const win: FakeContainerWindow = {
      title: block.name,
      inventoryStart: containerSize,
      inventoryEnd: containerSize + 36,
      slots,
      containerItems: () => slots.slice(0, containerSize).filter((item): item is FakeSlotItem => item != null),
      close: () => bot.closeWindow(win),
    };
    bot.currentWindow = win;
    return win;
  }

  async function openFurnace(block: FakeBlock): Promise<FakeFurnaceWindow> {
    // 真实 openFurnace 打开后校验窗口类型（minecraft:furnace/blast_furnace/smoker），
    // 非熔炉族抛 'This is not a furnace-like window'。
    if (!OPENABLE_FURNACE_BLOCKS.has(block.name)) {
      throw new Error('This is not a furnace-like window');
    }
    await options.onOpen?.(block);
    const slots = seedSlots(3);
    // 预置熔炉物品：写入 slots[0..2]（原料/燃料/产物）；未预置时三槽保持全空。
    const furnaceSlots = options.furnaceSlots;
    if (furnaceSlots != null) {
      slots[0] = furnaceSlots.input ?? null;
      slots[1] = furnaceSlots.fuel ?? null;
      slots[2] = furnaceSlots.output ?? null;
    }
    const win: FakeFurnaceWindow = {
      title: block.name,
      inventoryStart: 3,
      inventoryEnd: 39,
      slots,
      inputItem: () => slots[0],
      fuelItem: () => slots[1],
      outputItem: () => slots[2],
      putInput: (itemType, metadata, count) =>
        bot.transfer({
          window: win,
          itemType,
          metadata,
          count,
          sourceStart: 3,
          sourceEnd: 39,
          destStart: 0,
          destEnd: 1,
        }),
      putFuel: (itemType, metadata, count) =>
        bot.transfer({
          window: win,
          itemType,
          metadata,
          count,
          sourceStart: 3,
          sourceEnd: 39,
          destStart: 1,
          destEnd: 2,
        }),
      takeOutput: async () => {
        const output = slots[2];
        if (output == null) return null;
        await bot.transfer({
          window: win,
          itemType: output.type,
          metadata: output.metadata,
          nbt: output.nbt,
          count: output.count,
          sourceStart: 2,
          sourceEnd: 3,
          destStart: win.inventoryStart,
          destEnd: win.inventoryEnd,
        });
        return output;
      },
      close: () => bot.closeWindow(win),
    };
    bot.currentWindow = win;
    return win;
  }

  function matchesItem(item: FakeSlotItem | null, call: FakeTransferOptions): item is FakeSlotItem {
    if (item == null) return false;
    if (item.type !== call.itemType) return false;
    if (call.metadata != null && item.metadata !== call.metadata) return false;
    if (call.nbt != null && JSON.stringify(call.nbt) !== JSON.stringify(item.nbt)) return false;
    return true;
  }

  async function transfer(call: FakeTransferOptions): Promise<void> {
    bot.transferCalls.push(call);
    const applyDefault = (): void => {
      const window = call.window ?? bot.currentWindow ?? bot.inventory;
      const count = call.count ?? 1;
      const sourceEnd = call.sourceEnd ?? call.sourceStart + 1;
      const destEnd = call.destEnd ?? call.destStart + 1;
      // 1. 在 [sourceStart, sourceEnd) 找匹配 itemType/metadata/nbt 的源槽
      let source: FakeSlotItem | null = null;
      let sourceSlot = -1;
      for (let i = call.sourceStart; i < sourceEnd; i++) {
        const item = window.slots[i];
        if (matchesItem(item, call)) {
          source = item;
          sourceSlot = i;
          break;
        }
      }
      if (source == null || sourceSlot < 0) {
        throw new Error(`Can't find item type ${call.itemType} in slots [${call.sourceStart}, ${sourceEnd})`);
      }
      // 2. 目标：先找同类非满槽（合并），再找空槽；都没有报 destination full（同真实 transfer）
      let dest: FakeSlotItem | null = null;
      let destSlot = -1;
      for (let i = call.destStart; i < destEnd; i++) {
        const item = window.slots[i];
        if (matchesItem(item, call) && item.count < item.stackSize) {
          dest = item;
          destSlot = i;
          break;
        }
      }
      if (dest == null || destSlot < 0) {
        for (let i = call.destStart; i < destEnd; i++) {
          if (window.slots[i] == null) {
            destSlot = i;
            break;
          }
        }
      }
      if (destSlot < 0) throw new Error('destination full');
      // 3. 移动最多 count 个，不超堆叠上限；放不下或非正数时不改动任何槽
      const capacity = dest == null ? source.stackSize : dest.stackSize - dest.count;
      const moved = Math.min(count, source.count, capacity);
      if (moved <= 0) return;
      if (dest == null) {
        if (moved === source.count) {
          window.slots[sourceSlot] = null;
          window.slots[destSlot] = source;
        } else {
          window.slots[destSlot] = { ...source, count: moved };
          source.count -= moved;
        }
      } else {
        dest.count += moved;
        source.count -= moved;
        if (source.count === 0) window.slots[sourceSlot] = null;
      }
      syncPlayerSlots(window);
    };
    if (options.onTransfer != null) await options.onTransfer(call, applyDefault);
    else applyDefault();
  }

  async function moveSlotItem(a: number, b: number): Promise<void> {
    bot.moveSlotCalls.push([a, b]);
    const applyDefault = (): void => {
      const window: FakeSlotArea = bot.currentWindow ?? bot.inventory;
      const itemA = window.slots[a];
      const itemB = window.slots[b];
      window.slots[a] = itemB;
      window.slots[b] = itemA;
      syncPlayerSlots(window);
    };
    if (options.onMoveSlot != null) await options.onMoveSlot(a, b, applyDefault);
    else applyDefault();
  }

  function blockAt(pos: { x: number; y: number; z: number }): FakeBlock | null {
    bot.blockAtCalls++;
    const spec = blocks[`${pos.x},${pos.y},${pos.z}`];
    if (spec == null) return null;
    return {
      name: spec.name,
      position: { x: pos.x, y: pos.y, z: pos.z },
      id: spec.id ?? registry.blocksByName[spec.name]?.id,
    };
  }

  function findBlock(search: { matching: number | number[]; maxDistance: number }): FakeBlock | null {
    const ids = Array.isArray(search.matching) ? search.matching : [search.matching];
    const position = bot.entity.position;
    let best: FakeBlock | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const [key, spec] of Object.entries(blocks)) {
      const parts = key.split(',').map(Number);
      if (parts.length !== 3 || !parts.every(Number.isFinite)) continue;
      const [x, y, z] = parts;
      const id = spec.id ?? registry.blocksByName[spec.name]?.id;
      if (id == null || !ids.includes(id)) continue;
      const distance = Math.hypot(x - position.x, y - position.y, z - position.z);
      if (distance <= search.maxDistance && distance < bestDistance) {
        best = { name: spec.name, position: { x, y, z }, id };
        bestDistance = distance;
      }
    }
    return best;
  }

  async function placeBlock(reference: unknown, face: unknown): Promise<unknown> {
    bot.placeBlockCalls++;
    return null;
  }

  return bot;
}
