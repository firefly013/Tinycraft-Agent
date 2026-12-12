/** FindFortress：下界校验、直线推进、发现报告与停手。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { findFortress, stopFindFortress } from '../src/body/fortress.ts';

const context = (): any => ({ signal: new AbortController().signal, checkpoint: () => {} });

function makeBot(options: {
  dimension?: string;
  hits?: Array<{ x: number; y: number; z: number }>;
  fail?: boolean;
  checkpoints?: unknown[];
}): any {
  const checkpoints = options.checkpoints ?? [];
  const hits = options.hits ?? [];
  return {
    game: { dimension: options.dimension ?? 'minecraft:the_nether' },
    entity: { position: { x: 0.5, y: 64, z: 0.5 }, yaw: 0 },
    entities: {},
    registry: { blocksByName: { nether_bricks: { id: 1 }, spawner: { id: 2 } } },
    pathfinder: {
      stop: () => {},
      goto: async () => {
        if (options.fail === true) throw new Error('NoPath');
      },
    },
    findBlocks: (opts: { matching: number[] }) => (opts.matching.includes(1) ? hits.map((hit) => ({ ...hit })) : []),
    blockAt: (position: { x: number; y: number; z: number }) => ({
      name: 'nether_bricks',
      position,
      boundingBox: 'block',
    }),
    checkpoints,
  };
}

test('FindFortress：非下界直接拒绝', async () => {
  const text = await findFortress(makeBot({ dimension: 'overworld' }), context(), {});
  assert.match(text, /只能在下界用/);
});

test('FindFortress：走满预算没发现，明确报告走到哪', async () => {
  const bot = makeBot({});
  const text = await findFortress(bot, context(), { direction: 'x+', maxDistance: 48 });
  assert.match(text, /朝 x\+ 走了 48 格没发现/);
});

test('FindFortress：发现下界砖就报告坐标', async () => {
  const text = await findFortress(makeBot({ hits: [{ x: 20, y: 64, z: 0 }] }), context(), {
    direction: 'x+',
    maxDistance: 48,
  });
  assert.match(text, /发现下界砖\/要塞/);
  assert.match(text, /\(20, 64, 0\)/);
});

test('FindFortress：寻路失败时把原因交回模型', async () => {
  const text = await findFortress(makeBot({ fail: true }), context(), { direction: 'x+', maxDistance: 24 });
  assert.match(text, /失败/);
  assert.match(text, /NoPath/);
});

test('FindFortress：停手回执带方向与距离', async () => {
  const text = await stopFindFortress(makeBot({}), { direction: 'z-', walked: 96 });
  assert.match(text, /已停手/);
  assert.match(text, /z-/);
  assert.match(text, /96/);
});
