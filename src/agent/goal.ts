/**
 * 单一目标：存在会话文档里，重启不丢。
 *
 * 目标是模型写给自己的持久意图，也是每轮快照的一部分——所以它必须落盘，
 * 不能只是进程内存。
 */
import { defineDoc } from '@earendil-works/pi-durable';

/** 会话级目标文档；`fork: 'initial'` 让新会话从空目标开始，`latest` 保留最近值。 */
export const GoalDoc = defineDoc<{ goal: string | null }>({
  kind: 'baseline.goal',
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'initial',
  initial: () => ({ goal: null }),
  checkpointWhen: () => false,
});

/**
 * 启动时发的第一条用户消息。
 *
 * 会话历史持久化：重启时完整初始目标已经在历史里，再注入一遍只会堆重复文本；
 * 有历史时只发短唤醒（或回滚通知本身），没有历史才写完整目标。
 */
export function startupKickoff(input: {
  initMessage: string;
  resumed: boolean;
  rollbackNotice?: string | null;
}): string {
  const notice = input.rollbackNotice ?? '';
  if (!input.resumed) {
    return [notice, input.initMessage].filter((part) => part !== '').join('\n\n');
  }
  return notice !== '' ? notice : '继续当前目标。';
}
