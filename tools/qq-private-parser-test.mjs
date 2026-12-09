import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { parseChatEvent, XingTuanWorld } from '../src/world.ts';
import { XINGTUAN_DEFAULTS } from '../src/config.ts';

const ownerId = '100000001';
const otherId = '200000002';
const address = `private:${ownerId}`;
const timestamp = '2026-11-30T12:34:56.000+08:00';

function aggregate(body, id = ownerId, name = '合成人物', time = timestamp) {
  return `【QQ私聊 ${time}】${name}(QQ:${id})：${body}`;
}

function event(text, extra = {}) {
  return {
    cursor: 1, type: 'qq.message', source: 'qq', origin: 'external', ts: new Date().toISOString(),
    senderKey: address, text, meta: { conv: address, user: ownerId, sender: '对话' }, ...extra,
  };
}

test('宿主聚合私聊单条格式能解析身份、会话与消息ID正文', () => {
  assert.deepEqual(parseChatEvent(event(aggregate('#-123 请记住部署目录。')), ownerId), {
    chatName: '私聊', chatAddr: address, personName: '合成人物', personId: ownerId, body: '#-123 请记住部署目录。',
  });
});

test('同一私聊聚合支持多条、昵称变化及消息正文内真实换行', () => {
  const firstBody = '#-123 第一行\n第二行\n\n第四行';
  const secondBody = '#-124 后续消息\n还有一行';
  const text = `${aggregate(firstBody)}\n${aggregate(secondBody, ownerId, '更新昵称', '12:35:00')}`;
  const parsed = parseChatEvent(event(text), ownerId);
  assert.equal(parsed.chatAddr, address);
  assert.equal(parsed.personId, ownerId);
  assert.equal(parsed.personName, '合成人物');
  assert.equal(parsed.body, `${firstBody}\n${secondBody}`);
});

test('正文里的会话地址或QQ标记不会覆盖聚合头身份', () => {
  const body = `示例地址 [private:${otherId}]；另一条说明(QQ:${otherId})：仅为正文。`;
  const parsed = parseChatEvent(event(aggregate(body)), ownerId);
  assert.equal(parsed.chatAddr, address);
  assert.equal(parsed.personId, ownerId);
  assert.equal(parsed.body, body);
});

test('聚合中混入不同私聊、群聊或无法解析的新消息头则拒绝', () => {
  for (const next of [
    aggregate('另一位用户的内容', otherId),
    `【QQ群 合成群（群号 300000003） 12:35】群友(QQ:${otherId})：群内容`,
    `【QQ私聊 12:35 [旧格式](QQ:${otherId})】：旧格式内容`,
    '【QQ私聊 12:35】缺少身份的消息内容',
  ]) {
    assert.equal(parseChatEvent(event(`${aggregate('首条消息')}\n${next}`), ownerId), null);
  }
});

test('旧版私聊和群聊格式保持兼容', () => {
  for (const text of [
    `【QQ私聊 12:34 合成人物(QQ:${ownerId})】[${address}] #-123 部署目录`,
    `【QQ私聊 12:34 [合成人物](QQ:${ownerId})】：#-123 部署目录`,
    `#-123 [私聊 12:34] [合成人物](${ownerId}): 部署目录`,
  ]) {
    const parsed = parseChatEvent(event(text), ownerId);
    assert.equal(parsed.chatAddr, address);
    assert.equal(parsed.personId, ownerId);
    assert.match(parsed.body, /部署目录/);
  }
  const group = parseChatEvent(event(`【QQ群 合成群（群号 300000003） 12:35】群友(QQ:${otherId})：群内容`), ownerId);
  assert.equal(group.chatAddr, 'group:300000003');
  assert.equal(group.personId, otherId);
});

test('真实会话读取计划接受宿主聚合私聊且拒绝跨人或元数据矛盾', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'xingtuan-qq-parser-'));
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = directory;
  cfg.memory.ownerId = ownerId;
  const world = new XingTuanWorld({ cfg, secret: () => '' });
  let current = event(`${aggregate('第一条内容')}\n${aggregate('第二条内容')}`);
  world.host = { store: { latestCursor: () => current.cursor, range: () => [current] } };
  try {
    const plan = world.sourceReadPlan('查看原文');
    assert.equal(plan.ok, true);
    assert.equal(plan.chat, address);
    assert.equal(plan.context[0].text, '第一条内容\n第二条内容');
    assert.equal(world.ownerToolPlan().ok, true);
    current = event(`${aggregate('第一条内容')}\n${aggregate('他人内容', otherId)}`);
    assert.equal(world.sourceReadPlan('查看原文').ok, false);
    assert.equal(world.ownerToolPlan().ok, false);
    current = event(aggregate('内容'), { meta: { conv: `private:${otherId}`, user: otherId } });
    assert.equal(world.sourceReadPlan('查看原文').ok, false);
    assert.equal(world.ownerToolPlan().ok, false);
  } finally {
    await world.stop();
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    assert.ok(basename(directory).startsWith('xingtuan-qq-parser-'));
    rmSync(directory, { recursive: true, force: true });
  }
});
