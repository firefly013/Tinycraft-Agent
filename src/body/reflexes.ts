/**
 * 反射表：优先级与匹配的事件类型。
 *
 * 优先级必须唯一（谁先跑要说得清）；执行体住在身体里（`body.reflex(name)`）。
 * 这张表是单一真源：装配层、身体、门禁测试都读它——包括名字常量，
 * 别在别处再写一遍字符串。
 */
import type { ReflexSpec } from '../core/reflex.ts';

export const MLG_REFLEX = 'mlg';
export const FLEE_REFLEX = 'flee';
export const COMBAT_REFLEX = 'combat';
export const EAT_REFLEX = 'eat';
export const HUNT_REFLEX = 'hunt';
export const PICKUP_REFLEX = 'pickup';

/**
 * 全部反射（按优先级从高到低）；装配层直接把它交给 Runner。
 *
 * `types` 是**主体名**（与条件监测器的条件名一致）：反射只被 `phase='enter'`
 * 触发，方向不进匹配键（`src/core/reflex.ts` 的 selectReflex 先判 phase）。
 */
export const REFLEXES: readonly ReflexSpec[] = [
  // 落地垫：最高优先级——摔死不能等，也不让位给模型动作；可由脚本显式声明负责（禁用自动落地垫）。
  // 触发条件是"正在快速下落 + 落点够高 + 背包有可用垫具"，由身体每 tick 检测。
  { name: MLG_REFLEX, priority: 40, interruptible: false, overridable: true, types: ['mlg'] },
  // 打不过：不是"提醒模型"，是身体真的撤；安全撤退模块按安全间距选真实干点并逐个受控行走。
  { name: FLEE_REFLEX, priority: 35, interruptible: true, overridable: true, types: ['flee'] },
  // 战斗：只在身体扫描判定"该动手"时收到 combat enter（L5 静默），所以优先级不高。
  { name: COMBAT_REFLEX, priority: 30, interruptible: true, overridable: true, types: ['combat'] },
  // 进食：饱食低于自然回血门槛（18）开始吃，吃到满 20。优先级低于战斗——打架时抢身体只会被伤害打断，没意义。
  { name: EAT_REFLEX, priority: 20, interruptible: true, overridable: true, types: ['eat'] },
  // 狩猎：威胁集合为空时才武装，只打同层食物动物补充食物。优先级低于进食（狩猎途中变饿可被抢占）、
  // 高于拾取；出现敌对威胁时由战斗/逃跑按优先级抢占。
  { name: HUNT_REFLEX, priority: 15, interruptible: true, overridable: true, types: ['hunt'] },
  // 拾取：最低优先级，身体空闲时才由扫描触发；可被任何反射抢占，
  // 且 `yieldToModel`——模型一发动作它就让位（它只是模型思考时的填充活动）。
  { name: PICKUP_REFLEX, priority: 10, interruptible: true, yieldToModel: true, overridable: true, types: ['pickup'] },
];
