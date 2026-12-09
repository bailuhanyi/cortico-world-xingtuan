import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractAtomicFacts, extractEntries } from '../src/memory/extract.ts';

const opts = {
  date: '2026-12-03',
  chat: '私聊（100000001）',
  file: 'memory/2026-12-03/私聊.md',
  ownerId: '100000001',
  selfId: '100000001',
  selfName: '星团',
};

test('长自我发言拆成不超过三条原子事实', () => {
  const text = '我喜欢喝咖啡，而且我决定以后每天早上跑步。这个习惯让我很开心，但是周末会休息。为了保持状态，我还会记录训练。';
  const facts = extractAtomicFacts(text, true);
  assert.ok(facts.length >= 2 && facts.length <= 3);
  assert.ok(facts.every((fact) => fact.length <= 80));
  assert.ok(facts.some((fact) => fact.includes('喜欢喝咖啡')));
  assert.ok(facts.some((fact) => fact.includes('决定以后每天早上跑步')));
});

test('短句保持原文和原有单条 id 口径', () => {
  const content = '- 12:00:00 **星团**：我喜欢喝咖啡。';
  const rows = extractEntries(content, opts);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].text, '我喜欢喝咖啡。');
  assert.match(rows[0].id, /^e_20261203_/);
});

test('长句重复抽取具有确定性 id，出处字段完整', () => {
  const text = '我决定以后每天早上跑步，并且会记录训练。这个计划让我很安心，同时我会在周末休息，平时还会记录每次训练的距离和时长，为了坚持这个安排，我会持续观察自己的状态变化。';
  const content = `- 12:34:56 **星团**(QQ:100000001)：：#-7788 ${text}`;
  const first = extractEntries(content, opts);
  const second = extractEntries(content, opts);
  assert.ok(first.length >= 2);
  assert.deepEqual(first, second);
  assert.equal(new Set(first.map((row) => row.id)).size, first.length);
  for (const row of first) {
    assert.ok(row.text.length <= 80);
    assert.equal(row.src.file, opts.file);
    assert.equal(row.src.line, 1);
    assert.equal(row.src.speakerId, opts.selfId);
    assert.equal(row.src.msgId, '-7788');
    assert.equal(row.t, '2026-12-03T12:34:56');
    assert.equal(row.region, 'self');
    assert.ok(Array.isArray(row.tags));
    assert.equal(typeof row.valence, 'number');
    assert.equal(row.tConf, 1);
  }
});

test('普通长流水句只保留有事实信号的原子命题', () => {
  const content = '- 09:00:00 **主人**：昨天项目部署在 E 盘，后来我把项目、配置和运行数据迁移到了 F 盘，现在服务已经恢复，团队可以继续按照原计划开展测试和验收。';
  const rows = extractEntries(content, { ...opts, selfId: '', selfName: '' });
  assert.ok(rows.length >= 2 && rows.length <= 3);
  assert.ok(rows.every((row) => row.text.length <= 80));
  assert.ok(rows.some((row) => row.text.includes('E 盘')));
  assert.ok(rows.some((row) => row.text.includes('F 盘')));
});

test('日常吃喝等生活小事与短追加细节不被漏抽或切碎丢弃', () => {
  const shortLine = '- 12:15:00 **主人**：后来又添了半碗';
  const shortRows = extractEntries(shortLine, { ...opts, selfId: '', selfName: '' });
  assert.equal(shortRows.length, 1);
  assert.ok(shortRows[0].text.includes('添了半碗'));

  const longLine = '- 12:16:00 **主人**：今天中午饭刚煮好，先盛了一碗热的慢慢吃了，顺便配了点青菜和热汤，后来又添了半碗。';
  const longRows = extractEntries(longLine, { ...opts, selfId: '', selfName: '' });
  assert.ok(longRows.length >= 1);
  assert.ok(longRows.some((row) => row.text.includes('添了半碗')));
});
