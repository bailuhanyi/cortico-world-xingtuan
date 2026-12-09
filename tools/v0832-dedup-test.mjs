import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { applyDuplicateClusterMerge, undoDuplicateClusterMerge, previewDuplicateClusters } from '../src/memory/consolidate.ts';
import { loadEntries, saveEntries, loadDuplicateMergeSnapshots, withEntryWriteLock } from '../src/memory/store.ts';
import { XingTuanWorld } from '../src/world.ts';
import { XINGTUAN_DEFAULTS } from '../src/config.ts';

const nowIso = '2026-12-05T08:00:00.000Z';
const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const doctorFile = join(projectRoot, 'tools', 'doctor.mjs');

function entry(id, overrides = {}) {
  return {
    id, text: '用户每天早上八点喝一杯冰美式咖啡然后打开电脑开始写代码，午饭后检查项目进度并参加团队会议。',
    t: nowIso, region: 'fact', tags: ['习惯'], level: 'normal', weight: 3.5,
    hits: 7, lastHitAt: '2026-12-04T08:00:00.000Z', valence: 0,
    src: { file: '2026-12-05/私聊.md', line: 10, speaker: '主人', speakerId: '100000001', chat: 'private:100000001', msgId: `msg-${id}` },
    ...overrides,
  };
}

function pair(prefix = '') {
  return [
    entry(`${prefix}primary`, { pin: true, dupCount: 4, dupSources: ['historical'] }),
    entry(`${prefix}duplicate`, { text: entry('').text + '周末九点，不加糖。', state: 'active', tags: ['周末', '习惯'],
      dupCount: 2, dupSources: ['historical', 'weekend'], hits: 2, weight: 1.25, lastHitAt: '' }),
  ];
}

async function fixture(run) {
  const directory = mkdtempSync(join(tmpdir(), 'xingtuan-v0832-'));
  const file = join(directory, 'entries.jsonl');
  const config = structuredClone(XINGTUAN_DEFAULTS);
  config.memory.dir = directory;
  config.memory.evidence.enabled = false;
  config.song.queueDir = join(directory, 'queue');
  config.song.songbookDir = join(directory, 'songs');
  const world = new XingTuanWorld({ cfg: config, secret: () => '' });
  const audit = [];
  world.governance = () => ({ logOp: (...args) => audit.push(args) });
  try {
    return await run({ directory, file, world, audit });
  } finally {
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    assert.ok(directory.startsWith(join(tmpdir(), 'xingtuan-v0832-')));
    rmSync(directory, { recursive: true, force: true });
  }
}

function doctor(directory, args = [], script = doctorFile) {
  return spawnSync(process.execPath, [script, '--fix-dups', ...args], {
    encoding: 'utf8', env: { ...process.env, XINGTUAN_MEMORY_DIR: directory, XINGTUAN_DATA_DIR: directory },
  });
}

test('批量合并保留行、主条目、完整细节、tags 和出处，不污染召回字段', () => {
  const entries = pair();
  const second = pair('second-').map((item) => ({ ...item, src: { ...item.src, chat: 'private:200000002' } }));
  const excluded = entry('old', { state: 'superseded', supersededBy: 'primary' });
  entries.push(...second, excluded);
  const original = structuredClone(entries);
  const result = applyDuplicateClusterMerge(entries, { nowIso });
  assert.equal(result.mergedClusters, 2);
  assert.equal(result.mergedEntries, 2);
  assert.equal(entries.length, 5);
  assert.deepEqual(entries.map((item) => item.id), original.map((item) => item.id));
  assert.equal(entries[1].state, 'superseded');
  assert.equal(entries[1].supersededBy, 'primary');
  assert.equal(entries[3].supersededBy, 'second-primary');
  assert.equal(entries[0].state, undefined);
  assert.ok(entries[0].text.includes(original[0].text));
  assert.ok(entries[0].text.includes(original[1].text));
  assert.ok(entries[0].text.includes('2026-12-05/私聊.md:10'));
  assert.deepEqual(entries[0].tags, ['习惯', '周末']);
  assert.deepEqual(entries[0].dupSources, ['historical', 'weekend', '["private:100000001","msg-duplicate"]']);
  assert.equal(new Set(entries[0].dupSources).size, entries[0].dupSources.length);
  for (let index = 0; index < entries.length; index++) {
    for (const field of ['hits', 'weight', 'lastHitAt']) assert.equal(entries[index][field], original[index][field]);
  }
  assert.deepEqual(entries[4], excluded);
  assert.equal(result.snapshot.createdAt, nowIso);
  assert.equal(result.snapshot.batchId, result.batchId);
  assert.deepEqual(result.snapshot.entries.map((item) => item.id), ['primary', 'duplicate', 'second-primary', 'second-duplicate']);
  assert.deepEqual(result.snapshot.entries[0].before.tags, ['习惯']);
});

test('clusterIds、limit 和 threshold 约束提交范围，重复提交不累加', () => {
  const entries = [...pair(), ...pair('second-').map((item) => ({ ...item, src: { ...item.src, chat: 'private:200000002' } }))];
  const original = structuredClone(entries);
  assert.equal(applyDuplicateClusterMerge(entries, { clusterIds: [], nowIso }).mergedEntries, 0);
  assert.equal(applyDuplicateClusterMerge(entries, { limit: 0, nowIso }).mergedEntries, 0);
  assert.equal(applyDuplicateClusterMerge(entries, { threshold: 1, nowIso }).mergedEntries, 0);
  assert.deepEqual(entries, original);
  const clusterId = previewDuplicateClusters(entries).clusters[0].clusterId;
  const first = applyDuplicateClusterMerge(entries, { clusterIds: [clusterId], nowIso });
  assert.equal(first.mergedClusters, 1);
  const merged = structuredClone(entries);
  const replay = applyDuplicateClusterMerge(entries, { clusterIds: [clusterId], nowIso });
  assert.equal(replay.mergedEntries, 0);
  assert.deepEqual(replay.snapshot.entries, []);
  assert.deepEqual(entries, merged);
  assert.equal(applyDuplicateClusterMerge(entries, { limit: 1, nowIso }).mergedClusters, 1);
  const allMerged = structuredClone(entries);
  assert.equal(applyDuplicateClusterMerge(entries, { nowIso }).mergedEntries, 0);
  assert.deepEqual(entries, allMerged);
});

test('JSON 快照完整恢复所有受影响条目的九项字段及缺省字段，重复撤销幂等', () => {
  const entries = pair();
  const original = structuredClone(entries);
  const result = applyDuplicateClusterMerge(entries, { nowIso });
  const snapshot = JSON.parse(JSON.stringify(result.snapshot));
  for (const item of entries) {
    Object.assign(item, { state: 'archived', supersededBy: 'changed', tags: ['changed'], dupCount: 99,
      dupSources: ['changed'], text: 'changed', hits: 99, weight: 99, lastHitAt: nowIso });
  }
  assert.deepEqual(undoDuplicateClusterMerge(entries, snapshot), { restored: 2 });
  assert.deepEqual(entries, original);
  assert.equal(Object.hasOwn(entries[0], 'state'), false);
  assert.equal(Object.hasOwn(entries[0], 'supersededBy'), false);
  assert.deepEqual(undoDuplicateClusterMerge(entries, snapshot), { restored: 0, alreadyUndone: true });
  assert.equal(undoDuplicateClusterMerge(entries, JSON.parse(JSON.stringify(result.snapshot))).restored, 0);
  entries[0].tags.push('later');
  assert.deepEqual(snapshot.entries[0].before.tags, ['习惯']);
});

test('缺失或歧义 ID 拒绝部分撤销，歧义 ID 拒绝合并', () => {
  const entries = pair();
  const result = applyDuplicateClusterMerge(entries, { nowIso });
  const incomplete = [entries[0]];
  const before = structuredClone(incomplete);
  assert.throws(() => undoDuplicateClusterMerge(incomplete, result.snapshot), /无法完整撤销/);
  assert.deepEqual(incomplete, before);
  const ambiguous = pair().map((item) => ({ ...item, id: 'same' }));
  assert.throws(() => applyDuplicateClusterMerge(ambiguous, { nowIso }), /ID 不唯一/);
  assert.equal(ambiguous[1].state, 'active');
});

test('RPC 版本冲突拦截，entries 与快照均不变且无审计', () => fixture(async ({ directory, file, world, audit }) => {
  saveEntries(file, pair());
  const before = readFileSync(file, 'utf8');
  assert.deepEqual(await world.invoke('brain', 'dedupMerge', [{ version: 1 }]), {
    ok: false, conflict: true, message: '记忆库已发生变化，请刷新预览后重试',
  });
  assert.equal(readFileSync(file, 'utf8'), before);
  assert.equal(existsSync(join(directory, 'dedup-snapshots.json')), false);
  assert.equal(existsSync(`${file}.write-lock`), false);
  assert.equal(audit.length, 0);
}));

test('RPC 合并落盘、快照、审计和重放；撤销完整恢复并支持重复调用', () => fixture(async ({ directory, file, world, audit }) => {
  const original = pair();
  saveEntries(file, original);
  const methods = world.webUi().panels.find((panel) => panel.id === 'brain').getMethods;
  assert.ok(methods.includes('dedupMerge') && methods.includes('dedupUndo'));
  const preview = await world.invoke('brain', 'dedupPreview', []);
  const result = await world.invoke('brain', 'dedupMerge', [{ version: preview.version, clusterIds: [preview.clusters[0].clusterId] }]);
  assert.equal(result.ok, true);
  assert.equal(result.version, 2);
  assert.equal(result.mergedEntries, 1);
  assert.equal(loadEntries(file)[1].supersededBy, 'primary');
  assert.equal(loadDuplicateMergeSnapshots(directory)[0].entries.length, 2);
  const bytes = readFileSync(file, 'utf8');
  const replay = await world.invoke('brain', 'dedupMerge', [{ version: 2 }]);
  assert.equal(replay.mergedEntries, 0);
  assert.equal(readFileSync(file, 'utf8'), bytes);
  assert.equal(loadDuplicateMergeSnapshots(directory).length, 1);
  assert.deepEqual(await world.invoke('brain', 'dedupUndo', []), { ok: true, batchId: result.batchId, restored: 2 });
  assert.deepEqual(loadEntries(file), original);
  const snapshot = loadDuplicateMergeSnapshots(directory)[0];
  assert.equal(snapshot.undone, true);
  assert.ok(snapshot.undoneAt);
  assert.deepEqual(await world.invoke('brain', 'dedupUndo', [{ batchId: result.batchId }]), { ok: true, batchId: result.batchId, restored: 0 });
  assert.deepEqual(await world.invoke('brain', 'dedupUndo', []), { ok: false, message: '没有可撤销的合并记录' });
  assert.deepEqual(audit.map((item) => item[0]), ['dedup_merge', 'dedup_undo']);
  assert.deepEqual(readdirSync(directory).sort(), ['dedup-snapshots.json', 'entries.jsonl']);
}));

test('RPC 指定批次撤销；缺省选择最近未撤销批次', () => fixture(async ({ file, world }) => {
  const original = [...pair(), ...pair('second-').map((item) => ({ ...item, src: { ...item.src, chat: 'private:200000002' } }))];
  saveEntries(file, original);
  const preview = await world.invoke('brain', 'dedupPreview', []);
  const first = await world.invoke('brain', 'dedupMerge', [{ clusterIds: [preview.clusters[0].clusterId] }]);
  const second = await world.invoke('brain', 'dedupMerge', []);
  assert.deepEqual(await world.invoke('brain', 'dedupUndo', [{ batchId: 'missing' }]), { ok: false, message: '没有可撤销的合并记录' });
  assert.equal((await world.invoke('brain', 'dedupUndo', [{ batchId: first.batchId }])).restored, 2);
  assert.equal((await world.invoke('brain', 'dedupUndo', [])).batchId, second.batchId);
  assert.deepEqual(loadEntries(file), original);
}));

test('RPC 全程持有写锁，阻止外部进程追加；外部占锁时不写库', () => fixture(async ({ directory, file, world }) => {
  saveEntries(file, pair());
  const saveAll = world.saveAll.bind(world);
  world.saveAll = (entries) => {
    assert.equal(existsSync(`${file}.write-lock`), true);
    assert.equal(loadDuplicateMergeSnapshots(directory).length, 1);
    const child = spawnSync(process.execPath, ['--input-type=module', '-e',
      `import { appendEntries } from ${JSON.stringify(new URL('../src/memory/store.ts', import.meta.url).href)};
       try { appendEntries(process.argv[1], []); process.exitCode = 2; }
       catch (error) { if (error.code !== 'EEXIST') throw error; }`, file], { encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    saveAll(entries);
  };
  await world.invoke('brain', 'dedupMerge', []);
  assert.equal(existsSync(`${file}.write-lock`), false);
  const before = readFileSync(file, 'utf8');
  writeFileSync(`${file}.write-lock`, 'external');
  await assert.rejects(world.invoke('brain', 'dedupUndo', []), { code: 'EEXIST' });
  assert.equal(readFileSync(file, 'utf8'), before);
}));

test('条目写失败恢复快照历史；损坏的快照阻止合并', () => fixture(async ({ directory, file, world }) => {
  saveEntries(file, pair());
  const before = readFileSync(file, 'utf8');
  world.saveAll = () => { throw new Error('simulated write failure'); };
  await assert.rejects(world.invoke('brain', 'dedupMerge', []), /simulated write failure/);
  assert.equal(readFileSync(file, 'utf8'), before);
  assert.deepEqual(loadDuplicateMergeSnapshots(directory), []);
  writeFileSync(join(directory, 'dedup-snapshots.json'), '{broken');
  await assert.rejects(world.invoke('brain', 'dedupMerge', []), SyntaxError);
  assert.equal(readFileSync(file, 'utf8'), before);
  assert.equal(existsSync(`${file}.write-lock`), false);
}));

test('快照仅保留最近 20 批，无操作提交不挤掉可撤销批次', () => fixture(async ({ directory, file, world }) => {
  const batches = [];
  for (let index = 0; index < 21; index++) {
    saveEntries(file, [...loadEntries(file), ...pair(`${index}-`).map((item) => ({ ...item, src: { ...item.src, chat: `private:${100000001 + index}` } }))]);
    batches.push((await world.invoke('brain', 'dedupMerge', [])).batchId);
  }
  await world.invoke('brain', 'dedupMerge', []);
  assert.deepEqual(loadDuplicateMergeSnapshots(directory).map((snapshot) => snapshot.batchId), batches.slice(1));
  assert.equal(loadEntries(file).length, 42);
}));

test('doctor --fix-dups --dry-run 输出汇总且不写入任何文件', () => fixture(({ directory, file }) => {
  saveEntries(file, pair());
  const before = readFileSync(file, 'utf8');
  const result = doctor(directory, ['--dry-run']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /dry-run，只读预览/);
  assert.match(result.stdout, /发现 1 个重复簇 \/ 1 条重复记忆/);
  assert.match(result.stdout, /未写入条目或快照/);
  assert.equal(readFileSync(file, 'utf8'), before);
  assert.deepEqual(readdirSync(directory), ['entries.jsonl']);
  const json = doctor(directory, ['--dry-run', '--json']);
  assert.equal(json.status, 0, json.stderr);
  assert.equal(JSON.parse(json.stdout).totalDuplicates, 1);
}));

test('doctor 实际合并与重放可由 RPC 完整撤销', () => fixture(async ({ directory, file, world }) => {
  const original = pair();
  saveEntries(file, original);
  const result = doctor(directory, ['--json']);
  assert.equal(result.status, 0, result.stderr);
  const summary = JSON.parse(result.stdout);
  assert.equal(summary.mergedEntries, 1);
  assert.equal(summary.dryRun, false);
  assert.equal(loadEntries(file)[1].state, 'superseded');
  const replay = doctor(directory, ['--json']);
  assert.equal(replay.status, 0, replay.stderr);
  assert.equal(JSON.parse(replay.stdout).mergedEntries, 0);
  assert.equal(loadDuplicateMergeSnapshots(directory).length, 1);
  assert.equal((await world.invoke('brain', 'dedupUndo', [{ batchId: summary.batchId }])).restored, 2);
  assert.deepEqual(loadEntries(file), original);
}));

test('doctor 在 node_modules 安装路径也能复用 TypeScript 合并核心', () => fixture(({ directory, file }) => {
  saveEntries(file, pair());
  const installed = join(directory, 'node_modules', 'cortico-world-xingtuan');
  mkdirSync(join(installed, 'tools'), { recursive: true });
  cpSync(doctorFile, join(installed, 'tools', 'doctor.mjs'));
  cpSync(join(projectRoot, 'tools', 'paths.mjs'), join(installed, 'tools', 'paths.mjs'));
  cpSync(join(projectRoot, 'src', 'memory'), join(installed, 'src', 'memory'), { recursive: true });
  const result = doctor(directory, ['--dry-run', '--json'], join(installed, 'tools', 'doctor.mjs'));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).totalClusters, 1);
}));

test('doctor 在写锁冲突或库缺失时返回失败，dry-run 可在写锁内只读', () => fixture(({ directory, file }) => {
  const missing = doctor(directory, ['--json']);
  assert.equal(missing.status, 1);
  assert.equal(JSON.parse(missing.stdout).ok, false);
  saveEntries(file, pair());
  withEntryWriteLock(file, () => {
    const conflict = doctor(directory, ['--json']);
    assert.equal(conflict.status, 1);
    assert.match(JSON.parse(conflict.stdout).message, /EEXIST/);
    assert.equal(doctor(directory, ['--dry-run']).status, 0);
  });
  assert.equal(loadEntries(file)[1].state, 'active');
  assert.equal(existsSync(join(directory, 'dedup-snapshots.json')), false);
}));
