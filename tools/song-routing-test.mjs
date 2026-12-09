import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { XingTuanWorld } from '../src/world.ts';
import { XINGTUAN_DEFAULTS } from '../src/config.ts';

async function fixture(run) {
  const directory = mkdtempSync(join(tmpdir(), 'xingtuan-song-routing-'));
  writeFileSync(join(directory, '.queue.key'), 'synthetic-queue-key');
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = directory; cfg.memory.ownerId = '100000001'; cfg.song.queueDir = directory; cfg.song.sendTo = 'same'; cfg.song.defaultDurSec = 0;
  const world = new XingTuanWorld({ cfg, secret: () => '' });
  let events = [{ cursor: 1, type: 'qq.message', source: 'qq', origin: 'external', ts: new Date().toISOString(),
    text: '【QQ群 合成群[group:200000002] 10:00】合成人(QQ:100000001)：点唱合成曲', senderKey: 'group:200000002', meta: { conv: 'group:200000002', user: '100000001' } }];
  world.host = { log: { info() {}, warn() {} }, store: { latestCursor: () => events.at(-1)?.cursor ?? 0, range: () => events } };
  const invoke = (args) => world.tools().find((tool) => tool.name === 'xingtuan_song').handler(args);
  const tickets = () => readdirSync(directory).filter((file) => /^ticket-.*\.json$/.test(file)).map((file) => JSON.parse(readFileSync(join(directory, file), 'utf8')));
  try { await run({ cfg, world, invoke, tickets, setEvents(next) { events = next; } }); }
  finally { await world.stop(); rmSync(directory, { recursive: true, force: true }); }
}

test('sendTo=same 省略to发送到真实群，默认0完整传递full', async () => fixture(async ({ invoke, tickets }) => {
  assert.match(await invoke({ name: '合成整首' }), /已下单/);
  assert.equal(tickets().length, 1); assert.equal(tickets()[0].group, '200000002'); assert.equal(tickets()[0].qq, undefined);
  assert.equal(tickets()[0].full, true); assert.equal(tickets()[0].dur, undefined);
}));

test('未知会话、无效目标或时长不下单，也不回退发送到主人', async () => fixture(async ({ invoke, tickets, setEvents }) => {
  for (const args of [{ name: '坏目标', to: 'somewhere' }, { name: '负数', dur: -1 }, { name: '无穷', dur: Infinity }, { name: '跨会话', to: 'private:400000004' }]) assert.doesNotMatch(await invoke(args), /已下单/);
  setEvents([]); assert.doesNotMatch(await invoke({ name: '未知会话' }), /已下单/);
  assert.equal(tickets().length, 0);
}));

test('可确认主人私聊可明确指定目标，正时长受maxDur约束', async () => fixture(async ({ cfg, invoke, tickets, setEvents }) => {
  setEvents([{ cursor: 1, type: 'desktop-pet.message', source: 'desktop-pet', origin: 'external', ts: new Date().toISOString(), text: '发到群里', meta: { text: '发到群里' } }]);
  cfg.song.maxDurSec = 60;
  assert.match(await invoke({ name: '合成片段', to: 'group:300000003', dur: 100 }), /已下单/);
  assert.equal(tickets()[0].group, '300000003'); assert.equal(tickets()[0].dur, 60); assert.equal(tickets()[0].full, undefined);
}));

test('最近点歌曲名只注入下单会话，未知和其他会话不显示', async () => fixture(async ({ invoke, world, setEvents }) => {
  await invoke({ name: 'PRIVATE_SONG_MARKER' });
  assert.match(world.envPromptVars()['xingtuan.lastSong'], /PRIVATE_SONG_MARKER/);
  setEvents([{ cursor: 1, type: 'desktop-pet.message', source: 'desktop-pet', origin: 'external', ts: new Date().toISOString(), text: '查看歌曲', meta: { text: '查看歌曲' } }]);
  assert.equal(world.envPromptVars()['xingtuan.lastSong'], '');
  setEvents([]); assert.equal(world.envPromptVars()['xingtuan.lastSong'], '');
}));
