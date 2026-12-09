import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendEntries, contentKeyOf, entryContentKey, isActiveEntry, loadEntries, saveEntries } from '../src/memory/store.ts';
import { consolidate } from '../src/memory/consolidate.ts';
import { extractEntries } from '../src/memory/extract.ts';
import { XingTuanWorld } from '../src/world.ts';
import { XINGTUAN_DEFAULTS } from '../src/config.ts';

const fixedNow = Date.parse('2026-11-30T04:00:00Z');

function entry(id, extra = {}) {
  return {
    id, text: '我计划下周一去杭州参加技术会议。', t: '2026-11-30T03:00:00Z',
    region: 'fact', tags: ['部署'], level: 'normal', weight: 4, valence: 0,
    hits: 0, lastHitAt: '', state: 'active',
    src: { file: '2026-11-30/私聊（100000001）.md', line: 1, speaker: '主人', speakerId: '100000001', chat: 'private:100000001' },
    ...extra,
  };
}

function fixture(run) {
  const directory = mkdtempSync(join(tmpdir(), 'xingtuan-storage-regression-'));
  try {
    return run(join(directory, 'entries.jsonl'));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('精确和近似去重保留不同会话及不同说话人的独立事件', () => fixture((file) => {
  const first = entry('first');
  const otherChat = entry('other-chat', { src: { ...first.src, chat: 'private:200000002', speakerId: '200000002', speaker: '另一位用户' } });
  const otherPerson = entry('other-person', { src: { ...first.src, speakerId: '300000003', speaker: '同会话用户' } });
  const laterChat = { ...otherChat, id: 'later-chat', t: '2026-11-30T03:01:00Z' };
  appendEntries(file, [first]);
  assert.equal(appendEntries(file, [otherChat, otherPerson]).added, 2);
  const near = appendEntries(file, [laterChat]);
  assert.equal(near.addedEntries[0].dupOf, 'other-chat');
  assert.deepEqual(loadEntries(file).filter(isActiveEntry).map((row) => row.id), ['first', 'other-chat', 'other-person']);
}));

test('真实抽取的同秒同文不同说话人同批入库保留双方，重放不翻倍', () => fixture((file) => {
  const extracted = extractEntries([
    '- 11:00:00 **甲**(QQ:100000001)：#111 我计划下周一去杭州参加技术会议。',
    '- 11:00:00 **乙**(QQ:200000002)：#222 我计划下周一去杭州参加技术会议。',
  ].join('\n'), { date: '2026-11-30', chat: '合成群（300000003）', file: '2026-11-30/合成群（300000003）.md' });
  assert.equal(extracted.length, 2);
  assert.equal(extracted[0].id, extracted[1].id);
  const originalId = extracted[0].id;
  const first = appendEntries(file, extracted);
  assert.equal(first.added, 2);
  assert.equal(first.merged, 0);
  assert.equal(first.addedEntries[0].id, originalId);
  assert.notEqual(first.addedEntries[1].id, originalId);
  assert.deepEqual(first.addedEntries.filter(isActiveEntry).map((row) => row.src.speakerId), ['100000001', '200000002']);
  const ids = first.addedEntries.map((row) => row.id);
  assert.equal(appendEntries(file, [...extracted].reverse()).added, 0);
  assert.deepEqual(loadEntries(file).map((row) => row.id), ids);
  assert.deepEqual(extracted.map((row) => row.id), [originalId, originalId]);
}));

test('跨批同ID碰撞分配稳定后缀，并避开已被其他范围占用的候选ID', () => fixture((file) => {
  const first = entry('collision');
  const second = entry('collision', { src: { ...first.src, speakerId: '200000002' } });
  appendEntries(file, [first]);
  const added = appendEntries(file, [second]);
  assert.equal(added.added, 1);
  const initialCandidate = added.addedEntries[0].id;
  const blocker = entry(initialCandidate, { text: '这是独立的旧条目，需要保留原ID。', src: { ...first.src, chat: 'group:300000003' } });
  saveEntries(file, [first, blocker]);
  const retry = appendEntries(file, [second]);
  assert.equal(retry.added, 1);
  assert.notEqual(retry.addedEntries[0].id, initialCandidate);
  assert.equal(appendEntries(file, [second]).added, 0);
  const saved = loadEntries(file);
  assert.deepEqual(saved.slice(0, 2).map((row) => row.id), ['collision', initialCandidate]);
  assert.equal(saved.length, 3);
  assert.equal(new Set(saved.map((row) => row.id)).size, 3);
}));

test('同原始消息的ID碰撞不复制事件；缺少旧身份范围时保守保留旧行', () => fixture((file) => {
  const first = entry('same-event', { src: { ...entry('base').src, msgId: '111' } });
  const renamed = entry('same-event', { src: { ...first.src, speakerId: '200000002' } });
  appendEntries(file, [first]);
  assert.equal(appendEntries(file, [renamed]).added, 0);
  const legacy = entry('legacy', { src: { file: '', line: 1, speaker: '', chat: '' } });
  appendEntries(file, [legacy]);
  assert.equal(appendEntries(file, [entry('legacy', { src: { ...first.src, chat: 'group:300000003' } })]).added, 0);
  assert.equal(appendEntries(file, [{ ...legacy }]).added, 0);
  assert.deepEqual(loadEntries(file).map((row) => row.id), ['same-event', 'legacy']);
}));

test('跨会话不同时间的近似内容不会被现有私聊条目吞掉', () => fixture((file) => {
  const first = entry('first');
  const later = entry('later', { t: '2026-11-30T03:01:00Z', src: { ...first.src, chat: 'group:200000002' } });
  appendEntries(file, [first]);
  const added = appendEntries(file, [later]);
  assert.equal(added.merged, 0);
  assert.equal(isActiveEntry(added.addedEntries[0]), true);
}));

test('规范化同会话去重且保持旧内容指纹与原始 ID 稳定', () => fixture((file) => {
  const first = entry('legacy-id');
  appendEntries(file, [first]);
  const repeated = entry('changed-id', { src: { ...first.src, chat: '私聊（100000001）' } });
  assert.equal(appendEntries(file, [repeated]).added, 0);
  const saved = loadEntries(file)[0];
  assert.equal(saved.id, 'legacy-id');
  assert.equal(entryContentKey(saved), contentKeyOf(first.t, first.text));
}));

test('未知会话不跨文件合并，缺少说话人时不根据内容猜身份', () => fixture((file) => {
  const first = entry('first', { src: { file: 'first.md', line: 1, chat: '未确定', speaker: '用户' } });
  const second = entry('second', { src: { ...first.src, file: 'second.md' } });
  const noSpeaker = entry('no-speaker', { src: { ...first.src, speaker: '' } });
  const anotherUnknown = { ...noSpeaker, id: 'another-unknown' };
  appendEntries(file, [first]);
  assert.equal(appendEntries(file, [second, noSpeaker, anotherUnknown]).added, 3);
  assert.equal(loadEntries(file).filter(isActiveEntry).length, 4);
}));

test('没有平台身份时昵称只在同一档案内去重', () => fixture((file) => {
  const first = entry('first', { src: { file: 'first.md', line: 1, chat: 'group:200000002', speaker: '群友' } });
  const second = entry('second', { src: { ...first.src, file: 'second.md' } });
  const noFile = entry('no-file', { src: { ...first.src, file: '' } });
  appendEntries(file, [first]);
  assert.equal(appendEntries(file, [{ ...first, id: 'same-file' }]).added, 0);
  assert.equal(appendEntries(file, [second, noFile]).added, 2);
  const rows = loadEntries(file);
  const result = consolidate(rows, fixedNow, { maxSelfReview: 0 });
  assert.equal(result.stats.merged, 0);
  assert.deepEqual(rows.filter(isActiveEntry).map((row) => row.id), ['first', 'second', 'no-file']);
}));

test('拒绝过的原事件不会重放复活，也不会吞掉后续独立事件', () => fixture((file) => {
  const rejected = entry('rejected', { state: 'rejected' });
  writeFileSync(file, JSON.stringify(rejected) + '\n');
  assert.equal(appendEntries(file, [{ ...rejected, id: 'same-event-new-id', state: 'active' }]).added, 0);
  const later = entry('later', { t: '2026-11-30T03:01:00Z' });
  assert.equal(appendEntries(file, [later]).merged, 0);
  assert.deepEqual(loadEntries(file).filter(isActiveEntry).map((row) => row.id), ['later']);
}));

test('巩固保留纠正后的新版，历史状态及同版本链互不合并', () => {
  const original = entry('original', { text: '项目部署目录在 E 盘，运行前请确认服务已经启动。', state: 'superseded', replacedBy: 'current' });
  const current = entry('current', { text: '项目部署目录在 F 盘，运行前请确认服务已经启动。', correctedFrom: 'original', rev: 2 });
  const archived = entry('archived', { text: current.text, state: 'archived' });
  const duplicateChain = entry('same-chain', { text: current.text, correctedFrom: 'original', rev: 3 });
  const historyBefore = JSON.stringify([original, archived]);
  const result = consolidate([original, current, archived, duplicateChain], fixedNow, { maxSelfReview: 0 });
  assert.equal(result.stats.merged, 0);
  assert.equal(isActiveEntry(current), true);
  assert.equal(isActiveEntry(duplicateChain), true);
  assert.equal(JSON.stringify([original, archived]), historyBefore);
});

test('巩固不修改任何历史治理状态或隐藏和作废条目', () => {
  const history = [
    ...['pending', 'rejected', 'superseded', 'rolled_back', 'archived'].map((state) => entry(state, { state })),
    entry('hidden', { hidden: true }),
    entry('invalid', { invalid: true }),
  ].map((row) => ({ ...row, t: '2025-01-01T00:00:00Z', valence: 1, weight: 0.1, imp: 5, hot: false }));
  const before = JSON.stringify(history);
  const active = entry('active');
  const result = consolidate([...history, active], fixedNow, { sink: { enabled: true } });
  assert.equal(JSON.stringify(history), before);
  assert.equal(result.stats.scored, 1);
  assert.equal(result.stats.merged, 0);
  assert.equal(result.stats.sunkToArchive ?? 0, 0);
});

test('巩固仅在相同会话和说话人间合并', () => {
  const first = entry('first');
  const otherChat = entry('other-chat', { src: { ...first.src, chat: 'group:200000002' } });
  const otherPerson = entry('other-person', { src: { ...first.src, speakerId: '300000003' } });
  const samePerson = entry('same-person');
  const result = consolidate([first, otherChat, otherPerson, samePerson], fixedNow, { maxSelfReview: 0, useImp: false });
  assert.equal(result.stats.merged, 1);
  assert.deepEqual([first, otherChat, otherPerson, samePerson].filter(isActiveEntry).map((row) => row.id), ['first', 'other-chat', 'other-person']);
});

test('近似合并保留明确标注有效期的历史版本', () => fixture((file) => {
  const old = entry('old', { validity: { validFrom: '2026-01-01', validTo: '2026-11-01' } });
  const current = entry('current', { t: '2026-11-30T03:01:00Z', validity: { validFrom: '2026-11-01' } });
  appendEntries(file, [old]);
  assert.equal(appendEntries(file, [current]).merged, 0);
  const rows = loadEntries(file);
  const result = consolidate(rows, fixedNow, { maxSelfReview: 0 });
  assert.equal(result.stats.merged, 0);
  assert.deepEqual(rows.filter(isActiveEntry).map((row) => row.id), ['old', 'current']);
}));

test('重要度统计明确报告计分与变化，落盘重读后连续达标能升档', () => fixture((file) => {
  const important = entry('important', { weight: 8, wv: 2, hits: 5, lastHitAt: '2026-11-30T03:00:00Z' });
  let rows = [important];
  const first = consolidate(rows, fixedNow, { maxSelfReview: 0 });
  assert.equal(first.stats.scored, 1);
  assert.ok(first.stats.changed > 0);
  assert.equal(rows[0].impStreak, 1);
  assert.equal(rows[0].level, 'normal');
  saveEntries(file, rows);
  rows = loadEntries(file);
  const second = consolidate(rows, fixedNow + 86400000, { maxSelfReview: 0 });
  assert.equal(second.stats.promoted, 1);
  assert.equal(rows[0].level, 'important');
}));

test('真实巩固心跳将首轮迟滞落盘并在下一轮升档', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'xingtuan-importance-persistence-'));
  const file = join(directory, 'entries.jsonl');
  const config = structuredClone(XINGTUAN_DEFAULTS);
  config.memory.dir = directory;
  config.memory.selfRecall.enabled = false;
  config.memory.recall.semantic = false;
  config.memory.consolidate.selfReview = 0;
  const now = new Date().toISOString();
  writeFileSync(file, JSON.stringify(entry('important', { t: now, weight: 8, wv: 2, hits: 5, lastHitAt: now, hot: true })) + '\n');
  const world = new XingTuanWorld({ cfg: config, secret: () => '' });
  world.host = { log: { info() {}, warn() {}, debug() {} } };
  try {
    await world.consolidateTick();
    assert.equal(loadEntries(file)[0].impStreak, 1);
    await world.consolidateTick();
    assert.equal(loadEntries(file)[0].level, 'important');
  } finally {
    await world.stop();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('关闭重要度时热库恢复和沉底仍报告需要保存的字段变化', () => {
  const cold = entry('cold', { hot: false });
  const first = consolidate([cold], fixedNow, { useImp: false, maxSelfReview: 0 });
  assert.equal(first.stats.scored, 0);
  assert.equal(cold.hot, true);
  assert.ok(first.stats.changed > 0);
  const old = entry('old', { t: '2025-01-01T00:00:00Z', hot: true, imp: 10 });
  const second = consolidate([old], fixedNow, { useImp: false, maxSelfReview: 0, sink: { enabled: true } });
  assert.equal(second.stats.sunkToArchive, 1);
  assert.ok(second.stats.changed > 0);
  assert.equal(old.state, 'archived');
});
