import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { moodOf, formatMoodLine, appendEmotion, emotionsFile } from '../src/memory/emotion.ts';
import { XingTuanWorld } from '../src/world.ts';

function makeRec(label, valence, hoursAgo, now, owner = 'self') {
  const t = new Date(now - hoursAgo * 3600_000).toISOString();
  return {
    id: `e-${label}-${hoursAgo}-${Math.random().toString(36).slice(2, 6)}`,
    t,
    at: t,
    valence,
    label,
    pos: valence > 0 ? 1 : 0,
    neg: valence < 0 ? 1 : 0,
    intensity: 0.7,
    text: `测试句子：${label}`,
    chat: '私聊（100000001）',
    speaker: owner === 'self' ? '青' : '主人',
    speakerId: owner === 'self' ? '' : '100000001',
    src: { file: 'test.md', line: 1 },
    owner,
  };
}

test('moodOf 区分高唤醒生气与低唤醒委屈，以及明朗雀跃与安心惬意', () => {
  const now = Date.now();
  const angry = moodOf([makeRec('生气', -0.8, 0.2, now), makeRec('火大', -0.8, 0.4, now)], now);
  assert.equal(angry.quadrant, '烦躁紧绷');
  assert.ok(angry.arousal >= 0.55, `生气唤醒度应较高，实际 ${angry.arousal}`);
  const angerAxis = angry.axes.find((a) => a.key === 'anger');
  const hurtAxis = angry.axes.find((a) => a.key === 'hurt');
  assert.ok(angerAxis && angerAxis.value > (hurtAxis?.value ?? 0), '火气轴应高于委屈轴');

  const sad = moodOf([makeRec('委屈', -0.7, 0.2, now), makeRec('难过', -0.7, 0.4, now)], now);
  assert.equal(sad.quadrant, '委屈低落');
  assert.ok(sad.arousal < 0.55, `委屈唤醒度应偏低，实际 ${sad.arousal}`);

  const joyful = moodOf([makeRec('开心', 0.8, 0.2, now), makeRec('期待', 0.7, 0.4, now)], now);
  assert.equal(joyful.quadrant, '明朗雀跃');
  const calm = moodOf([makeRec('安心', 0.6, 0.2, now), makeRec('轻松', 0.6, 0.4, now)], now);
  assert.equal(calm.quadrant, '安心惬意');
});

test('formatMoodLine 保留零 token 与 90 字上限，并可附带语气倾向', () => {
  const now = Date.now();
  assert.equal(formatMoodLine(moodOf([], now)), '');
  const line = formatMoodLine(moodOf([makeRec('开心', 0.8, 0.2, now)], now), { label: '我的心情' });
  assert.ok(line.includes('【我的心情】'));
  assert.ok(line.includes('明朗雀跃'));
  assert.ok(line.length <= 90, `长度不应超过 90，实际 ${line.length}`);
});

test('world emotion 面板返回 injectedPreview 与 axes，且 moodReset 不删台账', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'xingtuan-mood-'));
  try {
    const now = Date.now();
    const file = emotionsFile(dir);
    appendEmotion(file, makeRec('开心', 0.8, 0.1, now, 'self'));
    const world = new XingTuanWorld({
      cfg: { enabled: true, memory: { dir }, emotion: { enabled: true, inject: true } },
    });
    const before = await world.invoke('emotion', 'mood', []);
    assert.equal(before.ok, true);
    assert.equal(before.self.axes.length, 4);
    assert.ok(before.injectedPreview.text.includes('【我的心情】'));
    assert.ok(before.totals.records >= 1);

    const resetRes = await world.invoke('emotion', 'moodReset', [{ reset: true }]);
    assert.equal(resetRes.ok, true);
    assert.ok(resetRes.calmSince > 0);

    const after = await world.invoke('emotion', 'mood', []);
    assert.equal(after.self.count, 0, '恢复平稳后实时心情应归零');
    assert.equal(after.injectedPreview.text, '', '恢复平稳后注入预览应为空');
    assert.ok(after.totals.records >= 1, '历史情绪台账不能被删除');

    await world.invoke('emotion', 'moodReset', [{ reset: false }]);
    const restored = await world.invoke('emotion', 'mood', []);
    assert.ok(restored.self.count >= 1, '取消平静基准后应恢复计入历史情绪');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
