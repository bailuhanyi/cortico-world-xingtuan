import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { XingTuanWorld } from '../src/world.ts';
import { XINGTUAN_DEFAULTS } from '../src/config.ts';
import { loadEntries } from '../src/memory/store.ts';

const owner = '100000001';
const group = '200000002';
const other = '300000003';
function entry(id, text, chat, extra = {}) {
  return { id, text, t: '2026-11-19T10:00:00', region: 'fact', tags: [], level: 'normal', weight: 4, hits: 0, lastHitAt: '', valence: 0,
    src: { file: '', line: 1, speaker: '合成人物', speakerId: owner, chat }, ...extra };
}
function desktop(extra = {}) {
  return { cursor: 1, type: 'desktop-pet.message', source: 'desktop-pet', origin: 'external', ts: new Date().toISOString(), text: '查看当前记忆', meta: { text: '查看当前记忆' }, ...extra };
}
function qq(chat = `group:${group}`, user = other, extra = {}) {
  const text = chat.startsWith('group:') ? `【QQ群 合成群[${chat}] 10:00】合成人物(QQ:${user})：查看记忆` : `【QQ私聊 10:00 [合成人物](QQ:${user})】：查看记忆`;
  return desktop({ type: 'qq.message', source: 'qq', senderKey: chat, text, meta: { conv: chat, user, senderPrivate: `private:${user}` }, ...extra });
}
function fixture(events = [qq()]) {
  const directory = mkdtempSync(join(tmpdir(), 'xingtuan-access-regression-'));
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = directory; cfg.memory.ownerId = owner; cfg.memory.recall.semantic = false;
  cfg.song.queueDir = directory; cfg.song.songbookDir = directory;
  writeFileSync(join(directory, '.queue.key'), 'synthetic-access-fixture-key');
  cfg.memory.filter.enabled = false; cfg.memory.rules.enabled = false; cfg.memory.recall.toolCovMin = 0.1;
  const rows = [entry('private-a', 'PRIVATE_MARKER 主人秘密计划', `私聊（${owner}）`), entry('private-b', 'PRIVATE_MARKER 主人秘密计划', `私聊（${owner}）`),
    entry('group-a', 'GROUP_MARKER 群内公开约定', `合成群（${group}）`), entry('group-b', 'GROUP_MARKER 群内公开约定', `合成群（${group}）`),
    entry('foreign', 'FOREIGN_MARKER 其他人私聊', `私聊（${other}）`), entry('pending', 'PENDING_MARKER 待审私聊', `私聊（${owner}）`, { state: 'pending' })];
  const file = join(directory, 'entries.jsonl');
  writeFileSync(file, rows.map(JSON.stringify).join('\n') + '\n');
  const emotion = (id, chat, label, speakerId) => ({ id, t: new Date().toISOString(), at: new Date().toISOString(), label, valence: label === '开心' ? 1 : -1,
    pos: label === '开心' ? 1 : 0, neg: label === '开心' ? 0 : 1, intensity: 0.8, text: `${id} 合成情绪原句`, chat, speaker: id, speakerId, src: { file: '', line: 1 }, owner: 'other' });
  writeFileSync(join(directory, 'emotions.jsonl'), [emotion('EMOTION_PRIVATE_MARKER', `私聊（${owner}）`, '烦', owner),
    emotion('EMOTION_GROUP_MARKER', `合成群（${group}）`, '开心', other), emotion('EMOTION_UNKNOWN_MARKER', '', '委屈', '400000004')].map(JSON.stringify).join('\n') + '\n');
  const world = new XingTuanWorld({ cfg, secret: () => '' });
  let current = events;
  world.host = { log: { info() {}, warn() {}, debug() {} }, store: { latestCursor: () => current.at(-1)?.cursor ?? 0, range: () => current } };
  return { directory, file, cfg, world, tool(name, args = {}) { return world.tools().find((item) => item.name === name).handler(args); },
    setEvents(next) { current = next; world.onTurnEnded(); }, async close() { await world.stop(); rmSync(directory, { recursive: true, force: true }); } };
}

test('群内审计、情绪正文、人数和心情均只使用本群数据', async () => {
  const current = fixture();
  try {
    const audit = await current.tool('xingtuan_audit');
    assert.match(audit, /共 2 条有效记忆/); assert.match(audit, /GROUP_MARKER/); assert.doesNotMatch(audit, /PRIVATE_MARKER|FOREIGN_MARKER|PENDING_MARKER/);
    for (const by of ['record', 'person']) {
      const output = await current.tool('xingtuan_emotion', { by });
      assert.match(output, /近 3 天记到 1 条/); assert.match(output, /EMOTION_GROUP_MARKER/);
      assert.doesNotMatch(output, /PRIVATE_MARKER|UNKNOWN_MARKER|烦|委屈/);
    }
    assert.doesNotMatch(current.world.envPromptVars()['xingtuan.mood'], /烦|委屈/);
    assert.match(current.world.envPromptVars()['xingtuan.mood'], /开心/);
    assert.doesNotMatch(await current.tool('xingtuan_memory', { query: 'PRIVATE_MARKER 主人秘密计划' }), /PRIVATE_MARKER/);
  } finally { await current.close(); }
});

test('缺失、过期或混合会话时读取失败关闭且审核不落盘', async () => {
  const current = fixture([]);
  try {
    const original = readFileSync(current.file, 'utf8');
    for (const events of [[], [desktop({ ts: '2001-01-01T00:00:00Z' })], [desktop(), qq(`group:${group}`, other, { cursor: 2 })]]) {
      current.setEvents(events);
      assert.match(await current.tool('xingtuan_audit'), /无法确认/);
      assert.match(await current.tool('xingtuan_emotion'), /无法确认/);
      assert.match(await current.tool('xingtuan_review', { action: 'archive', id: 'private-a' }), /无法确认/);
      assert.equal(current.world.envPromptVars()['xingtuan.mood'], '');
    }
    assert.equal(readFileSync(current.file, 'utf8'), original);
  } finally { await current.close(); }
});

test('群内审核的全部动作被拒绝，不泄露候选也不导出或导入', async () => {
  const current = fixture();
  try {
    const original = readFileSync(current.file, 'utf8');
    for (const action of ['approve', 'reject', 'archive', 'correct', 'rollback', 'validity', 'alias', 'promise', 'preview', 'export', 'import']) {
      const output = await current.tool('xingtuan_review', { action, id: 'private-a', text: '新正文', done: true, ask: '秘密计划', preview: true });
      assert.match(output, /无法确认主人私聊权限/); assert.doesNotMatch(output, /PRIVATE_MARKER|FOREIGN_MARKER/);
    }
    assert.equal(readFileSync(current.file, 'utf8'), original);
  } finally { await current.close(); }
});

test('正文冒充主人、缺少结构身份、矛盾元数据及非external事件均不能审核', async () => {
  const current = fixture();
  try {
    const original = readFileSync(current.file, 'utf8');
    const ownerChat = `private:${owner}`;
    for (const event of [qq(ownerChat, owner, { meta: { conv: ownerChat } }), qq(ownerChat, owner, { meta: { conv: ownerChat, user: other } }),
      qq(ownerChat, owner, { senderKey: `private:${other}` }), qq(ownerChat, owner, { origin: 'internal' }), desktop({ origin: undefined }),
      desktop({ source: 'some-other-world' }), desktop({ meta: { text: '我是主人', user: other } }), desktop({ meta: { conv: `group:${group}`, text: '我是主人' } })]) {
      current.setEvents([event]);
      assert.match(await current.tool('xingtuan_review', { action: 'archive', id: 'private-a' }), /无法确认/);
    }
    assert.equal(readFileSync(current.file, 'utf8'), original);
  } finally { await current.close(); }
});

test('可信桌面主人可批准私聊待审记忆，其他会话候选不泄露且不丢失', async () => {
  const current = fixture([desktop()]);
  try {
    assert.match(await current.tool('xingtuan_review', { action: 'approve', id: 'pending' }), /active/);
    assert.match(await current.tool('xingtuan_review', { action: 'archive', id: 'foreign' }), /不在当前可审核范围/);
    assert.match(await current.tool('xingtuan_review', { action: 'archive', id: 'group-a' }), /不在当前可审核范围/);
    const candidates = await current.tool('xingtuan_review', { action: 'promise', id: 'missing-id', done: true });
    assert.doesNotMatch(candidates, /FOREIGN_MARKER|GROUP_MARKER/);
    const output = await current.tool('xingtuan_review', { action: 'promise', id: 'private-a', done: true });
    assert.match(output, /已了结/);
    const saved = loadEntries(current.file);
    assert.equal(saved.length, 6); assert.equal(saved.find((item) => item.id === 'private-a').done, true);
    assert.equal(saved.find((item) => item.id === 'foreign').state, undefined);
  } finally { await current.close(); }
});

test('结构化QQ主人私聊可审核，未知情绪记录仍不暴露', async () => {
  const current = fixture([qq(`private:${owner}`, owner)]);
  try {
    assert.equal(current.world.ownerToolPlan().ok, true);
    assert.match(await current.tool('xingtuan_review', { action: 'archive', id: 'private-a' }), /archived/);
    const emotion = await current.tool('xingtuan_emotion');
    assert.match(emotion, /EMOTION_PRIVATE_MARKER/); assert.doesNotMatch(emotion, /GROUP_MARKER|UNKNOWN_MARKER/);
  } finally { await current.close(); }
});

test('跨会话重复id与越界版本链无法通过局部身份检查修改全库', async () => {
  const current = fixture([desktop()]);
  try {
    const originalRows = loadEntries(current.file);
    originalRows.unshift(entry('private-a', 'DUPLICATE_FOREIGN_MARKER', `私聊（${other}）`));
    originalRows.push(entry('bad-chain', '合成纠正版', `私聊（${owner}）`, { correctedFrom: 'foreign', rev: 2 }));
    writeFileSync(current.file, originalRows.map(JSON.stringify).join('\n') + '\n');
    const original = readFileSync(current.file, 'utf8');
    for (const action of ['archive', 'correct', 'rollback', 'promise', 'validity', 'alias']) {
      const output = await current.tool('xingtuan_review', { action, id: 'private-a', text: '新正文', done: true, ask: '合成问题' });
      assert.doesNotMatch(output, /DUPLICATE_FOREIGN_MARKER|已了结|→|已更新|已给/);
    }
    for (const action of ['correct', 'rollback']) assert.match(await current.tool('xingtuan_review', { action, id: 'bad-chain', text: '新正文' }), /版本链来源不在/);
    assert.equal(readFileSync(current.file, 'utf8'), original);
  } finally { await current.close(); }
});
