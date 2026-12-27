/**
 * 真机建门 smoke：给材料 → BuildNetherPortal → 断言门被点亮并进入下界。
 *
 * 前置：一个 1.21.4 服务器，开启 RCON；测试区域可以是世界任意一块平地，
 * 脚本会用 /fill 铺平台并清空上方。需要 RCON 权限给材料/传送。
 *
 *   RCON_PORT=25575 RCON_PASSWORD=tinycraft MC_PORT=25565 node scripts/portal-smoke.ts
 *
 * 这是长跑验收，不进 CI。
 */
import { createBody } from '../src/body/index.ts';
import type { ActionContext } from '../src/shared/body.ts';
import { rconCommand } from './rcon.ts';

const HOST = process.env.MC_HOST ?? '127.0.0.1';
const PORT = Number(process.env.MC_PORT ?? 25565);
const USERNAME = process.env.MC_USERNAME ?? 'PortalSmoke';
const AREA_X = Number(process.env.SMOKE_X ?? 1000);
const AREA_Y = Number(process.env.SMOKE_Y ?? 65);
const AREA_Z = Number(process.env.SMOKE_Z ?? 1000);

const context: ActionContext = { signal: new AbortController().signal, checkpoint: () => {} };
const body = createBody({
  host: HOST,
  port: PORT,
  username: USERNAME,
  goal: () => '完成下界里程碑',
  // 身体在执行脚本，别让自动拾取反射在浇筑途中把机器人带走。
  action: () => '构建下界门',
  combat: false,
  onEvent: (event) => {
    if (event.level >= 3) console.log(`[event] ${event.type} L${event.level} ${event.text}`);
  },
});

try {
  await body.whenSpawned();
  const bot = body.raw() as any;
  console.log(`[spawn] ${bot.entity.position}`);
  await rconCommand('gamerule doDaylightCycle false');
  await rconCommand('time set noon');
  await rconCommand(`effect give ${USERNAME} minecraft:resistance 999 4 true`);
  await rconCommand(`clear ${USERNAME}`);
  await rconCommand(`tp ${USERNAME} ${AREA_X + 0.5} ${AREA_Y + 1} ${AREA_Z + 0.5}`);
  // 新区域要等区块加载，否则 fill 会报 "position is not loaded"。
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  await rconCommand(
    `fill ${AREA_X - 8} ${AREA_Y - 1} ${AREA_Z - 8} ${AREA_X + 8} ${AREA_Y - 1} ${AREA_Z + 8} minecraft:stone`,
  );
  await rconCommand(
    `fill ${AREA_X - 8} ${AREA_Y} ${AREA_Z - 8} ${AREA_X + 8} ${AREA_Y + 16} ${AREA_Z + 8} minecraft:air`,
  );
  // SMOKE_MODE=cast 走浇筑；默认走“有 10 块黑曜石就直接摆框”。
  const mode = process.env.SMOKE_MODE ?? 'obsidian';
  const supplies =
    mode === 'cast'
      ? ['lava_bucket 10', 'water_bucket 1', 'flint_and_steel 1', 'dirt 80']
      : ['obsidian 10', 'flint_and_steel 1', 'dirt 40'];
  console.log(`[mode] ${mode}`);
  for (const item of supplies) {
    await rconCommand(`give ${USERNAME} minecraft:${item}`);
  }
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  console.log(
    '[inventory]',
    bot.inventory
      .items()
      .map((item: any) => `${item.name}x${item.count}`)
      .join(', '),
  );

  const result = await body.execute('BuildNetherPortal', { descriptions: 'portal smoke' }, context);
  console.log('[result]', result.text);
  const dimension = String(bot.game?.dimension ?? '').replace(/^minecraft:/, '');
  const entered = dimension === 'the_nether' || dimension === 'nether';
  console.log('[dimension]', dimension);
  if (!entered) {
    console.error('SMOKE FAILED：门没有点亮/没有进入下界，见上面的阶段回执');
    process.exitCode = 1;
  } else {
    console.log('SMOKE OK：已进入下界');
  }
} finally {
  body.close();
}
