/**
 * 装配：storage + models + 扩展 → 一个可驱动的会话。
 *
 * 主模型与建筑子模型都使用 SQLite；MemoryStorage 只留给测试或临时会话。
 */
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { Harness, createRegistry, defineExtension } from '@earendil-works/pi-durable';
import type { CompactionSettings } from '@earendil-works/pi-durable';
import type {
  Conversation,
  HarnessOptions,
  HookRegistration,
  ModelRef,
  PromptSection,
  Storage,
  ToolRegistration,
} from '@earendil-works/pi-durable';
import type { ModelThinkingLevel, Models } from '@earendil-works/pi-ai';
import { createCompactionSummaryHook, resolveCompactionSettings } from './compaction.ts';
import type { CompactionObservation } from './compaction.ts';
import { rulesSection, systemSection, tailHook } from './loop.ts';

export interface RuntimeOptions {
  models: Models;
  model: ModelRef;
  /** 思考等级；`off` 关闭思考模式。不给就用 pi-durable 的默认。 */
  thinkingLevel?: ModelThinkingLevel;
  storage: Storage;
  systemPrompt: () => string;
  /**
   * 项目规范：作为 system section 每轮重新读（动态注入，不落 session）。
   * 放在 system 段而不是 tail：这样前缀缓存能覆盖“系统提示词 + 规范 + 历史”，
   * 只在最后的世界快照处断开。
   */
  rules?: () => string;
  /** 每轮尾巴（世界快照 / 目标）。不给就没有动态尾巴。 */
  tail?: () => string;
  /** 每轮现拍一张（base64 JPEG）；拍不到返回 null 就只给文本。 */
  image?: () => Promise<string | null>;
  tools?: readonly ToolRegistration[];
  /** 额外 hook（请求标志、日志）。 */
  hooks?: readonly HookRegistration[];
  /** 上下文压缩策略（小上下文模型要更早压缩）；不给按模型窗口推导。 */
  compaction?: CompactionSettings;
  /** 压缩摘要失败上报出口；不给写控制台错误。 */
  onCompactionError?: (error: Error) => void;
  /** 摘要成功产出、真正发生压缩时回调（请求日志翻页与 compact.info 日志的单点）。 */
  onCompact?: (observation: CompactionObservation) => void;
  /** 执行环境（编码工具需要；不给则这些工具执行时报错）。 */
  env?: HarnessOptions['env'];
  /** 扩展名，只影响日志与选择。 */
  name?: string;
}

export interface AgentRuntime {
  harness: Harness;
  conversation: Conversation;
  close(): Promise<void>;
}

/**
 * 打开一个可驱动的会话：把 section/hook/tool 装进 registry，再交给 Harness 持久化。
 *
 * `tail` 与 `image` 只影响每次请求，不写 transcript；工具回执的完整性由调用方的
 * `outputLimits` 决定（这里不裁剪）。
 */
export async function openRuntime(options: RuntimeOptions): Promise<AgentRuntime> {
  const modelInfo = options.models.getModel(options.model.provider, options.model.modelId);
  const explicit = options.compaction;
  const compaction: CompactionSettings =
    explicit != null &&
    (explicit.enabled === false ||
      (explicit.reserveTokens !== undefined &&
        explicit.keepRecentTokens !== undefined &&
        explicit.backgroundTokens !== undefined))
      ? { ...explicit }
      : { ...resolveCompactionSettings(modelInfo?.contextWindow), ...(explicit ?? {}) };
  const sections: PromptSection[] = [
    systemSection(options.systemPrompt),
    ...(options.rules == null ? [] : [rulesSection(options.rules)]),
  ];
  const hooks: HookRegistration[] = [
    ...(options.tail == null ? [] : [tailHook(options.tail, options.image)]),
    ...(options.hooks ?? []),
    createCompactionSummaryHook({
      models: options.models,
      model: options.model,
      ...(options.thinkingLevel == null ? {} : { thinkingLevel: options.thinkingLevel }),
      ...(options.onCompactionError == null ? {} : { onError: options.onCompactionError }),
      ...(options.onCompact == null ? {} : { onCompact: options.onCompact }),
    }),
  ];

  const registry = createRegistry();
  registry.install(
    defineExtension({
      name: options.name ?? 'baseline',
      sections,
      hooks,
      tools: options.tools ?? [],
    }),
  );

  const harness = await Harness.open(
    options.storage,
    {
      models: options.models,
      registry,
      settings: { compaction },
      ...(options.env == null ? {} : { env: options.env }),
    },
    BACKGROUND_CONTEXT,
  );
  const conversation = await harness.root(BACKGROUND_CONTEXT, {
    agent: {
      model: options.model,
      ...(options.thinkingLevel == null ? {} : { thinkingLevel: options.thinkingLevel }),
    },
  });

  return {
    harness,
    conversation,
    close: () => harness.close(BACKGROUND_CONTEXT),
  };
}
