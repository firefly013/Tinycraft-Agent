/**
 * 主模型建筑审稿：重新编译当前脚本，汇总 SELFCHECK、check、ASCII 与六视角 PNG。
 * 主模型不修改脚本；不满意时通过 SendToSubagent 打回。
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import type { BuildJson, McBuild } from '../body/mcbuild.ts';
import type { ToolImage, ToolOutcome } from '../shared/tools.ts';
import { loadImageAttachments, runMcBuildWithImages } from './build_images.ts';
import { materialsToRecord, readBlueprint } from './blueprints.ts';

/** 审稿所需上下文；审稿只读，不修改脚本或蓝图。 */
export interface BuildReviewDeps {
  blueprintsRoot: string;
  blueprintId: string;
  sessionId: string;
  revision: number;
  mcBuild: McBuild;
  mc: () => string | null;
  /** 可选：完整 preview 参数数组，用于裁剪、透视、标尺、分组高亮等细节审查。 */
  previewArgs?: readonly string[];
}

/** 读一个可选文本文件；缺失时给可读占位，不让审稿失败。 */
function textFile(path: string | null | undefined): string {
  return path != null && existsSync(path) ? readFileSync(path, 'utf8') : '（没有对应文件）';
}

/** 路径是否落在工作区内；`target` 相对 `root` 解析。 */
function within(root: string, target: string): boolean {
  const full = resolve(root, target);
  return full === root || full.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}

/** 蓝图目录里不能被预览覆盖的核心文件。 */
const BLUEPRINT_CORE_FILES = ['script.js', 'plan.schem', 'meta.json', 'undo.jsonl', 'undo.mode'] as const;

interface PreviewOut {
  /** 用户给的原始输出值，报错时只回显它。 */
  value: string;
  /** 按蓝图目录 resolve 后的绝对路径，用于冲突比较。 */
  target: string;
}

/** 校验 preview 的 `-o/--out`：必须在蓝图目录内，不能是目录或核心文件，且必须是 .png。 */
function previewOutTarget(root: string, value: string | undefined): { problem: string } | PreviewOut {
  if (value == null) return { problem: '审稿失败：预览输出路径越界：（缺路径）' };
  if (!within(root, value)) return { problem: `审稿失败：预览输出路径越界：${value}` };
  const target = resolve(root, value);
  if (BLUEPRINT_CORE_FILES.some((name) => target === resolve(root, name))) {
    return { problem: `审稿失败：预览输出路径不能覆盖核心文件：${value}` };
  }
  if (
    value.endsWith('/') ||
    value.endsWith('\\') ||
    target === root ||
    (existsSync(target) && statSync(target).isDirectory())
  ) {
    return { problem: `审稿失败：预览输出路径不能是目录：${value}` };
  }
  if (!/\.png$/i.test(value)) {
    return { problem: `审稿失败：预览输出路径必须是 .png 文件：${value}` };
  }
  return { value, target };
}

/** 校验完整 preview 参数；失败时返回给模型看的失败文本（不含路径），通过时带出所有输出路径。 */
function checkPreviewArgs(dir: string, args: readonly string[]): { problem: string | null; outputs: PreviewOut[] } {
  if (args[0] !== 'preview') return { problem: '审稿失败：详细预览只允许 preview 子命令', outputs: [] };
  const root = resolve(dir);
  const outputs: PreviewOut[] = [];
  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--json') {
      return { problem: '审稿失败：详细预览不能使用 --json（结构化输出会把绝对路径带回报告）', outputs: [] };
    }
    if (arg === '--manifest' || arg.startsWith('--manifest=')) {
      return { problem: '审稿失败：详细预览不能使用 --manifest（由系统内部使用）', outputs: [] };
    }
    if (arg === '-o' || arg === '--out') {
      const checked = previewOutTarget(root, args[++i]);
      if ('problem' in checked) return { problem: checked.problem, outputs: [] };
      outputs.push(checked);
    } else if (!arg.startsWith('-') && /[\\/]|\.(schem|png)$/i.test(arg) && !within(root, arg)) {
      return { problem: `审稿失败：预览输入路径越界：${arg}`, outputs: [] };
    }
  }
  return { problem: null, outputs };
}

/** 输出路径是否覆盖本次编译自检产出的文件；按 resolve 后的路径比较，不回显自检路径。 */
function previewOutConflict(
  root: string,
  outputs: readonly PreviewOut[],
  selfcheck: BuildJson['selfcheck'],
): string | null {
  if (selfcheck == null || outputs.length === 0) return null;
  const produced = new Set<string>();
  for (const image of selfcheck.images ?? []) {
    if (image.path != null && image.path !== '') produced.add(resolve(root, image.path));
  }
  for (const path of [selfcheck.asciiPath, selfcheck.planPath]) {
    if (path != null && path !== '') produced.add(resolve(root, path));
  }
  for (const out of outputs) {
    if (produced.has(out.target)) {
      return `审稿失败：预览输出路径与本次编译自检产物冲突：${out.value}`;
    }
  }
  return null;
}

/**
 * 审稿主流程：重新编译 → check → 可选 preview → 汇总文本/图片。
 *
 * 编译失败直接返回失败回执；check 失败不阻断，把输出原样写进报告；
 * `previewArgs` 只允许 `preview` 子命令，拒绝 `--json` / `--manifest`，
 * 且输入/输出路径都必须落在蓝图目录内；输出必须是 .png 且不能覆盖蓝图核心文件，
 * 也不能与本次编译自检产出的文件冲突。参数不合格时不启动任何子进程。
 */
export async function reviewBuild(deps: BuildReviewDeps): Promise<ToolOutcome> {
  const meta = readBlueprint(deps.blueprintsRoot, deps.blueprintId);
  if (meta == null) return { text: `审稿失败：没有这个蓝图：${deps.blueprintId}`, images: [] };
  const mc = deps.mc();
  if (mc == null) return { text: '审稿失败：还不知道目标 Minecraft 版本', images: [] };
  const dir = meta.dir;

  let previewArgv: string[] | null = null;
  let previewOuts: PreviewOut[] = [];
  if (deps.previewArgs != null) {
    const args = [...deps.previewArgs];
    const checked = checkPreviewArgs(dir, args);
    if (checked.problem != null) return { text: checked.problem, images: [] };
    previewArgv = args;
    previewOuts = checked.outputs;
  }

  const built = await deps.mcBuild.build('script.js', 'plan.schem', {
    mc,
    cwd: dir,
    importRoot: resolve(dirname(deps.blueprintsRoot)),
  });
  if (!built.ok) {
    return { text: `审稿失败：编译退出码 ${built.code}\n${built.stderr || built.stdout}`, images: [] };
  }
  const summary = built.json;
  const selfcheck = summary.selfcheck ?? null;
  if (previewArgv != null) {
    const conflict = previewOutConflict(resolve(dir), previewOuts, selfcheck);
    if (conflict != null) return { text: conflict, images: [] };
  }

  const checked = await deps.mcBuild.run(['check', 'plan.schem', '--json'], dir);
  let checkText: string;
  if (checked.code === 0) {
    checkText = checked.stdout;
  } else {
    checkText = `check 退出码 ${checked.code}\n${checked.stderr || checked.stdout}`;
  }

  let detailText = '';
  let detailImages: ToolImage[] = [];
  let previewMissing: string[] = [];
  if (previewArgv != null) {
    const preview = await runMcBuildWithImages(deps.mcBuild, previewArgv, dir);
    detailImages = preview.images;
    previewMissing = preview.missing;
    detailText = `详细预览（退出码 ${preview.result.code}）：\n${preview.result.stdout}${preview.result.stderr === '' ? '' : `\n[stderr]\n${preview.result.stderr}`}`;
  }
  const selfcheckAttachments = loadImageAttachments(selfcheck?.images ?? [], dir);
  const outputImages: ToolImage[] = [...selfcheckAttachments.images, ...detailImages];
  const missingImages = [...selfcheckAttachments.missing, ...previewMissing];
  const labels = outputImages.map((image) => image.label ?? '（无标签）');
  const materials =
    selfcheck?.materials != null && selfcheck.materials.length > 0
      ? materialsToRecord(selfcheck.materials)
      : meta.materials;
  const warnings = [...(summary.warnings ?? []), ...(selfcheck?.warnings ?? [])];
  const lines = [
    `建筑审稿：${deps.sessionId} revision ${deps.revision} / ${meta.id}`,
    `原始需求：${meta.brief}`,
    `标签：${meta.tags.join(', ') || '（无）'}`,
    `可复用：${meta.reusable ? '是' : '否'}`,
    `尺寸：${summary.size ? `${summary.size.x}x${summary.size.y}x${summary.size.z}` : '未知'}`,
    `非空气方块：${summary.nonAir ?? meta.blocks}`,
    `palette：${summary.paletteSize ?? '未知'}`,
    `材料：${JSON.stringify(materials, null, 2)}`,
    '',
    `SELFCHECK ${selfcheck == null ? '未返回' : selfcheck.ok === true ? 'OK' : 'FAIL'}`,
    `错误：${JSON.stringify(selfcheck?.errors ?? [], null, 2)}`,
    `警告：${JSON.stringify(warnings, null, 2)}`,
    '',
    'CHECK：',
    checkText,
    '',
    'ASCII 侧影：',
    textFile(selfcheck?.asciiPath),
    '',
    'ASCII 平面图：',
    textFile(selfcheck?.planPath),
    ...(detailText === '' ? [] : ['', detailText]),
    '',
    `已附图片（按顺序）：${labels.length === 0 ? '（无）' : labels.join('、')}`,
    ...(missingImages.length === 0 ? [] : [`缺失图片：${missingImages.join('、')}`]),
  ];
  return { text: lines.join('\n'), images: outputImages };
}
