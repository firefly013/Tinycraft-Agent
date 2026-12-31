/*
 * Live State 采样：读 mineflayer bot，产出一份 `LiveState`（纯数据）。
 *
 * 数据结构与渲染器在 `shared/live_state.ts`——**渲染留在大脑侧**，
 * 而身体只负责把"此刻的世界"如实采出来。快照函数永不抛错：
 * 缺字段就写 null/unknown，一个请求不能因为快照失败而发不出去。
 */
import { createRequire } from 'node:module';
import {
  combatPower,
  mobCombatStats,
  mobPower,
  mobPowerFromStats,
  readCombatSelf,
  type WeaponAttackContext,
} from './combat_math.ts';
import { isInWaterAt, isNonMobEntity, scanThreatContext, type MobSighting, type ThreatScan } from './threat.ts';
import { vanillaMobData } from './vanilla_data.ts';
import { isInventorySynced, readItemIdentity } from './items.ts';
import { scanLoadedBlocks, type LoadedBlockFilter } from './ores.ts';
import {
  KEY_BLOCK_SET,
  PERCEPTION_RADIUS,
  dist3,
  durabilityFraction,
  finitePosition,
  num,
  str,
  renderLiveState,
  type LiveBlock,
  type LiveEntity,
  type LiveEnvironment,
  type LiveScreenshot,
  type LiveItem,
  type LiveState,
} from '../shared/live_state.ts';

const require = createRequire(import.meta.url);
const { Vec3 } = require('vec3') as { Vec3: new (x: number, y: number, z: number) => unknown };

/**
 * `bot.blockAt` 只接受 Vec3：mineflayer 把参数原样交给 prismarine-world，
 * 而后者在区块已加载时会执行 `pos.floored()`——传 plain `{x,y,z}` 会抛
 * TypeError，被外层的 try/catch 吞掉后所有方块感知静默变成 null/unknown。
 */
const Vec3Of = (p: { x: number; y: number; z: number }): unknown => new Vec3(p.x, p.y, p.z);

const ROMAN_PAIRS: ReadonlyArray<readonly [number, string]> = [
  [1000, 'M'],
  [900, 'CM'],
  [500, 'D'],
  [400, 'CD'],
  [100, 'C'],
  [90, 'XC'],
  [50, 'L'],
  [40, 'XL'],
  [10, 'X'],
  [9, 'IX'],
  [5, 'V'],
  [4, 'IV'],
  [1, 'I'],
];

/** 正整数转罗马数字；超出 1–3999 返回 null（由调用方明确写“等级N”，不截断）。 */
function romanNumeral(value: number): string | null {
  if (!Number.isInteger(value) || value <= 0 || value > 3999) return null;
  let remaining = value;
  let out = '';
  for (const [amount, symbol] of ROMAN_PAIRS) {
    while (remaining >= amount) {
      out += symbol;
      remaining -= amount;
    }
  }
  return out;
}

/**
 * 药水效果。mineflayer 只给 `{id, amplifier, duration}` —— **没有名字**，
 * 名字要从 mcData 的 `bot.registry.effects`（按 id 索引的对象表）查。
 * duration 是游戏刻，折算成秒。
 */
function effectsOf(bot: Record<string, unknown>, entity: Record<string, unknown>): string[] {
  const raw = entity['effects'];
  const list: unknown[] = Array.isArray(raw)
    ? raw
    : raw != null && typeof raw === 'object'
      ? Object.values(raw as Record<string, unknown>)
      : [];
  const registry = (bot['registry'] ?? {}) as { effects?: Record<string, unknown> };
  const out: string[] = [];
  for (const item of list) {
    const e = item as { id?: unknown; name?: unknown; amplifier?: unknown; duration?: unknown } | null;
    if (e == null) continue;
    const id = num(e.id);
    // 优先用实体自带的 name（本版本/未来版本可能有），否则查 mcData 注册表。
    // 注册表按 id 索引，但每个条目自己也带 id——对不上就线性找一遍，
    // 免得因为 id 基准（0 基 vs 1 基）不一致而默默报错名字。
    let entry =
      id != null
        ? (registry.effects?.[String(id)] as { id?: unknown; displayName?: unknown; name?: unknown } | undefined)
        : undefined;
    if (entry != null && typeof entry.id === 'number' && entry.id !== id) {
      entry = Object.values(registry.effects ?? {}).find(
        (value) => (value as { id?: unknown } | null)?.id === id,
      ) as typeof entry;
    }
    const name = str(e.name) ?? str(entry?.displayName) ?? str(entry?.name) ?? (id != null ? `effect#${id}` : null);
    if (name == null) continue;
    const amplifier = num(e.amplifier);
    // 协议里 amplifier 0 = I 级：等级 = amplifier + 1，任意等级都完整显示（VI、IX…不截断）。
    let level = '';
    if (amplifier != null && amplifier >= 0) {
      const levelNumber = amplifier + 1;
      const roman = Number.isInteger(amplifier) ? romanNumeral(levelNumber) : null;
      level = roman != null ? ` ${roman}` : ` 等级${levelNumber}`;
    }
    const ticks = num(e.duration);
    out.push(`${name}${level}${ticks != null ? ` ${Math.round(ticks / 20)}s` : ''}`);
  }
  return out;
}

/** 控制状态（潜行/疾跑），不是 pose 动画。读不到就不报。 */
function postureOf(bot: Record<string, unknown>): string | null {
  const get = bot['getControlState'] as ((control: string) => boolean) | undefined;
  if (typeof get !== 'function') return null;
  const parts: string[] = [];
  try {
    if (get.call(bot, 'sneak')) parts.push('sneaking');
  } catch {
    // 控制状态读不到就当他没潜行。
  }
  try {
    if (get.call(bot, 'sprint')) parts.push('sprinting');
  } catch {
    // 同上。
  }
  return parts.length > 0 ? parts.join('+') : null;
}

/**
 * 水平速度（格/秒）。mineflayer 的 `entity.velocity` 单位是**格/游戏刻**
 * （protocol 的 1/8000 是"每刻多少格"），所以要 ×20 才是 /秒。
 */
function speedOf(entity: Record<string, unknown>): number | null {
  const vel = (entity['velocity'] ?? {}) as { x?: unknown; z?: unknown };
  const vx = num(vel.x);
  const vz = num(vel.z);
  if (vx == null || vz == null) return null;
  return Math.round(Math.hypot(vx, vz) * 20 * 100) / 100;
}

/** 快照使用的实体威胁上下文：候选/威胁 maps 与威胁判定是否已知。 */
export interface EntityThreatContext {
  /** 威胁集合（含追踪宽限），id -> sighting。 */
  threats: ReadonlyMap<number, MobSighting>;
  /** 感知半径内候选目标，id -> sighting。 */
  candidates: ReadonlyMap<number, MobSighting>;
  /** false 表示威胁扫描失败/不可知：entitiesPower 必须为 null（未知），不当零威胁。 */
  threatsKnown: boolean;
}

/** 把一次统一扫描/追踪结果转换成快照可直接共享的上下文。 */
export function threatContextFromScan(scan: ThreatScan): EntityThreatContext {
  return {
    threats: new Map(scan.threats.map((sighting) => [sighting.id, sighting])),
    candidates: new Map(scan.candidates.map((sighting) => [sighting.id, sighting])),
    threatsKnown: scan.known,
  };
}

export interface SampleContext {
  /** mineflayer bot 无类型，采样时全部防御性读取 */
  bot: any;
  vision?: any;
  goal?: string | null;
  currentAction?: string | null;
  /**
   * 显式覆盖背包是否已同步；省略时走真实 bot 的协议同步信号（`isInventorySynced(bot)`）：
   * 真实 mineflayer bot 收到 `window_items`(windowId=0) 前为未同步，简化假 bot 显式给出
   * slots/装备数组时视为已知。为 false 时渲染层写"未同步"，不把空清单当成空背包。
   *
   * 真机 2026-10-18：进程重启后第一份快照读成 `Backpack: empty` / `Held: main empty`，
   * 而玩家数据里 dirt×11 好端端躺着——模型据此以为自己丢了全部家当、从零重采。
   */
  inventorySynced?: boolean;
  /** 身体扫描/追踪器共享的同一次威胁上下文；缺失时快照自己单次扫描一次。 */
  threatContext?: EntityThreatContext;
  /** 身体跟踪的运行时武器上下文（重锤下落高度等）；缺失时不应用猛击加成。 */
  weaponContext?: WeaponAttackContext;
}

/**
 * 采一次快照。bot 是 mineflayer bot（字段全部防御性读取），
 * vision 是 VisionInterpreter（读 lastScreenshot，可空）。
 */
export function sampleLiveState(ctx: SampleContext): LiveState {
  const bot = ctx.bot ?? {};
  const empty: LiveState = {
    body: {
      health: null,
      food: null,
      saturation: null,
      inWater: null,
      xpLevel: null,
      xpProgress: null,
      onGround: null,
      effects: [],
    },
    held: {
      mainHand: null,
      offHand: null,
      armor: [],
      mainHandDurability: null,
      mainHandDurabilityUsed: null,
      mainHandDurabilityMax: null,
    },
    backpack: { freeSlots: null, items: [] },
    position: { x: null, y: null, z: null, yaw: null, pitch: null, dimension: null, speed: null },
    environment: { timeOfDay: null, weather: 'Unknown', light: null, lightConfidence: 'unknown', day: null },
    entities: [],
    entitiesPower: null,
    selfPower: null,
    entitiesKnown: false,
    blocksKnown: false,
    fluidsKnown: false,
    blocks: [],
    fluids: [],
    screenshot: { ref: null, unavailableReason: 'no vision data yet' },
    goal: ctx.goal ?? null,
    meta: { gamemode: null, openScreen: null, currentAction: ctx.currentAction ?? null, posture: null },
  };

  try {
    const entity = bot.entity ?? {};
    const pos = entity.position ?? {};
    const position = finitePosition(pos);
    const feet =
      position == null ? null : { x: Math.floor(position.x), y: Math.floor(position.y), z: Math.floor(position.z) };

    const hasBlockAt = typeof (bot as { blockAt?: unknown }).blockAt === 'function';
    empty.body = {
      health: num(bot.health),
      food: num(bot.food),
      saturation: num(bot.foodSaturation),
      inWater: feet != null && hasBlockAt ? isInWaterAt(bot, feet) : null,
      xpLevel: num(bot.experience?.level),
      xpProgress: num(bot.experience?.progress),
      onGround: typeof entity.onGround === 'boolean' ? entity.onGround : null,
      effects: effectsOf(bot, entity as Record<string, unknown>),
    };

    const slots: unknown[] = Array.isArray(bot.inventory?.slots) ? bot.inventory.slots : [];
    // 当前手持格的绝对编号（36 + 快捷栏下标）：主手与背包清单的 held 标记共用它。
    const heldSlot = Number((bot as { quickBarSlot?: unknown }).quickBarSlot);
    const heldIndex = Number.isFinite(heldSlot) ? 36 + heldSlot : -1;
    const slotItem = (i: number): LiveItem | null => {
      // 身份字段（耐久/附魔/自定义名称）走全仓库唯一读取入口，注册表用于附魔名称解析；
      // 构造失败 = null（采样永不抛错）。
      const identity = readItemIdentity(slots[i], bot.registry);
      if (identity == null) return null;
      return { ...identity, slot: i, held: i === heldIndex };
    };
    const heldItem = bot.heldItem as { maxDurability?: unknown } | null | undefined;
    // 主手身份与耐久统一走 readItemIdentity 这个组件感知读取入口：damage/max_damage 组件优先，
    // removedComponents 显式移除时不回退旧 getter/注册表，组件缺失才回退 getter/注册表默认上限。
    // 摘要 mainHand 与 mainHandDurability* 必须同源，不再用原始 getter 覆盖身份里的耐久。
    const mainHandIdentity = readItemIdentity(heldItem, bot.registry);
    const usedDurability = mainHandIdentity?.durabilityUsed ?? null;
    const maxDurability = mainHandIdentity?.durabilityMax ?? null;
    const rawMax = num(heldItem?.maxDurability);
    const inventorySynced = ctx.inventorySynced ?? isInventorySynced(bot);
    empty.held = {
      synced: inventorySynced,
      mainHand: mainHandIdentity == null ? null : { ...mainHandIdentity, slot: heldIndex, held: true },
      offHand: slotItem(45),
      armor: [slotItem(8), slotItem(7), slotItem(6), slotItem(5)].filter((entry): entry is LiveItem => entry != null),
      mainHandDurability: durabilityFraction(usedDurability, maxDurability),
      mainHandDurabilityUsed: usedDurability,
      mainHandDurabilityMax: maxDurability,
      mainHandDurabilityMaxInvalid: rawMax != null && rawMax <= 1,
    };

    const packItems: LiveItem[] = [];
    let free = 0;
    // **快捷栏（36-44）也要列出来**。原来只扫 9~35，模型看不见快捷栏里的东西，
    // 于是"背包里明明有火把/镐"却报"没有"——两个模型各自做了对照实验钉死这条：
    // 同一份 input，材料在主背包就成功、在快捷栏就失败（`torch×2` 在快捷栏却报
    // `Don't have any torch to place`；`coal, stick` 在主背包直接产出 `torch×4`）。
    // 当前手持那格带 held 标记，`*` 由渲染层产生。
    // **背包、快捷栏、护甲、副手全部列出来**：`slot` 参数现在用的是这套绝对编号，
    // 模型必须能看见 5–8（护甲）和 45（副手），否则想换头盔时没有地址可写。
    for (let i = 5; i <= 45; i++) {
      const item = slotItem(i);
      if (item == null) continue;
      packItems.push(item);
    }
    for (let i = 9; i <= 44; i++) {
      if (slotItem(i) == null) free++;
    }
    empty.backpack = {
      synced: inventorySynced,
      freeSlots: Array.isArray(bot.inventory?.slots) ? free : null,
      items: packItems,
    };

    // 我自己的战斗力：和附近总战力同一口径，武器/护甲/状态效果都从真实对象读取。
    // 血量读不到 → 战力未知（null）：有效血是战力的组成部分，不按 0/满血算一个确定数。
    if (empty.body.health != null) {
      empty.selfPower = combatPower(
        readCombatSelf({
          health: empty.body.health,
          heldItem: heldItem ?? null,
          armorItems: [slots[5], slots[6], slots[7], slots[8]],
          weaponContext: ctx.weaponContext,
          effectsEntity: entity,
          registry: bot.registry,
        }),
      );
    }

    empty.position = {
      x: num(pos.x),
      y: num(pos.y),
      z: num(pos.z),
      yaw: num(entity.yaw),
      pitch: num(entity.pitch),
      dimension: str(bot.game?.dimension),
      speed: speedOf(entity as Record<string, unknown>),
    };

    empty.environment = {
      timeOfDay: num(bot.time?.timeOfDay),
      weather: weatherOf(bot),
      ...(feet == null ? { light: null, lightConfidence: 'unknown' as const } : lightOf(bot, feet)),
      day: num(bot.time?.day),
    };

    const threatContext = feet == null ? null : (ctx.threatContext ?? buildThreatContext(bot));
    const sampled =
      feet != null && threatContext != null
        ? sampleEntities(bot, feet, threatContext)
        : { entities: [] as LiveEntity[], known: false, playersKnown: false };
    const seen = sampled.entities;
    let powerKnown = threatContext != null && threatContext.threatsKnown && sampled.known;
    let powerSum = 0;
    for (const entity of seen) {
      if (entity.threat !== true) continue;
      if (typeof entity.power === 'number') powerSum += entity.power;
      else powerKnown = false;
    }
    empty.entitiesPower = powerKnown ? Math.round(powerSum * 10) / 10 : null;
    empty.entities = seen;
    empty.entitiesKnown = feet != null && sampled.known;

    const sampledBlocks = feet == null ? { blocks: [] as LiveBlock[], known: false } : sampleBlocks(bot, feet);
    empty.blocks = sampledBlocks.blocks;
    empty.blocksKnown = sampledBlocks.known;

    // 造黑曜石/传送门要的水和岩浆通常离得远，关键方块里看不见；
    // 直接扫描**全已加载区块**找最近源头（不先用半径/最近 N 个液体方块预筛，
    // 否则近处流动液体可能挡住真正的水源，见下方 fluids 文案）。
    // 桶只从源方块取液体：流动的水/岩浆舀不起来，所以只报 level 0 的源头。
    empty.fluids = [];
    let fluidsKnown = feet != null;
    if (feet != null) {
      for (const fluid of ['water', 'lava'] as const) {
        try {
          const scan = scanLoadedBlocks(bot as any, fluid, 1, fluidSourceFilter(bot, fluid));
          if (!scan.known) fluidsKnown = false;
          const nearest = scan.blocks[0];
          const bp = finitePosition(nearest?.position);
          if (bp == null) {
            if (nearest != null) fluidsKnown = false;
            continue;
          }
          empty.fluids.push({
            name: fluid,
            distance: Math.round(dist3(bp.x, bp.y, bp.z, feet.x, feet.y, feet.z) * 10) / 10,
            x: bp.x,
            y: bp.y,
            z: bp.z,
          });
        } catch {
          // 液体扫描异常 = 液体扫描未知，不把空结果当“没有液体”。
          fluidsKnown = false;
        }
      }
    }
    // 三类世界采样各自记录完整性，渲染层按类别如实展示已采到的条目与未知说明。
    empty.fluidsKnown = fluidsKnown;

    empty.screenshot = screenshotOf(ctx.vision);

    empty.meta = {
      gamemode: str(bot.game?.gameMode),
      openScreen: bot.currentWindow != null ? (str(bot.currentWindow?.title) ?? 'open') : null,
      currentAction: ctx.currentAction ?? null,
      posture: postureOf(bot),
    };
  } catch {
    // 半截快照也照常返回，但三类世界采样都标未知（保留已读字段，不把未采样/部分当完整或 0）。
    empty.entitiesKnown = false;
    empty.blocksKnown = false;
    empty.fluidsKnown = false;
  }
  return empty;
}

/**
 * 注册表里水/岩浆源方块的 stateId 集合（level=0）。
 *
 * 1.21.4 的 water/lava 只有一个 level 状态属性，metadata = stateId - minStateId，
 * level=0 即源方块；状态表读不到时返回 null，由扫描回退到方块属性读取，不猜 0。
 */
function fluidSourceStateIds(bot: Record<string, unknown>, fluid: 'water' | 'lava'): Set<number> | null {
  try {
    const registry = (bot['registry'] ?? {}) as {
      blocksByName?: Record<string, { minStateId?: unknown; maxStateId?: unknown; states?: unknown }>;
    };
    const descriptor = registry.blocksByName?.[fluid];
    const minStateId = Number(descriptor?.minStateId);
    const maxStateId = Number(descriptor?.maxStateId);
    const states = Array.isArray(descriptor?.states) ? descriptor.states : [];
    if (!Number.isFinite(minStateId) || !Number.isFinite(maxStateId) || states.length !== 1) return null;
    const level = states[0] as { name?: unknown; num_values?: unknown; values?: unknown };
    if (level?.name !== 'level') return null;
    const numValues = Number(level.num_values);
    if (!Number.isFinite(numValues) || numValues <= 0) return null;
    const values = Array.isArray(level.values) ? level.values : null;
    const sourceIndex = values == null ? 0 : values.findIndex((value: unknown) => Number(value) === 0);
    if (sourceIndex < 0) return null;
    const stateId = minStateId + sourceIndex;
    return stateId <= maxStateId ? new Set([stateId]) : null;
  } catch {
    // 注册表读不到：回退到完整方块属性判断。
    return null;
  }
}

interface FluidSourceFilters {
  registry: unknown;
  water: LoadedBlockFilter;
  lava: LoadedBlockFilter;
}

/**
 * 每个 bot 的液体源头过滤器缓存：过滤对象身份跨快照稳定，ores 的已加载区块扫描缓存
 * 才能按（名字、过滤器对象）命中；bot 或注册表替换时重建。
 */
const fluidSourceFilters = new WeakMap<object, FluidSourceFilters>();

/**
 * 液体源头过滤器：按注册表状态表只留 level=0，状态表缺失时由 ores 回退
 * `byBlock` 读 getProperties().level，不把流动液体当源头。
 */
function fluidSourceFilter(bot: Record<string, unknown>, fluid: 'water' | 'lava'): LoadedBlockFilter {
  const registry = bot['registry'];
  const cached = fluidSourceFilters.get(bot);
  if (cached != null && cached.registry === registry) return cached[fluid];
  const filters: FluidSourceFilters = {
    registry,
    water: buildFluidSourceFilter(bot, 'water'),
    lava: buildFluidSourceFilter(bot, 'lava'),
  };
  fluidSourceFilters.set(bot, filters);
  return filters[fluid];
}

function buildFluidSourceFilter(bot: Record<string, unknown>, fluid: 'water' | 'lava'): LoadedBlockFilter {
  const sourceStates = fluidSourceStateIds(bot, fluid);
  return {
    // 状态表缺失时明确返回 null（未知），让 ores 回退 byBlock 读 getProperties().level；
    // 传 undefined 会被当成“无需过滤”，反而把流动液体也当源头。
    byState: (stateId: number) => (sourceStates == null ? null : sourceStates.has(stateId)),
    byBlock: (block: any) => {
      const raw = block?.getProperties?.()?.level;
      if (raw == null) return false;
      const level = Number(raw);
      return Number.isFinite(level) && level === 0;
    },
  };
}

/** 天气：thunderState > rainState/isRaining > Clear；字段缺失/不可读写 Unknown。 */
function weatherOf(bot: Record<string, unknown>): LiveEnvironment['weather'] {
  try {
    // mineflayer 的 thunderState/rainState 是**数字**等级（rain.js 初值 0，
    // 由 game_state_change 的 gameMode 赋值），不是布尔。
    const w = bot as { thunderState?: unknown; rainState?: unknown; isRaining?: unknown };
    const thunder = num(w.thunderState);
    if (thunder != null && thunder > 0) return 'Thunderstorm';
    // rainState 只有在服务端继续下发 rain_level_change 时才回落，而 isRaining
    // 由 start_raining/stop_raining 直接维护——两个一起看才不会卡在"一直下雨"。
    const rain = num(w.rainState);
    if (w.isRaining === true || (rain != null && rain > 0)) return 'Rain';
    if (w.isRaining === false || rain === 0) return 'Clear';
    return 'Unknown';
  } catch {
    return 'Unknown';
  }
}

/** 脚下亮度：方块光与天光取大；夜里天光不算数，置信度按是否露天给。 */
function lightOf(
  bot: Record<string, unknown>,
  feet: { x: number; y: number; z: number },
): Pick<LiveEnvironment, 'light' | 'lightConfidence'> {
  try {
    const blockAt = (bot as { blockAt?: (p: unknown) => unknown }).blockAt;
    if (typeof blockAt !== 'function') return { light: null, lightConfidence: 'unknown' };
    const block = blockAt.call(bot, Vec3Of(feet)) as { light?: unknown; skyLight?: unknown } | null;
    // prismarine-chunk 里 `light` 是**方块光**（火把/岩浆），`skyLight` 是**天光**，
    // 两者独立且都能是 0——露天白天就是 `light 0 / skyLight 15`，所以
    // `light ?? skyLight` 永远拿不到天光。而 chunk 里的 skyLight 不随时辰变化
    // （半夜也是 15），判断"这里暗不暗"还得看白天黑夜：夜里天光不照亮。
    const blockLight = num(block?.light);
    const skyLight = num(block?.skyLight);
    // 读不到时辰就不能判断天光贡献（不能把 skyLight 当天光直接冒充当前光照）。
    const night = isNightNow(bot);
    if (night == null) return { light: null, lightConfidence: 'unknown' };
    let light: number | null;
    if (night) {
      // 夜里天光贡献为 0，只由方块光决定；方块光读不到就是未知。
      light = blockLight;
    } else {
      // 白天：方块光与天光取大；天光读不到时无法确定总亮度（方块光再高也可能被天光盖过）。
      light = skyLight == null ? null : blockLight == null ? skyLight : Math.max(blockLight, skyLight);
    }
    if (light == null) return { light: null, lightConfidence: 'unknown' };
    const exposed = skyExposed(bot, feet);
    // 露天状态不可读时如实降级（不能把未读方块当成露天）。
    return { light, lightConfidence: exposed == null ? 'unknown' : 'high' };
  } catch {
    return { light: null, lightConfidence: 'unknown' };
  }
}

/** 是否夜里（与 edges 的 isNight 同一套阈值）；时间不可读返回 null（未知）。 */
function isNightNow(bot: Record<string, unknown>): boolean | null {
  const timeOfDay = num((bot['time'] as { timeOfDay?: unknown } | undefined)?.timeOfDay);
  if (timeOfDay == null) return null;
  return timeOfDay >= 12542 && timeOfDay < 23460;
}

/** 方块是否阻挡天光：air/可透方块为 false，实心遮挡为 true，读不到为 null（未知）。 */
function skyBlockState(block: unknown): boolean | null {
  if (typeof block === 'string') {
    const name = block.toLowerCase().replace(/^minecraft:/, '');
    if (name === '') return null;
    return !(name === 'air' || name === 'cave_air' || name === 'void_air');
  }
  if (block == null || typeof block !== 'object') return null;
  const b = block as { name?: unknown; transparent?: unknown };
  const rawName = typeof b.name === 'string' ? b.name.toLowerCase().replace(/^minecraft:/, '') : null;
  if (rawName === 'air' || rawName === 'cave_air' || rawName === 'void_air') return false;
  if (b.transparent === true) return false;
  if (b.transparent === false) return true;
  if (rawName != null && rawName !== '') return true;
  return null;
}

/**
 * 头顶是否露天：从脚上方一直扫描到真实遮挡或世界顶（bot.game.minY + bot.game.height）。
 * 不设固定扫描高度上限；中途读不到方块（未加载/异常）、世界高度不可读或方块状态不可读时
 * 返回 null（未知），不把“没数据”当成露天。扫描受真实世界高度约束。
 */
export function skyExposed(
  record: Record<string, unknown>,
  feet: { x: number; y: number; z: number } | null | undefined,
): boolean | null {
  try {
    if (feet == null) return null;
    const blockAt = (record as { blockAt?: (p: unknown) => unknown }).blockAt;
    if (typeof blockAt !== 'function') return null;
    const game = record['game'] as { minY?: unknown; height?: unknown } | null | undefined;
    const minY = num(game?.minY);
    const height = num(game?.height);
    if (minY == null || height == null || height <= 0) return null;
    const maxY = minY + height;
    for (let y = feet.y + 1; y < maxY; y++) {
      const above = blockAt.call(record, Vec3Of({ x: feet.x, y, z: feet.z }));
      if (above == null) return null;
      const state = skyBlockState(above);
      if (state === null) return null;
      if (state) return false;
    }
    return true;
  } catch {
    return null;
  }
}

/**
 * 幼年村民标签；玩家标签在 `entityIdentity` 里按实体类型判定。
 * 婴儿不能交易，没标模型会白跑一趟。判定与旧 `!entities` 逐字一致：metadata[16] === 1。
 */
function babyTag(e: Record<string, unknown>): string | undefined {
  try {
    if (str(e['name']) !== 'villager') return undefined;
    const meta = e['metadata'] as unknown[] | null | undefined;
    if (Array.isArray(meta) && meta[16] === 1) return 'baby';
    return undefined;
  } catch {
    return undefined;
  }
}

interface EntityIdentity {
  name: string;
  tag?: string;
  /** 玩家、掉落物、弹射物等非生物实体：不参与怪物战力/威胁。 */
  nonMob: boolean;
}

/**
 * 实体身份与展示名。非生物分类复用 `threat.ts` 的 `isNonMobEntity`（威胁与快照唯一真源），
 * 绝不按显示名猜生物：
 * - 玩家：`username` 是身份（`name` 恒为类型名 'player'），标 `player`，不赋战力/威胁；
 * - 掉落物：`name` 是 'item'，展示名取 `displayName`，同样不赋战力/威胁；
 * - 其他非生物实体（经验球、盔甲架、弹射物等）只如实列名，不参与怪物口径。
 */
function entityIdentity(e: Record<string, unknown>): EntityIdentity {
  const rawName = str(e['name']);
  const username = str(e['username']);
  const type = str(e['type'])?.toLowerCase();
  const kind = str(e['kind'])?.toLowerCase();
  const nonMob = isNonMobEntity(e as any);
  if (!nonMob) {
    return { name: rawName ?? str(e['displayName']) ?? 'unknown', tag: babyTag(e), nonMob: false };
  }
  if (username != null || rawName === 'player' || type === 'player' || kind === 'player') {
    return { name: username ?? rawName ?? 'player', tag: 'player', nonMob: true };
  }
  if (rawName === 'item' || type === 'item' || kind === 'item') {
    return { name: str(e['displayName']) ?? rawName ?? 'unknown', nonMob: true };
  }
  return { name: rawName ?? str(e['displayName']) ?? 'unknown', nonMob: true };
}

/** 单次统一威胁扫描；扫描失败/不可知只把 threatsKnown 置 false，不让整份快照丢失。 */
function buildThreatContext(bot: Record<string, unknown>): EntityThreatContext {
  try {
    return threatContextFromScan(scanThreatContext(bot as any, PERCEPTION_RADIUS));
  } catch {
    // 扫描失败 = 威胁状态未知：entitiesPower 输出 null（未知），不伪造 0。
    return { threats: new Map(), candidates: new Map(), threatsKnown: false };
  }
}

/**
 * 单只生物的战力：威胁/候选扫描结果直接用 `mobPower`；未进入扫描的已知中立/被动
 * 生物走共享的 `mobCombatStats` 解析（实体属性包 → 原版 1.21.4 默认属性/特殊攻击档案），
 * 未知物种不编造战力。玩家、掉落物、非生物实体永远不赋战力。
 */
function mobPowerFor(
  identity: EntityIdentity,
  raw: Record<string, unknown>,
  sighting: MobSighting | undefined,
  registry: unknown,
): number | undefined {
  if (identity.nonMob) return undefined;
  if (sighting != null) {
    // 战斗数值含未知占位估算（物种/体型/周期未知等）时不给战力，不编造数值。
    if (sighting.known === false) return undefined;
    return mobPower(sighting);
  }
  if (vanillaMobData(identity.name) == null) return undefined;
  const stats = mobCombatStats(identity.name, raw, registry);
  if (stats.known === false) return undefined;
  return mobPowerFromStats(stats);
}

/** 这条实体是否可能是玩家（读不到身份字段时保守按“可能是”处理）。 */
function entityCouldBePlayer(raw: Record<string, unknown>): boolean {
  try {
    if (str(raw['username']) != null) return true;
    for (const field of ['name', 'type', 'kind'] as const) {
      const value = str(raw[field]);
      if (value != null && value.toLowerCase() === 'player') return true;
    }
    return false;
  } catch {
    // 身份字段读取抛错：不能排除它是玩家，按可能影响玩家集合处理。
    return true;
  }
}

/**
 * 采样实体（排除自己），按距离排序；单条坏数据跳过。
 *
 * 感知半径内的实体全部列出；半径外但属于威胁集合的实体也按真实实体列出（按 id 去重），
 * 威胁范围不被感知半径截断。`threat` 只在实体属于威胁集合时为 true；
 * `entitiesPower` 汇总只取 threat === true 的实体。
 * `known` 是实体列表完整性；`playersKnown` 只关心附近玩家列表：跳过的坏实体若明确不是
 * 玩家（名字/类型可读且非 player），不影响玩家列表完整性。
 */
function sampleEntities(
  bot: Record<string, unknown>,
  feet: { x: number; y: number; z: number },
  threatContext?: EntityThreatContext,
): { entities: LiveEntity[]; known: boolean; playersKnown: boolean } {
  const out: LiveEntity[] = [];
  const seenIds = new Set<number>();
  let known = true;
  let playersKnown = true;
  const markSkipped = (raw: unknown): void => {
    known = false;
    if (raw == null || typeof raw !== 'object' || entityCouldBePlayer(raw as Record<string, unknown>)) {
      playersKnown = false;
    }
  };
  try {
    const entities = (bot as { entities?: Record<string, unknown> }).entities ?? {};
    const selfId = (bot as { entity?: { id?: unknown } }).entity?.id;
    const keys = Object.keys(entities);
    for (const key of keys) {
      let raw: unknown;
      try {
        raw = entities[key];
      } catch {
        markSkipped(null);
        continue;
      }
      const e = raw as {
        id?: unknown;
        name?: unknown;
        displayName?: unknown;
        kind?: unknown;
        type?: unknown;
        username?: unknown;
        position?: { x: number; y: number; z: number } | null;
        health?: unknown;
      } | null;
      if (e == null) continue;
      try {
        if (selfId != null && e.id === selfId) continue;
        const position = finitePosition(e.position);
        if (position == null) {
          // 实体存在但坐标读不到：跳过该条，同时整个实体采样不再宣称完整可知。
          markSkipped(raw);
          continue;
        }
        const id = Number(e.id);
        if (!Number.isFinite(id)) {
          markSkipped(raw);
          continue;
        }
        const d = dist3(position.x, position.y, position.z, feet.x, feet.y, feet.z);
        const threatSighting = threatContext?.threats.get(id);
        if (d > PERCEPTION_RADIUS && threatSighting == null) continue;
        if (seenIds.has(id)) continue;
        seenIds.add(id);
        const identity = entityIdentity(e as Record<string, unknown>);
        const sighting = identity.nonMob ? undefined : (threatSighting ?? threatContext?.candidates.get(id));
        const isThreat = !identity.nonMob && threatSighting != null;
        const power =
          threatContext == null
            ? undefined
            : mobPowerFor(identity, e as Record<string, unknown>, sighting, bot['registry']);
        out.push({
          id,
          name: identity.name,
          kind: str(e.kind ?? e.type),
          distance: Math.round(d * 10) / 10,
          x: position.x,
          y: position.y,
          z: position.z,
          // mineflayer 不给实体填 `health`（entities.js 里零命中）→ 恒为 null，
          // 渲染时会省略 `hp`。留字段是为了将来有来源时不必改结构。
          health: num(e.health),
          ...(power === undefined ? {} : { power }),
          ...(isThreat ? { threat: true } : {}),
          ...(identity.tag === undefined ? {} : { tag: identity.tag }),
        });
      } catch {
        // 单条实体读取失败：跳过它并保留其它实体，同时按它是否可能是玩家影响完整性。
        markSkipped(raw);
      }
    }
  } catch {
    // 感知半途失败：保留已采到的部分，同时标记未知（不把部分/空当完整结果）。
    known = false;
    playersKnown = false;
  }
  out.sort((a, b) => a.distance - b.distance);
  return { entities: out, known, playersKnown };
}

/**
 * 最近一次成功的附近玩家采样（按 bot 生命周期回收）。采样失败时返回上次结果，
 * 避免把“读不到”误报成“没有玩家”而触发假的 player.near exit。
 */
const nearbyPlayersCache = new WeakMap<object, Array<{ name: string; distance: number }>>();

/**
 * 感知半径内的玩家（排除自己）：`player.near` 条件的数据源。
 *
 * 与快照走**同一份实体采样**（sampleEntities）——不另开 `bot.players` 路径，
 * 同一件事不会出现两套真源（A5 末条）。距离/名字/坐标都来自同一次遍历。
 * 只被“可能是玩家的坏实体”阻断（返回上次成功结果，不产生假的离开事件）；
 * 一路成功（包括确认无玩家）就更新缓存，坏实体恢复后能重新更新。
 */
export function sampleNearbyPlayers(bot: unknown): Array<{ name: string; distance: number }> {
  const cacheKey = bot != null && typeof bot === 'object' ? (bot as object) : null;
  const cached = cacheKey == null ? undefined : nearbyPlayersCache.get(cacheKey);
  try {
    const entity = (bot as { entity?: { position?: { x: number; y: number; z: number } } }).entity;
    const position = finitePosition(entity?.position);
    if (position == null) return cached ?? [];
    const rawEntities = (bot as { entities?: unknown }).entities;
    if (rawEntities == null || typeof rawEntities !== 'object') return cached ?? [];
    const feet = { x: Math.floor(position.x), y: Math.floor(position.y), z: Math.floor(position.z) };
    const sampled = sampleEntities(bot as Record<string, unknown>, feet);
    if (!sampled.playersKnown) return cached ?? [];
    const players = sampled.entities
      .filter((entry) => entry.tag === 'player')
      .map((entry) => ({ name: entry.name, distance: entry.distance }));
    if (cacheKey != null) nearbyPlayersCache.set(cacheKey, players);
    return players;
  } catch {
    // 采样失败 = 未知：保留上次已知玩家（不误发 exit），从未采样成功则空。
    return cached ?? [];
  }
}

/** 矿石判定：按**精确方块名**（deepslate_coal_ore 不与 coal_ore 合并）；ancient_debris 视同矿石。 */
const isOreName = (name: string): boolean => name.endsWith('_ore') || name === 'ancient_debris';

/**
 * 矿脉合并（A4 方案 1，用户已授权）：矿石按精确方块名做 26 邻域（含对角线）
 * flood-fill，每脉一条记录（格数、最近格坐标与距离）；非矿关键方块
 * （容器/熔炉/通关关键块）仍逐格保留。按最近格距离排序。
 */
function mergeVeins(cells: readonly LiveBlock[]): LiveBlock[] {
  const oreCells = cells.filter((cell) => isOreName(cell.name));
  const others = cells.filter((cell) => !isOreName(cell.name));
  const byPosition = new Map<string, LiveBlock>();
  for (const cell of oreCells) byPosition.set(`${cell.x},${cell.y},${cell.z}`, cell);
  const visited = new Set<LiveBlock>();
  const veins: LiveBlock[] = [];
  for (const seed of oreCells) {
    if (visited.has(seed)) continue;
    const queue: LiveBlock[] = [seed];
    visited.add(seed);
    const group: LiveBlock[] = [];
    while (queue.length > 0) {
      const current = queue.pop() as LiveBlock;
      group.push(current);
      for (let dx = -1; dx <= 1; dx += 1) {
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dz = -1; dz <= 1; dz += 1) {
            if (dx === 0 && dy === 0 && dz === 0) continue;
            const neighbor = byPosition.get(`${current.x + dx},${current.y + dy},${current.z + dz}`);
            // 只连同名的格：相邻的不同矿石各自成脉。
            if (neighbor != null && neighbor.name === current.name && !visited.has(neighbor)) {
              visited.add(neighbor);
              queue.push(neighbor);
            }
          }
        }
      }
    }
    let nearest = group[0] as LiveBlock;
    for (const cell of group) if (cell.distance < nearest.distance) nearest = cell;
    veins.push({
      name: nearest.name,
      count: group.length,
      distance: nearest.distance,
      x: nearest.x,
      y: nearest.y,
      z: nearest.z,
    });
  }
  return [...veins, ...others].sort((a, b) => a.distance - b.distance);
}

/**
 * 采样感知半径内的关键方块（矿石/容器/熔炉/通关关键块）。
 *
 * 只读 `KEY_BLOCK_SET` 里的名字；空间剪枝只跳过必然在球外的格。
 * 采样结果里矿石做 26 邻域同名矿脉合并（mergeVeins，A4），非矿关键方块逐格保留。
 */
function sampleBlocks(
  bot: Record<string, unknown>,
  feet: { x: number; y: number; z: number },
): { blocks: LiveBlock[]; known: boolean } {
  const out: LiveBlock[] = [];
  let known = true;
  try {
    const blockAt = (bot as { blockAt?: (p: unknown) => unknown }).blockAt;
    if (typeof blockAt !== 'function') return { blocks: [], known: false };
    const r = Math.ceil(PERCEPTION_RADIUS);
    const r2 = PERCEPTION_RADIUS * PERCEPTION_RADIUS;
    // 剪枝（只跳过"必然会被最后那行 `d <= PERCEPTION_RADIUS` 丢掉"的迭代）：
    // 判据用 `r2 + MARGIN` 的余量，把浮点误差也考虑进去，所以 out 的内容与
    // 顺序逐位不变——模型看到的东西完全一样，只是少查了球外的 blockAt。
    const MARGIN = 1;
    for (let x = feet.x - r; x <= feet.x + r; x++) {
      const dx = x - feet.x;
      for (let z = feet.z - r; z <= feet.z + r; z++) {
        const dz = z - feet.z;
        const rem = r2 - dx * dx - dz * dz;
        // 这一列的所有 y 都在球外（连余量都补不回来）。
        if (rem < -MARGIN) continue;
        for (let y = feet.y - r; y <= feet.y + r; y++) {
          const dy = y - feet.y;
          // 这个 y 也在球外。
          if (dy * dy > rem + MARGIN) continue;
          let block: { name?: unknown } | null = null;
          try {
            block = blockAt.call(bot, Vec3Of({ x, y, z })) as { name?: unknown } | null;
          } catch {
            block = null;
          }
          if (block == null) {
            // 未加载/读不到这一格：保留其它已采到的方块，但不能声称方块采样完整。
            known = false;
            continue;
          }
          let name: string | null = null;
          try {
            name = str(block.name);
          } catch {
            name = null;
          }
          if (name == null) {
            known = false;
            continue;
          }
          if (!KEY_BLOCK_SET.has(name)) continue;
          const d = dist3(x, y, z, feet.x, feet.y, feet.z);
          if (d <= PERCEPTION_RADIUS) out.push({ name, distance: Math.round(d * 10) / 10, x, y, z });
        }
      }
    }
  } catch {
    // 方块采样异常：保留已采到的部分，但标记未知（不把空/部分当完整结果）。
    known = false;
  }
  return { blocks: mergeVeins(out), known };
}

/** 最近一帧截图及其拍摄时朝向/颜色统计；没拍到就写明确的 unavailableReason。 */
function screenshotOf(vision: unknown): LiveScreenshot {
  try {
    const v = vision as
      { lastScreenshot?: unknown; lastFrameView?: unknown; lastFrameColor?: unknown } | null | undefined;
    const last = v?.lastScreenshot as { file?: unknown; takenAt?: unknown } | null | undefined;
    if (last != null && typeof last.file === 'string' && typeof last.takenAt === 'number') {
      // **这一帧自己的朝向**（拍摄时记录的）—— 不给"当前朝向"。
      const view = v?.lastFrameView as { yaw?: unknown; pitch?: unknown } | null | undefined;
      const viewInfo =
        view != null && typeof view === 'object'
          ? {
              yaw: typeof view.yaw === 'number' && Number.isFinite(view.yaw) ? view.yaw : null,
              pitch: typeof view.pitch === 'number' && Number.isFinite(view.pitch) ? view.pitch : null,
            }
          : null;
      // **这一帧的颜色统计**：测过才给，没测就不提（不许猜"应该是彩色"）。
      // 判据是**尾部/覆盖率**（彩色像素占比），不是平均 —— 平均会被大面积的灰墙拉低
      // （真机 overnight_b：灰墙 + 大片铁矿，平均 2.72 但明显有颜色）。
      const colorRaw = v?.lastFrameColor as
        { mean?: unknown; p95?: unknown; colouredFraction?: unknown; grayscale?: unknown } | null | undefined;
      const colorNum = (value: unknown): number | null =>
        typeof value === 'number' && Number.isFinite(value) ? value : null;
      const colorMean = colorNum(colorRaw?.mean);
      const colorP95 = colorNum(colorRaw?.p95);
      const colorFraction = colorNum(colorRaw?.colouredFraction);
      const colorInfo =
        colorRaw != null && colorMean != null && colorP95 != null && colorFraction != null
          ? {
              mean: colorMean,
              p95: colorP95,
              colouredFraction: colorFraction,
              grayscale: colorRaw.grayscale === true,
            }
          : null;
      return {
        ref: { file: last.file, takenAt: last.takenAt },
        unavailableReason: null,
        view: viewInfo,
        color: colorInfo,
      };
    }
    if (v == null) return { ref: null, unavailableReason: '视觉不可用（强制依赖）' };
    return { ref: null, unavailableReason: 'no screenshot taken yet' };
  } catch {
    return { ref: null, unavailableReason: 'vision unreadable' };
  }
}

/**
 * 基线的调用入口：采一份快照（`currentAction` 由装配层从控制面给）。
 * threatContext 是身体扫描/追踪器共享的同一次威胁上下文；缺失时快照单次扫描生成。
 */
export function snapshotFromBot(
  bot: unknown,
  goal: string | null,
  currentAction: string | null = null,
  vision: unknown = null,
  threatContext?: EntityThreatContext,
  weaponContext?: WeaponAttackContext,
): LiveState {
  return sampleLiveState({
    bot,
    goal,
    currentAction,
    vision,
    ...(threatContext == null ? {} : { threatContext }),
    ...(weaponContext == null ? {} : { weaponContext }),
  });
}

/** 渲染成每轮尾巴的文本（保留基线的标题）。 */
export function renderSnapshot(state: LiveState, sections?: readonly string[]): string {
  return `## 世界快照\n${renderLiveState(state, sections == null ? {} : { sections })}`;
}
