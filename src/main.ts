/**
 * 入口：读配置 → 连 Minecraft → 起一个 bot。
 *
 * 配置分两层（环境变量可临时覆盖，优先级见 README）：
 *   providers/<id>.json      供应商：用 pi-ai 的哪个 provider 模块/工厂、默认模型
 *   bots/<name>/bot.json     这个 Bot：引用供应商的哪个模型、系统提示词文件、人设文件、MC 连接
 *
 * 环境变量：
 *   BOT            选哪个 Bot 目录（默认取 MC_USERNAME，再默认 BaselineBot）
 *   MC_HOST / MC_PORT / MC_USERNAME / MC_AUTH / MC_VERSION   Bot 配置没写时用
 *   MODEL_PROVIDER / MODEL_ID     bot.json 没写时用
 *   供应商 API key                由对应 provider 自己读
 *   SYSTEM_PROMPT / INIT_MESSAGE  覆盖 Bot 的文件（最高优先级）
 *   CONFIG_ROOT    配置/人设从哪个目录读（自我修复时指向主仓库；默认当前目录）
 *   TRACE=1        把控制面每次转移打到控制台
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { inspect } from 'node:util';
import { ensureViewerEntityTextures } from './body/vision/assets.ts';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { BUILDING_WORKFLOW, INIT_MESSAGE, SYSTEM_PROMPT } from './prompts.ts';
import { startAdmin } from './agent/admin.ts';
import type { AdminServer } from './agent/admin.ts';
import { createArchitecture } from './agent/architect.ts';
import type { Architecture } from './agent/architect.ts';
import { formatBlueprintList, searchBlueprints } from './agent/blueprint_list.ts';
import { checkedBlueprintDir, readBlueprint } from './agent/blueprints.ts';
import { sanitizeErrorText, setBlueprintReusable } from './agent/library.ts';
import { buildSessionStoragePath } from './agent/build_sessions.ts';
import { reviewBuild } from './agent/build_review.ts';
import { createDesignSession } from './agent/design_session.ts';
import { createTokenBudget, parseTokenBudget } from './agent/budget.ts';
import { resolveCompactionSettings } from './agent/compaction.ts';
import { splitChatText, startBaseline } from './agent/bot.ts';
import type { Baseline, BuildingBridge } from './agent/bot.ts';
import { createMcBuild } from './body/mcbuild.ts';
import {
  applyDotEnv,
  loadBot,
  loadProvider,
  openProvider,
  resolveInitMessage,
  resolveSystemPrompt,
  resolveThinkingLevel,
} from './agent/config.ts';
import { createLogger, eventLogFields, startMemorySampler } from './agent/log.ts';
import { startupKickoff } from './agent/goal.ts';
import { selfPrompt, takeRollbackNotice } from './agent/self.ts';
import type { Runner } from './agent/runner.ts';
import { createBody } from './body/index.ts';
import { REFLEXES } from './body/reflexes.ts';
import type { LogEvent } from './core/events.ts';
import { SNAPSHOT_SECTIONS } from './shared/live_state.ts';

export interface SpawnEvent {
  type: string;
  text: string;
}

export interface SpawnSignalSource {
  /** 当前是否有活跃连接；断线重连间隙为 false。 */
  connected(): boolean;
  /** 等当前连接的出生事件。 */
  whenSpawned(): Promise<void>;
  /** 订阅身体事件；返回取消订阅。 */
  subscribe(handler: (event: SpawnEvent) => void): () => void;
}

/**
 * 等出生：不再用固定超时静默继续。
 * - 当前连接出生 → 成功；
 * - 重连后的 system.reconnected → 成功；
 * - 未出生时出现 system.error（含 bot error）→ 下一个宏任务仍无出生就明确失败。
 *   延后一拍的用途：出生瞬间的伴随错误（如 Movements 初始化失败）会和 spawn 同批到达，
 *   此时出生已经成功，不应把成功出生当启动失败。
 */
export function waitForSpawn(source: SpawnSignalSource): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    let attempt = 0;
    let failureTimer: ReturnType<typeof setTimeout> | null = null;
    let unsubscribe: (() => void) | null = null;

    const cleanup = (): void => {
      if (failureTimer != null) {
        clearTimeout(failureTimer);
        failureTimer = null;
      }
      unsubscribe?.();
      unsubscribe = null;
    };
    const succeed = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    const fail = (message: string): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(message));
    };
    const scheduleFailure = (message: string): void => {
      if (settled || failureTimer != null) return;
      failureTimer = setTimeout(() => {
        failureTimer = null;
        fail(message);
      }, 0);
    };
    const watchAttempt = (): void => {
      if (settled || !source.connected()) return;
      const current = ++attempt;
      source.whenSpawned().then(
        () => {
          if (current === attempt) succeed();
        },
        (error: unknown) => {
          if (current === attempt) fail(error instanceof Error ? error.message : String(error));
        },
      );
    };

    unsubscribe = source.subscribe((event) => {
      if (settled) return;
      if (event.type === 'system.reconnected') {
        succeed();
        return;
      }
      if (event.type === 'system.disconnected') {
        // 旧连接已经结束；旧 whenSpawned Promise 不会再 resolve，等重连出生事件。
        attempt += 1;
        return;
      }
      if (event.type === 'system.error') scheduleFailure(event.text);
    });
    watchAttempt();
  });
}

/** 管理口端口：不设置 = 关闭（null）；设置了就必须是 1–65535 的正整数。 */
export function parseAdminPort(raw: string | undefined): number | null {
  if (raw == null) return null;
  const text = raw.trim();
  if (!/^\d+$/.test(text)) {
    throw new Error(`无效的 ADMIN_PORT：${JSON.stringify(raw)}（应为 1–65535 的正整数端口；不设置则不开启管理口）`);
  }
  const port = Number(text);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error(`无效的 ADMIN_PORT：${JSON.stringify(raw)}（应为 1–65535 的正整数端口；不设置则不开启管理口）`);
  }
  return port;
}

/** tool_choice：未设置/空/auto = auto；required = required；其他值报错。 */
export function parseToolChoice(raw: string | undefined): 'auto' | 'required' {
  const text = String(raw ?? '')
    .trim()
    .toLowerCase();
  if (text === '' || text === 'auto') return 'auto';
  if (text === 'required') return 'required';
  throw new Error(`无效的 TOOL_CHOICE：${JSON.stringify(raw)}（可选 auto 或 required）`);
}

const SMALL_SNAPSHOT_SECTIONS = ['body', 'position', 'backpack', 'blocks', 'entities', 'goal', 'meta'] as const;
const SNAPSHOT_PROFILES: Readonly<Record<string, readonly string[]>> = {
  // 小模型：只留"能直接变成动作"的段落，省掉装备耐久/天气/截图。
  small: SMALL_SNAPSHOT_SECTIONS,
};

/**
 * 快照段落配置：SNAPSHOT 优先（未知值按文档回退全量）；否则解析 SNAPSHOT_SECTIONS。
 * SNAPSHOT_SECTIONS 非法名字或为空快照必须报错，不再静默忽略。
 */
export function resolveSnapshotSections(
  snapshot: string | undefined,
  sections: string | undefined,
): readonly string[] | null {
  if (snapshot != null) return Object.hasOwn(SNAPSHOT_PROFILES, snapshot) ? SNAPSHOT_PROFILES[snapshot]! : null;
  if (sections == null) return null;
  const names = sections
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '');
  if (names.length === 0) {
    throw new Error(
      `无效的 SNAPSHOT_SECTIONS：${JSON.stringify(sections)}（至少需要一个段落名；合法段落：${SNAPSHOT_SECTIONS.join('、')}）`,
    );
  }
  const invalid = names.filter((name) => !SNAPSHOT_SECTIONS.includes(name));
  if (invalid.length > 0) {
    throw new Error(`无效的 SNAPSHOT_SECTIONS：${invalid.join('、')}（合法段落：${SNAPSHOT_SECTIONS.join('、')}）`);
  }
  return names;
}

/** 聊天框播报用：工具名 + 参数；超长时由 splitChatText 按行/256 字符切块（空行丢弃、行首尾 trim）。 */
export function formatToolCall(name: string, args: Record<string, unknown>): string {
  let detail: string;
  try {
    const serialized = JSON.stringify(args ?? {});
    if (serialized === undefined) throw new Error('JSON.stringify 返回 undefined');
    detail = serialized;
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    // 不丢参数：带上原始值完整检视（不截断深度/数组长度/字符串长度）。
    const raw = inspect(args, { depth: null, maxArrayLength: null, maxStringLength: null });
    detail = `[参数 JSON 序列化失败：${reason}；原始参数：${raw}]`;
  }
  return '[tool] ' + name + (detail === '{}' ? '' : ' ' + detail);
}

function parseConfig<T>(parse: () => T): T {
  try {
    return parse();
  } catch (error: unknown) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

function writeBudgetStopMarker(path: string): void {
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${new Date().toISOString()}\n`);
  } catch (error: unknown) {
    // 停机标记写失败不阻止停机：主进程仍会退出；写失败明确报出。
    console.error(`[budget] 写停机标记失败（${path}）：${error instanceof Error ? error.message : String(error)}`);
  }
}

if (import.meta.main) {
  const env = process.env;
  const root = process.cwd();
  // 自我修复跑在 worktree 里，但配置/人设留在主仓库：CONFIG_ROOT 指向主仓库。
  const configRoot = env.CONFIG_ROOT ?? root;
  // .env 是本地文件（gitignore），环境变量优先级更高。
  applyDotEnv(configRoot);

  // Bot 目录就是身份：bot.json、会话、日志、截图都在 bots/<name>/ 下。
  const botName = env.BOT ?? env.MC_USERNAME ?? 'BaselineBot';
  const bot = loadBot(configRoot, botName);

  // 供应商：Bot 引用哪个就用哪个；每个供应商一个 providers/<id>.json。
  const providerId = bot.config.provider ?? env.MODEL_PROVIDER;
  if (providerId == null || providerId === '') {
    console.error(`缺少供应商：Bot ${botName} 的 bot.json 没写 provider，环境变量 MODEL_PROVIDER 也没有。`);
    process.exit(1);
  }
  const providerConfig = loadProvider(configRoot, providerId);
  const modelId = bot.config.model ?? env.MODEL_ID ?? providerConfig.defaultModel;
  if (modelId == null || modelId === '') {
    console.error(`供应商 ${providerId} 没有 defaultModel，Bot ${botName} 也没写 model。`);
    process.exit(1);
  }
  if (providerConfig.models != null && !providerConfig.models.includes(modelId)) {
    console.warn(`[config] 供应商 ${providerId} 的模型列表里没有 ${modelId}，仍按配置尝试。`);
  }
  const { models } = await openProvider(providerConfig, providerId, configRoot);

  // MC 连接：Bot 配置 > 环境变量 > 默认。
  const host = bot.config.mc?.host ?? env.MC_HOST ?? '127.0.0.1';
  const port = Number(bot.config.mc?.port ?? env.MC_PORT);
  if (!Number.isFinite(port) || port <= 0) {
    console.error(`缺少 MC_PORT：Bot ${botName} 的 bot.json 里没写 mc.port，环境变量也没有。`);
    process.exit(1);
  }
  const username = bot.config.mc?.username ?? env.MC_USERNAME ?? botName;
  const version = bot.config.mc?.version ?? env.MC_VERSION;
  const auth = bot.config.mc?.auth ?? (env.MC_AUTH === 'microsoft' ? 'microsoft' : 'offline');
  const combat = bot.config.combat ?? env.COMBAT !== '0';
  // 小模型上下文控制：工具子集 / 精简快照 / 压缩阈值；工具回执始终完整返回。
  // 这些开关只影响"模型看到多少"，不改变控制面。
  const toolSubset = (env.TOOLS ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '');
  // 小模型防"只回文字不调工具"：provider 请求体强制 tool_choice=required（无工具时自动跳过）。
  const toolChoice = parseConfig(() => parseToolChoice(env.TOOL_CHOICE));
  const snapshotSections = parseConfig(() => resolveSnapshotSections(env.SNAPSHOT, env.SNAPSHOT_SECTIONS));
  const adminPort = parseConfig(() => parseAdminPort(env.ADMIN_PORT));
  const mainModelInfo = models.getModel(providerId, modelId);
  const compaction = parseConfig(() => resolveCompactionSettings(mainModelInfo?.contextWindow, env));
  // 在游戏聊天框里逐条打印模型工具调用（默认关，避免吵）。
  const toolChat = bot.config.toolChat ?? env.TOOL_CHAT === '1';
  const thinkingLevel = parseConfig(() => resolveThinkingLevel(bot.config, env.THINKING));
  const verbose = env.TRACE === '1';

  // 提示词：环境变量 > Bot 文件 > 内置；人设文件有内容就追加在后面（ST 角色卡预留）。
  const systemPrompt = resolveSystemPrompt(bot, configRoot, SYSTEM_PROMPT, env.SYSTEM_PROMPT);
  const initMessage = resolveInitMessage(bot, configRoot, INIT_MESSAGE, env.INIT_MESSAGE);

  // Token 预算：跨进程重启持久化；达到上限写停机标记并退出，supervisor 也会看同一文件。
  // TOKEN_BUDGET=0（或空/unlimited/none）表示不限：只统计用量，不做硬停；其他非法值直接报错退出。
  const tokenLimit = parseConfig(() => parseTokenBudget(env.TOKEN_BUDGET));

  let prompt = systemPrompt;
  // 自我进化模式：额外挂编码工具，操作自己的 worktree；是否合入主线由人 review。
  const selfMode = env.SELF_TOOLS === '1';
  const selfRepo = env.SELF_REPO ?? process.cwd();
  if (selfMode) {
    prompt = `${systemPrompt}\n\n${selfPrompt(selfRepo, process.platform, tokenLimit === 0 ? null : tokenLimit)}`;
  }
  // 项目规范只对自我进化模式注入：普通模式的游戏 bot 没有编码工具，
  // AGENTS.md/CLAUDE.md/CONVENTIONS.md 对它一行都不可执行，注入纯属每轮白烧上下文。
  let projectRoot: string | null = null;
  if (selfMode) projectRoot = selfRepo;

  // 结构化日志：bots/<name>/logs/agent-YYYYMMDD.log + request-<页>.log
  const logger = createLogger({ dir: `./${bot.dir}/logs` });
  logger.with('boot').info({
    bot: botName,
    host,
    port,
    username,
    provider: providerId,
    model: modelId,
    thinking: thinkingLevel,
    vision: true,
    combat,
    ...(selfMode ? { selfMode: true } : {}),
  });

  const budgetStatePath = resolve('state', 'token-budget.json');
  const budgetStopPath = resolve('state', 'token-budget-exhausted');
  const budget = parseConfig(() =>
    createTokenBudget({
      statePath: budgetStatePath,
      limit: tokenLimit,
      onUpdate: (state) => {
        // limit=0 = 默认不限：只统计，不显示百分比（除以 0 会变 Infinity）。
        const percent = state.limit > 0 ? Number(((state.used / state.limit) * 100).toFixed(2)) : null;
        const limitText = state.limit > 0 ? state.limit.toLocaleString() : '不限';
        console.log(
          `[budget] ${state.used.toLocaleString()} / ${limitText} tokens${percent == null ? '' : `（${percent}%）`}`,
        );
        logger.with('budget').info({ used: state.used, limit: state.limit, percent });
      },
      onExhausted: () => {
        writeBudgetStopMarker(budgetStopPath);
        console.error(`[budget] Token 预算耗尽（${tokenLimit.toLocaleString()}），停止 Bot。`);
        setTimeout(() => process.exit(0), 1000);
      },
    }),
  );
  // limit=0 表示不限：只统计，不能因为 used>=0 就退出（文档契约）。
  if (tokenLimit > 0 && budget.snapshot().used >= tokenLimit) {
    writeBudgetStopMarker(budgetStopPath);
    console.error(
      `[budget] 启动时预算已耗尽：${budget.snapshot().used.toLocaleString()} / ${tokenLimit.toLocaleString()}`,
    );
    process.exit(0);
  }

  const goal = { value: null as string | null };
  const dbPath = `./${bot.dir}/session.db`;
  mkdirSync(dirname(dbPath), { recursive: true });
  const storage = await openNodeSqliteStorage(dbPath);

  // 身体的事件先收着：装配线建好之后统一转发。
  const inbox: LogEvent[] = [];
  let notify: ((event: LogEvent) => void) | null = null;
  /** 启动阶段的事件订阅（等出生用）：在 baseline notify 接上之前也能收到身体事件。 */
  const startupListeners = new Set<(event: LogEvent) => void>();
  // 控制面在 baseline 之后才有；快照的 currentAction 用闭包延后取。
  let runnerRef: Runner | null = null;

  // 建筑：只在配置了 mc-build 时启用；否则这 9 个工具整组不给模型。
  const buildConfig = bot.config.build;
  const mcBuildDir = env.MC_BUILD_DIR ?? buildConfig?.mcBuildDir;
  let buildVersion: string | null = version ?? null;
  let architecture: Architecture | null = null;
  let blueprintsRoot: string | null = null;
  let sessionsRoot: string | null = null;
  let mcBuild: ReturnType<typeof createMcBuild> | null = null;
  if (mcBuildDir != null && mcBuildDir !== '') {
    blueprintsRoot = resolve(`./${bot.dir}`, 'build', 'blueprints');
    sessionsRoot = resolve(`./${bot.dir}`, 'build', 'sessions');
    mkdirSync(blueprintsRoot, { recursive: true });
    mkdirSync(sessionsRoot, { recursive: true });
    mcBuild = createMcBuild({ dir: resolve(mcBuildDir) });
    const architectProviderId = buildConfig?.architect?.provider ?? providerId;
    const architectModelId = buildConfig?.architect?.model ?? modelId;
    const architectModels =
      architectProviderId === providerId
        ? models
        : (await openProvider(loadProvider(configRoot, architectProviderId), architectProviderId, configRoot)).models;
    architecture = createArchitecture({
      blueprintsRoot,
      sessionsRoot,
      mc: () => buildVersion,
      createSession: (sessionId) =>
        createDesignSession({
          models: architectModels,
          model: { provider: architectProviderId, modelId: architectModelId },
          thinkingLevel,
          blueprintsRoot: blueprintsRoot as string,
          storagePath: buildSessionStoragePath(sessionsRoot as string, sessionId),
          sessionId,
          workspaceRoot: resolve(`./${bot.dir}`, 'build'),
          mcBuild: mcBuild as ReturnType<typeof createMcBuild>,
          mc: () => buildVersion,
          onCompactionError: (error) => logger.with('compact').error({ error: error.message, sessionId }),
        }),
      onEvent: (event) => {
        runnerRef?.notify({
          type: `design.${event.kind}`,
          phase: 'point',
          kind: 'Model',
          level: 3,
          payload: { sessionId: event.sessionId, blueprintId: event.blueprintId, revision: event.revision },
          text: event.text,
          ts: Date.now(),
        });
      },
      onLibraryError: (message) => logger.with('library').error({ message }),
    });
  }

  const building: BuildingBridge | null =
    architecture == null || blueprintsRoot == null || sessionsRoot == null
      ? null
      : {
          design: (brief, tags) => {
            const task = architecture!.start(brief, tags == null ? undefined : [tags]);
            return `accepted：会话 ${task.sessionId}（蓝图 ${task.blueprintId}）已开始。`;
          },
          send: (sessionId, instructions) => {
            try {
              const task = architecture!.send(sessionId, instructions);
              return `accepted：已打回会话 ${task.sessionId}，目标 revision ${task.revision + 1}。`;
            } catch (error: unknown) {
              return `打回没开始：${error instanceof Error ? error.message : String(error)}`;
            }
          },
          review: async (sessionId, previewArgs) => {
            const session = architecture!.get(sessionId);
            if (session == null) return { text: `没有这个会话：${sessionId}`, images: [] };
            if (session.state === 'running') return { text: `会话 ${sessionId} 正在运行，暂不能审稿`, images: [] };
            return reviewBuild({
              blueprintsRoot: blueprintsRoot!,
              blueprintId: session.blueprintId,
              sessionId,
              revision: session.revision,
              mcBuild: mcBuild!,
              mc: () => buildVersion,
              ...(previewArgs == null ? {} : { previewArgs }),
            });
          },
          accept: (sessionId) => {
            try {
              return architecture!.accept(sessionId) ? `已接受 ${sessionId}` : `${sessionId} 当前状态不能接受`;
            } catch (error: unknown) {
              return error instanceof Error ? error.message : String(error);
            }
          },
          cancel: (sessionId) => architecture!.cancel(sessionId),
          list: (filter) => formatBlueprintList(searchBlueprints(blueprintsRoot!, filter ?? {}, architecture!.list())),
          markReusable: (blueprintId, reusable) => {
            if (checkedBlueprintDir(blueprintsRoot!, blueprintId) == null) return `蓝图 id 越界：${blueprintId}`;
            const blueprint = readBlueprint(blueprintsRoot!, blueprintId);
            if (blueprint == null) return `没有这个蓝图：${blueprintId}`;
            const running = architecture!
              .list()
              .some((session) => session.blueprintId === blueprintId && session.state === 'running');
            if (running) return `蓝图 ${blueprintId} 的设计会话正在运行，等交付后再改可复用标记`;
            if (reusable && !existsSync(join(blueprint.dir, 'plan.schem'))) {
              return `蓝图 ${blueprintId} 还没有 plan.schem，不能声明可复用`;
            }
            try {
              setBlueprintReusable(blueprintsRoot!, blueprintId, reusable);
            } catch (error: unknown) {
              const reason = sanitizeErrorText(error instanceof Error ? error.message : String(error), blueprintsRoot!);
              return `修改可复用失败：${reason}`;
            }
            return reusable ? `已声明可复用并加入组件库：${blueprintId}` : `已取消可复用并移出组件库：${blueprintId}`;
          },
        };

  // 视觉是强制依赖：依赖或实体贴图资产缺失时直接启动失败，不再退化为纯文本。
  {
    const require = createRequire(import.meta.url);
    const missing = ['prismarine-viewer', 'three', 'node-canvas-webgl'].filter((dep) => {
      try {
        require.resolve(dep);
        return false;
      } catch {
        return true;
      }
    });
    if (missing.length > 0) {
      console.error(`视觉是强制依赖，缺少：${missing.join('、')}。先安装依赖再启动。`);
      process.exit(1);
    }
    const assets = ensureViewerEntityTextures();
    if (!assets.ok) {
      console.error(`视觉是强制依赖，实体贴图资产不可用：${assets.error ?? '未知错误'}`);
      process.exit(1);
    }
    if (assets.copied) console.log('[vision] 已从仓库复制实体贴图到 viewer:', assets.target);
  }

  const body = createBody({
    host,
    port,
    username,
    botName,
    ...(version == null ? {} : { version }),
    auth,
    goal: () => goal.value,
    action: () => runnerRef?.actionSummary() ?? null,
    // 反射准入：Runner 就绪前一律拒绝，避免没有执行体认领的条件进入 active。
    canStartReflex: (type) => runnerRef?.canStartReflex(type) ?? false,
    combat,
    ...(snapshotSections == null ? {} : { snapshotSections }),
    ...(blueprintsRoot == null || mcBuild == null
      ? {}
      : { build: { blueprintsRoot, mcBuild, mcVersion: () => buildVersion } }),
    // 身体事件只转发；落盘统一在 Runner.notify 的 onEventLog 单点（tool.done/design.* 也从那里走）。
    onEvent: (event) => {
      for (const listener of startupListeners) listener(event);
      if (notify == null) inbox.push(event);
      else notify(event);
    },
    // 守卫观测：每次守卫拒绝/避开目标落一条结构化记录。纯观测——不进事件链、
    // 不占模型上下文；事后能回答"哪道守卫触发得少"。
    onGuard: (note) => logger.with('guard').info({ guard: note.guard, detail: note.detail }),
    // 逃跑观测：每轮/候选/受控行走结构化记录。纯观测——不进事件链、不占模型上下文。
    onRetreat: (note) => logger.with('retreat').info({ ...note }),
    // 视觉状态变化：loading → on/failed 写结构化日志，事后不用只看 stdout。
    onVisionState: (state) => logger.with('boot').info({ event: 'vision', state }),
  });
  // 初始视觉状态在创建身体后立刻记一次（此时尚未 spawn，必为 loading）；
  // 之后 onVisionState 只记变化，避免 kickoff 后才写导致重复 on/failed 或漏 loading。
  logger.with('boot').info({ event: 'vision', state: body.visionState() });
  console.log(`[vision] ${body.visionState()}`);

  const say = (text: string): void => {
    // 公聊走身体的原始 bot；身体没接上就丢了，不影响动作。
    try {
      const rawBot = body.raw() as { chat?: (message: string) => void } | null;
      rawBot?.chat?.(text);
    } catch {
      // 显式静默：公聊只是旁路，聊天失败不影响动作/回合。
    }
  };

  const spawnReady = waitForSpawn({
    connected: () => body.raw() != null,
    whenSpawned: () => body.whenSpawned(),
    subscribe: (handler) => {
      startupListeners.add(handler);
      return () => {
        startupListeners.delete(handler);
      };
    },
  });
  spawnReady.catch(() => {
    // 拒绝稍后在“等待出生”处统一打印并退出；这里先挂处理器，避免等待前被判未处理拒绝。
  });

  const baseline: Baseline = await startBaseline({
    models,
    model: { provider: providerId, modelId },
    thinkingLevel,
    storage,
    body,
    systemPrompt: building == null ? prompt : `${prompt}\n\n${BUILDING_WORKFLOW}`,
    projectRoot,
    goal,
    reflexes: REFLEXES,
    ...(building == null ? {} : { building }),
    ...(toolSubset.length === 0 ? {} : { tools: toolSubset }),
    compaction,
    // 结构化事件流单点：每条进入装配线的事件（含 tool.done、design.*）都带 phase/key 落盘，供事后还原。
    onEventLog: (event) => {
      logger.with('event').info(eventLogFields(event));
    },
    onTrace: (note) => {
      logger.with('trace').debug({ kind: note.kind, detail: note.detail });
      if (verbose) console.log(`[控制面] ${note.kind.padEnd(9)} ${note.detail}`);
    },
    // 反射武装了但没跑（让给更高优先级/已在跑）：落观测。反射触发频率的盲区补口——
    // enter 事件有、控制面 trace 没有，不落就说不清"是没人武装，还是武装了总被占着"。
    onReflexBlocked: (spec, reason) => logger.with('reflex').info({ event: 'blocked', reflex: spec.name, reason }),
    ...(selfMode ? { self: { repoRoot: selfRepo } } : {}),
    ...(toolChat
      ? {
          onToolCall: (name: string, callArgs: Record<string, unknown>) => {
            for (const chunk of splitChatText(formatToolCall(name, callArgs))) say(chunk);
          },
        }
      : {}),
    logger,
    say,
    ...(toolChoice === 'auto' ? {} : { toolChoice }),
    extraHooks: [budget.hook],
  });

  notify = (event) => baseline.runner.notify(event);
  runnerRef = baseline.runner;
  for (const event of inbox.splice(0)) notify(event);

  // 内存采样：OOM 被杀时 stderr 通常没有线索，这一行能看出崩之前内存在涨。
  const stopMemory = startMemorySampler(logger);

  // 外部管理口：默认关；ADMIN_PORT 打开，只绑 127.0.0.1。
  // 在等出生之前就开，这样连不上 MC 时也能从外部看状态/日志。
  let admin: AdminServer | null = null;
  if (adminPort != null) {
    admin = await startAdmin({
      port: adminPort,
      ...(env.ADMIN_TOKEN == null ? {} : { token: env.ADMIN_TOKEN }),
      username: botName,
      describe: () => baseline.runner.describe(),
      action: () => baseline.runner.currentAction(),
      vision: () => body.visionState(),
      trace: () => baseline.runner.traceLines,
      screenshot: () => body.lastScreenshot(),
      budget: () => budget.snapshot(),
      logFile: () => logger.file,
      message: (text) => baseline.kick(text),
      stop: () => baseline.runner.stop(),
    });
    console.log(`[admin] ${admin.url}${env.ADMIN_TOKEN == null ? '' : '（需要 x-admin-token）'}`);
  }

  // 等待出生：插件、区块、实体都就绪之后才叫模型。login 就设置 entity，不能用它判断。
  // 没有固定超时兜底：连接明确出错会在这里失败退出，绝不带着未就绪身体继续启动模型。
  try {
    await spawnReady;
  } catch (error: unknown) {
    console.error(`等待出生失败，启动中止：${error instanceof Error ? error.message : String(error)}`);
    try {
      stopMemory();
      await admin?.close();
      body.close();
      await baseline.close();
      await storage.close?.(BACKGROUND_CONTEXT);
    } catch (cleanupError: unknown) {
      console.error(
        `启动失败后的清理失败：${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`,
      );
    }
    process.exit(1);
  }
  // 握手之后才知道服务器版本；建筑编译要用它。
  {
    const raw = body.raw() as { version?: unknown } | null;
    if (typeof raw?.version === 'string' && raw.version !== '') buildVersion = raw.version;
  }
  // 会话历史跨重启持久化：已有历史时只发短唤醒/回滚通知，不再重复注入完整初始目标。
  let rollbackNotice: string | null = null;
  // 上一版要是崩了被回滚，它必须知道；否则会以为自己刚提交的代码还在。
  // 进化契约的唯一真源是系统段里的 selfEvolutionPrompt；kickoff 不再复制一份
  // （2026-12-12 token 审计：两份逐句重复），只补回滚通知与初始目标。
  rollbackNotice = selfMode ? takeRollbackNotice(selfRepo) : null;
  const kickoff = startupKickoff({ initMessage, resumed: baseline.hasHistory, rollbackNotice });
  await baseline.kick(kickoff);
  if (selfMode) {
    console.log(`[self] 模型工具（${baseline.toolNames.length}）：${baseline.toolNames.join(', ')}`);
  }
  console.log(
    `[${botName}] ${username} 已连上 ${host}:${port}，供应商 ${providerId}/${modelId}，会话在 ${dbPath}${verbose ? '（TRACE 已开）' : ''}`,
  );

  const shutdown = async (reason: 'SIGINT' | 'SIGTERM'): Promise<void> => {
    stopMemory();
    await admin?.close();
    logger.with('boot').info({ event: 'shutdown', reason, session: dbPath });
    console.log(`\n[${username}] ${baseline.runner.describe()}`);
    for (const line of baseline.runner.traceLines) console.log(`  ${line}`);
    body.close();
    await baseline.close();
    await storage.close?.(BACKGROUND_CONTEXT);
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}
