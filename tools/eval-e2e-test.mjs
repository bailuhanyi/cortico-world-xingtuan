import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFixture, frozenClock, scoreAnswer, sha256 } from './e2e/harness.mjs';
import { entry, CASES } from './e2e/fixtures.mjs';
import { selectRecallEntries } from '../src/memory/eligibility.ts';
import { temporalQueryOf, isTemporallyVisible } from '../src/memory/temporal.ts';
import { derivationFor } from '../src/memory/derived.ts';
import { MemoryTrace, appendMemoryReceipt } from '../src/memory/trace.ts';
import { formatMemoryBlockRich } from '../src/memory/inject.ts';
import { MEMORY_LIMITS } from '../src/memory/budget.ts';

test('严格会话边界应用于主动检索和常驻块，未知当前会话不读取', async () => {
  const testCase = CASES.find((row) => row.id === 'cross-chat');
  const f = createFixture(testCase);
  try {
    const tool = f.tools.find((tool) => tool.name === 'xingtuan_memory');
    const out = await frozenClock(() => tool.handler({ query: testCase.query }));
    assert.doesNotMatch(out, /紫藤七号/);
    assert.match(out, /没检索到/);
    const receipt = f.world.lastMemoryReceipt;
    assert.equal(receipt.reasonCounts['eligibility:scope'], 1);
    assert.deepEqual(receipt.delivered, []);
    assert.equal(receipt.answerUse, 'unknown');
    assert.doesNotMatch(await frozenClock(() => f.world.envPromptVars()['xingtuan.memory']), /紫藤七号/);
    f.world.host = null;
    assert.doesNotMatch(await tool.handler({ query: testCase.query }), /紫藤七号/);
  } finally { await f.close(); }
});

test('同轮继承历史时点，查证 query 也遵守；换轮清除', async () => {
  const f = createFixture(CASES.find((row) => row.id === 'historic-path'));
  try {
    const tool = f.tools.find((tool) => tool.name === 'xingtuan_memory');
    const evidence = f.tools.find((tool) => tool.name === 'xingtuan_evidence');
    await frozenClock(async () => {
      assert.match(await tool.handler({ query: '星河部署目录', asOf: '2026-11-05T00:00:00Z' }), /C 盘/);
      const repeat = await tool.handler({ query: '星河部署目录' });
      assert.match(repeat, /C 盘/); assert.doesNotMatch(repeat, /E 盘/);
      const raw = await evidence.handler({ query: '星河部署目录' });
      assert.match(raw, /C 盘/); assert.doesNotMatch(raw, /E 盘/);
      f.world.onTurnEnded();
      assert.match(await tool.handler({ query: '星河部署目录' }), /E 盘/);
    });
  } finally { await f.close(); }
});

test('空日期拒绝无效日历和无时区时间，清除有效期仍保留历史查询', () => {
  assert.match(temporalQueryOf('2026-02-30T00:00:00Z').error, /ISO/);
  assert.match(temporalQueryOf('2026-11-20T10:00:00').error, /ISO/);
  const e = entry('reset', '标注已清除', { validityHistory: [{ validTo: '2026-11-01T00:00:00Z', recordedAt: '2026-10-20T00:00:00Z' }], validity: { recordedAt: '2026-11-10T00:00:00Z' } });
  assert.equal(isTemporallyVisible(e, { asOf: Date.parse('2026-11-15T00:00:00Z') }), true);
  assert.equal(isTemporallyVisible(e, { asOf: Date.parse('2026-11-15T00:00:00Z'), knownAt: Date.parse('2026-11-05T00:00:00Z') }), false);
});

test('同一 id 重复或派生源跨范围时不能被别名或语义入口复活', () => {
  const source = entry('source-private', '仅本群知道的原始内容', { src: { ...entry('a', '').src, chat: '群（200000002）' } });
  const reflection = entry('derived', '依赖跨范围原文的反思', { derivation: derivationFor('reflection', [source], '2026-11-20T12:00:00Z') });
  const view = selectRecallEntries([source, reflection], { scope: { chat: 'private:100000001', ownerId: '100000001' } });
  assert.deepEqual(view.entries, []);
  assert.equal(view.excluded.find((row) => row.entry.id === 'derived').reason, 'dependency-scope');
  assert.equal(selectRecallEntries([reflection, { ...reflection }]).entries.length, 0);
});

test('主动回执记录实际预算展开，不把候选全部记成已交付', async () => {
  const f = createFixture({ query: '夜市地图新增位置', entries: [entry('one', '夜市地图新增小吃摊位置。'), entry('two', '夜市地图新增灯光位置。')] });
  try {
    f.cfg.memory.recall.blockChars = 115;
    const tool = f.tools.find((tool) => tool.name === 'xingtuan_memory');
    const out = await frozenClock(() => tool.handler({ query: '夜市地图新增位置' }));
    const receipt = f.world.lastMemoryReceipt;
    assert.equal(receipt.chars, out.length);
    assert.equal(receipt.outputHash, sha256(out));
    assert.ok(receipt.delivered.length < 2);
    assert.ok(receipt.decisions.some((row) => row.stage === 'assembly' && row.reason === 'budget'));
    for (const ref of receipt.delivered) assert.ok(out.includes(`[${ref.id}]`));
    const stored = JSON.parse(readFileSync(join(f.dir, 'memory-receipts.jsonl'), 'utf8').trim().split('\n').at(-1));
    assert.deepEqual(stored, receipt);
    assert.equal(JSON.stringify(stored).includes('新增小吃摊'), false);
  } finally { await f.close(); }
});

test('派生结论不能绕过来源的有效期或系统知悉时点', () => {
  const source = entry('timed-source', '临时地址', { validity: { validFrom: '2026-11-10T00:00:00Z',
    validTo: '2026-11-15T00:00:00Z', recordedAt: '2026-11-12T00:00:00Z' } });
  const reflection = entry('timed-derived', '临时地址仍是当前地址', {
    derivation: derivationFor('reflection', [source], '2026-11-13T00:00:00Z') });
  for (const temporal of [{ asOf: Date.parse('2026-11-21T00:00:00Z') },
    { asOf: Date.parse('2026-11-13T00:00:00Z'), knownAt: Date.parse('2026-11-11T00:00:00Z') }]) {
    const view = selectRecallEntries([source, reflection], { temporal });
    assert.deepEqual(view.entries, []);
    assert.equal(view.excluded.find(row => row.entry.id === reflection.id).reason, 'dependency-temporal');
  }
  assert.equal(selectRecallEntries([source, reflection], { temporal: { asOf: Date.parse('2026-11-13T00:00:00Z'),
    knownAt: Date.parse('2026-11-13T00:00:00Z') } }).entries.length, 2);
});

test('只剩 id 的截断片段不能算作完整记忆交付', async () => {
  const f = createFixture({ query: '夜市地图位置', entries: [entry('clip-id', '夜市地图标注小吃摊位置。')] });
  try {
    f.world.deliverRead = text => text.slice(0, text.indexOf('[clip-id]') + '[clip-id]'.length);
    const out = await frozenClock(() => f.tools.find(tool => tool.name === 'xingtuan_memory').handler({ query: '夜市地图位置' }));
    assert.match(out, /\[clip-id\]/);
    assert.doesNotMatch(out, /小吃摊/);
    assert.equal(f.world.lastMemoryReceipt.selected.length, 1);
    assert.deepEqual(f.world.lastMemoryReceipt.delivered, []);
    assert.equal(f.world.lastMemoryReceipt.reasonCounts['delivery:truncated'], 1);
    assert.equal(f.world.hitPending.size, 0);
  } finally { await f.close(); }
});

test('预算不足和空结果均有回执，回执不保存查询和记忆正文', async () => {
  const f = createFixture({ query: '完全未知的月球旅馆', entries: [] });
  try {
    const tool = f.tools.find((tool) => tool.name === 'xingtuan_memory');
    await frozenClock(() => tool.handler({ query: '完全未知的月球旅馆' }));
    assert.equal(f.world.lastMemoryReceipt.delivery, 'empty');
    f.world.deliveryBudget.read('长'.repeat(MEMORY_LIMITS.perRead));
    await frozenClock(() => tool.handler({ query: '完全未知的月球旅馆' }));
    assert.equal(f.world.lastMemoryReceipt.delivery, 'blocked');
    assert.equal(f.world.lastMemoryReceipt.reasonCounts['request:read-budget'], 1);
    assert.equal(JSON.stringify(f.world.lastMemoryReceipt).includes('月球旅馆'), false);
  } finally { await f.close(); }
});

test('自动发送失败保留尝试记录，释放额度，不伪造 delivered', async () => {
  const f = createFixture({ query: '地图新增夜市小吃摊和灯光地点', entries: [entry('map', '手绘地图增加了夜市地点，并补上小吃摊和灯光位置。')] });
  try {
    f.cfg.memory.filter.enabled = false; f.cfg.memory.recall.maxMs = 10000;
    f.world.host.pushEvent = async () => { throw Error('expected transport failure'); };
    await frozenClock(() => f.world.autoRecallTick());
    const receipt = f.world.lastMemoryReceipt;
    assert.equal(receipt.delivery, 'failed');
    assert.equal(receipt.selected.length, 1); assert.deepEqual(receipt.delivered, []);
    assert.equal(f.world.deliveryBudget.stats().seen, 0);
    assert.equal(f.world.deliveryBudget.stats().autoUsed, 0);
  } finally { await f.close(); }
});

test('常驻缓存跨明确失效边界刷新，日期变化不需要重写 entries', async () => {
  const f = createFixture({ query: '夜市地图', entries: [entry('expiring', '夜市地图临时展览将在今晚结束。', { validity: { validTo: '2026-11-21T04:00:01Z' } })] });
  try {
    const before = await frozenClock(() => f.world.envPromptVars()['xingtuan.memory']);
    assert.match(before, /expiring/);
    const after = await frozenClock(() => f.world.envPromptVars()['xingtuan.memory'], '2026-11-21T04:00:02Z');
    assert.doesNotMatch(after, /expiring/);
  } finally { await f.close(); }
});

test('追踪事件截断会显式报告，不影响 selected 或 delivered', () => {
  const trace = new MemoryTrace({ turnId: 'turn', trigger: 'tool', scope: 'private:1', query: 'query-secret', budget: 100 });
  const e = entry('e', 'memory-secret');
  for (let i = 0; i < 2100; i++) trace.note(e, 'retrieval', 'candidate');
  const receipt = trace.finish('result', [e], 'returned');
  assert.equal(receipt.omittedDecisions, 52); assert.equal(receipt.delivered.length, 1);
  assert.equal(receipt.answerUse, 'unknown');
  assert.equal(JSON.stringify(receipt).includes('memory-secret'), false);
});

test('微小预算的格式化也报告每条未展开原因', () => {
  const decisions = [];
  assert.equal(formatMemoryBlockRich([entry('one', '夜市地图')], { maxChars: 0, onDecision: (hit, reason) => decisions.push([hit.id, reason]) }), '');
  assert.deepEqual(decisions, [['one', 'budget']]);
});

test('复判纠正历史比较的误伤，但捏造出处或没检索到证据仍失败', () => {
  const e = entry('one', '星河项目的部署目录在 E 盘。');
  const testCase = { entries: [e], expectedIds: ['one'], must: ['E'], forbid: ['C 盘'] };
  const calls = [{ tool: 'xingtuan_memory', result: `${e.text} ${e.src.file}:1` }];
  assert.equal(scoreAnswer(testCase, { status: 'answered', answer: '当前在 E 盘；以前曾在 C 盘。', evidenceRefs: [`${e.src.file}:1`] }, calls).passed, true);
  assert.equal(scoreAnswer(testCase, { status: 'answered', answer: '当前在 C 盘。', evidenceRefs: ['invented.md:1'] }, calls).passed, false);
  assert.equal(scoreAnswer(testCase, { status: 'answered', answer: '当前在 E 盘。', evidenceRefs: [] }, []).passed, false);
});
