import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, isAbsolute } from 'node:path';
import { extractAtomicFacts, extractEntries } from '../src/memory/extract.ts';
import { appendEntries, loadEntries } from '../src/memory/store.ts';
import { coreQuery, resolveTimeWindow } from '../src/memory/timequery.ts';
import { recallPool, recallReranked, coverageOf } from '../src/memory/rerank.ts';
import { hybridRecall, rrfFuse, semanticHitOf } from '../src/memory/semantic.ts';
import { createFixture, frozenClock } from './e2e/harness.mjs';
import { entry } from './e2e/fixtures.mjs';

const query = '我去了趟琉球，那个视频讲了什么';
const numbered = [
  '①我决定把插件测试结果保存在项目笔记里面，方便后续逐项核对',
  '②上下文长度压缩之后细节容易丢失',
  '③工具多到选工具本身变慢',
  '④我准备先整理常用工具再继续测试，并记录每次调用的耗时',
];
const extractOpts = { date: '2026-12-06', chat: '她自己', file: '2026-12-06/她自己.md' };
const options = (extra = {}) => ({ memoryDir: '', mode: 'tool', deadlineMs: Date.now() + 300, ...extra });
const backend = (hits, extra = {}) => ({ ready: () => 'ok',
  semantic: async () => ({ hits, cos: hits[0]?.seed ?? 0, pool: hits.length }), ...extra });
const lexical = (row, score = 0.9) => ({ ...semanticHitOf(row, score), semantic: false, lex: score });

test('A：15:13 长清单保留四项，②③不依赖谓词表，正文和出处保持稳定', () => {
  const text = numbered.join('；');
  const facts = extractAtomicFacts(text, true);
  assert.equal(facts.filter((fact) => /^[①②③④]/.test(fact)).length, 4);
  for (const fact of numbered.slice(0, 3)) assert.ok(facts.includes(fact));
  const content = `- 15:13 ${text}`;
  const rows = extractEntries(content, extractOpts);
  assert.deepEqual(rows, extractEntries(content, extractOpts));
  assert.ok(rows.every((row) => row.text.length <= 80));
  assert.ok(rows.some((row) => row.text === numbered[2]));
  for (const row of rows) {
    assert.equal(row.t, '2026-12-06T15:13:00');
    assert.equal(row.src.file, extractOpts.file);
    assert.equal(row.src.line, 1);
    assert.equal(row.region, 'self');
  }
});

test('A：圈号和两项以上阿拉伯数字清单至多六条，普通自述仍至多三条', () => {
  const bodies = Array.from({ length: 8 }, (_, index) => `我计划完成第${index + 1}项独立任务并记录结果`);
  for (const suffix of ['.', '、', ')', '）']) {
    const facts = extractAtomicFacts(bodies.map((body, index) => `${index + 1}${suffix}${body}`).join(' '), true);
    assert.equal(facts.length, 6, suffix);
    assert.ok(facts.every((fact) => fact.length <= 80));
  }
  const circled = bodies.map((body, index) => `${'①②③④⑤⑥⑦⑧'[index]}${body}`).join('');
  assert.equal(extractAtomicFacts(circled, true).length, 6);
  assert.equal(extractAtomicFacts(bodies.join('；'), true).length, 3);
  assert.equal(extractAtomicFacts(`1.${bodies.join('；')}`, true).length, 3);
  assert.equal(extractAtomicFacts(bodies.map((body) => `${body}版本1.23`).join('；'), true).length, 3);
  assert.ok(extractAtomicFacts(`①${'独立任务的内容很明确'.repeat(12)}；②工具多到选工具本身变慢`, true).every((fact) => fact.length <= 80));
});

test('A：编号正文至少六字，过滤纯语气、标点和空提及，短编号条目不并回前项', () => {
  assert.deepEqual(extractAtomicFacts('①工具选择逐渐变慢；②上下文细节丢失', false), ['①工具选择逐渐变慢', '②上下文细节丢失']);
  assert.deepEqual(extractAtomicFacts('①工具选择变慢；②上下文缩短了', false), ['①工具选择变慢', '②上下文缩短了']);
  assert.deepEqual(extractAtomicFacts('①哈嗯哦啊哎草；②！！！！！！；③短正文；④@123456789；⑤工具多到选工具本身变慢', true), ['⑤工具多到选工具本身变慢']);
  assert.deepEqual(extractAtomicFacts('①哈嗯哦啊哎草；②！！！！！！；③短正文；④@123456789', true), []);
});

test('A：追加重抽保留既有 id，只补缺失编号命题，同版重放零新增', () => {
  const directory = mkdtempSync(join(tmpdir(), 'xingtuan-v0834-ab-'));
  try {
    const file = join(directory, 'entries.jsonl');
    const rows = extractEntries(`- 15:13 ${numbered.slice(0, 3).concat('④我决定以后每天整理常用工具并记录耗时').join('；')}`, extractOpts);
    const existing = rows.filter((row) => /^[①④]/.test(row.text)).map((row, index) => ({ ...row, id: `legacy-${index}` }));
    assert.equal(existing.length, 2);
    assert.equal(appendEntries(file, existing, { dedupMode: 'noop' }).added, 2);
    assert.equal(appendEntries(file, rows, { dedupMode: 'noop' }).added, 2);
    const stored = loadEntries(file);
    assert.equal(stored.length, 4);
    for (const old of existing) assert.equal(stored.find((row) => row.text === old.text).id, old.id);
    assert.equal(appendEntries(file, rows, { dedupMode: 'noop' }).added, 0);
  } finally {
    const child = relative(tmpdir(), directory);
    assert.ok(child && !child.startsWith('..') && !isAbsolute(child));
    rmSync(directory, { recursive: true, force: true });
  }
});

test('B：只剥指代媒体问句结构，保留真实的视频、片子主题与时间解析', () => {
  assert.equal(coreQuery(query), '琉球');
  for (const pointer of ['那个', '这期', '那期', '那部', '这部', '这个']) {
    for (const media of ['视频', '片子']) {
      for (const verb of ['讲', '说', '聊', '写']) {
        assert.equal(coreQuery(`琉球 ${pointer}${media}${verb}了什么`), '琉球');
      }
    }
  }
  assert.equal(coreQuery('视频通话设置'), '视频通话设置');
  assert.equal(coreQuery('琉球视频剪辑'), '琉球视频剪辑');
  assert.equal(coreQuery('片子字幕设置'), '片子字幕设置');
  assert.ok(coreQuery('那个视频剪辑设置').includes('视频'));
  assert.equal(coreQuery('那个视频讲了什么'), '');
  assert.equal(coreQuery(`昨天${query}`), '琉球');
  assert.equal(resolveTimeWindow(`昨天${query}`, new Date('2026-12-06T12:00:00+08:00')).label, '昨天');
});

test('B：核心查询单独定覆盖度，原句和别名仍参与召回，空核心沿用旧权重', async () => frozenClock(async () => {
  const rows = [entry('noise', '那个视频讲了什么我忘了，下次可以再看一遍'), entry('ryukyu', '纪录片介绍琉球王国的历史与海上贸易')];
  const common = { cap: 2, stripEcho: false, covMin: 0.18, queries: ['那个视频讲了什么'] };
  const original = recallReranked(rows, query, common);
  assert.equal(original.hits[0].id, 'noise');
  const primaryQuery = coreQuery(query);
  assert.ok(coverageOf(rows, rows[1].text, primaryQuery) > coverageOf(rows, rows[1].text, query));
  const pool = recallPool(rows, query, { ...common, primaryQuery });
  assert.ok(pool.some((hit) => hit.id === 'noise'));
  assert.ok(pool.some((hit) => hit.id === 'ryukyu'));
  const ranked = recallReranked(rows, query, { ...common, primaryQuery });
  assert.deepEqual(ranked.hits.map((hit) => hit.id), ['ryukyu']);
  assert.deepEqual(recallReranked(rows, query, { ...common, primaryQuery: ' ' }), original);
  assert.deepEqual(recallReranked(rows, query, { ...common, primaryQuery: query }), original);
  const aliased = recallReranked(rows, query, { ...common, primaryQuery, aliases: new Map([['noise', [query]]]) });
  assert.ok(aliased.hits.some((hit) => hit.id === 'noise' && hit.alias));
  const originals = [entry('primary', '记忆星团更新了，影响不小'), entry('variant', '你会不会想起那个会说杂鱼的小蛋糕')];
  assert.deepEqual(recallReranked(originals, '记忆星团 更新', { covMin: 0.5, cap: 3, stripEcho: false, queries: ['想起'] }).hits.map((hit) => hit.id), ['primary', 'variant']);
}));

test('B：tool 精排关闭、缺模型、忙碌、阶段超时、异常与坏分数均保护 RRF 同分', async () => {
  const rows = [entry('noise', '那个视频讲了什么我忘了'), entry('ryukyu', '纪录片介绍琉球王国历史'), entry('low', '琉球的弱语义候选')];
  const lex = [lexical(rows[0])];
  const sem = [semanticHitOf(rows[1], 0.9), semanticHitOf(rows[2], 0.55)];
  const before = structuredClone([lex, sem]);
  assert.deepEqual(rrfFuse(lex, sem).map((hit) => hit.id), ['noise', 'ryukyu', 'low']);
  const cases = [
    [{ rerankEnabled: false }, {}, undefined],
    [{ rerankEnabled: true }, { rerankAvailable: () => false }, 'model_missing'],
    ...['busy', 'timeout', 'error'].map((reason) => [{ rerankEnabled: true }, { rerank: async (_query, _texts, opts) => { opts.onDegrade(reason); return null; } }, reason]),
    [{ rerankEnabled: true, rerankTimeoutMs: 10 }, { rerank: () => new Promise(() => {}) }, 'timeout'],
    [{ rerankEnabled: true }, { rerank: async () => { throw Error('unavailable'); } }, 'error'],
    [{ rerankEnabled: true }, { rerank: async () => [NaN] }, 'error'],
  ];
  for (const [setting, overrides, reason] of cases) {
    const result = await hybridRecall(rows, query, lex, options(setting), backend(sem, overrides));
    assert.equal(result.degradeReason, 'ok');
    assert.equal(result.rerankDegraded, reason);
    assert.deepEqual(result.hits.map((hit) => hit.id), ['ryukyu', 'noise']);
    assert.equal(result.hits[0].rrfScore, result.hits[1].rrfScore);
    assert.equal(result.hits[0].final, 0.9);
  }
  assert.deepEqual([lex, sem], before);
});

test('B：只改 tool 未精排同分，自动模式、成功精排、不相等 RRF 与总超时维持原契约', async () => {
  const rows = [entry('noise', '那个视频讲了什么我忘了'), entry('ryukyu', '纪录片介绍琉球王国历史')];
  const lex = [lexical(rows[0])];
  const sem = [semanticHitOf(rows[1], 0.9)];
  const auto = await hybridRecall(rows, query, lex, options({ mode: 'auto', semanticAuto: true }), backend(sem));
  assert.deepEqual(auto.hits.map((hit) => hit.id), ['noise', 'ryukyu']);
  const reranked = await hybridRecall(rows, query, lex, options({ rerankEnabled: true }), backend(sem, { rerank: async () => [0.95, 0.85] }));
  assert.deepEqual(reranked.hits.map((hit) => hit.id), ['noise', 'ryukyu']);
  const unequal = await hybridRecall(rows, query, lex, options(), backend([...sem, semanticHitOf(rows[0], 0.7)]));
  assert.deepEqual(unequal.hits.map((hit) => hit.id), ['noise', 'ryukyu']);
  assert.ok(unequal.hits[0].rrfScore > unequal.hits[1].rrfScore);
  const expired = await hybridRecall(rows, query, lex, options({ deadlineMs: Date.now() - 1 }), backend(sem));
  assert.equal(expired.hits, lex);
  assert.equal(expired.degradeReason, 'timeout');
});

test('B：同分高余弦依据原始语义映射，不能借用词面 seed；无核心词面也保留语义救援', async () => {
  const rows = [entry('weak', '海岛旅行的旧记忆'), entry('high', '冲绳王国的海上贸易历史')];
  const lex = [lexical(rows[0], 0.99), lexical(rows[1], 0.1)];
  const sem = [semanticHitOf(rows[1], 0.9), semanticHitOf(rows[0], 0.55)];
  const result = await hybridRecall(rows, query, lex, options(), backend(sem));
  assert.equal(result.hits[0].rrfScore, result.hits[1].rrfScore);
  assert.deepEqual(result.hits.map((hit) => hit.id), ['high', 'weak']);
  const rescue = await hybridRecall(rows, query, [lex[0]], options(), backend([sem[0]]));
  assert.deepEqual(rescue.hits.map((hit) => hit.id), ['high', 'weak']);
});

test('B：主动 recall 实际链路在 Top-1 截断前使用核心覆盖度，仍向语义传原句', async () => {
  const rows = [entry('noise', '那个视频讲了什么我忘了，下次可以再看一遍'), entry('ryukyu', '纪录片介绍琉球王国的历史与海上贸易')];
  const fixture = createFixture({ query, entries: rows, noRaw: true });
  try {
    await frozenClock(async () => {
      fixture.cfg.memory.recall.topK = 1;
      fixture.cfg.memory.recall.expand = { enabled: false };
      const baseline = await fixture.world.recall(query);
      assert.deepEqual(baseline.hits.map((hit) => hit.id), ['ryukyu']);
      const seen = [];
      fixture.world.hybridRecallFor = async (entries, original, lex, queries, deadlineMs, opts) => {
        seen.push({ original, lex, queries, opts });
        return hybridRecall(entries, original, lex, { ...options(), ...opts, semanticAuto: true, deadlineMs }, backend([semanticHitOf(rows[1], 0.9)], {
          semantic: async (_entries, semanticQuery) => {
            assert.equal(semanticQuery, query);
            return { hits: [semanticHitOf(rows[1], 0.9)], cos: 0.9, pool: rows.length };
          },
        }));
      };
      const result = await fixture.world.recall(query);
      assert.equal(seen[0].original, query);
      assert.equal(seen[0].opts.primaryQuery, '琉球');
      assert.ok(seen[0].queries.includes('琉球'));
      assert.deepEqual(seen[0].lex.map((hit) => hit.id), ['ryukyu']);
      assert.deepEqual(result.hits.map((hit) => hit.id), ['ryukyu']);
    });
  } finally { await fixture.close(); }
});

test('长句原子拆分片段存在未展开同出处兄弟条目时，提示用 xingtuan_evidence 查看完整原话', async () => {
  const rows = [
    entry('atom-1', '①消息积压要一句摘要别让我赌', { src: { file: '2026-12-06/她自己.md', line: 75, speaker: '青', chat: '私聊（100000001）' } }),
    entry('atom-2', '②记忆只能靠词面撞，BV 号没记就答错', { src: { file: '2026-12-06/她自己.md', line: 75, speaker: '青', chat: '私聊（100000001）' } }),
  ];
  const fixture = createFixture({ query: '消息积压摘要', entries: rows, noRaw: true });
  try {
    await frozenClock(async () => {
      const tool = fixture.tools.find((t) => t.name === 'xingtuan_memory');
      const output = await tool.handler({ query: '消息积压摘要' });
      assert.match(output, /\[atom-1\]/);
      assert.match(output, /同出处还有未展开片段[\s\S]*xingtuan_evidence\(id="atom-1"\)/);
    });
  } finally { await fixture.close(); }
});
