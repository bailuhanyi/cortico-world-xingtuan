import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { buildNav, queryEntries } from '../src/memory/nav.ts';
import { saveEntries } from '../src/memory/store.ts';
import { XingTuanWorld } from '../src/world.ts';
import { XINGTUAN_DEFAULTS } from '../src/config.ts';

const now = Date.parse('2026-12-03T12:00:00Z');
function entry(id, extra = {}) {
  return { id, text: `主人喜欢喝咖啡 ${id}`, t: '2026-12-01T10:00:00Z', region: 'fact', tags: [], level: 'normal',
    weight: 5, imp: 20, valence: 0, hits: 0, recallCount: 0, lastHitAt: '', state: 'active',
    src: { file: 'memory/2026-12-01/chat.md', line: 4, speaker: '主人', speakerId: '100000001', chat: 'private:100000001' }, ...extra };
}

test('导航摘要带原子数与演进标记，状态快捷过滤可跨分面', () => {
  const rows = [entry('a'), entry('b', { state: 'superseded', supersededBy: 'c' }), entry('c', { supersedes: ['b'], pin: true }),
    entry('expired', { validity: { validTo: '2026-12-02T00:00:00Z' } })];
  const nav = buildNav(rows, { now });
  assert.equal(nav.total, 4);
  const superseded = queryEntries(rows, { facet: 'region', value: 'fact', state: 'superseded' }, { now });
  assert.equal(superseded.total, 1);
  const atomic = queryEntries(rows, { facet: 'region', value: 'fact', q: '咖啡' }, { now });
  assert.equal(atomic.rows.find((row) => row.id === 'a').atomicCount, 4);
  assert.equal(superseded.rows.find((row) => row.id === 'b').supersededBy, 'c');
  assert.deepEqual(atomic.rows.find((row) => row.id === 'c').supersedes, ['b']);
  assert.equal(queryEntries(rows, { facet: 'region', value: 'fact', state: 'expired' }, { now }).total, 1);
  assert.equal(queryEntries(rows, { state: 'pinned' }, { now }).rows[0].id, 'c');
});

test('recallSimulate RPC 不推进命中状态、不写回执、不推事件', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'xingtuan-v0828-'));
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = directory; cfg.memory.ownerId = '100000001'; cfg.memory.recall.semantic = false;
  const world = new XingTuanWorld({ cfg, secret: () => '' });
  const row = entry('simulated', { lastHitAt: '', recallCount: 0 });
  saveEntries(join(directory, 'entries.jsonl'), [row]);
  const pushed = [];
  world.host = { log: { info() {}, warn() {}, debug() {} }, pushEvent: async (event) => pushed.push(event), store: { latestCursor: () => 0, range: () => [] } };
  try {
    const result = await world.invoke('brain', 'recallSimulate', [{ query: '主人喜欢喝咖啡', conv: 'private:100000001' }]);
    assert.equal(result.ok, true);
    assert.ok(Array.isArray(result.hits));
    assert.equal(row.lastHitAt, '');
    assert.equal(row.recallCount, 0);
    assert.equal(pushed.length, 0);
    assert.equal(existsSync(join(directory, 'memory-receipts.jsonl')), false);
  } finally {
    await world.stop();
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    rmSync(directory, { recursive: true, force: true });
  }
});

test('记忆导航前端包含双模式、召回台与详情链路入口', async () => {
  const { readFile } = await import('node:fs/promises');
  const web = await readFile(new URL('../dist/webui.js', import.meta.url), 'utf8');
  assert.match(web, /看看会想起什么/);
  assert.match(web, /recallInspect/);
  assert.match(web, /recallSimulate/);
  assert.match(web, /supersedeChain/);
  assert.match(web, /撤销误覆盖/);
});
