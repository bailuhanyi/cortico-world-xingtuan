import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { XingTuanWorld } from '../src/world.ts';
import { XINGTUAN_DEFAULTS } from '../src/config.ts';
import { MEMORY_LIMITS } from '../src/memory/budget.ts';
import { consolidate } from '../src/memory/consolidate.ts';
import { derivationFor } from '../src/memory/derived.ts';
import { openGovernance } from '../src/memory/governance.ts';
import { sourceMetaFor } from '../src/memory/source.ts';
import { loadEntries, saveEntries } from '../src/memory/store.ts';

const owner = '100000001';
const chat = `private:${owner}`;
const day = '2026-12-01';
const now = Date.parse('2026-12-03T12:00:00Z');
function entry(id, extra = {}) {
  return { id, text: '主人正在阅读山雾彼端的灯火', t: `${day}T10:00:00Z`, region: 'fact', tags: [], level: 'normal',
    weight: 4, imp: 20, valence: 0, hits: 0, recallCount: 0, lastHitAt: '', state: 'active',
    src: { file: 'archive.md', line: 1, speaker: '主人', speakerId: owner, chat, msgId: '123' }, ...extra };
}
function fixture(rows = []) {
  const directory = mkdtempSync(join(tmpdir(), 'xingtuan-v0829-'));
  const memory = join(directory, 'memory');
  mkdirSync(memory);
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = memory; cfg.memory.ownerId = owner; cfg.memory.recall.semantic = false;
  cfg.memory.recall.toolCovMin = 0.01; cfg.memory.recall.maxMs = 10000;
  cfg.memory.filter.enabled = false; cfg.memory.rules.enabled = false;
  saveEntries(join(memory, 'entries.jsonl'), rows);
  const world = new XingTuanWorld({ cfg, secret: () => '' });
  const pushed = [];
  let events = [{ cursor: 1, type: 'desktop-pet.message', source: 'desktop-pet', origin: 'external', ts: new Date().toISOString(),
    text: '阅读山雾彼端的灯火', meta: { text: '阅读山雾彼端的灯火' } }];
  world.host = { log: { info() {}, warn() {}, debug() {} }, pushEvent: async (event) => pushed.push(event),
    store: { latestCursor: () => events.at(-1)?.cursor ?? 0, range: () => events } };
  return { directory, memory, cfg, world, pushed,
    tool(name, args = {}) { const tool = world.tools().find((item) => item.name === name); assert.ok(tool); return tool.handler(args); },
    setEvents(value) { events = value; world.onTurnEnded(); },
    async close() { await world.stop(); assert.equal(dirname(resolve(directory)), resolve(tmpdir())); rmSync(directory, { recursive: true, force: true }); } };
}
function pageOf(output) {
  const match = /【正文分片 offset=(\d+) end=(\d+) total=(\d+)】\n([\s\S]*?)\n【分片结束】/.exec(output);
  assert.ok(match, output);
  const page = { offset: Number(match[1]), end: Number(match[2]), total: Number(match[3]), text: match[4] };
  assert.equal(page.text.length, page.end - page.offset);
  assert.ok(output.length <= MEMORY_LIMITS.perRead);
  if (page.end < page.total) {
    assert.match(output, new RegExp(`还有后续 ${page.total - page.end} 字`));
    assert.match(output, new RegExp(`offset=${page.end} 续读`));
    assert.ok(page.end > page.offset);
    assert.doesNotMatch(page.text, /[\uD800-\uDBFF]$/);
  } else assert.match(output, /已读到正文末尾/);
  return page;
}
async function readAll(current, name, id) {
  let offset = 0;
  let full = '';
  for (let count = 0; count < 50; count++) {
    const page = pageOf(await current.tool(name, { id, offset }));
    assert.equal(page.offset, offset);
    full += page.text;
    if (page.end === page.total) return full;
    offset = page.end;
    current.world.onTurnEnded();
  }
  assert.fail('分片续读未能结束');
}
function archive(current, row, text, stored = text) {
  const content = `- 10:00:00 **主人**(QQ:${owner})：#123 ${stored}\n- 10:00:01 **主人**(QQ:${owner})：#124 NEIGHBOR_SECRET\n`;
  writeFileSync(join(current.memory, 'archive.md'), content);
  const gov = openGovernance(join(current.memory, 'governance.db'));
  assert.ok(gov);
  try {
    assert.equal(gov.indexArchive({ chat, day, file: 'archive.md', content, entries: [row] }).linked, 1);
    gov.captureSource({ chat, day, at: '10:00:00', line: 1, msgId: '123', speaker: '主人', speakerId: owner, text: stored },
      sourceMetaFor({ cursor: 77, type: 'desktop-pet.message', meta: { replyToMessageId: '122' } }, text, stored));
  } finally { gov.close(); }
}

test('长篇记忆正文按字符偏移无损续读，累计计入原有安全预算', async () => {
  const text = '山雾彼端的灯火\n' + '山路上亮着一盏灯，远方传来回声🌫️。\r\n'.repeat(170) + '全文终点';
  const current = fixture([entry('long', { text })]);
  try {
    const before = readFileSync(join(current.memory, 'entries.jsonl'), 'utf8');
    assert.equal(await readAll(current, 'xingtuan_memory', 'long'), text);
    assert.ok(current.world.deliveryBudget.stats().readUsed > text.length);
    assert.ok(current.world.deliveryBudget.stats().readUsed <= MEMORY_LIMITS.readsPerContext);
    assert.equal(readFileSync(join(current.memory, 'entries.jsonl'), 'utf8'), before);
    assert.equal(current.pushed.length, 0);
  } finally { await current.close(); }
});

test('默认检索保持 blockChars 预算并给出具体 id 续读入口，query+offset 可读正文', async () => {
  const text = '主人喜欢阅读山雾彼端的灯火，山路上的回忆还有很多。'.repeat(70);
  const current = fixture([entry('search-long', { text })]);
  try {
    for (const limit of [50, 80, 120, 520]) {
      current.world.onTurnEnded();
      current.cfg.memory.recall.blockChars = limit;
      const result = await current.tool('xingtuan_memory', { query: '山雾彼端的灯火' });
      assert.ok(result.length <= limit);
      assert.match(result, /xingtuan_memory id="search-long" offset=0/);
    }
    current.world.onTurnEnded();
    const page = pageOf(await current.tool('xingtuan_memory', { query: '山雾彼端的灯火', offset: 0 }));
    assert.equal(page.text, text.slice(0, page.end));
    assert.match(current.world.tools().find((tool) => tool.name === 'xingtuan_memory').parameters.properties.offset.description, /字符/);
  } finally { await current.close(); }
});

test('长篇存档原话按偏移完整读回，不扩展邻居、不推进命中', async () => {
  const row = entry('evidence');
  const text = '山雾彼端的灯火照亮漫长归途🌟，我记得每一次重逢。'.repeat(140) + '原话终点';
  const current = fixture([row]);
  try {
    archive(current, row, text);
    const before = readFileSync(join(current.memory, 'entries.jsonl'), 'utf8');
    assert.equal(await readAll(current, 'xingtuan_evidence', row.id), text);
    assert.equal(current.world.hitPending.size, 0);
    assert.equal(readFileSync(join(current.memory, 'entries.jsonl'), 'utf8'), before);
    assert.equal(current.pushed.length, 0);
    const receipts = readFileSync(join(current.memory, 'memory-receipts.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
    assert.ok(receipts.every((receipt) => receipt.trigger === 'evidence' && receipt.delivery === 'returned' && receipt.delivered[0].id === row.id));
    current.world.onTurnEnded();
    const output = await current.tool('xingtuan_evidence', { query: '山雾彼端的灯火' });
    assert.match(output, /候选（相关性待核对）/);
    assert.match(output, /coo:cursor:77/);
    assert.doesNotMatch(output, /NEIGHBOR_SECRET/);
  } finally { await current.close(); }
});

test('源存档本身截断仍明确告知，缺原文不将摘要冒充原话', async () => {
  const row = entry('truncated');
  const current = fixture([row, entry('missing', { src: { ...row.src, msgId: '999' } })]);
  try {
    archive(current, row, '原始正文'.repeat(100), '已存的原话');
    const output = await current.tool('xingtuan_evidence', { id: row.id });
    assert.equal(pageOf(output).text, '已存的原话');
    assert.match(output, /源存档文字有截断/);
    current.world.onTurnEnded();
    assert.match(await current.tool('xingtuan_evidence', { id: 'missing' }), /没有存档原文/);
  } finally { await current.close(); }
});

test('长篇派生自述也可完整续读，保留非事实与材料引用提示', async () => {
  const text = '我记得自己走过山雾，也知道这些只是我的反思。'.repeat(70);
  const source = entry('original');
  const derived = entry('derived', { text, derivation: derivationFor('reflection', [source], new Date().toISOString()) });
  const current = fixture([source, derived]);
  try {
    assert.equal(await readAll(current, 'xingtuan_evidence', derived.id), text);
    current.world.onTurnEnded();
    const output = await current.tool('xingtuan_evidence', { id: derived.id });
    assert.match(output, /派生自述/); assert.match(output, /original/); assert.doesNotMatch(output, /存档原话/);
  } finally { await current.close(); }
});

test('非法偏移、超尾偏移和同轮余额不足不返回误导性正文分片', async () => {
  const row = entry('invalid-offset', { text: '山雾回忆'.repeat(500) });
  const current = fixture([row]);
  try {
    archive(current, row, row.text);
    for (const name of ['xingtuan_memory', 'xingtuan_evidence']) {
      for (const offset of [-1, 0.5, Infinity, NaN, '2', Number.MAX_SAFE_INTEGER + 1, row.text.length + 1]) {
        current.world.onTurnEnded();
        const output = await current.tool(name, { id: row.id, offset });
        assert.match(output, /offset/); assert.doesNotMatch(output, /【正文分片/);
      }
      current.world.onTurnEnded();
      current.world.deliveryBudget.read('占'.repeat(MEMORY_LIMITS.perRead - 100));
      const output = await current.tool(name, { id: row.id, offset: 123 });
      assert.ok(output.length <= 100);
      assert.match(output, /预算不足/); assert.doesNotMatch(output, /【正文分片/);
    }
  } finally { await current.close(); }
});

test('跨轮累计上限不被续读绕开，交接后可从同一偏移继续', async () => {
  const text = '山雾彼端的灯火'.repeat(8000);
  const current = fixture([entry('huge', { text })]);
  try {
    let offset = 0;
    for (let count = 0; count < 40; count++) {
      const output = await current.tool('xingtuan_memory', { id: 'huge', offset });
      if (!output.includes('【正文分片')) break;
      const page = pageOf(output);
      assert.equal(page.offset, offset);
      offset = page.end;
      current.world.onTurnEnded();
    }
    assert.ok(offset > 0 && offset < text.length);
    assert.ok(current.world.deliveryBudget.stats().readUsed <= MEMORY_LIMITS.readsPerContext);
    assert.match(await current.tool('xingtuan_memory', { id: 'huge', offset }), /预算/);
    current.world.onHandoffEnded();
    const page = pageOf(await current.tool('xingtuan_memory', { id: 'huge', offset }));
    assert.equal(page.text, text.slice(offset, page.end));
  } finally { await current.close(); }
});

test('续读保持会话隔离、有效性筛选和证据读取旧版的原有语义', async () => {
  const rows = [entry('foreign', { text: 'FOREIGN_SECRET', src: { ...entry('x').src, chat: 'private:300000003' } }),
    entry('pending', { state: 'pending' }), entry('expired', { validity: { validTo: '2026-12-02T00:00:00Z' } })];
  const current = fixture(rows);
  try {
    for (const name of ['xingtuan_memory', 'xingtuan_evidence']) {
      for (const id of ['foreign', 'pending', 'unknown']) {
        current.world.onTurnEnded();
        const result = await current.tool(name, { id, offset: 0 });
        assert.doesNotMatch(result, /FOREIGN_SECRET|【正文分片/);
      }
    }
    current.world.onTurnEnded();
    assert.doesNotMatch(await current.tool('xingtuan_memory', { id: 'expired', offset: 0 }), /【正文分片/);
    current.world.onTurnEnded();
    assert.match(await current.tool('xingtuan_evidence', { id: 'expired', offset: 0 }), /没找到存档原文/);
    current.setEvents([]);
    assert.match(await current.tool('xingtuan_memory', { id: 'expired', offset: 0 }), /会话无法确定/);
    assert.match(await current.tool('xingtuan_evidence', { id: 'expired', offset: 0 }), /会话无法确定/);
  } finally { await current.close(); }
});

test('sourceWindow 默认焦点居中，行号分页和限制生效，全文跨页无缺行且完全只读', async () => {
  const row = entry('window', { src: { ...entry('x').src, line: 50 } });
  const current = fixture([row]);
  try {
    const lines = Array.from({ length: 105 }, (_, index) => `第 ${index + 1} 行：山雾🌟`);
    writeFileSync(join(current.memory, row.src.file), lines.join('\r\n') + '\r\n');
    const files = readdirSync(current.memory).sort();
    const originals = files.map((file) => readFileSync(join(current.memory, file)));
    const budget = current.world.deliveryBudget.snapshot();
    const center = await current.world.invoke('brain', 'sourceWindow', [{ id: row.id }]);
    assert.equal(center.ok, true); assert.equal(center.file, row.src.file); assert.equal(center.totalLines, 105);
    assert.equal(center.startLine, 38); assert.equal(center.endLine, 61);
    assert.equal(center.hasPrev, true); assert.equal(center.hasNext, true);
    assert.deepEqual(center.lines.filter((line) => line.isFocus), [{ line: 50, text: lines[49], isFocus: true }]);
    const collected = [];
    let offset = 1;
    while (true) {
      const page = await current.world.invoke('brain', 'sourceWindow', [{ id: row.id, offset, limit: 24 }]);
      assert.equal(page.startLine, offset); assert.ok(page.lines.length <= 24);
      collected.push(...page.lines.map((line) => line.text));
      if (!page.hasNext) break;
      offset = page.endLine + 1;
    }
    assert.deepEqual(collected, lines);
    for (const [limit, expected] of [[999, 80], [0, 1], [-5, 1], [2.9, 2], [Infinity, 24], [NaN, 24]]) {
      const page = await current.world.invoke('brain', 'sourceWindow', [{ id: row.id, offset: 1, limit }]);
      assert.equal(page.lines.length, expected); assert.equal(page.hasPrev, false);
    }
    const last = await current.world.invoke('brain', 'sourceWindow', [{ id: row.id, offset: 999 }]);
    assert.equal(last.startLine, 105); assert.equal(last.endLine, 105); assert.equal(last.hasNext, false);
    assert.equal(current.world.hitPending.size, 0); assert.equal(current.pushed.length, 0);
    assert.deepEqual(current.world.deliveryBudget.snapshot(), budget);
    assert.deepEqual(readdirSync(current.memory).sort(), files);
    files.forEach((file, index) => assert.deepEqual(readFileSync(join(current.memory, file)), originals[index]));
  } finally { await current.close(); }
});

test('sourceWindow 拒绝相对穿越、绝对越界、同前缀目录和目录联接逃逸', async (t) => {
  const paths = ['../outside.md'];
  if (process.platform === 'win32') paths.push('..\\outside.md');
  const current = fixture();
  try {
    writeFileSync(join(current.directory, 'outside.md'), 'OUTSIDE_SECRET');
    const sibling = join(current.directory, 'memory-escape');
    mkdirSync(sibling); writeFileSync(join(sibling, 'secret.md'), 'OUTSIDE_SECRET');
    paths.push(join(current.directory, 'outside.md'), join(sibling, 'secret.md'));
    try {
      symlinkSync(sibling, join(current.memory, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
      paths.push('escape/secret.md');
    } catch (err) {
      if (err?.code === 'EPERM' || err?.code === 'EACCES') {
        t.diagnostic('当前环境无权限创建符号链接或 junction，联接逃逸分支未覆盖');
      } else throw err;
    }
    const rows = paths.map((file, index) => entry(`escape-${index}`, { src: { ...entry('x').src, file } }));
    saveEntries(join(current.memory, 'entries.jsonl'), rows);
    current.cfg.memory.evidence.enabled = false;
    for (const row of rows) {
      const result = await current.world.invoke('brain', 'sourceWindow', [{ id: row.id }]);
      assert.equal(result.ok, false); assert.match(result.note, /拒绝读取/); assert.deepEqual(result.lines, []);
      assert.doesNotMatch(JSON.stringify(result), /OUTSIDE_SECRET/);
      const snippet = current.world.archiveSnippet(row);
      assert.equal(snippet.ok, false); assert.match(snippet.note, /拒绝读取/);
    }
  } finally { await current.close(); }
});

test('sourceWindow 处理缺失、空档、重复 id 和漂移行号，允许目录内联接', async (t) => {
  const rows = [entry('missing'), entry('empty', { src: { file: 'empty.md', line: 1 } }),
    entry('drift', { src: { file: 'inside/doc.md', line: 100 } }), entry('duplicate'), entry('duplicate')];
  const current = fixture(rows);
  try {
    mkdirSync(join(current.memory, 'actual')); writeFileSync(join(current.memory, 'actual', 'doc.md'), '唯一一行');
    let linked = true;
    try {
      symlinkSync(join(current.memory, 'actual'), join(current.memory, 'inside'), process.platform === 'win32' ? 'junction' : 'dir');
    } catch (err) {
      if (err?.code === 'EPERM' || err?.code === 'EACCES') linked = false;
      else throw err;
    }
    writeFileSync(join(current.memory, 'empty.md'), '');
    for (const id of ['missing', 'unknown', 'duplicate', '']) {
      const result = await current.world.invoke('brain', 'sourceWindow', [{ id }]);
      assert.equal(result.ok, false); assert.deepEqual(result.lines, []); assert.ok(result.note);
    }
    const empty = await current.world.invoke('brain', 'sourceWindow', [{ id: 'empty' }]);
    assert.equal(empty.ok, true); assert.equal(empty.totalLines, 0); assert.equal(empty.hasNext, false);
    if (!linked) { t.diagnostic('当前环境无权限创建符号链接或 junction，目录内联接分支未覆盖'); return; }
    const drift = await current.world.invoke('brain', 'sourceWindow', [{ id: 'drift' }]);
    assert.equal(drift.ok, true); assert.equal(drift.totalLines, 1); assert.match(drift.note, /行号可能已漂/);
    assert.deepEqual(drift.lines, [{ line: 1, text: '唯一一行' }]);
  } finally { await current.close(); }
});

test('审核队列列出真实 Graphiti 自动覆盖链及来源，分页过滤和旧接口兼容', async () => {
  const older = entry('older', { text: '昨天正在装 Coo' });
  const newer = entry('newer', { text: '今天 Coo 装好了', t: '2026-12-02T10:00:00Z', src: { ...older.src, file: 'new.md', line: 8 } });
  const rows = [older, newer, entry('pending', { state: 'pending' }), entry('hidden', { state: 'superseded', hidden: true }),
    entry('legacy', { state: 'superseded', replacedBy: 'newer', t: '2026-11-01T00:00:00Z' })];
  assert.equal(consolidate(rows, now, { useImp: false, maxSelfReview: 0 }).stats.superseded, 1);
  const current = fixture(rows);
  try {
    const before = readFileSync(join(current.memory, 'entries.jsonl'), 'utf8');
    const result = await current.world.invoke('brain', 'reviewQueue', [{ state: 'superseded', limit: 1 }]);
    assert.equal(result.state, 'superseded'); assert.equal(result.total, 2); assert.equal(result.counts.superseded, 2);
    assert.equal(result.items[0].id, older.id); assert.equal(result.items[0].supersededBy, newer.id);
    assert.deepEqual(result.items[0].supersededSource, { id: newer.id, text: newer.text, t: newer.t, state: 'active', file: 'new.md', line: 8, chat, speaker: '主人' });
    const legacy = await current.world.invoke('review', 'queue', [{ state: 'superseded', offset: 1, limit: 1 }]);
    assert.equal(legacy.items[0].id, 'legacy'); assert.equal(legacy.items[0].replacedBy, newer.id);
    assert.equal(legacy.items[0].supersededSource.id, newer.id);
    assert.deepEqual(current.world.reviewQueue('superseded', 1, 0), result);
    assert.equal((await current.world.invoke('brain', 'queue', [{ state: 'superseded', q: '正在装', region: 'fact', chat, speaker: '主人' }])).total, 1);
    assert.equal((await current.world.invoke('brain', 'queue', [{ state: 'pending' }])).total, 1);
    assert.equal((await current.world.invoke('brain', 'queue', [{ state: 'unknown' }])).state, 'all');
    const active = await current.world.invoke('brain', 'queue', [{ state: 'active' }]);
    assert.ok(active.items.find((row) => row.id === newer.id).supersedes.includes(older.id));
    assert.equal(readFileSync(join(current.memory, 'entries.jsonl'), 'utf8'), before);
  } finally { await current.close(); }
});

test('覆盖复核可 unsupersede 回退、单条与批量审核，不丢失链和审计', async () => {
  const rows = [entry('old', { state: 'superseded', supersededBy: 'new' }), entry('new', { supersedes: ['old'], validity: { supersedes: 'old' } }),
    entry('reject', { state: 'superseded', supersededBy: 'gone' }), entry('batch', { state: 'superseded', supersededBy: 'new' })];
  const current = fixture(rows);
  try {
    const queue = await current.world.invoke('brain', 'queue', [{ state: 'superseded' }]);
    assert.equal(queue.items.find((row) => row.id === 'reject').supersededSource, null);
    assert.equal((await current.world.invoke('brain', 'unsupersede', [{ id: 'old', reason: '确认误覆盖' }])).ok, true);
    const restored = loadEntries(join(current.memory, 'entries.jsonl'));
    assert.equal(restored.length, rows.length);
    assert.equal(restored.find((row) => row.id === 'old').state, 'active');
    assert.equal(restored.find((row) => row.id === 'old').supersededBy, undefined);
    assert.equal(restored.find((row) => row.id === 'new').supersedes, undefined);
    assert.equal(restored.find((row) => row.id === 'new').validity.supersedes, undefined);
    assert.equal((await current.world.invoke('brain', 'review', [{ id: 'reject', state: 'rejected', reason: '复核拒绝' }])).ok, true);
    const batch = await current.world.invoke('brain', 'reviewBatch', [{ ids: ['batch', 'batch'], state: 'archived' }]);
    assert.equal(batch.count, 1); assert.deepEqual(batch.failed, []);
    assert.equal((await current.world.invoke('brain', 'queue', [{ state: 'superseded' }])).total, 0);
    assert.ok((await current.world.invoke('brain', 'ops', [{ limit: 20 }])).some((op) => op.op === 'unsupersede' && op.entryId === 'old'));
  } finally { await current.close(); }
});
