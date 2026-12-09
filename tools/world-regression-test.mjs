import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { XINGTUAN_DEFAULTS } from '../src/config.ts';
import { isActiveEntry, loadEntries } from '../src/memory/store.ts';
import { XingTuanWorld } from '../src/world.ts';

const archiveDay = '2026-11-30';
const firstLine = '- 12:00:00 **主人**：我明天要去杭州参加技术会议，记得提醒我带电脑。\n';

async function fixture(options, run) {
  const directory = mkdtempSync(join(tmpdir(), 'xingtuan-world-regression-'));
  const archiveFile = join(directory, archiveDay, '私聊（100000001）.md');
  mkdirSync(dirname(archiveFile), { recursive: true });
  writeFileSync(archiveFile, firstLine);
  const config = structuredClone(XINGTUAN_DEFAULTS);
  config.memory.dir = directory;
  config.memory.ownerId = '100000001';
  config.memory.recall.semantic = false;
  config.memory.selfRecall.enabled = false;
  config.memory.review.mode = options.mode ?? 'strict';
  Object.assign(config.memory.filter, options.filter);
  const world = new XingTuanWorld({ cfg: config, secret: () => '' });
  const rows = () => loadEntries(join(directory, 'entries.jsonl'));
  try {
    await world.ingestNewArchive();
    await run({ world, rows, archiveFile, config });
  } finally {
    await world.stop();
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    assert.ok(basename(directory).startsWith('xingtuan-world-regression-'));
    rmSync(directory, { recursive: true, force: true });
  }
}

for (const scenario of [
  { name: '过滤关闭', filter: { enabled: false }, state: 'pending' },
  { name: '过滤观察模式', filter: { enabled: true, shadow: true }, state: 'pending' },
  { name: '过滤判定通过', filter: { enabled: true, shadow: false, archiveBelow: 0, pendingBelow: 0 }, state: 'pending' },
  { name: '过滤判定待审', filter: { enabled: true, shadow: false, archiveBelow: 0, pendingBelow: 101 }, state: 'pending' },
  { name: '过滤判定归档', filter: { enabled: true, shadow: false, archiveBelow: 101, pendingBelow: 0 }, state: 'archived' },
]) {
  test(`严格审核下${scenario.name}不会绕过人工确认`, async () => fixture(scenario, ({ rows }) => {
    assert.equal(rows().length, 1);
    assert.equal(rows()[0].state, scenario.state);
    assert.equal(isActiveEntry(rows()[0]), false);
  }));
}

test('自动审核仍允许高质量新条目直接生效', async () => fixture({
  mode: 'auto', filter: { enabled: true, shadow: false, archiveBelow: 0, pendingBelow: 0 },
}, ({ rows }) => {
  assert.equal(rows().length, 1);
  assert.equal(rows()[0].state, 'active');
  assert.equal(isActiveEntry(rows()[0]), true);
}));

test('严格审核对增量摄取持续生效且重读归档不会增加重复条目', async () => fixture({
  filter: { enabled: true, shadow: false, archiveBelow: 0, pendingBelow: 0 },
}, async ({ world, rows, archiveFile }) => {
  writeFileSync(archiveFile, firstLine + '- 12:01:00 **主人**：服务器的备份目录在 F 盘，每天凌晨三点自动备份。\n');
  await world.ingestNewArchive();
  assert.equal(rows().length, 2);
  assert.ok(rows().every((entry) => entry.state === 'pending' && !isActiveEntry(entry)));
  await world.ingestNewArchive();
  assert.equal(rows().length, 2);
  assert.ok(rows().every((entry) => entry.state === 'pending'));
}));

test('同秒同文不同说话人的冲突id落盘后，各自绑定正确原始出处', async () => fixture({
  mode: 'auto', filter: { enabled: false },
}, async ({ world, rows, archiveFile }) => {
  writeFileSync(archiveFile, firstLine
    + '- 12:01:00 **甲**(QQ:200000002)：我明天去杭州参加技术会议。\n'
    + '- 12:01:00 **乙**(QQ:300000003)：我明天去杭州参加技术会议。\n');
  await world.ingestNewArchive();
  const matching = rows().filter((entry) => ['200000002', '300000003'].includes(entry.src.speakerId));
  assert.equal(matching.length, 2); assert.notEqual(matching[0].id, matching[1].id);
  for (const entry of matching) {
    const evidence = world.governance().evidenceFor(entry, { before: 0, after: 0 });
    assert.equal(evidence.ok, true);
    assert.equal(evidence.items.length, 1);
    assert.equal(evidence.items[0].speakerId, entry.src.speakerId);
  }
}));
