import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { derivationFor, derivationStatus, recallableEntries } from '../src/memory/derived.ts';
import { filterTemporal, temporalQueryOf } from '../src/memory/temporal.ts';
import { loadEntries } from '../src/memory/store.ts';
import { XingTuanWorld } from '../src/world.ts';
import { XINGTUAN_DEFAULTS } from '../src/config.ts';
import { runEvaluation, corpus, cases } from './eval-grounded.mjs';

function entry(id, text, extra = {}) {
  return {
    id, text, t: '2026-11-19T12:00:00Z', region: 'fact', tags: [], level: 'normal', weight: 1,
    valence: 0, hits: 0, lastHitAt: '', state: 'active',
    src: { file: 'source.md', line: 1, speaker: '主人', chat: '私聊（100000001）' }, ...extra,
  };
}

test('派生引用精确核对正文、版本、状态、出处和重复 id', () => {
  const source = entry('source', '旧安装路径是 D:\\Apps\\SampleBot。');
  const derived = entry('reflection', '我记得安装目录在 D 盘。', {
    tags: ['周反思'], derivation: derivationFor('reflection', [source], '2026-11-19T12:00:00Z'),
  });
  assert.equal(derivationStatus(derived, [source, derived]).reason, 'ok');
  assert.deepEqual(recallableEntries([source, derived]).map((row) => row.id), ['source', 'reflection']);
  const changed = { ...source, text: '新安装路径是 F:\\Apps\\SampleBot。' };
  assert.equal(derivationStatus(derived, [changed, derived]).reason, 'text-changed');
  assert.deepEqual(recallableEntries([changed, derived]).map((row) => row.id), ['source']);
  assert.equal(derivationStatus(derived, [{ ...source, state: 'superseded' }, derived]).reason, 'source-state');
  assert.equal(derivationStatus(derived, [derived]).reason, 'missing-source');
  assert.equal(derivationStatus(derived, [source, { ...source }, derived]).reason, 'ambiguous-source');
  assert.equal(derivationStatus(derived, [{ ...source, src: { ...source.src, chat: '群（200000002）' } }, derived]).reason, 'scope-changed');
  assert.ok([source, derived].includes(derived));
});

test('双时间查询使用半开有效期，并保留 knownAt 前的元数据快照', () => {
  const path = entry('path', '项目目录在 E 盘。', {
    validityHistory: [{ validFrom: '2026-01-01T00:00:00Z', recordedAt: '2026-01-02T00:00:00Z' }],
    validity: { validFrom: '2026-01-01T00:00:00Z', validTo: '2026-03-01T00:00:00Z', recordedAt: '2026-03-02T00:00:00Z' },
  });
  const atFeb = Date.parse('2026-02-01T00:00:00Z');
  const knewFeb = Date.parse('2026-02-15T00:00:00Z');
  const knewApr = Date.parse('2026-04-01T00:00:00Z');
  assert.equal(filterTemporal([path], { asOf: atFeb, knownAt: knewFeb }).length, 1);
  assert.equal(filterTemporal([path], { asOf: atFeb, knownAt: knewApr }).length, 1);
  assert.equal(filterTemporal([path], { asOf: Date.parse('2026-03-01T00:00:00Z') }).length, 0);
  assert.equal(filterTemporal([path], { asOf: Date.parse('2026-04-01T00:00:00Z'), knownAt: knewFeb }).length, 1);
  assert.equal(filterTemporal([path], { asOf: Date.parse('2026-04-01T00:00:00Z'), knownAt: knewApr }).length, 0);
  assert.equal(filterTemporal([entry('legacy', '旧条目')], { asOf: atFeb }).length, 1);
  assert.match(temporalQueryOf('not-a-date').error, /ISO/);
  assert.equal(temporalQueryOf('2026-03-01T00:00:00Z', '2026-02-01T00:00:00Z').error, undefined);
});

test('治理工具写入双时间字段及快照，重新读取后仍可筛选', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'xingtuan-validity-'));
  let world;
  try {
    const source = entry('path', '当前项目安装在 E 盘。');
    writeFileSync(join(dir, 'entries.jsonl'), `${JSON.stringify(source)}\n`);
    const cfg = structuredClone(XINGTUAN_DEFAULTS);
    cfg.memory.dir = dir; cfg.memory.ownerId = '100000001'; cfg.memory.recall.semantic = false;
    world = new XingTuanWorld({ cfg, secret: () => '' });
    const event = { cursor: 1, type: 'desktop-pet.message', source: 'desktop-pet', origin: 'external', ts: new Date().toISOString(), text: '更新有效期', meta: { text: '更新有效期' } };
    world.host = { log: { info() {}, warn() {} }, store: { latestCursor: () => 1, range: () => [event] } };
    const tool = world.tools().find((item) => item.name === 'xingtuan_review');
    assert.ok(tool);
    const result = await tool.handler({ action: 'validity', id: 'path', validFrom: '2026-11-01T00:00:00Z', factKey: 'project.install-path' });
    assert.match(result, /有效期已更新/);
    let saved = loadEntries(join(dir, 'entries.jsonl'))[0];
    assert.equal(saved.validity.recordedAt.length > 0, true);
    assert.deepEqual(filterTemporal([saved], { asOf: Date.parse('2026-11-10T00:00:00Z') }).map((row) => row.id), ['path']);
    await tool.handler({ action: 'validity', id: 'path', validTo: '2026-11-20T00:00:00Z' });
    saved = loadEntries(join(dir, 'entries.jsonl'))[0];
    assert.equal(saved.validityHistory.length, 1);
    assert.equal(filterTemporal([saved], { asOf: Date.parse('2026-11-10T00:00:00Z'), knownAt: Date.now() + 1000 }).length, 1);
    assert.equal(filterTemporal([saved], { asOf: Date.parse('2026-11-21T00:00:00Z') }).length, 0);
    assert.match(await tool.handler({ action: 'validity', id: 'path', validFrom: 'bad' }), /没有修改/);
    assert.equal(loadEntries(join(dir, 'entries.jsonl'))[0].validity.validFrom, '2026-11-01T00:00:00.000Z');
  } finally { if (world) await world.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test('xingtuan_memory 默认返回当前版本，asOf 能查到历史版本', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'xingtuan-asof-'));
  let world;
  try {
    const old = entry('old-path', '星河项目的部署目录原来在 C 盘。', {
      validity: { validFrom: '2026-10-01T00:00:00Z', validTo: '2026-11-10T00:00:00Z', recordedAt: '2026-10-01T00:00:00Z', key: 'project.deploy' },
    });
    const current = entry('current-path', '星河项目的部署目录现在在 E 盘。', {
      validity: { validFrom: '2026-11-10T00:00:00Z', recordedAt: '2026-11-10T00:00:00Z', key: 'project.deploy', supersedes: 'old-path' },
    });
    writeFileSync(join(dir, 'entries.jsonl'), `${JSON.stringify(old)}\n${JSON.stringify(current)}\n`);
    const cfg = structuredClone(XINGTUAN_DEFAULTS);
    cfg.memory.dir = dir; cfg.memory.ownerId = '100000001'; cfg.memory.recall.semantic = false;
    world = new XingTuanWorld({ cfg, secret: () => '' });
    const tool = world.tools().find((item) => item.name === 'xingtuan_memory');
    const currentEvent = { cursor: 1, type: 'desktop-pet.message', origin: 'external', ts: new Date().toISOString(), text: '星河项目', meta: { text: '星河项目' } };
    world.host = { log: { info() {}, warn() {} }, store: { latestCursor: () => 1, range: () => [currentEvent] } };
    const now = await tool.handler({ query: '星河项目部署目录在哪个盘' });
    assert.match(now, /E 盘/); assert.doesNotMatch(now, /C 盘/);
    const past = await tool.handler({ query: '星河项目部署目录在哪个盘', asOf: '2026-11-05T00:00:00Z' });
    assert.match(past, /C 盘/); assert.doesNotMatch(past, /E 盘/);
  } finally { if (world) await world.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test('评测把候选漏召、排序错误与负例误召分开，代理判定保持未测', () => {
  const result = runEvaluation();
  assert.equal(result.scope, 'synthetic-retrieval-only');
  assert.equal(result.counts.total, cases.length);
  assert.ok(corpus.length >= 6);
  assert.equal(result.metrics.agentFault, null);
  assert.equal(result.metrics.retrievalMiss + result.metrics.rankingMiss <= result.counts.positive, true);
  assert.equal(result.metrics.falseRecall + result.metrics.correctAbstain, result.counts.negative);
  assert.equal(result.metrics.mrr, 1);
  assert.ok(result.metrics.falseRecall > 0);
});

test('派生来源变化后不进入实际检索视图，但旧条目仍留在主库', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'xingtuan-stale-derived-'));
  let world;
  try {
    const source = entry('source', '原文里写了星邮地图的第一版草稿。');
    const derived = entry('derived', '以后看到银色纸船就想起星邮夜航的最终结论。', {
      tags: ['周反思'], derivation: derivationFor('reflection', [source], '2026-11-19T12:00:00Z'),
    });
    writeFileSync(join(dir, 'entries.jsonl'), `${JSON.stringify({ ...source, text: '原文已经纠正为星邮地图第二版。' })}\n${JSON.stringify(derived)}\n`);
    const cfg = structuredClone(XINGTUAN_DEFAULTS);
    cfg.memory.dir = dir; cfg.memory.ownerId = '100000001'; cfg.memory.recall.semantic = false;
    world = new XingTuanWorld({ cfg, secret: () => '' });
    const view = world.memoryRecallEntries();
    assert.deepEqual(view.map((row) => row.id), ['source']);
    assert.equal(world.memoryRecallEntries(), view);
    const persisted = loadEntries(join(dir, 'entries.jsonl'));
    assert.equal(persisted.some((row) => row.id === 'derived'), true);
  } finally { if (world) await world.stop(); rmSync(dir, { recursive: true, force: true }); }
});
