/**
 * viewer 的实体模型补丁。
 *
 * prismarine-viewer 1.33 的 `entities.json` 里 zombie/husk/drowned/zombie_villager
 * 的模型在本机 THREE 渲染链下会塌成一个方块（骨骼/UV 与该版本不兼容）。
 * 它们本来就是玩家骨架，直接复用 `player` 的 geometry（保留自己的贴图路径）即可
 * 正常渲染。纯数据补丁，不改 Entity.js。
 *
 * 另外 `Entity.js` 的 getMesh 按 bones 数组顺序直接取 `bones[parent]` 建父子关系：
 * 现有 entities.json（包括 player 骨架）不少模型把子骨骼排在父骨骼前面，会抛
 * `Cannot read properties of undefined (reading 'add')` 并退回占位方块。这里统一
 * 把每个模型的 bones 排成“父骨骼先于子骨骼”。
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
/** 需要换成 player 骨架的实体：它们本来就是玩家模型。 */
const COMPATIBLE_GEOMETRY = ['zombie', 'husk', 'drowned', 'zombie_villager'];

/**
 * viewer 的 entities.json 缺这些常见实体，`new Entity()` 会抛错并 console.log，
 * 屏幕上退回品红方块、日志被刷屏。借一个形状相近的现有模型补上。
 */
const FALLBACK_MODELS: Readonly<Record<string, string>> = {
  axolotl: 'tropical_fish',
  glow_squid: 'squid',
  item: 'egg',
  falling_block: 'slime',
  bogged: 'skeleton',
  frog: 'slime',
  trader_llama: 'llama',
};

/** 把一份 geometry 的 bones 拓扑排序成父骨骼在前（保持兄弟间原顺序）。 */
function orderBonesParentsFirst(geometry: any): void {
  const bones = Array.isArray(geometry?.bones) ? (geometry.bones as any[]) : null;
  if (bones == null || bones.length === 0) return;
  const byName = new Map<string, any>();
  for (const bone of bones) if (bone?.name != null) byName.set(String(bone.name), bone);
  const ordered: any[] = [];
  const state = new Map<string, 1 | 2>(); // 1 = 正在访问（环检测），2 = 已排好
  const visit = (bone: any): void => {
    const name = String(bone?.name ?? '');
    if (name === '') return;
    const mark = state.get(name);
    if (mark === 2) return;
    if (mark === 1) {
      // 父链成环是坏数据：断开父引用并终止递归。
      bone.parent = undefined;
      return;
    }
    state.set(name, 1);
    const parent = bone.parent == null ? null : byName.get(String(bone.parent));
    if (parent == null) {
      if (bone.parent != null) bone.parent = undefined; // 父骨骼不存在：断开，别让渲染层取 undefined
    } else if (parent !== bone) {
      visit(parent);
    } else {
      bone.parent = undefined;
    }
    state.set(name, 2);
    ordered.push(bone);
  };
  for (const bone of bones) visit(bone);
  geometry.bones = ordered;
}

function orderAllModels(models: Record<string, any>): void {
  for (const model of Object.values(models)) {
    for (const geometry of Object.values(model?.geometry ?? {}) as any[]) {
      orderBonesParentsFirst(geometry);
    }
  }
}

/** 把已知坏掉的实体模型换成 player 骨架并补齐缺失模型；返回被补丁的名字。 */
export function patchViewerEntityModels(): string[] {
  try {
    const models = require('prismarine-viewer/viewer/lib/entity/entities.json') as Record<string, any>;
    const player = models.player?.geometry;
    if (player == null) return [];
    const patched: string[] = [];
    for (const name of COMPATIBLE_GEOMETRY) {
      const model = models[name];
      if (model == null || model.geometry === player) continue;
      model.geometry = JSON.parse(JSON.stringify(player));
      patched.push(name);
    }
    for (const [name, base] of Object.entries(FALLBACK_MODELS)) {
      if (models[name] != null) continue;
      const source = models[base];
      if (source == null) continue;
      models[name] = JSON.parse(JSON.stringify(source));
      patched.push(name);
    }
    orderAllModels(models);
    return patched;
  } catch {
    // 补丁失败不影响截图链：只是这些 mob 继续是方块。
    return [];
  }
}
