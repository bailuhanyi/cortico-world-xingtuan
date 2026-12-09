import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { XingTuanWorld } from '../src/world.ts';
import { XINGTUAN_DEFAULTS } from '../src/config.ts';
import { localDay } from '../src/memory/backup.ts';

const owner = '100000001';
const chat = `private:${owner}`;
const day = '2026-12-01';
const time = `${day}T10:00:00+08:00`;
function entry(id, extra = {}) {
  return { id, text: `主人喜欢咖啡 ${id}`, t: time, region: 'fact', tags: [], level: 'normal',
    weight: 5, imp: 20, valence: 0, hits: 0, recallCount: 0, lastHitAt: '', state: 'active',
    src: { file: 'archive.md', line: 4, speaker: '匿名', speakerId: owner, chat }, ...extra };
}
function emotion(id, extra = {}) {
  return { id, t: time, at: time, text: `今天很开心 ${id}`, label: '开心', valence: 0.8,
    intensity: 0.6, pos: 1, neg: 0, speaker: '匿名', speakerId: owner, chat,
    src: { file: 'archive.md', line: 4 }, owner: 'other', ...extra };
}
function fixture(entries = [], emotions = []) {
  const directory = mkdtempSync(join(tmpdir(), 'xingtuan-v0830-'));
  const memory = join(directory, 'memory');
  mkdirSync(memory);
  const write = (file, rows) => writeFileSync(join(memory, file), rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
  write('entries.jsonl', entries);
  write('emotions.jsonl', emotions);
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = memory; cfg.memory.ownerId = owner; cfg.memory.recall.semantic = false;
  const world = new XingTuanWorld({ cfg, secret: () => '' });
  const pushed = [];
  const message = { cursor: 1, type: 'desktop-pet.message', source: 'desktop-pet', origin: 'external',
    ts: new Date(Date.now() - 1000).toISOString(), text: '查看情绪', meta: { text: '查看情绪' } };
  let events = [message];
  world.host = { log: { info() {}, warn() {}, debug() {} }, pushEvent: async (event) => pushed.push(event),
    store: { latestCursor: () => events.at(-1)?.cursor ?? 0, range: () => events } };
  return { world, memory, pushed, message, write, setEvents(value) { events = value; },
    drill(request = {}, panel = 'emotion') { return world.invoke(panel, 'moodDrilldown', [request]); },
    snapshot() { return readdirSync(memory).sort().map((name) => [name, readFileSync(join(memory, name), 'utf8')]); },
    async close() {
      await world.stop();
      assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
      rmSync(directory, { recursive: true, force: true });
    } };
}

test('brain dust 保留时间、状态、出处和新旧演变链，节点及缓存兼容', async () => {
  const rows = [entry('old', { state: 'superseded', supersededBy: 'new' }),
    entry('new', { supersedes: ['old'], validity: { supersedes: 'old' } }),
    entry('legacy-old', { state: 'superseded', replacedBy: 'legacy-new' }),
    entry('legacy-new', { correctedFrom: 'legacy-old' }),
    entry('expired', { validity: { validTo: '2026-12-02T00:00:00Z' } }),
    entry('legacy', { state: undefined, src: undefined, t: '' }),
    entry('hidden', { hidden: true }), entry('invalid', { invalid: true })];
  const current = fixture(rows);
  try {
    const before = current.snapshot();
    const request = { asOf: '2026-12-03' };
    const brain = await current.world.invoke('brain', 'brain', [request]);
    assert.equal(brain.ok, true);
    assert.deepEqual(brain.dust.map((row) => row.id), rows.slice(0, 6).map((row) => row.id));
    const dust = new Map(brain.dust.map((row) => [row.id, row]));
    assert.equal(dust.get('old').state, 'superseded');
    assert.equal(dust.get('old').supersededBy, 'new');
    assert.deepEqual(dust.get('new').supersedes, ['old']);
    assert.equal(dust.get('legacy-old').supersededBy, 'legacy-new');
    assert.deepEqual(dust.get('legacy-new').supersedes, ['legacy-old']);
    assert.equal(dust.get('expired').expired, true);
    assert.equal(dust.get('legacy').state, 'active');
    assert.equal(dust.get('legacy').t, 0);
    for (const row of brain.dust) {
      for (const key of ['t', 'state', 'expired', 'person', 'file', 'line', 'supersedes', 'supersededBy']) assert.ok(key in row, key);
      assert.equal(typeof row.expired, 'boolean');
    }
    assert.equal(dust.get('new').t, new Date(time).toISOString());
    assert.equal(dust.get('new').person, `person:${owner}`);
    assert.equal(dust.get('new').file, 'archive.md');
    assert.equal(dust.get('new').line, 4);
    assert.ok(brain.nodes.length > 0);
    assert.ok(brain.nodes.every((node) => 'lastSeen' in node && 't' in node));
    assert.ok(brain.edges && brain.regions && brain.core && brain.mood && brain.stats);
    assert.equal(await current.world.invoke('brain', 'brain', [request]), brain);
    const forced = await current.world.invoke('brain', 'brain', [{ ...request, force: true }]);
    assert.notEqual(forced, brain);
    assert.deepEqual(forced.dust, brain.dust);
    const cached = [...current.world.brainCache.values()][0];
    cached.at = Date.now() - 60001;
    assert.notEqual(await current.world.invoke('brain', 'brain', [request]), forced);
    const past = await current.world.invoke('brain', 'brain', [{ asOf: day }]);
    assert.equal(past.dust.find((row) => row.id === 'expired').expired, false);
    assert.deepEqual(current.snapshot(), before);
    assert.equal(current.pushed.length, 0);
  } finally { await current.close(); }
});

test('brain 新增摘要默认脱敏且关系标识稳定', async () => {
  const current = fixture([entry('secret', { text: '电话 13812345678 token=abcdefghijklm 邮箱 a@example.com' })]);
  try {
    const result = await current.world.invoke('brain', 'brain', [{ asOf: day }]);
    assert.doesNotMatch(JSON.stringify(result.dust), /13812345678|abcdefghijklm|a@example.com/);
    assert.equal(result.dust[0].person, `person:${owner}`);
  } finally { await current.close(); }
});

test('两面板下钻同日同人，忽略记录及非活跃记忆不返回且完全只读', async () => {
  const otherSrc = { ...entry('x').src, speaker: '朋友', speakerId: '200000002' };
  const rows = [entry('match'), entry('friend', { src: otherSrc }), entry('wrong-day', { t: '2026-11-30T10:00:00+08:00' }),
    ...['pending', 'superseded', 'rejected', 'archived', 'rolled_back'].map((state) => entry(state, { state })),
    entry('hidden', { hidden: true }), entry('invalid', { invalid: true }),
    entry('expired', { validity: { validTo: '2026-12-02T00:00:00Z' } }),
    entry('future', { validity: { validFrom: '2099-01-01' } }),
    entry('cross-chat', { src: { ...entry('x').src, chat: 'group:123456' } })];
  const records = [emotion('match'), emotion('ignored', { ignored: true }),
    emotion('wrong-day', { t: '2026-11-30T10:00:00+08:00' }),
    emotion('cross-chat', { chat: 'group:123456' }),
    emotion('friend', { speaker: '朋友', speakerId: '200000002' })];
  const current = fixture(rows, records);
  try {
    const before = current.snapshot();
    const moodBefore = await current.world.invoke('emotion', 'mood', []);
    const result = await current.drill({ day, speaker: '主人' });
    assert.equal(result.ok, true); assert.equal(result.day, day); assert.equal(result.speaker, '主人');
    assert.deepEqual(result.emotions.map((row) => row.id), ['match']);
    assert.deepEqual(result.memories, [{ id: 'match', text: rows[0].text, t: time, region: 'fact', speaker: '主人' }]);
    assert.deepEqual(await current.drill({ day, speaker: '主人' }, 'brain'), result);
    for (const speaker of [owner, '匿名']) {
      assert.deepEqual((await current.drill({ day, speaker })).memories, result.memories);
    }
    const all = await current.drill({ day });
    assert.deepEqual(all.memories.map((row) => row.id), ['match', 'friend']);
    assert.deepEqual((await current.drill({ day, speaker: 'unknown' })).emotions, []);
    assert.deepEqual((await current.drill({ day: '2026-11-29' })).memories, []);
    const moodAfter = await current.world.invoke('emotion', 'mood', []);
    const { now: beforeNow, ...oldMood } = moodBefore;
    const { now: afterNow, ...newMood } = moodAfter;
    assert.deepEqual(newMood, oldMood);
    assert.deepEqual(current.snapshot(), before);
    assert.equal(current.pushed.length, 0);
    assert.equal(current.world.hitPending.size, 0);
    for (const panel of ['brain', 'emotion']) assert.ok(current.world.webUi().panels.find((row) => row.id === panel).getMethods.includes('moodDrilldown'));
  } finally { await current.close(); }
});

test('日期校验、本地日期边界和默认当天，时间缺失退回 at', async () => {
  const today = localDay(new Date());
  const boundary = new Date('2026-11-30T18:30:00Z').toISOString();
  const boundaryDay = localDay(new Date(boundary));
  const current = fixture([entry('boundary', { t: boundary })], [emotion('boundary', { t: 'bad', at: boundary })]);
  try {
    assert.equal((await current.drill()).day, today);
    for (const invalid of ['2026-02-30', '2026-13-01', '2026-2-01', '', null, 123, '2026-12-01T00:00:00Z']) {
      await assert.rejects(current.drill({ day: invalid }), /YYYY-MM-DD/);
    }
    await assert.rejects(current.drill({ day, speaker: 123 }), /speaker/);
    const result = await current.drill({ day: boundaryDay });
    assert.equal(result.emotions[0].t, boundary);
    assert.equal(result.memories[0].id, 'boundary');
    assert.deepEqual((await current.drill({ day: '2099-01-01' })).emotions, []);
  } finally { await current.close(); }
});

test('limit 两数组独立限制 1..30、默认 12，并按时间倒序，先筛选再截断', async () => {
  const rows = Array.from({ length: 40 }, (_, index) => entry(`row-${index}`, { t: `${day}T10:${String(index).padStart(2, '0')}:00+08:00` }));
  const records = rows.map((row) => emotion(row.id, { t: row.t }));
  records.push(...Array.from({ length: 810 }, (_, index) => emotion(`unrelated-${index}`, { t: '2026-12-02T10:00:00+08:00' })));
  const current = fixture(rows, records);
  try {
    for (const [limit, expected] of [[undefined, 12], [-10, 1], [0, 1], [1, 1], [2.8, 2], [30, 30], [100, 30], [NaN, 12], [Infinity, 12], ['5', 12], [null, 12]]) {
      const result = await current.drill({ day, limit });
      assert.equal(result.emotions.length, expected);
      assert.equal(result.memories.length, expected);
      assert.equal(result.emotions[0].id, 'row-39');
      assert.equal(result.memories[0].id, 'row-39');
    }
  } finally { await current.close(); }
});

test('缺失、陈旧、混合会话拒绝读取，主人自述仅主人私聊可见', async () => {
  const selfSrc = { ...entry('x').src, chat: '她自己', speaker: '青', speakerId: '' };
  const current = fixture([entry('self', { src: selfSrc, region: 'self' })],
    [emotion('self', { chat: '她自己', owner: 'self', speaker: '青', speakerId: '' }), emotion('private')]);
  try {
    assert.equal((await current.drill({ day, speaker: '她' })).memories[0].id, 'self');
    const group = { ...current.message, cursor: 2, type: 'qq.message', source: 'qqbot',
      text: '【QQ群 测试[group:123456] 12:34】朋友(QQ:200000002)：查看情绪',
      meta: { conv: 'group:123456' } };
    for (const events of [[], [{ ...current.message, ts: '2020-01-01T00:00:00Z' }], [current.message, group], [group]]) {
      current.setEvents(events);
      for (const panel of ['emotion', 'brain']) {
        const result = await current.drill({ day }, panel);
        assert.deepEqual(result.emotions, []); assert.deepEqual(result.memories, []);
      }
    }
  } finally { await current.close(); }
});

test('同名不同 ID 不误关联，旧昵称可匹配，文本在截短前脱敏', async () => {
  const source = { ...entry('x').src, speaker: '朋友', speakerId: '200000002' };
  const secret = '电话 13812345678 token=abcdefghijklmn ' + '开心'.repeat(100);
  const current = fixture([entry('same', { src: source, text: secret }),
    entry('namesake', { src: { ...source, speakerId: '300000003' } }),
    entry('legacy', { src: { ...source, speakerId: '' } })],
    [emotion('trigger', { speaker: '朋友', speakerId: '200000002', text: secret }),
      emotion('', { speaker: '朋友', speakerId: '200000002', text: secret })]);
  try {
    const result = await current.drill({ day });
    assert.deepEqual(result.memories.map((row) => row.id), ['same', 'legacy']);
    assert.doesNotMatch(JSON.stringify(result), /13812345678|abcdefghijklmn/);
    assert.ok(result.emotions.every((row) => row.text.length <= 160));
    assert.ok(result.memories.every((row) => row.text.length <= 160));
  } finally { await current.close(); }
});
