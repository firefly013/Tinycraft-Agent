/**
 * 运行时武器上下文：重锤下落高度跟踪。
 *
 * mineflayer 不暴露原版 Entity.fallDistance；这里按 physicsTick 的真实位置差累计下行位移，
 * 规则与 1.21.4 Entity.checkFallDamage 一致：未着地且本 tick 向下移动时落下距离累加，
 * 着地/入水/入岩浆时清零（只累加下落，不因上行递减）。实体若自带有限 fallDistance 读数
 * （测试/未来 mineflayer 暴露）直接采用；着地标志缺失时只把真实下行位置差当作下落证据
 * （与 MLG 下落证据同口径）；位置完全读不到时上下文不带 fallDistance（未知，不编造 0）。
 *
 * 三叉戟投掷不是身体动作（attack 只走 mineflayer-pvp 近战，没有投掷三叉戟路径），所以运行时
 * 上下文不提供 thrown；WeaponAttackContext.thrown 只由显式投掷伤害计算传入。
 */
import { finitePosition } from '../shared/live_state.ts';
import type { WeaponAttackContext } from './combat_math.ts';

interface FallEntityLike {
  position?: unknown;
  onGround?: unknown;
  isInWater?: unknown;
  isInLava?: unknown;
  fallDistance?: unknown;
}

export class FallDistanceTracker {
  private fallDistance: number | null = null;
  private lastY: number | null = null;

  /** 每个 physicsTick 调用；读不到位置/着地状态时置为未知（context 不传 fallDistance）。 */
  update(entity: unknown): void {
    const record =
      entity != null && typeof entity === 'object' && !Array.isArray(entity) ? (entity as FallEntityLike) : null;
    const position = finitePosition(record?.position);
    if (position == null) {
      this.fallDistance = null;
      this.lastY = null;
      return;
    }
    const exposed = record?.fallDistance;
    if (typeof exposed === 'number' && Number.isFinite(exposed) && exposed >= 0) {
      this.fallDistance = exposed;
      this.lastY = position.y;
      return;
    }
    const onGround = typeof record?.onGround === 'boolean' ? record.onGround : null;
    const inFluid = record?.isInWater === true || record?.isInLava === true;
    if (inFluid || onGround === true) {
      this.fallDistance = 0;
      this.lastY = position.y;
      return;
    }
    if (onGround == null) {
      // 着地标志缺失：只在真实向下位移出现时累计下落证据；没有位移时保持未知。
      if (this.lastY != null && position.y < this.lastY) {
        this.fallDistance = (this.fallDistance ?? 0) + (this.lastY - position.y);
      }
      this.lastY = position.y;
      return;
    }
    if (this.fallDistance == null) this.fallDistance = 0;
    if (this.lastY != null) {
      const drop = this.lastY - position.y;
      if (drop > 0) this.fallDistance += drop;
    }
    this.lastY = position.y;
  }

  /** 当前已知下落高度；未知时返回空上下文（不传 fallDistance）。 */
  context(): WeaponAttackContext {
    return this.fallDistance == null ? {} : { fallDistance: this.fallDistance };
  }
}
