/**
 * 方块扫描：矿石别名与"最近的 N 个目标方块"。
 *
 * 单独一层是因为 mineflayer 的 findBlocks 会先用 palette 预检调 matching
 * （此时 block 没有 position），所以这里只按名字扫，坐标拿到后再补名字。
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { createRequire } from 'node:module';
import { compassOf, finitePosition } from '../shared/live_state.ts';
import { stripNamespace } from './items.ts';

const require = createRequire(import.meta.url);
const { Vec3 } = require('vec3') as { Vec3: new (x: number, y: number, z: number) => any };
/**
 * `bot.blockAt` 与 chunk 的读取接口按 Vec3 工作：区块已加载时会调 `pos.floored()`，
 * 传普通 `{x,y,z}` 会抛 TypeError（真机 `scope: loaded` 就因此报 `pos.floored is not a function`）。
 */
const vec3Of = (p: { x: number; y: number; z: number }): any => new Vec3(p.x, p.y, p.z);

const COMPASS_ZH: Readonly<Record<string, string>> = {
  N: '北',
  NE: '东北',
  E: '东',
  SE: '东南',
  S: '南',
  SW: '西南',
  W: '西',
  NW: '西北',
};

/** 方块 id 别名：同一类矿的深板岩变体。 */
const ORE_ALIASES: Readonly<Record<string, readonly string[]>> = {
  iron_ore: ['iron_ore', 'deepslate_iron_ore'],
  gold_ore: ['gold_ore', 'deepslate_gold_ore'],
  copper_ore: ['copper_ore', 'deepslate_copper_ore'],
  coal_ore: ['coal_ore', 'deepslate_coal_ore'],
  diamond_ore: ['diamond_ore', 'deepslate_diamond_ore'],
  redstone_ore: ['redstone_ore', 'deepslate_redstone_ore'],
  lapis_ore: ['lapis_ore', 'deepslate_lapis_ore'],
  emerald_ore: ['emerald_ore', 'deepslate_emerald_ore'],
};

/** 方块名（含深板岩变体）→ 注册表 id；认不出的名字直接跳过。 */
function blockIds(bot: any, name: string): number[] {
  const names = ORE_ALIASES[name] ?? [name];
  return names
    .map((item) => bot.registry?.blocksByName?.[item]?.id)
    .filter((id: unknown): id is number => typeof id === 'number');
}

/** 最近的 count 个目标方块（数量与会话约定一致，不放大）。 */
export function nearestBlocks(bot: any, name: string, count: number, radius = 32): any[] {
  const ids = blockIds(bot, name);
  if (ids.length === 0) return [];
  const positions = bot.findBlocks({ matching: ids, maxDistance: radius, count });
  return positions
    .map((pos: { x: number; y: number; z: number }) => bot.blockAt(pos))
    .filter((block: any) => block != null);
}

/**
 * 已加载区块扫描的可选状态过滤（例如只收液体源头）。
 *
 * `byState` 先按 stateId 判断：返回 true/false 就不必为每个匹配格构造完整 Block；
 * 状态表不足以判断时返回 null，改由 `byBlock` 读完整方块（如 getProperties().level）。
 * 同一过滤条件需要跨快照复用缓存时，调用方应复用同一个过滤器对象。
 */
export interface LoadedBlockFilter {
  byState?: (stateId: number, blockEnum: any) => boolean | null;
  byBlock?: (block: any) => boolean;
}

interface SectionScanCache {
  /** filter 省略时的缓存；null = 尚未扫描。 */
  plain: Uint16Array | null;
  /** 显式过滤器的缓存：WeakMap 以过滤器对象为键，不阻止过滤器被回收。 */
  filtered: WeakMap<LoadedBlockFilter, Uint16Array> | null;
}

interface ColumnScanCache {
  column: any;
  /** 方块名 -> (段下标 -> 该段缓存) */
  queries: Map<string, Map<number, SectionScanCache>>;
}

interface WorldScanCache {
  world: any;
  registry: unknown;
  minY: number;
  columns: Map<string, ColumnScanCache>;
  detachEvents: (() => void) | null;
}

const worldScanCaches = new WeakMap<object, WorldScanCache>();
const EMPTY_MATCHES = new Uint16Array(0);

/** 从方块更新/区块事件参数里取坐标（mineflayer 事件带 position 或 Vec3）。 */
function eventPosition(args: readonly unknown[]): { x: number; y: number; z: number } | null {
  for (const arg of args) {
    if (arg == null || typeof arg !== 'object') continue;
    const raw = arg as { position?: unknown; x?: unknown; y?: unknown; z?: unknown };
    const pos = raw.position != null && typeof raw.position === 'object' ? raw.position : raw;
    const { x, y, z } = pos as { x?: unknown; y?: unknown; z?: unknown };
    if (
      typeof x === 'number' &&
      Number.isFinite(x) &&
      typeof y === 'number' &&
      Number.isFinite(y) &&
      typeof z === 'number' &&
      Number.isFinite(z)
    ) {
      return { x, y, z };
    }
  }
  return null;
}

function detachWorldScanEvents(cache: WorldScanCache): void {
  cache.detachEvents?.();
  cache.detachEvents = null;
}

function invalidateWorldScanCache(cache: WorldScanCache, event: string, args: readonly unknown[]): void {
  const position = eventPosition(args);
  if (event === 'blockUpdate') {
    if (position == null) {
      cache.columns.clear();
      return;
    }
    const key = `${Math.floor(position.x / 16)},${Math.floor(position.z / 16)}`;
    const column = cache.columns.get(key);
    if (column == null) return;
    const sectionIndex = Math.floor((Math.floor(position.y) - cache.minY) / 16);
    for (const sections of column.queries.values()) sections.delete(sectionIndex);
    return;
  }
  // chunkColumnLoad / chunkColumnUnload：整列失效，下次按 getColumns 重新裁剪/扫描。
  if (position == null) {
    cache.columns.clear();
    return;
  }
  cache.columns.delete(`${Math.floor(position.x / 16)},${Math.floor(position.z / 16)}`);
}

function attachWorldScanEvents(bot: any, cache: WorldScanCache): void {
  detachWorldScanEvents(cache);
  const world = cache.world;
  const source =
    world != null && typeof world.on === 'function' && typeof world.off === 'function'
      ? world
      : bot != null && typeof bot.on === 'function' && typeof bot.off === 'function'
        ? bot
        : null;
  if (source == null) return;
  const onBlockUpdate = (...args: unknown[]): void => invalidateWorldScanCache(cache, 'blockUpdate', args);
  const onChunkLoad = (...args: unknown[]): void => invalidateWorldScanCache(cache, 'chunkColumnLoad', args);
  const onChunkUnload = (...args: unknown[]): void => invalidateWorldScanCache(cache, 'chunkColumnUnload', args);
  source.on('blockUpdate', onBlockUpdate);
  source.on('chunkColumnLoad', onChunkLoad);
  source.on('chunkColumnUnload', onChunkUnload);
  cache.detachEvents = () => {
    source.off('blockUpdate', onBlockUpdate);
    source.off('chunkColumnLoad', onChunkLoad);
    source.off('chunkColumnUnload', onChunkUnload);
  };
}

/** 每个 bot 的已加载区块扫描缓存：随 bot 生命周期由 WeakMap 回收，世界/注册/高度变化即清空。 */
function worldScanCacheFor(bot: any, world: any, registry: unknown, minY: number): WorldScanCache {
  const existing = worldScanCaches.get(bot);
  if (existing == null) {
    const created: WorldScanCache = {
      world,
      registry,
      minY,
      columns: new Map(),
      detachEvents: null,
    };
    worldScanCaches.set(bot, created);
    attachWorldScanEvents(bot, created);
    return created;
  }
  if (existing.world !== world) {
    detachWorldScanEvents(existing);
    existing.world = world;
    existing.registry = registry;
    existing.minY = minY;
    existing.columns.clear();
    attachWorldScanEvents(bot, existing);
  } else if (existing.registry !== registry || existing.minY !== minY) {
    existing.registry = registry;
    existing.minY = minY;
    existing.columns.clear();
  }
  return existing;
}

export interface LoadedBlockScan {
  /** 已找到的最近方块（不可读位置已跳过）。known=false 时这是已采到的部分结果。 */
  blocks: any[];
  /**
   * true = 已完整覆盖全部已加载区块（或已证明当前 count 个就是最近的全部）；
   * false = 注册表/世界/已加载列/方块状态不可读或空列，无法证明完整覆盖，不能把结果当“没有”。
   */
  known: boolean;
}

/**
 * 扫描**所有已加载区块**里的目标方块（不受距离上限限制）。
 *
 * findBlocks 是以机器人为中心的固定半径搜索，超出半径的已加载区块不会看；
 * 这里改成按列遍历：按列到机器人的水平距离下界由近到远，用 section palette
 * 预检跳过不可能命中的段，只对可能命中的段逐格读 stateId。返回最近的 count 个方块。
 * 可选 filter 在计数与排序之前先过滤（例如只保留液体源方块），不会先用数量/半径预筛。
 *
 * 任何一步读不到（方块名/状态表/世界/已加载列/列状态/方块属性）都返回 known=false，
 * 已扫描到的方块仍保留在 blocks 里，由调用方如实表达未知，不把失败当“0 个”。
 *
 * 已扫描的列/段结果按（方块名、过滤器对象）缓存并在后续调用复用；方块更新只失效
 * 所在段，区块加载/卸载失效整列，已卸载列按当前 getColumns 同步回收（不设条数上限）。
 * 未扫描到的远列不会写入缓存，因此缓存不会缩小全已加载区块覆盖。
 */
export function scanLoadedBlocks(bot: any, name: string, count: number, filter?: LoadedBlockFilter): LoadedBlockScan {
  if (bot == null || typeof bot !== 'object') return { blocks: [], known: false };
  if (count <= 0) return { blocks: [], known: true };
  const ids = new Set(blockIds(bot, name));
  if (ids.size === 0) return { blocks: [], known: false };
  const self = finitePosition(bot.entity?.position);
  if (self == null) return { blocks: [], known: false };
  const world = bot.world;
  if (world == null || typeof world.getColumns !== 'function') return { blocks: [], known: false };
  let rawColumns: unknown;
  try {
    rawColumns = world.getColumns();
  } catch {
    return { blocks: [], known: false };
  }
  if (!Array.isArray(rawColumns) || rawColumns.length === 0) {
    worldScanCaches.get(bot)?.columns.clear();
    return { blocks: [], known: false };
  }
  const blocksByStateId = bot.registry?.blocksByStateId;
  if (blocksByStateId == null || typeof blocksByStateId !== 'object') return { blocks: [], known: false };
  if (Object.keys(blocksByStateId).length === 0) return { blocks: [], known: false };
  const minY = Number(bot.game?.minY);
  if (!Number.isFinite(minY)) return { blocks: [], known: false };
  const cache = worldScanCacheFor(bot, world, bot.registry, minY);
  let known = true;

  /** true/false = stateId 已决定；null = 状态表不足，需要读完整方块。 */
  const matchesState = (stateId: number): boolean | null => {
    const entry = blocksByStateId[stateId];
    if (entry == null || !ids.has(Number(entry.id))) return false;
    return filter?.byState == null ? true : filter.byState(stateId, entry);
  };

  const ordered: Array<{
    entry: { chunkX?: unknown; chunkZ?: unknown; column?: unknown };
    cx: number;
    cz: number;
    distance: number;
  }> = [];
  for (const raw of rawColumns) {
    if (raw == null || typeof raw !== 'object') {
      known = false;
      continue;
    }
    const entry = raw as { chunkX?: unknown; chunkZ?: unknown; column?: unknown };
    const cx = Number(entry.chunkX);
    const cz = Number(entry.chunkZ);
    if (!Number.isFinite(cx) || !Number.isFinite(cz)) {
      known = false;
      continue;
    }
    const minX = cx * 16;
    const maxX = minX + 15;
    const minZ = cz * 16;
    const maxZ = minZ + 15;
    const dx = self.x < minX ? minX - self.x : self.x > maxX ? self.x - maxX : 0;
    const dz = self.z < minZ ? minZ - self.z : self.z > maxZ ? self.z - maxZ : 0;
    ordered.push({
      entry,
      cx,
      cz,
      // 列内任意方块的水平距离下界；用它排序/提前停止不会跨过更近的方块。
      distance: Math.hypot(dx, dz),
    });
  }
  ordered.sort((a, b) => a.distance - b.distance);

  // 已卸载列的生命周期回收；同一坐标的列对象被替换时也按变化重扫。
  const loadedKeys = new Set(ordered.map(({ cx, cz }) => `${cx},${cz}`));
  for (const key of [...cache.columns.keys()]) {
    if (!loadedKeys.has(key)) cache.columns.delete(key);
  }
  for (const { cx, cz, entry } of ordered) {
    const key = `${cx},${cz}`;
    const cached = cache.columns.get(key);
    if (cached != null && cached.column !== entry.column) cache.columns.delete(key);
  }

  const scanSection = (
    section: any,
    column: any,
    cx: number,
    cz: number,
    sectionIndex: number,
  ): { matches: Uint16Array; complete: boolean } => {
    const palette: number[] = Array.isArray(section.palette) ? section.palette : [];
    // palette 里没有能通过状态过滤的 id 才跳过整段；状态未知（null）仍要扫。
    if (palette.length > 0 && !palette.some((stateId) => matchesState(Number(stateId)) !== false)) {
      return { matches: EMPTY_MATCHES, complete: true };
    }
    const baseY = minY + sectionIndex * 16;
    const indices: number[] = [];
    let complete = true;
    for (let dx = 0; dx < 16; dx += 1) {
      for (let dy = 0; dy < 16; dy += 1) {
        for (let dz = 0; dz < 16; dz += 1) {
          const position = { x: cx * 16 + dx, y: baseY + dy, z: cz * 16 + dz };
          let stateId: number;
          try {
            stateId = Number(column.getBlockStateId(vec3Of(position)));
          } catch {
            complete = false;
            continue;
          }
          const decision = matchesState(stateId);
          if (decision === false) continue;
          let block: any;
          if (decision !== true) {
            // 状态表读不到属性：退回完整方块判定（吞掉读取异常 = 读不到就跳过该格）。
            try {
              block = bot.blockAt(vec3Of(position));
            } catch {
              block = null;
              complete = false;
            }
            if (block == null) {
              complete = false;
              continue;
            }
            if (filter?.byBlock != null && !filter.byBlock(block)) continue;
          }
          indices.push(dx | (dy << 4) | (dz << 8));
        }
      }
    }
    return {
      matches: indices.length === 0 ? EMPTY_MATCHES : Uint16Array.from(indices),
      complete,
    };
  };

  const found: Array<{
    position: { x: number; y: number; z: number };
    distance: number;
  }> = [];
  for (const { entry, cx, cz, distance } of ordered) {
    // 已有 count 个，且这一列最近的点都不比最远的那个更近：不用再扫更远的列。
    if (found.length >= count) {
      found.sort((a, b) => a.distance - b.distance);
      if (distance > found[count - 1]!.distance) break;
    }
    const column = entry.column;
    const sections = (column as { sections?: unknown } | null | undefined)?.sections;
    // 没有可读列/空列不能证明覆盖完整（不是“没有目标”）。
    if (
      column == null ||
      typeof column !== 'object' ||
      typeof (column as { getBlockStateId?: unknown }).getBlockStateId !== 'function' ||
      !Array.isArray(sections) ||
      sections.length === 0
    ) {
      known = false;
      continue;
    }
    const key = `${cx},${cz}`;
    let columnCache = cache.columns.get(key);
    if (columnCache == null) {
      columnCache = { column, queries: new Map() };
      cache.columns.set(key, columnCache);
    }
    let querySections = columnCache.queries.get(name);
    if (querySections == null) {
      querySections = new Map();
      columnCache.queries.set(name, querySections);
    }
    for (let index = 0; index < sections.length; index += 1) {
      const section = sections[index];
      if (section == null) continue;
      let cachedSection = querySections.get(index);
      let matches: Uint16Array | null =
        cachedSection == null
          ? null
          : filter == null
            ? cachedSection.plain
            : (cachedSection.filtered?.get(filter) ?? null);
      if (matches == null) {
        let scanned: { matches: Uint16Array; complete: boolean };
        try {
          scanned = scanSection(section, column, cx, cz, index);
        } catch {
          // 段扫描抛错：该段不可读（不缓存），继续扫描其它段并保留已知部分。
          known = false;
          continue;
        }
        matches = scanned.matches;
        if (!scanned.complete) known = false;
        if (scanned.complete) {
          if (cachedSection == null) {
            cachedSection = { plain: null, filtered: null };
            querySections.set(index, cachedSection);
          }
          if (filter == null) cachedSection.plain = matches;
          else {
            cachedSection.filtered ??= new WeakMap();
            cachedSection.filtered.set(filter, matches);
          }
        }
      }
      const baseY = minY + index * 16;
      for (const local of matches) {
        const position = {
          x: cx * 16 + (local & 15),
          y: baseY + ((local >> 4) & 15),
          z: cz * 16 + ((local >> 8) & 15),
        };
        found.push({
          position,
          distance: Math.hypot(position.x - self.x, position.y - self.y, position.z - self.z),
        });
      }
    }
  }

  const blocks: any[] = [];
  for (const item of found.sort((a, b) => a.distance - b.distance).slice(0, count)) {
    try {
      const block = bot.blockAt(vec3Of(item.position));
      if (block == null) {
        known = false;
        continue;
      }
      blocks.push(block);
    } catch {
      known = false;
    }
  }
  return { blocks, known };
}

/** 这个方块名是否在注册表/别名表里；未知名字要和“没找到”分开报。 */
export function blockKnown(bot: any, name: string): boolean {
  const key = stripNamespace(name);
  if (key === '') return false;
  const names = ORE_ALIASES[key] ?? [key];
  return names.some((item) => bot.registry?.blocksByName?.[item]?.id != null);
}

/** 已加载区块里最近的 1 个目标方块；没有就 null。 */
export function findNearestBlock(bot: any, name: string, radius = 64): any | null {
  const key = stripNamespace(name);
  if (!blockKnown(bot, key)) return null;
  return nearestBlocks(bot, key, 1, Math.max(1, Math.floor(radius)))[0] ?? null;
}

/** 给模型看的查询回执：坐标/距离/方向；不移动。 */
export function describeFindBlock(bot: any, name: string, radius = 64): string {
  const key = stripNamespace(name);
  if (key === '') return 'findBlock 需要方块 id。';
  if (!blockKnown(bot, key)) return `没有叫 ${key} 的方块。`;
  const r = Math.max(1, Math.floor(radius));
  const block = findNearestBlock(bot, key, r);
  if (block == null) return `半径 ${r} 内已加载区块没有 ${key}。`;
  const pos = bot.entity?.position;
  if (pos == null)
    return `找到了 ${key} 在 (${block.position.x}, ${block.position.y}, ${block.position.z})，但还没有自己的位置`;
  const dx = block.position.x + 0.5 - pos.x;
  const dy = block.position.y + 0.5 - pos.y;
  const dz = block.position.z + 0.5 - pos.z;
  const distance = Math.hypot(dx, dy, dz);
  const vertical = dy > 2 ? '，在上方' : dy < -2 ? '，在下方' : '';
  const direction = COMPASS_ZH[compassOf(dx, dz)] ?? compassOf(dx, dz);
  return `最近 ${key}：(${block.position.x}, ${block.position.y}, ${block.position.z})，距离 ${distance.toFixed(1)} 格，方向 ${direction}${vertical}`;
}
