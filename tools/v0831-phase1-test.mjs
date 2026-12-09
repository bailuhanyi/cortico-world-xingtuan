import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendEntries, isExpired, isUnverifiedOld, loadEntries } from '../src/memory/store.ts';
import { formatMemoryBlock, formatMemoryBlockRich, fitMemoryLine } from '../src/memory/inject.ts';
import { previewDuplicateClusters } from '../src/memory/consolidate.ts';

function mkEntry(id, overrides = {}) {
  return {
    id,
    text: '用户喜欢喝冰美式咖啡并且每天早上八点准时打开电脑工作。',
    t: '2026-12-01T08:00:00Z',
    region: 'fact',
    tags: ['偏好'],
    level: 'normal',
    weight: 1,
    valence: 0,
    hits: 2,
    lastHitAt: '2026-12-02T08:00:00Z',
    src: {
      file: '2026-12-01/私聊（100000001）.md',
      line: 10,
      speaker: '主人',
      speakerId: '100000001',
      chat: 'private:100000001',
      msgId: `msg-${id}`,
    },
    ...overrides,
  };
}

function mkHit(entry, overrides = {}) {
  return {
    id: entry.id,
    text: entry.text,
    region: entry.region,
    level: entry.level,
    weight: entry.weight,
    hits: entry.hits,
    t: entry.t,
    gua: 0,
    src: entry.src,
    validity: entry.validity,
    pin: entry.pin,
    lastVerifiedAt: entry.lastVerifiedAt,
    lastHitAt: entry.lastHitAt,
    lex: 0.8,
    seed: 0.8,
    nodeW: 1,
    guaPenalty: 1,
    suppress: 1,
    regionBoost: 1,
    grounding: 1,
    spread: 0,
    moodBias: 1,
    final: 0.8,
    ...overrides,
  };
}

test('状态契约：expired 与未近期复核判定（pin/core 不豁免明确失效）', () => {
  const nowMs = Date.parse('2026-12-05T12:00:00Z');
  const expiredPin = mkEntry('e1', {
    pin: true,
    level: 'core',
    validity: { validTo: '2026-11-01T00:00:00Z' },
  });
  assert.equal(isExpired(expiredPin, nowMs), true);
  assert.equal(isUnverifiedOld(expiredPin, nowMs), false);

  const oldNormal = mkEntry('e2', {
    t: '2026-08-01T08:00:00Z',
    lastHitAt: '2026-08-05T08:00:00Z',
  });
  assert.equal(isExpired(oldNormal, nowMs), false);
  assert.equal(isUnverifiedOld(oldNormal, nowMs), true);

  const oldPin = mkEntry('e3', {
    pin: true,
    t: '2026-08-01T08:00:00Z',
    lastHitAt: '2026-08-05T08:00:00Z',
  });
  assert.equal(isUnverifiedOld(oldPin, nowMs), false);

  const recentVerified = mkEntry('e4', {
    t: '2026-08-01T08:00:00Z',
    lastHitAt: '2026-08-05T08:00:00Z',
    lastVerifiedAt: '2026-11-25T08:00:00Z',
  });
  assert.equal(isUnverifiedOld(recentVerified, nowMs), false);
});

test('注入层：已过期与未近期复核标识一致且受预算保护', () => {
  const nowMs = Date.parse('2026-12-05T12:00:00Z');
  const expiredPin = mkEntry('e1', {
    pin: true,
    level: 'core',
    t: '2025-10-01T08:00:00Z',
    validity: { validTo: '2026-01-01T00:00:00Z' },
  });
  const oldNormal = mkEntry('e2', {
    t: '2026-07-01T08:00:00Z',
    lastHitAt: '2026-07-10T08:00:00Z',
    text: '用户去年夏天在杭州出差期间常去西湖边散步。',
  });

  const plain = formatMemoryBlock([mkHit(expiredPin), mkHit(oldNormal)], { nowMs });
  assert.match(plain, /\[2025-10 · 已过期\]/);
  assert.match(plain, /\[2026-07 · 历史记录，未近期复核\]/);

  const rich = formatMemoryBlockRich([mkHit(expiredPin), mkHit(oldNormal)], { nowMs, withContext: false });
  assert.match(rich, /\[2025-10 · 已过期\]/);
  assert.match(rich, /\[2026-07 · 历史记录，未近期复核\]/);

  // 预算不足以容纳完整前缀 + 出处 + 至少 12 字正文时，整条跳过不截断标签
  assert.equal(fitMemoryLine('这是一条很长的正文内容测试预算保护', '[2025-10 · 已过期] ', '（src:1）', 30, 80), '');
});

test('写入去重门控（dedupMode=noop）：幂等计数 dupCount 且不污染 hits/lastHitAt', () => {
  const dir = mkdtempSync(join(tmpdir(), 'xingtuan-v0831-p1-'));
  try {
    const file = join(dir, 'entries.jsonl');
    const first = mkEntry('a1', { hits: 2, lastHitAt: '2026-12-02T08:00:00Z' });
    const firstWrite = appendEntries(file, [first], { dedupMode: 'noop' });
    assert.equal(firstWrite.added, 1);

    const dup1 = mkEntry('a2', {
      t: '2026-12-03T08:00:00Z',
      src: { ...first.src, line: 22, msgId: 'msg-dup-1' },
    });
    const dupWrite1 = appendEntries(file, [dup1], { dedupMode: 'noop' });
    assert.equal(dupWrite1.added, 0);
    assert.equal(dupWrite1.merged, 1);

    // 同一来源事件重放必须幂等
    const dupWriteReplay = appendEntries(file, [dup1], { dedupMode: 'noop' });
    assert.equal(dupWriteReplay.added, 0);

    const dup2 = mkEntry('a3', {
      t: '2026-12-04T08:00:00Z',
      src: { ...first.src, line: 35, msgId: 'msg-dup-2' },
    });
    appendEntries(file, [dup2], { dedupMode: 'noop' });

    const stored = loadEntries(file);
    assert.equal(stored.length, 1);
    assert.equal(stored[0].hits, 2);
    assert.equal(stored[0].lastHitAt, '2026-12-02T08:00:00Z');
    assert.equal(stored[0].dupCount, 2);
    assert.equal(stored[0].dupSources?.length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('重复簇只读预览：按 pin/长度选主条目并提取独有细节', () => {
  const main = mkEntry('p1', {
    pin: true,
    text: '用户每天早上八点喝一杯冰美式咖啡然后开始写代码。',
  });
  const dup = mkEntry('p2', {
    pin: false,
    text: '用户每天早上八点喝一杯冰美式咖啡然后开始写代码，周末九点。',
  });
  const unrelated = mkEntry('p3', {
    text: '周末打算去超市买猫粮和水果。',
  });

  const preview = previewDuplicateClusters([dup, main, unrelated], { threshold: 0.7 });
  assert.equal(preview.totalClusters, 1);
  assert.equal(preview.totalDuplicates, 1);
  assert.equal(preview.clusters[0].primary.id, 'p1');
  assert.equal(preview.clusters[0].duplicates[0].id, 'p2');
  assert.ok(preview.clusters[0].duplicates[0].similarity >= 0.75);
});
