/**
 * 真机落地垫矩阵：逐项给物品，从同一高度落下，看 mlgWithBest 放了什么。
 *
 *   MC_PORT=25565 node scripts/mlg-smoke.ts
 *
 * 只做“有没有放下去/人有没有活下来”的事实记录；不把未验证项伪装成可用。
 * 需要 RCON 给物品、传送、铺平台。
 */
import { createBody } from '../src/body/index.ts';
import { mlgWithBest } from '../src/body/mlg.ts';
import { rconCommand } from './rcon.ts';

const HOST = process.env.MC_HOST ?? '127.0.0.1';
const PORT = Number(process.env.MC_PORT ?? 25565);
const USERNAME = process.env.MC_USERNAME ?? 'MlgSmoke';
const AREA_X = Number(process.env.SMOKE_X ?? 2000);
const AREA_Y = Number(process.env.SMOKE_Y ?? 120);
const AREA_Z = Number(process.env.SMOKE_Z ?? 2000);
const FALL_Y = AREA_Y + 30;

const items = [
  'water_bucket',
  'powder_snow_bucket',
  'cobweb',
  'slime_block',
  'oak_boat',
  'hay_block',
  'honey_block',
  'red_bed',
  'scaffolding',
];

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const body = createBody({
  host: HOST,
  port: PORT,
  username: USERNAME,
  goal: () => '落地垫矩阵',
  combat: false,
  onEvent: () => {},
});

try {
  await body.whenSpawned();
  const bot = body.raw() as any;
  await rconCommand(`effect give ${USERNAME} minecraft:resistance 999 4 true`);
  await rconCommand(
    `fill ${AREA_X - 3} ${AREA_Y - 1} ${AREA_Z - 3} ${AREA_X + 3} ${AREA_Y - 1} ${AREA_Z + 3} minecraft:stone`,
  );
  await rconCommand(
    `fill ${AREA_X - 3} ${AREA_Y} ${AREA_Z - 3} ${AREA_X + 3} ${FALL_Y + 4} ${AREA_Z + 3} minecraft:air`,
  );

  for (const item of items) {
    await rconCommand(`clear ${USERNAME}`);
    await rconCommand(`give ${USERNAME} minecraft:${item} 1`);
    await rconCommand(`tp ${USERNAME} ${AREA_X + 0.5} ${FALL_Y} ${AREA_Z + 0.5}`);
    await sleep(250);
    let used = false;
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const entity = bot.entity;
      if (entity == null || entity.onGround === true) break;
      if (Number(entity.velocity?.y ?? 0) < -0.8) {
        used = (await mlgWithBest(bot)) || used;
      }
      await sleep(30);
    }
    const ground = bot.blockAt(bot.entity.position.offset(0, -1, 0))?.name ?? '?';
    console.log(`[${item}] used=${used ? 'yes' : 'no'} health=${Math.round(Number(bot.health ?? 0))} ground=${ground}`);
    await sleep(500);
  }
} finally {
  body.close();
}
