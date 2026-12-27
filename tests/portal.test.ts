/** BuildNetherPortal：材料/维度/选址校验与停手。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildNetherPortal,
  portalDimensionProblem,
  portalMaterialProblem,
  selectPortalSite,
  stopNetherPortal,
} from '../src/body/portal.ts';

const context = (): any => ({ signal: new AbortController().signal, checkpoint: () => {} });

function makeItem(name: string, count: number, slot: number): any {
  return { name, count, slot };
}

function makeBot(items: any[], dimension = 'minecraft:overworld', solid = false): any {
  return {
    game: { dimension, minY: -64 },
    health: 20,
    entity: { position: { x: 0.5, y: 64, z: 0.5 }, width: 0.6 },
    inventory: { items: () => items },
    pathfinder: { stop: () => {}, goto: async () => {} },
    blockAt: (position: { x: number; y: number; z: number }) => {
      if (solid) return { name: 'stone', position, boundingBox: 'block' };
      if (position.y === 63) return { name: 'stone', position, boundingBox: 'block' };
      if (position.y < 63) return { name: 'stone', position, boundingBox: 'block' };
      return { name: 'air', position, boundingBox: 'empty' };
    },
  };
}

test('建门材料：缺什么报什么；齐全时通过', () => {
  const empty = portalMaterialProblem(makeBot([]));
  assert.match(empty, /岩浆桶 0\/10/);
  assert.match(empty, /水桶 0\/1/);
  assert.match(empty, /打火石 0\/1/);
  assert.match(empty, /模具方块 0\/80/);

  const casting = [
    ...Array.from({ length: 10 }, (_, i) => makeItem('lava_bucket', 1, 10 + i)),
    makeItem('water_bucket', 1, 20),
    makeItem('flint_and_steel', 1, 21),
    makeItem('dirt', 80, 22),
  ];
  assert.equal(portalMaterialProblem(makeBot(casting)), '');

  const obsidian = [makeItem('obsidian', 10, 10), makeItem('flint_and_steel', 1, 20), makeItem('dirt', 10, 21)];
  assert.equal(portalMaterialProblem(makeBot(obsidian)), '');
});

test('建门维度：非主世界直接拒绝（下界说明水会蒸发）', () => {
  assert.match(portalDimensionProblem(makeBot([], 'minecraft:the_nether')), /下界水会蒸发/);
  assert.match(portalDimensionProblem(makeBot([], 'minecraft:the_end')), /传送门必须在主世界浇筑/);
  assert.equal(portalDimensionProblem(makeBot([], 'overworld')), '');
  assert.equal(portalDimensionProblem(makeBot([], 'minecraft:overworld')), '');
});

test('选址：找到 4×5 平整场地；全实心时返回 null', () => {
  const site = selectPortalSite(makeBot([]), 8);
  assert.ok(site != null);
  assert.ok(site!.axis === 'x' || site!.axis === 'z');
  assert.equal(selectPortalSite(makeBot([], 'overworld', true), 8), null);
});

test('建门：缺料不动工；非主世界不动工', async () => {
  const missing = await buildNetherPortal(makeBot([]), context(), 8);
  assert.match(missing, /材料不够/);
  const nether = await buildNetherPortal(makeBot([], 'the_nether'), context(), 8);
  assert.match(nether, /下界水会蒸发/);
  const end = await buildNetherPortal(makeBot([], 'the_end'), context(), 8);
  assert.match(end, /传送门必须在主世界浇筑/);
});

test('停手：收水不拆 obsidian，回执带场地', async () => {
  const text = await stopNetherPortal(makeBot([]), { site: { origin: { x: 2, y: 64, z: 0 }, axis: 'x' } });
  assert.match(text, /已停手/);
  assert.match(text, /obsidian 保留/);
  assert.match(text, /2,64,0/);
});
