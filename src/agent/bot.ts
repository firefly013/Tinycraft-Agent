/**
 * 一个 bot 的完整装配：会话 + 装配线 + 身体 + 投递 + 本地工具。
 *
 * 身体是注入的（真机是 mineflayer，测试是假的）；这里只负责接线，
 * 不放任何判断。
 */
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { GenerationTask, hook } from '@earendil-works/pi-durable';
import type { Conversation, HookRegistration, ModelRef, Storage } from '@earendil-works/pi-durable';
import type { ModelThinkingLevel, Models } from '@earendil-works/pi-ai';
import { CATALOG } from '../body/catalog.ts';
import type { CompactionSettings } from '@earendil-works/pi-durable';
import { assertUniquePriorities } from '../core/reflex.ts';
import type { ReflexSpec } from '../core/reflex.ts';
import type { TraceNote } from '../core/trace.ts';
import type { LogEvent } from '../core/events.ts';
import type { Body } from '../shared/body.ts';
import type { ToolOutcome } from '../shared/tools.ts';
import { createIntakeDeps } from './bridge.ts';
import type { BlueprintListFilter } from './blueprint_list.ts';
import { GoalDoc } from './goal.ts';
import { createRequestLog, loggingHooks } from './log.ts';
import type { Logger } from './log.ts';
import { runnerTools } from './loop.ts';
import { Runner } from './runner.ts';
import { openRuntime } from './runtime.ts';
import { projectRulesMessage } from './project_rules.ts';
import { createSelfTools, selfEnv, selfToolNames } from './self.ts';

const MAX_CHAT_CHARS = 256;

/** 模型正文直接进公聊：按行/256 字符（Minecraft 聊天上限）切块，空行丢掉，不吞内容。 */
export function splitChatText(text: string): string[] {
  const chunks: string[] = [];
  for (const rawLine of text.replace(/\r/g, '').split('\n')) {
    const line = rawLine.trim();
    if (line === '') continue;
    for (let i = 0; i < line.length; i += MAX_CHAT_CHARS) {
      chunks.push(line.slice(i, i + MAX_CHAT_CHARS));
    }
  }
  return chunks;
}

/** 单一目标：出现在快照里，也由 UpdateGoal 写入。 */
export interface GoalStore {
  value: string | null;
}

export interface BodyWithReflex extends Body {
  snapshot(): string;
  /** 查询已加载区块里的最近方块；不占身体。 */
  locateBlock?: (name: string, radius: number) => string;
  /** 每轮现拍一张（base64 JPEG）；返回 null 就只给文本。 */
  captureBase64?: () => Promise<string | null>;
  /** 反射执行体；不给就只跑模型在环（v0）。 */
  reflex?: (name: string, signal: AbortSignal) => Promise<void>;
}

/** 建筑：持久子模型会话、审稿、蓝图检索与组件复用；不配就是没有这 9 个工具。 */
export interface BuildingBridge {
  design(brief: string, tags?: string): string;
  send(sessionId: string, instructions: string): string;
  review(sessionId: string, previewArgs?: readonly string[]): Promise<ToolOutcome>;
  accept(sessionId: string): string;
  cancel(sessionId: string): boolean;
  list(filter?: BlueprintListFilter): string;
  markReusable(blueprintId: string, reusable: boolean): string;
}

/** 建筑相关的 9 个工具：没配置建筑时整组不交给模型。 */
export const BUILDING_TOOLS: ReadonlySet<string> = new Set([
  'DesignBuild',
  'ReviewBuild',
  'SendToSubagent',
  'AcceptBuild',
  'CancelDesign',
  'ListBlueprints',
  'MarkReusable',
  'BuildAt',
  'UndoBuild',
]);

export interface BaselineOptions {
  models: Models;
  model: ModelRef;
  /** 思考等级；off 关闭思考模式。 */
  thinkingLevel?: ModelThinkingLevel;
  storage: Storage;
  /** 身体。必须能出每轮快照；有反射的话顺便提供执行体。 */
  body: BodyWithReflex;
  systemPrompt: string;
  /** 项目规范根目录；给了就每轮重新读取 AGENTS.md/CLAUDE.md/docs/CONVENTIONS.md，作为 system 段注入（不在请求末尾）。 */
  projectRoot?: string | null;
  goal: GoalStore;
  /** 把一句话发到游戏公聊（模型正文自动公聊用）。 */
  say: (text: string) => void;
  /** 每次工具调用时回调（用于在聊天框逐条打印）。 */
  onToolCall?: (name: string, args: Record<string, unknown>) => void;
  /** 事件落盘观测出口：每条进入装配线的事件都过一次（含 tool.done / design.*，B7/B8）。 */
  onEventLog?: (event: LogEvent) => void;
  /** 反射表。空数组表示没装反射。 */
  reflexes?: readonly ReflexSpec[];
  /** 建筑：设计任务与蓝图查询；不给就隐藏这 9 个工具。 */
  building?: BuildingBridge;
  /** 控制面转移的观测出口（TRACE=1 时接到日志）。 */
  onTrace?: (note: TraceNote) => void;
  /** 反射武装了但没跑的观测出口（装配方接落日志；反射触发频率的盲区补口）。 */
  onReflexBlocked?: (spec: ReflexSpec, reason: string) => void;
  /** 自我进化模式：额外挂 read/write/edit/shell，环境根指向这个 worktree。 */
  self?: { repoRoot: string };
  /** 结构化日志。不给就完全不打日志（测试默认）。 */
  logger?: Logger;
  /** 交给模型的工具名子集（小模型/精简模式）；不给就是全部 CATALOG。 */
  tools?: readonly string[];
  /** 上下文压缩策略；不给按模型窗口推导。 */
  compaction?: CompactionSettings;
  /** 每轮强制模型调用工具（required）；默认 auto。小模型靠这个不再"只回文字"。 */
  toolChoice?: 'auto' | 'required';
  /** 额外 hook（Token 预算等）；由装配方注入，不改变工具面。 */
  extraHooks?: readonly HookRegistration[];
}

/**
 * provider 请求体的 `tool_choice` 注入。
 *
 * pi-durable 的 stream 设置不透传 toolChoice，但兼容接口都认请求体里的 `tool_choice`
 * （硅基流动实测 required / 指定函数 / none 都是 200）。只在有工具时注入：
 * 压缩/摘要请求没有工具，带 required 会被上游 400。
 */
export function withToolChoice(payload: unknown, choice: 'auto' | 'required'): unknown {
  if (choice === 'auto') return undefined;
  if (payload == null || typeof payload !== 'object') return undefined;
  const body = payload as { tools?: unknown };
  if (!Array.isArray(body.tools) || body.tools.length === 0) return undefined;
  return { ...body, tool_choice: choice };
}

export interface Baseline {
  runner: Runner;
  conversation: Conversation;
  /** 真正交给模型注册表的工具名；用于自检与测试。 */
  toolNames: readonly string[];
  /** 会话里是否已有模型可见的历史（用于重启时不重复注入完整初始目标）。 */
  readonly hasHistory: boolean;
  /** 起一轮：发一条用户消息。 */
  kick(content: string): Promise<void>;
  close(): Promise<void>;
}

/**
 * 装配一个可运行的 baseline：运行时 + hooks + 工具目录 + Runner + 本地工具。
 *
 * 工具面在这里就定死（`catalog` 过滤建筑工具、子集过滤）；Runner 之后只负责
 * 执行与事件投递，不再增删工具。
 */
export async function startBaseline(options: BaselineOptions): Promise<Baseline> {
  // 反射表是配置：优先级重复会让"谁先跑"说不清，启动时就炸掉。
  if (options.reflexes != null) assertUniquePriorities(options.reflexes);
  if (options.tools != null) {
    const known = new Set(CATALOG.map((tool) => tool.name));
    const unknown = options.tools.filter((name) => !known.has(name));
    if (unknown.length > 0) throw new Error(`未知工具名：${unknown.join(', ')}`);
  }
  let runner: Runner | null = null;

  // 请求生命周期：beforeRequest/afterResponse 推进已读唤醒并记录运行活跃；
  // afterRun 在运行正常结束（answer/terminate）后清除活跃，运行中的本地工具间隙仍算活跃。
  const requestHooks = hook(GenerationTask, {
    beforeRequest: () => {
      runner?.requestStarted();
      return undefined;
    },
    afterResponse: (message) => {
      runner?.requestFinished(
        !(message.stopReason === 'error' || message.stopReason === 'aborted' || message.errorMessage != null),
      );
      return undefined;
    },
    afterRun: () => {
      runner?.runEnded();
      return undefined;
    },
  });

  // tool_choice=required：让模型每轮必须调工具（4B 经常只回一段文字就不动了）。
  const toolChoiceHook = hook(GenerationTask, {
    beforeProviderRequest: ({ payload }) => {
      const replaced = withToolChoice(payload, options.toolChoice ?? 'auto');
      return replaced === undefined ? undefined : { payload: replaced };
    },
  });

  const chatHook = hook(GenerationTask, {
    afterResponse: (message) => {
      if (message.stopReason === 'error' || message.errorMessage != null) return undefined;
      const text = Array.isArray(message.content)
        ? message.content
            .filter(
              (part): part is { type: 'text'; text: string } => part?.type === 'text' && typeof part.text === 'string',
            )
            .map((part) => part.text)
            .join('\n')
        : typeof message.content === 'string'
          ? message.content
          : '';
      for (const chunk of splitChatText(text)) {
        try {
          options.say(chunk);
        } catch {
          // 显式忽略：公聊是旁路展示，发不出去不影响动作/回合。
        }
      }
      return undefined;
    },
  });

  const declared =
    options.tools == null
      ? CATALOG.filter((tool) => options.building != null || !BUILDING_TOOLS.has(tool.name))
      : CATALOG.filter(
          (tool) => options.tools!.includes(tool.name) && (options.building != null || !BUILDING_TOOLS.has(tool.name)),
        );
  if (options.tools != null && declared.length === 0) {
    throw new Error('工具子集里没有可用工具（未配置建筑时建筑工具会被过滤）');
  }
  const tools = [
    ...runnerTools(
      {
        tool: (name, args) => (runner == null ? Promise.resolve({ text: '还没准备好' }) : runner.tool(name, args)),
      },
      declared,
    ),
    ...(options.self == null ? [] : createSelfTools(options.self.repoRoot)),
  ];

  const requestLog =
    options.logger == null
      ? null
      : createRequestLog({
          dir: options.logger.dir,
          tools: () => [...declared.map((tool) => tool.name), ...(options.self == null ? [] : selfToolNames())],
        });
  const runtime = await openRuntime({
    models: options.models,
    model: options.model,
    ...(options.thinkingLevel == null ? {} : { thinkingLevel: options.thinkingLevel }),
    storage: options.storage,
    systemPrompt: () => options.systemPrompt,
    // 规范文件每轮重新读：人改了文件，下一轮请求立刻生效。
    // 放在 system 段（缓存前缀）而不是 tail；tail 只留每轮必变的世界快照。
    rules: options.projectRoot == null ? undefined : () => projectRulesMessage(options.projectRoot ?? ''),
    tail: () => options.body.snapshot(),
    ...(options.body.captureBase64 == null ? {} : { image: options.body.captureBase64 }),
    tools,
    ...(options.self == null ? {} : { env: selfEnv(options.self.repoRoot) }),
    ...(options.compaction == null ? {} : { compaction: options.compaction }),
    ...(options.logger == null
      ? {}
      : {
          onCompactionError: (error: Error) => options.logger!.with('compact').error({ error: error.message }),
          onCompact: (observation) => {
            requestLog!.nextPage();
            options.logger!.with('compact').info({ ...observation });
          },
        }),
    hooks: [
      requestHooks,
      toolChoiceHook,
      chatHook,
      ...(options.extraHooks ?? []),
      ...(options.logger == null
        ? []
        : loggingHooks({
            logger: options.logger,
            state: () => ({ snapshot: options.body.snapshot() }),
            requestLog: requestLog!,
          })),
    ],
  });

  // 从文档里恢复目标：重启后模型还记得自己要干什么。
  const saved = await runtime.harness.snapshot(GoalDoc, runtime.conversation.id, BACKGROUND_CONTEXT);
  if (saved != null && saved.goal != null) options.goal.value = saved.goal;
  const contextView = await runtime.conversation.context(BACKGROUND_CONTEXT);
  const hasHistory = contextView.messages.some((message) => message.role !== 'system');

  const bodyReflex = options.body.reflex;
  const runReflex = bodyReflex == null ? undefined : (name: string, signal: AbortSignal) => bodyReflex(name, signal);

  runner = new Runner({
    tools: declared,
    body: options.body,
    deps: createIntakeDeps(runtime.conversation, {
      onError: (error) => console.error('[投递]', error),
    }),
    ...(options.reflexes == null ? {} : { reflexes: options.reflexes }),
    ...(runReflex == null ? {} : { runReflex }),
    ...(options.onToolCall == null ? {} : { onToolCall: options.onToolCall }),
    ...(options.onEventLog == null ? {} : { onEventLog: options.onEventLog }),
    ...(options.onTrace == null ? {} : { onTrace: options.onTrace }),
    ...(options.onReflexBlocked == null ? {} : { onReflexBlocked: options.onReflexBlocked }),
    localTools: {
      ...(options.building == null
        ? {}
        : {
            DesignBuild: (args: Record<string, unknown>) => ({
              text: options.building!.design(String(args.brief), args.tags == null ? undefined : String(args.tags)),
              terminate: true,
            }),
            // preview 已是真数组（元素类型由 checkArgs 把关）；旧的手工 JSON.parse 分支随约束数据撤除。
            ReviewBuild: (args: Record<string, unknown>) =>
              args.preview == null
                ? options.building!.review(String(args.sessionId))
                : options.building!.review(String(args.sessionId), args.preview as string[]),
            SendToSubagent: (args: Record<string, unknown>) => ({
              text: options.building!.send(String(args.sessionId), String(args.instructions)),
              terminate: true,
            }),
            AcceptBuild: (args: Record<string, unknown>) => options.building!.accept(String(args.sessionId)),
            CancelDesign: (args: Record<string, unknown>) =>
              options.building!.cancel(String(args.sessionId))
                ? `已取消会话 ${String(args.sessionId)}`
                : `没有在跑的会话：${String(args.sessionId)}`,
            ListBlueprints: (args: Record<string, unknown>) =>
              options.building!.list({
                ...(args.query == null ? {} : { query: String(args.query) }),
                ...(args.tag == null ? {} : { tag: String(args.tag) }),
                ...(args.reusable == null ? {} : { reusable: args.reusable as boolean }),
              }),
            MarkReusable: (args: Record<string, unknown>) =>
              options.building!.markReusable(String(args.blueprint), args.reusable !== false),
          }),
      // 约束由 checkArgs 把关（radius∈[8,128] 含两端、缺省填 64、越界已拒），所以这里直接透传；
      // 方块名归一化唯一真源在身体 locateBlock（minecraft: 前缀由它剥），大脑侧不再剥、不再钳位。
      findBlock: (args: Record<string, unknown>) =>
        options.body.locateBlock?.(String(args.name ?? ''), Number(args.radius)) ?? '身体还没准备好，等一下再查',
      Finish: () => ({ text: '本轮结束。', terminate: true }),
      Stop: () => runner?.stop() ?? '还没准备好',
      UpdateGoal: async (args) => {
        const goal = String(args.goal);
        options.goal.value = goal;
        await runtime.conversation.commit(async (tx) => {
          (await tx.doc(GoalDoc, runtime.conversation.id)).goal = goal;
        }, BACKGROUND_CONTEXT);
        return `目标更新为：${goal}`;
      },
    },
  });

  return {
    runner,
    conversation: runtime.conversation,
    toolNames: tools.map((tool) => tool.name),
    hasHistory,
    kick: async (content) => {
      const submission = await runtime.conversation.submit(
        { type: 'input', content, whenBusy: 'steer' },
        BACKGROUND_CONTEXT,
      );
      // 输入触发的运行同样在落定后清活跃（包括 model_error 等不会触发 afterRun 的失败结束）。
      void submission.wait(BACKGROUND_CONTEXT).then(
        () => runner?.runEnded(),
        () => runner?.runEnded(),
      );
    },
    close: () => runtime.close(),
  };
}
