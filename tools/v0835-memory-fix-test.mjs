import { test } from 'node:test';
import assert from 'node:assert/strict';
import { XINGTUAN_DEFAULTS } from '../src/config.ts';
import { parseChatEvent, XingTuanWorld } from '../src/world.ts';

process.env.TZ = 'Asia/Shanghai';

const owner = '100000001';
const ownerChat = `private:${owner}`;
const stamp = '2026-12-06T23:25:46.000+08:00';

function qqEvent(text, overrides = {}) {
  return { cursor: 1, type: 'qq.message', source: 'qq', origin: 'external', ts: stamp,
    senderKey: ownerChat, text, ...overrides };
}

function worldFor(events, pushed = []) {
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.ownerId = owner;
  cfg.memory.dir = '';
  const world = new XingTuanWorld({ cfg, secret: () => '' });
  world.host = {
    log: { warn(message) { assert.fail(message); } },
    store: { latestCursor: () => events.at(-1).cursor, range: () => events },
    pushEvent: async (event) => { pushed.push(event); },
  };
  return world;
}

test('私聊头部剥离 ISO 时间戳并保留空昵称', () => {
  for (const time of [stamp, '2026-12-06T23:25:46Z', '2026-12-06T23:25:46.000+', '23:25', '23:25:46']) {
    const event = qqEvent(`【QQ私聊 ${time} [       ](QQ:${owner})】：正文`);
    assert.deepEqual(parseChatEvent(event, owner), {
      chatName: '私聊', chatAddr: ownerChat, personName: '', personId: owner, body: '正文',
    });
  }
});

test('群聊的群名和昵称分别剥离头部时间戳', () => {
  const event = qqEvent(`【QQ群 ${stamp} 鱼群[group:123]】${stamp} 昵称(QQ:456)：正文`);
  assert.deepEqual(parseChatEvent(event, owner), {
    chatName: '鱼群', chatAddr: 'group:123', personName: '昵称', personId: '456', body: '正文',
  });
});

test('多行私聊回退格式清理时间戳和昵称括号，并保留正文换行', () => {
  const event = qqEvent(`【QQ私聊 ${stamp}】2026-12-06T23:25:46.000+ [昵称](QQ:${owner})：首条\n续行\n`
    + `【QQ私聊 23:26】23:26:00 [更新昵称](QQ:${owner})：次条`);
  assert.deepEqual(parseChatEvent(event, owner), {
    chatName: '私聊', chatAddr: ownerChat, personName: '昵称', personId: owner, body: '首条\n续行\n次条',
  });
});

test('近期对话按解析或元数据身份显示主人，并以本地时钟回想', async (context) => {
  const earlier = qqEvent(`【QQ私聊 ${stamp} [       ](QQ:${owner})】：蓝色`);
  const current = qqEvent(`【QQ私聊 ${stamp} [昵称](QQ:${owner})】：刚才呢`, {
    cursor: 2, ts: '2026-12-06T23:26:00+08:00',
  });
  context.mock.method(Date, 'now', () => Date.parse(current.ts));
  const pushed = [];
  const world = worldFor([earlier, current], pushed);
  assert.equal(world.recentDialogueMessage(earlier)?.speaker, '主人');
  const groupEvent = qqEvent('【QQ群 测试群[group:123]】群友(QQ:456)：正文', { senderKey: 'group:123' });
  assert.equal(world.recentDialogueMessage(groupEvent)?.speaker, '群友');
  assert.equal(world.recentDialogueMessage({ ...groupEvent, meta: { user: Number(owner) } })?.speaker, '主人');
  const chat = world.refreshRecentDialogue([earlier, current]);
  assert.equal(chat, ownerChat);
  await world.recallRecentDialogue(current, chat);
  assert.equal(pushed.length, 1);
  assert.match(pushed[0].text, /^- 23:25:46 主人：蓝色（事件 #1）$/m);
  assert.doesNotMatch(pushed[0].text, /15:25:46/);
});

test('同一私聊的常驻前三槽优先安放两条有信息量的事件', (context) => {
  context.mock.method(Date, 'now', () => Date.parse(stamp));
  const world = worldFor([qqEvent(`【QQ私聊 ${stamp} [昵称](QQ:${owner})】：继续聊今天的事`)]);
  const entry = (id, text, weight, filterWhy, line) => ({
    id, text, t: stamp, weight, filterWhy, region: 'fact', level: 'normal', tags: [], valence: 0, hits: 0,
    src: { file: 'fixture.md', line, speaker: '主人', speakerId: owner, chat: `私聊（${owner}）` },
  });
  const entries = [
    entry('chat-first', '宝宝你在做事吗', 8, '主人,极短', 1),
    entry('chat-second', '我要重启一下', 8, '主人,极短', 2),
    entry('event-first', '今天下午完成了旧服务器的数据备份，并核对了校验和。', 2.5, '主人', 3),
    entry('event-second', '这周的项目评审确定在周五下午，我已经准备好了演示文档。', 2.5, '主人', 4),
  ];
  context.mock.method(world, 'memoryEntries', () => entries);
  const block = world.memoryEnvBlock();
  const ids = [...block.matchAll(/^- .* \[([^\]]+)\]$/gm)].map((match) => match[1]);
  assert.equal(ids.length, 3);
  assert.deepEqual(ids.slice(0, 2).sort(), ['event-first', 'event-second']);
  assert.match(ids[2], /^chat-(first|second)$/);
});
