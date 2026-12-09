import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { consolidate } from '../src/memory/consolidate.ts';
import { isActiveEntry, loadEntries, saveEntries } from '../src/memory/store.ts';
import { selectRecallEntries } from '../src/memory/eligibility.ts';
import { shouldMerge } from '../src/memory/gua.ts';

const now = Date.parse('2026-12-03T12:00:00Z');
const options = { useImp: false, maxSelfReview: 0 };

function entry(id, text, day = 1, extra = {}) {
  return {
    id, text, t: `2026-12-0${day}T10:00:00Z`, region: 'fact', tags: [],
    level: 'normal', weight: 4, valence: 0, hits: 0, lastHitAt: '', state: 'active',
    src: { file: `${day}.md`, line: 1, speaker: '用户甲', speakerId: '100000001', chat: 'private:100000001' },
    ...extra,
  };
}

test('无共同标签的安装进展覆盖旧状态、降权并退出现有检索入口', () => {
  const older = entry('older', '昨天正在装 Coo');
  const newer = entry('newer', '今天 Coo 装好了', 2);
  const rows = [newer, older];
  const result = consolidate(rows, now, options);
  assert.equal(result.stats.superseded, 1);
  assert.equal(result.stats.merged, 0);
  assert.equal(older.supersededBy, newer.id);
  assert.deepEqual(newer.supersedes, [older.id]);
  assert.equal(older.weight, 1);
  assert.equal(older.state, 'superseded');
  assert.equal(isActiveEntry(older), false);
  assert.deepEqual(selectRecallEntries(rows).entries.map((row) => row.id), ['newer']);
  assert.equal(rows.length, 2);
  assert.equal(older.text, '昨天正在装 Coo');
});

test('准备调试到调通：核心实体相同且操作相同', () => {
  const older = entry('older', '准备调试语音功能');
  const newer = entry('newer', '语音功能调通了', 2);
  assert.equal(consolidate([older, newer], now, options).stats.superseded, 1);
  assert.equal(older.supersededBy, 'newer');
});

test('先识别进展，避免旧的高权重过程吞掉满足 shouldMerge 的完成条目', () => {
  const older = entry('older', '星团项目桌面客户端语音识别与播放功能正在调试', 1, { tags: ['语音'], weight: 20 });
  const newer = entry('newer', '星团项目桌面客户端语音识别与播放功能调试完成', 2, { tags: ['语音'] });
  assert.equal(shouldMerge(older, newer), true);
  const { stats } = consolidate([older, newer], now, options);
  assert.equal(stats.superseded, 1);
  assert.equal(stats.merged, 0);
  assert.equal(older.weight, 5);
  assert.equal(isActiveEntry(newer), true);
});

test('乱序三版本持久化不删行，直接后继与祖先链重载后保持，重复巩固不再降权', () => {
  const directory = mkdtempSync(join(tmpdir(), 'xingtuan-supersede-'));
  try {
    const file = join(directory, 'entries.jsonl');
    const first = entry('first', '准备安装 Coo');
    const second = entry('second', '正在安装 Coo', 2);
    const third = entry('third', 'Coo 安装完成', 3, { supersedes: ['historical'] });
    const rows = [third, first, second];
    saveEntries(file, rows);
    const original = loadEntries(file);
    assert.equal(consolidate(rows, now, options).stats.superseded, 2);
    assert.equal(first.supersededBy, 'second');
    assert.equal(second.supersededBy, 'third');
    assert.deepEqual(third.supersedes, ['historical', 'first', 'second']);
    saveEntries(file, rows);
    const loaded = loadEntries(file);
    assert.equal(readFileSync(file, 'utf8').trim().split('\n').length, 3);
    assert.deepEqual(loaded.map(({ id, text, t, src }) => ({ id, text, t, src })),
      original.map(({ id, text, t, src }) => ({ id, text, t, src })));
    assert.deepEqual(loaded, rows);
    assert.equal(consolidate(loaded, now, options).stats.superseded, 0);
    assert.equal(loaded.find((row) => row.id === 'first').weight, 1);
    assert.equal(loaded.find((row) => row.id === 'second').weight, 1);
  } finally {
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    rmSync(directory, { recursive: true, force: true });
  }
});

test('跨夜继续演进保留已存在链，后续近重复不会合并链头', () => {
  const first = entry('first', '准备安装 Coo');
  const second = entry('second', '正在安装 Coo', 2);
  const rows = [first, second];
  consolidate(rows, now, options);
  const third = entry('third', 'Coo 安装完成', 3, { tags: ['Coo'] });
  rows.push(third);
  assert.equal(consolidate(rows, now, options).stats.superseded, 1);
  assert.deepEqual(third.supersedes, ['first', 'second']);
  rows.push(entry('duplicate', third.text, 3, { weight: 50, tags: ['Coo'] }));
  assert.equal(consolidate(rows, now, options).stats.merged, 0);
  assert.equal(isActiveEntry(third), true);
});

test('同义会话名、仅昵称、同 region 同实体的缺失身份条目可识别', () => {
  for (const mode of ['chat-alias', 'speaker-name', 'region-entity']) {
    const older = entry('older', '正在安装 Coo');
    const newer = entry('newer', 'Coo 装好了', 2);
    if (mode === 'chat-alias') newer.src.chat = '私聊（100000001）';
    if (mode === 'speaker-name') {
      delete older.src.speakerId;
      delete newer.src.speakerId;
    }
    if (mode === 'region-entity') {
      older.src = { file: '', line: 0, chat: '', speaker: '' };
      newer.src = { ...older.src };
    }
    assert.equal(consolidate([older, newer], now, options).stats.superseded, 1, mode);
  }
});

test('不同会话或明确不同主体，即使同 region 同实体也不覆盖', () => {
  for (const change of [{ chat: 'group:100000001' }, { speakerId: '200000002' }, { speakerId: '', speaker: '用户乙' }]) {
    const older = entry('older', '正在安装 Coo');
    const newer = entry('newer', 'Coo 装好了', 2);
    Object.assign(newer.src, change);
    assert.equal(consolidate([older, newer], now, options).stats.superseded, 0);
    assert.equal(isActiveEntry(older), true);
  }
});

test('普通事实、不同实体、不同任务、同状态、否定、疑问和假设不被覆盖', () => {
  const cases = [
    ['Coo 的安装目录在 E 盘', 'Coo 的日志目录在 E 盘'],
    ['正在安装 Coo', 'Docker 安装完成'],
    ['正在安装 Coo', 'Coo 调试完成'],
    ['正在调试语音识别功能', '语音播放功能调试完成'],
    ['正在安装 Coo', '现在正在安装 Coo'],
    ['正在安装 Coo', 'Coo 安装未完成'],
    ['正在安装 Coo', 'Coo 安装完成了吗？'],
    ['正在安装 Coo', '如果 Coo 安装完成'],
    ['正在安装 Coo', 'Coo 安装完成，Docker 仍在调试'],
  ];
  for (const [before, after] of cases) {
    const older = entry('older', before);
    const newer = entry('newer', after, 2);
    assert.equal(consolidate([older, newer], now, options).stats.superseded, 0, `${before} / ${after}`);
    assert.equal(older.supersededBy, undefined);
    assert.equal(older.weight, 4);
  }
});

test('无明确时间先后、非法时间和重复 ID 不生成覆盖关系', () => {
  for (const change of [{ t: '2026-12-01T10:00:00Z' }, { t: 'invalid' }, { id: 'older' }]) {
    const older = entry('older', '正在安装 Coo');
    const newer = entry('newer', 'Coo 安装完成', 2, change);
    assert.equal(consolidate([older, newer], now, options).stats.superseded, 0);
  }
});

test('pin/core/数字 core、显式有效期和治理版本都保持保护', () => {
  for (const protection of [
    { pin: true }, { level: 'core' }, { level: 10 }, { region: 'flash' },
    { validity: { validFrom: '2026-12-01T00:00:00Z' } },
    { validityHistory: [{ recordedAt: '2026-12-01T00:00:00Z' }] },
    { correctedFrom: 'original' }, { due: '2026-12-05T00:00:00Z' },
  ]) {
    for (const protectedIndex of [0, 1]) {
      const rows = [entry('older', '星团项目语音识别功能正在调试'), entry('newer', '星团项目语音识别功能调试完成', 2)];
      for (const row of rows) row.tags = ['语音'];
      Object.assign(rows[protectedIndex], protection);
      const { stats } = consolidate(rows, now, options);
      assert.equal(stats.superseded, 0);
      assert.equal(stats.merged, 0);
      assert.equal(rows[0].supersededBy, undefined);
      assert.equal(rows[0].weight, 4);
      assert.equal(isActiveEntry(rows[0]), true);
    }
  }
});

test('非活跃条目不作为前驱或后继', () => {
  for (const inactive of [{ state: 'pending' }, { state: 'archived' }, { state: 'superseded' }, { hidden: true }, { invalid: true }]) {
    for (const inactiveIndex of [0, 1]) {
      const rows = [entry('older', '正在安装 Coo'), entry('newer', 'Coo 装好了', 2)];
      Object.assign(rows[inactiveIndex], inactive);
      assert.equal(consolidate(rows, now, options).stats.superseded, 0);
    }
  }
});

test('纯重复仍沿用 shouldMerge，而不伪造进展链', () => {
  const rows = [entry('older', '正在安装 Coo'), entry('newer', '正在安装 Coo', 2)];
  for (const row of rows) row.tags = ['Coo'];
  const { stats } = consolidate(rows, now, options);
  assert.equal(stats.superseded, 0);
  assert.equal(stats.merged, 1);
  assert.equal(rows[1].dupOf, 'older');
});

test('默认重要度、自审和容量维护不会复活或再次降权旧版本', () => {
  const older = entry('older', '正在安装 Coo', 1, { wv: 2, hits: 20 });
  const newer = entry('newer', 'Coo 装好了', 2, { hits: 1 });
  const rows = [older, newer];
  assert.equal(consolidate(rows, now).stats.superseded, 1);
  assert.equal(older.weight, 1);
  assert.equal(older.level, 'normal');
  assert.equal(older.hidden, undefined);
  assert.equal(consolidate(rows, now).stats.superseded, 0);
  assert.equal(older.weight, 1);
  assert.deepEqual(selectRecallEntries(rows).entries.map((row) => row.id), ['newer']);
});
