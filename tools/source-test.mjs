import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openGovernance, openGovernanceReadOnly } from '../src/memory/governance.ts';
import { extractEntries } from '../src/memory/extract.ts';
import { sourceMetaFor, sourceChatKey, entryReadable, currentQueryPlan } from '../src/memory/source.ts';
import { toolReceiptOf, harvestToolReceipts } from '../src/memory/receipts.ts';
import { XINGTUAN_DEFAULTS } from '../src/config.ts';
import { XingTuanWorld } from '../src/world.ts';
import { loadEntries } from '../src/memory/store.ts';

const chat = '私聊（100000001）';
const day = '2026-11-19';
const content = '- 10:00:00 **主人**(QQ:100000001)：#123 我养了一只叫煤球的猫\n- 10:00:01 **主人**(QQ:100000001)：#124 昨天晚上打了狼人杀\n';
const file = `${day}/${chat}.md`;
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'xingtuan-source-'));
  const gov = openGovernance(join(dir, 'governance.db'));
  assert.ok(gov);
  const entries = extractEntries(content, { date: day, chat, file, ownerId: '100000001' });
  gov.indexArchive({ chat, day, file, content, entries });
  return { dir, gov, entries, close() { this.gov.close(); rmSync(dir, { recursive: true }); } };
}

test('旧数据库添加独立元数据表，原文和绑定保持', () => {
  const f = fixture();
  try {
    const before = f.gov.stats();
    f.gov.close();
    const db = new DatabaseSync(join(f.dir, 'governance.db'));
    db.exec('DROP TABLE source_meta; DROP TABLE tool_receipt;'); db.close();
    const reader = openGovernanceReadOnly(join(f.dir, 'governance.db'));
    assert.equal(reader.evidenceFor(f.entries[0], { before: 0, after: 0 }).items.length, 1);
    reader.close();
    const inspect = new DatabaseSync(join(f.dir, 'governance.db'), { readOnly: true });
    assert.equal(inspect.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name IN ('source_meta','tool_receipt')").get().n, 0);
    inspect.close();
    f.gov = openGovernance(join(f.dir, 'governance.db'));
    assert.deepEqual(f.gov.stats(), before);
    assert.equal(f.gov.evidenceFor(f.entries[0], { before: 0, after: 0 }).items.length, 1);
  } finally { f.close(); }
});
test('错误指针跨会话或错消息 ID 均拒绝，行号不能冒充证据', () => {
  const f = fixture();
  try {
    const first = f.entries[0];
    assert.equal(f.gov.evidenceFor({ ...first, src: { ...first.src, chat: '群（100000001）' } }).ok, false);
    assert.equal(f.gov.evidenceFor({ ...first, src: { ...first.src, msgId: '999' } }).ok, false);
    assert.equal(f.gov.evidenceFor({ ...first, id: 'missing', src: { ...first.src, msgId: undefined } }).ok, false);
    assert.equal(f.gov.evidenceFor({ ...first, id: 'same-msg-new-entry' }).ok, true);
  } finally { f.close(); }
});
test('明确 msgId 错配不能按行号重新绑定', () => {
  const f = fixture();
  try {
    const entry = { ...f.entries[0], id: 'wrong', src: { ...f.entries[0].src, msgId: '999' } };
    assert.equal(f.gov.indexArchive({ chat, day, file, content, entries: [entry] }).linked, 0);
    assert.equal(f.gov.evidenceFor(entry).ok, false);
  } finally { f.close(); }
});
test('同会话重复消息 ID 且没有明确绑定时拒绝歧义', () => {
  const f = fixture();
  try {
    f.gov.captureSource({ chat, day, at: '10:01:00', line: 8, msgId: '123', speaker: '主人', speakerId: '100000001', text: '另一条记录' }, sourceMetaFor({ cursor: 2, type: 'desktop-pet.message' }, '另一条记录', '另一条记录'));
    assert.equal(f.gov.evidenceFor({ ...f.entries[0], id: 'ambiguous' }).ok, false);
    const conflicting = content + '- 10:01:00 **主人**(QQ:100000001)：#123 另一条记录\n';
    assert.equal(f.gov.indexArchive({ chat, day, file, content: conflicting, entries: [{ ...f.entries[0], id: 'ambiguous-new' }] }).linked, 0);
  } finally { f.close(); }
});
test('会话地址区分私聊和群，未知及跨会话默认拒绝', () => {
  assert.equal(sourceChatKey(chat), 'private:100000001');
  assert.equal(sourceChatKey('群（100000001）'), 'group:100000001');
  assert.equal(sourceChatKey('未知'), '');
  assert.equal(entryReadable({ src: { chat } }, 'group:100000001', '100000001'), false);
  assert.equal(entryReadable({ src: { chat: '她自己' } }, 'private:100000001', '100000001'), true);
  assert.equal(entryReadable({ src: { chat: '她自己' } }, 'private:200000002', '100000001'), false);
});
test('当前上下文只包装五条、700字；混会话、过期及未解指代停止', () => {
  const now = Date.parse('2026-11-19T12:00:00+08:00');
  const messages = Array.from({ length: 7 }, (_, i) => ({ cursor: i + 1, chat: 'private:100000001', text: '猫'.repeat(200), ts: '2026-11-19T11:59:00+08:00' }));
  const plan = currentQueryPlan('煤球叫什么', messages, now);
  assert.ok(plan.ok); assert.ok(plan.context.length <= 5);
  assert.ok(plan.context.reduce((n, row) => n + row.text.length, 0) <= 700);
  assert.equal(currentQueryPlan('这个', messages, now).ok, false);
  assert.equal(currentQueryPlan('煤球', [...messages, { ...messages[0], chat: 'group:100000001' }], now).ok, false);
  assert.equal(currentQueryPlan('煤球', messages, now + 3600000).ok, false);
});
test('保存事件和结构化回复引用、截断长度，不从自然语言猜回复', () => {
  const meta = sourceMetaFor({ cursor: 77, type: 'qq.message', source: 'qq', ts: 'now', meta: { platformMessageId: 123, reply_to_message_id: 122 } }, 'abcd', 'ab');
  assert.equal(meta.eventRef, 'coo:cursor:77'); assert.equal(meta.replyToMessageId, '122'); assert.equal(meta.truncated, true);
  assert.equal(sourceMetaFor({ cursor: 1, type: 'qq.message' }, '回复122', '回复122').replyToMessageId, undefined);
});
test('工具成功返回或失败都不宣称任务完成，也不信参数 taskRef', () => {
  const row = { seq: 1, tool: 'backup', receipt: '已经成功了', chars: 1000, args: { taskRef: 'fake' }, call: 'c1', ts: 'now' };
  const value = toolReceiptOf(row, 'run1');
  assert.equal(value.callState, 'returned'); assert.equal(value.taskOutcome, 'unknown'); assert.equal(value.taskRef, null); assert.equal(value.truncated, true);
  assert.equal(toolReceiptOf({ ...row, failed: true }, 'run1').callState, 'failed');
});
test('回执按稳定调用 ID 保存并增量读取，半行留待下次，保存失败可重试', () => {
  const f = fixture();
  try {
    const runs = join(f.dir, 'runs'); mkdirSync(join(runs, 'r1'), { recursive: true });
    const log = join(runs, 'r1', 'toolcalls.jsonl'); const state = join(f.dir, 'state.json');
    const row = { seq: 1, call: 'c1', tool: 'backup', receipt: '正常返回', chars: 4 };
    writeFileSync(log, JSON.stringify(row) + '\n' + '{"seq":2');
    assert.throws(() => harvestToolReceipts(runs, state, () => { throw Error('disk'); }));
    assert.equal(harvestToolReceipts(runs, state, (r) => f.gov.recordToolReceipt(r)), 1);
    assert.equal(harvestToolReceipts(runs, state, (r) => f.gov.recordToolReceipt(r)), 0);
    assert.equal(f.gov.toolReceipt('tool:r1:c1').taskOutcome, 'unknown');
  } finally { f.close(); }
});
test('主动查证工具默认只读明确原文、不扩邻居、不改变命中记录', async () => {
  const f = fixture(); let world;
  try {
    const cfg = structuredClone(XINGTUAN_DEFAULTS); cfg.memory.dir = f.dir; cfg.memory.ownerId = '100000001'; cfg.memory.recall.semantic = false;
    writeFileSync(join(f.dir, 'entries.jsonl'), f.entries.map(JSON.stringify).join('\n'));
    world = new XingTuanWorld({ cfg, secret: () => '' });
    const event = { cursor: 1, type: 'desktop-pet.message', source: 'desktop-pet', origin: 'external', ts: new Date().toISOString(), text: '煤球的原话', meta: { text: '煤球的原话' } };
    world.host = { log: { info() {}, warn() {} }, store: { latestCursor: () => 1, range: () => [event] } };
    const tool = world.tools().find((t) => t.name === 'xingtuan_evidence');
    const before = readFileSync(join(f.dir, 'entries.jsonl'), 'utf8');
    const result = await tool.handler({ id: f.entries[0].id });
    assert.match(result, /raw:\d+/); assert.match(result, /煤球/); assert.doesNotMatch(result, /狼人杀/);
    assert.equal(readFileSync(join(f.dir, 'entries.jsonl'), 'utf8'), before);
    assert.equal(world.hitPending.size, 0);
    assert.match(await tool.handler({ query: '煤球' }), /候选（相关性待核对）/);
    assert.match(await tool.handler({ query: '这个' }), /指代还不明确/);
    world.host.store.range = () => [event, { ...event, cursor: 2, type: 'qq.message', text: '【QQ群 群[group:200000002] 10:00】甲(QQ:100000001)：煤球' }];
    world.host.store.latestCursor = () => 2;
    assert.match(await tool.handler({ id: f.entries[0].id }), /可读会话无法确定/);
  } finally { if (world) await world.stop(); f.close(); }
});
test('新消息经归档后可读事件引用、回复字段和截断标记', async () => {
  const f = fixture(); let world;
  try {
    const cfg = structuredClone(XINGTUAN_DEFAULTS); cfg.memory.dir = f.dir; cfg.memory.ownerId = '100000001'; cfg.memory.selfSay.fromRuns = false; cfg.memory.filter.enabled = false;
    world = new XingTuanWorld({ cfg, secret: () => '' });
    world.archiveStateFile = () => join(f.dir, 'archive-state.json');
    const text = '我有一只叫煤球的猫，'.repeat(90);
    const event = { cursor: 77, type: 'desktop-pet.message', source: 'desktop-pet', origin: 'external', ts: '2026-11-19T12:00:00+08:00', text, meta: { text, messageId: '999', replyToMessageId: '123' } };
    const messages = [];
    world.host = { log: { info(message) { messages.push(message); }, warn(message) { messages.push(message); } }, store: { latestCursor: () => 77, range: () => [event] } };
    await world.archiveTick();
    const entry = loadEntries(join(f.dir, 'entries.jsonl')).find((e) => e.src.msgId === '999');
    assert.ok(entry, JSON.stringify({ messages, archive: readFileSync(join(f.dir, day, `${chat}.md`), 'utf8') }));
    const ev = world.governance().evidenceFor(entry, { before: 0, after: 0 });
    assert.ok(ev.items[0]?.source, JSON.stringify({ messages, ev }));
    assert.equal(ev.items[0].source.eventRef, 'coo:cursor:77');
    assert.equal(ev.items[0].source.replyToMessageId, '123'); assert.equal(ev.items[0].source.truncated, true);
    assert.equal(ev.items[0].text.length, 300);
  } finally { if (world) await world.stop(); f.close(); }
});
