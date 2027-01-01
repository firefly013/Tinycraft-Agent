/** 身体装配：插件、事件翻译、快照、动作分发、重连。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { EAT_MAX_ROUNDS, createBody, wireBody } from '../src/body/index.ts';
import { navigatorFor, navTargets } from '../src/body/navigator.ts';
import { goalPosition, installBodyNavigation, successOutcome } from './body_fake_baritone.ts';
import type { ActionContext } from '../src/shared/body.ts';
import { EAT_REFLEX, HUNT_REFLEX, REFLEXES } from '../src/body/reflexes.ts';
import type { BodyOptions, GameBody } from '../src/body/index.ts';
import type { RetreatObservation } from '../src/body/retreat.ts';
import type { LogEvent } from '../src/core/events.ts';

const mcData = createRequire(import.meta.url)('minecraft-data')('1.21.4');

interface Raw {
  bot: any;
  fixture: import('./navigator_fake.ts').FakeNavigatorFixture;
  navigation: import('./body_fake_baritone.ts').BodyNavigationHarness;
  fire: (name: string, ...args: unknown[]) => void;
  /** 在底层 minecraft-protocol 客户端上发事件（playerChat/systemChat 包从这里到达）。 */
  fireClient: (name: string, ...args: unknown[]) => void;
  plugins: unknown[];
  moves: Array<{ x: number; y: number; z: number }>;
  equipped: string[];
  killed: string[];
}

function makePos(x: number, y: number, z: number): any {
  const p: any = { x, y, z };
  p.distanceTo = (o: { x: number; y: number; z: number }): number => Math.hypot(p.x - o.x, p.y - o.y, p.z - o.z);
  p.offset = (dx: number, dy: number, dz: number): any => makePos(p.x + dx, p.y + dy, p.z + dz);
  p.floored = (): any => makePos(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));
  return p;
}

function makeRawBot(options: { ready?: boolean; withBaritone?: boolean } = {}): Raw {
  const { fixture, navigation } = installBodyNavigation({ ready: options.ready });
  const handlers = new Map<string, Array<(...args: unknown[]) => void>>();
  const clientHandlers = new Map<string, Array<(...args: unknown[]) => void>>();
  const plugins: unknown[] = [];
  const equipped: string[] = [];
  const killed: string[] = [];
  const moves = navigation.moves;
  const bot = fixture.bot;
  const slots: Array<{ name: string; count: number; slot: number } | null> = new Array(46).fill(null);
  slots[36] = { name: 'dirt', count: 3, slot: 36 };
  slots[38] = { name: 'bread', count: 2, slot: 38 };
  let nextDropId = 100;

  bot.username = 'Bot';
  bot.quitCalled = false;
  bot.health = 20;
  bot.food = 19;
  bot.consumed = 0;
  bot.registry = mcData;
  bot.time = { age: 0 };
  bot.entity = { id: 1, position: makePos(0, 64, 0), eyeHeight: 1.62 };
  bot.heldItem = { name: 'iron_sword' };
  bot.game = { dimension: 'minecraft:overworld', minY: -64 };
  bot.inventory = {
    items: () => [
      { name: 'dirt', count: 3, slot: 36 },
      { name: 'bread', count: 2, slot: 38 },
    ],
    slots,
  };
  bot.entities = {
    '1': { id: 1, name: 'Bot', position: makePos(0, 64, 0) },
    '7': { id: 7, name: 'zombie', position: makePos(3, 64, 0) },
  };
  bot.findBlocks = (options: { matching: (block: unknown) => boolean; count: number }) => {
    const candidates = [
      { name: 'iron_ore', position: { x: 5, y: 62, z: 0 } },
      { name: 'stone', position: { x: 6, y: 62, z: 0 } },
    ];
    return candidates
      .filter((block) => options.matching(block))
      .map((block) => block.position)
      .slice(0, options.count);
  };
  bot.equip = async (item: { name: string }) => {
    equipped.push(item.name);
  };
  // 假攻击：直接击杀并从实体表移除（新 attack 原语的假 bot 行为）；需要挂起的测试覆盖它。
  bot.attack = (entity: { id: number; name?: string; position?: { x: number; y: number; z: number } }) => {
    const name = entity.name;
    killed.push(String(name));
    delete (bot.entities as Record<string, unknown>)[String(entity.id)];
    // 打动物掉一块肉，落在旁边，等狩猎执行体去捡。
    if (name === 'cow' || name === 'pig' || name === 'sheep' || name === 'chicken' || name === 'rabbit') {
      nextDropId += 1;
      // 掉落物落在相邻格子（不在 Bot 已到达的格子内），让拾取必须真的走一步再捡。
      const position = makePos(
        Math.floor(entity.position?.x ?? 0) + 1,
        entity.position?.y ?? 64,
        entity.position?.z ?? 0,
      );
      (bot.entities as Record<string, unknown>)[String(nextDropId)] = {
        id: nextDropId,
        name: 'item',
        displayName: 'beef',
        position,
      };
    }
  };
  bot.lookAt = async () => {};
  bot.blockAt = (position: { x: number; y: number; z: number }) =>
    position.x === 5 && position.y === 62 && position.z === 0
      ? { name: 'iron_ore', boundingBox: 'block', position }
      : { name: 'air', boundingBox: 'empty', position };
  bot.consume = async () => {
    bot.consumed += 1;
    // 吃一口涨饱食：进食反射的循环靠这个判定"吃完了"。
    bot.food = Math.min(20, bot.food + 8);
  };
  bot.loadPlugin = (plugin: unknown) => {
    plugins.push(plugin);
  };
  const removeHandler = (name: string, handler: (...args: unknown[]) => void): void => {
    const list = handlers.get(name);
    if (list == null) return;
    const index = list.indexOf(handler);
    if (index >= 0) list.splice(index, 1);
  };
  bot.on = (name: string, handler: (...args: unknown[]) => void) => {
    const list = handlers.get(name) ?? [];
    list.push(handler);
    handlers.set(name, list);
    return bot;
  };
  bot.once = (name: string, handler: (...args: unknown[]) => void) => {
    const wrapped = (...args: unknown[]): void => {
      removeHandler(name, wrapped);
      handler(...args);
    };
    return bot.on(name, wrapped);
  };
  bot.removeListener = removeHandler;
  bot.off = removeHandler;
  // 底层 minecraft-protocol 客户端：playerChat/systemChat 包从这里到达（玩家聊天路由挂在 _client 上）。
  bot._client = {
    on: (name: string, handler: (...args: unknown[]) => void) => {
      const list = clientHandlers.get(name) ?? [];
      list.push(handler);
      clientHandlers.set(name, list);
    },
    /** minecraft-protocol 维护的 uuid → 玩家信息表；senderName 缺失时的结构化兜底。 */
    _players: {} as Record<string, { displayName?: string }>,
  };
  bot.quit = () => {
    bot.quitCalled = true;
  };
  // 假寻路到达的拾取模拟：走到目标 1.5 格内的掉落物即算捡起。
  navigation.onArrive = (pos) => {
    for (const [key, entity] of Object.entries(bot.entities as Record<string, any>)) {
      if (entity.name !== 'item' || entity.position == null) continue;
      const distance = Math.hypot(entity.position.x - pos.x, entity.position.y - pos.y, entity.position.z - pos.z);
      if (distance <= 1.5) delete (bot.entities as Record<string, unknown>)[key];
    }
  };
  if (options.withBaritone === false) delete bot.baritone;
  return {
    bot,
    fixture,
    navigation,
    plugins,
    moves,
    equipped,
    killed,
    fire: (name: string, ...args: unknown[]) => {
      for (const handler of [...(handlers.get(name) ?? [])]) handler(...args);
    },
    fireClient: (name: string, ...args: unknown[]) => {
      for (const handler of [...(clientHandlers.get(name) ?? [])]) handler(...args);
    },
  };
}

function canceledPreflight(): {
  status: 'canceled';
  positions: null;
  steps: null;
  numNodesConsidered: number;
  reachedGoal: boolean;
} {
  return { status: 'canceled', positions: null, steps: null, numNodesConsidered: 0, reachedGoal: false };
}

function actionContext(signal: AbortSignal = new AbortController().signal): ActionContext {
  return { signal, checkpoint: () => {} };
}

function noPathError(): Error {
  const error = new Error('没有路（NoPath）');
  error.name = 'NoPath';
  return error;
}

function wired(
  extra: Partial<BodyOptions> = {},
  rawOptions: { ready?: boolean; withBaritone?: boolean } = {},
): { raw: Raw; body: GameBody; events: LogEvent[] } {
  const raw = makeRawBot(rawOptions);
  const events: LogEvent[] = [];
  const body = wireBody(raw.bot, {
    host: '127.0.0.1',
    port: 25565,
    username: 'Bot',
    goal: () => '砍三棵树',
    onEvent: (event) => events.push(event),
    ...extra,
  });
  // 假 _client 暴露了 on，协议同步跟踪会从“未同步”开始；模拟真实登录后的完整背包包。
  raw.fireClient('window_items', { windowId: 0, slots: [] });
  return { raw, body, events };
}

/** 等一个异步条件成立（假 bot 的反射执行体靠它对齐时序）；超时即失败，不静默。 */
async function waitFor(check: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('waitFor 超时');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test('接线：wireBody 加载 baritone 插件（唯一插件），事件按等级翻译', () => {
  const raw = makeRawBot({ withBaritone: false });
  raw.bot.loadPlugin = (plugin: unknown) => {
    raw.plugins.push(plugin);
    raw.bot.baritone = raw.fixture.baritone;
  };
  const events: LogEvent[] = [];
  const body = wireBody(raw.bot, {
    host: '127.0.0.1',
    port: 25565,
    username: 'Bot',
    goal: () => '砍三棵树',
    onEvent: (event) => events.push(event),
  });
  raw.fireClient('window_items', { windowId: 0, slots: [] });
  assert.equal(raw.plugins.length, 1, '只加载 baritone 插件（不再装 pathfinder/pvp/collectblock）');
  assert.equal(typeof raw.plugins[0], 'function');
  assert.equal(navigatorFor(raw.bot).available, true, '插件挂上 baritone 后寻路可用');
  assert.equal(body.visionState(), 'loading', '视觉是强制依赖，出生前等待相机');

  raw.fireClient('playerChat', {
    plainMessage: '在吗',
    sender: 'uuid-steve',
    senderName: JSON.stringify({ text: 'Steve' }),
    targetName: null,
  });
  raw.fireClient('playerChat', {
    plainMessage: '我自己说的话',
    sender: 'uuid-bot',
    senderName: JSON.stringify({ text: 'Bot' }),
    targetName: null,
  });
  raw.fire('health'); // A1：血量不再产事件，这里 firing 也不该有任何输出
  raw.fire('death');
  raw.fire('spawn'); // 首次出生不算重生
  raw.fire('spawn'); // 第二次出生
  raw.fire('kicked', 'server closed');

  assert.deepEqual(
    events.map((event) => [event.type, event.level]),
    [
      ['player.chat', 3],
      ['self.death', 5],
      ['self.respawn', 3],
      ['system.kicked', 5],
    ],
  );
  assert.match(events[0]?.text ?? '', /玩家 Steve 对你说：在吗/);
  assert.match(events[1]?.text ?? '', /你死了.*\(0,64,0\)/, '死亡消息单源携带坐标');
  assert.equal(events[2]?.text, '重生了', '重生只唤醒；坐标不重复（重复=0 信息量）');
});

/** 玩家聊天包：minecraft-protocol playerChat 事件的结构化字段形状（1.19.3+ 路径）。 */
const chatPacket = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  plainMessage: '在吗',
  sender: 'uuid-steve',
  senderName: JSON.stringify({ text: 'Steve' }),
  targetName: null,
  ...over,
});

test('playerChat 路由：username 来自 senderName 组件，plainMessage 原样透传，L3 唤醒', () => {
  const { raw, events } = wired();
  raw.fireClient('playerChat', chatPacket({ plainMessage: '来帮我挖矿' }));
  const chat = events.filter((event) => event.type === 'player.chat');
  assert.equal(chat.length, 1);
  assert.equal(chat[0]?.level, 3);
  assert.deepEqual(chat[0]?.payload, {
    username: 'Steve',
    message: '来帮我挖矿',
    whisper: false,
    expectReply: true,
  });
  assert.match(chat[0]?.text ?? '', /玩家 Steve 对你说：来帮我挖矿/);
});

test('playerChat 路由：senderName 缺失时兜底 _players.displayName（同为结构化来源）', () => {
  const { raw, events } = wired();
  (raw.bot._client as { _players: Record<string, { displayName?: string }> })._players['uuid-alex'] = {
    displayName: 'Alex',
  };
  raw.fireClient('playerChat', chatPacket({ sender: 'uuid-alex', senderName: null }));
  const chat = events.filter((event) => event.type === 'player.chat');
  assert.equal(chat.length, 1);
  assert.equal((chat[0]?.payload as { username: string }).username, 'Alex');
});

test('playerChat 路由：targetName 非空 = 私聊，标注私聊', () => {
  const { raw, events } = wired();
  raw.fireClient('playerChat', chatPacket({ targetName: JSON.stringify({ text: 'Bot' }) }));
  const chat = events.filter((event) => event.type === 'player.chat');
  assert.equal(chat.length, 1);
  assert.equal((chat[0]?.payload as { whisper: boolean }).whisper, true);
  assert.match(chat[0]?.text ?? '', /私聊/);
});

test('playerChat 路由：username 两路都缺 → 显式告警，不静默丢消息', () => {
  const { raw, events } = wired();
  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(' '));
  };
  try {
    raw.fireClient('playerChat', chatPacket({ sender: 'uuid-ghost', senderName: null }));
  } finally {
    console.warn = original;
  }
  assert.equal(events.filter((event) => event.type === 'player.chat').length, 0);
  assert.equal(warnings.length, 1, '协议形状变化或数据异常：说出来，不假装正常');
});

test('playerChat 路由：自己发的与空消息被过滤，别人的消息放行', () => {
  const { raw, events } = wired();
  raw.fireClient('playerChat', chatPacket({ sender: 'uuid-bot', senderName: JSON.stringify({ text: 'Bot' }) }));
  raw.fireClient('playerChat', chatPacket({ plainMessage: '' }));
  assert.equal(
    events.filter((event) => event.type === 'player.chat').length,
    0,
    '自己的消息（回显场景）与空消息不进上下文',
  );
  raw.fireClient('playerChat', chatPacket());
  assert.equal(events.filter((event) => event.type === 'player.chat').length, 1);
});

test('服务器回执不再进聊天判级：system 文本只走 chat.system；回执样文本的 playerChat 包仍是玩家话', () => {
  const { raw, events } = wired();
  // 服务器回执（Teleported…/You do not have permission…）从 systemChat 包到达 → message 事件 position='system'。
  raw.fire('message', 'Teleported Bot to 0, 64, 0', 'system');
  // 旧 COMMAND_FEEDBACK_PREFIXES 会把玩家这句吞掉（误伤）；现在路由只看包来源，不看文本内容。
  raw.fireClient('playerChat', chatPacket({ plainMessage: 'teleported 卡住了帮我看看' }));
  const types = events.map((event) => event.type);
  assert.equal(types.filter((type) => type === 'chat.system').length, 1, '系统文本照旧进 chat.system');
  assert.equal(
    types.filter((type) => type === 'player.chat').length,
    1,
    'playerChat 包来的就是玩家话，文本内容不再决定生死',
  );
});

test('公屏系统文本：原样注入上下文，玩家消息不重复进', () => {
  const { raw, events } = wired();
  events.length = 0;
  raw.fire('message', 'Bot was blown up by Creeper', 'system');
  raw.fire('message', 'Successfully filled 15 block(s)', 'system');
  raw.fire('message', 'Steve 在吗', 'chat');
  assert.deepEqual(
    events.map((event) => [event.type, event.level]),
    [
      ['chat.system', 2],
      ['chat.system', 2],
    ],
  );
  assert.match(events[0]?.text ?? '', /^\[公屏\] Bot was blown up by Creeper$/);
  const payload = events[0]?.payload as { position?: string; text?: string } | undefined;
  assert.equal(payload?.position, 'system');
  assert.equal(payload?.text, 'Bot was blown up by Creeper');
});

test('死亡不再从措辞猜死因：death/respawn 不携带 cause，原文仍在公屏事件里', () => {
  const { raw, events } = wired();
  events.length = 0;
  raw.fire('message', 'Bot was blown up by Creeper', 'system');
  raw.fire('death');
  raw.fire('spawn'); // 第一次 spawn 基线
  raw.fire('spawn');
  const death = events.find((event) => event.type === 'self.death');
  const respawn = events.find((event) => event.type === 'self.respawn');
  assert.ok(death != null);
  assert.ok(respawn != null);
  assert.doesNotMatch(death.text, /原因/);
  assert.doesNotMatch(respawn.text, /原因/);
  assert.equal((death.payload as { cause?: string }).cause, undefined);
  assert.equal((respawn.payload as { death: { cause?: string } }).death.cause, undefined);
  assert.ok(events.some((event) => event.type === 'chat.system' && event.text.includes('blown up by Creeper')));
});

test('自身坐标不可读时死亡与维度事件不伪造 (0,0,0) 或 NaN', () => {
  const deathCase = wired();
  deathCase.events.length = 0;
  deathCase.raw.bot.entity = undefined;
  deathCase.raw.fire('death');
  const death = deathCase.events.find((event) => event.type === 'self.death');
  assert.match(death?.text ?? '', /掉落物位置未知/);
  assert.doesNotMatch(death?.text ?? '', /\(0,0,0\)|NaN/);
  const deathPayload = death?.payload as { x: number | null; y: number | null; z: number | null };
  assert.deepEqual([deathPayload.x, deathPayload.y, deathPayload.z], [null, null, null]);
  deathCase.body.close();

  const dimensionCase = wired();
  dimensionCase.events.length = 0;
  dimensionCase.raw.fire('spawn'); // 首次出生基线
  dimensionCase.raw.bot.game.dimension = 'minecraft:the_nether';
  dimensionCase.raw.bot.entity.position = makePos(Number.NaN, 64, 0);
  dimensionCase.raw.fire('spawn');
  const dimension = dimensionCase.events.find((event) => event.type === 'self.dimension');
  assert.match(dimension?.text ?? '', /坐标读不到/);
  assert.doesNotMatch(dimension?.text ?? '', /NaN/);
  dimensionCase.body.close();
});

test('寻路统一拦截：目标点是液体就拒绝，非液体照常走', async () => {
  const { raw, body } = wired();
  const nav = navigatorFor(raw.bot);
  const baseAt = raw.bot.blockAt;
  raw.bot.blockAt = (pos: { x: number; y: number; z: number }) => {
    if (pos.x === 5 && pos.z === 5 && (pos.y === 64 || pos.y === 65)) {
      return { name: 'water', position: pos, boundingBox: 'empty' };
    }
    return baseAt(pos);
  };

  await assert.rejects(() => nav.goto(navTargets.near(5, 64, 5, 1), actionContext()), /液体/);
  // 脚/头格任一为液体都拦（目标方块是液体时同样拒绝）。
  await assert.rejects(() => nav.goto(navTargets.block(5, 64, 5), actionContext()), /液体/);
  await nav.goto(navTargets.near(8, 64, 8, 1), actionContext());
  assert.ok(
    raw.moves.some((move) => move.x === 8),
    '非液体目标应该照常寻路',
  );
  body.close();
});

test('寻路液体守卫：目标坐标不是有限数字时拒绝，不按 y=0 伪造检查层', async () => {
  const { raw, body } = wired();
  const checkedY: number[] = [];
  raw.bot.blockAt = (pos: { x: number; y: number; z: number }) => {
    checkedY.push(pos.y);
    return {
      name: pos.x === 5 && pos.z === 5 && pos.y === 0 ? 'water' : 'air',
      position: pos,
      boundingBox: 'empty',
    };
  };
  raw.bot.entity.position = undefined;
  await assert.rejects(
    () => navigatorFor(raw.bot).goto({ kind: 'near', x: 5, y: Number.NaN, z: 5, range: 0 }, actionContext()),
    /无效的寻路目标/,
  );
  assert.equal(checkedY.includes(0), false, '未知高度不能退成 y=0 去查液体');
  body.close();
});

test('维度切换：self.dimension 与死亡重生分开', () => {
  const { raw, events } = wired();
  events.length = 0;
  raw.fire('spawn'); // 首次出生只记基线
  assert.equal(events.length, 0);

  raw.bot.game.dimension = 'minecraft:the_nether';
  raw.fire('spawn');
  assert.deepEqual(
    events.map((event) => event.type),
    ['self.dimension'],
  );
  assert.equal(events[0]?.level, 3);
  assert.match(events[0]?.text ?? '', /下界/);

  events.length = 0;
  raw.fire('spawn'); // 同维度、无死亡：不发
  assert.equal(events.length, 0);

  raw.fire('death'); // 死在下界
  raw.bot.game.dimension = 'minecraft:overworld';
  raw.fire('spawn'); // 重生回主世界
  assert.deepEqual(
    events.map((event) => event.type),
    ['self.death', 'self.respawn'],
  );
  assert.match(events[0]?.text ?? '', /你死了.*（下界）/, '死亡维度由死亡消息携带');
  assert.equal(events[1]?.text, '重生了', '重生只唤醒');
});

test('视觉：spawn 之前不初始化相机（不再构造时读 bot.entity）', () => {
  const raw = makeRawBot();
  const body = wireBody(raw.bot, {
    host: '127.0.0.1',
    port: 25565,
    username: 'Bot',
    goal: () => '砍三棵树',
    onEvent: () => {},
  });
  assert.equal(body.visionState(), 'loading', '出生前只等待，不碰 bot.entity');
  body.close();
});

test('视觉状态：相机就绪/失败通过 onVisionState 回调上报，回调抛错不打断状态', async () => {
  for (const [eventName, expected] of [
    ['ready', 'on'],
    ['failed', 'failed'],
  ] as const) {
    const seen: string[] = [];
    const events: LogEvent[] = [];
    const raw = makeRawBot();
    const body = wireBody(raw.bot, {
      host: '127.0.0.1',
      port: 25565,
      username: 'Bot',
      goal: () => null,
      onEvent: (event) => events.push(event),
      onVisionState: (state) => {
        seen.push(state);
        throw new Error('观测抛错');
      },
      createVision: () => ({
        camera: {
          once: (event: string, listener: () => void) => {
            if (event === eventName) listener();
          },
        },
        lastScreenshot: null,
        lastFrameView: null,
        lastFrameColor: null,
        captureBase64: async () => null,
      }),
    });
    raw.fire('spawn');
    await waitFor(() => seen.length > 0);
    assert.deepEqual(seen, [expected]);
    assert.equal(body.visionState(), expected);
    if (expected === 'failed') {
      const error = events.find((event) => event.type === 'system.error');
      assert.ok(error != null, '相机失败必须发 system.error 事件');
      assert.match(error.text, /视觉初始化失败（视觉是强制依赖）：相机不可用/);
    } else {
      assert.equal(
        events.some((event) => event.type === 'system.error'),
        false,
        '就绪不应发错误事件',
      );
    }
    body.close();
  }
});

test('视觉：解释器构造失败报「视觉初始化失败」，仍置 failed 并发 system.error', async () => {
  for (const createVision of [
    (): never => {
      throw new Error('渲染器不支持世界版本 1.21.4');
    },
    async (): Promise<never> => {
      throw new Error('渲染器不支持世界版本 1.21.4');
    },
  ]) {
    const raw = makeRawBot();
    const events: LogEvent[] = [];
    const seen: string[] = [];
    const body = wireBody(raw.bot, {
      host: '127.0.0.1',
      port: 25565,
      username: 'Bot',
      goal: () => null,
      onEvent: (event) => events.push(event),
      onVisionState: (state) => seen.push(state),
      createVision,
    });
    raw.fire('spawn');
    await waitFor(() => seen.length > 0);
    assert.deepEqual(seen, ['failed']);
    assert.equal(body.visionState(), 'failed');
    const error = events.find((event) => event.type === 'system.error');
    assert.match(error?.text ?? '', /^视觉初始化失败（视觉是强制依赖）：渲染器不支持世界版本 1\.21\.4/);
    body.close();
  }
});

test('出生前扫描：entity 尚未出现时不崩溃，也不发自动事件', () => {
  const raw = makeRawBot();
  raw.bot.entity = undefined;
  const events: LogEvent[] = [];
  const body = wireBody(raw.bot, {
    host: '127.0.0.1',
    port: 25565,
    username: 'Bot',
    goal: () => '砍三棵树',
    onEvent: (event) => events.push(event),
  });

  assert.doesNotThrow(() => body.scan());
  assert.deepEqual(
    events.filter((event) => event.type === 'combat' || event.type === 'danger'),
    [],
  );
  body.close();
});

test('出生前战斗反射：没有 entity 时安全返回，不攻击也不寻路', async () => {
  const raw = makeRawBot();
  raw.bot.entity = undefined;
  const body = wireBody(raw.bot, {
    host: '127.0.0.1',
    port: 25565,
    username: 'Bot',
    goal: () => '砍三棵树',
    onEvent: () => {},
  });

  await assert.doesNotReject(() => body.reflex('combat', new AbortController().signal));
  assert.deepEqual(raw.killed, []);
  assert.deepEqual(raw.moves, []);
  body.close();
});

test('快照：背包、附近实体、目标都在', () => {
  const { body } = wired();
  const text = body.snapshot();
  assert.match(text, /位置：\(0, 64, 0\)/);
  assert.match(text, /\[inv:36\]dirt×3/);
  assert.match(text, /iron_ore/);
  assert.match(text, /zombie#7/);
  assert.match(text, /目标：砍三棵树/);
});

test('共享扫描结果驱动战斗与快照，不重复扫描', async () => {
  const { raw, body, events } = wired();
  let targetReads = 0;
  Object.defineProperty(raw.bot.entities['7'], 'target', {
    get() {
      targetReads += 1;
      return undefined;
    },
  });
  events.length = 0;

  await body.scan();
  assert.equal(events.filter((event) => event.type === 'combat' && event.phase === 'enter').length, 1);
  assert.equal(targetReads, 1, '一次扫描同时驱动战斗/狩猎/拾取判定');
  const readsAfterScan = targetReads;

  const text = body.snapshot();
  assert.equal(targetReads, readsAfterScan, '快照复用身体扫描结果，不再重复威胁扫描');
  assert.match(text, /实体：1 个，威胁总战力 6\.4/);
  body.close();
});

test('共享扫描结果驱动狩猎与快照', async () => {
  const { raw, body, events } = wired();
  delete raw.bot.entities['7'];
  const cow: any = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
  raw.bot.entities['11'] = cow;
  let targetReads = 0;
  Object.defineProperty(cow, 'target', {
    get() {
      targetReads += 1;
      return undefined;
    },
  });
  events.length = 0;

  await body.scan();
  assert.equal(events.filter((event) => event.type === 'hunt' && event.phase === 'enter').length, 1);
  const readsAfterScan = targetReads;
  const text = body.snapshot();
  assert.equal(targetReads, readsAfterScan, '快照复用扫描/预检后的共享威胁上下文');
  assert.match(text, /cow#11/);
  body.close();
});

test('威胁宽限：身体扫描与快照共享同一 ThreatTracker', () => {
  let walled = false;
  const { raw, body, events } = wired();
  const baseAt = raw.bot.blockAt;
  raw.bot.blockAt = (pos: { x: number; y: number; z: number }) =>
    walled && pos.x === 2 && pos.y === 65 ? { name: 'stone', boundingBox: 'block', position: pos } : baseAt(pos);
  (raw.bot.entities as Record<string, any>)['7'].position = makePos(5, 64, 0);
  events.length = 0;

  body.scan();
  assert.equal(events.filter((event) => event.type === 'combat' && event.phase === 'enter').length, 1);
  assert.match(body.snapshot(), /实体：1 个，威胁总战力 6\.4/);

  // 视线被墙挡住：仍在 3000ms 宽限内，扫描与快照都仍算威胁（与 ThreatTracker 一致）。
  walled = true;
  body.scan();
  const text = body.snapshot();
  const zombieLine = text.split('\n').find((line) => line.includes('zombie#7')) ?? '';
  assert.match(zombieLine, /威胁/, '宽限内快照仍标威胁');
  assert.match(text, /实体：1 个，威胁总战力 6\.4/);
  body.close();
});

test('分发：快照走 snapshot()，未知动作给清楚的回执', async () => {
  const { body } = wired();
  const ctx = { signal: new AbortController().signal, checkpoint: () => {} };
  assert.match(body.snapshot(), /## 世界快照/);
  assert.match((await body.execute('fly', {}, ctx)).text, /身体没有这个动作：fly/);
});

test('客户端报错：不崩，只记录（L2，不唤醒）', () => {
  const { raw, events } = wired();
  events.length = 0;
  raw.fire('error', new Error('socket hang up'));
  const errors = events.filter((event) => event.type === 'system.error');
  assert.equal(errors.length, 1);
  assert.equal(errors[0]?.level, 2);
  assert.match(errors[0]?.text ?? '', /socket hang up/);
});

test('close 真的断开连接', () => {
  const { raw, body } = wired();
  body.close();
  assert.equal(raw.bot.quitCalled, true);
});

test('扫描：真该动手时发 combat enter（L5 静默）；活动期间不重复武装', () => {
  const { body, events } = wired();
  events.length = 0;
  body.scan();
  const enters = events.filter((event) => event.type === 'combat' && event.phase === 'enter');
  assert.equal(enters.length, 1);
  assert.equal(enters[0]?.level, 5);
  assert.equal(enters[0]?.silent, true, '自动战斗对模型静默');

  body.scan();
  assert.equal(
    events.filter((event) => event.type === 'combat' && event.phase === 'enter').length,
    1,
    '条件活跃期间 begin 幂等，不重发',
  );
});

test('低血遇到怪：danger enter（L2 记录、无进行时文案）+ 静默触发撤退反射，不战斗', () => {
  const { raw, body, events } = wired();
  raw.bot.health = 4; // 低血 → 打不过
  events.length = 0;

  body.scan();

  const danger = events.filter((event) => event.type === 'danger' && event.phase === 'enter');
  assert.equal(danger.length, 1, '应该发一条危险进入');
  assert.equal(danger[0]?.level, 2, '危险进入是记录级：逃跑反射处理，不唤醒模型');
  assert.doesNotMatch(danger[0]?.text ?? '', /正在往怪物最少的方向撤/, 'B2：撤退由 flee 成对表达，文案去进行时');
  const flee = events.filter((event) => event.type === 'flee' && event.phase === 'enter');
  assert.equal(flee.length, 1, '应该武装撤退反射');
  assert.equal(flee[0]?.level, 5);
  assert.equal(flee[0]?.silent, true, '撤退反射对模型静默');
  assert.equal(
    events.filter((event) => event.type === 'combat' && event.phase === 'enter').length,
    0,
    '不该触发战斗反射',
  );
});

test('逃跑反射：安全撤退模块走精确节点，观测出口完整记录并安全退出', async () => {
  const observations: RetreatObservation[] = [];
  const { raw, body, events } = wired({ onRetreat: (note) => observations.push(note) });
  raw.bot.entity.position = makePos(0.5, 64, 0.5);
  (raw.bot.entities as Record<string, any>)['7'].position = makePos(10.5, 64, 0.5);
  raw.bot.blockAt = (pos: { x: number; y: number; z: number }) => ({
    name: pos.y <= 63 ? 'stone' : 'air',
    boundingBox: pos.y <= 63 ? 'block' : 'empty',
    position: pos,
  });
  raw.bot.health = 4;
  events.length = 0;
  body.scan();
  assert.equal(events.filter((e) => e.type === 'flee' && e.phase === 'enter').length, 1);
  await body.reflex('flee', new AbortController().signal);

  assert.equal(events.filter((e) => e.type === 'flee' && e.phase === 'exit').length, 1);
  assert.equal(raw.moves.length, 1);
  const move = raw.moves[0]!;
  assert.ok(move.x < -12, '默认阶梯选中 12 格以外远距');
  assert.deepEqual([move.x, move.y, move.z], [Math.floor(move.x), move.y, Math.floor(move.z)]);
  const walks = observations.filter((o): o is Extract<RetreatObservation, { event: 'walk' }> => o.event === 'walk');
  assert.equal(walks.length, 1);
  assert.equal(walks[0]?.outcome, 'reached');
  const ends = observations.filter(
    (o): o is Extract<RetreatObservation, { event: 'round.end' }> => o.event === 'round.end',
  );
  assert.deepEqual(
    ends.map((o) => o.result),
    ['advanced', 'safe'],
  );
  assert.ok(observations.some((o) => o.event === 'retreat.end' && o.outcome === 'safe'));
  assert.equal(
    events.some((e) => e.type.includes('retreat')),
    false,
    '观测不进事件链/模型上下文',
  );
});

test('逃跑反射：方块读取抛错按不可用处理，不崩溃并仍发 flee exit', async () => {
  const { raw, body, events } = wired();
  raw.bot.entity.position = makePos(0.5, 64, 0.5);
  (raw.bot.entities as Record<string, any>)['7'].position = makePos(10.5, 64, 0.5);
  raw.bot.health = 4;
  events.length = 0;
  body.scan();
  assert.equal(events.filter((e) => e.type === 'flee' && e.phase === 'enter').length, 1);
  // 撤退开始后方块读取抛错：按不可用干点处理，不崩溃并仍发 flee exit。
  raw.bot.blockAt = () => {
    throw new Error('chunk unloaded');
  };
  await body.reflex('flee', new AbortController().signal);
  assert.equal(events.filter((e) => e.type === 'flee' && e.phase === 'exit').length, 1);
});

test('逃跑反射：威胁扫描异常时不报安全（未知按 unknown 收口）', async () => {
  const observations: RetreatObservation[] = [];
  const { raw, body, events } = wired({ onRetreat: (note) => observations.push(note) });
  raw.bot.health = 4;
  events.length = 0;
  body.scan();
  assert.equal(events.filter((e) => e.type === 'flee' && e.phase === 'enter').length, 1);

  // 撤退开始后威胁扫描抛错：空威胁列表是未知，不是安全。
  Object.defineProperty(raw.bot.entities['7'], 'target', {
    get() {
      throw new Error('threat scan failed');
    },
  });
  await body.reflex('flee', new AbortController().signal);

  const exit = events.find((event) => event.type === 'flee' && event.phase === 'exit');
  assert.ok(exit != null);
  assert.doesNotMatch(exit.text, /身体已安全/);
  assert.equal((exit.payload as { outcome?: string }).outcome, 'unknown');
  assert.equal(exit.level, 3, '未确认安全要唤醒模型处理');
  assert.deepEqual(raw.moves, [], '威胁未知时不凭猜测移动');
  assert.ok(observations.some((o) => o.event === 'retreat.end' && o.outcome === 'unknown'));
  assert.equal(
    observations.some((o) => o.event === 'retreat.end' && o.outcome === 'safe'),
    false,
    '未知不能当 safe',
  );
  body.close();
});

test('逃跑反射：自身位置非有限导致威胁未知时不报安全', async () => {
  const { raw, body, events } = wired();
  raw.bot.health = 4;
  events.length = 0;
  body.scan();
  assert.equal(events.filter((e) => e.type === 'flee' && e.phase === 'enter').length, 1);

  raw.bot.entity.position = makePos(Number.NaN, 64, 0);
  await body.reflex('flee', new AbortController().signal);

  const exit = events.find((event) => event.type === 'flee' && event.phase === 'exit');
  assert.ok(exit != null);
  assert.doesNotMatch(exit.text, /身体已安全/);
  assert.equal((exit.payload as { outcome?: string }).outcome, 'unknown');
  assert.deepEqual(raw.moves, []);
  body.close();
});

test('KillAura 打到一半发现打不过：停手 + 危险进入 + 武装撤退（A3：与扫描同一路径）', async () => {
  const { raw, body, events } = wired();
  raw.bot.health = 4;
  events.length = 0;

  await body.reflex('combat', new AbortController().signal);

  assert.deepEqual(raw.killed, [], '不该继续攻击');
  assert.equal(raw.moves.length, 0, '不做无效的 10 格逃跑');
  const danger = events.filter((event) => event.type === 'danger' && event.phase === 'enter');
  assert.equal(danger.length, 1);
  assert.equal(danger[0]?.level, 2);
  assert.equal(
    events.filter((event) => event.type === 'flee' && event.phase === 'enter').length,
    1,
    'A3：残留分支改走 scanCombat 相同的撤退路径',
  );
  assert.doesNotMatch(danger[0]?.text ?? '', /停手了，你定怎么处理/, '旧残留文案删除');
});

test('扫描：有敌人时按战斗力从高到低排进事件', () => {
  const { raw, body, events } = wired();
  raw.bot.entities['11'] = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
  events.length = 0;

  body.scan();

  const engage = events.filter((event) => event.type === 'combat' && event.phase === 'enter');
  assert.equal(engage.length, 1);
  assert.equal((engage[0]?.payload as { action?: string } | undefined)?.action, 'engage');
  const text = engage[0]?.text ?? '';
  assert.match(text, /zombie\(6\.4\)/, '僵尸是唯一值得打的目标（原版 2 点护甲计入战力）');
  assert.doesNotMatch(text, /cow\(0\)/, '食物动物不自动接管身体');
});

test('战斗扫描：20 格外的打得住威胁也武装战斗，目标只来自完整威胁集合', () => {
  const { raw, body, events } = wired();
  (raw.bot.entities as Record<string, any>)['7'] = { id: 7, name: 'zombie', position: makePos(20, 64, 0.5) };
  events.length = 0;

  body.scan();

  const enters = events.filter((event) => event.type === 'combat' && event.phase === 'enter');
  assert.equal(enters.length, 1, '20 格僵尸（跟随 35）仍在威胁集合，打得过就该武装战斗');
  assert.match(enters[0]?.text ?? '', /zombie/, '战斗目标包含该威胁，不被 16 格列表截断');
  body.close();
});

test('KillAura：20 格外的威胁同样被攻击，不回退到 16 格列表', async () => {
  const { raw, body } = wired();
  (raw.bot.entities as Record<string, any>)['7'] = { id: 7, name: 'zombie', position: makePos(20, 64, 0.5) };
  await body.reflex('combat', new AbortController().signal);
  assert.deepEqual(raw.killed, ['zombie'], '完整威胁集合里的威胁不因距离被放弃');
  body.close();
});

test('自身状态未知：血量读不到时跳过战斗评估，不武装战斗/逃跑也不发危险结论', () => {
  const { raw, body, events } = wired();
  delete raw.bot.health;
  events.length = 0;

  body.scan();

  assert.equal(
    events.filter((event) => event.type === 'combat' || event.type === 'danger' || event.type === 'flee').length,
    0,
    '血量未知不默认满血评估战斗；不武装战斗/逃跑，也不发危险/安全结论',
  );
  body.close();
});

test('自身状态未知：血量读不到时战斗执行体不凭猜测攻击', async () => {
  const { raw, body, events } = wired();
  delete raw.bot.health;
  events.length = 0;

  await body.reflex('combat', new AbortController().signal);

  assert.deepEqual(raw.killed, [], '血量未知：跳过战斗评估，不攻击');
  assert.equal(
    events.filter((event) => event.type === 'flee' && event.phase === 'enter').length,
    0,
    '不凭未知状态武装逃跑',
  );
  body.close();
});

test('扫描：自身战力与事件目标战力走真实装备与状态效果', () => {
  const { raw, body, events } = wired();
  raw.bot.heldItem = {
    name: 'diamond_sword',
    count: 1,
    components: [
      {
        type: 'enchantments',
        data: { enchantments: [{ id: mcData.enchantmentsByName.sharpness.id, level: 5 }], showTooltip: true },
      },
    ],
  };
  raw.bot.entity.effects = { 4: { id: 4, amplifier: 0, duration: 200 } };
  events.length = 0;

  body.scan();

  const engage = events.filter((event) => event.type === 'combat' && event.phase === 'enter');
  assert.equal(engage.length, 1);
  const text = engage[0]?.text ?? '';
  // 钻石剑 7 + 力量 I(+3) + 锋利 V(+3) = 13 伤害 × 1.6 = 20.8 DPS；20 血无甲 → 战力 42。
  assert.match(text, /我战力 42/, '自身战力使用真实物品附魔与状态效果');
  assert.match(text, /zombie\(6\.4\)/);
});

test('只有食物动物时触发狩猎而不是战斗', async () => {
  const { raw, body, events } = wired();
  delete raw.bot.entities['7'];
  raw.bot.entities['11'] = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
  raw.bot.inventory.items = () => [{ name: 'bread', count: 10, slot: 38 }];
  events.length = 0;

  await body.scan();

  const hunt = events.filter((event) => event.type === 'hunt' && event.phase === 'enter');
  assert.equal(hunt.length, 1, '同层有食物动物就该狩猎');
  assert.equal(hunt[0]?.level, 5);
  assert.equal(hunt[0]?.silent, true, '狩猎对模型静默（L5）');
  assert.match(hunt[0]?.text ?? '', /cow/);
  assert.equal(
    events.filter((event) => event.type === 'combat' && event.phase === 'enter').length,
    0,
    '食物动物不再触发战斗反射',
  );
});

test('敌对威胁与食物同时存在时只触发战斗，目标不含食物', () => {
  const { raw, body, events } = wired();
  raw.bot.entities['11'] = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
  events.length = 0;

  body.scan();

  const combat = events.filter((event) => event.type === 'combat' && event.phase === 'enter');
  assert.equal(combat.length, 1);
  assert.match(combat[0]?.text ?? '', /zombie/);
  assert.doesNotMatch(combat[0]?.text ?? '', /cow/, '战斗目标只含敌对威胁，不含食物');
  assert.equal(
    events.filter((event) => event.type === 'hunt' && event.phase === 'enter').length,
    0,
    '有威胁时不回退到狩猎',
  );
});

test('饥饿且有食物时进食优先于狩猎', async () => {
  const { raw, body, events } = wired();
  delete raw.bot.entities['7'];
  raw.bot.entities['11'] = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
  raw.bot.food = 10; // 低于回血门槛 18
  events.length = 0;

  await body.scan();

  assert.equal(events.filter((event) => event.type === 'eat' && event.phase === 'enter').length, 1, '饿照常武装进食');
  assert.equal(
    events.filter((event) => event.type === 'hunt' && event.phase === 'enter').length,
    1,
    '食物照常武装狩猎',
  );
  // 谁先跑由 Runner 按优先级仲裁：eat(20) > hunt(15)，狩猎途中变饿被进食抢占（见下条测试与 reflex.test.ts）。
  const byName = new Map(REFLEXES.map((reflex) => [reflex.name, reflex]));
  assert.ok(
    (byName.get(EAT_REFLEX)?.priority ?? 0) > (byName.get(HUNT_REFLEX)?.priority ?? 0),
    '进食优先级必须高于狩猎',
  );
});

test('KillAura：只打威胁目标，按战斗力从高到低，食物动物不碰', async () => {
  const { raw, body } = wired();
  raw.bot.entities['11'] = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
  raw.bot.entities['12'] = { id: 12, name: 'skeleton', position: makePos(4, 64, 0) };
  // 两个怪一起上要打得过：给假 bot 穿满钻石甲（原版 20 护甲 / 8 韧性）。
  raw.bot.inventory.slots[5] = { name: 'diamond_helmet', count: 1, slot: 5 };
  raw.bot.inventory.slots[6] = { name: 'diamond_chestplate', count: 1, slot: 6 };
  raw.bot.inventory.slots[7] = { name: 'diamond_leggings', count: 1, slot: 7 };
  raw.bot.inventory.slots[8] = { name: 'diamond_boots', count: 1, slot: 8 };

  await body.reflex('combat', new AbortController().signal);

  assert.deepEqual(raw.killed, ['zombie', 'skeleton'], '先打战力 6.4 的僵尸，再打 4 的骷髅');
});

test('狩猎执行体：只攻击食物目标，杀完捡走掉落并发 exit', async () => {
  const { raw, body, events } = wired();
  delete raw.bot.entities['7'];
  raw.bot.entities['11'] = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
  events.length = 0;
  await body.scan();
  assert.equal(events.filter((event) => event.type === 'hunt' && event.phase === 'enter').length, 1);

  await body.reflex('hunt', new AbortController().signal);

  assert.deepEqual(raw.killed, ['cow'], '只打食物目标');
  assert.ok(raw.moves.length >= 1, '杀完应该走去捡掉落');
  const drops = Object.values(raw.bot.entities as Record<string, unknown>).filter(
    (entity) => (entity as { name?: string }).name === 'item',
  );
  assert.deepEqual(drops, [], '掉落物应该被捡掉');
  assert.equal(
    events.filter((event) => event.type === 'hunt' && event.phase === 'exit').length,
    1,
    '执行体 finally 发 exit',
  );
  body.close();
});

test('狩猎执行体：信号已打断就立即返回，不碰任何生物', async () => {
  const { raw, body } = wired();
  delete raw.bot.entities['7'];
  raw.bot.entities['11'] = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
  const nav = navigatorFor(raw.bot);
  const aborter = new AbortController();
  aborter.abort();

  await body.reflex('hunt', aborter.signal);

  assert.deepEqual(raw.killed, [], '没有攻击发生');
  assert.equal(nav.movementMode(), 'full', '进入即被打断也恢复 full 配置');
  body.close();
});

test('狩猎准入：预检无路/超时/路线经过水/目标在水中不武装狩猎；干燥合格路线才武装', async () => {
  for (const scenario of [
    { name: '预检无路', outcome: { status: 'noPath' as const } },
    { name: '预检超时', outcome: { status: 'timeout' as const } },
  ]) {
    const { raw, body, events } = wired();
    delete raw.bot.entities['7'];
    raw.bot.entities['11'] = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
    raw.fixture.setPreflightHandler(() => scenario.outcome);
    events.length = 0;
    await body.scan();
    assert.equal(
      events.filter((e) => e.type === 'hunt' && e.phase === 'enter').length,
      0,
      `${scenario.name}时不武装狩猎`,
    );
    assert.equal(raw.navigation.preflightQueries().length, 1, `${scenario.name}: 候选仍逐一走预检`);
    body.close();
  }

  // 路线经过水：预检成功但节点脚格是水 → 规则拒绝，不武装。
  {
    const { raw, body, events } = wired();
    delete raw.bot.entities['7'];
    raw.bot.entities['11'] = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
    const baseAt = raw.bot.blockAt;
    raw.bot.blockAt = (pos: any) => (pos.x === 2 && pos.y === 64 ? { name: 'water', liquid: true } : baseAt(pos));
    raw.fixture.setPreflightHandler(() => successOutcome([[2, 64, 0]], true));
    events.length = 0;
    await body.scan();
    assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'enter').length, 0, '路线经过水时不武装狩猎');
    assert.equal(raw.navigation.preflightQueries().length, 1, '候选仍逐一走预检');
    body.close();
  }

  // 需要挖/放的路线由 hunt 配置档（allowBreak/allowPlace=false）保证不会产生；
  // 规则层仍拒绝带 toBreak/toPlace 的路线（直接驱动预检结果验证）。
  for (const scenario of [
    {
      name: '路线需要挖',
      path: [{ x: 2, y: 64, z: 0, toBreak: [{ x: 2, y: 64, z: 0 }], toPlace: [] }],
    },
    {
      name: '路线需要放',
      path: [{ x: 2, y: 64, z: 0, toBreak: [], toPlace: [{ x: 2, y: 64, z: 0 }] }],
    },
  ]) {
    const { raw, body, events } = wired();
    delete raw.bot.entities['7'];
    raw.bot.entities['11'] = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
    const nav = navigatorFor(raw.bot);
    nav.planHuntPath = async () => ({ status: 'success', path: scenario.path });
    events.length = 0;
    await body.scan();
    assert.equal(
      events.filter((e) => e.type === 'hunt' && e.phase === 'enter').length,
      0,
      `${scenario.name}时不武装狩猎`,
    );
    body.close();
  }

  // 目标在水中：候选层拒绝，不探测路线。
  {
    const { raw, body, events } = wired();
    delete raw.bot.entities['7'];
    raw.bot.entities['11'] = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
    const baseAt = raw.bot.blockAt;
    raw.bot.blockAt = (pos: any) => (pos.x === 6 && pos.y === 64 ? { name: 'water', liquid: true } : baseAt(pos));
    events.length = 0;
    await body.scan();
    assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'enter').length, 0, '目标在水中时不武装狩猎');
    assert.equal(raw.navigation.preflightQueries().length, 0, '候选层拒绝的目标不做路线预检');
    body.close();
  }

  // 目标干燥且路线合格才武装狩猎。
  {
    const { raw, body, events } = wired();
    delete raw.bot.entities['7'];
    raw.bot.entities['11'] = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
    events.length = 0;
    await body.scan();
    assert.equal(
      events.filter((e) => e.type === 'hunt' && e.phase === 'enter').length,
      1,
      '目标干燥且路线合格才武装狩猎',
    );
    assert.equal(raw.navigation.preflightQueries().length, 1);
    body.close();
  }
});

test('狩猎执行体：跳过不合格目标，只攻击通过准入的目标并在结束后恢复 full', async () => {
  const { raw, body, events } = wired();
  delete raw.bot.entities['7'];
  raw.bot.entities['11'] = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
  raw.bot.entities['12'] = { id: 12, name: 'pig', position: makePos(-6, 64, 0) };
  raw.fixture.setPreflightHandler((goal) => {
    const pos = goalPosition(goal);
    if (pos.x === 6) return { status: 'noPath' };
    return successOutcome([[pos.x, pos.y, pos.z]], true);
  });
  const nav = navigatorFor(raw.bot);
  let modeDuringAttack: string | null = null;
  const originalAttack = raw.bot.attack;
  raw.bot.attack = (entity: any) => {
    modeDuringAttack = nav.movementMode();
    originalAttack(entity);
  };
  events.length = 0;

  await body.scan();
  const enters = events.filter((e) => e.type === 'hunt' && e.phase === 'enter');
  assert.equal(enters.length, 1);
  assert.match(enters[0]?.text ?? '', /pig/, '事件只列合格目标');
  assert.doesNotMatch(enters[0]?.text ?? '', /cow/, '不合格目标被跳过');
  assert.equal(raw.navigation.preflightQueries().length, 2, '两个候选都逐一走过预检');

  await body.reflex('hunt', new AbortController().signal);
  assert.deepEqual(raw.killed, ['pig'], '只攻击通过准入的目标');
  assert.equal(modeDuringAttack, 'hunt', '攻击期间使用 hunt 寻路配置');
  assert.equal(nav.movementMode(), 'full', '狩猎结束后恢复 full 配置');
  body.close();
});

test('狩猎执行体：没有合格目标时不攻击任何生物', async () => {
  const { raw, body } = wired();
  delete raw.bot.entities['7'];
  raw.bot.entities['11'] = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
  raw.fixture.setPreflightHandler(() => ({ status: 'noPath' }));
  const nav = navigatorFor(raw.bot);

  await body.reflex('hunt', new AbortController().signal);

  assert.deepEqual(raw.killed, [], '没有攻击发生');
  assert.equal(nav.movementMode(), 'full', '没有目标也恢复 full 配置');
  body.close();
});

/** 假近战攻击挂起：攻击循环挥击但目标不死亡，供动态复核在追猎途中触发。 */
function hangingAttack(raw: Raw): { calls: () => number; release: () => void } {
  const attack = controllableAttack(raw);
  return { calls: attack.calls, release: attack.release };
}

/**
 * 假近战攻击：记录攻击原语的首次挥击、挥击次数与被中止时 Navigator.stop 的调用。
 * 默认不击杀目标（目标保持存活，攻击循环持续到外部信号中止，模拟假攻击挂起）。
 */
function controllableAttack(
  raw: Raw,
  options: { hang?: boolean; onStart?: () => void } = {},
): {
  starts: () => number;
  calls: () => number;
  stops: () => number;
  release: () => void;
  setOnStart: (fn: (() => void) | null) => void;
} {
  const attacked = new Set<unknown>();
  let swings = 0;
  let onStart = options.onStart ?? null;
  raw.bot.attack = (entity: { id?: unknown }) => {
    swings += 1;
    const key = entity?.id ?? entity;
    if (!attacked.has(key)) {
      attacked.add(key);
      onStart?.();
    }
  };
  let stops = 0;
  const nav = navigatorFor(raw.bot);
  const originalStop = nav.stop.bind(nav);
  nav.stop = () => {
    stops += 1;
    originalStop();
  };
  return {
    starts: () => attacked.size,
    calls: () => swings,
    stops: () => stops,
    release: () => {},
    setOnStart: (fn: (() => void) | null) => {
      onStart = fn;
    },
  };
}

/** 测试安全兜底：到点中止并释放攻击，只用于让旧实现的失败表现为断言失败而不是挂死。 */
function safetyAbort(
  aborter: AbortController,
  onFire: () => void,
  ms = 1200,
): { fired: () => boolean; clear: () => void } {
  let fired = false;
  const timer = setTimeout(() => {
    fired = true;
    onFire();
    aborter.abort();
  }, ms);
  return {
    fired: () => fired,
    clear: () => clearTimeout(timer),
  };
}

test('狩猎途中变饿被进食抢占', async () => {
  const { raw, body, events } = wired();
  delete raw.bot.entities['7'];
  raw.bot.entities['11'] = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
  const attack = hangingAttack(raw);
  events.length = 0;
  await body.scan();
  assert.equal(events.filter((event) => event.type === 'hunt' && event.phase === 'enter').length, 1);

  const aborter = new AbortController();
  const huntDone = body.reflex('hunt', aborter.signal);
  await waitFor(() => attack.calls() > 0);

  // 狩猎途中变饿：进食条件照常武装（eat 20 > hunt 15，由 Runner 按优先级抢占）。
  raw.bot.food = 10;
  await body.scan();
  assert.equal(
    events.filter((event) => event.type === 'eat' && event.phase === 'enter').length,
    1,
    '狩猎途中变饿：进食照常武装',
  );
  assert.equal(
    events.filter((event) => event.type === 'hunt' && event.phase === 'enter').length,
    1,
    '狩猎活跃期间不重复武装',
  );

  // 收口：打断狩猎执行体，攻击原语认 abort 返回，执行体 finally 收尾。
  aborter.abort();
  attack.release();
  await huntDone;
  assert.equal(
    events.filter((event) => event.type === 'hunt' && event.phase === 'exit').length,
    1,
    '狩猎执行体 abort 路径也发 exit',
  );
  body.close();
});

test('狩猎途中出现敌对威胁被战斗或逃跑抢占', async () => {
  const { raw, body, events } = wired();
  delete raw.bot.entities['7'];
  raw.bot.entities['11'] = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
  const attack = hangingAttack(raw);
  events.length = 0;
  await body.scan();
  assert.equal(events.filter((event) => event.type === 'hunt' && event.phase === 'enter').length, 1);

  const aborter = new AbortController();
  const huntDone = body.reflex('hunt', aborter.signal);
  await waitFor(() => attack.calls() > 0);

  // 狩猎途中出现敌对威胁：战斗（30）照常武装；判打不过时逃跑（35）也照常武装。
  raw.bot.entities['7'] = { id: 7, name: 'zombie', position: makePos(3, 64, 0) };
  await body.scan();
  assert.equal(
    events.filter((event) => event.type === 'combat' && event.phase === 'enter').length,
    1,
    '狩猎途中出现威胁：战斗照常武装',
  );
  assert.equal(
    events.filter((event) => event.type === 'hunt' && event.phase === 'enter').length,
    1,
    '狩猎活跃期间不重复武装',
  );

  raw.bot.health = 4;
  await body.scan();
  assert.equal(
    events.filter((event) => event.type === 'flee' && event.phase === 'enter').length,
    1,
    '判打不过：逃跑照常武装',
  );
  assert.equal(events.filter((event) => event.type === 'danger' && event.phase === 'enter').length, 1);

  aborter.abort();
  attack.release();
  await huntDone;
  assert.equal(
    events.filter((event) => event.type === 'hunt' && event.phase === 'exit').length,
    1,
    '狩猎执行体 abort 路径也发 exit',
  );
  body.close();
});

test('狩猎：追猎途中目标进水立即停手并放弃', async () => {
  const { raw, body, events } = wired();
  delete raw.bot.entities['7'];
  const cow: any = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
  raw.bot.entities['11'] = cow;
  const attack = controllableAttack(raw, {
    onStart: () => {
      cow.isInWater = true;
    },
  });
  const nav = navigatorFor(raw.bot);
  events.length = 0;
  await body.scan();
  assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'enter').length, 1);

  const aborter = new AbortController();
  const safety = safetyAbort(aborter, () => attack.release());
  try {
    await body.reflex('hunt', aborter.signal);
  } finally {
    safety.clear();
  }

  assert.equal(safety.fired(), false, '目标进水应被动态复核中止，不等安全兜底');
  assert.equal(attack.starts(), 1, '放弃后不再攻击该目标');
  assert.ok(attack.stops() >= 1, '中止攻击要停掉追击移动');
  assert.equal(raw.killed.length, 0, '没有击杀发生');
  assert.equal(nav.movementMode(), 'full', '退出后恢复 full 寻路模式');
  assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'exit').length, 1, 'hunt enter/exit 成对');

  // 同位置目标已离水（恢复干燥合格）：仍被记住放弃，下一轮扫描不重复武装或攻击。
  delete cow.isInWater;
  await body.scan();
  assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'enter').length, 1, '同位置不重复武装');
  await body.reflex('hunt', new AbortController().signal);
  assert.equal(attack.starts(), 1, '同位置不再攻击被放弃目标');

  // 位置变化后下一轮重新评估，恢复狩猎资格。
  cow.position = makePos(5, 64, 0);
  await body.scan();
  assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'enter').length, 2, '位置变化后重新评估');
  body.close();
});

test('狩猎：追猎途中路线失效（需要挖/放/经过水）立即停手并恢复 full 寻路模式', async () => {
  const invalidPaths: Array<{
    name: string;
    apply: (raw: Raw, cow: any) => { status: 'success'; path: any[] };
  }> = [
    {
      name: '需要挖',
      apply: (_raw, cow) => {
        cow.position = makePos(7, 64, 0);
        return {
          status: 'success',
          path: [{ x: 7, y: 64, z: 0, toBreak: [{ x: 7, y: 64, z: 0 }], toPlace: [] }],
        };
      },
    },
    {
      name: '需要放',
      apply: (_raw, cow) => {
        cow.position = makePos(7, 64, 0);
        return {
          status: 'success',
          path: [{ x: 7, y: 64, z: 0, toBreak: [], toPlace: [{ x: 7, y: 64, z: 0 }] }],
        };
      },
    },
    {
      name: '同位置世界方块变化后需要挖',
      apply: (raw) => {
        const base = raw.bot.blockAt;
        raw.bot.blockAt = (pos: any) =>
          pos.x === 5 && pos.y === 64 ? { name: 'stone', boundingBox: 'block', position: pos } : base(pos);
        return {
          status: 'success',
          path: [{ x: 5, y: 64, z: 0, toBreak: [{ x: 5, y: 64, z: 0 }], toPlace: [] }],
        };
      },
    },
    {
      name: '经过水',
      apply: (raw) => {
        const base = raw.bot.blockAt;
        raw.bot.blockAt = (pos: any) => (pos.x === 5 && pos.y === 64 ? { name: 'water', liquid: true } : base(pos));
        return { status: 'success', path: [{ x: 5, y: 64, z: 0, toBreak: [], toPlace: [] }] };
      },
    },
  ];
  for (const variant of invalidPaths) {
    const { raw, body, events } = wired();
    delete raw.bot.entities['7'];
    const cow: any = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
    raw.bot.entities['11'] = cow;
    raw.fixture.setPreflightHandler((goal) => {
      const pos = goalPosition(goal);
      return successOutcome(
        [
          [5, 64, 0],
          [pos.x, pos.y, pos.z],
        ],
        true,
      );
    });
    const nav = navigatorFor(raw.bot);
    const originalPlan = nav.planHuntPath.bind(nav);
    let invalidPath: { status: 'success'; path: any[] } | null = null;
    let planCalls = 0;
    nav.planHuntPath = (target, signal, isCancelled) => {
      planCalls += 1;
      if (invalidPath != null) return Promise.resolve(invalidPath);
      return originalPlan(target, signal, isCancelled);
    };
    const attack = controllableAttack(raw, {
      onStart: () => {
        invalidPath = variant.apply(raw, cow);
      },
    });
    events.length = 0;
    await body.scan();
    assert.equal(
      events.filter((e) => e.type === 'hunt' && e.phase === 'enter').length,
      1,
      `${variant.name}: 先武装狩猎`,
    );
    const callsBeforeAttack = planCalls;
    const aborter = new AbortController();
    const safety = safetyAbort(aborter, () => attack.release());
    try {
      await body.reflex('hunt', aborter.signal);
    } finally {
      safety.clear();
    }
    assert.equal(safety.fired(), false, `${variant.name}: 路线失效应被动态复核中止`);
    assert.equal(attack.starts(), 1, `${variant.name}: 放弃后不重打`);
    assert.ok(attack.stops() >= 1, `${variant.name}: 停掉攻击移动`);
    assert.equal(nav.movementMode(), 'full', `${variant.name}: 恢复 full 寻路模式`);
    assert.equal(
      events.filter((e) => e.type === 'hunt' && e.phase === 'exit').length,
      1,
      `${variant.name}: hunt exit 成对`,
    );
    assert.ok(planCalls > callsBeforeAttack, `${variant.name}: 路线失效应重新预检`);
    body.close();
  }
});

test('狩猎：敌对威胁出现时让位给战斗/逃跑，且不会继续攻击食物', async () => {
  for (const mode of ['combat', 'flee'] as const) {
    const { raw, body, events } = wired();
    delete raw.bot.entities['7'];
    const cow: any = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
    raw.bot.entities['11'] = cow;
    if (mode === 'flee') raw.bot.health = 4;
    const attack = controllableAttack(raw, {
      onStart: () => {
        raw.bot.entities['7'] = { id: 7, name: 'zombie', position: makePos(3, 64, 0) };
      },
    });
    const nav = navigatorFor(raw.bot);
    events.length = 0;
    await body.scan();
    assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'enter').length, 1, `${mode}: 先武装狩猎`);
    const aborter = new AbortController();
    const safety = safetyAbort(aborter, () => attack.release());
    try {
      await body.reflex('hunt', aborter.signal);
    } finally {
      safety.clear();
    }
    assert.equal(safety.fired(), false, `${mode}: 威胁出现应被动态复核发现`);
    assert.equal(attack.starts(), 1, `${mode}: 让位后不再攻击食物`);
    assert.ok(attack.stops() >= 1, `${mode}: 停掉追击移动`);
    assert.equal(nav.movementMode(), 'full', `${mode}: 恢复 full 寻路模式`);
    assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'exit').length, 1, `${mode}: hunt exit 成对`);
    if (mode === 'combat') {
      assert.equal(events.filter((e) => e.type === 'combat' && e.phase === 'enter').length, 1, '立即让位给战斗反射');
    } else {
      assert.equal(events.filter((e) => e.type === 'flee' && e.phase === 'enter').length, 1, '立即武装逃跑');
      assert.equal(events.filter((e) => e.type === 'danger' && e.phase === 'enter').length, 1, '危险判定落地');
    }
    body.close();
  }
});

test('狩猎：16 格外的敌对威胁同样中止狩猎（完整威胁集合，不按固定半径）', async () => {
  const { raw, body, events } = wired();
  delete raw.bot.entities['7'];
  const cow: any = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
  raw.bot.entities['11'] = cow;
  const attack = controllableAttack(raw, {
    onStart: () => {
      raw.bot.entities['7'] = { id: 7, name: 'zombie', position: makePos(20, 64, 0.5) };
    },
  });
  const nav = navigatorFor(raw.bot);
  events.length = 0;
  await body.scan();
  assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'enter').length, 1);
  const aborter = new AbortController();
  const safety = safetyAbort(aborter, () => attack.release());
  try {
    await body.reflex('hunt', aborter.signal);
  } finally {
    safety.clear();
  }
  assert.equal(safety.fired(), false, '20 格处无遮挡的僵尸仍属威胁集合，应中止狩猎');
  assert.equal(attack.starts(), 1, '让位后不再攻击食物');
  assert.equal(nav.movementMode(), 'full', '恢复 full 寻路模式');
  assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'exit').length, 1, 'hunt exit 成对');
  body.close();
});

test('狩猎：进食变饿可抢占，恢复后不重复攻击被放弃目标', async () => {
  const { raw, body, events } = wired();
  delete raw.bot.entities['7'];
  const cow: any = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
  raw.bot.entities['11'] = cow;
  let pathInvalid = false;
  const nav = navigatorFor(raw.bot);
  const originalPlan = nav.planHuntPath.bind(nav);
  nav.planHuntPath = (target, signal, isCancelled) => {
    if (pathInvalid) {
      return Promise.resolve({
        status: 'success',
        path: [
          {
            x: Math.floor(target.x),
            y: Math.floor(target.y),
            z: Math.floor(target.z),
            toBreak: [{ x: 1, y: 64, z: 0 }],
            toPlace: [],
          },
        ],
      });
    }
    return originalPlan(target, signal, isCancelled);
  };
  const attack = controllableAttack(raw, {
    onStart: () => {
      // 追猎途中路线失效：目标换到新位置并需要挖方块，动态复核应立即停手放弃。
      pathInvalid = true;
      cow.position = makePos(7, 64, 0);
    },
  });
  events.length = 0;
  await body.scan();
  assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'enter').length, 1);

  const aborter = new AbortController();
  const safety = safetyAbort(aborter, () => attack.release());
  try {
    await body.reflex('hunt', aborter.signal);
  } finally {
    safety.clear();
  }
  assert.equal(safety.fired(), false, '路线失效应被动态复核中止');
  assert.equal(attack.starts(), 1, '目标被放弃，本轮不重试');
  assert.equal(nav.movementMode(), 'full', '退出后恢复 full 寻路模式');
  assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'exit').length, 1, 'hunt exit 成对');

  // 路线恢复合格但目标没动：目标已经放弃；变饿后进食抢占，吃完恢复也不重打它。
  pathInvalid = false;
  raw.bot.food = 10;
  await body.scan();
  assert.equal(events.filter((e) => e.type === 'eat' && e.phase === 'enter').length, 1, '变饿武装进食');
  await body.reflex('eat', new AbortController().signal);
  assert.equal(raw.bot.food, 20, '进食吃到满 20');
  await body.scan();
  assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'enter').length, 1, '恢复后同位置不重复武装狩猎');
  await body.reflex('hunt', new AbortController().signal);
  assert.equal(attack.starts(), 1, '恢复后不再攻击被放弃目标');

  // 位置变化后下一轮扫描重新评估，恢复狩猎。
  cow.position = makePos(5, 64, 0);
  await body.scan();
  assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'enter').length, 2, '位置变化重新评估');
  body.close();
});

test('狩猎：攻击失败或返回但未击杀时放弃目标，不原地重复攻击', async () => {
  const { raw, body, events } = wired();
  delete raw.bot.entities['7'];
  raw.bot.entities['11'] = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
  let calls = 0;
  const aborter = new AbortController();
  raw.bot.attack = () => {
    calls += 1;
    // 旧实现没有放弃记忆会立刻再打同一个目标；失败累计到 3 次时中止，避免测试挂死。
    if (calls >= 3) aborter.abort();
    throw new Error('近战失败');
  };
  const nav = navigatorFor(raw.bot);
  events.length = 0;
  await body.scan();
  assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'enter').length, 1);

  await body.reflex('hunt', aborter.signal);

  assert.equal(calls, 1, '攻击失败后放弃目标，不反复重试');
  assert.equal(nav.movementMode(), 'full', '退出后恢复 full 寻路模式');
  assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'exit').length, 1, 'hunt enter/exit 成对');
  body.close();
});

test('狩猎：目标血量归零但实体尚未移除时不再重复攻击', async () => {
  const { raw, body, events } = wired();
  delete raw.bot.entities['7'];
  const cow: any = { id: 11, name: 'cow', position: makePos(6, 64, 0), health: 10 };
  raw.bot.entities['11'] = cow;
  let calls = 0;
  const aborter = new AbortController();
  raw.bot.attack = () => {
    calls += 1;
    cow.health = 0; // 击杀；服务端还没把实体从实体表删掉。
    if (calls >= 3) aborter.abort();
  };
  const nav = navigatorFor(raw.bot);
  events.length = 0;
  await body.scan();
  assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'enter').length, 1);

  await body.reflex('hunt', aborter.signal);

  assert.equal(calls, 1, '血量归零后不再重复攻击尸体');
  assert.equal(nav.movementMode(), 'full', '退出后恢复 full 寻路模式');
  assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'exit').length, 1, 'hunt enter/exit 成对');
  body.close();
});

test('狩猎：追猎途中水状态未知不当作干燥；目标消失立即停手', async () => {
  // 1) 目标水状态未知（方块读不到）：不能当作干燥继续追猎。
  {
    const { raw, body, events } = wired();
    delete raw.bot.entities['7'];
    raw.bot.entities['11'] = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
    const baseAt = raw.bot.blockAt;
    const attack = controllableAttack(raw, {
      onStart: () => {
        raw.bot.blockAt = (pos: any) => (pos.x === 6 && (pos.y === 64 || pos.y === 65) ? null : baseAt(pos));
      },
    });
    const nav = navigatorFor(raw.bot);
    events.length = 0;
    await body.scan();
    assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'enter').length, 1);
    const aborter = new AbortController();
    const safety = safetyAbort(aborter, () => attack.release());
    try {
      await body.reflex('hunt', aborter.signal);
    } finally {
      safety.clear();
    }
    assert.equal(safety.fired(), false, '水状态未知应被动态复核中止');
    assert.equal(attack.starts(), 1, '不再攻击水状态未知的目标');
    assert.equal(nav.movementMode(), 'full', '退出后恢复 full 寻路模式');
    assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'exit').length, 1, 'hunt exit 成对');
    body.close();
  }
  // 2) 目标从实体表消失：即使攻击循环挂起也要及时中止并退出。
  {
    const { raw, body, events } = wired();
    delete raw.bot.entities['7'];
    raw.bot.entities['11'] = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
    const attack = controllableAttack(raw, {
      hang: true,
      onStart: () => {
        delete raw.bot.entities['11'];
      },
    });
    const nav = navigatorFor(raw.bot);
    events.length = 0;
    await body.scan();
    assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'enter').length, 1);
    const aborter = new AbortController();
    const safety = safetyAbort(aborter, () => attack.release());
    try {
      await body.reflex('hunt', aborter.signal);
    } finally {
      safety.clear();
    }
    assert.equal(safety.fired(), false, '目标消失应动态复核中止，不等挂起的攻击循环');
    assert.equal(attack.starts(), 1);
    assert.equal(nav.movementMode(), 'full', '退出后恢复 full 寻路模式');
    assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'exit').length, 1, 'hunt exit 成对');
    body.close();
  }
});

test('狩猎：追猎中被抢占中止也恢复 full 寻路模式，不被挂起攻击卡住', async () => {
  const { raw, body, events } = wired();
  delete raw.bot.entities['7'];
  const cow: any = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
  raw.bot.entities['11'] = cow;
  const attack = controllableAttack(raw, { hang: true });
  const nav = navigatorFor(raw.bot);
  events.length = 0;
  await body.scan();
  assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'enter').length, 1);

  const aborter = new AbortController();
  const safety = safetyAbort(aborter, () => attack.release());
  const huntDone = body.reflex('hunt', aborter.signal);
  await waitFor(() => attack.starts() > 0);
  aborter.abort();
  try {
    await huntDone;
  } finally {
    safety.clear();
  }

  assert.equal(safety.fired(), false, 'abort 不应等待挂起的攻击循环落定');
  assert.equal(nav.movementMode(), 'full', 'abort 路径也恢复 full 寻路模式');
  assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'exit').length, 1, 'hunt exit 成对');
  assert.equal(raw.killed.length, 0, '没有击杀发生');
  body.close();
});

test('狩猎：多片路线预检异步完成，partial 前缀不武装且位置不变时复用缓存', async () => {
  const { raw, body, events } = wired();
  delete raw.bot.entities['7'];
  raw.bot.entities['11'] = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
  let slices = 0;
  raw.fixture.setPreflightHandler((goal) => {
    const pos = goalPosition(goal);
    slices += 1;
    if (slices === 1)
      return successOutcome(
        [
          [0, 64, 0],
          [1, 64, 0],
        ],
        false,
      );
    return successOutcome([[pos.x, pos.y, pos.z]], true);
  });
  events.length = 0;
  const pending = body.scan();
  assert.equal(
    events.filter((e) => e.type === 'hunt' && e.phase === 'enter').length,
    0,
    'partial 前缀不算路线：异步扫描未阻塞当前调用，也未同步武装',
  );
  assert.equal(raw.navigation.preflightQueries().length, 1);
  assert.equal(slices, 1);
  await pending;
  assert.equal(slices, 2, '跨到第二片才拿到 success');
  assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'enter').length, 1, '跨片成功后才武装狩猎');
  await body.scan();
  assert.equal(raw.navigation.preflightQueries().length, 2, '位置未变的同一目标命中缓存，不再重复预检');
  assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'enter').length, 1, '活跃期间不重复武装');
  body.close();
});

test('狩猎：不可达目标沿既有 timeout 收口，timeout 不缓存、下一次重新预检，目标换位也重新预检', async () => {
  const { raw, body, events } = wired();
  delete raw.bot.entities['7'];
  const cow: any = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
  raw.bot.entities['11'] = cow;
  let slices = 0;
  raw.fixture.setPreflightHandler(() => {
    slices += 1;
    if (slices === 1)
      return successOutcome(
        [
          [0, 64, 0],
          [1, 64, 0],
        ],
        false,
      );
    return { status: 'timeout' };
  });
  events.length = 0;
  const pending = body.scan();
  assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'enter').length, 0, 'partial 前缀不当作合格路线');
  await pending;
  assert.equal(slices, 2, '继续到预检引擎自己的 timeout 状态收口');
  assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'enter').length, 0, 'timeout 不武装狩猎');
  await body.scan();
  assert.equal(raw.navigation.preflightQueries().length, 3, 'timeout 不缓存：下一次扫描仍重新预检');
  assert.equal(slices, 3);
  assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'enter').length, 0, 'timeout 仍不武装狩猎');
  cow.position = makePos(5, 64, 0);
  await body.scan();
  assert.equal(raw.navigation.preflightQueries().length, 4, '目标换方块位置后重新预检');
  assert.equal(slices, 4);
  assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'enter').length, 0);
  body.close();
});

test('狩猎：身体忙碌时不从 scanHunt 重复探测；追猎动态复核复用位置缓存', async () => {
  // 1) 模型动作占用身体：不探测、不武装；空闲后才预检。
  {
    let action = 'mineBlock（工具，已经 1 秒）';
    const { raw, body, events } = wired({ action: () => action });
    delete raw.bot.entities['7'];
    raw.bot.entities['11'] = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
    events.length = 0;
    await body.scan();
    assert.equal(raw.navigation.preflightQueries().length, 0, '身体被工具占用时不发起狩猎路线预检');
    assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'enter').length, 0);
    action = '空闲';
    await body.scan();
    assert.equal(raw.navigation.preflightQueries().length, 1, '身体空闲后才预检并武装');
    assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'enter').length, 1);
    body.close();
  }
  // 2) 狩猎反射运行中：scanHunt 不重复探测；250ms 动态复核命中同一位置缓存。
  {
    const { raw, body, events } = wired();
    delete raw.bot.entities['7'];
    // 目标在近战停步距离内（2 格），攻击不会先跟随移动改变机器人方块位置，专注验证位置缓存复用。
    raw.bot.entities['11'] = { id: 11, name: 'cow', position: makePos(2, 64, 0) };
    const nav = navigatorFor(raw.bot);
    let planCalls = 0;
    const originalPlanHuntPath = nav.planHuntPath.bind(nav);
    nav.planHuntPath = (target, signal, isCancelled) => {
      planCalls += 1;
      return originalPlanHuntPath(target, signal, isCancelled);
    };
    const attack = controllableAttack(raw);
    events.length = 0;
    await body.scan();
    assert.equal(raw.navigation.preflightQueries().length, 1);
    assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'enter').length, 1);
    const aborter = new AbortController();
    const safety = safetyAbort(aborter, () => attack.release());
    const huntDone = body.reflex('hunt', aborter.signal);
    await waitFor(() => attack.calls() > 0);
    const plansBeforeReview = planCalls;
    await waitFor(() => planCalls > plansBeforeReview);
    assert.equal(raw.navigation.preflightQueries().length, 1, '动态复核命中同一位置缓存，不重复预检');
    await body.scan();
    assert.equal(raw.navigation.preflightQueries().length, 1, 'HUNT_REFLEX 运行中 scanHunt 不重复探测');
    aborter.abort();
    attack.release();
    try {
      await huntDone;
    } finally {
      safety.clear();
    }
    assert.equal(safety.fired(), false);
    assert.equal(raw.killed.length, 0);
    body.close();
  }
});

test('狩猎追猎：目标暂时超出 16 格仍跟踪，不误放弃', async () => {
  const { raw, body, events } = wired();
  delete raw.bot.entities['7'];
  const cow: any = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
  raw.bot.entities['11'] = cow;
  const attack = controllableAttack(raw, {
    hang: true,
    onStart: () => {
      // 离开 16 格候选窗，且超出 32 格感知半径：实体仍真实存在，应按真实位置复核路线。
      cow.position = makePos(40, 64, 0);
    },
  });
  const nav = navigatorFor(raw.bot);
  events.length = 0;
  await body.scan();
  assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'enter').length, 1);

  const aborter = new AbortController();
  const safety = safetyAbort(aborter, () => attack.release());
  const huntDone = body.reflex('hunt', aborter.signal);
  try {
    await waitFor(() => attack.calls() > 0);
    await waitFor(() => raw.navigation.preflightQueries().some((query) => query.x === 40));
    assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'exit').length, 0, '追猎仍在进行，没有误退出');
    assert.ok(attack.calls() >= 1, '目标暂时超出 16 格仍保持追猎');
  } finally {
    aborter.abort();
    attack.release();
    safety.clear();
    await huntDone;
  }
  assert.equal(safety.fired(), false);
  assert.equal(attack.starts(), 1, '未重启攻击');
  assert.equal(raw.killed.length, 0);
  assert.equal(nav.movementMode(), 'full', '退出后恢复 full 寻路模式');
  assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'exit').length, 1, 'hunt exit 成对');
  body.close();
});

test('狩猎预检：身体中途被占用会取消剩余候选与进行中搜索', async () => {
  let action: string | null = '空闲';
  const { raw, body, events } = wired({ action: () => action });
  delete raw.bot.entities['7'];
  raw.bot.entities['11'] = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
  raw.bot.entities['12'] = { id: 12, name: 'pig', position: makePos(-6, 64, 0) };
  let preflightStarts = 0;
  let aborted = false;
  raw.fixture.setPreflightHandler((_goal, options) => {
    preflightStarts += 1;
    return new Promise((resolve) => {
      const signal = options.signal;
      const settleCanceled = (): void => {
        aborted = true;
        resolve(canceledPreflight());
      };
      if (signal?.aborted === true) {
        settleCanceled();
        return;
      }
      signal?.addEventListener('abort', settleCanceled, { once: true });
    });
  });
  events.length = 0;
  const firstScan = body.scan();
  assert.equal(preflightStarts, 1, '先预检第一个候选');
  assert.equal(raw.navigation.preflightQueries().length, 1, '已发起第一个候选预检');
  action = 'mineBlock（工具，已经 1 秒）';
  await firstScan;
  assert.equal(aborted, true, '身体被占用后进行中的搜索被取消');
  assert.equal(raw.navigation.preflightQueries().length, 1, '剩余候选不再预检');
  assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'enter').length, 0, '身体被占用不武装狩猎');

  action = '空闲';
  raw.fixture.setPreflightHandler((goal) => {
    preflightStarts += 1;
    const pos = goalPosition(goal);
    return successOutcome([[pos.x, pos.y, pos.z]], true);
  });
  await body.scan();
  assert.equal(preflightStarts, 3, '取消结果未写入缓存，空闲后两个候选重新预检');
  assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'enter').length, 1, '空闲后重新预检并武装');
  body.close();
});

test('狩猎缓存：目标/机器人离开后缓存按生命周期回收', async () => {
  const { raw, body } = wired();
  delete raw.bot.entities['7'];
  raw.bot.entities['11'] = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
  await body.scan();
  assert.equal(raw.navigation.preflightQueries().length, 1);

  // 目标消失（离开）：下一轮扫描按目标生命周期回收它的路线缓存。
  delete raw.bot.entities['11'];
  await body.scan();
  assert.equal(raw.navigation.preflightQueries().length, 1, '目标离开不新增预检');

  // 同一位置重新出现目标：缓存已回收，必须重新预检而不是命中旧条目。
  raw.bot.entities['11'] = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
  await body.scan();
  assert.equal(raw.navigation.preflightQueries().length, 2, '目标离开后缓存已按扫描生命周期回收');

  // 机器人离开方块位置：整批缓存随位置生命周期回收。
  raw.bot.entity.position = makePos(2, 64, 2);
  await body.scan();
  assert.equal(raw.navigation.preflightQueries().length, 3, '机器人换位后缓存整批回收并重新预检');
  body.close();
});

test('狩猎预检与追猎：跨方块边界浮点目标空成功路径按近身可达放行，进入取整 3 格内不放弃', async () => {
  // 1) 近处目标：预检返回空成功路径（引擎起点已在 GoalNear 范围内），干燥且视线无阻挡时放行。
  {
    const { raw, body, events } = wired();
    delete raw.bot.entities['7'];
    raw.bot.entities['11'] = { id: 11, name: 'cow', position: makePos(2, 64, 0) };
    let emptyPaths = 0;
    raw.fixture.setPreflightHandler(() => {
      emptyPaths += 1;
      return successOutcome([], true);
    });
    events.length = 0;
    await body.scan();
    assert.equal(emptyPaths, 1, '近处目标预检返回空成功路径');
    assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'enter').length, 1, '近处干燥食物可武装狩猎');
    body.close();
  }

  // 2) 追猎途中机器人进入取整 3 格内：跨方块边界浮点位置（7.4/10.9，原始浮点距离 3.5）
  //    在换方块位置重算后拿到空路径，不能当路线失效放弃目标。
  {
    const { raw, body, events } = wired();
    delete raw.bot.entities['7'];
    const cow: any = { id: 11, name: 'cow', position: makePos(10.9, 64, 0) };
    raw.bot.entities['11'] = cow;
    let emptyPaths = 0;
    raw.fixture.setPreflightHandler((goal) => {
      const pos = goalPosition(goal);
      const self = raw.bot.entity.position;
      const distance = Math.hypot(Math.floor(self.x) - pos.x, Math.floor(self.y) - pos.y, Math.floor(self.z) - pos.z);
      if (distance <= 3) {
        emptyPaths += 1;
        return successOutcome([], true);
      }
      return successOutcome([[pos.x, pos.y, pos.z]], true);
    });
    const attack = controllableAttack(raw, {
      hang: true,
      onStart: () => {
        raw.bot.entity.position = makePos(7.4, 64, 0);
      },
    });
    const nav = navigatorFor(raw.bot);
    events.length = 0;
    await body.scan();
    assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'enter').length, 1);
    const aborter = new AbortController();
    const safety = safetyAbort(aborter, () => attack.release());
    const huntDone = body.reflex('hunt', aborter.signal);
    try {
      await waitFor(() => attack.calls() > 0);
      await waitFor(() => raw.navigation.preflightQueries().filter((query) => query.x === 10).length >= 2);
      assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'exit').length, 0, '追猎仍在进行');
      assert.ok(emptyPaths >= 1, '动态复核按近身可达语义拿到空路径；不因空路径放弃目标');
    } finally {
      aborter.abort();
      attack.release();
      safety.clear();
      await huntDone;
    }
    assert.equal(safety.fired(), false);
    assert.equal(attack.starts(), 1);
    assert.equal(nav.movementMode(), 'full');
    assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'exit').length, 1);
    body.close();
  }
});

test('狩猎缓存：动态复核跨片期间 blockUpdate 作废预检后不放弃并按新版本重算', async () => {
  const { raw, body, events } = wired();
  delete raw.bot.entities['7'];
  const cow: any = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
  raw.bot.entities['11'] = cow;
  let dynamicAttempts = 0;
  let blockFired = false;
  raw.fixture.setPreflightHandler((goal) => {
    const pos = goalPosition(goal);
    if (pos.x === 6) return successOutcome([[6, 64, 0]], true);
    dynamicAttempts += 1;
    if (dynamicAttempts === 1) {
      // 动态复核预检进行中收到方块更新：正在跑的预检按旧世界版本作废。
      blockFired = true;
      raw.fire('blockUpdate', null, { name: 'stone' });
    }
    return successOutcome([[pos.x, pos.y, pos.z]], true);
  });
  const attack = controllableAttack(raw, {
    hang: true,
    onStart: () => {
      cow.position = makePos(7, 64, 0);
    },
  });
  const nav = navigatorFor(raw.bot);
  events.length = 0;
  await body.scan();
  assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'enter').length, 1);

  const aborter = new AbortController();
  const safety = safetyAbort(aborter, () => attack.release());
  const huntDone = body.reflex('hunt', aborter.signal);
  try {
    await waitFor(() => attack.calls() > 0);
    await waitFor(() => blockFired && raw.navigation.preflightQueries().filter((query) => query.x === 7).length >= 2);
    assert.equal(blockFired, true, '动态复核预检期间确实收到 blockUpdate');
    assert.equal(
      events.filter((e) => e.type === 'hunt' && e.phase === 'exit').length,
      0,
      '预检被世界版本作废不放弃目标，追猎仍在进行',
    );
    assert.equal(
      raw.navigation.preflightQueries().filter((query) => query.x === 7).length,
      2,
      '作废后按新世界版本重新预检',
    );
  } finally {
    aborter.abort();
    attack.release();
    safety.clear();
    await huntDone;
  }
  assert.equal(safety.fired(), false);
  assert.equal(attack.starts(), 1);
  assert.equal(nav.movementMode(), 'full');
  assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'exit').length, 1);
  body.close();
});

test('KillAura：信号已打断就立即返回，不碰任何生物', async () => {
  const { raw, body } = wired();
  let attacks = 0;
  raw.bot.attack = () => {
    attacks += 1;
  };
  const aborter = new AbortController();
  aborter.abort();

  await body.reflex('combat', aborter.signal);

  assert.equal(attacks, 0, '信号已中止时不发起攻击');
  assert.deepEqual(raw.killed, [], '没有击杀发生');
  assert.deepEqual(raw.moves, [], '不寻路');
});

test('进食条件：饱食低于自然回血门槛（17）→ 满血也吃，吃到满 20', async () => {
  const { raw, body, events } = wired();
  raw.bot.health = 20;
  raw.bot.food = 17;
  // 把食物挪到 40 号槽钉死地址：反射必须传 inv:40——传数字会在地址解析就失败，
  // 传错地址会读到空槽，两种回归都到不了 equip/consume。
  raw.bot.inventory.slots[38] = null;
  raw.bot.inventory.slots[40] = { name: 'bread', count: 2, slot: 40 };
  events.length = 0;

  body.scan();
  const enters = events.filter((event) => event.type === 'eat' && event.phase === 'enter');
  assert.equal(enters.length, 1, '满血时饱食跌破 18 也要吃，维持持续回血');
  assert.equal(enters[0]?.level, 5);
  assert.equal(enters[0]?.silent, true, 'A2：进食不是极其重要的保命动作，不应无条件打断');

  await body.reflex('eat', new AbortController().signal);
  assert.deepEqual(raw.equipped, ['bread'], '吃之前把 inv:40 的食物换到手上');
  assert.equal(raw.bot.consumed, 1, '执行体真的去吃');
  assert.equal(raw.bot.food, 20, '吃到满 20 才停');
  assert.equal(
    events.filter((event) => event.type === 'eat' && event.phase === 'exit').length,
    1,
    '执行体 finally 发 exit',
  );
});

test('自身状态未知：饱食读不到不武装进食；血量未知时进食文案显示 ?', async () => {
  const { raw, body, events } = wired();
  delete raw.bot.food;
  events.length = 0;
  body.scan();
  assert.equal(
    events.filter((event) => event.type === 'eat' && event.phase === 'enter').length,
    0,
    '饱食未知：跳过进食判定，不武装',
  );

  raw.bot.food = 10; // 饱食已知饿，但血量读不到
  delete raw.bot.health;
  events.length = 0;
  body.scan();
  const enter = events.find((event) => event.type === 'eat' && event.phase === 'enter');
  assert.ok(enter != null, '饱食已知饿：照常武装进食');
  assert.match(enter?.text ?? '', /血 \?/, '血量未知显示 ?，不默认满血');
  assert.doesNotMatch(enter?.text ?? '', /血 20/, '不把未知血量当 20');

  await body.reflex('eat', new AbortController().signal);
  const exit = events.find((event) => event.type === 'eat' && event.phase === 'exit');
  assert.match(exit?.text ?? '', /血 \?/, '收尾文案同样不猜血量');
  body.close();
});

test('进食边界：满血饱食 18/19 不吃；16 开始吃要一直吃到满 20', async () => {
  const { raw, body, events } = wired();
  raw.bot.health = 20;
  for (const food of [19, 18]) {
    raw.bot.food = food;
    events.length = 0;
    body.scan();
    assert.equal(events.filter((event) => event.type === 'eat').length, 0, `饱食 ${food} 不低于回血门槛，不用吃`);
  }

  raw.bot.food = 16;
  raw.bot.inventory.slots[38] = null;
  raw.bot.inventory.slots[40] = { name: 'mutton', count: 2, slot: 40 };
  raw.bot.consume = async () => {
    raw.bot.consumed += 1;
    raw.bot.food = Math.min(20, raw.bot.food + 2);
  };
  events.length = 0;
  body.scan();
  assert.equal(events.filter((event) => event.type === 'eat' && event.phase === 'enter').length, 1);

  await body.reflex('eat', new AbortController().signal);
  assert.equal(raw.bot.consumed, 2, '16 -> 18 还没满，继续吃到 20');
  assert.equal(raw.bot.food, 20);
});

test('进食条件：活跃期间不重复武装；执行结束后仍饿 → 下一轮扫描重新武装', async () => {
  const { raw, body, events } = wired();
  raw.bot.health = 10;
  raw.bot.food = 10;
  events.length = 0;

  body.scan();
  body.scan();
  assert.equal(
    events.filter((event) => event.type === 'eat' && event.phase === 'enter').length,
    1,
    'begin 幂等：活跃期间不重复发',
  );

  await body.reflex('eat', new AbortController().signal); // 吃到满 20 → exit
  assert.equal(events.filter((event) => event.type === 'eat' && event.phase === 'exit').length, 1);

  raw.bot.food = 5; // 又饿了
  body.scan();
  assert.equal(
    events.filter((event) => event.type === 'eat' && event.phase === 'enter').length,
    2,
    'end 之后条件仍在：重新武装再吃',
  );
});

test('进食硬上限：饿判定与 consume 结果不一致时循环不空转（0.6-2）', async () => {
  const { raw, body } = wired();
  raw.bot.health = 10;
  raw.bot.food = 10;
  raw.bot.consume = async () => {
    raw.bot.consumed += 1; // 不涨饱食：判定永远"饿"
  };
  await body.reflex('eat', new AbortController().signal);
  assert.equal(raw.bot.consumed, EAT_MAX_ROUNDS, '循环到达硬上限就停');
});

test('进食中饱食变未知立即停止，不再吃到上限', async () => {
  const { raw, body, events } = wired();
  raw.bot.health = 10;
  raw.bot.food = 10;
  raw.bot.consume = async () => {
    raw.bot.consumed += 1;
    delete raw.bot.food; // 吃一口后饱食读数变得不可用
  };
  events.length = 0;
  body.scan();
  await body.reflex('eat', new AbortController().signal);
  assert.equal(raw.bot.consumed, 1, '饱食变未知立即停止，不继续消耗到 EAT_MAX_ROUNDS');
  const exit = events.find((event) => event.type === 'eat' && event.phase === 'exit');
  assert.match(exit?.text ?? '', /血 10、饱食 \?。/, '收尾事件如实标 ?');
  body.close();
});

test('不能吃的东西：consume 直接拒绝，不会等到超时', async () => {
  const { raw, body } = wired();
  raw.bot.inventory.slots[40] = { name: 'brown_mushroom', count: 1, slot: 40 };
  // 快照守卫要求先有观察记录：拍一次快照，inv:40 才有 brown_mushroom 的观察。
  body.snapshot();
  const result = await body.execute(
    'inventory',
    { op: 'consume', slot: 'inv:40' },
    { signal: new AbortController().signal, checkpoint: () => {} },
  );
  assert.match(result.text, /inv:40 brown_mushroom 不能直接吃/);
  assert.equal(raw.bot.consumed, 0, '没有真的去调用 consume');
});

test('进食条件：原版可食用物品（生鸡肉）可被扫描识别并被执行体吃掉', async () => {
  const { raw, body, events } = wired();
  raw.bot.health = 16;
  raw.bot.food = 0;
  raw.bot.inventory.slots[38] = null;
  raw.bot.inventory.slots[42] = { name: 'chicken', count: 1, slot: 42 };
  raw.bot.consume = async () => {
    raw.bot.consumed += 1;
    raw.bot.food = Math.min(20, raw.bot.food + 8);
    raw.bot.inventory.slots[42] = null; // 只有一块，吃完背包里没有别的食物
  };
  events.length = 0;

  body.scan();
  const enters = events.filter((event) => event.type === 'eat' && event.phase === 'enter');
  assert.equal(enters.length, 1, '饱食 0 且背包只有生鸡肉时也要武装进食');
  assert.match(enters[0]?.text ?? '', /背包有 chicken/);

  await body.reflex('eat', new AbortController().signal);
  assert.equal(raw.bot.consumed, 1, '执行体真的吃生鸡肉');
  assert.equal(raw.bot.food, 8, '饱食从 0 回升到 8');
  assert.match(
    events.find((event) => event.type === 'eat' && event.phase === 'exit')?.text ?? '',
    /进食结束：血 16、饱食 8。/,
  );
});

test('自动进食不选紫颂果：只有紫颂果不武装，混有面包时选面包', () => {
  const { raw, body, events } = wired();
  raw.bot.health = 20;
  raw.bot.food = 10;
  raw.bot.inventory.slots[38] = null;
  raw.bot.inventory.slots[40] = { name: 'chorus_fruit', count: 1, slot: 40 };
  events.length = 0;

  body.scan();
  assert.equal(
    events.filter((event) => event.type === 'eat' && event.phase === 'enter').length,
    0,
    '紫颂果是传送道具，不是自动进食候选',
  );

  raw.bot.inventory.slots[41] = { name: 'bread', count: 1, slot: 41 };
  body.scan();
  const enters = events.filter((event) => event.type === 'eat' && event.phase === 'enter');
  assert.equal(enters.length, 1);
  assert.match(enters[0]?.text ?? '', /背包有 bread/);
});

test('饥饿 ≤6 且有食物：扫描仍先按威胁武装逃跑，不设开逃前先吃特例', () => {
  const { raw, body, events } = wired({ canStartReflex: (type) => type === 'flee' });
  raw.bot.health = 4;
  raw.bot.food = 6;
  events.length = 0;

  body.scan();

  assert.equal(events.filter((event) => event.type === 'flee' && event.phase === 'enter').length, 1);
  assert.equal(events.filter((event) => event.type === 'eat' && event.phase === 'enter').length, 0);
});

test('逃跑途中饱食跌破 6：继续撤到安全，结束后才进食', async () => {
  const observations: RetreatObservation[] = [];
  const { raw, body, events } = wired({
    onRetreat: (note) => {
      observations.push(note);
      if (note.event === 'walk') raw.bot.food = 6;
    },
  });
  raw.bot.health = 4;
  raw.bot.food = 20;
  raw.bot.entity.position = makePos(0.5, 64, 0.5);
  (raw.bot.entities as Record<string, any>)['7'].position = makePos(3.5, 64, 0.5);
  raw.bot.blockAt = (pos: { x: number; y: number; z: number }) => ({
    name: pos.y <= 63 ? 'stone' : 'air',
    boundingBox: pos.y <= 63 ? 'block' : 'empty',
    position: pos,
  });
  events.length = 0;

  body.scan();
  assert.equal(
    events.filter((event) => event.type === 'flee' && event.phase === 'enter').length,
    1,
    '饱食 20 时先开撤',
  );
  assert.equal(events.filter((event) => event.type === 'eat' && event.phase === 'enter').length, 0);

  await body.reflex('flee', new AbortController().signal);

  const end = observations.find(
    (o): o is Extract<RetreatObservation, { event: 'retreat.end' }> => o.event === 'retreat.end',
  );
  assert.equal(end?.outcome, 'safe', '饱食跌破 6 也要先撤到安全');
  assert.equal(raw.moves.length, 1);
  assert.equal(events.filter((event) => event.type === 'flee' && event.phase === 'exit').length, 1);
  assert.equal(
    events.filter((event) => event.type === 'eat' && event.phase === 'enter').length,
    0,
    '逃跑途中不切换到进食',
  );

  events.length = 0;
  body.scan();
  assert.equal(events.filter((event) => event.type === 'eat' && event.phase === 'enter').length, 1, '安全后才进食');
});

test('跨任务集成：wireBody 快照写观察 → 模拟反射换手 → 模型槽位操作被拒且状态未变', async () => {
  // 走真实装配（src/body/index.ts）：snapshot() 渲染前把背包观察写进与 makePrimitives
  // 共享的那份 ObservationStore。手装配快照链路测不出 index.ts 漏接共享存储——
  // 这里漏掉任何一环（recordInv 或 observations 注入），守卫就会报「还没有观察过」。
  const { raw, body } = wired();
  const slots = raw.bot.inventory.slots as Array<any>;
  slots[12] = { name: 'dirt', count: 10, slot: 12 };
  const snapshotText = body.snapshot();
  assert.match(snapshotText, /\[inv:12\]dirt×10/, '快照把槽位地址与身份告诉模型');

  // 模拟反射换手：快照之后 inv:12 被反射改掉（dirt×10 → bread×3）。
  slots[12] = { name: 'bread', count: 3, slot: 12 };
  const rejected = await body.execute(
    'inventory',
    { op: 'equip', slot: 'inv:12' },
    { signal: new AbortController().signal, checkpoint: () => {} },
  );
  assert.match(rejected.text, /槽位 inv:12 已变化：上次看到 dirt×10，现在是 bread×3。/);
  assert.deepEqual(raw.equipped, [], '拒绝不触发 equip');
  assert.equal(slots[12]?.name, 'bread', '拒绝不修改槽位');

  // 重新快照刷新观察后，同一操作放行：观察记录能被后续操作使用。
  body.snapshot();
  const ok = await body.execute(
    'inventory',
    { op: 'equip', slot: 'inv:12' },
    { signal: new AbortController().signal, checkpoint: () => {} },
  );
  assert.match(ok.text, /把 inv:12 bread 装备到了手上/);
  assert.deepEqual(raw.equipped, ['bread']);
  body.close();
});

test('吃饱了不发进食事件', () => {
  const { raw, body, events } = wired();
  raw.bot.health = 10;
  raw.bot.food = 19; // 饱食 ≥18，能自然回血 → 不用吃
  events.length = 0;
  body.scan();
  assert.equal(events.filter((event) => event.type === 'eat').length, 0);
});

test('战斗开关：combat:false 不扫描、不接管，手动 attack 仍可用', async () => {
  const { raw, body, events } = wired({ combat: false });
  events.length = 0;

  body.scan();
  assert.equal(events.filter((event) => event.type === 'combat').length, 0, '关掉后不自动战斗');
  assert.equal(events.filter((event) => event.type === 'danger').length, 0, '关掉后也不发危险提醒');

  await body.reflex('combat', new AbortController().signal);
  assert.deepEqual(raw.killed, [], '反射不接管身体');

  // 手动攻击不受开关影响。
  await body.execute('attack', { entityId: 7 }, { signal: new AbortController().signal, checkpoint: () => {} });
  assert.deepEqual(raw.killed, ['zombie'], '手动 attack 仍然生效');
});

test('危险文案：战斗数值未知的目标不显示占位战力数字，写“战力未知”并排在已知目标前', () => {
  const { raw, body, events } = wired();
  raw.bot.entities['7'] = { id: 7, name: 'zombie', position: makePos(3, 64, 0) };
  raw.bot.entities['8'] = { id: 8, name: 'vex', position: makePos(4, 64, 0) };
  events.length = 0;
  body.scan();
  const danger = events.find((event) => event.type === 'danger' && event.phase === 'enter');
  assert.ok(danger != null, '未知战斗数值目标按打不过处理并发危险进入');
  const text = danger.text ?? '';
  assert.match(text, /vex\(战力未知\)/, '未知目标不显示占位战力数字');
  assert.doesNotMatch(text, /vex\(\d/, '不得把占位估算值当真实战力展示');
  assert.match(text, /vex\(战力未知\)、zombie\(6\.4\)/, '未知战力置前，已知按战力排序');
  assert.equal(events.filter((event) => event.type === 'flee' && event.phase === 'enter').length, 1);
  body.close();
});

test('危险条件：enter 一次；抖一下不算脱离；连续 30 次扫描脱离才发 exit（L2）；再进入再提醒', () => {
  const { raw, body, events } = wired();
  raw.bot.health = 4;
  events.length = 0;
  const enters = (): number => events.filter((event) => event.type === 'danger' && event.phase === 'enter').length;
  const exits = (): number => events.filter((event) => event.type === 'danger' && event.phase === 'exit').length;

  body.scan();
  assert.equal(enters(), 1);
  body.scan();
  assert.equal(enters(), 1, '危险持续时不重复 enter');

  // 状态抖一下（怪走开又回来）不该再叫醒模型，也不该提前发 exit。
  raw.bot.health = 20;
  body.scan();
  raw.bot.health = 4;
  body.scan();
  assert.equal(enters(), 1, '抖动不重复 enter');
  assert.equal(exits(), 0, '抖动不发 exit');

  // 连续 30 次扫描都不危险，才算真的脱离：第 29 次还不发，第 30 次发 exit L2。
  raw.bot.health = 20;
  for (let i = 0; i < 29; i += 1) body.scan();
  assert.equal(exits(), 0, '回差未满不发 exit');
  body.scan();
  assert.equal(exits(), 1, '连续 30 次不活跃才发 exit');
  assert.equal(
    events.find((event) => event.type === 'danger' && event.phase === 'exit')?.level,
    2,
    'exit 是 L2：只记录不唤醒',
  );
  assert.match(events.find((event) => event.type === 'danger' && event.phase === 'exit')?.text ?? '', /危险解除/);

  raw.bot.health = 4;
  body.scan();
  assert.equal(enters(), 2, '真脱离后再进入才再提醒');
});

test('复读刷屏不再抑制（B12 整条功能删除）：同一人同一句，每条都进上下文', () => {
  const { raw, events } = wired();
  events.length = 0;
  for (let i = 0; i < 4; i += 1) {
    raw.fireClient(
      'playerChat',
      chatPacket({
        plainMessage: 'hello hello',
        sender: 'uuid-builder',
        senderName: JSON.stringify({ text: 'builder' }),
      }),
    );
  }
  assert.equal(
    events.filter((event) => event.type === 'player.chat').length,
    4,
    '宏或连发重复同一句话时每条都 L3 唤醒并进上下文（用户已接受该代价）',
  );
});

test('血量不再产事件（A1 已定删除）：快照 body 段每轮给同一组数字', () => {
  const { raw, events } = wired();
  events.length = 0;
  raw.fire('health');
  raw.fire('health');
  raw.fire('health');
  assert.deepEqual(events, [], 'self.health 与任何其他事件都不再产生');
});

test('重连代理：canResume/resume/stop 必须转发给内层身体', async () => {
  const raw = makeRawBot();
  const body = createBody({
    host: '127.0.0.1',
    port: 25565,
    username: 'Bot',
    goal: () => null,
    onEvent: () => {},
    createBot: () => raw.bot as never,
  });
  raw.fire('spawn');
  await body.whenSpawned();

  assert.equal(body.canResume?.('goTo'), true);
  assert.equal(body.canResume?.('placeBlock'), true);
  assert.equal(body.canResume?.('Finish'), false);
  assert.equal(body.canSuspend?.('RunScript'), true);
  assert.equal(body.canSuspend?.('goTo'), false);
  assert.equal(
    body.actionTimeoutMs?.('RunScript', { timeoutSeconds: 10 }),
    null,
    '脚本超时由模型指定，Runner 不再设独立硬超时',
  );
  assert.equal(typeof body.suspend, 'function');
  assert.equal(typeof body.resume, 'function');
  assert.equal(typeof body.stop, 'function');
  body.close();
});

test('断线：在飞的动作被拒绝，身体锁不会卡住', async () => {
  const raws: Raw[] = [];
  const body = createBody({
    host: '127.0.0.1',
    port: 25565,
    username: 'Bot',
    goal: () => null,
    onEvent: () => {},
    reconnectDelayMs: 5,
    createBot: () => {
      const raw = makeRawBot();
      raw.bot.dig = () => new Promise(() => {});
      raw.bot.blockAt = () => ({
        name: 'stone',
        position: { x: 1, y: 63, z: 0 },
        boundingBox: 'block',
        diggable: true,
        hardness: 1.5,
        canHarvest: () => true,
      });
      raw.bot.lookAt = async () => {};
      raw.bot.stopDigging = () => {};
      raws.push(raw);
      return raw.bot;
    },
  });

  const pending = body.execute(
    'mineBlock',
    { x: 1, y: 63, z: 0 },
    { signal: new AbortController().signal, checkpoint: () => {} },
  );
  await new Promise((resolve) => setTimeout(resolve, 5));
  raws[0]?.fire('end');

  await assert.rejects(pending, /disconnected/);
  body.close();
});

test('断线：发事件并自动重连，对外还是同一个 body', async () => {
  const raws: Raw[] = [];
  const events: LogEvent[] = [];
  const body = createBody({
    host: '127.0.0.1',
    port: 25565,
    username: 'Bot',
    goal: () => null,
    onEvent: (event) => events.push(event),
    reconnectDelayMs: 5,
    createBot: () => {
      const raw = makeRawBot();
      raws.push(raw);
      return raw.bot;
    },
  });

  assert.equal(raws.length, 1);
  const first = body.raw();
  raws[0]?.fire('end');

  assert.ok(events.some((event) => event.type === 'system.disconnected' && event.level === 5));
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(raws.length, 2, '应该重连一次');
  assert.notEqual(body.raw(), first, '对外封装下换了新 bot');
  raws[1]?.fire('spawn'); // 重连后的 L3 要等新生出生再发
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(
    events.some((event) => event.type === 'system.reconnected' && event.level === 3),
    '重连要叫醒模型一次',
  );
  body.close();
});

test('全局自动拾取：空闲时发 pickup enter（静默 L5），反射捡起掉落物并发 exit', async () => {
  const { raw, body, events } = wired();
  delete (raw.bot.entities as Record<string, any>)['7']; // 附近无威胁才自动捡
  (raw.bot.entities as Record<string, any>)['200'] = {
    id: 200,
    name: 'item',
    displayName: 'beef',
    position: makePos(2, 64, 0),
  };
  events.length = 0;
  body.scan();
  const trigger = events.find((event) => event.type === 'pickup' && event.phase === 'enter');
  assert.ok(trigger != null, '应该有自动拾取进入');
  assert.equal(trigger.level, 5);
  assert.equal(trigger.silent, true, '自动拾取对模型无感');

  body.scan();
  assert.equal(
    events.filter((event) => event.type === 'pickup' && event.phase === 'enter').length,
    1,
    '活跃期间不重复武装',
  );

  const controller = new AbortController();
  await body.reflex('pickup', controller.signal);
  assert.equal((raw.bot.entities as Record<string, any>)['200'], undefined, '掉落物应被捡走');
  assert.equal(
    events.filter((event) => event.type === 'pickup' && event.phase === 'exit').length,
    1,
    '执行体 finally 发 exit（B13：不再靠 pickupSignaled 锁存复位）',
  );
  body.close();
});

test('拾取反射：僵尸在 20 格无遮挡仍属威胁，拾取反射不启动', () => {
  const { raw, body, events } = wired();
  (raw.bot.entities as Record<string, any>)['7'] = { id: 7, name: 'zombie', position: makePos(20, 64, 0.5) };
  (raw.bot.entities as Record<string, any>)['200'] = {
    id: 200,
    name: 'item',
    displayName: 'beef',
    position: makePos(2, 64, 0),
  };
  events.length = 0;
  body.scan();
  assert.equal(
    events.filter((event) => event.type === 'pickup' && event.phase === 'enter').length,
    0,
    '20 格僵尸（跟随 35）仍是威胁：拾取反射不启动（完整威胁集合，不是固定 16 格）',
  );
  body.close();
});

test('拾取反射：部分成功后不设长期静默，过了拾取间隔即可再次武装；无进展同样按节拍重试', async () => {
  {
    const { raw, body, events } = wired();
    delete (raw.bot.entities as Record<string, any>)['7'];
    (raw.bot.entities as Record<string, any>)['200'] = {
      id: 200,
      name: 'item',
      displayName: 'beef',
      position: makePos(2, 64, 0),
    };
    try {
      await body.reflex('pickup', new AbortController().signal);
      assert.equal((raw.bot.entities as Record<string, any>)['200'], undefined, '第一件应已捡走');
      await new Promise((resolve) => setTimeout(resolve, 1_550)); // 越过 PICKUP_INTERVAL_MS
      (raw.bot.entities as Record<string, any>)['201'] = {
        id: 201,
        name: 'item',
        displayName: 'beef',
        position: makePos(2, 64, 0),
      };
      events.length = 0;
      body.scan();
      assert.equal(
        events.filter((event) => event.type === 'pickup' && event.phase === 'enter').length,
        1,
        '部分成功且没有剩余目标：不触发长期静默，过了拾取间隔即可再次武装',
      );
    } finally {
      body.close();
    }
  }
  {
    // 没有进展（寻路失败）记入状态驱动失败记忆：同一掉落物仍在原处时不再按节拍重复武装；
    // 位置变化或出现新掉落（换对象/换 id）后自然清理并允许重试。
    const { raw, body, events } = wired();
    delete (raw.bot.entities as Record<string, any>)['7'];
    (raw.bot.entities as Record<string, any>)['200'] = {
      id: 200,
      name: 'item',
      displayName: 'beef',
      position: makePos(2, 64, 0),
    };
    navigatorFor(raw.bot).goto = async () => {
      throw noPathError();
    };
    try {
      await body.reflex('pickup', new AbortController().signal);
      assert.ok((raw.bot.entities as Record<string, any>)['200'] != null, '寻路失败不虚报已捡');
      await new Promise((resolve) => setTimeout(resolve, 1_550));
      events.length = 0;
      body.scan();
      assert.equal(
        events.filter((event) => event.type === 'pickup' && event.phase === 'enter').length,
        0,
        '不可达掉落仍在原处：不按扫描节拍重复武装拾取反射',
      );

      // 失败掉落位置变化：旧记忆清理，新位置视为可重试目标。
      (raw.bot.entities as Record<string, any>)['200'].position = makePos(4, 64, 0);
      body.scan();
      assert.equal(
        events.filter((event) => event.type === 'pickup' && event.phase === 'enter').length,
        1,
        '失败掉落位置变化后允许重新武装',
      );
    } finally {
      body.close();
    }
  }
  {
    // 失败掉落消失后换新对象（同一 id 同坐标）：实体对象身份变化即清理记忆并重新武装。
    const { raw, body, events } = wired();
    delete (raw.bot.entities as Record<string, any>)['7'];
    (raw.bot.entities as Record<string, any>)['200'] = {
      id: 200,
      name: 'item',
      displayName: 'beef',
      position: makePos(2, 64, 0),
    };
    navigatorFor(raw.bot).goto = async () => {
      throw noPathError();
    };
    try {
      await body.reflex('pickup', new AbortController().signal);
      await new Promise((resolve) => setTimeout(resolve, 1_550));
      events.length = 0;
      body.scan();
      assert.equal(
        events.filter((event) => event.type === 'pickup' && event.phase === 'enter').length,
        0,
        '同一失败掉落仍被记住',
      );
      delete (raw.bot.entities as Record<string, any>)['200'];
      (raw.bot.entities as Record<string, any>)['200'] = {
        id: 200,
        name: 'item',
        displayName: 'beef',
        position: makePos(2, 64, 0),
      };
      body.scan();
      assert.equal(
        events.filter((event) => event.type === 'pickup' && event.phase === 'enter').length,
        1,
        '失败掉落消失后新出现（实体身份变化）允许重新武装',
      );
    } finally {
      body.close();
    }
  }
});

test('拾取反射：威胁状态未知（视线方块不可读）时不寻路', async () => {
  const { raw, body } = wired();
  delete (raw.bot.entities as Record<string, any>)['7'];
  (raw.bot.entities as Record<string, any>)['200'] = {
    id: 200,
    name: 'item',
    displayName: 'beef',
    position: makePos(2, 64, 0),
  };
  (raw.bot.entities as Record<string, any>)['7'] = { id: 7, name: 'zombie', position: makePos(4, 64, 0) };
  raw.bot.blockAt = () => null; // 射线方块不可读 → 威胁状态未知
  try {
    await body.reflex('pickup', new AbortController().signal);
    assert.deepEqual(raw.moves, [], '威胁未知不凭未知寻路');
    assert.ok((raw.bot.entities as Record<string, any>)['200'] != null, '掉落物原样不动');
  } finally {
    body.close();
  }
});

test('落地水：下坠 + 水桶 → mlg enter（L5、静默）；着地发 exit，再掉重新武装', () => {
  const { raw, body, events } = wired();
  events.length = 0;
  raw.bot.health = 20;
  raw.bot.entity.position = makePos(0.5, 80, 0.5);
  raw.bot.entity.velocity = { x: 0, y: -2.4, z: 0 };
  raw.bot.entity.isInWater = false;
  raw.bot.entity.width = 0.6;
  raw.bot.entity.eyeHeight = 1.62;
  raw.bot.game.minY = -64;
  // MLG 的背包清点走共享 inventoryItems：46 槽数组是权威来源（真实 mineflayer 同源），
  // 水桶必须放进槽位数组——只覆盖 items() 的话清点读不到它。
  raw.bot.inventory.slots[20] = { name: 'water_bucket', count: 1, slot: 20 };
  raw.bot.blockAt = (position: { y: number }) => ({
    name: position.y === 60 ? 'stone' : 'air',
    position,
    boundingBox: position.y === 60 ? 'block' : 'empty',
  });
  const enters = (): number => events.filter((event) => event.type === 'mlg' && event.phase === 'enter').length;
  const exits = (): number => events.filter((event) => event.type === 'mlg' && event.phase === 'exit').length;

  raw.fire('physicsTick');
  const mlg = events.filter((event) => event.type === 'mlg' && event.phase === 'enter');
  assert.equal(mlg.length, 1);
  assert.equal(mlg[0]?.level, 5);
  assert.equal(mlg[0]?.silent, true, '落地水对模型静默');
  assert.match(mlg[0]?.text ?? '', /water_bucket/, 'enter 文案带落点方案物品');

  raw.fire('physicsTick');
  assert.equal(enters(), 1, '同一次下坠不重复武装');

  raw.bot.entity.onGround = true;
  raw.fire('physicsTick');
  assert.equal(exits(), 1, '着地 = 方案失效，发 exit');

  raw.bot.entity.onGround = false;
  raw.bot.entity.velocity = { x: 0, y: -2.4, z: 0 };
  raw.fire('physicsTick');
  assert.equal(enters(), 2, '落地后再掉会重新武装');
  body.close();
});

test('落地水：速度缺失不当未下落，不清掉已武装状态；位置差可作下落证据', () => {
  const { raw, body, events } = wired();
  raw.bot.entity.position = makePos(0.5, 80, 0.5);
  raw.bot.entity.velocity = { x: 0, y: -2.4, z: 0 };
  raw.bot.entity.isInWater = false;
  raw.bot.entity.width = 0.6;
  raw.bot.entity.eyeHeight = 1.62;
  raw.bot.game.minY = -64;
  raw.bot.inventory.slots[20] = { name: 'water_bucket', count: 1, slot: 20 };
  raw.bot.blockAt = (position: { y: number }) => ({
    name: position.y === 60 ? 'stone' : 'air',
    position,
    boundingBox: position.y === 60 ? 'block' : 'empty',
  });
  const enters = (): number => events.filter((event) => event.type === 'mlg' && event.phase === 'enter').length;
  const exits = (): number => events.filter((event) => event.type === 'mlg' && event.phase === 'exit').length;

  raw.fire('physicsTick');
  assert.equal(enters(), 1, '下坠 + 水桶：武装');
  delete raw.bot.entity.velocity; // 速度读不到
  raw.fire('physicsTick');
  assert.equal(exits(), 0, '速度未知：不当未下落，不清掉已武装状态');
  raw.bot.entity.position = makePos(0.5, 79, 0.5); // 上一 tick 位置差：在下降
  raw.fire('physicsTick');
  assert.equal(exits(), 0, '速度未知且位置在下降：保持武装');
  raw.bot.entity.velocity = { x: 0, y: 0.2, z: 0 };
  raw.fire('physicsTick');
  assert.equal(exits(), 1, '速度可读且向上（planMlg 排除）：方案失效，发 exit');
  body.close();
});

test('落地水：速度始终缺失时靠位置差下落证据武装落地水', () => {
  const { raw, body, events } = wired();
  raw.bot.entity.position = makePos(0.5, 80, 0.5);
  raw.bot.entity.isInWater = false;
  raw.bot.entity.width = 0.6;
  raw.bot.entity.eyeHeight = 1.62;
  raw.bot.game.minY = -64;
  raw.bot.inventory.slots[20] = { name: 'water_bucket', count: 1, slot: 20 };
  raw.bot.blockAt = (position: { y: number }) => ({
    name: position.y === 60 ? 'stone' : 'air',
    position,
    boundingBox: position.y === 60 ? 'block' : 'empty',
  });
  const enters = (): number => events.filter((event) => event.type === 'mlg' && event.phase === 'enter').length;

  raw.fire('physicsTick');
  assert.equal(enters(), 0, '首 tick 无速度且无位置历史：不猜下落');
  raw.bot.entity.position = makePos(0.5, 79, 0.5);
  raw.fire('physicsTick');
  assert.equal(enters(), 1, '位置差在下降：按下落证据武装');
  body.close();
});

test('落地水：真实 4 格坠落速度 -0.717 也武装（不再有快速下落速度阈值）', () => {
  const { raw, body, events } = wired();
  events.length = 0;
  raw.bot.health = 20;
  raw.bot.game.minY = -64;
  raw.bot.entity.position = makePos(0.5, 65, 0.5);
  raw.bot.entity.velocity = { x: 0, y: -0.717, z: 0 };
  raw.bot.entity.isInWater = false;
  raw.bot.entity.width = 0.6;
  raw.bot.entity.eyeHeight = 1.62;
  raw.bot.inventory.slots[20] = { name: 'water_bucket', count: 1, slot: 20 };
  raw.bot.blockAt = (position: { y: number }) => ({
    name: position.y === 60 ? 'stone' : 'air',
    position,
    boundingBox: position.y === 60 ? 'block' : 'empty',
  });
  raw.fire('physicsTick');
  const mlg = events.filter((event) => event.type === 'mlg' && event.phase === 'enter');
  assert.equal(mlg.length, 1, '4 格落差（1 点伤害）在真实末速度 -0.717 下必须触发');
  body.close();
});

test('落地水：非坠落状态（创造模式/梯子）在 index 检测联动下不武装', () => {
  const { raw, body, events } = wired();
  events.length = 0;
  raw.bot.health = 20;
  raw.bot.game.minY = -64;
  raw.bot.entity.position = makePos(0.5, 65, 0.5);
  raw.bot.entity.velocity = { x: 0, y: -0.717, z: 0 };
  raw.bot.entity.isInWater = false;
  raw.bot.entity.width = 0.6;
  raw.bot.entity.eyeHeight = 1.62;
  raw.bot.inventory.slots[20] = { name: 'water_bucket', count: 1, slot: 20 };
  let feetBlock = 'air';
  raw.bot.blockAt = (position: { y: number }) => ({
    name: position.y === 60 ? 'stone' : position.y === 65 ? feetBlock : 'air',
    position,
    boundingBox: position.y === 60 ? 'block' : 'empty',
  });
  const enters = (): number => events.filter((event) => event.type === 'mlg' && event.phase === 'enter').length;
  raw.bot.game.gameMode = 'creative';
  raw.fire('physicsTick');
  assert.equal(enters(), 0, '创造模式不武装');
  raw.bot.game.gameMode = 'survival';
  feetBlock = 'ladder';
  raw.fire('physicsTick');
  assert.equal(enters(), 0, '可攀爬梯子不武装');
  feetBlock = 'air';
  raw.fire('physicsTick');
  assert.equal(enters(), 1, '离开非坠落状态后正常武装');
  body.close();
});

test('combat/flee 的 abort 路径也发 exit：执行体 finally 收尾，状态不永久 active', async () => {
  const { raw, body, events } = wired();
  events.length = 0;
  body.scan(); // 僵尸 + 满血 → 判定打得过 → begin('combat')
  assert.equal(events.filter((event) => event.type === 'combat' && event.phase === 'enter').length, 1);

  const aborter = new AbortController();
  aborter.abort();
  await body.reflex('combat', aborter.signal);
  assert.equal(
    events.filter((event) => event.type === 'combat' && event.phase === 'exit').length,
    1,
    'combat 执行体 finally 发 exit',
  );

  raw.bot.health = 4; // 打不过 → signalFlee → begin('flee')
  events.length = 0;
  body.scan();
  assert.equal(events.filter((event) => event.type === 'flee' && event.phase === 'enter').length, 1);

  const aborter2 = new AbortController();
  aborter2.abort();
  await body.reflex('flee', aborter2.signal);
  assert.equal(
    events.filter((event) => event.type === 'flee' && event.phase === 'exit').length,
    1,
    'flee 执行体 abort 路径（finally）发 exit',
  );
});

test('准入拒绝：canStartReflex=false 时条件直接拒绝，不发事件、不占 active', async () => {
  let allow = false;
  const { body, events } = wired({ canStartReflex: (type) => (type === 'combat' ? allow : true) });
  events.length = 0;
  body.scan();
  assert.equal(
    events.filter((event) => event.type === 'combat').length,
    0,
    '被更高优先级占用时直接拒绝，不发 combat enter/exit',
  );
  allow = true;
  body.scan();
  assert.equal(
    events.filter((event) => event.type === 'combat' && event.phase === 'enter').length,
    1,
    '准入放开后下一轮扫描才武装',
  );
  const aborter = new AbortController();
  aborter.abort();
  await body.reflex('combat', aborter.signal);
  assert.equal(
    events.filter((event) => event.type === 'combat' && event.phase === 'exit').length,
    1,
    '执行体 finally 正常收尾',
  );
  body.close();
});

test('玩家靠近/远离：enter ≤24 L3、迟滞带内不翻转、离开感知发 exit L2、key=player:<name>', () => {
  const { raw, body, events } = wired();
  delete (raw.bot.entities as Record<string, any>)['7']; // 去掉僵尸，避免战斗判定噪声
  (raw.bot.entities as Record<string, any>)['9'] = {
    id: 9,
    name: 'player',
    username: 'Steve',
    position: makePos(20, 64, 0),
  };
  events.length = 0;

  body.scan();
  const enters = events.filter((event) => event.type === 'player.near' && event.phase === 'enter');
  assert.equal(enters.length, 1, '距离 20 ≤ 24 → enter');
  assert.equal(enters[0]?.level, 3, 'enter 是 L3：叫醒看是谁来了');
  assert.equal(enters[0]?.key, 'player:Steve', 'key=player:<username>');
  assert.match(enters[0]?.text ?? '', /玩家 Steve 靠近/);
  const payload = enters[0]?.payload as { name?: string; distance?: number; id?: unknown };
  assert.equal(payload?.name, 'Steve');
  assert.equal(typeof payload?.distance, 'number', 'payload 带距离');
  assert.equal(payload?.id, undefined, 'A5：payload 不带实体 id');

  // 值回差迟滞带 (24,32]：已活跃就不翻转。
  raw.bot.entities['9'].position = makePos(30, 64, 0);
  body.scan();
  assert.equal(
    events.filter((event) => event.type === 'player.near' && event.phase === 'exit').length,
    0,
    '迟滞带内不发 exit',
  );

  // 离开感知半径（>32）：exit L2，只记录不唤醒。
  raw.bot.entities['9'].position = makePos(40, 64, 0);
  body.scan();
  const exits = events.filter((event) => event.type === 'player.near' && event.phase === 'exit');
  assert.equal(exits.length, 1);
  assert.equal(exits[0]?.level, 2);
  assert.match(exits[0]?.text ?? '', /玩家 Steve 离开/);

  // 再走近：新的一对。
  raw.bot.entities['9'].position = makePos(10, 64, 0);
  body.scan();
  assert.equal(
    events.filter((event) => event.type === 'player.near' && event.phase === 'enter').length,
    2,
    'exit 后再进入发新的 enter',
  );
  body.close();
});

test('寻路：插件加载抛错立即发 system.error 并停用自动寻路', async () => {
  const raw = makeRawBot({ withBaritone: false });
  raw.bot.loadPlugin = () => {
    throw new Error('boom');
  };
  const events: LogEvent[] = [];
  const body = wireBody(raw.bot, {
    host: '127.0.0.1',
    port: 25565,
    username: 'Bot',
    goal: () => '砍三棵树',
    onEvent: (event) => events.push(event),
  });
  raw.fireClient('window_items', { windowId: 0, slots: [] });
  const error = events.find((event) => event.type === 'system.error');
  assert.ok(error != null, '插件加载失败必须发出 system.error');
  assert.match(error.text, /寻路/);
  assert.match(error.text, /不可用|停用/);
  assert.doesNotMatch(error.text, /会用默认配置/, '不再按默认配置继续');
  assert.equal(navigatorFor(raw.bot).available, false);

  // 有掉落物：自动拾取不启动；有威胁：自动战斗也不武装；不触发寻路。
  delete raw.bot.entities['7'];
  raw.bot.entities['100'] = { id: 100, name: 'item', displayName: 'beef', position: makePos(2, 64, 0) };
  events.length = 0;
  body.scan();
  assert.equal(events.filter((event) => event.type === 'pickup' && event.phase === 'enter').length, 0);
  raw.bot.entities['7'] = { id: 7, name: 'zombie', position: makePos(3, 64, 0) };
  events.length = 0;
  body.scan();
  assert.equal(
    events.filter((event) => event.type === 'combat' || event.type === 'flee' || event.type === 'danger').length,
    0,
  );
  assert.deepEqual(raw.moves, [], '寻路不可用时不应触发自动寻路');
  await assert.rejects(() => navigatorFor(raw.bot).goto(navTargets.near(1, 64, 0), actionContext()), /寻路不可用/);
  body.close();
});

test('寻路：出生时 baritone 未注入按插件加载失败 fail-closed', () => {
  const raw = makeRawBot({ withBaritone: false });
  raw.bot.loadPlugin = (plugin: unknown) => {
    raw.plugins.push(plugin);
  };
  const events: LogEvent[] = [];
  const body = wireBody(raw.bot, {
    host: '127.0.0.1',
    port: 25565,
    username: 'Bot',
    goal: () => null,
    onEvent: (event) => events.push(event),
  });
  raw.fireClient('window_items', { windowId: 0, slots: [] });
  assert.equal(raw.plugins.length, 1, '调用了 loadPlugin');
  assert.equal(
    events.filter((event) => event.type === 'system.error').length,
    0,
    '插件可能还在 mineflayer 注入队列里，出生前不误报',
  );
  raw.fire('spawn');
  const error = events.find((event) => event.type === 'system.error');
  assert.ok(error != null, '出生后仍没有 bot.baritone 必须发出 system.error');
  assert.match(error.text, /寻路/);
  assert.match(error.text, /baritone/);
  assert.match(error.text, /停用/);
  assert.equal(navigatorFor(raw.bot).available, false);
  body.close();
});

test('寻路：插件稍后注入且 world/pathWorker 就绪后才启用，未就绪期间不永久停用', async () => {
  const raw = makeRawBot({ withBaritone: false, ready: false });
  raw.bot.loadPlugin = (plugin: unknown) => {
    raw.plugins.push(plugin);
  };
  const events: LogEvent[] = [];
  const body = wireBody(raw.bot, {
    host: '127.0.0.1',
    port: 25565,
    username: 'Bot',
    goal: () => null,
    onEvent: (event) => events.push(event),
  });
  raw.fireClient('window_items', { windowId: 0, slots: [] });
  const nav = navigatorFor(raw.bot);
  assert.equal(raw.plugins.length, 1);
  assert.equal(nav.available, false);
  assert.equal(events.filter((event) => event.type === 'system.error').length, 0);

  // inject_allowed 后 baritone 挂上，但 world/pathWorker 还没初始化：等待，不报错也不停用。
  raw.bot.baritone = raw.fixture.baritone;
  raw.fire('game');
  assert.equal(nav.available, false);
  assert.equal(events.filter((event) => event.type === 'system.error').length, 0, '未就绪不按初始化失败处理');

  // world/pathWorker 就绪后重新同步：进入 full 配置并开放自动寻路。
  raw.fixture.baritone.pathWorker = {};
  raw.fire('game');
  assert.equal(nav.available, true);
  assert.equal(nav.ensureReady(), true, '配置档已应用');
  delete raw.bot.entities['7'];
  raw.bot.entities['100'] = { id: 100, name: 'item', displayName: 'beef', position: makePos(2, 64, 0) };
  events.length = 0;
  body.scan();
  assert.equal(
    events.filter((event) => event.type === 'pickup' && event.phase === 'enter').length,
    1,
    'world 就绪后依赖寻路的反射恢复武装',
  );
  await nav.goto(navTargets.near(1, 64, 0), actionContext());
  assert.ok(
    raw.moves.some((move) => move.x === 1),
    'world 就绪后可正常寻路',
  );
  body.close();
});

test('寻路：已有 bot.baritone 时不重复加载插件', () => {
  const raw = makeRawBot();
  raw.bot.loadPlugin = (plugin: unknown) => {
    raw.plugins.push(plugin);
  };
  const body = wireBody(raw.bot, {
    host: '127.0.0.1',
    port: 25565,
    username: 'Bot',
    goal: () => null,
    onEvent: () => {},
  });
  raw.fireClient('window_items', { windowId: 0, slots: [] });
  assert.equal(raw.plugins.length, 0, '已有 baritone 实例时不再 loadPlugin');
  assert.equal(navigatorFor(raw.bot).available, true);
  body.close();
});

test('重连：断线后的新 bot 重新加载 baritone 插件并重新装配 Navigator', async () => {
  const raws: Raw[] = [];
  const body = createBody({
    host: '127.0.0.1',
    port: 25565,
    username: 'Bot',
    goal: () => null,
    onEvent: () => {},
    reconnectDelayMs: 5,
    createBot: () => {
      const raw = makeRawBot({ withBaritone: false });
      raw.bot.loadPlugin = (plugin: unknown) => {
        raw.plugins.push(plugin);
        raw.bot.baritone = raw.fixture.baritone;
      };
      raws.push(raw);
      return raw.bot;
    },
  });
  assert.equal(raws.length, 1);
  assert.equal(raws[0]?.plugins.length, 1, '首个 bot 加载 baritone 插件');
  assert.equal(navigatorFor(raws[0]?.bot).available, true);
  raws[0]?.fire('end');
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(raws.length, 2, '应该重连一次');
  assert.equal(raws[1]?.plugins.length, 1, '新 bot 重新加载 baritone 插件');
  assert.equal(navigatorFor(raws[1]?.bot).available, true, '新 bot 的 Navigator 重新就绪');
  assert.notEqual(navigatorFor(raws[1]?.bot), navigatorFor(raws[0]?.bot), '每个 bot 独立 Navigator');
  raws[1]?.fire('spawn');
  body.close();
});

test('建筑：MC 版本读同一个动态来源，握手后无需重建身体', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tc-body-build-'));
  mkdirSync(join(root, 'tower'), { recursive: true });
  writeFileSync(join(root, 'tower', 'plan.schem'), 'x');

  let current: string | null = null;
  const raw = makeRawBot();
  raw.bot.chat = () => {};
  const events: LogEvent[] = [];
  const body = wireBody(raw.bot, {
    host: '127.0.0.1',
    port: 25565,
    username: 'Bot',
    goal: () => null,
    onEvent: (event) => events.push(event),
    build: {
      blueprintsRoot: root,
      mcVersion: () => current,
      mcBuild: {
        dir: '/mc-build',
        run: async () => ({ code: 0, stdout: '', stderr: '' }),
        build: async () => {
          throw new Error('not used');
        },
        emit: async () => ({
          ok: true,
          plan: {
            ok: true,
            size: { x: 0, y: 0, z: 0 },
            origin: { x: 0, y: 64, z: 0 },
            commands: [],
            blocks: [],
            stats: {
              cells: 0,
              nonAir: 0,
              states: 0,
              fills: 0,
              setblocks: 0,
              entities: 0,
              commands: 0,
              maxCommandLength: 0,
              maxCommandChars: 256,
              tooLong: 0,
            },
            forceload: { x1: 0, z1: 0, x2: 0, z2: 0 },
            tooLong: [],
          },
        }),
      },
    },
  });
  const context = () => ({ signal: new AbortController().signal, checkpoint: () => {} });
  const args = { blueprint: 'tower', x: 0, y: 64, z: 0, mode: 'command' };

  await assert.rejects(() => body.execute('BuildAt', args, context()), /不知道目标 MC 版本/);
  current = '1.21.4';
  assert.match((await body.execute('BuildAt', args, context())).text, /施工完成/);

  body.close();
  rmSync(root, { recursive: true, force: true });
});

test('守卫观测：goto 目标在液体里落 goto-liquid 记录', async () => {
  const notes: Array<{ guard: string; detail: string }> = [];
  const { raw, body } = wired({ onGuard: (note) => notes.push(note) });
  raw.bot.blockAt = () => ({ name: 'water', position: { x: 5, y: 64, z: 0 }, boundingBox: 'empty' });
  await assert.rejects(() => navigatorFor(raw.bot).goto(navTargets.near(5, 64, 0), actionContext()), /液体/);
  assert.ok(
    notes.some((n) => n.guard === 'goto-liquid'),
    'goto 目标是液体 → goto-liquid',
  );
  assert.ok(
    notes.some((n) => n.detail.includes('(5, 64, 0)')),
    '记录带目标坐标',
  );
  body.close();
});

test('goTo：直接交给 Navigator 一次寻路（不再分段），中途路过的水不算最终目的地', async () => {
  const notes: Array<{ guard: string; detail: string }> = [];
  const { raw, body } = wired({ onGuard: (note) => notes.push(note) });
  raw.bot.blockAt = (position: { x: number; y: number; z: number }) => ({
    name: position.x === 24 && position.y === 64 && position.z === 0 ? 'water' : 'air',
    position,
    boundingBox: 'empty',
  });

  const result = await body.execute('goTo', { x: 100, y: 64, z: 0 }, actionContext());

  const goals = raw.fixture.customGoalProcess.setGoalAndPathCalls;
  assert.equal(goals.length, 1, '不再分段推进，目标一次交给 Navigator');
  assert.deepEqual(goals[0]?.toJSON(), { type: 'GoalNear', x: 100, y: 64, z: 0, range: 1 });
  assert.match(result.text, /目标/);
  assert.equal(notes.filter((note) => note.guard === 'goto-liquid').length, 0, '中途有水面不代表最终目标在液体里');
  body.close();
});

test('goTo：最终目的地在液体里，即使人已在水里也拒绝', async () => {
  const notes: Array<{ guard: string; detail: string }> = [];
  const { raw, body } = wired({ onGuard: (note) => notes.push(note) });
  raw.bot.blockAt = (position: { x: number; y: number; z: number }) => ({
    name: 'water',
    position,
    boundingBox: 'empty',
  });

  const result = await body.execute('goTo', { x: 5, y: 64, z: 0 }, actionContext());

  assert.equal(raw.fixture.customGoalProcess.setGoalAndPathCalls.length, 0, '最终目的地在液体里不能发起寻路');
  assert.match(result.text, /液体/);
  assert.ok(notes.some((note) => note.guard === 'goto-liquid'));
  body.close();
});

test('威胁判定：墙后锁不到仇恨的怪不触发危险与撤退，视线打开后才触发', () => {
  const { raw, body, events } = wired();
  raw.bot.health = 4;
  const baseAt = raw.bot.blockAt;
  const wallOn = { on: true };
  raw.bot.blockAt = (pos: { x: number; y: number; z: number }) => {
    if (wallOn.on && pos.x === 1 && pos.y >= 64 && pos.y <= 66) {
      return { name: 'stone', boundingBox: 'block', position: pos };
    }
    return { ...baseAt(pos), boundingBox: 'empty' };
  };
  events.length = 0;

  body.scan();
  assert.equal(events.filter((e) => e.type === 'danger' || e.type === 'flee' || e.type === 'combat').length, 0);

  wallOn.on = false;
  body.scan();
  assert.equal(events.filter((e) => e.type === 'danger' && e.phase === 'enter').length, 1);
  assert.equal(events.filter((e) => e.type === 'flee' && e.phase === 'enter').length, 1);
  body.close();
});

test('威胁判定：16 格外但仍能锁定仇恨的怪也进入危险计算', () => {
  const { raw, body, events } = wired();
  raw.bot.health = 4;
  raw.bot.entities['7'] = { id: 7, name: 'zombie', position: makePos(20, 64, 0.5) };
  events.length = 0;

  body.scan();
  assert.equal(
    events.filter((e) => e.type === 'danger' && e.phase === 'enter').length,
    1,
    '僵尸仇恨范围 35 格，20 格处无遮挡能锁定 → 算威胁',
  );
  assert.equal(events.filter((e) => e.type === 'flee' && e.phase === 'enter').length, 1);
  body.close();
});

test('撤退跟踪：100 格已锁定威胁（属性跟随距离 200）仍被跟踪，不因固定窗口报安全', async () => {
  const observations: RetreatObservation[] = [];
  const { raw, body, events } = wired({ onRetreat: (note) => observations.push(note) });
  raw.bot.health = 4;
  raw.bot.entity.position = makePos(0.5, 64, 0.5);
  (raw.bot.entities as Record<string, any>)['7'] = {
    id: 7,
    name: 'zombie',
    position: makePos(100.5, 64, 0.5),
    attributes: { 'minecraft:follow_range': { value: 200 } },
  };
  raw.bot.blockAt = (pos: { x: number; y: number; z: number }) => ({
    name: pos.y <= 63 ? 'stone' : 'air',
    boundingBox: pos.y <= 63 ? 'block' : 'empty',
    position: pos,
  });
  navigatorFor(raw.bot).goto = async () => {
    throw noPathError();
  };
  events.length = 0;

  body.scan();
  assert.equal(
    events.filter((event) => event.type === 'flee' && event.phase === 'enter').length,
    1,
    '低血 + 可锁定威胁：武装撤退',
  );
  await body.reflex('flee', new AbortController().signal);
  const exit = events.find((event) => event.type === 'flee' && event.phase === 'exit');
  assert.ok(exit != null);
  assert.doesNotMatch(exit.text, /身体已安全/, '100 格威胁（安全线 250 格）未甩脱：不能报安全');
  const starts = observations.filter(
    (note): note is Extract<RetreatObservation, { event: 'round.start' }> => note.event === 'round.start',
  );
  assert.ok(starts.length >= 1);
  assert.equal(starts[0]?.hostileCount, 1, '完整威胁集合跟踪：100 格威胁仍在撤退敌对名单');
  assert.ok(starts[0]!.currentMargin != null && starts[0]!.currentMargin < 0, '安全间距为负（100 - 250），不判安全');
  body.close();
});

test('威胁判定：中立末影人即使注册表分类写成 Hostile mobs 也不算威胁', () => {
  const { raw, body, events } = wired();
  raw.bot.health = 4;
  delete raw.bot.entities['7'];
  raw.bot.entities['9'] = { id: 9, name: 'enderman', position: makePos(3, 64, 0) };
  raw.bot.registry = { entitiesByName: { enderman: { category: 'Hostile mobs' } } };
  events.length = 0;

  body.scan();
  assert.equal(
    events.filter((e) => e.type === 'danger' || e.type === 'flee' || e.type === 'combat').length,
    0,
    '末影人是中立生物，不做通用敌对索敌',
  );
  body.close();
});

test('撤退失败：退出如实说找不到路线并唤醒模型，不在原地立刻重触发', async () => {
  const { raw, body, events } = wired();
  raw.bot.health = 4;
  raw.bot.entity.position = makePos(0.5, 64, 0.5);
  (raw.bot.entities as Record<string, any>)['7'].position = makePos(10.5, 64, 0.5);
  raw.bot.blockAt = (pos: { x: number; y: number; z: number }) => ({
    name: pos.y <= 63 ? 'stone' : 'air',
    boundingBox: pos.y <= 63 ? 'block' : 'empty',
    position: pos,
  });
  navigatorFor(raw.bot).goto = async () => {
    throw noPathError();
  };
  events.length = 0;

  body.scan();
  assert.equal(events.filter((e) => e.type === 'flee' && e.phase === 'enter').length, 1);
  await body.reflex('flee', new AbortController().signal);
  const exit = events.find((e) => e.type === 'flee' && e.phase === 'exit');
  assert.ok(exit != null);
  assert.doesNotMatch(exit.text, /身体已安全/, '找不到路不能谎报安全');
  assert.match(exit.text, /找不到|无路|失败/);
  assert.equal(exit.level, 3, '撤退失败要唤醒模型处理');
  assert.equal((exit.payload as { outcome?: string }).outcome, 'no-way');

  events.length = 0;
  body.scan();
  assert.equal(
    events.filter((e) => e.type === 'flee' && e.phase === 'enter').length,
    0,
    '同一威胁、同一位置不立刻重触发注定失败的撤退',
  );

  // 局面变化（怪靠近/移动）后允许重新尝试
  (raw.bot.entities as Record<string, any>)['7'].position = makePos(5.5, 64, 0.5);
  body.scan();
  assert.equal(events.filter((e) => e.type === 'flee' && e.phase === 'enter').length, 1);
  body.close();
});

test('KillAura 掉血中止：攻击期间血量从 20 降到 16 时转撤退，不再继续攻击/拾取', async () => {
  const { raw, body, events } = wired();
  raw.bot.entities['7'] = { id: 7, name: 'zombie', position: makePos(2, 64, 0), health: 20 };
  raw.bot.health = 20;
  raw.bot.attack = () => {}; // 模拟挂起战斗：目标不被打死，攻击循环持续到外部中止
  raw.bot.entities['200'] = {
    id: 200,
    name: 'item',
    displayName: 'beef',
    position: makePos(2, 64, 0),
  };
  const healthTimer = setTimeout(() => {
    raw.bot.health = 16;
  }, 60);
  events.length = 0;
  const aborter = new AbortController();
  const safety = safetyAbort(aborter, () => {}, 1500);
  try {
    await body.reflex('combat', aborter.signal);
  } finally {
    clearTimeout(healthTimer);
    safety.clear();
  }
  assert.equal(safety.fired(), false, '应因掉血自动中止攻击并返回，不等安全兜底');
  const flee = events.find((event) => event.type === 'flee' && event.phase === 'enter');
  assert.ok(flee != null, '攻击期间累计掉血 ≥3 点必须触发撤退反射');
  assert.match(flee.text ?? '', /掉血/);
  assert.equal(raw.moves.length, 0, '掉血中止后不再继续局部拾取移动');
  assert.equal(
    events.filter((event) => event.type === 'combat' && event.phase === 'enter').length,
    0,
    '不在同一轮重新接战',
  );
  body.close();
});

test('狩猎掉血中止：攻击期间掉血后停止狩猎，不再继续移动/拾取', async () => {
  const { raw, body, events } = wired();
  delete raw.bot.entities['7'];
  raw.bot.entities['11'] = { id: 11, name: 'cow', position: makePos(2, 64, 0), health: 10 };
  raw.bot.health = 20;
  raw.bot.attack = () => {};
  const healthTimer = setTimeout(() => {
    raw.bot.health = 16;
  }, 60);
  events.length = 0;
  await body.scan();
  assert.equal(events.filter((event) => event.type === 'hunt' && event.phase === 'enter').length, 1);
  const aborter = new AbortController();
  const safety = safetyAbort(aborter, () => {}, 1500);
  try {
    await body.reflex('hunt', aborter.signal);
  } finally {
    clearTimeout(healthTimer);
    safety.clear();
  }
  assert.equal(safety.fired(), false, '狩猎应因掉血自动中止并返回');
  assert.equal(raw.moves.length, 0, '掉血中止后不再追猎下一个目标或拾取');
  assert.equal(events.filter((event) => event.type === 'hunt' && event.phase === 'exit').length, 1, '狩猎退出成对');
  events.length = 0;
  await body.scan();
  assert.equal(
    events.filter((event) => event.type === 'hunt' && event.phase === 'enter').length,
    0,
    '掉血中止的当前目标被放弃，下一轮扫描不立刻重新接战',
  );
  body.close();
});

test('战斗点检：攻击过程中血量骤降，不等当前目标死就转入撤退', async () => {
  const { raw, body, events } = wired();
  raw.bot.entities['7'] = { id: 7, name: 'zombie', position: makePos(3, 64, 0), health: 20 };
  raw.bot.attack = () => {};
  let targetDiedAt = 0;
  const lowHealthTimer = setTimeout(() => {
    raw.bot.health = 4;
  }, 50);
  const deathTimer = setTimeout(() => {
    targetDiedAt = Date.now();
    raw.bot.entities['7'].health = 0;
  }, 1200);
  events.length = 0;

  await body.reflex('combat', new AbortController().signal);
  clearTimeout(lowHealthTimer);
  clearTimeout(deathTimer);
  const flee = events.find((e) => e.type === 'flee' && e.phase === 'enter');
  assert.ok(flee != null, '应该转入撤退');
  assert.ok(targetDiedAt === 0 || flee.ts < targetDiedAt, '应在目标死之前就因自身低血撤退');
  body.close();
});

test('战斗点检：攻击过程中新敌人进入威胁集合，不等当前目标死就重新评估', async () => {
  const { raw, body, events } = wired();
  raw.bot.entities['7'] = { id: 7, name: 'zombie', position: makePos(3, 64, 0), health: 20 };
  raw.bot.attack = () => {};
  let targetDiedAt = 0;
  const creeperTimer = setTimeout(() => {
    raw.bot.entities['8'] = { id: 8, name: 'creeper', position: makePos(4, 64, 0) };
  }, 50);
  const deathTimer = setTimeout(() => {
    targetDiedAt = Date.now();
    raw.bot.entities['7'].health = 0;
  }, 1200);
  events.length = 0;

  await body.reflex('combat', new AbortController().signal);
  clearTimeout(creeperTimer);
  clearTimeout(deathTimer);
  const flee = events.find((e) => e.type === 'flee' && e.phase === 'enter');
  assert.ok(flee != null, '苦力怕出现应转入撤退');
  assert.ok(targetDiedAt === 0 || flee.ts < targetDiedAt, '应在当前目标死之前就撤退');
  body.close();
});

test('RunScript：身体原语可执行脚本、观测世界，登记续做/挂起，超时由模型指定', async () => {
  const { body } = wired();
  try {
    assert.equal(body.canResume?.('RunScript'), true);
    assert.equal(body.canSuspend?.('RunScript'), true);
    assert.equal(body.actionTimeoutMs?.('RunScript', { timeoutSeconds: 10 }), null);
    const ctx = { signal: new AbortController().signal, origin: 'model' as const, checkpoint: () => {} };
    const result = await body.execute(
      'RunScript',
      {
        code: [
          'const state = await observe();',
          'const moved = await goTo({ x: 1, y: 64, z: 0 });',
          'return { health: state.body.health, moved };',
        ].join('\n'),
        timeoutSeconds: 30,
        descriptions: '测试脚本',
      },
      ctx,
    );
    assert.match(result.text, /返回值：/);
    assert.match(result.text, /"health": 20/);
    assert.match(result.text, /"moved":/);
  } finally {
    body.close();
  }
});

test('RunScript：脚本直接持有当前 bot 的同步能力与底层客户端', async () => {
  const { body } = wired();
  try {
    const ctx = { signal: new AbortController().signal, origin: 'model' as const, checkpoint: () => {} };
    const result = await body.execute(
      'RunScript',
      {
        code: [
          'const ore = bot.blockAt({ x: 5, y: 62, z: 0 });',
          'return {',
          '  user: bot.username,',
          '  ore: ore.name,',
          "  hasClient: typeof bot._client === 'object',",
          "  raw: bot === null ? 'bad' : 'ok',",
          '};',
        ].join('\n'),
        timeoutSeconds: 30,
        descriptions: '测试脚本直接持有 bot',
      },
      ctx,
    );
    assert.match(result.text, /返回值：/);
    assert.match(result.text, /"user": "Bot"/);
    assert.match(result.text, /"ore": "iron_ore"/);
    assert.match(result.text, /"hasClient": true/);
    assert.match(result.text, /"raw": "ok"/);
  } finally {
    body.close();
  }
});

test('脚本覆盖名单从 REFLEXES 派生：hunt 与 mlg 均可 claim', async () => {
  const { body } = wired();
  try {
    const ctx = { signal: new AbortController().signal, origin: 'model' as const, checkpoint: () => {} };
    const result = await body.execute(
      'RunScript',
      {
        code: [
          "await reflexes.claim('hunt');",
          'let mlg;',
          "try { await reflexes.claim('mlg'); mlg = 'mlg-allowed'; } catch (e) { mlg = 'mlg-rejected'; }",
          'return mlg;',
        ].join('\n'),
        timeoutSeconds: 30,
        descriptions: '测试脚本',
      },
      ctx,
    );
    // claim('hunt') 若被拒绝脚本会整体失败、没有返回值；能走到 return 即 hunt 在派生名单里。
    assert.match(result.text, /返回值：/, 'claim("hunt") 不报错：hunt 随 overridable 进入派生名单');
    assert.match(result.text, /mlg-allowed/, 'mlg 随 overridable 进入派生名单');
    assert.doesNotMatch(result.text, /mlg-rejected/);
  } finally {
    body.close();
  }
});

test('扫描：一个未知视线目标不掩盖可见威胁，战斗/逃跑仍按已知威胁行动', () => {
  // 可见僵尸 #7 在 x 方向；#8 在 z 方向且射线中格方块不可读 → 整个扫描 known=false，
  // 但 threats 里仍有可见的 #7，必须照常武装战斗/逃跑。
  const setup = () => {
    const { raw, body, events } = wired();
    const baseAt = raw.bot.blockAt;
    raw.bot.blockAt = (pos: any) => (pos.x === 0 && pos.y === 65 && pos.z === 2 ? null : baseAt(pos));
    (raw.bot.entities as Record<string, any>)['8'] = {
      id: 8,
      name: 'zombie',
      position: makePos(0.5, 64, 4.5),
    };
    return { raw, body, events };
  };

  {
    const { raw, body, events } = setup();
    raw.bot.health = 20;
    events.length = 0;
    body.scan();
    assert.equal(
      events.filter((event) => event.type === 'combat' && event.phase === 'enter').length,
      1,
      '可见威胁仍在战斗评估中使用，不被未知目标吞掉',
    );
    const flee = events.filter((event) => event.type === 'flee' && event.phase === 'enter').length;
    assert.equal(flee, 0);
    body.close();
  }
  {
    const { raw, body, events } = setup();
    raw.bot.health = 4;
    events.length = 0;
    body.scan();
    assert.equal(
      events.filter((event) => event.type === 'flee' && event.phase === 'enter').length,
      1,
      '可见威胁打不过时照样武装逃跑',
    );
    body.close();
  }
  {
    const { raw, body, events } = setup();
    raw.bot.health = 4;
    events.length = 0;
    body.scan();
    assert.equal(
      events.filter((event) => event.type === 'danger' && event.phase === 'enter').length,
      1,
      '先建立危险结论',
    );
    raw.bot.health = 20;
    events.length = 0;
    body.scan();
    assert.equal(
      events.filter((event) => event.type === 'combat' && event.phase === 'enter').length,
      1,
      '未知扫描下可见威胁仍武装战斗',
    );
    assert.equal(
      events.filter((event) => event.type === 'danger' && event.phase === 'exit').length,
      0,
      '未知扫描下即使有可打目标也不清除危险结论',
    );
    body.close();
  }
});

test('扫描：威胁状态未知且无已知威胁时不武装狩猎/拾取，也不清除已有危险结论', () => {
  // 1) 仅一个视线不可读目标 + 附近掉落物：不武装任何非紧急活动。
  {
    const { raw, body, events } = wired();
    delete raw.bot.entities['7'];
    raw.bot.entities['8'] = { id: 8, name: 'zombie', position: makePos(0.5, 64, 4.5) };
    raw.bot.entities['9'] = { id: 9, name: 'item', displayName: 'beef', position: makePos(1, 64, 0) };
    const baseAt = raw.bot.blockAt;
    raw.bot.blockAt = (pos: any) => (pos.x === 0 && pos.y === 65 && pos.z === 2 ? null : baseAt(pos));
    events.length = 0;
    body.scan();
    assert.equal(
      events.filter((e) => e.type === 'combat' || e.type === 'flee' || e.type === 'pickup' || e.type === 'hunt').length,
      0,
      '未知扫描不按安全武装任何反射',
    );
    body.close();
  }
  // 2) 已有 danger 状态：未知扫描不清危险（连续 30 轮扫描也不发 danger exit）。
  {
    const { raw, body, events } = wired();
    raw.bot.health = 4;
    events.length = 0;
    body.scan();
    assert.equal(events.filter((e) => e.type === 'danger' && e.phase === 'enter').length, 1);
    const baseAt = raw.bot.blockAt;
    raw.bot.blockAt = (pos: any) => (pos.x === 1 && pos.y === 65 && pos.z === 0 ? null : baseAt(pos));
    for (let i = 0; i < 32; i += 1) body.scan();
    assert.equal(events.filter((e) => e.type === 'danger' && e.phase === 'exit').length, 0, '未知扫描不能当作危险解除');
    body.close();
  }
});

test('战斗目标过滤：陆地机器人不把水状态未知的敌对目标当作同层干燥目标', () => {
  // 目标可见但水中状态未知（未知液体无碰撞不挡视线）；自身在陆地（wet=false）。
  const { raw, body, events } = wired();
  raw.bot.health = 20;
  const baseAt = raw.bot.blockAt;
  raw.bot.blockAt = (pos: any) =>
    pos.x === 3 && (pos.y === 64 || pos.y === 65)
      ? { name: 'unknown_fluid', liquid: true, position: pos }
      : baseAt(pos);
  events.length = 0;
  body.scan();
  assert.equal(
    events.filter((e) => e.type === 'combat' || e.type === 'flee' || e.type === 'danger').length,
    0,
    '目标水状态未知不能当作干燥目标参战',
  );
  body.close();
});

test('战斗目标过滤：自身水状态未知时不当作干燥，不选陆地敌对目标', () => {
  const { raw, body, events } = wired();
  raw.bot.health = 20;
  const baseAt = raw.bot.blockAt;
  // 机器人站在 (0.5,64,0.5)，脚/头格返回未知液体（无碰撞不挡自身到僵尸的视线）。
  raw.bot.blockAt = (pos: any) =>
    pos.x === 0 && (pos.y === 64 || pos.y === 65) && pos.z === 0
      ? { name: 'unknown_fluid', liquid: true, position: pos }
      : baseAt(pos);
  events.length = 0;
  body.scan();
  assert.equal(
    events.filter((e) => e.type === 'combat' || e.type === 'flee' || e.type === 'danger').length,
    0,
    '自身水状态未知不能当作干燥陆地层',
  );
  body.close();
});

test('重锤下落：physicsTick 跟踪下落高度进入战斗评估与快照 selfPower', () => {
  const { raw, body, events } = wired();
  raw.bot.health = 10;
  raw.bot.heldItem = { name: 'mace', count: 1 };
  raw.bot.entity.onGround = true;
  raw.bot.entity.position = makePos(0.5, 70, 0.5);
  raw.fire('physicsTick');
  const groundedText = body.snapshot();
  assert.match(groundedText, /战力 4(?:，|$)/m, '地面重锤未触发猛击加成：selfPower 4');
  raw.bot.entity.onGround = false;
  raw.bot.entity.position = makePos(0.5, 67, 0.5);
  raw.fire('physicsTick');
  const smashText = body.snapshot();
  assert.match(smashText, /战力 11(?:，|$)/m, '下落 3 格猛击加成进入快照 selfPower：应为 11');

  events.length = 0;
  body.scan();
  assert.equal(
    events.filter((e) => e.type === 'combat' && e.phase === 'enter').length,
    1,
    '下落猛击改变战斗评估结果（打得住 10 格外的僵尸）',
  );
  assert.equal(events.filter((e) => e.type === 'flee' && e.phase === 'enter').length, 0);
  body.close();
});

test('狩猎动态复核：攻击完成立即作废在飞路线预检，不被挂起的搜索拖住', async () => {
  const { raw, body, events } = wired();
  delete raw.bot.entities['7'];
  raw.bot.entities['11'] = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
  let queries = 0;
  raw.fixture.setPreflightHandler((_goal, options) => {
    queries += 1;
    if (queries === 1) return successOutcome([[6, 64, 0]], true);
    // 动态复核挂起在预处理：只有信号中止（攻击完成作废预检）才返回 canceled。
    return new Promise((resolve) => {
      const signal = options.signal;
      if (signal?.aborted === true) {
        resolve(canceledPreflight());
        return;
      }
      signal?.addEventListener('abort', () => resolve(canceledPreflight()), { once: true });
    });
  });
  let releaseTimer: ReturnType<typeof setTimeout> | null = null;
  const attack = controllableAttack(raw, {
    hang: true,
    onStart: () => {
      // 攻击开始后世界版本失效，迫使 250ms 动态复核真正发起一次新预检（随后挂起）。
      raw.fire('blockUpdate', { position: makePos(1, 64, 0) });
      releaseTimer = setTimeout(() => {
        delete raw.bot.entities['11'];
        attack.release();
      }, 450);
    },
  });
  events.length = 0;
  await body.scan();
  assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'enter').length, 1);

  const aborter = new AbortController();
  const safety = safetyAbort(aborter, () => attack.release(), 1500);
  try {
    await body.reflex('hunt', aborter.signal);
  } finally {
    safety.clear();
    if (releaseTimer != null) clearTimeout(releaseTimer);
    attack.release();
  }
  assert.equal(safety.fired(), false, '攻击完成后在飞预检立即作废，不被挂起的预检拖住');
  assert.equal(attack.starts(), 1);
  assert.ok(queries >= 2, '动态复核确实发起过在飞预检');
  assert.equal(events.filter((e) => e.type === 'hunt' && e.phase === 'exit').length, 1, '狩猎退出成对');
  body.close();
});
