/**
 * `mc-build` CLI 适配：只做子进程调用与 JSON 解析。
 *
 * 不实现任何建筑逻辑，也不猜版本：`--mc` 永远由调用方给。mc-build 是独立项目，
 * 这里只依赖它公开的命令行契约（`build` / `emit` 的 `--json` 输出）。
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** 一次子进程调用的原始结果；`code` 是退出码，超时/信号也会归一成非 0。 */
export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** 子进程执行器；测试注入一个假实现就能离线测 CLI 适配层。 */
export type RunCli = (argv: string[], cwd: string, timeoutMs: number | undefined) => Promise<RunResult>;

export interface McBuildOptions {
  /** mc-build 仓库根目录（里面有 src/cli.mjs）。 */
  dir: string;
  /** Node 可执行文件；默认当前进程。 */
  node?: string;
  /** 子进程超时（毫秒）；不传则不设超时，由调用方显式决定。 */
  timeoutMs?: number;
  /** 测试注入：替换子进程调用。 */
  run?: RunCli;
}

/** `mc-build build --json` 的原始输出；审稿要逐条错误和图片路径，所以原样保留。 */
export interface BuildJson {
  /** 产出的 `.schem` 绝对路径。 */
  out: string;
  /** 蓝图尺寸（格）。 */
  size: { x: number; y: number; z: number };
  /** 蓝图最小角对应的世界坐标。 */
  origin: { x: number; y: number; z: number };
  /** Minecraft 数据版本。 */
  dataVersion: number;
  /** 非空气方块数。 */
  nonAir: number;
  /** 用到的方块状态数。 */
  paletteSize: number;
  /** 编译期警告（不阻断构建）。 */
  warnings: string[];
  /** 自检结果；`null` 表示本次没有跑自检。 */
  selfcheck: {
    ok: boolean;
    errors: unknown[];
    warnings?: unknown[];
    materials?: { name: string; count: number }[];
    images?: { view?: string; path?: string }[];
    asciiPath?: string | null;
    planPath?: string | null;
  } | null;
}

/** 编译结果给上层用的摘要：把原始 JSON 里“数不过来”的字段先归一化。 */
export interface BuildSummary {
  /** 产出的 `.schem` 路径。 */
  schem: string;
  size: { x: number; y: number; z: number };
  origin: { x: number; y: number; z: number };
  dataVersion: number;
  /** 非空气方块数（来自 `nonAir`）。 */
  blocks: number;
  paletteSize: number;
  warnings: string[];
  /** 自检摘要：`errors` 是数量、`images` 原样保留，材料取本次自检统计。 */
  selfcheck: {
    ok: boolean;
    errors: number;
    asciiPath: string | null;
    images: unknown;
    materials: { name: string; count: number }[];
  } | null;
  /** 编译过程写到 stderr 的内容（成功时也可能有）。 */
  stderr: string;
}

export type BuildOutcome =
  { ok: true; summary: BuildSummary; json: BuildJson } | { ok: false; code: number; stdout: string; stderr: string };

/** 计划里的一个方块；坐标是世界坐标，`state` 是完整状态串。 */
export interface EmitBlock {
  x: number;
  y: number;
  z: number;
  state: string;
  entity?: string;
}

/** 一条施工命令：text 原样发送；state/region 是命令模式世界校验的结构化依据（消费者不解析命令文本）。 */
export interface EmitCommand {
  text: string;
  /** 目标方块状态（与 blocks[].state 同构）。 */
  state: string;
  /** 该命令覆盖的世界坐标范围（含端点）；setblock 的 x1==x2、y1==y2、z1==z2。 */
  region: { x1: number; y1: number; z1: number; x2: number; y2: number; z2: number };
}

/** `mc-build emit --json` 的施工计划：命令模式与逐块模式共用同一份方块清单。 */
export interface EmitPlan {
  size: { x: number; y: number; z: number };
  origin: { x: number; y: number; z: number };
  /** 命令序列（命令模式用）：text 原样发送，state/region 供世界校验。 */
  commands: EmitCommand[];
  /** 逐块放置清单（place 模式与撤销快照用）。 */
  blocks: EmitBlock[];
  stats: {
    cells: number;
    nonAir: number;
    states: number;
    fills: number;
    setblocks: number;
    entities: number;
    commands: number;
    maxCommandLength: number;
    /** 服务器命令长度上限（来自 mc-build）。 */
    maxCommandChars: number;
    /** 超过 maxCommandChars 上限的命令数。 */
    tooLong: number;
  };
  /** 为了让命令执行时区块已加载，需要 forceload 的范围。 */
  forceload: { x1: number; z1: number; x2: number; z2: number };
  /** 具体超长命令（`tooLong` 的明细）。 */
  tooLong: string[];
}

export type EmitOutcome = { ok: true; plan: EmitPlan } | { ok: false; code: number; stdout: string; stderr: string };

export type McBuild = ReturnType<typeof createMcBuild>;

/** 起一个 mc-build 子进程；永远 resolve，把超时/退出码都折算进 `RunResult`。 */
function spawnRun(node: string, cli: string, argv: string[], cwd: string, timeoutMs?: number): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(
      node,
      [cli, ...argv],
      {
        cwd,
        ...(timeoutMs == null ? {} : { timeout: timeoutMs }),
        maxBuffer: Infinity,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        const code = error == null ? 0 : typeof error.code === 'number' ? error.code : 1;
        const baseStderr = String(stderr ?? '');
        const timedOut = error != null && (error as { killed?: unknown }).killed === true;
        const timeoutNote = timedOut && timeoutMs != null ? `子进程超时（${timeoutMs}ms）` : '';
        const stderrText = [baseStderr, timeoutNote].filter((part) => part !== '').join('\n');
        resolve({ code, stdout: String(stdout ?? ''), stderr: stderrText });
      },
    );
  });
}

/** 解析 `--json` 输出；空输出和坏 JSON 都报成带原文的错误，方便定位。 */
function parseJson<T>(stdout: string, label: string): T {
  const text = stdout.trim();
  if (text === '') throw new Error(`${label} 没有输出 JSON`);
  try {
    return JSON.parse(text) as T;
  } catch (error: unknown) {
    throw new Error(`${label} 的输出不是 JSON（${error instanceof Error ? error.message : String(error)}）：${text}`);
  }
}

/** 绑死一个 mc-build 目录，返回 `run` / `build` / `emit` 三个入口。 */
export function createMcBuild(options: McBuildOptions) {
  const dir = options.dir;
  const cli = join(dir, 'src', 'cli.mjs');
  const node = options.node ?? process.execPath;
  const timeoutMs = options.timeoutMs;

  const run: RunCli =
    options.run ??
    ((argv, cwd, timeout) => {
      if (!existsSync(cli)) throw new Error(`mc-build 不存在：${cli}（检查 MC_BUILD_DIR）`);
      return spawnRun(node, cli, argv, cwd, timeout);
    });

  return {
    dir,

    /** 通用入口：只负责起子进程，不认识参数。给架构师直接驱动 mc-build 用。 */
    run(argv: readonly string[], cwd: string): Promise<RunResult> {
      return run([...argv], cwd, timeoutMs);
    },

    /**
     * 编译脚本并自检。
     *
     * `--mc` 由调用方给；返回的文件路径是绝对路径（mc-build 把 `-o` 解析成绝对路径）。
     */
    async build(script: string, out: string, opts: { mc: string; cwd: string }): Promise<BuildOutcome> {
      const result = await run(['build', script, '-o', out, '--mc', opts.mc, '--json'], opts.cwd, timeoutMs);
      if (result.code !== 0) {
        return { ok: false, code: result.code, stdout: result.stdout, stderr: result.stderr };
      }
      const json = parseJson<BuildJson>(result.stdout, 'mc-build build');
      return {
        ok: true,
        summary: {
          schem: json.out,
          size: json.size,
          origin: json.origin,
          dataVersion: json.dataVersion,
          blocks: json.nonAir,
          paletteSize: json.paletteSize,
          warnings: json.warnings ?? [],
          selfcheck:
            json.selfcheck == null
              ? null
              : {
                  ok: json.selfcheck.ok,
                  errors: json.selfcheck.errors.length,
                  asciiPath: json.selfcheck.asciiPath ?? null,
                  images: json.selfcheck.images ?? [],
                  materials: json.selfcheck.materials ?? [],
                },
          stderr: result.stderr,
        },
        json,
      };
    },

    /** `.schem` → 命令 + 方块清单。`tooLong` 非空时 `ok` 仍为 true，由调用方决定。 */
    async emit(
      schem: string,
      origin: { x: number; y: number; z: number },
      opts: { cwd: string; clearAir?: boolean },
    ): Promise<EmitOutcome> {
      const argv = ['emit', schem, '--origin', `${origin.x},${origin.y},${origin.z}`, '--json'];
      if (opts.clearAir === true) argv.push('--clear-air');
      const result = await run(argv, opts.cwd, timeoutMs);
      if (result.stdout.trim() === '') {
        return { ok: false, code: result.code, stdout: result.stdout, stderr: result.stderr };
      }
      if (result.code !== 0) {
        // mc-build emit --json 在存在超长命令时以退出码 1 结束但 stdout 仍是完整计划 JSON；
        // 只有这种“计划成功生成了、只是 tooLong>0”的失败把计划交回给调用方，由 BuildAt 给出
        // “有 N 条命令超过 maxCommandChars 字符”的明确拒绝；其他非零退出码即使带 JSON 也按失败处理。
        try {
          const parsed = JSON.parse(result.stdout) as { stats?: { tooLong?: unknown } } | null;
          if (typeof parsed?.stats?.tooLong === 'number' && parsed.stats.tooLong > 0) {
            return { ok: true, plan: parseJson<EmitPlan>(result.stdout, 'mc-build emit') };
          }
        } catch {
          // 不是可解析 JSON：保留原始失败结果。
        }
        return { ok: false, code: result.code, stdout: result.stdout, stderr: result.stderr };
      }
      const plan = parseJson<EmitPlan>(result.stdout, 'mc-build emit');
      return { ok: true, plan };
    },
  };
}
