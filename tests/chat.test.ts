/** 聊天判级：玩家消息统一 L3 唤醒；私聊标注来自结构化输入（去文本匹配 A 阶段）。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyChat } from '../src/core/chat.ts';

test('玩家说话：L3 唤醒、要求回一句', () => {
  const d = classifyChat({ username: 'Steve', message: '你在干什么', whisper: false });
  assert.equal(d.level, 3);
  assert.equal(d.expectReply, true);
  assert.match(d.text, /玩家 Steve 对你说：你在干什么/);
  assert.match(d.text, /先用一句文字回应（会自动进公聊）/);
  assert.doesNotMatch(d.text, /私聊/);
});

test('急停词也统一 L3：不再有聊天 L4 启发式', () => {
  const d = classifyChat({ username: 'Steve', message: '停！危险', whisper: false });
  assert.equal(d.level, 3);
  assert.equal(d.expectReply, true);
});

test('私聊：同样 L3，注明私聊（whisper 来自结构化 targetName，不匹配文本）', () => {
  const d = classifyChat({ username: 'Steve', message: '过来一下', whisper: true });
  assert.equal(d.level, 3);
  assert.match(d.text, /私聊/);
});

test('点名检测已删除：第三人称提到机器人不再带「点了你的名字」标注', () => {
  const d = classifyChat({ username: 'Steve', message: 'BaselineBot 好像卡在哪里了', whisper: false });
  assert.equal(d.level, 3);
  assert.doesNotMatch(d.text, /点了你的名字/);
});
