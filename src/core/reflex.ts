/**
 * 反射层：只排"谁先跑"，不裁决"该不该"。
 *
 * 过滤器在前（类型匹配），排序在后（priority）；抢不抢得动由 Runner 按
 * `interruptible` 与 `priority` 决定——这一层不持有运行时状态。
 */
import type { EventPhase } from './events.ts';

export interface ReflexSpec {
  name: string;
  /** 越大越先。 */
  priority: number;
  /** 能不能被更高优先级抢走。 */
  interruptible: boolean;
  /**
   * 模型动作可以抢它。
   *
   * 只给"身体空闲时的填充活动"开（拾取）；安全反射（战斗/进食）不许开——
   * 模型一个 goTo 把它踩掉，是安全问题。
   */
  yieldToModel?: boolean;
  /** 模型脚本能不能在作用域内声明自己负责这条反射；缺省 false。落地垫这类安全底线必须 false。 */
  overridable?: boolean;
  types: readonly string[];
}

export interface ActiveReflex {
  name: string;
  priority: number;
}

export type ReflexVerdict =
  | { kind: 'run'; spec: ReflexSpec }
  /** 例行不触发：不是 enter、或没有反射接这个类型。事件照常投递，无需观测。 */
  | { kind: 'ignore'; reason: string }
  /** 有反射接这个类型，但这次没让它跑：已在跑、或让给更高优先级的反射。观测点：装配层落日志。 */
  | { kind: 'blocked'; spec: ReflexSpec; reason: string };

/**
 * 事件 → 该跑哪个反射。`active` 是当前占着身体的反射。
 *
 * **只有 `phase === 'enter'` 触发反射**：enter/exit 合并成主体名后 type 相同，
 * exit 再匹配一次就是重复触发缺陷。exit/point 照常进投递，只写记录。
 *
 * `blocked` 与 `ignore` 分开：ignore 是"这个事件本来就不归反射管"，
 * blocked 是"归反射管、但它这次跑不了"——后者是反射触发频率的观测盲区
 * （武装了却总是被占着），装配层要把它落进日志。
 */
export function selectReflex(
  specs: readonly ReflexSpec[],
  event: { type: string; phase: EventPhase },
  active: ActiveReflex | null,
): ReflexVerdict {
  if (event.phase !== 'enter') return { kind: 'ignore', reason: 'exit/point 不触发反射' };
  let top: ReflexSpec | null = null;
  for (const spec of specs) {
    if (!spec.types.includes(event.type)) continue;
    if (top == null || spec.priority > top.priority) top = spec;
  }
  if (top == null) return { kind: 'ignore', reason: `没有反射接 ${event.type}` };
  if (active == null) return { kind: 'run', spec: top };
  if (active.name === top.name) return { kind: 'blocked', spec: top, reason: `${top.name} 已经在跑` };
  if (top.priority > active.priority) return { kind: 'run', spec: top };
  return { kind: 'blocked', spec: top, reason: `${top.name}(${top.priority}) 让给 ${active.name}(${active.priority})` };
}

/** 优先级与名字都必须唯一：重复了说明"谁先""谁结束"已经说不清。 */
export function assertUniquePriorities(specs: readonly ReflexSpec[]): void {
  const byPriority = new Map<number, string>();
  const names = new Set<string>();
  for (const spec of specs) {
    const other = byPriority.get(spec.priority);
    if (other != null) throw new Error(`反射优先级重复：${other} 与 ${spec.name} 都是 ${spec.priority}`);
    byPriority.set(spec.priority, spec.name);
    if (names.has(spec.name)) throw new Error(`反射名字重复：${spec.name}`);
    names.add(spec.name);
  }
}
