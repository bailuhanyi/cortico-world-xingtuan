import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, readFileSync, existsSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, isAbsolute } from 'node:path';
import { extractBiliEntity, harvestToolReceipts, toolReceiptOf } from '../src/memory/receipts.ts';
import { loadEntries } from '../src/memory/store.ts';
import { pickSelfVoice } from '../src/memory/selfvoice.ts';
import { XingTuanWorld } from '../src/world.ts';
import { XINGTUAN_DEFAULTS } from '../src/config.ts';

const bv = 'BV1xx411c7mD';
const otherBv = 'BV1yy411c7mE';
const at = '2026-12-06T10:11:12+08:00';
const probe = (extra = {}) => ({ seq: 1, call: 'call-1', tool: 'video_probe', ts: at, failed: false,
  receipt: `id="${bv}"\ntitle: 夜市纪录\nauthor: 摄影师\ntime: 03:25`, args: { video: bv }, ...extra });
const parse = (row) => extractBiliEntity(row, 'run1');
const cleanup = (root) => {
  const child = relative(tmpdir(), root);
  assert.ok(child && !child.startsWith('..') && !isAbsolute(child));
  rmSync(root, { recursive: true, force: true });
};

test('四类成功动作提取规范 BV 与已知字段，保留回执既有任务契约', () => {
  const entity = parse(probe());
  assert.equal(entity.bv, bv);
  assert.equal(entity.title, '夜市纪录');
  assert.equal(entity.author, '摄影师');
  assert.equal(entity.duration, '03:25');
  const video = parse(probe({ tool: 'bili_video', receipt: `《夜市纪录》 · 摄影师\nid=${bv}\n时长 03:25` }));
  assert.equal(video.title, entity.title);
  assert.equal(video.author, entity.author);
  assert.equal(video.duration, entity.duration);
  for (const action of ['add', 'done']) {
    const item = parse(probe({ tool: 'bili_watchlist', receipt: `已${action === 'add' ? '加入小本本' : '标记看完'}：《夜市纪录》 ${bv}`,
      args: { action, video: 'https://b23.tv/abc', author: '摄影师' } }));
    assert.equal(item.bv, bv);
    assert.equal(item.title, '夜市纪录');
    assert.equal(item.author, '摄影师');
    assert.equal(item.duration, undefined);
  }
  const stored = toolReceiptOf(probe({ args: { taskRef: 'fake' } }), 'run1');
  assert.equal(stored.taskOutcome, 'unknown');
  assert.equal(stored.taskRef, null);
  assert.equal(stored.callState, 'returned');
  assert.deepEqual(Object.keys(stored).sort(), ['ref', 'run', 'callId', 'seq', 'tool', 'at', 'callState', 'taskOutcome', 'taskRef', 'text', 'truncated', 'declaredChars'].sort());
});

test('忽略失败、列表、漫游总结、未命中、未知动作和无法确认的短链接', () => {
  for (const row of [
    probe({ failed: true }), probe({ tool: 'bili_discover' }), probe({ tool: 'bili_search' }),
    probe({ tool: 'roam', args: { action: 'finish' } }), probe({ ts: 'unknown' }),
    probe({ receipt: 'id="BV123"' }), probe({ receipt: 'id="BV1xx411c7mDextra"' }),
    probe({ tool: 'bili_watchlist', args: { action: 'list', video: bv } }),
    probe({ tool: 'bili_watchlist', receipt: '小本本里没找到', args: { action: 'done', video: bv } }),
    probe({ tool: 'bili_watchlist', receipt: '添加失败', args: { action: 'add', video: bv } }),
    probe({ tool: 'bili_watchlist', receipt: '已加入小本本', args: { action: 'add', video: 'https://b23.tv/abc' } }),
    probe({ tool: 'bili_watchlist', receipt: '已加入小本本', args: { action: 'add', video: `https://evil.example/video/${bv}` } }),
  ]) assert.equal(parse(row), null, JSON.stringify(row));
});

test('未知字段省略，只保留 args 白名单；原始长回执不会被 StoredReceipt 的 600 字截断', () => {
  const row = probe({ secret: 'do-not-copy', receipt: '说明'.repeat(400) + `\nid="${bv}"`,
    args: { action: 'probe', video: bv, part: 2, title: '不能代替 probe 原文标题', author: '不能代替原文作者', secret: 'do-not-copy', nested: { title: 'fake' } } });
  const entity = parse(row);
  assert.equal(entity.bv, bv);
  assert.equal(entity.title, undefined);
  assert.equal(entity.author, undefined);
  assert.equal(entity.duration, undefined);
  assert.equal(entity.source.receipt, row.receipt);
  assert.doesNotMatch(JSON.stringify(entity.source), /do-not-copy|nested/);
  assert.equal(toolReceiptOf(row, 'run1').text.length, 600);
  const watch = parse(probe({ tool: 'bili_watchlist', receipt: '已加入小本本', args: { action: 'add', video: `https://www.bilibili.com/video/${bv}/?p=2` } }));
  assert.equal(watch.bv, bv);
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'xingtuan-v0834-'));
  const memory = join(root, 'workspace', 'memory');
  const runs = join(root, 'data', 'runs');
  const log = join(runs, 'run1', 'toolcalls.jsonl');
  mkdirSync(memory, { recursive: true });
  mkdirSync(join(runs, 'run1'), { recursive: true });
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = memory;
  cfg.memory.ownerId = '100000001';
  cfg.memory.recall.semantic = false;
  cfg.memory.selfSay.fromRuns = false;
  cfg.memory.filter.enabled = false;
  const warnings = [];
  const makeWorld = () => {
    const world = new XingTuanWorld({ cfg, secret: () => '' });
    world.archiveStateFile = () => join(memory, 'archive-state.json');
    world.host = { log: { info() {}, warn(message) { warnings.push(message); } },
      store: { latestCursor: () => 1, range: () => [{ cursor: 1, type: 'desktop-pet.message', source: 'desktop-pet', origin: 'external',
        ts: new Date().toISOString(), text: '视频记录', meta: { text: '视频记录' } }] } };
    world.archiveCursor = 1;
    return world;
  };
  return { root, memory, runs, log, warnings, makeWorld, state: join(memory, '.receipt-state.json') };
}

test('沿用治理游标，仅收未来增量；每日每 BV 一条中性事实并绑定可查原文', async () => {
  const fixtureData = fixture();
  const { root, memory, log, state, makeWorld, warnings } = fixtureData;
  let world = makeWorld();
  try {
    const old = JSON.stringify(probe({ seq: 99, call: 'old', receipt: `id="${otherBv}"\ntitle: 旧内容` })) + '\n';
    writeFileSync(log, old);
    writeFileSync(state, JSON.stringify({ run1: Buffer.byteLength(old), preservedRun: 123 }));
    const first = probe();
    appendFileSync(log, [first, probe({ seq: 2, call: 'call-2', tool: 'bili_watchlist', receipt: `已标记看完：《另一个标题》 ${bv}`, args: { action: 'done' } }),
      probe({ seq: 3, call: 'call-3', ts: at.replace('12-06', '12-07') })].map(JSON.stringify).join('\n') + '\n');
    await world.archiveTick();
    assert.deepEqual(warnings, []);
    const entries = loadEntries(join(memory, 'entries.jsonl'));
    assert.equal(entries.length, 2);
    assert.deepEqual(entries.map((item) => item.id), [`bili:2026-12-06:${bv}`, `bili:2026-12-07:${bv}`]);
    const entry = entries[0];
    assert.equal(entry.text, `B站视频记录：《夜市纪录》（${bv}，UP主：摄影师，时长 03:25）`);
    assert.equal(entry.region, 'fact');
    assert.equal(entry.src.chat, '她自己');
    assert.deepEqual(entry.tags, ['auto-entity', 'bili', bv]);
    const archive = readFileSync(join(memory, entry.src.file), 'utf8');
    assert.match(archive.split('\n')[entry.src.line - 1], /工具回执/);
    assert.equal(archive.trim().split('\n').length, 1);
    const evidence = world.governance().evidenceFor(entry, { before: 0, after: 0 });
    assert.equal(evidence.ok, true);
    const payload = JSON.parse(evidence.items[0].text.slice(entry.id.length + 1));
    assert.equal(payload.receipt, first.receipt);
    assert.equal(world.governance().toolReceipt('tool:run1:call-1').taskOutcome, 'unknown');
    const output = await world.tools().find((tool) => tool.name === 'xingtuan_evidence').handler({ id: entry.id });
    assert.match(output, /raw:\d+/);
    assert.ok(output.includes(bv));
    assert.deepEqual(pickSelfVoice(entries), []);
    assert.equal(existsSync(join(memory, '2026-12-06', '她自己.md')), false);
    await world.ingestNewArchive();
    assert.equal(loadEntries(join(memory, 'entries.jsonl')).length, 2);
    const savedState = JSON.parse(readFileSync(state, 'utf8'));
    assert.equal(savedState.run1, statSync(log).size);
    assert.equal(savedState.preservedRun, 123);
    await world.stop();
    world = makeWorld();
    await world.archiveTick();
    assert.equal(loadEntries(join(memory, 'entries.jsonl')).length, 2);
    assert.equal(readFileSync(join(memory, entry.src.file), 'utf8'), archive);
  } finally { await world.stop(); cleanup(root); }
});

test('写入或索引失败不推进游标，重启重放幂等，半行待下次且未知动作仍治理留存', async () => {
  const { root, memory, runs, log, state, makeWorld } = fixture();
  let world = makeWorld();
  const save = (receipt, entity) => {
    world.governance().recordToolReceipt(receipt);
    if (entity) world.harvestBiliEntity(entity);
  };
  try {
    const row = probe();
    writeFileSync(log, JSON.stringify(row) + '\n');
    writeFileSync(state, JSON.stringify({ run1: 0, otherRun: 42 }));
    const initial = readFileSync(state, 'utf8');
    const write = world.writeMemoryEntries.bind(world);
    world.writeMemoryEntries = () => { throw Error('disk full'); };
    assert.throws(() => harvestToolReceipts(runs, state, save), /disk full/);
    assert.equal(readFileSync(state, 'utf8'), initial);
    const archiveFile = join(memory, '2026-12-06', '工具回执.md');
    const archive = readFileSync(archiveFile, 'utf8');
    world.writeMemoryEntries = write;
    const gov = world.governance();
    const index = gov.indexArchive.bind(gov);
    gov.indexArchive = () => { throw Error('index failed'); };
    assert.throws(() => harvestToolReceipts(runs, state, save), /index failed/);
    assert.equal(readFileSync(state, 'utf8'), initial);
    assert.equal(loadEntries(join(memory, 'entries.jsonl')).length, 1);
    gov.indexArchive = index;
    await world.stop();
    world = makeWorld();
    assert.equal(harvestToolReceipts(runs, state, save), 1);
    assert.equal(loadEntries(join(memory, 'entries.jsonl')).length, 1);
    assert.equal(readFileSync(archiveFile, 'utf8'), archive);
    assert.equal(world.governance().evidenceFor(loadEntries(join(memory, 'entries.jsonl'))[0]).ok, true);
    const tail = JSON.stringify(probe({ seq: 2, call: 'call-2', tool: 'bili_search' }));
    appendFileSync(log, tail.slice(0, 30));
    assert.equal(harvestToolReceipts(runs, state, save), 0);
    appendFileSync(log, tail.slice(30) + '\n');
    assert.equal(harvestToolReceipts(runs, state, save), 1);
    assert.equal(world.governance().toolReceipt('tool:run1:call-2').tool, 'bili_search');
    assert.equal(loadEntries(join(memory, 'entries.jsonl')).length, 1);
    assert.equal(JSON.parse(readFileSync(state, 'utf8')).otherRun, 42);
  } finally { await world.stop(); cleanup(root); }
});
