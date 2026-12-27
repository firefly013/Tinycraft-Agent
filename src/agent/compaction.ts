/**
 * 上下文压缩策略与摘要生成。
 *
 * - 压缩策略按模型上下文窗口推导：小窗口保底，大窗口按比例留出摘要与近期历史空间。
 * - 摘要由项目侧钩子生成：序列化时保留完整工具结果（不应用底层 2000 字符裁剪），
 *   思考与图片块不进摘要源。
 * - 底层压缩钩子接口只能返回摘要或拒绝；抛错会被吞并回落到带截断的内置摘要器。
 *   因此摘要失败（出错、工具调用、空文本、撞输出上限）返回拒绝并记录错误，保持上下文原样。
 */
import type { CompactionSettings, HookRegistration } from '@earendil-works/pi-durable';
import { CompactionTask, UsageDoc, hook } from '@earendil-works/pi-durable';
import type { UsageState } from '@earendil-works/pi-durable';
import type { Models, ModelThinkingLevel, Message, Usage } from '@earendil-works/pi-ai';

export interface CompactionEnv {
  readonly COMPACT?: string;
  readonly COMPACT_RESERVE_TOKENS?: string;
  readonly COMPACT_KEEP_RECENT_TOKENS?: string;
  readonly COMPACT_BACKGROUND_TOKENS?: string;
}

const MIN_RESERVE_TOKENS = 4_096;
const MIN_KEEP_RECENT_TOKENS = 8_000;
const RESERVE_FRACTION = 0.08;
const KEEP_RECENT_FRACTION = 0.1;

function numEnv(name: keyof CompactionEnv, fallback: number, env: CompactionEnv): number {
  const raw = env[name];
  if (raw == null || raw.trim() === '') return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}

/** 按模型上下文窗口推导压缩设置；环境变量优先覆盖，COMPACT=off 直接关闭。 */
export function resolveCompactionSettings(
  contextWindow: number | null | undefined,
  env: CompactionEnv = process.env,
): CompactionSettings {
  if (env.COMPACT === 'off') return { enabled: false };
  const window =
    typeof contextWindow === 'number' && Number.isFinite(contextWindow) && contextWindow > 0
      ? Math.floor(contextWindow)
      : 0;
  const reserveDefault =
    window > 0 ? Math.max(MIN_RESERVE_TOKENS, Math.floor(window * RESERVE_FRACTION)) : MIN_RESERVE_TOKENS;
  const keepDefault =
    window > 0 ? Math.max(MIN_KEEP_RECENT_TOKENS, Math.floor(window * KEEP_RECENT_FRACTION)) : MIN_KEEP_RECENT_TOKENS;
  return {
    enabled: true,
    reserveTokens: numEnv('COMPACT_RESERVE_TOKENS', reserveDefault, env),
    keepRecentTokens: numEnv('COMPACT_KEEP_RECENT_TOKENS', keepDefault, env),
    backgroundTokens: numEnv('COMPACT_BACKGROUND_TOKENS', 0, env),
  };
}

const SUMMARIZATION_SYSTEM_PROMPT = `You are a context summarization assistant. Your task is to read a conversation between a user and an AI assistant, then produce a structured summary following the exact format specified.

Do NOT continue the conversation. Do NOT respond to any questions in the conversation. ONLY output the structured summary.`;

const SUMMARIZATION_PROMPT = `The messages above are a conversation to summarize. Create a structured context checkpoint summary that another LLM will use to continue the work. If the conversation starts with an earlier summary, preserve its information and fold the newer messages into it.

Use this EXACT format:

## Goal
[What is the user trying to accomplish? Can be multiple items if the session covers different tasks.]

## Constraints & Preferences
- [Any constraints, preferences, or requirements mentioned by user]
- [Or "(none)" if none were mentioned]

## Progress
### Done
- [x] [Completed tasks/changes]

### In Progress
- [ ] [Current work]

### Blocked
- [Issues preventing progress, if any]

## Key Decisions
- **[Decision]**: [Brief rationale]

## Next Steps
1. [Ordered list of what should happen next]

## Critical Context
- [Any data, examples, or references needed to continue]
- [Or "(none)" if not applicable]

Keep each section concise. Preserve exact file paths, function names, and error messages.`;

function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .flatMap((block) => {
      if (block == null || typeof block !== 'object') return [];
      const part = block as { type?: unknown; text?: unknown };
      return part.type === 'text' && typeof part.text === 'string' ? [part.text] : [];
    })
    .join('\n');
}

/** 把消息上下文序列化成摘要输入；完整保留工具结果，省略思考与图片块。 */
export function serializeCompactionMessages(messages: readonly Message[]): string {
  const parts: string[] = [];
  for (const message of messages) {
    if (message.role === 'user') {
      const text = contentText(message.content);
      if (text !== '') parts.push(`[User]: ${text}`);
    } else if (message.role === 'assistant') {
      const blocks = Array.isArray(message.content) ? message.content : [];
      const text = blocks.flatMap((block) =>
        block.type === 'text' && typeof block.text === 'string' ? [block.text] : [],
      );
      const calls = blocks.flatMap((block) =>
        block.type === 'toolCall'
          ? [
              `${block.name}(${Object.entries(block.arguments ?? {})
                .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
                .join(', ')})`,
            ]
          : [],
      );
      if (text.length > 0) parts.push(`[Assistant]: ${text.join('\n')}`);
      if (calls.length > 0) parts.push(`[Assistant tool calls]: ${calls.join('; ')}`);
    } else if (message.role === 'toolResult') {
      const text = contentText(message.content);
      if (text !== '') parts.push(`[Tool result]: ${text}`);
    }
  }
  return parts.join('\n\n');
}

function summaryPrompt(serialized: string, instructions?: string): string {
  const focus = instructions === undefined ? '' : `\n\nAdditional focus: ${instructions}`;
  return `<conversation>\n${serialized}\n</conversation>\n\n${SUMMARIZATION_PROMPT}${focus}`;
}

function summaryText(message: {
  stopReason?: string;
  content: readonly { type: string; text?: string }[];
}): string | undefined {
  if (message.stopReason !== 'stop' || message.content.some((block) => block.type === 'toolCall')) return undefined;
  const text = message.content
    .flatMap((block) => (block.type === 'text' && typeof block.text === 'string' ? [block.text] : []))
    .join('\n')
    .trim();
  return text === '' ? undefined : text;
}

interface UsageTx {
  doc(token: typeof UsageDoc, conversationId: number): Promise<UsageState>;
}

interface HookRuntimeExtras {
  signal?: AbortSignal;
  commit?: (change: (tx: UsageTx) => void | Promise<void>, context: unknown) => Promise<void>;
}

function addUsage(total: Usage, usage: Usage): void {
  for (const key of ['input', 'output', 'cacheRead', 'cacheWrite', 'totalTokens'] as const) {
    total[key] += usage[key] ?? 0;
  }
  if (usage.cacheWrite1h !== undefined) total.cacheWrite1h = (total.cacheWrite1h ?? 0) + usage.cacheWrite1h;
  if (usage.reasoning !== undefined) total.reasoning = (total.reasoning ?? 0) + usage.reasoning;
  for (const key of ['input', 'output', 'cacheRead', 'cacheWrite', 'total'] as const) {
    total.cost[key] += usage.cost?.[key] ?? 0;
  }
}

async function recordSummaryUsage(
  api: unknown,
  context: unknown,
  key: string,
  usage: Usage | undefined,
): Promise<void> {
  if (usage == null) return;
  const runtime = api as HookRuntimeExtras & { conversationId?: number };
  if (typeof runtime.commit !== 'function' || typeof runtime.conversationId !== 'number') return;
  try {
    await runtime.commit(async (tx) => {
      const state = await tx.doc(UsageDoc, runtime.conversationId as number);
      const existing = Object.hasOwn(state.models, key) ? state.models[key] : undefined;
      if (existing === undefined) state.models[key] = JSON.parse(JSON.stringify(usage)) as Usage;
      else addUsage(existing, usage);
    }, context);
  } catch {
    // 用量账本是旁路：记录失败不能反过来拖垮压缩或让钩子抛错回落到截断摘要器。
  }
}

export interface CompactionSummaryOptions {
  models: Models;
  model: { provider: string; modelId: string };
  thinkingLevel?: ModelThinkingLevel;
  reserveTokens: number;
  onError?: (error: Error) => void;
}

/** 构建压缩摘要钩子：完整序列化历史、调用模型生成摘要；失败返回拒绝并上报。 */
export function createCompactionSummaryHook(options: CompactionSummaryOptions): HookRegistration {
  const report = (error: Error): void => {
    try {
      if (options.onError != null) options.onError(error);
      else console.error('[压缩]', error.message);
    } catch {
      // 上报失败也不能让钩子抛错：依赖会吞掉钩子错误并回落到带截断的内置摘要器。
    }
  };
  return hook(CompactionTask, {
    beforeCompact: async (compaction, api, context) => {
      const model = api.models.getModel(options.model.provider, options.model.modelId);
      if (model === undefined) {
        report(new Error(`压缩摘要失败：找不到模型 ${options.model.provider}/${options.model.modelId}`));
        return { kind: 'decline' as const };
      }
      const maxTokens = Math.min(
        Math.floor(0.8 * options.reserveTokens),
        model.maxTokens > 0 ? model.maxTokens : Infinity,
      );
      const now = Date.now();
      const runtime = api as unknown as HookRuntimeExtras;
      try {
        const message = await api.models.completeSimple(
          model,
          {
            messages: [
              { role: 'system', content: SUMMARIZATION_SYSTEM_PROMPT, timestamp: now },
              {
                role: 'user',
                content: [
                  {
                    type: 'text',
                    text: summaryPrompt(serializeCompactionMessages(compaction.messages), compaction.instructions),
                  },
                ],
                timestamp: now,
              },
            ],
          },
          {
            maxTokens,
            cacheRetention: 'none',
            ...(runtime.signal == null ? {} : { signal: runtime.signal }),
            ...(options.thinkingLevel == null || options.thinkingLevel === 'off'
              ? {}
              : { reasoning: options.thinkingLevel }),
          },
        );
        await recordSummaryUsage(api, context, `${model.provider}/${model.id}`, message.usage);
        if (message.stopReason === 'length') {
          report(new Error('压缩摘要失败：摘要达到输出 token 上限，内容不完整'));
          return { kind: 'decline' as const };
        }
        if (message.stopReason === 'error' || message.stopReason === 'aborted') {
          report(new Error(`压缩摘要失败：${message.errorMessage ?? message.stopReason}`));
          return { kind: 'decline' as const };
        }
        if (message.content.some((block) => block.type === 'toolCall')) {
          report(new Error('压缩摘要失败：摘要模型尝试调用工具'));
          return { kind: 'decline' as const };
        }
        const text = summaryText(message);
        if (text === undefined) {
          report(new Error('压缩摘要失败：模型没有返回非空文本摘要'));
          return { kind: 'decline' as const };
        }
        return { kind: 'summary' as const, summary: text };
      } catch (error: unknown) {
        report(new Error(`压缩摘要失败：${error instanceof Error ? error.message : String(error)}`));
        return { kind: 'decline' as const };
      }
    },
  });
}
