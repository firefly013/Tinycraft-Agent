/**
 * baritone-mf 破坏守卫（搜索侧 A* 与执行侧 dig 共用）：完整液体风险判定的适配层。
 *
 * baritone 的 BreakGuard 只回答“当前位置的方块能否破坏”，签名只有目标坐标、方块信息与
 * 世界镜像，没有 bot 位置。因此统一以“被移除的目标格”作为会接触液体的格子：破坏前调用
 * tinycraft 唯一的完整洪水判定 blockOpensLiquidRisk（不缩小半径、不用邻格近似），判定
 * 移除该方块后液体能否流到该格。搜索侧（worker 的 A*）与执行侧（主线程每次实际挖掘前）
 * 都调用同一个 guard 函数；世界读取全部走调用方传入的 BreakGuardWorld。
 *
 * 世界读取语义：
 * - 先问 isLoaded：未加载区块绝不把缓存/默认值当空气或安全，按未知格处理；
 * - 目标格自身读不到、未加载或读取抛错 → 拒绝；
 * - 洪水判定过程中遇到未加载、getBlockState 返回 null 或抛错 → 记未知并拒绝，
 *   任何异常都不会 fail-open；
 * - 目标格本身是液体或含水方块（waterlogged/海草等）→ 拒绝（移除后会流出液体）。
 *
 * 按世界版本缓存（性能关键）：
 * - BreakGuardWorld.revision 在同一版本内保证 getBlockState/isLoaded 稳定；守卫按 revision
 *   缓存方块读取结果、BlockState→方块的映射以及 (x,y,z) 的整次守卫结果；
 * - revision 变化时整体丢弃并新建缓存（只保留当前 revision，不跨版本复用旧世界结论，内存
 *   不随历史版本扩散）；
 * - 同一 revision 内相邻/重复目标复用已读方块，避免重复调用 world.getBlockState；
 * - 目标自身的未加载/液体检查在命中结果缓存之前每次照做（blockInfo.state 也参与），
 *   只有传入的 blockInfo 与目标自身都非液体时才复用洪水判定结果；
 * - 每个守卫实例（每个 worker / 主线程各一个 createLiquidBreakGuard）持有自己的缓存。
 *
 * liquid_risk 的默认 maxVisited 已改为不限制（显式传参才截断）；maxHorizontal=7、
 * maxUp=24 沿用其完整判定默认值。
 */
import type { BreakGuard, BreakGuardBlockInfo, BreakGuardWorld, BlockPos } from 'baritone-mf';
import { liquidKind } from './hazards.ts';
import { blockOpensLiquidRisk } from './liquid_risk.ts';

/** BlockState 中液体判定需要的结构（真实 baritone BlockState 满足）。 */
export interface GuardFluidState {
  isEmpty(): boolean;
  isWater?: () => boolean;
  isLava?: () => boolean;
}

/** 从 baritone BlockState 到 tinycraft 方块判定的最小结构适配。 */
export interface GuardBlockState {
  getName(): string;
  getBoundingBox(): string;
  getFluidState(): GuardFluidState;
  isWaterlogged?: () => boolean;
}

/** blockOpensLiquidRisk 需要的方块形状：name 供 hazards 表识别，boundingBox 供通行判定。 */
export interface GuardBlockLike {
  name: string;
  boundingBox: string;
  liquid: boolean;
}

/**
 * 把 baritone BlockState 转成 liquid_risk 使用的方块形状。
 *
 * 液体种类从 FluidState 读取：baritone 的 BlockState 对 water/lava 及含水方块
 * （waterlogged、seagrass、kelp 等）都给出非空流体；这些状态统一映射为规范液体名，
 * 让 liquidKind（只认 hazards 表名或带 water/lava 的 liquid 标记）返回正确种类。
 */
export function stateToBlock(state: GuardBlockState): GuardBlockLike {
  const boundingBox = state.getBoundingBox();
  if (state.isWaterlogged?.() === true) {
    return { name: 'water', boundingBox, liquid: true };
  }
  const fluid = state.getFluidState();
  if (!fluid.isEmpty()) {
    if (typeof fluid.isLava === 'function' && fluid.isLava()) {
      return { name: 'lava', boundingBox, liquid: true };
    }
    if (typeof fluid.isWater === 'function' && fluid.isWater()) {
      return { name: 'water', boundingBox, liquid: true };
    }
    // 未知流派生液体：保留原名并标记 liquid，交给 liquidKind 的名称兜底。
    return { name: state.getName(), boundingBox, liquid: true };
  }
  return { name: state.getName(), boundingBox, liquid: false };
}

function isFluidBlock(block: GuardBlockLike): boolean {
  return block.liquid || liquidKind(block) != null;
}

const XZ_RANGE = 67_108_864;
const XZ_OFFSET = 33_554_432;
type XZKey = number | string;

function xzKeyOf(x: number, z: number): XZKey {
  const ox = x + XZ_OFFSET;
  const oz = z + XZ_OFFSET;
  if (ox >= 0 && ox < XZ_RANGE && oz >= 0 && oz < XZ_RANGE) {
    return ox * XZ_RANGE + oz;
  }
  return `${x},${z}`;
}

/** 按世界版本缓存用的三维格存储（Map<xzKey, Map<y, T>>）；不存 undefined 值。 */
class CellStore<T> {
  private readonly cells = new Map<XZKey, Map<number, T>>();

  getByKey(xz: XZKey, y: number): T | undefined {
    const column = this.cells.get(xz);
    return column === undefined ? undefined : column.get(y);
  }

  setByKey(xz: XZKey, y: number, value: T): void {
    let column = this.cells.get(xz);
    if (column === undefined) {
      column = new Map();
      this.cells.set(xz, column);
    }
    column.set(y, value);
  }
}

/**
 * 创建液体破坏守卫：返回 true 表示允许破坏，false 表示拒绝（有液体风险或无法确认）。
 *
 * 搜索 worker 通过 registerBreakGuard 注册它；主线程通过 baritone 插件的 canBreak
 * 选项传入同一个实现。实例内部按 world.revision 缓存，revision 变化即整体失效。
 */
export function createLiquidBreakGuard(): BreakGuard {
  let cacheRevision: number = Number.NaN;
  let stateCache = new Map<GuardBlockState, GuardBlockLike>();
  let loadedCache = new Map<XZKey, boolean>();
  let blockCache = new CellStore<GuardBlockLike | null>();
  let resultCache = new CellStore<boolean>();

  const resetCachesFor = (revision: number): void => {
    cacheRevision = revision;
    stateCache = new Map();
    loadedCache = new Map();
    blockCache = new CellStore();
    resultCache = new CellStore();
  };

  return (position: BlockPos, blockInfo: BreakGuardBlockInfo, world: BreakGuardWorld): boolean => {
    try {
      const x = Math.floor(position.x);
      const y = Math.floor(position.y);
      const z = Math.floor(position.z);

      const rawRevision = (world as { revision?: unknown }).revision;
      // 缺少 revision 的世界无法证明版本稳定：不缓存（每次按新版本刷新）。
      const revision = typeof rawRevision === 'number' ? rawRevision : Number.NaN;
      if (!(revision === cacheRevision)) resetCachesFor(revision);

      const convert = (state: GuardBlockState): GuardBlockLike => {
        const cached = stateCache.get(state);
        if (cached !== undefined) return cached;
        const block = stateToBlock(state);
        stateCache.set(state, block);
        return block;
      };

      const loadedAt = (lx: number, lz: number): boolean => {
        const key = xzKeyOf(lx, lz);
        const cached = loadedCache.get(key);
        if (cached !== undefined) return cached;
        const value = Boolean(world.isLoaded(lx, lz));
        loadedCache.set(key, value);
        return value;
      };

      const readCell = (cx: number, cy: number, cz: number): GuardBlockLike | null => {
        const xz = xzKeyOf(cx, cz);
        const cached = blockCache.getByKey(xz, cy);
        if (cached !== undefined) return cached;
        let block: GuardBlockLike | null = null;
        try {
          if (loadedAt(cx, cz)) {
            const state = world.getBlockState(cx, cy, cz);
            if (state != null) block = convert(state);
          }
        } catch {
          // 单格读取异常按未知格处理（不猜测为空气/安全），缓存为 null 供本次与同版本内一致处理。
          block = null;
        }
        blockCache.setByKey(xz, cy, block);
        return block;
      };

      if (!loadedAt(x, z)) return false;
      const targetBlock = readCell(x, y, z);
      if (targetBlock == null) return false;
      if (isFluidBlock(targetBlock)) return false;
      if (blockInfo?.state != null && isFluidBlock(convert(blockInfo.state))) return false;

      const targetXZ = xzKeyOf(x, z);
      const cachedResult = resultCache.getByKey(targetXZ, y);
      if (cachedResult !== undefined) return cachedResult;

      let unknown = false;
      const blockAt = (bx: number, by: number, bz: number): GuardBlockLike | null => {
        const block = readCell(bx, by, bz);
        if (block === null) unknown = true;
        return block;
      };

      const risky = blockOpensLiquidRisk(blockAt, { x, y, z });
      const allowed = !risky && !unknown;
      resultCache.setByKey(targetXZ, y, allowed);
      return allowed;
    } catch {
      // 守卫必须失败关闭：任何异常都按不可破坏处理，绝不 fail-open。
      return false;
    }
  };
}
