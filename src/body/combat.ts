/**
 * 战力评估：纯函数。把"我"和"眼前的怪"折算成两条时间线，给出 打 / 跑 / 不管。
 *
 *   ttk  我杀光它们要几秒 = Σ敌血 / 我对目标的实际 DPS
 *   ttd  它们杀我要几秒 = 我的有效生命 / 它们打到我身上的实际 DPS
 *
 * 数值全部来自 combat_math 的原版装备/附魔/护甲/效果模型：
 * - 我的每击伤害按武器属性、攻击方附魔（锋利/亡灵杀手/破甲等）、重锤下落/三叉戟投掷上下文
 *   与目标类型计算，再经目标护甲/韧性/保护附魔减伤；
 * - 敌方来袭威胁按该生物全部适用攻击方式逐项计算：每个模式用其 damageType 对应的标签族与
 *   绕过标签（双标签如 fireball、#bypasses_armor、#bypasses_enchantments）经我的护甲/韧性/
 *   保护附魔与抗性提升减伤后取最大有效 DPS（最坏情况），不再只看主攻击；
 * - 判决是 `ttd > margin × ttk`。它等价于比较"战力值"，但拆开之后每一项都有
 *   物理意义，回执里能逐项写清楚。
 *
 * 边界：苦力怕（爆炸是二值事件）、血太少 —— 一律跑，不赌。
 */
import {
  MOB_HURT_COOLDOWN_SEC,
  damageAfterArmor,
  effectiveAttackDamage,
  mobArmorProfile,
  totalCombatHealth,
  type CombatSelf,
} from './combat_math.ts';
import type { MobSighting } from './threat.ts';

/** 打到多稳才上：ttd 至少是 ttk 的 1.5 倍。 */
const SAFETY_MARGIN = 1.5;

export interface CombatPlan {
  action: 'engage' | 'flee' | 'ignore';
  /** 我杀光它们要几秒。 */
  ttk: number;
  /** 它们杀我要几秒。 */
  ttd: number;
  reason: string;
}

/**
 * 对一组目标的预计清怪时间：逐目标按真实武器附魔与目标护甲算每击伤害，
 * 再用原版受击无敌帧（0.5s）折算总 DPS 上限；多目标可轮流攻击绕过单目标上限。
 */
function timeToKill(self: CombatSelf, mobs: readonly MobSighting[]): number {
  if (mobs.length === 0) return 0;
  const damages = mobs.map((mob) =>
    damageAfterArmor(
      effectiveAttackDamage(self.weapon, mob.name, self.effects),
      mobArmorProfile(mob),
      undefined,
      'generic',
      self.weapon,
    ),
  );
  const totalDamage = damages.reduce((sum, damage) => sum + damage, 0);
  const averageDamage = totalDamage / damages.length;
  const attackSpeed = Math.max(0, self.weapon?.attackSpeed ?? 4);
  const rawDps = averageDamage * attackSpeed;
  const cooldownCap = totalDamage / MOB_HURT_COOLDOWN_SEC;
  const dps = Math.min(rawDps, cooldownCap);
  if (!(dps > 0)) return Number.POSITIVE_INFINITY;
  const totalHp = mobs.reduce((sum, mob) => sum + Math.max(0, mob.hp), 0);
  return totalHp / dps;
}

/**
 * `mobs` 是统一威胁扫描/追踪的结果（含原版视线宽限）。只有敌对目标参与战斗评估：
 * 没有敌对目标一律 ignore——食物动物归狩猎执行体（不还手，打猎不做战力比较），
 * 战斗评估不再为它们接管身体。
 */
export function assessCombat(self: CombatSelf, mobs: readonly MobSighting[]): CombatPlan {
  const hostiles = mobs.filter((mob) => mob.kind !== 'food');
  if (hostiles.length === 0) {
    return { action: 'ignore', ttk: 0, ttd: Number.POSITIVE_INFINITY, reason: '眼前没有会主动打我的怪' };
  }

  if (hostiles.some((mob) => mob.explosive)) {
    return { action: 'flee', ttk: 0, ttd: 0, reason: '苦力怕会炸，不能拼' };
  }
  if (self.health <= 6) {
    // “先撤”不进 reason：撤退是 wrapper（“开撤：…”）表达的动作，理由只带事实。
    return { action: 'flee', ttk: 0, ttd: 0, reason: `自己只有 ${Math.round(self.health)} 血` };
  }

  const ttk = timeToKill(self, hostiles);
  const incomingDps = hostiles.reduce((sum, mob) => {
    let worstDps = 0;
    for (const attack of mob.attacks) {
      if (!(attack.intervalSec > 0)) continue;
      const hit = damageAfterArmor(attack.damage, self.armor, self.effects, attack.damageType);
      worstDps = Math.max(worstDps, hit / attack.intervalSec);
    }
    return sum + worstDps;
  }, 0);
  const ttd = incomingDps <= 0 ? Number.POSITIVE_INFINITY : totalCombatHealth(self) / incomingDps;

  const round = (value: number): number => (Number.isFinite(value) ? Math.round(value * 10) / 10 : value);
  const describe = `${hostiles.length} 只怪：我杀光要 ${round(ttk)}s，它们杀我要 ${round(ttd)}s`;

  if (ttd > ttk * SAFETY_MARGIN) return { action: 'engage', ttk, ttd, reason: describe };
  return { action: 'flee', ttk, ttd, reason: `${describe}，不划算` };
}
