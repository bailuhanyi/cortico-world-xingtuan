import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { XingTuanWorld } from '../src/world.ts';
import { XINGTUAN_DEFAULTS } from '../src/config.ts';
import { MEMORY_LIMITS } from '../src/memory/budget.ts';

const owner = '100000001';
const ownerChat = `private:${owner}`;

function message(cursor, text, chat = ownerChat, at = Date.now(), extra = {}) {
  const user = chat.startsWith('private:') ? chat.slice(8) : owner;
  return { cursor, type: 'qq.message', source: 'qq', origin: 'external', ts: new Date(at).toISOString(), senderKey: chat,
    text: chat.startsWith('group:') ? `【QQ群 测试群[${chat}] 10:00】测试者(QQ:${user})：${text}`
      : `【QQ私聊 10:00 [测试者](QQ:${user})】：${text}`,
    meta: { conv: chat, user }, ...extra };
}

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'xingtuan-letta-buffer-'));
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = directory;
  cfg.memory.ownerId = owner;
  cfg.memory.recall.semantic = false;
  cfg.memory.recall.maxMs = 10000;
  cfg.memory.rules.enabled = false;
  cfg.emotion.enabled = false;
  cfg.song.queueDir = directory;
  cfg.song.songbookDir = directory;
  const world = new XingTuanWorld({ cfg, secret: () => '' });
  let events = [];
  const pushed = [];
  world.host = { log: { info() {}, warn() {}, debug() {} },
    store: { latestCursor: () => events.at(-1)?.cursor ?? 0,
      range: ({ fromCursor, limit }) => events.filter((event) => event.cursor >= fromCursor).slice(0, limit) },
    pushEvent: async (event) => { pushed.push(event); } };
  return { world, cfg, directory, pushed, setEvents(next) { events = next; },
    async tick(next) { events = next; await world.autoRecallTick(); },
    async close() {
      await world.stop();
      assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
      assert.ok(basename(directory).startsWith('xingtuan-letta-buffer-'));
      rmSync(directory, { recursive: true, force: true });
    } };
}

test('短句实时入缓冲并按事件去重，无需抽取或写入事实库', async () => {
  const current = fixture();
  try {
    const event = message(1, '蓝色');
    await current.tick([event]);
    await current.tick([event]);
    assert.equal(current.world.recentDialogue.length, 1);
    assert.equal(current.world.recentDialogue[0].text, '蓝色');
    assert.equal(current.world.recentDialogue[0].chat, ownerChat);
    assert.equal(current.pushed.length, 0);
    assert.equal(existsSync(join(current.directory, 'entries.jsonl')), false);
    current.world.onTurnEnded();
    current.world.onHandoffEnded();
    assert.equal(current.world.recentDialogue.length, 1);
    await current.world.stop();
    assert.equal(current.world.recentDialogue.length, 0);
  } finally { await current.close(); }
});

test('冷却期间整批消息仍捕获，空轮也清理一小时到期片段', async (context) => {
  const current = fixture();
  const now = Date.now();
  context.mock.method(Date, 'now', () => now);
  try {
    current.world.lastAutoRecallAt = now;
    await current.tick([message(1, '蓝色'), message(2, '周五'), message(3, '南门')]);
    assert.deepEqual(current.world.recentDialogue.map((entry) => entry.text), ['南门', '周五', '蓝色']);
    assert.equal(current.pushed.length, 0);
    Date.now.mock.mockImplementation(() => now + 3600000);
    await current.tick([]);
    assert.equal(current.world.recentDialogue.length, 0);
  } finally { await current.close(); }
});

test('只捕获有确定会话和有效时间的外部正文，矛盾身份及附件不进入缓冲', async () => {
  const current = fixture();
  try {
    const base = message(1, '有效短句');
    await current.tick([
      { ...base, cursor: 1, origin: 'internal' },
      { ...base, cursor: 2, origin: undefined },
      { ...base, cursor: 3, contextDelivery: 'archive-only' },
      { ...base, cursor: 4, ts: 'invalid' },
      { ...base, cursor: 5, ts: new Date(Date.now() + 3600000).toISOString() },
      { ...base, cursor: 6, ts: new Date(Date.now() - 3600001).toISOString() },
      { ...base, cursor: 7, meta: { conv: 'private:200000002' } },
      { ...base, cursor: 8, meta: { conv: {} } },
      { ...base, cursor: 9, senderKey: 'group:200000002' },
      { ...base, cursor: 10, type: 'xingtuan.memory.recall' },
      message(11, '[图片abc][表情包xyz][blob:123]'),
      message(12, 'https://example.test/a'),
      message(13, '？！'),
      { cursor: 14, type: 'qq.message', source: 'qq', origin: 'external', ts: base.ts, text: '没有会话' },
      message(15, '周五'),
    ]);
    assert.deepEqual(current.world.recentDialogue.map((entry) => entry.text), ['周五']);
    assert.equal(current.pushed.length, 0);
  } finally { await current.close(); }
});

test('空事实库也能衔接刚说过的短句，当前消息自身不作为回声注入', async () => {
  const current = fixture();
  try {
    await current.tick([message(1, '蓝色'), message(2, '刚才呢')]);
    assert.equal(current.pushed.length, 1);
    const recall = current.pushed[0];
    assert.equal(recall.type, 'xingtuan.memory.recall');
    assert.equal(recall.contextDelivery, 'deliver');
    assert.equal(recall.ephemeral, true);
    assert.equal(recall.meta.chat, ownerChat);
    assert.deepEqual(recall.meta.entryIds, []);
    assert.deepEqual(recall.meta.eventRefs, ['coo:cursor:1']);
    assert.match(recall.text, /原话片段，未作事实核验/);
    assert.match(recall.text, /蓝色/);
    assert.doesNotMatch(recall.text, /刚才呢/);
    assert.ok(recall.text.length <= MEMORY_LIMITS.autoBlock);
  } finally { await current.close(); }
});

test('普通相关查询在事实检索无命中时低阻力补充，无关话题不补充', async () => {
  const current = fixture();
  try {
    await current.tick([message(1, '蓝色'), message(2, '蓝色')]);
    assert.equal(current.pushed.length, 0);
    await current.tick([message(3, '蓝色方案现在怎么样了')]);
    assert.equal(current.pushed.length, 1);
    assert.match(current.pushed[0].text, /蓝色/);
    current.world.lastAutoRecallAt = 0;
    await current.tick([message(4, '明天去超市买牛奶')]);
    assert.equal(current.pushed.length, 1);
  } finally { await current.close(); }
});

test('事实库非空但覆盖度与质量闸无命中时仍可补充短时原话', async () => {
  const current = fixture();
  try {
    writeFileSync(join(current.directory, 'entries.jsonl'), JSON.stringify({ id: 'unrelated', text: '明天去超市购买牛奶和面包。',
      t: new Date(Date.now() - 86400000).toISOString(), region: 'fact', tags: [], level: 'normal', weight: 4, hits: 0, valence: 0,
      src: { file: 'test.md', line: 1, chat: `私聊（${owner}）`, speaker: '主人', speakerId: owner } }) + '\n');
    await current.tick([message(1, '蓝色'), message(2, '蓝色方案现在怎么样了')]);
    assert.equal(current.pushed.length, 1);
    assert.match(current.pushed[0].text, /本会话近期对话/);
    assert.doesNotMatch(current.pushed[0].text, /牛奶|面包/);
  } finally { await current.close(); }
});

test('私聊、群聊和相同数字的不同会话类型严格隔离，crossChat 也不放宽缓冲', async () => {
  for (const foreign of ['private:200000002', 'group:200000002', `group:${owner}`]) {
    const current = fixture();
    try {
      current.cfg.memory.recall.crossChat = true;
      await current.tick([message(1, 'SECRET_A 南门集合')]);
      await current.tick([message(2, '刚才说的是什么', foreign)]);
      assert.equal(current.pushed.length, 0, foreign);
      current.world.lastAutoRecallAt = 0;
      await current.tick([message(3, '刚才说的是什么')]);
      assert.equal(current.pushed.length, 1);
      assert.equal(current.pushed[0].meta.chat, ownerChat);
      assert.match(current.pushed[0].text, /SECRET_A/);
    } finally { await current.close(); }
  }
});

test('群A工作记忆不进入群B；混合或不可解析的近期会话拒绝补充', async () => {
  const current = fixture();
  try {
    await current.tick([message(1, 'GROUP_A_SECRET 南门', 'group:200000002')]);
    await current.tick([message(2, '刚才呢', 'group:300000003')]);
    assert.equal(current.pushed.length, 0);
    await current.tick([message(3, '群B短句', 'group:300000003'), message(4, '刚才呢', 'group:200000002')]);
    assert.equal(current.pushed.length, 0);
    await current.tick([{ ...message(5, '未知会话'), meta: {}, senderKey: '', text: '无法确认来源' },
      message(6, '刚才说的是什么', 'group:200000002')]);
    assert.equal(current.pushed.length, 0);
  } finally { await current.close(); }
});

test('结构化conv对象与桌面主人私聊可衔接，桌面矛盾conv或user不能捕获', async () => {
  const current = fixture();
  try {
    const desktop = (cursor, text, extra = {}) => ({ cursor, type: 'desktop-pet.message', source: 'desktop-pet', origin: 'external',
      ts: new Date().toISOString(), text, meta: { text }, ...extra });
    await current.tick([message(1, '蓝色', ownerChat, Date.now(), { meta: { conv: { kind: 'private', id: owner } } }), desktop(2, '刚才呢')]);
    assert.equal(current.pushed.length, 1);
    assert.equal(current.pushed[0].meta.chat, ownerChat);
    await current.tick([desktop(3, '不应捕获甲', { meta: { text: '不应捕获甲', conv: 'group:200000002' } }),
      desktop(4, '不应捕获乙', { meta: { text: '不应捕获乙', user: '200000002' } })]);
    assert.ok(current.world.recentDialogue.every((entry) => !entry.text.includes('不应捕获')));
  } finally { await current.close(); }
});

test('启动时可补充store中最近一小时的原话，未来cursor和过期原话不提前注入', async () => {
  const current = fixture();
  try {
    current.world.watchCursor = 2;
    await current.tick([message(1, 'EXPIRED_SECRET', ownerChat, Date.now() - 3600001),
      message(2, 'RECENT_SECRET 南门', ownerChat, Date.now() - 50 * 60000), message(3, '刚才呢'), message(4, 'FUTURE_SECRET 蓝门')]);
    assert.equal(current.pushed.length, 1);
    assert.match(current.pushed[0].text, /RECENT_SECRET/);
    assert.doesNotMatch(current.pushed[0].text, /EXPIRED_SECRET|FUTURE_SECRET/);
  } finally { await current.close(); }
});

test('成功推送跨轮去重，交接后可重新补充；失败释放全部预占额度', async () => {
  const current = fixture();
  try {
    await current.tick([message(1, '蓝色'), message(2, '刚才呢')]);
    current.world.lastAutoRecallAt = 0;
    current.world.onTurnEnded();
    await current.tick([message(3, '刚才呢')]);
    assert.equal(current.pushed.length, 1);
    current.world.onHandoffEnded();
    await current.tick([message(4, '刚才呢')]);
    assert.equal(current.pushed.length, 2);
    current.world.lastAutoRecallAt = 0;
    current.world.onHandoffEnded();
    current.world.host.pushEvent = async () => { throw Error('expected delivery failure'); };
    await current.tick([message(5, '刚才呢')]);
    assert.equal(current.world.deliveryBudget.stats().autoUsed, 0);
    assert.equal(current.world.deliveryBudget.stats().seen, 0);
    current.world.host.pushEvent = async (event) => { current.pushed.push(event); };
    await current.tick([message(6, '刚才呢')]);
    assert.equal(current.pushed.length, 3);
  } finally { await current.close(); }
});

test('每会话轮数、总条数、正文和总字符预算均受限，优先保留最新消息', async () => {
  const current = fixture();
  try {
    const now = Date.now();
    const same = Array.from({ length: 30 }, (_, index) => message(index + 1, `第${index + 1}轮`, ownerChat, now - (30 - index) * 1000));
    current.world.lastAutoRecallAt = now;
    await current.tick(same);
    assert.equal(current.world.recentDialogue.length, 12);
    assert.equal(current.world.recentDialogue[0].text, '第30轮');
    assert.equal(current.world.recentDialogue.at(-1).text, '第19轮');
    const many = Array.from({ length: 180 }, (_, index) => message(index + 31,
      `最新第${index}轮${'内容😀'.repeat(100)}`, `group:${200000000 + index}`, now - (180 - index)));
    await current.tick(many);
    const entries = current.world.recentDialogue;
    assert.ok(entries.length <= 96);
    assert.ok(entries.every((entry) => entry.text.length <= 240 && !/[\uD800-\uDBFF]$/.test(entry.text)));
    assert.ok(entries.reduce((chars, entry) => chars + entry.text.length + entry.speaker.length + entry.chat.length + entry.id.length, 0) <= 12000);
    assert.ok(entries[0].text.startsWith('最新第179轮'));
    assert.ok(entries.every((entry) => entries.filter((candidate) => candidate.chat === entry.chat).length <= 12));
    current.world.recentDialogue = [];
    await current.tick(many.map((event, index) => message(index + 211, `短${index}`, `group:${300000000 + index}`, now)));
    assert.equal(current.world.recentDialogue.length, 96);
  } finally { await current.close(); }
});

test('补充注入同时遵守单块和跨上下文总预算，用尽后停止', async () => {
  const current = fixture();
  try {
    current.world.deliveryBudget.commitAuto(ownerChat, [], '字'.repeat(MEMORY_LIMITS.autoPerContext - 100));
    await current.tick([message(1, '短句'), message(2, '长'.repeat(240)), message(3, '刚才呢')]);
    assert.equal(current.pushed.length, 1);
    assert.ok(current.pushed[0].text.length <= 100);
    assert.match(current.pushed[0].text, /短句/);
    assert.doesNotMatch(current.pushed[0].text, /长长/);
    assert.ok(current.world.deliveryBudget.stats().autoUsed <= MEMORY_LIMITS.autoPerContext);
    const rest = MEMORY_LIMITS.autoPerContext - current.world.deliveryBudget.stats().autoUsed;
    current.world.deliveryBudget.commitAuto(ownerChat, [], '字'.repeat(rest));
    current.world.lastAutoRecallAt = 0;
    await current.tick([message(4, '新短句'), message(5, '刚才呢')]);
    assert.equal(current.pushed.length, 1);
    assert.equal(current.world.deliveryBudget.stats().autoUsed, MEMORY_LIMITS.autoPerContext);
  } finally { await current.close(); }
});

test('envPromptVars沿用原变量集合及常驻预算，缓冲不借环境变量跨会话泄露', async () => {
  const current = fixture();
  try {
    await current.tick([message(1, 'PRIVATE_BUFFER_SECRET')]);
    current.setEvents([message(2, '群里正在聊天', 'group:200000002')]);
    const vars = current.world.envPromptVars();
    assert.deepEqual(Object.keys(vars).sort(), ['xingtuan.song', 'xingtuan.mood', 'xingtuan.lastSong', 'xingtuan.memory'].sort());
    assert.ok(vars['xingtuan.memory'].length <= MEMORY_LIMITS.resident);
    assert.doesNotMatch(Object.values(vars).join('\n'), /PRIVATE_BUFFER_SECRET/);
    for (const setting of ['enabled', 'autoInject']) {
      current.cfg.memory.recall[setting] = false;
      await current.tick([message(3, '刚才呢')]);
      assert.equal(current.pushed.length, 0);
      current.cfg.memory.recall[setting] = true;
    }
  } finally { await current.close(); }
});
