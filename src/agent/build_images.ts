/**
 * 建筑图片注入：把 mc-build 产出的 PNG 直接变成工具回执里的图片附件。
 *
 * 哪些图由 mc-build 自己说：runMcBuildWithImages 给 build / preview 自动追加
 * `--manifest <临时文件>`，mc-build 把与 `--json` 相同的结构化结果写进文件；
 * 本模块只读清单里的图片路径，不猜文件名、不扫描工作区（多个设计会话并发互不干扰）。
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import type { McBuild, RunResult } from '../body/mcbuild.ts';
import type { ToolImage } from '../shared/tools.ts';

/** 清单里的一条图片引用：view 是六视角名，path 是落盘路径（只在代理内部用，不返回模型）。 */
export interface ImageRef {
  view?: string;
  path?: string;
}

interface BuildManifestImages {
  selfcheck?: { images?: ImageRef[] } | null;
  shots?: ImageRef[];
}

function refsFromManifest(manifest: BuildManifestImages): ImageRef[] {
  return [...(manifest.selfcheck?.images ?? []), ...(manifest.shots ?? [])];
}

/** 附件与缺失标签：缺失项只带标签（视角名或文件名），不把落盘路径漏给模型。 */
export interface ImageAttachments {
  images: ToolImage[];
  missing: string[];
}

function imageLabel(ref: ImageRef): string {
  if (ref.view != null && ref.view !== '') return ref.view;
  if (ref.path != null && ref.path !== '') return basename(ref.path);
  return '（未知图片）';
}

/**
 * 读图片文件并编码为附件；清单列了但文件不存在的条目记进 missing（不阻断工具回执）。
 * 相对路径按 cwd 解析（未给 cwd 时按当前进程工作目录）。
 */
export function loadImageAttachments(refs: readonly ImageRef[], cwd?: string): ImageAttachments {
  const images: ToolImage[] = [];
  const missing: string[] = [];
  for (const ref of refs) {
    const label = imageLabel(ref);
    const path = ref.path == null || ref.path === '' ? null : resolve(cwd ?? '.', ref.path);
    if (path == null || !existsSync(path)) {
      missing.push(label);
      continue;
    }
    images.push({
      data: readFileSync(path).toString('base64'),
      mimeType: 'image/png',
      label,
    });
  }
  return { images, missing };
}

/**
 * 调 mc-build 的 build / preview，同时取回它本次产出的图片。
 * `--manifest` 紧跟子命令：调用方末尾若有缺值选项，不会把临时路径吞成它的值。
 * 清单不存在（命令失败、没产出图）就没有图片；清单损坏是 bug，显式抛出。
 */
export async function runMcBuildWithImages(
  mcBuild: McBuild,
  argv: readonly string[],
  cwd: string,
): Promise<{ result: RunResult; images: ToolImage[]; missing: string[] }> {
  const manifestPath = join(tmpdir(), `mc-build-manifest-${randomBytes(8).toString('hex')}.json`);
  const [verb, ...rest] = argv;
  try {
    const result = await mcBuild.run([verb, '--manifest', manifestPath, ...rest], cwd);
    if (!existsSync(manifestPath)) return { result, images: [], missing: [] };
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as BuildManifestImages;
    const { images, missing } = loadImageAttachments(refsFromManifest(manifest), cwd);
    return { result, images, missing };
  } finally {
    try {
      rmSync(manifestPath, { force: true });
    } catch {
      // 临时清单清理失败不影响本次回执。
    }
  }
}
