/** 身体装配：插件、事件翻译、快照、动作分发、重连。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { EAT_MAX_ROUNDS, createBody, wireBody } from '../src/body/index.ts';
import { navigatorFor } from '../src/body/navigator.ts';
import type { BodyOptions, GameBody } from '../src/body/index.ts';
import type { RetreatObservation } from '../src/body/retreat.ts';
import type { LogEvent } from '../src/core/events.ts';

interface Raw {
  bot: any;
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

function makeRawBot(): Raw {
  const handlers = new Map<string, Array<(...args: unknown[]) => void>>();
  const clientHandlers = new Map<string, Array<(...args: unknown[]) => void>>();
  const plugins: unknown[] = [];
  const moves: Array<{ x: number; y: number; z: number }> = [];
  const equipped: string[] = [];
  const killed: string[] = [];
  const slots: Array<{ name: string; count: number; slot: number } | null> = new Array(46).fill(null);
  slots[36] = { name: 'dirt', count: 3, slot: 36 };
  slots[38] = { name: 'bread', count: 2, slot: 38 };
  let nextDropId = 100;
  const bot = {
    username: 'Bot',
    quitCalled: false,
    health: 20,
    food: 19,
    consumed: 0,
    entity: { id: 1, position: makePos(0, 64, 0) },
    heldItem: { name: 'iron_sword' },
    game: { dimension: 'minecraft:overworld' },
    equipped,
    moves,
    inventory: {
      items: () => [
        { name: 'dirt', count: 3, slot: 36 },
        { name: 'bread', count: 2, slot: 38 },
      ],
      slots,
    },
    entities: {
      '1': { id: 1, name: 'Bot', position: makePos(0, 64, 0) },
      '7': { id: 7, name: 'zombie', position: makePos(3, 64, 0) },
    },
    pathfinder: {
      goto: async (goal: unknown) => {
        const near = goal as { x?: number; y?: number; z?: number };
        if (typeof near.x === 'number') {
          moves.push({ x: near.x, y: Number(near.y ?? 0), z: near.z ?? 0 });
          // 走到掉落物旁边就算捡起来了（假 bot 只在测试里模拟这一步）。
          for (const [key, entity] of Object.entries(bot.entities as Record<string, any>)) {
            if (entity.name !== 'item' || entity.position == null) continue;
            const d = Math.hypot(
              entity.position.x - near.x,
              entity.position.y - Number(near.y ?? 0),
              entity.position.z - (near.z ?? 0),
            );
            if (d <= 1.5) delete (bot.entities as Record<string, unknown>)[key];
          }
        }
      },
      stop: () => {},
      setMovements: () => {},
    },
    findBlocks: (options: { matching: (block: unknown) => boolean; count: number }) => {
      const candidates = [
        { name: 'iron_ore', position: { x: 5, y: 62, z: 0 } },
        { name: 'stone', position: { x: 6, y: 62, z: 0 } },
      ];
      return candidates
        .filter((block) => options.matching(block))
        .map((block) => block.position)
        .slice(0, options.count);
    },
    equip: async (item: { name: string }) => {
      equipped.push(item.name);
    },
    attack: async (entity: { id: number; name?: string; position?: { x: number; y: number; z: number } }) => {
      const name = entity.name;
      killed.push(String(name));
      delete (bot.entities as Record<string, unknown>)[String(entity.id)];
      // 打动物掉一块肉，落在旁边，等 KillAura 去捡。
      if (name === 'cow' || name === 'pig' || name === 'sheep' || name === 'chicken' || name === 'rabbit') {
        nextDropId += 1;
        const position = makePos(entity.position?.x ?? 0, entity.position?.y ?? 64, entity.position?.z ?? 0);
        (bot.entities as Record<string, unknown>)[String(nextDropId)] = {
          id: nextDropId,
          name: 'item',
          displayName: 'beef',
          position,
        };
      }
    },
    // 假 custom-pvp：战斗的唯一路径是插件，这里把攻击转给假的 bot.attack。
    swordpvp: {
      attack: async (entity: { id: number; name?: string; position?: { x: number; y: number; z: number } }) => {
        await bot.attack(entity);
      },
      stop: () => {},
    },
    bowpvp: { stop: () => {} },
    lookAt: async () => {},
    blockAt: (position: { x: number; y: number; z: number }) => ({ name: 'iron_ore', position }),
    consume: async () => {
      bot.consumed += 1;
      // 吃一口涨饱食：进食反射的循环靠这个判定"吃完了"。
      bot.food = Math.min(20, bot.food + 8);
    },
    loadPlugin: (plugin: unknown) => {
      plugins.push(plugin);
    },
    on: (name: string, handler: (...args: unknown[]) => void) => {
      const list = handlers.get(name) ?? [];
      list.push(handler);
      handlers.set(name, list);
    },
    // 底层 minecraft-protocol 客户端：playerChat/systemChat 包从这里到达（玩家聊天路由挂在 _client 上）。
    _client: {
      on: (name: string, handler: (...args: unknown[]) => void) => {
        const list = clientHandlers.get(name) ?? [];
        list.push(handler);
        clientHandlers.set(name, list);
      },
      /** minecraft-protocol 维护的 uuid → 玩家信息表；senderName 缺失时的结构化兜底。 */
      _players: {} as Record<string, { displayName?: string }>,
    },
    quit: () => {
      bot.quitCalled = true;
    },
  };
  return {
    bot,
    plugins,
    moves,
    equipped,
    killed,
    fire: (name: string, ...args: unknown[]) => {
      for (const handler of handlers.get(name) ?? []) handler(...args);
    },
    fireClient: (name: string, ...args: unknown[]) => {
      for (const handler of clientHandlers.get(name) ?? []) handler(...args);
    },
  };
}

function wired(extra: Partial<BodyOptions> = {}): { raw: Raw; body: GameBody; events: LogEvent[] } {
  const raw = makeRawBot();
  const events: LogEvent[] = [];
  const body = wireBody(raw.bot, {
    host: '127.0.0.1',
    port: 25565,
    username: 'Bot',
    goal: () => '砍三棵树',
    onEvent: (event) => events.push(event),
    ...extra,
  });
  return { raw, body, events };
}

test('接线：三个插件装上（pathfinder / custom-pvp / collectblock），事件按等级翻译', () => {
  const { raw, body, events } = wired();
  assert.equal(raw.plugins.length, 3, 'pathfinder、custom-pvp、collectblock 都要装');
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

test('寻路统一拦截：目标点是液体就拒绝，非液体照常走', async () => {
  const { raw } = wired();
  raw.fire('spawn'); // 液体守卫在 wireBody 装配（attachNavigator）时已装好；spawn 只完成 Movements 初始化
  const baseAt = raw.bot.blockAt;
  raw.bot.blockAt = (pos: { x: number; y: number; z: number }) => {
    if (pos.x === 5 && pos.z === 5 && (pos.y === 64 || pos.y === 65)) {
      return { name: 'water', position: pos, boundingBox: 'empty' };
    }
    return baseAt(pos);
  };

  await assert.rejects(raw.bot.pathfinder.goto({ x: 5, y: 64, z: 5 }), /液体/);
  // GoalFollow 没有坐标，但实体在水里也要拦。
  await assert.rejects(raw.bot.pathfinder.goto({ entity: { position: { x: 5, y: 64, z: 5 } } }), /液体/);
  await raw.bot.pathfinder.goto({ x: 8, y: 64, z: 8 });
  assert.ok(
    raw.moves.some((move) => move.x === 8),
    '非液体目标应该照常寻路',
  );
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
  raw.bot.pathfinder.goto = async (goal: any) => {
    raw.moves.push({ x: goal.x, y: goal.y, z: goal.z });
    raw.bot.entity.position = makePos(goal.x + 0.5, goal.y, goal.z + 0.5);
  };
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
  raw.bot.blockAt = () => {
    throw new Error('chunk unloaded');
  };
  raw.bot.health = 4;
  events.length = 0;
  body.scan();
  assert.equal(events.filter((e) => e.type === 'flee' && e.phase === 'enter').length, 1);
  await body.reflex('flee', new AbortController().signal);
  assert.equal(events.filter((e) => e.type === 'flee' && e.phase === 'exit').length, 1);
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
  assert.match(text, /zombie\(6\)/, '僵尸是唯一值得打的目标');
  assert.doesNotMatch(text, /cow\(0\)/, '食物动物不自动接管身体');
});

test('扫描：只有食物动物时也接管（狩猎补给）', () => {
  const { raw, body, events } = wired();
  delete raw.bot.entities['7'];
  raw.bot.entities['11'] = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
  raw.bot.inventory.items = () => [{ name: 'bread', count: 10, slot: 38 }];
  events.length = 0;

  body.scan();

  const engage = events.filter((event) => event.type === 'combat' && event.phase === 'enter');
  assert.equal(engage.length, 1, '同层有食物动物就该打');
  assert.match(engage[0]?.text ?? '', /cow/);
});

test('KillAura：见啥打啥，按目标战斗力从高到低，杀完捡掉落', async () => {
  const { raw, body } = wired();
  raw.bot.entities['11'] = { id: 11, name: 'cow', position: makePos(6, 64, 0) };
  raw.bot.entities['12'] = { id: 12, name: 'skeleton', position: makePos(4, 64, 0) };
  // 两个怪一起上要打得过：给假 bot 穿满钻石甲（护甲 20 点 → 有效血 5 倍）。
  raw.bot.inventory.slots[5] = { name: 'diamond_helmet', count: 1, slot: 5 };
  raw.bot.inventory.slots[6] = { name: 'diamond_chestplate', count: 1, slot: 6 };
  raw.bot.inventory.slots[7] = { name: 'diamond_leggings', count: 1, slot: 7 };
  raw.bot.inventory.slots[8] = { name: 'diamond_boots', count: 1, slot: 8 };

  await body.reflex('combat', new AbortController().signal);

  assert.deepEqual(raw.killed, ['zombie', 'skeleton', 'cow'], '先打战力 6 的僵尸，再打 3 的骷髅，最后打 0 的牛');
  assert.ok(raw.moves.length >= 1, '杀完应该走去捡掉落');
  const drops = Object.entries(raw.bot.entities).filter(([, entity]) => (entity as { name?: string }).name === 'item');
  assert.deepEqual(drops, [], '掉落物应该被捡掉');
});

test('KillAura：信号已打断就立即返回，不碰任何生物', async () => {
  const { raw, body } = wired();
  const aborter = new AbortController();
  aborter.abort();

  await body.reflex('combat', aborter.signal);

  assert.equal((raw.bot.entities['7'] as { name?: string }).name, 'zombie');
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
  raw.bot.pathfinder.goto = async (goal: { x: number; y: number; z: number }) => {
    raw.moves.push({ x: goal.x, y: goal.y, z: goal.z });
    // 只走这一腿就远离到安全距离外；逃跑途中即使饱食跌破 6 也不能停下来吃。
    raw.bot.entity.position = makePos(goal.x + 0.5, goal.y, goal.z + 0.5);
  };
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
      raw.bot.blockAt = () => ({ name: 'stone', position: { x: 1, y: 63, z: 0 } });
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

  raw.bot.entity.velocity = { x: 0, y: -0.1, z: 0 };
  raw.fire('physicsTick');
  assert.equal(exits(), 1, '着地（不再快速下落）= 方案失效，发 exit');

  raw.bot.entity.velocity = { x: 0, y: -2.4, z: 0 };
  raw.fire('physicsTick');
  assert.equal(enters(), 2, '落地后再掉会重新武装');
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

test('寻路：支撑通道更远处的水也拒绝挖掘（连通性而非只看隔一格）', () => {
  const require = createRequire(import.meta.url);
  const mcData = require('minecraft-data')('1.21.4');
  const waterId = mcData.blocksByName.water.id;
  const stoneId = mcData.blocksByName.stone.id;
  const airId = mcData.blocksByName.air.id;
  const world = new Map<string, string>();
  const key = (x: number, y: number, z: number): string => `${x},${y},${z}`;
  const set = (x: number, y: number, z: number, name: string): void => {
    world.set(key(x, y, z), name);
  };
  set(0, 64, 0, 'stone'); // 要挖的方块
  for (let x = 1; x <= 5; x += 1) {
    set(x, 64, 0, 'air'); // 支撑通道
    set(x, 63, 0, 'stone'); // 通道底（有支撑，水才会水平流）
  }
  set(6, 64, 0, 'water');
  let installed: unknown = null;
  const bot = {
    version: '1.21.4',
    registry: mcData,
    entity: { position: { x: 0, y: 64, z: 0 } },
    pathfinder: {
      setMovements: (value: unknown) => {
        installed = value;
      },
      thinkTimeout: 0,
      searchRadius: 0,
    },
    collectBlock: {},
    blockAt: (pos: { x: number; y: number; z: number }) => {
      const name = world.get(key(pos.x, pos.y, pos.z)) ?? 'air';
      const type = name === 'water' ? waterId : name === 'stone' ? stoneId : airId;
      return { name, type, boundingBox: name === 'stone' ? 'block' : 'empty', shapes: [], position: pos };
    },
  };
  assert.equal(navigatorFor(bot as any).ensureMovements(), true, 'Movements 应该装好');
  const stone = { type: stoneId, position: { x: 0, y: 64, z: 0 }, boundingBox: 'block', shapes: [] };
  const reach = installed as { safeToBreak: (block: unknown) => boolean };
  assert.ok(reach != null, 'Movements 已安装');
  assert.equal(reach.safeToBreak(stone), false, '六格通道尽头的水也会流向挖开的格');
  set(6, 64, 0, 'air');
  assert.equal(reach.safeToBreak(stone), true, '水没了就能挖');
});

test('寻路：两格内的间接流动也会拒绝挖掘', () => {
  const require = createRequire(import.meta.url);
  const mcData = require('minecraft-data')('1.21.4');
  const waterId = mcData.blocksByName.water.id;
  const stoneId = mcData.blocksByName.stone.id;
  const airId = mcData.blocksByName.air.id;
  const world = new Map<string, string>();
  const key = (x: number, y: number, z: number): string => `${x},${y},${z}`;
  const set = (x: number, y: number, z: number, name: string): void => {
    world.set(key(x, y, z), name);
  };
  set(0, 64, 0, 'stone'); // 要挖的方块
  set(1, 64, 0, 'air'); // 中间格：可流通
  set(1, 63, 0, 'stone'); // 中间格的底（有支撑，水才会水平流）
  set(2, 64, 0, 'water'); // 隔一格的液体
  let installed: unknown = null;
  const bot = {
    version: '1.21.4',
    registry: mcData,
    entity: { position: { x: 0, y: 64, z: 0 } },
    pathfinder: {
      setMovements: (value: unknown) => {
        installed = value;
      },
      thinkTimeout: 0,
      searchRadius: 0,
    },
    collectBlock: {},
    blockAt: (pos: { x: number; y: number; z: number }) => {
      const name = world.get(key(pos.x, pos.y, pos.z)) ?? 'air';
      const type = name === 'water' ? waterId : name === 'stone' ? stoneId : airId;
      return { name, type, boundingBox: name === 'stone' ? 'block' : 'empty', shapes: [], position: pos };
    },
  };
  const nav = navigatorFor(bot as any);
  assert.equal(nav.ensureMovements(), true, 'Movements 应该装好');
  const stone = { type: stoneId, position: { x: 0, y: 64, z: 0 }, boundingBox: 'block', shapes: [] };
  const reach = installed as { safeToBreak: (block: unknown) => boolean };
  assert.equal(reach.safeToBreak(stone), false, '隔一格有水，不能挖');
  set(2, 64, 0, 'air');
  assert.equal(reach.safeToBreak(stone), true, '水没了就能挖');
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
  const { raw } = wired({ onGuard: (note) => notes.push(note) });
  raw.fire('spawn'); // 出生装守卫
  raw.bot.blockAt = () => ({ name: 'water', position: { x: 5, y: 64, z: 0 }, boundingBox: 'empty' });
  await assert.rejects(() => raw.bot.pathfinder.goto({ x: 5, y: 64, z: 0 }), /液体/);
  assert.ok(
    notes.some((n) => n.guard === 'goto-liquid'),
    'goto 目标是液体 → goto-liquid',
  );
  assert.ok(
    notes.some((n) => n.detail.includes('(5, 64, 0)')),
    '记录带目标坐标',
  );
});

test('goTo：分段中转点落在水里不按“目的地不能在水里”拒绝', async () => {
  const notes: Array<{ guard: string; detail: string }> = [];
  const { raw, body } = wired({ onGuard: (note) => notes.push(note) });
  const goals: Array<{ x: number; y: number; z: number; allowWaypoint: boolean }> = [];
  raw.bot.pathfinder.goto = async (
    goal: { x: number; y: number; z: number },
    options?: { allowLiquidWaypoint?: boolean },
  ) => {
    goals.push({ x: goal.x, y: goal.y, z: goal.z, allowWaypoint: options?.allowLiquidWaypoint === true });
    raw.bot.entity.position = { x: goal.x, y: goal.y, z: goal.z };
  };
  raw.bot.blockAt = (position: { x: number; y: number; z: number }) => ({
    name: position.x === 24 && position.y === 64 && position.z === 0 ? 'water' : 'air',
    position,
    boundingBox: 'empty',
  });
  raw.fire('spawn');

  const result = await body.execute(
    'goTo',
    { x: 100, y: 64, z: 0 },
    { signal: new AbortController().signal, checkpoint: () => {} },
  );

  assert.ok(goals.length > 1, '长距离应该分段推进');
  const middle = goals.find((goal) => goal.x === 24 && goal.y === 64 && goal.z === 0);
  assert.ok(middle, '第一段中转点应该走到 (24,64,0)');
  assert.equal(middle.allowWaypoint, true, '中转点要明确按“路途中转点”放行');
  assert.match(result.text, /目标/);
  assert.equal(notes.filter((note) => note.guard === 'goto-liquid').length, 0);
  body.close();
});

test('goTo：最终目的地在液体里，即使人已在水里也拒绝', async () => {
  const notes: Array<{ guard: string; detail: string }> = [];
  const { raw, body } = wired({ onGuard: (note) => notes.push(note) });
  const goals: unknown[] = [];
  raw.bot.pathfinder.goto = async (goal: unknown) => {
    goals.push(goal);
  };
  raw.bot.blockAt = (position: { x: number; y: number; z: number }) => ({
    name: 'water',
    position,
    boundingBox: 'empty',
  });
  raw.fire('spawn');

  const result = await body.execute(
    'goTo',
    { x: 5, y: 64, z: 0 },
    { signal: new AbortController().signal, checkpoint: () => {} },
  );

  assert.equal(goals.length, 0, '最终目的地在液体里不能发起寻路');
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
  raw.bot.pathfinder.goto = async () => {
    throw new Error('NoPath');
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

test('战斗点检：攻击过程中血量骤降，不等当前目标死就转入撤退', async () => {
  const { raw, body, events } = wired();
  raw.bot.entities['7'] = { id: 7, name: 'zombie', position: makePos(3, 64, 0), health: 20 };
  raw.bot.swordpvp = { attack: async () => {}, stop: () => {} };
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
  raw.bot.swordpvp = { attack: async () => {}, stop: () => {} };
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
