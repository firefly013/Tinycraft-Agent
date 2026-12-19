/**
 * 事件词表。
 *
 * 等级只回答"要用多大力气把模型叫来看一眼"，不决定谁来处理：
 *   2 只记录 / 3 唤醒 / 4 打断请求并唤醒 / 5 打断动作与请求、交给反射层、不唤醒。
 *
 * 等级 5 的定义里**没有**"重新叫醒模型"这一条。
 */

export const LEVEL = Object.freeze({
  UNUSED: 1,
  STATE: 2,
  WAKE: 3,
  PREEMPT: 4,
  EMERGENCY: 5,
} as const);

export type Level = 2 | 3 | 4 | 5;

/** 等级 1 是保留空位：任何一条 1 都是协议错误，不是"更弱的记账档"。 */
export function isValidLevel(value: number): value is Level {
  return Number.isInteger(value) && value >= LEVEL.STATE && value <= LEVEL.EMERGENCY;
}

export type Kind = 'User' | 'World' | 'Tool' | 'Model';

/**
 * 事件形态：持续状态成对发 `enter`/`exit`（共享同一 `key`），瞬时事件只发 `point`。
 * 方向只在这里有一个真源：消费方（反射匹配、batchText 前缀、落盘）都读 `phase`，
 * 不把方向写进 `type` 字符串。
 */
export type EventPhase = 'point' | 'enter' | 'exit';

/** 一条事件。`type` 是处理的匹配键，也是两侧唯一的共同词汇。 */
export interface LogEvent {
  type: string;
  /** 形态：point 瞬时 / enter 状态开始 / exit 状态结束。 */
  phase: EventPhase;
  /** 状态实例标识（多实例条件如每个玩家一对）；缺省用 type。point 事件不带。 */
  key?: string;
  kind: Kind;
  level: Level;
  /** 原始载荷：坐标、数量这类结构化信息不改写。 */
  payload: unknown;
  /** 给模型看的文本。 */
  text: string;
  /**
   * 只用于内部触发（例如交给反射层）：不唤醒模型，但会作为记录写进上下文，
   * 下一次请求能看到。模型无感的自动行为靠它：事件照常参与匹配，也不触发新一轮。
   */
  silent?: boolean;
  /** 发生时刻（毫秒）。 */
  ts: number;
}

/**
 * 一批事件给模型看的正文：一条一段。
 *
 * enter/exit 的统一前缀在这里加一次：同一个条件的开始/结束文本只描述状态本身，
 * 各发射点不再各写一套进行时/完成时。point 不加前缀。
 */
export function batchText(events: readonly LogEvent[]): string {
  return events
    .map((event) => {
      if (event.phase === 'enter') return `[开始] ${event.text}`;
      if (event.phase === 'exit') return `[结束] ${event.text}`;
      return event.text;
    })
    .join('\n\n');
}
