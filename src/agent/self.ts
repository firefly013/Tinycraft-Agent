/**
 * 自我修复运行时：给机器人加编码工具（read / write / edit / shell）。
 *
 * 只在 `SELF_TOOLS=1` 时启用，且这些工具操作的是 `SELF_REPO` 指向的
 * **独立 worktree**——不是线上 checkout。是否采用由人 review 后合并。
 */
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { defineTool } from '@earendil-works/pi-durable';
import { createEditTool, createWriteTool } from '@earendil-works/pi-durable/tools';
import type { HarnessOptions, ToolRegistration } from '@earendil-works/pi-durable';
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { RESTART_TOOL_DESCRIPTION, selfEvolutionPrompt } from '../prompts.ts';
import { TOOL_INTENT_PARAM_DESCRIPTION } from '../body/catalog.ts';
import { UNLIMITED_OUTPUT } from '../shared/output.ts';

export const RESTART_TOOL_NAME = 'Restart';
export const ROLLBACK_NOTICE_FILE = 'rollback-notice';

/** Windows 上没有可用的 bash（System32\bash.exe 是 WSL 启动器），改用 PowerShell。 */
export function shellToolName(platform: NodeJS.Platform = process.platform): 'bash' | 'powershell' {
  return platform === 'win32' ? 'powershell' : 'bash';
}

/** 自我进化模式交给模型的工具名（与 `createSelfTools` 返回的完全一致）。 */
export function selfToolNames(platform: NodeJS.Platform = process.platform): readonly string[] {
  // 必须和 createSelfTools 返回的模型可见工具完全一致（含 Restart）：
  // 请求日志的 # tools 行也用它，漏掉会让人误以为工具没注册。
  return ['read', 'write', 'edit', shellToolName(platform), RESTART_TOOL_NAME];
}

/** 给 pi-durable 自带工具补 descriptions 参数（执行器会忽略它，但模型必须解释目的）。 */
function withIntentParam(tool: ToolRegistration): ToolRegistration {
  const parameters = (tool as unknown as { parameters?: Record<string, unknown> }).parameters ?? {
    type: 'object',
    properties: {},
  };
  const properties = (parameters.properties as Record<string, unknown> | undefined) ?? {};
  const required = (parameters.required as string[] | undefined) ?? [];
  return {
    ...tool,
    parameters: {
      ...parameters,
      properties: {
        ...properties,
        descriptions: { type: 'string', description: TOOL_INTENT_PARAM_DESCRIPTION },
      },
      required: [...required, 'descriptions'],
    },
    outputLimits: UNLIMITED_OUTPUT,
  } as ToolRegistration;
}

/** `read` 工具能直接返回的图片扩展名 → MIME；其它扩展名按文本读。 */
const IMAGE_MIME: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
};

/** 完整读取文本或图片；只有调用方显式给 offset/limit 时才分页。 */
function createFullReadTool(repoRoot: string): ToolRegistration {
  return defineTool({
    name: 'read',
    description: 'Read a text file or image in full. Use offset/limit only when you explicitly want a page.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        offset: { type: 'number' },
        limit: { type: 'number' },
      },
      required: ['path'],
      additionalProperties: false,
    },
    outputLimits: UNLIMITED_OUTPUT,
    execute: async (raw: unknown) => {
      const { path, offset, limit } = raw as { path: string; offset?: number; limit?: number };
      const data = readFileSync(resolve(repoRoot, path));
      const mimeType = IMAGE_MIME[extname(path).toLowerCase()];
      if (mimeType != null) {
        return { output: [{ type: 'image' as const, data: data.toString('base64'), mimeType }] };
      }
      let text = data.toString('utf8');
      if (offset != null || limit != null) {
        const lines = text.split('\n');
        const start = Math.max(0, Math.floor(offset ?? 1) - 1);
        const end = limit == null ? undefined : start + Math.max(0, Math.floor(limit));
        text = lines.slice(start, end).join('\n');
      }
      return { output: text === '' ? [] : [{ type: 'text' as const, text }] };
    },
  }) as unknown as ToolRegistration;
}

/** 完整捕获 stdout/stderr；不设 maxBuffer，也不把尾部当作全文。 */
function createFullShellTool(repoRoot: string, platform: NodeJS.Platform): ToolRegistration {
  return defineTool({
    name: shellToolName(platform),
    description: 'Execute a shell command and return its complete stdout and stderr.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string' },
        timeout: { type: 'number' },
      },
      required: ['command'],
      additionalProperties: false,
    },
    outputLimits: UNLIMITED_OUTPUT,
    execute: async (raw: unknown, _api: unknown, context: { abortSignal?: AbortSignal }) => {
      const { command, timeout } = raw as { command: string; timeout?: number };
      const program = platform === 'win32' ? 'powershell' : 'bash';
      const args =
        platform === 'win32'
          ? ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command]
          : ['-c', command];
      const signal = context.abortSignal;
      const result = await new Promise<{ code: number; stdout: string; stderr: string }>(
        (resolveResult, rejectResult) => {
          let settled = false;
          let child: ReturnType<typeof execFile> | undefined;
          const abort = (): void => {
            if (settled) return;
            settled = true;
            child?.kill('SIGKILL');
            rejectResult(new Error('aborted'));
          };
          if (signal?.aborted) {
            abort();
            return;
          }
          try {
            child = execFile(
              program,
              args,
              {
                cwd: repoRoot,
                encoding: 'utf8',
                windowsHide: true,
                maxBuffer: Infinity,
                ...(timeout == null ? {} : { timeout: timeout * 1000 }),
              },
              (error, stdout, stderr) => {
                if (settled) return;
                settled = true;
                signal?.removeEventListener('abort', abort);
                resolveResult({
                  code: error == null ? 0 : typeof error.code === 'number' ? error.code : 1,
                  stdout: String(stdout ?? ''),
                  stderr: String(stderr ?? ''),
                });
              },
            );
          } catch (error: unknown) {
            settled = true;
            signal?.removeEventListener('abort', abort);
            rejectResult(error);
            return;
          }
          signal?.addEventListener('abort', abort, { once: true });
        },
      );
      const text = `${result.stdout}${result.stderr}`;
      return {
        output: text === '' ? [] : [{ type: 'text' as const, text }],
        ...(result.code === 0 ? {} : { isError: true }),
      };
    },
  }) as unknown as ToolRegistration;
}

/** 四个编码工具（read / write / edit / shell）+ Restart；编码工具数恒为 4。 */
export function createSelfTools(repoRoot: string, platform: NodeJS.Platform = process.platform): ToolRegistration[] {
  return [
    createFullReadTool(repoRoot),
    createWriteTool(),
    createEditTool(),
    createFullShellTool(repoRoot, platform),
    createRestartTool(repoRoot),
  ].map(withIntentParam);
}

/** 在 worktree 里同步执行 git；失败会抛（调用方只在启动/重启检查里用）。 */
function git(repoRoot: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' }).trim();
}

/** 重启前置检查的结果：通过时 text 是给模型的确认语，失败时是可直接照做的指令。 */
export interface RestartCheck {
  ok: boolean;
  text: string;
}

/**
 * 请求重启。工作区必须干净：改完就 commit 是纪律，这里把它变成工具约束。
 * 通过后写 `state/restart-request`，由 supervisor 重启。
 */
export function requestRestart(repoRoot: string): RestartCheck {
  const status = git(repoRoot, 'status', '--porcelain');
  if (status !== '') {
    return {
      ok: false,
      text: `还不能重启：有未提交的改动。先 \`git add -A && git commit -m "fix(self): <bug-id>"\`，再调用 Restart。\n${status}`,
    };
  }
  const head = git(repoRoot, 'rev-parse', '--short', 'HEAD');
  const stateDir = join(repoRoot, 'state');
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(stateDir, 'restart-request'), `${head}\n`);
  return { ok: true, text: `已提交（${head}），重启请求已发出；新代码马上应用到你自己身上。` };
}

/** Restart 工具：唯一的重启入口，内部先做"必须已提交"检查。 */
export function createRestartTool(repoRoot: string): ToolRegistration {
  return defineTool({
    name: RESTART_TOOL_NAME,
    description: RESTART_TOOL_DESCRIPTION,
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    execute: async () => {
      const result = requestRestart(repoRoot);
      return { output: [{ type: 'text' as const, text: result.text }] };
    },
  }) as unknown as ToolRegistration;
}

/**
 * 取出"上一版被回滚"的通知（读一次就删）。
 *
 * 回滚发生时机器人进程已经死了，没法在运行时告诉它；所以由 supervisor 落文件，
 * 下次启动把它作为第一条消息喂进去——它必须知道自己现在跑的不是上一版。
 */
export function takeRollbackNotice(repoRoot: string): string | null {
  const path = join(repoRoot, 'state', ROLLBACK_NOTICE_FILE);
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    return null;
  }
  rmSync(path, { force: true });
  try {
    const info = JSON.parse(raw) as { from?: string; to?: string; reason?: string };
    return [
      '（系统通知）你刚刚被回滚了一个提交：',
      `${info.from ?? '?'} → ${info.to ?? '?'}（${info.reason ?? '进程异常退出'}）。`,
      '上一版的改动没有生效，你现在跑的是回滚后的版本。',
      '回滚只说明上一版进程异常退出，**不一定是代码有错**（也可能是机器资源不足、网络或服务端的问题）。',
      '先自己排查：`state/supervisor.log`、`state/bugs.jsonl`、`git log` / `git show`，再决定要不要改、怎么改。',
    ].join('');
  } catch {
    return [
      '（系统通知）你刚刚被回滚了一个提交，上一版的改动没有生效。',
      '回滚只说明上一版进程异常退出，不一定是代码有错（也可能是机器资源不足、网络或服务端的问题）。',
      '先看 `state/supervisor.log`、`state/bugs.jsonl` 和 `git log` 自己排查。',
    ].join('');
  }
}

/** 编码工具的文件系统与环境根：一律指向 self worktree。 */
export function selfEnv(repoRoot: string): HarnessOptions['env'] {
  return () => new NodeExecutionEnv({ cwd: repoRoot });
}

/** 只在自我进化模式下追加的系统提示词（文本在 src/prompts.ts）。 */
export function selfPrompt(
  repoRoot: string,
  platform: NodeJS.Platform = process.platform,
  tokenBudget?: number | null,
): string {
  // 项目规范不在这里复制：它由 project_rules.ts 每轮动态附在 system 段，
  // 人改了 AGENTS.md/CLAUDE.md 下一轮立刻生效。
  return selfEvolutionPrompt(repoRoot, shellToolName(platform), tokenBudget);
}
