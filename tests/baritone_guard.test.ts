/** baritone 破坏守卫：BlockState 适配、完整液体洪水判定、失败关闭与 worker 注册/搜索集成。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { BlockState, BlockPos, GoalBlock, getRegisteredBreakGuard, registerBreakGuard } from 'baritone-mf';
import type { BreakGuardBlockInfo, BreakGuardWorld } from 'baritone-mf';
import { createLiquidBreakGuard, stateToBlock } from '../src/body/baritone_guard.ts';
import { guard as workerGuard, register as registerWorkerGuard } from '../src/body/baritone_guard_worker.ts';
import { liquidKind } from '../src/body/hazards.ts';

const AIR = BlockState.fromName('air');
const STONE = BlockState.fromName('stone');
const BEDROCK = BlockState.fromName('bedrock');
const WATER = BlockState.fromName('water', { level: 0 });
const LAVA = BlockState.fromName('lava', { level: 0 });
const WATERLOGGED_STAIRS = BlockState.fromName('oak_stairs', {
  facing: 'north',
  half: 'bottom',
  shape: 'straight',
  waterlogged: true,
});
const SEAGRASS = BlockState.fromName('seagrass');

const guard = createLiquidBreakGuard();
let nextWorldRevision = 1;
function freshRevision(): number {
  nextWorldRevision += 1;
  return nextWorldRevision;
}

function pos(x: number, y: number, z: number): BlockPos {
  return new BlockPos(x, y, z);
}

function cellKey(x: number, y: number, z: number): string {
  return `${x},${y},${z}`;
}

function blockInfoOf(state: BlockState): BreakGuardBlockInfo {
  return { name: state.getBlock().name, stateId: state.stateId, state };
}

interface FakeWorldOptions {
  blocks?: Readonly<Record<string, BlockState>>;
  defaultBlock?: BlockState | null;
  isLoaded?: (x: number, z: number) => boolean;
  getBlockState?: (x: number, y: number, z: number) => BlockState | null;
  /** 当前世界版本；给函数可按调用时读取可变 revision。 */
  revision?: number | (() => number);
  /** 可选：每次 getBlockState 计数（缓存/性能测试用）。 */
  onRead?: (x: number, y: number, z: number) => void;
}

function makeWorld(options: FakeWorldOptions = {}): BreakGuardWorld {
  const blocks = options.blocks ?? {};
  const defaultBlock = options.defaultBlock === undefined ? AIR : options.defaultBlock;
  const isLoaded = options.isLoaded ?? (() => true);
  const revision = options.revision ?? freshRevision();
  return {
    get revision(): number {
      return typeof revision === 'function' ? revision() : revision;
    },
    isLoaded,
    getBlockState(x, y, z) {
      options.onRead?.(x, y, z);
      if (options.getBlockState !== undefined) return options.getBlockState(x, y, z);
      return blocks[cellKey(x, y, z)] ?? defaultBlock;
    },
  };
}

function blocksOf(entries: Array<[number, number, number, BlockState]>): Record<string, BlockState> {
  const blocks: Record<string, BlockState> = {};
  for (const [x, y, z, state] of entries) {
    blocks[cellKey(x, y, z)] = state;
  }
  return blocks;
}

test('baritone_guard_worker 顶层导入即注册共享液体守卫，重复注册幂等', () => {
  assert.equal(getRegisteredBreakGuard(), workerGuard);
  registerBreakGuard(null);
  assert.equal(getRegisteredBreakGuard(), null);
  registerWorkerGuard();
  assert.equal(getRegisteredBreakGuard(), workerGuard);
  registerWorkerGuard();
  assert.equal(getRegisteredBreakGuard(), workerGuard);
  registerBreakGuard(null);
});

test('stateToBlock 把 baritone BlockState 映射成液体判定需要的方块形状', () => {
  const stone = stateToBlock(STONE);
  assert.equal(stone.name, 'stone');
  assert.equal(stone.boundingBox, 'block');
  assert.equal(stone.liquid, false);
  assert.equal(liquidKind(stone), null);

  const air = stateToBlock(AIR);
  assert.equal(air.name, 'air');
  assert.equal(air.boundingBox, 'empty');
  assert.equal(air.liquid, false);

  assert.equal(liquidKind(stateToBlock(WATER)), 'water');
  assert.equal(liquidKind(stateToBlock(LAVA)), 'lava');
  // 含水实心方块与海草等非表内流体：都按水识别，不能被 boundingBox=block 掩盖。
  const stairs = stateToBlock(WATERLOGGED_STAIRS);
  assert.equal(stairs.boundingBox, 'block');
  assert.equal(stairs.liquid, true);
  assert.equal(liquidKind(stairs), 'water');
  assert.equal(liquidKind(stateToBlock(SEAGRASS)), 'water');
});

test('无液体的安全方块允许破坏（开阔平坦地表不因预算耗尽被误拒）', () => {
  const world: BreakGuardWorld = {
    revision: freshRevision(),
    isLoaded: () => true,
    getBlockState: (x, y, z) => {
      if (y === 63) return STONE;
      if (x === 0 && y === 64 && z === 0) return STONE;
      return AIR;
    },
  };
  assert.equal(guard(pos(0, 64, 0), blockInfoOf(STONE), world), true);
});

test('目标本身是水/岩浆/含水方块时拒绝破坏', () => {
  const cases: Array<[string, BlockState]> = [
    ['水', WATER],
    ['岩浆', LAVA],
    ['waterlogged 楼梯', WATERLOGGED_STAIRS],
    ['海草', SEAGRASS],
  ];
  for (const [label, state] of cases) {
    const world = makeWorld({ blocks: blocksOf([[0, 64, 0, state]]) });
    assert.equal(guard(pos(0, 64, 0), blockInfoOf(state), world), false, label);
  }
});

test('目标上方隔着空气柱的水源会流下来→拒绝', () => {
  const world = makeWorld({
    blocks: blocksOf([
      [0, 63, 0, STONE],
      [0, 64, 0, STONE],
      [0, 67, 0, WATER],
    ]),
  });
  assert.equal(guard(pos(0, 64, 0), blockInfoOf(STONE), world), false);
});

test('同层隔着有支撑的空气通道的水源→拒绝', () => {
  const world = makeWorld({
    blocks: blocksOf([
      [0, 63, 0, STONE],
      [1, 63, 0, STONE],
      [2, 63, 0, STONE],
      [3, 63, 0, STONE],
      [0, 64, 0, STONE],
      [3, 64, 0, WATER],
    ]),
  });
  assert.equal(guard(pos(0, 64, 0), blockInfoOf(STONE), world), false);
});

test('完整洪水判定按 7 格水平扩散：距离 7 格拒绝、8 格放行', () => {
  const buildWorld = (waterX: number): BreakGuardWorld => {
    const blocks: Record<string, BlockState> = {};
    for (let x = 0; x <= waterX; x += 1) blocks[cellKey(x, 63, 0)] = STONE;
    blocks[cellKey(0, 64, 0)] = STONE;
    blocks[cellKey(waterX, 64, 0)] = WATER;
    return makeWorld({ blocks });
  };
  assert.equal(guard(pos(0, 64, 0), blockInfoOf(STONE), buildWorld(7)), false);
  assert.equal(guard(pos(0, 64, 0), blockInfoOf(STONE), buildWorld(8)), true);
});

test('无支撑的水平通道或实心墙挡住的水源不误报', () => {
  const noSupport = makeWorld({
    blocks: blocksOf([
      [0, 64, 0, STONE],
      [3, 64, 0, WATER],
    ]),
  });
  assert.equal(guard(pos(0, 64, 0), blockInfoOf(STONE), noSupport), true);

  const walled = makeWorld({
    blocks: blocksOf([
      [0, 63, 0, STONE],
      [1, 63, 0, STONE],
      [2, 63, 0, STONE],
      [0, 64, 0, STONE],
      [1, 64, 0, STONE],
      [2, 64, 0, WATER],
    ]),
  });
  assert.equal(guard(pos(0, 64, 0), blockInfoOf(STONE), walled), true);
});

test('未加载区块的目标拒绝破坏，且不读取未加载区块的方块', () => {
  let reads = 0;
  const world: BreakGuardWorld = {
    revision: freshRevision(),
    isLoaded: () => false,
    getBlockState: () => {
      reads += 1;
      return STONE;
    },
  };
  assert.equal(guard(pos(0, 64, 0), blockInfoOf(STONE), world), false);
  assert.equal(reads, 0);
});

test('目标读取为 null、抛错或 isLoaded 抛错时拒绝且不向外抛错', () => {
  const nullWorld = makeWorld({ getBlockState: () => null });
  assert.equal(guard(pos(0, 64, 0), blockInfoOf(STONE), nullWorld), false);

  const throwRead = makeWorld({
    getBlockState: () => {
      throw new Error('读取方块失败');
    },
  });
  assert.doesNotThrow(() => {
    assert.equal(guard(pos(0, 64, 0), blockInfoOf(STONE), throwRead), false);
  });

  const throwLoaded: BreakGuardWorld = {
    revision: freshRevision(),
    isLoaded: () => {
      throw new Error('查询加载失败');
    },
    getBlockState: () => STONE,
  };
  assert.doesNotThrow(() => {
    assert.equal(guard(pos(0, 64, 0), blockInfoOf(STONE), throwLoaded), false);
  });
});

test('洪水判定遇到未加载/读取失败的相邻格按未知拒绝，不 fail-open', () => {
  const unloadedNeighbor = makeWorld({
    blocks: blocksOf([[15, 64, 0, STONE]]),
    isLoaded: (x) => x < 16,
  });
  assert.equal(guard(pos(15, 64, 0), blockInfoOf(STONE), unloadedNeighbor), false);

  const throwingNeighbor = makeWorld({
    blocks: blocksOf([[0, 64, 0, STONE]]),
    getBlockState: (x, y, z) => {
      if (x === 0 && y === 65 && z === 0) throw new Error('相邻格读取失败');
      return x === 0 && y === 64 && z === 0 ? STONE : AIR;
    },
  });
  assert.doesNotThrow(() => {
    assert.equal(guard(pos(0, 64, 0), blockInfoOf(STONE), throwingNeighbor), false);
  });

  const nullNeighbor = makeWorld({
    blocks: blocksOf([[0, 64, 0, STONE]]),
    getBlockState: (x, y, z) => {
      if (x === 0 && y === 65 && z === 0) return null;
      return x === 0 && y === 64 && z === 0 ? STONE : AIR;
    },
  });
  assert.equal(guard(pos(0, 64, 0), blockInfoOf(STONE), nullNeighbor), false);
});

test('真实 Worker 线程导入 baritone_guard_worker.ts 后注册表可用且判定正确', async () => {
  const setupUrl = new URL('../src/body/baritone_guard_worker.ts', import.meta.url).href;
  const baritoneUrl = new URL('../vendor/baritone-mf/dist/index.js', import.meta.url).href;
  const code = `
    (async () => {
      const { parentPort } = await import('node:worker_threads');
      try {
        await import(${JSON.stringify(setupUrl)});
        const { BlockState, getRegisteredBreakGuard } = await import(${JSON.stringify(baritoneUrl)});
        const guard = getRegisteredBreakGuard();
        const AIR = BlockState.fromName('air');
        const STONE = BlockState.fromName('stone');
        const WATER = BlockState.fromName('water', { level: 0 });
        const info = (state) => ({ name: state.getBlock().name, stateId: state.stateId, state });
        const safeWorld = {
          revision: 1,
          isLoaded: () => true,
          getBlockState: (x, y, z) => (x === 5 && y === 64 && z === 5 ? STONE : AIR),
        };
        const riskyWorld = {
          revision: 2,
          isLoaded: () => true,
          getBlockState: (x, y, z) => {
            if (x === 0 && y === 64 && z === 0) return STONE;
            if (x === 0 && y === 67 && z === 0) return WATER;
            return AIR;
          },
        };
        parentPort.postMessage({
          hasGuard: typeof guard === 'function',
          safe: guard({ x: 5, y: 64, z: 5 }, info(STONE), safeWorld),
          risky: guard({ x: 0, y: 64, z: 0 }, info(STONE), riskyWorld),
        });
      } catch (error) {
        parentPort.postMessage({ error: String((error && error.stack) || error) });
      }
    })();
  `;
  const result = await new Promise<unknown>((resolve, reject) => {
    const worker = new Worker(code, { eval: true });
    let settled = false;
    worker.on('message', (message) => {
      if (settled) return;
      settled = true;
      resolve(message);
      void worker.terminate();
    });
    worker.on('error', (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
    worker.on('exit', (exitCode) => {
      if (settled) return;
      settled = true;
      reject(new Error(`worker 提前退出：${exitCode}`));
    });
  });
  assert.deepEqual(result, { hasGuard: true, safe: true, risky: false });
});

interface SearchResult {
  type: 'result';
  id: number;
  status: string;
  failureReason?: string;
  positions: Array<[number, number, number]> | null;
}

const WORKER_MIN_Y = 0;
const WORKER_HEIGHT = 128;
const AIR_ID = AIR.stateId;
const STONE_ID = STONE.stateId;
const WATER_ID = WATER.stateId;
const BEDROCK_ID = BEDROCK.stateId;
const WORKER_DIMENSION = { name: 'overworld', logicalHeight: WORKER_HEIGHT, minY: WORKER_MIN_Y };

function makeWorkerChunk(waterAboveCeiling: boolean): Uint16Array {
  const states = new Uint16Array(16 * 16 * WORKER_HEIGHT);
  for (let y = 0; y < WORKER_HEIGHT; y += 1) {
    for (let z = 0; z < 16; z += 1) {
      for (let x = 0; x < 16; x += 1) {
        let stateId = AIR_ID;
        if (y === 63 && x >= 3 && x <= 9 && z >= 7 && z <= 9) {
          stateId = BEDROCK_ID;
        } else if (x >= 3 && x <= 9 && z >= 7 && z <= 9 && y >= 64 && y <= 66) {
          if (x >= 4 && x <= 8 && z === 8 && (y === 64 || y === 65)) {
            stateId = x === 6 ? STONE_ID : AIR_ID;
          } else if (waterAboveCeiling && x === 6 && y === 66 && z === 8) {
            stateId = WATER_ID;
          } else {
            stateId = BEDROCK_ID;
          }
        }
        states[y * 256 + z * 16 + x] = stateId;
      }
    }
  }
  return states;
}

function makeWorkerContext(settings: Record<string, unknown> = {}): Record<string, unknown> {
  const items = Array.from({ length: 36 }, () => ({ type: 0, name: 'air', count: 0 }));
  return {
    settings,
    player: {
      effects: [],
      attributes: {},
      inventory: { items, selected: 0, offhand: [] },
      creative: false,
      foodLevel: 20,
      equipment: {},
    },
    worldBorder: { minX: -1000, maxX: 1000, minZ: -1000, maxZ: 1000 },
    minY: WORKER_MIN_Y,
    maxY: WORKER_MIN_Y + WORKER_HEIGHT - 1,
    dimensionName: 'overworld',
  };
}

async function runPathWorkerSearch(waterAboveCeiling: boolean): Promise<SearchResult> {
  const workerUrl = new URL('../vendor/baritone-mf/dist/worker/pathWorker.mjs', import.meta.url);
  const setupUrl = new URL('../src/body/baritone_guard_worker.ts', import.meta.url).href;
  const worker = new Worker(workerUrl, {
    workerData: {
      minY: WORKER_MIN_Y,
      height: WORKER_HEIGHT,
      dimension: WORKER_DIMENSION,
      workerSetupModule: setupUrl,
    },
    execArgv: [],
  });
  try {
    return await new Promise<SearchResult>((resolve, reject) => {
      let settled = false;
      worker.on('message', (message: { type?: string; id?: number }) => {
        if (settled || message.type !== 'result' || message.id !== 1) return;
        settled = true;
        resolve(message as SearchResult);
      });
      worker.on('error', (error) => {
        if (settled) return;
        settled = true;
        reject(error);
      });
      worker.on('exit', (exitCode) => {
        if (settled) return;
        settled = true;
        reject(new Error(`path worker 提前退出：${exitCode}`));
      });
      worker.postMessage({
        type: 'chunkLoad',
        chunkX: 0,
        chunkZ: 0,
        minY: WORKER_MIN_Y,
        height: WORKER_HEIGHT,
        states: makeWorkerChunk(waterAboveCeiling),
      });
      worker.postMessage({
        type: 'search',
        id: 1,
        start: [4, 64, 8],
        goal: new GoalBlock(8, 64, 8).toJSON(),
        context: makeWorkerContext(),
        previousPath: null,
        primaryTimeoutMS: 5000,
        failureTimeoutMS: 5000,
        dimension: WORKER_DIMENSION,
      });
    });
  } finally {
    await worker.terminate();
  }
}

test('真实 path worker A*：安全通道可挖通，目标上方有水源时守卫拒绝并判定无路', async () => {
  const safe = await runPathWorkerSearch(false);
  assert.equal(safe.status, 'success');
  assert.ok(
    safe.positions?.some(([x, y, z]) => x === 6 && y === 64 && z === 8),
    '路径应穿过被挖开的石块 (6,64,8)',
  );

  const risky = await runPathWorkerSearch(true);
  assert.equal(risky.status, 'failure');
  assert.equal(risky.failureReason, 'exhausted');
});

test('revision 变化使缓存整体失效：旧版本安全结论不复用，新版本重新判定', () => {
  const blocks: Record<string, BlockState> = blocksOf([
    [0, 63, 0, STONE],
    [0, 64, 0, STONE],
  ]);
  let revision = 0;
  const world: BreakGuardWorld = {
    get revision(): number {
      return revision;
    },
    isLoaded: () => true,
    getBlockState: (x, y, z) => blocks[cellKey(x, y, z)] ?? AIR,
  };
  const g = createLiquidBreakGuard();
  assert.equal(g(pos(0, 64, 0), blockInfoOf(STONE), world), true);

  // 同一 revision 契约下世界内容不变；revision 变化后新增上方水源 → 必须拒绝（不能复用旧的 true）
  blocks[cellKey(0, 67, 0)] = WATER;
  revision = 1;
  assert.equal(g(pos(0, 64, 0), blockInfoOf(STONE), world), false);

  // revision 再次变化，水源移除 → 重新判定为安全
  delete blocks[cellKey(0, 67, 0)];
  revision = 2;
  assert.equal(g(pos(0, 64, 0), blockInfoOf(STONE), world), true);
});

test('结果缓存前目标自身与 blockInfo.state 流体检查仍参与：已缓存安全位置换含水 blockInfo 仍拒绝', () => {
  const world = makeWorld({
    blocks: blocksOf([
      [0, 63, 0, STONE],
      [0, 64, 0, STONE],
    ]),
  });
  const g = createLiquidBreakGuard();
  assert.equal(g(pos(0, 64, 0), blockInfoOf(STONE), world), true);
  // 同位置、同 revision 命中洪水结果缓存前，blockInfo 自身为含水方块必须拒绝
  assert.equal(g(pos(0, 64, 0), blockInfoOf(WATERLOGGED_STAIRS), world), false);
  assert.equal(g(pos(0, 64, 0), blockInfoOf(WATER), world), false);
  assert.equal(g(pos(0, 64, 0), blockInfoOf(STONE), world), true);
});

test('守卫按 revision 缓存：开阔平地冷/热/相邻目标的世界读取次数与耗时基准', () => {
  let revision = 0;
  let reads = 0;
  const world: BreakGuardWorld = {
    get revision(): number {
      return revision;
    },
    isLoaded: () => true,
    getBlockState: (_x: number, y: number, _z: number) => {
      reads += 1;
      return y === 63 ? STONE : AIR;
    },
  };
  const g = createLiquidBreakGuard();
  const info = blockInfoOf(STONE);

  // 冷缓存单次判定（完整洪水：水平 7 格 + 向上 24 格）
  const coldStart = performance.now();
  assert.equal(g(pos(0, 64, 0), info, world), true);
  const coldMs = performance.now() - coldStart;
  const coldReads = reads;
  assert.ok(coldReads > 1000, '仍做完整洪水判定，不是邻格近似');
  assert.ok(coldReads < 10000, `单次完整判定读取次数应受单格缓存约束，实际 ${coldReads}`);
  assert.ok(coldMs < 100, `冷缓存单次判定耗时过高：${coldMs.toFixed(2)}ms`);

  // 热缓存：同一目标重复判定不再读世界，也不再重跑洪水
  reads = 0;
  const hotStart = performance.now();
  for (let i = 0; i < 200; i += 1) {
    assert.equal(g(pos(0, 64, 0), info, world), true);
  }
  const hotMs = performance.now() - hotStart;
  assert.equal(reads, 0, '热缓存重复目标不得再调用 getBlockState');
  assert.ok(
    hotMs < Math.max(coldMs * 2, 20),
    `热缓存耗时 ${hotMs.toFixed(2)}ms 应显著低于冷缓存 ${coldMs.toFixed(2)}ms`,
  );

  // 相邻目标：复用同一 revision 已读方块，只补读新边界列
  reads = 0;
  assert.equal(g(pos(1, 64, 0), info, world), true);
  const adjacentReads = reads;
  assert.ok(adjacentReads > 0);
  assert.ok(adjacentReads < coldReads / 2, `相邻目标应复用已读方块：adjacent=${adjacentReads} cold=${coldReads}`);

  // revision 变化：整个缓存作废，重新读取完整判定所需方块
  reads = 0;
  revision += 1;
  assert.equal(g(pos(0, 64, 0), info, world), true);
  assert.ok(reads > coldReads / 2, `revision 变化后不得复用旧读取，实际 ${reads} vs cold ${coldReads}`);
});

function makeFlatWorkerChunk(): Uint16Array {
  const states = new Uint16Array(16 * 16 * WORKER_HEIGHT);
  for (let y = 0; y < WORKER_HEIGHT; y += 1) {
    for (let z = 0; z < 16; z += 1) {
      for (let x = 0; x < 16; x += 1) {
        // 平坦地面：y<=63 为石头，y>=64 为空气；路径整段在已加载区块内。
        states[y * 256 + z * 16 + x] = y <= 63 ? STONE_ID : AIR_ID;
      }
    }
  }
  return states;
}

async function runFlatPathWorkerSearch(
  start: [number, number, number],
  goal: [number, number, number],
  timeouts: { primaryTimeoutMS: number; failureTimeoutMS: number },
  settings: Record<string, unknown>,
): Promise<SearchResult & { reachedGoal?: boolean }> {
  const workerUrl = new URL('../vendor/baritone-mf/dist/worker/pathWorker.mjs', import.meta.url);
  const setupUrl = new URL('../src/body/baritone_guard_worker.ts', import.meta.url).href;
  const worker = new Worker(workerUrl, {
    workerData: {
      minY: WORKER_MIN_Y,
      height: WORKER_HEIGHT,
      dimension: WORKER_DIMENSION,
      workerSetupModule: setupUrl,
    },
    execArgv: [],
  });
  try {
    return await new Promise<SearchResult & { reachedGoal?: boolean }>((resolve, reject) => {
      let settled = false;
      worker.on('message', (message: { type?: string; id?: number }) => {
        if (settled || message.type !== 'result' || message.id !== 1) return;
        settled = true;
        resolve(message as SearchResult & { reachedGoal?: boolean });
      });
      worker.on('error', (error) => {
        if (settled) return;
        settled = true;
        reject(error);
      });
      worker.on('exit', (exitCode) => {
        if (settled) return;
        settled = true;
        reject(new Error(`path worker 提前退出：${exitCode}`));
      });
      for (let chunkX = 0; chunkX <= 9; chunkX += 1) {
        worker.postMessage({
          type: 'chunkLoad',
          chunkX,
          chunkZ: 0,
          minY: WORKER_MIN_Y,
          height: WORKER_HEIGHT,
          states: makeFlatWorkerChunk(),
        });
      }
      worker.postMessage({
        type: 'search',
        id: 1,
        start,
        goal: new GoalBlock(goal[0], goal[1], goal[2]).toJSON(),
        context: makeWorkerContext(settings),
        previousPath: null,
        primaryTimeoutMS: timeouts.primaryTimeoutMS,
        failureTimeoutMS: timeouts.failureTimeoutMS,
        dimension: WORKER_DIMENSION,
      });
    });
  } finally {
    await worker.terminate();
  }
}

test('真实 path worker A*：开阔平地 100+ 格长路径带液体守卫成功搜索，不 timeout', async () => {
  const started = Date.now();
  // 默认 baritone 搜索预算（primary 500ms / failure 2000ms），full 档允许挖/垫/走；
  // A* 对每条路径节点的向下挖掘候选都会调用 guard，350+ 次完整液体判定不能拖垮搜索预算。
  const result = await runFlatPathWorkerSearch(
    [8, 64, 8],
    [120, 64, 8],
    { primaryTimeoutMS: 500, failureTimeoutMS: 2000 },
    {
      allowBreak: true,
      allowPlace: true,
      allowSprint: true,
      allowParkour: false,
      allowSwimming: false,
      waterPathCost: 1_000_000,
      maxFallHeightNoWater: 3,
      allowWaterBucketFall: false,
      strictLiquidCheck: true,
      exploreForBlocks: false,
    },
  );
  const elapsedMs = Date.now() - started;
  assert.equal(
    result.status,
    'success',
    `100+ 格平地路径应搜索成功（耗时 ${elapsedMs}ms，结果 ${JSON.stringify(result)}）`,
  );
  assert.equal(result.reachedGoal, true, '必须真正到达目标而不是超时/截断的分段路径');
  assert.ok((result.positions?.length ?? 0) >= 100, `路径节点应覆盖 100+ 格，实际 ${result.positions?.length ?? 0}`);
  assert.deepEqual(result.positions?.at(-1), [120, 64, 8], '路径终点应是目标方块');
});
