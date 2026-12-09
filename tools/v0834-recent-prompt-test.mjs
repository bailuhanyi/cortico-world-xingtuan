import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { relativeWhen, shortWhen, parseMdLine } from '../src/memory/context.ts';
import { extractEntries, parseFlowLines } from '../src/memory/extract.ts';
import { MEMORY_LIMITS } from '../src/memory/budget.ts';
import { formatMemoryBlockRich } from '../src/memory/inject.ts';
import { formatRulesDigest, parseRules } from '../src/memory/rules.ts';
import { createFixture, frozenClock } from './e2e/harness.mjs';
import { entry } from './e2e/fixtures.mjs';

process.env.TZ = 'Asia/Shanghai';

const today = '2026-11-21T00:10:00+08:00';
const yesterday = '2026-11-20T23:50:00+08:00';
const idsOf = (output) => [...output.matchAll(/^\[([^\]]+)\]/gm)].map((match) => match[1]);
const rejected = (output, keyword) => {
  assert.match(output, /原因：.+\n当前：.+\n下一步：.+/);
  assert.match(output, keyword);
};

async function withFixture(entries, run) {
  const fixture = createFixture({ query: '浏览最近的记忆目录', entries, noRaw: true });
  const invoke = (name, args) => fixture.world.tools().find((tool) => tool.name === `xingtuan_${name}`).handler(args);
  try { await run(fixture.world, invoke); } finally { await fixture.close(); }
}

test('相对时间按本地日历日计算并处理跨年、夏令时和未来', () => {
  const now = Date.parse('2026-01-01T12:00:00+08:00');
  assert.equal(relativeWhen('2026-01-01T03:59:55Z', now), '刚刚');
  assert.equal(relativeWhen('2026-01-01T03:01:00Z', now), '59分钟前');
  assert.equal(relativeWhen('2026-01-01T03:00:00Z', now), '今天 11:00');
  assert.equal(relativeWhen('2025-12-31T15:59:00Z', now), '昨天 23:59');
  assert.equal(relativeWhen('2025-12-30T23:59:00+08:00', now), '前天 23:59');
  assert.equal(relativeWhen('2025-12-29T01:30:00+08:00', now), '3天前 (12-29 01:30)');
  assert.equal(relativeWhen('2026-01-01T04:01:01Z', now), '未来 01-01 12:01');
  assert.equal(relativeWhen('2025-12-31T23:59:59+08:00', Date.parse('2026-01-01T00:00:00+08:00')), '昨天 23:59');
  assert.equal(relativeWhen('invalidTtimestamp', now), shortWhen('invalidTtimestamp'));
  assert.equal(relativeWhen(undefined, now), '');
  assert.equal(relativeWhen('', now), '');
  process.env.TZ = 'America/New_York';
  try {
    assert.equal(relativeWhen('2026-03-08T00:10:00-05:00', Date.parse('2026-03-09T00:05:00-04:00')), '昨天 00:10');
    assert.equal(relativeWhen('2026-11-01T00:10:00-04:00', Date.parse('2026-11-02T00:05:00-05:00')), '昨天 00:10');
  } finally { process.env.TZ = 'Asia/Shanghai'; }
});

test('目录按已授权原始材料的本地日期、时间戳和来源浏览', async () => {
  const first = entry('a-speaker', '这两条的正文相同', { t: today });
  first.src.speaker = '合成甲';
  const second = entry('z-speaker', first.text, { t: '2026-11-20T16:10:00Z', tags: ['CaseTag'] });
  const older = entry('older', '前一个本地日', { t: yesterday });
  const thirdDay = entry('third-day', '第三个本地日', { t: '2026-11-19T23:59:00+08:00' });
  const expired = entry('expired', '历史有效期样本', { t: today, validity: { validTo: '2026-11-21T02:00:00Z' } });
  const excluded = [
    entry('other-chat', '跨会话样本', { t: today, src: { ...first.src, chat: '群（200000002）' } }),
    entry('derived', '派生样本', { t: today, tags: ['周反思'] }),
    entry('pending', '未生效样本', { t: today, state: 'pending' }),
    entry('duplicate-id', '歧义 id 甲', { t: today }),
    entry('duplicate-id', '歧义 id 乙', { t: today }),
    entry('bad-date', '无效时间样本', { t: 'invalid' }), expired,
  ];
  await withFixture([second, thirdDay, older, first, ...excluded], async (world, invoke) => frozenClock(async () => {
    const browse = (args = {}) => { world.onTurnEnded(); return invoke('memory', { mode: 'recent', ...args }); };
    const available = await browse();
    assert.match(available, /^【记忆目录 · 按时间】\n\[a-speaker\] 今天 00:10 · 私聊（100000001） \/ 合成甲 · /);
    assert.deepEqual(idsOf(available), ['a-speaker', 'z-speaker', 'older']);
    assert.match(available, /昨天 23:50/);
    assert.equal(world.lastMemoryReceipt.trigger, 'tool');
    assert.equal(world.lastMemoryReceipt.reasonCounts['assembly:recent'], 1);
    assert.equal(world.lastMemoryReceipt.reasonCounts['eligibility:ambiguous-id'], 2);
    assert.deepEqual(world.lastMemoryReceipt.delivered.map(({ id }) => id), idsOf(available));
    assert.deepEqual(idsOf(await browse({ days: 3 })), ['a-speaker', 'z-speaker', 'older', 'third-day']);
    assert.deepEqual(idsOf(await browse({ date: 'today', days: 14 })), ['a-speaker', 'z-speaker']);
    assert.deepEqual(idsOf(await browse({ date: 'yesterday', days: 1 })), ['older']);
    assert.deepEqual(idsOf(await browse({ date: '2026-11-21', source: '合成甲' })), ['a-speaker']);
    assert.deepEqual(idsOf(await browse({ source: 'CASEtag' })), ['z-speaker']);
    assert.deepEqual(idsOf(await browse({ source: 'fixture/older.md' })), ['older']);
    assert.deepEqual(idsOf(await browse({ source: '100000001' })), ['a-speaker', 'z-speaker', 'older']);
    rejected(await browse({ source: '200000002' }), /没检索到/);
    assert.equal(world.lastMemoryReceipt.delivery, 'empty');
    assert.deepEqual(world.lastMemoryReceipt.delivered, []);
    const historic = await browse({ date: 'today', asOf: '2026-11-21T01:00:00Z', source: 'expired' });
    assert.match(historic, /事实时点 2026-11-21T01:00:00.000Z\n\[expired\] 今天 00:10/);
    assert.match(await invoke('memory', { id: 'expired', offset: 0 }), /【正文分片 offset=0/);
    for (const args of [{ days: 0 }, { days: 15 }, { days: 1.5 }, { date: '2026-02-30' }, { id: 'older' }, { source: 1 }]) {
      rejected(await browse(args), /未读取记忆目录/);
      assert.equal(world.lastMemoryReceipt.delivery, 'blocked');
    }
    world.host = null;
    rejected(await browse({ source: '100000001', date: 'invalid' }), /可读会话无法确定/);
    assert.equal(world.lastMemoryReceipt.reasonCounts['request:missing-current-chat'], 1);
  }));
});

test('密集目录只交付完整行，提示收窄和续读，并独立于自动投递去重', async () => {
  const rows = Array.from({ length: 15 }, (_, index) => entry(`row-${String(index).padStart(2, '0')}`, '一行摘要\n'.repeat(20), { t: today }));
  await withFixture(rows, async (world, invoke) => frozenClock(async () => {
    assert.equal(world.deliveryBudget.commitAuto('private:100000001', rows.slice(0, 1), '自动投递'), true);
    world.deliveryBudget.read('占'.repeat(MEMORY_LIMITS.perRead - 440));
    const before = world.deliveryBudget.stats();
    const budget = world.deliveryBudget.availableRead();
    const output = await invoke('memory', { mode: 'recent', days: 1 });
    const ids = idsOf(output);
    assert.equal(ids[0], 'row-00');
    assert.ok(ids.length > 0 && ids.length < rows.length);
    assert.equal(output.split('\n').length, ids.length + 2);
    assert.match(output, /date=YYYY-MM-DD.*source=.*xingtuan_memory\(id=\.\.\., offset=0\)/);
    assert.ok(output.length <= budget);
    assert.equal(world.deliveryBudget.stats().readUsed - before.readUsed, output.length);
    assert.equal(world.deliveryBudget.stats().autoUsed, before.autoUsed);
    assert.equal(world.deliveryBudget.stats().seen, before.seen);
    assert.deepEqual(world.lastMemoryReceipt.delivered.map(({ id }) => id), ids);
    assert.equal(world.lastMemoryReceipt.reasonCounts['delivery:truncated'], rows.length - ids.length);
    world.onTurnEnded();
    assert.match(await invoke('memory', { id: ids[0], offset: 0 }), /【正文分片 offset=0.*】/);
    world.onTurnEnded();
    world.deliveryBudget.read('占'.repeat(MEMORY_LIMITS.perRead - 60));
    rejected(await invoke('memory', { mode: 'recent' }), /预算不足/);
    assert.equal(world.lastMemoryReceipt.delivery, 'blocked');
    assert.deepEqual(world.lastMemoryReceipt.delivered, []);
    world.deliveryBudget.read('占'.repeat(world.deliveryBudget.availableRead()));
    assert.equal(await invoke('memory', { mode: 'recent' }), '');
    assert.equal(world.lastMemoryReceipt.reasonCounts['request:read-budget'], 1);
  }));
});

test('常驻缓存按分钟和本地午夜失效，富格式保留历史月份标签', async () => {
  const original = entry('resident', '相对时间的常驻摘要', { t: '2026-11-20T15:58:00Z' });
  await withFixture([original], async (world) => {
    world.host.store.range()[0].ts = original.t;
    const render = (when) => frozenClock(() => world.memoryEnvBlock(), when);
    assert.match(await render('2026-11-20T15:58:10Z'), /刚刚/);
    const first = world.memoryBlockCache;
    await render('2026-11-20T15:59:09Z');
    assert.equal(world.memoryBlockCache, first);
    assert.match(await render('2026-11-20T15:59:10Z'), /1分钟前/);
    assert.equal(world.memoryBlockCache.expiresAt, Date.parse('2026-11-20T16:00:00Z'));
    assert.match(await render('2026-11-20T16:00:00Z'), /昨天 23:58/);
  });
  const expired = entry('historic', '这是保留历史标签的合成正文', { t: '2026-10-01T12:00:00+08:00', validity: { validTo: '2026-10-15' } });
  const block = formatMemoryBlockRich([expired], { nowMs: Date.parse('2026-11-01T12:00:00+08:00'), withContext: false });
  assert.match(block, /31天前 \(10-01 12:00\).*\[2026-10 · 已过期\]/);
});

test('提示词保留动态变量与规则正文，拒绝回执说明原因、状态和动作', async () => {
  const prompt = readFileSync(new URL('../ENV_PROMPT.md', import.meta.url), 'utf8');
  for (const name of ['song', 'mood', 'lastSong', 'memory']) assert.ok(prompt.includes(`{{xingtuan.${name}}}`));
  assert.doesNotMatch(prompt, /翻唱点歌|不要重复调/);
  const rules = parseRules('- 不主动发语音条。\n- 改代码前先备份。\n');
  const digest = formatRulesDigest(rules);
  assert.equal(digest, formatRulesDigest(rules));
  assert.match(digest, /铁律 · 必守/);
  assert.ok(digest.indexOf(rules[0].text) < digest.indexOf(rules[1].text));
  assert.match(formatRulesDigest(rules, 69), /还有 \d+ 条没铺开/);

  await withFixture([entry('no-raw', '合成的记忆摘要')], async (world, invoke) => frozenClock(async () => {
    for (const [name, args, keyword] of [
      ['song', {}, /没给歌名/], ['emotion', {}, /没有记到/], ['cost', {}, /读不到花费账本/],
      ['audit', {}, /没查出重复/], ['reflect', {}, /反思是空的/], ['review', { action: 'correct' }, /要给 id/],
      ['memory', { query: '月球火车无人售票站' }, /没检索到[\s\S]+词面与语义[\s\S]+mode='recent', days=3/],
      ['memory', { id: 'no-raw', offset: -1 }, /offset 必须/], ['evidence', { query: '这个' }, /指代还不明确/],
      ['evidence', { id: 'no-raw' }, /没找到存档原文[\s\S]+原话查不到/],
    ]) {
      world.onTurnEnded();
      rejected(await invoke(name, args), keyword);
    }
    assert.equal(world.lastMemoryReceipt.reasonCounts['assembly:summary-without-raw'], 1);
  }));
});

test('精排模型缺失时保留语义候选并说明排序状态', async () => {
  const candidate = entry('semantic', '合成候选描述了展会入口与检票位置');
  await withFixture([candidate], async (world, invoke) => frozenClock(async () => {
    world.hybridRecallFor = async () => ({ hits: [{ ...candidate, semantic: true }], degradeReason: 'ok', rerankDegraded: 'model_missing' });
    const output = await invoke('memory', { query: '访客从哪边进场' });
    assert.match(output, /\[semantic\][\s\S]+精排模型未就绪/);
    assert.deepEqual(world.lastMemoryReceipt.delivered.map(({ id }) => id), ['semantic']);
  }));
});

test('她自己.md 手写笔记可解析入库与补上下文，非她自己会话仍跳过无说话人行', () => {
  const md = [
    '## 提炼稿',
    '- **ai味**：不要这么写',
    '- 16:44 看了示例视频那期（BV1xx000001）。下午连着看的两部片子结尾撞一块。',
    '- 17:33:13 **青**(QQ:100000002)：四个都动了？',
  ].join('\n');
  assert.equal(parseFlowLines(md, { date: '2026-12-06', chat: '示例群' }).length, 1);
  const rows = parseFlowLines(md, { date: '2026-12-06', chat: '她自己', selfName: '青' });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].time, '16:44:00');
  assert.equal(rows[0].speaker, '青');
  const entries = extractEntries(md, { date: '2026-12-06', chat: '她自己', file: '2026-12-06/她自己.md', selfName: '青' });
  assert.ok(entries.some((e) => e.region === 'self' && e.t === '2026-12-06T16:44:00' && e.text.includes('BV1xx000001')));
  assert.equal(parseMdLine('- 16:44 看了死亡蠕虫那期', 3)?.t, '16:44');
});

test('单回合连续多次调用 xingtuan_memory 不误触发 perRead 预算不足', async () => {
  assert.ok(MEMORY_LIMITS.perRead >= 3000);
  const items = Array.from({ length: 8 }, (_, i) => entry(`m${i}`, `第${i}条关于玻璃浮球和蒙古虫子视频的记录内容比较长用来占用单次返回预算${'啊'.repeat(30)}`, {
    t: `2026-11-20T16:0${i}:00+08:00`,
  }));
  await withFixture(items, async (world, invoke) => frozenClock(async () => {
    const r1 = await invoke('memory', { mode: 'recent', days: 3 });
    const r2 = await invoke('memory', { query: '玻璃浮球' });
    const r3 = await invoke('memory', { query: '蒙古虫子' });
    assert.doesNotMatch(r1, /预算不足/);
    assert.doesNotMatch(r2, /预算不足/);
    assert.doesNotMatch(r3, /预算不足/);
  }));
});
