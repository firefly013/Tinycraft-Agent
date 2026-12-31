/**
 * 上下文压缩策略与摘要生成。
 *
 * - 压缩阈值：COMPACT_*_TOKENS 显式给出时优先；未给出的按当前模型 contextWindow 推导
 *   （见 resolveCompactionSettings 的公式与推导约束），窗口缺失/过小时显式报错，绝不静默
 *   回退到与窗口无关的固定值导致压缩失效或阈值越界。COMPACT=off 关闭，on/空保持开启。
 * - 摘要由项目侧钩子生成：文本源保留完整工具结果与思考文本（不应用底层 2000 字符裁剪）；
 *   模型支持图片输入时把历史中的原始图片块完整附进摘要请求、让摘要模型看到像素
 *   （摘要输出本身仍是文本摘要）；模型不支持图片输入时拒绝压缩并报错，不用占位文本替代像素。
 * - 摘要输出上限由模型属性 maxTokens 直接给出，不按隐藏比例推导；maxTokens 非法时显式拒绝。
 * - 底层压缩钩子接口只能返回摘要或拒绝；抛错会被吞并回落到带截断的内置摘要器。
 *   因此摘要失败（出错、工具调用、空文本、撞输出上限）返回拒绝并记录错误，保持上下文原样。
 */
import type { CompactionReason, CompactionSettings, HookRegistration } from '@earendil-works/pi-durable';
import { CompactionTask, UsageDoc, hook } from '@earendil-works/pi-durable';
import type { UsageState } from '@earendil-works/pi-durable';
import type { ImageContent, Models, ModelThinkingLevel, Message, Usage } from '@earendil-works/pi-ai';

export interface CompactionEnv {
  readonly COMPACT?: string;
  readonly COMPACT_RESERVE_TOKENS?: string;
  readonly COMPACT_KEEP_RECENT_TOKENS?: string;
  readonly COMPACT_BACKGROUND_TOKENS?: string;
}

function compactEnabled(raw: string | undefined): boolean {
  const value = raw?.trim().toLowerCase() ?? '';
  if (value === '' || value === 'on') return true;
  if (value === 'off') return false;
  throw new RangeError(`COMPACT 只能是 on 或 off，收到 ${JSON.stringify(raw)}`);
}

function tokenEnv(name: keyof CompactionEnv, env: CompactionEnv): number | undefined {
  const raw = env[name];
  if (raw == null || raw.trim() === '') return undefined;
  const text = raw.trim();
  const value = Number(text);
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(value)) {
    throw new RangeError(`${name} 必须是非负整数，收到 ${JSON.stringify(raw)}`);
  }
  return value;
}

/**
 * 未显式配置时的阈值公式（全部由当前模型的 contextWindow 推导，不含与窗口无关的固定常量）：
 * - reserveTokens = floor(window / 8)：阻塞触发线为 7/8 窗口，留 1/8 给下一轮请求与摘要；
 * - keepRecentTokens = floor(3 × window / 4)：保留最近 3/4 窗口原文，比触发线低 1/8 窗口——
 *   压缩掉旧前缀后，保留的近期内容 + 摘要仍应落回触发线以内，不会因阈值离谱立刻反复压缩；
 * - backgroundTokens = floor(window / 8)：在 3/4 窗口处开始后台压缩（触发线前 1/8 窗口）。
 * 固定 16384/20000/32768 在 1000 token 窗口下会让 keepRecent 大于窗口，selectCut 永远无切点；
 * 若窗口小到推导结果不为正或不满足 keepRecent < 触发线，显式报错而不是回退越界阈值。
 */
function deriveWindowThresholds(contextWindow: number | null | undefined): {
  reserveTokens: number;
  keepRecentTokens: number;
  backgroundTokens: number;
} {
  if (typeof contextWindow !== 'number' || !Number.isSafeInteger(contextWindow) || contextWindow <= 0) {
    throw new RangeError(
      `无法推导压缩阈值：模型 contextWindow 缺失或非法（${String(contextWindow)}）；请显式设置 COMPACT_*_TOKENS 或检查模型配置`,
    );
  }
  const reserveTokens = Math.floor(contextWindow / 8);
  const keepRecentTokens = Math.floor((contextWindow * 3) / 4);
  const backgroundTokens = Math.floor(contextWindow / 8);
  const blocking = contextWindow - reserveTokens;
  if (reserveTokens < 1 || keepRecentTokens < 1 || keepRecentTokens >= blocking || backgroundTokens > blocking) {
    throw new RangeError(
      `上下文窗口过小（${contextWindow} tokens）：无法推导有效压缩阈值（reserve=${reserveTokens}，keepRecent=${keepRecentTokens}，background=${backgroundTokens}）；请显式设置 COMPACT_*_TOKENS 或增大窗口`,
    );
  }
  return { reserveTokens, keepRecentTokens, backgroundTokens };
}

/**
 * 解析压缩设置：COMPACT_*_TOKENS 显式覆盖优先；未给出的项按模型 contextWindow 推导。
 * 至少要有一项需要推导且 contextWindow 不可用时显式报错；三项都显式给出时不依赖窗口。
 */
export function resolveCompactionSettings(
  contextWindow: number | null | undefined,
  env: CompactionEnv = process.env,
): CompactionSettings {
  const enabled = compactEnabled(env.COMPACT);
  const explicitReserve = tokenEnv('COMPACT_RESERVE_TOKENS', env);
  const explicitKeep = tokenEnv('COMPACT_KEEP_RECENT_TOKENS', env);
  const explicitBackground = tokenEnv('COMPACT_BACKGROUND_TOKENS', env);
  if (!enabled) return { enabled: false };
  const needsWindow = explicitReserve === undefined || explicitKeep === undefined || explicitBackground === undefined;
  const derived = needsWindow ? deriveWindowThresholds(contextWindow) : null;
  return {
    enabled: true,
    reserveTokens: explicitReserve ?? derived!.reserveTokens,
    keepRecentTokens: explicitKeep ?? derived!.keepRecentTokens,
    backgroundTokens: explicitBackground ?? derived!.backgroundTokens,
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

export interface CompactionSource {
  /** 文本转录；图片位置写 `[Image #n: mime, N base64 chars]` 以便对应附带的原始图片块。 */
  text: string;
  /** 按标记序号排列的完整图片块（原始 base64 + mimeType），摘要请求原样附带，不做像素有损压缩。 */
  images: ImageContent[];
}

function imageBlock(part: { mimeType?: unknown; data?: unknown }): ImageContent {
  if (typeof part.mimeType !== 'string' || part.mimeType === '' || typeof part.data !== 'string' || part.data === '') {
    throw new Error('消息含格式非法的图片块（需要非空 mimeType 与 base64 data）');
  }
  return { type: 'image', data: part.data, mimeType: part.mimeType };
}

function contentText(content: unknown, images: ImageContent[]): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) throw new Error(`消息 content 格式非法：${typeof content}`);
  return content
    .flatMap((block) => {
      if (block == null || typeof block !== 'object') throw new Error('消息含非对象内容块');
      const part = block as { type?: unknown; text?: unknown; mimeType?: unknown; data?: unknown };
      if (part.type === 'text') {
        if (typeof part.text !== 'string') throw new Error('消息含格式非法的文本块');
        return [part.text];
      }
      if (part.type === 'image') {
        const image = imageBlock(part);
        images.push(image);
        return [`[Image #${images.length}: ${image.mimeType}, ${image.data.length} base64 chars]`];
      }
      throw new Error(`消息含未知内容块类型：${JSON.stringify(part.type)}`);
    })
    .join('\n');
}

/** 把消息上下文整理成摘要源：文本完整保留工具结果/思考，图片像素块按原顺序单独收集。 */
export function buildCompactionSource(messages: readonly Message[]): CompactionSource {
  const parts: string[] = [];
  const images: ImageContent[] = [];
  for (const message of messages) {
    if (message.role === 'user') {
      const text = contentText(message.content, images);
      if (text !== '') parts.push(`[User]: ${text}`);
    } else if (message.role === 'assistant') {
      if (!Array.isArray(message.content)) throw new Error('assistant 消息 content 应为数组');
      const blocks = message.content;
      for (const block of blocks) {
        const kind: unknown = (block as { type?: unknown }).type;
        if (kind !== 'thinking' && kind !== 'text' && kind !== 'toolCall') {
          throw new Error(`assistant 消息含未知内容块类型：${JSON.stringify(kind)}`);
        }
      }
      const thinking = blocks.flatMap((block) => {
        if (block.type !== 'thinking') return [];
        if (typeof block.thinking === 'string' && block.thinking !== '') return [block.thinking];
        return block.redacted === true ? ['[redacted thinking]'] : [];
      });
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
      if (thinking.length > 0) parts.push(`[Assistant thinking]: ${thinking.join('\n')}`);
      if (text.length > 0) parts.push(`[Assistant]: ${text.join('\n')}`);
      if (calls.length > 0) parts.push(`[Assistant tool calls]: ${calls.join('; ')}`);
    } else if (message.role === 'toolResult') {
      const text = contentText(message.content, images);
      if (text !== '') parts.push(`[Tool result]: ${text}`);
    }
  }
  return { text: parts.join('\n\n'), images };
}

/** 摘要源的文本投影（图片仅以标记出现；完整像素在 buildCompactionSource().images 里）。 */
export function serializeCompactionMessages(messages: readonly Message[]): string {
  return buildCompactionSource(messages).text;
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

export interface CompactionObservation {
  reason: CompactionReason;
  entriesReplaced: number;
  messagesSummarized: number;
  firstKept: number;
}

export interface CompactionSummaryOptions {
  models: Models;
  model: { provider: string; modelId: string };
  thinkingLevel?: ModelThinkingLevel;
  onError?: (error: Error) => void;
  /** 仅当钩子成功产出摘要、真正发生压缩时调用（用于翻请求日志页与记 compact.info）。 */
  onCompact?: (observation: CompactionObservation) => void;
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
      try {
        const model = api.models.getModel(options.model.provider, options.model.modelId);
        if (model === undefined) {
          report(new Error(`压缩摘要失败：找不到模型 ${options.model.provider}/${options.model.modelId}`));
          return { kind: 'decline' as const };
        }
        if (typeof model.maxTokens !== 'number' || !Number.isSafeInteger(model.maxTokens) || model.maxTokens <= 0) {
          report(
            new Error(
              `压缩摘要失败：模型 ${model.provider}/${model.id} 的 maxTokens 非法（${String(model.maxTokens)}）`,
            ),
          );
          return { kind: 'decline' as const };
        }
        const source = buildCompactionSource(compaction.messages);
        const supportsImages = Array.isArray(model.input) && model.input.includes('image');
        if (source.images.length > 0 && !supportsImages) {
          report(
            new Error(
              `压缩摘要失败：历史含 ${source.images.length} 个图片块，但模型 ${model.provider}/${model.id} 不支持图片输入；拒绝丢弃图片像素的压缩`,
            ),
          );
          return { kind: 'decline' as const };
        }
        const promptText = summaryPrompt(source.text, compaction.instructions);
        const userContent: Array<{ type: 'text'; text: string } | ImageContent> =
          source.images.length === 0
            ? [{ type: 'text', text: promptText }]
            : [{ type: 'text', text: promptText }, ...source.images];
        const now = Date.now();
        const runtime = api as unknown as HookRuntimeExtras;
        const message = await api.models.completeSimple(
          model,
          {
            messages: [
              { role: 'system', content: SUMMARIZATION_SYSTEM_PROMPT, timestamp: now },
              { role: 'user', content: userContent, timestamp: now },
            ],
          },
          {
            maxTokens: model.maxTokens,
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
        if (options.onCompact != null) {
          try {
            options.onCompact({
              reason: compaction.reason,
              entriesReplaced: compaction.entries.length,
              messagesSummarized: compaction.messages.length,
              firstKept: compaction.firstKept,
            });
          } catch (error: unknown) {
            report(new Error(`压缩日志回调失败：${error instanceof Error ? error.message : String(error)}`));
          }
        }
        return { kind: 'summary' as const, summary: text };
      } catch (error: unknown) {
        report(new Error(`压缩摘要失败：${error instanceof Error ? error.message : String(error)}`));
        return { kind: 'decline' as const };
      }
    },
  });
}
