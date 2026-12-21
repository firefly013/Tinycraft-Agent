/**
 * IntakeDeps ↔ pi-durable 会话。
 *
 *   write → 被动写入一条模型可见事件记录（等待落盘完成），不启动运行。
 *   wake  → 用框架的“继续运行”原语启动一次不带新用户消息的运行；会话忙时等待空闲。
 *   abort → 打断当前 run。
 */
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { ConversationBusy } from '@earendil-works/pi-durable';
import type { Conversation, SubmissionRecord } from '@earendil-works/pi-durable';
import type { IntakeDeps, WakeAttempt } from '../core/intake.ts';

export const EVENT_ENTRY_KIND = 'mc.event';

export interface BridgeHooks {
  /** 投递出错（写失败、提交失败）：不要静默吞掉。 */
  onError?: (error: unknown) => void;
}

function isBusy(error: unknown): boolean {
  if (error instanceof ConversationBusy) return true;
  return error instanceof Error && error.name === 'ConversationBusy';
}

function settledStatus(record: SubmissionRecord): 'done' | 'aborted' | 'failed' {
  if (record.status === 'done') return 'done';
  if (record.status === 'unanswered' && record.reason === 'aborted') return 'aborted';
  return 'failed';
}

/** 把控制面的投递出口接到一个 pi-durable 会话上。 */
export function createIntakeDeps(conversation: Conversation, hooks: BridgeHooks = {}): IntakeDeps {
  const context = BACKGROUND_CONTEXT;
  return {
    write: async (_events, text) => {
      await conversation.submit(
        {
          type: 'write',
          entry: {
            kind: EVENT_ENTRY_KIND,
            data: { text },
            model: [{ role: 'user', content: text, timestamp: Date.now() }],
          },
        },
        context,
      );
      // 只等受理：会话忙时写入排队在 inbox，后续 continue 的边界会按顺序把它放进上下文；
      // 等待放置会堵死投递泵，运行被中止后可能永远等不到边界。
    },
    wake: async (): Promise<WakeAttempt> => {
      let submission;
      try {
        submission = await conversation.submit({ type: 'continue' }, context);
      } catch (error: unknown) {
        if (isBusy(error)) {
          const settled = conversation.waitForIdle(context).then(
            () => 'idle' as const,
            () => 'failed' as const,
          );
          return { started: false, settled };
        }
        throw error;
      }
      const settled = submission.wait(context).then(
        (record) => settledStatus(record),
        () => 'failed' as const,
      );
      return { started: true, settled };
    },
    abort: async () => {
      await conversation.abort(context);
    },
    ...(hooks.onError == null ? {} : { onError: hooks.onError }),
  };
}
