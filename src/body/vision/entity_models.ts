/**
 * viewer 的实体模型补丁。
 *
 * prismarine-viewer 1.33 的 `entities.json` 里 zombie/husk/drowned/zombie_villager
 * 的模型在本机 THREE 0.128 + 当前渲染链下会塌成一个方块（骨骼/UV 与该版本不兼容）。
 * 它们本来就是玩家骨架，直接复用 `player` 的 geometry（保留自己的贴图路径）即可
 * 正常渲染。纯数据补丁，不改 Entity.js。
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
};

/** 把已知坏掉的实体模型换成 player 骨架；返回被替换的名字。 */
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
    return patched;
  } catch {
    // 补丁失败不影响截图链：只是这些 mob 继续是方块。
    return [];
  }
}
