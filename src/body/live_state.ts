/*
 * Live State 采样：读 mineflayer bot，产出一份 `LiveState`（纯数据）。
 *
 * 数据结构与渲染器在 `shared/live_state.ts`——**渲染留在大脑侧**，
 * 而身体只负责把"此刻的世界"如实采出来。快照函数永不抛错：
 * 缺字段就写 null/unknown，一个请求不能因为快照失败而发不出去。
 */
import { createRequire } from 'node:module';
import { MOB_PROFILES, armorPoints, combatPower, mobProfilePower } from './combat.ts';
import { readItemIdentity } from './items.ts';
import { nearestBlocks } from './ores.ts';
import {
  KEY_BLOCK_SET,
  PERCEPTION_RADIUS,
  dist3,
  durabilityFraction,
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

/**
 * 解析主手物品的耐久上限：mineflayer 读数 → bot 自己的注册表 → mcData 静态表。
 *
 * `<=1` 的读数一律视为"这不是耐久上限"（真机 `stone_pickaxe` 拿到 `max=1`；
 * 石头镐应为 131），继续往下退；三级都拿不到才返回 null，由渲染层如实说
 * "上限读不到——算不出剩余"。**绝不把一个假上限当真值用**。
 */
function resolveMaxDurability(
  bot: Record<string, unknown>,
  heldItem: { name?: unknown; maxDurability?: unknown } | null | undefined,
): number | null {
  const raw = num(heldItem?.maxDurability);
  if (raw != null && raw > 1) return raw;
  const name = str(heldItem?.name);
  if (name == null) return null;
  try {
    const registry = (bot['registry'] ?? {}) as { itemsByName?: Record<string, { maxDurability?: unknown }> };
    const fromRegistry = num(registry.itemsByName?.[name]?.maxDurability);
    if (fromRegistry != null && fromRegistry > 1) return fromRegistry;
  } catch {
    // 注册表读不到就当作读不到上限。
  }
  return null;
}

const ROMAN = ['I', 'II', 'III', 'IV', 'V'] as const;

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
    // 协议里 amplifier 0 = I 级，所以罗马数字下标就是 amplifier 本身。
    const level = amplifier != null && amplifier >= 0 ? ` ${ROMAN[Math.min(amplifier, ROMAN.length - 1)]}` : '';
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

export interface SampleContext {
  /** mineflayer bot 无类型，采样时全部防御性读取 */
  bot: any;
  vision?: any;
  goal?: string | null;
  currentAction?: string | null;
  /**
   * 背包数据是否已经同步过（**默认 true**，兼容老调用方）。
   *
   * 真机 2026-10-18：进程重启后第一份快照读成 `Backpack: empty` / `Held: main empty`，
   * 而玩家数据里 dirt×11 好端端躺着——模型据此以为自己丢了全部家当、从零重采。
   * 这个字段为 false 时，渲染层必须写"还没同步上来（**不是空的**）"。
   */
  inventorySynced?: boolean;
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
      oxygen: null,
      xpLevel: null,
      xpProgress: null,
      pose: null,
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
    position: { x: null, y: null, z: null, yaw: null, pitch: null, dimension: null, biome: null, speed: null },
    environment: { timeOfDay: null, weather: 'Unknown', light: null, lightConfidence: 'unknown', day: null },
    entities: [],
    entitiesPower: 0,
    selfPower: 0,
    blocks: [],
    fluids: [],
    screenshot: { ref: null, unavailableReason: 'no vision data yet' },
    goal: ctx.goal ?? null,
    meta: { gamemode: null, openScreen: null, currentAction: ctx.currentAction ?? null, posture: null },
  };

  try {
    const entity = bot.entity ?? {};
    const pos = entity.position ?? {};
    const feet = { x: Math.floor(num(pos.x) ?? 0), y: Math.floor(num(pos.y) ?? 0), z: Math.floor(num(pos.z) ?? 0) };

    empty.body = {
      health: num(bot.health),
      food: num(bot.food),
      saturation: num(bot.foodSaturation),
      oxygen: num(bot.oxygenLevel),
      xpLevel: num(bot.experience?.level),
      xpProgress: num(bot.experience?.progress),
      pose: poseOf(entity as Record<string, unknown>),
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
    const heldItem = bot.heldItem as
      { name?: unknown; count?: unknown; durabilityUsed?: unknown; maxDurability?: unknown } | undefined;
    const usedDurability = num(heldItem?.durabilityUsed);
    // **上限要能自证。** 真机（overnight_b 2026-10-18 13:00）报 `used=95 max=1`：
    // mineflayer 在 Fabric/模组注册表下给出的 `maxDurability` 可能不是耐久上限
    // （石头镐应为 131）。<=1 一律当"读不到"，先回退 bot 自己的注册表，
    // 再回退 mcData 静态表；都拿不到就写 null，由渲染层如实说"算不出剩余"。
    const rawMax = num(heldItem?.maxDurability);
    const maxDurability = resolveMaxDurability(bot, heldItem);
    const inventorySynced = ctx.inventorySynced !== false;
    // 主手身份同样走 readItemIdentity（附魔/自定义名称也是模型可见信息）；
    // 耐久两值用上面的解析结果优先覆盖——mineflayer 原始 maxDurability 在模组注册表下
    // 可能是堆叠上限误读，resolveMaxDurability 已经三级回退过滤过。
    const mainHandIdentity = readItemIdentity(heldItem, bot.registry);
    empty.held = {
      synced: inventorySynced,
      mainHand:
        mainHandIdentity == null
          ? null
          : {
              ...mainHandIdentity,
              slot: heldIndex,
              held: true,
              ...(usedDurability != null ? { durabilityUsed: usedDurability } : {}),
              ...(maxDurability != null ? { durabilityMax: maxDurability } : {}),
            },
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

    // 我自己的战斗力：和附近总战力同一口径，模型可以直接比较。
    const armorNames = empty.held.armor.map((entry) => entry.name);
    empty.selfPower = combatPower({
      health: empty.body.health ?? 0,
      armor: armorPoints(armorNames),
      weapon: str(heldItem?.name),
    });

    empty.position = {
      x: num(pos.x),
      y: num(pos.y),
      z: num(pos.z),
      yaw: num(entity.yaw),
      pitch: num(entity.pitch),
      dimension: str(bot.game?.dimension),
      biome: biomeOf(bot, feet),
      speed: speedOf(entity as Record<string, unknown>),
    };

    empty.environment = {
      timeOfDay: num(bot.time?.timeOfDay),
      weather: weatherOf(bot),
      ...lightOf(bot, feet),
      day: num(bot.time?.day),
    };

    const seen = sampleEntities(bot, feet);
    empty.entitiesPower = Math.round(seen.reduce((sum, entity) => sum + (entity.power ?? 0), 0) * 10) / 10;
    empty.entities = seen;

    const found = sampleBlocks(bot, feet);
    empty.blocks = found;

    // 造黑曜石/传送门要的水和岩浆通常离得远，关键方块里看不见；直接扫最近一处。
    // 桶只从源方块取液体：流动的水/岩浆舀不起来，所以只报 level 0 的源头。
    empty.fluids = [];
    for (const fluid of ['water', 'lava'] as const) {
      try {
        const nearest = nearestBlocks(bot as any, fluid, 16, 128).find(
          (block: any) => Number(block?.getProperties?.().level ?? 0) === 0,
        );
        const bp = nearest?.position;
        if (bp == null) continue;
        empty.fluids.push({
          name: fluid,
          distance: Math.round(dist3(bp.x, bp.y, bp.z, feet.x, feet.y, feet.z) * 10) / 10,
          x: bp.x,
          y: bp.y,
          z: bp.z,
        });
      } catch {
        // 扫描失败不影响快照。
      }
    }

    empty.screenshot = screenshotOf(ctx.vision);

    empty.meta = {
      gamemode: str(bot.game?.gameMode),
      openScreen: bot.currentWindow != null ? (str(bot.currentWindow?.title) ?? 'open') : null,
      currentAction: ctx.currentAction ?? null,
      posture: postureOf(bot),
    };
  } catch {
    // 半截快照也照常返回：调用方看到的是 null/unknown，而不是一次异常。
  }
  return empty;
}

/** pose 在实体元数据里的下标（mcData: player/zombie/armor_stand 的 metadataKeys[6] === 'pose'）。 */
const POSE_METADATA_INDEX = 6;
/**
 * 协议里的 pose 枚举（1.20.5+），按协议顺序书写。越界就退化成编号，
 * 不假装知道——本地 mcData 里 `pose` 只是 varint，没有可核对的枚举名，
 * 所以这里只影响可读性，不影响任何检测器。
 */
const POSE_NAMES = [
  'standing',
  'fall_flying',
  'sleeping',
  'swimming',
  'spin_attack',
  'sneaking',
  'long_jumping',
  'dying',
  'croaking',
  'using_tongue',
  'sitting',
  'roaring',
  'sniffing',
  'emerging',
  'digging',
] as const;

/**
 * 姿势名。mineflayer **不往实体上写 `pose` 字段**，真值在**元数据第 6 项**
 * （实体是 prismarine-entity 实例，`metadata` 初始化为数组，mineflayer 用数字
 * 下标往里写，所以 `Array.isArray` 成立）。
 */
function poseOf(entity: Record<string, unknown>): string | null {
  const meta = entity['metadata'];
  if (!Array.isArray(meta)) return null;
  const raw = meta[POSE_METADATA_INDEX] as { value?: unknown } | number | undefined;
  const value = typeof raw === 'number' ? raw : (raw as { value?: unknown } | undefined)?.value;
  const idx = num(value);
  if (idx == null) return null;
  return POSE_NAMES[idx] ?? `pose#${idx}`;
}

/** 天气：thunderState > rainState/isRaining > Clear；字段缺失/不可读写 Unknown。 */
function weatherOf(bot: Record<string, unknown>): LiveEnvironment['weather'] {
  try {
    // mineflayer 的 thunderState/rainState 是**数字**等级（rain.js 初值 0，
    // 由 game_state_change 的 gameMode 赋值），不是布尔。
    const w = bot as { thunderState?: unknown; rainState?: unknown; isRaining?: unknown };
    if ((num(w.thunderState) ?? 0) > 0) return 'Thunderstorm';
    // rainState 只有在服务端继续下发 rain_level_change 时才回落，而 isRaining
    // 由 start_raining/stop_raining 直接维护——两个一起看才不会卡在"一直下雨"。
    const rain = w.rainState;
    if (w.isRaining === true || (num(rain) ?? 0) > 0) return 'Rain';
    if (w.isRaining === false || num(rain) === 0) return 'Clear';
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
    if (blockLight == null && skyLight == null) return { light: null, lightConfidence: 'unknown' };
    const sky = isNightNow(bot) ? 0 : (skyLight ?? 0);
    const light = Math.max(blockLight ?? 0, sky);
    const exposed = skyExposed(bot, feet);
    return { light, lightConfidence: exposed == null ? 'unknown' : 'high' };
  } catch {
    return { light: null, lightConfidence: 'unknown' };
  }
}

/** 是否夜里（与 edges 的 isNight 同一套阈值）。 */
function isNightNow(bot: Record<string, unknown>): boolean {
  const timeOfDay = num((bot['time'] as { timeOfDay?: unknown } | undefined)?.timeOfDay);
  return timeOfDay != null && timeOfDay >= 12542 && timeOfDay < 23460;
}

/**
 * 头顶是否露天。**读不到任何柱状数据时返回 null**（无法判断），
 * 不要像以前那样把"没数据"当成露天——那会把置信度抬到 high。
 */
function skyExposed(bot: Record<string, unknown>, feet: { x: number; y: number; z: number }): boolean | null {
  try {
    const blockAt = (bot as { blockAt?: (p: unknown) => unknown }).blockAt;
    if (typeof blockAt !== 'function') return null;
    let sawData = false;
    for (let y = 1; y <= 10; y++) {
      const above = blockAt.call(bot, Vec3Of({ x: feet.x, y: feet.y + y, z: feet.z })) as {
        name?: unknown;
        transparent?: unknown;
      } | null;
      if (above == null) continue;
      sawData = true;
      if (above.name === 'air' || above.name === 'cave_air') continue;
      if (above.transparent === true) continue;
      return false;
    }
    return sawData ? true : null;
  } catch {
    return null;
  }
}

/** 脚下群系名；读不到返回 null（渲染成 unknown，不猜）。 */
function biomeOf(bot: Record<string, unknown>, feet: { x: number; y: number; z: number }): string | null {
  try {
    const blockAt = (bot as { blockAt?: (p: unknown) => unknown }).blockAt;
    const block = (typeof blockAt === 'function' ? blockAt.call(bot, Vec3Of(feet)) : null) as {
      biome?: { name?: unknown } | string | null;
    } | null;
    const biome = block?.biome;
    if (typeof biome === 'string') return biome;
    return str(biome?.name);
  } catch {
    return null;
  }
}

/**
 * 实体的一句话附加标注。
 *
 * **玩家标`player`**：实体的 `name` 字段对玩家存的是 username 而不是类型名
 * （见下面 sampleEntities 的注释），所以一个叫 Notch 的玩家在快照里长这样：
 * `- Notch#12 8m (...)` —— 跟`- zombie#7 3m (...)` 结构上一模一样，模型
 * 分不出这是人还是怪物。而它要决定"打不打得起"，就必须先知道那是谁。
 *
 * 村民标职业/婴儿（婴儿不能交易，没标模型会白跑一趟换交易）。
 */
function entityTag(e: Record<string, unknown>): string | undefined {
  try {
    // 玩家：`name` 恒为 'player'，身份在 `username`。自己已在上面 continue 掉了。
    if (str(e.name) === 'player') return 'player';
    if (str(e.name) !== 'villager') return undefined;
    // 判定与旧 `!entities` 逐字一致：metadata[16] === 1 是婴儿。
    const meta = e.metadata as unknown[] | null | undefined;
    if (Array.isArray(meta) && meta[16] === 1) return 'baby';
    return undefined;
  } catch {
    return undefined;
  }
}

/** 采样感知半径内的实体（排除自己），按距离排序；单条坏数据跳过。 */
function sampleEntities(bot: Record<string, unknown>, feet: { x: number; y: number; z: number }): LiveEntity[] {
  const out: LiveEntity[] = [];
  try {
    const entities = (bot as { entities?: Record<string, unknown> }).entities ?? {};
    const selfId = (bot as { entity?: { id?: unknown } }).entity?.id;
    for (const raw of Object.values(entities)) {
      const e = raw as {
        id?: unknown;
        name?: unknown;
        displayName?: unknown;
        kind?: unknown;
        type?: unknown;
        username?: unknown;
        position?: { x: number; y: number; z: number } | null;
        health?: unknown;
      };
      if (e == null || e.position == null || e.id === selfId) continue;
      const d = dist3(e.position.x, e.position.y, e.position.z, feet.x, feet.y, feet.z);
      if (d > PERCEPTION_RADIUS) continue;
      // 玩家的 `name` 是类型名 'player'，身份在 `username`（mineflayer addNewPlayer）。
      // 掉落物的 `name` 是类型名 'item'，**真正的物品名在 displayName 里**。
      // 原来优先取 name，于是列表里全是 'item#85889'——模型看不出那是什么东西，pia
      // 反复问"脚边那两个吸不动的掉落物到底是什么物品"就是这个原因。
      const name =
        str(e.username) ??
        (str(e.name) === 'item' ? str(e.displayName) : (str(e.name) ?? str(e.displayName))) ??
        'unknown';
      // 只有表里认识的怪才有威胁值；食物动物、玩家、掉落物、不认识的中立怪没有。
      const profile = MOB_PROFILES[name];
      const power = profile != null && profile.food !== true ? mobProfilePower(profile) : undefined;
      out.push({
        id: Number(e.id),
        name,
        kind: str(e.kind ?? e.type),
        distance: Math.round(d * 10) / 10,
        x: e.position.x,
        y: e.position.y,
        z: e.position.z,
        // mineflayer 不给实体填 `health`（entities.js 里零命中）→ 恒为 null，
        // 渲染时会省略 `hp`。留字段是为了将来有来源时不必改结构。
        health: num(e.health),
        tag: entityTag(e as Record<string, unknown>),
        ...(power === undefined ? {} : { power }),
      });
    }
  } catch {
    // 感知失败不影响快照其余部分。
  }
  out.sort((a, b) => a.distance - b.distance);
  return out;
}

/**
 * 感知半径内的玩家（排除自己）：`player.near` 条件的数据源。
 *
 * 与快照走**同一份实体采样**（sampleEntities）——不另开 `bot.players` 路径，
 * 同一件事不会出现两套真源（A5 末条）。距离/名字/坐标都来自同一次遍历。
 */
export function sampleNearbyPlayers(bot: unknown): Array<{ name: string; distance: number }> {
  try {
    const entity = (bot as { entity?: { position?: { x: number; y: number; z: number } } }).entity;
    const position = entity?.position;
    if (position == null) return [];
    const feet = { x: Math.floor(position.x), y: Math.floor(position.y), z: Math.floor(position.z) };
    return sampleEntities(bot as Record<string, unknown>, feet)
      .filter((sampled) => sampled.tag === 'player')
      .map((sampled) => ({ name: sampled.name, distance: sampled.distance }));
  } catch {
    // 采样失败不影响调用方：本轮当作没有玩家靠近。
    return [];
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
function sampleBlocks(bot: Record<string, unknown>, feet: { x: number; y: number; z: number }): LiveBlock[] {
  const out: LiveBlock[] = [];
  try {
    const blockAt = (bot as { blockAt?: (p: unknown) => unknown }).blockAt;
    if (typeof blockAt !== 'function') return out;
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
          const name = str(block?.name);
          if (name == null || !KEY_BLOCK_SET.has(name)) continue;
          const d = dist3(x, y, z, feet.x, feet.y, feet.z);
          if (d <= PERCEPTION_RADIUS) out.push({ name, distance: Math.round(d * 10) / 10, x, y, z });
        }
      }
    }
  } catch {
    // 同上，失败不牵连。
  }
  return mergeVeins(out);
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

/** 基线的调用入口：采一份快照（`currentAction` 由装配层从控制面给）。 */
export function snapshotFromBot(
  bot: unknown,
  goal: string | null,
  currentAction: string | null = null,
  vision: unknown = null,
): LiveState {
  return sampleLiveState({ bot, goal, currentAction, vision });
}

/** 渲染成每轮尾巴的文本（保留基线的标题）。 */
export function renderSnapshot(state: LiveState, sections?: readonly string[]): string {
  return `## 世界快照\n${renderLiveState(state, sections == null ? {} : { sections })}`;
}
