import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { formatMemoryBlockRich, formatMemoryBlock } from '../src/memory/inject.ts';
import { MEMORY_LIMITS, MemoryDeliveryBudget, fitBlocks, fitText } from '../src/memory/budget.ts';
import { primaryMaterials, isDerived, derivationFor } from '../src/memory/derived.ts';
import { renderRoadmap, refreshRoadmaps, monthRows } from '../src/memory/roadmap.ts';
import { entryReadable } from '../src/memory/source.ts';
import { ingestJournal } from '../src/memory/journal.ts';
import { XingTuanWorld } from '../src/world.ts';
import { XINGTUAN_DEFAULTS } from '../src/config.ts';
import { loadEntries } from '../src/memory/store.ts';
import { extractEntries, normalizeTimeWords } from '../src/memory/extract.ts';

const mk = (id, text, extra = {}) => ({ id, text, t: new Date(Date.now() - 86400000).toISOString().slice(0, 19), region: 'fact', level: 'normal', weight: 4, hits: 0, lastHitAt: '', tags: [], valence: 0,
  src: { file: '2026-11-19/私聊.md', line: 1, speaker: '主人', speakerId: '100000001', chat: '私聊（100000001）' }, ...extra });
function fixture(entries = []) {
  const dir = mkdtempSync(join(tmpdir(), 'xingtuan-context-'));
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = dir; cfg.memory.ownerId = '100000001'; cfg.memory.recall.semantic = false;
  cfg.memory.recall.maxMs = 10000; cfg.memory.filter.enabled = false; cfg.memory.rules.enabled = false;
  cfg.memory.recall.covMin = 0.1;
  writeFileSync(join(dir, 'entries.jsonl'), entries.length ? entries.map(JSON.stringify).join('\n') + '\n' : '');
  const world = new XingTuanWorld({ cfg, secret: () => '' });
  let events = []; const pushed = [];
  world.host = { log: { info() {}, warn() {}, debug() {} }, store: { latestCursor: () => events.at(-1)?.cursor ?? 0, range: ({ fromCursor }) => events.filter((e) => e.cursor >= fromCursor) }, pushEvent: async (e) => { pushed.push(e); } };
  return { dir, cfg, world, pushed, setEvents(value) { events = value; }, async close() { await world.stop(); rmSync(dir, { recursive: true }); } };
}
const query = '地图增加夜市地点';
const event = (cursor = 1) => ({ cursor, type: 'desktop-pet.message', source: 'desktop-pet', origin: 'external', ts: new Date().toISOString(), text: query, meta: { text: query } });

test('富格式严格预算：长尾表、前后文、超长元数据、零与非有限上限', () => {
  const hit = mk('e1', '地图中增加一个新的地点并更新夜市描写。');
  for (const cap of [0, 1, 20, 80, 200, 520, 1600]) {
    const result = formatMemoryBlockRich([hit, { ...hit, src: { ...hit.src, speaker: '长'.repeat(2000) } }], { maxChars: cap, tail: '附加人物表：' + '测试内容'.repeat(1000) });
    assert.ok(result.length <= cap, `${result.length}>${cap}`);
    assert.ok(formatMemoryBlock([hit], { maxChars: cap }).length <= cap);
  }
  assert.ok(formatMemoryBlockRich([hit], { maxChars: Infinity }).length <= 1200);
});
test('装不下的条目计入未展开；正文与出处一起取舍', () => {
  const hit = mk('e1', '地图增加夜市地点，并补充素材库。');
  const result = formatMemoryBlockRich([{ ...hit, src: { ...hit.src, speaker: '长'.repeat(1000) } }, hit], { maxChars: 200 });
  assert.match(result, /出处/); assert.match(result, /还有 1 条未展开/);
});
test('前后文也计入硬上限', async () => {
  const f = fixture();
  try {
    mkdirSync(join(f.dir, '2026-11-19'));
    writeFileSync(join(f.dir, '2026-11-19', '私聊.md'), '- 10:00:00 **主人**：' + '地图'.repeat(100) + '\n- 10:00:01 **主人**：夜市增加灯光\n- 10:00:02 **主人**：' + '灯光'.repeat(100));
    const hit = mk('e', '夜市增加灯光', { src: { ...mk('x', '').src, line: 2 } });
    const result = formatMemoryBlockRich([hit], { maxChars: 160, memoryDir: f.dir, withContext: true });
    assert.ok(result.length <= 160); assert.match(result, /出处/);
  } finally { await f.close(); }
});
test('常驻总预算按整块取舍，保留铁律完整文字', () => {
  const rules = '铁律：不能删除原文';
  const result = fitBlocks([rules, '风格'.repeat(1000), '近期记忆'], 50);
  assert.ok(result.length <= 50); assert.match(result, /铁律：不能删除原文/); assert.match(result, /近期记忆/);
  assert.ok(fitText('长'.repeat(1000), 100).length <= 100);
});
test('自动去重按会话、ID、版本和正文；失败可释放，新上下文清零', () => {
  const budget = new MemoryDeliveryBudget(); const e = mk('e1', '地图');
  assert.equal(budget.commitAuto('private:1', [e], '提示'), true);
  assert.equal(budget.unseen('private:1', [e]).length, 0);
  assert.equal(budget.unseen('private:2', [e]).length, 1);
  assert.equal(budget.unseen('private:1', [{ ...e, rev: 2 }]).length, 1);
  budget.cancelAuto('private:1', [e], '提示'); assert.equal(budget.unseen('private:1', [e]).length, 1);
  budget.commitAuto('private:1', [e], '提示'); budget.endTurn(); assert.equal(budget.unseen('private:1', [e]).length, 0);
  budget.resetContext(); assert.equal(budget.stats().autoUsed, 0);
});
test('读取每轮及跨轮累计有限；自动额度独立；并发预占不能越界', () => {
  const budget = new MemoryDeliveryBudget();
  assert.deepEqual(MEMORY_LIMITS, { resident: 1800, perRead: 10000, autoBlock: 520, autoPerContext: 6000, readsPerContext: 50000 });
  assert.equal(budget.read('字'.repeat(MEMORY_LIMITS.perRead + 500)).length, MEMORY_LIMITS.perRead);
  assert.equal(budget.availableRead(), 0);
  for (let i = 0; i < 6; i++) { budget.endTurn(); budget.read('字'.repeat(MEMORY_LIMITS.perRead)); }
  assert.equal(budget.stats().readUsed, MEMORY_LIMITS.readsPerContext);
  assert.equal(budget.commitAuto('x', [], '字'.repeat(6000)), true);
  assert.equal(budget.commitAuto('y', [], '字'), false);
  assert.equal(budget.autoAvailable(), 0);
});
test('单轮用尽后原话核对最多保底 600 字，仍累计上下文额度', async () => {
  const raw = '我被凶了先想对方是不是今天不顺。' + '继续核对原话。'.repeat(2000);
  const entry = mk('evidence-reserve', raw, { t: '2026-11-19T10:00:00' });
  const f = fixture([entry]);
  try {
    f.setEvents([event()]);
    f.world.governance().indexArchive({ chat: entry.src.chat, day: '2026-11-19', file: entry.src.file,
      content: `- 10:00:00 **主人**(QQ:100000001)：${raw}\n`, entries: [entry] });
    const tools = f.world.tools();
    const memory = tools.find((tool) => tool.name === 'xingtuan_memory');
    const evidence = tools.find((tool) => tool.name === 'xingtuan_evidence');
    const page = await memory.handler({ id: entry.id });
    assert.match(page, /【分片结束】/);
    assert.ok(f.world.deliveryBudget.availableRead() < 80);
    f.world.deliverRead('字'.repeat(MEMORY_LIMITS.perRead));
    assert.equal(f.world.deliveryBudget.availableRead(), 0);
    const before = f.world.deliveryBudget.stats().readUsed;
    const result = await evidence.handler({ id: entry.id });
    assert.match(result, /存档原话 \[raw:/);
    assert.match(result, /我被凶了先想对方是不是今天不顺/);
    assert.match(result, /【分片结束】/);
    assert.ok(result.length <= 600);
    assert.equal(f.world.deliveryBudget.stats().readUsed, before + result.length);
    assert.match(await memory.handler({ id: entry.id }), /原因：预算不足/);
    const nextOffset = Number(/end=(\d+)/.exec(result)[1]);
    const next = await evidence.handler({ id: entry.id, offset: nextOffset });
    assert.match(next, new RegExp(`offset=${nextOffset} end=`));
    assert.ok(next.length <= 600);
    assert.match(await evidence.handler({ id: entry.id, offset: -1 }), /offset 必须/);
    f.world.deliveryBudget.restore({ version: 1, autoUsed: 0, readUsed: MEMORY_LIMITS.readsPerContext - 79, seen: [] });
    assert.match(await evidence.handler({ id: entry.id }), /原因：预算不足/);
    f.world.deliveryBudget.restore({ version: 1, autoUsed: 0, readUsed: MEMORY_LIMITS.readsPerContext, seen: [] });
    assert.match(await evidence.handler({ id: entry.id }), /原因：预算不足/);
    assert.equal(f.world.deliveryBudget.stats().readUsed, MEMORY_LIMITS.readsPerContext);
  } finally { await f.close(); }
});
test('新用户消息兜底结束上一轮，冷却及关闭自动注入也重置；内部事件不重置', async () => {
  const f = fixture();
  try {
    f.cfg.memory.recall.autoInject = false;
    f.world.deliveryBudget.read('字'.repeat(MEMORY_LIMITS.perRead));
    f.world.readFrame = { chat: 'private:100000001', temporal: { asOf: 1 } };
    const previousTurn = f.world.receiptTurn;
    f.setEvents([{ ...event(1), origin: 'internal', source: 'xingtuan' }]);
    await f.world.autoRecallTick();
    assert.equal(f.world.deliveryBudget.stats().turnUsed, MEMORY_LIMITS.perRead);
    f.setEvents([{ ...event(2), source: 'xingtuan' }]);
    await f.world.autoRecallTick();
    assert.equal(f.world.deliveryBudget.stats().turnUsed, MEMORY_LIMITS.perRead);
    f.setEvents([event(3)]); await f.world.autoRecallTick();
    assert.equal(f.world.deliveryBudget.stats().turnUsed, 0);
    assert.equal(f.world.deliveryBudget.stats().readUsed, MEMORY_LIMITS.perRead);
    assert.equal(f.world.readFrame, null);
    assert.notEqual(f.world.receiptTurn, previousTurn);
    f.world.deliveryBudget.read('新轮读取');
    await f.world.autoRecallTick();
    assert.equal(f.world.deliveryBudget.stats().turnUsed, 4);
    f.cfg.memory.recall.autoInject = true;
    f.world.lastAutoRecallAt = Date.now();
    f.setEvents([{ ...event(4), type: 'qq.message', source: 'qq' }]);
    await f.world.autoRecallTick();
    assert.equal(f.world.deliveryBudget.stats().turnUsed, 0);
    assert.equal(f.world.deliveryBudget.stats().readUsed, MEMORY_LIMITS.perRead + 4);
  } finally { await f.close(); }
});
test('超过 50000 字符的正文跨轮续读受累计预算限制，交接后可继续', async () => {
  const text = '山雾彼端的灯火'.repeat(Math.ceil(MEMORY_LIMITS.readsPerContext / 7) + 3000);
  const f = fixture([mk('context-cap', text)]);
  try {
    f.setEvents([event()]);
    const tool = f.world.tools().find((item) => item.name === 'xingtuan_memory');
    let offset = 0;
    for (let count = 0; count < 10; count++) {
      const output = await tool.handler({ id: 'context-cap', offset });
      if (!output.includes('【正文分片')) break;
      const page = /【正文分片 offset=(\d+) end=(\d+) total=(\d+)】\n([\s\S]*?)\n【分片结束】/.exec(output);
      assert.ok(page, output);
      assert.equal(Number(page[1]), offset);
      assert.equal(page[4], text.slice(offset, Number(page[2])));
      offset = Number(page[2]);
      f.world.onTurnEnded();
    }
    assert.ok(offset > 0 && offset < text.length);
    assert.ok(f.world.deliveryBudget.stats().readUsed <= MEMORY_LIMITS.readsPerContext);
    assert.match(await tool.handler({ id: 'context-cap', offset }), /原因：预算不足/);
    f.world.onHandoffEnded();
    assert.match(await tool.handler({ id: 'context-cap', offset }), new RegExp(`offset=${offset} end=`));
  } finally { await f.close(); }
});
test('泛指心法的今天在归一化和抽取后保留；具体时点仍替换', () => {
  const text = '被凶了先想对方是不是今天不顺';
  assert.equal(normalizeTimeWords(text, '2026-12-09'), text);
  const entries = extractEntries(`- 10:00:00 **主人**(QQ:100000001)：${text}\n`,
    { date: '2026-12-09', chat: '私聊（100000001）', file: '2026-12-09/私聊.md', ownerId: '100000001' });
  assert.equal(entries.length, 1);
  assert.match(entries[0].text, /今天不顺/);
  assert.doesNotMatch(entries[0].text, /12月9日/);
  assert.equal(normalizeTimeWords('如果今天晚上有空就吃火锅', '2026-12-09'), '如果12月9日晚上有空就吃火锅');
});
test('重启可恢复去重与累计；损坏状态保守停止，交接可重置', () => {
  const first = new MemoryDeliveryBudget(); const e = mk('e', '地图'); first.commitAuto('x', [e], '消息'); first.read('查询');
  const second = new MemoryDeliveryBudget(); second.restore(first.snapshot());
  assert.equal(second.unseen('x', [e]).length, 0); assert.equal(second.stats().readUsed, 2);
  second.restore({ bad: true }); assert.equal(second.autoAvailable(), 0); assert.equal(second.availableRead(), 0);
  second.resetContext(); assert.ok(second.autoAvailable() > 0);
});
test('真实世界接线：自动消息临时、重复不再推送；失败不占额度，交接恢复', async () => {
  const f = fixture([mk('map1', '我把地图增加了夜市地点，还写了小吃摊和灯光。')]);
  try {
    f.setEvents([event()]); await f.world.autoRecallTick();
    assert.equal(f.pushed.length, 1); assert.equal(f.pushed[0].ephemeral, true); assert.ok(f.pushed[0].text.length <= 520);
    f.world.lastAutoRecallAt = 0; f.setEvents([event(2)]); await f.world.autoRecallTick(); assert.equal(f.pushed.length, 1);
    f.world.onHandoffEnded(); f.world.lastAutoRecallAt = 0; f.setEvents([event(3)]); await f.world.autoRecallTick(); assert.equal(f.pushed.length, 2);
    f.world.onHandoffEnded(); f.world.lastAutoRecallAt = 0; f.setEvents([event(4)]);
    f.world.host.pushEvent = async () => { throw Error('delivery'); };
    await f.world.autoRecallTick(); assert.equal(f.world.deliveryBudget.stats().seen, 0);
  } finally { await f.close(); }
});
test('周反思明确排除旧反思和日记；保存原始材料指纹；拒绝再摘要', async () => {
  const initial = [1, 2, 3, 4].map((i) => mk(`p${i}`, `我记得第${i}件具体的小事发生了`, { t: new Date(Date.now() - 3600000).toISOString(), imp: i }));
  initial.push(mk('diary', '日记记述', { tags: ['日记'], imp: 9999 }));
  initial.push(mk('old-reflection', '旧反思总结', { tags: ['周反思'], imp: 99999, t: new Date(Date.now() - 23 * 3600000).toISOString() }));
  const f = fixture(initial);
  try {
    f.cfg.memory.reflect = { enabled: true, everyDays: 1, hour: 0, materialCount: 8 };
    await f.world.reflectTick(); assert.equal(f.pushed.length, 1);
    assert.doesNotMatch(f.pushed[0].text, /日记记述|旧反思总结/);
    const tool = f.world.tools().find((t) => t.name === 'xingtuan_reflect');
    assert.match(await tool.handler({ text: '我从这次经历学会先检查出处再下结论。', sourceIds: ['old-reflection'] }), /没写入/);
    const source = f.world.reflectionMaterials[0];
    assert.match(await tool.handler({ text: '我从这次经历学会先检查出处再下结论。', sourceIds: [source.id] }), /已写进记忆/);
    const derived = loadEntries(join(f.dir, 'entries.jsonl')).at(-1);
    assert.equal(derived.derivation.depth, 1); assert.equal(derived.derivation.sourceRefs[0].entryId, source.id); assert.equal(derived.derivation.sourceRefs[0].textHash.length, 64);
    assert.equal(derived.derivation.verified, false); assert.equal(primaryMaterials([derived]).length, 0);
  } finally { await f.close(); }
});
test('无材料的反思和日记保留为未关联自述，旧库不自动补依据', async () => {
  const f = fixture();
  try {
    const tool = f.world.tools().find((t) => t.name === 'xingtuan_reflect');
    await tool.handler({ text: '我希望以后做事更仔细一点，这是自己的想法。' });
    let derived = loadEntries(join(f.dir, 'entries.jsonl')).at(-1);
    assert.equal(derived.derivation.basis, 'unlinked-self-report');
    const journal = join(f.dir, 'actual-journal.jsonl'); writeFileSync(journal, '\n' + JSON.stringify({ ts: new Date().toISOString(), text: '我今天决定做事情之前先核对原文。' }) + '\n');
    ingestJournal({ memoryDir: f.dir, journalFile: journal });
    derived = loadEntries(join(f.dir, 'entries.jsonl')).at(-1);
    assert.equal(derived.derivation.basis, 'unlinked-self-report'); assert.equal(derived.src.archivedPath, journal);
    assert.equal(derived.src.line, 2); assert.equal(derived.derivation.documentRef.sha256.length, 64);
    assert.equal(isDerived(mk('legacy', '旧反思', { tags: ['周反思'] })), true);
  } finally { await f.close(); }
});
test('派生自述读取与检索均不标成原始事实', async () => {
  const e = mk('derived', '我的反思结论', { derivation: derivationFor('reflection', [mk('original', '原始内容')], new Date().toISOString()) });
  const f = fixture([e]);
  try {
    const result = f.world.evidenceBlock(e, 'private:100000001');
    assert.match(result, /派生自述/); assert.match(result, /original/); assert.doesNotMatch(result, /存档原话/);
    assert.match(formatMemoryBlockRich([e], { maxChars: 520 }), /派生自述/);
  } finally { await f.close(); }
});
test('月份路标只列原文件引用，按会话隔离、有分页，不携带正文', async () => {
  const rows = Array.from({ length: 10 }, (_, i) => mk(`e${i}`, '秘密正文不能出现在路标', { t: `2026-${String(i + 1).padStart(2, '0')}-10T10:00:00`, src: { ...mk('x', '').src, file: `2026-${String(i + 1).padStart(2, '0')}-10/chat.md` } }));
  rows.push(mk('cross', '群聊秘密', { src: { ...mk('x', '').src, chat: 'group:200000002', file: '2026-11-19/group.md' } }));
  const f = fixture(rows);
  try {
    const scoped = rows.filter((e) => entryReadable(e, 'private:100000001', '100000001'));
    const result = renderRoadmap(scoped);
    assert.doesNotMatch(result, /秘密正文|群聊秘密|group.md/); assert.match(result, /before=2026-08/); assert.ok(result.length <= 520);
    assert.equal(monthRows(scoped).length, 10);
    refreshRoadmaps(f.dir, rows, '100000001');
    assert.ok(readdirSync(join(f.dir, 'routes')).length === 2);
    assert.match(renderRoadmap(scoped, { month: '../../config' }), /月份格式/);
  } finally { await f.close(); }
});
test('按需路标接入现有工具，不占用常驻块，交接清除材料缓存', async () => {
  const f = fixture([mk('p', '我在地图里增加了夜市地点。')]);
  try {
    f.setEvents([event()]);
    const tool = f.world.tools().find((t) => t.name === 'xingtuan_memory');
    const result = await tool.handler({ mode: 'months' }); assert.match(result, /月份路标/); assert.doesNotMatch(result, /我在地图里增加了夜市地点/);
    assert.doesNotMatch(f.world.envPromptVars()['xingtuan.memory'], /月份路标/);
    f.world.reflectionMaterials = [mk('old', '旧素材')]; f.world.onHandoffEnded(); assert.equal(f.world.reflectionMaterials.length, 0);
    assert.ok(f.world.envPromptVars()['xingtuan.memory'].length <= MEMORY_LIMITS.resident);
  } finally { await f.close(); }
});
