/**
 * 可复用组件库：`bots/<name>/build/library/`，与 blueprints / sessions 同级。
 *
 * 库内容 = 所有有效可复用（meta reusable === true 且已有 plan.schem）的蓝图镜像：
 *   <library>/<blueprintId>.schem   蓝图 plan.schem 的拷贝（写临时文件再 rename）
 *   <library>/<blueprintId>.json    蓝图元数据 BlueprintMeta 的拷贝（写临时文件再 rename）
 * 扁平目录便于 mc-build `assets` 扫描 `.schem`。
 *
 * 同步接口：
 * - `syncBlueprintLibrary` 同步单个条目，失败抛错（错误文本已清理宿主绝对路径）；
 * - `syncLibrary` 全量同步，不抛异常，逐项隔离失败并返回结构化结果；
 * - 面向模型/日志的错误文本用 `sanitizeErrorText` 把宿主路径替换成语义化位置。
 */
import { randomBytes } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import type { Dirent } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { checkedBlueprintDir, isBlueprintReusable, readBlueprint, updateBlueprint, writeMeta } from './blueprints.ts';
import type { Blueprint } from './blueprints.ts';

/** `<botDir>/build/library`：由蓝图根的父目录推导，与 blueprints 同级。 */
export function libraryRoot(blueprintsRoot: string): string {
  return join(dirname(blueprintsRoot), 'library');
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 统一清理面向模型/日志的错误文本里的宿主绝对路径：
 * - 组件库路径 → `build/library`
 * - 蓝图根 → `build/blueprints`
 * - 蓝图目录 → `蓝图 <id>`
 * - 其它被单引号/双引号包裹的 POSIX 绝对路径（可含空格）→ 引号内整体替换为 `[路径]`
 * - 其它遗留的无引号 POSIX 绝对路径 → `[路径]`
 */
export function sanitizeErrorText(text: string, blueprintsRoot: string): string {
  let out = text;
  const blueprintRoots = [...new Set([blueprintsRoot, resolve(blueprintsRoot)].filter((root) => root !== ''))].sort(
    (a, b) => b.length - a.length,
  );
  for (const root of blueprintRoots) {
    out = out.replace(new RegExp(`${escapeRegExp(root)}[\\\\/]([^\\\\/\\s'"\`,;:()<>]+)`, 'g'), '蓝图 $1');
  }
  const replacements: Array<{ from: string; to: string }> = [];
  for (const root of blueprintRoots) replacements.push({ from: root, to: 'build/blueprints' });
  const lib = libraryRoot(blueprintsRoot);
  for (const root of new Set([lib, resolve(lib)])) {
    if (root !== '') replacements.push({ from: root, to: 'build/library' });
  }
  replacements.sort((a, b) => b.from.length - a.from.length);
  for (const { from, to } of replacements) out = out.split(from).join(to);
  out = out.replace(/(['"])(\/[^'"\r\n]*)\1/g, '$1[路径]$1');
  out = out.replace(/(^|[\s'"`(=:：,，[])(\/(?:[^\s/'"`()<>:,;]+\/)+[^\s/'"`()<>:,;]*)/g, '$1[路径]');
  return out;
}

/** 库内一个蓝图条目的两个受管文件；id 非法（越出蓝图根）直接抛错。 */
function entryPaths(blueprintsRoot: string, id: string): { schem: string; meta: string } {
  if (checkedBlueprintDir(blueprintsRoot, id) == null) throw new Error(`蓝图 id 越界：${id}`);
  const lib = libraryRoot(blueprintsRoot);
  return { schem: join(lib, `${id}.schem`), meta: join(lib, `${id}.json`) };
}

/** 确保组件库根目录可用；失败抛带语义路径的错误。 */
function ensureLibraryDir(blueprintsRoot: string): string {
  const lib = libraryRoot(blueprintsRoot);
  try {
    mkdirSync(lib, { recursive: true });
    if (!statSync(lib).isDirectory()) throw new Error('路径不是目录');
  } catch (error: unknown) {
    throw new Error(`组件库目录不可用：${sanitizeErrorText(errorText(error), blueprintsRoot)}`);
  }
  return lib;
}

/** 本机制发布用的临时文件：`.<id>.<suffix>.schem.tmp` / `.json.tmp`（也覆盖无 suffix 的旧命名）。 */
const TEMP_FILE_PATTERN = /^\..+\.(?:schem|json)\.tmp$/;

/** 删除一个受管普通文件；不存在或不是普通文件（如目录障碍物）不动。返回错误文本或 null。 */
function removeManagedFile(path: string): string | null {
  try {
    if (!existsSync(path)) return null;
    if (!lstatSync(path).isFile()) return null;
    rmSync(path, { force: true });
    return null;
  } catch (error: unknown) {
    return errorText(error);
  }
}

/**
 * 发布一个蓝图条目：两个文件先写临时文件再 rename 到目标名。
 *
 * 第二个 rename 失败时清掉已替换的 schem 与残留的旧 meta，让条目整体缺失而不是留下
 * 新旧不匹配的一对；目录类障碍物不归本机制删除。
 */
function publishEntry(blueprintsRoot: string, blueprint: Blueprint): void {
  const source = join(blueprint.dir, 'plan.schem');
  if (!existsSync(source)) throw new Error(`蓝图 ${blueprint.id} 没有 plan.schem，不能发布到组件库`);
  const target = entryPaths(blueprintsRoot, blueprint.id);
  const lib = ensureLibraryDir(blueprintsRoot);
  const { dir: _dir, ...meta } = blueprint;
  const suffix = randomBytes(4).toString('hex');
  const schemTmp = join(lib, `.${blueprint.id}.${suffix}.schem.tmp`);
  const metaTmp = join(lib, `.${blueprint.id}.${suffix}.json.tmp`);
  let schemReplaced = false;
  try {
    copyFileSync(source, schemTmp);
    writeFileSync(metaTmp, `${JSON.stringify(meta, null, 2)}\n`);
    renameSync(schemTmp, target.schem);
    schemReplaced = true;
    renameSync(metaTmp, target.meta);
  } catch (error: unknown) {
    const cleanupPaths = [schemTmp, metaTmp];
    if (schemReplaced) cleanupPaths.push(target.schem, target.meta);
    const cleanupErrors: string[] = [];
    for (const path of cleanupPaths) {
      const failure = removeManagedFile(path);
      if (failure != null) cleanupErrors.push(failure);
    }
    const reason = sanitizeErrorText(errorText(error), blueprintsRoot);
    const cleanupNote =
      cleanupErrors.length === 0
        ? ''
        : `；清理组件库残留失败：${sanitizeErrorText(cleanupErrors.join('；'), blueprintsRoot)}`;
    throw new Error(`蓝图 ${blueprint.id} 同步到组件库失败：${reason}${cleanupNote}`);
  }
}

/** 撤回一个条目：只删本库管理的 `<id>.schem` / `<id>.json`，其它文件不动。 */
function withdrawEntry(blueprintsRoot: string, id: string): void {
  const target = entryPaths(blueprintsRoot, id);
  rmSync(target.schem, { force: true });
  rmSync(target.meta, { force: true });
}

export type LibrarySyncResult = 'published' | 'removed';

export interface LibrarySyncError {
  id?: string;
  message: string;
}

/**
 * 按当前 meta 同步单个蓝图条目。
 *
 * 有效可复用才发布；否则只撤回库条目（不因缺 plan.schem 报错，显式声明可复用的入口会先拒绝）。
 * 蓝图目录存在但 meta 不可读时拒绝撤回，避免误删组件库条目。
 */
export function syncBlueprintLibrary(blueprintsRoot: string, id: string): LibrarySyncResult {
  const dir = checkedBlueprintDir(blueprintsRoot, id);
  if (dir == null) throw new Error(`蓝图 id 越界：${id}`);
  ensureLibraryDir(blueprintsRoot);
  const blueprint = readBlueprint(blueprintsRoot, id);
  if (blueprint == null) {
    let isDir = false;
    try {
      isDir = existsSync(dir) && statSync(dir).isDirectory();
    } catch {
      isDir = false;
    }
    if (isDir) throw new Error(`蓝图 ${id} 元数据不可读，跳过组件库同步`);
    try {
      withdrawEntry(blueprintsRoot, id);
    } catch (error: unknown) {
      throw new Error(`蓝图 ${id} 移出组件库失败：${sanitizeErrorText(errorText(error), blueprintsRoot)}`);
    }
    return 'removed';
  }
  if (isBlueprintReusable(blueprint)) {
    publishEntry(blueprintsRoot, blueprint);
    return 'published';
  }
  try {
    withdrawEntry(blueprintsRoot, id);
  } catch (error: unknown) {
    throw new Error(`蓝图 ${id} 移出组件库失败：${sanitizeErrorText(errorText(error), blueprintsRoot)}`);
  }
  return 'removed';
}

export interface LibrarySyncSummary {
  published: string[];
  removed: string[];
  errors: LibrarySyncError[];
}

/**
 * 全量同步：库内容 = 所有有效可复用蓝图的镜像。
 *
 * 不抛异常：库根不可用、单条发布/撤回失败、清理失败都记入 errors 并继续其它条目。
 * 库内不受管条目（reusable 已取消、蓝图目录消失、缺 plan.schem 等）只删 `<id>.schem` /
 * `<id>.json`；蓝图目录仍在但 meta 不可读的条目跳过不删；本机制残留的 `.tmp` 清理；
 * 其它扩展名文件原样保留。
 */
export function syncLibrary(blueprintsRoot: string): LibrarySyncSummary {
  const result: LibrarySyncSummary = { published: [], removed: [], errors: [] };
  const lib = libraryRoot(blueprintsRoot);
  try {
    ensureLibraryDir(blueprintsRoot);
  } catch (error: unknown) {
    result.errors.push({ message: sanitizeErrorText(errorText(error), blueprintsRoot) });
    return result;
  }

  const desired = new Map<string, Blueprint>();
  const unreadable = new Set<string>();
  let entries: Dirent[];
  try {
    entries = existsSync(blueprintsRoot) ? readdirSync(blueprintsRoot, { withFileTypes: true }) : [];
  } catch (error: unknown) {
    result.errors.push({ message: `读取蓝图目录失败：${sanitizeErrorText(errorText(error), blueprintsRoot)}` });
    return result;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const blueprint = readBlueprint(blueprintsRoot, entry.name);
    if (blueprint == null) {
      unreadable.add(entry.name);
      result.errors.push({ id: entry.name, message: `蓝图 ${entry.name} 元数据不可读，跳过组件库同步` });
      continue;
    }
    if (!isBlueprintReusable(blueprint)) continue;
    if (checkedBlueprintDir(blueprintsRoot, blueprint.id) == null) continue;
    desired.set(blueprint.id, blueprint);
  }

  for (const [id, blueprint] of desired) {
    try {
      publishEntry(blueprintsRoot, blueprint);
      result.published.push(id);
    } catch (error: unknown) {
      result.errors.push({ id, message: sanitizeErrorText(errorText(error), blueprintsRoot) });
    }
  }

  let libEntries: Dirent[];
  try {
    libEntries = readdirSync(lib, { withFileTypes: true });
  } catch (error: unknown) {
    result.errors.push({ message: `读取组件库目录失败：${sanitizeErrorText(errorText(error), blueprintsRoot)}` });
    return result;
  }
  for (const entry of libEntries) {
    if (!entry.isFile()) continue;
    const name = entry.name;
    if (TEMP_FILE_PATTERN.test(name)) {
      const failure = removeManagedFile(join(lib, name));
      if (failure != null) {
        result.errors.push({
          message: `清理组件库临时文件 ${name} 失败：${sanitizeErrorText(failure, blueprintsRoot)}`,
        });
      }
      continue;
    }
    let id: string | null = null;
    if (name.endsWith('.schem')) id = name.slice(0, -'.schem'.length);
    else if (name.endsWith('.json')) id = name.slice(0, -'.json'.length);
    if (id == null || desired.has(id) || unreadable.has(id)) continue;
    try {
      rmSync(join(lib, name), { force: true });
      result.removed.push(name);
    } catch (error: unknown) {
      result.errors.push({
        id,
        message: `清理组件库条目 ${name} 失败：${sanitizeErrorText(errorText(error), blueprintsRoot)}`,
      });
    }
  }
  return result;
}

/**
 * 主模型设置蓝图可复用并同步组件库；库同步失败时回滚 meta 并抛出清理过路径的原错误。
 *
 * 主模型声明 true 时写入 `reusableByMain: true` 锁定优先级（后续子模型交付不得改回 false）；
 * 取消 false 时移除该字段，让后续交付重新按自己的声明决定。
 */
export function setBlueprintReusable(blueprintsRoot: string, id: string, reusable: boolean): Blueprint {
  if (checkedBlueprintDir(blueprintsRoot, id) == null) throw new Error(`蓝图 id 越界：${id}`);
  const before = readBlueprint(blueprintsRoot, id);
  if (before == null) throw new Error(`没有这个蓝图：${id}`);
  if (reusable && !existsSync(join(before.dir, 'plan.schem'))) {
    throw new Error(`蓝图 ${id} 还没有 plan.schem，不能声明可复用`);
  }
  const { dir: _dir, ...beforeMeta } = before;
  let updated: Blueprint | null;
  try {
    updated = updateBlueprint(
      blueprintsRoot,
      id,
      reusable ? { reusable: true, reusableByMain: true } : { reusable: false, reusableByMain: undefined },
    );
  } catch (error: unknown) {
    throw new Error(sanitizeErrorText(errorText(error), blueprintsRoot));
  }
  if (updated == null) throw new Error(`蓝图 ${id} 的 meta 写不进去`);
  try {
    syncBlueprintLibrary(blueprintsRoot, id);
  } catch (error: unknown) {
    const reason = sanitizeErrorText(errorText(error), blueprintsRoot);
    let rollbackNote = '';
    try {
      writeMeta(before.dir, beforeMeta);
      try {
        syncBlueprintLibrary(blueprintsRoot, id);
      } catch {
        // 回滚后的组件库同步失败不掩盖原错误；下次全量同步会按恢复后的 meta 修正组件库。
      }
    } catch (rollbackError: unknown) {
      rollbackNote = `；回滚蓝图 meta 也失败：${sanitizeErrorText(errorText(rollbackError), blueprintsRoot)}`;
    }
    throw new Error(`${reason}${rollbackNote}`);
  }
  return updated;
}
