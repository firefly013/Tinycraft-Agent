/** viewer 实体模型补丁：骨骼先父后子、1.21.4 缺失实体有兜底模型。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { patchViewerEntityModels } from '../src/body/vision/entity_models.ts';

const require = createRequire(import.meta.url);
const models = require('prismarine-viewer/viewer/lib/entity/entities.json') as Record<string, any>;

test('viewer 实体模型补丁：所有几何的父骨骼都排在子骨骼前（Entity.getMesh 逐项建父子关系）', () => {
  patchViewerEntityModels();
  for (const [name, model] of Object.entries(models)) {
    for (const [variant, geometry] of Object.entries(model.geometry ?? {}) as Array<[string, any]>) {
      const seen = new Set<string>();
      for (const bone of geometry.bones ?? []) {
        if (bone.parent != null) {
          assert.ok(
            seen.has(bone.parent),
            `${name}/${variant}: 骨骼 ${bone.name} 的父骨骼 ${bone.parent} 必须排在它前面`,
          );
        }
        seen.add(bone.name);
      }
    }
  }
});

test('viewer 实体模型补丁：1.21.4 缺失实体有兜底模型，加载渲染不再抛 Unknown entity', () => {
  patchViewerEntityModels();
  for (const name of ['bogged', 'frog', 'trader_llama']) {
    assert.ok(models[name] != null, `${name} 应该补上兜底模型`);
    assert.ok(Object.keys(models[name].geometry ?? {}).length > 0, `${name} 兜底模型有几何`);
  }
});
