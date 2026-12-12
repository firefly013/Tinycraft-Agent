/**
 * 下界里程碑端到端 smoke：真实模型 + 真实服务器 + 固定种子/无作弊/空背包。
 *
 * 它启动 `src/main.ts`（和正常 bot 完全同构），然后用 RCON 读玩家 NBT，
 * 等到背包出现末影之眼并且已经回到主世界。不是 CI：默认超时 2 小时。
 *
 *   SMOKE_USERNAME=Alice MC_PORT=25565 node scripts/nether-smoke.ts
 *
 * 服务器前置（脚本无法替你保证）：固定 level-seed、allow-cheats=false、
 * 玩家不是 op、keepInventory=false、difficulty=easy/normal、allow-nether=true。
 * 这些写进 README；脚本只做运行时断言和诊断。
 */
import { spawn } from 'node:child_process';
import { unlinkSync } from 'node:fs';
import { rconCommand } from './rcon.ts';

const USERNAME = process.env.SMOKE_USERNAME ?? process.env.MC_USERNAME ?? 'BaselineBot';
const TIMEOUT_MS = Number(process.env.SMOKE_TIMEOUT_MS ?? 2 * 60 * 60_000);
const POLL_MS = Number(process.env.SMOKE_POLL_MS ?? 10_000);
const HOST = process.env.MC_HOST ?? '127.0.0.1';
const PORT = Number(process.env.MC_PORT ?? 25565);

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// SMOKE_FRESH=1：从零验收时清掉该 bot 的会话库，避免继承上一轮的目标/历史。
if (process.env.SMOKE_FRESH === '1') {
  const sessionDir = `bots/${process.env.BOT ?? USERNAME}`;
  for (const name of ['session.db', 'session.db-shm', 'session.db-wal']) {
    try {
      unlinkSync(`${sessionDir}/${name}`);
      console.log(`[fresh] 已删除 ${sessionDir}/${name}`);
    } catch {
      // 不存在就算了。
    }
  }
}

const child = spawn(process.execPath, ['src/main.ts'], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    BOT: process.env.BOT ?? USERNAME,
    MC_USERNAME: USERNAME,
    MC_HOST: HOST,
    MC_PORT: String(PORT),
    // 验收目标必须显式给模型：默认 INIT_MESSAGE 是钻石套，与本 smoke 的目标不同。
    INIT_MESSAGE:
      process.env.INIT_MESSAGE ??
      '从零开始完成下界里程碑：建下界门并进入下界 → 找到下界要塞 → 打烈焰人拿烈焰棒 → 合成烈焰粉 → 用金锭和猪灵交易换末影珍珠 → 合成末影之眼 → 带着末影之眼返回主世界。工具、食物、材料自己解决；按提示词里的下界流程推进。',
  },
  stdio: 'inherit',
});

let enteredNether = false;
let returnedOverworld = false;
let gotEye = false;
let lastInventory = '';
let lastDimension = '';

async function inventoryText(): Promise<string> {
  try {
    return await rconCommand(`data get entity ${USERNAME} Inventory`, { timeoutMs: 10_000 });
  } catch (error) {
    return `[rcon] ${error instanceof Error ? error.message : String(error)}`;
  }
}

async function dimensionText(): Promise<string> {
  try {
    return await rconCommand(`data get entity ${USERNAME} Dimension`, { timeoutMs: 10_000 });
  } catch {
    return '';
  }
}

const deadline = Date.now() + TIMEOUT_MS;
try {
  while (Date.now() < deadline) {
    if (child.exitCode != null) throw new Error(`main.ts 提前退出（code=${child.exitCode}）`);
    lastInventory = await inventoryText();
    lastDimension = await dimensionText();
    const dimension = lastDimension.toLowerCase();
    if (dimension.includes('the_nether') || dimension.includes('nether')) enteredNether = true;
    if (enteredNether && (dimension.includes('overworld') || dimension.includes('minecraft:overworld'))) {
      returnedOverworld = true;
    }
    if (/minecraft:ender_eye|ender_eye/i.test(lastInventory)) gotEye = true;
    console.log(
      `[poll] eye=${gotEye ? 'yes' : 'no'} nether=${enteredNether ? 'yes' : 'no'} returned=${returnedOverworld ? 'yes' : 'no'} dim=${lastDimension || '?'}`,
    );
    if (gotEye && returnedOverworld) {
      console.log('SMOKE OK：拿到末影之眼并回到主世界');
      process.exitCode = 0;
      break;
    }
    await sleep(POLL_MS);
  }
  if (!(gotEye && returnedOverworld)) {
    console.error('SMOKE FAILED：超时。最后维度：', lastDimension);
    console.error('最后的背包：', lastInventory);
    console.error('排查顺序：进过下界吗？→ 拿到烈焰棒吗？→ 交易出珍珠吗？→ 合眼后回到主世界吗？');
    process.exitCode = 1;
  }
} catch (error) {
  console.error('SMOKE FAILED：', error instanceof Error ? error.message : String(error));
  console.error('最后的背包：', lastInventory);
  process.exitCode = 1;
} finally {
  child.kill('SIGTERM');
}
