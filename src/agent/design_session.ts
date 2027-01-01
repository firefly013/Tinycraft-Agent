/**
 * 一次真实的设计运行：按需打开持久 SQLite 会话 + 一组窄工具。
 *
 * 架构师不“重新发明” mc-build 的接口：它拿一个 `runMcBuild(args)`，把
 * build / preview / check / assets 原样透传。这样 mc-build 的每一种能力
 * （任意相机、裁剪、透视、标尺、分组审计、构件扫描）都直接可用，
 * 也不会随 mc-build 增加参数而过时。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { defineTool } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import type { HookRegistration, ModelRef, ToolRegistration } from '@earendil-works/pi-durable';
import type { ModelThinkingLevel, Models } from '@earendil-works/pi-ai';
import type { BuildSummary, McBuild, RunResult } from '../body/mcbuild.ts';
import { isBlueprintReusable, listBlueprints, materialsToRecord } from './blueprints.ts';
import type { CompactionSettings } from '@earendil-works/pi-durable';
import { UNLIMITED_OUTPUT } from '../shared/output.ts';
import { imageOutputParts } from '../shared/tools.ts';
import type { ToolImage } from '../shared/tools.ts';
import { runMcBuildWithImages } from './build_images.ts';
import type { BuildDelivery, DesignInput, DesignSession } from './architect.ts';
import { resolveCompactionSettings } from './compaction.ts';
import { openRuntime } from './runtime.ts';

/** 一次设计会话的装配依赖；`workspaceRoot` 是工具路径检查的边界。 */
export interface DesignSessionDeps {
  models: Models;
  model: ModelRef;
  thinkingLevel?: ModelThinkingLevel;
  blueprintsRoot: string;
  /** 持久会话数据库；同一 Session ID 多次运行必须指向同一路径。 */
  storagePath: string;
  /** 持久会话 ID，用于运行时命名与追踪。 */
  sessionId: string;
  /** 允许架构师读写的根目录（`bots/<name>/build`）。 */
  workspaceRoot: string;
  mcBuild: McBuild;
  mc: () => string | null;
  hooks?: readonly HookRegistration[];
  /** 上下文压缩设置；不给按本会话模型窗口推导。 */
  compaction?: CompactionSettings;
  /** 压缩摘要失败上报出口；不给写控制台错误。 */
  onCompactionError?: (error: Error) => void;
}

/**
 * 架构师看到的世界。
 *
 * 工具名与说明不在这里复述——每个工具的 schema 描述自带（runMcBuild 允许哪些
 * 子命令、finish 会重新校验 SELFCHECK 等）；mc-build 参数与 Builder API 也不写
 * 静态副本——tutorial 命令是活来源，抄一份只会漂移（2026-12-12 token 审计）。
 */
function architectPrompt(mc: string | null): string {
  const versionNote =
    mc == null
      ? '目标 Minecraft 版本：未知（服务器握手确定版本前，编译/预览/交卷会被拒绝）。'
      : `目标 Minecraft 版本：${mc}（build/preview/finish 会自动使用该版本，不需要自己传 --mc/--data-version）。`;
  return [
    '你是 Minecraft 建筑架构师。你的产物是一份能通过自检的蓝图，不是聊天。',
    '',
    '工作目录：当前蓝图目录。script.js 与 plan.schem 归你；其它产物（png / ascii）也写在这里。',
    versionNote,
    '',
    '工作方式（重要）：',
    '0. 不确定命令参数、Builder API 或错误含义时，先查教程：tutorial --list / tutorial <章节>；不要靠猜。',
    '1. 先写脚本并 build。用 --views 只挑你要看的立面，别每次都渲全部。',
    '2. build / preview 产出的图片会直接附在工具结果里，直接看图判断。读 SELFCHECK 的坐标簇：悬空、不连通、楼梯无支撑。用 preview --crop 放大问题区域，',
    '   用 --persp 看空间感，用 --ruler 看大场地，用 --ascii 拿文本侧影。',
    '3. 可复用组件库在 ../../library/（相对当前蓝图目录），扁平存放可复用构件的 <id>.schem 与 <id>.json。复杂构件先用 runMcBuild(["assets", "../../library"]) 扫描，再用 builder.pasteSchem(\'../../library/<id>.schem\', x, y, z) 贴进当前脚本复用；listBlueprints 里标“可复用”的蓝图 id 就是库内文件名。已有可复用构件直接用，不要重写。',
    '4. 小建筑 3~6 次 build 内收尾；大建筑可以多，但每次 build 要解决一个具体问题，不要无限打磨。',
  ].join('\n');
}

/** `finish` 工具的参数；交卷成功后会变成 `BuildDelivery` 的一部分。 */
interface FinishPayload {
  summary: string;
  tags: string;
  reusable: boolean;
}

/** 工具回执的最简形状：只有一段文本。 */
const textResult = (text: string): { output: [{ type: 'text'; text: string }] } => ({
  output: [{ type: 'text' as const, text }],
});

/** 路径是否落在 `root` 内（含 root 本身）。 */
function within(root: string, target: string): boolean {
  const full = resolve(target);
  return full === root || full.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}

/** mc-build 会写文件的选项，值只能落在当前蓝图目录内。 */
const WRITE_OPTIONS = new Set(['-o', '--out', '--shots']);

/** 当前蓝图目录根下的系统管理文件：写选项不能覆盖它们（子目录里的同名文件不属于系统文件）。 */
const BLUEPRINT_SYSTEM_FILES = ['meta.json', 'meta.json.tmp', 'undo.jsonl', 'undo.mode'] as const;

/**
 * 检查透传给 mc-build 的参数路径边界。
 *
 * 写选项（`-o/--out`、`--shots`）的值必须落在当前蓝图目录（cwd）之内，且不能覆盖
 * 目录根下的系统管理文件（meta.json / meta.json.tmp / undo.jsonl / undo.mode）：
 * 子模型只能写自己的产物，不能覆写组件库、其他蓝图、会话目录或蓝图系统文件；其余像
 * 路径的位置参数（`assets` 扫描目录、`preview` 输入等）仍允许落在工作区内，以便读取
 * `../../library/` 组件库。只做机械拦截；子命令本身由 `ALLOWED_VERBS` 白名单挡住，
 * 不在这里判断语义。
 */
function guardArgs(args: readonly string[], cwd: string, workspace: string): string | null {
  const blueprintRoot = resolve(cwd);
  const workspaceRoot = resolve(workspace);
  const pathLike = (value: string): boolean =>
    /[\\/]/.test(value) || /\.(js|ts|schem|schematic|png|json|txt)$/i.test(value);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--manifest' || arg.startsWith('--manifest=')) {
      return '--manifest 由系统内部使用，不能传入';
    }
    if (arg === '--import-root' || arg.startsWith('--import-root=')) {
      return '--import-root 由系统内部使用，不能传入';
    }
    const eq = arg.indexOf('=');
    if (arg.startsWith('-') && eq > 1 && WRITE_OPTIONS.has(arg.slice(0, eq))) {
      return `写路径选项不支持等号写法：${arg}（请用空格分隔参数）`;
    }
    if (WRITE_OPTIONS.has(arg)) {
      const value = args[++i];
      if (value == null || value === '' || value.startsWith('-')) return `${arg} 缺路径`;
      const target = resolve(blueprintRoot, value);
      if (!within(blueprintRoot, target)) return `输出路径越界：${value}`;
      if (BLUEPRINT_SYSTEM_FILES.some((name) => target === resolve(blueprintRoot, name))) {
        return `不能写入蓝图系统文件：${value}`;
      }
      continue;
    }
    if (arg.startsWith('-')) continue;
    if (!pathLike(arg)) continue;
    if (!within(workspaceRoot, resolve(blueprintRoot, arg))) return `路径越界：${arg}`;
  }
  return null;
}

/**
 * 为 build / preview 落实目标 MC 版本。
 *
 * 未传 `--mc` 时注入 `--mc <版本>`；显式传了只接受与目标一致的版本并保留该选项
 * （`--mc=VALUE` 规范化成 mc-build 认识的 `--mc VALUE`）；`--data-version` 一律拒绝。
 */
function enforceTargetVersion(args: readonly string[], target: string): { args: string[] } | { error: string } {
  const [verb, ...rest] = args;
  let hasMc = false;
  const normalized: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === '--data-version' || arg.startsWith('--data-version=')) {
      return {
        error: `目标 MC 版本由系统指定为 ${target}，不要传 --data-version（系统会自动使用该版本）。`,
      };
    }
    if (arg === '--mc' || arg.startsWith('--mc=')) {
      let value: string;
      if (arg === '--mc') {
        const next = rest[i + 1];
        if (next == null || next.startsWith('-')) {
          return { error: `--mc 由系统指定为 ${target}，不能缺值；不传 --mc 即可自动使用目标版本。` };
        }
        value = next;
        i++;
      } else {
        value = arg.slice('--mc='.length);
        if (value === '') {
          return { error: `--mc 由系统指定为 ${target}，不能缺值；不传 --mc 即可自动使用目标版本。` };
        }
      }
      if (value !== target) {
        return {
          error: `--mc 由系统指定为 ${target}，传入的 ${value} 与目标版本不一致；请去掉 --mc 或改为 ${target}。`,
        };
      }
      hasMc = true;
      normalized.push('--mc', value);
      continue;
    }
    normalized.push(arg);
  }
  return hasMc ? { args: [verb, ...normalized] } : { args: [verb, '--mc', target, ...rest] };
}

/** 架构师能驱动的 mc-build 子命令：只读/构建/预览/校验，不含任意执行入口。 */
const ALLOWED_VERBS = new Set(['tutorial', 'build', 'preview', 'check', 'assets']);

/**
 * 建一个设计会话的执行体。
 *
 * 每次 `run` 都是一次独立的模型对话：打开同一 SQLite 会话 → 注册窄工具
 * （writeScript / readScript / runMcBuild / listBlueprints / finish）
 * → 提交本轮 message → 等回合结束。只有 `finish` 成功且重新编译拿到 SELFCHECK 并通过才产出交付；
 * 材料直接取自本次自检统计，形成 `BuildDelivery`。
 */
export function createDesignSession(deps: DesignSessionDeps): DesignSession {
  const workspace = resolve(deps.workspaceRoot);
  const debug = process.env.DESIGN_DEBUG === '1';
  const note = (text: string): void => {
    if (debug) console.error(`[architect] ${text}`);
  };

  return {
    async run(input: DesignInput): Promise<BuildDelivery | null> {
      const dir = resolve(input.blueprintDir);
      const scriptPath = join(dir, 'script.js');
      const state: { lastBuild: BuildSummary | null; finished: FinishPayload | null } = {
        lastBuild: null,
        finished: null,
      };

      const tools: ToolRegistration[] = [
        defineTool({
          name: 'writeScript',
          description: '写入 script.js（整份覆盖）。',
          parameters: {
            type: 'object',
            properties: { content: { type: 'string' } },
            required: ['content'],
            additionalProperties: false,
          },
          execute: async (args: unknown) => {
            const { content } = args as { content: string };
            note(`writeScript ${content.length} 字符`);
            writeFileSync(scriptPath, content);
            return textResult(`已写入 script.js（${content.length} 字符）`);
          },
        }),
        defineTool({
          name: 'readScript',
          description: '读回 script.js。',
          parameters: { type: 'object', properties: {}, additionalProperties: false },
          execute: async () => {
            try {
              return textResult(readFileSync(scriptPath, 'utf8'));
            } catch {
              return textResult('（还没有 script.js）');
            }
          },
        }),
        defineTool({
          name: 'runMcBuild',
          description:
            '调用 mc-build：tutorial / build / preview / check / assets；调用方参数原样保留，build / preview 会自动使用目标 MC 版本（不能传 --data-version，--mc 只能与目标版本一致或不传）；写路径选项 -o/--out、--shots 必须落在当前蓝图目录内，且不能覆盖蓝图目录根下的系统文件（meta.json / meta.json.tmp / undo.jsonl / undo.mode）；读取组件库的路径仍可在工作区内；系统内部会注入 --manifest 以读取 build/preview 产出图片、并为 build 注入 --import-root 以解析 ../../library/ 组件；--manifest 保留给系统，调用方传入会被拒绝；--import-root 同样保留给系统，调用方传入会被拒绝。',
          parameters: {
            type: 'object',
            properties: { args: { type: 'array', items: { type: 'string' } } },
            required: ['args'],
            additionalProperties: false,
          },
          execute: async (raw: unknown) => {
            const { args } = raw as { args: string[] };
            if (!Array.isArray(args) || args.length === 0) return textResult('args 需要一个非空数组');
            const verb = args[0];
            if (!ALLOWED_VERBS.has(verb))
              return textResult(`不允许的子命令：${verb}（只能是 tutorial / build / preview / check / assets）`);
            const guard = guardArgs(args, dir, workspace);
            if (guard != null) return textResult(guard);
            let effectiveArgs = args;
            if (verb === 'build' || verb === 'preview') {
              const target = deps.mc();
              if (target == null) return textResult('还不知道目标 MC 版本，不能编译或预览');
              const prepared = enforceTargetVersion(args, target);
              if ('error' in prepared) return textResult(prepared.error);
              effectiveArgs = prepared.args;
            }
            // build 的 importRoot 由系统注入；用户传入 --import-root 已在 guardArgs 拒绝。
            if (verb === 'build') {
              effectiveArgs = [verb, '--import-root', workspace, ...effectiveArgs.slice(1)];
            }
            note(`runMcBuild ${effectiveArgs.join(' ')}`);
            let result: RunResult;
            let images: ToolImage[];
            let missing: string[] = [];
            if (verb === 'build' || verb === 'preview') {
              ({ result, images, missing } = await runMcBuildWithImages(deps.mcBuild, effectiveArgs, dir));
            } else {
              result = await deps.mcBuild.run(effectiveArgs, dir);
              images = [];
            }
            note(`runMcBuild → 退出码 ${result.code}`);
            const out = result.stdout.trim();
            const err = result.stderr.trim();
            const text =
              `退出码 ${result.code}\n${out === '' ? '(stdout 为空)' : out}` +
              (err === '' ? '' : `\n[stderr]\n${err}`) +
              (missing.length === 0 ? '' : `\n[提示] 以下图片读不到：${missing.join('、')}`);
            return { output: [{ type: 'text' as const, text }, ...imageOutputParts(images)] };
          },
        }),
        defineTool({
          name: 'listBlueprints',
          description: '列出已有蓝图；标“可复用”的蓝图 id 即 ../../library/<id>.schem，可直接 pasteSchem。',
          parameters: {
            type: 'object',
            properties: { query: { type: 'string' } },
            additionalProperties: false,
          },
          execute: async (args: unknown) => {
            const { query } = args as { query?: string };
            const all = listBlueprints(deps.blueprintsRoot, query == null ? {} : { text: query });
            if (all.length === 0) return textResult('（还没有蓝图）');
            const lines = all.map(
              (blueprint) =>
                `${blueprint.id} ${blueprint.size.x}x${blueprint.size.y}x${blueprint.size.z} · ${blueprint.blocks} 格${isBlueprintReusable(blueprint) ? ' 可复用' : ''}${blueprint.tags.length === 0 ? '' : ` [${blueprint.tags.join(',')}]`}`,
            );
            return textResult(lines.join('\n'));
          },
        }),
        defineTool({
          name: 'finish',
          description: '交卷：内部会重新编译并校验 SELFCHECK，不通过就不算完成。',
          parameters: {
            type: 'object',
            properties: {
              summary: { type: 'string' },
              tags: { type: 'string' },
              reusable: { type: 'boolean' },
            },
            required: ['summary', 'tags', 'reusable'],
            additionalProperties: false,
          },
          execute: async (args: unknown) => {
            note('finish（内部重新编译校验）');
            const mc = deps.mc();
            if (mc == null) return textResult('还不知道目标 MC 版本，不能交卷');
            const outcome = await deps.mcBuild.build('script.js', 'plan.schem', {
              mc,
              cwd: dir,
              importRoot: workspace,
            });
            if (!outcome.ok) {
              const detail = (outcome.stderr || outcome.stdout || '').trim();
              note(`finish 失败：编译 ${outcome.code}`);
              return textResult(`交卷失败：编译没过（退出码 ${outcome.code}）\n${detail}`);
            }
            const selfcheck = outcome.summary.selfcheck;
            if (selfcheck == null) {
              note('finish 失败：没有 SELFCHECK 结果');
              return textResult('交卷失败：没有拿到 SELFCHECK 结果，先修脚本或重试编译。');
            }
            if (selfcheck.ok !== true) {
              note(`finish 失败：SELFCHECK ${selfcheck.errors}`);
              return textResult(`交卷失败：SELFCHECK 还有 ${selfcheck.errors} 个 error，先改脚本。`);
            }
            state.lastBuild = outcome.summary;
            const payload = args as FinishPayload;
            state.finished = {
              summary: payload.summary,
              tags: payload.tags ?? '',
              reusable: payload.reusable === true,
            };
            return {
              output: [{ type: 'text' as const, text: '收到，收工。' }],
              control: { terminate: true },
            };
          },
        }),
      ];

      const fullTools = tools.map((tool) => ({ ...tool, outputLimits: UNLIMITED_OUTPUT }));

      mkdirSync(dirname(deps.storagePath), { recursive: true });
      const storage = await openNodeSqliteStorage(deps.storagePath);
      let runtime: Awaited<ReturnType<typeof openRuntime>> | null = null;
      const abort = (): void => {
        void runtime?.conversation.abort(BACKGROUND_CONTEXT);
      };
      if (input.signal.aborted) abort();
      else input.signal.addEventListener('abort', abort, { once: true });

      try {
        const modelInfo = deps.models.getModel(deps.model.provider, deps.model.modelId);
        runtime = await openRuntime({
          models: deps.models,
          model: deps.model,
          ...(deps.thinkingLevel == null ? {} : { thinkingLevel: deps.thinkingLevel }),
          storage,
          systemPrompt: () => architectPrompt(deps.mc()),
          tools: fullTools,
          hooks: deps.hooks ?? [],
          compaction: deps.compaction ?? resolveCompactionSettings(modelInfo?.contextWindow),
          ...(deps.onCompactionError == null ? {} : { onCompactionError: deps.onCompactionError }),
          name: `architect:${deps.sessionId}`,
        });
        // 进程异常退出会留下 running 任务；重开同一会话时先清理陈旧忙碌状态。
        await runtime.conversation.abort(BACKGROUND_CONTEXT, { background: true });
        if (input.signal.aborted) throw new Error('aborted');
        const content = input.message;
        const submission = await runtime.conversation.submit(
          { type: 'input', content, whenBusy: 'reject' },
          BACKGROUND_CONTEXT,
        );
        await submission.wait(BACKGROUND_CONTEXT);
      } finally {
        note(`会话结束：${deps.sessionId}`);
        input.signal.removeEventListener('abort', abort);
        try {
          await runtime?.close();
        } finally {
          await storage.close(BACKGROUND_CONTEXT);
        }
      }

      const finished = state.finished;
      const lastBuild = state.lastBuild;
      if (finished == null || lastBuild == null || lastBuild.selfcheck == null || input.signal.aborted) return null;
      const materials = materialsToRecord(lastBuild.selfcheck.materials);
      return {
        summary: finished.summary,
        tags: finished.tags
          .split(',')
          .map((tag) => tag.trim())
          .filter((tag) => tag !== ''),
        reusable: finished.reusable,
        size: lastBuild.size,
        blocks: lastBuild.blocks,
        materials,
        revision: input.revision,
      };
    },
  };
}
